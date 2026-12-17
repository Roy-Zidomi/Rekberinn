/**
 * Relayer (docs/02, "Worker"): sends the `chain_txs` outbox from one relayer key. Each row is
 * checked against an allowlist, simulated with `eth_call`, signed locally with the next nonce and
 * recorded as `submitted` before it is broadcast, so a crash never loses track of a signed hash.
 * Later ticks follow the receipts and send a transaction that stays unmined again, with the same
 * nonce and higher fees.
 */
import {
  bytesToHex,
  hexToBytes,
  sql,
  type ChainTxKind,
  type ChainTxs,
  type Db,
  type Selectable,
} from '@rekberin/db';
import { rekberinEscrowAbi } from '@rekberin/shared';
import type { Logger } from 'pino';
import {
  BaseError,
  ContractFunctionRevertedError,
  decodeErrorResult,
  encodeFunctionData,
  RawContractError,
  keccak256,
  TransactionNotFoundError,
  TransactionReceiptNotFoundError,
  type Abi,
  type AbiFunction,
  type Address,
  type Hex,
  type LocalAccount,
  type PublicClient,
  type Transaction,
  type TransactionReceipt,
} from 'viem';

import { errorMessage } from '../runner/queue.js';
import { ArgsError, argsFromJson } from './abi-args.js';

/** The only function each kind of row may call. Anything else fails before it is signed. */
export const RELAYED_FUNCTIONS: Readonly<Record<ChainTxKind, string>> = {
  delivery_attestation: 'submitDeliveryAttestation',
  ruling: 'submitRuling',
  settlement: 'settle',
  finalize_inspection: 'finalizeAfterInspection',
  finalize_ruling: 'finalizeRuling',
  force_split: 'forceSplit',
};

/** Widened so a function name read from the database type-checks; errors still decode. */
const ESCROW_ABI: Abi = rekberinEscrowAbi;

/** Longest wait after `TooEarly`, so a chain clock moved forward (Anvil) is noticed soon. */
const MAX_TOO_EARLY_WAIT_SEC = 60;
/** Backoff after a transient error: 5 seconds × 2ⁿ, at most an hour, as for jobs. */
const MAX_BACKOFF_SEC = 3_600;

export interface RelayerOptions {
  chainId: number;
  /** Lowercase. The relayer calls nothing else. */
  escrowAddress: Address;
  /** Blocks on top of a receipt before it counts, as the indexer waits (CONFIRMATIONS). */
  confirmations: number;
  /** How long a transaction may stay unmined before it is sent again with higher fees. */
  bumpAfterMs?: number;
  /** Percent added to both fee caps of a replacement. Nodes require at least 10. */
  bumpPercent?: number;
  /** Tries after transient errors (RPC, gas estimation) before a pending row fails. */
  maxAttempts?: number;
  /** Pending rows sent per tick. */
  batchSize?: number;
}

type ChainTxRow = Selectable<ChainTxs>;
type SubmittedRow = ChainTxRow & { due: boolean };

interface Fees {
  maxFeePerGas: bigint;
  maxPriorityFeePerGas: bigint;
}

interface EscrowCall {
  functionName: string;
  args: readonly unknown[];
  data: Hex;
}

interface Revert {
  name: string;
  args: readonly unknown[];
}

/** The escrow's custom error when `error` is a contract revert, otherwise undefined. */
export function revertOf(error: unknown): Revert | undefined {
  if (!(error instanceof BaseError)) return undefined;
  const reverted = error.walk((cause) => cause instanceof ContractFunctionRevertedError);
  if (reverted instanceof ContractFunctionRevertedError) {
    if (reverted.data !== undefined) {
      return { name: reverted.data.errorName, args: reverted.data.args ?? [] };
    }
    return { name: reverted.reason ?? 'UnknownRevert', args: [] };
  }
  const raw = error.walk((cause) => cause instanceof RawContractError);
  if (!(raw instanceof RawContractError)) return undefined;
  const data = typeof raw.data === 'object' ? raw.data.data : raw.data;
  if (data === undefined || data === '0x') return { name: 'UnknownRevert', args: [] };
  try {
    const decoded = decodeErrorResult({ abi: rekberinEscrowAbi, data });
    return { name: decoded.errorName, args: decoded.args };
  } catch {
    return { name: 'UnknownRevert', args: [data] };
  }
}

function describeRevert(revert: Revert): string {
  return `${revert.name}(${revert.args.map((arg) => String(arg)).join(', ')})`;
}

/** viem errors carry the whole request; the short message is enough to act on. */
function chainErrorMessage(error: unknown): string {
  if (error instanceof BaseError) return errorMessage(`${error.name}: ${error.shortMessage}`);
  return errorMessage(error);
}

export class Relayer {
  readonly address: Address;
  private readonly bumpAfterSec: number;
  private readonly bumpPercent: bigint;
  private readonly maxAttempts: number;
  private readonly batchSize: number;

  constructor(
    private readonly db: Db,
    private readonly client: PublicClient,
    private readonly account: LocalAccount,
    private readonly logger: Logger,
    private readonly options: RelayerOptions,
  ) {
    if (options.escrowAddress !== options.escrowAddress.toLowerCase()) {
      throw new Error('escrowAddress must be lowercase');
    }
    this.address = account.address.toLowerCase() as Address;
    this.bumpAfterSec = (options.bumpAfterMs ?? 30_000) / 1_000;
    this.bumpPercent = BigInt(options.bumpPercent ?? 20);
    this.maxAttempts = options.maxAttempts ?? 10;
    this.batchSize = options.batchSize ?? 10;
    if (this.bumpPercent < 10n) throw new Error('bumpPercent must be at least 10');
  }

  /**
   * Follows submitted transactions, then sends pending ones. A transaction-scoped advisory lock
   * keeps a second worker with the same key from handing out the same nonces; it is released when
   * the tick ends or its connection drops. Returns true when more pending rows may be waiting.
   */
  async tick(): Promise<boolean> {
    return this.db.transaction().execute(async (trx) => {
      const lock = `relayer:${String(this.options.chainId)}:${this.address}`;
      const { rows } = await sql<{ locked: boolean }>`
        SELECT pg_try_advisory_xact_lock(hashtextextended(${lock}, 0)) AS locked
      `.execute(trx);
      if (rows[0]?.locked !== true) return false;

      await this.followSubmitted();
      return this.sendPending();
    });
  }

  // Submitted transactions -------------------------------------------------------------------------

  private async submittedRows() {
    return this.db
      .selectFrom('chain_txs')
      .selectAll()
      .select(sql<boolean>`next_attempt_at <= now()`.as('due'))
      .where('chain_id', '=', this.options.chainId)
      .where('status', '=', 'submitted')
      .where('from_address', '=', this.address)
      .orderBy('nonce')
      .execute();
  }

  private async followSubmitted(): Promise<void> {
    const rows = await this.submittedRows();
    if (rows.length === 0) return;
    // The nonce count is read before the receipts: a nonce used by then belongs to a block the
    // receipt lookups also see, so "used, but by none of our hashes" is never a timing accident.
    const [latest, minedNonce] = await Promise.all([
      this.client.getBlockNumber({ cacheTime: 0 }),
      this.client.getTransactionCount({ address: this.address, blockTag: 'latest' }),
    ]);
    for (const row of rows) {
      await this.follow(row, latest, minedNonce);
    }
  }

  private async follow(row: SubmittedRow, latest: bigint, minedNonce: number): Promise<void> {
    if (row.tx_hash === null || row.nonce === null) {
      throw new Error(`Submitted chain tx ${row.id} has no hash or nonce`);
    }
    const current = bytesToHex(row.tx_hash);
    // Oldest first, as `replaced_tx_hashes` keeps them; any of them may be the one mined.
    const hashes = [...row.replaced_tx_hashes.map((hash) => bytesToHex(hash)), current];
    for (const hash of [...hashes].reverse()) {
      const receipt = await this.receiptOf(hash);
      if (receipt === undefined) continue;
      if (receipt.blockNumber + BigInt(this.options.confirmations) > latest) return;
      await this.finish(row, receipt, hashes);
      return;
    }

    if (Number(row.nonce) < minedNonce) {
      // Another transaction took the nonce, so none of ours can be mined: send it afresh.
      await this.db
        .updateTable('chain_txs')
        .set({
          status: 'pending',
          nonce: null,
          tx_hash: null,
          replaced_tx_hashes: hashes.map((hash) => hexToBytes(hash)),
          submitted_at: null,
          next_attempt_at: sql`now()`,
          last_error: `Nonce ${row.nonce} was used by another transaction`,
        })
        .where('id', '=', row.id)
        .where('status', '=', 'submitted')
        .execute();
      this.logger.warn({ chainTxId: row.id, nonce: row.nonce }, 'nonce taken; sending again');
      return;
    }

    if (row.due) await this.bump(row, hashes);
  }

  private async finish(row: SubmittedRow, receipt: TransactionReceipt, hashes: Hex[]) {
    const mined = receipt.transactionHash.toLowerCase() as Hex;
    const success = receipt.status === 'success';
    await this.db
      .updateTable('chain_txs')
      .set({
        status: success ? 'confirmed' : 'reverted',
        tx_hash: hexToBytes(mined),
        replaced_tx_hashes: hashes.filter((hash) => hash !== mined).map((hash) => hexToBytes(hash)),
        confirmed_at: sql`now()`,
        last_error: success ? null : `Reverted in block ${String(receipt.blockNumber)}`,
      })
      .where('id', '=', row.id)
      .where('status', '=', 'submitted')
      .execute();
    const log = { chainTxId: row.id, kind: row.kind, txHash: mined, block: receipt.blockNumber };
    if (success) this.logger.info(log, 'chain tx confirmed');
    else this.logger.error(log, 'chain tx reverted');
  }

  /**
   * Signs the same call again with the same nonce and higher fees, then broadcasts it. The fees
   * beat the newest copy the node still holds, which is not always the last one signed: a
   * broadcast can fail.
   */
  private async bump(row: SubmittedRow, hashes: Hex[]): Promise<void> {
    const current = hashes[hashes.length - 1];
    if (current === undefined) return;
    let previous: Transaction | undefined;
    for (const hash of [...hashes].reverse()) {
      previous = await this.transactionOf(hash);
      if (previous !== undefined) break;
    }
    const { data } = this.callOf(row);
    let gas = previous?.gas;
    let fees: Fees;
    try {
      gas ??= await this.estimateGas(row.to_address as Address, data);
      fees = await this.client.estimateFeesPerGas();
    } catch (error) {
      await this.db
        .updateTable('chain_txs')
        .set({
          last_error: chainErrorMessage(error),
          next_attempt_at: sql`now() + make_interval(secs => ${this.bumpAfterSec})`,
        })
        .where('id', '=', row.id)
        .execute();
      this.logger.warn({ chainTxId: row.id, err: chainErrorMessage(error) }, 'cannot bump yet');
      return;
    }
    let { maxFeePerGas, maxPriorityFeePerGas } = fees;
    if (previous?.maxFeePerGas !== undefined) {
      maxFeePerGas = this.atLeastBumped(maxFeePerGas, previous.maxFeePerGas);
      maxPriorityFeePerGas = this.atLeastBumped(
        maxPriorityFeePerGas,
        previous.maxPriorityFeePerGas,
      );
    }
    const serialized = await this.account.signTransaction({
      type: 'eip1559',
      chainId: this.options.chainId,
      nonce: Number(row.nonce),
      to: row.to_address as Address,
      data,
      gas,
      maxFeePerGas,
      maxPriorityFeePerGas,
    });
    const hash = keccak256(serialized);
    const updated = await this.db
      .updateTable('chain_txs')
      .set({
        tx_hash: hexToBytes(hash),
        replaced_tx_hashes: sql`array_append(replaced_tx_hashes, tx_hash)`,
        submitted_at: sql`now()`,
        next_attempt_at: sql`now() + make_interval(secs => ${this.bumpAfterSec})`,
        attempts: sql`attempts + 1`,
        last_error: null,
      })
      .where('id', '=', row.id)
      .where('status', '=', 'submitted')
      .where('tx_hash', '=', hexToBytes(current))
      .executeTakeFirst();
    if (updated.numUpdatedRows === 0n) return;
    this.logger.warn(
      { chainTxId: row.id, nonce: row.nonce, replaced: current, txHash: hash },
      'chain tx unmined; sent again with higher fees',
    );
    await this.broadcast(row.id, serialized);
  }

  private atLeastBumped(estimate: bigint, previous: bigint): bigint {
    const bumped = (previous * (100n + this.bumpPercent) + 99n) / 100n;
    return estimate > bumped ? estimate : bumped;
  }

  // Pending transactions ---------------------------------------------------------------------------

  private async pendingRows() {
    return this.db
      .selectFrom('chain_txs')
      .selectAll()
      .where('chain_id', '=', this.options.chainId)
      .where('status', '=', 'pending')
      .where('next_attempt_at', '<=', sql<Date>`now()`)
      .orderBy('created_at')
      .orderBy('id')
      .limit(this.batchSize)
      .execute();
  }

  private async sendPending(): Promise<boolean> {
    const rows = await this.pendingRows();
    if (rows.length === 0) return false;
    let nonce = await this.nextNonce();
    for (const row of rows) {
      if (await this.send(row, nonce)) nonce += 1;
    }
    return rows.length === this.batchSize;
  }

  /**
   * The node's pending count, or one past the highest nonce still out, whichever is higher: a
   * submitted transaction the node lost keeps its nonce and is sent again by `bump`.
   */
  private async nextNonce(): Promise<number> {
    const [pending, tracked] = await Promise.all([
      this.client.getTransactionCount({ address: this.address, blockTag: 'pending' }),
      this.db
        .selectFrom('chain_txs')
        .select(sql<string | null>`max(nonce)`.as('nonce'))
        .where('chain_id', '=', this.options.chainId)
        .where('from_address', '=', this.address)
        .where('status', '=', 'submitted')
        .executeTakeFirst(),
    ]);
    const highest = tracked?.nonce ?? null;
    const next = highest === null ? 0 : Number(highest) + 1;
    return Math.max(pending, next);
  }

  /** Sends `row` with `nonce`. Returns true when the nonce was used. */
  private async send(row: ChainTxRow, nonce: number): Promise<boolean> {
    let call: EscrowCall;
    try {
      call = this.callOf(row);
    } catch (error) {
      if (!(error instanceof ArgsError || error instanceof RefusedError)) throw error;
      await this.fail(row, error.message);
      return false;
    }
    const to = row.to_address as Address;
    const { data } = call;

    let gas: bigint;
    let fees: Fees;
    try {
      await this.client.simulateContract({
        address: to,
        abi: ESCROW_ABI,
        functionName: call.functionName,
        args: call.args,
        account: this.address,
      });
      gas = await this.estimateGas(to, data);
      fees = await this.client.estimateFeesPerGas();
    } catch (error) {
      const revert = revertOf(error);
      if (revert?.name === 'TooEarly') {
        await this.waitUntil(row, revert);
      } else if (revert !== undefined) {
        // The deal moved on (or the message is bad): sending would only revert on chain.
        await this.fail(row, `Simulation reverted: ${describeRevert(revert)}`);
      } else {
        await this.retryLater(row, chainErrorMessage(error));
      }
      return false;
    }

    const serialized = await this.account.signTransaction({
      type: 'eip1559',
      chainId: this.options.chainId,
      nonce,
      to,
      data,
      gas,
      maxFeePerGas: fees.maxFeePerGas,
      maxPriorityFeePerGas: fees.maxPriorityFeePerGas,
    });
    const hash = keccak256(serialized);
    const updated = await this.db
      .updateTable('chain_txs')
      .set({
        status: 'submitted',
        from_address: this.address,
        nonce: String(nonce),
        tx_hash: hexToBytes(hash),
        submitted_at: sql`now()`,
        next_attempt_at: sql`now() + make_interval(secs => ${this.bumpAfterSec})`,
        attempts: sql`attempts + 1`,
        last_error: null,
      })
      .where('id', '=', row.id)
      .where('status', '=', 'pending')
      .executeTakeFirst();
    if (updated.numUpdatedRows === 0n) return false;
    this.logger.info({ chainTxId: row.id, kind: row.kind, nonce, txHash: hash }, 'chain tx sent');
    await this.broadcast(row.id, serialized);
    return true;
  }

  private async waitUntil(row: ChainTxRow, revert: Revert): Promise<void> {
    const [availableAt] = revert.args;
    const block = await this.client.getBlock({ blockTag: 'latest' });
    const seconds =
      typeof availableAt === 'bigint' && availableAt > block.timestamp
        ? Math.min(Number(availableAt - block.timestamp), MAX_TOO_EARLY_WAIT_SEC)
        : 1;
    await this.db
      .updateTable('chain_txs')
      .set({
        next_attempt_at: sql`now() + make_interval(secs => ${seconds})`,
        last_error: `Too early: ${describeRevert(revert)}`,
      })
      .where('id', '=', row.id)
      .where('status', '=', 'pending')
      .execute();
  }

  private async retryLater(row: ChainTxRow, message: string): Promise<void> {
    const attempts = row.attempts + 1;
    if (attempts >= this.maxAttempts) {
      await this.fail(row, message, attempts);
      return;
    }
    const seconds = Math.min(5 * 2 ** row.attempts, MAX_BACKOFF_SEC);
    await this.db
      .updateTable('chain_txs')
      .set({
        attempts,
        next_attempt_at: sql`now() + make_interval(secs => ${seconds})`,
        last_error: message,
      })
      .where('id', '=', row.id)
      .where('status', '=', 'pending')
      .execute();
    this.logger.warn({ chainTxId: row.id, attempts, err: message }, 'chain tx retried later');
  }

  private async fail(row: ChainTxRow, message: string, attempts = row.attempts): Promise<void> {
    await this.db
      .updateTable('chain_txs')
      .set({ status: 'failed', attempts, last_error: errorMessage(message) })
      .where('id', '=', row.id)
      .where('status', '=', 'pending')
      .execute();
    this.logger.error({ chainTxId: row.id, kind: row.kind, err: message }, 'chain tx failed');
  }

  // Shared ----------------------------------------------------------------------------------------

  /** The escrow call a row asks for; throws RefusedError or ArgsError when it is not allowed. */
  private callOf(row: ChainTxRow): EscrowCall {
    if (row.to_address !== this.options.escrowAddress) {
      throw new RefusedError(`Refused: ${row.to_address} is not the escrow`);
    }
    if (RELAYED_FUNCTIONS[row.kind] !== row.function_name) {
      throw new RefusedError(`Refused: a ${row.kind} row may not call ${row.function_name}`);
    }
    const fn: AbiFunction | undefined = rekberinEscrowAbi.find(
      (item): item is Extract<(typeof rekberinEscrowAbi)[number], { type: 'function' }> =>
        item.type === 'function' && item.name === row.function_name,
    );
    if (fn === undefined) throw new RefusedError(`Refused: no function ${row.function_name}`);
    const args = argsFromJson(fn, row.args);
    const data = encodeFunctionData({ abi: [fn], functionName: fn.name, args });
    return { functionName: fn.name, args, data };
  }

  private async estimateGas(to: Address, data: Hex): Promise<bigint> {
    const estimate = await this.client.estimateGas({ account: this.address, to, data });
    return (estimate * 12n) / 10n;
  }

  private async broadcast(id: string, serializedTransaction: Hex): Promise<void> {
    try {
      await this.client.sendRawTransaction({ serializedTransaction });
    } catch (error) {
      // The row stays submitted: the next ticks find its receipt, or send it again once due.
      const message = chainErrorMessage(error);
      this.logger.warn({ chainTxId: id, err: message }, 'broadcast failed');
      await this.db
        .updateTable('chain_txs')
        .set({ last_error: message })
        .where('id', '=', id)
        .execute();
    }
  }

  private async receiptOf(hash: Hex): Promise<TransactionReceipt | undefined> {
    try {
      return await this.client.getTransactionReceipt({ hash });
    } catch (error) {
      if (error instanceof TransactionReceiptNotFoundError) return undefined;
      throw error;
    }
  }

  private async transactionOf(hash: Hex): Promise<Transaction | undefined> {
    try {
      return await this.client.getTransaction({ hash });
    } catch (error) {
      if (error instanceof TransactionNotFoundError) return undefined;
      throw error;
    }
  }
}

/** A row the relayer will never send: wrong contract or a function its kind may not call. */
export class RefusedError extends Error {
  override name = 'RefusedError';
}

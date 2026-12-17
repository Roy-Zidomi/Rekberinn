import type { Db } from './client.js';
import type { ChainTxKind, JsonObject } from './generated/types.js';

const ADDRESS = /^0x[0-9a-f]{40}$/;
const FUNCTION_NAME = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

export interface EnqueueChainTxInput {
  chainId: number;
  kind: ChainTxKind;
  /** The deal the transaction acts on, if any. */
  dealId?: string | null;
  /** Lowercase contract address. */
  toAddress: string;
  functionName: string;
  /** Decoded arguments by ABI parameter name; the relayer rebuilds the calldata from them. */
  args: JsonObject;
  /** Required (CLAUDE.md, "Konvensi"): the same key never sends a second transaction. */
  idempotencyKey: string;
}

export interface EnqueuedChainTx {
  id: string;
  /** False when a transaction with the same idempotency key already existed. */
  created: boolean;
}

/**
 * Adds an outgoing transaction to the `chain_txs` outbox (ADR-005). Pass the transaction that
 * changes the business data, so the row commits with it; the relayer sends it later.
 */
export async function enqueueChainTx(db: Db, input: EnqueueChainTxInput): Promise<EnqueuedChainTx> {
  if (!ADDRESS.test(input.toAddress)) {
    throw new Error('toAddress must be a lowercase 0x-prefixed address');
  }
  if (!FUNCTION_NAME.test(input.functionName)) {
    throw new Error(`Invalid function name "${input.functionName}"`);
  }
  if (input.idempotencyKey === '') {
    throw new Error('A chain transaction needs an idempotency key');
  }

  const inserted = await db
    .insertInto('chain_txs')
    .values({
      chain_id: input.chainId,
      kind: input.kind,
      deal_id: input.dealId ?? null,
      idempotency_key: input.idempotencyKey,
      to_address: input.toAddress,
      function_name: input.functionName,
      args: input.args,
    })
    .onConflict((conflict) => conflict.column('idempotency_key').doNothing())
    .returning('id')
    .executeTakeFirst();
  if (inserted !== undefined) {
    return { id: inserted.id, created: true };
  }

  const existing = await db
    .selectFrom('chain_txs')
    .select('id')
    .where('idempotency_key', '=', input.idempotencyKey)
    .executeTakeFirstOrThrow();
  return { id: existing.id, created: false };
}

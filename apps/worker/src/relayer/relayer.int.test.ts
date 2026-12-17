import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

import {
  bytesToHex,
  createDb,
  enqueueChainTx,
  type ChainTxKind,
  type JsonObject,
} from '@rekberin/db';
import { rekberinEscrowAbi } from '@rekberin/shared';
import { pino } from 'pino';
import type { Hex } from 'viem';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';

import { deployTestChain, type TestChain, type TestWallet } from '../testing/chain.js';
import {
  createSignedDeal,
  deliverDeal,
  fundDeal,
  shipDeal,
  signAttestation,
  type SignedDeal,
} from '../testing/deals.js';
import { waitFor } from '../testing/wait.js';
import { RELAYED_FUNCTIONS, Relayer } from './relayer.js';

const db = createDb({ connectionString: inject('databaseUrl'), applicationName: 'rekberin-test' });
const logger = pino({ level: 'silent' });
const INSPECTION = 120;
const STATE = { delivered: 3, released: 7 } as const;

let chain: TestChain;
let relayer: Relayer;
/** The same key, but it sends a transaction again after 300 ms without a receipt. */
let impatient: Relayer;

beforeAll(async () => {
  chain = await deployTestChain(inject('rpcUrl'));
  // Rows left by earlier test files point at their own escrow; this file starts from none.
  await db.deleteFrom('chain_txs').execute();
  const key = await chain.newAccount();
  const options = { chainId: 31_337, escrowAddress: chain.escrow, confirmations: 1n };
  relayer = new Relayer(db, chain.publicClient, key.account, logger, options);
  impatient = new Relayer(db, chain.publicClient, key.account, logger, {
    ...options,
    bumpAfterMs: 300,
  });
}, 60_000);

afterAll(async () => {
  await db.destroy();
});

type FundedDeal = SignedDeal & { buyer: TestWallet };

async function fundedDeal(): Promise<FundedDeal> {
  const deal = await createSignedDeal(db, chain, { inspection: INSPECTION });
  const buyer = await chain.newAccount();
  await fundDeal(chain, deal, buyer);
  return { ...deal, buyer };
}

/** A delivered deal whose inspection window has passed on the chain's clock. */
async function inspectedDeal(): Promise<FundedDeal> {
  const deal = await fundedDeal();
  await deliverDeal(chain, deal);
  await chain.testClient.increaseTime({ seconds: INSPECTION });
  await chain.testClient.mine({ blocks: 1 });
  return deal;
}

/** Stops block production for `body`, so sent transactions stay in the mempool. */
async function withMiningPaused(body: () => Promise<void>): Promise<void> {
  await chain.testClient.setIntervalMining({ interval: 0 });
  try {
    await body();
  } finally {
    await chain.testClient.setIntervalMining({ interval: 1 });
  }
}

async function enqueue(
  kind: ChainTxKind,
  args: JsonObject,
  overrides: { toAddress?: string; functionName?: string } = {},
): Promise<string> {
  const { id } = await enqueueChainTx(db, {
    chainId: 31_337,
    kind,
    toAddress: overrides.toAddress ?? chain.escrow,
    functionName: overrides.functionName ?? RELAYED_FUNCTIONS[kind],
    args,
    idempotencyKey: `${kind}:${randomUUID()}`,
  });
  return id;
}

async function row(id: string) {
  return db.selectFrom('chain_txs').selectAll().where('id', '=', id).executeTakeFirstOrThrow();
}

async function tickUntil(id: string, status: string, timeoutMs = 20_000) {
  try {
    return await waitFor(
      async () => {
        await relayer.tick();
        const current = await row(id);
        return current.status === status && current;
      },
      { timeoutMs, intervalMs: 250, what: `chain tx ${id} to become ${status}` },
    );
  } catch (error) {
    const last = await row(id);
    throw new Error(`${String(error)}; it is ${last.status}: ${String(last.last_error)}`, {
      cause: error,
    });
  }
}

async function stateOf(deal: SignedDeal): Promise<number> {
  const onchain = await chain.publicClient.readContract({
    address: chain.escrow,
    abi: rekberinEscrowAbi,
    functionName: 'getDeal',
    args: [deal.onchainDealId],
  });
  return onchain.state;
}

function hashOf(bytes: Buffer | null): Hex {
  if (bytes === null) throw new Error('Expected a transaction hash');
  return bytesToHex(bytes);
}

describe('Relayer', () => {
  it('simulates, sends and records the receipt of a signed attestation', async () => {
    const deal = await fundedDeal();
    const trackingHash = await shipDeal(chain, deal);
    const { args } = await signAttestation(chain, deal, trackingHash);
    const id = await enqueue('delivery_attestation', args);

    const confirmed = await tickUntil(id, 'confirmed');

    expect(confirmed).toMatchObject({
      from_address: relayer.address,
      attempts: 1,
      last_error: null,
      replaced_tx_hashes: [],
    });
    expect(confirmed.nonce).not.toBeNull();
    expect(confirmed.confirmed_at).toBeInstanceOf(Date);
    const receipt = await chain.publicClient.getTransactionReceipt({
      hash: hashOf(confirmed.tx_hash),
    });
    expect(receipt.status).toBe('success');
    expect(await stateOf(deal)).toBe(STATE.delivered);
  });

  it('fails a row without sending it when the deal has moved on', async () => {
    const deal = await fundedDeal();
    const id = await enqueue('finalize_inspection', { dealId: deal.onchainDealId });

    await relayer.tick();

    expect(await row(id)).toMatchObject({
      status: 'failed',
      attempts: 0,
      tx_hash: null,
      nonce: null,
      last_error: expect.stringMatching(/^Simulation reverted: InvalidState\(1\)/) as string,
    });
  });

  it('waits while the escrow says it is too early, then sends', async () => {
    const deal = await fundedDeal();
    await deliverDeal(chain, deal);
    const id = await enqueue('finalize_inspection', { dealId: deal.onchainDealId });

    await relayer.tick();
    const waiting = await row(id);
    expect(waiting).toMatchObject({ status: 'pending', attempts: 0, tx_hash: null });
    expect(waiting.last_error).toMatch(/^Too early: TooEarly\(\d+\)$/);
    expect(waiting.next_attempt_at.getTime()).toBeGreaterThan(Date.now() + 30_000);

    await chain.testClient.increaseTime({ seconds: INSPECTION });
    await chain.testClient.mine({ blocks: 1 });
    // Stand-in for the wait: the escrow's clock jumped, the wall clock did not.
    await db
      .updateTable('chain_txs')
      .set({ next_attempt_at: new Date() })
      .where('id', '=', id)
      .execute();
    await tickUntil(id, 'confirmed');

    expect(await stateOf(deal)).toBe(STATE.released);
  });

  it('sends a batch with consecutive nonces', async () => {
    const deals = await Promise.all([fundedDeal(), fundedDeal(), fundedDeal()]);
    const ids: string[] = [];
    for (const deal of deals) {
      const trackingHash = await shipDeal(chain, deal);
      ids.push(
        await enqueue(
          'delivery_attestation',
          (await signAttestation(chain, deal, trackingHash)).args,
        ),
      );
    }

    await relayer.tick();
    const sent = await Promise.all(ids.map(row));
    expect(sent.map((tx) => tx.status)).toEqual(['submitted', 'submitted', 'submitted']);
    const first = Number(sent[0]?.nonce);
    expect(sent.map((tx) => Number(tx.nonce))).toEqual([first, first + 1, first + 2]);

    for (const id of ids) await tickUntil(id, 'confirmed');
    expect(await Promise.all(deals.map(stateOf))).toEqual([3, 3, 3]);
  });

  it('records a transaction that passed simulation but reverted on chain', async () => {
    const deal = await inspectedDeal();
    const id = await enqueue('finalize_inspection', { dealId: deal.onchainDealId });

    await withMiningPaused(async () => {
      await relayer.tick();
      const sent = await chain.publicClient.getTransaction({
        hash: hashOf((await row(id)).tx_hash),
      });
      // The buyer releases in the meantime and outbids the relayer, so the release is mined first.
      await deal.buyer.wallet.writeContract({
        address: chain.escrow,
        abi: rekberinEscrowAbi,
        functionName: 'release',
        args: [deal.onchainDealId],
        gas: 300_000n,
        maxFeePerGas: (sent.maxFeePerGas ?? 0n) * 2n,
        maxPriorityFeePerGas: (sent.maxPriorityFeePerGas ?? 0n) * 2n + 1n,
      });
    });
    const reverted = await tickUntil(id, 'reverted');

    expect(reverted.last_error).toMatch(/^Reverted in block \d+$/);
    expect(reverted.confirmed_at).toBeInstanceOf(Date);
    expect(await stateOf(deal)).toBe(STATE.released);
  });

  it('sends a stuck transaction again with the same nonce and higher fees', async () => {
    const deal = await fundedDeal();
    const trackingHash = await shipDeal(chain, deal);
    const { args } = await signAttestation(chain, deal, trackingHash);

    const id = await enqueue('delivery_attestation', args);
    let replaced: Hex | undefined;
    let replacement: Hex | undefined;

    await withMiningPaused(async () => {
      await impatient.tick();
      replaced = hashOf((await row(id)).tx_hash);
      const before = await chain.publicClient.getTransaction({ hash: replaced });

      await delay(400);
      await impatient.tick();
      const bumped = await row(id);
      replacement = hashOf(bumped.tx_hash);
      expect(bumped).toMatchObject({ status: 'submitted', attempts: 2 });
      expect(bumped.replaced_tx_hashes.map((hash) => bytesToHex(hash))).toEqual([replaced]);
      const after = await chain.publicClient.getTransaction({ hash: replacement });
      expect(after.nonce).toBe(before.nonce);
      expect(after.maxFeePerGas).toBeGreaterThanOrEqual(
        ((before.maxFeePerGas ?? 0n) * 120n) / 100n,
      );
      expect(after.maxPriorityFeePerGas).toBeGreaterThan(before.maxPriorityFeePerGas ?? 0n);
      // No third copy while the restarted miner picks this one up.
      await db
        .updateTable('chain_txs')
        .set({ next_attempt_at: new Date(Date.now() + 3_600_000) })
        .where('id', '=', id)
        .execute();
    });

    const confirmed = await tickUntil(id, 'confirmed');
    expect(hashOf(confirmed.tx_hash)).toBe(replacement);
    expect(confirmed.replaced_tx_hashes.map((hash) => bytesToHex(hash))).toEqual([replaced]);
    expect(await stateOf(deal)).toBe(STATE.delivered);
  });

  it('refuses rows it may not send', async () => {
    const dealId = `0x${'11'.repeat(32)}`;
    const otherContract = await enqueue(
      'finalize_inspection',
      { dealId },
      { toAddress: chain.midr },
    );
    const otherFunction = await enqueue(
      'finalize_inspection',
      { dealId },
      { functionName: 'release' },
    );
    const badArgs = await enqueue('finalize_inspection', { dealId: '0x1234' });

    await relayer.tick();

    expect(await row(otherContract)).toMatchObject({
      status: 'failed',
      last_error: `Refused: ${chain.midr} is not the escrow`,
    });
    expect(await row(otherFunction)).toMatchObject({
      status: 'failed',
      last_error: 'Refused: a finalize_inspection row may not call release',
    });
    expect(await row(badArgs)).toMatchObject({
      status: 'failed',
      last_error: 'dealId: expected 32 bytes',
      tx_hash: null,
    });
  });
});

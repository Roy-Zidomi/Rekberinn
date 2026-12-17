import { randomBytes } from 'node:crypto';

import { createDb, sql, type DealStatus } from '@rekberin/db';
import {
  rekberinDomain,
  rekberinEscrowAbi,
  rekberinTypedData,
  type RulingMessage,
} from '@rekberin/shared';
import { pino } from 'pino';
import { toHex } from 'viem';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';

import { DealProjector } from '../indexer/projector.js';
import { Indexer } from '../indexer/indexer.js';
import { Poller } from '../poller.js';
import { Relayer } from '../relayer/relayer.js';
import { JobRunner } from '../runner/runner.js';
import { deployTestChain, DEMO_PARAMS, type TestChain, type TestWallet } from '../testing/chain.js';
import {
  createSignedDeal,
  deliverDeal,
  fundDeal,
  insertUser,
  type SignedDeal,
} from '../testing/deals.js';
import { waitFor } from '../testing/wait.js';
import { Keeper, keeperSchedule, keeperScanQueue } from './keeper.js';

const db = createDb({ connectionString: inject('databaseUrl'), applicationName: 'rekberin-test' });
const logger = pino({ level: 'silent' });
const INSPECTION = 120;
const SHIP = 120;

let chain: TestChain;
let indexer: Indexer;
let relayer: Relayer;
let keeper: Keeper;

beforeAll(async () => {
  chain = await deployTestChain(inject('rpcUrl'));
  // Rows left by earlier test files point at their own escrow; this file starts from none.
  await db.deleteFrom('chain_txs').execute();
  const config = { chainId: 31_337, escrowAddress: chain.escrow };
  const projector = new DealProjector(db, logger, { ...config, evidenceWindowSec: 180 });
  indexer = new Indexer(db, chain.publicClient, projector, logger, {
    ...config,
    startBlock: chain.startBlock,
    confirmations: 1,
  });
  const relayerKey = await chain.newAccount();
  relayer = new Relayer(db, chain.publicClient, relayerKey.account, logger, {
    ...config,
    confirmations: 1,
  });
  keeper = new Keeper(db, chain.publicClient, logger, config);
}, 60_000);

afterAll(async () => {
  await db.destroy();
});

type FundedDeal = SignedDeal & { buyer: TestWallet; buyerId: string };

async function fundedDeal(): Promise<FundedDeal> {
  const deal = await createSignedDeal(db, chain, { ship: SHIP, inspection: INSPECTION });
  const buyer = await chain.newAccount();
  const buyerId = await insertUser(db, buyer.address);
  await fundDeal(chain, deal, buyer);
  return { ...deal, buyer, buyerId };
}

/** Moves the chain's clock and mines a block, so calls and the keeper see the new time. */
async function advance(seconds: number): Promise<void> {
  await chain.testClient.increaseTime({ seconds });
  await chain.testClient.mine({ blocks: 1 });
}

async function dealRow(id: string) {
  return db.selectFrom('deals').selectAll().where('id', '=', id).executeTakeFirstOrThrow();
}

async function chainTxsOf(dealId: string) {
  return db.selectFrom('chain_txs').selectAll().where('deal_id', '=', dealId).execute();
}

/** Waits for the deal's projection, ticking the indexer unless a poller already runs it. */
async function statusReached(dealId: string, status: DealStatus, tick = true) {
  return waitFor(
    async () => {
      if (tick) await indexer.tick();
      const deal = await dealRow(dealId);
      return deal.status === status && deal;
    },
    { timeoutMs: 30_000, intervalMs: 250, what: `deal ${dealId} to be ${status}` },
  );
}

async function relayAll(dealId: string): Promise<void> {
  await waitFor(
    async () => {
      await relayer.tick();
      const txs = await chainTxsOf(dealId);
      return txs.every((tx) => tx.status === 'confirmed') && txs;
    },
    { timeoutMs: 20_000, intervalMs: 250, what: `chain txs of deal ${dealId} to confirm` },
  );
}

/** Delivers the deal, has the buyer dispute it and Wasit rule on it, directly on chain. */
async function ruledDeal(escalate: boolean): Promise<FundedDeal> {
  const deal = await fundedDeal();
  await deliverDeal(chain, deal);
  await chain.confirm(
    await deal.buyer.wallet.writeContract({
      address: chain.escrow,
      abi: rekberinEscrowAbi,
      functionName: 'openDispute',
      args: [deal.onchainDealId, toHex(randomBytes(32))],
    }),
  );
  const ruling: RulingMessage = {
    dealId: deal.onchainDealId,
    buyerBps: escalate ? 0 : 7_500,
    escalate,
    rulingHash: toHex(randomBytes(32)),
    deadline: (await chain.now()) + 3_600n,
  };
  const signature = await chain.wasit.wallet.signTypedData(
    rekberinTypedData(rekberinDomain(31_337, chain.escrow), 'Ruling', ruling),
  );
  await chain.confirm(
    await chain.wasit.wallet.writeContract({
      address: chain.escrow,
      abi: rekberinEscrowAbi,
      functionName: 'submitRuling',
      args: [ruling, signature],
    }),
  );
  return deal;
}

describe('Keeper', () => {
  it('sends finalizeAfterInspection by itself once the chain clock passes the window', async () => {
    const runner = new JobRunner(db, logger, {
      queues: [keeperScanQueue(keeper)],
      schedules: [keeperSchedule(1_000)],
      pollIntervalMs: 200,
    });
    const pollers = [
      new Poller('indexer', logger, {
        tick: async () => !(await indexer.tick()).caughtUp,
        intervalMs: 250,
      }),
      new Poller('relayer', logger, { tick: () => relayer.tick(), intervalMs: 250 }),
    ];
    runner.start();
    for (const poller of pollers) poller.start();
    try {
      const deal = await fundedDeal();
      await deliverDeal(chain, deal);
      await statusReached(deal.id, 'delivered', false);

      // Scans that start now see the deal delivered and its window still open.
      const since = new Date();
      await waitFor(
        async () => {
          const { count } = await db
            .selectFrom('jobs')
            .select((eb) => eb.fn.countAll<string>().as('count'))
            .where('queue', '=', 'keeper.scan')
            .where('status', '=', 'succeeded')
            .where('run_at', '>=', since)
            .executeTakeFirstOrThrow();
          return Number(count) >= 2;
        },
        { timeoutMs: 10_000, what: 'two keeper scans' },
      );
      expect(await chainTxsOf(deal.id)).toEqual([]);

      await advance(INSPECTION);
      const movedAt = Date.now();
      await statusReached(deal.id, 'released', false);
      const latency = Date.now() - movedAt;

      expect(await chainTxsOf(deal.id)).toMatchObject([
        {
          kind: 'finalize_inspection',
          function_name: 'finalizeAfterInspection',
          idempotency_key: `finalize_inspection:${deal.id}`,
          status: 'confirmed',
          args: { dealId: deal.onchainDealId },
        },
      ]);
      // eslint-disable-next-line no-console -- the phase report quotes this timing
      console.info(
        `finalizeAfterInspection sent and projected ${String(latency)} ms after the clock moved`,
      );
    } finally {
      await Promise.all([runner.stop(), ...pollers.map((poller) => poller.stop())]);
    }
  });

  it('finalizes a Wasit ruling once the appeal window has passed', async () => {
    const deal = await ruledDeal(false);
    await statusReached(deal.id, 'ruled');

    expect((await keeper.scan()).queued).toEqual({});
    await advance(DEMO_PARAMS.appealWindow);
    expect((await keeper.scan()).queued).toEqual({ finalize_ruling: 1 });
    expect((await keeper.scan()).queued).toEqual({});

    await relayAll(deal.id);
    const resolved = await statusReached(deal.id, 'resolved');
    expect(resolved.final_buyer_bps).toBe(7_500);
    expect(await chainTxsOf(deal.id)).toMatchObject([
      { kind: 'finalize_ruling', idempotency_key: `finalize_ruling:${deal.id}` },
    ]);
  });

  it('splits 50:50 when the panel runs out of time', async () => {
    const deal = await ruledDeal(true);
    await statusReached(deal.id, 'panel_review');

    expect((await keeper.scan()).queued).toEqual({});
    await advance(DEMO_PARAMS.panelTimeout);
    expect((await keeper.scan()).queued).toEqual({ force_split: 1 });

    await relayAll(deal.id);
    const resolved = await statusReached(deal.id, 'resolved');
    expect(resolved.final_buyer_bps).toBe(5_000);
    expect(await chainTxsOf(deal.id)).toMatchObject([
      { kind: 'force_split', idempotency_key: `force_split:${deal.id}` },
    ]);
  });

  it('only notifies, once, when the seller misses the ship window', async () => {
    const deal = await fundedDeal();
    await statusReached(deal.id, 'funded');

    expect((await keeper.scan()).shipWindowNotices).toBe(0);
    await advance(SHIP);
    const first = await keeper.scan();
    const second = await keeper.scan();

    expect(first).toMatchObject({ shipWindowNotices: 2, queued: {} });
    expect(second.shipWindowNotices).toBe(0);
    const jobs = await db
      .selectFrom('jobs')
      .select(['queue', 'payload'])
      .where(sql<boolean>`payload->>'dealId' = ${deal.id}`)
      .where(sql<boolean>`payload->>'template' = 'deal.ship_window_passed'`)
      .orderBy(sql`payload->>'userId'`)
      .execute();
    expect(jobs.map((job) => job.payload)).toEqual(
      [deal.buyerId, deal.sellerId].sort().map((userId) => ({
        userId,
        template: 'deal.ship_window_passed',
        dealId: deal.id,
        params: {},
      })),
    );
    expect(await chainTxsOf(deal.id)).toEqual([]);
    expect((await dealRow(deal.id)).status).toBe('funded');
  });
});

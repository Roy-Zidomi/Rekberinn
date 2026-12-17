import { setTimeout as delay } from 'node:timers/promises';

import { bytesToHex, createDb, hexToBytes, sql, type Db } from '@rekberin/db';
import { pino } from 'pino';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';

import { Poller } from '../poller.js';
import { deployTestChain, type TestChain } from '../testing/chain.js';
import { createSignedDeal, fundDeal, insertUser, type SignedDeal } from '../testing/deals.js';
import { waitFor } from '../testing/wait.js';
import { Indexer, type IndexerTick } from './indexer.js';
import { DealProjector } from './projector.js';

const logger = pino({ level: 'silent' });

describe('indexer', () => {
  let db: Db;
  let chain: TestChain;
  let indexer: Indexer;
  let projector: DealProjector;

  beforeAll(async () => {
    db = createDb({ connectionString: inject('databaseUrl') });
    chain = await deployTestChain(inject('rpcUrl'));
    projector = new DealProjector(db, logger, {
      chainId: 31_337,
      escrowAddress: chain.escrow,
      evidenceWindowSec: 180,
    });
    indexer = new Indexer(db, chain.publicClient, projector, logger, {
      chainId: 31_337,
      escrowAddress: chain.escrow,
      startBlock: chain.startBlock,
      confirmations: 1,
    });
  }, 60_000);

  afterAll(async () => {
    await db.destroy();
  });

  async function dealRow(id: string) {
    return db.selectFrom('deals').selectAll().where('id', '=', id).executeTakeFirstOrThrow();
  }

  async function eventsOf(deal: SignedDeal) {
    return db
      .selectFrom('chain_events')
      .select(['id', 'event_name', 'block_number', 'block_hash', 'removed', 'applied_at'])
      .where('onchain_deal_id', '=', hexToBytes(deal.onchainDealId))
      .orderBy('id')
      .execute();
  }

  async function jobKeysOf(dealId: string): Promise<string[]> {
    const jobs = await db
      .selectFrom('jobs')
      .select('idempotency_key')
      .where('idempotency_key', 'like', `%${dealId}%`)
      .orderBy('idempotency_key')
      .execute();
    return jobs.map((job) => job.idempotency_key ?? '');
  }

  /** Ticks until `done` holds, the way the worker's poller would. */
  async function tickUntil(
    done: (tick: IndexerTick) => boolean | Promise<boolean>,
    what: string,
  ): Promise<IndexerTick> {
    return waitFor(
      async () => {
        const tick = await indexer.tick();
        return (await done(tick)) && tick;
      },
      { timeoutMs: 30_000, intervalMs: 250, what },
    );
  }

  it('shows a deal funded through viem as funded within 30 seconds', async () => {
    const deal = await createSignedDeal(db, chain);
    const buyer = await chain.newAccount();
    const buyerId = await insertUser(db, buyer.address);
    const poller = new Poller('indexer', logger, {
      intervalMs: 500,
      tick: async () => !(await indexer.tick()).caughtUp,
    });
    poller.start();
    try {
      const { blockNumber } = await fundDeal(chain, deal, buyer);
      const confirmedAt = Date.now();
      const funded = await waitFor(
        async () => {
          const row = await dealRow(deal.id);
          return row.status === 'funded' && row;
        },
        { timeoutMs: 30_000, intervalMs: 100, what: 'the deal to show as funded' },
      );
      const latencyMs = Date.now() - confirmedAt;
      // eslint-disable-next-line no-console -- the latency is part of the phase 3 report
      console.info(
        `DealFunded in block ${String(blockNumber)} projected after ${String(latencyMs)} ms`,
      );
      expect(latencyMs).toBeLessThanOrEqual(30_000);

      const block = await chain.publicClient.getBlock({ blockNumber });
      expect(funded).toMatchObject({
        status: 'funded',
        buyer_address: buyer.address,
        buyer_id: buyerId,
        fee_bps: 100,
        funded_at: new Date(Number(block.timestamp) * 1_000),
        shipped_at: null,
        closed_at: null,
      });
      const [event] = await eventsOf(deal);
      expect(funded.last_event_id).toBe(event?.id);
      expect(event?.applied_at).toBeInstanceOf(Date);
      expect(await jobKeysOf(deal.id)).toEqual(
        [
          `notify.send:deal.funded:${deal.id}:${buyerId}`,
          `notify.send:deal.funded:${deal.id}:${deal.sellerId}`,
        ].sort(),
      );
    } finally {
      await poller.stop();
    }
  });

  it('gives the same result when the same event is read and applied twice', async () => {
    const deal = await createSignedDeal(db, chain);
    const buyer = await chain.newAccount();
    await insertUser(db, buyer.address);
    const { blockNumber } = await fundDeal(chain, deal, buyer);
    await tickUntil(async () => (await dealRow(deal.id)).status === 'funded', 'the funding');
    await tickUntil((tick) => tick.caughtUp, 'the indexer to catch up');
    const before = {
      deal: await dealRow(deal.id),
      events: await eventsOf(deal),
      jobs: await jobKeysOf(deal.id),
    };

    // Read the funding block again by moving the cursor back before it.
    const previous = await chain.publicClient.getBlock({ blockNumber: blockNumber - 1n });
    await db
      .updateTable('chain_cursors')
      .set({
        last_block: (blockNumber - 1n).toString(),
        last_block_hash: hexToBytes(previous.hash),
      })
      .where('contract_address', '=', chain.escrow)
      .execute();
    const replay = await indexer.tick();
    expect(replay.range?.from).toBe(blockNumber);
    expect(replay.stored).toBe(0);
    await tickUntil((tick) => tick.caughtUp, 'the indexer to catch up again');

    // And apply it again: the projection starts from the same events and lands on the same row.
    await db
      .updateTable('chain_events')
      .set({ applied_at: null })
      .where('onchain_deal_id', '=', hexToBytes(deal.onchainDealId))
      .execute();
    await expect(projector.projectPending()).resolves.toBeGreaterThanOrEqual(1);

    const after = {
      deal: await dealRow(deal.id),
      events: await eventsOf(deal),
      jobs: await jobKeysOf(deal.id),
    };
    const { updated_at: _updatedBefore, ...dealBefore } = before.deal;
    const { updated_at: _updatedAfter, ...dealAfter } = after.deal;
    expect(dealAfter).toEqual(dealBefore);
    expect(after.events.map(({ applied_at: _applied, ...event }) => event)).toEqual(
      before.events.map(({ applied_at: _applied, ...event }) => event),
    );
    expect(after.jobs).toEqual(before.jobs);
  });

  it('marks the events of a reorged block removed and projects the deal again', async () => {
    const deal = await createSignedDeal(db, chain);
    await tickUntil((tick) => tick.caughtUp, 'the indexer to catch up');
    const snapshot = await chain.testClient.snapshot();

    const first = await fundDeal(chain, deal, await chain.newAccount());
    await tickUntil(async () => (await dealRow(deal.id)).status === 'funded', 'the funding');
    const [funding] = await eventsOf(deal);
    expect(funding).toMatchObject({ event_name: 'DealFunded', removed: false });

    // Back to before the payment. Anvil keeps mining a block a second, so the blocks that
    // replace the old ones have other hashes, and none of them holds the payment.
    await chain.testClient.revert({ id: snapshot });
    const reorg = await tickUntil((tick) => tick.reorg !== undefined, 'the reorg to be seen');
    expect(reorg.reorg?.removed).toBeGreaterThanOrEqual(1);
    expect(reorg.reorg?.fromBlock).toBeLessThanOrEqual(first.blockNumber);

    const [removed] = await eventsOf(deal);
    expect(removed).toMatchObject({ id: funding?.id, removed: true });
    expect(await dealRow(deal.id)).toMatchObject({
      status: 'awaiting_payment',
      buyer_address: null,
      buyer_id: null,
      fee_bps: null,
      funded_at: null,
      last_event_id: null,
    });

    // The new chain goes on, and the offer can still be paid on it.
    await tickUntil((tick) => tick.caughtUp, 'the indexer to catch up after the reorg');
    const secondBuyer = await chain.newAccount();
    const second = await fundDeal(chain, deal, secondBuyer);
    await tickUntil(async () => (await dealRow(deal.id)).status === 'funded', 'the new funding');
    const events = await eventsOf(deal);
    expect(events.map((event) => event.removed)).toEqual([true, false]);
    expect(Number(events[1]?.block_number)).toBe(Number(second.blockNumber));
    const block = await chain.publicClient.getBlock({ blockNumber: second.blockNumber });
    expect(bytesToHex(events[1]?.block_hash ?? Buffer.alloc(0))).toBe(block.hash);
    expect(await dealRow(deal.id)).toMatchObject({
      status: 'funded',
      buyer_address: secondBuyer.address,
      last_event_id: events[1]?.id,
    });
  });

  it('projects a payment even after the offer was marked expired', async () => {
    // A payment mined right at the offer's expiry can be indexed after offer.expire has run.
    await tickUntil((tick) => tick.caughtUp, 'the indexer to catch up');
    const deal = await createSignedDeal(db, chain);
    const { blockNumber } = await fundDeal(chain, deal, await chain.newAccount());
    await db.updateTable('deals').set({ status: 'expired' }).where('id', '=', deal.id).execute();

    await tickUntil(
      async () => (await dealRow(deal.id)).status === 'funded',
      `DealFunded of block ${String(blockNumber)} over the expired offer`,
    );
    expect((await dealRow(deal.id)).funded_at).toBeInstanceOf(Date);
  });

  it('keeps the cursor on the confirmed head and its hash', async () => {
    await tickUntil((tick) => tick.caughtUp, 'the indexer to catch up');
    await delay(1_100);
    await tickUntil((tick) => tick.caughtUp, 'the indexer to catch up again');
    const cursor = await db
      .selectFrom('chain_cursors')
      .select(['last_block', 'last_block_hash'])
      .where('contract_address', '=', chain.escrow)
      .executeTakeFirstOrThrow();
    const latest = await chain.publicClient.getBlockNumber({ cacheTime: 0 });
    const cursorBlock = BigInt(cursor.last_block);
    expect(cursorBlock).toBeLessThan(latest);
    const block = await chain.publicClient.getBlock({ blockNumber: cursorBlock });
    expect(bytesToHex(cursor.last_block_hash)).toBe(block.hash);
    const lag = await sql<{
      n: string;
    }>`SELECT count(*) AS n FROM chain_events WHERE applied_at IS NULL AND NOT removed`.execute(db);
    expect(lag.rows[0]?.n).toBe('0');
  });
});

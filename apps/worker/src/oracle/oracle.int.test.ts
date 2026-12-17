import { randomBytes, randomInt, randomUUID } from 'node:crypto';

import { createDb, sql, type DealStatus } from '@rekberin/db';
import { rekberinEscrowAbi } from '@rekberin/shared';
import { pino } from 'pino';
import { toHex, type Hex } from 'viem';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';

import { DealProjector } from '../indexer/projector.js';
import { Indexer } from '../indexer/indexer.js';
import { Keeper, keeperScanQueue, keeperSchedule } from '../keeper/keeper.js';
import { Poller } from '../poller.js';
import { Relayer } from '../relayer/relayer.js';
import { JobRunner } from '../runner/runner.js';
import { deployTestChain, type TestChain, type TestWallet } from '../testing/chain.js';
import {
  createSignedDeal,
  fundDeal,
  insertUser,
  registerShipment,
  shipDeal,
  type SignedDeal,
} from '../testing/deals.js';
import { waitFor } from '../testing/wait.js';
import { CourierUnavailableError, type CourierProvider, type TrackingResult } from './courier.js';
import { MockCourierProvider } from './mock-courier.js';
import { Oracle, oracleFollowUpKey, oracleTrackQueue, type OracleOptions } from './oracle.js';

const db = createDb({ connectionString: inject('databaseUrl'), applicationName: 'rekberin-test' });
const logger = pino({ level: 'silent' });
const encryptionKey = randomBytes(32);
const SHIP = 120;
const DELIVERY = 300;
const INSPECTION = 120;

let chain: TestChain;
let indexer: Indexer;
let relayer: Relayer;
let keeper: Keeper;
let options: OracleOptions;
let oracle: Oracle;
/** The demo courier's clock: the tests move it instead of waiting a minute for a parcel. */
let courierNow = Date.now();

beforeAll(async () => {
  chain = await deployTestChain(inject('rpcUrl'));
  // Rows left by earlier test files point at their own escrow; this file starts from none.
  await db.deleteFrom('chain_txs').execute();
  await db.deleteFrom('jobs').where('queue', '=', 'oracle.track').execute();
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
  options = { ...config, trackingIntervalSec: 1, encryptionKey };
  const courier = new MockCourierProvider({ now: () => new Date(courierNow) });
  oracle = oracleWith(courier);
}, 60_000);

afterAll(async () => {
  await db.destroy();
});

function oracleWith(courier: CourierProvider): Oracle {
  return new Oracle(db, chain.publicClient, chain.oracle.account, courier, logger, options);
}

/** A courier that always gives the same answer, or is always down. */
function stubCourier(answer: TrackingResult | CourierUnavailableError): CourierProvider {
  return {
    name: 'stub',
    track: () =>
      answer instanceof CourierUnavailableError ? Promise.reject(answer) : Promise.resolve(answer),
  };
}

type ShippedDeal = SignedDeal & { buyer: TestWallet; trackingHash: Hex };

/** A funded deal whose seller registered `trackingNumber` at JNE, then shipped it on chain. */
async function shippedDeal(trackingNumber: string, destinationCity?: string): Promise<ShippedDeal> {
  const deal = await createSignedDeal(db, chain, {
    ship: SHIP,
    delivery: DELIVERY,
    inspection: INSPECTION,
  });
  const buyer = await chain.newAccount();
  await insertUser(db, buyer.address);
  await fundDeal(chain, deal, buyer);
  const trackingHash = await registerShipment(db, deal, {
    courierCode: 'jne',
    trackingNumber,
    encryptionKey,
    ...(destinationCity === undefined ? {} : { destinationCity }),
  });
  await shipDeal(chain, deal, trackingHash);
  return { ...deal, buyer, trackingHash };
}

/** A tracking number no other test uses, so the demo courier sees a new parcel. */
function resi(prefix: 'DEMO-OK' | 'DEMO-LOST' | 'DEMO-INVALID'): string {
  return `${prefix}-${String(randomInt(1_000_000_000))}`;
}

/** Moves the chain's clock and mines a block, so calls and the keeper see the new time. */
async function advance(seconds: number): Promise<void> {
  await chain.testClient.increaseTime({ seconds });
  await chain.testClient.mine({ blocks: 1 });
}

async function dealRow(id: string) {
  return db.selectFrom('deals').selectAll().where('id', '=', id).executeTakeFirstOrThrow();
}

async function shipmentOf(dealId: string) {
  return db
    .selectFrom('shipments')
    .selectAll()
    .where('deal_id', '=', dealId)
    .executeTakeFirstOrThrow();
}

async function eventsOf(dealId: string) {
  return db
    .selectFrom('shipment_events')
    .innerJoin('shipments', 'shipments.id', 'shipment_events.shipment_id')
    .select(['shipment_events.occurred_at', 'shipment_events.status_text'])
    .where('shipments.deal_id', '=', dealId)
    .orderBy('shipment_events.occurred_at')
    .execute();
}

async function chainTxsOf(dealId: string) {
  return db
    .selectFrom('chain_txs')
    .selectAll()
    .where('deal_id', '=', dealId)
    .orderBy('created_at')
    .execute();
}

async function trackJobsOf(dealId: string, statuses: ('queued' | 'running')[]) {
  return db
    .selectFrom('jobs')
    .selectAll()
    .where('queue', '=', 'oracle.track')
    .where('status', 'in', statuses)
    .where(sql<string>`payload->>'dealId'`, '=', dealId)
    .execute();
}

/** Waits for the deal's projection, ticking the indexer unless a poller already runs it. */
async function statusReached(dealId: string, status: DealStatus, tick: boolean) {
  return waitFor(
    async () => {
      if (tick) await indexer.tick();
      const deal = await dealRow(dealId);
      return deal.status === status && deal;
    },
    { timeoutMs: 30_000, intervalMs: 250, what: `deal ${dealId} to be ${status}` },
  );
}

/** Runs `work` with the worker's oracle, keeper, indexer and relayer going, as main.ts does. */
async function withWorker<T>(work: () => Promise<T>): Promise<T> {
  const runner = new JobRunner(db, logger, {
    queues: [oracleTrackQueue(oracle), keeperScanQueue(keeper)],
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
    return await work();
  } finally {
    await Promise.all([runner.stop(), ...pollers.map((poller) => poller.stop())]);
  }
}

describe('oracle.track with the demo courier', () => {
  it('attests a DEMO-OK parcel once it arrives, and the keeper releases after the inspection', async () => {
    await withWorker(async () => {
      const deal = await shippedDeal(resi('DEMO-OK'));
      const firstSeen = courierNow;
      await statusReached(deal.id, 'shipped', false);

      // The first check finds the parcel on its way and queues the next one.
      await waitFor(async () => (await eventsOf(deal.id)).length > 0, {
        timeoutMs: 10_000,
        what: 'the first courier event',
      });
      expect((await shipmentOf(deal.id)).attested_at).toBeNull();
      expect(await chainTxsOf(deal.id)).toEqual([]);

      courierNow += 60_000;
      await statusReached(deal.id, 'delivered', false);

      const shipment = await shipmentOf(deal.id);
      expect(shipment.status).toBe('delivered');
      expect(shipment.attested_at).not.toBeNull();
      expect(shipment.delivered_at).toEqual(new Date(firstSeen + 60_000));
      expect((await eventsOf(deal.id)).map((event) => event.status_text)).toEqual([
        'Paket diterima di gerai pengirim',
        'Paket diproses di gudang sortir',
        'Paket dibawa kurir ke alamat tujuan',
        'Paket diterima oleh penerima',
      ]);
      const [attestation] = await chainTxsOf(deal.id);
      expect(attestation).toMatchObject({
        kind: 'delivery_attestation',
        function_name: 'submitDeliveryAttestation',
        status: 'confirmed',
        idempotency_key: `delivery_attestation:${deal.id}`,
      });
      expect(attestation?.args).toMatchObject({
        a: {
          dealId: deal.onchainDealId,
          trackingHash: deal.trackingHash,
          status: 1,
          observedAt: String(Math.floor((firstSeen + 60_000) / 1_000)),
        },
      });
      const audit = await db
        .selectFrom('audit_logs')
        .selectAll()
        .where('entity_id', '=', deal.id)
        .where('action', '=', 'shipment.attested')
        .executeTakeFirstOrThrow();
      expect(audit).toMatchObject({ actor_kind: 'oracle', actor_user_id: null });
      expect(JSON.stringify(audit.data)).not.toMatch(/DEMO-OK/);
      // No check after the attestation.
      expect(await trackJobsOf(deal.id, ['queued'])).toEqual([]);

      await advance(INSPECTION);
      await statusReached(deal.id, 'released', false);
      expect((await chainTxsOf(deal.id)).map((tx) => [tx.kind, tx.status])).toEqual([
        ['delivery_attestation', 'confirmed'],
        ['finalize_inspection', 'confirmed'],
      ]);

      // "Paket sampai" and "dana cair" reach the parties through the notifier.
      const notices = await db
        .selectFrom('jobs')
        .select(sql<string>`payload->>'template'`.as('template'))
        .where('queue', '=', 'notify.send')
        .where(sql<string>`payload->>'dealId'`, '=', deal.id)
        .execute();
      expect(notices.map((notice) => notice.template)).toEqual(
        expect.arrayContaining(['deal.delivered', 'deal.released']),
      );
    });
  });

  it('opens a dispute over a DEMO-INVALID resi, with the reason invalid_shipment', async () => {
    await withWorker(async () => {
      const deal = await shippedDeal(resi('DEMO-INVALID'));
      await statusReached(deal.id, 'disputed', false);

      const dispute = await db
        .selectFrom('disputes')
        .selectAll()
        .where('deal_id', '=', deal.id)
        .executeTakeFirstOrThrow();
      expect(dispute.reason).toBe('invalid_shipment');
      expect(dispute.opened_by_user_id).toBeNull();
      expect((await shipmentOf(deal.id)).status).toBe('invalid');
      const [attestation] = await chainTxsOf(deal.id);
      expect(attestation).toMatchObject({ kind: 'delivery_attestation', status: 'confirmed' });
      expect(attestation?.args).toMatchObject({ a: { status: 2 } });
      const onchain = await chain.publicClient.readContract({
        address: chain.escrow,
        abi: rekberinEscrowAbi,
        functionName: 'getDeal',
        args: [deal.onchainDealId],
      });
      expect(onchain.state).toBe(4); // Disputed
    });
  });

  it('never attests a DEMO-LOST parcel; the buyer disputes once the delivery window has passed', async () => {
    await withWorker(async () => {
      const deal = await shippedDeal(resi('DEMO-LOST'));
      await statusReached(deal.id, 'shipped', false);
      await waitFor(async () => (await eventsOf(deal.id)).length > 0, {
        timeoutMs: 10_000,
        what: 'the first courier event',
      });
      // An hour later the parcel still sits at the sorting hub.
      courierNow += 3_600_000;
      await waitFor(async () => (await eventsOf(deal.id)).length === 2, {
        timeoutMs: 10_000,
        what: 'the sorting hub event',
      });

      const openDispute = {
        account: deal.buyer.account,
        address: chain.escrow,
        abi: rekberinEscrowAbi,
        functionName: 'openDispute',
        args: [deal.onchainDealId, toHex(randomBytes(32))],
      } as const;
      await expect(chain.publicClient.simulateContract(openDispute)).rejects.toThrow(/TooEarly/);

      await advance(DELIVERY);
      await chain.confirm(await deal.buyer.wallet.writeContract(openDispute));
      await statusReached(deal.id, 'disputed', false);

      // The check after the dispute finds the deal moved on and queues no other.
      await waitFor(async () => (await trackJobsOf(deal.id, ['queued', 'running'])).length === 0, {
        timeoutMs: 10_000,
        what: 'tracking to stop',
      });
      expect((await shipmentOf(deal.id)).attested_at).toBeNull();
      expect(await chainTxsOf(deal.id)).toEqual([]);
    });
  });
});

describe('oracle.track checks', () => {
  /** A shipped deal the indexer has seen, with the job it queued for the oracle removed. */
  async function indexedDeal(trackingNumber: string, destinationCity?: string) {
    const deal = await shippedDeal(trackingNumber, destinationCity);
    await statusReached(deal.id, 'shipped', true);
    await db
      .deleteFrom('jobs')
      .where('queue', '=', 'oracle.track')
      .where(sql<string>`payload->>'dealId'`, '=', deal.id)
      .execute();
    return deal;
  }

  const context = () => ({ jobId: randomUUID(), traceParent: null });

  it('marks a parcel bound for another city than the seller entered invalid', async () => {
    const deal = await indexedDeal('JP1234567890', 'Surabaya');
    const sidoarjo = stubCourier({
      status: 'in_transit',
      destinationCity: 'SIDOARJO, WARU',
      events: [],
    });
    expect(await oracleWith(sidoarjo).track(deal.id, context())).toBe('attested');

    const [attestation] = await chainTxsOf(deal.id);
    expect(attestation?.args).toMatchObject({ a: { status: 2 } });
    const audit = await db
      .selectFrom('audit_logs')
      .select('data')
      .where('entity_id', '=', deal.id)
      .where('action', '=', 'shipment.attested')
      .executeTakeFirstOrThrow();
    expect(audit.data).toMatchObject({ status: 'invalid', reason: 'destination_mismatch' });
  });

  it('marks a waybill created before the funding invalid', async () => {
    const deal = await indexedDeal('JP2234567890');
    const { funded_at: fundedAt } = await dealRow(deal.id);
    if (fundedAt === null) throw new Error('the deal is not funded');
    const old = stubCourier({
      status: 'delivered',
      createdAt: new Date(fundedAt.getTime() - 86_400_000),
      deliveredAt: new Date(fundedAt.getTime() - 3_600_000),
      events: [],
    });
    expect(await oracleWith(old).track(deal.id, context())).toBe('attested');
    const [attestation] = await chainTxsOf(deal.id);
    expect(attestation?.args).toMatchObject({ a: { status: 2 } });
  });

  it('checks again later when the courier is down', async () => {
    const deal = await indexedDeal('JP3234567890');
    const down = stubCourier(new CourierUnavailableError('HTTP 503'));
    const job = context();
    expect(await oracleWith(down).track(deal.id, job)).toBe('courier_unavailable');

    const [next] = await trackJobsOf(deal.id, ['queued']);
    expect(next?.idempotency_key).toBe(oracleFollowUpKey(deal.id, job.jobId));
    expect((await shipmentOf(deal.id)).next_check_at).toEqual(next?.run_at);
    // A retry of the same job queues nothing more.
    expect(await oracleWith(down).track(deal.id, job)).toBe('courier_unavailable');
    expect(await trackJobsOf(deal.id, ['queued'])).toHaveLength(1);
  });

  it('does not track a resi other than the one shipped on chain', async () => {
    const deal = await createSignedDeal(db, chain, { delivery: DELIVERY });
    const buyer = await chain.newAccount();
    await insertUser(db, buyer.address);
    await fundDeal(chain, deal, buyer);
    await registerShipment(db, deal, {
      courierCode: 'jne',
      trackingNumber: resi('DEMO-OK'),
      encryptionKey,
    });
    await shipDeal(chain, deal); // with another hash than the registered resi
    await statusReached(deal.id, 'shipped', true);

    expect(await oracle.track(deal.id, context())).toBe('stopped');
    expect(await eventsOf(deal.id)).toEqual([]);
  });

  it('stops once the parcel is two delivery windows overdue', async () => {
    const deal = await indexedDeal(resi('DEMO-LOST'));
    expect(await oracle.track(deal.id, context())).toBe('pending');
    expect((await shipmentOf(deal.id)).next_check_at).not.toBeNull();

    await advance(2 * DELIVERY);
    expect(await oracle.track(deal.id, context())).toBe('stopped');
    expect((await shipmentOf(deal.id)).next_check_at).toBeNull();
  });
});

/**
 * Oracle (docs/02-ARSITEKTUR.md, Alur 2): `oracle.track` asks the courier about a shipped deal,
 * keeps the courier's history in `shipment_events`, and once the parcel has arrived or the resi
 * proves invalid, signs a DeliveryAttestation and queues it in `chain_txs` for the relayer. Until
 * then every check queues the next one, `trackingInterval` seconds later. The deal and shipment
 * statuses change only when the indexer sees the attestation mined: the chain stays the source
 * of truth.
 */
import { bytesToHex, enqueueChainTx, enqueueJob, type Db } from '@rekberin/db';
import {
  COURIER_CODES,
  oracleTrackPayloadSchema,
  rekberinEscrowAbi,
  type CourierCode,
} from '@rekberin/shared';
import { decryptString, trackingNumberAad } from '@rekberin/shared/crypto';
import type { Logger } from 'pino';
import type { Address, LocalAccount, PublicClient } from 'viem';

import { RELAYED_FUNCTIONS } from '../relayer/relayer.js';
import { defineQueue, type RegisteredQueue } from '../runner/runner.js';
import { attestationMessage, attestationTxArgs, signAttestation } from './attestation.js';
import {
  CourierUnavailableError,
  type CourierProvider,
  type TrackingEvent,
  type TrackingResult,
} from './courier.js';
import { judgeShipment, type Verdict } from './verdict.js';

/** IRekberinEscrow.State.Shipped: the only state that takes an attestation. */
const SHIPPED = 2;

/**
 * How long a signature stays valid, in seconds of chain time. Generous, since the attestation is
 * bound to one deal and one resi and the escrow takes it only while the deal is shipped.
 */
export const ATTESTATION_TTL_SEC = 24 * 60 * 60;

/**
 * Checks stop once this many delivery windows have passed since shipping. A late parcel is still
 * attested for one more window; after that the parties settle it through a dispute, which either
 * of them may open once the delivery window has passed.
 */
export const TRACKING_HORIZON_WINDOWS = 2;

export interface OracleOptions {
  chainId: number;
  /** Lowercase. */
  escrowAddress: Address;
  /** Seconds between two checks of one parcel (`DealTimeParams.trackingInterval`). */
  trackingIntervalSec: number;
  /** Decrypts tracking numbers (`ENCRYPTION_KEY`). */
  encryptionKey: Uint8Array;
  /** The clock of the checks, for tests. */
  now?: () => Date;
}

export type TrackOutcome =
  /** A signed attestation waits in `chain_txs` for the relayer. */
  | 'attested'
  /** Not there yet: the next check is queued. */
  | 'pending'
  /** The courier did not answer: the next check is queued. */
  | 'courier_unavailable'
  /** Nothing left to do: no shipment on record, the deal moved on, or the parcel is overdue. */
  | 'stopped';

export interface TrackContext {
  /** The job doing the check; it names the follow-up, so a retry never queues two. */
  jobId: string;
  traceParent: string | null;
  logger?: Logger;
}

/** The next check after the job `jobId`. */
export function oracleFollowUpKey(dealId: string, jobId: string): string {
  return `oracle.track:${dealId}:after:${jobId}`;
}

/** One attestation per deal, however often the parcel is checked. */
export function attestationIdempotencyKey(dealId: string): string {
  return `delivery_attestation:${dealId}`;
}

function isCourierCode(code: string): code is CourierCode {
  return (COURIER_CODES as readonly string[]).includes(code);
}

export class Oracle {
  private readonly now: () => Date;

  constructor(
    private readonly db: Db,
    private readonly client: PublicClient,
    private readonly account: LocalAccount,
    private readonly courier: CourierProvider,
    private readonly logger: Logger,
    private readonly options: OracleOptions,
  ) {
    this.now = options.now ?? (() => new Date());
  }

  /** The signer of the attestations, which needs ORACLE_ROLE on the escrow. */
  get address(): Address {
    return this.account.address;
  }

  /** Checks the parcel of one deal once. */
  async track(dealId: string, context: TrackContext): Promise<TrackOutcome> {
    const logger = context.logger ?? this.logger;
    const shipment = await this.db
      .selectFrom('shipments')
      .innerJoin('deals', 'deals.id', 'shipments.deal_id')
      .select([
        'shipments.id as shipmentId',
        'shipments.courier_code as courierCode',
        'shipments.tracking_number_enc as trackingNumberEnc',
        'shipments.tracking_hash as trackingHash',
        'shipments.destination_city as destinationCity',
        'shipments.attested_at as attestedAt',
        'deals.status as dealStatus',
        'deals.onchain_deal_id as onchainDealId',
        'deals.funded_at as fundedAt',
      ])
      .where('shipments.deal_id', '=', dealId)
      .executeTakeFirst();
    if (shipment === undefined) {
      logger.warn({ dealId }, 'shipped without a tracking number on record: nothing to track');
      return 'stopped';
    }
    if (shipment.attestedAt !== null || shipment.dealStatus !== 'shipped') return 'stopped';

    const onchainDealId = bytesToHex(shipment.onchainDealId);
    const trackingHash = bytesToHex(shipment.trackingHash);
    const [deal, block] = await Promise.all([
      this.client.readContract({
        address: this.options.escrowAddress,
        abi: rekberinEscrowAbi,
        functionName: 'getDeal',
        args: [onchainDealId],
      }),
      this.client.getBlock({ blockTag: 'latest' }),
    ]);
    if (deal.state !== SHIPPED) return 'stopped';
    if (deal.trackingHash.toLowerCase() !== trackingHash) {
      logger.error({ dealId }, 'the resi on record is not the one shipped on chain: not tracked');
      return 'stopped';
    }
    // Deadlines follow block.timestamp, which Anvil can move ahead of the wall clock.
    const chainNow = block.timestamp;
    const horizon = deal.shippedAt + BigInt(TRACKING_HORIZON_WINDOWS * deal.deliveryWindow);
    if (chainNow >= horizon) {
      await this.db
        .updateTable('shipments')
        .set({ next_check_at: null })
        .where('id', '=', shipment.shipmentId)
        .execute();
      logger.info({ dealId }, 'tracking stopped: the parcel is overdue and open to a dispute');
      return 'stopped';
    }
    if (!isCourierCode(shipment.courierCode)) {
      logger.error({ dealId, courierCode: shipment.courierCode }, 'unknown courier: not tracked');
      return 'stopped';
    }

    const trackingNumber = decryptString(
      this.options.encryptionKey,
      shipment.trackingNumberEnc,
      trackingNumberAad(dealId),
    );
    const checkedAt = this.now();
    let result: TrackingResult;
    try {
      result = await this.courier.track(shipment.courierCode, trackingNumber);
    } catch (error) {
      if (!(error instanceof CourierUnavailableError)) throw error;
      // The message names the provider and the HTTP status; never the resi or the key.
      logger.warn({ dealId, courier: this.courier.name, reason: error.message }, 'courier down');
      await this.db.transaction().execute(async (trx) => {
        await this.queueNextCheck(trx, shipment.shipmentId, dealId, checkedAt, context);
      });
      return 'courier_unavailable';
    }

    const verdict = judgeShipment(result, {
      fundedAt: shipment.fundedAt,
      destinationCity: shipment.destinationCity,
      checkedAt,
    });
    if (verdict.outcome === 'pending') {
      await this.db.transaction().execute(async (trx) => {
        await saveEvents(trx, shipment.shipmentId, result.events);
        await this.queueNextCheck(trx, shipment.shipmentId, dealId, checkedAt, context);
      });
      return 'pending';
    }

    const message = attestationMessage({
      dealId: onchainDealId,
      trackingHash,
      status: verdict.outcome,
      observedAt: verdict.observedAt,
      deadline: chainNow + BigInt(ATTESTATION_TTL_SEC),
    });
    const signature = await signAttestation(this.account, this.options, message);
    await this.db.transaction().execute(async (trx) => {
      await saveEvents(trx, shipment.shipmentId, result.events);
      await enqueueChainTx(trx, {
        chainId: this.options.chainId,
        kind: 'delivery_attestation',
        dealId,
        toAddress: this.options.escrowAddress,
        functionName: RELAYED_FUNCTIONS.delivery_attestation,
        args: attestationTxArgs(message, signature),
        idempotencyKey: attestationIdempotencyKey(dealId),
      });
      await trx
        .updateTable('shipments')
        .set({
          last_checked_at: checkedAt,
          next_check_at: null,
          attested_at: checkedAt,
          delivered_at: verdict.outcome === 'delivered' ? verdict.observedAt : null,
        })
        .where('id', '=', shipment.shipmentId)
        .execute();
      await trx
        .insertInto('audit_logs')
        .values({
          actor_user_id: null,
          actor_kind: 'oracle',
          action: 'shipment.attested',
          entity_type: 'deal',
          entity_id: dealId,
          // The hash only: tracking numbers never go into logs or audit data.
          data: { ...verdictData(verdict), trackingHash, signer: this.address.toLowerCase() },
        })
        .execute();
    });
    logger.info({ dealId, ...verdictData(verdict) }, 'delivery attestation queued');
    return 'attested';
  }

  private async queueNextCheck(
    trx: Db,
    shipmentId: string,
    dealId: string,
    checkedAt: Date,
    context: TrackContext,
  ): Promise<void> {
    const runAt = new Date(checkedAt.getTime() + this.options.trackingIntervalSec * 1_000);
    await enqueueJob(trx, {
      queue: 'oracle.track',
      payload: { dealId },
      idempotencyKey: oracleFollowUpKey(dealId, context.jobId),
      runAt,
      traceParent: context.traceParent,
    });
    await trx
      .updateTable('shipments')
      .set({ last_checked_at: checkedAt, next_check_at: runAt })
      .where('id', '=', shipmentId)
      .execute();
  }
}

/** The courier's history; an event already stored stays as it was. */
async function saveEvents(trx: Db, shipmentId: string, events: TrackingEvent[]): Promise<void> {
  if (events.length === 0) return;
  await trx
    .insertInto('shipment_events')
    .values(
      events.map((event) => ({
        shipment_id: shipmentId,
        occurred_at: event.occurredAt,
        status_text: event.description,
        location: event.location ?? null,
      })),
    )
    .onConflict((conflict) =>
      conflict.columns(['shipment_id', 'occurred_at', 'status_text']).doNothing(),
    )
    .execute();
}

function verdictData(verdict: Exclude<Verdict, { outcome: 'pending' }>) {
  return {
    status: verdict.outcome,
    ...(verdict.outcome === 'invalid' ? { reason: verdict.reason } : {}),
    observedAt: verdict.observedAt.toISOString(),
  };
}

/** The `oracle.track` queue: the indexer starts it on `DealShipped`, each check queues the next. */
export function oracleTrackQueue(oracle: Oracle): RegisteredQueue {
  return defineQueue({
    queue: 'oracle.track',
    schema: oracleTrackPayloadSchema,
    concurrency: 4,
    handle: async (payload, context) => {
      const outcome = await oracle.track(payload.dealId, {
        jobId: context.id,
        traceParent: context.traceParent,
        logger: context.logger,
      });
      context.logger[outcome === 'pending' ? 'debug' : 'info'](
        { dealId: payload.dealId, outcome },
        'shipment checked',
      );
    },
  });
}

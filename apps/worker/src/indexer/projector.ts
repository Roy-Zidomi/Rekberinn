/**
 * Writes projections to the database (docs/04-SKEMA-DATABASE.md, "Proyeksi event"). Each deal is
 * projected in a transaction of its own from all of its remaining events, so the result never
 * depends on how often or in which batches events arrived. Only this code writes the on-chain
 * columns of `deals` (CLAUDE.md, rule 1).
 */
import {
  bytesToHex,
  enqueueJob,
  hexToBytes,
  sql,
  type Db,
  type DealStatus,
  type JsonObject,
  type Selectable,
  type Deals,
  type ShipmentStatus as DbShipmentStatus,
} from '@rekberin/db';
import { hashCanonicalJson } from '@rekberin/shared';
import type { Logger } from 'pino';
import type { Address, Hex } from 'viem';

import { newTraceParent } from '../runner/trace.js';
import { dealEventFollowUps, withdrawalFollowUps, type FollowUpJob } from './follow-ups.js';
import {
  eventArgs,
  parseArgs,
  projectDeal,
  type ChainEvent,
  type DealProjection,
  type ShipmentStatus,
} from './projection.js';

export interface ProjectorConfig {
  chainId: number;
  /** Lowercase, as stored. */
  escrowAddress: Address;
  /** Evidence window of a new dispute, in seconds (`DealTimeParams.evidenceWindow`). */
  evidenceWindowSec: number;
}

type DealRow = Selectable<Deals>;

const OFF_CHAIN: readonly DealStatus[] = ['draft', 'awaiting_payment', 'expired', 'cancelled'];

/** Shipment statuses only move forward: the oracle writes them too, from the courier's data. */
const EARLIER_SHIPMENT_STATUSES: Readonly<Record<ShipmentStatus, readonly DbShipmentStatus[]>> = {
  in_transit: ['registered'],
  delivered: ['registered', 'in_transit'],
  invalid: ['registered', 'in_transit'],
};

const SYSTEM_RULING_REASONING = {
  fallback:
    'Panel tidak memutus sebelum batas waktunya, jadi dana dibagi 50:50 sesuai aturan kontrak.',
  settlement: 'Pembeli dan penjual sepakat berdamai dan menandatangani pembagian dana bersama.',
} as const;

function chainEventOf(row: {
  id: string;
  event_name: string;
  args: unknown;
  tx_hash: Buffer;
  log_index: number;
  block_timestamp: Date;
}): ChainEvent {
  if (row.args === null || typeof row.args !== 'object' || Array.isArray(row.args)) {
    throw new TypeError(`Chain event ${row.id} has no argument object`);
  }
  return {
    id: row.id,
    eventName: row.event_name,
    args: row.args as JsonObject,
    txHash: bytesToHex(row.tx_hash),
    logIndex: row.log_index,
    blockTimestamp: row.block_timestamp,
  };
}

export class DealProjector {
  constructor(
    private readonly db: Db,
    private readonly logger: Logger,
    private readonly config: ProjectorConfig,
  ) {}

  /**
   * Projects every deal that has events not applied yet, then handles the platform events
   * (withdrawals and configuration). A deal whose projection fails keeps its events unapplied,
   * is logged, and is tried again on the next call; the other deals go on. Returns how many deals
   * were projected.
   */
  async projectPending(): Promise<number> {
    const pending = await this.db
      .selectFrom('chain_events')
      .select('onchain_deal_id')
      .distinct()
      .where('chain_id', '=', this.config.chainId)
      .where('contract_address', '=', this.config.escrowAddress)
      .where('applied_at', 'is', null)
      .where('removed', '=', false)
      .where('onchain_deal_id', 'is not', null)
      .execute();

    let projected = 0;
    for (const { onchain_deal_id: onchainDealId } of pending) {
      if (onchainDealId === null) continue;
      try {
        await this.db.transaction().execute((trx) => this.projectDealIn(trx, onchainDealId));
        projected += 1;
      } catch (error) {
        this.logger.error(
          { err: error, onchainDealId: bytesToHex(onchainDealId) },
          'projecting a deal failed; its events stay unapplied',
        );
      }
    }
    await this.applyPlatformEvents();
    return projected;
  }

  /**
   * Projects one deal inside the caller's transaction, under a savepoint: a failure is logged and
   * undone without aborting the transaction. The indexer uses it to re-project the deals a reorg
   * touched in the same transaction that removes their events.
   */
  async reprojectIn(trx: Db, onchainDealId: Buffer): Promise<boolean> {
    await sql`SAVEPOINT reproject_deal`.execute(trx);
    try {
      await this.projectDealIn(trx, onchainDealId);
      await sql`RELEASE SAVEPOINT reproject_deal`.execute(trx);
      return true;
    } catch (error) {
      await sql`ROLLBACK TO SAVEPOINT reproject_deal`.execute(trx);
      this.logger.error(
        { err: error, onchainDealId: bytesToHex(onchainDealId) },
        're-projecting a deal after a reorg failed',
      );
      return false;
    }
  }

  private async projectDealIn(trx: Db, onchainDealId: Buffer): Promise<void> {
    const { chainId, escrowAddress } = this.config;
    const deal = await trx
      .selectFrom('deals')
      .selectAll()
      .where('chain_id', '=', chainId)
      .where('escrow_address', '=', escrowAddress)
      .where('onchain_deal_id', '=', onchainDealId)
      .forUpdate()
      .executeTakeFirst();
    const rows = await trx
      .selectFrom('chain_events')
      .select(['id', 'event_name', 'args', 'tx_hash', 'log_index', 'block_timestamp', 'applied_at'])
      .where('chain_id', '=', chainId)
      .where('contract_address', '=', escrowAddress)
      .where('onchain_deal_id', '=', onchainDealId)
      .where('removed', '=', false)
      .orderBy('block_number')
      .orderBy('log_index')
      .execute();
    const unapplied = rows.filter((row) => row.applied_at === null).map((row) => row.id);

    if (deal !== undefined) {
      const events = rows.map(chainEventOf);
      const projection = projectDeal(events);
      const buyerId = await this.writeDeal(trx, deal, projection);
      const disputeId = await this.writeDispute(trx, deal, projection);
      await this.writeShipment(trx, deal, projection);
      await this.writePanelReview(trx, disputeId, projection);
      await this.writeRulings(trx, deal, disputeId, projection);

      const traceParent = newTraceParent();
      const parties = { dealId: deal.id, sellerId: deal.seller_id, buyerId };
      for (const event of events) {
        if (!unapplied.includes(event.id)) continue;
        await this.enqueueAll(trx, dealEventFollowUps(event, parties), traceParent);
      }
    } else {
      // Funded from an offer the API never made. There is no deal row to project into.
      this.logger.debug({ onchainDealId: bytesToHex(onchainDealId) }, 'events of an unknown deal');
    }

    if (unapplied.length > 0) {
      await trx
        .updateTable('chain_events')
        .set({ applied_at: sql<Date>`now()` })
        .where('id', 'in', unapplied)
        .execute();
    }
  }

  /** Writes the projection columns of `deals` and returns the buyer's user id, if any. */
  private async writeDeal(
    trx: Db,
    deal: DealRow,
    projection: DealProjection | null,
  ): Promise<string | null> {
    if (projection === null) {
      if (OFF_CHAIN.includes(deal.status)) return deal.buyer_id;
      // Every on-chain event of the deal was reorged away: back to the unpaid offer.
      await trx
        .updateTable('deals')
        .set({
          status: sql<DealStatus>`CASE WHEN offer_expires_at <= now() THEN 'expired'::deal_status ELSE 'awaiting_payment'::deal_status END`,
          buyer_address: null,
          buyer_id: null,
          fee_bps: null,
          final_buyer_bps: null,
          funded_at: null,
          shipped_at: null,
          delivered_at: null,
          disputed_at: null,
          ruled_at: null,
          panel_at: null,
          closed_at: null,
          last_event_id: null,
        })
        .where('id', '=', deal.id)
        .execute();
      return null;
    }

    const updated = await trx
      .updateTable('deals')
      .set({
        status: projection.status,
        buyer_address: projection.buyerAddress,
        buyer_id: sql<
          string | null
        >`(SELECT id FROM users WHERE wallet_address = ${projection.buyerAddress} AND deleted_at IS NULL)`,
        fee_bps: projection.feeBps,
        final_buyer_bps: projection.finalBuyerBps,
        funded_at: projection.fundedAt,
        shipped_at: projection.shippedAt,
        delivered_at: projection.deliveredAt,
        disputed_at: projection.disputedAt,
        ruled_at: projection.ruledAt,
        panel_at: projection.panelAt,
        closed_at: projection.closedAt,
        last_event_id: projection.lastEventId,
      })
      .where('id', '=', deal.id)
      .returning('buyer_id')
      .executeTakeFirstOrThrow();
    return updated.buyer_id;
  }

  private async writeShipment(
    trx: Db,
    deal: DealRow,
    projection: DealProjection | null,
  ): Promise<void> {
    const status = projection?.shipmentStatus ?? null;
    if (status === null) return;
    await trx
      .updateTable('shipments')
      .set({ status })
      .where('deal_id', '=', deal.id)
      .where('status', 'in', EARLIER_SHIPMENT_STATUSES[status])
      .execute();
  }

  /**
   * Brings the deal's dispute in line with the chain. The API drafts a dispute before the party
   * sends `openDispute`; a dispute opened by the oracle, or by a party calling the escrow
   * directly, gets its row here. Returns the dispute id, if the deal has a dispute row.
   */
  private async writeDispute(
    trx: Db,
    deal: DealRow,
    projection: DealProjection | null,
  ): Promise<string | null> {
    const existing = await trx
      .selectFrom('disputes')
      .select(['id', 'status', 'reason_hash'])
      .where('deal_id', '=', deal.id)
      .forUpdate()
      .executeTakeFirst();
    const facts = projection?.dispute ?? null;

    if (facts === null) {
      if (existing !== undefined && existing.status !== 'pending_onchain') {
        // A reorg took the DisputeOpened event away.
        await trx
          .updateTable('disputes')
          .set({
            status: 'pending_onchain',
            opened_at: null,
            evidence_deadline: null,
            resolved_at: null,
          })
          .where('id', '=', existing.id)
          .execute();
      }
      return existing?.id ?? null;
    }

    const evidenceDeadline = new Date(
      facts.openedAt.getTime() + this.config.evidenceWindowSec * 1_000,
    );
    if (existing === undefined) {
      // Only the buyer and the seller can call openDispute; the oracle opens through attestations.
      const opener = facts.byOracle ? undefined : await this.userByWallet(trx, facts.openedBy);
      const openerRole = facts.openedBy === projection?.buyerAddress ? 'buyer' : 'seller';
      const inserted = await trx
        .insertInto('disputes')
        .values({
          deal_id: deal.id,
          opened_by_user_id: opener ?? null,
          opened_by_role: opener === undefined ? null : openerRole,
          reason: facts.byOracle ? 'invalid_shipment' : 'other',
          reason_hash: hexToBytes(facts.reasonHash),
          status: facts.status,
          opened_at: facts.openedAt,
          evidence_deadline: evidenceDeadline,
          resolved_at: facts.resolvedAt,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      return inserted.id;
    }

    if (bytesToHex(existing.reason_hash) !== facts.reasonHash) {
      this.logger.warn(
        { dealId: deal.id, disputeId: existing.id },
        'the reason hash on chain differs from the drafted dispute',
      );
    }
    await trx
      .updateTable('disputes')
      .set({
        // Wasit marks a dispute `analyzing` off-chain; the chain alone cannot tell it apart.
        status:
          existing.status === 'analyzing' && facts.status === 'evidence'
            ? 'analyzing'
            : facts.status,
        opened_at: facts.openedAt,
        evidence_deadline: evidenceDeadline,
        resolved_at: facts.resolvedAt,
      })
      .where('id', '=', existing.id)
      .execute();
    return existing.id;
  }

  private async writePanelReview(
    trx: Db,
    disputeId: string | null,
    projection: DealProjection | null,
  ): Promise<void> {
    if (disputeId === null) return;
    const review = projection?.panelReview ?? null;
    if (review === null) {
      await trx
        .updateTable('panel_reviews')
        .set({ started_at: null })
        .where('dispute_id', '=', disputeId)
        .where('started_at', 'is not', null)
        .execute();
      return;
    }
    const requester =
      review.reason === 'wasit_referral'
        ? null
        : ((await this.userByWallet(trx, review.by)) ?? null);
    await trx
      .insertInto('panel_reviews')
      .values({
        dispute_id: disputeId,
        reason: review.reason,
        requested_by_user_id: requester,
        started_at: review.startedAt,
      })
      .onConflict((conflict) =>
        conflict.column('dispute_id').doUpdateSet((eb) => ({
          reason: eb.ref('excluded.reason'),
          started_at: eb.ref('excluded.started_at'),
          requested_by_user_id: sql<
            string | null
          >`coalesce(panel_reviews.requested_by_user_id, excluded.requested_by_user_id)`,
        })),
      )
      .execute();
  }

  /**
   * Confirms the Wasit and panel rulings the chain applied, records the rulings of a fallback or a
   * settlement, which nobody signs off-chain, and confirms the settlement itself.
   */
  private async writeRulings(
    trx: Db,
    deal: DealRow,
    disputeId: string | null,
    projection: DealProjection | null,
  ): Promise<void> {
    if (projection === null) return;
    const confirmed: Hex[] = [];
    if (projection.ruling !== null) confirmed.push(projection.ruling.rulingHash);
    const resolution = projection.resolution;
    if (resolution?.via === 'panel') confirmed.push(resolution.rulingHash);
    if (disputeId !== null && confirmed.length > 0) {
      await trx
        .updateTable('rulings')
        .set({ status: 'confirmed' })
        .where('dispute_id', '=', disputeId)
        .where(
          'ruling_hash',
          'in',
          confirmed.map((hash) => hexToBytes(hash)),
        )
        .where('status', '<>', 'confirmed')
        .execute();
    }
    if (resolution === null) return;

    if (resolution.via === 'settlement') {
      await trx
        .updateTable('settlements')
        .set({ status: 'confirmed' })
        .where('deal_id', '=', deal.id)
        .where('status', 'in', ['accepted', 'submitted'])
        .execute();
    }
    if (disputeId === null) return;
    if (resolution.via === 'fallback' || resolution.via === 'settlement') {
      const rulingId = await this.insertSystemRuling(
        trx,
        deal,
        disputeId,
        resolution.via,
        resolution.buyerBps,
      );
      if (resolution.via === 'fallback') {
        await trx
          .updateTable('panel_reviews')
          .set({ decided_at: projection.closedAt, ruling_id: rulingId })
          .where('dispute_id', '=', disputeId)
          .where('decided_at', 'is', null)
          .execute();
      }
    }
  }

  /** The ruling row of a fallback or settlement: its hash is JCS + keccak256 of the decision. */
  private async insertSystemRuling(
    trx: Db,
    deal: DealRow,
    disputeId: string,
    kind: 'fallback' | 'settlement',
    buyerBps: number,
  ): Promise<string> {
    const decision: JsonObject = {
      kind,
      chainId: this.config.chainId,
      escrow: this.config.escrowAddress,
      dealId: bytesToHex(deal.onchain_deal_id),
      buyerBps,
      reasoning: SYSTEM_RULING_REASONING[kind],
    };
    const rulingHash = hexToBytes(hashCanonicalJson(decision));
    const inserted = await trx
      .insertInto('rulings')
      .values({
        dispute_id: disputeId,
        source: kind,
        escalate: false,
        buyer_bps: buyerBps,
        decision,
        ruling_hash: rulingHash,
        status: 'confirmed',
      })
      .onConflict((conflict) => conflict.column('ruling_hash').doNothing())
      .returning('id')
      .executeTakeFirst();
    if (inserted !== undefined) return inserted.id;
    const existing = await trx
      .selectFrom('rulings')
      .select('id')
      .where('ruling_hash', '=', rulingHash)
      .executeTakeFirstOrThrow();
    return existing.id;
  }

  /** Withdrawals notify their account; configuration events only need to be marked applied. */
  private async applyPlatformEvents(): Promise<void> {
    const { chainId, escrowAddress } = this.config;
    await this.db.transaction().execute(async (trx) => {
      const rows = await trx
        .selectFrom('chain_events')
        .select(['id', 'event_name', 'args', 'tx_hash', 'log_index', 'block_timestamp'])
        .where('chain_id', '=', chainId)
        .where('contract_address', '=', escrowAddress)
        .where('applied_at', 'is', null)
        .where('removed', '=', false)
        .where('onchain_deal_id', 'is', null)
        .orderBy('id')
        .forUpdate()
        .skipLocked()
        .execute();
      if (rows.length === 0) return;
      const traceParent = newTraceParent();
      for (const row of rows) {
        if (row.event_name !== 'Withdrawn') continue;
        const event = chainEventOf(row);
        const { account } = parseArgs(event, eventArgs.Withdrawn);
        const userId = await this.userByWallet(trx, account);
        await this.enqueueAll(trx, withdrawalFollowUps(event, userId ?? null), traceParent);
      }
      await trx
        .updateTable('chain_events')
        .set({ applied_at: sql<Date>`now()` })
        .where(
          'id',
          'in',
          rows.map((row) => row.id),
        )
        .execute();
    });
  }

  private async userByWallet(trx: Db, wallet: Address): Promise<string | undefined> {
    const user = await trx
      .selectFrom('users')
      .select('id')
      .where('wallet_address', '=', wallet.toLowerCase())
      .where('deleted_at', 'is', null)
      .executeTakeFirst();
    return user?.id;
  }

  private async enqueueAll(
    trx: Db,
    jobs: readonly FollowUpJob[],
    traceParent: string,
  ): Promise<void> {
    for (const job of jobs) {
      await enqueueJob(trx, { ...job, traceParent });
    }
  }
}

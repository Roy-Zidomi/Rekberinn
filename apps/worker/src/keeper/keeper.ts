/**
 * Keeper (docs/02, "Worker"): `keeper.scan` runs every minute. It returns stuck jobs to their
 * queue, then looks for deals whose window ran out on the chain's clock: the escrow's
 * permissionless timeouts go through `chain_txs` with one idempotency key per deal and action,
 * and a funded deal past its ship window only gets notifications, because cancelling is the
 * buyer's right.
 */
import {
  bytesToHex,
  enqueueChainTx,
  enqueueJob,
  sql,
  type ChainTxKind,
  type Db,
} from '@rekberin/db';
import {
  keeperScanPayloadSchema,
  notifySendIdempotencyKey,
  rekberinEscrowAbi,
  type NotifySendPayload,
} from '@rekberin/shared';
import type { Logger } from 'pino';
import type { Address, PublicClient } from 'viem';

import { reclaimStuckJobs } from '../runner/queue.js';
import { defineQueue, type RegisteredQueue, type Schedule } from '../runner/runner.js';
import { RELAYED_FUNCTIONS } from '../relayer/relayer.js';

export const KEEPER_SCAN_EVERY_MS = 60_000;

/** Escrow states the keeper acts on (IRekberinEscrow.State). */
const STATE = { ruled: 5, panelReview: 6 } as const;

export interface KeeperOptions {
  chainId: number;
  /** Lowercase. */
  escrowAddress: Address;
}

export interface KeeperScan {
  reclaimedJobs: number;
  /** Transactions queued by this scan, per kind. */
  queued: Partial<Record<ChainTxKind, number>>;
  /** Ship-window notifications queued by this scan. */
  shipWindowNotices: number;
}

/** One outgoing transaction per deal and action. */
export function keeperIdempotencyKey(kind: ChainTxKind, dealId: string): string {
  return `${kind}:${dealId}`;
}

export class Keeper {
  constructor(
    private readonly db: Db,
    private readonly client: PublicClient,
    private readonly logger: Logger,
    private readonly options: KeeperOptions,
  ) {}

  /** `traceParent` continues the scan's trace in the notification jobs it creates. */
  async scan(traceParent: string | null = null): Promise<KeeperScan> {
    const reclaimedJobs = await reclaimStuckJobs(this.db);
    // The escrow compares deadlines with block.timestamp, and Anvil's clock can be moved forward.
    const { timestamp } = await this.client.getBlock({ blockTag: 'latest' });
    const chainNow = new Date(Number(timestamp) * 1_000);

    const queued: Partial<Record<ChainTxKind, number>> = {};
    const count = (kind: ChainTxKind, created: boolean) => {
      if (created) queued[kind] = (queued[kind] ?? 0) + 1;
    };
    for (const deal of await this.inspectionsOver(chainNow)) {
      count('finalize_inspection', await this.queue('finalize_inspection', deal));
    }
    for (const deal of await this.rulingCandidates()) {
      const kind = await this.rulingTimeout(deal.onchainDealId, timestamp);
      if (kind !== undefined) count(kind, await this.queue(kind, deal));
    }
    const shipWindowNotices = await this.notifyShipWindows(chainNow, traceParent);

    const result = { reclaimedJobs, queued, shipWindowNotices };
    if (reclaimedJobs > 0 || shipWindowNotices > 0 || Object.keys(queued).length > 0) {
      this.logger.info(result, 'keeper scan');
    }
    return result;
  }

  /** Delivered deals whose inspection window has ended (docs/04, "Query penting"). */
  private async inspectionsOver(chainNow: Date) {
    const deals = await this.db
      .selectFrom('deals')
      .select(['id', 'onchain_deal_id'])
      .where('chain_id', '=', this.options.chainId)
      .where('escrow_address', '=', this.options.escrowAddress)
      .where('status', '=', 'delivered')
      .where(
        sql<boolean>`delivered_at + make_interval(secs => inspection_window_sec) <= ${chainNow}`,
      )
      .where(
        sql<boolean>`NOT EXISTS (
        SELECT 1 FROM chain_txs
        WHERE idempotency_key = ${keeperIdempotencyKey('finalize_inspection', '')} || deals.id::text
      )`,
      )
      .execute();
    return deals.map((deal) => ({ id: deal.id, onchainDealId: bytesToHex(deal.onchain_deal_id) }));
  }

  /**
   * Ruled and panel-review deals without a timeout transaction yet. Their appeal window and panel
   * timeout are snapshots the escrow keeps per deal, so `rulingTimeout` reads them from the chain.
   */
  private async rulingCandidates() {
    const deals = await this.db
      .selectFrom('deals')
      .select(['id', 'onchain_deal_id'])
      .where('chain_id', '=', this.options.chainId)
      .where('escrow_address', '=', this.options.escrowAddress)
      .where('status', 'in', ['ruled', 'panel_review'])
      .where(
        sql<boolean>`NOT EXISTS (
        SELECT 1 FROM chain_txs
        WHERE idempotency_key IN (
          ${keeperIdempotencyKey('finalize_ruling', '')} || deals.id::text,
          ${keeperIdempotencyKey('force_split', '')} || deals.id::text
        )
      )`,
      )
      .execute();
    return deals.map((deal) => ({ id: deal.id, onchainDealId: bytesToHex(deal.onchain_deal_id) }));
  }

  /** The timeout the escrow allows for a deal now, if any. */
  private async rulingTimeout(
    onchainDealId: `0x${string}`,
    chainNow: bigint,
  ): Promise<ChainTxKind | undefined> {
    const deal = await this.client.readContract({
      address: this.options.escrowAddress,
      abi: rekberinEscrowAbi,
      functionName: 'getDeal',
      args: [onchainDealId],
    });
    if (deal.state === STATE.ruled && deal.ruledAt + BigInt(deal.appealWindow) <= chainNow) {
      return 'finalize_ruling';
    }
    if (deal.state === STATE.panelReview && deal.panelAt + BigInt(deal.panelTimeout) <= chainNow) {
      return 'force_split';
    }
    return undefined;
  }

  private async queue(
    kind: ChainTxKind,
    deal: { id: string; onchainDealId: `0x${string}` },
  ): Promise<boolean> {
    const { created } = await enqueueChainTx(this.db, {
      chainId: this.options.chainId,
      kind,
      dealId: deal.id,
      toAddress: this.options.escrowAddress,
      functionName: RELAYED_FUNCTIONS[kind],
      args: { dealId: deal.onchainDealId },
      idempotencyKey: keeperIdempotencyKey(kind, deal.id),
    });
    return created;
  }

  /** Tells both parties once that the seller missed the ship window. */
  private async notifyShipWindows(chainNow: Date, traceParent: string | null): Promise<number> {
    const deals = await this.db
      .selectFrom('deals')
      .select(['id', 'seller_id', 'buyer_id'])
      .where('chain_id', '=', this.options.chainId)
      .where('escrow_address', '=', this.options.escrowAddress)
      .where('status', '=', 'funded')
      .where(sql<boolean>`funded_at + make_interval(secs => ship_window_sec) <= ${chainNow}`)
      .execute();
    let created = 0;
    for (const deal of deals) {
      for (const userId of [deal.buyer_id, deal.seller_id]) {
        if (userId === null) continue;
        const payload: NotifySendPayload = {
          userId,
          template: 'deal.ship_window_passed',
          dealId: deal.id,
          params: {},
        };
        const job = await enqueueJob(this.db, {
          queue: 'notify.send',
          payload,
          idempotencyKey: notifySendIdempotencyKey('deal.ship_window_passed', deal.id, userId),
          traceParent,
        });
        if (job.created) created += 1;
      }
    }
    return created;
  }
}

/** The `keeper.scan` queue; run it on {@link keeperSchedule}. */
export function keeperScanQueue(keeper: Keeper): RegisteredQueue {
  return defineQueue({
    queue: 'keeper.scan',
    schema: keeperScanPayloadSchema,
    handle: async (_payload, context) => {
      await keeper.scan(context.traceParent);
    },
  });
}

export function keeperSchedule(everyMs = KEEPER_SCAN_EVERY_MS): Schedule {
  return { queue: 'keeper.scan', everyMs };
}

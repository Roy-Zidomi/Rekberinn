import type { JsonObject } from '@rekberin/db';
import { describe, expect, it } from 'vitest';

import { dealEventFollowUps, withdrawalFollowUps } from './follow-ups.js';
import type { ChainEvent } from './projection.js';

const DEAL_ID = '0b3a5f0e-8f7a-4f55-9a43-8a1e0c2d9b61';
const SELLER_ID = '6f1c3e2a-1b4d-4c5e-8f9a-0b1c2d3e4f50';
const BUYER_ID = '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d';
const TX = `0x${'ab'.repeat(32)}` as const;

function event(eventName: string, args: JsonObject = {}): ChainEvent {
  return {
    id: '1',
    eventName,
    args,
    txHash: TX,
    logIndex: 3,
    blockTimestamp: new Date('2026-12-17T10:00:00Z'),
  };
}

const parties = { dealId: DEAL_ID, sellerId: SELLER_ID, buyerId: BUYER_ID };

describe('dealEventFollowUps', () => {
  it('notifies both parties of a payment, keyed by template, deal and user', () => {
    expect(dealEventFollowUps(event('DealFunded'), parties)).toEqual([
      {
        queue: 'notify.send',
        payload: { userId: SELLER_ID, template: 'deal.funded', dealId: DEAL_ID, params: {} },
        idempotencyKey: `notify.send:deal.funded:${DEAL_ID}:${SELLER_ID}`,
      },
      {
        queue: 'notify.send',
        payload: { userId: BUYER_ID, template: 'deal.funded', dealId: DEAL_ID, params: {} },
        idempotencyKey: `notify.send:deal.funded:${DEAL_ID}:${BUYER_ID}`,
      },
    ]);
  });

  it('skips a buyer whose wallet has no account', () => {
    const jobs = dealEventFollowUps(event('DealFunded'), { ...parties, buyerId: null });
    expect(jobs.map((job) => job.payload.userId)).toEqual([SELLER_ID]);
  });

  it('starts tracking when the seller ships', () => {
    const jobs = dealEventFollowUps(event('DealShipped'), parties);
    expect(jobs.map((job) => [job.queue, job.idempotencyKey])).toEqual([
      ['oracle.track', `oracle.track:${DEAL_ID}`],
      ['notify.send', `notify.send:deal.shipped:${DEAL_ID}:${BUYER_ID}`],
    ]);
    expect(jobs[0]?.payload).toEqual({ dealId: DEAL_ID });
  });

  it('notifies a delivery, but leaves an invalid attestation to the dispute that follows', () => {
    const delivered = dealEventFollowUps(
      event('DeliveryAttested', { status: 1, observedAt: '1' }),
      parties,
    );
    expect(delivered.map((job) => job.payload.template)).toEqual([
      'deal.delivered',
      'deal.delivered',
    ]);
    expect(
      dealEventFollowUps(event('DeliveryAttested', { status: 2, observedAt: '1' }), parties),
    ).toEqual([]);
  });

  it('opens the evidence window when a dispute opens', () => {
    const jobs = dealEventFollowUps(event('DisputeOpened'), parties);
    expect(jobs.map((job) => job.queue)).toEqual(['dispute.opened', 'notify.send', 'notify.send']);
    expect(jobs[0]?.idempotencyKey).toBe(`dispute.opened:${DEAL_ID}`);
  });

  it('passes the amounts of a split on as decimal strings', () => {
    const jobs = dealEventFollowUps(
      event('DealResolved', {
        via: 1,
        buyerBps: 2500,
        buyerAmount: '162500000',
        sellerAmount: '482625000',
        fee: '4875000',
        rulingHash: `0x${'00'.repeat(32)}`,
      }),
      parties,
    );
    expect(jobs[0]?.payload.params).toEqual({
      buyerBps: '2500',
      buyerAmount: '162500000',
      sellerAmount: '482625000',
      fee: '4875000',
    });
  });

  it('creates nothing for events without a follow-up', () => {
    expect(dealEventFollowUps(event('FeeUpdated', { feeBps: 100 }), parties)).toEqual([]);
  });
});

describe('withdrawalFollowUps', () => {
  const withdrawn = event('Withdrawn', {
    token: `0x${'ef'.repeat(20)}`,
    account: `0x${'cd'.repeat(20)}`,
    amount: '643500000',
  });

  it('notifies the account owner once per log', () => {
    expect(withdrawalFollowUps(withdrawn, SELLER_ID)).toEqual([
      {
        queue: 'notify.send',
        payload: {
          userId: SELLER_ID,
          template: 'funds.withdrawn',
          dealId: null,
          params: { amount: '643500000', token: `0x${'ef'.repeat(20)}` },
        },
        idempotencyKey: `notify.send:funds.withdrawn:${TX}:3:${SELLER_ID}`,
      },
    ]);
  });

  it('notifies no one when the account has no user', () => {
    expect(withdrawalFollowUps(withdrawn, null)).toEqual([]);
  });
});

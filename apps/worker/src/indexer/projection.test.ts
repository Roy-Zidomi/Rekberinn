import type { JsonObject } from '@rekberin/db';
import type { Hex } from 'viem';
import { describe, expect, it } from 'vitest';

import { projectDeal, ProjectionError, type ChainEvent } from './projection.js';

const DEAL = `0x${'11'.repeat(32)}`;
const BUYER = `0x${'aa'.repeat(20)}`;
const SELLER = `0x${'bb'.repeat(20)}`;
const ORACLE = `0x${'cc'.repeat(20)}`;
const WASIT = `0x${'dd'.repeat(20)}`;
const TRACKING = `0x${'22'.repeat(32)}`;
const REASON = `0x${'33'.repeat(32)}`;
const RULING = `0x${'44'.repeat(32)}`;
const T0 = Date.parse('2026-12-17T10:00:00Z');

let lastId = 0;

/** An event `seconds` after T0, in a transaction of its own unless `tx` is given. */
function event(eventName: string, args: JsonObject, seconds: number, tx?: Hex): ChainEvent {
  lastId += 1;
  const id = String(lastId);
  return {
    id,
    eventName,
    args: { dealId: DEAL, ...args },
    txHash: tx ?? `0x${id.padStart(64, '0')}`,
    logIndex: 0,
    blockTimestamp: new Date(T0 + seconds * 1000),
  };
}

const at = (seconds: number) => new Date(T0 + seconds * 1000);

const funded = (seconds = 0) =>
  event(
    'DealFunded',
    {
      dealRef: `0x${'55'.repeat(32)}`,
      buyer: BUYER,
      seller: SELLER,
      token: `0x${'66'.repeat(20)}`,
      amount: '650000000',
      termsHash: `0x${'77'.repeat(32)}`,
      feeBps: 100,
    },
    seconds,
  );
const shipped = (seconds: number) => event('DealShipped', { trackingHash: TRACKING }, seconds);
const attested = (status: number, seconds: number, tx?: Hex) =>
  event('DeliveryAttested', { status, observedAt: '1797501600' }, seconds, tx);
const disputeOpened = (openedBy: string, seconds: number, tx?: Hex) =>
  event('DisputeOpened', { openedBy, reasonHash: REASON }, seconds, tx);
const resolved = (via: number, buyerBps: number, seconds: number, rulingHash = RULING) =>
  event(
    'DealResolved',
    {
      via,
      buyerBps,
      buyerAmount: '325000000',
      sellerAmount: '321750000',
      fee: '3250000',
      rulingHash,
    },
    seconds,
  );

describe('projectDeal', () => {
  it('returns null for a deal without events', () => {
    expect(projectDeal([])).toBeNull();
  });

  it('follows the happy path from funding to release', () => {
    const events = [
      funded(),
      shipped(60),
      attested(1, 120),
      event('DealReleased', { sellerAmount: '643500000', fee: '6500000' }, 400),
    ];

    expect(projectDeal(events)).toEqual({
      status: 'released',
      buyerAddress: BUYER,
      feeBps: 100,
      finalBuyerBps: 0,
      fundedAt: at(0),
      shippedAt: at(60),
      deliveredAt: at(120),
      disputedAt: null,
      ruledAt: null,
      panelAt: null,
      closedAt: at(400),
      lastEventId: events[3]?.id,
      trackingHash: TRACKING,
      shipmentStatus: 'delivered',
      dispute: null,
      panelReview: null,
      ruling: null,
      resolution: null,
    });
  });

  it('is pure: the same events give the same projection every time', () => {
    const events = [funded(), shipped(60), attested(1, 120)];
    expect(projectDeal(events)).toEqual(projectDeal(events));
    expect(projectDeal([...events])?.status).toBe('delivered');
  });

  it('tells a dispute opened by an Invalid attestation from one a party opened', () => {
    const tx = `0x${'99'.repeat(32)}` as const;
    const byOracle = projectDeal([
      funded(),
      shipped(60),
      attested(2, 90, tx),
      disputeOpened(ORACLE, 90, tx),
    ]);
    expect(byOracle).toMatchObject({
      status: 'disputed',
      disputedAt: at(90),
      deliveredAt: null,
      shipmentStatus: 'invalid',
      dispute: {
        status: 'evidence',
        openedAt: at(90),
        openedBy: ORACLE,
        reasonHash: REASON,
        byOracle: true,
        resolvedAt: null,
      },
    });

    const byBuyer = projectDeal([
      funded(),
      shipped(60),
      attested(1, 90),
      disputeOpened(BUYER, 150),
    ]);
    expect(byBuyer?.dispute).toMatchObject({ openedBy: BUYER, byOracle: false });
    expect(byBuyer?.shipmentStatus).toBe('delivered');
  });

  it('follows a Wasit ruling to its final split', () => {
    const projection = projectDeal([
      funded(),
      shipped(60),
      attested(1, 120),
      disputeOpened(BUYER, 150),
      event('RulingSubmitted', { buyerBps: 5000, rulingHash: RULING }, 600),
      resolved(1, 5000, 900),
    ]);

    expect(projection).toMatchObject({
      status: 'resolved',
      ruledAt: at(600),
      closedAt: at(900),
      finalBuyerBps: 5000,
      ruling: { buyerBps: 5000, rulingHash: RULING },
      dispute: { status: 'resolved', resolvedAt: at(900) },
      resolution: {
        via: 'wasit',
        buyerBps: 5000,
        buyerAmount: '325000000',
        sellerAmount: '321750000',
        fee: '3250000',
        rulingHash: RULING,
      },
    });
  });

  it('follows a referral to the panel and the 50:50 fallback', () => {
    const projection = projectDeal([
      funded(),
      shipped(60),
      attested(1, 120),
      disputeOpened(BUYER, 150),
      event('PanelReviewStarted', { by: WASIT, reason: 2 }, 600),
      resolved(4, 5000, 1500, `0x${'00'.repeat(32)}`),
    ]);

    expect(projection).toMatchObject({
      status: 'resolved',
      panelAt: at(600),
      panelReview: { startedAt: at(600), reason: 'wasit_referral', by: WASIT },
      dispute: { status: 'resolved' },
      resolution: { via: 'fallback', buyerBps: 5000 },
    });
  });

  it('marks the dispute withdrawn when a party gives in', () => {
    const projection = projectDeal([
      funded(),
      shipped(60),
      attested(1, 120),
      disputeOpened(BUYER, 150),
      event('DealRefunded', { buyerAmount: '650000000' }, 200),
    ]);

    expect(projection).toMatchObject({
      status: 'refunded',
      finalBuyerBps: 10_000,
      closedAt: at(200),
      dispute: { status: 'withdrawn', resolvedAt: at(200) },
    });
  });

  it('accepts a release or refund in any active state, such as straight after funding', () => {
    expect(
      projectDeal([funded(), event('DealRefunded', { buyerAmount: '650000000' }, 30)])?.status,
    ).toBe('refunded');
    expect(
      projectDeal([funded(), event('DealReleased', { sellerAmount: '1', fee: '0' }, 30)])?.status,
    ).toBe('released');
  });

  it('refuses event orders the escrow cannot produce', () => {
    const cases: ChainEvent[][] = [
      [shipped(60)],
      [funded(), funded(10)],
      [funded(), attested(1, 60)],
      [funded(), shipped(60), shipped(70)],
      [funded(), disputeOpened(BUYER, 60)],
      [funded(), event('RulingSubmitted', { buyerBps: 0, rulingHash: RULING }, 60)],
      [funded(), event('DealRefunded', { buyerAmount: '1' }, 30), shipped(60)],
      [
        funded(),
        event('DealReleased', { sellerAmount: '1', fee: '0' }, 30),
        event('DealRefunded', { buyerAmount: '1' }, 40),
      ],
      [funded(), event('Withdrawn', { token: BUYER, account: BUYER, amount: '1' }, 30)],
    ];
    for (const events of cases) {
      expect(() => projectDeal(events), events.map((e) => e.eventName).join(' > ')).toThrow(
        ProjectionError,
      );
    }
  });

  it('refuses arguments that do not parse and unknown enum values', () => {
    expect(() =>
      projectDeal([{ ...funded(), args: { dealId: DEAL, buyer: 'nobody', feeBps: 100 } }]),
    ).toThrow(/invalid arguments/);
    expect(() => projectDeal([funded(), shipped(60), attested(3, 90)])).toThrow(
      /unknown delivery status 3/,
    );
    expect(() =>
      projectDeal([
        funded(),
        shipped(60),
        attested(1, 90),
        disputeOpened(BUYER, 100),
        event('PanelReviewStarted', { by: BUYER, reason: 0 }, 200),
      ]),
    ).toThrow(/unknown review reason 0/);
  });
});

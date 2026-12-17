import { describe, expect, it } from 'vitest';

import { dealDeadlines, liveStatus } from './escrow-state';

describe('liveStatus', () => {
  it('follows the escrow once the deal is on chain', () => {
    expect(liveStatus('awaiting_payment', 1, 1_000, 500)).toBe('funded');
    expect(liveStatus('funded', 2, 1_000, 500)).toBe('shipped');
    expect(liveStatus('shipped', 7, 1_000, 500)).toBe('released');
    expect(liveStatus('funded', 8, 1_000, 500)).toBe('refunded');
  });

  it('keeps the API status before the deal is funded', () => {
    expect(liveStatus('awaiting_payment', 0, 1_000, 500)).toBe('awaiting_payment');
    expect(liveStatus('awaiting_payment', undefined, 1_000, null)).toBe('awaiting_payment');
    expect(liveStatus('cancelled', 0, 1_000, 500)).toBe('cancelled');
  });

  it('expires an unpaid offer after its expiry, as fund reverts', () => {
    expect(liveStatus('awaiting_payment', 0, 1_000, 1_000)).toBe('awaiting_payment');
    expect(liveStatus('awaiting_payment', 0, 1_000, 1_001)).toBe('expired');
  });
});

describe('dealDeadlines', () => {
  const windows = { shipWindow: 300, deliveryWindow: 600, inspectionWindow: 120 };

  it('counts each deadline from the stop that starts it', () => {
    expect(
      dealDeadlines({ ...windows, fundedAt: 1_000n, shippedAt: 1_100n, deliveredAt: 1_500n }),
    ).toEqual({ ship: 1_300, delivery: 1_700, inspection: 1_620 });
  });

  it('leaves out stops not reached yet', () => {
    expect(dealDeadlines({ ...windows, fundedAt: 1_000n, shippedAt: 0n, deliveredAt: 0n })).toEqual(
      { ship: 1_300, delivery: undefined, inspection: undefined },
    );
  });
});

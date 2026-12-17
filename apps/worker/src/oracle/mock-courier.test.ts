import { describe, expect, it } from 'vitest';

import { MockCourierProvider } from './mock-courier.js';

/** A demo courier whose clock the test moves by hand. */
function courierAt(start: Date) {
  let now = start;
  const courier = new MockCourierProvider({ now: () => now });
  return {
    courier,
    advance: (seconds: number) => {
      now = new Date(now.getTime() + seconds * 1_000);
    },
  };
}

const START = new Date('2026-12-17T10:00:00Z');

describe('MockCourierProvider', () => {
  it('delivers a DEMO-OK parcel 60 seconds after the first check', async () => {
    const { courier, advance } = courierAt(START);

    const first = await courier.track('jne', 'DEMO-OK-12345');
    expect(first.status).toBe('in_transit');
    expect(first.createdAt).toBeUndefined();
    expect(first.destinationCity).toBeUndefined();
    expect(first.events.map((event) => event.description)).toEqual([
      'Paket diterima di gerai pengirim',
    ]);

    advance(45);
    const moving = await courier.track('jne', 'DEMO-OK-12345');
    expect(moving.status).toBe('in_transit');
    expect(moving.events).toHaveLength(3);

    advance(15);
    const arrived = await courier.track('jne', 'demo-ok-12345');
    expect(arrived.status).toBe('delivered');
    expect(arrived.deliveredAt).toEqual(new Date('2026-12-17T10:01:00Z'));
    expect(arrived.events.at(-1)).toEqual({
      occurredAt: new Date('2026-12-17T10:01:00Z'),
      description: 'Paket diterima oleh penerima',
    });
  });

  it('keeps the times of earlier events, so storing them again changes nothing', async () => {
    const { courier, advance } = courierAt(START);
    const first = await courier.track('sicepat', 'DEMO-OK-777777');
    advance(30);
    const later = await courier.track('sicepat', 'DEMO-OK-777777');
    expect(later.events[0]).toEqual(first.events[0]);
  });

  it('never delivers a DEMO-LOST parcel', async () => {
    const { courier, advance } = courierAt(START);
    await courier.track('jnt', 'DEMO-LOST-54321');
    advance(3_600);
    const result = await courier.track('jnt', 'DEMO-LOST-54321');
    expect(result.status).toBe('in_transit');
    expect(result.events.map((event) => event.description)).toEqual([
      'Paket diterima di gerai pengirim',
      'Paket diproses di gudang sortir',
    ]);
  });

  it('rejects a DEMO-INVALID number at once', async () => {
    const { courier } = courierAt(START);
    const result = await courier.track('anteraja', 'DEMO-INVALID-1');
    expect(result.status).toBe('invalid');
  });

  it('does not know any other number', async () => {
    const { courier } = courierAt(START);
    expect(await courier.track('jne', 'JP1234567890')).toEqual({
      status: 'not_found',
      events: [],
    });
  });

  it('tracks the same number at two couriers as two parcels', async () => {
    const { courier, advance } = courierAt(START);
    await courier.track('jne', 'DEMO-OK-12345');
    advance(60);
    expect((await courier.track('jne', 'DEMO-OK-12345')).status).toBe('delivered');
    expect((await courier.track('tiki', 'DEMO-OK-12345')).status).toBe('in_transit');
  });
});

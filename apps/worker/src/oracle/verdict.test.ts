import { describe, expect, it } from 'vitest';

import type { TrackingResult } from './courier.js';
import { CREATION_TOLERANCE_MS, judgeShipment, placeNames, sameCity } from './verdict.js';

const FUNDED_AT = new Date('2026-12-17T03:00:00Z');
const CHECKED_AT = new Date('2026-12-18T05:00:00Z');
const facts = { fundedAt: FUNDED_AT, destinationCity: null, checkedAt: CHECKED_AT };

function inTransit(extra: Partial<TrackingResult> = {}): TrackingResult {
  return {
    status: 'in_transit',
    events: [{ occurredAt: new Date('2026-12-17T06:00:00Z'), description: 'Paket diproses' }],
    ...extra,
  };
}

describe('judgeShipment', () => {
  it('waits while the courier does not know the number or the parcel is on its way', () => {
    expect(judgeShipment({ status: 'not_found', events: [] }, facts)).toEqual({
      outcome: 'pending',
    });
    expect(judgeShipment(inTransit(), facts)).toEqual({ outcome: 'pending' });
  });

  it('attests a delivery at the time the courier recorded it', () => {
    const deliveredAt = new Date('2026-12-18T02:15:00Z');
    expect(judgeShipment(inTransit({ status: 'delivered', deliveredAt }), facts)).toEqual({
      outcome: 'delivered',
      observedAt: deliveredAt,
    });
    expect(judgeShipment(inTransit({ status: 'delivered' }), facts)).toEqual({
      outcome: 'delivered',
      observedAt: CHECKED_AT,
    });
  });

  it('marks a number the courier rejects invalid', () => {
    expect(judgeShipment({ status: 'invalid', events: [] }, facts)).toEqual({
      outcome: 'invalid',
      reason: 'rejected_by_courier',
      observedAt: CHECKED_AT,
    });
  });

  it('marks a waybill created before the funding invalid, even once delivered', () => {
    const createdAt = new Date('2026-12-10T08:00:00Z');
    for (const status of ['in_transit', 'delivered'] as const) {
      expect(judgeShipment(inTransit({ status, createdAt }), facts)).toEqual({
        outcome: 'invalid',
        reason: 'created_before_funding',
        observedAt: CHECKED_AT,
      });
    }
  });

  it('allows for courier clocks within the tolerance', () => {
    const justInside = new Date(FUNDED_AT.getTime() - CREATION_TOLERANCE_MS);
    const justOutside = new Date(justInside.getTime() - 1_000);
    expect(judgeShipment(inTransit({ createdAt: justInside }), facts).outcome).toBe('pending');
    expect(judgeShipment(inTransit({ createdAt: justOutside }), facts).outcome).toBe('invalid');
  });

  it('skips the age check when either time is unknown', () => {
    const old = new Date('2020-01-01T00:00:00Z');
    expect(judgeShipment(inTransit({ createdAt: old }), { ...facts, fundedAt: null })).toEqual({
      outcome: 'pending',
    });
    expect(judgeShipment(inTransit(), facts)).toEqual({ outcome: 'pending' });
  });

  it('marks a parcel bound for another city invalid', () => {
    const result = inTransit({ destinationCity: 'SIDOARJO, WARU' });
    expect(judgeShipment(result, { ...facts, destinationCity: 'Surabaya' })).toEqual({
      outcome: 'invalid',
      reason: 'destination_mismatch',
      observedAt: CHECKED_AT,
    });
    expect(judgeShipment(result, { ...facts, destinationCity: 'Kab. Sidoarjo' })).toEqual({
      outcome: 'pending',
    });
  });

  it('skips the city check when either city is unknown', () => {
    expect(judgeShipment(inTransit({ destinationCity: 'SIDOARJO' }), facts).outcome).toBe(
      'pending',
    );
    expect(judgeShipment(inTransit(), { ...facts, destinationCity: 'Surabaya' }).outcome).toBe(
      'pending',
    );
  });
});

describe('sameCity', () => {
  it.each([
    ['Pringsewu', 'PRINGSEWU, PRINGSEWU'],
    ['Kota Bandung', 'BANDUNG, CICENDO'],
    ['Kab. Bandung Barat', 'BANDUNG'],
    ['Jakarta Selatan', 'JAKARTA PUSAT, GAMBIR'],
    ['DKI Jakarta', 'JAKARTA BARAT'],
    ['Tangerang Selatan', 'TANGERANG'],
    ['Palangkaraya', 'PALANGKA RAYA'],
    ['D.I. Yogyakarta', 'YOGYAKARTA'],
  ])('matches %s with %s', (entered, reported) => {
    expect(sameCity(entered, reported)).toBe(true);
  });

  it.each([
    ['Surabaya', 'SIDOARJO, WARU'],
    ['Jakarta Barat', 'BANDUNG BARAT'],
    ['Medan', 'KOTA MAKASSAR'],
  ])('tells %s from %s', (entered, reported) => {
    expect(sameCity(entered, reported)).toBe(false);
  });

  it('cannot tell when a side holds no name', () => {
    expect(sameCity('Kota', 'MEDAN')).toBe(true);
    expect(sameCity('Medan', '-')).toBe(true);
  });
});

describe('placeNames', () => {
  it('keeps the names and drops kinds, directions and punctuation', () => {
    expect(placeNames('Kab. Bandung Barat')).toEqual(['bandung']);
    expect(placeNames('KOTA ADM. JAKARTA SELATAN, KEBAYORAN BARU')).toEqual([
      'jakarta',
      'kebayoran',
      'baru',
    ]);
  });
});

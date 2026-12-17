import { describe, expect, it } from 'vitest';

import { courierName } from './couriers.js';
import { DEAL_AMOUNT_MAX, DEAL_AMOUNT_MIN, DEAL_TIME_PARAMS, dealTimeParams } from './deal.js';
import {
  addDealPhotoSchema,
  addressSchema,
  baseUnitsSchema,
  createDealRequestSchema,
  createDealSchema,
  registerShipmentSchema,
  signatureSchema,
} from './schemas.js';

const draft = {
  title: 'iPhone 13 128GB',
  description: 'Mulus, baterai 89%.',
  category: 'gadget',
  amount: '650000000',
};

describe('primitive schemas', () => {
  it('lowercases addresses and rejects other shapes', () => {
    expect(addressSchema.parse('0xF39Fd6e51aad88F6F4ce6aB8827279cffFb92266')).toBe(
      '0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266',
    );
    expect(addressSchema.safeParse('0x1234').success).toBe(false);
    expect(addressSchema.safeParse('f39fd6e51aad88f6f4ce6ab8827279cfffb92266').success).toBe(false);
  });

  it('reads base units only from canonical decimal strings', () => {
    expect(baseUnitsSchema.parse('650000000')).toBe(650_000_000n);
    expect(baseUnitsSchema.parse('0')).toBe(0n);
    for (const bad of ['0650', '1.5', '-1', '1e9', '', ' 1']) {
      expect(baseUnitsSchema.safeParse(bad).success).toBe(false);
    }
    expect(baseUnitsSchema.safeParse(650_000_000).success).toBe(false);
  });

  it('accepts even-length hex signatures up to 4 KiB', () => {
    expect(signatureSchema.parse(`0x${'AB'.repeat(65)}`)).toBe(`0x${'ab'.repeat(65)}`);
    expect(signatureSchema.safeParse(`0x${'a'.repeat(129)}`).success).toBe(false);
    expect(signatureSchema.safeParse(`0x${'ab'.repeat(4097)}`).success).toBe(false);
  });
});

describe('createDealSchema', () => {
  const demo = createDealSchema(dealTimeParams(true));
  const production = createDealSchema(dealTimeParams(false));

  it('parses a draft, trimming text and turning the amount into bigint', () => {
    expect(demo.parse({ ...draft, title: '  iPhone 13 128GB ' })).toEqual({
      ...draft,
      amount: 650_000_000n,
    });
  });

  it('accepts exactly Rp10.000 and Rp50.000.000 and nothing outside', () => {
    expect(demo.parse({ ...draft, amount: DEAL_AMOUNT_MIN.toString() }).amount).toBe(1_000_000n);
    expect(demo.parse({ ...draft, amount: DEAL_AMOUNT_MAX.toString() }).amount).toBe(
      5_000_000_000n,
    );
    expect(demo.safeParse({ ...draft, amount: (DEAL_AMOUNT_MIN - 1n).toString() }).success).toBe(
      false,
    );
    expect(demo.safeParse({ ...draft, amount: (DEAL_AMOUNT_MAX + 1n).toString() }).success).toBe(
      false,
    );
  });

  it('counts title characters like Postgres char_length', () => {
    // Two characters but three UTF-16 code units: still too short.
    expect(demo.safeParse({ ...draft, title: 'a😀' }).success).toBe(false);
    expect(demo.safeParse({ ...draft, title: 'ab😀' }).success).toBe(true);
    expect(demo.safeParse({ ...draft, title: '😀'.repeat(120) }).success).toBe(true);
    expect(demo.safeParse({ ...draft, title: '😀'.repeat(121) }).success).toBe(false);
  });

  it('requires a description, a known category and no unknown fields', () => {
    expect(demo.safeParse({ ...draft, description: '   ' }).success).toBe(false);
    expect(demo.safeParse({ ...draft, category: 'mobil' }).success).toBe(false);
    expect(demo.safeParse({ ...draft, status: 'funded' }).success).toBe(false);
  });

  it('lowercases the buyer of a private offer', () => {
    expect(
      demo.parse({ ...draft, buyerAddress: '0x70997970C51812dc3A010C7d01b50e0d17dc79C8' })
        .buyerAddress,
    ).toBe('0x70997970c51812dc3a010c7d01b50e0d17dc79c8');
  });

  it('bounds each window by the mode', () => {
    expect(demo.safeParse({ ...draft, windows: { ship: 60 } }).success).toBe(true);
    expect(demo.safeParse({ ...draft, windows: { ship: 59 } }).success).toBe(false);
    expect(production.safeParse({ ...draft, windows: { ship: 60 } }).success).toBe(false);
    expect(production.safeParse({ ...draft, windows: { delivery: 3600 } }).success).toBe(true);
    expect(demo.safeParse({ ...draft, windows: { inspection: 30 * 86_400 + 1 } }).success).toBe(
      false,
    );
    expect(demo.safeParse({ ...draft, windows: { ship: 90.5 } }).success).toBe(false);
  });

  it('has a request form that accepts the windows of either mode', () => {
    expect(createDealRequestSchema.safeParse({ ...draft, windows: { ship: 60 } }).success).toBe(
      true,
    );
    expect(
      createDealRequestSchema.safeParse({ ...draft, windows: { ship: 30 * 86_400 } }).success,
    ).toBe(true);
  });
});

describe('deal time parameters', () => {
  it('match the PRD values, the bounds of contracts/script/Deploy.s.sol and the oracle prompt', () => {
    expect(DEAL_TIME_PARAMS.demo).toEqual({
      defaultWindows: { ship: 300, delivery: 600, inspection: 300 },
      minWindow: 60,
      maxWindow: 2_592_000,
      offerTtl: 3_600,
      evidenceWindow: 180,
      trackingInterval: 15,
    });
    expect(DEAL_TIME_PARAMS.production).toEqual({
      defaultWindows: { ship: 259_200, delivery: 1_209_600, inspection: 172_800 },
      minWindow: 3_600,
      maxWindow: 2_592_000,
      offerTtl: 604_800,
      evidenceWindow: 86_400,
      trackingInterval: 1_800,
    });
  });
});

describe('addDealPhotoSchema', () => {
  const photo = { mimeType: 'image/jpeg', sha256: `0x${'AA'.repeat(32)}`, sizeBytes: 1024 };

  it('accepts JPEG, PNG and WebP up to 10 MiB at positions 0 to 9', () => {
    expect(addDealPhotoSchema.parse({ ...photo, position: 9 })).toEqual({
      ...photo,
      sha256: `0x${'aa'.repeat(32)}`,
      position: 9,
    });
    expect(addDealPhotoSchema.safeParse({ ...photo, mimeType: 'image/gif' }).success).toBe(false);
    expect(
      addDealPhotoSchema.safeParse({ ...photo, sizeBytes: 10 * 1024 * 1024 + 1 }).success,
    ).toBe(false);
    expect(addDealPhotoSchema.safeParse({ ...photo, position: 10 }).success).toBe(false);
  });
});

describe('registerShipmentSchema', () => {
  it('keeps the destination city the seller entered, and none when left empty', () => {
    const parcel = { courierCode: 'jne', trackingNumber: 'DEMO-OK-1234' };
    expect(
      registerShipmentSchema.parse({ ...parcel, destinationCity: '  Kab.  Bandung Barat ' }),
    ).toMatchObject({ destinationCity: 'Kab. Bandung Barat' });
    expect(registerShipmentSchema.parse({ ...parcel, destinationCity: '   ' })).toMatchObject({
      destinationCity: null,
    });
    for (const destinationCity of ['Jakarta<script>', 'Kota\nBandung', 'B'.repeat(81)]) {
      expect(registerShipmentSchema.safeParse({ ...parcel, destinationCity }).success).toBe(false);
    }
  });

  it('trims and upper-cases the tracking number of a known courier', () => {
    expect(
      registerShipmentSchema.parse({ courierCode: 'jne', trackingNumber: '  demo-ok-1234 ' }),
    ).toEqual({ courierCode: 'jne', trackingNumber: 'DEMO-OK-1234', destinationCity: null });
    expect(courierName('jnt')).toBe('J&T Express');
    expect(courierName('kilat')).toBe('kilat');
  });

  it('refuses unknown couriers and malformed tracking numbers', () => {
    const valid = { courierCode: 'sicepat', trackingNumber: '004123456789' };
    expect(registerShipmentSchema.safeParse(valid).success).toBe(true);
    for (const trackingNumber of ['12345', '-12345678', 'JX 123456', 'JX_123456', 'A'.repeat(41)]) {
      expect(registerShipmentSchema.safeParse({ ...valid, trackingNumber }).success).toBe(false);
    }
    expect(registerShipmentSchema.safeParse({ ...valid, courierCode: 'kilat' }).success).toBe(
      false,
    );
    expect(registerShipmentSchema.safeParse({ ...valid, note: 'x' }).success).toBe(false);
  });
});

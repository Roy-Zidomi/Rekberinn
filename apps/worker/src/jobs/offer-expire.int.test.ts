import { randomBytes } from 'node:crypto';

import { createDb, sql, type Db, type DealStatus } from '@rekberin/db';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';

import { expireOffer, OfferNotDueError } from './offer-expire.js';

describe('offer.expire', () => {
  let db: Db;
  let sellerId: string;

  beforeAll(async () => {
    db = createDb({ connectionString: inject('databaseUrl') });
    const seller = await db
      .insertInto('users')
      .values({ wallet_address: `0x${randomBytes(20).toString('hex')}` })
      .returning('id')
      .executeTakeFirstOrThrow();
    sellerId = seller.id;
  });

  afterAll(async () => {
    await db.destroy();
  });

  /** A signed offer that expires `secondsFromNow` from now (negative: already expired). */
  async function insertDeal(secondsFromNow: number, status: DealStatus = 'awaiting_payment') {
    const funded = !['draft', 'awaiting_payment', 'expired', 'cancelled'].includes(status);
    const row = await db
      .insertInto('deals')
      .values({
        public_code: randomBytes(4).toString('hex').toUpperCase(),
        seller_id: sellerId,
        title: 'Kamera mirrorless',
        description: 'Lengkap dengan lensa kit.',
        category: 'gadget',
        chain_id: 31337,
        escrow_address: '0xe7f1725e7734ce288f8367e1bb143e90bb3f0512',
        token_address: '0x5fbdb2315678afecb367f032d93f642f64180aa3',
        token_decimals: 2,
        amount: '650000000',
        deal_ref: randomBytes(32),
        onchain_deal_id: randomBytes(32),
        terms: '{}',
        terms_hash: randomBytes(32),
        ship_window_sec: 300,
        delivery_window_sec: 600,
        inspection_window_sec: 300,
        offer_expires_at: sql<Date>`now() + make_interval(secs => ${secondsFromNow})`,
        seller_signature: randomBytes(65),
        status,
        ...(funded
          ? { buyer_address: `0x${randomBytes(20).toString('hex')}`, funded_at: new Date() }
          : {}),
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    return row.id;
  }

  async function statusOf(dealId: string): Promise<DealStatus> {
    const deal = await db
      .selectFrom('deals')
      .select('status')
      .where('id', '=', dealId)
      .executeTakeFirstOrThrow();
    return deal.status;
  }

  it('expires an unpaid offer after its deadline, once', async () => {
    const dealId = await insertDeal(-1);

    await expect(expireOffer(db, { dealId })).resolves.toBe('expired');
    expect(await statusOf(dealId)).toBe('expired');
    await expect(expireOffer(db, { dealId })).resolves.toBe('unchanged');
    expect(await statusOf(dealId)).toBe('expired');
  });

  it('asks to run again while the offer can still be paid', async () => {
    const dealId = await insertDeal(60);

    await expect(expireOffer(db, { dealId })).rejects.toBeInstanceOf(OfferNotDueError);
    expect(await statusOf(dealId)).toBe('awaiting_payment');
  });

  it.each<DealStatus>(['funded', 'cancelled'])('leaves a %s deal alone', async (status) => {
    const dealId = await insertDeal(-1, status);

    await expect(expireOffer(db, { dealId })).resolves.toBe('unchanged');
    expect(await statusOf(dealId)).toBe(status);
  });
});

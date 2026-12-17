import type { NestExpressApplication } from '@nestjs/platform-express';
import { bytesToHex, type Db } from '@rekberin/db';
import { offerTypedDataJsonSchema } from '@rekberin/shared';
import { decryptString, trackingHash, trackingNumberAad } from '@rekberin/shared/crypto';
import request from 'supertest';
import { generatePrivateKey, privateKeyToAccount, type PrivateKeyAccount } from 'viem/accounts';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';

import { DB } from '../db/db.module.js';
import {
  createTestApp,
  TEST_ENCRYPTION_KEY,
  TEST_TRACKING_HMAC_KEY,
  testEnv,
} from '../testing/app.js';
import { client, errorCode } from '../testing/http.js';
import { signIn, type TestSession } from '../testing/siwe.js';

import type {
  OfferResponse,
  PartyDealView,
  PublicDealView,
  RegisterShipmentResponse,
} from './deals.schemas.js';

interface Wallet {
  account: PrivateKeyAccount;
  session: TestSession;
}

/**
 * `POST /deals/:id/shipment` (docs/02-ARSITEKTUR.md, Alur 2): the seller registers the courier and
 * tracking number of a paid deal and gets the `trackingHash` for `markShipped`.
 */
describe('shipments', () => {
  let app: NestExpressApplication;
  let db: Db;

  beforeAll(async () => {
    app = await createTestApp(testEnv(inject('apiEnv')));
    db = app.get<Db>(DB);
  });

  afterAll(async () => {
    await app.close();
  });

  async function wallet(): Promise<Wallet> {
    const account = privateKeyToAccount(generatePrivateKey());
    return { account, session: await signIn(app, account) };
  }

  /** A signed offer, waiting for payment. */
  async function offeredDeal(seller: Wallet): Promise<PartyDealView> {
    const deal = (
      await client(app, seller.session)
        .post('/deals')
        .send({
          title: 'Kamera mirrorless bekas',
          description: 'Shutter count 8 ribu, lensa kit.',
          category: 'gadget',
          amount: '450000000',
        })
        .expect(201)
    ).body as PartyDealView;
    const offer = (await client(app, seller.session).get(`/deals/${deal.id}/offer`).expect(200))
      .body as OfferResponse;
    const signature = await seller.account.signTypedData(
      offerTypedDataJsonSchema.parse(offer.typedData),
    );
    await client(app, seller.session)
      .post(`/deals/${deal.id}/offer-signature`)
      .send({ signature })
      .expect(200);
    return deal;
  }

  /** What the indexer writes when `DealFunded` arrives. */
  async function markFunded(dealId: string, buyer: Wallet): Promise<void> {
    await db
      .updateTable('deals')
      .set({
        status: 'funded',
        buyer_id: buyer.session.user.id,
        buyer_address: buyer.account.address.toLowerCase(),
        funded_at: new Date(),
      })
      .where('id', '=', dealId)
      .execute();
  }

  function ship(seller: Wallet, dealId: string, body: Record<string, unknown>) {
    return client(app, seller.session).post(`/deals/${dealId}/shipment`).send(body);
  }

  it('stores the tracking number encrypted and returns its hash for markShipped', async () => {
    const seller = await wallet();
    const buyer = await wallet();
    const deal = await offeredDeal(seller);
    const parcel = { courierCode: 'jne', trackingNumber: ' demo-ok-0001 ' };

    const unpaid = await ship(seller, deal.id, parcel).expect(409);
    expect(errorCode(unpaid)).toBe('DEAL_NOT_FUNDED');
    await markFunded(deal.id, buyer);
    const notSeller = await client(app, buyer.session)
      .post(`/deals/${deal.id}/shipment`)
      .send(parcel)
      .expect(403);
    expect(errorCode(notSeller)).toBe('DEAL_ROLE_REQUIRED');

    const registered = (await ship(seller, deal.id, parcel).expect(200))
      .body as RegisterShipmentResponse;
    const expectedHash = trackingHash(TEST_TRACKING_HMAC_KEY, 'jne', 'DEMO-OK-0001');
    expect(registered).toEqual({
      trackingHash: expectedHash,
      shipment: {
        courierCode: 'jne',
        trackingNumber: 'DEMO-OK-0001',
        status: 'registered',
        destinationCity: null,
        lastCheckedAt: null,
        deliveredAt: null,
        events: [],
      },
    });

    const row = await db
      .selectFrom('shipments')
      .select(['courier_code', 'tracking_number_enc', 'tracking_hash', 'status'])
      .where('deal_id', '=', deal.id)
      .executeTakeFirstOrThrow();
    expect(row.courier_code).toBe('jne');
    expect(bytesToHex(row.tracking_hash)).toBe(expectedHash);
    expect(
      decryptString(TEST_ENCRYPTION_KEY, row.tracking_number_enc, trackingNumberAad(deal.id)),
    ).toBe('DEMO-OK-0001');
    // Bound to its deal: copied to another deal's row it no longer decrypts.
    const otherDeal = trackingNumberAad('00000000-0000-4000-8000-000000000000');
    expect(() => decryptString(TEST_ENCRYPTION_KEY, row.tracking_number_enc, otherDeal)).toThrow();

    // A retried request changes nothing and is not audited twice.
    const again = (await ship(seller, deal.id, parcel).expect(200))
      .body as RegisterShipmentResponse;
    expect(again.trackingHash).toBe(expectedHash);
    const audits = await db
      .selectFrom('audit_logs')
      .select('data')
      .where('action', '=', 'deal.shipment_registered')
      .where('entity_id', '=', deal.id)
      .execute();
    expect(audits).toEqual([{ data: { courierCode: 'jne', trackingHash: expectedHash } }]);
    expect(JSON.stringify(audits)).not.toContain('DEMO-OK-0001');

    // Before the escrow records the shipment, the seller may correct a typo.
    const corrected = (
      await ship(seller, deal.id, { courierCode: 'jne', trackingNumber: 'DEMO-OK-0002' }).expect(
        200,
      )
    ).body as RegisterShipmentResponse;
    expect(corrected.trackingHash).toBe(
      trackingHash(TEST_TRACKING_HMAC_KEY, 'jne', 'DEMO-OK-0002'),
    );

    const asBuyer = (await client(app, buyer.session).get(`/deals/${deal.id}`).expect(200))
      .body as PartyDealView;
    expect(asBuyer.shipment).toEqual({
      courierCode: 'jne',
      trackingNumber: 'DEMO-OK-0002',
      status: 'registered',
      destinationCity: null,
      lastCheckedAt: null,
      deliveredAt: null,
      events: [],
    });
    const anonymous = (await request(app.getHttpServer()).get(`/d/${deal.publicCode}`).expect(200))
      .body as PublicDealView;
    expect(anonymous.shipment).toBeNull();
    const stranger = await wallet();
    const asStranger = (
      await client(app, stranger.session).get(`/d/${deal.publicCode}`).expect(200)
    ).body as PublicDealView;
    expect(asStranger.shipment).toBeNull();
    const asSeller = (await client(app, seller.session).get(`/d/${deal.publicCode}`).expect(200))
      .body as PublicDealView;
    expect(asSeller.shipment?.trackingNumber).toBe('DEMO-OK-0002');

    // Once DealShipped is indexed the number is fixed; repeating it is still fine.
    await db.updateTable('deals').set({ status: 'shipped' }).where('id', '=', deal.id).execute();
    await db
      .updateTable('shipments')
      .set({ status: 'in_transit' })
      .where('deal_id', '=', deal.id)
      .execute();
    const locked = await ship(seller, deal.id, {
      courierCode: 'jne',
      trackingNumber: 'DEMO-OK-0003',
    }).expect(409);
    expect(errorCode(locked)).toBe('DEAL_NOT_FUNDED');
    const repeated = (
      await ship(seller, deal.id, { courierCode: 'jne', trackingNumber: 'demo-ok-0002' }).expect(
        200,
      )
    ).body as RegisterShipmentResponse;
    expect(repeated.shipment.status).toBe('in_transit');
  });

  it('keeps the destination city, and shows the courier history to the parties', async () => {
    const seller = await wallet();
    const buyer = await wallet();
    const deal = await offeredDeal(seller);
    await markFunded(deal.id, buyer);
    const parcel = { courierCode: 'sicepat', trackingNumber: '004455667788' };

    const registered = (
      await ship(seller, deal.id, { ...parcel, destinationCity: ' Kota  Bandung ' }).expect(200)
    ).body as RegisterShipmentResponse;
    expect(registered.shipment.destinationCity).toBe('Kota Bandung');
    // Until the escrow records the shipment, the city may be corrected with the same number.
    const corrected = (
      await ship(seller, deal.id, { ...parcel, destinationCity: 'Kab. Bandung' }).expect(200)
    ).body as RegisterShipmentResponse;
    expect(corrected).toMatchObject({
      trackingHash: registered.trackingHash,
      shipment: { destinationCity: 'Kab. Bandung' },
    });
    const invalid = await ship(seller, deal.id, { ...parcel, destinationCity: 'Bandung<br>' });
    expect(invalid.status).toBe(400);

    // What the indexer and the oracle write once the parcel is on its way.
    await db.updateTable('deals').set({ status: 'shipped' }).where('id', '=', deal.id).execute();
    const { id: shipmentId } = await db
      .updateTable('shipments')
      .set({ status: 'in_transit', last_checked_at: new Date('2026-12-17T03:05:00Z') })
      .where('deal_id', '=', deal.id)
      .returning('id')
      .executeTakeFirstOrThrow();
    await db
      .insertInto('shipment_events')
      .values([
        {
          shipment_id: shipmentId,
          occurred_at: new Date('2026-12-17T03:00:00Z'),
          status_text: 'Paket diproses di gudang sortir',
          location: 'BANDUNG',
        },
        {
          shipment_id: shipmentId,
          occurred_at: new Date('2026-12-16T10:00:00Z'),
          status_text: 'Paket diterima di gerai pengirim',
          location: null,
        },
      ])
      .execute();

    // Shipped, the city is fixed: the same number with another city changes nothing.
    const late = (
      await ship(seller, deal.id, { ...parcel, destinationCity: 'Surabaya' }).expect(200)
    ).body as RegisterShipmentResponse;
    expect(late.shipment.destinationCity).toBe('Kab. Bandung');

    const asBuyer = (await client(app, buyer.session).get(`/deals/${deal.id}`).expect(200))
      .body as PartyDealView;
    expect(asBuyer.shipment).toEqual({
      courierCode: 'sicepat',
      trackingNumber: '004455667788',
      status: 'in_transit',
      destinationCity: 'Kab. Bandung',
      lastCheckedAt: '2026-12-17T03:05:00.000Z',
      deliveredAt: null,
      events: [
        {
          occurredAt: '2026-12-16T10:00:00.000Z',
          description: 'Paket diterima di gerai pengirim',
          location: null,
        },
        {
          occurredAt: '2026-12-17T03:00:00.000Z',
          description: 'Paket diproses di gudang sortir',
          location: 'BANDUNG',
        },
      ],
    });
    const anonymous = (await request(app.getHttpServer()).get(`/d/${deal.publicCode}`).expect(200))
      .body as PublicDealView;
    expect(anonymous.shipment).toBeNull();
  });

  it('refuses a tracking number that another deal used, and unknown couriers', async () => {
    const first = await wallet();
    const second = await wallet();
    const buyer = await wallet();
    const dealA = await offeredDeal(first);
    const dealB = await offeredDeal(second);
    await markFunded(dealA.id, buyer);
    await markFunded(dealB.id, buyer);

    await ship(first, dealA.id, { courierCode: 'sicepat', trackingNumber: '004400112233' }).expect(
      200,
    );
    const reused = await ship(second, dealB.id, {
      courierCode: 'sicepat',
      trackingNumber: '004400112233',
    }).expect(409);
    expect(errorCode(reused)).toBe('TRACKING_ALREADY_USED');
    // The hash covers the courier too, so the same digits at another courier are another parcel.
    await ship(second, dealB.id, { courierCode: 'jnt', trackingNumber: '004400112233' }).expect(
      200,
    );

    const unknown = await ship(second, dealB.id, {
      courierCode: 'kilat',
      trackingNumber: '004400112299',
    }).expect(400);
    expect(errorCode(unknown)).toBe('VALIDATION_FAILED');
  });
});

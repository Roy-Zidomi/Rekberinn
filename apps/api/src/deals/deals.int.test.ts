import { createHash, randomBytes } from 'node:crypto';

import type { NestExpressApplication } from '@nestjs/platform-express';
import { sql, type Db } from '@rekberin/db';
import {
  buildTerms,
  canonicalJson,
  canonicalTerms,
  computeDealId,
  hashTerms,
  offerTypedDataJsonSchema,
  type TermsPhoto,
} from '@rekberin/shared';
import request from 'supertest';
import { verifyTypedData, type Hex } from 'viem';
import { generatePrivateKey, privateKeyToAccount, type PrivateKeyAccount } from 'viem/accounts';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';

import { DB } from '../db/db.module.js';
import { createTestApp, testEnv } from '../testing/app.js';
import { client, errorCode } from '../testing/http.js';
import { signIn, type TestSession } from '../testing/siwe.js';

import type {
  AddPhotoResponse,
  MyDealsResponse,
  OfferResponse,
  PartyDealView,
  PublicDealView,
} from './deals.schemas.js';

const DRAFT = {
  title: 'iPhone 13 128GB',
  description: 'Mulus, baterai 89%, lengkap dengan dus.',
  category: 'gadget',
  amount: '650000000', // Rp6.500.000
} as const;

const ESCROW = '0xe7f1725e7734ce288f8367e1bb143e90bb3f0512';
const MIDR = '0x5fbdb2315678afecb367f032d93f642f64180aa3';

interface Wallet {
  account: PrivateKeyAccount;
  session: TestSession;
}

interface PhotoRequest {
  mimeType: 'image/jpeg';
  sha256: Hex;
  sizeBytes: number;
}

function photoOf(bytes: Buffer): PhotoRequest {
  return {
    mimeType: 'image/jpeg',
    sha256: `0x${createHash('sha256').update(bytes).digest('hex')}`,
    sizeBytes: bytes.length,
  };
}

async function put(upload: AddPhotoResponse['upload'], body: Buffer): Promise<number> {
  const response = await fetch(upload.url, { method: 'PUT', headers: upload.headers, body });
  return response.status;
}

describe('deals', () => {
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

  async function createDraft(
    seller: Wallet,
    extra: Record<string, unknown> = {},
  ): Promise<PartyDealView> {
    const response = await client(app, seller.session)
      .post('/deals')
      .send({ ...DRAFT, ...extra })
      .expect(201);
    return response.body as PartyDealView;
  }

  async function signOffer(seller: Wallet, dealId: string): Promise<Hex> {
    const offer = (await client(app, seller.session).get(`/deals/${dealId}/offer`).expect(200))
      .body as OfferResponse;
    const signature = await seller.account.signTypedData(
      offerTypedDataJsonSchema.parse(offer.typedData),
    );
    await client(app, seller.session)
      .post(`/deals/${dealId}/offer-signature`)
      .send({ signature })
      .expect(200);
    return signature;
  }

  it('creates a draft with canonical terms, its on-chain id and the demo windows', async () => {
    const seller = await wallet();
    const deal = await createDraft(seller);

    expect(deal).toMatchObject({
      status: 'draft',
      ...DRAFT,
      token: { address: MIDR, decimals: 2 },
      chainId: 31337,
      escrowAddress: ESCROW,
      sellerAddress: seller.account.address.toLowerCase(),
      offerBuyerAddress: null,
      buyerAddress: null,
      windows: { ship: 300, delivery: 600, inspection: 300 },
      photos: [],
      viewerRoles: ['seller'],
    });
    expect(deal.publicCode).toMatch(/^[A-Z0-9]{8}$/);
    expect(deal.dealRef).toMatch(/^0x[0-9a-f]{64}$/);
    expect(deal.onchainDealId).toBe(computeDealId(seller.account.address, deal.dealRef as Hex));
    const terms = buildTerms({ ...DRAFT, photos: [] });
    expect(deal.termsHash).toBe(hashTerms(terms));

    // Demo offers can be paid for one hour, until a whole second.
    const expiresAt = new Date(deal.offerExpiresAt).getTime();
    expect(expiresAt % 1000).toBe(0);
    expect(expiresAt - new Date(deal.createdAt).getTime()).toBeGreaterThan(3_599_000);
    expect(expiresAt - new Date(deal.createdAt).getTime()).toBeLessThanOrEqual(3_600_000);

    const row = await db
      .selectFrom('deals')
      .select(['terms', 'amount'])
      .where('id', '=', deal.id)
      .executeTakeFirstOrThrow();
    expect(canonicalJson(row.terms)).toBe(canonicalTerms(terms));
    expect(row.amount).toBe('650000000');
    await db
      .selectFrom('audit_logs')
      .select('id')
      .where('action', '=', 'deal.create')
      .where('entity_id', '=', deal.id)
      .executeTakeFirstOrThrow();
  });

  it.each([
    ['an amount below Rp10.000', { amount: '999999' }, 'amount'],
    ['an amount above Rp50.000.000', { amount: '5000000001' }, 'amount'],
    ['an amount as a JSON number', { amount: 650000000 }, 'amount'],
    ['a window under the demo minimum', { windows: { ship: 30 } }, 'windows.ship'],
    ['a window over 30 days', { windows: { inspection: 31 * 86_400 } }, 'windows.inspection'],
    ['an unknown category', { category: 'mobil' }, 'category'],
    ['a two-character title', { title: 'HP' }, 'title'],
  ])('refuses a draft with %s', async (_label, extra, path) => {
    const seller = await wallet();
    const response = await client(app, seller.session)
      .post('/deals')
      .send({ ...DRAFT, ...extra })
      .expect(400);

    expect(errorCode(response)).toBe('VALIDATION_FAILED');
    expect(response.body).toMatchObject({
      error: { details: [expect.objectContaining({ path })] },
    });
  });

  it('refuses a private offer to the seller, and drafts without the CSRF token', async () => {
    const seller = await wallet();
    const self = await client(app, seller.session)
      .post('/deals')
      .send({ ...DRAFT, buyerAddress: seller.account.address })
      .expect(400);
    expect(self.body).toMatchObject({ error: { details: [{ path: 'buyerAddress' }] } });

    const noToken = await request(app.getHttpServer())
      .post('/deals')
      .set('cookie', seller.session.cookie)
      .send(DRAFT)
      .expect(403);
    expect(errorCode(noToken)).toBe('CSRF_FAILED');
  });

  it('puts photo hashes into the terms and accepts uploads of exactly those bytes', async () => {
    const seller = await wallet();
    const deal = await createDraft(seller);
    const bytes = randomBytes(2048);
    const photo = photoOf(bytes);

    const added = (
      await client(app, seller.session).post(`/deals/${deal.id}/media`).send(photo).expect(201)
    ).body as AddPhotoResponse;
    const listed: TermsPhoto = { position: 0, sha256: photo.sha256, mimeType: 'image/jpeg' };
    expect(added.photo).toMatchObject({
      position: 0,
      mimeType: 'image/jpeg',
      sha256: photo.sha256,
    });
    expect(added.termsHash).toBe(hashTerms(buildTerms({ ...DRAFT, photos: [listed] })));

    // Storage refuses other bytes of the same length.
    expect(await put(added.upload, randomBytes(2048))).toBe(400);
    const missing = await client(app, seller.session).get(`/deals/${deal.id}/offer`).expect(409);
    expect(errorCode(missing)).toBe('PHOTOS_NOT_UPLOADED');

    expect(await put(added.upload, bytes)).toBe(200);
    const offer = (await client(app, seller.session).get(`/deals/${deal.id}/offer`).expect(200))
      .body as OfferResponse;
    expect(offer.typedData.message.termsHash).toBe(added.termsHash);
    expect(offer.signature).toBeNull();

    const view = (await client(app, seller.session).get(`/deals/${deal.id}`).expect(200))
      .body as PartyDealView;
    expect(view.termsHash).toBe(added.termsHash);
    const [first] = view.photos;
    expect(first).toMatchObject({ position: 0, sha256: photo.sha256 });
    const download = await fetch(first?.url ?? '');
    expect(Buffer.from(await download.arrayBuffer()).equals(bytes)).toBe(true);
  });

  it('takes up to 10 photos and replaces the one at a repeated position', async () => {
    const seller = await wallet();
    const deal = await createDraft(seller);
    const api = client(app, seller.session);
    for (let index = 0; index < 10; index += 1) {
      await api
        .post(`/deals/${deal.id}/media`)
        .send(photoOf(randomBytes(64)))
        .expect(201);
    }

    const full = await api
      .post(`/deals/${deal.id}/media`)
      .send(photoOf(randomBytes(64)))
      .expect(409);
    expect(errorCode(full)).toBe('PHOTO_LIMIT_REACHED');

    const replacement = photoOf(randomBytes(64));
    const replaced = (
      await api
        .post(`/deals/${deal.id}/media`)
        .send({ ...replacement, position: 3 })
        .expect(201)
    ).body as AddPhotoResponse;
    const photos = await db
      .selectFrom('deal_media')
      .select(['position', 'sha256'])
      .where('deal_id', '=', deal.id)
      .orderBy('position')
      .execute();
    expect(photos).toHaveLength(10);
    expect(`0x${photos[3]?.sha256.toString('hex') ?? ''}`).toBe(replacement.sha256);
    expect(replaced.photo.position).toBe(3);
  });

  it('signs the offer, queues its expiry and publishes the link', async () => {
    const seller = await wallet();
    const deal = await createDraft(seller);
    await request(app.getHttpServer()).get(`/d/${deal.publicCode}`).expect(404);

    const offer = (await client(app, seller.session).get(`/deals/${deal.id}/offer`).expect(200))
      .body as OfferResponse;
    const typedData = offerTypedDataJsonSchema.parse(offer.typedData);
    const forged = await privateKeyToAccount(generatePrivateKey()).signTypedData(typedData);
    const refused = await client(app, seller.session)
      .post(`/deals/${deal.id}/offer-signature`)
      .send({ signature: forged })
      .expect(400);
    expect(errorCode(refused)).toBe('OFFER_SIGNATURE_INVALID');

    const signature = await seller.account.signTypedData(typedData);
    const signed = (
      await client(app, seller.session)
        .post(`/deals/${deal.id}/offer-signature`)
        .send({ signature })
        .expect(200)
    ).body as PartyDealView;
    expect(signed.status).toBe('awaiting_payment');
    // A retried request with the same signature succeeds without queueing twice.
    await client(app, seller.session)
      .post(`/deals/${deal.id}/offer-signature`)
      .send({ signature })
      .expect(200);

    const jobs = await db
      .selectFrom('jobs')
      .select(['queue', 'payload', 'run_at', 'status'])
      .where('idempotency_key', '=', `offer.expire:${deal.id}`)
      .execute();
    expect(jobs).toEqual([
      {
        queue: 'offer.expire',
        payload: { dealId: deal.id },
        run_at: new Date(new Date(deal.offerExpiresAt).getTime() + 1000),
        status: 'queued',
      },
    ]);
    await db
      .selectFrom('audit_logs')
      .select('id')
      .where('action', '=', 'deal.offer_signed')
      .where('entity_id', '=', deal.id)
      .executeTakeFirstOrThrow();

    const late = await client(app, seller.session)
      .post(`/deals/${deal.id}/media`)
      .send(photoOf(randomBytes(64)))
      .expect(409);
    expect(errorCode(late)).toBe('DEAL_NOT_DRAFT');

    const link = (
      await request(app.getHttpServer()).get(`/d/${deal.publicCode.toLowerCase()}`).expect(200)
    ).body as PublicDealView;
    expect(link).toMatchObject({ id: deal.id, status: 'awaiting_payment', viewerRoles: [] });
    expect(link.offer).toEqual({ typedData: offer.typedData, signature });
    const fromLink = offerTypedDataJsonSchema.parse(link.offer?.typedData);
    await expect(
      verifyTypedData({ ...fromLink, address: seller.account.address, signature }),
    ).resolves.toBe(true);
  });

  it('refuses to sign an offer that already expired', async () => {
    const seller = await wallet();
    const deal = await createDraft(seller);
    const offer = (await client(app, seller.session).get(`/deals/${deal.id}/offer`).expect(200))
      .body as OfferResponse;
    const signature = await seller.account.signTypedData(
      offerTypedDataJsonSchema.parse(offer.typedData),
    );
    await db
      .updateTable('deals')
      .set({ offer_expires_at: sql<Date>`date_trunc('second', now()) - interval '1 second'` })
      .where('id', '=', deal.id)
      .execute();

    const response = await client(app, seller.session)
      .post(`/deals/${deal.id}/offer-signature`)
      .send({ signature })
      .expect(409);
    expect(errorCode(response)).toBe('OFFER_EXPIRED');
  });

  it('shows a deal to its parties, to panelists once on review and to admins only', async () => {
    const seller = await wallet();
    const buyer = await wallet();
    const stranger = await wallet();
    const deal = await createDraft(seller, { buyerAddress: buyer.account.address });

    // A draft stays the seller's, even when it names a buyer.
    expect(errorCode(await client(app, buyer.session).get(`/deals/${deal.id}`).expect(404))).toBe(
      'DEAL_NOT_FOUND',
    );
    await signOffer(seller, deal.id);

    const asBuyer = (await client(app, buyer.session).get(`/deals/${deal.id}`).expect(200))
      .body as PartyDealView;
    expect(asBuyer.viewerRoles).toEqual(['buyer']);
    expect(asBuyer.offerBuyerAddress).toBe(buyer.account.address.toLowerCase());
    const sellerOnly = await client(app, buyer.session).get(`/deals/${deal.id}/offer`).expect(403);
    expect(errorCode(sellerOnly)).toBe('DEAL_ROLE_REQUIRED');

    await client(app, stranger.session).get(`/deals/${deal.id}`).expect(404);
    await client(app, stranger.session).get('/deals/not-a-uuid').expect(404);

    const dispute = await db
      .insertInto('disputes')
      .values({ deal_id: deal.id, reason: 'not_received', reason_hash: randomBytes(32) })
      .returning('id')
      .executeTakeFirstOrThrow();
    await db
      .insertInto('user_roles')
      .values({ user_id: stranger.session.user.id, role: 'panelist' })
      .execute();
    // Holding the role is not enough: the deal must be on panel review.
    await client(app, stranger.session).get(`/deals/${deal.id}`).expect(404);
    await db
      .insertInto('panel_reviews')
      .values({ dispute_id: dispute.id, reason: 'appeal' })
      .execute();
    const asPanelist = (await client(app, stranger.session).get(`/deals/${deal.id}`).expect(200))
      .body as PartyDealView;
    expect(asPanelist.viewerRoles).toEqual(['panelist']);

    const admin = await wallet();
    await db
      .insertInto('user_roles')
      .values({ user_id: admin.session.user.id, role: 'admin' })
      .execute();
    const asAdmin = (await client(app, admin.session).get(`/deals/${deal.id}`).expect(200))
      .body as PartyDealView;
    expect(asAdmin.viewerRoles).toEqual(['admin']);

    const views = await db
      .selectFrom('audit_logs')
      .select(['actor_user_id', 'actor_kind'])
      .where('action', '=', 'deal.view')
      .where('entity_id', '=', deal.id)
      .orderBy('id')
      .execute();
    expect(views).toEqual([
      { actor_user_id: stranger.session.user.id, actor_kind: 'panelist' },
      { actor_user_id: admin.session.user.id, actor_kind: 'admin' },
    ]);
  });

  it('lists my deals per role, newest first, a page at a time', async () => {
    const seller = await wallet();
    const buyer = await wallet();
    const first = await createDraft(seller, { title: 'Deal pertama' });
    const second = await createDraft(seller, {
      title: 'Deal kedua',
      buyerAddress: buyer.account.address,
    });
    const third = await createDraft(seller, {
      title: 'Deal ketiga',
      buyerAddress: buyer.account.address,
    });
    await signOffer(seller, second.id);

    const mine = (await client(app, seller.session).get('/me/deals').expect(200))
      .body as MyDealsResponse;
    expect(mine.deals.map((deal) => [deal.id, deal.role])).toEqual([
      [third.id, 'seller'],
      [second.id, 'seller'],
      [first.id, 'seller'],
    ]);

    // The buyer sees the signed private offer, not the draft that names them.
    const bought = (await client(app, buyer.session).get('/me/deals?role=buyer').expect(200))
      .body as MyDealsResponse;
    expect(bought.deals).toEqual([
      expect.objectContaining({ id: second.id, role: 'buyer', status: 'awaiting_payment' }),
    ]);
    const asSeller = (await client(app, buyer.session).get('/me/deals?role=seller').expect(200))
      .body as MyDealsResponse;
    expect(asSeller.deals).toEqual([]);

    const page = (await client(app, seller.session).get('/me/deals?limit=2').expect(200))
      .body as MyDealsResponse;
    expect(page.deals.map((deal) => deal.id)).toEqual([third.id, second.id]);
    const next = (
      await client(app, seller.session).get(`/me/deals?limit=2&before=${second.id}`).expect(200)
    ).body as MyDealsResponse;
    expect(next.deals.map((deal) => deal.id)).toEqual([first.id]);
  });
});

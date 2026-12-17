import type { NestExpressApplication } from '@nestjs/platform-express';
import { offerTypedDataJsonSchema } from '@rekberin/shared';
import request from 'supertest';
import { createWalletClient, http, verifyTypedData, zeroAddress } from 'viem';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';

import { createTestApp, testEnv } from '../testing/app.js';
import { client } from '../testing/http.js';
import { signIn, type MessageSigner } from '../testing/siwe.js';

import type { OfferResponse, PartyDealView, PublicDealView } from './deals.schemas.js';

/**
 * The phase 2 acceptance flow (docs/05-PROMPT-CLAUDE-CODE.md): SIWE login with an Anvil account,
 * a draft, the signed offer, and the shared link. Anvil signs over JSON-RPC (`personal_sign`,
 * `eth_signTypedData_v4`) with its unlocked accounts, so no private key appears here.
 */
describe('offer flow with an Anvil account', () => {
  const wallet = createWalletClient({ transport: http(inject('rpcUrl')) });
  let app: NestExpressApplication;

  beforeAll(async () => {
    app = await createTestApp(testEnv(inject('apiEnv')));
  });

  afterAll(async () => {
    await app.close();
  });

  it('signs in, drafts, signs the offer and serves it at /d/:code', async () => {
    // Account 1: the deployer (0) and the role accounts (2 to 4) are left alone.
    const [, address] = await wallet.getAddresses();
    if (address === undefined) throw new Error('Anvil exposes no accounts');
    const seller: MessageSigner = {
      address,
      signMessage: ({ message }) => wallet.signMessage({ account: address, message }),
    };

    const session = await signIn(app, seller);
    expect(session.user.walletAddress).toBe(address.toLowerCase());

    const draft = {
      title: 'Sepatu lari ukuran 42',
      description: 'Dipakai dua kali, tanpa cacat.',
      category: 'fashion',
      amount: '120000000', // Rp1.200.000
      windows: { ship: 120 },
    };
    const deal = (await client(app, session).post('/deals').send(draft).expect(201))
      .body as PartyDealView;

    const offer = (await client(app, session).get(`/deals/${deal.id}/offer`).expect(200))
      .body as OfferResponse;
    const signature = await wallet.signTypedData({
      account: address,
      ...offerTypedDataJsonSchema.parse(offer.typedData),
    });
    await client(app, session)
      .post(`/deals/${deal.id}/offer-signature`)
      .send({ signature })
      .expect(200);

    const link = (await request(app.getHttpServer()).get(`/d/${deal.publicCode}`).expect(200))
      .body as PublicDealView;
    expect(link).toMatchObject({
      id: deal.id,
      publicCode: deal.publicCode,
      status: 'awaiting_payment',
      title: draft.title,
      description: draft.description,
      category: 'fashion',
      amount: '120000000',
      sellerAddress: address.toLowerCase(),
      offerBuyerAddress: null,
      onchainDealId: deal.onchainDealId,
      termsHash: deal.termsHash,
      windows: { ship: 120, delivery: 600, inspection: 300 },
      offerExpiresAt: deal.offerExpiresAt,
    });
    expect(link.offer?.signature).toBe(signature);
    expect(link.offer?.typedData).toEqual({
      domain: {
        name: 'Rekberin',
        version: '1',
        chainId: 31337,
        verifyingContract: '0xe7f1725e7734ce288f8367e1bb143e90bb3f0512',
      },
      types: offer.typedData.types,
      primaryType: 'Offer',
      message: {
        seller: address.toLowerCase(),
        buyer: zeroAddress,
        token: '0x5fbdb2315678afecb367f032d93f642f64180aa3',
        amount: '120000000',
        dealRef: deal.dealRef,
        termsHash: deal.termsHash,
        shipWindow: 120,
        deliveryWindow: 600,
        inspectionWindow: 300,
        expiry: String(new Date(deal.offerExpiresAt).getTime() / 1000),
      },
    });
    await expect(
      verifyTypedData({
        ...offerTypedDataJsonSchema.parse(link.offer?.typedData),
        address,
        signature,
      }),
    ).resolves.toBe(true);
  });
});

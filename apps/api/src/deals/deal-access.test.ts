import { describe, expect, it } from 'vitest';

import type { AuthContext } from '../auth/auth.types.js';

import { partyRoles, type DealParties } from './deal-access.js';

const SELLER = { id: 'a0000000-0000-4000-8000-000000000001', wallet: `0x${'aa'.repeat(20)}` };
const BUYER = { id: 'b0000000-0000-4000-8000-000000000002', wallet: `0x${'bb'.repeat(20)}` };

function auth(user: { id: string; wallet: string }): AuthContext {
  return {
    sessionId: 'c0000000-0000-4000-8000-000000000003',
    userId: user.id,
    walletAddress: user.wallet,
    displayName: null,
    roles: [],
  };
}

function deal(overrides: Partial<DealParties> = {}): DealParties {
  return {
    status: 'awaiting_payment',
    seller_id: SELLER.id,
    buyer_id: null,
    buyer_address: null,
    offer_buyer_address: null,
    ...overrides,
  };
}

describe('partyRoles', () => {
  it('knows the seller', () => {
    expect(partyRoles(deal(), auth(SELLER))).toEqual(['seller']);
    expect(partyRoles(deal(), auth(BUYER))).toEqual([]);
  });

  it('knows the buyer by user, by funding wallet, or by a signed private offer', () => {
    expect(partyRoles(deal({ buyer_id: BUYER.id }), auth(BUYER))).toEqual(['buyer']);
    expect(
      partyRoles(deal({ status: 'funded', buyer_address: BUYER.wallet }), auth(BUYER)),
    ).toEqual(['buyer']);
    expect(partyRoles(deal({ offer_buyer_address: BUYER.wallet }), auth(BUYER))).toEqual(['buyer']);
  });

  it('keeps a draft private to the seller, even when it names a buyer', () => {
    expect(
      partyRoles(deal({ status: 'draft', offer_buyer_address: BUYER.wallet }), auth(BUYER)),
    ).toEqual([]);
  });
});

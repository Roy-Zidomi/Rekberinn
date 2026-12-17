/**
 * Deals for chain tests: an offer signed by a fresh seller and stored as the API stores it, and
 * the buyer's faucet, approve and fund calls. The offer expiry follows the chain's clock, which
 * tests move forward with `evm_increaseTime`.
 */
import { randomBytes, randomInt } from 'node:crypto';

import { hexToBytes, type Db } from '@rekberin/db';
import {
  computeDealId,
  mockIdrAbi,
  rekberinDomain,
  rekberinEscrowAbi,
  rekberinTypedData,
  type OfferMessage,
} from '@rekberin/shared';
import { toHex, zeroAddress, type Hex } from 'viem';

import type { TestChain, TestWallet } from './chain.js';

export interface SignedDeal {
  id: string;
  onchainDealId: Hex;
  seller: TestWallet;
  sellerId: string;
  offer: OfferMessage;
  signature: Hex;
}

export interface SignedDealOptions {
  /** Base units; defaults to Rp100.000. */
  amount?: bigint;
  ship?: number;
  delivery?: number;
  inspection?: number;
  offerTtlSeconds?: number;
}

const CODE_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';

function publicCode(): string {
  return Array.from({ length: 8 }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join('');
}

/** Inserts a user for `wallet`, as signing in would, and returns its id. */
export async function insertUser(db: Db, wallet: string): Promise<string> {
  const user = await db
    .insertInto('users')
    .values({ wallet_address: wallet.toLowerCase() })
    .returning('id')
    .executeTakeFirstOrThrow();
  return user.id;
}

/** An open offer signed by a new seller, stored as `awaiting_payment`. */
export async function createSignedDeal(
  db: Db,
  chain: TestChain,
  options: SignedDealOptions = {},
): Promise<SignedDeal> {
  const seller = await chain.newAccount();
  const sellerId = await insertUser(db, seller.address);
  const dealRef = toHex(randomBytes(32));
  const termsHash = toHex(randomBytes(32));
  const expiry = (await chain.now()) + BigInt(options.offerTtlSeconds ?? 3_600);
  const offer: OfferMessage = {
    seller: seller.account.address,
    buyer: zeroAddress,
    token: chain.midr,
    amount: options.amount ?? 10_000_000n,
    dealRef,
    termsHash,
    shipWindow: options.ship ?? 300,
    deliveryWindow: options.delivery ?? 600,
    inspectionWindow: options.inspection ?? 300,
    expiry,
  };
  const signature = await seller.wallet.signTypedData(
    rekberinTypedData(rekberinDomain(31_337, chain.escrow), 'Offer', offer),
  );
  const onchainDealId = computeDealId(seller.account.address, dealRef);

  const deal = await db
    .insertInto('deals')
    .values({
      public_code: publicCode(),
      seller_id: sellerId,
      title: 'Kamera mirrorless',
      description: 'Lengkap dengan lensa kit dan dua baterai.',
      category: 'gadget',
      chain_id: 31_337,
      escrow_address: chain.escrow,
      token_address: chain.midr,
      token_decimals: 2,
      amount: offer.amount.toString(),
      deal_ref: hexToBytes(dealRef),
      onchain_deal_id: hexToBytes(onchainDealId),
      terms: '{}',
      terms_hash: hexToBytes(termsHash),
      ship_window_sec: offer.shipWindow,
      delivery_window_sec: offer.deliveryWindow,
      inspection_window_sec: offer.inspectionWindow,
      offer_expires_at: new Date(Number(expiry) * 1_000),
      seller_signature: hexToBytes(signature),
      status: 'awaiting_payment',
    })
    .returning('id')
    .executeTakeFirstOrThrow();

  return { id: deal.id, onchainDealId, seller, sellerId, offer, signature };
}

/** Gets mIDR from the faucet, approves the escrow and funds the deal. */
export async function fundDeal(
  chain: TestChain,
  deal: SignedDeal,
  buyer: TestWallet,
): Promise<{ txHash: Hex; blockNumber: bigint }> {
  // Sent one after the other, so each gets the next nonce, then mined together.
  const faucet = await buyer.wallet.writeContract({
    address: chain.midr,
    abi: mockIdrAbi,
    functionName: 'faucet',
  });
  const approve = await buyer.wallet.writeContract({
    address: chain.midr,
    abi: mockIdrAbi,
    functionName: 'approve',
    args: [chain.escrow, deal.offer.amount],
  });
  await Promise.all([chain.confirm(faucet), chain.confirm(approve)]);
  const txHash = await buyer.wallet.writeContract({
    address: chain.escrow,
    abi: rekberinEscrowAbi,
    functionName: 'fund',
    args: [deal.offer, deal.signature],
  });
  const { blockNumber } = await chain.confirm(txHash);
  return { txHash, blockNumber };
}

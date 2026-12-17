/**
 * Deals for chain tests: an offer signed by a fresh seller and stored as the API stores it, the
 * buyer's faucet, approve and fund calls, the seller's shipment and the oracle's attestation. The
 * offer expiry follows the chain's clock, which tests move forward with `evm_increaseTime`.
 */
import { randomBytes, randomInt } from 'node:crypto';

import { hexToBytes, type Db, type JsonObject } from '@rekberin/db';
import {
  computeDealId,
  DELIVERY_STATUS,
  mockIdrAbi,
  rekberinDomain,
  rekberinEscrowAbi,
  rekberinTypedData,
  type CourierCode,
  type DeliveryAttestationMessage,
  type OfferMessage,
} from '@rekberin/shared';
import { encrypt, trackingNumberAad } from '@rekberin/shared/crypto';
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

/** Marks the deal shipped by its seller, with a new tracking hash by default, and returns it. */
export async function shipDeal(
  chain: TestChain,
  deal: SignedDeal,
  trackingHash: Hex = toHex(randomBytes(32)),
): Promise<Hex> {
  await chain.confirm(
    await deal.seller.wallet.writeContract({
      address: chain.escrow,
      abi: rekberinEscrowAbi,
      functionName: 'markShipped',
      args: [deal.onchainDealId, trackingHash],
    }),
  );
  return trackingHash;
}

export interface SignedAttestation {
  message: DeliveryAttestationMessage;
  signature: Hex;
  /** The arguments of a `delivery_attestation` row in `chain_txs`. */
  args: JsonObject;
}

/** A delivery attestation for `deal`, signed by the test oracle and valid for an hour. */
export async function signAttestation(
  chain: TestChain,
  deal: SignedDeal,
  trackingHash: Hex,
  status: number = DELIVERY_STATUS.delivered,
): Promise<SignedAttestation> {
  const now = await chain.now();
  const message: DeliveryAttestationMessage = {
    dealId: deal.onchainDealId,
    trackingHash,
    status,
    observedAt: now,
    deadline: now + 3_600n,
  };
  const signature = await chain.oracle.wallet.signTypedData(
    rekberinTypedData(rekberinDomain(31_337, chain.escrow), 'DeliveryAttestation', message),
  );
  const args: JsonObject = {
    a: {
      dealId: message.dealId,
      trackingHash,
      status,
      observedAt: String(message.observedAt),
      deadline: String(message.deadline),
    },
    oracleSig: signature,
  };
  return { message, signature, args };
}

export interface ShipmentInput {
  courierCode: CourierCode;
  trackingNumber: string;
  destinationCity?: string;
  /** The `ENCRYPTION_KEY` the oracle under test decrypts with. */
  encryptionKey: Uint8Array;
}

/**
 * Stores the seller's resi as the API does, encrypted for the deal, and returns its tracking
 * hash. Any unused bytes32 stands in for the API's HMAC: the oracle only compares the stored
 * hash with the one on chain.
 */
export async function registerShipment(
  db: Db,
  deal: SignedDeal,
  input: ShipmentInput,
): Promise<Hex> {
  const trackingHash = toHex(randomBytes(32));
  await db
    .insertInto('shipments')
    .values({
      deal_id: deal.id,
      courier_code: input.courierCode,
      tracking_number_enc: encrypt(
        input.encryptionKey,
        input.trackingNumber,
        trackingNumberAad(deal.id),
      ),
      tracking_hash: hexToBytes(trackingHash),
      destination_city: input.destinationCity ?? null,
    })
    .execute();
  return trackingHash;
}

/** Ships the deal and has the oracle submit a delivered attestation itself. */
export async function deliverDeal(chain: TestChain, deal: SignedDeal): Promise<void> {
  const trackingHash = await shipDeal(chain, deal);
  const { message, signature } = await signAttestation(chain, deal, trackingHash);
  await chain.confirm(
    await chain.oracle.wallet.writeContract({
      address: chain.escrow,
      abi: rekberinEscrowAbi,
      functionName: 'submitDeliveryAttestation',
      args: [message, signature],
    }),
  );
}

/**
 * Reads and writes of the escrow and the mIDR token. The chain is the source of truth for money
 * (CLAUDE.md, rule 1): balances, deadlines and deal states shown in the app come from here.
 *
 * Every write is simulated first, so a revert shows its reason before the wallet opens, then
 * sent, then confirmed; a reverted transaction throws.
 */
import { BPS, mockIdrAbi, rekberinEscrowAbi, type OfferMessage } from '@rekberin/shared';
import {
  simulateContract,
  waitForTransactionReceipt,
  writeContract,
  type Config,
} from '@wagmi/core';
import type { Abi, Address, Hex } from 'viem';

import { config } from './config';

export const escrow = { address: config.escrowAddress, abi: rekberinEscrowAbi } as const;
export const midr = { address: config.midrAddress, abi: mockIdrAbi } as const;

/** The escrow's ABI plus the token's errors, so a revert inside `transferFrom` decodes too. */
const escrowWithTokenErrors = {
  address: config.escrowAddress,
  abi: [
    ...rekberinEscrowAbi,
    ...mockIdrAbi.filter((item) => item.type === 'error'),
  ] as const satisfies Abi,
} as const;

/** IRekberinEscrow.State, by index. */
export const ESCROW_STATES = [
  'None',
  'Funded',
  'Shipped',
  'Delivered',
  'Disputed',
  'Ruled',
  'PanelReview',
  'Released',
  'Refunded',
  'Resolved',
] as const;
export type EscrowState = (typeof ESCROW_STATES)[number];

export function escrowState(index: number): EscrowState {
  return ESCROW_STATES[index] ?? 'None';
}

/** What the seller receives of `amount` at a fee of `feeBps`, as the escrow computes it. */
export function sellerProceeds(amount: bigint, feeBps: number): bigint {
  return amount - (amount * BigInt(feeBps)) / BigInt(BPS);
}

async function confirm(wagmiConfig: Config, hash: Hex): Promise<Hex> {
  const receipt = await waitForTransactionReceipt(wagmiConfig, { hash });
  if (receipt.status !== 'success') throw new Error(`Transaction ${hash} reverted`);
  return hash;
}

/** Lets the escrow take `amount` mIDR from the account. */
export async function approveMidr(wagmiConfig: Config, account: Address, amount: bigint) {
  const { request } = await simulateContract(wagmiConfig, {
    ...midr,
    functionName: 'approve',
    args: [config.escrowAddress, amount],
    account,
  });
  return confirm(wagmiConfig, await writeContract(wagmiConfig, request));
}

/** Mints test mIDR to the account (MockIDR, once a day per wallet). */
export async function claimFaucet(wagmiConfig: Config, account: Address) {
  const { request } = await simulateContract(wagmiConfig, {
    ...midr,
    functionName: 'faucet',
    account,
  });
  return confirm(wagmiConfig, await writeContract(wagmiConfig, request));
}

/** The buyer pays the seller's signed offer into the escrow. */
export async function fundDeal(
  wagmiConfig: Config,
  account: Address,
  offer: OfferMessage,
  sellerSignature: Hex,
) {
  const { request } = await simulateContract(wagmiConfig, {
    ...escrowWithTokenErrors,
    functionName: 'fund',
    args: [offer, sellerSignature],
    account,
  });
  return confirm(wagmiConfig, await writeContract(wagmiConfig, request));
}

/** The seller records the parcel; the hash comes from `POST /deals/:id/shipment`. */
export async function markShipped(
  wagmiConfig: Config,
  account: Address,
  dealId: Hex,
  trackingHash: Hex,
) {
  const { request } = await simulateContract(wagmiConfig, {
    ...escrow,
    functionName: 'markShipped',
    args: [dealId, trackingHash],
    account,
  });
  return confirm(wagmiConfig, await writeContract(wagmiConfig, request));
}

/** The buyer's "Barang sesuai": the seller is paid, minus the fee. */
export async function releaseDeal(wagmiConfig: Config, account: Address, dealId: Hex) {
  const { request } = await simulateContract(wagmiConfig, {
    ...escrow,
    functionName: 'release',
    args: [dealId],
    account,
  });
  return confirm(wagmiConfig, await writeContract(wagmiConfig, request));
}

/** The buyer cancels a deal the seller did not ship in time: a full refund. */
export async function cancelUnshipped(wagmiConfig: Config, account: Address, dealId: Hex) {
  const { request } = await simulateContract(wagmiConfig, {
    ...escrow,
    functionName: 'cancelUnshipped',
    args: [dealId],
    account,
  });
  return confirm(wagmiConfig, await writeContract(wagmiConfig, request));
}

/** The seller refunds the buyer in full, without a fee. */
export async function refundDeal(wagmiConfig: Config, account: Address, dealId: Hex) {
  const { request } = await simulateContract(wagmiConfig, {
    ...escrow,
    functionName: 'refund',
    args: [dealId],
    account,
  });
  return confirm(wagmiConfig, await writeContract(wagmiConfig, request));
}

/** Moves the account's whole claimable mIDR balance from the escrow to the wallet. */
export async function withdrawMidr(wagmiConfig: Config, account: Address) {
  const { request } = await simulateContract(wagmiConfig, {
    ...escrow,
    functionName: 'withdraw',
    args: [config.midrAddress],
    account,
  });
  return confirm(wagmiConfig, await writeContract(wagmiConfig, request));
}

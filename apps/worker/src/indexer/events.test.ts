import { rekberinEscrowAbi } from '@rekberin/shared';
import {
  encodeAbiParameters,
  encodeEventTopics,
  getAddress,
  keccak256,
  stringToBytes,
  type Hex,
} from 'viem';
import { describe, expect, it } from 'vitest';

import { decodeEscrowLog, toJsonValue } from './events.js';

const DEAL = `0x${'11'.repeat(32)}` as const;
const REF = `0x${'22'.repeat(32)}` as const;
const TERMS = `0x${'33'.repeat(32)}` as const;
const BUYER = getAddress(`0x${'ab'.repeat(20)}`);
const SELLER = getAddress(`0x${'cd'.repeat(20)}`);
const TOKEN = getAddress(`0x${'ef'.repeat(20)}`);

function topicsOf(topics: readonly (Hex | Hex[] | null)[]): Hex[] {
  return topics.filter((topic): topic is Hex => typeof topic === 'string');
}

describe('decodeEscrowLog', () => {
  it('decodes DealFunded into JSON arguments and the deal id', () => {
    const topics = encodeEventTopics({
      abi: rekberinEscrowAbi,
      eventName: 'DealFunded',
      args: { dealId: DEAL, dealRef: REF, buyer: BUYER },
    });
    const data = encodeAbiParameters(
      [
        { type: 'address' },
        { type: 'address' },
        { type: 'uint256' },
        { type: 'bytes32' },
        { type: 'uint16' },
      ],
      [SELLER, TOKEN, 123_456_789_012_345_678_901n, TERMS, 100],
    );

    expect(decodeEscrowLog({ data, topics: topicsOf(topics) })).toEqual({
      eventName: 'DealFunded',
      onchainDealId: DEAL,
      args: {
        dealId: DEAL,
        dealRef: REF,
        buyer: BUYER.toLowerCase(),
        seller: SELLER.toLowerCase(),
        token: TOKEN.toLowerCase(),
        amount: '123456789012345678901',
        termsHash: TERMS,
        feeBps: 100,
      },
    });
  });

  it('decodes an event without a deal id, such as Withdrawn', () => {
    const topics = encodeEventTopics({
      abi: rekberinEscrowAbi,
      eventName: 'Withdrawn',
      args: { token: TOKEN, account: SELLER },
    });
    const data = encodeAbiParameters([{ type: 'uint256' }], [643_500_000n]);

    expect(decodeEscrowLog({ data, topics: topicsOf(topics) })).toEqual({
      eventName: 'Withdrawn',
      onchainDealId: null,
      args: { token: TOKEN.toLowerCase(), account: SELLER.toLowerCase(), amount: '643500000' },
    });
  });

  it('keeps uint64 values as strings and small enums as numbers', () => {
    const topics = encodeEventTopics({
      abi: rekberinEscrowAbi,
      eventName: 'DeliveryAttested',
      args: { dealId: DEAL },
    });
    const data = encodeAbiParameters([{ type: 'uint8' }, { type: 'uint64' }], [1, 1_797_501_600n]);

    expect(decodeEscrowLog({ data, topics: topicsOf(topics) })?.args).toEqual({
      dealId: DEAL,
      status: 1,
      observedAt: '1797501600',
    });
  });

  it('skips logs the escrow ABI does not describe', () => {
    const transfer = keccak256(stringToBytes('Transfer(address,address,uint256)'));
    expect(decodeEscrowLog({ data: '0x', topics: [transfer] })).toBeUndefined();
    expect(decodeEscrowLog({ data: '0x', topics: [] })).toBeUndefined();
  });
});

describe('toJsonValue', () => {
  it('turns bigints into strings and hex into lowercase, recursively', () => {
    expect(toJsonValue({ a: 1n, b: ['0xABCDEF', 'Rp'], c: { d: true, e: null, f: 7 } })).toEqual({
      a: '1',
      b: ['0xabcdef', 'Rp'],
      c: { d: true, e: null, f: 7 },
    });
  });

  it('refuses values JSON cannot hold', () => {
    expect(() => toJsonValue(undefined)).toThrow(TypeError);
    expect(() => toJsonValue(() => 1)).toThrow(TypeError);
  });
});

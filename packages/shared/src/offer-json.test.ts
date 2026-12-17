import { readFileSync } from 'node:fs';

import { hashTypedData } from 'viem';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { rekberinDomain } from './eip712.js';
import { jobPayloadSchemas, offerExpireIdempotencyKey } from './jobs.js';
import {
  offerMessageJsonSchema,
  offerMessageToJson,
  offerTypedDataJsonSchema,
  offerTypedDataToJson,
} from './offer-json.js';

// The first offer of the shared EIP-712 fixture, read without the fixture's own schema.
const fixture = z
  .object({
    domain: z.object({ chainId: z.string(), verifyingContract: z.string() }),
    offer: z.array(z.object({ message: z.record(z.string(), z.unknown()), digest: z.string() })),
  })
  .parse(
    JSON.parse(
      readFileSync(
        new URL('../../../contracts/test/fixtures/eip712.json', import.meta.url),
        'utf8',
      ),
    ),
  );
const [first] = fixture.offer;
if (first === undefined) throw new Error('fixture has no offer');

const raw = first.message;
const messageJson = {
  ...raw,
  shipWindow: Number(raw.shipWindow),
  deliveryWindow: Number(raw.deliveryWindow),
  inspectionWindow: Number(raw.inspectionWindow),
};

describe('Offer typed data as JSON', () => {
  const message = offerMessageJsonSchema.parse(messageJson);
  const domain = rekberinDomain(
    Number(fixture.domain.chainId),
    offerMessageJsonSchema.shape.token.parse(fixture.domain.verifyingContract),
  );

  it('round-trips through JSON without losing precision', () => {
    const json = JSON.parse(JSON.stringify(offerTypedDataToJson(domain, message))) as unknown;
    const typedData = offerTypedDataJsonSchema.parse(json);

    expect(typedData.message).toEqual(message);
    expect(offerMessageToJson(typedData.message)).toEqual(messageJson);
    expect(hashTypedData(typedData)).toBe(first.digest);
  });

  it('keeps money and expiry as strings and windows as numbers', () => {
    const json = offerMessageToJson(message);

    expect(typeof json.amount).toBe('string');
    expect(typeof json.expiry).toBe('string');
    expect(typeof json.shipWindow).toBe('number');
  });

  it('ignores struct definitions sent with the typed data', () => {
    const json = {
      ...offerTypedDataToJson(domain, message),
      types: { Offer: [{ name: 'amount', type: 'uint256' }] },
    };

    expect(hashTypedData(offerTypedDataJsonSchema.parse(json))).toBe(first.digest);
  });

  it('rejects numbers for uint256 and out-of-range windows', () => {
    expect(offerMessageJsonSchema.safeParse({ ...messageJson, amount: 650000000 }).success).toBe(
      false,
    );
    expect(offerMessageJsonSchema.safeParse({ ...messageJson, shipWindow: 2 ** 32 }).success).toBe(
      false,
    );
  });
});

describe('job contracts', () => {
  it('validates the offer.expire payload and keys it per deal', () => {
    const dealId = '6f1c6f5e-2b7a-4c2e-9d4f-0a1b2c3d4e5f';

    expect(jobPayloadSchemas['offer.expire'].parse({ dealId })).toEqual({ dealId });
    expect(jobPayloadSchemas['offer.expire'].safeParse({ dealId: 'abc' }).success).toBe(false);
    expect(offerExpireIdempotencyKey(dealId)).toBe(`offer.expire:${dealId}`);
  });
});

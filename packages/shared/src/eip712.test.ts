import { readFileSync } from 'node:fs';

import {
  hashDomain,
  hashStruct,
  hashTypedData,
  keccak256,
  recoverAddress,
  toBytes,
  type Address,
  type Hex,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { rekberinEscrowAbi } from './abi/index.js';
import {
  computeDealId,
  rekberinDomain,
  rekberinTypedData,
  rekberinTypes,
  type RekberinPrimaryType,
} from './eip712.js';

// The fixture shared with the Solidity and Python tests. Integers are decimal strings, hex is
// lowercase. Signing keys are test-only: keccak256 of the signer label, never stored.
const fixtureUrl = new URL('../../../contracts/test/fixtures/eip712.json', import.meta.url);

const hex = (bytes: number) =>
  z.custom<Hex>(
    (value) =>
      typeof value === 'string' && new RegExp(`^0x[0-9a-f]{${String(bytes * 2)}}$`).test(value),
    `expected ${String(bytes)} bytes of lowercase hex`,
  );
const address = z.custom<Address>(
  (value) => typeof value === 'string' && /^0x[0-9a-f]{40}$/.test(value),
  'expected a lowercase address',
);
const wideUint = z
  .string()
  .regex(/^\d+$/)
  .transform((value) => BigInt(value));
const smallUint = z
  .string()
  .regex(/^\d+$/)
  .transform((value) => Number(value));

const signedCase = <M extends z.ZodType>(message: M) =>
  z.object({
    name: z.string(),
    message,
    structHash: hex(32),
    digest: hex(32),
    signerLabel: z.string(),
    signer: address,
    signature: hex(65),
  });

const fixture = z
  .object({
    domain: z.object({
      name: z.literal('Rekberin'),
      version: z.literal('1'),
      chainId: smallUint,
      verifyingContract: address,
    }),
    domainSeparator: hex(32),
    types: z.record(z.string(), z.string()),
    typeHashes: z.record(z.string(), hex(32)),
    offer: z.array(
      signedCase(
        z.object({
          seller: address,
          buyer: address,
          token: address,
          amount: wideUint,
          dealRef: hex(32),
          termsHash: hex(32),
          shipWindow: smallUint,
          deliveryWindow: smallUint,
          inspectionWindow: smallUint,
          expiry: wideUint,
        }),
      ).extend({ dealId: hex(32) }),
    ),
    deliveryAttestation: z.array(
      signedCase(
        z.object({
          dealId: hex(32),
          trackingHash: hex(32),
          status: smallUint,
          observedAt: wideUint,
          deadline: wideUint,
        }),
      ),
    ),
    ruling: z.array(
      signedCase(
        z.object({
          dealId: hex(32),
          buyerBps: smallUint,
          escalate: z.boolean(),
          rulingHash: hex(32),
          deadline: wideUint,
        }),
      ),
    ),
    settlement: z.array(
      signedCase(z.object({ dealId: hex(32), buyerBps: smallUint, deadline: wideUint })),
    ),
  })
  .parse(JSON.parse(readFileSync(fixtureUrl, 'utf8')));

const domain = rekberinDomain(fixture.domain.chainId, fixture.domain.verifyingContract);
const primaryTypes = ['Offer', 'DeliveryAttestation', 'Ruling', 'Settlement'] as const;

/** EIP-712 encodeType of a struct that has no nested structs. */
function encodeType(primaryType: RekberinPrimaryType): string {
  const fields = rekberinTypes[primaryType].map((field) => `${field.type} ${field.name}`);
  return `${primaryType}(${fields.join(',')})`;
}

/** The label's key signs the digest to exactly the fixture's signature, which recovers to the signer. */
async function expectSignature(
  digest: Hex,
  c: { signerLabel: string; signer: Address; signature: Hex },
): Promise<void> {
  const account = privateKeyToAccount(keccak256(toBytes(c.signerLabel)));
  expect(account.address.toLowerCase()).toBe(c.signer);
  expect(await account.sign({ hash: digest })).toBe(c.signature);
  expect((await recoverAddress({ hash: digest, signature: c.signature })).toLowerCase()).toBe(
    c.signer,
  );
}

describe('EIP-712 against contracts/test/fixtures/eip712.json', () => {
  it('builds the escrow domain', () => {
    expect(
      hashDomain({
        // With explicit domain types viem wants uint256 as bigint; signing accepts either.
        domain: { ...domain, chainId: BigInt(domain.chainId) },
        types: {
          EIP712Domain: [
            { name: 'name', type: 'string' },
            { name: 'version', type: 'string' },
            { name: 'chainId', type: 'uint256' },
            { name: 'verifyingContract', type: 'address' },
          ],
        },
      }),
    ).toBe(fixture.domainSeparator);
  });

  it.each(primaryTypes)('mirrors the %s type of RekberinTypes.sol', (primaryType) => {
    expect(encodeType(primaryType)).toBe(fixture.types[primaryType]);
    expect(keccak256(toBytes(encodeType(primaryType)))).toBe(fixture.typeHashes[primaryType]);
  });

  it.each(fixture.offer)('Offer: $name', async (c) => {
    const typedData = rekberinTypedData(domain, 'Offer', c.message);
    expect(computeDealId(c.message.seller, c.message.dealRef)).toBe(c.dealId);
    expect(hashStruct({ data: c.message, primaryType: 'Offer', types: rekberinTypes })).toBe(
      c.structHash,
    );
    expect(hashTypedData(typedData)).toBe(c.digest);
    const account = privateKeyToAccount(keccak256(toBytes(c.signerLabel)));
    expect(await account.signTypedData(typedData)).toBe(c.signature);
    await expectSignature(c.digest, c);
  });

  it.each(fixture.deliveryAttestation)('DeliveryAttestation: $name', async (c) => {
    const typedData = rekberinTypedData(domain, 'DeliveryAttestation', c.message);
    expect(
      hashStruct({ data: c.message, primaryType: 'DeliveryAttestation', types: rekberinTypes }),
    ).toBe(c.structHash);
    expect(hashTypedData(typedData)).toBe(c.digest);
    const account = privateKeyToAccount(keccak256(toBytes(c.signerLabel)));
    expect(await account.signTypedData(typedData)).toBe(c.signature);
    await expectSignature(c.digest, c);
  });

  it.each(fixture.ruling)('Ruling: $name', async (c) => {
    const typedData = rekberinTypedData(domain, 'Ruling', c.message);
    expect(hashStruct({ data: c.message, primaryType: 'Ruling', types: rekberinTypes })).toBe(
      c.structHash,
    );
    expect(hashTypedData(typedData)).toBe(c.digest);
    const account = privateKeyToAccount(keccak256(toBytes(c.signerLabel)));
    expect(await account.signTypedData(typedData)).toBe(c.signature);
    await expectSignature(c.digest, c);
  });

  it.each(fixture.settlement)('Settlement: $name', async (c) => {
    const typedData = rekberinTypedData(domain, 'Settlement', c.message);
    expect(hashStruct({ data: c.message, primaryType: 'Settlement', types: rekberinTypes })).toBe(
      c.structHash,
    );
    expect(hashTypedData(typedData)).toBe(c.digest);
    const account = privateKeyToAccount(keccak256(toBytes(c.signerLabel)));
    expect(await account.signTypedData(typedData)).toBe(c.signature);
    await expectSignature(c.digest, c);
  });
});

describe('rekberinEscrowAbi', () => {
  // The compiler's ABI and these EIP-712 types describe the same structs: the escrow's hashX(...)
  // views take each message as a tuple with the same fields in the same order.
  it.each(primaryTypes)('takes the %s struct with the same fields as the EIP-712 type', (type) => {
    const view = rekberinEscrowAbi.find(
      (item) => item.type === 'function' && item.name === `hash${type}`,
    );
    const input = view?.type === 'function' ? view.inputs[0] : undefined;
    const components =
      input !== undefined && 'components' in input
        ? input.components.map(({ name, type: fieldType }) => ({ name, type: fieldType }))
        : [];
    expect(components).toEqual(
      rekberinTypes[type].map(({ name, type: fieldType }) => ({ name, type: fieldType })),
    );
  });
});

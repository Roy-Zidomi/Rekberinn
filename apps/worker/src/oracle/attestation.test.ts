import { readFileSync } from 'node:fs';

import { rekberinEscrowAbi, rekberinTypedData, rekberinDomain } from '@rekberin/shared';
import { getAbiItem, hashTypedData, keccak256, toBytes, type Address, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { argsFromJson } from '../relayer/abi-args.js';
import { attestationMessage, attestationTxArgs, signAttestation } from './attestation.js';

// The fixture shared with the Solidity, TypeScript and Python tests. Its signing keys are
// keccak256 of the signer label, so the oracle's code signs here what the contract verifies there.
const fixtureUrl = new URL('../../../../contracts/test/fixtures/eip712.json', import.meta.url);

const hex = z.custom<Hex>((value) => typeof value === 'string' && /^0x[0-9a-f]*$/.test(value));
const fixtureSchema = z.object({
  domain: z.object({
    chainId: z.string().regex(/^\d+$/).transform(Number),
    verifyingContract: z.custom<Address>((value) => typeof value === 'string'),
  }),
  deliveryAttestation: z.array(
    z.object({
      name: z.string(),
      message: z.object({
        dealId: hex,
        trackingHash: hex,
        status: z.enum(['1', '2']),
        observedAt: z.string(),
        deadline: z.string(),
      }),
      digest: hex,
      signerLabel: z.string(),
      signer: z.string(),
      signature: hex,
    }),
  ),
});

const fixture = fixtureSchema.parse(JSON.parse(readFileSync(fixtureUrl, 'utf8')));
const domain = {
  chainId: fixture.domain.chainId,
  escrowAddress: fixture.domain.verifyingContract,
};

describe('oracle attestations', () => {
  it.each(fixture.deliveryAttestation)(
    'sign the "$name" case exactly as the fixture does',
    async (c) => {
      const account = privateKeyToAccount(keccak256(toBytes(c.signerLabel)));
      expect(account.address.toLowerCase()).toBe(c.signer);

      const message = attestationMessage({
        dealId: c.message.dealId,
        trackingHash: c.message.trackingHash,
        status: c.message.status === '1' ? 'delivered' : 'invalid',
        observedAt: new Date(Number(c.message.observedAt) * 1_000),
        deadline: BigInt(c.message.deadline),
      });
      expect(
        hashTypedData(
          rekberinTypedData(
            rekberinDomain(domain.chainId, domain.escrowAddress),
            'DeliveryAttestation',
            message,
          ),
        ),
      ).toBe(c.digest);
      expect(await signAttestation(account, domain, message)).toBe(c.signature);
    },
  );

  it('drop the milliseconds of the observed time', () => {
    const message = attestationMessage({
      dealId: `0x${'11'.repeat(32)}`,
      trackingHash: `0x${'22'.repeat(32)}`,
      status: 'delivered',
      observedAt: new Date('2027-01-15T08:00:00.999Z'),
      deadline: 1_800_000_000n,
    });
    expect(message.observedAt).toBe(BigInt(Date.parse('2027-01-15T08:00:00Z') / 1_000));
    expect(message.status).toBe(1);
  });

  it('become chain_txs arguments that the relayer decodes back to the signed message', async () => {
    const [c] = fixture.deliveryAttestation;
    if (c === undefined) throw new Error('the fixture has no attestation');
    const account = privateKeyToAccount(keccak256(toBytes(c.signerLabel)));
    const message = attestationMessage({
      dealId: c.message.dealId,
      trackingHash: c.message.trackingHash,
      status: 'delivered',
      observedAt: new Date(Number(c.message.observedAt) * 1_000),
      deadline: BigInt(c.message.deadline),
    });
    const signature = await signAttestation(account, domain, message);

    const args = attestationTxArgs(message, signature);
    expect(args).toEqual({
      a: {
        dealId: c.message.dealId,
        trackingHash: c.message.trackingHash,
        status: 1,
        observedAt: c.message.observedAt,
        deadline: c.message.deadline,
      },
      oracleSig: c.signature,
    });
    const fn = getAbiItem({ abi: rekberinEscrowAbi, name: 'submitDeliveryAttestation' });
    // The relayer reads every integer back as a bigint, which viem encodes the same way.
    expect(argsFromJson(fn, args)).toEqual([{ ...message, status: 1n }, signature]);
  });
});

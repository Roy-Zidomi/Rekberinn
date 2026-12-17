import type { JsonValue } from '@rekberin/db';
import { rekberinEscrowAbi } from '@rekberin/shared';
import { encodeFunctionData, type AbiFunction } from 'viem';
import { describe, expect, it } from 'vitest';

import { ArgsError, argsFromJson } from './abi-args.js';

function escrowFunction(name: string): AbiFunction {
  const fn = rekberinEscrowAbi.find((item) => item.type === 'function' && item.name === name);
  if (fn?.type !== 'function') throw new Error(`No function ${name}`);
  return fn;
}

const DEAL = `0x${'11'.repeat(32)}`;
const TRACKING = `0x${'22'.repeat(32)}`;
const SIGNATURE = `0x${'33'.repeat(65)}`;

describe('argsFromJson', () => {
  it('rebuilds a single bytes32 argument', () => {
    const fn = escrowFunction('finalizeAfterInspection');
    expect(argsFromJson(fn, { dealId: DEAL })).toEqual([DEAL]);
  });

  it('rebuilds a struct with integers stored as strings, and encodes it', () => {
    const fn = escrowFunction('submitDeliveryAttestation');
    const args = argsFromJson(fn, {
      a: {
        dealId: DEAL,
        trackingHash: TRACKING,
        status: 1,
        observedAt: '1797501600',
        deadline: '1797505200',
      },
      oracleSig: SIGNATURE,
    });

    expect(args).toEqual([
      {
        dealId: DEAL,
        trackingHash: TRACKING,
        status: 1n,
        observedAt: 1_797_501_600n,
        deadline: 1_797_505_200n,
      },
      SIGNATURE,
    ]);
    expect(encodeFunctionData({ abi: [fn], functionName: fn.name, args })).toMatch(/^0x[0-9a-f]+$/);
  });

  it('rebuilds a ruling with a boolean', () => {
    const fn = escrowFunction('submitRuling');
    const [ruling] = argsFromJson(fn, {
      r: { dealId: DEAL, buyerBps: '5000', escalate: true, rulingHash: TRACKING, deadline: '1' },
      wasitSig: SIGNATURE,
    });
    expect(ruling).toMatchObject({ buyerBps: 5000n, escalate: true });
  });

  it.each([
    ['a missing argument', {}],
    ['an unknown argument', { dealId: DEAL, extra: 1 }],
    ['a short hash', { dealId: '0x1234' }],
    ['a non-hex hash', { dealId: `0x${'zz'.repeat(32)}` }],
    ['an array instead of an object', [DEAL]],
  ])('refuses %s', (_, args) => {
    expect(() => argsFromJson(escrowFunction('forceSplit'), args)).toThrow(ArgsError);
  });

  it('refuses integers out of range or written as fractions', () => {
    const fn = escrowFunction('submitRuling');
    const ruling = (buyerBps: JsonValue) => ({
      r: { dealId: DEAL, buyerBps, escalate: false, rulingHash: TRACKING, deadline: '1' },
      wasitSig: SIGNATURE,
    });
    for (const bad of ['65536', '-1', '1.5', 1.5, 'abc']) {
      expect(() => argsFromJson(fn, ruling(bad)), String(bad)).toThrow(ArgsError);
    }
    expect(() => argsFromJson(fn, ruling('65535'))).not.toThrow();
  });
});

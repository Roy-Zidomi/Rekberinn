/**
 * Public configuration, copied into the bundle at build time by next.config.ts from the
 * repository's .env and checked here once.
 */
import { CHAIN_IDS, dealTimeParams } from '@rekberin/shared';
import type { Address } from 'viem';
import { z } from 'zod';

const address = z
  .string()
  .regex(/^0x[0-9a-fA-F]{40}$/, 'Expected a 20-byte address')
  .transform((value) => value.toLowerCase() as Address);

const configSchema = z.object({
  apiOrigin: z.url().transform((value) => new URL(value).origin),
  chainId: z.coerce
    .number()
    .pipe(z.union([z.literal(CHAIN_IDS.anvil), z.literal(CHAIN_IDS.baseSepolia)])),
  /** Empty means the chain's public RPC. */
  rpcUrl: z.union([z.literal(''), z.url()]),
  escrowAddress: address,
  midrAddress: address,
  demoMode: z.stringbool(),
  testWallet: z.stringbool(),
});

export type PublicConfig = z.output<typeof configSchema>;

export function parseConfig(source: Record<string, string | undefined>): PublicConfig {
  const result = configSchema.safeParse(source);
  if (!result.success) {
    throw new Error(`Invalid web configuration: ${z.prettifyError(result.error)}`);
  }
  return result.data;
}

// Each variable is named in full: the bundler only replaces `process.env.X` written out.
export const config = parseConfig({
  apiOrigin: process.env.NEXT_PUBLIC_API_ORIGIN,
  chainId: process.env.NEXT_PUBLIC_CHAIN_ID,
  rpcUrl: process.env.NEXT_PUBLIC_RPC_URL,
  escrowAddress: process.env.NEXT_PUBLIC_ESCROW_ADDRESS,
  midrAddress: process.env.NEXT_PUBLIC_MIDR_ADDRESS,
  demoMode: process.env.NEXT_PUBLIC_DEMO_MODE,
  testWallet: process.env.NEXT_PUBLIC_TEST_WALLET,
});

/** Windows, bounds and offer validity of the running mode, as the API applies them. */
export const timeParams = dealTimeParams(config.demoMode);

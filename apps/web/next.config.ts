import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import type { NextConfig } from 'next';

// Configuration lives in the repository's .env (docs/02-ARSITEKTUR.md). Variables already set in
// the shell win over the file, which is how the e2e tests point a build at their own chain.
const rootEnv = fileURLToPath(new URL('../../.env', import.meta.url));
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

/** A variable, or the fallback when it is unset or blank. */
function setting(name: string, fallback: string): string {
  const value = process.env[name]?.trim();
  return value === undefined || value === '' ? fallback : value;
}

const chainId = setting('CHAIN_ID', '31337');

const nextConfig: NextConfig = {
  cacheComponents: true,
  partialPrefetching: true,
  // Public values only: they are copied into the browser bundle at build time and checked by
  // src/lib/config.ts. The defaults are those of a fresh local Anvil deployment.
  env: {
    NEXT_PUBLIC_API_ORIGIN: setting('API_ORIGIN', 'http://localhost:4000'),
    NEXT_PUBLIC_CHAIN_ID: chainId,
    // RPC_URL may carry a provider key, so the browser only falls back to it on Anvil.
    NEXT_PUBLIC_RPC_URL: setting(
      'PUBLIC_RPC_URL',
      chainId === '31337' ? setting('RPC_URL', 'http://localhost:8545') : '',
    ),
    NEXT_PUBLIC_ESCROW_ADDRESS: setting(
      'ESCROW_ADDRESS',
      '0xe7f1725e7734ce288f8367e1bb143e90bb3f0512',
    ),
    NEXT_PUBLIC_MIDR_ADDRESS: setting('MIDR_ADDRESS', '0x5fbdb2315678afecb367f032d93f642f64180aa3'),
    NEXT_PUBLIC_DEMO_MODE: setting('DEMO_MODE', 'false'),
    // Test builds only: a wallet that signs with Anvil's unlocked accounts (wagmi mock connector).
    NEXT_PUBLIC_TEST_WALLET: setting('WEB_TEST_WALLET', 'false'),
  },
  turbopack: {
    rules: {
      '*.css': {
        loaders: ['@tailwindcss/turbopack'],
        as: '*.css',
      },
    },
  },
};

export default nextConfig;

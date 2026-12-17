/**
 * Wallet configuration: the one chain the escrow is deployed on (Anvil locally, Base Sepolia for
 * the public demo) and the connectors the browser offers.
 */
import { injected, mock } from '@wagmi/core';
import type { Address, Chain } from 'viem';
import { anvil, baseSepolia } from 'viem/chains';
import { createConfig, http } from 'wagmi';

import { config } from './config';

function withRpc(chain: Chain, rpcUrl: string): Chain {
  return rpcUrl === '' ? chain : { ...chain, rpcUrls: { default: { http: [rpcUrl] } } };
}

export const targetChain: Chain =
  config.chainId === anvil.id ? withRpc(anvil, config.rpcUrl) : withRpc(baseSepolia, config.rpcUrl);

/** Where e2e tests put the Anvil account the test wallet signs with. */
export const TEST_WALLET_STORAGE_KEY = 'rekberin.test-wallet';

/**
 * The account of the test wallet, in builds made with WEB_TEST_WALLET=true. It is one of Anvil's
 * unlocked accounts, so signing and sending happen on the node and no key reaches the browser.
 */
function testWalletAccount(): Address | null {
  if (!config.testWallet || typeof window === 'undefined') return null;
  const value = window.localStorage.getItem(TEST_WALLET_STORAGE_KEY);
  return value !== null && /^0x[0-9a-fA-F]{40}$/.test(value) ? (value as Address) : null;
}

export function createWagmiConfig() {
  const testAccount = testWalletAccount();
  return createConfig({
    chains: [targetChain],
    connectors:
      testAccount === null
        ? [injected()]
        : [
            injected(),
            mock({
              accounts: [testAccount],
              features: { defaultConnected: true, reconnect: true },
            }),
          ],
    transports: { [targetChain.id]: http() },
    // Anvil mines a block every second; Base Sepolia every two.
    pollingInterval: targetChain.id === anvil.id ? 1_000 : 2_000,
    ssr: true,
  });
}

declare module 'wagmi' {
  interface Register {
    config: ReturnType<typeof createWagmiConfig>;
  }
}

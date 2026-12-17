/**
 * A fresh escrow on the Anvil of Docker Compose for each test file. Every key is generated at run
 * time and funded with `anvil_setBalance`, so no key is ever written down, and the contracts land
 * at new addresses that the development deployment never uses.
 */
import { readFileSync } from 'node:fs';

import { mockIdrAbi, rekberinEscrowAbi } from '@rekberin/shared';
import {
  createPublicClient,
  createTestClient,
  createWalletClient,
  http,
  parseEther,
  type Address,
  type Chain,
  type Hex,
  type PrivateKeyAccount,
  type PublicClient,
  type TestClient,
  type Transport,
  type WalletClient,
} from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { anvil } from 'viem/chains';

/** Foundry's build output; vitest.int.setup.ts runs `forge build` before the tests. */
const FOUNDRY_OUT = new URL('../../../../contracts/out/', import.meta.url);

/** Demo parameters of contracts/script/Deploy.s.sol, in seconds. */
export const DEMO_PARAMS = {
  minWindow: 60,
  maxWindow: 2_592_000,
  feeBps: 100,
  rulingTimeout: 900,
  appealWindow: 300,
  panelTimeout: 900,
} as const;

export interface TestWallet {
  account: PrivateKeyAccount;
  /** Lowercase, as the database stores it. */
  address: Address;
  wallet: WalletClient<Transport, Chain, PrivateKeyAccount>;
}

export interface TestChain {
  rpcUrl: string;
  publicClient: PublicClient;
  testClient: TestClient<'anvil'>;
  /** Lowercase. */
  escrow: Address;
  midr: Address;
  /** Block of the escrow deployment, where indexing starts. */
  startBlock: bigint;
  admin: TestWallet;
  oracle: TestWallet;
  wasit: TestWallet;
  panel: TestWallet;
  /** A new account with 100 ETH for gas. */
  newAccount(): Promise<TestWallet>;
  /** Waits for a transaction and fails if it reverted. */
  confirm(hash: Hex): Promise<{ blockNumber: bigint }>;
  /** Timestamp of the latest block, in seconds. */
  now(): Promise<bigint>;
}

function bytecodeOf(contract: 'RekberinEscrow' | 'MockIDR'): Hex {
  const path = new URL(`${contract}.sol/${contract}.json`, FOUNDRY_OUT);
  const artifact = JSON.parse(readFileSync(path, 'utf8')) as { bytecode: { object: Hex } };
  return artifact.bytecode.object;
}

export async function deployTestChain(rpcUrl: string): Promise<TestChain> {
  const transport = http(rpcUrl);
  const publicClient = createPublicClient({
    chain: anvil,
    transport,
    pollingInterval: 200,
    cacheTime: 0,
  });
  const testClient = createTestClient({ chain: anvil, mode: 'anvil', transport });

  const newAccount = async (): Promise<TestWallet> => {
    const account = privateKeyToAccount(generatePrivateKey());
    await testClient.setBalance({ address: account.address, value: parseEther('100') });
    return {
      account,
      address: account.address.toLowerCase() as Address,
      wallet: createWalletClient({ account, chain: anvil, transport, pollingInterval: 200 }),
    };
  };
  const confirm = async (hash: Hex): Promise<{ blockNumber: bigint }> => {
    const receipt = await publicClient.waitForTransactionReceipt({ hash });
    if (receipt.status !== 'success') throw new Error(`Transaction ${hash} reverted`);
    return receipt;
  };

  const [admin, oracle, wasit, panel] = await Promise.all([
    newAccount(),
    newAccount(),
    newAccount(),
    newAccount(),
  ]);
  const midrHash = await admin.wallet.deployContract({
    abi: mockIdrAbi,
    bytecode: bytecodeOf('MockIDR'),
  });
  const escrowHash = await admin.wallet.deployContract({
    abi: rekberinEscrowAbi,
    bytecode: bytecodeOf('RekberinEscrow'),
    args: [
      admin.account.address,
      admin.account.address,
      DEMO_PARAMS.minWindow,
      DEMO_PARAMS.maxWindow,
      DEMO_PARAMS.feeBps,
      DEMO_PARAMS.rulingTimeout,
      DEMO_PARAMS.appealWindow,
      DEMO_PARAMS.panelTimeout,
    ],
  });
  const [midrReceipt, escrowReceipt] = await Promise.all([
    publicClient.waitForTransactionReceipt({ hash: midrHash }),
    publicClient.waitForTransactionReceipt({ hash: escrowHash }),
  ]);
  if (!midrReceipt.contractAddress || !escrowReceipt.contractAddress) {
    throw new Error('Deployment returned no contract address');
  }
  const midr = midrReceipt.contractAddress.toLowerCase() as Address;
  const escrow = escrowReceipt.contractAddress.toLowerCase() as Address;

  const role = (functionName: 'ORACLE_ROLE' | 'WASIT_ROLE' | 'PANEL_ROLE') =>
    publicClient.readContract({ address: escrow, abi: rekberinEscrowAbi, functionName });
  const [oracleRole, wasitRole, panelRole] = await Promise.all([
    role('ORACLE_ROLE'),
    role('WASIT_ROLE'),
    role('PANEL_ROLE'),
  ]);
  const setup: Hex[] = [];
  for (const [role, holder] of [
    [oracleRole, oracle],
    [wasitRole, wasit],
    [panelRole, panel],
  ] as const) {
    setup.push(
      await admin.wallet.writeContract({
        address: escrow,
        abi: rekberinEscrowAbi,
        functionName: 'grantRole',
        args: [role, holder.account.address],
      }),
    );
  }
  setup.push(
    await admin.wallet.writeContract({
      address: escrow,
      abi: rekberinEscrowAbi,
      functionName: 'setTokenAllowed',
      args: [midr, true],
    }),
  );
  await Promise.all(setup.map(confirm));

  return {
    rpcUrl,
    publicClient,
    testClient,
    escrow,
    midr,
    startBlock: escrowReceipt.blockNumber,
    admin,
    oracle,
    wasit,
    panel,
    newAccount,
    confirm,
    now: async () => (await publicClient.getBlock({ blockTag: 'latest' })).timestamp,
  };
}

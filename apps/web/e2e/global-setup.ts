/**
 * Starts the e2e stack before the tests and returns its teardown. Needs Docker Compose (Postgres,
 * MinIO), Foundry on PATH and a built API and worker (`pnpm test:e2e` from the root builds them).
 *
 * Nothing here is written down: every secret, the relayer key and the oracle key are made for this
 * run, and the test wallets sign with Anvil's unlocked accounts over RPC. The oracle tracks resi
 * with the demo courier. Service output goes to e2e/logs/.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createWriteStream, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

import {
  CreateBucketCommand,
  DeleteObjectsCommand,
  ListObjectsV2Command,
  S3Client,
  S3ServiceException,
} from '@aws-sdk/client-s3';
import { createTestDatabase } from '@rekberin/db/testing';
import { mockIdrAbi, rekberinEscrowAbi } from '@rekberin/shared';
import {
  createPublicClient,
  createTestClient,
  createWalletClient,
  http,
  parseEther,
  type Address,
  type Hex,
} from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { anvil } from 'viem/chains';

import { DEMO_ESCROW_PARAMS, E2E } from './stack';

const ROOT = new URL('../../../', import.meta.url);
const LOG_DIR = fileURLToPath(new URL('logs/', import.meta.url));

function fromRoot(relative: string): string {
  return fileURLToPath(new URL(relative, ROOT));
}

function required(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === '') {
    throw new Error(`${name} is not set: start Docker Compose and fill in .env first`);
  }
  return value;
}

async function assertPortFree(port: number): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const server = createServer();
    server.once('error', () => {
      reject(new Error(`Port ${String(port)} is in use: stop what runs there, then retry`));
    });
    server.listen(port, () => {
      server.close(() => {
        resolve();
      });
    });
  });
}

interface SpawnOptions {
  cwd: string;
  env: NodeJS.ProcessEnv;
}

/** Starts a process whose output goes to e2e/logs/<name>.log. */
function launch(name: string, command: string, args: string[], options: SpawnOptions) {
  const log = createWriteStream(`${LOG_DIR}${name}.log`);
  const child = spawn(command, args, { ...options, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.pipe(log);
  child.stderr.pipe(log);
  return child;
}

/** Runs a command to completion; fails with a pointer to its log. */
async function run(name: string, command: string, args: string[], options: SpawnOptions) {
  const child = launch(name, command, args, options);
  const code = await new Promise<number | null>((resolve) => {
    child.once('exit', resolve);
  });
  if (code !== 0) {
    throw new Error(`${name} failed with exit code ${String(code)}: see e2e/logs/${name}.log`);
  }
}

async function waitUntil(
  name: string,
  child: ChildProcess,
  ready: () => Promise<boolean>,
  timeoutMs = 60_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (child.exitCode !== null) {
      throw new Error(`${name} exited with code ${String(child.exitCode)}: see e2e/logs/`);
    }
    if (await ready().catch(() => false)) return;
    if (Date.now() > deadline) {
      throw new Error(`${name} was not ready after ${String(timeoutMs / 1000)}s: see e2e/logs/`);
    }
    await sleep(250);
  }
}

async function responds(url: string): Promise<boolean> {
  const response = await fetch(url);
  return response.ok;
}

/** Resolves once the process prints a line matching `pattern`. */
function printed(child: ChildProcess, pattern: RegExp): () => Promise<boolean> {
  let seen = false;
  child.stdout?.on('data', (data: Buffer) => {
    if (pattern.test(data.toString())) seen = true;
  });
  return () => Promise.resolve(seen);
}

async function stop(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise<void>((resolve) => {
    child.once('exit', () => {
      resolve();
    });
  });
  child.kill('SIGTERM');
  const force = setTimeout(() => child.kill('SIGKILL'), 10_000);
  await exited;
  clearTimeout(force);
}

function bytecodeOf(contract: 'MockIDR' | 'RekberinEscrow'): Hex {
  const artifact = JSON.parse(
    readFileSync(fromRoot(`contracts/out/${contract}.sol/${contract}.json`), 'utf8'),
  ) as { bytecode: { object: Hex } };
  return artifact.bytecode.object;
}

/**
 * Deploys mIDR then the escrow from Anvil's first account, allows mIDR in the escrow and grants
 * ORACLE_ROLE to the oracle key of this run, as contracts/script/Deploy.s.sol does.
 */
async function deployContracts(oracle: Address): Promise<{ startBlock: bigint }> {
  const transport = http(E2E.rpcUrl);
  const publicClient = createPublicClient({ chain: anvil, transport, pollingInterval: 250 });
  const wallet = createWalletClient({ account: E2E.deployer, chain: anvil, transport });

  const unlocked = (await wallet.getAddresses()).map((account) => account.toLowerCase());
  for (const account of [E2E.deployer, E2E.seller, E2E.buyer]) {
    if (!unlocked.includes(account)) throw new Error(`Anvil does not unlock ${account}`);
  }

  const confirm = async (hash: Hex) => {
    const receipt = await publicClient.waitForTransactionReceipt({ hash });
    if (receipt.status !== 'success') throw new Error(`Transaction ${hash} reverted`);
    return receipt;
  };
  const midr = await confirm(
    await wallet.deployContract({ abi: mockIdrAbi, bytecode: bytecodeOf('MockIDR') }),
  );
  const escrow = await confirm(
    await wallet.deployContract({
      abi: rekberinEscrowAbi,
      bytecode: bytecodeOf('RekberinEscrow'),
      args: [
        E2E.deployer,
        E2E.deployer,
        DEMO_ESCROW_PARAMS.minWindow,
        DEMO_ESCROW_PARAMS.maxWindow,
        DEMO_ESCROW_PARAMS.feeBps,
        DEMO_ESCROW_PARAMS.rulingTimeout,
        DEMO_ESCROW_PARAMS.appealWindow,
        DEMO_ESCROW_PARAMS.panelTimeout,
      ],
    }),
  );
  if (
    midr.contractAddress?.toLowerCase() !== E2E.midr ||
    escrow.contractAddress?.toLowerCase() !== E2E.escrow
  ) {
    throw new Error('The contracts landed at unexpected addresses: was this Anvil fresh?');
  }
  await confirm(
    await wallet.writeContract({
      address: E2E.escrow,
      abi: rekberinEscrowAbi,
      functionName: 'setTokenAllowed',
      args: [E2E.midr, true],
    }),
  );
  const oracleRole = await publicClient.readContract({
    address: E2E.escrow,
    abi: rekberinEscrowAbi,
    functionName: 'ORACLE_ROLE',
  });
  await confirm(
    await wallet.writeContract({
      address: E2E.escrow,
      abi: rekberinEscrowAbi,
      functionName: 'grantRole',
      args: [oracleRole, oracle],
    }),
  );
  return { startBlock: escrow.blockNumber };
}

/** Creates the e2e bucket, or empties it, so no upload of an earlier run is left. */
async function resetBucket(): Promise<void> {
  const client = new S3Client({
    endpoint: required('S3_ENDPOINT'),
    region: 'us-east-1',
    forcePathStyle: true,
    credentials: {
      accessKeyId: required('S3_ACCESS_KEY'),
      secretAccessKey: required('S3_SECRET_KEY'),
    },
  });
  try {
    try {
      await client.send(new CreateBucketCommand({ Bucket: E2E.bucket }));
    } catch (error) {
      if (!(error instanceof S3ServiceException && error.$metadata.httpStatusCode === 409)) {
        throw error;
      }
    }
    for (;;) {
      const page = await client.send(new ListObjectsV2Command({ Bucket: E2E.bucket }));
      const keys = (page.Contents ?? []).flatMap((object) =>
        object.Key === undefined ? [] : [{ Key: object.Key }],
      );
      if (keys.length === 0) return;
      await client.send(
        new DeleteObjectsCommand({ Bucket: E2E.bucket, Delete: { Objects: keys } }),
      );
    }
  } finally {
    client.destroy();
  }
}

export default async function globalSetup(): Promise<() => Promise<void>> {
  const envFile = fromRoot('.env');
  if (existsSync(envFile)) process.loadEnvFile(envFile);
  mkdirSync(LOG_DIR, { recursive: true });

  const services: ChildProcess[] = [];
  const teardown = async () => {
    for (const child of [...services].reverse()) await stop(child);
  };

  try {
    for (const port of [E2E.anvilPort, E2E.apiPort, E2E.webPort]) await assertPortFree(port);
    const cwd = fromRoot('.');

    await run('forge-build', 'forge', ['build', '--root', fromRoot('contracts')], {
      cwd,
      env: process.env,
    });

    const chain = launch(
      'anvil',
      'anvil',
      ['--port', String(E2E.anvilPort), '--chain-id', String(anvil.id), '--block-time', '1'],
      { cwd, env: process.env },
    );
    services.push(chain);
    const transport = http(E2E.rpcUrl);
    const publicClient = createPublicClient({ chain: anvil, transport });
    const testClient = createTestClient({ chain: anvil, mode: 'anvil', transport });
    await waitUntil('anvil', chain, async () => (await publicClient.getChainId()) === anvil.id);
    const oracleKey = generatePrivateKey();
    const { startBlock } = await deployContracts(privateKeyToAccount(oracleKey).address);

    const databaseUrl = await createTestDatabase(required('DATABASE_URL'), E2E.database);
    await resetBucket();

    const secret = () => randomBytes(32).toString('base64');
    const common = {
      NODE_ENV: 'test' as const,
      LOG_LEVEL: 'info',
      DEMO_MODE: 'true',
      WEB_ORIGIN: E2E.webOrigin,
      DATABASE_URL: databaseUrl,
      CHAIN_ID: String(anvil.id),
      ESCROW_ADDRESS: E2E.escrow,
      MIDR_ADDRESS: E2E.midr,
      ENCRYPTION_KEY: secret(),
    };

    const api = launch('api', process.execPath, [fromRoot('apps/api/dist/main.js')], {
      cwd: fromRoot('apps/api'),
      env: {
        ...process.env,
        ...common,
        API_PORT: String(E2E.apiPort),
        S3_BUCKET_MEDIA: E2E.bucket,
        SESSION_SECRET: secret(),
        TRACKING_HMAC_KEY: secret(),
      },
    });
    services.push(api);
    await waitUntil('API', api, () => responds(`${E2E.apiOrigin}/health/ready`));

    const relayerKey = generatePrivateKey();
    await testClient.setBalance({
      address: privateKeyToAccount(relayerKey).address,
      value: parseEther('100'),
    });
    const worker = launch('worker', process.execPath, [fromRoot('apps/worker/dist/main.js')], {
      cwd: fromRoot('apps/worker'),
      env: {
        ...process.env,
        ...common,
        RPC_URL: E2E.rpcUrl,
        ESCROW_START_BLOCK: startBlock.toString(),
        CONFIRMATIONS: '1',
        RELAYER_PRIVATE_KEY: relayerKey,
        ORACLE_PRIVATE_KEY: oracleKey,
        COURIER_PROVIDER: 'mock',
        COURIER_API_KEY: '',
        SMTP_URL: '',
      },
    });
    services.push(worker);
    await waitUntil('worker', worker, printed(worker, /worker started/));

    // The build inlines these public values; the contract addresses are a fresh chain's.
    const webEnv = {
      ...process.env,
      // The root .env says development; next build and next start want production.
      NODE_ENV: 'production' as const,
      API_ORIGIN: E2E.apiOrigin,
      CHAIN_ID: String(anvil.id),
      RPC_URL: E2E.rpcUrl,
      PUBLIC_RPC_URL: E2E.rpcUrl,
      ESCROW_ADDRESS: E2E.escrow,
      MIDR_ADDRESS: E2E.midr,
      DEMO_MODE: 'true',
      WEB_TEST_WALLET: 'true',
      NEXT_TELEMETRY_DISABLED: '1',
    };
    const next = createRequire(import.meta.url).resolve('next/dist/bin/next');
    const webDir = fromRoot('apps/web');
    if (process.env.E2E_SKIP_BUILD !== '1') {
      await run('web-build', process.execPath, [next, 'build'], { cwd: webDir, env: webEnv });
    }
    const web = launch('web', process.execPath, [next, 'start', '--port', String(E2E.webPort)], {
      cwd: webDir,
      env: webEnv,
    });
    services.push(web);
    await waitUntil('web', web, () => responds(E2E.webOrigin));
  } catch (error) {
    await teardown();
    throw error;
  }
  return teardown;
}

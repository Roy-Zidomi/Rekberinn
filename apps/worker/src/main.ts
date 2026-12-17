/**
 * Entry point of the worker: one process runs every background role (docs/02, "Worker"). The job
 * runner serves `offer.expire`, `keeper.scan` (scheduled every minute), `notify.send` and, with an
 * oracle key, `oracle.track`; the indexer and the relayer poll the chain and the `chain_txs`
 * outbox. A stop signal lets the work in progress finish before the database pool closes.
 */
import { createDb } from '@rekberin/db';
import { dealTimeParams, rekberinEscrowAbi } from '@rekberin/shared';
import { pino } from 'pino';
import { createPublicClient, http, type Address, type Chain, type PublicClient } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { anvil, baseSepolia } from 'viem/chains';

import { parseEnv, type Env } from './env.js';
import { Indexer } from './indexer/indexer.js';
import { DealProjector } from './indexer/projector.js';
import { offerExpireQueue } from './jobs/offer-expire.js';
import { Keeper, keeperScanQueue, keeperSchedule } from './keeper/keeper.js';
import { Notifier, notifySendQueue, smtpMailer } from './notifier/notifier.js';
import { BinderbyteCourierProvider } from './oracle/binderbyte.js';
import type { CourierProvider } from './oracle/courier.js';
import { MockCourierProvider } from './oracle/mock-courier.js';
import { Oracle, oracleTrackQueue } from './oracle/oracle.js';
import { Poller } from './poller.js';
import { Relayer } from './relayer/relayer.js';
import { JobRunner } from './runner/runner.js';

const env = parseEnv(process.env);
const logger = pino({ level: env.LOG_LEVEL, base: { service: 'worker' } });

/** Pause of the indexer and the relayer when they have nothing to do. */
const POLL_INTERVAL_MS = 1_000;

function chainOf(chainId: number): Chain {
  const chain = [anvil, baseSepolia].find((candidate) => candidate.id === chainId);
  if (chain === undefined) {
    throw new Error(`CHAIN_ID ${String(chainId)} is not supported: use 31337 or 84532`);
  }
  return chain;
}

/** Where the oracle asks about parcels: Binderbyte, or the demo courier of the DEMO- resi. */
function courierProvider(env: Env): CourierProvider {
  if (env.COURIER_PROVIDER === 'mock') return new MockCourierProvider();
  if (env.COURIER_API_KEY === undefined) throw new Error('COURIER_API_KEY is not set');
  return new BinderbyteCourierProvider({ apiKey: env.COURIER_API_KEY });
}

async function hasOracleRole(client: PublicClient, escrow: Address, oracle: Address) {
  const role = await client.readContract({
    address: escrow,
    abi: rekberinEscrowAbi,
    functionName: 'ORACLE_ROLE',
  });
  return client.readContract({
    address: escrow,
    abi: rekberinEscrowAbi,
    functionName: 'hasRole',
    args: [role, oracle],
  });
}

function stopSignal(): Promise<NodeJS.Signals> {
  return new Promise((resolve) => {
    process.once('SIGINT', resolve);
    process.once('SIGTERM', resolve);
  });
}

async function main(): Promise<void> {
  const db = createDb({ connectionString: env.DATABASE_URL, applicationName: 'rekberin-worker' });
  const client = createPublicClient({
    chain: chainOf(env.CHAIN_ID),
    transport: http(env.RPC_URL),
    pollingInterval: POLL_INTERVAL_MS,
  });
  const rpcChainId = await client.getChainId();
  if (rpcChainId !== env.CHAIN_ID) {
    throw new Error(
      `RPC_URL serves chain ${String(rpcChainId)}, not CHAIN_ID ${String(env.CHAIN_ID)}`,
    );
  }
  if ((await client.getCode({ address: env.ESCROW_ADDRESS })) === undefined) {
    throw new Error('No contract at ESCROW_ADDRESS: deploy with `pnpm contracts:deploy` first');
  }

  const chain = { chainId: env.CHAIN_ID, escrowAddress: env.ESCROW_ADDRESS };
  const timeParams = dealTimeParams(env.DEMO_MODE);
  const projector = new DealProjector(db, logger, {
    ...chain,
    evidenceWindowSec: timeParams.evidenceWindow,
  });
  const indexer = new Indexer(db, client, projector, logger, {
    ...chain,
    startBlock: env.ESCROW_START_BLOCK,
    confirmations: env.CONFIRMATIONS,
  });
  const relayer = new Relayer(db, client, privateKeyToAccount(env.RELAYER_PRIVATE_KEY), logger, {
    ...chain,
    confirmations: env.CONFIRMATIONS,
  });
  const keeper = new Keeper(db, client, logger, chain);
  const mailer = env.SMTP_URL === undefined ? undefined : smtpMailer(env.SMTP_URL, env.SMTP_FROM);
  const notifier = new Notifier(db, mailer, logger, {
    webOrigin: env.WEB_ORIGIN,
    ...(env.ENCRYPTION_KEY === undefined ? {} : { encryptionKey: env.ENCRYPTION_KEY }),
  });

  const oracle =
    env.ORACLE_PRIVATE_KEY === undefined || env.ENCRYPTION_KEY === undefined
      ? undefined
      : new Oracle(
          db,
          client,
          privateKeyToAccount(env.ORACLE_PRIVATE_KEY),
          courierProvider(env),
          logger,
          {
            ...chain,
            trackingIntervalSec: timeParams.trackingInterval,
            encryptionKey: env.ENCRYPTION_KEY,
          },
        );
  if (oracle === undefined) {
    logger.warn('ORACLE_PRIVATE_KEY is not set: shipped deals are not tracked');
  } else if (!(await hasOracleRole(client, env.ESCROW_ADDRESS, oracle.address))) {
    logger.warn(
      { oracle: oracle.address },
      'the oracle key lacks ORACLE_ROLE: the escrow refuses it',
    );
  }

  const runner = new JobRunner(db, logger, {
    queues: [
      offerExpireQueue(db),
      keeperScanQueue(keeper),
      notifySendQueue(notifier),
      ...(oracle === undefined ? [] : [oracleTrackQueue(oracle)]),
    ],
    schedules: [keeperSchedule()],
  });
  const pollers = [
    new Poller('indexer', logger, {
      tick: async () => !(await indexer.tick()).caughtUp,
      intervalMs: POLL_INTERVAL_MS,
    }),
    new Poller('relayer', logger, { tick: () => relayer.tick(), intervalMs: POLL_INTERVAL_MS }),
  ];

  runner.start();
  for (const poller of pollers) poller.start();
  logger.info(
    {
      chainId: env.CHAIN_ID,
      escrow: env.ESCROW_ADDRESS,
      relayer: relayer.address,
      oracle: oracle?.address ?? null,
      courier: oracle === undefined ? null : env.COURIER_PROVIDER,
      email: mailer !== undefined && env.ENCRYPTION_KEY !== undefined,
    },
    'worker started',
  );

  const signal = await stopSignal();
  logger.info({ signal }, 'worker stopping');
  await Promise.all([runner.stop(), ...pollers.map((poller) => poller.stop())]);
  mailer?.close();
  await db.destroy();
  logger.info('worker stopped');
}

main().catch((error: unknown) => {
  logger.fatal({ err: error }, 'worker failed');
  process.exitCode = 1;
});

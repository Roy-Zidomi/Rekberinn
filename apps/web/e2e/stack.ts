/**
 * The e2e stack: its own Anvil, API, worker and web server on ports apart from development, a
 * fresh database and bucket, and the Postgres and MinIO of Docker Compose.
 */
export const E2E = {
  anvilPort: 8645,
  apiPort: 4100,
  webPort: 3100,
  rpcUrl: 'http://127.0.0.1:8645',
  apiOrigin: 'http://localhost:4100',
  webOrigin: 'http://localhost:3100',
  database: 'rekberin_test_e2e',
  bucket: 'rekberin-test-e2e-media',
  /**
   * Anvil's first unlocked account. On a fresh chain its first two deployments land at the
   * addresses below, the defaults of a local build, so one web build serves every run.
   */
  deployer: '0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266',
  midr: '0x5fbdb2315678afecb367f032d93f642f64180aa3',
  escrow: '0xe7f1725e7734ce288f8367e1bb143e90bb3f0512',
  /** Unlocked Anvil accounts #9 and #8, which the test wallets of the two browsers sign as. */
  seller: '0xa0ee7a142d267c1f36714e4a8f75612f20a79720',
  buyer: '0x23618e81e3f5cdf7f54c3d65f7fbc0abf5b21e8f',
  /**
   * Anvil accounts #7 and #6 for refunds and cancellations, so that test starts with empty
   * balances and a faucet that is not on cooldown, whichever test runs first.
   */
  refundSeller: '0x14dc79964da2c08b23698b3d3cc7ca32193d9955',
  refundBuyer: '0x976ea74026e726554db657fa54763abd0c3a0aa9',
  /** Anvil accounts #4 and #5 for the oracle's tracking, with notifications of their own. */
  trackingSeller: '0x15d34aaf54267db7d7c367839aaf71a00a2c6a65',
  trackingBuyer: '0x9965507d1a55bcc2695c58ba16fb37d819b0a4dc',
} as const satisfies Record<string, string | number>;

/** Demo parameters of contracts/script/Deploy.s.sol, in seconds and basis points. */
export const DEMO_ESCROW_PARAMS = {
  minWindow: 60,
  maxWindow: 2_592_000,
  feeBps: 100,
  rulingTimeout: 900,
  appealWindow: 300,
  panelTimeout: 900,
} as const;

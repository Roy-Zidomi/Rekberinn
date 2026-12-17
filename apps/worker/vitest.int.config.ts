import { defineConfig } from 'vitest/config';

// Integration tests: they need the Docker Compose services and run with `pnpm test:int`.
export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.int.test.ts'],
    globalSetup: ['./vitest.int.setup.ts'],
    // One file at a time: chain tests revert snapshots and move Anvil's clock for everyone.
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});

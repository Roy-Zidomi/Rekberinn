import { defineConfig } from 'vitest/config';

// Integration tests: they need the Docker Compose services and run with `pnpm test:int`.
export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.int.test.ts'],
    globalSetup: ['./vitest.int.setup.ts'],
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});

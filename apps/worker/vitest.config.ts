import { defineConfig } from 'vitest/config';

// Unit tests only; integration tests (*.int.test.ts) use vitest.int.config.ts.
export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
    exclude: ['src/**/*.int.test.ts'],
  },
});

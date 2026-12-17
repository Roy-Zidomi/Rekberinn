import { defineConfig } from 'vitest/config';

// Vite reads experimentalDecorators and emitDecoratorMetadata from tsconfig.json,
// which is all NestJS dependency injection needs under Vitest.
// Unit tests only; integration tests (*.int.test.ts) use vitest.int.config.ts.
export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
    exclude: ['src/**/*.int.test.ts'],
  },
});

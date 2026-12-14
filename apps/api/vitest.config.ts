import { defineConfig } from 'vitest/config';

// Vite reads experimentalDecorators and emitDecoratorMetadata from tsconfig.json,
// which is all NestJS dependency injection needs under Vitest.
export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
  },
});

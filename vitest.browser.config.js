import { defineConfig } from 'vitest/config';
// Needs Chrome, so it isn't part of `npm test`: `npm run test:browser`.
export default defineConfig({ test: { include: ['test/browser/**/*.test.js'], testTimeout: 30_000, hookTimeout: 30_000, fileParallelism: false } });

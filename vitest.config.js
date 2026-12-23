import { defineConfig } from 'vitest/config';
export default defineConfig({ test: { include: ['src/**/*.test.js', 'scripts/**/*.test.js', 'packages/**/*.test.js', 'test/**/*.test.js', 'frontend/**/*.test.js'], exclude: ['test/browser/**', 'node_modules/**'] } });

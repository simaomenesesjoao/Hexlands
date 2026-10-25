import { defineConfig } from 'vitest/config';

export default defineConfig({
  // the self-play tests are CPU-heavy; 5 s was flaky when files run in parallel
  test: { testTimeout: 30_000, include: ['packages/**/test/**/*.test.ts'], exclude: ['**/node_modules/**', 'e2e/**'] },
});

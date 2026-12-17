// OWNER: S01 server-core (contract file written by planner).
// Server + shared tests run in node. Client tests (tests/web/**) opt into jsdom with
// a `// @vitest-environment jsdom` docblock at the top of the file.
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts', 'tests/**/*.test.tsx', 'web/src/**/__tests__/**/*.test.tsx'],
    environment: 'node',
    testTimeout: 20_000,
    pool: 'forks',
    env: { AI_PROVIDER: 'mock', NODE_ENV: 'test' },
  },
});

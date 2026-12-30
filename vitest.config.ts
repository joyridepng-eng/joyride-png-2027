import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/unit/**/*.test.ts', 'tests/integration/**/*.test.ts'],
    exclude: ['tests/e2e/**', 'node_modules/**', 'dist/**'],
    testTimeout: 30_000,
    hookTimeout: 30_000,
    pool: 'forks',
    maxWorkers: 1,
    fileParallelism: false,
    coverage: {
      provider: 'v8',
      reporter: ['text', 'html', 'json-summary'],
      reportsDirectory: './coverage',
      include: [
        'src/shared/money.ts',
        'src/server/adminPolicy.ts',
        'src/server/dispatchEngine.ts',
        'src/server/financeReports.ts',
        'src/server/logger.ts',
        'src/server/revenue.ts',
        'src/server/security.ts',
        'src/server/storage.ts',
      ],
      exclude: ['**/*.test.ts', 'node_modules/**', 'dist/**'],
    },
  },
});

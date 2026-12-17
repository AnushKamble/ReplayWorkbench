import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: 'unit',
          include: ['**/*.unit.test.js'],
          environment: 'node',
        },
      },
      {
        test: {
          name: 'integration',
          include: ['**/*.integration.test.js'],
          environment: 'node',
          testTimeout: 15000,
          hookTimeout: 15000,
          fileParallelism: false,
        },
      },
    ],
  },
});

import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    globals: true,
    testTimeout: 30000,
    hookTimeout: 30000,
    fileParallelism: false,
    env: {
      NODE_ENV: 'test',
      DATABASE_URL: 'postgresql://twiggy:twiggy@localhost:5432/twiggy_genie_test',
      JWT_SECRET: 'twiggy-genie-test-secret-32-chars-minimum',
      SIM_SPEED: '1',
    },
  },
});

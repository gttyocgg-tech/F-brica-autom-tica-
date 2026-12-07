import { defineConfig } from 'vitest/config';

export default defineConfig({
  define: {
    __DEPLOY_TARGET__: JSON.stringify('local'),
    __APP_VERSION__: JSON.stringify('test'),
  },
  test: {
    include: ['tests/**/*.test.ts', 'tests/**/*.test.mjs', 'src/**/*.test.ts', 'src/**/*.test.tsx'],
    environment: 'node',
    testTimeout: 20000,
    // os testes de banco compartilham o mesmo Postgres: um arquivo por vez
    fileParallelism: !process.env.TEST_DATABASE_URL,
  },
});

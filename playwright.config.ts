import { defineConfig } from '@playwright/test';

// Electron 端到端测试：使用 mock 模型与临时数据目录，不访问网络
export default defineConfig({
  testDir: './e2e',
  timeout: 60_000,
  expect: { timeout: 10_000 },
  workers: 1,
  reporter: process.env.CI ? 'github' : 'list',
  outputDir: 'test-results',
});

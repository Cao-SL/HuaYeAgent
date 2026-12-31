import { existsSync, readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { defineConfig } from 'vitest/config';

// .env 必须优先于进程环境：开发机外壳里常残留 ANTHROPIC_BASE_URL 等变量（例如来自其它工具），
// 用 Vite loadEnv 时它们会覆盖 .env，导致 key 与地址错配而 401
// 换一份环境文件跑（例如只放官方 key 的 .env.official），不用改动平时用的 .env
const envFile = process.env.HUAYE_LIVE_ENV_FILE || '.env';
const fileEnv = existsSync(envFile) ? parseEnv(readFileSync(envFile, 'utf8')) : {};

export default defineConfig({
  test: {
    include: ['packages/*/src/**/*.live.test.ts', 'apps/desktop/src/**/*.live.test.ts'],
    testTimeout: 120_000,
    env: Object.fromEntries(Object.entries(fileEnv).filter((e): e is [string, string] => typeof e[1] === 'string')),
  },
});

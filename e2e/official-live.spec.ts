import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';
import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import type { HuayeApi, HuayeBridge } from '../apps/desktop/src/shared/api';
import { closeApp } from './close-app';

// 在真实界面里用真实的 Claude CLI 连 Anthropic 官方端点。会联网并产生费用，所以默认跳过；手动跑：
// 设 HUAYE_LIVE_ENV_FILE=<含 ANTHROPIC_API_KEY 的环境文件>，构建应用后 playwright test e2e/official-live.spec.ts
const envFile = process.env.HUAYE_LIVE_ENV_FILE;
const live = envFile && existsSync(envFile) ? parseEnv(readFileSync(envFile, 'utf8')) : {};
const apiKey = live['ANTHROPIC_API_KEY']?.trim() ?? '';
const model = live['ANTHROPIC_MODEL']?.trim() || 'claude-haiku-5-5';
// 经 shell 启动：Windows 上 npm 装的 claude 是 .cmd，直接启动会失败。没有 key 时不必为它多等一次进程启动
const ready = apiKey !== '' && spawnSync('claude --version', { shell: true, stdio: 'ignore', timeout: 20_000 }).status === 0;

const here = dirname(fileURLToPath(import.meta.url));
const electronPath = createRequire(import.meta.url)('electron') as string;
const TEST_TIMEOUT = 180_000;
/** 比单条用例的上限短，超时时还来得及报出原因 */
const REPLY_TIMEOUT = 130_000;

let app: ElectronApplication | undefined;
let win: Page;
let dir: string;
let project: string;

test.skip(!ready, '需要 HUAYE_LIVE_ENV_FILE 指向含 ANTHROPIC_API_KEY 的文件，并且本机能运行 claude');

type Api = { [N in keyof HuayeApi]: HuayeApi[N] };

/** 错误信息会进测试报告，里面不能有 key */
const scrub = (text: string): string => (apiKey ? text.replaceAll(apiKey, '***') : text);

async function call<N extends keyof Api, M extends keyof Api[N] & string>(
  ns: N,
  method: M,
  ...args: Api[N][M] extends (...a: infer A) => unknown ? A : never
): Promise<Api[N][M] extends (...a: never[]) => Promise<infer R> ? R : never> {
  try {
    return (await win.evaluate(
      ([channel, a]) => (globalThis as unknown as { huayeBridge: HuayeBridge }).huayeBridge.invoke(channel, ...a),
      [`${ns}.${method}`, args as unknown[]] as const,
    )) as never;
  } catch (e) {
    // 不带 cause：报告会把它一并打印出来
    throw new Error(`${ns}.${method} 失败：${scrub(e instanceof Error ? e.message : String(e))}`);
  }
}

/** 只测应用里填的 key 和地址：外壳里残留的 ANTHROPIC_*，以及指向假 CLI 的变量，都不带进应用 */
function appEnv(): Record<string, string> {
  const inherited = Object.entries(process.env).filter(
    (e): e is [string, string] => e[1] !== undefined && !/^(ANTHROPIC_|FAKE_CLI_|HUAYE_CLAUDE_CLI$|HUAYE_LIVE_ENV_FILE$)/i.test(e[0]),
  );
  // HUAYE_MOCK 只是多加一个演示服务商并跳过新手引导，不影响另外添加的真实服务商
  return { ...Object.fromEntries(inherited), HUAYE_MOCK: '1', HUAYE_DATA_DIR: join(dir, 'data') };
}

/** 启动应用，加一个 Anthropic 协议的服务商，打开一段绑定了项目的会话 */
async function open(baseURL?: string): Promise<string> {
  dir = mkdtempSync(join(tmpdir(), 'huaye-e2e-official-'));
  project = join(dir, 'demo');
  mkdirSync(project);
  app = await electron.launch({ executablePath: electronPath, args: [join(here, '../apps/desktop')], env: appEnv() });
  win = await app.firstWindow();
  await expect(win.getByText('想做点什么')).toBeVisible({ timeout: 30_000 });

  const p = await call('providers', 'upsert', { name: 'Anthropic 官方', protocol: 'anthropic', apiKey, enabled: true, ...(baseURL ? { baseURL } : {}) });
  await call('providers', 'addModel', p.id, model);
  const added = await call('projects', 'add', project);
  const conv = await call('conversations', 'create', { projectId: added!.id, providerId: p.id, model, mode: 'ask' });
  await call('conversations', 'update', conv.id, { title: '官方端点会话' });
  await win.reload();
  await win.locator('aside').getByText('官方端点会话').first().click();
  return conv.id;
}

/** 从输入框发一条消息，等这一轮结束，确认由 CLI 运行且正常完成，返回助手说的全部文字 */
async function ask(conversationId: string, text: string): Promise<string> {
  const box = win.locator('main textarea').last();
  await box.fill(text);
  await box.press('Enter');

  const allow = win.getByRole('group', { name: '需要你的批准' }).getByRole('button', { name: /^允许/ }).first();
  const deadline = Date.now() + REPLY_TIMEOUT;
  while (Date.now() < deadline) {
    const replies = (await call('conversations', 'messages', conversationId)).filter((m) => m.role === 'assistant');
    const end = replies.findLast((m) => m.meta?.runEnd)?.meta;
    if (end?.runEnd) {
      // 先看引擎：退回内置引擎时也可能正常回复，那不算验证了 CLI
      expect(end.engine, `应由 CLI 运行，退回原因：${end.engineFallback ?? '无'}；错误：${scrub(end.runEnd.error ?? '无')}`).toBe('cli');
      expect(end.runEnd.reason, `这一轮没有正常结束：${scrub(end.runEnd.error ?? '没有错误信息')}`).toBe('done');
      return scrub(replies.flatMap((m) => m.content.flatMap((b) => (b.type === 'text' ? [b.text] : []))).join('\n'));
    }
    // 读项目内的文件多半直接放行，但模型可能换别的做法，那时会弹审批。点之前卡片可能刚好消失，下一轮再看
    if (await allow.isVisible()) await allow.click({ timeout: 3_000 }).catch(() => undefined);
    await win.waitForTimeout(500);
  }
  throw new Error(`等了 ${REPLY_TIMEOUT / 1000} 秒，这一轮还没有结束`);
}

/** 消息里有还不够，界面上也要看得到回复和引擎标记 */
async function expectShown(marker: string): Promise<void> {
  const shown = win.locator('main').getByText(marker).last();
  await expect(shown).toBeVisible();
  await shown.hover();
  await expect(win.locator('main').getByText('CLI', { exact: true }).first()).toBeVisible();
}

test.afterEach(async () => {
  if (!app) return;
  await closeApp(app);
  app = undefined;
  try {
    // 数据目录里存着 key（通常已加密），Windows 上刚退出时文件可能仍被占用，所以多试几次
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  } catch {
    console.warn(`临时目录没能删除，里面存有 key，请手动删除：${dir}`);
  }
});

test('官方端点，不填地址：Claude 经 CLI 读取项目文件并回复', async () => {
  test.setTimeout(TEST_TIMEOUT);
  const conversationId = await open();
  writeFileSync(join(project, 'a.txt'), 'CODE-7391\n');
  // 标记不写进提问：这样它只可能来自文件
  const reply = await ask(conversationId, '用 Read 工具读取当前目录下的 a.txt，然后原样回复文件内容，不要加别的话。');
  expect(reply).toContain('CODE-7391');
  await expectShown('CODE-7391');
});

// 填了地址就换成 ANTHROPIC_AUTH_TOKEN 加 x-api-key 头（packages/claude-cli/src/launch.ts）。
// 这条失败说明用户手动填官方地址时用不了，该改产品，不要改用例去迁就
test('官方端点，手动填官方地址：Claude 经 CLI 回复', async () => {
  test.setTimeout(TEST_TIMEOUT);
  const conversationId = await open('https://api.anthropic.com');
  // 提问里不出现完整标记，界面上看到的就只能是回复
  const reply = await ask(conversationId, '把 PONG 和 4412 用一个英文短横线连起来，中间不留空格。只回复连好的结果，不要用工具。');
  expect(reply).toContain('PONG-4412');
  await expectShown('PONG-4412');
});

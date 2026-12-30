import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import type { HuayeApi, HuayeBridge } from '../apps/desktop/src/shared/api';
import { wire } from '../packages/claude-cli/src/testing/wire';

// 用假 CLI 跑通「模型分流 → CLI 进程 → 闸门审批 → 界面」整条链路，不需要本机安装 CLI，也不访问网络
const here = dirname(fileURLToPath(import.meta.url));
const electronPath = createRequire(import.meta.url)('electron') as string;
const FAKE = join(here, '../packages/claude-cli/src/testing/fake-cli.mjs');
/** 设置后把界面截图存到这个目录，用于亮色 / 暗色检查 */
const SHOTS = process.env.HUAYE_E2E_SHOTS;

let app: ElectronApplication;
let win: Page;
let dir: string;
let project: string;

async function launch(scenario: object[], env: Record<string, string> = {}): Promise<void> {
  dir = mkdtempSync(join(tmpdir(), 'huaye-e2e-cli-'));
  project = join(dir, 'demo');
  mkdirSync(project);
  writeFileSync(join(project, 'a.txt'), '旧内容');
  writeFileSync(join(dir, 'scenario.json'), JSON.stringify(scenario));
  app = await electron.launch({
    executablePath: electronPath,
    args: [join(here, '../apps/desktop')],
    env: {
      ...process.env,
      HUAYE_MOCK: '1',
      HUAYE_DATA_DIR: join(dir, 'data'),
      HUAYE_CLAUDE_CLI: JSON.stringify({ path: process.execPath, prefixArgs: [FAKE] }),
      FAKE_CLI_SCENARIO: join(dir, 'scenario.json'),
      FAKE_CLI_DUMP: join(dir, 'dump.jsonl'),
      ...env,
    } as Record<string, string>,
  });
  win = await app.firstWindow();
  await expect(win.getByText('想做点什么')).toBeVisible({ timeout: 30_000 });
}

type Api = { [N in keyof HuayeApi]: HuayeApi[N] };

/** 经 preload 的通用通道调用主进程，等同于界面里的 api.<ns>.<method> */
function call<N extends keyof Api, M extends keyof Api[N] & string>(
  ns: N,
  method: M,
  ...args: Api[N][M] extends (...a: infer A) => unknown ? A : never
): Promise<Api[N][M] extends (...a: never[]) => Promise<infer R> ? R : never> {
  return win.evaluate(
    ([channel, a]) => (globalThis as unknown as { huayeBridge: HuayeBridge }).huayeBridge.invoke(channel, ...a),
    [`${ns}.${method}`, args as unknown[]] as const,
  ) as never;
}

/** 建一个 Anthropic 协议的服务商和一段绑定了项目的会话；地址指向本机的空端口，标题生成会失败并退回截取原文 */
async function setup(model: string): Promise<string> {
  const p = await call('providers', 'upsert', { name: '测试网关', protocol: 'anthropic', baseURL: 'http://127.0.0.1:9', apiKey: 'sk-test', enabled: true });
  await call('providers', 'addModel', p.id, model);
  await call('providers', 'addModel', p.id, 'deepseek-chat');
  const added = await call('projects', 'add', project);
  const conv = await call('conversations', 'create', { projectId: added!.id, providerId: p.id, model, mode: 'ask' });
  await call('conversations', 'update', conv.id, { title: 'CLI 会话' });
  await win.reload();
  await win.locator('aside').getByText('CLI 会话').first().click();
  return conv.id;
}

async function shot(name: string): Promise<void> {
  if (SHOTS) await win.screenshot({ path: join(SHOTS, `${name}.png`) });
}

async function send(text: string): Promise<void> {
  const box = win.locator('textarea').last();
  await box.fill(text);
  await box.press('Enter');
}

test.afterEach(async () => {
  const proc = app.process();
  await Promise.race([app.close(), new Promise((r) => setTimeout(r, 5_000))]).catch(() => {});
  if (proc.exitCode === null) proc.kill();
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    // Windows 上进程刚退出时数据库文件可能仍被占用；临时目录留给系统清理
  }
});

const input = { file_path: 'a.txt', old_string: '旧', new_string: '新' };
const askToEdit = [
  { out: wire.start('m1') },
  { out: wire.block('m1', wire.use('t1', 'Edit', input)) },
  { out: wire.end('tool_use') },
  { out: wire.stop() },
  { gate: { tool_name: 'Edit', tool_input: input, tool_use_id: 't1' } },
];
const reply = (id: string, text: string) => [
  { out: wire.start(id) },
  { out: wire.text(text) },
  { out: wire.block(id, { type: 'text', text }) },
  { out: wire.end('end_turn') },
  { out: wire.stop() },
  { out: wire.done() },
];
const editTurn = [...askToEdit, ...reply('m2', '已经改好了')];
// 插话后假 CLI 丢掉这一轮剩下的步骤，从 turn 之后接着演
const steerTurn = [...editTurn, { turn: true }, ...reply('m3', '好的，先不改')];

test('CLI 引擎：审批期间立即插话，收起审批并带着新消息继续', async () => {
  await launch(steerTurn);
  await setup('claude-test');
  await send('改一下 a.txt');
  const approval = win.getByRole('group', { name: '需要你的批准' });
  await expect(approval).toBeVisible({ timeout: 20_000 });
  const box = win.locator('textarea').last();
  await box.fill('先别改');
  await box.press(process.platform === 'darwin' ? 'Meta+Enter' : 'Control+Enter');
  await expect(approval).toHaveCount(0);
  await expect(win.getByText('好的，先不改').first()).toBeVisible({ timeout: 20_000 });
  // 被打断的那次修改没有执行
  await expect(win.getByText('已经改好了')).toHaveCount(0);
});

test('Claude 模型由 CLI 运行：修改文件前请求批准，回复旁标出引擎', async () => {
  await launch(editTurn);
  await setup('claude-test');
  await send('改一下 a.txt');
  await expect(win.getByRole('group', { name: '需要你的批准' })).toBeVisible({ timeout: 20_000 });

  await shot('cli-approval');

  await win.getByRole('button', { name: /^允许/ }).first().click();
  await expect(win.getByText('已经改好了').first()).toBeVisible();
  await win.getByText('已经改好了').first().hover();
  await expect(win.getByText('CLI', { exact: true }).first()).toBeVisible();

  const calls = readFileSync(join(dir, 'dump.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { args: string[]; prompt: string });
  expect(calls[0]!.prompt).toContain('改一下 a.txt');
  // 密钥只能走环境变量，出现在命令行里会被其他进程看到
  expect(calls[0]!.args.join(' ')).not.toContain('sk-test');
});

test('CLI 版本过低：退回内置引擎并说明原因，设置里可以直接更新', async () => {
  await launch(editTurn, { FAKE_CLI_VERSION: '2.0.1' });
  const conversationId = await setup('claude-test');
  await send('你好');
  // 内置引擎会去连本机空端口并失败；这里只关心没有启动 CLI、原因记在消息上
  await expect
    .poll(
      async () => (await call('conversations', 'messages', conversationId)).some((m) => m.meta?.engineFallback === 'cli_outdated'),
      { timeout: 30_000 },
    )
    .toBe(true);

  await win.keyboard.press(process.platform === 'darwin' ? 'Meta+,' : 'Control+,');
  const settings = win.getByRole('dialog', { name: '设置' });
  await settings.getByRole('button', { name: '模型服务' }).click();
  await expect(settings.getByText(/版本过低，需要 2\.1\.\d+ 以上/)).toBeVisible();
  // 以前这里给一条让用户去终端执行的命令；现在版本过低时直接给「更新」，命令只在更新失败后出现
  const cli = settings.getByRole('region', { name: 'Claude CLI' });
  await expect(cli.getByRole('button', { name: '更新', exact: true })).toBeEnabled();
  await expect(cli.getByText('更新后，Claude 模型会由 Claude CLI 运行；更新前使用内置引擎。')).toBeVisible();
  await shot('settings-outdated');
});

test('设置里可为其他模型开启 CLI，并常驻注明官方不支持', async () => {
  await launch([]);
  await setup('claude-test');
  await win.keyboard.press(process.platform === 'darwin' ? 'Meta+,' : 'Control+,');
  const settings = win.getByRole('dialog', { name: '设置' });
  await settings.getByRole('button', { name: '模型服务' }).click();
  await expect(settings.getByRole('region', { name: 'Claude CLI' })).toContainText('可用');
  await settings.getByText('测试网关').first().click();

  const claude = settings.getByRole('button', { name: '「claude-test」由 Claude CLI 运行' });
  const other = settings.getByRole('button', { name: '「deepseek-chat」由 Claude CLI 运行' });
  await expect(claude).toHaveAttribute('aria-pressed', 'true');
  await expect(other).toHaveAttribute('aria-pressed', 'false');
  await expect(settings.getByText('官方不支持')).toHaveCount(0);
  await other.click();
  await expect(other).toHaveAttribute('aria-pressed', 'true');
  await expect(settings.getByText('官方不支持')).toBeVisible();
  await shot('settings-models');
});

import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import type { HuayeApi, HuayeBridge } from '../apps/desktop/src/shared/api';

// 从界面把运行位置切到 Docker，再让 AI 执行一条命令：沙箱层有单元测试，这里验证的是应用把它接对了
// （选项可选、项目设置生效、工作区和额外文件夹都挂进了容器）。
// 开发机没有 Docker，CI 里只有 Linux 的机器有；镜像没提前拉好就跳过，测试自己不联网。
const IMAGE = 'node:22-bookworm';
const ready = spawnSync('docker', ['image', 'inspect', IMAGE], { stdio: 'ignore' }).status === 0;

const here = dirname(fileURLToPath(import.meta.url));
const electronPath = createRequire(import.meta.url)('electron') as string;

type Api = { [N in keyof HuayeApi]: HuayeApi[N] };

let app: ElectronApplication;
let win: Page;
let dir: string;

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

test.skip(!ready, `需要 Docker 和已经拉好的 ${IMAGE} 镜像`);

test.afterAll(async () => {
  if (!app) return;
  const proc = app.process();
  await Promise.race([app.close(), new Promise((r) => setTimeout(r, 5_000))]).catch(() => {});
  if (proc.exitCode === null) proc.kill();
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    // 临时目录留给系统清理
  }
});

test('运行位置切到 Docker 后，命令在容器里执行，工作区和额外文件夹都能读写', async () => {
  test.setTimeout(180_000);
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'huaye-e2e-docker-')));
  const project = join(dir, 'demo');
  const extra = join(dir, 'extra');
  mkdirSync(project);
  mkdirSync(extra);
  writeFileSync(join(project, 'host.txt'), 'from-host\n');
  writeFileSync(join(extra, 'in.txt'), 'extra-from-host\n');

  app = await electron.launch({
    executablePath: electronPath,
    args: [join(here, '../apps/desktop')],
    env: { ...process.env, HUAYE_MOCK: '1', HUAYE_DATA_DIR: join(dir, 'data') } as Record<string, string>,
  });
  win = await app.firstWindow();
  await expect(win.getByText('想做点什么')).toBeVisible({ timeout: 30_000 });

  const added = await call('projects', 'add', project);
  const { defaultProviderId: providerId } = await call('settings', 'get');
  const conv = await call('conversations', 'create', { projectId: added!.id, providerId, model: 'mock-fast', mode: 'ask', extraDirs: [extra] });
  await call('conversations', 'update', conv.id, { title: '容器会话' });
  await win.reload();
  await win.locator('aside [data-row-main]').filter({ hasText: '容器会话' }).click();
  const composer = win.locator('main textarea').last();
  await expect(composer).toBeVisible();

  await win.getByRole('button', { name: '运行位置：本机' }).click();
  const option = win.getByRole('menuitemradio', { name: /Docker/ });
  await expect(option, '检测到 Docker 时这一项应可选').toBeEnabled();
  await option.click();
  await expect(win.getByRole('button', { name: '运行位置：Docker' })).toBeVisible();
  await win.keyboard.press('Escape');

  // 宿主机是 Ubuntu、镜像是 Debian：读系统标识就能分清命令到底在哪里跑
  const command = [
    '. /etc/os-release',
    'echo "os=$ID"',
    'pwd',
    'cat host.txt /extra/1/in.txt',
    'echo from-container > made.txt',
    'echo from-container > /extra/1/out.txt',
  ].join(' && ');
  await composer.fill(`/tool shell ${JSON.stringify({ command })}`);
  await composer.press('Enter');
  await expect(win.getByRole('group', { name: '需要你的批准' })).toBeVisible({ timeout: 20_000 });
  await win.getByRole('button', { name: /^允许/ }).first().click();
  await expect(win.getByRole('button', { name: '停止生成' })).toHaveCount(0, { timeout: 150_000 });

  const transcript = JSON.stringify(await call('conversations', 'messages', conv.id));
  expect(transcript, '命令应在容器里执行').toContain('os=debian');
  expect(transcript, '工作目录应是容器里的工作区').toContain('/workspace');
  expect(transcript, '工作区的文件在容器里应读得到').toContain('from-host');
  expect(transcript, '额外文件夹的文件在容器里应读得到').toContain('extra-from-host');
  expect(readFileSync(join(project, 'made.txt'), 'utf8').trim(), '容器里写的文件应落在宿主机的项目里').toBe('from-container');
  expect(readFileSync(join(extra, 'out.txt'), 'utf8').trim(), '容器里写的文件应落在宿主机的额外文件夹里').toBe('from-container');
});

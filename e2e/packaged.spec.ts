import { accessSync, constants, existsSync, mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';

/**
 * 安装包冒烟测试：直接启动 electron-builder 产出的应用（不是开发版），覆盖只有打包后才会出错的部分——
 * asar 路径、原生模块 node-pty 的解包与可执行位、资源文件、isPackaged 分支。
 * 由 `pnpm test:packaged` 设置 HUAYE_PACKAGED_APP 后运行；平时的 `pnpm test:e2e` 会跳过。
 * CI 在 Windows 与 macOS 上各打一个 --dir 包跑它，这是 mac 包唯一的自动化验证。
 */
const exe = process.env.HUAYE_PACKAGED_APP;
test.skip(!exe, '未设置 HUAYE_PACKAGED_APP');

let app: ElectronApplication;
let win: Page;

test.beforeAll(async () => {
  app = await electron.launch({
    executablePath: exe!,
    env: { ...process.env, HUAYE_MOCK: '1', HUAYE_DATA_DIR: mkdtempSync(join(tmpdir(), 'huaye-pkg-')) },
  });
  win = await app.firstWindow();
  await expect(win.locator('textarea').last()).toBeVisible({ timeout: 30_000 });
});

test.afterAll(async () => {
  const proc = app?.process();
  await Promise.race([app?.close(), new Promise((r) => setTimeout(r, 5_000))]).catch(() => {});
  if (proc && proc.exitCode === null) proc.kill();
});

test('是打包版本，node-pty 已解包且可执行', async () => {
  const info = await app.evaluate(({ app }) => ({
    packaged: app.isPackaged,
    resources: process.resourcesPath,
    platform: process.platform,
    arch: process.arch,
  }));
  expect(info.packaged).toBe(true);
  const pty = join(info.resources, 'app.asar.unpacked', 'node_modules', 'node-pty');
  expect(existsSync(join(pty, 'package.json'))).toBe(true);
  if (info.platform === 'linux') {
    // node-pty 没有 Linux 的预编译产物，包里带的是构建机上编译出来的那份
    const built = join(pty, 'build', 'Release');
    // Linux 上 node-pty 直接 forkpty，没有 spawn-helper（那是 macOS 才用的）
    expect(readdirSync(built)).toContain('pty.node');
    const others = existsSync(join(pty, 'prebuilds')) ? readdirSync(join(pty, 'prebuilds'), { recursive: true }).filter((f) => String(f).endsWith('.node')) : [];
    expect(others, '别的平台的预编译产物不应被打进包里').toEqual([]);
    return;
  }
  const prebuilt = join(pty, 'prebuilds', `${info.platform}-${info.arch}`);
  expect(readdirSync(prebuilt)).toContain('pty.node');
  // 其它平台的预编译产物不应被打进包里
  expect(readdirSync(join(pty, 'prebuilds'))).toEqual([`${info.platform}-${info.arch}`]);
  if (info.platform !== 'win32') accessSync(join(prebuilt, 'spawn-helper'), constants.X_OK);
});

test('对话：mock 模型流式回复', async () => {
  const box = win.locator('textarea').last();
  await box.fill('你好');
  await box.press('Enter');
  await expect(win.getByRole('heading', { name: '演示回复' })).toBeVisible();
  await expect(win.locator('.katex').first()).toBeVisible();
});

test('集成终端走真实 PTY：能执行命令并响应 resize', async () => {
  const r = await win.evaluate(async () => {
    const b = (
      globalThis as unknown as {
        huayeBridge: {
          invoke: (ch: string, ...a: unknown[]) => Promise<unknown>;
          on: (ev: string, cb: (p: { id: string; data: string }) => void) => () => void;
        };
      }
    ).huayeBridge;
    const win32 = navigator.userAgent.includes('Windows');
    let buf = '';
    const id = (await b.invoke('terminal.create', null)) as string;
    const off = b.on('terminal:data', (p) => {
      if (p.id === id) buf += p.data;
    });
    const wait = async (re: RegExp, ms = 20_000) => {
      const t0 = Date.now();
      while (!re.test(buf)) {
        if (Date.now() - t0 > ms) return false;
        await new Promise((res) => setTimeout(res, 100));
      }
      return true;
    };
    // 计算结果而不是回显字面量，避免把输入回显误判成输出
    const width = (tag: string) =>
      win32 ? `Write-Output ("${tag}=" + [Console]::WindowWidth)\r` : `echo ${tag}=$(tput cols)\r`;
    await new Promise((res) => setTimeout(res, 1500));
    await b.invoke('terminal.write', id, width('W'));
    const first = await wait(/W=\d+/);
    await b.invoke('terminal.resize', id, 77, 20);
    await new Promise((res) => setTimeout(res, 500));
    await b.invoke('terminal.write', id, width('R'));
    const second = await wait(/R=77/);
    await b.invoke('terminal.kill', id);
    off();
    return { first, second, pipe: /简易终端模式|basic terminal mode/i.test(buf), tail: buf.slice(-300) };
  });
  expect(r.pipe, r.tail).toBe(false);
  expect(r.first, r.tail).toBe(true);
  expect(r.second, r.tail).toBe(true);
});

test('更新服务在安装包中启用，无更新源时安全报错', async () => {
  const s = (await win.evaluate(() =>
    (globalThis as unknown as { huayeBridge: { invoke: (ch: string) => Promise<unknown> } }).huayeBridge.invoke(
      'updates.status',
    ),
  )) as { state: string };
  expect(s.state).not.toBe('disabled');
});

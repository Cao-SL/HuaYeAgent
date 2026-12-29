import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';

const here = dirname(fileURLToPath(import.meta.url));
// electron 包的入口导出的是可执行文件路径
const electronPath = createRequire(import.meta.url)('electron') as string;

let app: ElectronApplication;
let win: Page;
let dataDir: string;

test.beforeEach(async () => {
  dataDir = mkdtempSync(join(tmpdir(), 'huaye-e2e-'));
  app = await electron.launch({
    executablePath: electronPath,
    args: [join(here, '../apps/desktop')],
    env: { ...process.env, HUAYE_MOCK: '1', HUAYE_DATA_DIR: dataDir },
  });
  win = await app.firstWindow();
  await expect(win.getByText('想做点什么')).toBeVisible();
});

test.afterEach(async () => {
  // app.close() 在仍有运行中的会话 / 待批准请求时可能卡住（窗口关闭被拦截），直接结束进程更可靠
  const proc = app.process();
  await Promise.race([app.close(), new Promise((r) => setTimeout(r, 5_000))]).catch(() => {});
  if (proc.exitCode === null) proc.kill();
  try {
    rmSync(dataDir, { recursive: true, force: true });
  } catch {
    // Windows 上进程刚退出时数据库文件可能仍被占用；临时目录留给系统清理
  }
});

/** 等当前运行结束：运行中发送会进入排队而不是开新任务，用例之间要先等空闲 */
async function waitIdle(): Promise<void> {
  await expect(win.getByRole('button', { name: '停止生成' })).toHaveCount(0, { timeout: 20_000 });
}

async function send(text: string): Promise<void> {
  const box = win.locator('textarea').last();
  await box.fill(text);
  await box.press('Enter');
}

test('发送消息后流式渲染富文本回复，并出现在侧栏', async () => {
  await send('你好');
  await expect(win.getByRole('heading', { name: '演示回复' })).toBeVisible();
  await expect(win.locator('.katex').first()).toBeVisible();
  await expect(win.getByRole('table')).toBeVisible();
  await expect(
    win
      .locator('aside')
      .getByText(/演示回复|你好/)
      .first(),
  ).toBeVisible();
});

test('网络访问需要内联批准，拒绝后 AI 收到反馈', async () => {
  await send('/tool web_fetch {"url":"https://example.com"}');
  await expect(win.getByRole('group', { name: '需要你的批准' })).toBeVisible();
  await win.getByRole('button', { name: /^拒绝/ }).click();
  const feedback = win.getByPlaceholder(/为什么拒绝/);
  await feedback.fill('不要联网');
  await feedback.press('Enter');
  await expect(win.getByRole('group', { name: '需要你的批准' })).toHaveCount(0);
  await expect(win.getByText(/工具结果/)).toBeVisible();
});

test('运行中发送进入排队，工具结束后作为插话交给 AI', async () => {
  await waitIdle();
  await send('/tool web_fetch {"url":"https://example.com"}');
  await expect(win.getByRole('group', { name: '需要你的批准' })).toBeVisible();
  await send('顺便总结一下');
  const queue = win.getByRole('list', { name: '排队中的消息' });
  await expect(queue.getByText('顺便总结一下')).toBeVisible();
  await win.getByRole('button', { name: /^拒绝/ }).click();
  const feedback = win.getByPlaceholder(/为什么拒绝/);
  await feedback.fill('不要联网');
  await feedback.press('Enter');
  await expect(queue).toHaveCount(0);
  await expect(win.getByText('你的问题是：「顺便总结一下」')).toBeVisible();
  await waitIdle();
});

test('运行中 Ctrl+Enter 立即插话：打断等待中的审批，马上交给 AI', async () => {
  await waitIdle();
  await send('/tool web_fetch {"url":"https://example.com"}');
  await expect(win.getByRole('group', { name: '需要你的批准' })).toBeVisible();
  const box = win.locator('textarea').last();
  await box.fill('先别抓了');
  await box.press(process.platform === 'darwin' ? 'Meta+Enter' : 'Control+Enter');
  // 审批按拒绝收起，不用再点
  await expect(win.getByRole('group', { name: '需要你的批准' })).toHaveCount(0);
  await expect(win.getByText('你的问题是：「先别抓了」')).toBeVisible();
  await waitIdle();
});

test('生成演示文稿并在工作区预览', async () => {
  const deck = {
    title: 'E2E 演示',
    slides: [
      { layout: 'title', title: '端到端测试', subtitle: '自动生成' },
      { layout: 'bullets', title: '要点', bullets: ['一', '二', '三'] },
    ],
  };
  await send(`/tool create_deck ${JSON.stringify(deck)}`);
  await expect(win.getByText('2 页 · 演示文稿')).toBeVisible();
  await win.getByRole('button', { name: '预览', exact: true }).click();
  await expect(win.getByLabel('演示文稿预览：E2E 演示')).toBeVisible();
});

test('生成图片与视频', async () => {
  await send('/tool generate_image {"prompt":"橘猫"}');
  await expect(win.locator('img[src^="huaye-asset://"]').first()).toBeVisible();
  await waitIdle();
  await send('/tool generate_video {"prompt":"海浪"}');
  await expect(win.locator('video[src^="huaye-asset://"]')).toBeVisible({ timeout: 20_000 });
});

test('命令面板与设置', async () => {
  const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
  await win.keyboard.press(`${mod}+K`);
  await expect(win.getByPlaceholder('搜索命令、会话或项目…')).toBeVisible();
  await win.keyboard.type('模型服务');
  await win.keyboard.press('Enter');
  await expect(win.getByRole('dialog').getByText('模型服务').first()).toBeVisible();
  await win.keyboard.press('Escape');
  await expect(win.getByRole('dialog')).toHaveCount(0);
  await win.keyboard.press(`${mod}+,`);
  // 设置会回到上次所在的分组（与 macOS 系统设置一致），这里切回「通用」
  const settings = win.getByRole('dialog', { name: '设置' });
  await settings.getByRole('button', { name: '通用' }).click();
  await expect(settings.getByRole('heading', { name: '外观' })).toBeVisible();
});

test('切换界面语言即时生效，可切回中文', async () => {
  const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
  await win.keyboard.press(`${mod}+,`);
  const zhSettings = win.getByRole('dialog', { name: '设置' });
  await zhSettings.getByRole('button', { name: '通用' }).click();
  await zhSettings.getByRole('radio', { name: 'English' }).click();

  // 设置窗口本身、侧栏和输入框都应立刻换成英文，无需重启
  const enSettings = win.getByRole('dialog', { name: 'Settings' });
  await expect(enSettings.getByRole('heading', { name: 'Appearance' })).toBeVisible();
  await expect(enSettings.getByRole('button', { name: 'General' })).toBeVisible();
  await win.keyboard.press('Escape');
  await expect(
    win.getByPlaceholder('Describe a task, / for commands'),
  ).toBeVisible();
  await expect(win.getByRole('button', { name: 'Settings' }).first()).toBeVisible();

  await win.keyboard.press(`${mod}+,`);
  await enSettings.getByRole('radio', { name: '简体中文' }).click();
  await expect(zhSettings.getByRole('heading', { name: '外观' })).toBeVisible();
  await win.keyboard.press('Escape');
  await expect(win.getByPlaceholder('描述任务，/ 使用命令')).toBeVisible();
});

test('重新生成保留旧回复，可在版本间切换', async () => {
  await send('你好');
  await waitIdle();
  await win.getByRole('heading', { name: '演示回复' }).hover();
  await win.getByRole('button', { name: '重新生成' }).click();
  await waitIdle();
  await expect(win.getByLabel('回复版本')).toContainText('2/2');
  // 被替换的旧回复不能残留在列表里
  await expect(win.getByRole('heading', { name: '演示回复' })).toHaveCount(1);
  await win.getByRole('button', { name: '上一个版本' }).click();
  await expect(win.getByLabel('回复版本')).toContainText('1/2');
  await expect(win.getByRole('heading', { name: '演示回复' })).toBeVisible();
});

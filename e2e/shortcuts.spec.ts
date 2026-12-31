import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect, _electron as electron, type ElectronApplication, type Locator, type Page } from '@playwright/test';
import type { HuayeApi, HuayeBridge } from '../apps/desktop/src/shared/api';
import { closeApp } from './close-app';

// 在真实应用里逐项验证快捷键表。同一份测试在 Windows 和 macOS 上都要通过：开发机没有 Mac，macOS 键位靠 CI 上跑这份测试来验证。
//
// 两个只给测试用的环境变量，用来在 Windows 上先把 macOS 分支跑一遍：
//   HUAYE_E2E_APP_DIR   要启动的应用目录，指向一份 preload 里 platform 改成 darwin 的副本
//   HUAYE_E2E_PLATFORM  设为 darwin 时按 macOS 的预期断言
const here = dirname(fileURLToPath(import.meta.url));
const electronPath = createRequire(import.meta.url)('electron') as string;
const APP_DIR = process.env.HUAYE_E2E_APP_DIR ?? join(here, '../apps/desktop');
const PLATFORM = process.env.HUAYE_E2E_PLATFORM ?? process.platform;
const MAC = PLATFORM === 'darwin';
const MOD = MAC ? 'Meta' : 'Control';

// ---------- 快捷键表 ----------

interface Shortcut {
  keys: string;
  label: string;
  group: string;
}

/**
 * 从源码文本里取快捷键表：那个模块一加载就要用 window，在测试进程里不能直接 import。
 * 写法变了、有哪一项没认出来时直接报错，不能悄悄少测。
 */
function readTable(): Shortcut[] {
  const source = readFileSync(join(here, '../apps/desktop/src/renderer/src/features/command/use-shortcuts.ts'), 'utf8');
  const body = /export const SHORTCUTS: ShortcutDef\[\] = \[([\s\S]*?)\n\];/.exec(source)?.[1] ?? '';
  const rows = [...body.matchAll(/\{ keys: '((?:\\.|[^'\\])+)', label: '([^']+)', group: '([^']+)' \}/g)].map((m) => ({
    keys: m[1]!.replace(/\\(.)/g, '$1'),
    label: m[2]!,
    group: m[3]!,
  }));
  const expected = body.match(/\bkeys:/g)?.length ?? 0;
  if (rows.length === 0 || rows.length !== expected) throw new Error(`快捷键表的写法变了：有 ${expected} 项，只认出 ${rows.length} 项`);
  return rows;
}
const TABLE = readTable();
const idOf = (s: Pick<Shortcut, 'keys' | 'label'>): string => `${s.keys} ${s.label}`;
/** 已经按过的项，最后一个用例据此检查表里有没有漏测的 */
const exercised = new Set<string>();

const KEY_NAMES: Record<string, string> = { Mod: MOD, Esc: 'Escape', Up: 'ArrowUp' };

/** 表里的写法 → Playwright 的写法。字母用小写：真实键盘上不按 Shift 时 e.key 就是小写 */
function chord(keys: string): string {
  return keys
    .split('+')
    .map((k) => KEY_NAMES[k] ?? (/^[A-Z]$/.test(k) ? k.toLowerCase() : k))
    .join('+');
}

/** 按下表里的一项；返回值放进断言说明里，失败时能看出是哪个快捷键 */
async function press(keys: string, label: string, actual = chord(keys)): Promise<string> {
  const id = idOf({ keys, label });
  if (!TABLE.some((s) => idOf(s) === id)) throw new Error(`快捷键表里没有「${id}」：键位改了的话，这里的测试也要跟着改`);
  exercised.add(id);
  await win.keyboard.press(actual);
  return `${actual}（${label}）`;
}

// ---------- 启动与造数据 ----------

let app: ElectronApplication;
let win: Page;
let dir: string;
let project: string;
/** 甲、乙在同一个项目里，丙不属于任何项目 */
const ids = { 甲会话: '', 乙会话: '', 丙会话: '' };
type Title = keyof typeof ids;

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

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  // macOS 的临时目录经过符号链接；用真实路径，写文件时才不会被当成项目以外的位置
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'huaye-e2e-keys-')));
  project = join(dir, 'demo');
  mkdirSync(project);
  app = await electron.launch({
    executablePath: electronPath,
    // 语音输入要有麦克风：CI 的机器上没有，用 Chromium 自带的假设备。不加「假授权」那个参数，权限仍由应用自己判断
    args: ['--use-fake-device-for-media-stream', APP_DIR],
    env: { ...process.env, HUAYE_MOCK: '1', HUAYE_DATA_DIR: join(dir, 'data') } as Record<string, string>,
  });
  win = await app.firstWindow();
  await expect(win.getByText('想做点什么')).toBeVisible({ timeout: 30_000 });
  if (MAC && process.platform !== 'darwin') {
    // packages/ui 按 navigator.platform 决定显示 ⌘ 还是 Ctrl，只换 preload 骗不过它
    await app.context().addInitScript({ content: "Object.defineProperty(navigator, 'platform', { get: () => 'MacIntel' })" });
  }

  const added = await call('projects', 'add', project);
  const { defaultProviderId: providerId } = await call('settings', 'get');
  const create = async (title: Title, projectId: string | undefined, model: string): Promise<void> => {
    const c = await call('conversations', 'create', { projectId, providerId, model, mode: 'ask' });
    await call('conversations', 'update', c.id, { title });
    ids[title] = c.id;
  };
  await create('甲会话', added!.id, 'mock-fast');
  // 只有支持思考的模型才有思考强度菜单
  await create('乙会话', added!.id, 'mock-thinking');
  await create('丙会话', undefined, 'mock-fast');
  await win.reload();
  await expect(rows()).toHaveCount(3, { timeout: 30_000 });

  const seen = await win.evaluate<string>('window.huayeBridge.platform');
  expect(seen, '界面层看到的平台与测试预期的不一致，检查 HUAYE_E2E_APP_DIR 和 HUAYE_E2E_PLATFORM').toBe(PLATFORM);
});

test.afterAll(async () => {
  if (!app) return;
  await closeApp(app);
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    // Windows 上进程刚退出时数据库文件可能仍被占用；临时目录留给系统清理
  }
});

// ---------- 界面上的东西 ----------

const rows = (): Locator => win.locator('aside [data-row-main]');
const row = (title: string): Locator => rows().filter({ hasText: title });
const current = (): Locator => win.locator('aside [data-row-main][aria-current="page"]');
const newSessionPage = (): Locator => win.getByText('想做点什么');
const composer = (): Locator => win.locator('main textarea').last();
const pane = (name: string): Locator => win.getByRole('region', { name, exact: true });
const palette = (): Locator => win.getByPlaceholder('搜索命令、会话或项目…');
const menu = (): Locator => win.getByRole('menu');
const approval = (): Locator => win.getByRole('group', { name: '需要你的批准' });
/** 窗口窄时分屏只显示一侧，另一侧还在页面里，所以数元素而不看是否可见（CI 的屏幕可能很小） */
const splitSides = (): Locator => win.locator('section[aria-label="左侧对话"], section[aria-label="右侧对话"]');

async function openSession(title: Title): Promise<void> {
  await row(title).click();
  await expect(current()).toContainText(title);
  await expect(composer()).toBeVisible();
}

async function waitIdle(): Promise<void> {
  await expect(win.getByRole('button', { name: '停止生成' })).toHaveCount(0, { timeout: 20_000 });
}

/** 让 AI 写一个文件并停在审批上：运行会一直等着，不用抢在回复结束之前按键 */
async function askToWrite(path: string, content = '第一版\n'): Promise<void> {
  await waitIdle();
  await composer().fill(`/tool write_file ${JSON.stringify({ path, content })}`);
  await composer().press('Enter');
  await expect(approval(), `写 ${path} 之前应出现审批卡`).toBeVisible({ timeout: 20_000 });
}

/** 会话里用户发过的文字 */
async function userTexts(title: Title): Promise<string[]> {
  const messages = await call('conversations', 'messages', ids[title]);
  return messages.filter((m) => m.role === 'user').flatMap((m) => m.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])));
}

// ---------- 通用 ----------

test('命令面板、新会话、打开文件夹、设置', async () => {
  await openSession('甲会话');

  let hit = await press('Mod+K', 'shortcuts.palette');
  await expect(palette(), `${hit}：应打开命令面板`).toBeVisible();
  hit = await press('Mod+K', 'shortcuts.palette');
  await expect(palette(), `${hit}：再按一次应关闭命令面板`).toHaveCount(0);

  hit = await press('Mod+N', 'common.newChat');
  await expect(newSessionPage(), `${hit}：应回到新会话页`).toBeVisible();
  await expect(composer(), `${hit}：焦点应在输入框`).toBeFocused();

  // 系统的选择文件夹对话框会挡住后面的测试，换成一个只计数、返回「取消」的
  await app.evaluate(({ dialog }) => {
    const g = globalThis as unknown as { folderDialogs: number };
    g.folderDialogs = 0;
    dialog.showOpenDialog = async () => {
      g.folderDialogs++;
      return { canceled: true, filePaths: [] };
    };
  });
  hit = await press('Mod+Shift+O', 'common.openFolder');
  await expect
    .poll(() => app.evaluate(() => (globalThis as unknown as { folderDialogs: number }).folderDialogs), { message: `${hit}：应弹出选择文件夹的对话框` })
    .toBe(1);

  const settings = win.getByRole('dialog', { name: '设置' });
  hit = await press('Mod+,', 'common.settings');
  await expect(settings, `${hit}：应打开设置`).toBeVisible();
  hit = await press('Mod+,', 'common.settings');
  await expect(settings, `${hit}：再按一次应关闭设置`).toHaveCount(0);
});

/** 帮助页上每个键帽该显示什么。不用产品里的 formatShortcut 来算，否则它错了这里也跟着错 */
function expectedCaps(keys: string): string[] {
  const parts = keys.split('+');
  if (!MAC) {
    const names: Record<string, string> = { Mod: 'Ctrl', Control: 'Ctrl', Up: '↑' };
    return parts.map((k) => names[k] ?? k);
  }
  const symbols: Record<string, string> = { Mod: '⌘', Control: '⌃', Alt: '⌥', Shift: '⇧', Enter: '↩', Tab: '⇥', Esc: 'esc', Up: '↑' };
  // 系统菜单里修饰键的固定顺序
  const order = ['Control', 'Alt', 'Shift', 'Mod'];
  const mods = order.filter((k) => parts.includes(k));
  return [[...mods, ...parts.filter((k) => !order.includes(k))].map((k) => symbols[k] ?? k).join('')];
}

test('快捷键帮助页列出整张表，写法与平台一致', async () => {
  const help = win.getByRole('dialog', { name: '键盘快捷键' });
  let hit = await press('Mod+/', 'shortcuts.list');
  await expect(help, `${hit}：应打开快捷键帮助`).toBeVisible();

  const lines = help.locator('section h3 + div > div');
  await expect(lines, '帮助页的项数应与快捷键表一致').toHaveCount(TABLE.length);
  const shown: string[] = [];
  for (const line of await lines.all()) shown.push((await line.locator('kbd').allTextContents()).join(' '));
  // 帮助页按组排，组内顺序与表相同
  const ordered = ['general', 'chat', 'view'].flatMap((g) => TABLE.filter((s) => s.group === g));
  const list = (caps: (s: Shortcut, i: number) => string): string[] => ordered.map((s, i) => `${idOf(s)} → ${caps(s, i)}`);
  expect(list((_, i) => shown[i] ?? '')).toEqual(list((s) => expectedCaps(s.keys).join(' ')));

  if (MAC) {
    expect(shown.filter((s) => /Ctrl|Alt|Shift|Win/i.test(s)), 'macOS 上不应出现 Windows 的键名').toEqual([]);
    const physical = ordered.filter((_, i) => shown[i]!.includes('⌃')).map((s) => s.keys);
    expect(physical.sort(), '只有物理 Ctrl 的这几项显示 ⌃').toEqual(['Control+O', 'Control+Shift+Tab', 'Control+Tab', 'Control+`']);
  } else {
    expect(shown.filter((s) => /[⌘⌃⌥⇧]/.test(s)), 'Windows 上不应出现 macOS 的符号').toEqual([]);
  }

  hit = await press('Mod+/', 'shortcuts.list');
  await expect(help, `${hit}：再按一次应关闭快捷键帮助`).toHaveCount(0);
});

test('前后切换会话并在两端绕回，关闭会话', async () => {
  const order = (await rows().allInnerTexts()).map((s) => s.split('\n')[0]!.trim() as Title);
  expect([...order].sort()).toEqual(Object.keys(ids).sort());
  const [first, second, third] = order as [Title, Title, Title];
  await openSession(first);

  const step = async (keys: string, label: string, to: Title): Promise<void> => {
    const from = await current().innerText();
    const hit = await press(keys, label);
    await expect(current(), `${hit}：应从「${from.split('\n')[0]}」切到「${to}」`).toContainText(to);
  };
  await step('Control+Tab', 'shortcuts.nextSession', second);
  await step('Control+Tab', 'shortcuts.nextSession', third);
  await step('Control+Tab', 'shortcuts.nextSession', first);
  await step('Control+Shift+Tab', 'shortcuts.prevSession', third);
  await step('Control+Shift+Tab', 'shortcuts.prevSession', second);
  await step('Mod+Shift+]', 'shortcuts.nextSession', third);
  await step('Mod+Shift+]', 'shortcuts.nextSession', first);
  await step('Mod+Shift+[', 'shortcuts.prevSession', third);

  await openSession('甲会话');
  const hit = await press('Mod+W', 'shortcuts.closeSession');
  await expectSessionClosed(hit);
});

/** 「关闭会话」只是离开会话：回到新会话页，窗口和会话都还在 */
async function expectSessionClosed(how: string): Promise<void> {
  await expect(newSessionPage(), `${how}：应回到新会话页`).toBeVisible();
  await expect(current(), `${how}：不应再有打开着的会话`).toHaveCount(0);
  await expect(rows(), `${how}：会话应留在侧栏`).toHaveCount(3);
  expect(await call('conversations', 'get', ids.甲会话), `${how}：会话不应被删除`).not.toBeNull();
  const visible = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter((w) => w.isVisible()).length);
  expect(visible, `${how}：窗口应还开着`).toBe(1);
}

test('macOS 原生菜单：⌘W 是关闭会话，⇧⌘W 才是关闭窗口', async () => {
  // 按实际平台判断：在 Windows 上模拟 macOS 时，主进程仍然不建原生菜单
  test.skip(process.platform !== 'darwin', '只有 macOS 有原生应用菜单');
  await openSession('甲会话');

  // Playwright 发的按键直接进页面，不经过原生菜单，所以菜单要单独验
  const items = await app.evaluate(({ Menu }) =>
    (Menu.getApplicationMenu()?.items ?? []).flatMap((top) =>
      (top.submenu?.items ?? []).map((i) => ({ label: i.label, role: i.role?.toLowerCase(), accelerator: String(i.accelerator ?? '') })),
    ),
  );
  /** 同一个加速键有多种写法，拆开排序后再比 */
  const keysOf = (accelerator: string): string =>
    accelerator
      .toLowerCase()
      .replace(/commandorcontrol|cmdorctrl|command/g, 'cmd')
      .split('+')
      .sort()
      .join('+');
  const closeSession = items.filter((i) => i.label === '关闭会话');
  const closeWindow = items.filter((i) => i.role === 'close');
  expect(closeSession.map((i) => keysOf(i.accelerator)), '「关闭会话」的加速键应是 ⌘W').toEqual(['cmd+w']);
  expect(closeWindow.map((i) => keysOf(i.accelerator)), '「关闭窗口」的加速键应是 ⇧⌘W').toEqual(['cmd+shift+w']);
  expect(items.filter((i) => keysOf(i.accelerator) === 'cmd+w').map((i) => i.label), '⌘W 只能归「关闭会话」').toEqual(['关闭会话']);

  await app.evaluate(({ Menu }) => {
    const item = Menu.getApplicationMenu()
      ?.items.flatMap((top) => top.submenu?.items ?? [])
      .find((i) => i.label === '关闭会话');
    item?.click();
  });
  await expectSessionClosed('点击菜单「关闭会话」');
});

test('换成另一个修饰键时不触发', async () => {
  await openSession('甲会话');
  // 应用处理了哪个按键就会 preventDefault。这个监听排在应用自己的后面，能直接看到结果，不用等一段时间再确认「什么都没发生」
  await win.evaluate(`window.addEventListener('keydown', (e) => {
    if (!['Control', 'Meta', 'Alt', 'Shift'].includes(e.key)) window.lastKey = e.defaultPrevented ? '应用处理了' : '没有处理';
  })`);
  const outcome = async (keys: string): Promise<unknown> => {
    await composer().focus();
    await win.evaluate('window.lastKey = undefined');
    await win.keyboard.press(keys);
    await expect.poll(() => win.evaluate('window.lastKey'), { message: `${keys}：页面应收到这次按键` }).toBeDefined();
    return win.evaluate('window.lastKey');
  };
  const state = async (): Promise<unknown> => ({
    session: (await current().allInnerTexts()).map((s) => s.split('\n')[0]),
    sidebar: await win.locator('aside').count(),
    panes: await win.getByRole('region').count(),
    popups: await win.locator('[role="dialog"], [role="menu"]').count(),
  });

  const before = await state();
  // Mod+Enter 除外：输入框和改动面板里 Ctrl+Enter 与 ⌘+Enter 都认
  const chords = [...new Set(TABLE.map((s) => s.keys))].filter((k) => /^(Mod|Control)\+/.test(k) && k !== 'Mod+Enter');
  for (const keys of chords) {
    // macOS：⌘ 的键换成物理 Ctrl，物理 Ctrl 的键换成 ⌘；Windows 上两种都是 Ctrl，换成 Win 键
    const wrong = MAC && keys.startsWith('Mod+') ? 'Control' : 'Meta';
    const swapped = chord(keys).replace(/^[^+]+/, wrong);
    expect(await outcome(swapped), `${swapped} 不是快捷键（正确的是 ${chord(keys)}），不应触发`).toBe('没有处理');
    expect(await state(), `${swapped} 不应改变界面`).toEqual(before);
  }

  // 反过来确认上面的判断方法有效：正确的键确实会被记成「应用处理了」
  expect(await outcome(chord('Mod+K'))).toBe('应用处理了');
  await expect(palette()).toBeVisible();
  await win.keyboard.press('Escape');
  await expect(palette()).toHaveCount(0);
});

// ---------- 视图 ----------

test('聚焦输入框、侧栏、搜索会话', async () => {
  await openSession('甲会话');
  await win.locator('aside').getByRole('button', { name: '已归档' }).focus();
  await expect(composer()).not.toBeFocused();
  let hit = await press('Mod+L', 'shortcuts.focus');
  await expect(composer(), `${hit}：焦点应到输入框`).toBeFocused();

  hit = await press('Mod+B', 'command.toggleSidebar');
  await expect(win.locator('aside'), `${hit}：应隐藏侧栏`).toHaveCount(0);
  hit = await press('Mod+B', 'command.toggleSidebar');
  await expect(win.locator('aside'), `${hit}：再按一次应显示侧栏`).toBeVisible();

  const search = win.getByRole('textbox', { name: '搜索会话' });
  hit = await press('Mod+Shift+F', 'sidebar.searchPlaceholder');
  await expect(search, `${hit}：焦点应到搜索框`).toBeFocused();
  await win.keyboard.type('乙会');
  await expect(rows(), '搜索「乙会」应只剩一个会话').toHaveCount(1);
  await expect(rows()).toContainText('乙会话');
  await win.keyboard.press('Escape');
  await expect(rows()).toHaveCount(3);
});

test('终端、改动、浏览器、旁聊面板，关闭当前面板，收起整列', async () => {
  await openSession('甲会话');

  let hit = await press('Mod+Shift+D', 'shortcuts.changes');
  await expect(pane('改动'), `${hit}：应打开改动面板`).toBeVisible();
  hit = await press('Mod+Shift+B', 'browser.toggle');
  await expect(pane('浏览器'), `${hit}：应打开浏览器面板`).toBeVisible();
  // 终端里会启动真实的 shell，各平台输出不同，只看面板开没开
  hit = await press('Control+`', 'shortcuts.terminal');
  await expect(pane('终端'), `${hit}：应打开终端面板`).toBeVisible();
  await expect(pane('终端').locator('.xterm textarea'), `${hit}：焦点应在终端里`).toBeFocused();
  hit = await press('Control+`', 'shortcuts.terminal');
  await expect(pane('终端'), `${hit}：焦点在终端里时也应能关掉终端`).toHaveCount(0);

  hit = await press('Mod+;', 'side.shortcut');
  await expect(pane('旁聊'), `${hit}：应打开旁聊`).toBeVisible();
  await expect(win.getByRole('textbox', { name: '旁聊输入框' }), `${hit}：焦点应在旁聊输入框`).toBeFocused();
  hit = await press('Mod+\\', 'shortcuts.closePane');
  await expect(pane('旁聊'), `${hit}：应关闭当前面板（旁聊）`).toHaveCount(0);
  await expect(pane('改动'), `${hit}：其他面板应还开着`).toBeVisible();
  await expect(pane('浏览器'), `${hit}：其他面板应还开着`).toBeVisible();

  hit = await press('Mod+J', 'command.togglePanel');
  await expect(pane('改动'), `${hit}：应收起整列面板`).toHaveCount(0);
  await expect(pane('浏览器'), `${hit}：应收起整列面板`).toHaveCount(0);
  hit = await press('Mod+J', 'command.togglePanel');
  await expect(pane('改动'), `${hit}：再按一次应恢复原来的面板`).toBeVisible();
  await expect(pane('浏览器'), `${hit}：再按一次应恢复原来的面板`).toBeVisible();

  hit = await press('Mod+Shift+B', 'browser.toggle');
  await expect(pane('浏览器'), `${hit}：再按一次应关闭浏览器面板`).toHaveCount(0);
  hit = await press('Mod+Shift+D', 'shortcuts.changes');
  await expect(pane('改动'), `${hit}：再按一次应关闭改动面板`).toHaveCount(0);
});

test('对话显示方式三档循环', async () => {
  const saved = async (): Promise<string | undefined> =>
    ((await call('settings', 'getKv', 'ui.layout')) as { transcript?: string } | null)?.transcript;
  for (const mode of ['thinking', 'verbose', 'normal']) {
    const hit = await press('Control+O', 'shortcuts.transcript');
    await expect.poll(saved, { message: `${hit}：显示方式应切到 ${mode}` }).toBe(mode);
  }
});

test('分屏时关闭有焦点的一侧，另一侧留下', async () => {
  await openSession('甲会话');
  await row('丙会话').click({ modifiers: ['Alt'] });
  await expect(splitSides(), '按住 Alt 点会话应打开分屏').toHaveCount(2);
  await expect(current()).toContainText('丙会话');

  const hit = await press('Mod+Alt+W', 'split.close');
  await expect(splitSides(), `${hit}：应退出分屏`).toHaveCount(0);
  await expect(current(), `${hit}：应留下另一侧的会话`).toContainText('甲会话');
});

// ---------- 会话 ----------

test('权限模式、模型、思考强度菜单，数字键选择', async () => {
  await openSession('乙会话');
  const modeOf = async (): Promise<string | undefined> => (await call('conversations', 'get', ids.乙会话))?.mode;

  for (const [n, mode] of [
    ['2', 'auto'],
    ['1', 'ask'],
  ] as const) {
    const open = await press('Mod+Shift+M', 'shortcuts.modeMenu');
    await expect(menu().getByRole('menuitemradio', { name: /^接受编辑/ }), `${open}：应打开权限模式菜单`).toBeVisible();
    const pick = await press('1-9', 'shortcuts.menuNumber', n);
    await expect(menu(), `${pick}：选中后菜单应关闭`).toHaveCount(0);
    await expect.poll(modeOf, { message: `${pick}：应选中第 ${n} 项（${mode}）` }).toBe(mode);
  }

  const level = menu().getByRole('menuitemradio', { name: /^(关|低|中|高)/, checked: true });
  let hit = await press('Mod+Shift+I', 'shortcuts.modelMenu');
  await expect(menu().getByRole('menuitem', { name: '管理模型服务…' }), `${hit}：应打开模型菜单`).toBeVisible();
  await expect(level, `${hit}：焦点应在模型上，不在思考强度上`).not.toBeFocused();
  await win.keyboard.press('Escape');
  await expect(menu()).toHaveCount(0);

  // 与模型是同一个菜单，区别是焦点直接落在当前的思考强度上
  hit = await press('Mod+Shift+E', 'shortcuts.effortMenu');
  await expect(level, `${hit}：焦点应在当前思考强度上`).toBeFocused();
  await win.keyboard.press('Escape');
  await expect(menu()).toHaveCount(0);
});

test('输入框：换行、发送、排队、取回、立即插话、停止、编辑上一条', async () => {
  await openSession('甲会话');
  await composer().click();
  await win.keyboard.type('第一行');
  let hit = await press('Shift+Enter', 'shortcuts.newline');
  await win.keyboard.type('第二行');
  await expect(composer(), `${hit}：应换行而不是发送`).toHaveValue('第一行\n第二行');
  hit = await press('Enter', 'shortcuts.send');
  await expect(composer(), `${hit}：发送后输入框应清空`).toHaveValue('');
  await expect.poll(() => userTexts('甲会话'), { message: `${hit}：消息应进入会话` }).toContain('第一行\n第二行');

  await askToWrite('steer.txt');
  await composer().fill('先排队');
  hit = await press('Enter', 'shortcuts.queue');
  const queue = win.getByRole('list', { name: '排队中的消息' });
  await expect(queue.getByText('先排队'), `${hit}：运行中应进入排队`).toBeVisible();
  await expect(composer()).toHaveValue('');
  hit = await press('Up', 'shortcuts.editLast');
  await expect(composer(), `${hit}：应先取回排队的消息`).toHaveValue('先排队');
  await expect(queue).toHaveCount(0);

  await composer().fill('马上插话');
  hit = await press('Mod+Enter', 'shortcuts.steer');
  await expect(approval(), `${hit}：应打断等待中的审批`).toHaveCount(0);
  await expect(win.getByText('你的问题是：「马上插话」'), `${hit}：应马上交给 AI`).toBeVisible();

  await askToWrite('stop.txt');
  await composer().focus();
  hit = await press('Esc', 'composer.stop');
  await expect(approval(), `${hit}：应停止运行并收起审批`).toHaveCount(0);
  await waitIdle();
  expect(existsSync(join(project, 'steer.txt')) || existsSync(join(project, 'stop.txt')), '没有批准过的文件不应写入').toBe(false);

  await expect(composer()).toHaveValue('');
  // 还留着排队的消息时，↑ 会去取回它而不是编辑上一条
  await expect(queue, '运行停止后不应还有排队中的消息').toHaveCount(0);
  await composer().focus();
  hit = await press('Up', 'shortcuts.editLast');
  const editor = win.locator('main textarea').first();
  // 没打开编辑框时把现场带进失败信息：这条只在 CI 的 macOS 上失败过，本机重现不了
  const editing = async (): Promise<string> => {
    if ((await win.locator('main textarea').count()) > 1) return editor.inputValue();
    const focused = win.locator(':focus');
    const focus = (await focused.count()) ? ((await focused.getAttribute('placeholder')) ?? (await focused.getAttribute('aria-label')) ?? '别的元素') : '无';
    const stop = await win.getByRole('button', { name: '停止生成' }).count();
    return `没有打开编辑框：焦点=${focus}，停止按钮=${stop}，排队=${JSON.stringify(await queue.allInnerTexts())}，最近的用户消息=${JSON.stringify((await userTexts('甲会话')).slice(-2))}`;
  };
  await expect.poll(editing, { message: `${hit}：空闲时应编辑上一条消息` }).toMatch(/stop\.txt/);
  await expect(editor, `${hit}：焦点应在编辑框里`).toBeFocused();
  await win.keyboard.press('Escape');
  await expect(win.locator('main textarea')).toHaveCount(1);
});

test('审批卡：Y 允许一次，N 拒绝，A 本会话允许', async () => {
  await openSession('甲会话');
  const read = (name: string): string | null => (existsSync(join(project, name)) ? readFileSync(join(project, name), 'utf8') : null);

  await askToWrite('y.txt');
  // 焦点在输入框里时这几个字母是在打字，不能当成审批
  await composer().blur();
  let hit = await press('Y', 'shortcuts.allowOnce');
  await expect.poll(() => read('y.txt'), { message: `${hit}：应写入文件` }).toBe('第一版\n');

  await askToWrite('n.txt');
  await composer().blur();
  hit = await press('N', 'approval.deny');
  const feedback = win.getByPlaceholder(/为什么拒绝/);
  await expect(feedback, `${hit}：应让用户填写拒绝原因`).toBeFocused();
  await feedback.fill('不要写');
  await feedback.press('Enter');
  await expect(approval()).toHaveCount(0);
  await waitIdle();
  expect(read('n.txt'), `${hit}：不应写入文件`).toBeNull();

  await askToWrite('a.txt');
  await composer().blur();
  hit = await press('A', 'shortcuts.allowSession');
  await expect.poll(() => read('a.txt'), { message: `${hit}：应写入文件` }).toBe('第一版\n');
  await waitIdle();
  await composer().fill(`/tool write_file ${JSON.stringify({ path: 'a.txt', content: '第二版\n' })}`);
  await composer().press('Enter');
  await expect.poll(() => read('a.txt'), { message: `${hit}：本会话里再写同一个文件不应再问` }).toBe('第二版\n');
  await waitIdle();
});

test('改动面板：评论当前行，提交全部评论', async () => {
  await openSession('甲会话');
  await press('Mod+Shift+D', 'shortcuts.changes');
  const changes = pane('改动');
  await changes.getByRole('button', { name: /^y\.txt/ }).click();
  await changes.locator('.cm-line').first().click();

  // 行首「+」的悬停提示也要按平台的写法：以前写死了 Alt+C，macOS 上不对
  await changes.locator('.cm-line').first().hover();
  await expect(changes.locator('.cm-gutters button[title]').first(), '「+」的提示里快捷键的写法').toHaveAttribute(
    'title',
    MAC ? /\(⌥C\)$/ : /\(Alt\+C\)$/,
  );

  let hit = await press('Alt+C', 'shortcuts.commentLine');
  const draft = changes.getByRole('textbox', { name: /行的评论$/ });
  await expect(draft, `${hit}：应在当前行打开评论框`).toBeFocused();
  await win.keyboard.type('这里要改');
  await win.keyboard.press('Enter');
  await expect(changes.getByText('1 条评论'), '评论应先攒着，不马上发出去').toBeVisible();

  hit = await press('Mod+Enter', 'shortcuts.submitComments');
  await expect
    .poll(async () => (await userTexts('甲会话')).some((s) => s.includes('这里要改')), { message: `${hit}：评论应发给 AI` })
    .toBe(true);
  await expect(changes.getByText('1 条评论')).toHaveCount(0);
  await waitIdle();
});

test('语音输入：开始录音，再按一次结束并把文字填进输入框', async () => {
  await openSession('甲会话');
  await composer().focus();
  const bar = win.getByRole('group', { name: '语音输入状态' });

  let hit = await press('Mod+Shift+S', 'speech.command');
  await expect(bar.getByText('正在录音'), `${hit}：应开始录音`).toBeVisible();
  // 太短的录音会被当成误触丢掉，等时长走起来再结束
  await expect(bar.getByRole('timer')).toHaveText(/0:0[1-9]/);

  hit = await press('Mod+Shift+S', 'speech.command');
  await expect(composer(), `${hit}：应结束录音，把转写的文字填进输入框`).toHaveValue(/这是一段语音转写的演示文字/);
  await expect(bar, '填入后录音条应收起').toHaveCount(0);
  expect((await userTexts('甲会话')).some((t) => t.includes('语音转写')), '转写的文字不应自动发送').toBe(false);
  await composer().fill('');
});

test('快捷键表里的每一项都测到了', () => {
  const missing = TABLE.map(idOf).filter((id) => !exercised.has(id));
  expect(missing, '快捷键表里有新的项，要在这份测试里补上对应的检查').toEqual([]);
});

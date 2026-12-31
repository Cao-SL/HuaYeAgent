// 启动应用（mock 模型、临时数据目录，不访问网络），在亮色和暗色下按场景截图，给人看各平台的渲染。
// 自动测试只能确认功能，看不出字体、原生窗口按钮和界面有没有叠在一起；macOS、Linux、Windows arm64 上没有人手动用过，
// 所以由 CI（platforms.yml 的 shots 任务）在这三个平台上运行，再把图取回来看。
//
// 用法：node scripts/platform-shots.mjs <输出目录>
// 先构建好 apps/desktop/out（pnpm -F @huaye/desktop build），这里不构建。Linux 上没有显示器时用 xvfb-run 运行。
//
// 输出：<主题>-NN-名字.png          页面截图（不含原生窗口按钮、系统材质和内置浏览器里的网页）
//       <主题>-NN-名字.screen.png   整屏截图，上面那几样只有这里看得到；不在 CI 上运行时只留应用窗口那一块
//       <主题>-NN-名字.window.png   只截应用窗口（Windows 上才有）：CI 的 Windows 机器停在系统的首次设置界面，整屏只能拍到它
//       FAIL-<主题>-名字.png        某个场景失败时的画面
//       report.json                 平台信息、每个场景的结果、页面报错
// 场景失败只写进报告，不影响退出码；应用起不来或一张图都没截到时才以非 0 退出。
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import http from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

if (!process.argv[2]) {
  console.error('用法：node scripts/platform-shots.mjs <输出目录>');
  process.exit(2);
}
const OUT = resolve(process.argv[2]);
mkdirSync(OUT, { recursive: true });

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const requireFromRoot = createRequire(join(ROOT, 'package.json'));

const MAC = process.platform === 'darwin';
// 对应 use-shortcuts.ts 里的写法：Mod 用这个；写 Control 的两项（Control+`、Control+O）在 macOS 上也是物理 Ctrl，不能换
const MOD = MAC ? 'Meta' : 'Control';
const FULL = { width: 1280, height: 800 };
// 在自己的电脑上试跑时，整屏会把旁边的窗口一起拍进去（终端里的密钥、聊天内容），所以只留应用窗口那一块。
// CI 的机器上没有私人内容，留整屏才看得出窗口有没有跑到屏幕外、有没有系统弹窗挡着
const WHOLE_SCREEN = !!process.env.CI;

const CHAT = '修复登录页的表单校验';
const DRAFT = '周报草稿';

const report = {
  platform: process.platform,
  arch: process.arch,
  electron: null,
  workArea: null,
  scaleFactor: null,
  scenes: {},
  screens: {},
  errors: [],
};
const errors = new Set();
let shots = 0;

let app;
let win;
let server;
let dir;

const firstLine = (e) => String(e?.message ?? e).split('\n')[0];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** evaluate 没有自带的超时；主进程被系统弹窗卡住时（例如 macOS 的录屏授权），不能让整个任务一直等下去 */
async function within(ms, what, promise) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what}：${ms / 1000} 秒内没有完成`)), ms);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

// ---------- 启动与收尾 ----------

function makeDemoProject() {
  // macOS 的临时目录经过符号链接；用真实路径，写文件时才不会被当成项目以外的位置
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'huaye-shots-')));
  const demo = join(dir, 'demo-project');
  mkdirSync(join(demo, 'src'), { recursive: true });
  writeFileSync(join(demo, 'README.md'), '# Demo\n\n演示项目\n');
  writeFileSync(join(demo, 'src/app.ts'), 'export function add(a: number, b: number) {\n  return a + b;\n}\n');
  try {
    const git = (...args) => execFileSync('git', args, { cwd: demo, stdio: 'pipe' });
    git('init', '-q', '-b', 'main');
    git('config', 'user.email', 't@example.com');
    git('config', 'user.name', 'T');
    git('add', '.');
    git('commit', '-qm', 'init');
  } catch (e) {
    // 没有 git 时只有改动面板是空的，其余场景照样值得截
    console.log('准备 git 仓库失败：', firstLine(e));
  }
  return demo;
}

function appEnv() {
  const env = { ...process.env, HUAYE_MOCK: '1', HUAYE_DATA_DIR: join(dir, 'data') };
  for (const key of Object.keys(env)) {
    // 截图里不能出现机器上真实的账号和 CLI；后两个会让 Electron 去连开发服务器，或者干脆当成 Node 运行
    if (/^ANTHROPIC_/i.test(key) || ['HUAYE_CLAUDE_CLI', 'ELECTRON_RENDERER_URL', 'ELECTRON_RUN_AS_NODE'].includes(key)) delete env[key];
  }
  return env;
}

/** 记下每个窗口的报错。副窗口也要，它单独加载一遍界面 */
function watch(page) {
  page.on('pageerror', (e) => errors.add(`pageerror: ${e.message}`.slice(0, 500)));
  page.on('console', (m) => m.type() === 'error' && errors.add(`console: ${m.text()}`.slice(0, 500)));
  page.on('crash', () => errors.add('页面崩溃'));
}

/** 与 e2e/close-app.ts 相同：终端开着时 app.close() 可能一直不返回，只等 5 秒，然后连同子进程一起结束 */
async function closeApp() {
  if (!app) return;
  const proc = app.process();
  await Promise.race([app.close(), sleep(5_000)]).catch(() => {});
  if (proc.exitCode !== null || proc.pid === undefined) return;
  if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(proc.pid), '/T', '/F'], { stdio: 'ignore' });
  else proc.kill('SIGKILL');
}

// ---------- 窗口与截图 ----------

/** 经 preload 的通用通道调用主进程，等同于界面里的 api.<ns>.<method> */
const call = (channel, ...args) => within(20_000, channel, win.evaluate(([c, a]) => window.huayeBridge.invoke(c, ...a), [channel, args]));

async function setSize(size, page = win) {
  const handle = await app.browserWindow(page);
  await handle.evaluate((b, s) => b.setSize(s.width, s.height), size);
  await page.waitForTimeout(500);
}

async function savePage(name, page = win) {
  await page.waitForTimeout(350);
  await page.screenshot({ path: join(OUT, `${name}.png`) });
  shots++;
  console.log('shot', name);
}

/** 屏幕内容写进 file，返回用的是哪种方法。area 是应用窗口的位置，不留整屏时按它裁 */
async function captureScreen(file, area) {
  const notes = [];
  if (MAC) {
    try {
      const region = WHOLE_SCREEN ? [] : [`-R${area.x},${area.y},${area.width},${area.height}`];
      execFileSync('screencapture', ['-x', ...region, file], { timeout: 20_000, stdio: 'pipe' });
      if (existsSync(file) && statSync(file).size > 0) return { method: 'screencapture' };
      notes.push('screencapture 没有产生文件');
    } catch (e) {
      notes.push(`screencapture：${firstLine(e)}`);
    }
  }
  try {
    const png = await within(
      20_000,
      'desktopCapturer',
      app.evaluate(async ({ desktopCapturer, screen }, crop) => {
        const { bounds, size, scaleFactor } = screen.getPrimaryDisplay();
        const thumbnailSize = { width: Math.round(size.width * scaleFactor), height: Math.round(size.height * scaleFactor) };
        const [source] = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize });
        if (!source || source.thumbnail.isEmpty()) return null;
        if (!crop) return source.thumbnail.toPNG().toString('base64');
        // 缩略图的实际大小不一定等于要求的大小，按它自己的比例换算
        const k = source.thumbnail.getSize().width / size.width;
        const rect = { x: (crop.x - bounds.x) * k, y: (crop.y - bounds.y) * k, width: crop.width * k, height: crop.height * k };
        for (const key of Object.keys(rect)) rect[key] = Math.round(rect[key]);
        return source.thumbnail.crop(rect).toPNG().toString('base64');
      }, WHOLE_SCREEN ? null : area),
    );
    if (!png) throw new Error('没有取到屏幕画面');
    writeFileSync(file, Buffer.from(png, 'base64'));
    return { method: 'desktopCapturer', ...(notes.length ? { notes } : {}) };
  } catch (e) {
    notes.push(`desktopCapturer：${firstLine(e)}`);
    throw new Error(notes.join('；'), { cause: e });
  }
}

/** 按窗口截：被别的东西挡住时也能拍到窗口自己的内容，包括原生的窗口按钮。截不到只返回原因 */
async function captureWindow(file, handle) {
  try {
    // 窗口对象上取不到 electron 模块，先问出窗口的来源 id 和大小，再到主进程里按 id 找
    const target = await handle.evaluate((b) => ({ id: b.getMediaSourceId(), width: b.getSize()[0], height: b.getSize()[1] }));
    const png = await within(
      20_000,
      'desktopCapturer(window)',
      app.evaluate(async ({ desktopCapturer }, w) => {
        const sources = await desktopCapturer.getSources({ types: ['window'], thumbnailSize: { width: w.width, height: w.height } });
        const source = sources.find((x) => x.id === w.id);
        return source && !source.thumbnail.isEmpty() ? source.thumbnail.toPNG().toString('base64') : null;
      }, target),
    );
    if (!png) return '没有取到窗口画面';
    writeFileSync(file, Buffer.from(png, 'base64'));
    shots++;
    return 'ok';
  } catch (e) {
    return firstLine(e);
  }
}

/** 整屏截图是额外的一张：截不到只记原因，不算场景失败 */
async function saveScreen(name, page = win) {
  const before = { ...FULL };
  try {
    const handle = await app.browserWindow(page);
    // CI 的屏幕可能只有 1024x768，窗口超出屏幕的部分（右上角的窗口按钮正好在那里）就截不到了
    const { x, y, width, height } = report.workArea;
    // 副窗口比主窗口小，保持它自己的大小：放大了就看不出拍到的是哪个窗口
    [before.width, before.height] = await handle.evaluate((b) => b.getSize());
    const bounds = { x, y, width: Math.min(before.width, width), height: Math.min(before.height, height) };
    await handle.evaluate((b, r) => {
      b.setBounds(r);
      b.show();
      b.focus();
      b.moveTop();
    }, bounds);
    // 等界面按新尺寸排好；内置浏览器的网页是原生视图，位置要再晚一点才跟上
    await page.waitForTimeout(1_000);
    report.screens[name] = await captureScreen(join(OUT, `${name}.screen.png`), bounds);
    shots++;
    if (process.platform === 'win32') report.screens[name].window = await captureWindow(join(OUT, `${name}.window.png`), handle);
    console.log('screen', name, report.screens[name].method);
  } catch (e) {
    report.screens[name] = { error: firstLine(e) };
    console.log('整屏截图失败', name, firstLine(e));
  }
  await setSize(before, page).catch(() => {});
}

// ---------- 界面操作 ----------

const visible = (locator, timeout = 10_000) => locator.waitFor({ state: 'visible', timeout });
const pane = (name) => win.getByRole('region', { name, exact: true });
const approval = () => win.getByRole('group', { name: '需要你的批准' });
const row = (title) => win.locator('aside').getByText(title).first();

async function send(text) {
  const box = win.locator('main textarea').last();
  await box.fill(text);
  await box.press('Enter');
}

const idle = () => win.getByRole('button', { name: '停止生成' }).waitFor({ state: 'detached', timeout: 25_000 });

async function allow() {
  await win
    .getByRole('button', { name: /^允许/ })
    .first()
    .click();
  await approval().waitFor({ state: 'detached', timeout: 20_000 });
  await idle();
}

async function openChat() {
  await row(CHAT).click();
  await visible(win.locator('main textarea').last());
  await win.waitForTimeout(500);
}

async function newChat() {
  await win.keyboard.press(`${MOD}+n`);
  await visible(win.getByText('想做点什么'), 20_000);
}

async function closePanes() {
  for (let i = 0; i < 8; i++) {
    const button = win.locator('button[aria-label^="关闭"][aria-label$="面板"] >> visible=true').first();
    if (!(await button.count())) break;
    await button.click({ timeout: 3_000 }).catch(() => {});
    await win.waitForTimeout(200);
  }
}

async function openChanges() {
  await openChat();
  await win.keyboard.press(`${MOD}+Shift+d`);
  await visible(pane('改动'));
  await win.waitForTimeout(600);
}

async function openTerminal() {
  await win.keyboard.press('Control+`');
  await visible(pane('终端').locator('.xterm'), 15_000);
  // shell 由 node-pty 启动，各平台快慢差别很大，早了只能截到一块空白（CI 的 Windows arm64 上 PowerShell 第一次启动要好几秒）
  await win.waitForTimeout(process.env.CI ? 6_000 : 2_500);
}

/** 跑一个场景；失败时留下当时的画面，回到干净状态后接着跑下一个 */
async function step(theme, name, fn) {
  const id = `${theme}-${name}`;
  try {
    await within(120_000, id, fn());
    report.scenes[id] = { ok: true };
  } catch (e) {
    report.scenes[id] = { ok: false, error: firstLine(e) };
    console.log('场景失败', id, firstLine(e));
    await win
      .screenshot({ path: join(OUT, `FAIL-${id}.png`) })
      .then(() => shots++)
      .catch(() => {});
  }
  await win.keyboard.press('Escape').catch(() => {});
  await closePanes().catch(() => {});
}

// ---------- 场景 ----------

async function seed(demo) {
  const { defaultProviderId: providerId, defaultModel: model } = await call('settings.get');
  const project = await call('projects.add', demo);
  const create = async (title, extra = {}) => {
    const c = await call('conversations.create', { providerId, model, mode: 'ask', ...extra });
    await call('conversations.update', c.id, { title });
    return c.id;
  };
  await create(CHAT, { projectId: project.id });
  await create('一个名字特别特别长的会话用来检查侧栏里标题截断的效果是否正常', { projectId: project.id });
  const draft = await create(DRAFT);
  const old = await create('旧的调研记录');
  const pinned = await create('置顶的会话');
  await call('conversations.update', pinned, { pinned: true });
  await call('conversations.setArchived', old, true);
  await call('conversations.setUnread', draft, true);
}

/** 停在审批卡上截图，再放行。对话内容只在亮色时造；暗色时只多写一个文件，让审批卡再出现一次 */
async function approvalScene(theme, shot) {
  await openChat();
  if (theme === 'light') {
    await send('你好，介绍一下这个项目');
    await visible(win.getByRole('heading', { name: '演示回复' }), 30_000);
    await idle();
    await send('/tool read_file {"path":"README.md"}');
    await visible(win.getByText(/工具结果/).first(), 20_000);
    await idle();
  }
  const path = theme === 'light' ? 'src/util.ts' : 'src/half.ts';
  const content =
    theme === 'light'
      ? 'export const double = (n: number) => n * 2;\nexport const triple = (n: number) => n * 3;\n'
      : 'export const half = (n: number) => n / 2;\n';
  await send(`/tool write_file ${JSON.stringify({ path, content })}`);
  await visible(approval(), 20_000);
  await shot();
  await allow();
  if (theme === 'light') {
    // 改动面板里除了新文件，也要有一处对已有文件的修改；没读过的文件不让改，所以先读一遍
    await send('/tool read_file {"path":"src/app.ts"}');
    await visible(win.getByText(/export function add/).first(), 20_000);
    await idle();
    await send(`/tool edit_file ${JSON.stringify({ path: 'src/app.ts', old_string: 'return a + b;', new_string: '// 加法\n  return a + b;' })}`);
    await visible(approval(), 20_000);
    await allow();
  }
}

async function browserScene(url, shot, screenShot) {
  await openChat();
  await win.keyboard.press(`${MOD}+Shift+b`);
  await visible(pane('浏览器'));
  const address = win.getByPlaceholder('输入网址');
  await address.fill(url);
  await address.press('Enter');
  // 网页在另一个原生视图里，页面这边看不到它有没有打开，要问主进程
  const loaded = () =>
    app.evaluate(({ webContents }, u) => webContents.getAllWebContents().some((c) => c.getURL() === u && !c.isLoading()), url);
  for (let i = 0; !(await loaded()); i++) {
    if (i >= 30) throw new Error('内置浏览器没有打开演示页面');
    await win.waitForTimeout(500);
  }
  await win.waitForTimeout(1_500);
  await shot();
  await screenShot();
}

async function secondWindowScene(name) {
  await newChat();
  const before = new Set(app.windows());
  // 侧栏里的判断是 isMac ? metaKey : ctrlKey；macOS 上 Ctrl+点按是右键
  await row(CHAT).click({ modifiers: [MOD] });
  let second;
  for (let i = 0; i < 40 && !second; i++) {
    await win.waitForTimeout(500);
    second = app.windows().find((p) => !before.has(p));
  }
  if (!second) throw new Error('没有打开新窗口');
  try {
    await visible(second.locator('main textarea').last(), 30_000);
    await second.waitForTimeout(1_200);
    await savePage(name, second);
    await saveScreen(name, second);
  } finally {
    await second.close().catch(() => {});
  }
}

async function runTheme(theme, url) {
  const run = (name, fn) =>
    step(theme, name, () =>
      fn(
        () => savePage(`${theme}-${name}`),
        () => saveScreen(`${theme}-${name}`),
      ),
    );

  await step(theme, '00-prepare', async () => {
    await call('settings.update', { theme });
    await setSize(FULL);
    await win.reload();
    await visible(row(DRAFT), 60_000);
  });
  await run('01-welcome', async (shot, screenShot) => {
    await newChat();
    await shot();
    await screenShot();
  });
  await run('02-model-menu', async (shot) => {
    await newChat();
    await win.keyboard.press(`${MOD}+Shift+i`);
    await visible(win.getByRole('menu').first());
    await shot();
  });
  await run('03-row-context-menu', async (shot) => {
    await row(DRAFT).click({ button: 'right' });
    await visible(win.getByRole('menu').first());
    await shot();
  });
  await run('04-approval', (shot) => approvalScene(theme, shot));
  await run('05-chat', async (shot, screenShot) => {
    await openChat();
    await win.waitForTimeout(800);
    await shot();
    await screenShot();
  });
  await run('06-pane-changes', async (shot) => {
    await openChanges();
    await shot();
  });
  await run('07-pane-changes-terminal', async (shot, screenShot) => {
    await openChanges();
    await openTerminal();
    await shot();
    await screenShot();
  });
  await run('08-panes-960x600', async (shot) => {
    try {
      await openChanges();
      await openTerminal();
      await setSize({ width: 960, height: 600 });
      await shot();
    } finally {
      await setSize(FULL);
    }
  });
  await run('09-browser', (shot, screenShot) => browserScene(url, shot, screenShot));
  await run('10-search', async (shot) => {
    await win.keyboard.press(`${MOD}+Shift+f`);
    await visible(win.getByRole('textbox', { name: '搜索会话' }));
    await win.keyboard.type('会话');
    await win.waitForTimeout(500);
    await shot();
  });
  await run('11-palette', async (shot) => {
    await win.keyboard.press(`${MOD}+k`);
    await visible(win.getByPlaceholder('搜索命令、会话或项目…'));
    await win.keyboard.type('归档');
    await shot();
  });
  await run('12-shortcuts', async (shot) => {
    await win.keyboard.press(`${MOD}+/`);
    await visible(win.getByRole('dialog', { name: '键盘快捷键' }));
    await shot();
  });
  await run('13-sidebar-collapsed', async (shot, screenShot) => {
    await openChat();
    await win.keyboard.press(`${MOD}+b`);
    try {
      await win.waitForTimeout(400);
      await shot();
      await screenShot();
    } finally {
      await win.keyboard.press(`${MOD}+b`);
      await win.waitForTimeout(400);
    }
  });
  await run('14-settings', async (shot) => {
    await win.keyboard.press(`${MOD}+,`);
    await visible(win.getByRole('dialog', { name: '设置' }));
    await shot();
  });
  // 截的是新窗口而不是主窗口，所以不用上面两个默认的截图函数
  await run('15-second-window', () => secondWindowScene(`${theme}-15-second-window`));
}

// ---------- 主流程 ----------

async function main() {
  const { _electron } = requireFromRoot('@playwright/test');
  const demo = makeDemoProject();
  app = await _electron.launch({
    executablePath: requireFromRoot('electron'),
    args: [join(ROOT, 'apps/desktop')],
    env: appEnv(),
    timeout: 60_000,
  });
  app.on('window', watch);
  win = await app.firstWindow({ timeout: 60_000 });
  // 第一个窗口可能在挂上上面的监听之前就有了；重复监听也没关系，报错会去重
  watch(win);
  app.context().setDefaultTimeout(15_000);
  Object.assign(
    report,
    await app.evaluate(({ screen, systemPreferences }) => {
      const { workArea, scaleFactor } = screen.getPrimaryDisplay();
      // 没有录屏权限时 macOS 不报错，只截到桌面背景；记下来，看图时才知道为什么没有窗口
      const access = process.platform === 'darwin' ? { screenAccess: systemPreferences.getMediaAccessStatus('screen') } : {};
      return { electron: process.versions.electron, workArea, scaleFactor, ...access };
    }),
  );
  await visible(win.getByText('想做点什么'), 60_000);

  server = http.createServer((_req, res) => {
    res.setHeader('content-type', 'text/html; charset=utf-8');
    res.end(
      '<title>演示页面</title><body style="font-family:sans-serif;padding:24px"><h1>演示页面</h1><p>这是内置浏览器里打开的本机页面。</p><button>点我</button></body>',
    );
  });
  await new Promise((ok, fail) => server.once('error', fail).listen(0, '127.0.0.1', ok));
  const url = `http://127.0.0.1:${server.address().port}/`;

  await seed(demo);
  for (const theme of ['light', 'dark']) await runTheme(theme, url);
}

try {
  await main();
} catch (e) {
  report.fatal = String(e?.stack ?? e).slice(0, 3_000);
  if (win) {
    await win
      .screenshot({ path: join(OUT, 'FAIL-startup.png') })
      .then(() => shots++)
      .catch(() => {});
  }
}
report.errors = [...errors];
const text = JSON.stringify(report, null, 2);
writeFileSync(join(OUT, 'report.json'), text + '\n');
console.log(text);

await closeApp();
server?.close();
server?.closeAllConnections();
try {
  // 进程刚退出时数据库文件可能还被占着；实在删不掉就留给系统清理。
  // rmSync 的 maxRetries 在 Windows 上遇到「被占用」不重试（Node 22 实测 1 毫秒就报错），异步的 rm 才会等
  if (dir) await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
} catch (e) {
  console.log('临时目录没有删掉：', dir, firstLine(e));
}
process.exitCode = win && shots > 0 ? 0 : 1;
// 应用留下的管道偶尔会让进程退不出去；能自己退出时这个定时器不起作用
setTimeout(() => process.exit(), 5_000).unref();

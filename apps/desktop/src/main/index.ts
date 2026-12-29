import { createReadStream, mkdirSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { app, BrowserWindow, Menu, Notification, protocol, safeStorage } from 'electron';
import { Store, type SecretCodec } from '@huaye/storage';
import { detectDocker, detectShell } from '@huaye/sandbox';
import type { EventName, HuayeEvents } from '../shared/api';
import { SkillsService } from './skills-service';
import { AgentService } from './agent-service';
import { AssetStore } from './assets';
import { CheckpointManager } from './checkpoints';
import { ClaudeCliService } from './claude-cli-service';
import { parseFileUrl, previewMime, resolveInProject, watchProject } from './files';
import { registerIpc } from './ipc';
import { McpService } from './mcp-service';
import { MediaService } from './media-service';
import { ProviderService } from './provider-service';
import { TerminalService } from './terminal-service';
import { UpdateService } from './updater';
import { WebService } from './web-service';
import { createMainWindow } from './window';
import { initMainI18n, mt } from './i18n';
import { mergeLoginEnv, readLoginShellEnv } from './login-env';

// 允许测试 / 便携模式指定数据目录，避免污染真实用户数据
if (process.env.HUAYE_DATA_DIR) app.setPath('userData', process.env.HUAYE_DATA_DIR);
app.setAppUserModelId('com.huaye.agent');

protocol.registerSchemesAsPrivileged([
  { scheme: 'huaye-asset', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, bypassCSP: false } },
  // 项目内图片（文件面板预览、Markdown / HTML 预览中的相对路径图片）。不开 supportFetchAPI：只给 <img> 用
  { scheme: 'huaye-file', privileges: { standard: true, secure: true, bypassCSP: false } },
]);

if (!app.requestSingleInstanceLock()) {
  app.quit();
}

let win: BrowserWindow | null = null;

/** API Key 用系统钥匙串（DPAPI / Keychain / libsecret）加密后再落库 */
const codec: SecretCodec = {
  encrypt(plain) {
    if (safeStorage.isEncryptionAvailable()) return 'ss:' + safeStorage.encryptString(plain).toString('base64');
    return 'b64:' + Buffer.from(plain, 'utf8').toString('base64');
  },
  decrypt(cipher) {
    if (cipher.startsWith('ss:')) return safeStorage.decryptString(Buffer.from(cipher.slice(3), 'base64'));
    if (cipher.startsWith('b64:')) return Buffer.from(cipher.slice(4), 'base64').toString('utf8');
    return cipher;
  },
};

function send<E extends EventName>(event: E, payload: HuayeEvents[E]): void {
  if (win && !win.isDestroyed()) win.webContents.send(event, payload);
}

/**
 * macOS 原生菜单：菜单项加速键会先于页面捕获按键，因此通过 app:command 转发给渲染进程。
 * 切换界面语言时重新调用以刷新菜单文案（role 菜单项的文案由系统按系统语言提供，不受影响）。
 */
function buildAppMenu(sendEvent: typeof send): void {
  if (process.platform !== 'darwin') {
    Menu.setApplicationMenu(null);
    return;
  }
  const cmd = (command: string) => () => sendEvent('app:command', { command });
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      {
        label: app.name,
        submenu: [
          { role: 'about', label: mt('menu.about') },
          { type: 'separator' },
          { label: mt('menu.settings'), accelerator: 'Cmd+,', click: cmd('settings') },
          { type: 'separator' },
          { role: 'services' },
          { type: 'separator' },
          { role: 'hide' },
          { role: 'hideOthers' },
          { role: 'unhide' },
          { type: 'separator' },
          { role: 'quit' },
        ],
      },
      {
        label: mt('menu.file'),
        submenu: [
          { label: mt('menu.newChat'), accelerator: 'Cmd+N', click: cmd('new') },
          { label: mt('menu.openFolder'), accelerator: 'Cmd+Shift+O', click: cmd('open-folder') },
          { type: 'separator' },
          { role: 'close' },
        ],
      },
      { role: 'editMenu' },
      {
        label: mt('menu.view'),
        submenu: [
          { label: mt('menu.palette'), accelerator: 'Cmd+K', click: cmd('palette') },
          { label: mt('menu.sidebar'), accelerator: 'Cmd+B', click: cmd('toggle-sidebar') },
          { label: mt('menu.panel'), accelerator: 'Cmd+J', click: cmd('toggle-panel') },
          { type: 'separator' },
          { role: 'resetZoom' },
          { role: 'zoomIn' },
          { role: 'zoomOut' },
          { type: 'separator' },
          { role: 'togglefullscreen' },
          ...(!app.isPackaged ? [{ type: 'separator' as const }, { role: 'reload' as const }, { role: 'toggleDevTools' as const }] : []),
        ],
      },
      { role: 'windowMenu' },
      { role: 'help', submenu: [{ label: mt('menu.shortcuts'), accelerator: 'Cmd+/', click: cmd('shortcuts') }] },
    ]),
  );
}

function notify(title: string, body: string): void {
  // 窗口在前台时不打扰
  if (win?.isFocused()) return;
  if (Notification.isSupported()) {
    const n = new Notification({ title, body });
    n.on('click', () => {
      win?.show();
      win?.focus();
    });
    n.show();
  }
}

function parseRange(header: string | null, size: number): { start: number; end: number } | null {
  const m = header ? /bytes=(\d*)-(\d*)/.exec(header) : null;
  if (!m) return null;
  let start = m[1] ? Number(m[1]) : NaN;
  let end = m[2] ? Number(m[2]) : NaN;
  if (Number.isNaN(start)) {
    start = Math.max(0, size - (Number.isNaN(end) ? 0 : end));
    end = size - 1;
  } else if (Number.isNaN(end) || end >= size) end = size - 1;
  if (start > end || start >= size) return null;
  return { start, end };
}

async function bootstrap(): Promise<void> {
  if (process.platform !== 'win32') {
    // 必须在启动 MCP 服务、终端、Agent 之前补齐 PATH；上限 3 秒，rc 文件很慢时宁可用原环境也不卡住启动
    const login = await readLoginShellEnv({ platform: process.platform, env: process.env, execPath: process.execPath, timeoutMs: 3000 });
    if (login) Object.assign(process.env, mergeLoginEnv(process.env, login));
  }
  const dataDir = app.getPath('userData');
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(join(dataDir, 'workspace'), { recursive: true });

  const store = new Store(join(dataDir, 'huaye.db'), codec);
  initMainI18n(() => store.getSettings().language);
  const assets = new AssetStore(dataDir, store);
  const checkpoints = new CheckpointManager(dataDir, store);
  const providers = new ProviderService(store);
  try {
    providers.reinferLimits();
  } catch (e) {
    // 只影响显示与压缩时机的默认值，失败了也照常启动
    console.error('[models] reinfer limits failed', e);
  }
  const media = new MediaService(store);
  const web = new WebService(store);
  const skills = new SkillsService(dataDir);
  const cli = new ClaudeCliService();
  // 提前检测，第一次对话就不用等
  void cli.detect();
  const mcp = new McpService(store, (s) => send('mcp:status', s));
  const terminal = new TerminalService(
    (id, data) => send('terminal:data', { id, data }),
    (id, code) => send('terminal:exit', { id, code }),
  );
  const updates = new UpdateService({
    enabled: app.isPackaged,
    load: async () => (await import('electron-updater')).autoUpdater,
    emit: (s) => send('updates:status', s),
    feedUrl: process.env.HUAYE_UPDATE_URL || undefined,
  });
  const agent = new AgentService({
    store,
    providers,
    assets,
    checkpoints,
    media,
    web,
    skills,
    cli,
    dataDir,
    broadcast: (e) => send('agent:event', e),
    conversationUpdated: (c) => send('conversation:updated', c),
    notify,
    extraTools: () => mcp.tools(),
  });

  // E2E / 演示：自动准备一个本地模拟模型服务
  if (process.env.HUAYE_MOCK === '1' && !store.listProviders().some((p) => p.protocol === 'mock')) {
    // 默认名存中文即可：渲染进程的 providerDisplayName 认得各语言的默认名，会按当前语言显示
    const p = store.upsertProvider({ name: '演示模型', protocol: 'mock', apiKey: '', enabled: true });
    // 演示服务只有两个模型，全部加上，省得 E2E 和演示再走一遍添加流程
    const catalog = await providers.catalog(p.id);
    if (catalog.ok) providers.addModels(p.id, catalog.models.map((m) => m.id));
    const first = store.listModels(p.id)[0];
    store.updateSettings({ defaultProviderId: p.id, defaultModel: first?.id, onboarded: true });
  }

  protocol.handle('huaye-asset', async (req) => {
    const url = new URL(req.url);
    const id = decodeURIComponent(url.pathname.replace(/^\//, ''));
    const asset = store.getAsset(id);
    if (!asset) return new Response('not found', { status: 404 });
    const file = assets.absPath(asset);
    let size: number;
    try {
      size = (await stat(file)).size;
    } catch {
      return new Response('not found', { status: 404 });
    }
    const headers: Record<string, string> = {
      'content-type': asset.mimeType,
      'accept-ranges': 'bytes',
      'cache-control': 'private, max-age=31536000, immutable',
    };
    // 视频拖动进度依赖 Range 请求
    const range = parseRange(req.headers.get('range'), size);
    if (range) {
      const body = Readable.toWeb(createReadStream(file, { start: range.start, end: range.end })) as ReadableStream;
      return new Response(body, {
        status: 206,
        headers: { ...headers, 'content-range': `bytes ${range.start}-${range.end}/${size}`, 'content-length': String(range.end - range.start + 1) },
      });
    }
    const body = Readable.toWeb(createReadStream(file)) as ReadableStream;
    return new Response(body, { status: 200, headers: { ...headers, 'content-length': String(size) } });
  });

  protocol.handle('huaye-file', async (req) => {
    const target = parseFileUrl(req.url);
    const root = target ? store.getProject(target.projectId)?.path : undefined;
    if (!target || !root) return new Response('not found', { status: 404 });
    const mime = previewMime(target.path);
    if (!mime) return new Response('forbidden', { status: 403 });
    let file: string;
    try {
      file = resolveInProject(root, target.path);
    } catch {
      return new Response('forbidden', { status: 403 });
    }
    let size: number;
    try {
      const s = await stat(file);
      if (!s.isFile()) return new Response('not found', { status: 404 });
      size = s.size;
    } catch {
      return new Response('not found', { status: 404 });
    }
    const body = Readable.toWeb(createReadStream(file)) as ReadableStream;
    return new Response(body, {
      status: 200,
      headers: {
        'content-type': mime,
        'content-length': String(size),
        // 文件随时可能被 Agent 改写；渲染进程另在 URL 上带版本号刷新
        'cache-control': 'no-cache',
        // SVG 被当成文档直接打开时也不能执行脚本
        'content-security-policy': "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'",
        'x-content-type-options': 'nosniff',
      },
    });
  });

  // 文件监听：只监听已打开的项目
  const watchers = new Map<string, () => void>();
  const syncWatchers = () => {
    const projects = store.listProjects();
    const ids = new Set(projects.map((p) => p.id));
    for (const [pid, stop] of watchers) {
      if (!ids.has(pid)) {
        stop();
        watchers.delete(pid);
      }
    }
    for (const p of projects) {
      if (watchers.has(p.id)) continue;
      try {
        watchers.set(p.id, watchProject(p.path, (paths) => send('files:changed', { projectId: p.id, paths })));
      } catch {
        // 目录不存在或无权限时跳过，UI 会在打开时提示
      }
    }
  };

  const shellInfo = detectShell();
  let dockerAvailable = false;
  void detectDocker().then((r) => {
    dockerAvailable = r.available;
  });
  registerIpc({
    store,
    providers,
    agent,
    assets,
    checkpoints,
    media,
    mcp,
    terminal,
    skills,
    cli,
    updates,
    dataDir,
    getWindow: () => win,
    systemInfo: () => ({
      platform: process.platform,
      version: app.getVersion(),
      dataDir,
      dockerAvailable,
      shell: shellInfo.kind,
    }),
    onProjectsChanged: syncWatchers,
    conversationUpdated: (c) => send('conversation:updated', c),
    onLanguageChanged: () => buildAppMenu(send),
  });

  buildAppMenu(send);

  const open = () => {
    win = createMainWindow(store);
    const pushState = () => send('window:state', { maximized: !!win?.isMaximized(), focused: !!win?.isFocused() });
    win.on('maximize', pushState);
    win.on('unmaximize', pushState);
    win.on('focus', pushState);
    win.on('blur', pushState);
    win.webContents.on('before-input-event', (e, input) => {
      // 没有菜单栏时保留开发者工具与重载快捷键
      if (input.type !== 'keyDown') return;
      if (input.key === 'F12' || (input.control && input.shift && input.key.toLowerCase() === 'i')) {
        win?.webContents.toggleDevTools();
        e.preventDefault();
      }
    });
    win.on('closed', () => {
      win = null;
    });
  };
  open();
  syncWatchers();
  void mcp.startAll();
  updates.start();

  app.on('second-instance', () => {
    if (!win) return open();
    if (win.isMinimized()) win.restore();
    win.focus();
  });
  app.on('activate', () => {
    if (!BrowserWindow.getAllWindows().length) open();
  });
  app.on('before-quit', () => {
    updates.stop();
    agent.stopAll();
    terminal.killAll();
    void mcp.stopAll();
    for (const stop of watchers.values()) stop();
  });
  // 数据库必须等窗口全部关闭后再关：窗口 close 事件还要写入窗口尺寸。
  // 在 before-quit 里关库会让那次写入抛错，主进程错误弹窗阻塞事件循环，应用永远退不出去
  app.on('will-quit', () => store.close());
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

void app.whenReady().then(bootstrap);

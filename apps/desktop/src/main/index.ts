import { createReadStream, mkdirSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { app, BrowserWindow, globalShortcut, Menu, net, Notification, powerSaveBlocker, protocol, safeStorage } from 'electron';
import { Store, type SecretCodec } from '@huaye/storage';
import { detectDocker, detectShell } from '@huaye/sandbox';
import type { EventName, HuayeEvents } from '../shared/api';
import { conversationHash, parseConversationHash } from '../shared/window-hash';
import { SkillsService } from './skills-service';
import { PluginService } from './plugin-service';
import { AgentService } from './agent-service';
import { hostToolsFor, registerHostTools } from './tools';
import { sessionTools } from './tools/session-tools';
import { reviewTools } from './tools/review-tools';
import { taskTools } from './tools/task-tools';
import { askTools } from './tools/ask-tools';
import { memoryTools } from './tools/memory-tools';
import { chapterTools } from './tools/chapter-tools';
import { loopTools } from './tools/loop-tools';
import { visualTools } from './tools/visual-tools';
import { browserTools } from './tools/browser-tools';
import { BrowserService } from './browser-service';
import { createBrowserView } from './browser-view';
import { DevServers } from './dev-servers';
import { backgroundTools } from './tools/background-tools';
import { BackgroundTasks } from './background-tasks';
import { AssetStore } from './assets';
import { CheckpointManager } from './checkpoints';
import { ClaudeCliService } from './claude-cli-service';
import { parseFileUrl, previewMime, resolveInProject, watchProject } from './files';
import { registerIpc } from './ipc';
import { localProjectRoot, localProjectRootOrNull, localShellTransport, RemoteChangeBatcher, remoteLocationOf, RemoteProjects } from './remote-projects';
import { readRemoteBytes, RemoteFileSearch } from './remote-files';
import { ComputerAccess } from './computer/access';
import { ControlBarWindow } from './computer/bar-window';
import { ComputerControl } from './computer/control';
import { ComputerHelper } from './computer/helper';
import { ComputerService } from './computer/service';
import { computerTools } from './tools/computer-tools';
import { McpService } from './mcp-service';
import { MediaService } from './media-service';
import { SpeechService } from './speech-service';
import { ProviderService } from './provider-service';
import { TerminalService } from './terminal-service';
import { UpdateService } from './updater';
import { SchedulerService } from './scheduler';
import { LoopService } from './loops';
import { WebService } from './web-service';
// 必须静态导入：它按 __dirname 找 pdf.js 的字符映射文件，动态导入会被拆到另一个目录
import { createDocumentService } from './documents';
import { applyThemeSource, createConversationWindow, createMainWindow } from './window';
import { appMenuTemplate } from './app-menu';
import { initMainI18n, mt } from './i18n';
import { mergeLoginEnv, readLoginShellEnv } from './login-env';
import { createPrWatcher } from './pr-watch';
import { KeepAwake } from './keep-awake';
import { PendingApprovals } from './pending-approvals';
import { PendingQuestions } from './pending-questions';
import { QuickAskService } from './quick-ask';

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

/** 主窗口。另外还可以有若干个只显示一个会话的副窗口，都登记在 appWindows 里 */
let win: BrowserWindow | null = null;
const appWindows = new Set<BrowserWindow>();
const liveWindows = (): BrowserWindow[] => [...appWindows].filter((w) => !w.isDestroyed());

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

/** 广播给所有窗口。except：发起操作的窗口已经自己更新过，不必再收一遍 */
function send<E extends EventName>(event: E, payload: HuayeEvents[E], except?: BrowserWindow | null): void {
  for (const w of liveWindows()) if (w !== except) w.webContents.send(event, payload);
}

/** 菜单命令（新会话、折叠侧栏…）只该作用于用户正看着的那个窗口 */
function sendToFocused<E extends EventName>(event: E, payload: HuayeEvents[E]): void {
  const target = liveWindows().find((w) => w.isFocused()) ?? win;
  if (target && !target.isDestroyed()) target.webContents.send(event, payload);
}

/** 菜单要用的快捷键设置。数据库打开之后才读得到，在那之前用默认 */
let menuKeybindings: () => Record<string, string> | undefined = () => undefined;

/**
 * macOS 原生菜单：菜单项加速键会先于页面捕获按键，因此通过 app:command 转发给渲染进程。
 * 切换界面语言、用户改了快捷键时重新调用。
 */
function buildAppMenu(): void {
  if (process.platform !== 'darwin') {
    Menu.setApplicationMenu(null);
    return;
  }
  const cmd = (command: string) => () => sendToFocused('app:command', { command });
  Menu.setApplicationMenu(Menu.buildFromTemplate(appMenuTemplate({ mt, appName: app.name, isPackaged: app.isPackaged, cmd, keybindings: menuKeybindings() })));
}

/** always：界面上没有别的地方会显示这件事，窗口在前台时也要通知 */
function notify(title: string, body: string, always = false): void {
  // 窗口在前台时不打扰
  if (!always && liveWindows().some((w) => w.isFocused())) return;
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
  menuKeybindings = () => store.getSettings().keybindings;
  initMainI18n(() => store.getSettings().language);
  const assets = new AssetStore(dataDir, store);
  // HUAYE_REMOTE_TEST_SHELL 只给端到端测试用：把本机的 sh 当远程，不需要真实的 SSH 主机
  const testShell = process.env.HUAYE_REMOTE_TEST_SHELL;
  const remote = new RemoteProjects(
    testShell ? { transportFor: () => localShellTransport(testShell), terminalFor: () => ({ file: testShell, args: ['-i'] }) } : {},
  );
  const remoteSearch = new RemoteFileSearch();
  // 远程没有文件监听：应用自己改了文件时主动通知界面（见 RemoteChangeBatcher）
  const remoteChanges = new RemoteChangeBatcher((projectId, paths) => {
    const p = store.getProject(projectId);
    if (!p) return;
    remoteSearch.invalidate(p.path);
    send('files:changed', { projectId, paths });
  });
  const remoteChanged = (projectId: string, paths?: string[]): void => remoteChanges.add(projectId, paths);
  const checkpoints = new CheckpointManager(dataDir, store, {
    fs: (location) => remote.fs(location),
    changed: (path) => {
      const p = store.listProjects().find((x) => x.path === path);
      if (p) remoteChanged(p.id);
    },
  });
  const providers = new ProviderService(store);
  try {
    providers.reinferLimits();
  } catch (e) {
    // 只影响显示与压缩时机的默认值，失败了也照常启动
    console.error('[models] reinfer limits failed', e);
  }
  const media = new MediaService(store);
  const speech = new SpeechService(store);
  const web = new WebService(store);
  const plugins: PluginService = new PluginService(
    dataDir,
    { get: () => store.getKv<unknown>('plugins.state', {}), set: (state) => store.setKv('plugins.state', state) },
    () => {
      send('plugins:changed', null);
      void mcp.sync();
    },
    async (ids) => {
      await Promise.all(ids.map((id) => mcp.disconnect(id)));
    },
  );
  // 上次卸载后没撤销的，到这里才真正删掉
  plugins.emptyTrash();
  const skills = new SkillsService(dataDir, () => plugins.skills());
  const cli = new ClaudeCliService(undefined, {
    // 走 Electron 的网络栈，自动用系统代理
    fetch: (url, init) => {
      // net.fetch 默认会带 cookie；不关缓存的话，手动检查可能拿到旧结果。
      // cache 单独成变量：Electron 支持它，但 Node 的 RequestInit 类型里没有
      const options = { ...init, credentials: 'omit', cache: 'no-store' } as const;
      return net.fetch(url, options);
    },
    emit: (info) => send('cli:changed', info),
  });
  // 提前检测，第一次对话就不用等
  void cli.detect();
  const mcp: McpService = new McpService(store, (s) => send('mcp:status', s), () => plugins.mcpServers());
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
  const backgroundTasks = new BackgroundTasks((conversationId) => send('tasks:changed', { conversationId }));
  const approvals = new PendingApprovals();
  const questions = new PendingQuestions((_cid, { questions: [first] }) => {
    if (first && store.getSettings().notifications) notify(mt('notify.question'), first.question);
    // 提问开始等回答没有对应的运行事件
    keepAwake.refresh();
  });
  const keepAwake = new KeepAwake({
    // 只拦自动睡眠，屏幕照常可以关
    blocker: { start: () => powerSaveBlocker.start('prevent-app-suspension'), stop: (id) => powerSaveBlocker.stop(id) },
    enabled: () => store.getSettings().keepAwake,
    waitingForUser: (cid) => approvals.of(cid).length > 0 || questions.current(cid) !== undefined,
  });
  const agent = new AgentService({
    store,
    providers,
    assets,
    checkpoints,
    remote,
    remoteChanged,
    media,
    web,
    documents: createDocumentService(),
    skills,
    cli,
    dataDir,
    broadcast: (e) => {
      approvals.track(e);
      questions.track(e);
      // 排在两个跟踪器后面：它要问它们这个会话是不是在等用户
      keepAwake.track(e);
      computerControl.track(e);
      send('agent:event', e);
      if (e.type === 'run_end') loops.onRunEnd(e.conversationId, e.reason);
    },
    conversationUpdated: (c) => send('conversation:updated', c),
    returnToComposer: (conversationId, items) => {
      // 只给一个窗口，几个输入框都放一份的话同一条会被发两次。会话单独开着副窗口时给它，否则给主窗口
      const target = liveWindows().find((w) => parseConversationHash(w.webContents.getURL())?.conversationId === conversationId) ?? win;
      if (!target || target.isDestroyed()) return false;
      target.webContents.send('queue:returned' satisfies EventName, { conversationId, items } satisfies HuayeEvents['queue:returned']);
      return true;
    },
    notify,
    extraTools: () => mcp.tools(),
    hostTools: (scope) => hostToolsFor(scope),
    backgroundReminder: (cid) => backgroundTasks.reminderFor(cid),
    loopReminder: (cid, toolName) => loops.reminder(cid, toolName),
    autoVerify: (pid) => {
      const l = devServers.list(pid);
      return { enabled: l.autoVerify, servers: l.servers };
    },
  });
  const loops: LoopService = new LoopService({
    now: () => Date.now(),
    send: async (conversationId, text, loopRound, opts) => {
      await agent.send({ conversationId, text, ...opts }, undefined, { loopRound });
    },
    isBusy: (cid) => agent.activeRuns().some((r) => r.conversationId === cid),
    exists: (cid) => {
      const conv = store.getConversation(cid);
      return !!conv && !conv.archivedAt;
    },
    onChanged: (change) => send('loops:changed', change),
  });
  registerHostTools(
    sessionTools({
      store,
      isRunning: (cid) => agent.activeRuns().some((r) => r.conversationId === cid),
      isAwaitingApproval: (cid) => agent.awaitingApproval().includes(cid),
      isAwaitingAnswer: (cid) => !!questions.current(cid),
      send: async (cid, text, from) => {
        const s = store.getSettings();
        const r = await agent.send({ conversationId: cid, text, thinking: s.thinkingEnabled, thinkingEffort: s.thinkingEffort }, from);
        return { queued: !!r.queuedId };
      },
      setArchived: (cid, archived) => {
        const conv = store.setConversationArchived(cid, archived);
        if (archived) loops.remove(cid);
        return conv;
      },
      rename: (cid, title) => store.updateConversation(cid, { title }),
      broadcastUpdated: (c) => send('conversation:updated', c),
    }),
  );
  registerHostTools(taskTools());
  registerHostTools(askTools(questions));
  // 电脑操作（ADR 0005）：现在只有 Windows。授权只存在内存里
  const computerAccess = new ComputerAccess(
    (conversationId) => {
      computerControl.recheck(conversationId);
      send('computer:changed', { conversationId });
    },
    (_cid, request) => {
      const control = request.apps.some((a) => a.access === 'control');
      if (store.getSettings().notifications) notify(mt(control ? 'notify.computerControl' : 'notify.computerAccess'), request.apps.map((a) => a.name).join('、'));
    },
  );
  const controlBar = new ControlBarWindow(() => computerControl.stop());
  const computerControl: ComputerControl = new ComputerControl({
    shortcuts: globalShortcut,
    stopRun: (cid) => agent.stop(cid),
    allowed: (cid, appId) => computerAccess.isGranted(cid, appId, 'control'),
    show: (state) => {
      if (!state) return controlBar.hide();
      controlBar.show({
        text: mt('control.operating', { app: state.app.name }),
        stop: mt('control.stop'),
        keys: state.shortcut?.replace('Control', 'Ctrl').replace('Escape', 'Esc').split('+') ?? [],
        lang: store.getSettings().language,
      });
    },
  });
  const computerSupported = process.platform === 'win32';
  const computerHelper = new ComputerHelper();
  // 定时任务发起的会话：没有人看着，不提供电脑操作。只记这次启动以来的；重启后授权也都没了
  const scheduledConversations = new Set<string>();
  registerHostTools(
    computerTools({
      enabled: () => computerSupported && store.getSettings().computerUse,
      unattended: (cid) => scheduledConversations.has(cid) || !!loops.get(cid),
      service: new ComputerService(computerHelper),
      access: computerAccess,
      control: computerControl,
      readOnly: (cid) => store.getConversation(cid)?.mode === 'plan',
      // Electron 的窗口都属于主进程
      moveAside: (pid) => pid === process.pid && controlBar.moveAside(),
      selfPath: process.execPath,
    }),
  );
  registerHostTools(memoryTools({ store, enabled: () => store.getSettings().memoryEnabled, changed: () => send('memory:changed', null) }));
  registerHostTools(visualTools());
  registerHostTools(chapterTools());
  registerHostTools(loopTools(loops));
  registerHostTools(reviewTools);

  const language = () => {
    try {
      return store.getSettings().language;
    } catch {
      // 退出过程中数据库已关闭，服务器进程这时才结束也要能给出文案
      return 'zh-CN' as const;
    }
  };
  const devServers = new DevServers({
    projectRoot: (pid) => {
      const p = store.getProject(pid);
      if (!p) throw new Error(mt('error.projectMissing'));
      return localProjectRoot(p);
    },
    kv: { get: (key) => store.getKv<boolean | null>(key, null), set: (key, value) => store.setKv(key, value) },
    onChanged: (projectId) => send('devserver:changed', { projectId }),
    language,
  });
  const browser: BrowserService = new BrowserService({
    getWindow: (winId) => (winId === undefined ? win : BrowserWindow.fromId(winId)),
    createView: () => createBrowserView((wcId, name) => browser.downloadBlocked(wcId, name)),
    emit: (winId, event, payload) => {
      const w = BrowserWindow.fromId(winId);
      if (w && !w.isDestroyed()) w.webContents.send(event, payload);
    },
    language,
    isMac: process.platform === 'darwin',
    keybindings: () => store.getSettings().keybindings,
  });
  registerHostTools(
    browserTools({
      browser,
      servers: devServers,
      // AI 用的是主窗口的浏览器
      reveal: (conversationId) => {
        if (win && !win.isDestroyed()) win.webContents.send('browser:reveal' satisfies EventName, { conversationId } satisfies HuayeEvents['browser:reveal']);
      },
    }),
  );
  registerHostTools(backgroundTools(backgroundTasks));

  const scheduler = new SchedulerService({
    store,
    now: () => Date.now(),
    isRunning: (cid) => agent.activeRuns().some((r) => r.conversationId === cid),
    startRun: async (task) => {
      const s = store.getSettings();
      const chosen = task.providerId && task.model ? { providerId: task.providerId, model: task.model } : { providerId: s.defaultProviderId, model: s.defaultModel };
      if (!chosen.providerId || !chosen.model) throw new Error(mt('error.noModel'));
      const conv = store.createConversation({ title: task.name, projectId: task.projectId, ...chosen, mode: task.mode });
      scheduledConversations.add(conv.id);
      try {
        // send 会广播 conversation:updated，侧栏随即出现这个会话
        await agent.send({ conversationId: conv.id, text: task.prompt, thinking: s.thinkingEnabled, thinkingEffort: s.thinkingEffort });
      } catch (e) {
        // 没发出去就不留空会话
        store.deleteConversation(conv.id);
        send('conversation:deleted', { id: conv.id });
        throw e;
      }
      return conv.id;
    },
    notify: (title, body) => {
      if (store.getSettings().notifications) notify(title, body);
    },
    onChanged: () => send('scheduled:changed', null),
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
    const project = target ? store.getProject(target.projectId) : undefined;
    const root = localProjectRootOrNull(project);
    const location = remoteLocationOf(project);
    if (!target || (!root && !location)) return new Response('not found', { status: 404 });
    const mime = previewMime(target.path);
    if (!mime) return new Response('forbidden', { status: 403 });
    const headers = {
      'content-type': mime,
      // 文件随时可能被 Agent 改写；渲染进程另在 URL 上带版本号刷新
      'cache-control': 'no-cache',
      // SVG 被当成文档直接打开时也不能执行脚本
      'content-security-policy': "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'",
      'x-content-type-options': 'nosniff',
    };
    if (location) {
      // 远程的文件经文件接口整个读回来；越界、凭据目录、大小上限都在 readRemoteBytes 里
      try {
        const bytes = await readRemoteBytes(await remote.fs(location), target.path);
        return new Response(Buffer.from(bytes), { status: 200, headers: { ...headers, 'content-length': String(bytes.byteLength) } });
      } catch {
        return new Response('not found', { status: 404 });
      }
    }
    if (!root) return new Response('not found', { status: 404 });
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
    return new Response(body, { status: 200, headers: { ...headers, 'content-length': String(size) } });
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
      // 远程项目没有文件监听（ADR 0004）
      if (watchers.has(p.id) || remoteLocationOf(p)) continue;
      try {
        watchers.set(p.id, watchProject(p.path, (paths) => send('files:changed', { projectId: p.id, paths })));
      } catch {
        // 目录不存在或无权限时跳过，UI 会在打开时提示
      }
    }
  };

  const prWatch = createPrWatcher(store, agent, (title, body) => {
    if (store.getSettings().notifications) notify(title, body, true);
  });
  const quickAsk = new QuickAskService({ store, providers, emit: (e) => send('side:event', e) });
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
    remote,
    remoteSearch,
    remoteChanged,
    computer: { supported: computerSupported, access: computerAccess },
    media,
    mcp,
    terminal,
    skills,
    plugins,
    cli,
    updates,
    scheduler,
    loops,
    speech,
    prWatch,
    backgroundTasks,
    quickAsk,
    browser,
    devServers,
    dataDir,
    getWindow: () => win,
    pendingApprovals: (cid) => approvals.of(cid),
    answerQuestion: (resp) => questions.answer(resp),
    askingQuestion: (cid) => questions.current(cid)?.callId,
    windowOf: (sender) => liveWindows().find((w) => w.webContents === sender) ?? null,
    openConversationWindow,
    systemInfo: () => ({
      platform: process.platform,
      version: app.getVersion(),
      dataDir,
      dockerAvailable,
      shell: shellInfo.kind,
    }),
    onProjectsChanged: () => {
      syncWatchers();
      devServers.retain(store.listProjects().map((p) => p.id));
      send('projects:changed', null);
    },
    conversationUpdated: (c) => send('conversation:updated', c),
    conversationDeleted: (id) => send('conversation:deleted', { id }),
    settingsChanged: (s, from) => {
      send('settings:changed', s, from);
      keepAwake.refresh();
    },
    notifyOthers: send,
    onLanguageChanged: () => buildAppMenu(),
    onKeybindingsChanged: () => buildAppMenu(),
  });

  buildAppMenu();

  /** 登记窗口并挂上每个窗口都要的监听 */
  function adopt(w: BrowserWindow): void {
    appWindows.add(w);
    // 最大化、焦点是各窗口自己的状态，不能广播
    const pushState = () => {
      if (!w.isDestroyed()) w.webContents.send('window:state' satisfies EventName, { maximized: w.isMaximized(), focused: w.isFocused() } satisfies HuayeEvents['window:state']);
    };
    w.on('maximize', pushState);
    w.on('unmaximize', pushState);
    w.on('focus', pushState);
    w.on('blur', pushState);
    w.webContents.on('before-input-event', (e, input) => {
      // 没有菜单栏时保留开发者工具。只用 F12：Ctrl+Shift+I 是界面里打开模型菜单的快捷键
      if (input.type !== 'keyDown') return;
      if (input.key === 'F12') {
        w.webContents.toggleDevTools();
        e.preventDefault();
      }
    });
    w.on('closed', () => appWindows.delete(w));
  }

  const openedFor = new WeakMap<BrowserWindow, string>();
  function openConversationWindow(conversationId: string, from: BrowserWindow | null): void {
    // 副窗口里切换会话会同步改地址，所以看地址就知道它现在显示的是哪个会话；
    // 刚开的窗口可能还没有地址（双击会连着请求两次），这时看它是为谁开的
    const urlOf = (w: BrowserWindow): string => w.webContents.getURL() || (openedFor.get(w) ?? '');
    const existing = liveWindows().find((w) => parseConversationHash(urlOf(w))?.conversationId === conversationId);
    if (!existing) {
      const created = createConversationWindow(conversationId, from);
      openedFor.set(created, conversationHash(conversationId));
      return adopt(created);
    }
    if (existing.isMinimized()) existing.restore();
    existing.show();
    existing.focus();
  }

  // 要在建窗口之前：窗口底色和标题栏按钮的颜色在创建时就按它取值
  applyThemeSource(store.getSettings().theme);

  const open = () => {
    const main = createMainWindow(store);
    win = main;
    adopt(main);
    main.on('closed', () => {
      if (win === main) win = null;
      // 提示条也是窗口：它还开着的话应用退不出去
      computerControl.dispose();
      // 副窗口依附于主窗口：主窗口关了就一起关，应用随后照常退出（macOS 上留在程序坞）
      for (const w of liveWindows()) w.close();
    });
  };
  open();
  syncWatchers();
  void mcp.startAll();
  updates.start();
  scheduler.start();
  prWatch.onStopped = (conversationIds) => send('pr:autofix-stopped', { conversationIds });
  prWatch.start();

  app.on('second-instance', () => {
    if (!win) return open();
    if (win.isMinimized()) win.restore();
    win.focus();
  });
  app.on('activate', () => {
    // 只数应用自己的窗口：打印 PDF 时有一个不显示的窗口，不能因为它而不重新打开主窗口
    if (!liveWindows().length) open();
  });
  app.on('before-quit', () => {
    updates.stop();
    // 先停调度再停会话，免得退出途中又启动新的
    scheduler.stop();
    loops.dispose();
    keepAwake.dispose();
    computerControl.dispose();
    computerHelper.dispose();
    prWatch.stop();
    quickAsk.stopAll();
    agent.stopAll();
    remoteChanges.dispose();
    void remote.closeAll();
    // 排在会话之后：先停掉会启动命令的一方
    void backgroundTasks.stopAll();
    terminal.killAll();
    devServers.stopAll();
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

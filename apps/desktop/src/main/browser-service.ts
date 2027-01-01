import type { BrowserWindow, Input, NativeImage, Rectangle, WebContentsView } from 'electron';
import { bindingTable, pressCombos, type KeybindingOverrides, type KeyCommand } from '@huaye/shared';
import type { BrowserState, HuayeEvents } from '../shared/api';
import {
  ConsoleBuffer,
  NEXT_PAINT_SCRIPT,
  clickScript,
  describeLoadError,
  isHttp,
  normalizeUrl,
  pageTextScript,
  typeScript,
  type ActionResult,
  type BrowserLanguage,
  type ClickTarget,
  type ConsoleEntry,
} from './browser-page';

type BrowserEvent = 'browser:state' | 'browser:notice' | 'browser:focus-address' | 'app:command';

export interface BrowserServiceDeps {
  /** 不给 id 时取主窗口 */
  getWindow(winId?: number): BrowserWindow | null;
  createView(): WebContentsView;
  emit<E extends BrowserEvent>(winId: number, event: E, payload: HuayeEvents[E]): void;
  language(): BrowserLanguage;
  isMac?: boolean;
  /** 用户改过的快捷键；不给就是默认键位 */
  keybindings?(): KeybindingOverrides | undefined;
}

export interface Screenshot {
  /** PNG，base64 */
  data: string;
  width: number;
  height: number;
}

export interface OpenResult {
  url: string;
  title: string;
  /** 打不开的原因；服务器返回 4xx / 5xx 不算打不开，看 httpStatus */
  error?: string;
  httpStatus?: number;
  /** 到时间还没加载完：页面可能已经能用，只是还有资源在下载 */
  timedOut?: boolean;
}

interface Entry {
  win: BrowserWindow;
  view: WebContentsView;
  state: BrowserState;
  httpStatus?: number;
  console: ConsoleBuffer;
  /** 面板里的位置；null 表示现在不显示 */
  rect: Rectangle | null;
  /** 最近一次显示时的尺寸，隐藏着截图时沿用，截到的才和用户看到的一样 */
  size: { width: number; height: number };
  /** 正在进行的截图数 */
  capturing: number;
}

const BLANK: BrowserState = { url: '', title: '', loading: false, canGoBack: false, canGoForward: false };
/** 面板还没打开过时的页面尺寸 */
const DEFAULT_SIZE = { width: 1280, height: 800 };
/** 放到窗口可见范围之外的横坐标，比任何显示器都宽就行 */
const OFFSCREEN_X = -20_000;
const MAX_SHOT_WIDTH = 1280;
/** 页面弹出 alert、死循环时脚本不会返回 */
const SCRIPT_TIMEOUT = 8_000;
const ERR_ABORTED = -3;

const delay = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** 到时间返回 undefined；原来的操作不会被取消，只是不再等它 */
async function within<T>(p: Promise<T>, ms: number): Promise<T | undefined> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([p, new Promise<undefined>((r) => (timer = setTimeout(() => r(undefined), ms)))]);
  } finally {
    clearTimeout(timer);
  }
}

/** 焦点在网页里时也要管用的应用命令：都是和面板直接相关的，其余留给网页 */
const VIEW_COMMANDS = new Set<KeyCommand>(['palette', 'toggle-panel', 'close-pane', 'browser']);

type ViewInput = Pick<Input, 'type' | 'key' | 'control' | 'meta' | 'shift' | 'alt'> & { code?: string };

/**
 * 焦点在网页里时，按键不会经过应用界面，应用快捷键会失灵。这里只挑和面板直接相关的几个接住，其余留给网页。
 * 浏览器自己的键（地址栏、刷新、前进后退）是固定的，排在前面；应用命令的键位取用户的设置。
 */
export function viewShortcut(input: ViewInput, isMac: boolean, keybindings?: KeybindingOverrides): string | undefined {
  if (input.type !== 'keyDown') return undefined;
  const key = input.key.toLowerCase();
  const mod = isMac ? input.meta && !input.control : input.control && !input.meta;
  if (!mod && !input.shift && !input.meta && !input.control) {
    if (key === 'f5') return 'reload';
    if (input.alt && !isMac && key === 'arrowleft') return 'back';
    if (input.alt && !isMac && key === 'arrowright') return 'forward';
  }
  if (mod && !input.alt && !input.shift) {
    if (key === 'l') return 'address';
    if (key === 'r') return 'reload';
    // Windows 上 Ctrl+[ / ] 不是前进后退的习惯键
    if (isMac && key === '[') return 'back';
    if (isMac && key === ']') return 'forward';
  }
  // 这里分不出 AltGr（Windows 上报成 Ctrl+Alt），它是在网页里打字，不能当成快捷键
  if (!isMac && input.control && input.alt) return undefined;
  const table = bindingTable(keybindings, isMac);
  for (const combo of pressCombos({ key: input.key, code: input.code, ctrl: input.control, meta: input.meta, alt: input.alt, shift: input.shift }, isMac)) {
    const command = table.get(combo);
    if (command) return VIEW_COMMANDS.has(command) ? `app:${command}` : undefined;
  }
  return undefined;
}

/**
 * 内置浏览器。网页内容是主进程贴在窗口上的原生视图，不在应用界面的 DOM 里：
 * 界面上只有一个占位元素，由它汇报位置；每个窗口一个视图，第一次打开网址时才创建。
 */
export class BrowserService {
  private readonly entries = new Map<number, Entry>();
  /** 视图创建之前就汇报过来的位置 */
  private readonly pendingRects = new Map<number, Rectangle | null>();

  constructor(private readonly d: BrowserServiceDeps) {}

  private say(zh: string, en: string): string {
    return this.d.language() === 'zh-CN' ? zh : en;
  }

  private window(winId?: number): BrowserWindow {
    const win = this.d.getWindow(winId);
    if (!win || win.isDestroyed()) throw new Error(this.say('应用窗口没有打开', 'The app window is not open'));
    return win;
  }

  private find(winId?: number): Entry | undefined {
    const win = this.d.getWindow(winId);
    return win ? this.entries.get(win.id) : undefined;
  }

  private opened(winId?: number): Entry {
    const e = this.find(winId);
    if (!e || !this.currentUrl(winId)) throw new Error(this.say('浏览器里还没有打开页面', 'No page is open in the browser yet'));
    return e;
  }

  /** 给窗口建好视图；已有时直接返回 */
  private attach(win: BrowserWindow): Entry {
    const existing = this.entries.get(win.id);
    if (existing) return existing;
    const id = win.id;
    const view = this.d.createView();
    const wc = view.webContents;
    const e: Entry = { win, view, state: { ...BLANK }, console: new ConsoleBuffer(), rect: this.pendingRects.get(id) ?? null, size: DEFAULT_SIZE, capturing: 0 };
    this.pendingRects.delete(id);
    this.entries.set(id, e);
    // 先放到看不见的地方并给足尺寸：面板没打开时页面也按正常宽度排版
    view.setBounds({ x: OFFSCREEN_X, y: 0, ...e.size });
    win.contentView.addChildView(view);
    this.place(e);

    const update = (patch: Partial<BrowserState> = {}) => {
      if (wc.isDestroyed()) return;
      e.state = { ...e.state, canGoBack: wc.navigationHistory.canGoBack(), canGoForward: wc.navigationHistory.canGoForward(), ...patch };
      this.d.emit(id, 'browser:state', e.state);
    };
    const guard = (ev: { preventDefault(): void }, url: string) => {
      // 网页不能把视图带到 file:、自定义协议上，也不能借此唤起系统里的其他程序
      if (!isHttp(url)) ev.preventDefault();
    };

    wc.on('did-start-loading', () => update({ loading: true }));
    wc.on('did-stop-loading', () => update({ loading: false }));
    wc.on('did-start-navigation', (d) => {
      if (d.isMainFrame && !d.isSameDocument) update({ error: undefined });
    });
    wc.on('did-navigate', (_ev, url, status) => {
      e.httpStatus = status > 0 ? status : undefined;
      // 上一个页面的报错留着会误导人
      e.console.clear();
      update({ url, title: wc.getTitle() });
    });
    wc.on('did-navigate-in-page', (_ev, url, isMainFrame) => {
      if (isMainFrame) update({ url });
    });
    wc.on('page-title-updated', (_ev, title) => update({ title }));
    wc.on('did-fail-load', (_ev, code, description, url, isMainFrame) => {
      if (!isMainFrame || code === ERR_ABORTED) return;
      update({ url, title: '', loading: false, error: describeLoadError(description, this.d.language()) });
    });
    wc.on('render-process-gone', () => update({ loading: false, error: this.say('页面崩溃了', 'The page crashed') }));
    wc.on('console-message', (ev) => {
      const file = ev.sourceId.split(/[?#]/)[0];
      e.console.push({ level: ev.level, message: ev.message, ...(file ? { source: `${file}:${ev.lineNumber}` } : {}) });
    });
    wc.on('will-navigate', (ev) => guard(ev, ev.url));
    wc.on('will-redirect', (ev) => {
      if (ev.isMainFrame) guard(ev, ev.url);
    });
    // 页面用 beforeunload 拦着不让走时直接离开：原生的确认框会卡住 AI 的操作
    wc.on('will-prevent-unload', (ev) => ev.preventDefault());
    // 只有一个视图，新标签页就在当前视图里打开
    wc.setWindowOpenHandler(({ url }) => {
      if (isHttp(url)) this.load(e, url);
      return { action: 'deny' };
    });
    wc.on('before-input-event', (ev, input) => {
      const cmd = viewShortcut(input, this.d.isMac ?? false, this.d.keybindings?.());
      if (!cmd) return;
      ev.preventDefault();
      if (cmd === 'reload') this.reload(id);
      else if (cmd === 'back') this.back(id);
      else if (cmd === 'forward') this.forward(id);
      else {
        // 接下来要在应用界面里打字
        win.webContents.focus();
        if (cmd === 'address') this.d.emit(id, 'browser:focus-address', null);
        else this.d.emit(id, 'app:command', { command: cmd.slice('app:'.length) });
      }
    });

    win.once('closed', () => {
      this.entries.delete(id);
      this.pendingRects.delete(id);
      // 视图的页面不会随窗口一起销毁，留着就是一个看不见的后台网页
      if (!wc.isDestroyed()) wc.close();
    });
    return e;
  }

  /** 按当前状态摆放视图：显示在面板里、挪到窗口外供截图、或隐藏 */
  private place(e: Entry): void {
    if (e.win.isDestroyed()) return;
    if (e.rect) {
      e.view.setBounds(e.rect);
      e.view.setVisible(true);
    } else if (e.capturing > 0) {
      e.view.setBounds({ x: OFFSCREEN_X, y: 0, ...e.size });
      e.view.setVisible(true);
    } else {
      // 焦点留在看不见的网页里，用户接下来的按键就没有去处
      if (e.view.webContents.isFocused()) e.win.webContents.focus();
      e.view.setVisible(false);
    }
  }

  /** rect 是界面汇报的 CSS 像素；界面缩放过时和窗口坐标不是一个单位 */
  setBounds(winId: number, rect: Rectangle | null): void {
    const win = this.d.getWindow(winId);
    if (!win) return;
    const zoom = win.webContents.getZoomFactor();
    const r =
      rect && rect.width >= 1 && rect.height >= 1
        ? { x: Math.round(rect.x * zoom), y: Math.round(rect.y * zoom), width: Math.round(rect.width * zoom), height: Math.round(rect.height * zoom) }
        : null;
    const e = this.entries.get(winId);
    if (!e) {
      this.pendingRects.set(winId, r);
      return;
    }
    e.rect = r;
    if (r) e.size = { width: r.width, height: r.height };
    this.place(e);
  }

  state(winId?: number): BrowserState {
    return this.find(winId)?.state ?? { ...BLANK };
  }

  /** 实际显示着的页面（不是正在前往的）；没有时为空串。权限按它的主机判断 */
  currentUrl(winId?: number): string {
    const url = this.find(winId)?.view.webContents.getURL() ?? '';
    return isHttp(url) ? url : '';
  }

  private load(e: Entry, url: string): Promise<void> {
    // 先更新地址：连接慢的时候用户也能看到自己要去哪
    e.state = { ...e.state, url, loading: true, error: undefined };
    this.d.emit(e.win.id, 'browser:state', e.state);
    // 失败原因由 did-fail-load 写进状态
    return e.view.webContents.loadURL(url).catch(() => undefined);
  }

  private target(input: string): string {
    const url = normalizeUrl(input);
    if (!url) throw new Error(this.say('只能打开 http 或 https 网址', 'Only http and https addresses can be opened'));
    return url;
  }

  navigate(input: string, winId?: number): void {
    const url = this.target(input);
    void this.load(this.attach(this.window(winId)), url);
  }

  /** 打开网址并等它加载完 */
  async open(input: string, opts: { timeoutMs?: number; signal?: AbortSignal; winId?: number } = {}): Promise<OpenResult> {
    const url = this.target(input);
    const e = this.attach(this.window(opts.winId));
    e.httpStatus = undefined;
    const stop = () => this.stop(e.win.id);
    opts.signal?.addEventListener('abort', stop, { once: true });
    try {
      const done = await within(this.load(e, url).then(() => true), opts.timeoutMs ?? 15_000);
      const { error, title } = e.state;
      return {
        url: error ? e.state.url : this.currentUrl(e.win.id) || url,
        title,
        ...(error ? { error } : {}),
        ...(e.httpStatus ? { httpStatus: e.httpStatus } : {}),
        ...(done ? {} : { timedOut: true }),
      };
    } finally {
      opts.signal?.removeEventListener('abort', stop);
    }
  }

  back(winId?: number): void {
    this.find(winId)?.view.webContents.navigationHistory.goBack();
  }

  forward(winId?: number): void {
    this.find(winId)?.view.webContents.navigationHistory.goForward();
  }

  reload(winId?: number): void {
    const e = this.find(winId);
    if (!e) return;
    // 加载失败后没有可以刷新的页面，要重新打开那个地址
    if (e.state.error && isHttp(e.state.url)) void this.load(e, e.state.url);
    else e.view.webContents.reload();
  }

  stop(winId?: number): void {
    this.find(winId)?.view.webContents.stop();
  }

  downloadBlocked(webContentsId: number, name: string): void {
    for (const [id, e] of this.entries) {
      if (e.view.webContents.id === webContentsId) this.d.emit(id, 'browser:notice', { kind: 'download-blocked', name });
    }
  }

  private async run<T>(e: Entry, script: string): Promise<T> {
    // 第二个参数算作用户操作：否则页面里要求「用户点过」的功能（如自动播放、弹出页）不工作
    const r = await within(e.view.webContents.executeJavaScript(script, true) as Promise<T>, SCRIPT_TIMEOUT);
    if (r === undefined) {
      throw new Error(this.say('页面没有响应，可能还在加载，或弹出了对话框', 'The page is not responding. It may still be loading, or showing a dialog'));
    }
    return r;
  }

  /**
   * 截当前页面。面板关着、被菜单遮住时视图是隐藏的，隐藏的视图不出画面，
   * 所以临时把它显示在窗口范围之外再截：用户看不到闪动，代价是页面会短暂地认为自己可见。
   */
  async screenshot(winId?: number): Promise<Screenshot> {
    const e = this.opened(winId);
    e.capturing++;
    try {
      this.place(e);
      await within(e.view.webContents.executeJavaScript(NEXT_PAINT_SCRIPT).catch(() => undefined), 1_000);
      let image: NativeImage | undefined;
      for (let i = 0; i < 3 && (!image || image.isEmpty()); i++) {
        if (i > 0) await delay(300);
        image = await within(e.view.webContents.capturePage(), 5_000);
      }
      if (!image || image.isEmpty()) {
        throw new Error(this.say('没有截到画面，应用窗口可能最小化了', 'Nothing was captured. The app window may be minimized'));
      }
      if (image.getSize().width > MAX_SHOT_WIDTH) image = image.resize({ width: MAX_SHOT_WIDTH, quality: 'good' });
      return { data: image.toPNG().toString('base64'), ...image.getSize() };
    } finally {
      e.capturing--;
      this.place(e);
    }
  }

  async pageText(maxChars: number, winId?: number): Promise<{ text: string; total: number }> {
    return this.run(this.opened(winId), pageTextScript(maxChars));
  }

  consoleMessages(winId?: number): ConsoleEntry[] {
    return this.opened(winId).console.list();
  }

  async click(target: ClickTarget, winId?: number): Promise<ActionResult> {
    return this.act(this.opened(winId), clickScript(target));
  }

  async type(selector: string, text: string, submit = false, winId?: number): Promise<ActionResult> {
    return this.act(this.opened(winId), typeScript(selector, text, submit));
  }

  /** 执行页面操作，并等它引起的跳转或更新稳定下来 */
  private async act(e: Entry, script: string): Promise<ActionResult> {
    const r = await this.run<ActionResult>(e, script);
    if (r.ok) {
      await delay(300);
      for (let i = 0; i < 100 && !e.view.webContents.isDestroyed() && e.view.webContents.isLoading(); i++) await delay(100);
    }
    return r;
  }
}

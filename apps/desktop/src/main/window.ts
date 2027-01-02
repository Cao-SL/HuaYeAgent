import { app, BrowserWindow, nativeTheme, screen, shell, type Session, systemPreferences } from 'electron';
import { join } from 'node:path';
import { release } from 'node:os';
import type { Store } from '@huaye/storage';
import { conversationHash } from '../shared/window-hash';
import { allowAppPermission, type AppPage } from './app-permissions';
import { childBounds } from './window-bounds';

interface Bounds {
  x?: number;
  y?: number;
  width: number;
  height: number;
  maximized?: boolean;
}

const TITLEBAR_HEIGHT = 44;

function overlayColors(dark: boolean) {
  // Windows 上背景透明以透出 Mica。Linux 不支持透明的 overlay，会画成一块系统默认的浅灰底（暗色下白色的按钮几乎看不见），
  // 所以用应用的底色（与 theme.css 的 --bg-app 一致）；按钮颜色跟随主题
  const color = process.platform === 'win32' ? '#00000000' : dark ? '#141416' : '#F7F7F8';
  return { color, symbolColor: dark ? '#ECECEF' : '#1A1A1E', height: TITLEBAR_HEIGHT };
}

function visibleOnSomeDisplay(b: Bounds): boolean {
  if (b.x === undefined || b.y === undefined) return false;
  return screen.getAllDisplays().some((d) => {
    const a = d.workArea;
    return b.x! < a.x + a.width - 100 && b.x! + b.width > a.x + 100 && b.y! >= a.y - 20 && b.y! < a.y + a.height - 100;
  });
}

interface WindowOptions {
  bounds: Omit<Bounds, 'maximized'>;
  minWidth: number;
  minHeight: number;
  /** 地址里的 hash，副窗口靠它知道要显示哪个会话 */
  hash?: string;
}

/**
 * 没有 GPU 合成（软件渲染：虚拟机、远程桌面、显卡驱动被禁用）时，backdrop-filter 基本不生效，
 * 半透明的菜单和提示条底下的字会清晰地透出来。这时让页面把浮层底色改成接近不透明。
 */
function backdropBlurWorks(): boolean {
  return !/^(disabled|unavailable)/.test(String(app.getGPUFeatureStatus().gpu_compositing));
}

function appPage(): AppPage {
  const devUrl = app.isPackaged ? undefined : process.env.ELECTRON_RENDERER_URL || undefined;
  return { devUrl, file: join(__dirname, '../renderer/index.html') };
}

function guardPermissions(session: Session, page: AppPage): void {
  // 两个都要设：读取权限状态、列出设备只走检查，真正开始录音才走请求
  session.setPermissionRequestHandler((_wc, permission, done, details) => {
    const allowed = allowAppPermission(permission, details, page);
    // macOS 上应用本身还要过系统的麦克风授权。从没问过时 Electron 不会替我们问，录到的会是静音；先问一次，被拒绝就让录音直接报错
    if (allowed && permission === 'media' && process.platform === 'darwin') {
      systemPreferences.askForMediaAccess('microphone').then(done, () => done(false));
      return;
    }
    done(allowed);
  });
  session.setPermissionCheckHandler((_wc, permission, _origin, details) => allowAppPermission(permission, details, page));
}

/** 主窗口和副窗口共用：外观、安全设置必须完全一致 */
function createWindow({ bounds, minWidth, minHeight, hash }: WindowOptions): BrowserWindow {
  const isWin = process.platform === 'win32';
  const isMac = process.platform === 'darwin';
  const dark = nativeTheme.shouldUseDarkColors;
  // Mica 需要 Windows 11 22H2（build 22621）及以上；更早的系统上透明窗口会露出黑底，退回不透明背景
  const winBuild = isWin ? Number(release().split('.')[2] ?? 0) : 0;
  const material = isMac || (isWin && winBuild >= 22621);

  const win = new BrowserWindow({
    ...bounds,
    minWidth,
    minHeight,
    show: false,
    title: 'HuaYe Agent',
    // Mica / vibrancy 需要透明窗口底色，侧栏才能透出系统材质
    backgroundColor: material ? '#00000000' : dark ? '#141416' : '#F7F7F8',
    titleBarStyle: isMac ? 'hiddenInset' : 'hidden',
    ...(isWin ? { titleBarOverlay: overlayColors(dark), ...(material ? { backgroundMaterial: 'mica' as const } : {}) } : {}),
    ...(isMac ? { vibrancy: 'sidebar' as const, trafficLightPosition: { x: 16, y: 20 } } : {}),
    ...(!isWin && !isMac ? { titleBarOverlay: overlayColors(dark) } : {}),
    icon: app.isPackaged ? join(process.resourcesPath, 'icon.png') : join(__dirname, '../../resources/icon.png'),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: false,
      additionalArguments: [...(material ? ['--huaye-material'] : []), ...(backdropBlurWorks() ? [] : ['--huaye-no-blur'])],
    },
  });

  win.once('ready-to-show', () => win.show());

  // 外部链接一律交给系统浏览器
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    const devUrl = process.env.ELECTRON_RENDERER_URL;
    if (devUrl && url.startsWith(devUrl)) return;
    if (url.startsWith('file://')) return;
    e.preventDefault();
    if (/^https?:\/\//.test(url)) void shell.openExternal(url);
  });

  const page = appPage();
  guardPermissions(win.webContents.session, page);
  if (page.devUrl) void win.loadURL(page.devUrl + (hash ?? ''));
  // loadFile 自己会补上 #
  else void win.loadFile(page.file, hash ? { hash: hash.slice(1) } : undefined);

  return win;
}

export function createMainWindow(store: Store): BrowserWindow {
  const saved = store.getKv<Bounds>('window.bounds', { width: 1320, height: 860 });
  const { maximized: startMaximized, ...rest } = saved;
  const bounds = visibleOnSomeDisplay(saved) ? rest : { width: saved.width, height: saved.height };
  const win = createWindow({ bounds, minWidth: 960, minHeight: 600 });
  if (startMaximized) win.maximize();

  const persist = () => {
    if (win.isDestroyed()) return;
    const maximized = win.isMaximized();
    const b = maximized ? store.getKv<Bounds>('window.bounds', bounds) : win.getBounds();
    store.setKv('window.bounds', { ...b, maximized });
  };
  win.on('resize', persist);
  win.on('move', persist);
  win.on('close', persist);
  return win;
}

/** 单独显示一个会话的副窗口。尺寸和位置不记住：它相对来源窗口摆放，每次都一样才好找 */
export function createConversationWindow(conversationId: string, from: BrowserWindow | null): BrowserWindow {
  const { workArea } = from ? screen.getDisplayMatching(from.getBounds()) : screen.getPrimaryDisplay();
  const bounds = childBounds(from?.getBounds() ?? workArea, workArea, { width: 900, height: 700 });
  // 侧栏默认折叠，可以比主窗口窄；640 能放下展开的侧栏和对话区
  return createWindow({ bounds, minWidth: 640, minHeight: 480, hash: conversationHash(conversationId) });
}

/**
 * 让系统材质（Mica / vibrancy）跟应用的主题走。不设的话材质一直跟系统：
 * 系统亮色、应用选暗色时，半透明的侧栏会透出亮底，变成一片灰，分组标题几乎看不清。
 * 选「跟随系统」时交还给系统，页面里的 prefers-color-scheme 也随之恢复。
 */
export function applyThemeSource(theme: 'system' | 'light' | 'dark'): void {
  nativeTheme.themeSource = theme;
}

export function setTitleBarTheme(win: BrowserWindow, theme: 'light' | 'dark'): void {
  if (process.platform === 'darwin') return;
  try {
    win.setTitleBarOverlay(overlayColors(theme === 'dark'));
  } catch {
    // 某些平台不支持 overlay，忽略
  }
}

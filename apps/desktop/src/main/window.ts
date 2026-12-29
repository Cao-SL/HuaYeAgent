import { app, BrowserWindow, nativeTheme, screen, shell } from 'electron';
import { join } from 'node:path';
import { release } from 'node:os';
import type { Store } from '@huaye/storage';
import { conversationHash } from '../shared/window-hash';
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
  // 背景透明以透出 Mica；按钮颜色跟随主题
  return { color: '#00000000', symbolColor: dark ? '#ECECEF' : '#1A1A1E', height: TITLEBAR_HEIGHT };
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
    ...(isMac ? { vibrancy: 'sidebar' as const, trafficLightPosition: { x: 16, y: 15 } } : {}),
    ...(!isWin && !isMac ? { titleBarOverlay: overlayColors(dark) } : {}),
    icon: app.isPackaged ? join(process.resourcesPath, 'icon.png') : join(__dirname, '../../resources/icon.png'),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: false,
      additionalArguments: material ? ['--huaye-material'] : [],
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

  const devUrl = process.env.ELECTRON_RENDERER_URL;
  if (!app.isPackaged && devUrl) void win.loadURL(devUrl + (hash ?? ''));
  // loadFile 自己会补上 #
  else void win.loadFile(join(__dirname, '../renderer/index.html'), hash ? { hash: hash.slice(1) } : undefined);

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

export function setTitleBarTheme(win: BrowserWindow, theme: 'light' | 'dark'): void {
  if (process.platform === 'darwin') return;
  try {
    win.setTitleBarOverlay(overlayColors(theme === 'dark'));
  } catch {
    // 某些平台不支持 overlay，忽略
  }
}

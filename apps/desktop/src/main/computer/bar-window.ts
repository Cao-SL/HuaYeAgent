import { app, BrowserWindow, ipcMain, screen } from 'electron';
import { join } from 'node:path';
import { CONTROL_BAR_STATE, CONTROL_BAR_STOP, type ControlBarState } from '../../shared/control-bar';

const SIZE = { width: 520, height: 56 };
const MARGIN = 8;

/**
 * 「AI 正在操作」提示条（ADR 0005 §4）。单独一个小窗口，因为操作时在前台的是别的程序，应用自己的窗口多半看不见。
 * 不拿焦点：点它的「停止」不会把目标窗口从前台换下来，也不会打断用户正在做的事。
 */
export class ControlBarWindow {
  private win: BrowserWindow | null = null;
  private state: ControlBarState | null = null;
  private edge: 'top' | 'bottom' = 'top';
  private displayId: number | null = null;

  constructor(private readonly onStop: () => void) {
    ipcMain.on(CONTROL_BAR_STOP, (e) => {
      if (this.win && !this.win.isDestroyed() && e.sender === this.win.webContents) this.onStop();
    });
  }

  show(state: ControlBarState): void {
    this.state = state;
    if (this.win && !this.win.isDestroyed()) return this.push();
    this.edge = 'top';
    this.displayId = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).id;
    const win = new BrowserWindow({
      ...this.bounds(),
      show: false,
      frame: false,
      transparent: true,
      hasShadow: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      focusable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      title: 'HuaYe Agent',
      webPreferences: { preload: join(__dirname, '../preload/control-bar.js'), contextIsolation: true, sandbox: true, nodeIntegration: false },
    });
    this.win = win;
    win.setAlwaysOnTop(true, 'screen-saver');
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (e) => e.preventDefault());
    win.webContents.once('did-finish-load', () => {
      if (win.isDestroyed()) return;
      this.push();
      win.showInactive();
    });
    const devUrl = app.isPackaged ? undefined : process.env.ELECTRON_RENDERER_URL;
    void (devUrl ? win.loadURL(`${devUrl}/control-bar.html`) : win.loadFile(join(__dirname, '../renderer/control-bar.html'))).catch(() => undefined);
  }

  hide(): void {
    const win = this.win;
    this.win = null;
    this.state = null;
    if (win && !win.isDestroyed()) win.destroy();
  }

  /** 挡住了要点的地方：换到屏幕的另一头 */
  moveAside(): boolean {
    if (!this.win || this.win.isDestroyed()) return false;
    this.edge = this.edge === 'top' ? 'bottom' : 'top';
    this.win.setBounds(this.bounds());
    return true;
  }

  private push(): void {
    if (this.state) this.win?.webContents.send(CONTROL_BAR_STATE, this.state);
  }

  private bounds(): Electron.Rectangle {
    const { workArea: a } = screen.getAllDisplays().find((d) => d.id === this.displayId) ?? screen.getPrimaryDisplay();
    return {
      ...SIZE,
      x: Math.round(a.x + (a.width - SIZE.width) / 2),
      y: this.edge === 'top' ? a.y + MARGIN : a.y + a.height - SIZE.height - MARGIN,
    };
  }
}

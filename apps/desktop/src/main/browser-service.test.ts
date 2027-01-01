import { EventEmitter } from 'node:events';
import type { BrowserWindow, WebContentsView } from 'electron';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BrowserService, viewShortcut } from './browser-service';

class FakeContents extends EventEmitter {
  id = 77;
  url = '';
  script: (code: string) => Promise<unknown> = async () => true;
  open: ((d: { url: string }) => { action: string }) | undefined;
  /** 决定下一次 loadURL 的结果 */
  loadResult: (url: string) => void = (url) => this.navigated(url);
  navigationHistory = { canGoBack: () => false, canGoForward: () => false, goBack: vi.fn(), goForward: vi.fn() };
  reload = vi.fn();
  stop = vi.fn();
  close = vi.fn();
  image = { isEmpty: () => false, getSize: () => ({ width: 800, height: 600 }), resize: vi.fn(), toPNG: () => Buffer.from('png') };
  capturePage = vi.fn(async () => this.image);
  loadURL = vi.fn(async (url: string) => this.loadResult(url));
  navigated(url: string, status = 200): void {
    this.url = url;
    this.emit('did-navigate', {}, url, status, '');
  }
  getURL = () => this.url;
  getTitle = () => '标题';
  isDestroyed = () => false;
  isLoading = () => false;
  isFocused = () => false;
  executeJavaScript = (code: string) => this.script(code);
  setWindowOpenHandler(fn: (d: { url: string }) => { action: string }): void {
    this.open = fn;
  }
}

function setup(zoom = 1) {
  const wc = new FakeContents();
  const view = { webContents: wc, setBounds: vi.fn(), setVisible: vi.fn() };
  const win = Object.assign(new EventEmitter(), {
    id: 1,
    isDestroyed: () => false,
    contentView: { addChildView: vi.fn() },
    webContents: { getZoomFactor: () => zoom, focus: vi.fn() },
  });
  const createView = vi.fn(() => view as unknown as WebContentsView);
  const emit = vi.fn();
  const s = new BrowserService({ getWindow: (id) => (id === undefined || id === 1 ? (win as unknown as BrowserWindow) : null), createView, emit, language: () => 'zh-CN' });
  return { s, wc, view, win, createView, emit };
}

describe('BrowserService', () => {
  let t: ReturnType<typeof setup>;
  beforeEach(() => {
    t = setup();
  });

  it('第一次打开网址才创建视图，之前汇报的位置会用上', async () => {
    t.s.setBounds(1, { x: 10, y: 20, width: 300, height: 400 });
    expect(t.createView).not.toHaveBeenCalled();
    expect(t.s.state(1)).toMatchObject({ url: '', loading: false });
    await t.s.open('localhost:3000');
    await t.s.open('localhost:3000/b');
    expect(t.createView).toHaveBeenCalledTimes(1);
    expect(t.view.setBounds).toHaveBeenLastCalledWith({ x: 10, y: 20, width: 300, height: 400 });
    expect(t.view.setVisible).toHaveBeenLastCalledWith(true);
  });

  it('界面缩放时换算成窗口坐标；面板不可见时隐藏', async () => {
    t = setup(1.5);
    await t.s.open('localhost:3000');
    t.s.setBounds(1, { x: 10, y: 20, width: 100, height: 100 });
    expect(t.view.setBounds).toHaveBeenLastCalledWith({ x: 15, y: 30, width: 150, height: 150 });
    t.s.setBounds(1, null);
    expect(t.view.setVisible).toHaveBeenLastCalledWith(false);
    t.s.setBounds(1, { x: 0, y: 0, width: 100, height: 0 });
    expect(t.view.setVisible).toHaveBeenLastCalledWith(false);
  });

  it('打不开时带上原因；中止不算失败；刷新会重新打开原地址', async () => {
    t.wc.loadResult = (url) => {
      t.wc.emit('did-fail-load', {}, -102, 'ERR_CONNECTION_REFUSED', url, true);
      throw new Error('ERR_CONNECTION_REFUSED');
    };
    expect(await t.s.open('localhost:3000')).toMatchObject({ url: 'http://localhost:3000/', error: expect.stringContaining('服务可能没有启动') });
    expect(t.s.state(1).error).toBeTruthy();
    t.wc.loadResult = (url) => t.wc.navigated(url, 404);
    t.s.reload(1);
    expect(t.wc.reload).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(t.wc.loadURL).toHaveBeenCalledTimes(2));
    expect(t.s.state(1).error).toBeUndefined();
    t.wc.emit('did-fail-load', {}, -3, 'ERR_ABORTED', 'http://x/', true);
    t.wc.emit('did-fail-load', {}, -102, 'ERR_CONNECTION_REFUSED', 'http://frame/', false);
    expect(t.s.state(1).error).toBeUndefined();
    expect(await t.s.open('localhost:3000')).toMatchObject({ httpStatus: 404 });
  });

  it('到时间没加载完也返回', async () => {
    t.wc.loadURL = vi.fn(() => new Promise<void>(() => undefined));
    expect(await t.s.open('localhost:3000', { timeoutMs: 10 })).toMatchObject({ timedOut: true });
  });

  it('只允许 http/https：导航、跳转、新窗口', async () => {
    expect(() => t.s.navigate('file:///c:/x')).toThrow();
    await t.s.open('localhost:3000');
    const ev = (url: string) => ({ url, isMainFrame: true, preventDefault: vi.fn() });
    const bad = ev('ms-settings:privacy');
    const good = ev('https://example.com/');
    t.wc.emit('will-navigate', bad);
    t.wc.emit('will-navigate', good);
    expect(bad.preventDefault).toHaveBeenCalled();
    expect(good.preventDefault).not.toHaveBeenCalled();
    expect(t.wc.open!({ url: 'https://example.com/new' })).toEqual({ action: 'deny' });
    expect(t.wc.loadURL).toHaveBeenLastCalledWith('https://example.com/new');
    t.wc.loadURL.mockClear();
    t.wc.open!({ url: 'file:///c:/x' });
    expect(t.wc.loadURL).not.toHaveBeenCalled();
  });

  it('隐藏时截图：临时放到窗口外，截完恢复隐藏；太宽时缩小', async () => {
    await expect(t.s.screenshot()).rejects.toThrow('还没有打开页面');
    await t.s.open('localhost:3000');
    t.view.setVisible.mockClear();
    expect(await t.s.screenshot()).toEqual({ data: Buffer.from('png').toString('base64'), width: 800, height: 600 });
    expect(t.view.setVisible.mock.calls.map((c) => c[0])).toEqual([true, false]);
    expect((t.view.setBounds.mock.lastCall as [{ x: number }])[0].x).toBeLessThan(-10_000);
    const small = { ...t.wc.image, getSize: () => ({ width: 1280, height: 720 }) };
    t.wc.image = { ...t.wc.image, getSize: () => ({ width: 2560, height: 1440 }), resize: vi.fn(() => small) };
    expect(await t.s.screenshot()).toMatchObject({ width: 1280, height: 720 });
  });

  it('控制台消息换页后清空', async () => {
    await t.s.open('localhost:3000');
    t.wc.emit('console-message', { level: 'error', message: 'boom', lineNumber: 3, sourceId: 'http://localhost:3000/a.js?t=1' });
    expect(t.s.consoleMessages()).toEqual([{ level: 'error', message: 'boom', source: 'http://localhost:3000/a.js:3' }]);
    t.wc.navigated('http://localhost:3000/b');
    expect(t.s.consoleMessages()).toEqual([]);
  });

  it('下载被取消时通知所在窗口；窗口关闭后销毁网页', async () => {
    await t.s.open('localhost:3000');
    t.s.downloadBlocked(77, 'a.zip');
    expect(t.emit).toHaveBeenLastCalledWith(1, 'browser:notice', { kind: 'download-blocked', name: 'a.zip' });
    t.win.emit('closed');
    expect(t.wc.close).toHaveBeenCalled();
    expect(t.s.state(1).url).toBe('');
  });
});

it('viewShortcut 只接住和面板有关的键', () => {
  const key = (k: string, m: Partial<Record<'control' | 'meta' | 'shift' | 'alt', boolean>> = {}) => ({ type: 'keyDown' as const, key: k, control: false, meta: false, shift: false, alt: false, ...m });
  expect(viewShortcut(key('l', { control: true }), false)).toBe('address');
  expect(viewShortcut(key('B', { control: true, shift: true }), false)).toBe('app:browser');
  expect(viewShortcut(key('ArrowLeft', { alt: true }), false)).toBe('back');
  expect(viewShortcut(key('F5'), false)).toBe('reload');
  expect(viewShortcut(key('[', { meta: true }), true)).toBe('back');
  for (const k of [key('l'), key('c', { control: true }), key('[', { control: true }), key('l', { control: true, alt: true })]) expect(viewShortcut(k, false)).toBeUndefined();
  expect(viewShortcut(key('k', { control: true }), false)).toBe('app:palette');
  expect(viewShortcut(key('j', { control: true }), false)).toBe('app:toggle-panel');
  expect(viewShortcut(key('\\', { control: true }), false)).toBe('app:close-pane');
  expect(viewShortcut(key('k', { meta: true }), true)).toBe('app:palette');
  // 别的应用命令留给网页：Ctrl+N 在网页里不该新建会话
  expect(viewShortcut(key('n', { control: true }), false)).toBeUndefined();
});

it('viewShortcut 跟着用户改的键位走：新的生效，旧的留给网页；浏览器自己的键不让', () => {
  const key = (k: string, m: Partial<Record<'control' | 'meta' | 'shift' | 'alt', boolean>> = {}, code?: string) => ({ type: 'keyDown' as const, key: k, code, control: false, meta: false, shift: false, alt: false, ...m });
  const mine = { palette: 'Mod+Shift+P', 'toggle-panel': '', browser: 'Mod+Shift+.', 'close-pane': 'Mod+L', new: 'Mod+J' };
  expect(viewShortcut(key('P', { control: true, shift: true }), false, mine)).toBe('app:palette');
  expect(viewShortcut(key('k', { control: true }), false, mine)).toBeUndefined();
  // 关掉的命令没有键；它原来的 Ctrl+J 现在是「新会话」的，那个命令不在网页里接
  expect(viewShortcut(key('j', { control: true }), false, mine)).toBeUndefined();
  // 带 Shift 的符号字符已经变了，靠物理键位认
  expect(viewShortcut(key('>', { control: true, shift: true }, 'Period'), false, mine)).toBe('app:browser');
  expect(viewShortcut(key('B', { control: true, shift: true }), false, mine)).toBeUndefined();
  // Ctrl+L 在网页里永远是地址栏
  expect(viewShortcut(key('l', { control: true }), false, mine)).toBe('address');
  // Windows 上 Ctrl+Alt 可能是 AltGr 在打字
  expect(viewShortcut(key('p', { control: true, alt: true }), false, { palette: 'Mod+Alt+P' })).toBeUndefined();
  expect(viewShortcut(key('π', { meta: true, alt: true }, 'KeyP'), true, { palette: 'Mod+Alt+P' })).toBe('app:palette');
});

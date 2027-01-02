import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS, KEY_COMMANDS, type AppSettings } from '@huaye/shared';

const update = vi.fn();
const toastUndo = vi.fn((_message: unknown, _undo: () => void) => 7);
const toast = Object.assign(vi.fn(), { error: vi.fn(), dismiss: vi.fn() });
vi.mock('../../lib/api', () => ({ api: { settings: { update } }, onEvent: () => () => undefined, isMac: false, modKey: 'Ctrl' }));
vi.mock('@huaye/ui', async (original) => ({ ...(await original<object>()), toast, toastUndo }));

const { useApp } = await import('../../stores/app');
const { translate } = await import('../../i18n/core');
const { commandLabel, problemText, recordKey, resetAllBindings, saveBinding } = await import('./edit-bindings');

type Key = Parameters<typeof recordKey>[0];
const key = (k: string, code: string, mods: Partial<Key> = {}): Key => ({ key: k, code, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...mods });
const ctrl = { ctrlKey: true };
const sidebar = { command: 'toggle-sidebar', current: 'Mod+B' } as const;
const record = (e: Key, opts: { onAction?: boolean; mac?: boolean } = {}, overrides?: Record<string, string>) => recordKey(e, sidebar, overrides, { mac: false, ...opts });

describe('录制时按下一个键', () => {
  it('能用的组合：保存', () => {
    expect(record(key('g', 'KeyG', ctrl))).toEqual({ type: 'save', combo: 'Mod+G' });
    expect(record(key('F8', 'F8'))).toEqual({ type: 'save', combo: 'F8' });
    expect(record(key('!', 'Digit1', { ...ctrl, shiftKey: true }))).toEqual({ type: 'save', combo: 'Mod+Shift+1' });
    expect(record(key('g', 'KeyG', { metaKey: true }), { mac: true })).toEqual({ type: 'save', combo: 'Mod+G' });
  });

  it('只按了修饰键、按住不放的连发、AltGr 打字：继续等', () => {
    expect(record(key('Control', 'ControlLeft', ctrl))).toEqual({ type: 'wait' });
    expect(record(key('Shift', 'ShiftLeft', { shiftKey: true }))).toEqual({ type: 'wait' });
    expect(record(key('g', 'KeyG', { ...ctrl, repeat: true }))).toEqual({ type: 'wait' });
    expect(record(key('@', 'KeyQ', { ...ctrl, altKey: true, getModifierState: (m) => m === 'AltGraph' }))).toEqual({ type: 'wait' });
  });

  it('不能用的：给出原因和按下的组合', () => {
    expect(record(key('g', 'KeyG'))).toEqual({ type: 'reject', problem: { reason: 'needs-modifier', combo: 'G' } });
    expect(record(key('c', 'KeyC', ctrl))).toEqual({ type: 'reject', problem: { reason: 'reserved', combo: 'Mod+C' } });
    expect(record(key('k', 'KeyK', ctrl))).toEqual({ type: 'reject', problem: { reason: 'conflict', with: 'palette', combo: 'Mod+K' } });
  });

  it('冲突按用户现在的设置算：别的命令让出来的组合可以用', () => {
    expect(record(key('k', 'KeyK', ctrl), {}, { palette: '' })).toEqual({ type: 'save', combo: 'Mod+K' });
    expect(record(key('g', 'KeyG', ctrl), {}, { palette: 'Mod+G' })).toMatchObject({ type: 'reject', problem: { with: 'palette' } });
  });

  it('非拉丁字母的键盘布局：按物理键位认，才查得出冲突和保留组合', () => {
    expect(record(key('с', 'KeyC', ctrl))).toMatchObject({ type: 'reject', problem: { reason: 'reserved', combo: 'Mod+C' } });
    expect(record(key('л', 'KeyK', ctrl))).toMatchObject({ type: 'reject', problem: { reason: 'conflict', with: 'palette' } });
  });

  it('Esc 取消；按的就是现在的组合也等于没改', () => {
    expect(record(key('Escape', 'Escape'))).toEqual({ type: 'cancel' });
    expect(record(key('b', 'KeyB', ctrl))).toEqual({ type: 'cancel' });
    // Windows 上默认写作 Control+Tab，按下来是 Mod+Tab，是同一个键；存下来就会丢掉另一个默认组合
    expect(recordKey(key('Tab', 'Tab', ctrl), { command: 'next-session', current: 'Control+Tab' }, undefined, { mac: false })).toEqual({ type: 'cancel' });
  });

  it('键盘够得到「清除」「恢复默认」：Tab 放行，焦点在按钮上时回车和空格放行', () => {
    expect(record(key('Tab', 'Tab'))).toEqual({ type: 'pass' });
    expect(record(key('Tab', 'Tab', { shiftKey: true }))).toEqual({ type: 'pass' });
    expect(record(key('Enter', 'Enter'), { onAction: true })).toEqual({ type: 'pass' });
    expect(record(key(' ', 'Space'), { onAction: true })).toEqual({ type: 'pass' });
    expect(record(key('Enter', 'Enter'))).toMatchObject({ type: 'reject' });
    // 焦点在按钮上也还在录制
    expect(record(key('g', 'KeyG', ctrl), { onAction: true })).toEqual({ type: 'save', combo: 'Mod+G' });
  });
});

describe('原因的文案', () => {
  const zh = (...[id, params]: Parameters<typeof import('../../i18n/core').t>) => translate('zh-CN', id, params);
  const en = (...[id, params]: Parameters<typeof import('../../i18n/core').t>) => translate('en-US', id, params);

  it('每种原因都有，写出按下的组合和占用它的命令', () => {
    expect(problemText({ reason: 'invalid', combo: 'Mod+?' }, zh, false)).toBe('这个键不能用作快捷键，换一个试试');
    expect(problemText({ reason: 'needs-modifier', combo: 'G' }, zh, false)).toBe('要和 Ctrl / Alt 一起按，或者用 F1–F12');
    expect(problemText({ reason: 'needs-modifier', combo: 'G' }, zh, true)).toBe('要和 ⌘ / ⌃ 一起按，或者用 F1–F12');
    expect(problemText({ reason: 'reserved', combo: 'Mod+C' }, zh, false)).toBe('Ctrl+C 留给编辑或系统使用，换一个试试');
    expect(problemText({ reason: 'conflict', with: 'palette', combo: 'Mod+K' }, zh, true)).toBe('⌘K 已用于「命令面板」');
    expect(problemText({ reason: 'conflict', with: 'palette', combo: 'Mod+K' }, en, false)).toBe('Ctrl+K is already used for “Command palette”');
  });

  it('每个能改的命令都说得出名字', () => {
    for (const { id } of KEY_COMMANDS) expect(commandLabel(id), id).toBeDefined();
  });
});

describe('保存', () => {
  const bindings = () => useApp.getState().settings.keybindings;
  beforeEach(() => {
    vi.clearAllMocks();
    update.mockImplementation((patch: Partial<AppSettings>) => Promise.resolve({ ...useApp.getState().settings, ...patch }));
    useApp.setState({ settings: { ...DEFAULT_SETTINGS, keybindings: { palette: 'Mod+P' } } });
  });

  it('改、清除、恢复默认', async () => {
    await saveBinding('toggle-sidebar', 'Mod+G');
    expect(update).toHaveBeenLastCalledWith({ keybindings: { palette: 'Mod+P', 'toggle-sidebar': 'Mod+G' } });
    await saveBinding('toggle-sidebar', '');
    expect(bindings()).toEqual({ palette: 'Mod+P', 'toggle-sidebar': '' });
    await saveBinding('toggle-sidebar', null);
    expect(bindings()).toEqual({ palette: 'Mod+P' });
  });

  it('没存进去：退回原来的并提示', async () => {
    update.mockRejectedValueOnce(new Error('disk full'));
    expect(await saveBinding('new', 'Mod+G')).toBe(false);
    expect(bindings()).toEqual({ palette: 'Mod+P' });
    expect(toast.error).toHaveBeenCalledOnce();
  });

  it('全部恢复默认可以撤销；之后又改了别的，撤销提示就收掉', async () => {
    await resetAllBindings();
    expect(bindings()).toEqual({});
    toastUndo.mock.calls[0]![1]();
    await vi.waitFor(() => expect(bindings()).toEqual({ palette: 'Mod+P' }));

    await resetAllBindings();
    toast.dismiss.mockClear();
    await saveBinding('new', 'Mod+G');
    expect(toast.dismiss).toHaveBeenCalledWith(7);
  });
});

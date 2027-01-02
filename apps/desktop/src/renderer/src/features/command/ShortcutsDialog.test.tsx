import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS, KEY_COMMANDS } from '@huaye/shared';

// vitest 没有接 React 插件，JSX 编译成 React.createElement，要有全局的 React
vi.stubGlobal('React', React);
// 组件库按 navigator.platform 决定显示 Ctrl 还是 ⌘：不固定的话，在 Mac 上跑结果就不一样
vi.stubGlobal('navigator', { platform: 'Win32', language: 'zh-CN' });
vi.mock('../../lib/api', () => ({ api: {}, onEvent: () => () => undefined, isMac: false, isWin: true, modKey: 'Ctrl' }));

const { useApp } = await import('../../stores/app');
const { ShortcutRowView, ShortcutsIntro, ShortcutTable } = await import('./ShortcutsDialog');
const { shortcutRows, SHORTCUTS } = await import('./use-shortcuts');
const { AboutPane } = await import('../settings/AboutPane');
const { Sidebar } = await import('../sidebar/Sidebar');

/** 静态渲染读的是 store 的初始状态 */
const setBindings = (keybindings?: Record<string, string>): void => {
  Object.assign(useApp.getInitialState(), { settings: { ...DEFAULT_SETTINGS, language: 'zh-CN', keybindings } });
};
setBindings();
afterEach(() => setBindings());

const html = (el: React.ReactElement): string => renderToStaticMarkup(el);
const noop = (): void => undefined;
const rowHtml = (command: string, overrides: Record<string, string>, props: Partial<React.ComponentProps<typeof ShortcutRowView>> = {}): string =>
  html(<ShortcutRowView row={shortcutRows(overrides).find((r) => r.command === command)!} recording={false} onRecord={noop} onSet={noop} {...props} />);

describe('快捷键表', () => {
  it('能改的行，键位是按钮；不能改的只显示', () => {
    const out = html(<ShortcutTable />);
    const owned = new Set<string>(KEY_COMMANDS.flatMap((c) => c.defaults));
    expect(out.match(/<button/g)).toHaveLength(SHORTCUTS.filter((s) => owned.has(s.keys)).length);
    expect(out).toContain('aria-label="修改「命令面板」的快捷键，现在是 Ctrl+K"');
    expect(out).not.toContain('已修改');
  });

  it('改过的标出来，关掉的写「未设置」', () => {
    expect(rowHtml('palette', { palette: 'Mod+P' })).toMatch(/已修改.*现在是 Ctrl\+P/);
    const off = rowHtml('palette', { palette: '' });
    expect(off).toContain('>未设置<');
    expect(off).not.toContain('<kbd');
  });

  it('录制时：提示、清除，改过的才有恢复默认；已经关掉的没有清除', () => {
    const plain = rowHtml('palette', {}, { recording: true });
    for (const text of ['按下新的快捷键…', '按 Esc 取消', '清除']) expect(plain).toContain(text);
    expect(plain).not.toContain('恢复默认');
    expect(rowHtml('palette', { palette: 'Mod+P' }, { recording: true })).toContain('恢复默认');
    const off = rowHtml('palette', { palette: '' }, { recording: true });
    expect(off).toContain('恢复默认');
    expect(off).not.toContain('清除');
  });

  it('不能用时就地说明原因', () => {
    const out = rowHtml('palette', {}, { recording: true, problem: { reason: 'conflict', with: 'new', combo: 'Mod+N' } });
    expect(out).toMatch(/role="alert"[^>]*>Ctrl\+N 已用于「新会话」/);
  });

  it('有改动才出现全部恢复默认', () => {
    expect(html(<ShortcutsIntro />)).not.toContain('全部恢复默认');
    setBindings({ palette: '' });
    expect(html(<ShortcutsIntro />)).toContain('全部恢复默认');
  });
});

describe('别处的提示跟着变', () => {
  it('侧栏', () => {
    expect(html(<Sidebar />)).toMatch(/Ctrl\+N.*Ctrl\+,/s);
    setBindings({ new: 'Mod+Alt+N', settings: '' });
    const out = html(<Sidebar />);
    expect(out).toContain('Ctrl+Alt+N');
    expect(out).not.toContain('Ctrl+,');
  });

  it('关于页：关掉后写「未设置」，不再教人按它，仍有按钮能打开快捷键表', () => {
    expect(html(<AboutPane />)).toContain('在任意位置按 Ctrl+/ 查看全部快捷键');
    setBindings({ shortcuts: '', palette: '' });
    const out = html(<AboutPane />);
    expect(out).toContain('未设置');
    expect(out).not.toContain('在任意位置按');
    expect(out).toContain('查看和修改');
  });

  it('源码里没有写死的全局快捷键提示：写死了，用户改键位后就是错的', () => {
    const files = import.meta.glob<string>('../../**/*.tsx', { query: '?raw', import: 'default', eager: true });
    const defaults = KEY_COMMANDS.flatMap((c) => c.defaults as readonly string[]);
    // 同一个组合有几种写法，都换成 Mod 再比
    const norm = (s: string): string => s.replace(/\$\{modKey\}|Ctrl|Control/g, 'Mod').replaceAll('\\\\', '\\');
    const fixed = new Set(defaults.map(norm));
    const found = Object.entries(files)
      .filter(([path]) => !path.endsWith('.test.tsx'))
      .flatMap(([path, source]) => [...source.matchAll(/(["'`])((?:\$\{modKey\}|Mod|Ctrl|Control)\+[^"'`\s]+|Control\+`)\1/g)].map((m) => ({ path, keys: m[2]! })))
      .filter(({ keys }) => fixed.has(norm(keys)));
    expect(Object.keys(files).length).toBeGreaterThan(50);
    expect(found).toEqual([]);
  });
});

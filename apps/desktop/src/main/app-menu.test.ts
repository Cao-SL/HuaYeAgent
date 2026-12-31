import type { MenuItemConstructorOptions } from 'electron';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { appMenuTemplate } from './app-menu';
import { initMainI18n, mt, type MainLanguage } from './i18n';

const APP_NAME = 'HuaYe Agent';

function build(language: MainLanguage, isPackaged = false, cmd: (command: string) => () => void = () => () => undefined) {
  initMainI18n(() => language);
  return appMenuTemplate({ mt, appName: APP_NAME, isPackaged, cmd });
}

function flatten(items: MenuItemConstructorOptions[]): MenuItemConstructorOptions[] {
  return items.flatMap((item) => [item, ...(Array.isArray(item.submenu) ? flatten(item.submenu) : [])]);
}

const visible = (items: MenuItemConstructorOptions[]) => flatten(items).filter((i) => i.type !== 'separator');

function submenuRoles(items: MenuItemConstructorOptions[], label: string): Array<string | undefined> {
  const submenu = items.find((i) => i.label === label)?.submenu;
  return Array.isArray(submenu) ? submenu.filter((i) => i.type !== 'separator').map((i) => i.role) : [];
}

describe('appMenuTemplate', () => {
  afterEach(() => initMainI18n(() => 'zh-CN'));

  it.each(['zh-CN', 'en-US'] as const)('gives every item a label in %s', (language) => {
    const unlabeled = visible(build(language)).filter((i) => !i.label?.trim());
    expect(unlabeled).toEqual([]);
  });

  it('has no English-only label in Chinese and no Chinese in English', () => {
    const zh = visible(build('zh-CN')).map((i) => i.label ?? '');
    expect(zh.filter((l) => l !== APP_NAME && !/\p{Script=Han}/u.test(l))).toEqual([]);
    const en = visible(build('en-US')).map((i) => i.label ?? '');
    expect(en.filter((l) => /\p{Script=Han}/u.test(l))).toEqual([]);
  });

  it('puts the app name into Hide and Quit', () => {
    const labels = (language: MainLanguage) =>
      visible(build(language))
        .filter((i) => i.role === 'hide' || i.role === 'quit')
        .map((i) => i.label);
    expect(labels('zh-CN')).toEqual(['隐藏 HuaYe Agent', '退出 HuaYe Agent']);
    expect(labels('en-US')).toEqual(['Hide HuaYe Agent', 'Quit HuaYe Agent']);
  });

  it('keeps the explicit accelerators, leaving the rest to the role defaults', () => {
    const accelerators = visible(build('en-US'))
      .filter((i) => i.accelerator !== undefined)
      .map((i) => [i.label, i.accelerator]);
    expect(accelerators).toEqual([
      ['Settings…', 'Cmd+,'],
      ['New Session', 'Cmd+N'],
      ['Open Folder…', 'Cmd+Shift+O'],
      ['Close Session', 'Cmd+W'],
      ['Close Window', 'Cmd+Shift+W'],
      ['Command Palette', 'Cmd+K'],
      ['Sidebar', 'Cmd+B'],
      ['Workspace', 'Cmd+J'],
      ['Keyboard Shortcuts', 'Cmd+/'],
    ]);
  });

  it('keeps the roles', () => {
    const items = build('zh-CN');
    expect(items.map((i) => i.role)).toEqual([undefined, undefined, undefined, undefined, 'window', 'help']);
    expect(submenuRoles(items, APP_NAME)).toEqual(['about', undefined, 'services', 'hide', 'hideOthers', 'unhide', 'quit']);
    expect(submenuRoles(items, '文件')).toEqual([undefined, undefined, undefined, 'close']);
    expect(submenuRoles(items, '编辑')).toEqual(['undo', 'redo', 'cut', 'copy', 'paste', 'pasteAndMatchStyle', 'delete', 'selectAll', undefined, undefined]);
    const edit = items.find((i) => i.label === '编辑')?.submenu;
    expect(submenuRoles(Array.isArray(edit) ? edit : [], '替换')).toEqual(['showSubstitutions', 'toggleSmartQuotes', 'toggleSmartDashes', 'toggleTextReplacement']);
    expect(submenuRoles(Array.isArray(edit) ? edit : [], '语音')).toEqual(['startSpeaking', 'stopSpeaking']);
    expect(submenuRoles(items, '显示')).toEqual([
      undefined,
      undefined,
      undefined,
      'resetZoom',
      'zoomIn',
      'zoomOut',
      'togglefullscreen',
      'reload',
      'toggleDevTools',
    ]);
    expect(submenuRoles(items, '窗口')).toEqual(['minimize', 'zoom', 'front']);
  });

  it('hides reload and developer tools in packaged builds', () => {
    const roles = visible(build('zh-CN', true)).map((i) => i.role);
    expect(roles).not.toContain('reload');
    expect(roles).not.toContain('toggleDevTools');
  });

  it('wires each command item to its command', () => {
    const cmd = vi.fn((_command: string) => () => undefined);
    build('zh-CN', false, cmd);
    expect(cmd.mock.calls.map(([command]) => command)).toEqual([
      'settings',
      'new',
      'open-folder',
      'close-session',
      'palette',
      'toggle-sidebar',
      'toggle-panel',
      'shortcuts',
    ]);
  });
});

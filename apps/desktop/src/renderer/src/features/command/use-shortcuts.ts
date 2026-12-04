import { useEffect } from 'react';
import { isMac, onEvent } from '../../lib/api';
import { useApp } from '../../stores/app';
import { openProjectFolder } from '../sidebar/Sidebar';
import type { MessageKey } from '../../i18n/core';

export interface ShortcutDef {
  keys: string;
  label: MessageKey;
  group: 'general' | 'chat' | 'view';
}

/** 全局快捷键表：快捷键帮助页与命令面板共用，保证展示与实际一致 */
export const SHORTCUTS: ShortcutDef[] = [
  { keys: 'Mod+K', label: 'shortcuts.palette', group: 'general' },
  { keys: 'Mod+N', label: 'common.newChat', group: 'general' },
  { keys: 'Mod+O', label: 'common.openFolder', group: 'general' },
  { keys: 'Mod+,', label: 'common.settings', group: 'general' },
  { keys: 'Mod+/', label: 'shortcuts.list', group: 'general' },
  { keys: 'Mod+L', label: 'shortcuts.focus', group: 'chat' },
  { keys: 'Enter', label: 'shortcuts.send', group: 'chat' },
  { keys: 'Shift+Enter', label: 'shortcuts.newline', group: 'chat' },
  { keys: 'Enter', label: 'shortcuts.queue', group: 'chat' },
  { keys: 'Mod+Enter', label: 'shortcuts.steer', group: 'chat' },
  { keys: 'Esc', label: 'composer.stop', group: 'chat' },
  { keys: 'Up', label: 'shortcuts.editLast', group: 'chat' },
  { keys: 'Y', label: 'shortcuts.allowOnce', group: 'chat' },
  { keys: 'A', label: 'shortcuts.allowSession', group: 'chat' },
  { keys: 'N', label: 'approval.deny', group: 'chat' },
  { keys: 'Mod+B', label: 'command.toggleSidebar', group: 'view' },
  { keys: 'Mod+J', label: 'command.togglePanel', group: 'view' },
  { keys: 'Mod+Shift+F', label: 'sidebar.searchPlaceholder', group: 'view' },
  { keys: 'Mod+`', label: 'shortcuts.terminal', group: 'view' },
];

export function focusComposer(): void {
  window.dispatchEvent(new Event('huaye:focus-composer'));
}

/** 键盘、macOS 菜单、命令面板共用的命令入口 */
export function runCommand(command: string): void {
  const app = useApp.getState();
  switch (command) {
    case 'palette':
      return app.setCommandOpen(!app.commandOpen);
    case 'new':
      app.newConversation();
      requestAnimationFrame(focusComposer);
      return;
    case 'open-folder':
      void openProjectFolder();
      return;
    case 'settings':
      return app.settingsOpen ? app.closeSettings() : app.openSettings();
    case 'shortcuts':
      return app.setShortcutsOpen(!app.shortcutsOpen);
    case 'toggle-sidebar':
      return app.toggleSidebar();
    case 'toggle-panel':
      return app.togglePanel();
    case 'focus':
      return focusComposer();
    case 'terminal':
      return app.togglePanel('terminal');
    case 'search':
      if (app.sidebarCollapsed) app.toggleSidebar();
      requestAnimationFrame(() => window.dispatchEvent(new Event('huaye:focus-search')));
      return;
    default:
  }
}

const KEYMAP: Record<string, string> = {
  k: 'palette',
  n: 'new',
  o: 'open-folder',
  ',': 'settings',
  '/': 'shortcuts',
  b: 'toggle-sidebar',
  j: 'toggle-panel',
  l: 'focus',
  '`': 'terminal',
};

export function useGlobalShortcuts(): void {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // macOS 用 ⌘，Windows 用 Ctrl；另一修饰键不触发，避免与系统 / 输入法组合键冲突
      const mod = isMac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
      if (!mod || e.altKey || e.isComposing) return;
      const key = e.key.toLowerCase();
      const command = e.shiftKey ? (key === 'f' ? 'search' : undefined) : KEYMAP[key];
      if (command) {
        e.preventDefault();
        runCommand(command);
        return;
      }
      // 生产环境屏蔽刷新，以免误触丢失正在流式输出的状态
      if (key === 'r' && !import.meta.env.DEV) e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    const off = onEvent('app:command', ({ command }) => runCommand(command));
    return () => {
      window.removeEventListener('keydown', onKey);
      off();
    };
  }, []);
}

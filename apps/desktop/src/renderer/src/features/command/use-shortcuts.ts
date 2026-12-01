import { useEffect } from 'react';
import { isMac, onEvent } from '../../lib/api';
import { useApp } from '../../stores/app';
import { openProjectFolder } from '../sidebar/Sidebar';

export interface ShortcutDef {
  keys: string;
  label: string;
  group: '通用' | '对话' | '界面';
}

/** 全局快捷键表：快捷键帮助页与命令面板共用，保证展示与实际一致 */
export const SHORTCUTS: ShortcutDef[] = [
  { keys: 'Mod+K', label: '命令面板', group: '通用' },
  { keys: 'Mod+N', label: '新对话', group: '通用' },
  { keys: 'Mod+O', label: '打开文件夹', group: '通用' },
  { keys: 'Mod+,', label: '设置', group: '通用' },
  { keys: 'Mod+/', label: '快捷键一览', group: '通用' },
  { keys: 'Mod+L', label: '聚焦输入框', group: '对话' },
  { keys: 'Enter', label: '发送消息', group: '对话' },
  { keys: 'Shift+Enter', label: '换行', group: '对话' },
  { keys: 'Esc', label: '停止生成', group: '对话' },
  { keys: 'Up', label: '编辑上一条消息（输入框为空时）', group: '对话' },
  { keys: 'Y', label: '批准一次（出现审批卡片时）', group: '对话' },
  { keys: 'A', label: '本会话内允许', group: '对话' },
  { keys: 'N', label: '拒绝', group: '对话' },
  { keys: 'Mod+B', label: '显示 / 隐藏侧栏', group: '界面' },
  { keys: 'Mod+J', label: '显示 / 隐藏工作区', group: '界面' },
  { keys: 'Mod+Shift+F', label: '搜索对话', group: '界面' },
  { keys: 'Mod+`', label: '打开终端', group: '界面' },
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

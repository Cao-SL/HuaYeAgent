import { useEffect } from 'react';
import { isMac, onEvent } from '../../lib/api';
import { toast } from '@huaye/ui';
import { useApp, type TranscriptMode } from '../../stores/app';
import { openSideChat } from '../../stores/side-chat';
import { t } from '../../i18n/core';
import { openProjectFolder } from '../sidebar/actions';
import { currentSessionOrder } from '../../lib/sidebar-list';
import type { MessageKey } from '../../i18n/core';

export interface ShortcutDef {
  keys: string;
  label: MessageKey;
  group: 'general' | 'chat' | 'view';
}

/**
 * 全局快捷键表：快捷键帮助页与命令面板共用，保证展示与实际一致。
 * 会话、面板、菜单这几组键位与 Claude Desktop 相同，方便它的用户直接上手（ADR 0002 第 7 节）。
 * 写 Mod 的在 macOS 上是 ⌘；写 Control 的两个平台都是物理 Ctrl（⌘Tab、⌘` 被系统占用），macOS 上显示为 ⌃。
 * 不能写成 Ctrl：显示时 Ctrl 会被当作主修饰键换成 ⌘，照着按就切走了应用。
 */
export const SHORTCUTS: ShortcutDef[] = [
  { keys: 'Mod+K', label: 'shortcuts.palette', group: 'general' },
  { keys: 'Mod+N', label: 'common.newChat', group: 'general' },
  { keys: 'Mod+Shift+O', label: 'common.openFolder', group: 'general' },
  { keys: 'Mod+,', label: 'common.settings', group: 'general' },
  { keys: 'Mod+/', label: 'shortcuts.list', group: 'general' },
  { keys: 'Control+Tab', label: 'shortcuts.nextSession', group: 'general' },
  { keys: 'Control+Shift+Tab', label: 'shortcuts.prevSession', group: 'general' },
  { keys: 'Mod+Shift+]', label: 'shortcuts.nextSession', group: 'general' },
  { keys: 'Mod+Shift+[', label: 'shortcuts.prevSession', group: 'general' },
  { keys: 'Mod+W', label: 'shortcuts.closeSession', group: 'general' },
  { keys: 'Mod+L', label: 'shortcuts.focus', group: 'chat' },
  { keys: 'Enter', label: 'shortcuts.send', group: 'chat' },
  { keys: 'Shift+Enter', label: 'shortcuts.newline', group: 'chat' },
  { keys: 'Enter', label: 'shortcuts.queue', group: 'chat' },
  { keys: 'Mod+Enter', label: 'shortcuts.steer', group: 'chat' },
  { keys: 'Esc', label: 'composer.stop', group: 'chat' },
  { keys: 'Up', label: 'shortcuts.editLast', group: 'chat' },
  { keys: 'Mod+Shift+S', label: 'speech.command', group: 'chat' },
  { keys: 'Mod+Shift+M', label: 'shortcuts.modeMenu', group: 'chat' },
  { keys: 'Mod+Shift+I', label: 'shortcuts.modelMenu', group: 'chat' },
  { keys: 'Mod+Shift+E', label: 'shortcuts.effortMenu', group: 'chat' },
  { keys: '1-9', label: 'shortcuts.menuNumber', group: 'chat' },
  { keys: 'Y', label: 'shortcuts.allowOnce', group: 'chat' },
  { keys: 'A', label: 'shortcuts.allowSession', group: 'chat' },
  { keys: 'N', label: 'approval.deny', group: 'chat' },
  { keys: 'Mod+B', label: 'command.toggleSidebar', group: 'view' },
  { keys: 'Mod+J', label: 'command.togglePanel', group: 'view' },
  { keys: 'Mod+Shift+F', label: 'sidebar.searchPlaceholder', group: 'view' },
  { keys: 'Control+`', label: 'shortcuts.terminal', group: 'view' },
  { keys: 'Control+O', label: 'shortcuts.transcript', group: 'view' },
  { keys: 'Mod+Shift+D', label: 'shortcuts.changes', group: 'view' },
  { keys: 'Alt+C', label: 'shortcuts.commentLine', group: 'view' },
  { keys: 'Mod+Enter', label: 'shortcuts.submitComments', group: 'view' },
  { keys: 'Mod+Shift+B', label: 'browser.toggle', group: 'view' },
  { keys: 'Mod+;', label: 'side.shortcut', group: 'view' },
  { keys: 'Mod+\\', label: 'shortcuts.closePane', group: 'view' },
  { keys: 'Mod+Alt+W', label: 'split.close', group: 'view' },
];

export const TRANSCRIPT_LABELS: Record<TranscriptMode, MessageKey> = {
  normal: 'transcript.normal',
  thinking: 'transcript.thinking',
  verbose: 'transcript.verbose',
};

export function focusComposer(): void {
  window.dispatchEvent(new Event('huaye:focus-composer'));
}

/** 输入框下方的菜单：快捷键只负责发出「打开哪个菜单」，由输入框自己打开 */
export type ComposerMenu = 'mode' | 'model' | 'effort';
export const OPEN_COMPOSER_MENU_EVENT = 'huaye:open-composer-menu';

function openComposerMenu(menu: ComposerMenu): void {
  window.dispatchEvent(new CustomEvent<ComposerMenu>(OPEN_COMPOSER_MENU_EVENT, { detail: menu }));
}

/** 开始 / 结束语音输入：由看得见的输入框自己处理，正在录的那个优先 */
export const VOICE_INPUT_EVENT = 'huaye:voice-input';

/** 在侧栏当前显示的顺序里前后切换；到头后绕回另一端 */
function stepSession(delta: 1 | -1): void {
  const app = useApp.getState();
  const order = currentSessionOrder();
  if (order.length === 0) return;
  const at = app.activeId ? order.indexOf(app.activeId) : -1;
  const next = at < 0 ? (delta > 0 ? 0 : order.length - 1) : (at + delta + order.length) % order.length;
  app.selectConversation(order[next]!);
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
    case 'close-session':
      // 分屏时只关有焦点的一侧，另一侧还要接着用；不在分屏时回到新会话页，会话本身留在侧栏，要收起来用归档
      if (app.splitId) return app.closeSplit();
      app.newConversation();
      requestAnimationFrame(focusComposer);
      return;
    case 'next-session':
      return stepSession(1);
    case 'prev-session':
      return stepSession(-1);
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
    case 'changes':
      return app.togglePanel('changes');
    case 'browser':
      return app.togglePanel('browser');
    case 'transcript':
      // 切换后提示当前是哪一档：三档循环，光看对话不一定看得出变化
      toast(t(TRANSCRIPT_LABELS[app.cycleTranscript()]));
      return;
    case 'side-chat':
      return openSideChat();
    case 'close-pane':
      if (app.panel.focused) app.closePanel(app.panel.focused);
      return;
    case 'close-split':
      return app.closeSplit();
    case 'voice-input':
      window.dispatchEvent(new Event(VOICE_INPUT_EVENT));
      return;
    case 'mode-menu':
      return openComposerMenu('mode');
    case 'model-menu':
      return openComposerMenu('model');
    case 'effort-menu':
      return openComposerMenu('effort');
    case 'search':
      if (app.sidebarCollapsed) app.toggleSidebar();
      requestAnimationFrame(() => window.dispatchEvent(new Event('huaye:focus-search')));
      return;
    default:
  }
}

/** 主修饰键（Win 的 Ctrl / mac 的 ⌘）+ 键 */
const KEYMAP: Record<string, string> = {
  k: 'palette',
  n: 'new',
  w: 'close-session',
  ',': 'settings',
  '/': 'shortcuts',
  b: 'toggle-sidebar',
  j: 'toggle-panel',
  l: 'focus',
  '\\': 'close-pane',
  ';': 'side-chat',
};

/** 主修饰键 + Shift + 键。用 e.code 判断括号：按住 Shift 后 e.key 会变成 { } */
const SHIFT_KEYMAP: Record<string, string> = {
  f: 'search',
  o: 'open-folder',
  d: 'changes',
  b: 'browser',
  s: 'voice-input',
  m: 'mode-menu',
  i: 'model-menu',
  e: 'effort-menu',
};
const SHIFT_CODEMAP: Record<string, string> = {
  BracketRight: 'next-session',
  BracketLeft: 'prev-session',
};

/** 两个平台都用 Ctrl 的键（macOS 上 ⌘Tab、⌘` 归系统，⌘O 留给「打开」的习惯） */
function ctrlCommand(e: KeyboardEvent): string | undefined {
  if (!e.ctrlKey || e.metaKey || e.altKey) return undefined;
  if (e.key === 'Tab') return e.shiftKey ? 'prev-session' : 'next-session';
  if (e.key === '`' && !e.shiftKey) return 'terminal';
  if (e.key.toLowerCase() === 'o' && !e.shiftKey) return 'transcript';
  return undefined;
}

/** 这次按键对应的应用命令；不是快捷键时返回 undefined */
export function shortcutCommand(e: KeyboardEvent): string | undefined {
  const ctrl = ctrlCommand(e);
  if (ctrl) return ctrl;
  // macOS 用 ⌘，Windows 用 Ctrl；另一修饰键不触发，避免与系统 / 输入法组合键冲突
  const mod = isMac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
  // 带 Alt 的组合只认这一个，其余留给输入法和系统。AltGr 在 Windows 上也报成 Ctrl+Alt，但它是用来打字的；
  // 用 e.code：macOS 上按住 ⌥ 后 e.key 会变成 ∑
  if (mod && e.altKey && !e.shiftKey && e.code === 'KeyW' && !e.getModifierState('AltGraph')) return 'close-split';
  if (!mod || e.altKey) return undefined;
  const key = e.key.toLowerCase();
  return e.shiftKey ? (SHIFT_KEYMAP[key] ?? SHIFT_CODEMAP[e.code]) : KEYMAP[key];
}

/** Windows / Linux 上这些 Ctrl 组合是 shell 自己的编辑键（清屏、删词、翻历史…），终端有焦点时留给它 */
const SHELL_KEYS = new Set(['palette', 'new', 'close-session', 'toggle-sidebar', 'focus', 'transcript']);

/**
 * 终端有焦点时，这次按键该不该交给应用。xterm 处理过的按键不再冒泡，
 * 不放行的话在终端里按 Ctrl+` 关不掉终端、Ctrl+J 收不起面板。
 */
export function isTerminalPassthrough(e: KeyboardEvent): boolean {
  const command = shortcutCommand(e);
  if (!command) return false;
  // ⌘ 组合从来不是 shell 的键
  if (isMac && e.metaKey) return true;
  return e.shiftKey || !SHELL_KEYS.has(command);
}

export function useGlobalShortcuts(): void {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing) return;
      const command = shortcutCommand(e);
      const key = e.key.toLowerCase();
      const mod = isMac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
      if (command) {
        e.preventDefault();
        // 一开一关的录音不能跟着按键连发来回切
        if (e.repeat && command === 'voice-input') return;
        runCommand(command);
        return;
      }
      // 生产环境屏蔽刷新，以免误触丢失正在流式输出的状态
      if (mod && !e.altKey && key === 'r' && !import.meta.env.DEV) e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    const off = onEvent('app:command', ({ command }) => runCommand(command));
    return () => {
      window.removeEventListener('keydown', onKey);
      off();
    };
  }, []);
}

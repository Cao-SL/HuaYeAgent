import type { ComponentType, ReactNode } from 'react';
import { FileDiff, Folder, Globe, Info, ListChecks, MessageCircleQuestion, Presentation, SquareTerminal } from 'lucide-react';
import type { KeyCommand } from '@huaye/shared';
import type { PaneId } from '../../stores/app';
import type { MessageKey } from '../../i18n';
import { BrowserPane } from './BrowserPane';
import { DetailsPane } from './DetailsPane';
import { SideChatPane } from './SideChatPane';
import { TasksPane } from './TasksPane';

export interface PaneBodyProps {
  /** 面板当前是否显示着（关掉的面板保持挂载但隐藏） */
  visible: boolean;
  projectId?: string;
}

export interface PaneDef {
  label: MessageKey;
  icon: ReactNode;
  /** 需要项目时给出的空状态说明；undefined 表示不依赖项目 */
  needsProject?: MessageKey;
  /** 功能做好了才在顶栏、命令面板里给入口 */
  ready: boolean;
  /** 开关这个面板的全局命令。存命令而不是键位：键位用户可以改，显示时再取（lib/keybindings） */
  command?: KeyCommand;
  /** 不在顶栏放开关：只由别处打开（如点对话里的演示文稿卡片） */
  noToggle?: boolean;
  /** 标题条右侧的附加控件 */
  Header?: ComponentType;
  /** 面板内容。改动、文件、演示、终端这四个老面板在 PaneStack 里直接渲染，不走这里 */
  Body?: ComponentType<PaneBodyProps>;
}

/**
 * 面板登记表：PaneStack（内容）、Header（顶栏开关）、命令面板都读它。
 * 新面板只需在这里填一项，并实现对应的 *Pane.tsx。
 */
export const PANES: Record<PaneId, PaneDef> = {
  changes: { label: 'pane.changes', icon: <FileDiff />, ready: true, command: 'changes' },
  files: { label: 'panel.files', icon: <Folder />, needsProject: 'panel.files.needsProject', ready: true },
  deck: { label: 'panel.deck', icon: <Presentation />, ready: true, noToggle: true },
  browser: { label: 'pane.browser', icon: <Globe />, ready: true, command: 'browser', Body: BrowserPane },
  details: { label: 'pane.details', icon: <Info />, ready: true, Body: DetailsPane },
  tasks: { label: 'pane.tasks', icon: <ListChecks />, ready: true, Body: TasksPane },
  side: { label: 'pane.side', icon: <MessageCircleQuestion />, ready: true, command: 'side-chat', noToggle: true, Body: SideChatPane },
  terminal: { label: 'panel.terminal', icon: <SquareTerminal />, needsProject: 'panel.terminal.needsProject', ready: true, command: 'terminal' },
};

/** 顶栏开关从左到右的顺序 */
export const PANE_TOGGLES: readonly PaneId[] = ['terminal', 'changes', 'files', 'browser', 'tasks', 'details'];

import {
  ClipboardList,
  Cpu,
  FileCog,
  Eraser,
  ImagePlus,
  MessageCircleQuestion,
  MessageSquarePlus,
  Minimize2,
  NotebookPen,
  Presentation,
  Repeat,
  ScanSearch,
  Sparkles,
  Target,
  Telescope,
  Video,
  type LucideIcon,
} from 'lucide-react';
import { RESEARCH_COMMAND } from '@huaye/shared';
import type { MessageKey } from '../../../i18n';

export interface ComposerCommand {
  cmd: string;
  label: MessageKey;
  icon: LucideIcon;
  template?: MessageKey;
}

// 模板是发给模型的提示词起稿，跟随界面语言，让用户用自己的语言继续写
export const COMMANDS: readonly ComposerCommand[] = [
  { cmd: '/ppt', label: 'composer.cmd.ppt', icon: Presentation, template: 'composer.cmd.ppt.template' },
  { cmd: '/image', label: 'composer.cmd.image', icon: ImagePlus, template: 'composer.cmd.image.template' },
  { cmd: '/video', label: 'composer.cmd.video', icon: Video, template: 'composer.cmd.video.template' },
  { cmd: RESEARCH_COMMAND, label: 'research.label', icon: Telescope },
  { cmd: '/plan', label: 'composer.cmd.plan', icon: ClipboardList },
  { cmd: '/code-review', label: 'review.command', icon: ScanSearch },
  { cmd: '/init', label: 'init.command', icon: FileCog },
  { cmd: '/new', label: 'common.newChat', icon: MessageSquarePlus },
  { cmd: '/compact', label: 'composer.cmd.compact', icon: Minimize2 },
  { cmd: '/clear', label: 'composer.cmd.clear', icon: Eraser },
  { cmd: '/model', label: 'composer.cmd.model', icon: Cpu },
  { cmd: '/goal', label: 'composer.cmd.goal', icon: Target },
  { cmd: '/loop', label: 'loop.command', icon: Repeat },
  { cmd: '/btw', label: 'side.cmd', icon: MessageCircleQuestion },
  { cmd: '/skills', label: 'composer.cmd.skills', icon: Sparkles },
  { cmd: '/memory', label: 'memory.command', icon: NotebookPen },
];

/** 「生成图片、视频、PPT」子菜单：就是带模板的那几条命令，按菜单标题的顺序排 */
export const CREATE_COMMANDS: readonly ComposerCommand[] = ['/image', '/video', '/ppt'].flatMap((cmd) =>
  COMMANDS.filter((c) => c.cmd === cmd),
);

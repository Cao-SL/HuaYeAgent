import { useMemo, type ReactElement } from 'react';
import {
  Cpu,
  FolderOpen,
  FolderTree,
  GitBranch,
  Keyboard,
  MessageSquare,
  MessageSquarePlus,
  Moon,
  PanelLeft,
  PanelRight,
  Plug,
  Presentation,
  Settings,
  ShieldCheck,
  Sun,
  SunMoon,
  TerminalSquare,
  ImagePlus,
} from 'lucide-react';
import { CommandPalette, type CommandActionGroup } from '@huaye/ui';
import { MODES } from '../../lib/modes';
import { api } from '../../lib/api';
import { useActiveConversation, useApp } from '../../stores/app';
import { runCommand, focusComposer } from './use-shortcuts';

const ICON = { className: 'size-4', strokeWidth: 1.75 } as const;

export function CommandMenu(): ReactElement {
  const open = useApp((s) => s.commandOpen);
  const conversations = useApp((s) => s.conversations);
  const projects = useApp((s) => s.projects);
  const conv = useActiveConversation();

  const groups = useMemo<CommandActionGroup[]>(() => {
    const app = useApp.getState;
    const result: CommandActionGroup[] = [
      {
        heading: '常用',
        items: [
          { id: 'new', label: '新对话', icon: <MessageSquarePlus {...ICON} />, shortcut: 'Mod+N', keywords: ['new', 'xinduihua'], onSelect: () => runCommand('new') },
          { id: 'open', label: '打开文件夹…', icon: <FolderOpen {...ICON} />, shortcut: 'Mod+O', keywords: ['project', 'folder', 'xiangmu'], onSelect: () => runCommand('open-folder') },
          {
            id: 'ppt',
            label: '制作演示文稿',
            icon: <Presentation {...ICON} />,
            keywords: ['ppt', 'slides', 'deck'],
            onSelect: () => {
              app().newConversation();
              setTimeout(() => window.dispatchEvent(new CustomEvent('huaye:compose', { detail: '帮我制作一份关于「」的演示文稿，大约 8 页' })), 50);
            },
          },
          {
            id: 'image',
            label: '生成图片',
            icon: <ImagePlus {...ICON} />,
            keywords: ['image', 'tupian', 'draw'],
            onSelect: () => {
              app().newConversation();
              setTimeout(() => window.dispatchEvent(new CustomEvent('huaye:compose', { detail: '生成一张图片：' })), 50);
            },
          },
        ],
      },
      {
        heading: '界面',
        items: [
          { id: 'sidebar', label: '显示 / 隐藏侧栏', icon: <PanelLeft {...ICON} />, shortcut: 'Mod+B', onSelect: () => runCommand('toggle-sidebar') },
          { id: 'panel', label: '显示 / 隐藏工作区', icon: <PanelRight {...ICON} />, shortcut: 'Mod+J', onSelect: () => runCommand('toggle-panel') },
          { id: 'files', label: '文件', icon: <FolderTree {...ICON} />, keywords: ['files', 'explorer'], onSelect: () => app().openPanel('files') },
          { id: 'changes', label: '本次改动', icon: <GitBranch {...ICON} />, keywords: ['diff', 'changes', 'checkpoint'], onSelect: () => app().openPanel('changes') },
          { id: 'terminal', label: '终端', icon: <TerminalSquare {...ICON} />, shortcut: 'Mod+`', keywords: ['terminal', 'shell'], onSelect: () => app().openPanel('terminal') },
          { id: 'theme-light', label: '外观：浅色', icon: <Sun {...ICON} />, keywords: ['theme', 'light'], onSelect: () => void app().updateSettings({ theme: 'light' }) },
          { id: 'theme-dark', label: '外观：深色', icon: <Moon {...ICON} />, keywords: ['theme', 'dark'], onSelect: () => void app().updateSettings({ theme: 'dark' }) },
          { id: 'theme-system', label: '外观：跟随系统', icon: <SunMoon {...ICON} />, keywords: ['theme', 'system'], onSelect: () => void app().updateSettings({ theme: 'system' }) },
        ],
      },
    ];

    if (conv) {
      result.push({
        heading: '权限模式',
        items: MODES.map((m) => ({
          id: `mode-${m.id}`,
          label: `权限：${m.label}${conv.mode === m.id ? '（当前）' : ''}`,
          description: m.description,
          icon: <ShieldCheck {...ICON} />,
          keywords: ['mode', 'permission', m.id],
          onSelect: () => void api.conversations.update(conv.id, { mode: m.id }).then((c) => app().upsertConversation(c)),
        })),
      });
    }

    result.push({
      heading: '设置',
      items: [
        { id: 'settings', label: '设置', icon: <Settings {...ICON} />, shortcut: 'Mod+,', onSelect: () => app().openSettings('general') },
        { id: 'models', label: '模型服务', icon: <Cpu {...ICON} />, keywords: ['model', 'api key', 'provider'], onSelect: () => app().openSettings('models') },
        { id: 'mcp', label: 'MCP 服务器', icon: <Plug {...ICON} />, keywords: ['mcp', 'plugin'], onSelect: () => app().openSettings('mcp') },
        { id: 'shortcuts', label: '键盘快捷键', icon: <Keyboard {...ICON} />, shortcut: 'Mod+/', onSelect: () => runCommand('shortcuts') },
      ],
    });

    if (projects.length) {
      result.push({
        heading: '项目',
        items: projects.slice(0, 8).map((p) => ({
          id: `project-${p.id}`,
          label: p.name,
          description: p.path,
          icon: <FolderOpen {...ICON} />,
          onSelect: () => {
            app().newConversation(p.id);
            requestAnimationFrame(focusComposer);
          },
        })),
      });
    }

    if (conversations.length) {
      result.push({
        heading: '最近对话',
        items: conversations.slice(0, 30).map((c) => ({
          id: `conv-${c.id}`,
          label: c.title,
          icon: <MessageSquare {...ICON} />,
          onSelect: () => app().selectConversation(c.id),
        })),
      });
    }
    return result;
  }, [conv, conversations, projects]);

  return (
    <CommandPalette
      open={open}
      onOpenChange={(o) => useApp.getState().setCommandOpen(o)}
      placeholder="搜索命令、对话或项目…"
      emptyText="没有匹配的结果"
      groups={groups}
    />
  );
}

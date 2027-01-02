import { useMemo, type ReactElement } from 'react';
import {
  Archive,
  ArrowDown,
  ArrowUp,
  AppWindow,
  Columns2,
  BarChart3,
  CalendarClock,
  Images,
  Rows3,
  Brain,
  Gauge,
  CircleStop,
  Cpu,
  FolderOpen,
  FolderTree,
  GitBranch,
  Globe,
  Keyboard,
  MessageCircleQuestion,
  MessageSquare,
  MessageSquarePlus,
  Mic,
  Moon,
  NotebookPen,
  PanelLeft,
  PanelRight,
  Plug,
  Presentation,
  Puzzle,
  ScanSearch,
  Server,
  Settings,
  ShieldCheck,
  Sun,
  SunMoon,
  TableOfContents,
  TerminalSquare,
  ImagePlus,
  Languages,
  Eraser,
  FileCog,
  Minimize2,
  Sparkles,
  Target,
  Telescope,
  RefreshCw,
  Webhook,
  Zap,
} from 'lucide-react';
import { CommandPalette, type CommandActionGroup } from '@huaye/ui';
import type { KeyCommand } from '@huaye/shared';
import { MODES } from '../../lib/modes';
import { THINKING_LEVELS, thinkingLevelPatch } from '../../lib/thinking';
import { displayTitle } from '../../lib/format';
import { api } from '../../lib/api';
import { startCodeReview } from '../../lib/code-review';
import { startInitInstructions } from '../../lib/init-instructions';
import { projectPlace } from '../../lib/project-place';
import { steerQueued } from '../../lib/steer';
import { topProjects } from '../../lib/worktree';
import { useActiveConversation, useApp } from '../../stores/app';
import { openInNewWindow } from '../../lib/open-window';
import { useChat } from '../../stores/chat';
import { runCommand, focusComposer } from './use-shortcuts';
import { keysOf } from '../../lib/keybindings';
import { RESEARCH_PREFIX } from '../chat/composer/research-command';
import { OPEN_CHAPTERS_EVENT } from '../chat/ChapterMenu';
import { chaptersOf } from '../chat/chapters';
import { OPEN_CONTEXT_METER_EVENT } from '../chat/ContextMeter';
import { LANGUAGES, useT } from '../../i18n';
import { checkCliUpdates } from '../../stores/cli';
import { useLoops } from '../../stores/loops';
import { DRAFT_GOAL, useSession } from '../../stores/session';
import { archiveConversation } from '../sidebar/actions';

const ICON = { className: 'size-4', strokeWidth: 1.75 } as const;

export function CommandMenu(): ReactElement {
  const open = useApp((s) => s.commandOpen);
  const conversations = useApp((s) => s.conversations);
  const projects = useApp((s) => s.projects);
  const conv = useActiveConversation();
  const inSplit = useApp((s) => s.splitId !== null);
  const inChat = useApp((s) => s.view === 'chat');
  const language = useApp((s) => s.settings.language);
  const goal = useSession((s) => s.goals[conv?.id ?? DRAFT_GOAL]);
  const looping = useLoops((s) => !!conv && !!s.loops[conv.id]);
  const sendOnEnter = useApp((s) => s.settings.sendOnEnter);
  const keybindings = useApp((s) => s.settings.keybindings);
  // 只在当前会话运行中且有排队消息时出现：其余时候这条命令没有意义
  const canSteer = useChat((s) => !!conv && !!s.runs[conv.id] && (s.queued[conv.id]?.length ?? 0) > 0);
  // 目录在对话区的顶栏里，看着别的页面时没有东西可打开
  const messages = useChat((s) => (inChat && conv ? s.messages[conv.id] : undefined));
  const hasChapters = useMemo(() => !!messages && chaptersOf(messages).length > 0, [messages]);
  const t = useT();

  const groups = useMemo<CommandActionGroup[]>(() => {
    const app = useApp.getState;
    // 取用户改过的键位；被关掉的不显示
    const keys = (command: KeyCommand) => keysOf(command, keybindings);
    const result: CommandActionGroup[] = [
      {
        heading: t('command.group.common'),
        items: [
          { id: 'new', label: t('common.newChat'), icon: <MessageSquarePlus {...ICON} />, shortcut: keys('new'), keywords: ['new', 'xinduihua'], onSelect: () => runCommand('new') },
          ...(conv && !conv.archivedAt
            ? [{ id: 'archive', label: t('command.archiveCurrent'), icon: <Archive {...ICON} />, keywords: ['archive', 'guidang', '归档'], onSelect: () => void archiveConversation(conv) }]
            : []),
          ...(conv
            ? [{ id: 'open-window', label: t('split.openCurrentInWindow'), icon: <AppWindow {...ICON} />, keywords: ['window', 'xinchuangkou', '窗口'], onSelect: () => openInNewWindow(conv.id) }]
            : []),
          { id: 'open', label: t('command.openFolder'), icon: <FolderOpen {...ICON} />, shortcut: keys('open-folder'), keywords: ['project', 'folder', 'xiangmu'], onSelect: () => runCommand('open-folder') },
          {
            id: 'connect-remote',
            label: t('remote.connect.command'),
            icon: <Server {...ICON} />,
            keywords: ['remote', 'ssh', 'wsl', 'folder', 'yuancheng', '远程', '主机', '服务器'],
            onSelect: () => app().setConnectRemoteOpen(true),
          },
          {
            id: 'ppt',
            label: t('composer.cmd.ppt'),
            icon: <Presentation {...ICON} />,
            keywords: ['ppt', 'slides', 'deck'],
            onSelect: () => {
              app().newConversation();
              setTimeout(() => window.dispatchEvent(new CustomEvent('huaye:compose', { detail: t('composer.cmd.ppt.template') })), 50);
            },
          },
          {
            id: 'image',
            label: t('composer.cmd.image'),
            icon: <ImagePlus {...ICON} />,
            keywords: ['image', 'tupian', 'draw'],
            onSelect: () => {
              app().newConversation();
              setTimeout(() => window.dispatchEvent(new CustomEvent('huaye:compose', { detail: t('composer.cmd.image.template') })), 50);
            },
          },
          // 只有对话页有输入框。等命令面板关闭、焦点归还后再开始
          ...(inChat
            ? [
                {
                  id: 'voice-input',
                  label: t('speech.command'),
                  description: t('speech.command.desc'),
                  icon: <Mic {...ICON} />,
                  shortcut: keys('voice-input'),
                  keywords: ['voice', 'speech', 'dictation', 'microphone', 'yuyin', 'luyin', '语音', '录音', '听写', '麦克风'],
                  onSelect: () => setTimeout(() => runCommand('voice-input'), 50),
                },
              ]
            : []),
        ],
      },
      {
        heading: t('command.group.view'),
        items: [
          { id: 'sidebar', label: t('command.toggleSidebar'), icon: <PanelLeft {...ICON} />, shortcut: keys('toggle-sidebar'), onSelect: () => runCommand('toggle-sidebar') },
          { id: 'panel', label: t('command.togglePanel'), icon: <PanelRight {...ICON} />, shortcut: keys('toggle-panel'), onSelect: () => runCommand('toggle-panel') },
          { id: 'works', label: t('nav.works'), icon: <Images {...ICON} />, keywords: ['works', 'creations', 'media', 'zuopin', 'image', 'video', 'ppt'], onSelect: () => app().setView('works') },
          { id: 'scheduled', label: t('scheduled.title'), icon: <CalendarClock {...ICON} />, keywords: ['schedule', 'cron', 'timer', 'dingshi', '定时'], onSelect: () => app().setView('scheduled') },
          { id: 'archived', label: t('nav.archived'), icon: <Archive {...ICON} />, keywords: ['archived', 'guidang'], onSelect: () => app().setView('archived') },
          { id: 'next-session', label: t('shortcuts.nextSession'), icon: <ArrowDown {...ICON} />, shortcut: keys('next-session'), keywords: ['next', 'session'], onSelect: () => runCommand('next-session') },
          { id: 'prev-session', label: t('shortcuts.prevSession'), icon: <ArrowUp {...ICON} />, shortcut: keys('prev-session'), keywords: ['previous', 'session'], onSelect: () => runCommand('prev-session') },
          ...(inSplit
            ? [{ id: 'close-split', label: t('split.close'), icon: <Columns2 {...ICON} />, shortcut: keys('close-split'), keywords: ['split', 'fenping', '分屏'], onSelect: () => runCommand('close-split') }]
            : []),
          { id: 'transcript', label: t('shortcuts.transcript'), icon: <Rows3 {...ICON} />, shortcut: keys('transcript'), keywords: ['transcript', 'view', 'thinking', 'verbose', 'xianshi'], onSelect: () => runCommand('transcript') },
          ...(hasChapters
            ? [
                {
                  id: 'chapters',
                  label: t('chapters.menu'),
                  description: t('chapters.command'),
                  icon: <TableOfContents {...ICON} />,
                  keywords: ['chapters', 'contents', 'outline', 'toc', 'mulu', 'zhangjie', '目录', '章节'],
                  // 等命令面板关闭、焦点归还后再开菜单
                  onSelect: () => setTimeout(() => window.dispatchEvent(new Event(OPEN_CHAPTERS_EVENT)), 50),
                },
              ]
            : []),
          { id: 'files', label: t('panel.files'), icon: <FolderTree {...ICON} />, keywords: ['files', 'explorer'], onSelect: () => app().openPanel('files') },
          { id: 'changes', label: t('pane.changes'), icon: <GitBranch {...ICON} />, shortcut: keys('changes'), keywords: ['diff', 'changes', 'checkpoint', 'git', 'gaidong'], onSelect: () => app().openPanel('changes') },
          { id: 'terminal', label: t('panel.terminal'), icon: <TerminalSquare {...ICON} />, shortcut: keys('terminal'), keywords: ['terminal', 'shell'], onSelect: () => app().openPanel('terminal') },
          { id: 'browser', label: t('pane.browser'), icon: <Globe {...ICON} />, shortcut: keys('browser'), keywords: ['browser', 'preview', 'web', 'liulanqi', 'dev server'], onSelect: () => app().openPanel('browser') },
          { id: 'theme-light', label: t('command.themeLight'), icon: <Sun {...ICON} />, keywords: ['theme', 'light'], onSelect: () => void app().updateSettings({ theme: 'light' }) },
          { id: 'theme-dark', label: t('command.themeDark'), icon: <Moon {...ICON} />, keywords: ['theme', 'dark'], onSelect: () => void app().updateSettings({ theme: 'dark' }) },
          { id: 'theme-system', label: t('command.themeSystem'), icon: <SunMoon {...ICON} />, keywords: ['theme', 'system'], onSelect: () => void app().updateSettings({ theme: 'system' }) },
          ...THINKING_LEVELS.map((l) => ({
            id: `thinking-${l.id}`,
            label: t('command.thinking', { level: t(l.label) }),
            icon: <Brain {...ICON} />,
            keywords: ['thinking', 'reasoning', 'effort', 'sikao'],
            onSelect: () => void app().updateSettings(thinkingLevelPatch(l.id)),
          })),
          {
            id: 'context-usage',
            label: t('context.title'),
            icon: <Gauge {...ICON} />,
            keywords: ['context', 'tokens', 'compact', 'shangxiawen', '上下文', '压缩'],
            // 等命令面板关闭、焦点归还后再开浮层，否则浮层会被面板关闭时的失焦立刻收起
            onSelect: () => setTimeout(() => window.dispatchEvent(new Event(OPEN_CONTEXT_METER_EVENT)), 50),
          },
          // 语言名用各自的母语书写，切错语言后也能认出回去的入口；关键词同时覆盖中英文
          ...LANGUAGES.map((l) => ({
            id: `language-${l.id}`,
            label: t('command.language', { name: l.label }) + (language === l.id ? t('command.current') : ''),
            icon: <Languages {...ICON} />,
            keywords: ['language', 'yuyan', '语言', 'english', 'chinese', '中文', l.label],
            onSelect: () => void app().setLanguage(l.id),
          })),
        ],
      },
    ];

    // 与输入框 / 命令同一套行为：要参数的命令把命令填进输入框，补全弹层接着选
    const compose = (text: string) => setTimeout(() => window.dispatchEvent(new CustomEvent('huaye:compose', { detail: text })), 50);
    const session = useSession.getState;
    result.push({
      heading: t('command.group.session'),
      items: [
        { id: 'slash-model', label: t('composer.cmd.model'), icon: <Cpu {...ICON} />, keywords: ['/model', 'model', 'moxing', '模型'], onSelect: () => compose('/model ') },
        { id: 'slash-goal', label: t('composer.cmd.goal'), icon: <Target {...ICON} />, keywords: ['/goal', 'goal', 'mubiao', '目标'], onSelect: () => compose(goal ? `/goal ${goal}` : '/goal ') },
        { id: 'slash-research', label: t('research.label'), icon: <Telescope {...ICON} />, keywords: ['/research', 'research', 'deep research', 'sources', 'yanjiu', '研究', '深度研究'], onSelect: () => compose(RESEARCH_PREFIX) },
        ...(goal
          ? [{ id: 'slash-goal-clear', label: t('slash.goal.clear'), description: goal, icon: <Eraser {...ICON} />, keywords: ['/goal', 'goal', 'clear', '目标', '清除'], onSelect: () => void session().setGoal(conv?.id ?? null, null) }]
          : []),
        ...(conv && looping
          ? [{ id: 'loop-stop', label: t('loop.stop'), icon: <CircleStop {...ICON} />, keywords: ['/loop', 'loop', 'stop', 'xunhuan', '循环', '停止'], onSelect: () => void useLoops.getState().stop(conv.id) }]
          : []),
        // 等命令面板关闭、焦点归还后再聚焦旁聊输入框
        { id: 'side-chat', label: t('side.cmd'), icon: <MessageCircleQuestion {...ICON} />, shortcut: keys('side-chat'), keywords: ['/btw', 'side', 'ask', 'panliao', '旁聊', '提问'], onSelect: () => setTimeout(() => runCommand('side-chat'), 50) },
        { id: 'slash-code-review', label: t('review.command'), icon: <ScanSearch {...ICON} />, keywords: ['/code-review', 'review', 'shencha', '审查', '代码审查'], onSelect: () => void startCodeReview(conv?.id ?? null, app().currentProjectId()) },
        { id: 'slash-init', label: t('init.command'), icon: <FileCog {...ICON} />, keywords: ['/init', 'init', 'agents', 'claude.md', 'shuoming', '项目说明', '生成'], onSelect: () => void startInitInstructions(conv?.id ?? null, app().currentProjectId()) },
        { id: 'slash-skills', label: t('composer.cmd.skills'), icon: <Sparkles {...ICON} />, keywords: ['/skills', 'skill', 'jineng', '技能'], onSelect: () => compose('/skills ') },
        ...(conv
          ? [
              { id: 'slash-compact', label: t('composer.cmd.compact'), icon: <Minimize2 {...ICON} />, keywords: ['/compact', 'compact', 'yasuo', '压缩', '上下文'], onSelect: () => void session().compact(conv.id) },
              { id: 'slash-clear', label: t('composer.cmd.clear'), icon: <Eraser {...ICON} />, keywords: ['/clear', 'clear', 'qingkong', '清空', '上下文'], onSelect: () => void session().clearContext(conv.id) },
            ]
          : []),
      ],
    });
    if (conv && canSteer) {
      result[0]!.items.unshift({
        id: 'steer',
        label: t('command.steer'),
        icon: <Zap {...ICON} />,
        shortcut: sendOnEnter ? 'Mod+Enter' : 'Mod+Shift+Enter',
        keywords: ['steer', 'interrupt', 'chahua', '插话', '打断'],
        onSelect: () => void steerQueued(conv.id),
      });
    }

    if (conv) {
      result.push({
        heading: t('command.group.mode'),
        items: MODES.map((m) => ({
          id: `mode-${m.id}`,
          label: t('command.mode', { mode: t(m.label) }) + (conv.mode === m.id ? t('command.current') : ''),
          description: t(m.description),
          icon: <ShieldCheck {...ICON} />,
          keywords: ['mode', 'permission', m.id],
          onSelect: () => void api.conversations.update(conv.id, { mode: m.id }).then((c) => app().upsertConversation(c)),
        })),
      });
    }

    result.push({
      heading: t('common.settings'),
      items: [
        { id: 'settings', label: t('common.settings'), icon: <Settings {...ICON} />, shortcut: keys('settings'), onSelect: () => app().openSettings('general') },
        { id: 'models', label: t('settings.tab.models'), icon: <Cpu {...ICON} />, keywords: ['model', 'api key', 'provider'], onSelect: () => app().openSettings('models') },
        {
          id: 'cli-update',
          label: t('cli.command.check'),
          icon: <RefreshCw {...ICON} />,
          keywords: ['cli', 'claude', 'update', 'version', 'gengxin', '更新', '版本'],
          // 结果显示在模型服务页的 Claude CLI 一行里
          onSelect: () => {
            app().openSettings('models');
            void checkCliUpdates();
          },
        },
        { id: 'hooks', label: t('hooks.command'), description: t('hooks.command.desc'), icon: <Webhook {...ICON} />, keywords: ['hook', 'hooks', 'gouzi', '钩子'], onSelect: () => app().openSettings('hooks') },
        { id: 'memory', label: t('settings.tab.memory'), description: t('memory.command'), icon: <NotebookPen {...ICON} />, keywords: ['/memory', 'memory', 'jiyi', '记忆'], onSelect: () => app().openSettings('memory') },
        { id: 'plugins', label: t('plugins.command'), description: t('plugins.command.desc'), icon: <Puzzle {...ICON} />, keywords: ['plugin', 'plugins', 'install', 'chajian', '插件', '安装'], onSelect: () => app().openSettings('plugins') },
        { id: 'mcp', label: t('command.mcp'), icon: <Plug {...ICON} />, keywords: ['mcp', 'plugin'], onSelect: () => app().openSettings('mcp') },
        { id: 'usage', label: t('settings.tab.usage'), icon: <BarChart3 {...ICON} />, keywords: ['usage', 'token', 'cache', '用量', '缓存', '统计'], onSelect: () => app().openSettings('usage') },
        { id: 'shortcuts', label: t('shortcuts.title'), icon: <Keyboard {...ICON} />, shortcut: keys('shortcuts'), onSelect: () => runCommand('shortcuts') },
      ],
    });

    if (projects.length) {
      result.push({
        heading: t('sidebar.projects'),
        items: topProjects(projects).slice(0, 8).map((p) => {
          const place = projectPlace(p);
          return {
            id: `project-${p.id}`,
            label: p.name,
            description: place.text,
            icon: place.kind === 'local' ? <FolderOpen {...ICON} /> : <Server {...ICON} />,
            onSelect: () => {
              app().newConversation(p.id);
              requestAnimationFrame(focusComposer);
            },
          };
        }),
      });
    }

    if (conversations.length) {
      result.push({
        heading: t('command.group.recent'),
        // 已归档的不出现在「最近」里；要找它们去「已归档」页或侧栏搜索
        items: conversations.filter((c) => !c.archivedAt).slice(0, 30).map((c) => ({
          id: `conv-${c.id}`,
          label: displayTitle(c.title),
          icon: <MessageSquare {...ICON} />,
          onSelect: () => app().selectConversation(c.id),
        })),
      });
    }
    return result;
  }, [conv, inSplit, inChat, hasChapters, conversations, projects, language, goal, looping, canSteer, sendOnEnter, keybindings, t]);

  return (
    <CommandPalette
      open={open}
      onOpenChange={(o) => useApp.getState().setCommandOpen(o)}
      placeholder={t('command.placeholder')}
      emptyText={t('command.empty')}
      groups={groups}
    />
  );
}

import type { ReactElement } from 'react';
import {
  AlarmClock,
  AppWindow,
  BookOpen,
  Bot,
  Camera,
  ChartColumn,
  FileDiff,
  FilePen,
  ListTodo,
  PackagePlus,
  FilePlus2,
  FileSearch,
  FileText,
  FolderTree,
  Globe,
  ImagePlus,
  Lightbulb,
  MessageCircleQuestionMark,
  MessagesSquare,
  MousePointerClick,
  NotebookPen,
  Plug,
  Presentation,
  ScanEye,
  Search,
  Server,
  SquareTerminal,
  TableOfContents,
  Video,
  Workflow,
  Wrench,
} from 'lucide-react';
import { basename } from '../../lib/format';
import { asInput, patchFiles, str, toolId, toolPath, type ToolInput as Input } from '../../lib/tool-call';
import { t, type MessageKey } from '../../i18n/core';

interface ToolMeta {
  icon: ReactElement;
  /** 进行中的动词 / 完成后的动词 */
  verb: [string, string];
  target(input: Input): string;
}

interface ToolDef {
  icon: ReactElement;
  /** 文案 key 而非文案本身：META 在模块加载时创建，语言切换后要重新翻译 */
  verb: [MessageKey, MessageKey];
  target(input: Input): string;
}

const I = { className: 'size-3.5', strokeWidth: 1.75 };

const META: Record<string, ToolDef> = {
  read_file: { icon: <FileText {...I} />, verb: ['tool.read_file.active', 'tool.read_file'], target: (i) => basename(toolPath(i)) },
  write_file: { icon: <FilePlus2 {...I} />, verb: ['tool.write_file.active', 'tool.write_file'], target: (i) => basename(toolPath(i)) },
  edit_file: { icon: <FilePen {...I} />, verb: ['tool.edit_file.active', 'tool.edit_file'], target: (i) => basename(toolPath(i)) },
  multi_edit: { icon: <FilePen {...I} />, verb: ['tool.edit_file.active', 'tool.edit_file'], target: (i) => basename(toolPath(i)) },
  notebook_edit: { icon: <FilePen {...I} />, verb: ['tool.edit_file.active', 'tool.edit_file'], target: (i) => basename(toolPath(i)) },
  read_document: { icon: <FileText {...I} />, verb: ['tool.read_document.active', 'tool.read_document'], target: (i) => basename(toolPath(i)) },
  write_document: { icon: <FilePlus2 {...I} />, verb: ['tool.write_document.active', 'tool.write_document'], target: (i) => basename(toolPath(i)) },
  list_dir: { icon: <FolderTree {...I} />, verb: ['tool.list_dir.active', 'tool.list_dir'], target: (i) => str(i.path) || '.' },
  glob: { icon: <FileSearch {...I} />, verb: ['tool.glob.active', 'tool.glob'], target: (i) => str(i.pattern) },
  grep: { icon: <Search {...I} />, verb: ['tool.grep.active', 'tool.grep'], target: (i) => str(i.pattern) },
  shell: { icon: <SquareTerminal {...I} />, verb: ['tool.shell.active', 'tool.shell'], target: (i) => str(i.description) || str(i.command) },
  web_fetch: {
    icon: <Globe {...I} />,
    verb: ['tool.web_fetch.active', 'tool.web_fetch'],
    target: (i) => {
      try {
        return new URL(str(i.url)).hostname;
      } catch {
        return str(i.url);
      }
    },
  },
  web_search: { icon: <Search {...I} />, verb: ['tool.grep.active', 'tool.grep'], target: (i) => t('tool.quoted', { text: str(i.query) }) },
  generate_image: { icon: <ImagePlus {...I} />, verb: ['tool.generate_image.active', 'tool.generate_image'], target: (i) => str(i.prompt) },
  generate_video: { icon: <Video {...I} />, verb: ['tool.generate_video.active', 'tool.generate_video'], target: (i) => str(i.prompt) },
  create_deck: { icon: <Presentation {...I} />, verb: ['tool.create_deck.active', 'tool.create_deck'], target: (i) => str(i.title) },
  apply_patch: {
    icon: <FileDiff {...I} />,
    verb: ['tool.apply_patch.active', 'tool.apply_patch'],
    target: (i) => {
      const files = patchFiles(str(i.patch)).map(basename);
      const sep = t('tool.listSeparator');
      return files.length > 2
        ? t('tool.apply_patch.many', { files: files.slice(0, 2).join(sep), count: files.length })
        : files.join(sep);
    },
  },
  todo_write: {
    icon: <ListTodo {...I} />,
    verb: ['tool.todo_write.active', 'tool.todo_write'],
    target: (i) => {
      const list = Array.isArray(i.todos) ? (i.todos as Array<{ status?: string }>) : [];
      return t('tool.todo_write.progress', { done: list.filter((x) => x.status === 'completed').length, total: list.length });
    },
  },
  task: { icon: <Bot {...I} />, verb: ['tool.task.active', 'tool.task'], target: (i) => str(i.description) },
  orchestrate: { icon: <Workflow {...I} />, verb: ['tool.orchestrate.active', 'tool.orchestrate'], target: (i) => str(i.title) },
  shell_background: { icon: <SquareTerminal {...I} />, verb: ['tool.shell_background.active', 'tool.shell_background'], target: (i) => str(i.description) || str(i.command) },
  shell_output: { icon: <SquareTerminal {...I} />, verb: ['tool.shell_output.active', 'tool.shell_output'], target: (i) => str(i.id) },
  shell_kill: { icon: <SquareTerminal {...I} />, verb: ['tool.shell_kill.active', 'tool.shell_kill'], target: (i) => str(i.id) },
  shell_list: { icon: <SquareTerminal {...I} />, verb: ['tool.shell_list.active', 'tool.shell_list'], target: () => '' },
  browser_navigate: { icon: <Globe {...I} />, verb: ['tool.browser_navigate.active', 'tool.browser_navigate'], target: (i) => str(i.url).replace(/^https?:\/\//, '') },
  browser_screenshot: { icon: <Globe {...I} />, verb: ['tool.browser_screenshot.active', 'tool.browser_screenshot'], target: () => '' },
  browser_read_text: { icon: <Globe {...I} />, verb: ['tool.browser_read_text.active', 'tool.browser_read_text'], target: () => '' },
  browser_console: { icon: <Globe {...I} />, verb: ['tool.browser_console.active', 'tool.browser_console'], target: () => '' },
  browser_click: { icon: <Globe {...I} />, verb: ['tool.browser_click.active', 'tool.browser_click'], target: (i) => str(i.text) || str(i.selector) },
  browser_type: { icon: <Globe {...I} />, verb: ['tool.browser_type.active', 'tool.browser_type'], target: (i) => str(i.selector) },
  computer_request_access: {
    icon: <ScanEye {...I} />,
    verb: ['tool.computer_request_access.active', 'tool.computer_request_access'],
    target: (i) => (Array.isArray(i.apps) ? i.apps.map(str).filter(Boolean).join(t('tool.listSeparator')) : ''),
  },
  computer_screenshot: {
    icon: <Camera {...I} />,
    verb: ['tool.computer_screenshot.active', 'tool.computer_screenshot'],
    target: (i) => [str(i.app), str(i.window)].filter(Boolean).join(' · '),
  },
  computer_action: {
    icon: <MousePointerClick {...I} />,
    verb: ['tool.computer_action.active', 'tool.computer_action'],
    target: (i) => {
      const text = str(i.text).replace(/\s+/g, ' ');
      switch (i.action) {
        case 'type':
          return t('computer.action.type', { text: text.length > 60 ? `${text.slice(0, 60)}…` : text });
        case 'key':
          return t('computer.action.key', { keys: str(i.keys) });
        case 'scroll':
          return t(`computer.action.scroll.${i.direction === 'up' || i.direction === 'left' || i.direction === 'right' ? i.direction : 'down'}`);
        case 'click':
        case 'double_click':
        case 'right_click':
          return t(`computer.action.${i.action}`, { x: String(i.x ?? '?'), y: String(i.y ?? '?') });
        default:
          return '';
      }
    },
  },
  dev_server_start: { icon: <Server {...I} />, verb: ['tool.dev_server_start.active', 'tool.dev_server_start'], target: (i) => str(i.name) },
  dev_server_stop: { icon: <Server {...I} />, verb: ['tool.dev_server_stop.active', 'tool.dev_server_stop'], target: (i) => str(i.name) },
  dev_server_list: { icon: <Server {...I} />, verb: ['tool.dev_server_list.active', 'tool.dev_server_list'], target: () => '' },
  dev_server_logs: { icon: <Server {...I} />, verb: ['tool.dev_server_logs.active', 'tool.dev_server_logs'], target: (i) => str(i.name) },
  report_review: { icon: <FileSearch {...I} />, verb: ['tool.report_review.active', 'tool.report_review'], target: () => '' },
  session_list: { icon: <MessagesSquare {...I} />, verb: ['tool.session_list.active', 'tool.session_list'], target: () => '' },
  session_read: { icon: <MessagesSquare {...I} />, verb: ['tool.session_read.active', 'tool.session_read'], target: () => '' },
  session_send: { icon: <MessagesSquare {...I} />, verb: ['tool.session_send.active', 'tool.session_send'], target: (i) => str(i.message).split('\n')[0] ?? '' },
  session_rename: { icon: <MessagesSquare {...I} />, verb: ['tool.session_rename.active', 'tool.session_rename'], target: (i) => str(i.title) },
  session_archive: { icon: <MessagesSquare {...I} />, verb: ['tool.session_archive.active', 'tool.session_archive'], target: () => '' },
  suggest_task: { icon: <Lightbulb {...I} />, verb: ['tool.suggest_task.active', 'tool.suggest_task'], target: (i) => str(i.title) },
  ask_user: {
    icon: <MessageCircleQuestionMark {...I} />,
    verb: ['tool.ask_user.active', 'tool.ask_user'],
    target: (i) => (Array.isArray(i.questions) ? str(asInput(i.questions[0]).question) : ''),
  },
  memory_save: { icon: <NotebookPen {...I} />, verb: ['tool.memory_save.active', 'tool.memory_save'], target: (i) => str(i.title) },
  memory_delete: { icon: <NotebookPen {...I} />, verb: ['tool.memory_delete.active', 'tool.memory_delete'], target: () => '' },
  memory_read: { icon: <NotebookPen {...I} />, verb: ['tool.memory_read.active', 'tool.memory_read'], target: () => '' },
  show_chart: {
    icon: <ChartColumn {...I} />,
    verb: ['tool.show_chart.active', 'tool.show_chart'],
    // 标题可以不写，这时用第一个系列的名字
    target: (i) => str(i.title) || (Array.isArray(i.series) ? str(asInput(i.series[0]).name) : ''),
  },
  show_widget: { icon: <AppWindow {...I} />, verb: ['tool.show_widget.active', 'tool.show_widget'], target: (i) => str(i.title) },
  mark_chapter: { icon: <TableOfContents {...I} />, verb: ['tool.mark_chapter.active', 'tool.mark_chapter'], target: (i) => str(i.title) },
  schedule_wakeup: {
    icon: <AlarmClock {...I} />,
    verb: ['tool.schedule_wakeup.active', 'tool.schedule_wakeup'],
    target: (i) => (i.stop === true ? t('tool.schedule_wakeup.stop', { reason: str(i.reason) }) : str(i.reason)),
  },
  tool_search: { icon: <PackagePlus {...I} />, verb: ['tool.tool_search.active', 'tool.tool_search'], target: (i) => str(i.query).replace(/^select:/, '') },
  skill: { icon: <BookOpen {...I} />, verb: ['tool.skill.active', 'tool.skill'], target: (i) => str(i.skill) },
  update_slide: {
    icon: <Presentation {...I} />,
    verb: ['tool.update_slide.active', 'tool.update_slide'],
    target: (i) => {
      const ops: Record<string, MessageKey> = { replace: 'tool.update_slide.replace', insert: 'tool.update_slide.insert', delete: 'tool.update_slide.delete' };
      const op = ops[str(i.op)];
      return t('tool.update_slide.target', { op: op ? t(op) : '', index: String(i.index ?? '?') }).trim();
    },
  },
};

export function toolMeta(name: string): ToolMeta {
  const m = META[toolId(name)];
  if (m) return { icon: m.icon, verb: [t(m.verb[0]), t(m.verb[1])], target: m.target };
  if (name.startsWith('mcp__')) {
    const [, server = '', tool] = name.split('__');
    return { icon: <Plug {...I} />, verb: [t('tool.mcp.active', { server }), t('tool.mcp', { server })], target: () => tool ?? '' };
  }
  return { icon: <Wrench {...I} />, verb: [t('tool.generic.active'), t('tool.generic')], target: () => name };
}

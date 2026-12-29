import type { ReactElement } from 'react';
import {
  BookOpen,
  Bot,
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
  Plug,
  Presentation,
  Search,
  SquareTerminal,
  Video,
  Wrench,
} from 'lucide-react';
import { basename } from '../../lib/format';
import { t, type MessageKey } from '../../i18n/core';

type Input = Record<string, unknown>;

const str = (v: unknown): string => (typeof v === 'string' ? v : '');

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
  read_file: { icon: <FileText {...I} />, verb: ['tool.read_file.active', 'tool.read_file'], target: (i) => basename(str(i.path)) },
  write_file: { icon: <FilePlus2 {...I} />, verb: ['tool.write_file.active', 'tool.write_file'], target: (i) => basename(str(i.path)) },
  edit_file: { icon: <FilePen {...I} />, verb: ['tool.edit_file.active', 'tool.edit_file'], target: (i) => basename(str(i.path)) },
  NotebookEdit: { icon: <FilePen {...I} />, verb: ['tool.edit_file.active', 'tool.edit_file'], target: (i) => basename(str(i.notebook_path)) },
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
      const files = [...str(i.patch).matchAll(/^\*\*\* (?:Add|Update|Delete) File: (.+)$/gm)].map((m) => basename(m[1]!.trim()));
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
  const m = META[name];
  if (m) return { icon: m.icon, verb: [t(m.verb[0]), t(m.verb[1])], target: m.target };
  if (name.startsWith('mcp__')) {
    const [, server = '', tool] = name.split('__');
    return { icon: <Plug {...I} />, verb: [t('tool.mcp.active', { server }), t('tool.mcp', { server })], target: () => tool ?? '' };
  }
  return { icon: <Wrench {...I} />, verb: [t('tool.generic.active'), t('tool.generic')], target: () => name };
}

export function asInput(v: unknown): Input {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Input) : {};
}

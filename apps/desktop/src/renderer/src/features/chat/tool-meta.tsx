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

type Input = Record<string, unknown>;

const str = (v: unknown): string => (typeof v === 'string' ? v : '');

interface ToolMeta {
  icon: ReactElement;
  /** 进行中的动词 / 完成后的动词 */
  verb: [string, string];
  target(input: Input): string;
}

const I = { className: 'size-3.5', strokeWidth: 1.75 };

const META: Record<string, ToolMeta> = {
  read_file: { icon: <FileText {...I} />, verb: ['正在读取', '读取'], target: (i) => basename(str(i.path)) },
  write_file: { icon: <FilePlus2 {...I} />, verb: ['正在写入', '写入'], target: (i) => basename(str(i.path)) },
  edit_file: { icon: <FilePen {...I} />, verb: ['正在编辑', '编辑'], target: (i) => basename(str(i.path)) },
  list_dir: { icon: <FolderTree {...I} />, verb: ['正在查看', '查看目录'], target: (i) => str(i.path) || '.' },
  glob: { icon: <FileSearch {...I} />, verb: ['正在查找', '查找文件'], target: (i) => str(i.pattern) },
  grep: { icon: <Search {...I} />, verb: ['正在搜索', '搜索'], target: (i) => str(i.pattern) },
  shell: { icon: <SquareTerminal {...I} />, verb: ['正在执行', '执行'], target: (i) => str(i.description) || str(i.command) },
  web_fetch: {
    icon: <Globe {...I} />,
    verb: ['正在读取', '读取网页'],
    target: (i) => {
      try {
        return new URL(str(i.url)).hostname;
      } catch {
        return str(i.url);
      }
    },
  },
  web_search: { icon: <Search {...I} />, verb: ['正在搜索', '搜索'], target: (i) => `「${str(i.query)}」` },
  generate_image: { icon: <ImagePlus {...I} />, verb: ['正在生成图片', '生成图片'], target: (i) => str(i.prompt) },
  generate_video: { icon: <Video {...I} />, verb: ['正在生成视频', '生成视频'], target: (i) => str(i.prompt) },
  create_deck: { icon: <Presentation {...I} />, verb: ['正在制作演示文稿', '制作演示文稿'], target: (i) => str(i.title) },
  apply_patch: {
    icon: <FileDiff {...I} />,
    verb: ['正在修改', '修改'],
    target: (i) => {
      const files = [...str(i.patch).matchAll(/^\*\*\* (?:Add|Update|Delete) File: (.+)$/gm)].map((m) => basename(m[1]!.trim()));
      return files.length > 2 ? `${files.slice(0, 2).join('、')} 等 ${files.length} 个文件` : files.join('、');
    },
  },
  todo_write: {
    icon: <ListTodo {...I} />,
    verb: ['正在更新任务', '更新任务'],
    target: (i) => {
      const list = Array.isArray(i.todos) ? (i.todos as Array<{ status?: string }>) : [];
      return `${list.filter((t) => t.status === 'completed').length}/${list.length} 完成`;
    },
  },
  task: { icon: <Bot {...I} />, verb: ['子代理工作中', '子代理'], target: (i) => str(i.description) },
  tool_search: { icon: <PackagePlus {...I} />, verb: ['正在加载工具', '加载工具'], target: (i) => str(i.query).replace(/^select:/, '') },
  skill: { icon: <BookOpen {...I} />, verb: ['正在加载技能', '使用技能'], target: (i) => str(i.skill) },
  update_slide: {
    icon: <Presentation {...I} />,
    verb: ['正在修改幻灯片', '修改幻灯片'],
    target: (i) => `${{ replace: '替换', insert: '插入', delete: '删除' }[str(i.op)] ?? ''}第 ${String(i.index ?? '?')} 页`,
  },
};

export function toolMeta(name: string): ToolMeta {
  const m = META[name];
  if (m) return m;
  if (name.startsWith('mcp__')) {
    const [, server, tool] = name.split('__');
    return { icon: <Plug {...I} />, verb: [`正在调用 ${server}`, `调用 ${server}`], target: () => tool ?? '' };
  }
  return { icon: <Wrench {...I} />, verb: ['正在调用', '调用'], target: () => name };
}

export function asInput(v: unknown): Input {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Input) : {};
}

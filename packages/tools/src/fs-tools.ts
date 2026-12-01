import { z } from 'zod';
import { defineTool, textResult, type ToolOutput } from '@huaye/agent-core';
import type { ToolServices } from './services';

const IMAGE_EXT: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
};

const MAX_READ_LINES = 2000;
const MAX_LINE_CHARS = 2000;

function looksBinary(text: string): boolean {
  return text.slice(0, 8000).includes('\u0000');
}

function base64(data: Uint8Array): string {
  return Buffer.from(data).toString('base64');
}

export const readFileTool = defineTool<{ path: string; offset?: number; limit?: number }, ToolServices>({
  name: 'read_file',
  title: '读取文件',
  description:
    '读取文件内容，返回带行号的文本（格式：行号→内容）。默认最多读取 2000 行，大文件可用 offset（起始行，从 1 开始）和 limit 分段读取。图片文件（png/jpg/gif/webp）会以图片形式返回。',
  inputSchema: z.object({
    path: z.string().describe('文件路径，相对项目根目录或绝对路径'),
    offset: z.number().int().min(1).optional().describe('起始行号（从 1 开始）'),
    limit: z.number().int().min(1).max(5000).optional().describe('读取行数'),
  }),
  kind: 'read',
  readOnly: true,
  describe: (i, ctx) => ({ tool: 'read_file', kind: 'read', summary: `读取 ${i.path}`, paths: [ctx.resolvePath(i.path)] }),
  async execute(i, ctx): Promise<ToolOutput> {
    const st = await ctx.fs.stat(i.path);
    if (!st) return textResult(`文件不存在：${i.path}`, true);
    if (st.type === 'dir') return textResult(`${i.path} 是目录，请使用 list_dir`, true);
    const ext = i.path.split('.').pop()?.toLowerCase() ?? '';
    if (IMAGE_EXT[ext]) {
      if (st.size > 5 * 1024 * 1024) return textResult('图片超过 5MB，无法读取', true);
      const data = await ctx.fs.readBytes(i.path);
      return {
        content: [
          { type: 'text', text: `图片 ${i.path}（${st.size} 字节）` },
          { type: 'image', mimeType: IMAGE_EXT[ext]!, source: { kind: 'base64', data: base64(data) } },
        ],
      };
    }
    if (st.size > 20 * 1024 * 1024) return textResult(`文件过大（${st.size} 字节），请用 grep 搜索需要的部分`, true);
    const text = await ctx.fs.readText(i.path);
    if (looksBinary(text)) return textResult(`${i.path} 是二进制文件，无法以文本读取`, true);
    if (text.length === 0) return textResult('（空文件）');
    const lines = text.split(/\r?\n/);
    const start = (i.offset ?? 1) - 1;
    const end = Math.min(lines.length, start + (i.limit ?? MAX_READ_LINES));
    const out = lines
      .slice(start, end)
      .map((l, idx) => `${String(start + idx + 1).padStart(6)}→${l.length > MAX_LINE_CHARS ? l.slice(0, MAX_LINE_CHARS) + '…' : l}`)
      .join('\n');
    const more = end < lines.length ? `\n\n（共 ${lines.length} 行，已显示 ${start + 1}-${end} 行，可用 offset 继续读取）` : '';
    return textResult(out + more);
  },
});

export const writeFileTool = defineTool<{ path: string; content: string }, ToolServices>({
  name: 'write_file',
  title: '写入文件',
  description: '创建新文件或完整覆盖已有文件。修改已有文件的局部内容时，请优先使用 edit_file。父目录不存在会自动创建。',
  inputSchema: z.object({
    path: z.string().describe('文件路径'),
    content: z.string().describe('完整文件内容'),
  }),
  kind: 'write',
  describe: (i, ctx) => ({ tool: 'write_file', kind: 'write', summary: `写入 ${i.path}`, paths: [ctx.resolvePath(i.path)] }),
  async execute(i, ctx) {
    const existed = await ctx.fs.stat(i.path);
    await ctx.fs.writeText(i.path, i.content);
    const lines = i.content.split('\n').length;
    return textResult(`${existed ? '已覆盖' : '已创建'} ${i.path}（${lines} 行）`);
  },
});

export const editFileTool = defineTool<
  { path: string; old_string: string; new_string: string; replace_all?: boolean },
  ToolServices
>({
  name: 'edit_file',
  title: '编辑文件',
  description:
    '在文件中做精确的字符串替换。old_string 必须与文件内容完全一致（包括缩进和换行），并且在文件中唯一；若需替换全部出现处，设置 replace_all=true。编辑前应先用 read_file 查看文件。old_string 为空字符串且文件不存在时，会用 new_string 创建新文件。',
  inputSchema: z.object({
    path: z.string(),
    old_string: z.string().describe('要被替换的原文（必须精确匹配）'),
    new_string: z.string().describe('替换后的新内容'),
    replace_all: z.boolean().optional(),
  }),
  kind: 'write',
  describe: (i, ctx) => ({ tool: 'edit_file', kind: 'write', summary: `编辑 ${i.path}`, paths: [ctx.resolvePath(i.path)] }),
  async execute(i, ctx) {
    const st = await ctx.fs.stat(i.path);
    if (!st) {
      if (i.old_string === '') {
        await ctx.fs.writeText(i.path, i.new_string);
        return textResult(`已创建 ${i.path}`);
      }
      return textResult(`文件不存在：${i.path}`, true);
    }
    if (i.old_string === i.new_string) return textResult('old_string 与 new_string 相同，没有需要修改的内容', true);
    const raw = await ctx.fs.readText(i.path);
    // 统一按 LF 匹配，写回时保留原文件的换行风格
    const crlf = raw.includes('\r\n');
    const text = crlf ? raw.replace(/\r\n/g, '\n') : raw;
    const oldS = i.old_string.replace(/\r\n/g, '\n');
    const newS = i.new_string.replace(/\r\n/g, '\n');
    if (oldS === '') return textResult('old_string 不能为空（文件已存在）', true);
    const count = text.split(oldS).length - 1;
    if (count === 0) {
      return textResult(
        `在 ${i.path} 中找不到 old_string。请先用 read_file 确认当前内容（注意空格、缩进与换行必须完全一致）。`,
        true,
      );
    }
    if (count > 1 && !i.replace_all) {
      return textResult(`old_string 在文件中出现了 ${count} 次，请提供更多上下文使其唯一，或设置 replace_all=true`, true);
    }
    const next = i.replace_all ? text.split(oldS).join(newS) : text.replace(oldS, () => newS);
    await ctx.fs.writeText(i.path, crlf ? next.replace(/\n/g, '\r\n') : next);
    return textResult(`已编辑 ${i.path}（替换 ${i.replace_all ? count : 1} 处）`);
  },
});

export const listDirTool = defineTool<{ path?: string }, ToolServices>({
  name: 'list_dir',
  title: '列出目录',
  description: '列出目录下的文件和子目录（不递归）。递归查找请用 glob。',
  inputSchema: z.object({ path: z.string().optional().describe('目录路径，默认项目根目录') }),
  kind: 'read',
  readOnly: true,
  describe: (i, ctx) => ({
    tool: 'list_dir',
    kind: 'read',
    summary: `列出 ${i.path ?? '.'}`,
    paths: [ctx.resolvePath(i.path ?? '.')],
  }),
  async execute(i, ctx) {
    const entries = await ctx.fs.list(i.path ?? '.');
    if (!entries.length) return textResult('（空目录）');
    const sorted = [...entries].sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'dir' ? -1 : 1));
    return textResult(sorted.map((e) => (e.type === 'dir' ? `${e.name}/` : e.name)).join('\n'));
  },
});

export const globTool = defineTool<{ pattern: string; path?: string }, ToolServices>({
  name: 'glob',
  title: '查找文件',
  description: '按 glob 模式查找文件，例如 "**/*.ts"、"src/**/*.{js,jsx}"。自动忽略 node_modules、.git 等目录。最多返回 200 条。',
  inputSchema: z.object({
    pattern: z.string(),
    path: z.string().optional().describe('搜索的起始目录，默认项目根目录'),
  }),
  kind: 'read',
  readOnly: true,
  describe: (i, ctx) => ({ tool: 'glob', kind: 'read', summary: `查找 ${i.pattern}`, paths: [ctx.resolvePath(i.path ?? '.')] }),
  async execute(i, ctx) {
    const cwd = i.path ? await ctx.fs.resolve(i.path, 'read') : undefined;
    const files = await ctx.fs.glob(i.pattern, { cwd, limit: 201 });
    if (!files.length) return textResult('没有匹配的文件');
    const shown = files.slice(0, 200);
    return textResult(shown.join('\n') + (files.length > 200 ? '\n…（结果过多，已截断，请缩小范围）' : ''));
  },
});

export const grepTool = defineTool<
  { pattern: string; path?: string; glob?: string; case_insensitive?: boolean; max_results?: number },
  ToolServices
>({
  name: 'grep',
  title: '搜索内容',
  description:
    '在文件内容中搜索正则表达式（JavaScript 正则语法），返回「文件:行号: 内容」。可用 glob 限定文件类型，例如 "**/*.ts"。',
  inputSchema: z.object({
    pattern: z.string().describe('正则表达式'),
    path: z.string().optional().describe('搜索目录，默认项目根目录'),
    glob: z.string().optional().describe('文件过滤，默认 **/*'),
    case_insensitive: z.boolean().optional(),
    max_results: z.number().int().min(1).max(1000).optional(),
  }),
  kind: 'read',
  readOnly: true,
  describe: (i, ctx) => ({ tool: 'grep', kind: 'read', summary: `搜索 /${i.pattern}/`, paths: [ctx.resolvePath(i.path ?? '.')] }),
  async execute(i, ctx) {
    let re: RegExp;
    try {
      re = new RegExp(i.pattern, i.case_insensitive ? 'i' : '');
    } catch (e) {
      return textResult(`正则表达式无效：${(e as Error).message}`, true);
    }
    const base = i.path ? await ctx.fs.resolve(i.path, 'read') : ctx.fs.cwd;
    const files = await ctx.fs.glob(i.glob ?? '**/*', { cwd: base, limit: 5000 });
    const max = i.max_results ?? 200;
    const hits: string[] = [];
    const sep = base.includes('\\') ? '\\' : '/';
    for (const rel of files) {
      if (ctx.signal.aborted) break;
      const abs = `${base}${base.endsWith(sep) ? '' : sep}${rel}`;
      const st = await ctx.fs.stat(abs);
      if (!st || st.type !== 'file' || st.size > 1024 * 1024) continue;
      let text: string;
      try {
        text = await ctx.fs.readText(abs);
      } catch {
        continue;
      }
      if (looksBinary(text)) continue;
      const lines = text.split(/\r?\n/);
      for (let n = 0; n < lines.length; n++) {
        if (re.test(lines[n]!)) {
          const line = lines[n]!.length > 300 ? lines[n]!.slice(0, 300) + '…' : lines[n]!;
          hits.push(`${i.path ? `${i.path.replace(/[\\/]$/, '')}/` : ''}${rel}:${n + 1}: ${line.trim()}`);
          if (hits.length >= max) break;
        }
      }
      if (hits.length >= max) break;
    }
    if (!hits.length) return textResult('没有找到匹配内容');
    return textResult(hits.join('\n') + (hits.length >= max ? `\n…（已达到 ${max} 条上限）` : ''));
  },
});

import { z } from 'zod';
import { DOCUMENT_READ_TOOL, documentKindOf, isLegacyOffice, summaryOf } from '@huaye/shared';
import { defineTool, textResult, type ToolContext, type ToolOutput } from '@huaye/agent-core';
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
const GLOB_LIMIT = 200;
const GREP_DEFAULT_LIMIT = 250;
/** 超过这个大小的文件不搜：多半是生成的产物或数据，整个读进来太慢 */
const GREP_MAX_FILE_BYTES = 2 * 1024 * 1024;
/** 文件接口支持成批读取时，一次最多要这么多个文件（实际返回多少由它按内容总量决定） */
const GREP_BATCH_FILES = 200;

function looksBinary(text: string): boolean {
  return text.slice(0, 8000).includes('\u0000');
}

function base64(data: Uint8Array): string {
  return Buffer.from(data).toString('base64');
}

/** 编辑后的状态直接记入读取状态：模型不需要为了"确认改好了"再读一遍 */
async function remember(ctx: ToolContext<ToolServices>, path: string, partial = false): Promise<void> {
  const st = await ctx.fs.stat(path);
  if (!st || st.type !== 'file') return;
  ctx.readState.set(await ctx.fs.resolve(path, 'read'), { mtimeMs: st.mtimeMs, size: st.size, partial });
}

/** 先读后改护栏。返回错误文案，null 表示可以修改。 */
async function guardWrite(
  ctx: ToolContext<ToolServices>,
  path: string,
  st: { mtimeMs: number; size: number },
  verb: string,
): Promise<string | null> {
  const abs = await ctx.fs.resolve(path, 'read');
  const r = ctx.readState.check(abs, st);
  if (r.ok) return null;
  if (r.reason === 'never_read') {
    return `${verb}已有文件前必须先用 read_file 读取它：本会话还没有读过 ${path}。请先读取，确认当前内容后再重试。`;
  }
  return `${path} 在你上次读取之后被修改过（可能是用户、其他程序或刚执行的命令）。请先用 read_file 重新读取最新内容，再基于新内容${verb}。`;
}

const collapse = (s: string) => s.replace(/\s+/g, ' ').trim();

/** 找不到 old_string 时，给出最可能的原因和位置，帮助模型一次改对 */
function explainMiss(text: string, oldS: string, path: string): string {
  const head = `在 ${path} 中找不到 old_string。`;
  if (collapse(text).includes(collapse(oldS))) {
    return `${head}忽略空白后能匹配到，说明缩进、空格或换行不一致。请用 read_file 查看对应行，按原样复制（行号前缀 "N→" 不属于文件内容）。`;
  }
  const first = oldS.split('\n').map((l) => l.trim()).find((l) => l.length >= 4);
  if (first) {
    const lines = text.split('\n');
    const hits: number[] = [];
    for (let n = 0; n < lines.length && hits.length < 5; n++) if (lines[n]!.includes(first)) hits.push(n + 1);
    if (hits.length) {
      return `${head}old_string 的第一行出现在第 ${hits.join('、')} 行，但后续内容对不上，文件可能和你记忆中的不同。请用 read_file 读取这几行附近的内容后重试。`;
    }
  }
  return `${head}文件里没有相近的内容。请先用 read_file 或 grep 确认要修改的代码确实在这个文件里（注意空格、缩进与换行必须完全一致）。`;
}

export const readFileTool = defineTool<{ path: string; offset?: number; limit?: number }, ToolServices>({
  name: 'read_file',
  title: '读取文件',
  description: [
    '读取文件内容，返回带行号的文本，每行格式为「行号→内容」（行号与箭头不属于文件内容）。',
    '默认从第 1 行读取最多 2000 行；大文件用 offset（起始行，从 1 开始）和 limit 分段读取。超过 2000 字符的行会被截断。',
    '图片文件（png/jpg/gif/webp）会以图片返回。修改文件前必须先读取它。可以一次并行读取多个文件。',
  ].join(''),
  inputSchema: z.object({
    path: z.string().describe('文件路径，相对项目根目录或绝对路径'),
    offset: z.number().int().min(1).optional().describe('起始行号（从 1 开始）'),
    limit: z.number().int().min(1).max(5000).optional().describe('读取行数'),
  }),
  kind: 'read',
  readOnly: true,
  describe: (i, ctx) => ({ tool: 'read_file', kind: 'read', ...summaryOf('action.read', { path: i.path }), paths: [ctx.resolvePath(i.path)] }),
  async execute(i, ctx): Promise<ToolOutput> {
    const st = await ctx.fs.stat(i.path);
    if (!st) return textResult(`文件不存在：${i.path}。可以用 glob 按文件名查找正确路径。`, true);
    if (st.type === 'dir') return textResult(`${i.path} 是目录。请用 list_dir 查看目录内容，或用 glob 查找文件。`, true);
    const ext = i.path.split('.').pop()?.toLowerCase() ?? '';
    if (IMAGE_EXT[ext]) {
      if (st.size > 5 * 1024 * 1024) return textResult(`图片超过 5MB（${st.size} 字节），无法读取。`, true);
      const data = await ctx.fs.readBytes(i.path);
      return {
        content: [
          { type: 'text', text: `图片 ${i.path}（${st.size} 字节）` },
          { type: 'image', mimeType: IMAGE_EXT[ext]!, source: { kind: 'base64', data: base64(data) } },
        ],
      };
    }
    const doc = documentKindOf(i.path);
    if (doc) return textResult(`${i.path} 是 ${doc === 'pdf' ? 'PDF' : doc === 'docx' ? 'Word' : 'Excel'} 文件，不能按文本读取。请用 ${DOCUMENT_READ_TOOL} 读取它的内容。`, true);
    if (isLegacyOffice(i.path)) {
      return textResult(`${i.path} 是老格式的 Office 文件，读不了。请用 Office 或 WPS 另存为 .docx / .xlsx 之后再试。`, true);
    }
    if (st.size > 20 * 1024 * 1024) {
      return textResult(`文件过大（${st.size} 字节），无法整体读取。请用 grep 定位需要的部分，再用 offset/limit 读取附近的行。`, true);
    }
    const text = await ctx.fs.readText(i.path);
    if (looksBinary(text)) return textResult(`${i.path} 是二进制文件，无法以文本读取。`, true);
    const abs = await ctx.fs.resolve(i.path, 'read');
    if (text.length === 0) {
      ctx.readState.set(abs, { mtimeMs: st.mtimeMs, size: st.size, partial: false });
      return textResult(`（${i.path} 存在，但内容为空）`);
    }
    const lines = text.split(/\r?\n/);
    const start = (i.offset ?? 1) - 1;
    if (start >= lines.length) {
      return textResult(`offset ${i.offset} 超出文件范围：${i.path} 只有 ${lines.length} 行。`, true);
    }
    const end = Math.min(lines.length, start + (i.limit ?? MAX_READ_LINES));
    ctx.readState.set(abs, { mtimeMs: st.mtimeMs, size: st.size, partial: start > 0 || end < lines.length });
    let truncatedLines = 0;
    const out = lines
      .slice(start, end)
      .map((l, idx) => {
        if (l.length > MAX_LINE_CHARS) truncatedLines++;
        return `${String(start + idx + 1).padStart(6)}→${l.length > MAX_LINE_CHARS ? `${l.slice(0, MAX_LINE_CHARS)}…（该行共 ${l.length} 字符，已截断）` : l}`;
      })
      .join('\n');
    const notes: string[] = [];
    if (end < lines.length) {
      notes.push(`文件共 ${lines.length} 行，已显示第 ${start + 1}-${end} 行，还剩 ${lines.length - end} 行；用 offset=${end + 1} 继续读取。`);
    }
    if (truncatedLines) notes.push(`有 ${truncatedLines} 行过长被截断。`);
    return textResult(out + (notes.length ? `\n\n（${notes.join('')}）` : ''));
  },
});

export const writeFileTool = defineTool<{ path: string; content: string }, ToolServices>({
  name: 'write_file',
  title: '写入文件',
  description:
    '创建新文件，或用完整内容覆盖已有文件。覆盖已有文件前必须先用 read_file 读取它。只改局部内容时请用 edit_file，它更安全、更省 token。父目录不存在会自动创建。',
  inputSchema: z.object({
    path: z.string().describe('文件路径'),
    content: z.string().describe('完整文件内容'),
  }),
  kind: 'write',
  describe: (i, ctx) => ({ tool: 'write_file', kind: 'write', ...summaryOf('action.write', { path: i.path }), paths: [ctx.resolvePath(i.path)] }),
  async execute(i, ctx) {
    const existed = await ctx.fs.stat(i.path);
    if (existed?.type === 'dir') return textResult(`${i.path} 是目录，不能写入文件内容。`, true);
    if (existed) {
      const err = await guardWrite(ctx, i.path, existed, '覆盖');
      if (err) return textResult(err, true);
    }
    await ctx.fs.writeText(i.path, i.content);
    await remember(ctx, i.path);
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
  description: [
    '对文件做精确的字符串替换。编辑前必须先用 read_file 读取该文件。',
    'old_string 必须与文件内容逐字一致（包括缩进、空格和换行，不要带上 read_file 输出的「行号→」前缀），并且在文件中唯一；',
    '不唯一时请多带几行上下文，或设置 replace_all=true 替换全部出现处（适合重命名变量）。',
    '编辑后无需再次读取确认。old_string 为空且文件不存在时，会用 new_string 新建文件。',
  ].join(''),
  inputSchema: z.object({
    path: z.string(),
    old_string: z.string().describe('要被替换的原文（必须精确匹配）'),
    new_string: z.string().describe('替换后的新内容，必须与 old_string 不同'),
    replace_all: z.boolean().optional().describe('替换所有出现处，默认 false'),
  }),
  kind: 'write',
  describe: (i, ctx) => ({ tool: 'edit_file', kind: 'write', ...summaryOf('action.edit', { path: i.path }), paths: [ctx.resolvePath(i.path)] }),
  async execute(i, ctx) {
    const st = await ctx.fs.stat(i.path);
    if (!st) {
      if (i.old_string === '') {
        await ctx.fs.writeText(i.path, i.new_string);
        await remember(ctx, i.path);
        return textResult(`已创建 ${i.path}`);
      }
      return textResult(`文件不存在：${i.path}。新建文件请用 write_file；也可能是路径写错了，可以用 glob 查找。`, true);
    }
    if (st.type === 'dir') return textResult(`${i.path} 是目录，不能编辑。`, true);
    if (i.old_string === i.new_string) return textResult('old_string 与 new_string 相同，没有需要修改的内容。', true);
    const guard = await guardWrite(ctx, i.path, st, '编辑');
    if (guard) return textResult(guard, true);

    const raw = await ctx.fs.readText(i.path);
    // 统一按 LF 匹配，写回时保留原文件的换行风格
    const crlf = raw.includes('\r\n');
    const text = crlf ? raw.replace(/\r\n/g, '\n') : raw;
    const oldS = i.old_string.replace(/\r\n/g, '\n');
    const newS = i.new_string.replace(/\r\n/g, '\n');
    if (oldS === '') return textResult(`${i.path} 已存在，old_string 不能为空。要整体重写请用 write_file。`, true);
    const count = text.split(oldS).length - 1;
    if (count === 0) return textResult(explainMiss(text, oldS, i.path), true);
    if (count > 1 && !i.replace_all) {
      return textResult(
        `old_string 在 ${i.path} 中出现了 ${count} 次，无法确定要改哪一处。请在 old_string 中多带几行上下文使其唯一；如果确实要全部替换，设置 replace_all=true。`,
        true,
      );
    }
    const next = i.replace_all ? text.split(oldS).join(newS) : text.replace(oldS, () => newS);
    await ctx.fs.writeText(i.path, crlf ? next.replace(/\n/g, '\r\n') : next);
    await remember(ctx, i.path);
    return textResult(`已编辑 ${i.path}（替换 ${i.replace_all ? count : 1} 处）`);
  },
});

export const listDirTool = defineTool<{ path?: string }, ToolServices>({
  name: 'list_dir',
  title: '列出目录',
  description: '列出目录下的文件和子目录（不递归，目录以 / 结尾）。按名称递归查找文件请用 glob。',
  inputSchema: z.object({ path: z.string().optional().describe('目录路径，默认项目根目录') }),
  kind: 'read',
  readOnly: true,
  describe: (i, ctx) => ({
    tool: 'list_dir',
    kind: 'read',
    ...summaryOf('action.listDir', { path: i.path || '.' }),
    paths: [ctx.resolvePath(i.path || '.')],
  }),
  async execute(i, ctx) {
    const st = await ctx.fs.stat(i.path || '.');
    if (!st) return textResult(`目录不存在：${i.path}`, true);
    if (st.type === 'file') return textResult(`${i.path} 是文件，不是目录。查看内容请用 read_file。`, true);
    const entries = await ctx.fs.list(i.path || '.');
    if (!entries.length) return textResult('（空目录）');
    const sorted = [...entries].sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'dir' ? -1 : 1));
    return textResult(sorted.map((e) => (e.type === 'dir' ? `${e.name}/` : e.name)).join('\n'));
  },
});

function joinPath(base: string, rel: string): string {
  const sep = base.includes('\\') ? '\\' : '/';
  return `${base}${base.endsWith(sep) || base.endsWith('/') ? '' : sep}${rel}`;
}

export const globTool = defineTool<{ pattern: string; path?: string }, ToolServices>({
  name: 'glob',
  title: '查找文件',
  description:
    '按 glob 模式查找文件，例如 "**/*.ts"、"src/**/*.{js,jsx}"。结果按修改时间倒序排列（最近改过的在前），自动忽略 node_modules、.git 等目录，最多返回 200 条。',
  inputSchema: z.object({
    pattern: z.string(),
    path: z.string().optional().describe('搜索的起始目录，默认项目根目录'),
  }),
  kind: 'read',
  readOnly: true,
  describe: (i, ctx) => ({ tool: 'glob', kind: 'read', ...summaryOf('action.glob', { pattern: i.pattern }), paths: [ctx.resolvePath(i.path ?? '.')] }),
  async execute(i, ctx) {
    const base = i.path ? await ctx.fs.resolve(i.path, 'read') : ctx.fs.cwd;
    const files = await ctx.fs.glob(i.pattern, { cwd: base, limit: 2000 });
    if (!files.length) return textResult(`没有匹配 ${i.pattern} 的文件。`);
    // 最近修改的文件通常就是当前任务相关的文件
    const withTime = await Promise.all(
      files.map(async (f) => ({ f, t: (await ctx.fs.stat(joinPath(base, f)))?.mtimeMs ?? 0 })),
    );
    withTime.sort((a, b) => b.t - a.t || a.f.localeCompare(b.f));
    const shown = withTime.slice(0, GLOB_LIMIT).map((x) => x.f);
    const more =
      files.length > GLOB_LIMIT
        ? `\n…（共 ${files.length >= 2000 ? '2000+' : files.length} 个匹配，只显示最近修改的 ${GLOB_LIMIT} 个；请用更具体的模式或 path 缩小范围）`
        : '';
    return textResult(shown.join('\n') + more);
  },
});

const TYPE_GLOBS: Record<string, string> = {
  js: '**/*.{js,mjs,cjs,jsx}',
  ts: '**/*.{ts,mts,cts,tsx}',
  py: '**/*.py',
  rust: '**/*.rs',
  go: '**/*.go',
  java: '**/*.java',
  css: '**/*.{css,scss,less}',
  html: '**/*.{html,htm}',
  json: '**/*.json',
  md: '**/*.{md,mdx}',
  c: '**/*.{c,h}',
  cpp: '**/*.{cpp,cc,cxx,hpp,hh,h}',
  cs: '**/*.cs',
  yaml: '**/*.{yml,yaml}',
};

interface GrepInput {
  pattern: string;
  path?: string;
  glob?: string;
  type?: string;
  output_mode?: 'files_with_matches' | 'content' | 'count';
  case_insensitive?: boolean;
  context?: number;
  before?: number;
  after?: number;
  multiline?: boolean;
  head_limit?: number;
  offset?: number;
}

export const grepTool = defineTool<GrepInput, ToolServices>({
  name: 'grep',
  title: '搜索内容',
  description: [
    '在文件内容中搜索正则表达式（JavaScript 正则语法）。',
    'output_mode：files_with_matches（默认，只返回匹配的文件路径）、content（返回「文件:行号: 内容」，可配合 context/before/after 显示上下文）、count（每个文件的匹配数）。',
    '用 glob（如 "**/*.ts"）或 type（如 ts、py、js）过滤文件；multiline=true 时可跨行匹配。',
    '默认最多返回 250 条，可用 offset 翻页。查找文件名请用 glob 工具。',
  ].join(''),
  inputSchema: z.object({
    pattern: z.string().describe('正则表达式'),
    path: z.string().optional().describe('搜索目录或单个文件，默认项目根目录'),
    glob: z.string().optional().describe('文件过滤，如 "**/*.{ts,tsx}"'),
    type: z.string().optional().describe('文件类型：js、ts、py、rust、go、java、css、html、json、md、c、cpp、cs、yaml'),
    output_mode: z.enum(['files_with_matches', 'content', 'count']).optional(),
    case_insensitive: z.boolean().optional().describe('忽略大小写'),
    context: z.number().int().min(0).max(20).optional().describe('content 模式下匹配行前后各显示几行'),
    before: z.number().int().min(0).max(20).optional().describe('content 模式下匹配行之前显示几行'),
    after: z.number().int().min(0).max(20).optional().describe('content 模式下匹配行之后显示几行'),
    multiline: z.boolean().optional().describe('允许 . 匹配换行、模式跨行'),
    head_limit: z.number().int().min(1).max(2000).optional().describe('最多返回条数，默认 250'),
    offset: z.number().int().min(0).optional().describe('跳过前若干条结果，用于翻页'),
  }),
  kind: 'read',
  readOnly: true,
  describe: (i, ctx) => ({ tool: 'grep', kind: 'read', ...summaryOf('action.grep', { pattern: i.pattern }), paths: [ctx.resolvePath(i.path ?? '.')] }),
  async execute(i, ctx) {
    let re: RegExp;
    try {
      re = new RegExp(i.pattern, `${i.case_insensitive ? 'i' : ''}${i.multiline ? 'gms' : ''}`);
    } catch (e) {
      return textResult(`正则表达式无效：${(e as Error).message}。注意 JavaScript 正则中 ( [ { . * + ? 等需要转义。`, true);
    }
    if (i.type && !TYPE_GLOBS[i.type]) {
      return textResult(`不支持的 type：${i.type}。可选：${Object.keys(TYPE_GLOBS).join('、')}；其他类型请用 glob 参数。`, true);
    }
    const mode = i.output_mode ?? 'files_with_matches';
    const limit = i.head_limit ?? GREP_DEFAULT_LIMIT;
    const skip = i.offset ?? 0;
    const before = i.before ?? i.context ?? 0;
    const after = i.after ?? i.context ?? 0;

    const target = i.path ? await ctx.fs.stat(i.path) : null;
    if (i.path && !target) return textResult(`路径不存在：${i.path}`, true);
    let files: Array<{ abs: string; label: string }>;
    if (target?.type === 'file') {
      files = [{ abs: await ctx.fs.resolve(i.path!, 'read'), label: i.path! }];
    } else {
      const base = i.path ? await ctx.fs.resolve(i.path, 'read') : ctx.fs.cwd;
      const pattern = i.glob ?? (i.type ? TYPE_GLOBS[i.type]! : '**/*');
      const prefix = i.path ? `${i.path.replace(/[\\/]+$/, '')}/` : '';
      files = (await ctx.fs.glob(pattern, { cwd: base, limit: 20000 })).map((rel) => ({ abs: joinPath(base, rel), label: prefix + rel }));
    }

    const rows: string[] = [];
    let total = 0;
    const push = (row: string) => {
      if (total >= skip && rows.length < limit) rows.push(row);
      total++;
    };
    // 每读一个文件都要一次往返的文件接口（远程）会提供成批读取；一批读回来的先放着，用到时取
    const batch = new Map<number, string | null>();
    const readAt = async (idx: number): Promise<string | null> => {
      const f = files[idx]!;
      if (ctx.fs.readMany) {
        if (!batch.has(idx)) {
          batch.clear();
          const part = await ctx.fs.readMany(files.slice(idx, idx + GREP_BATCH_FILES).map((x) => x.abs), { maxBytes: GREP_MAX_FILE_BYTES });
          part.forEach((r, k) => batch.set(idx + k, r.text));
        }
        return batch.get(idx) ?? null;
      }
      const st = await ctx.fs.stat(f.abs);
      if (!st || st.type !== 'file' || st.size > GREP_MAX_FILE_BYTES) return null;
      try {
        return await ctx.fs.readText(f.abs);
      } catch {
        return null;
      }
    };
    for (let idx = 0; idx < files.length; idx++) {
      const f = files[idx]!;
      if (ctx.signal.aborted) break;
      if (rows.length >= limit) break;
      const text = await readAt(idx);
      if (text === null) continue;
      if (looksBinary(text)) continue;
      const lines = text.split(/\r?\n/);
      const matched: number[] = [];
      if (i.multiline) {
        const norm = text.replace(/\r\n/g, '\n');
        const starts = [0];
        for (let k = 0; k < norm.length; k++) if (norm[k] === '\n') starts.push(k + 1);
        re.lastIndex = 0;
        for (let m = re.exec(norm); m; m = re.exec(norm)) {
          let line = 0;
          while (line + 1 < starts.length && starts[line + 1]! <= m.index) line++;
          if (!matched.includes(line)) matched.push(line);
          if (m[0].length === 0) re.lastIndex++;
        }
      } else {
        for (let n = 0; n < lines.length; n++) if (re.test(lines[n]!)) matched.push(n);
      }
      if (!matched.length) continue;
      if (mode === 'files_with_matches') push(f.label);
      else if (mode === 'count') push(`${f.label}:${matched.length}`);
      else {
        const shown = new Set<number>();
        for (const n of matched) for (let k = Math.max(0, n - before); k <= Math.min(lines.length - 1, n + after); k++) shown.add(k);
        let prev = -2;
        for (const k of [...shown].sort((a, b) => a - b)) {
          if ((before || after) && prev >= 0 && k > prev + 1) push('--');
          const line = lines[k]!.length > 300 ? `${lines[k]!.slice(0, 300)}…` : lines[k]!;
          push(`${f.label}:${k + 1}${matched.includes(k) ? ':' : '-'} ${line}`);
          prev = k;
        }
      }
    }
    if (!total) return textResult('没有找到匹配内容。可以放宽正则、去掉 glob/type 过滤，或设置 case_insensitive=true。');
    if (!rows.length) return textResult(`共 ${total} 条结果，offset=${skip} 已超出范围。`);
    const moreHint =
      rows.length >= limit ? `\n…（已显示 ${skip + 1}-${skip + rows.length} 条；用 offset=${skip + rows.length} 查看更多，或缩小搜索范围）` : '';
    return textResult(rows.join('\n') + moreHint);
  },
});

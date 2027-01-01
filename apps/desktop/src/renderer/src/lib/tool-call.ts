import type { ToolCallBlock } from '@huaye/shared';

export type ToolInput = Record<string, unknown>;

export function asInput(v: unknown): ToolInput {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as ToolInput) : {};
}

export const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/**
 * CLI 引擎的工具名多数在主进程就换成了内部名；这里兜住没有对应内部工具的（MultiEdit），
 * 以及没经过转换的原名，否则它们会被当成「其他工具」。
 */
const ALIASES: Record<string, string> = {
  Read: 'read_file',
  Write: 'write_file',
  Edit: 'edit_file',
  MultiEdit: 'multi_edit',
  NotebookEdit: 'notebook_edit',
  LS: 'list_dir',
  Glob: 'glob',
  Grep: 'grep',
  Bash: 'shell',
  PowerShell: 'shell',
  WebFetch: 'web_fetch',
  WebSearch: 'web_search',
  TodoWrite: 'todo_write',
  Task: 'task',
  Agent: 'task',
  ToolSearch: 'tool_search',
  Skill: 'skill',
};

const HOST_PREFIX = 'mcp__huaye__';

export function toolId(name: string): string {
  const bare = name.startsWith(HOST_PREFIX) ? name.slice(HOST_PREFIX.length) : name;
  return ALIASES[bare] ?? bare;
}

export function toolPath(input: ToolInput): string {
  return str(input.path) || str(input.file_path) || str(input.notebook_path);
}

export type ToolCategory = 'read' | 'search' | 'edit' | 'run' | 'web' | 'other';

const CATEGORIES: Record<string, ToolCategory> = {
  read_file: 'read',
  read_document: 'read',
  list_dir: 'search',
  glob: 'search',
  grep: 'search',
  write_file: 'edit',
  write_document: 'edit',
  edit_file: 'edit',
  multi_edit: 'edit',
  notebook_edit: 'edit',
  apply_patch: 'edit',
  shell: 'run',
  shell_background: 'run',
  web_fetch: 'web',
  web_search: 'web',
};

export function toolCategory(name: string): ToolCategory {
  return CATEGORIES[toolId(name)] ?? 'other';
}

/** 补丁里涉及的文件，按出现顺序 */
export function patchFiles(patch: string): string[] {
  return [...patch.matchAll(/^\*\*\* (?:Add|Update|Delete) File: (.+)$/gm)].map((m) => m[1]!.trim());
}

/** 展示表格参数时每个工作表最多几行：一次可以写几万行，批准前扫一眼用不着全部 */
const SHEET_TEXT_ROWS = 200;

/** write_document 要写进文件的内容，给人看的样子：正文原样，表格一行一行、单元格用制表符隔开 */
export function documentSource(input: ToolInput): { code: string; lang: string } | null {
  if (Array.isArray(input.sheets)) {
    const code = input.sheets
      .map(asInput)
      .map((s) => {
        const rows: unknown[] = Array.isArray(s.rows) ? s.rows : [];
        const lines = rows.slice(0, SHEET_TEXT_ROWS).map((r) => (Array.isArray(r) ? r.map((v) => (v === null ? '' : String(v))).join('\t') : ''));
        if (rows.length > SHEET_TEXT_ROWS) lines.push(`… +${rows.length - SHEET_TEXT_ROWS}`);
        return [`[${str(s.name)}]`, ...lines].join('\n');
      })
      .join('\n\n');
    return { code, lang: 'text' };
  }
  return typeof input.content === 'string' ? { code: input.content, lang: 'markdown' } : null;
}

export interface EditSegment {
  before: string;
  after: string;
  /** 替换所有出现处：片段只看得出改成什么，看不出改了几处 */
  all: boolean;
}

/** 编辑类调用改动的片段；不是编辑、或参数不完整时返回空数组 */
export function editSegments(call: Pick<ToolCallBlock, 'name' | 'input'>): EditSegment[] {
  const input = asInput(call.input);
  const segment = (v: ToolInput): EditSegment[] =>
    typeof v.old_string === 'string' && typeof v.new_string === 'string'
      ? [{ before: v.old_string, after: v.new_string, all: v.replace_all === true }]
      : [];
  switch (toolId(call.name)) {
    case 'edit_file':
      return segment(input);
    case 'multi_edit':
      return Array.isArray(input.edits) ? input.edits.flatMap((e) => segment(asInput(e))) : [];
    default:
      return [];
  }
}

export interface LineChange {
  added: number;
  removed: number;
}

/** 逐行比较的规模上限（两边行数之积）：在界面线程上算，太大就不显示数字，不能卡住滚动 */
const MAX_CELLS = 2_000_000;

function splitLines(text: string): string[] {
  if (!text) return [];
  const lines = text.split('\n');
  if (lines.at(-1) === '') lines.pop();
  return lines;
}

/** 两段文本之间增删了多少行；规模太大时返回 null */
export function diffLines(before: string, after: string): LineChange | null {
  const a = splitLines(before);
  const b = splitLines(after);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const n = endA - start;
  const m = endB - start;
  if (n * m > MAX_CELLS) return null;
  // 最长公共子序列，只留一行状态
  const row = new Uint32Array(m + 1);
  for (let i = 0; i < n; i++) {
    let diagonal = 0;
    for (let j = 1; j <= m; j++) {
      const above = row[j]!;
      row[j] = a[start + i] === b[start + j - 1] ? diagonal + 1 : Math.max(above, row[j - 1]!);
      diagonal = above;
    }
  }
  const common = row[m]!;
  return { added: m - common, removed: n - common };
}

/** 只凭调用参数算出的增删行数；参数里看不出来的（替换所有、删除文件、笔记本）返回 null，不估算 */
export function callLineChange(call: Pick<ToolCallBlock, 'name' | 'input'>): LineChange | null {
  const input = asInput(call.input);
  switch (toolId(call.name)) {
    case 'write_file':
      return typeof input.content === 'string' ? { added: splitLines(input.content).length, removed: 0 } : null;
    case 'apply_patch': {
      const patch = str(input.patch);
      if (!patch || /^\*\*\* Delete File: /m.test(patch)) return null;
      return { added: patch.match(/^\+/gm)?.length ?? 0, removed: patch.match(/^-/gm)?.length ?? 0 };
    }
    default: {
      const segments = editSegments(call);
      if (!segments.length || segments.some((s) => s.all)) return null;
      return sumChanges(segments.map((s) => diffLines(s.before, s.after)));
    }
  }
}

/** 有一项算不出来，合计就没有意义 */
export function sumChanges(list: Array<LineChange | null>): LineChange | null {
  const total: LineChange = { added: 0, removed: 0 };
  for (const c of list) {
    if (!c) return null;
    total.added += c.added;
    total.removed += c.removed;
  }
  return total;
}

/**
 * codex-style 的 apply_patch 工具。
 *
 * 补丁格式（*** Begin Patch 信封、Add/Update/Delete/Move 标记、@@ 定位行、*** End of File）
 * 以及上下文匹配策略（逐级放宽空白的模糊匹配、末尾空行重试）参照 OpenAI Codex CLI（Apache-2.0），
 * 代码为本项目独立实现。版权声明见仓库根目录 NOTICE。
 *
 * 之所以和 Codex 保持同一格式：GPT 系列模型在训练中大量见过这种补丁，照搬格式能直接获得
 * 模型的"肌肉记忆"（见 ADR 0002 §2）。
 */
import { z } from 'zod';
import { PathViolationError, summaryOf } from '@huaye/shared';
import {
  defineTool,
  textResult,
  type ToolContext,
  type ToolDescribeContext,
  type ToolOutput,
} from '@huaye/agent-core';
import type { ToolServices } from './services';

// ---------------------------------------------------------------------------
// 补丁结构
// ---------------------------------------------------------------------------

export interface PatchChunk {
  /** `@@` 后的定位行（文件中真实存在的一行，常为函数/类声明） */
  context?: string;
  /** 上下文行 + `-` 行，即文件中应当存在的原文 */
  oldLines: string[];
  /** 上下文行 + `+` 行 */
  newLines: string[];
  /**
   * 每一行的类别，按补丁顺序。模糊匹配命中时，上下文行要沿用文件里的原文而不是补丁里的写法，
   * 否则一次修改会顺带改掉上下文的缩进或行尾空白。
   */
  kinds: Array<' ' | '-' | '+'>;
  /** 带 `*** End of File`：本段必须贴着文件末尾 */
  eof: boolean;
  added: number;
  removed: number;
  /** 本段在补丁文本中的起始行号（1 起），用于报错定位 */
  line: number;
}

export type PatchOp =
  | { type: 'add'; path: string; content: string; lineCount: number; line: number }
  | { type: 'delete'; path: string; line: number }
  | { type: 'update'; path: string; movePath?: string; chunks: PatchChunk[]; line: number };

/** 消息直接面向模型：必须说明原因和下一步怎么做（ADR 0002 §3）。 */
export class PatchError extends Error {
  override name = 'PatchError';
}

/** 落盘阶段的失败：消息里自行说明了工作区是否已回滚 */
class PatchCommitError extends PatchError {
  override name = 'PatchCommitError';
}

const BEGIN = '*** Begin Patch';
const END = '*** End Patch';
const ADD = '*** Add File:';
const UPDATE = '*** Update File:';
const DELETE = '*** Delete File:';
const MOVE = '*** Move to:';
const EOF_MARK = '*** End of File';

const FORMAT_HINT = [
  '正确格式示例：',
  BEGIN,
  '*** Add File: path/new.txt',
  '+新文件内容（每行以 + 开头）',
  '*** Update File: path/old.txt',
  '@@ 可选的定位行',
  ' 上下文行（以一个空格开头）',
  '-删除的行',
  '+新增的行',
  '*** Delete File: path/unused.txt',
  END,
].join('\n');

function formatError(detail: string): PatchError {
  return new PatchError(`补丁格式错误：${detail}\n\n${FORMAT_HINT}`);
}

function isFileHeader(line: string): boolean {
  const t = line.trim();
  return t.startsWith(ADD) || t.startsWith(UPDATE) || t.startsWith(DELETE);
}

function headerPath(line: string, marker: string, lineNo: number): string {
  const p = line.trim().slice(marker.length).trim();
  if (!p) throw formatError(`第 ${lineNo} 行「${marker}」后面缺少文件路径。`);
  return p;
}

/** 统一 diff 的 `@@ -1,3 +1,4 @@ foo()` 头里只有末尾的函数名可当作定位行；模型偶尔会混用这种写法。 */
function chunkContext(header: string): string | undefined {
  let rest = header.slice(2);
  const unified = /^\s*-\d+(?:,\d+)?\s+\+\d+(?:,\d+)?\s*@@(.*)$/.exec(rest);
  if (unified) rest = unified[1] ?? '';
  const t = rest.trim();
  return t === '' ? undefined : t;
}

/**
 * 解析补丁文本。只做格式检查，不访问文件系统；任何格式问题都抛出 PatchError。
 */
export function parsePatch(text: string): PatchOp[] {
  const all = text.split(/\r?\n/);
  // 允许信封外有 heredoc / 代码块之类的包装行：模型有时会把 shell 调用形式一起发来
  const begin = all.findIndex((l) => l.trim() === BEGIN);
  if (begin === -1) throw formatError(`补丁必须以单独一行「${BEGIN}」开始。`);
  let end = -1;
  for (let i = all.length - 1; i > begin; i--) {
    if (all[i]!.trim() === END) {
      end = i;
      break;
    }
  }
  if (end === -1) throw formatError(`缺少结束行「${END}」，补丁可能被截断了，请发送完整补丁。`);

  const ops: PatchOp[] = [];
  let i = begin + 1;
  const lineNo = (idx: number) => idx + 1;

  while (i < end) {
    const line = all[i]!;
    const t = line.trim();
    if (t === '') {
      i++;
      continue;
    }

    if (t.startsWith(ADD)) {
      const at = i;
      const path = headerPath(line, ADD, lineNo(i));
      i++;
      // explicit 区分「+」开头的真实内容行和段落间的空行，末尾的空行不算文件内容
      const body: Array<{ text: string; explicit: boolean }> = [];
      while (i < end && !isFileHeader(all[i]!)) {
        const l = all[i]!;
        if (l.startsWith('+')) body.push({ text: l.slice(1), explicit: true });
        else if (l === '') body.push({ text: '', explicit: false });
        else {
          throw formatError(
            `第 ${lineNo(i)} 行「${l.slice(0, 80)}」不合法：*** Add File: ${path} 下的每一行都必须以 + 开头（空行写成单独的 +）。`,
          );
        }
        i++;
      }
      while (body.length && !body[body.length - 1]!.explicit) body.pop();
      const lines = body.map((b) => b.text);
      ops.push({
        type: 'add',
        path,
        content: lines.map((l) => l + '\n').join(''),
        lineCount: lines.length,
        line: lineNo(at),
      });
      continue;
    }

    if (t.startsWith(DELETE)) {
      const at = i;
      const path = headerPath(line, DELETE, lineNo(i));
      i++;
      while (i < end && !isFileHeader(all[i]!)) {
        const l = all[i]!;
        // 有些模型会把被删文件的内容以 - 行列出来，忽略即可，不值得为此报错
        if (l.trim() !== '' && !l.startsWith('-')) {
          throw formatError(
            `第 ${lineNo(i)} 行「${l.slice(0, 80)}」不合法：*** Delete File: ${path} 下面不需要写任何内容。`,
          );
        }
        i++;
      }
      ops.push({ type: 'delete', path, line: lineNo(at) });
      continue;
    }

    if (t.startsWith(UPDATE)) {
      const at = i;
      const path = headerPath(line, UPDATE, lineNo(i));
      i++;
      let movePath: string | undefined;
      if (i < end && all[i]!.trim().startsWith(MOVE)) {
        movePath = headerPath(all[i]!, MOVE, lineNo(i));
        i++;
      }
      const chunks: PatchChunk[] = [];
      let cur: PatchChunk | null = null;
      let afterEof = false;
      const flush = () => {
        if (!cur) return;
        if (cur.oldLines.length === 0 && cur.newLines.length === 0) {
          throw formatError(`第 ${cur.line} 行的 @@ 段落下面没有任何改动行（${path}）。`);
        }
        chunks.push(cur);
        cur = null;
      };
      while (i < end && !isFileHeader(all[i]!)) {
        const l = all[i]!;
        if (l.trim().startsWith(MOVE)) {
          throw formatError(`第 ${lineNo(i)} 行：*** Move to: 必须紧跟在 *** Update File: 行之后。`);
        }
        if (l.trim() === EOF_MARK) {
          if (!cur) throw formatError(`第 ${lineNo(i)} 行：*** End of File 之前没有任何改动行（${path}）。`);
          cur.eof = true;
          flush();
          afterEof = true;
          i++;
          continue;
        }
        if (l.startsWith('@@')) {
          flush();
          if (afterEof)
            throw formatError(
              `第 ${lineNo(i)} 行：*** End of File 表示已到文件末尾，之后不能再有 @@ 段落（${path}）。`,
            );
          const context = chunkContext(l);
          cur = {
            ...(context !== undefined ? { context } : {}),
            oldLines: [],
            newLines: [],
            kinds: [],
            eof: false,
            added: 0,
            removed: 0,
            line: lineNo(i),
          };
          i++;
          continue;
        }
        const c = l[0];
        if (l === '' || c === ' ' || c === '-' || c === '+') {
          if (afterEof) {
            if (l.trim() === '') {
              i++;
              continue;
            }
            throw formatError(`第 ${lineNo(i)} 行：*** End of File 之后不能再有改动行（${path}）。`);
          }
          // 第一段可以省略 @@（与 Codex 一致）
          cur ??= {
            oldLines: [],
            newLines: [],
            kinds: [],
            eof: false,
            added: 0,
            removed: 0,
            line: lineNo(i),
          };
          const body = l.slice(1);
          if (c === '-') {
            cur.oldLines.push(body);
            cur.kinds.push('-');
            cur.removed++;
          } else if (c === '+') {
            cur.newLines.push(body);
            cur.kinds.push('+');
            cur.added++;
          } else {
            // 空行按空的上下文行处理：模型和编辑器常把行尾的单个空格吃掉
            cur.oldLines.push(body);
            cur.newLines.push(body);
            cur.kinds.push(' ');
          }
          i++;
          continue;
        }
        throw formatError(
          `第 ${lineNo(i)} 行「${l.slice(0, 80)}」无法识别：*** Update File: ${path} 下的每一行都必须以空格（上下文）、-（删除）或 +（新增）开头，或者是 @@ 段落行。`,
        );
      }
      flush();
      if (chunks.length === 0) {
        throw formatError(
          `*** Update File: ${path} 下面没有任何改动。若只是重命名，也需要至少一个 hunk；若不需要修改请去掉这一段。`,
        );
      }
      ops.push({
        type: 'update',
        path,
        ...(movePath !== undefined ? { movePath } : {}),
        chunks,
        line: lineNo(at),
      });
      continue;
    }

    if (t === EOF_MARK)
      throw formatError(`第 ${lineNo(i)} 行：*** End of File 只能出现在 *** Update File 的 hunk 末尾。`);
    throw formatError(
      `第 ${lineNo(i)} 行「${line.slice(0, 80)}」无法识别：这里应该是 *** Add File: / *** Update File: / *** Delete File: 之一。`,
    );
  }

  if (ops.length === 0) throw formatError('补丁中没有任何文件操作。');
  return ops;
}

// ---------------------------------------------------------------------------
// 匹配与应用（纯函数，只处理已统一为 LF 的文本）
// ---------------------------------------------------------------------------

/** 用码点构造字符类：源码保持纯 ASCII，避免不可见字符被编辑器或 lint 误伤 */
function charClass(...items: Array<number | [number, number]>): RegExp {
  const ch = (c: number) => String.fromCodePoint(c);
  const body = items.map((it) => (typeof it === 'number' ? ch(it) : `${ch(it[0])}-${ch(it[1])}`)).join('');
  return new RegExp(`[${body}]`, 'g');
}

const UNICODE_PUNCT: Array<[RegExp, string]> = [
  // 各种连字符、破折号、减号
  [charClass([0x2010, 0x2015], 0x2212), '-'],
  // 弯单引号
  [charClass(0x2018, 0x2019, 0x201a, 0x201b), "'"],
  // 弯双引号
  [charClass(0x201c, 0x201d, 0x201e, 0x201f), '"'],
  // 不换行空格、各种宽度空格、全角空格
  [charClass(0x00a0, [0x2002, 0x200a], 0x202f, 0x205f, 0x3000), ' '],
];

function normalizePunct(s: string): string {
  let out = s.trim();
  for (const [re, rep] of UNICODE_PUNCT) out = out.replace(re, rep);
  return out;
}

/**
 * 模型复述上下文时最常见的偏差依次是：行尾空白、缩进、排版符号（弯引号、长破折号）。
 * 逐级放宽，越严格的级别越优先，避免宽松匹配抢先命中错误位置。
 */
const MATCHERS: Array<(a: string, b: string) => boolean> = [
  (a, b) => a === b,
  (a, b) => a.trimEnd() === b.trimEnd(),
  (a, b) => a.trim() === b.trim(),
  (a, b) => normalizePunct(a) === normalizePunct(b),
];

/** 在 lines[start..] 中查找 pattern，返回起始下标；eof 时只接受贴着文件末尾的位置。 */
export function seekSequence(lines: string[], pattern: string[], start: number, eof: boolean): number {
  if (pattern.length === 0) return start;
  if (pattern.length > lines.length) return -1;
  const last = lines.length - pattern.length;
  const from = eof ? last : start;
  if (from < start) return -1;
  for (const eq of MATCHERS) {
    for (let i = from; i <= last; i++) {
      let ok = true;
      for (let k = 0; k < pattern.length; k++) {
        if (!eq(lines[i + k]!, pattern[k]!)) {
          ok = false;
          break;
        }
      }
      if (ok) return i;
    }
  }
  return -1;
}

function quoteLines(lines: string[], max = 8): string {
  const shown = lines.slice(0, max).map((l) => `  | ${l}`);
  if (lines.length > max) shown.push(`  | …（共 ${lines.length} 行）`);
  return shown.join('\n');
}

function numberedLines(lines: string[], from: number, count: number): string {
  return lines
    .slice(from, from + count)
    .map((l, k) => `${String(from + k + 1).padStart(6)}→${l}`)
    .join('\n');
}

function hunkNotFound(
  path: string,
  n: number,
  chunk: PatchChunk,
  pattern: string[],
  lines: string[],
  cursor: number,
): PatchError {
  const parts = [
    `${path}：第 ${n} 个 hunk（补丁第 ${chunk.line} 行）与文件当前内容不匹配，找不到下面这些应当存在的行（上下文行和 - 行）：`,
    quoteLines(pattern),
  ];
  // 给出线索：用第一条非空行在全文里找锚点，帮助模型判断是顺序错了还是内容变了
  const anchorIdx = pattern.findIndex((l) => l.trim() !== '');
  const anchor = anchorIdx >= 0 ? pattern[anchorIdx]!.trim() : '';
  const hits: number[] = [];
  if (anchor) lines.forEach((l, idx) => normalizePunct(l) === normalizePunct(anchor) && hits.push(idx));
  if (chunk.eof) parts.push('该 hunk 带有 *** End of File，要求这些行位于文件末尾。');
  if (hits.length > 0) {
    const after = hits.find((h) => h - anchorIdx >= cursor);
    if (after === undefined) {
      parts.push(
        `首行「${anchor}」出现在第 ${hits[0]! + 1} 行，但在前一个 hunk 的位置之前。同一文件的多个 hunk 必须按在文件中从上到下的顺序排列。`,
      );
    } else {
      const from = Math.max(0, after - anchorIdx);
      parts.push(`首行在第 ${after + 1} 行能找到，但后续行不一致。文件该处的实际内容：`);
      parts.push(numberedLines(lines, from, Math.min(pattern.length + 2, 12)));
    }
  } else if (anchor) {
    parts.push(`文件中找不到首行「${anchor}」，文件可能已被修改，或者改错了文件。`);
  }
  parts.push(
    `请先用 read_file 重新查看 ${path} 的当前内容，按真实内容重写这个 hunk（上下文行和 - 行必须与文件逐字一致）。`,
  );
  return new PatchError(parts.join('\n'));
}

/** 生成替换内容：上下文行取文件原文（模糊匹配时补丁里的写法可能有空白差异），+ 行取补丁 */
function rebuild(
  kinds: Array<' ' | '-' | '+'>,
  newLines: string[],
  original: string[],
  at: number,
): string[] {
  const out: string[] = [];
  let oi = 0;
  let ni = 0;
  for (const k of kinds) {
    if (k === ' ') {
      out.push(original[at + oi]!);
      oi++;
      ni++;
    } else if (k === '-') {
      oi++;
    } else {
      out.push(newLines[ni]!);
      ni++;
    }
  }
  return out;
}

/**
 * 把 hunk 应用到文本上。text 必须已统一为 LF；失败抛出 PatchError。
 */
export function applyChunks(text: string, chunks: PatchChunk[], path: string): string {
  const hadTrailingNewline = text === '' || text.endsWith('\n');
  const lines = text.split('\n');
  if (lines[lines.length - 1] === '') lines.pop();

  const reps: Array<{ at: number; del: number; ins: string[] }> = [];
  let cursor = 0;
  chunks.forEach((chunk, idx) => {
    const n = idx + 1;
    if (chunk.context !== undefined) {
      const at = seekSequence(lines, [chunk.context], cursor, false);
      if (at === -1) {
        throw new PatchError(
          `${path}：第 ${n} 个 hunk（补丁第 ${chunk.line} 行）的 @@ 定位行「${chunk.context}」在文件中${cursor > 0 ? '前一个 hunk 之后的部分里' : ''}找不到。` +
            `@@ 后面必须是文件中真实存在的一行（如所在函数或类的声明），也可以只写 @@ 不带定位行。请先用 read_file 重新查看 ${path} 的当前内容。`,
        );
      }
      cursor = at + 1;
    }

    if (chunk.oldLines.length === 0) {
      // 纯新增：有定位行时插在定位行之后，否则追加到文件末尾
      const at = chunk.context !== undefined && !chunk.eof ? cursor : lines.length;
      reps.push({ at, del: 0, ins: chunk.newLines });
      cursor = at;
      return;
    }

    let { oldLines: pattern, newLines: ins, kinds } = chunk;
    let at = seekSequence(lines, pattern, cursor, chunk.eof);
    // 模型常在段末多带一个空上下文行（代表文件结尾的换行，或段落间的排版空行），去掉后重试
    if (
      at === -1 &&
      kinds[kinds.length - 1] === ' ' &&
      pattern[pattern.length - 1] === '' &&
      pattern.length > 1
    ) {
      pattern = pattern.slice(0, -1);
      ins = ins.slice(0, -1);
      kinds = kinds.slice(0, -1);
      at = seekSequence(lines, pattern, cursor, chunk.eof);
    }
    if (at === -1) throw hunkNotFound(path, n, chunk, chunk.oldLines, lines, cursor);
    reps.push({ at, del: pattern.length, ins: rebuild(kinds, ins, lines, at) });
    cursor = at + pattern.length;
  });

  // 从后往前替换，前面的下标不受影响；sort 稳定，同一位置的插入保持补丁中的先后顺序
  const ordered = reps.map((r, k) => ({ ...r, k })).sort((a, b) => a.at - b.at || a.k - b.k);
  for (let k = ordered.length - 1; k >= 0; k--) {
    const r = ordered[k]!;
    lines.splice(r.at, r.del, ...r.ins);
  }
  if (lines.length === 0) return '';
  return lines.join('\n') + (hadTrailingNewline ? '\n' : '');
}

// ---------------------------------------------------------------------------
// 文件读写：先在内存中完整演算，全部通过后再落盘
// ---------------------------------------------------------------------------

interface FileFormat {
  eol: '\n' | '\r\n';
  bom: boolean;
}

interface FileState {
  abs: string;
  /** 补丁中首次出现时的写法，用于给模型看的消息 */
  display: string;
  /** 补丁应用前的原始内容；null 表示原本不存在 */
  originalRaw: string | null;
  format: FileFormat;
  /** 演算中的当前内容（LF、无 BOM）；null 表示（将）不存在 */
  current: string | null;
}

const BOM = String.fromCharCode(0xfeff);

function detectFormat(raw: string): FileFormat {
  const crlf = raw.match(/\r\n/g)?.length ?? 0;
  const lf = (raw.match(/\n/g)?.length ?? 0) - crlf;
  return { eol: crlf > lf ? '\r\n' : '\n', bom: raw.startsWith(BOM) };
}

function normalize(raw: string): string {
  return (raw.startsWith(BOM) ? raw.slice(1) : raw).replace(/\r\n/g, '\n');
}

function serialize(text: string, fmt: FileFormat): string {
  const body = fmt.eol === '\r\n' ? text.replace(/\n/g, '\r\n') : text;
  return fmt.bom ? BOM + body : body;
}

function countLines(text: string): number {
  if (text === '') return 0;
  return text.split('\n').length - (text.endsWith('\n') ? 1 : 0);
}

/** Windows 路径不区分大小写，同一文件的不同写法要落到同一个状态上 */
function stateKey(abs: string): string {
  return /^[a-zA-Z]:[\\/]/.test(abs) || abs.startsWith('\\\\') ? abs.toLowerCase() : abs;
}

class PatchWorkspace {
  readonly files = new Map<string, FileState>();
  constructor(private readonly ctx: ToolContext<ToolServices>) {}

  async load(path: string): Promise<FileState> {
    let abs: string;
    try {
      abs = await this.ctx.fs.resolve(path, 'write');
    } catch (e) {
      if (e instanceof PathViolationError) {
        throw new PatchError(
          `${path}：${e.message}。apply_patch 只能修改工作区内允许写入的文件，请改用项目内的路径。`,
        );
      }
      throw e;
    }
    const key = stateKey(abs);
    const known = this.files.get(key);
    if (known) return known;
    const st = await this.ctx.fs.stat(abs);
    if (st?.type === 'dir')
      throw new PatchError(`${path} 是目录，不是文件。apply_patch 只能操作文件，请检查路径。`);
    let state: FileState;
    if (!st) {
      state = { abs, display: path, originalRaw: null, format: { eol: '\n', bom: false }, current: null };
    } else {
      const raw = await this.ctx.fs.readText(abs);
      if (raw.slice(0, 8000).includes('\u0000')) {
        throw new PatchError(`${path} 是二进制文件，无法用文本补丁修改。`);
      }
      state = { abs, display: path, originalRaw: raw, format: detectFormat(raw), current: normalize(raw) };
    }
    this.files.set(key, state);
    return state;
  }
}

interface OpSummary {
  code: 'A' | 'M' | 'D';
  path: string;
  movedTo?: string;
  added: number;
  removed: number;
}

async function simulate(ops: PatchOp[], ws: PatchWorkspace): Promise<OpSummary[]> {
  const out: OpSummary[] = [];
  for (const op of ops) {
    const st = await ws.load(op.path);
    if (op.type === 'add') {
      if (st.current !== null) {
        throw new PatchError(
          `${op.path} 已存在，不能用 *** Add File 创建。若要修改它，请改用 *** Update File: ${op.path} 并只写出需要改动的 hunk；` +
            `若确实要整体替换，可以在同一补丁里先 *** Delete File 再 *** Add File。`,
        );
      }
      st.current = op.content;
      out.push({ code: 'A', path: op.path, added: op.lineCount, removed: 0 });
      continue;
    }
    if (st.current === null) {
      const verb = op.type === 'delete' ? '删除' : '更新';
      throw new PatchError(
        `${op.path} 不存在，无法${verb}。` +
          (op.type === 'update' ? `若要新建文件，请改用 *** Add File: ${op.path}（每行以 + 开头）；` : '') +
          '如果路径可能写错了，请用 glob 或 list_dir 确认实际路径。',
      );
    }
    if (op.type === 'delete') {
      out.push({ code: 'D', path: op.path, added: 0, removed: countLines(st.current) });
      st.current = null;
      continue;
    }
    const next = applyChunks(st.current, op.chunks, op.path);
    const added = op.chunks.reduce((s, c) => s + c.added, 0);
    const removed = op.chunks.reduce((s, c) => s + c.removed, 0);
    if (op.movePath !== undefined) {
      const dst = await ws.load(op.movePath);
      if (dst !== st) {
        if (dst.current !== null) {
          throw new PatchError(
            `无法把 ${op.path} 移动到 ${op.movePath}：目标文件已存在。请换一个目标路径，或在同一补丁里先 *** Delete File: ${op.movePath}。`,
          );
        }
        dst.current = next;
        // 移动后的文件沿用原文件的换行风格与 BOM
        dst.format = st.format;
        st.current = null;
        out.push({ code: 'M', path: op.path, movedTo: op.movePath, added, removed });
        continue;
      }
    }
    st.current = next;
    out.push({ code: 'M', path: op.path, added, removed });
  }
  return out;
}

type Undo = () => Promise<void>;

/** 写入失败时尽量回滚已完成的步骤，让工作区回到补丁前的状态 */
async function commit(ws: PatchWorkspace, fs: ToolContext['fs']): Promise<void> {
  const states = [...ws.files.values()];
  const undo: Undo[] = [];
  // 先写后删：移动文件时目标写入失败，源文件仍在
  const writes = states.filter((s) => s.current !== null && serialize(s.current, s.format) !== s.originalRaw);
  const removes = states.filter((s) => s.current === null && s.originalRaw !== null);
  let failed: { state: FileState; error: unknown } | null = null;
  for (const s of writes) {
    try {
      await fs.writeText(s.abs, serialize(s.current!, s.format));
      const orig = s.originalRaw;
      undo.push(orig === null ? () => fs.remove(s.abs) : () => fs.writeText(s.abs, orig));
    } catch (error) {
      failed = { state: s, error };
      break;
    }
  }
  if (!failed) {
    for (const s of removes) {
      try {
        await fs.remove(s.abs);
        const orig = s.originalRaw!;
        undo.push(() => fs.writeText(s.abs, orig));
      } catch (error) {
        failed = { state: s, error };
        break;
      }
    }
  }
  if (!failed) return;

  const rollbackErrors: string[] = [];
  for (const u of undo.reverse()) {
    try {
      await u();
    } catch (e) {
      rollbackErrors.push(e instanceof Error ? e.message : String(e));
    }
  }
  const reason = failed.error instanceof Error ? failed.error.message : String(failed.error);
  throw new PatchCommitError(
    `写入 ${failed.state.display} 时失败：${reason}。` +
      (rollbackErrors.length === 0
        ? '已撤销本次补丁中已写入的其他文件，工作区保持原样。请检查文件是否被占用或只读后重试。'
        : `尝试撤销已写入的文件时也出错（${rollbackErrors.join('；')}），部分文件可能已被修改，请用 read_file 检查后再继续。`),
  );
}

function summaryLine(s: OpSummary): string {
  const target = s.movedTo !== undefined ? `${s.path} → ${s.movedTo}` : s.path;
  const counts =
    s.code === 'A' ? `+${s.added}` : s.code === 'D' ? `-${s.removed}` : `+${s.added} -${s.removed}`;
  return `${s.code} ${target}（${counts}）`;
}

// ---------------------------------------------------------------------------
// 工具定义
// ---------------------------------------------------------------------------

const MISSING_PATCH =
  '缺少 patch 参数：请把完整补丁（从 *** Begin Patch 到 *** End Patch）作为字符串放在 patch 字段中。';

/**
 * 部分模型把补丁放在 input 字段，或者（自由格式工具）直接发一个字符串，都接受。
 * 对外公布的 JSON Schema 只写 patch，见 jsonSchema。
 */
const applyPatchInput = z
  .union([z.string(), z.object({ patch: z.string().optional(), input: z.string().optional() })])
  .transform((v, ctx) => {
    const patch = typeof v === 'string' ? v : (v.patch ?? v.input);
    if (patch === undefined || patch.trim() === '') {
      ctx.issues.push({ code: 'custom', message: MISSING_PATCH, input: v });
      return z.NEVER;
    }
    return { patch };
  });

const DESCRIPTION = `用补丁新建、修改、删除或重命名文件，一次调用可以改多个文件。补丁格式：

*** Begin Patch
*** Add File: src/new.ts
+新文件的每一行都以 + 开头
*** Update File: src/app.ts
*** Move to: src/main.ts
@@ function start() {
 上下文行以一个空格开头
-要删除的行以 - 开头
+要新增的行以 + 开头
*** Delete File: src/old.ts
*** End Patch

说明：
- 路径相对项目根目录。*** Move to: 可选，表示修改的同时把文件移到新路径。
- 每处改动前后各保留约 3 行不变的上下文；上下文行和 - 行必须与文件当前内容一致。
- @@ 后面可以写所在函数或类的声明行来定位，上下文不够唯一时尤其有用；也可以只写 @@。
- 同一文件可以有多个 @@ 段，按在文件中从上到下的顺序排列。改动在文件末尾时，可在该段最后加一行 *** End of File。
- 修改前先用 read_file 查看文件当前内容。补丁会先整体校验，任何一处不匹配都不会改动任何文件。`;

function collectPaths(ops: PatchOp[]): string[] {
  const out: string[] = [];
  for (const op of ops) {
    out.push(op.path);
    if (op.type === 'update' && op.movePath !== undefined) out.push(op.movePath);
  }
  return out;
}

function describeSummary(ops: PatchOp[], files: number): ReturnType<typeof summaryOf> {
  if (files === 1 && ops.length === 1) {
    const op = ops[0]!;
    if (op.type === 'add') return summaryOf('action.patchAdd', { path: op.path });
    if (op.type === 'delete') return summaryOf('action.patchDelete', { path: op.path });
    return op.movePath !== undefined
      ? summaryOf('action.patchMove', { path: op.path, to: op.movePath })
      : summaryOf('action.patchUpdate', { path: op.path });
  }
  return summaryOf('action.patchMany', { count: files });
}

export const applyPatchTool = defineTool<{ patch: string }, ToolServices>({
  name: 'apply_patch',
  title: '应用补丁',
  description: DESCRIPTION,
  inputSchema: applyPatchInput,
  jsonSchema: {
    type: 'object',
    properties: {
      patch: { type: 'string', description: '完整补丁文本，从 *** Begin Patch 到 *** End Patch' },
    },
    required: ['patch'],
    additionalProperties: false,
  },
  kind: 'write',
  // 权限检查依赖 paths 覆盖所有会被写入或删除的文件；格式错误在这里抛出，循环会把消息原样交给模型
  describe(i, ctx: ToolDescribeContext) {
    const ops = parsePatch(i.patch);
    const seen = new Set<string>();
    const paths: string[] = [];
    for (const p of collectPaths(ops)) {
      const abs = ctx.resolvePath(p);
      const key = stateKey(abs);
      if (seen.has(key)) continue;
      seen.add(key);
      paths.push(abs);
    }
    return { tool: 'apply_patch', kind: 'write', ...describeSummary(ops, paths.length), paths };
  },
  async execute(i, ctx): Promise<ToolOutput> {
    try {
      const ops = parsePatch(i.patch);
      const ws = new PatchWorkspace(ctx);
      const summary = await simulate(ops, ws);
      if (ctx.signal.aborted) return textResult('已取消，没有修改任何文件。', true);
      await commit(ws, ctx.fs);
      // 补丁写入的文件视为"已读到最新"，之后可以直接用 edit_file 继续改；删除的文件移出记录
      for (const st of ws.files.values()) {
        if (st.current === null) ctx.readState.delete(st.abs);
        else {
          const info = await ctx.fs.stat(st.abs).catch(() => null);
          if (info) ctx.readState.set(st.abs, { mtimeMs: info.mtimeMs, size: info.size, partial: false });
        }
      }
      const files = new Set(collectPaths(ops)).size;
      return textResult(`补丁已应用（${files} 个文件）：\n${summary.map(summaryLine).join('\n')}`);
    } catch (e) {
      if (e instanceof PatchError) {
        // 落盘前的错误意味着什么都没改，明确告诉模型可以放心修正后重发
        const untouched = e instanceof PatchCommitError ? '' : '\n\n（补丁未应用，所有文件保持原样。）';
        return textResult(e.message + untouched, true);
      }
      const reason = e instanceof Error ? e.message : String(e);
      return textResult(`应用补丁时出错：${reason}。补丁未应用，请检查路径与文件状态后重试。`, true);
    }
  },
});

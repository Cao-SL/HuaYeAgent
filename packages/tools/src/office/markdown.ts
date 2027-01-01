/**
 * Markdown 的一个够用的子集，解析成树，供写 docx 和生成 HTML 共用。
 * 大体按 CommonMark + GFM 表格；有几处放宽，都是模型常写、而标准会解析成别的东西的：
 * 列表按两格缩进就算嵌套；强调符号紧挨中文和中文标点也认；表格单元格里的 <br> 算换行。
 * 不支持的语法（脚注、公式、HTML）原样当文字。
 */
import { isCjk, joinsWithoutSpace } from './text';

export type Inline =
  | { type: 'text'; text: string }
  | { type: 'code'; text: string }
  | { type: 'strong' | 'em' | 'del'; children: Inline[] }
  | { type: 'link'; href: string; children: Inline[] }
  | { type: 'image'; alt: string; src: string }
  | { type: 'break' };

export type Align = 'left' | 'center' | 'right' | null;

export type Block =
  | { type: 'heading'; level: number; children: Inline[] }
  | { type: 'paragraph'; children: Inline[] }
  | { type: 'code'; lang: string; text: string }
  | { type: 'quote'; children: Block[] }
  | { type: 'list'; ordered: boolean; start: number; items: Block[][] }
  | { type: 'table'; align: Align[]; header: Inline[][]; rows: Inline[][][] }
  | { type: 'rule' };

/** 处理树的代码是递归的，更深的引用和列表当普通文字 */
const MAX_BLOCK_DEPTH = 20;
const MAX_INLINE_DEPTH = 40;

export function parseMarkdown(source: string): Block[] {
  return parseBlocks(source.replace(/^\ufeff/, '').replace(/\r\n?/g, '\n').split('\n'), 0);
}

/** 行内元素的纯文字，用作标题、替代文字、估宽度 */
export function plainText(nodes: readonly Inline[]): string {
  return nodes
    .map((n) => {
      if (n.type === 'text' || n.type === 'code') return n.text;
      if (n.type === 'break') return '\n';
      if (n.type === 'image') return imageText(n.alt);
      return plainText(n.children);
    })
    .join('');
}

/** 两种输出都不放图片，只留这样的占位；readDocx 也用同样的写法 */
export const imageText = (alt: string): string => (alt ? `[图片：${alt}]` : '[图片]');

// ---------- 块 ----------

const isBlank = (line: string): boolean => line.trim() === '';

function indentOf(line: string): number {
  let col = 0;
  for (const c of line) {
    if (c === ' ') col++;
    else if (c === '\t') col += 4 - (col % 4);
    else break;
  }
  return col;
}

/** 去掉最多 n 列的缩进；跨过边界的制表符补成空格 */
function stripIndent(line: string, n: number): string {
  let col = 0;
  let i = 0;
  while (i < line.length && col < n) {
    if (line[i] === ' ') col++;
    else if (line[i] === '\t') col += 4 - (col % 4);
    else break;
    i++;
  }
  return ' '.repeat(Math.max(0, col - n)) + line.slice(i);
}

interface Fence {
  char: string;
  size: number;
  indent: number;
  lang: string;
}

function openFence(line: string): Fence | null {
  const m = /^\s*(`{3,}|~{3,})(.*)$/.exec(line);
  if (!m) return null;
  const info = m[2]!.trim();
  // 一行里的 ```代码``` 是行内代码
  if (m[1]![0] === '`' && info.includes('`')) return null;
  return { char: m[1]![0]!, size: m[1]!.length, indent: indentOf(line), lang: info.split(/\s/)[0] ?? '' };
}

function closesFence(line: string, fence: Fence): boolean {
  const t = line.trim();
  return t.length >= fence.size && t === fence.char.repeat(t.length);
}

function heading(line: string): { level: number; text: string } | null {
  const m = /^\s*(#{1,6})(?=\s|$)(.*)$/.exec(line);
  if (!m) return null;
  return { level: m[1]!.length, text: m[2]!.trim().replace(/(^|[ \t])#+$/, '').trim() };
}

function isRule(line: string): boolean {
  const t = line.replace(/\s/g, '');
  return t.length >= 3 && /^[-*_]$/.test(t[0]!) && t === t[0]!.repeat(t.length);
}

interface Marker {
  indent: number;
  ordered: boolean;
  /** 「.」或「)」，换了就是另一个列表；无序的不区分符号 */
  delim: string;
  start: number;
  /** 内容从第几列开始 */
  content: number;
  rest: string;
}

function listMarker(line: string): Marker | null {
  const m = /^\s*(?:[-*+]|(\d{1,9})([.)]))(?=\s|$)/.exec(line);
  if (!m || isRule(line)) return null;
  const indent = indentOf(line);
  const width = m[0].trimStart().length;
  const rest = line.slice(m[0].length);
  const gap = indentOf(rest);
  return {
    indent,
    ordered: m[1] !== undefined,
    delim: m[2] ?? '',
    start: Number(m[1] ?? 1),
    content: indent + width + (isBlank(rest) || gap > 4 ? 1 : gap),
    rest: rest.trimStart(),
  };
}

const isQuote = (line: string): boolean => /^\s*>/.test(line);

/** 这一行能不能打断前面的段落 */
function startsBlock(line: string): boolean {
  if (openFence(line) || heading(line) || isRule(line) || isQuote(line)) return true;
  const m = listMarker(line);
  // 有序列表只有从 1 开始才能打断段落，免得把「……截至\n2024. 」这样的折行当成列表
  return m !== null && m.rest !== '' && (!m.ordered || m.start === 1);
}

/** 前一行是段落的一部分时，没有缩进的下一行仍然算它的（懒续行） */
const continuesParagraph = (previous: string): boolean =>
  !isBlank(previous) && !heading(previous) && !isRule(previous) && !openFence(previous) && !/^\s*\|/.test(previous);

function parseBlocks(lines: string[], depth: number): Block[] {
  const out: Block[] = [];
  const nested = depth < MAX_BLOCK_DEPTH;
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (isBlank(line)) {
      i++;
      continue;
    }
    const fence = openFence(line);
    if (fence) {
      const body: string[] = [];
      for (i++; i < lines.length && !closesFence(lines[i]!, fence); i++) body.push(stripIndent(lines[i]!, fence.indent));
      i++;
      out.push({ type: 'code', lang: fence.lang, text: body.join('\n') });
      continue;
    }
    const h = heading(line);
    if (h) {
      out.push({ type: 'heading', level: h.level, children: parseInline(h.text) });
      i++;
      continue;
    }
    if (isRule(line)) {
      out.push({ type: 'rule' });
      i++;
      continue;
    }
    if (nested && isQuote(line)) {
      const body: string[] = [];
      for (; i < lines.length; i++) {
        const l = lines[i]!;
        if (isQuote(l)) body.push(l.replace(/^\s*> ?/, ''));
        else if (!isBlank(l) && !startsBlock(l) && continuesParagraph(body[body.length - 1]!)) body.push(l);
        else break;
      }
      out.push({ type: 'quote', children: parseBlocks(body, depth + 1) });
      continue;
    }
    const marker = nested ? listMarker(line) : null;
    if (marker) {
      const list = parseList(lines, i, marker, depth);
      out.push(list.block);
      i = list.next;
      continue;
    }
    const table = parseTable(lines, i);
    if (table) {
      out.push(table.block);
      i = table.next;
      continue;
    }
    const start = i;
    for (i++; i < lines.length; i++) {
      const l = lines[i]!;
      if (isBlank(l) || (nested ? startsBlock(l) : openFence(l)) || tableStart(lines, i)) break;
    }
    out.push({ type: 'paragraph', children: parseInline(lines.slice(start, i).join('\n').trim()) });
  }
  return out;
}

function parseList(lines: string[], from: number, first: Marker, depth: number): { block: Block; next: number } {
  const items: Block[][] = [];
  let i = from;
  let marker: Marker | null = first;
  while (marker && marker.ordered === first.ordered && marker.delim === first.delim) {
    const own: Marker = marker;
    const body: string[] = [];
    // 内容的缩进取实际用的：模型常在「1. 」下面只缩进两格
    let strip = own.content;
    let fence = openFence(own.rest);
    let previous = own.rest;
    for (i++; i < lines.length; i++) {
      const line = lines[i]!;
      if (isBlank(line)) {
        body.push('');
        previous = '';
        continue;
      }
      const indent = indentOf(line);
      if (indent >= own.indent + 2) {
        if (fence) {
          if (closesFence(line, fence)) fence = null;
        } else {
          strip = Math.min(strip, indent);
          fence = openFence(line);
        }
      } else if (fence || startsBlock(line) || listMarker(line) || !continuesParagraph(previous)) break;
      body.push(line);
      previous = line;
    }
    items.push(parseBlocks([own.rest, ...body.map((l) => stripIndent(l, strip))], depth + 1));
    marker = i < lines.length ? listMarker(lines[i]!) : null;
  }
  return { block: { type: 'list', ordered: first.ordered, start: first.start, items }, next: i };
}

function splitRow(line: string): string[] {
  const text = line.trim();
  const cells: string[] = [];
  let cell = '';
  for (let i = text.startsWith('|') ? 1 : 0; i < text.length; i++) {
    const c = text[i]!;
    if (c === '\\' && i + 1 < text.length) {
      // 转义的竖线在这一层就还原，这样行内代码里的也对
      const next = text[++i]!;
      cell += next === '|' ? '|' : c + next;
    } else if (c === '|') {
      cells.push(cell.trim());
      cell = '';
      if (i === text.length - 1) return cells;
    } else cell += c;
  }
  cells.push(cell.trim());
  return cells;
}

function tableStart(lines: string[], i: number): { header: string[]; align: Align[] } | null {
  const head = lines[i]!;
  const rule = lines[i + 1];
  if (!head.includes('|') || rule === undefined || !rule.includes('|') || !/^[\s|:-]+$/.test(rule)) return null;
  const marks = splitRow(rule);
  if (!marks.every((m) => /^:?-+:?$/.test(m))) return null;
  const header = splitRow(head);
  // 列数对不上但两行都以竖线开头的，仍然是想写表格
  if (header.length !== marks.length && !(head.trim().startsWith('|') && rule.trim().startsWith('|'))) return null;
  const align = header.map((_, c): Align => {
    const m = marks[c] ?? '';
    if (m.startsWith(':')) return m.length > 1 && m.endsWith(':') ? 'center' : 'left';
    return m.endsWith(':') ? 'right' : null;
  });
  return { header, align };
}

function parseTable(lines: string[], from: number): { block: Block; next: number } | null {
  const start = tableStart(lines, from);
  if (!start) return null;
  const rows: Inline[][][] = [];
  let i = from + 2;
  for (; i < lines.length && lines[i]!.includes('|') && !startsBlock(lines[i]!); i++) {
    const cells = splitRow(lines[i]!);
    rows.push(start.header.map((_, c) => parseInline(cells[c] ?? '', true)));
  }
  const header = start.header.map((c) => parseInline(c, true));
  return { block: { type: 'table', align: start.align, header, rows }, next: i };
}

// ---------- 行内 ----------

interface Delim {
  delim: string;
  count: number;
  canOpen: boolean;
  canClose: boolean;
  /** 原来的长度，「3 的倍数」规则要用 */
  original: number;
}
interface Done {
  node: Inline;
  depth: number;
}
type Item = Done | Delim;

interface Bracket {
  at: number;
  image: boolean;
}

const isDelim = (item: Item): item is Delim => 'delim' in item;
const isWhite = (c: string): boolean => c === '' || /\s/.test(c);
const isPunct = (c: string): boolean => /[\p{P}\p{S}]/u.test(c);
const SPECIAL = /[\\`*_~[\]!<\n]|https?:\/\//gi;
const ESCAPABLE = /[!-/:-@[-`{-~]/;

function parseInline(src: string, inCell = false): Inline[] {
  const items: Item[] = [];
  const brackets: Bracket[] = [];
  /** 已经知道后面没有这么长的反引号：不记的话，一串落单的反引号会让扫描变成平方级 */
  const unclosed = new Set<number>();
  /** 同样的道理：后面已经没有右括号时，不必再去找链接的结尾 */
  const lastParen = src.lastIndexOf(')');
  const text = (t: string): void => {
    if (t) items.push({ node: { type: 'text', text: t }, depth: 0 });
  };
  const node = (n: Inline, depth = 0): void => {
    items.push({ node: n, depth });
  };

  let pos = 0;
  while (pos < src.length) {
    SPECIAL.lastIndex = pos;
    const m = SPECIAL.exec(src);
    if (!m) {
      text(src.slice(pos));
      break;
    }
    const at = m.index;
    const c = src[at]!;
    if (c === '\n') {
      const before = src.slice(pos, at);
      const trimmed = before.trimEnd();
      text(trimmed);
      pos = at + 1;
      while (src[pos] === ' ' || src[pos] === '\t') pos++;
      if (/ {2}$/.test(before)) node({ type: 'break' });
      else {
        // 看的是两边的字，不是贴着它们的强调符号
        const left = src.slice(Math.max(0, at - 20), at).trimEnd().replace(/[*_~`]+$/, '');
        const right = src.slice(pos, pos + 20).replace(/^[*_~`]+/, '');
        if (!joinsWithoutSpace(left.slice(-1), right.slice(0, 1))) text(' ');
      }
      continue;
    }
    text(src.slice(pos, at));
    pos = at + 1;

    if (m[0].length > 1) {
      const url = /[a-z0-9]/i.test(src[at - 1] ?? '') ? '' : bareUrl(src, at);
      if (url) node({ type: 'link', href: url, children: [{ type: 'text', text: url }] }, 1);
      else text(m[0]);
      pos = at + (url || m[0]).length;
    } else if (c === '\\') {
      const next = src[pos] ?? '';
      if (next === '\n') {
        node({ type: 'break' });
        pos++;
        while (src[pos] === ' ' || src[pos] === '\t') pos++;
      } else if (ESCAPABLE.test(next)) {
        text(next);
        pos++;
      } else text('\\');
    } else if (c === '`') {
      while (src[pos] === '`') pos++;
      const size = pos - at;
      const end = unclosed.has(size) ? -1 : closingTicks(src, pos, size);
      if (end < 0) {
        unclosed.add(size);
        text(src.slice(at, pos));
      } else {
        const code = src.slice(pos, end).replace(/\n/g, ' ');
        // 首尾各有一个空格时去掉：这是为了能写出以反引号开头的代码
        node({ type: 'code', text: code.startsWith(' ') && code.endsWith(' ') && code.trim() ? code.slice(1, -1) : code });
        pos = end + size;
      }
    } else if (c === '*' || c === '_' || c === '~') {
      while (src[pos] === c) pos++;
      const item = delimiter(src, at, pos);
      if (item) items.push(item);
      else text(src.slice(at, pos));
    } else if (c === '[' || (c === '!' && src[pos] === '[')) {
      if (c === '!') pos++;
      brackets.push({ at: items.length, image: c === '!' });
      text(src.slice(at, pos));
    } else if (c === ']') {
      const open = brackets.pop();
      const dest = open && pos < lastParen ? linkTarget(src, pos) : null;
      if (!open || !dest) {
        text(']');
        continue;
      }
      pos = dest.end;
      const inner = emphasis(items.splice(open.at).slice(1));
      if (open.image) {
        node({ type: 'image', alt: plainText(inner.nodes).trim(), src: dest.href });
      } else {
        // 链接里不能再有链接：外层的方括号都不算了，里面自动识别出来的地址还原成文字
        for (let i = brackets.length - 1; i >= 0; i--) if (!brackets[i]!.image) brackets.splice(i, 1);
        node({ type: 'link', href: dest.href, children: unlink(inner.nodes) }, inner.depth + 1);
      }
    } else if (c === '<') {
      const br = inCell ? /^<br\s{0,3}\/?>/i.exec(src.slice(at, at + 10)) : null;
      const auto = /^<((?:https?:\/\/|mailto:)[^\s<>]+)>/i.exec(src.slice(at, at + 2100));
      if (br) {
        node({ type: 'break' });
        pos = at + br[0].length;
      } else if (auto) {
        node({ type: 'link', href: auto[1]!, children: [{ type: 'text', text: auto[1]! }] }, 1);
        pos = at + auto[0].length;
      } else text('<');
    } else text(c);
  }
  return emphasis(items).nodes;
}

function closingTicks(src: string, from: number, size: number): number {
  for (let i = src.indexOf('`', from); i >= 0; i = src.indexOf('`', i)) {
    const start = i;
    while (src[i] === '`') i++;
    if (i - start === size) return start;
  }
  return -1;
}

/**
 * 判断一串强调符号能不能开头、能不能收尾。标准的规则遇到中文会失灵：
 * 「**注意：**请先……」里收尾的符号前面是标点、后面是字，按标准不算收尾。所以中文标点按字看待，标点旁边是中文时也放行。
 */
function delimiter(src: string, from: number, to: number): Delim | null {
  const c = src[from]!;
  const count = to - from;
  // 单个波浪号在中文里常用来表示范围（10~20）
  if (c === '~' && count !== 2) return null;
  const before = src[from - 1] ?? '';
  const after = src[to] ?? '';
  const hardPunct = (x: string): boolean => isPunct(x) && !isCjk(x);
  const left = !isWhite(after) && (!hardPunct(after) || isWhite(before) || isPunct(before) || isCjk(before));
  const right = !isWhite(before) && (!hardPunct(before) || isWhite(after) || isPunct(after) || isCjk(after));
  const word = c === '_';
  const canOpen = left && (!word || !right || isPunct(before));
  const canClose = right && (!word || !left || isPunct(after));
  return canOpen || canClose ? { delim: c, count, original: count, canOpen, canClose } : null;
}

/** 往回找的上限：正常的文字用不到，防的是故意构造的输入 */
const OPENER_SCAN = 200;

/** 把强调符号配对，收成嵌套的节点；配不上的还原成文字 */
function emphasis(items: readonly Item[]): { nodes: Inline[]; depth: number } {
  const out: Item[] = [];
  const openers: Record<string, number[]> = { '*': [], _: [], '~': [] };
  for (const item of items) {
    if (!isDelim(item)) {
      out.push(item);
      continue;
    }
    const closer = { ...item };
    const stack = openers[closer.delim]!;
    while (closer.canClose && closer.count > 0) {
      let s = stack.length - 1;
      const stop = Math.max(0, stack.length - OPENER_SCAN);
      for (; s >= stop; s--) {
        const o = out[stack[s]!] as Delim;
        const oddMatch =
          (o.canClose || closer.canOpen) &&
          (o.original + closer.original) % 3 === 0 &&
          !(o.original % 3 === 0 && closer.original % 3 === 0);
        if (!oddMatch || closer.delim === '~') break;
      }
      if (s < stop) break;
      const at = stack[s]!;
      const opener = out[at] as Delim;
      const used = opener.count >= 2 && closer.count >= 2 ? 2 : 1;
      const inner = settle(out.splice(at + 1));
      for (const list of Object.values(openers)) while (list.length && list[list.length - 1]! > at) list.pop();
      opener.count -= used;
      closer.count -= used;
      if (opener.count === 0) {
        out.pop();
        stack.pop();
      }
      if (inner.depth >= MAX_INLINE_DEPTH) {
        for (const n of inner.nodes) out.push({ node: n, depth: inner.depth });
      } else {
        const type = closer.delim === '~' ? 'del' : used === 2 ? 'strong' : 'em';
        out.push({ node: { type, children: inner.nodes }, depth: inner.depth + 1 });
      }
    }
    if (closer.count === 0) continue;
    if (closer.canOpen) {
      stack.push(out.length);
      out.push(closer);
    } else out.push({ node: { type: 'text', text: closer.delim.repeat(closer.count) }, depth: 0 });
  }
  return settle(out);
}

/** 没配上的符号变成文字，相邻的文字合并 */
function settle(items: readonly Item[]): { nodes: Inline[]; depth: number } {
  const nodes: Inline[] = [];
  let depth = 0;
  for (const item of items) {
    const n: Inline = isDelim(item) ? { type: 'text', text: item.delim.repeat(item.count) } : item.node;
    if (!isDelim(item)) depth = Math.max(depth, item.depth);
    const last = nodes[nodes.length - 1];
    if (n.type === 'text' && last?.type === 'text') nodes[nodes.length - 1] = { type: 'text', text: last.text + n.text };
    else nodes.push(n);
  }
  return { nodes, depth };
}

function unlink(nodes: readonly Inline[]): Inline[] {
  return nodes.flatMap((n): Inline[] => {
    if (n.type === 'link') return unlink(n.children);
    return 'children' in n ? [{ ...n, children: unlink(n.children) }] : [n];
  });
}

/** 裸地址到哪里为止：空白、中文标点、Markdown 的符号；末尾的标点不算在内 */
function bareUrl(src: string, at: number): string {
  const head = /^https?:\/\/[a-z0-9][\w.\-:@]*(?:[/?#][^\s<>[\]`|"\u2018-\u201d\u2026\u3001-\u3011\uff01-\uff0f\uff1a-\uff20\uff3b-\uff40\uff5b-\uff65]*)?/i.exec(
    src.slice(at, at + 2000),
  );
  if (!head) return '';
  let url = head[0].split(/\*\*|~~/)[0]!;
  for (;;) {
    const last = url[url.length - 1]!;
    if (/[?!.,:;*_~'\\]/.test(last)) url = url.slice(0, -1);
    else if (last === ')' && url.split(')').length > url.split('(').length) url = url.slice(0, -1);
    else return /^https?:\/\/./i.test(url) ? url : '';
  }
}

/** 「](」后面的地址和标题；不合语法返回 null。长度设上限，免得一串不完整的链接反复扫到结尾 */
function linkTarget(src: string, at: number): { href: string; end: number } | null {
  if (src[at] !== '(') return null;
  let i = at + 1;
  const skip = (): void => {
    while (i < src.length && /\s/.test(src[i]!)) i++;
  };
  skip();
  let href = '';
  if (src[i] === '<') {
    const m = /^<([^<>\n]*)>/.exec(src.slice(i, i + 4000));
    if (!m) return null;
    href = m[1]!;
    i += m[0].length;
  } else {
    let depth = 0;
    const limit = Math.min(src.length, i + 2000);
    for (; i < limit; i++) {
      const c = src[i]!;
      if (/\s/.test(c)) break;
      if (c === '\\' && ESCAPABLE.test(src[i + 1] ?? '')) {
        href += src[++i]!;
        continue;
      }
      if (c === '(') depth++;
      else if (c === ')' && depth-- === 0) break;
      href += c;
    }
  }
  const gap = i;
  skip();
  if (i > gap && src[i] !== ')') {
    const title = /^(?:"[^"]*"|'[^']*'|\([^()]*\))\s*/.exec(src.slice(i, i + 1000));
    if (!title) return null;
    i += title[0].length;
  }
  return src[i] === ')' ? { href, end: i + 1 } : null;
}

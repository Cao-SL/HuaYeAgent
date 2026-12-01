/**
 * 流式 Markdown 的增量修补。
 *
 * 模型逐 token 输出时，文本经常停在「半个语法」上：代码围栏只开了头、粗体只有左边的 **、
 * $$ 公式块没结束……直接渲染会让后续内容整体变成代码/公式，等闭合符号到达时再跳回来，
 * 视觉上就是剧烈闪烁。这里在渲染前临时补齐闭合符号（不修改原始消息）。
 */

interface FenceState {
  char: '`' | '~';
  len: number;
  indent: string;
}

const FENCE_OPEN_RE = /^(\s*)(`{3,}|~{3,})(.*)$/;
const LIST_ITEM_RE = /^\s*(?:[-*+]|\d{1,9}[.)])\s/;
const HEADING_RE = /^\s{0,3}#{1,6}(?:\s|$)/;

function matchFenceOpen(line: string): FenceState | null {
  const m = FENCE_OPEN_RE.exec(line);
  if (!m) return null;
  const indent = m[1] ?? '';
  const marker = m[2] ?? '';
  const info = m[3] ?? '';
  const char = marker[0] === '~' ? '~' : '`';
  // 反引号围栏的 info string 不能再含反引号（否则是行内代码）
  if (char === '`' && info.includes('`')) return null;
  return { char, len: marker.length, indent };
}

function isFenceClose(line: string, fence: FenceState): boolean {
  const trimmed = line.trim();
  if (trimmed.length < fence.len) return false;
  for (const c of trimmed) if (c !== fence.char) return false;
  return true;
}

/** 行首 $$ 是否开启了一个未在同一行闭合的公式块 */
function opensMathBlock(trimmed: string): boolean {
  if (!trimmed.startsWith('$$')) return false;
  const rest = trimmed.slice(2);
  return !rest.includes('$$');
}

interface ScanResult {
  fence: FenceState | null;
  mathOpen: boolean;
  /** 最后一个「行内块」（段落 / 列表项 / 表格行 / 标题）起始行号 */
  tailStart: number;
  lines: string[];
}

function scan(text: string): ScanResult {
  const lines = text.split('\n');
  let fence: FenceState | null = null;
  let mathOpen = false;
  let tailStart = 0;
  let prevHeading = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? '';
    if (fence) {
      if (isFenceClose(line, fence)) {
        fence = null;
        tailStart = i + 1;
      }
      continue;
    }
    const trimmed = line.trim();
    if (mathOpen) {
      if (trimmed.endsWith('$$')) {
        mathOpen = false;
        tailStart = i + 1;
      }
      continue;
    }
    const open = matchFenceOpen(line);
    if (open) {
      fence = open;
      tailStart = i + 1;
      continue;
    }
    if (opensMathBlock(trimmed)) {
      mathOpen = true;
      tailStart = i + 1;
      continue;
    }
    if (trimmed === '' || prevHeading) tailStart = trimmed === '' ? i + 1 : i;
    prevHeading = false;
    if (LIST_ITEM_RE.test(line) || trimmed.startsWith('|')) tailStart = i;
    if (HEADING_RE.test(line)) {
      tailStart = i;
      prevHeading = true;
    }
  }
  return { fence, mathOpen, tailStart, lines };
}

interface OpenToken {
  pos: number;
  token: string;
}

/** 修补最后一个段落里的行内语法：行内代码、粗体、删除线、未完成的链接/图片。 */
function closeInline(tail: string): string {
  let codeOpen: OpenToken | null = null;
  const bold: OpenToken[] = [];
  const strike: OpenToken[] = [];

  let i = 0;
  while (i < tail.length) {
    const c = tail[i];
    if (c === '\\' && !codeOpen) {
      i += 2;
      continue;
    }
    if (c === '`') {
      let j = i;
      while (tail[j] === '`') j++;
      const run = tail.slice(i, j);
      if (!codeOpen) codeOpen = { pos: i, token: run };
      else if (codeOpen.token.length === run.length) codeOpen = null;
      i = j;
      continue;
    }
    if (codeOpen) {
      i++;
      continue;
    }
    if (c === '*') {
      let j = i;
      while (tail[j] === '*') j++;
      const len = j - i;
      // 单个 * 可能是列表符号或斜体，误判代价大，不处理
      if (len === 2 || len === 3) {
        if (bold.length > 0) bold.pop();
        else bold.push({ pos: i, token: tail.slice(i, j) });
      }
      i = j;
      continue;
    }
    if (c === '~') {
      let j = i;
      while (tail[j] === '~') j++;
      if (j - i === 2) {
        if (strike.length > 0) strike.pop();
        else strike.push({ pos: i, token: '~~' });
      }
      i = j;
      continue;
    }
    i++;
  }

  let out = tail;
  const open: OpenToken[] = [...bold, ...strike];
  if (codeOpen) open.push(codeOpen);
  open.sort((a, b) => b.pos - a.pos);

  // 停在末尾、后面还没有任何内容的开标记直接去掉：补成 `****` 之类反而更难看
  while (open.length > 0) {
    const last = open[0];
    if (!last) break;
    if (out.slice(last.pos + last.token.length).trim() !== '') break;
    out = out.slice(0, last.pos) + out.slice(last.pos + last.token.length);
    open.shift();
  }

  if (!codeOpen || !open.includes(codeOpen)) {
    // 未完成的图片直接隐藏，未完成的链接只显示文字，避免裸 URL 一闪而过
    out = out.replace(/!\[[^\]\n]*\]\([^)\n]*$/, '').replace(/\[([^\]\n]*)\]\([^)\n]*$/, '$1');
  }

  if (open.length === 0) return out;
  const m = /\s*$/.exec(out);
  const trailing = m ? m[0] : '';
  const body = out.slice(0, out.length - trailing.length);
  // 行内代码内部的空白要保留；粗体闭合符号前不能有空白，所以插在尾部空白之前
  const closers = open.map((t) => t.token).join('');
  return codeOpen && open[0] === codeOpen ? out + closers : body + closers + trailing;
}

/**
 * 补全流式文本中未闭合的 Markdown 结构，仅用于渲染。
 * 处理：代码围栏（``` / ~~~）、$$ 公式块、行内代码、粗体、删除线、未完成的链接与图片。
 */
export function closeOpenMarkdown(text: string): string {
  if (!text) return text;
  const { fence, mathOpen, tailStart, lines } = scan(text);
  const sep = text.endsWith('\n') ? '' : '\n';
  if (fence) return `${text}${sep}${fence.indent}${fence.char.repeat(fence.len)}`;
  if (mathOpen) return `${text}${sep}$$`;
  if (tailStart >= lines.length) return text;
  const head = lines.slice(0, tailStart).join('\n');
  const tail = lines.slice(tailStart).join('\n');
  const fixed = closeInline(tail);
  if (fixed === tail) return text;
  return tailStart > 0 ? `${head}\n${fixed}` : fixed;
}

/** 文本末尾是否停在一个未闭合的代码围栏里（用于判断最后一个代码块是否仍在流式输出）。 */
export function hasUnclosedFence(text: string): boolean {
  return scan(text).fence !== null;
}

/**
 * 把模型常用的 \( \) 与 \[ \] 数学定界符转换为 remark-math 支持的 $ / $$。
 * 代码围栏与行内代码中的内容保持原样。
 */
export function normalizeMathDelimiters(text: string): string {
  if (!text.includes('\\(') && !text.includes('\\[')) return text;
  const lines = text.split('\n');
  let fence: FenceState | null = null;
  const out: string[] = [];
  for (const line of lines) {
    if (fence) {
      if (isFenceClose(line, fence)) fence = null;
      out.push(line);
      continue;
    }
    const open = matchFenceOpen(line);
    if (open) {
      fence = open;
      out.push(line);
      continue;
    }
    // 按行内代码切分，只转换代码以外的片段
    const parts = line.split(/(`+[^`]*`+)/);
    out.push(
      parts
        .map((part, idx) =>
          idx % 2 === 1
            ? part
            : part
                .replace(/\\\[/g, '$$$$')
                .replace(/\\\]/g, '$$$$')
                .replace(/\\\(\s*/g, '$$')
                .replace(/\s*\\\)/g, '$$'),
        )
        .join(''),
    );
  }
  return out.join('\n');
}

const REFERENCE_DEF_RE = /^\s{0,3}\[[^\]\n]+\]:\s/m;

/**
 * 把 Markdown 拆成顶层块，供逐块 memo 渲染：流式时只有最后一块在变化，前面的块不重渲染。
 * 规则：围栏代码与 $$ 公式块内部不拆；空行后若是缩进内容或同一列表的后续项则继续同一块；
 * 含引用式链接/脚注定义时不拆（定义与引用必须在同一棵语法树中）。
 */
export function splitMarkdownBlocks(text: string): string[] {
  if (!text) return [];
  if (REFERENCE_DEF_RE.test(text)) return [text];

  const lines = text.split('\n');
  const blocks: string[] = [];
  let current: string[] = [];
  let currentIsList = false;
  let pendingBlank = 0;
  let fence: FenceState | null = null;
  let mathOpen = false;

  const flush = () => {
    if (current.length > 0) blocks.push(current.join('\n'));
    current = [];
    currentIsList = false;
  };

  for (const line of lines) {
    if (fence) {
      current.push(line);
      if (isFenceClose(line, fence)) fence = null;
      continue;
    }
    if (mathOpen) {
      current.push(line);
      if (line.trim().endsWith('$$')) mathOpen = false;
      continue;
    }
    const trimmed = line.trim();
    if (trimmed === '') {
      if (current.length > 0) pendingBlank++;
      continue;
    }

    if (pendingBlank > 0) {
      const indented = /^\s/.test(line);
      const continuesList = currentIsList && LIST_ITEM_RE.test(line);
      if (indented || continuesList) {
        for (let k = 0; k < pendingBlank; k++) current.push('');
      } else {
        flush();
      }
      pendingBlank = 0;
    }

    if (current.length === 0) currentIsList = LIST_ITEM_RE.test(line);
    current.push(line);

    const open = matchFenceOpen(line);
    if (open) fence = open;
    else if (opensMathBlock(trimmed)) mathOpen = true;
  }
  flush();
  return blocks;
}

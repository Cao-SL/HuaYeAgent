/**
 * .docx → Markdown。正文逐个取出块来转换，不把整份文档先建成树：长文档能省很多内存，够了字数也能提前停。
 * 文件来自 Word、WPS、LibreOffice、Google 等，写法各有差异，看不懂的元素一律跳过。
 */
import { DocumentError } from './errors';
import { imageText } from './markdown';
import { child, elements, parseXml, readElement, textOf, XmlScanner, type XmlNode } from './xml';
import { openPackage, relTarget, type OfficePackage, type Relationship } from './zip';
import type { ReadDocxOptions } from './index';

// ---------- 样式和编号 ----------

interface Style {
  name: string;
  basedOn?: string;
  /** 段落的大纲级别，0 是一级标题，9 是正文 */
  outline?: number;
  numId?: string;
  level?: number;
  bold?: boolean;
  italic?: boolean;
  strike?: boolean;
}

interface Level {
  format: string;
  start: number;
}

interface NumberingInstance {
  abstractId: string;
  /** 这个实例第一次用到某一级时，从几重新开始 */
  overrides: Map<number, number>;
}

const num = (value: string | undefined): number | undefined => {
  const n = value === undefined ? NaN : parseInt(value, 10);
  return Number.isFinite(n) ? n : undefined;
};

/** <w:b/> 是开，<w:b w:val="0"/> 是关，没有这个元素是沿用样式的 */
function toggle(props: XmlNode | undefined, name: string): boolean | undefined {
  const el = child(props, name);
  return el ? !/^(0|false|off|none)$/i.test(el.attrs.val ?? '') : undefined;
}

class Styles {
  private readonly map = new Map<string, Style>();

  constructor(xml: string | null) {
    for (const el of elements(xml ? parseXml(xml) : null)) {
      const id = el.attrs.styleId;
      if (el.name !== 'style' || !id) continue;
      const pPr = child(el, 'pPr');
      const rPr = child(el, 'rPr');
      const numPr = child(pPr, 'numPr');
      this.map.set(id, {
        name: child(el, 'name')?.attrs.val ?? id,
        basedOn: child(el, 'basedOn')?.attrs.val,
        outline: num(child(pPr, 'outlineLvl')?.attrs.val),
        numId: child(numPr, 'numId')?.attrs.val,
        level: num(child(numPr, 'ilvl')?.attrs.val),
        bold: toggle(rPr, 'b'),
        italic: toggle(rPr, 'i'),
        strike: toggle(rPr, 'strike'),
      });
    }
  }

  /** 从这个样式沿「基于」往上找，返回第一个有结果的 */
  find<T>(id: string | undefined, pick: (s: Style) => T | undefined): T | undefined {
    const seen = new Set<string>();
    for (let at = id; at !== undefined && !seen.has(at); at = this.map.get(at)?.basedOn) {
      seen.add(at);
      // 样式表缺失或不全时，只能拿样式 ID 当名字用
      const found = pick(this.map.get(at) ?? { name: at });
      if (found !== undefined) return found;
    }
    return undefined;
  }

  /** 标题是几级（从 1 开始）；不是标题返回 0 */
  heading(id: string | undefined): number {
    return (
      this.find(id, (s) => {
        // 看名字而不是 ID：中文版和 WPS 的样式 ID 常常只是数字。大纲级别兜底，自定义的标题样式靠它认
        const m = /^(?:heading|标题)\s*([1-9])$/i.exec(s.name.trim());
        if (m) return Number(m[1]);
        if (/^(title|标题)$/i.test(s.name.trim())) return 1;
        return s.outline === undefined ? undefined : s.outline < 9 ? s.outline + 1 : 0;
      }) ?? 0
    );
  }

  is(id: string | undefined, pattern: RegExp): boolean {
    return this.find(id, (s) => pattern.test(s.name) || undefined) ?? false;
  }
}

const CODE_STYLE = /\bcode\b|verbatim|preformatted|预设格式|代码/i;
const QUOTE_STYLE = /^(intense )?quote$|^block ?(text|quote)$|^(明显)?引用$/i;
const TOC_STYLE = /^(toc|目录)\s*\d$/i;

class Numbering {
  private readonly abstracts = new Map<string, Map<number, Level>>();
  private readonly instances = new Map<string, NumberingInstance>();
  /** 计数按抽象编号共用：复制出来的列表常常换了实例，但号是接着往下编的 */
  private readonly counters = new Map<string, number[]>();
  private readonly used = new Set<string>();

  constructor(xml: string | null, styles: Styles) {
    const styleLinks = new Map<string, string>();
    const pending: Array<[id: string, style: string]> = [];
    for (const el of elements(xml ? parseXml(xml) : null)) {
      const id = el.name === 'abstractNum' ? el.attrs.abstractNumId : el.attrs.numId;
      if (id === undefined) continue;
      if (el.name === 'abstractNum') {
        const levels = new Map<number, Level>();
        for (const lvl of elements(el)) {
          if (lvl.name !== 'lvl') continue;
          levels.set(num(lvl.attrs.ilvl) ?? 0, {
            format: child(lvl, 'numFmt')?.attrs.val ?? 'decimal',
            start: num(child(lvl, 'start')?.attrs.val) ?? 1,
          });
        }
        this.abstracts.set(id, levels);
        const own = child(el, 'styleLink')?.attrs.val;
        if (own) styleLinks.set(own, id);
        const other = child(el, 'numStyleLink')?.attrs.val;
        if (other && !levels.size) pending.push([id, other]);
      } else if (el.name === 'num') {
        const overrides = new Map<number, number>();
        for (const o of elements(el)) {
          const start = num(child(o, 'startOverride')?.attrs.val);
          if (o.name === 'lvlOverride' && start !== undefined) overrides.set(num(o.attrs.ilvl) ?? 0, start);
        }
        this.instances.set(id, { abstractId: child(el, 'abstractNumId')?.attrs.val ?? '', overrides });
      }
    }
    // 有的抽象编号只是指向一个列表样式，真正的定义在另一个抽象编号里
    for (const [id, style] of pending) {
      const numId = styles.find(style, (s) => s.numId);
      const target = styleLinks.get(style) ?? (numId ? this.instances.get(numId)?.abstractId : undefined);
      const levels = target === undefined ? undefined : this.abstracts.get(target);
      if (levels) this.abstracts.set(id, levels);
    }
  }

  /** 列表项前面的记号；不是列表（或者编号设成了「无」）返回 null */
  marker(numId: string, level: number): string | null {
    const instance = this.instances.get(numId);
    if (numId === '0' || !instance) return null;
    const levels = this.abstracts.get(instance.abstractId);
    const format = levels?.get(level)?.format ?? 'bullet';
    if (format === 'none') return null;
    if (format === 'bullet') return '-';
    let counter = this.counters.get(instance.abstractId);
    if (!counter) this.counters.set(instance.abstractId, (counter = []));
    const key = `${numId}/${level}`;
    const restart = this.used.has(key) ? undefined : instance.overrides.get(level);
    this.used.add(key);
    counter[level] = restart ?? (counter[level] === undefined ? (levels?.get(level)?.start ?? 1) : counter[level]! + 1);
    counter.length = level + 1;
    return `${counter[level]}.`;
  }
}

// ---------- 行内 ----------

interface Format {
  bold?: boolean;
  italic?: boolean;
  strike?: boolean;
  code?: boolean;
  href?: string;
}

interface Segment extends Format {
  text: string;
  /** 已经是 Markdown（脚注的记号、图片的占位），不再转义 */
  raw?: boolean;
}

/** 复杂域：begin 和 separate 之间是指令，separate 和 end 之间是显示出来的结果 */
interface Field {
  instruction: string;
  result: boolean;
}

const fieldLink = (instruction: string): string | undefined => /^\s*HYPERLINK\s+"([^"]+)"/i.exec(instruction)?.[1];

const safeHref = (href: string | undefined): string | undefined =>
  href && !/^\s*(javascript|vbscript|data):/i.test(href) ? href : undefined;

function escapeInline(text: string): string {
  return (
    text
      // 后面跟着标点的反斜杠才有特殊含义，Windows 路径里的不动
      .replace(/\\(?=[!-/:-@[-`{-~]|$)/g, '\\\\')
      .replace(/`|(?<!\s)\*|\*(?!\s)/g, '\\$&')
      // 单词中间的下划线没有特殊含义；连着三个以上的是填空的横线，逐个转义会满篇反斜杠
      .replace(/(?<![\p{L}\p{N}_])__?(?=[^\s_])|(?<=[^\s_])__?(?![\p{L}\p{N}_])/gu, (m) => m.replace(/_/g, '\\_'))
      .replace(/~~/g, '\\~~')
      .replace(/\]\(/g, ']\\(')
      .replace(/<(?=[a-z/!?])/gi, '\\<')
      .replace(/&(?=#?\w+;)/g, '\\&')
      // 界面上两个 $ 之间会被当成公式
      .replace(/\$(?=[^$\n]*\$)|(?<=\$[^$\n]*)\$/g, '\\$')
  );
}

/** 行首会被当成标题、列表、引用、分隔线的写法 */
function escapeLineStart(line: string): string {
  return line
    .replace(/^(#{1,6}|[-+*]|={3,}|-{3,}|_{3,})(?=\s|$)|^>/, '\\$&')
    .replace(/^(\d{1,9})([.)])(?=\s|$)/, '$1\\$2');
}

const codeSpan = (text: string): string => {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((t) => t.length));
  const ticks = '`'.repeat(longest + 1);
  const pad = text.startsWith('`') || text.endsWith('`') ? ' ' : '';
  return `${ticks}${pad}${text}${pad}${ticks}`;
};

function link(text: string, href: string): string {
  const url = href.replace(/\s/g, (c) => encodeURIComponent(c)).replace(/[<>]/g, encodeURIComponent);
  if (text === url && /^(https?:\/\/|mailto:)/i.test(url)) return `<${url}>`;
  const balanced = url.split('(').length === url.split(')').length;
  return `[${text}](${balanced ? url : url.replace(/\(/g, '%28').replace(/\)/g, '%29')})`;
}

const MARKS = [
  ['href', ''],
  ['bold', '**'],
  ['italic', '*'],
  ['strike', '~~'],
] as const;

/**
 * 把内容用记号包起来。首尾的空格挪到外面，否则不算强调；紧挨着正文的中文标点也挪出去：
 * 「**注意：**请」按标准的规则解析不出加粗，界面上会露出星号。
 */
function wrap(inner: string, mark: string, before: string, after: string): string {
  let [lead, core, tail] = splitEdge(inner, /^\s*/, /\s*$/);
  if (!tail && after && !/[\s\p{P}]/u.test(after)) {
    const [, c, t] = splitEdge(core, /^/, /[，。、；：！？）】》」』”’…—]*$/);
    [core, tail] = [c, t];
  }
  if (!lead && before && !/[\s\p{P}]/u.test(before)) {
    const [l, c] = splitEdge(core, /^[（【《「『“‘]*/, /$/);
    [lead, core] = [l, c];
  }
  return core ? `${lead}${mark}${core}${mark}${tail}` : inner;
}

function splitEdge(text: string, head: RegExp, tail: RegExp): [string, string, string] {
  const lead = head.exec(text)?.[0] ?? '';
  const rest = text.slice(lead.length);
  const end = tail.exec(rest)?.[0] ?? '';
  return [lead, rest.slice(0, rest.length - end.length), end];
}

const sameFormat = (a: Format, b: Format): boolean =>
  MARKS.every(([k]) => (a[k] || undefined) === (b[k] || undefined)) && !a.code === !b.code;

/** 合并格式相同的片段。Word 会因为拼写检查、多次编辑把一句话切成很多段 */
function mergeSegments(segments: readonly Segment[]): Segment[] {
  const out: Segment[] = [];
  segments.forEach((seg, i) => {
    if (!seg.text) return;
    let s = seg;
    if (!seg.raw && !seg.text.trim()) {
      // 空白没有格式可言：两边一样就随两边，不一样就当普通文字
      const prev = out[out.length - 1];
      const next = segments.slice(i + 1, i + 4).find((n) => n.text.trim());
      s = prev && next && sameFormat(prev, next) ? { ...prev, raw: undefined, text: seg.text } : { text: seg.text };
    }
    const last = out[out.length - 1];
    if (last && !last.raw === !s.raw && sameFormat(last, s)) out[out.length - 1] = { ...last, text: last.text + s.text };
    else out.push(s);
  });
  return out;
}

/** 从第 k 种格式往里，一层一层地套记号。每一层都挑延续最长的格式放在外面，记号才不会交错 */
function renderSegments(segments: readonly Segment[], done: ReadonlySet<string>, before = '', after = ''): string {
  let out = '';
  let i = 0;
  while (i < segments.length) {
    const seg = segments[i]!;
    let best: (typeof MARKS)[number] | undefined;
    let end = i + 1;
    for (const mark of MARKS) {
      const [key] = mark;
      if (!seg[key] || done.has(key)) continue;
      let j = i + 1;
      while (j < segments.length && segments[j]![key] === seg[key]) j++;
      if (!best || j > end) [best, end] = [mark, j];
      if (key === 'href') break;
    }
    const prev = out.slice(-1) || before;
    if (!best) {
      out += seg.raw ? seg.text : seg.code ? codeSpan(seg.text) : escapeInline(seg.text);
    } else {
      const next = segments[end]?.text[0] ?? after;
      const inner = renderSegments(segments.slice(i, end), new Set([...done, best[0]]));
      if (best[0] === 'href') {
        const [lead, core, tail] = splitEdge(inner, /^\s*/, /\s*$/);
        out += core ? `${lead}${link(core, seg.href!)}${tail}` : inner;
      } else out += wrap(inner, best[1], prev, next);
    }
    i = end;
  }
  return out;
}

// ---------- 块 ----------

interface OutBlock {
  kind: 'text' | 'heading' | 'item' | 'quote' | 'code' | 'table' | 'rule';
  text: string;
}

/** 块与块之间空一行；列表项之间不空，连着的引用留在同一个引用里 */
function joinBlocks(blocks: readonly OutBlock[]): string {
  let out = '';
  blocks.forEach((b, i) => {
    const prev = blocks[i - 1];
    if (prev) out += prev.kind === 'item' && b.kind === 'item' ? '\n' : prev.kind === 'quote' && b.kind === 'quote' ? '\n>\n' : '\n\n';
    out += b.kind === 'code' ? fenced(b.text) : b.text;
  });
  return out;
}

function fenced(text: string): string {
  const longest = Math.max(2, ...(text.match(/`{3,}/g) ?? []).map((t) => t.length));
  const ticks = '`'.repeat(longest + 1);
  return `${ticks}\n${text}\n${ticks}`;
}

/** 表格横向合并的格子补多少空格：坏文件里可能写着很大的数 */
const MAX_SPAN = 200;
const MAX_ALT = 200;

/** 10⁵ 丢了上标会变成 105，能换成 Unicode 上下标字符的就换 */
const SCRIPTS = { superscript: '⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻⁼⁽⁾', subscript: '₀₁₂₃₄₅₆₇₈₉₊₋₌₍₎' } as const;

function script(text: string, align: string | undefined): string {
  if (align !== 'superscript' && align !== 'subscript') return text;
  const at = [...text].map((c) => '0123456789+-=()'.indexOf(c === '−' ? '-' : c));
  return at.every((i) => i >= 0) ? at.map((i) => SCRIPTS[align][i]).join('') : text;
}

/** 这些里面的内容不要：属性、删掉的文字、批注 */
const SKIP = new Set(['pPr', 'rPr', 'del', 'moveFrom', 'sdtPr', 'sdtEndPr', 'instrText', 'delText', 'delInstrText', 'rt', 'tblPr', 'tblGrid', 'sectPr', 'annotation']);

interface Note {
  node: XmlNode;
  /** 注在自己的部件里，里面的链接查的是那个部件的关系表 */
  rels: Map<string, Relationship>;
}

class DocxReader {
  private readonly noteLabels: Array<{ label: number; note: Note | undefined }> = [];
  /** 各级列表的内容从第几列开始，下一级要缩进到这里才算嵌套 */
  private columns: number[] = [];
  private fields: Field[] = [];
  /** 单元格里的行首没有特殊含义，不用转义（「-」「1.」在表格里很常见） */
  private inCell = false;

  constructor(
    private readonly styles: Styles,
    private readonly numbering: Numbering,
    private rels: Map<string, Relationship>,
    private readonly notes: Map<string, Note>,
  ) {}

  blocks(nodes: readonly XmlNode[], out: OutBlock[]): void {
    for (const node of nodes) {
      if (node.name === 'p') this.paragraph(node, out);
      else if (node.name === 'tbl') this.table(node, out);
      else if (node.name === 'AlternateContent') this.blocks(elements(child(node, 'Choice') ?? child(node, 'Fallback')), out);
      // 目录只是把标题重复一遍，不要
      else if (node.name === 'sdt' && isToc(node)) continue;
      else if (!SKIP.has(node.name)) this.blocks(elements(node), out);
    }
  }

  private paragraph(p: XmlNode, out: OutBlock[]): void {
    const props = child(p, 'pPr');
    const style = child(props, 'pStyle')?.attrs.val;
    if (this.styles.is(style, TOC_STYLE)) return;
    // 域基本都在一段之内；不清掉的话，少写一个结束标记就会把后面的正文全当成指令
    this.fields = [];
    const { segments, boxes } = this.segments(p);
    const push = (kind: OutBlock['kind'], text: string): void => {
      if (kind !== 'item') this.columns = [];
      out.push({ kind, text });
    };

    if (this.styles.is(style, CODE_STYLE)) {
      const text = segments.map((s) => s.text).join('');
      const last = out[out.length - 1];
      // 别的软件里一行代码是一个段落，要并回一个代码块
      if (last?.kind === 'code') last.text += `\n${text}`;
      else push('code', text);
    } else {
      const direct = num(child(props, 'outlineLvl')?.attrs.val);
      const level = direct === undefined ? this.styles.heading(style) : direct < 9 ? direct + 1 : 0;
      const numPr = child(props, 'numPr');
      const numId = child(numPr, 'numId')?.attrs.val ?? this.styles.find(style, (s) => s.numId);
      const listLevel = Math.min(8, Math.max(0, num(child(numPr, 'ilvl')?.attrs.val) ?? this.styles.find(style, (s) => s.level) ?? 0));
      if (level) {
        // 标题本来就是粗的，不再加记号；标题里也不能换行
        const text = renderLine(segments.map((s) => ({ ...s, bold: false, text: s.text.replace(/\s*\n\s*/g, ' ') })));
        if (text) push('heading', `${'#'.repeat(Math.min(level, 6))} ${text}`);
      } else {
        const lines = renderLines(segments, !this.inCell);
        // 空的列表项在 Word 里也占一个号，所以先取号再判断有没有内容
        const marker = numId === undefined ? null : this.numbering.marker(numId, listLevel);
        if (!lines.length) {
          const border = child(child(props, 'pBdr'), 'bottom');
          if (border && !/^(nil|none)$/.test(border.attrs.val ?? '') && !boxes.length) push('rule', '---');
          // 空段把前后的代码隔成两块
          else if (out[out.length - 1]?.kind === 'code') push('text', '');
        } else if (marker) {
          const column = this.columns.slice(0, listLevel).filter((c) => c !== undefined).at(-1) ?? 0;
          this.columns.length = Math.min(this.columns.length, listLevel);
          this.columns[listLevel] = column + marker.length + 1;
          push('item', `${' '.repeat(column)}${marker} ${lines.join(`  \n${' '.repeat(column + marker.length + 1)}`)}`);
        } else if (this.styles.is(style, QUOTE_STYLE)) {
          push('quote', `> ${lines.join('  \n> ')}`);
        } else push('text', lines.join('  \n'));
      }
    }
    if (boxes.length) {
      this.columns = [];
      for (const box of boxes) this.blocks(elements(box), out);
    }
  }

  private segments(p: XmlNode): { segments: Segment[]; boxes: XmlNode[] } {
    const segments: Segment[] = [];
    const boxes: XmlNode[] = [];
    this.inline(p, undefined, segments, boxes);
    return { segments: mergeSegments(segments), boxes };
  }

  /** 段落和各种包在 run 外面的元素（超链接、插入的修订、内容控件、公式……） */
  private inline(parent: XmlNode, href: string | undefined, out: Segment[], boxes: XmlNode[]): void {
    for (const node of elements(parent)) {
      if (SKIP.has(node.name)) continue;
      if (node.name === 'r') this.run(node, href, out, boxes);
      else if (node.name === 'hyperlink') {
        const rel = node.attrs.id ? this.rels.get(node.attrs.id) : undefined;
        this.inline(node, safeHref(rel?.external ? rel.target : undefined) ?? href, out, boxes);
      } else if (node.name === 'fldSimple') this.inline(node, safeHref(fieldLink(node.attrs.instr ?? '')) ?? href, out, boxes);
      else if (node.name === 't') out.push({ text: textOf(node), href });
      else if (node.name === 'AlternateContent') this.inline(child(node, 'Choice') ?? child(node, 'Fallback') ?? node, href, out, boxes);
      else this.inline(node, href, out, boxes);
    }
  }

  private run(r: XmlNode, outerHref: string | undefined, out: Segment[], boxes: XmlNode[]): void {
    const props = child(r, 'rPr');
    const style = child(props, 'rStyle')?.attrs.val;
    const flag = (name: string, key: 'bold' | 'italic' | 'strike'): boolean =>
      toggle(props, name) ?? (style === undefined ? false : (this.styles.find(style, (s) => s[key]) ?? false));
    const hidden = toggle(props, 'vanish') ?? false;
    const align = child(props, 'vertAlign')?.attrs.val;
    const field = this.fields.find((f) => f.result && fieldLink(f.instruction));
    const format: Format = {
      bold: flag('b', 'bold'),
      italic: flag('i', 'italic'),
      strike: flag('strike', 'strike') || (toggle(props, 'dstrike') ?? false),
      code: style !== undefined && this.styles.is(style, CODE_STYLE),
      href: outerHref ?? safeHref(field && fieldLink(field.instruction)),
    };
    const text = (t: string): void => {
      // 域的指令（页码、目录的参数）不是正文
      if (!hidden && !this.fields.some((f) => !f.result)) out.push({ ...format, text: t });
    };

    for (const node of elements(r)) {
      switch (node.name) {
        case 't':
          text(script(textOf(node), align));
          break;
        case 'tab':
        case 'ptab':
          text('\t');
          break;
        case 'br':
        case 'cr':
          if (!/^(page|column)$/.test(node.attrs.type ?? '')) text('\n');
          break;
        case 'noBreakHyphen':
          text('-');
          break;
        case 'sym': {
          // 符号字体的字形放在私用区，换了字体就没有意义
          const code = parseInt(node.attrs.char ?? '', 16);
          if (code >= 0x20 && code < 0xd800) text(String.fromCharCode(code));
          break;
        }
        case 'fldChar':
          this.fieldChar(node.attrs.fldCharType);
          break;
        case 'instrText': {
          const open = this.fields[this.fields.length - 1];
          if (open && !open.result) open.instruction += textOf(node);
          break;
        }
        case 'footnoteReference':
        case 'endnoteReference':
          if (node.attrs.id) out.push({ text: `[^${this.note(`${node.name}/${node.attrs.id}`)}]`, raw: true });
          break;
        case 'ruby':
          this.inline(child(node, 'rubyBase') ?? node, format.href, out, boxes);
          break;
        case 'drawing':
        case 'pict':
        case 'object':
          this.picture(node, format.href, out, boxes);
          break;
        case 'AlternateContent': {
          // 两个分支是同一样东西的新旧两种写法，只取一个
          const branch = child(node, 'Choice') ?? child(node, 'Fallback');
          for (const el of elements(branch)) this.picture(el, format.href, out, boxes);
          break;
        }
      }
    }
  }

  private fieldChar(type: string | undefined): void {
    if (type === 'begin') this.fields.push({ instruction: '', result: false });
    else if (type === 'end') this.fields.pop();
    else if (type === 'separate') {
      const open = this.fields[this.fields.length - 1];
      if (open) open.result = true;
    }
  }

  private note(key: string): number {
    const label = this.noteLabels.length + 1;
    this.noteLabels.push({ label, note: this.notes.get(key) });
    return label;
  }

  /** 图形：里面有文本框就取文字，是图片或图表就留占位，纯装饰的线条、形状不提 */
  private picture(node: XmlNode, href: string | undefined, out: Segment[], boxes: XmlNode[]): void {
    let alt = '';
    const found = { picture: false, chart: false, box: false };
    const visit = (el: XmlNode): void => {
      if (el.name === 'txbxContent') {
        boxes.push(el);
        found.box = true;
        return;
      }
      if (el.name === 'docPr') alt ||= el.attrs.descr || el.attrs.title || '';
      else if (el.name === 'shape' || el.name === 'rect') alt ||= el.attrs.alt ?? '';
      else if (el.name === 'chart') found.chart = true;
      else if (el.name === 'pic' || el.name === 'blip' || el.name === 'imagedata' || el.name === 'relIds') found.picture = true;
      if (el.name === 'AlternateContent') {
        const branch = child(el, 'Choice') ?? child(el, 'Fallback');
        if (branch) visit(branch);
      } else elements(el).forEach(visit);
    };
    visit(node);
    if (found.box || !(found.picture || found.chart)) return;
    const label = alt.replace(/\s+/g, ' ').trim().slice(0, MAX_ALT);
    const placeholder = found.chart ? imageText(label).replace('图片', '图表') : imageText(label);
    out.push({ text: placeholder, href });
  }

  private table(tbl: XmlNode, out: OutBlock[]): void {
    const rows = findAll(tbl, 'tr').filter((tr) => !child(child(tr, 'trPr'), 'del'));
    this.columns = [];
    // 一行一列的表格是拿来当边框用的，里面可能是大段正文
    const only = rows.length === 1 ? findAll(rows[0]!, 'tc') : [];
    if (only.length === 1) {
      this.blocks(elements(only[0]), out);
      return;
    }
    const outerCell = this.inCell;
    this.inCell = true;
    const grid = rows.map((tr): Array<OutBlock[] | null> => {
      const cells: Array<OutBlock[] | null> = [];
      const blank = (n: number | undefined): void => {
        for (let i = 0; i < Math.min(n ?? 0, MAX_SPAN); i++) cells.push(null);
      };
      blank(num(child(child(tr, 'trPr'), 'gridBefore')?.attrs.val));
      for (const tc of findAll(tr, 'tc')) {
        const props = child(tc, 'tcPr');
        const continued = [child(props, 'vMerge'), child(props, 'hMerge')].some((m) => m && m.attrs.val !== 'restart');
        const content: OutBlock[] = [];
        this.columns = [];
        if (!continued) this.blocks(elements(tc), content);
        cells.push(continued ? null : content);
        blank((num(child(props, 'gridSpan')?.attrs.val) ?? 1) - 1);
      }
      return cells;
    });
    this.columns = [];
    this.inCell = outerCell;
    const width = grid.reduce((w, r) => Math.max(w, r.length), 0);
    if (!width) return;
    const lines = grid.map((r, i) => {
      const texts = Array.from({ length: width }, (_, c) => cellText(r[c] ?? []));
      return `| ${(i === 0 ? dropBold(texts) : texts).join(' | ')} |`;
    });
    lines.splice(1, 0, `|${' --- |'.repeat(width)}`);
    out.push({ kind: 'table', text: lines.join('\n') });
  }

  /** 脚注和尾注的内容，放在全文最后 */
  footnotes(): OutBlock[] {
    const out: OutBlock[] = [];
    // 注里面还可能引用别的注，边处理边变长
    for (let i = 0; i < this.noteLabels.length; i++) {
      const { label, note } = this.noteLabels[i]!;
      const content: OutBlock[] = [];
      this.columns = [];
      if (note) {
        this.rels = note.rels;
        this.blocks(elements(note.node), content);
      }
      const text = content
        .map((b) => b.text)
        .join(' ')
        .replace(/\s*\n\s*/g, ' ')
        .trim();
      if (text) out.push({ kind: 'text', text: `[^${label}]: ${text}` });
    }
    return out;
  }
}

function isToc(sdt: XmlNode): boolean {
  const gallery = child(child(child(sdt, 'sdtPr'), 'docPartObj'), 'docPartGallery');
  return /table of contents/i.test(gallery?.attrs.val ?? '');
}

/** 行和单元格外面可能还包着内容控件、修订；不进到单元格里面去找 */
function findAll(parent: XmlNode, name: 'tr' | 'tc'): XmlNode[] {
  return elements(parent).flatMap((el) => {
    if (el.name === name) return [el];
    return SKIP.has(el.name) || el.name === 'trPr' || el.name === 'tc' ? [] : findAll(el, name);
  });
}

const renderLine = (segments: readonly Segment[]): string => renderSegments(segments, new Set()).trim();

/** 段落里的换行拆成多行；连续的换行只留一个，空行会把段落和强调都断开 */
function renderLines(segments: readonly Segment[], lineStart: boolean): string[] {
  const lines = renderLine(segments)
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  return lineStart ? lines.map(escapeLineStart) : lines;
}

/** 单元格只能有一行：段落、列表项之间用 <br>，里面再套的表格按行压平 */
function cellText(content: readonly OutBlock[]): string {
  return content
    .map((b) => {
      if (b.kind !== 'table') return b.text;
      const rows = b.text.split('\n').filter((_, i) => i !== 1);
      return rows.map((r) => r.slice(2, -2).split(' | ').filter((c) => c.trim()).join(' / ')).join('\n');
    })
    .filter(Boolean)
    .join('\n')
    .replace(/(\\*)\|/g, (_, slashes: string) => (slashes.length % 2 ? `${slashes}|` : `${slashes}\\|`))
    .replace(/\s*\n\s*/g, '<br>')
    .trim();
}

/** 表头整行都是粗体时去掉：Markdown 的表头本来就是粗的 */
function dropBold(cells: readonly string[]): string[] {
  const bold = cells.map((cell) => {
    const parts = cell.split('<br>').map((c) => /^\*\*((?:(?!\*\*).)+)\*\*$/.exec(c)?.[1]);
    return parts.every((c) => c !== undefined) ? parts.join('<br>') : undefined;
  });
  return cells.every((c, i) => !c || bold[i] !== undefined) ? cells.map((c, i) => bold[i] ?? c) : [...cells];
}

async function readNotes(pkg: OfficePackage, rels: Map<string, Relationship>): Promise<Map<string, Note>> {
  const out = new Map<string, Note>();
  for (const kind of ['footnote', 'endnote'] as const) {
    const part = relTarget(rels, `${kind}s`);
    const xml = part ? await pkg.text(part) : null;
    if (!part || !xml) continue;
    const own = await pkg.rels(part);
    for (const node of elements(parseXml(xml))) {
      if (node.name === kind && node.attrs.id) out.set(`${kind}Reference/${node.attrs.id}`, { node, rels: own });
    }
  }
  return out;
}

export async function readDocx(
  bytes: Uint8Array,
  opts: ReadDocxOptions = {},
): Promise<{ markdown: string; truncated: boolean }> {
  const pkg = await openPackage(bytes, 'Word');
  const invalid = (): DocumentError => new DocumentError('不是有效的 Word 文件（找不到正文）');
  const main = await pkg.mainPart(/wordprocessingml\.(document|template)\.main|ms-word\.(document|template)/i, 'word/document.xml');
  const xml = main ? await pkg.text(main) : null;
  if (!main || !xml) throw invalid();

  const rels = await pkg.rels(main);
  const dir = main.slice(0, main.lastIndexOf('/') + 1);
  const styles = new Styles(await pkg.text(relTarget(rels, 'styles') ?? `${dir}styles.xml`));
  const numbering = new Numbering(await pkg.text(relTarget(rels, 'numbering') ?? `${dir}numbering.xml`), styles);
  const reader = new DocxReader(styles, numbering, rels, await readNotes(pkg, rels));

  const sc = new XmlScanner(xml);
  let found = false;
  while (!found && sc.next()) found = sc.kind === 'open' && sc.name === 'body';
  if (!found) throw invalid();

  const max = opts.maxChars ?? Infinity;
  const blocks: OutBlock[] = [];
  let length = 0;
  let counted = 0;
  let truncated = false;
  /** 把新增的块计入长度；超出时在块的边界截断 */
  const overflow = (): boolean => {
    for (; counted < blocks.length; counted++) {
      const b = blocks[counted]!;
      if (length + b.text.length > max) {
        const room = max - length;
        blocks.length = counted;
        const part = cutBlock(b, room, counted === 0);
        if (part) blocks.push(part);
        return true;
      }
      // 最后一块还可能变长（连着的代码段落会并进来），先不定下来
      if (counted === blocks.length - 1) break;
      length += b.text.length + 2;
    }
    return false;
  };
  while (!truncated && sc.next()) {
    if (sc.kind === 'close' && sc.name === 'body') break;
    if (sc.kind !== 'open') continue;
    reader.blocks([readElement(sc)], blocks);
    truncated = overflow();
  }
  if (!truncated) {
    blocks.push(...reader.footnotes());
    truncated = overflow();
  }
  return { markdown: joinBlocks(blocks.filter((b) => b.text)), truncated };
}

/**
 * 放不下的那一块怎么办：表格和代码留下放得下的那些行（一份文档可能就是一张大表）；
 * 别的整块不要，除非它是第一块——那样什么都不给就没有意义了。
 */
function cutBlock(block: OutBlock, room: number, first: boolean): OutBlock | null {
  const end = block.text.lastIndexOf('\n', Math.max(0, room));
  if (block.kind === 'table' || block.kind === 'code') {
    const text = end > 0 ? block.text.slice(0, end) : '';
    // 只剩表头和分隔行的表格没有用
    if (text.split('\n').length > 2) return { ...block, text };
  }
  return first && room > 0 ? { ...block, text: block.text.slice(0, end > 0 ? end : room) } : null;
}

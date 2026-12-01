/**
 * 文本尺寸估算：不依赖 DOM / 字体文件，Node 与浏览器结果一致。
 * 以 em 为单位估算字宽（中文全角 1em，拉丁字母约 0.55em），按贪心折行计算行数。
 * 估算刻意偏保守（宽度打折），宁可字号略小也不要在 PowerPoint 里溢出。
 */

/** PowerPoint 单倍行距的实际行高约为字号的 1.3 倍（微软雅黑 ascent+descent），预览 CSS 使用同一系数。 */
export const LINE_HEIGHT_FACTOR = 1.3;

/** 折行估算的宽度折扣，用于吸收字体度量误差与断词损失 */
const WIDTH_SLACK = 0.95;

const PT_PER_INCH = 72;

export function ptToIn(pt: number): number {
  return pt / PT_PER_INCH;
}

function isWide(code: number): boolean {
  return (
    (code >= 0x1100 && code <= 0x115f) ||
    (code >= 0x2e80 && code <= 0xa4cf) ||
    (code >= 0xac00 && code <= 0xd7a3) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0xfe30 && code <= 0xfe4f) ||
    (code >= 0xff00 && code <= 0xff60) ||
    (code >= 0xffe0 && code <= 0xffe6) ||
    code >= 0x1f300
  );
}

/** 单个字符宽度（em） */
export function charWidthEm(ch: string): number {
  const code = ch.codePointAt(0) ?? 0;
  if (isWide(code)) return 1;
  if (ch === ' ') return 0.3;
  if (/[il.,:;'|!·`]/.test(ch)) return 0.3;
  if (/[fjrt()[\]{}\-"/\\]/.test(ch)) return 0.4;
  if (/[mwMW@%]/.test(ch)) return 0.85;
  if (/[A-Z]/.test(ch)) return 0.66;
  if (/[0-9]/.test(ch)) return 0.56;
  return 0.55;
}

export function textWidthEm(text: string): number {
  let w = 0;
  for (const ch of text) w += charWidthEm(ch);
  return w;
}

/** 文本单行宽度（英寸） */
export function textWidthIn(text: string, fontSizePt: number): number {
  return textWidthEm(text) * ptToIn(fontSizePt);
}

/** 拉丁单词保持整体，CJK 逐字可断 */
function tokenize(line: string): string[] {
  return line.match(/[A-Za-z0-9À-ɏ'’\-_.,%$&]+|\s+|./gu) ?? [];
}

/** 估算文本在给定宽度内折行后的行数（空文本记 1 行，保留段落高度）。 */
export function countLines(text: string, widthIn: number, fontSizePt: number): number {
  const maxEm = (widthIn * WIDTH_SLACK) / ptToIn(fontSizePt);
  if (maxEm <= 0) return Number.POSITIVE_INFINITY;
  let total = 0;
  for (const raw of text.split('\n')) {
    let lines = 1;
    let cur = 0;
    for (const tok of tokenize(raw)) {
      const tw = textWidthEm(tok);
      if (cur + tw <= maxEm) {
        cur += tw;
        continue;
      }
      if (/^\s+$/.test(tok)) {
        lines += 1;
        cur = 0;
        continue;
      }
      if (tw <= maxEm) {
        lines += 1;
        cur = tw;
        continue;
      }
      // 超长单词逐字断开
      for (const ch of tok) {
        const cw = charWidthEm(ch);
        if (cur + cw > maxEm && cur > 0) {
          lines += 1;
          cur = 0;
        }
        cur += cw;
      }
    }
    total += lines;
  }
  return total;
}

export interface MeasureParagraph {
  text: string;
  /** 相对基准字号的比例 */
  scale: number;
  /** 左缩进（以基准字号的 em 计），即项目符号悬挂缩进后的正文起点 */
  indentEm: number;
  /** 段后距（以该段字号的 em 计） */
  spaceAfterEm: number;
}

export interface FitOptions {
  maxSize: number;
  minSize: number;
  /** 行距倍数（相对单倍行距） */
  lineSpacing: number;
  /** 总行数上限（如数字指标只允许 1 行） */
  maxLines?: number;
  step?: number;
}

export interface FitResult {
  fontSize: number;
  /** 估算总高度（英寸） */
  height: number;
  lines: number;
  overflow: boolean;
}

export function measureParagraphs(
  paras: MeasureParagraph[],
  widthIn: number,
  baseSize: number,
  lineSpacing: number,
): { height: number; lines: number } {
  let height = 0;
  let lines = 0;
  paras.forEach((p, i) => {
    const size = baseSize * p.scale;
    const n = countLines(p.text, widthIn - ptToIn(p.indentEm * baseSize), size);
    lines += n;
    height += n * ptToIn(size) * LINE_HEIGHT_FACTOR * lineSpacing;
    if (i < paras.length - 1) height += ptToIn(size * p.spaceAfterEm);
  });
  return { height, lines };
}

/**
 * 从 maxSize 开始逐级缩小字号直到放得下；到下限仍放不下时 overflow=true。
 * 缩进以 em 表示，随字号同步缩放。
 */
export function fitParagraphs(paras: MeasureParagraph[], box: { w: number; h: number }, opts: FitOptions): FitResult {
  const step = opts.step ?? 1;
  let size = opts.maxSize;
  for (;;) {
    const m = measureParagraphs(paras, box.w, size, opts.lineSpacing);
    const linesOk = opts.maxLines === undefined || m.lines <= opts.maxLines;
    if ((m.height <= box.h && linesOk) || size - step < opts.minSize) {
      return { fontSize: size, height: m.height, lines: m.lines, overflow: !(m.height <= box.h && linesOk) };
    }
    size -= step;
  }
}

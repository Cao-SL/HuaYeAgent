import { SHEET_PREVIEW_COLS, type CellValue, type SheetData } from '@huaye/shared';

/**
 * 表格一行的高度（px）。只渲染可见的行，滚动位置要按行高换算，所以排版和计算必须用同一个数，
 * 不能一边写样式类一边另记一个数字。
 */
export const ROW_HEIGHT = 28;

/** 视口上下各多渲染几行：滚轮一格大约三行，滚动时不露出空白 */
const OVERSCAN = 12;

/** 列宽的上下限（单位是一个数字的宽度）：太窄点不准，太宽一列就占满面板 */
const MIN_COL = 6;
const MAX_COL = 36;

export interface RowRange {
  from: number;
  /** 不含 */
  to: number;
}

/** 滚动到 top 时要渲染哪些行。列标行是固定的，遮住的正好是它自己的高度，所以不用扣除 */
export function visibleRows(top: number, height: number, count: number): RowRange {
  const first = Math.floor(Math.max(0, top) / ROW_HEIGHT);
  const to = Math.min(count, first + Math.ceil(height / ROW_HEIGHT) + OVERSCAN);
  return { from: Math.max(0, Math.min(first - OVERSCAN, to)), to };
}

/** 预览里实际有多少列：表的列数可能多于读出来的，行尾的空单元格又不会补齐 */
export function shownCols(sheet: SheetData): number {
  return Math.min(Math.max(sheet.colCount, ...sheet.rows.map((r) => r.length)), SHEET_PREVIEW_COLS);
}

export function formatCell(value: CellValue): string {
  if (value === null) return '';
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
  // 15 位有效数字是 Excel 的精度：去掉 0.30000000000000004 这种浮点尾巴
  if (typeof value === 'number') return String(Number(value.toPrecision(15)));
  return value;
}

/** 中文、全角符号大约是数字的两倍宽 */
function textWidth(text: string): number {
  let w = 0;
  for (const ch of text) {
    w += ch >= '\u2e80' ? 2 : 1;
    if (w >= MAX_COL) return MAX_COL;
  }
  return w;
}

/**
 * 每列多宽。不能交给浏览器按内容自动算：它只看得到渲染出来的那几行，滚动时列宽会跳。
 */
export function columnWidths(rows: CellValue[][], cols: number): number[] {
  const widths = Array.from({ length: cols }, () => MIN_COL);
  for (const row of rows) {
    for (let c = 0; c < Math.min(cols, row.length); c++) {
      if (widths[c]! < MAX_COL) widths[c] = Math.max(widths[c]!, textWidth(formatCell(row[c]!)));
    }
  }
  return widths;
}

/** 没有显示出来的部分：只显示了前几行、前几列；显示全了是 null */
export function shownPart(sheet: SheetData): { rows: number | null; cols: number | null } {
  const lastRow = sheet.startRow - 1 + sheet.rows.length;
  const cols = shownCols(sheet);
  return {
    rows: sheet.truncated && lastRow < sheet.rowCount ? lastRow : null,
    cols: sheet.truncated && cols < sheet.colCount ? cols : null,
  };
}

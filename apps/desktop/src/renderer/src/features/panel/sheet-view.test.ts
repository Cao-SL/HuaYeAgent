import { describe, expect, it } from 'vitest';
import type { CellValue, SheetData } from '@huaye/shared';
import { ROW_HEIGHT, columnWidths, formatCell, shownCols, shownPart, visibleRows } from './sheet-view';

const sheet = (rows: CellValue[][], over: Partial<SheetData> = {}): SheetData => ({
  name: 'S',
  rows,
  startRow: 1,
  rowCount: rows.length,
  colCount: Math.max(0, ...rows.map((r) => r.length)),
  truncated: false,
  ...over,
});

describe('visibleRows', () => {
  it('只取视口附近的行，不越过两头', () => {
    expect(visibleRows(0, ROW_HEIGHT * 10, 500)).toEqual({ from: 0, to: 22 });
    const mid = visibleRows(ROW_HEIGHT * 100 + 5, ROW_HEIGHT * 10, 500);
    expect(mid.from).toBeLessThan(100);
    expect(mid.to).toBeGreaterThan(111);
    expect(mid.to - mid.from).toBeLessThan(40);
    expect(visibleRows(ROW_HEIGHT * 495, ROW_HEIGHT * 10, 500).to).toBe(500);
  });

  it('行数少、容器还没有高度、滚动位置超出末尾时都是合法的范围', () => {
    expect(visibleRows(0, 800, 3)).toEqual({ from: 0, to: 3 });
    expect(visibleRows(0, 0, 500).from).toBe(0);
    expect(visibleRows(-20, 100, 500).from).toBe(0);
    const past = visibleRows(ROW_HEIGHT * 900, 300, 20);
    expect(past.from).toBeLessThanOrEqual(past.to);
    expect(past.to).toBe(20);
  });
});

it('formatCell：空、布尔、数字、文字', () => {
  expect([null, true, false, 0, 1200.5, 0.1 + 0.2, '2026-01-02', '#DIV/0!'].map((v) => formatCell(v))).toEqual(['', 'TRUE', 'FALSE', '0', '1200.5', '0.3', '2026-01-02', '#DIV/0!']);
});

it('columnWidths：按最宽的单元格，中文算两倍，有上下限；缺的格子不影响', () => {
  expect(columnWidths([['a', '销售数据汇总'], ['abcdefgh'], ['', 'x'.repeat(500)]], 3)).toEqual([8, 36, 6]);
  expect(columnWidths([['销售数据汇总']], 1)).toEqual([12]);
});

it('shownCols / shownPart：说明哪一边没显示全', () => {
  const rows: CellValue[][] = Array.from({ length: 500 }, () => [1]);
  expect(shownPart(sheet(rows))).toEqual({ rows: null, cols: null });
  expect(shownPart(sheet(rows, { rowCount: 1200, truncated: true }))).toEqual({ rows: 500, cols: null });
  expect(shownPart(sheet([[1]], { colCount: 80, truncated: true }))).toEqual({ rows: null, cols: 50 });
  expect(shownPart(sheet(rows, { rowCount: 1200, colCount: 80, truncated: true }))).toEqual({ rows: 500, cols: 50 });
  // 行尾的空单元格没有补齐时，列数以表的实际列数为准
  expect(shownCols(sheet([[1], [1, 2]], { colCount: 4 }))).toBe(4);
});

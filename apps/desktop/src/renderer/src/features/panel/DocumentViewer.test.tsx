import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { CellValue, SheetData } from '@huaye/shared';

// vitest 没有接 React 插件，JSX 编译成 React.createElement，要有全局的 React
vi.stubGlobal('React', React);
vi.mock('../../lib/api', () => ({ api: {}, onEvent: () => () => undefined, assetUrl: () => '', isMac: false }));

const { DocumentContent } = await import('./DocumentViewer');
const { FileEditor } = await import('./FileEditor');

const word = (markdown: string, truncated = false): string =>
  renderToStaticMarkup(<DocumentContent projectId="p" path="报告.docx" state={{ status: 'ready', preview: { kind: 'docx', markdown, truncated } }} />);
const excel = (...sheets: SheetData[]): string =>
  renderToStaticMarkup(<DocumentContent projectId="p" path="表.xlsx" state={{ status: 'ready', preview: { kind: 'xlsx', sheets } }} />);
const sheet = (name: string, rows: CellValue[][], over: Partial<SheetData> = {}): SheetData => ({
  name,
  rows,
  startRow: 1,
  rowCount: rows.length,
  colCount: Math.max(0, ...rows.map((r) => r.length)),
  truncated: false,
  ...over,
});
const count = (out: string, text: string): number => out.split(text).length - 1;

describe('Word 预览', () => {
  it('显示内容和一行说明，可以用默认程序打开', () => {
    const out = word('# 季度报告\n\n正文 **重点**\n\n| a | b |\n| - | - |\n| 1 | 2 |');
    expect(out).toMatch(/<p role="note"[^>]*>这是从 Word 文件里提取出来的内容，版式、图片、批注不在这里显示。<\/p>/);
    expect(out).toMatch(/role="region" aria-label="文档内容" tabindex="0"/i);
    expect(out).toMatch(/<h1[^>]*>季度报告<\/h1>/);
    expect(out).toContain('<strong>重点</strong>');
    expect(out).toContain('<td>1</td>');
    expect(count(out, '用默认程序打开')).toBe(1);
    expect(out).not.toContain('只显示了前面一部分');
  });

  it('截断时说明；正文里的图片地址不加载', () => {
    const out = word('开头\n\n![图](https://example.com/a.png)', true);
    expect(out).toContain('文档太长，只显示了前面一部分。');
    expect(out).not.toContain('example.com');
  });

  it('没有文字时是空状态', () => {
    const out = word('  \n');
    expect(out).toContain('这个文档里没有文字');
    expect(out).not.toContain('role="region"');
    expect(count(out, '用默认程序打开')).toBe(2);
  });
});

describe('Excel 预览', () => {
  it('列标、行号、各种类型的单元格', () => {
    const out = excel(sheet('销售', [['产品', '数量', '有货'], ['苹果', 12.5, true], [null, 0, false]]));
    expect(out).toContain('3 行 × 3 列');
    expect(out).toMatch(/<table aria-label="销售" aria-rowcount="4"/);
    expect([...out.matchAll(/<th scope="col"[^>]*>([^<]*)</g)].map((m) => m[1])).toEqual(['A', 'B', 'C']);
    expect([...out.matchAll(/<th scope="row"[^>]*>([^<]*)</g)].map((m) => m[1])).toEqual(['1', '2', '3']);
    expect(out).toMatch(/<td title="苹果"[^>]*>苹果<\/td>/);
    expect(out).toMatch(/<td title="12.5" class="[^"]*text-right tabular-nums[^"]*">12.5<\/td>/);
    expect(out).toContain('>TRUE</td>');
    expect(out).toContain('>FALSE</td>');
    expect(out).not.toContain('null');
    // 只有一个工作表时不显示切换
    expect(out).not.toContain('role="tablist"');
  });

  it('多个工作表可以切换；名字里有空格也能和内容关联上', () => {
    const out = excel(sheet('Sheet 1', [['甲']]), sheet('汇总', [['乙']]));
    expect(out).toMatch(/role="tablist"[^>]* aria-label="工作表"/);
    expect(out.match(/role="tab"/g)).toHaveLength(2);
    expect(out).toMatch(/role="tab" aria-selected="true"[^>]*title="Sheet 1"/);
    const labelledby = /role="tabpanel" aria-labelledby="([^"]+)"/.exec(out)?.[1];
    expect(labelledby).not.toMatch(/\s/);
    expect(out).toContain(`id="${labelledby}"`);
    expect(out).toContain('甲');
    expect(out).not.toContain('乙');
  });

  it('长表只渲染看得见的行，说明只显示了哪一部分', () => {
    const rows: CellValue[][] = Array.from({ length: 500 }, (_, i) => Array.from({ length: 50 }, (_, c) => i * c));
    const out = excel(sheet('大表', rows, { rowCount: 1200, colCount: 80, truncated: true }));
    expect(out).toContain('1200 行 × 80 列');
    expect(out).toContain('只显示前 500 行、前 50 列');
    expect(out).toContain('aria-rowcount="501"');
    expect(out).toContain('>AX</th>');
    expect(out.match(/<th scope="row"/g)!.length).toBeLessThan(60);
    expect(excel(sheet('长表', rows, { rowCount: 1200, truncated: true }))).toContain('只显示前 500 行<');
  });

  it('行号从 startRow 算，短的行补成空格子', () => {
    const out = excel(sheet('S', [['a'], ['b', 'c']], { startRow: 11, rowCount: 12 }));
    expect([...out.matchAll(/<th scope="row"[^>]*>([^<]*)</g)].map((m) => m[1])).toEqual(['11', '12']);
    expect(out.match(/<td [^>]*truncate/g)).toHaveLength(4);
  });

  it('空的工作表、没有工作表', () => {
    const out = excel(sheet('空', []), sheet('有', [['x']]));
    expect(out).toContain('这个工作表是空的');
    expect(out).not.toContain('<table');
    expect(out).not.toContain('0 行');
    expect(out).toContain('role="tablist"');
    expect(excel()).toContain('这个文件里没有工作表');
  });
});

describe('加载、出错、老格式', () => {
  it('出错时显示主进程给的说明，仍然可以用默认程序打开', () => {
    const out = renderToStaticMarkup(<DocumentContent projectId="p" path="a.docx" state={{ status: 'error', message: '文件有密码，打不开' }} />);
    expect(out).toMatch(/role="alert".*文档无法打开.*文件有密码，打不开.*用默认程序打开/s);
  });

  const open = (path: string): string => renderToStaticMarkup(<FileEditor projectId="p" path={path} onBack={() => undefined} onDraftChange={() => undefined} />);

  it('Word / Excel 走只读预览，没有保存按钮；文本文件还是编辑器', () => {
    for (const path of ['a.docx', 'B.XLSX']) {
      const out = open(path);
      expect(out).toMatch(/role="status" aria-label="读取中…"/);
      expect(out).not.toContain('aria-label="保存"');
    }
    expect(open('a.ts')).toContain('aria-label="保存"');
  });

  it('老格式不读取，直接说明怎么办；演示文稿不劝人另存为 Word', () => {
    for (const path of ['a.doc', 'b.xls']) {
      const out = open(path);
      expect(out).toContain('这是老格式的 Office 文件，应用里看不了');
      expect(out).toContain('另存为 .docx / .xlsx');
      expect(out).toContain('用默认程序打开');
    }
    expect(open('c.ppt')).not.toContain('另存为');
  });
});

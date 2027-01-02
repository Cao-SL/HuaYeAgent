import { describe, expect, it } from 'vitest';
import type { ToolContext, ToolOutput } from '@huaye/agent-core';
import { PDF_READ_PAGES, SHEET_READ_ROWS } from '@huaye/shared';
import { parsePages, readDocumentTool, writeDocumentTool } from './document-tools';
import { readFileTool } from './fs-tools';
import type { ToolServices } from './services';

/** 内存里的文件系统，只实现这两个工具用到的几个方法 */
function context(files: Record<string, Uint8Array> = {}, documents?: ToolServices['documents']): { ctx: ToolContext<ToolServices>; files: Map<string, Uint8Array> } {
  const store = new Map(Object.entries(files));
  const fs = {
    stat: async (p: string) => (store.has(p) ? { type: 'file' as const, size: store.get(p)!.length, mtimeMs: 0 } : p === 'dir' ? { type: 'dir' as const, size: 0, mtimeMs: 0 } : null),
    readBytes: async (p: string) => store.get(p)!,
    readText: async (p: string) => new TextDecoder().decode(store.get(p)!),
    writeBytes: async (p: string, d: Uint8Array) => void store.set(p, d),
    resolve: async (p: string) => p,
  };
  const ctx = {
    fs,
    signal: new AbortController().signal,
    services: { ...(documents ? { documents } : {}) },
    resolvePath: (p: string) => p,
    readState: new Map(),
  } as unknown as ToolContext<ToolServices>;
  return { ctx, files: store };
}

const text = (o: ToolOutput): string => o.content.map((b) => (b.type === 'text' ? b.text : '')).join('');

describe('parsePages', () => {
  it('不写就是前面的若干页', () => {
    expect(parsePages(undefined)).toEqual({ from: 1, to: PDF_READ_PAGES });
    expect(parsePages('  ')).toEqual({ from: 1, to: PDF_READ_PAGES });
  });
  it('单页和范围，连接符宽松', () => {
    expect(parsePages('3')).toEqual({ from: 3, to: 3 });
    expect(parsePages('2-5')).toEqual({ from: 2, to: 5 });
    expect(parsePages(' 2 – 5 ')).toEqual({ from: 2, to: 5 });
    expect(parsePages('2到5')).toEqual({ from: 2, to: 5 });
  });
  it('一次不超过上限', () => {
    expect(parsePages('10-500')).toEqual({ from: 10, to: 10 + PDF_READ_PAGES - 1 });
  });
  it('写得不对返回 null', () => {
    for (const bad of ['0', '5-2', 'abc', '1,3', '-3']) expect(parsePages(bad)).toBeNull();
  });
});

describe('write_document 和 read_document', () => {
  it('Word：写出来再读回，内容对得上', async () => {
    const { ctx, files } = context();
    const w = await writeDocumentTool.execute({ path: 'a.docx', content: '# 季度总结\n\n销售额**增长** 12%。\n\n- 华东\n- 华南\n\n| 区域 | 金额 |\n| --- | --- |\n| 华东 | 120 |' }, ctx);
    expect(w.isError).toBeFalsy();
    expect(text(w)).toContain('已生成 a.docx');
    expect(files.get('a.docx')!.length).toBeGreaterThan(500);
    const r = await readDocumentTool.execute({ path: 'a.docx' }, ctx);
    expect(r.isError).toBeFalsy();
    const out = text(r);
    expect(out).toContain('# 季度总结');
    expect(out).toContain('**增长**');
    expect(out).toContain('- 华东');
    expect(out).toMatch(/\| 华东 \| 120 \|/);
  });

  it('Excel：类型、公式、多个工作表；指定工作表和接着读', async () => {
    const { ctx } = context();
    const rows = [['月份', '金额', '已结'], ...Array.from({ length: SHEET_READ_ROWS + 20 }, (_, n) => [`第 ${n + 1} 月`, n * 10, n % 2 === 0])];
    const w = await writeDocumentTool.execute({ path: 'b.xlsx', sheets: [{ name: '明细', rows }, { name: '汇总', rows: [['合计', '=SUM(明细!B2:B221)']] }] }, ctx);
    expect(text(w)).toContain('2 个工作表');
    const all = text(await readDocumentTool.execute({ path: 'b.xlsx' }, ctx));
    expect(all).toContain('「明细」');
    expect(all).toContain('「汇总」');
    expect(all).toContain('第 1 月');
    expect(all).not.toContain(`第 ${SHEET_READ_ROWS + 10} 月`);
    expect(all).toContain(`start_row=${SHEET_READ_ROWS + 1}`);
    const rest = text(await readDocumentTool.execute({ path: 'b.xlsx', sheet: '明细', start_row: SHEET_READ_ROWS + 1 }, ctx));
    expect(rest).toContain(`第 ${SHEET_READ_ROWS + 10} 月`);
    expect(rest).not.toContain('「汇总」：');
    const missing = await readDocumentTool.execute({ path: 'b.xlsx', sheet: '没有这个表' }, ctx);
    expect(missing.isError).toBe(true);
    expect(text(missing)).toContain('明细');
  });

  it('PDF：正文排成 HTML 交给宿主打印；读的时候按页给出并提示怎么接着读', async () => {
    let html = '';
    const documents: NonNullable<ToolServices['documents']> = {
      htmlToPdf: async (h) => {
        html = h;
        return new TextEncoder().encode('%PDF-1.7 假的');
      },
      pdfText: async (_b, range) => ({ pages: ['第一页的字', ''].slice(0, range.to - range.from + 1), pageCount: 40 }),
    };
    const { ctx, files } = context({}, documents);
    const w = await writeDocumentTool.execute({ path: 'c.pdf', content: '# 报告\n\n正文 <script>x</script>' }, ctx);
    expect(text(w)).toContain('已生成 c.pdf');
    expect(html).toContain('<title>报告</title>');
    expect(html).not.toContain('<script>');
    expect(files.has('c.pdf')).toBe(true);
    const r = text(await readDocumentTool.execute({ path: 'c.pdf', pages: '1-2' }, ctx));
    expect(r).toContain('共 40 页，下面是第 1–2 页');
    expect(r).toContain('--- 第 1 页 ---\n第一页的字');
    expect(r).toContain('（这一页没有文字）');
    expect(r).toContain('pages="3-32"');
  });

  it('PDF 全是空页：说明多半是扫描件', async () => {
    const documents: NonNullable<ToolServices['documents']> = { htmlToPdf: async () => new Uint8Array(), pdfText: async () => ({ pages: ['', ' '], pageCount: 2 }) };
    const { ctx } = context({ 's.pdf': new Uint8Array([1]) }, documents);
    expect(text(await readDocumentTool.execute({ path: 's.pdf' }, ctx))).toContain('扫描件');
  });

  it('宿主没有提供 PDF 服务时说明，不崩溃', async () => {
    const { ctx } = context({ 's.pdf': new Uint8Array([1]) });
    expect((await readDocumentTool.execute({ path: 's.pdf' }, ctx)).isError).toBe(true);
    const w = await writeDocumentTool.execute({ path: 'n.pdf', content: '正文' }, ctx);
    expect(w.isError).toBe(true);
    expect(text(w)).toContain('.docx');
  });

  it('已有的文件不带 overwrite 不覆盖', async () => {
    const { ctx, files } = context();
    await writeDocumentTool.execute({ path: 'a.docx', content: '第一版' }, ctx);
    const before = files.get('a.docx');
    const again = await writeDocumentTool.execute({ path: 'a.docx', content: '第二版' }, ctx);
    expect(again.isError).toBe(true);
    expect(text(again)).toContain('overwrite=true');
    expect(files.get('a.docx')).toBe(before);
    const forced = await writeDocumentTool.execute({ path: 'a.docx', content: '第二版', overwrite: true }, ctx);
    expect(text(forced)).toContain('已覆盖');
    expect(text(await readDocumentTool.execute({ path: 'a.docx' }, ctx))).toContain('第二版');
  });

  it('参数和格式对不上、老格式、别的扩展名：说明原因', async () => {
    const { ctx } = context({ 'old.doc': new Uint8Array([0xd0, 0xcf, 0x11, 0xe0]) });
    expect(text(await writeDocumentTool.execute({ path: 'a.xlsx', content: '正文' }, ctx))).toContain('sheets');
    expect(text(await writeDocumentTool.execute({ path: 'a.docx', sheets: [{ name: 'x', rows: [[1]] }] }, ctx))).toContain('content');
    expect(text(await writeDocumentTool.execute({ path: 'a.doc', content: '正文' }, ctx))).toContain('.docx');
    expect(text(await writeDocumentTool.execute({ path: 'a.txt', content: '正文' }, ctx))).toContain('只生成');
    expect(text(await readDocumentTool.execute({ path: 'old.doc' }, ctx))).toContain('另存为');
    expect(text(await readDocumentTool.execute({ path: 'a.txt' }, ctx))).toContain('只读');
    expect(text(await readDocumentTool.execute({ path: 'none.docx' }, ctx))).toContain('不存在');
  });

  it('损坏的文件：给出说明而不是抛错', async () => {
    const { ctx } = context({ 'bad.docx': new TextEncoder().encode('这不是压缩包'), 'enc.xlsx': new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]) });
    const bad = await readDocumentTool.execute({ path: 'bad.docx' }, ctx);
    expect(bad.isError).toBe(true);
    expect(text(bad)).toContain('bad.docx');
    const enc = await readDocumentTool.execute({ path: 'enc.xlsx' }, ctx);
    expect(enc.isError).toBe(true);
    expect(text(enc)).toMatch(/加了密|老格式/);
  });

  it('表名不合格时说明哪里不对', async () => {
    const { ctx } = context();
    const r = await writeDocumentTool.execute({ path: 'a.xlsx', sheets: [{ name: '一', rows: [[1]] }, { name: '一', rows: [[2]] }] }, ctx);
    expect(r.isError).toBe(true);
    expect(text(r)).toContain('一');
  });
});

describe('read_file 遇到文档', () => {
  it('指向 read_document；老格式说明不支持', async () => {
    const { ctx } = context({ 'a.docx': new Uint8Array([1]), 'b.xlsx': new Uint8Array([1]), 'c.pdf': new Uint8Array([1]), 'd.xls': new Uint8Array([1]) });
    for (const p of ['a.docx', 'b.xlsx', 'c.pdf']) {
      const r = await readFileTool.execute({ path: p }, ctx);
      expect(r.isError).toBe(true);
      expect(text(r)).toContain('read_document');
    }
    expect(text(await readFileTool.execute({ path: 'd.xls' }, ctx))).toContain('另存为');
  });
});

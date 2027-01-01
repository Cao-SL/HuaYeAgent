import { z } from 'zod';
import { defineTool, textResult, type ToolOutput } from '@huaye/agent-core';
import {
  DOCUMENT_MAX_BYTES,
  DOCUMENT_READ_TOOL,
  DOCUMENT_TEXT_MAX,
  DOCUMENT_WRITE_MAX_CHARS,
  DOCUMENT_WRITE_TOOL,
  PDF_READ_PAGES,
  SHEET_READ_ROWS,
  SHEET_WRITE_MAX_COLS,
  SHEET_WRITE_MAX_ROWS,
  SHEET_WRITE_MAX_SHEETS,
  documentKindOf,
  isLegacyOffice,
  summaryOf,
  type DocumentKind,
  type SheetInput,
} from '@huaye/shared';
import { DocumentError, markdownToHtml, readDocx, readXlsx, sheetToText, writeDocx, writeXlsx } from './office';
import type { ToolServices } from './services';

/** read_document 读表格时最多取多少列：再宽的表一行就是几千个字，模型也看不过来 */
const SHEET_READ_COLS = 60;

const KIND_NAME: Record<DocumentKind, string> = { docx: 'Word 文档', xlsx: 'Excel 表格', pdf: 'PDF' };
const LEGACY_HINT = '这是老格式的 Office 文件（.doc / .xls / .ppt），读不了。请用 Office 或 WPS 另存为 .docx / .xlsx 之后再试。';

/** 「3」「1-5」「1–5」→ 页码范围；写得不对返回 null */
export function parsePages(raw: string | undefined): { from: number; to: number } | null {
  if (raw === undefined || raw.trim() === '') return { from: 1, to: PDF_READ_PAGES };
  const m = /^\s*(\d+)\s*(?:[-–—~至到]\s*(\d+))?\s*$/.exec(raw);
  if (!m) return null;
  const from = Number(m[1]);
  const to = m[2] === undefined ? from : Number(m[2]);
  if (from < 1 || to < from) return null;
  // 一次给太多页会把上下文占满；多出来的让模型接着读
  return { from, to: Math.min(to, from + PDF_READ_PAGES - 1) };
}

/** 超过上限时在行的边界截断，免得把一行表格截成两半 */
function clip(text: string, note: string): string {
  if (text.length <= DOCUMENT_TEXT_MAX) return text;
  const cut = text.lastIndexOf('\n', DOCUMENT_TEXT_MAX);
  return `${text.slice(0, cut > 0 ? cut : DOCUMENT_TEXT_MAX)}\n\n（${note}）`;
}

export const readDocumentTool = defineTool<{ path: string; sheet?: string; start_row?: number; pages?: string }, ToolServices>({
  name: DOCUMENT_READ_TOOL,
  title: '读取文档',
  description: [
    '读取 Word（.docx）、Excel（.xlsx）、PDF 文件的内容，返回文字。这三种文件不能用普通的读文件工具读。',
    `Word 返回 Markdown（标题、列表、表格、链接；版式和图片不在其中）。Excel 返回各工作表的单元格，带列标和行号，每个表一次读 ${SHEET_READ_ROWS} 行，用 sheet 指定工作表、start_row 接着读；公式格给出的是算好的值。`,
    `PDF 返回按页的文字，一次最多 ${PDF_READ_PAGES} 页，用 pages 指定页码；扫描件（图片）里的字读不出来。`,
  ].join(''),
  inputSchema: z.object({
    path: z.string().describe('文件路径，相对项目根目录或绝对路径'),
    sheet: z.string().optional().describe('只对 Excel：要读的工作表名；不写就读全部'),
    start_row: z.number().int().min(1).optional().describe('只对 Excel：从第几行开始读（从 1 开始）'),
    pages: z.string().optional().describe(`只对 PDF：页码或范围，如 "3" 或 "1-10"；不写就读前 ${PDF_READ_PAGES} 页`),
  }),
  kind: 'read',
  readOnly: true,
  timeoutMs: 120_000,
  describe: (i, ctx) => ({ tool: DOCUMENT_READ_TOOL, kind: 'read', ...summaryOf('action.readDocument', { path: i.path }), paths: [ctx.resolvePath(i.path)] }),
  async execute(i, ctx): Promise<ToolOutput> {
    if (isLegacyOffice(i.path)) return textResult(LEGACY_HINT, true);
    const kind = documentKindOf(i.path);
    if (!kind) return textResult(`${DOCUMENT_READ_TOOL} 只读 .docx、.xlsx、.pdf。其他文件请用读取文件的工具。`, true);
    const st = await ctx.fs.stat(i.path);
    if (!st) return textResult(`文件不存在：${i.path}。`, true);
    if (st.type === 'dir') return textResult(`${i.path} 是目录。`, true);
    if (st.size > DOCUMENT_MAX_BYTES) return textResult(`文件超过 ${DOCUMENT_MAX_BYTES / 1024 / 1024} MB（${st.size} 字节），读不了。`, true);
    try {
      const bytes = await ctx.fs.readBytes(i.path);
      if (kind === 'docx') {
        const { markdown, truncated } = await readDocx(bytes, { maxChars: DOCUMENT_TEXT_MAX });
        if (!markdown.trim()) return textResult(`${i.path} 里没有文字内容。`);
        return textResult(
          `Word 文档 ${i.path}（下面是提取出的内容，版式、图片、批注不在其中）\n\n${markdown}${truncated ? '\n\n（文档太长，后面的内容没有显示。）' : ''}`,
        );
      }
      if (kind === 'xlsx') {
        const { names, sheets } = await readXlsx(bytes, {
          ...(i.sheet !== undefined ? { sheet: i.sheet } : {}),
          startRow: i.start_row ?? 1,
          maxRows: SHEET_READ_ROWS,
          maxCols: SHEET_READ_COLS,
        });
        const head = `Excel 表格 ${i.path}，${names.length} 个工作表：${names.map((n) => `「${n}」`).join('、')}`;
        const body = sheets.map((s) => sheetToText(s)).join('\n\n');
        return textResult(clip(`${head}\n\n${body}`, '内容太多，后面的没有显示。用 sheet 参数一次只读一个工作表。'));
      }
      const documents = ctx.services.documents;
      if (!documents) return textResult('这里读不了 PDF。', true);
      const range = parsePages(i.pages);
      if (!range) return textResult(`pages 写得不对：${i.pages}。写成 "3" 或 "1-10" 这样。`, true);
      const { pages, pageCount } = await documents.pdfText(bytes, range, ctx.signal);
      if (!pages.length) return textResult(`${i.path} 共 ${pageCount} 页，没有第 ${range.from} 页。`, true);
      const to = range.from + pages.length - 1;
      const head = `PDF ${i.path}：共 ${pageCount} 页，下面是第 ${range.from}${to > range.from ? `–${to}` : ''} 页`;
      if (pages.every((p) => !p.trim())) {
        return textResult(`${head}。这些页里没有可以提取的文字，多半是扫描件（图片），读不出来。`);
      }
      const body = pages.map((p, n) => `--- 第 ${range.from + n} 页 ---\n${p.trim() || '（这一页没有文字）'}`).join('\n\n');
      const more = to < pageCount ? `\n\n（还有 ${pageCount - to} 页，用 pages="${to + 1}-${Math.min(pageCount, to + PDF_READ_PAGES)}" 接着读。）` : '';
      return textResult(clip(`${head}\n\n${body}`, '内容太多，后面的没有显示。用 pages 参数少读几页。') + more);
    } catch (e) {
      // 文件损坏、加了密、格式不对：这些说明是写给人看的，直接交给模型
      if (e instanceof DocumentError) return textResult(`${i.path}：${e.message}`, true);
      throw e;
    }
  },
});

const cell = z.union([z.string(), z.number(), z.boolean(), z.null()]);
const sheetSchema = z.object({
  name: z.string().min(1).max(31).describe('工作表名'),
  rows: z
    .array(z.array(cell).max(SHEET_WRITE_MAX_COLS))
    .max(SHEET_WRITE_MAX_ROWS)
    .describe('一行一个数组。数字写成数字（不要加引号）；以 = 开头的字符串是公式，如 "=SUM(B2:B10)"；YYYY-MM-DD 的字符串写成日期；想把这两种原样当文字写，在前面加一个英文撇号；null 是空单元格'),
  header: z.boolean().optional().describe('第一行是不是表头（加粗并冻结），默认 true'),
});

interface WriteDocumentInput {
  path: string;
  content?: string;
  sheets?: SheetInput[];
  overwrite?: boolean;
}

export const writeDocumentTool = defineTool<WriteDocumentInput, ToolServices>({
  name: DOCUMENT_WRITE_TOOL,
  title: '生成文档',
  description: [
    '生成 Word（.docx）、PDF 或 Excel（.xlsx）文件，格式由 path 的扩展名决定。',
    '.docx 和 .pdf：在 content 里用 Markdown 写正文（标题、段落、加粗斜体、列表、表格、代码块、引用、链接都会排成相应的样式；不支持图片）。',
    '.xlsx：在 sheets 里给出一个或多个工作表的行列数据。公式要等用 Excel 打开时才计算，所以生成后马上读回来，公式格看到的是公式本身，不是结果；要在回答里用到的数字请自己算。',
    '每次都是生成整个文件。要改已有的文件：先读出内容，改好后整个重写并带上 overwrite=true——原文件的版式、图片、批注不会保留，覆盖之前要让用户知道。',
  ].join(''),
  inputSchema: z.object({
    path: z.string().describe('要生成的文件路径，以 .docx、.pdf 或 .xlsx 结尾'),
    content: z.string().max(DOCUMENT_WRITE_MAX_CHARS).optional().describe('.docx 和 .pdf 的正文，Markdown'),
    sheets: z.array(sheetSchema).min(1).max(SHEET_WRITE_MAX_SHEETS).optional().describe('.xlsx 的工作表'),
    overwrite: z.boolean().optional().describe('文件已存在时是否覆盖，默认 false'),
  }),
  kind: 'write',
  timeoutMs: 180_000,
  describe: (i, ctx) => ({ tool: DOCUMENT_WRITE_TOOL, kind: 'write', ...summaryOf('action.writeDocument', { path: i.path }), paths: [ctx.resolvePath(i.path)] }),
  async execute(i, ctx): Promise<ToolOutput> {
    if (isLegacyOffice(i.path)) return textResult('不能生成老格式的文件（.doc / .xls / .ppt）。把扩展名改成 .docx 或 .xlsx。', true);
    const kind = documentKindOf(i.path);
    if (!kind) return textResult(`${DOCUMENT_WRITE_TOOL} 只生成 .docx、.pdf、.xlsx。其他文件请用写入文件的工具。`, true);
    if (kind === 'xlsx' ? !i.sheets?.length : !i.content?.trim()) {
      return textResult(kind === 'xlsx' ? '生成 .xlsx 要在 sheets 里给出工作表的数据。' : `生成 .${kind} 要在 content 里用 Markdown 写正文。`, true);
    }
    const existed = await ctx.fs.stat(i.path);
    if (existed?.type === 'dir') return textResult(`${i.path} 是目录。`, true);
    // 覆盖会丢掉原文件的版式、图片和批注，而且模型没法像文本文件那样先读再改：要它明确表态
    if (existed && !i.overwrite) {
      return textResult(
        `${i.path} 已经存在。覆盖会丢掉原文件的版式、图片和批注；确实要覆盖就带上 overwrite=true，否则换一个文件名。`,
        true,
      );
    }
    try {
      let bytes: Uint8Array;
      if (kind === 'xlsx') bytes = await writeXlsx(i.sheets!);
      else if (kind === 'docx') bytes = await writeDocx(i.content!);
      else {
        const documents = ctx.services.documents;
        if (!documents) return textResult('这里生成不了 PDF。可以改成生成 .docx。', true);
        const title = /^#\s+(.+)$/m.exec(i.content!)?.[1]?.trim();
        bytes = await documents.htmlToPdf(markdownToHtml(i.content!, title ? { title } : {}), ctx.signal);
      }
      await ctx.fs.writeBytes(i.path, bytes);
      const what = kind === 'xlsx' ? `${i.sheets!.length} 个工作表` : KIND_NAME[kind];
      return textResult(`${existed ? '已覆盖' : '已生成'} ${i.path}（${what}，${bytes.length} 字节）`);
    } catch (e) {
      if (e instanceof DocumentError) return textResult(e.message, true);
      throw e;
    }
  },
});

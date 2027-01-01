/**
 * Word / Excel / PDF 文件的读写（M7-11）。这里只放两边都要用的类型和上限；
 * 解析和生成在 @huaye/tools 的 office 目录，PDF 的文字提取和打印在宿主。
 */

export const DOCUMENT_READ_TOOL = 'read_document';
export const DOCUMENT_WRITE_TOOL = 'write_document';

export type DocumentKind = 'docx' | 'xlsx' | 'pdf';

const ext = (path: string): string => /\.([a-z0-9]+)$/i.exec(path)?.[1]?.toLowerCase() ?? '';

/** 按扩展名判断；不是这三种返回 null */
export function documentKindOf(path: string): DocumentKind | null {
  const e = ext(path);
  return e === 'docx' || e === 'xlsx' || e === 'pdf' ? e : null;
}

/** 老的二进制格式（.doc / .xls / .ppt）：不支持，要告诉用户另存为新格式 */
export const isLegacyOffice = (path: string): boolean => ['doc', 'xls', 'ppt'].includes(ext(path));

/** 超过这个大小的文件不解析：解压和解析都在内存里做 */
export const DOCUMENT_MAX_BYTES = 50 * 1024 * 1024;
/** 一次读取交给模型的文字上限 */
export const DOCUMENT_TEXT_MAX = 100_000;
/** read_document 每个工作表一次默认读多少行；更多的用起始行接着读 */
export const SHEET_READ_ROWS = 200;
/** read_document 读 PDF 时一次最多多少页 */
export const PDF_READ_PAGES = 30;
/** 文件面板里预览 Word 时最多显示多少字 */
export const DOCUMENT_PREVIEW_MAX_CHARS = 500_000;
/** 文件面板里预览表格时最多显示的行数和列数 */
export const SHEET_PREVIEW_ROWS = 500;
export const SHEET_PREVIEW_COLS = 50;
/** write_document 写表格的上限 */
export const SHEET_WRITE_MAX_SHEETS = 20;
export const SHEET_WRITE_MAX_ROWS = 50_000;
export const SHEET_WRITE_MAX_COLS = 200;
/** write_document 的 Markdown 正文上限 */
export const DOCUMENT_WRITE_MAX_CHARS = 500_000;

/** 单元格的值。日期读出来是 ISO 格式的字符串（YYYY-MM-DD 或带时间） */
export type CellValue = string | number | boolean | null;

export interface SheetData {
  name: string;
  /** 从 startRow 开始的若干行；每行的长度可以不同（后面的空单元格不补） */
  rows: CellValue[][];
  /** rows 的第一行在表里是第几行（从 1 开始） */
  startRow: number;
  /** 表里实际有多少行、多少列（rows 可能只是其中一部分） */
  rowCount: number;
  colCount: number;
  /** rows 没有包含到表的最后一行，或者列被截掉了 */
  truncated: boolean;
}

export interface SheetInput {
  name: string;
  /** 以「=」开头的字符串写成公式；数字、布尔值保留类型；null 是空单元格 */
  rows: CellValue[][];
  /** 第一行是表头：加粗并冻结。默认 true */
  header?: boolean;
}

/** 文件面板里的只读预览。PDF 不在这里：它有自己的查看器 */
export type DocumentPreview = { kind: 'docx'; markdown: string; truncated: boolean } | { kind: 'xlsx'; sheets: SheetData[] };

/** 列号转列标：0 → A，25 → Z，26 → AA */
export function columnName(index: number): string {
  let n = index;
  let out = '';
  do {
    out = String.fromCharCode(65 + (n % 26)) + out;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return out;
}

/**
 * Word 和 Excel 文件的解析与生成（M7-11）。都是纯函数：进来是字节或文字，出去是文字或字节，
 * 不碰文件系统——读写文件由调用它的工具经 ToolContext 做，权限和沙箱才管得到。
 * PDF 不在这里：提取文字要 pdf.js、生成要浏览器的打印，都由宿主提供（ToolServices.documents）。
 */
import type { SheetData, SheetInput } from '@huaye/shared';

/** 文件损坏、加了密、不是这种格式、超出上限。message 可以直接给用户和模型看 */
export { DocumentError } from './errors';

export interface ReadDocxOptions {
  /** 最多返回多少字；超出时截断并标记 truncated */
  maxChars?: number;
}

/** .docx → Markdown：标题、段落、加粗斜体、列表、表格、链接；图片只留占位 */
export { readDocx } from './docx-read';

export interface ReadXlsxOptions {
  /** 只读这个工作表（按名字）；不给就读全部 */
  sheet?: string;
  /** 从第几行开始（从 1 开始），默认 1 */
  startRow?: number;
  /** 每个工作表最多读多少行、多少列 */
  maxRows?: number;
  maxCols?: number;
}

export interface XlsxContent {
  /** 文件里全部工作表的名字，按顺序 */
  names: string[];
  sheets: SheetData[];
}

/** .xlsx → 各工作表的单元格。公式格取它上次算出来的值 */
export { readXlsx } from './xlsx-read';

/** 把一个工作表写成给模型看的文字：第一行是列标，每行前面是行号 */
export { sheetToText } from './xlsx-read';

/** Markdown → .docx */
export { writeDocx } from './docx-write';

/** 行列数据 → .xlsx */
export { writeXlsx } from './xlsx-write';

export interface HtmlOptions {
  title?: string;
}

/** Markdown → 一份完整的 HTML 文档（带打印用的样式），交给宿主打印成 PDF */
export { markdownToHtml } from './markdown-html';

export type { SheetData, SheetInput };

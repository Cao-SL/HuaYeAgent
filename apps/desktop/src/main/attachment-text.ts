import { SHEET_READ_ROWS, documentKindOf, isLegacyOffice } from '@huaye/shared';
import { DocumentError, readDocx, readXlsx, sheetToText } from '@huaye/tools';

/** 附件里的表格最多取多少列；和 read_document 一样，再宽模型也看不过来 */
const SHEET_COLS = 60;

/**
 * 附件的正文放进消息时的包装。正文里的结束标记要改写：界面靠这对标记把正文折叠起来，
 * 文件自己含有 </file> 的话，后面的内容会漏到气泡里，模型也会看错文件的边界。
 */
export const fileBlock = (name: string, content: string): string => `<file name="${name}">\n${content.replaceAll('</file>', '<\\/file>')}\n</file>`;

export type AttachmentText = { ok: true; text: string } | { ok: false; reason: string };

/**
 * Word / Excel 附件提取出的文字。模型看不懂这两种文件本身，所以发给它的是内容。
 * 不是这两种文件返回 null（由调用方按原来的方式处理）；读不出来时给出原因，好让模型告诉用户。
 */
export async function documentAttachmentText(name: string, bytes: Uint8Array, maxChars: number): Promise<AttachmentText | null> {
  if (isLegacyOffice(name)) return { ok: false, reason: '这是老格式的 Office 文件（.doc / .xls / .ppt），读不了；请另存为 .docx / .xlsx 之后再发' };
  const kind = documentKindOf(name);
  if (kind !== 'docx' && kind !== 'xlsx') return null;
  try {
    if (kind === 'docx') {
      const { markdown, truncated } = await readDocx(bytes, { maxChars });
      if (!markdown.trim()) return { ok: false, reason: '文档里没有文字内容' };
      return { ok: true, text: truncated ? `${markdown}\n\n（文档太长，后面的内容没有包含进来。）` : markdown };
    }
    const { sheets } = await readXlsx(bytes, { maxRows: SHEET_READ_ROWS, maxCols: SHEET_COLS });
    const text = sheets.map((s) => sheetToText(s)).join('\n\n');
    if (text.length <= maxChars) return { ok: true, text };
    // 在行的边界截断，免得把一行表格截成两半
    const cut = text.lastIndexOf('\n', maxChars);
    return { ok: true, text: `${text.slice(0, cut > 0 ? cut : maxChars)}\n\n（表格太大，后面的内容没有包含进来。）` };
  } catch (e) {
    if (e instanceof DocumentError) return { ok: false, reason: e.message };
    throw e;
  }
}

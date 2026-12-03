import { TEXT_ATTACHMENT_MAX_CHARS } from '../../../shared/api';

/**
 * 粘贴的纯文本达到这个长度就转成附件。超长且没有换行的文本会让 textarea 每次改动都整段重排，
 * 实测 50 万字时每敲一个字卡 12 秒；有换行的内容到这个量级也早已不适合在输入框里阅读和编辑。
 */
export const LONG_PASTE_CHARS = 10_000;

/** 超过这个长度不提供「撤销改回文本」：改回去会重新触发输入框卡顿，等于把用户带回问题本身 */
export const PASTE_UNDO_MAX_CHARS = 50_000;

export type PasteDecision =
  | { kind: 'inline' }
  | {
      kind: 'attachment';
      /** 是否允许撤销、改回粘贴成文本 */
      undoable: boolean;
      /** 超出文本附件上限，发送时会被截断 */
      truncated: boolean;
    };

export function classifyPaste(text: string): PasteDecision {
  if (text.length < LONG_PASTE_CHARS) return { kind: 'inline' };
  return {
    kind: 'attachment',
    undoable: text.length <= PASTE_UNDO_MAX_CHARS,
    truncated: text.length > TEXT_ATTACHMENT_MAX_CHARS,
  };
}

/** 「粘贴的文本 N.txt」：按已有同名附件递增，避免消息里出现两张同名文件卡片 */
export function nextPastedName(base: string, existing: readonly string[]): string {
  const prefix = `${base} `;
  let max = 0;
  for (const name of existing) {
    if (!name.startsWith(prefix) || !name.endsWith('.txt')) continue;
    const n = Number(name.slice(prefix.length, -'.txt'.length));
    if (Number.isInteger(n) && n > max) max = n;
  }
  return `${prefix}${max + 1}.txt`;
}

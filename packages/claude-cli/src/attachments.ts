import type { CanonicalMessage, ContentBlock, FileBlock, ImageBlock } from '@huaye/shared';
import type { WireInputBlock } from './protocol';

export type AttachmentBlock = ImageBlock | FileBlock;

const IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp']);
/** 单次请求上限 32 MB（base64 后）。历史附件只是背景，给本轮消息和文字留足余量 */
const MAX_HISTORY_BYTES = 16_000_000;

function mediaType(b: AttachmentBlock): string {
  const m = b.mimeType.toLowerCase();
  return m === 'image/jpg' ? 'image/jpeg' : m;
}

export function isAttachment(b: ContentBlock): b is AttachmentBlock {
  return b.type === 'image' || b.type === 'file';
}

/** CLI 能直接交给模型的附件：四种常见图片和 PDF。其他格式它会换成一句「无法处理」 */
export function canSendToCli(b: AttachmentBlock): boolean {
  return b.type === 'image' ? IMAGE_TYPES.has(mediaType(b)) : mediaType(b) === 'application/pdf';
}

function toWire(b: ContentBlock): WireInputBlock {
  if (b.type === 'text') return { type: 'text', text: b.text };
  if (isAttachment(b)) {
    const name = b.type === 'file' ? b.name : '图片';
    if (!canSendToCli(b)) return { type: 'text', text: `[附件 ${name}（${b.mimeType}）的类型不支持，已省略]` };
    if (b.source.kind !== 'base64') return { type: 'text', text: `[附件 ${name} 读取失败，已省略]` };
    const { data } = b.source;
    return b.type === 'image'
      ? { type: 'image', source: { type: 'base64', media_type: mediaType(b), data } }
      : { type: 'document', title: b.name, source: { type: 'base64', media_type: 'application/pdf', data } };
  }
  return { type: 'text', text: '' };
}

/** 相邻文本合成一块：CLI 会给每个文本块单独加换行，拆开的话用户的一句话会断成几段 */
export function mergeText(blocks: WireInputBlock[]): WireInputBlock[] {
  const out: WireInputBlock[] = [];
  for (const b of blocks) {
    const prev = out.at(-1);
    if (b.type === 'text' && prev?.type === 'text') prev.text += b.text;
    else if (b.type !== 'text' || b.text) out.push({ ...b });
  }
  return out.filter((b) => b.type !== 'text' || b.text.trim());
}

/** 把若干条用户消息合成一次输入，消息之间空一行 */
export function userContent(messages: CanonicalMessage[]): WireInputBlock[] {
  return mergeText(messages.flatMap((m, i) => [...(i ? [{ type: 'text' as const, text: '\n\n' }] : []), ...m.content.map(toWire)]));
}

export interface LabeledAttachment {
  label: string;
  block: AttachmentBlock;
}

/** 重建会话时补上历史里的附件，用编号与文字记录对应。总量超限时先舍弃较早的 */
export function historyContent(items: Array<{ label: string; block: ContentBlock }>): WireInputBlock[] {
  let size = 0;
  const kept: WireInputBlock[][] = [];
  for (const { label, block } of [...items].reverse()) {
    const wire = toWire(block);
    size += wire.type === 'text' ? 0 : wire.source.data.length;
    const omitted = size > MAX_HISTORY_BYTES;
    kept.unshift(omitted ? [{ type: 'text', text: `\n${label}：（总量过大，未附上）` }] : [{ type: 'text', text: `\n${label}：` }, wire]);
  }
  return kept.length ? [{ type: 'text', text: '以上记录中提到的附件：' }, ...kept.flat(), { type: 'text', text: '\n\n' }] : [];
}

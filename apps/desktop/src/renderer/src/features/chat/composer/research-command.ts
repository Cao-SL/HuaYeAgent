import { RESEARCH_COMMAND } from '@huaye/shared';
import { parseSlash } from '../../../lib/slash';

/** 进入提问时填进输入框的内容 */
export const RESEARCH_PREFIX = `${RESEARCH_COMMAND} `;

/** 输入的是 `/research …` 时返回问题本身（可能是空串），否则返回 null */
export function researchQuestion(text: string): string | null {
  const typed = parseSlash(text.trim());
  return typed && `/${typed.name}` === RESEARCH_COMMAND ? typed.arg : null;
}

/**
 * 排队的消息退回输入框后的内容：它们先写，排在当前草稿前面。
 * 排队时已经去掉了命令，要补回来，否则再发就成了普通消息；命令只在最前面才认，所以合成一段时统一提到开头
 */
export function restoredText(items: ReadonlyArray<{ text: string; research?: boolean }>, draft: string): string {
  const question = researchQuestion(draft);
  const joined = [...items.map((i) => i.text), question ?? draft].filter((x) => x.trim()).join('\n\n');
  return question !== null || items.some((i) => i.research) ? RESEARCH_PREFIX + joined : joined;
}

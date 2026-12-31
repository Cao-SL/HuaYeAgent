export const APPEND_TO_COMPOSER_EVENT = 'huaye:compose-append';

export interface ComposerAppend {
  conversationId: string | null;
  text: string;
}

/**
 * 把一句话接到某个会话的输入框后面，不发送。
 * 要指明会话，不能像 huaye:compose 那样交给有焦点的一侧：分屏时在小页面（iframe）里点击，外面收不到，焦点可能还记在另一侧。
 */
export function appendToComposer(conversationId: string | null, text: string): void {
  window.dispatchEvent(new CustomEvent<ComposerAppend>(APPEND_TO_COMPOSER_EVENT, { detail: { conversationId, text } }));
}

/** 已经写了内容就另起一行，两段话不会连在一起 */
export function joinDraft(current: string, added: string): string {
  return current.trim() ? `${current.trimEnd()}\n${added}` : added;
}

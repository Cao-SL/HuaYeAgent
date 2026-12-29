import { conversationHash, parseConversationHash } from '../../../shared/window-hash';

// 单元测试在 Node 里跑，没有 location
const initial = typeof location === 'undefined' ? null : parseConversationHash(location.hash);

/** 这个窗口是「在新窗口打开」的副窗口：不保存界面布局，免得和主窗口互相覆盖 */
export const isSecondaryWindow = initial !== null;

export const initialConversationId = initial?.conversationId ?? null;

/** 副窗口换了会话就改地址：主进程据此判断哪个窗口正显示着哪个会话，刷新后也还停在这里 */
export function syncWindowConversation(conversationId: string | null): void {
  if (isSecondaryWindow) history.replaceState(null, '', conversationHash(conversationId));
}

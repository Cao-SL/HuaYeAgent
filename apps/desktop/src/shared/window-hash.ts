/**
 * 副窗口的地址：`#/c/<会话 id>`。主进程开窗口时写上，渲染层据此知道自己是副窗口、该显示哪个会话；
 * 副窗口里换了会话会同步改地址，主进程读地址就知道哪个窗口正显示着哪个会话。
 */
const PREFIX = '#/c/';

export function conversationHash(conversationId: string | null): string {
  return PREFIX + encodeURIComponent(conversationId ?? '');
}

/** 不是副窗口时返回 null；副窗口停在新会话页时 conversationId 为 null */
export function parseConversationHash(url: string): { conversationId: string | null } | null {
  const at = url.indexOf(PREFIX);
  if (at < 0) return null;
  try {
    return { conversationId: decodeURIComponent(url.slice(at + PREFIX.length)) || null };
  } catch {
    // 地址被截断或手工改坏：仍按副窗口处理，只是没有会话可显示
    return { conversationId: null };
  }
}

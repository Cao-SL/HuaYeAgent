import { toast } from '@huaye/ui';
import { QUEUE_LIMIT } from '../../../shared/api';
import { t } from '../i18n/core';
import { useApp } from '../stores/app';
import { useChat } from '../stores/chat';

/** 与在输入框里按发送等价：模型、权限模式、思考强度、运行中排队都由对话区处理 */
type Sender = (text: string) => Promise<boolean>;

const senders = new Map<string, Sender>();
const waiting = new Map<string, Set<(send: Sender) => void>>();

// 空串代表还没创建的新会话
const keyOf = (conversationId: string | null): string => conversationId ?? '';

/** 对话区挂载时登记自己的发送函数；返回注销函数 */
export function registerSender(conversationId: string | null, send: Sender): () => void {
  const key = keyOf(conversationId);
  senders.set(key, send);
  waiting.get(key)?.forEach((resolve) => resolve(send));
  waiting.delete(key);
  return () => {
    if (senders.get(key) === send) senders.delete(key);
  };
}

const MOUNT_TIMEOUT_MS = 3000;

/** 主区域正显示「作品」等页面时对话区没有挂载：切回对话再发，用户也正好看到回复 */
function openChat(conversationId: string | null): Promise<Sender | undefined> {
  const key = keyOf(conversationId);
  return new Promise((resolve) => {
    const list = waiting.get(key) ?? new Set();
    waiting.set(key, list.add(resolve));
    setTimeout(() => {
      list.delete(resolve);
      resolve(undefined);
    }, MOUNT_TIMEOUT_MS);
    const app = useApp.getState();
    if (app.activeId !== conversationId) app.selectConversation(conversationId);
    else app.setView('chat');
  });
}

/** 从输入框以外的地方（改动面板、审查卡片、命令面板）发一条消息。没发出去时已经提示过原因，返回 false */
export async function sendMessage(conversationId: string | null, text: string): Promise<boolean> {
  if (conversationId) {
    const { runs, queued } = useChat.getState();
    if (runs[conversationId] && (queued[conversationId]?.length ?? 0) >= QUEUE_LIMIT) {
      toast.error(t('composer.queue.full', { count: QUEUE_LIMIT }));
      return false;
    }
  }
  const send = senders.get(keyOf(conversationId)) ?? (await openChat(conversationId));
  if (!send) {
    toast.error(t('review.sendFailed'));
    return false;
  }
  return send(text);
}

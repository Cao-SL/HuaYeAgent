import { toast } from '@huaye/ui';
import { t } from '../i18n/core';
import { api } from './api';

/** 当前引擎做不到立即插话时说明一声，否则用户会以为快捷键没生效 */
export function noticeSteerDeferred(): void {
  toast.info(t('chat.steerDeferred'));
}

export async function steerQueued(conversationId: string): Promise<void> {
  if ((await api.chat.steer(conversationId)) === 'deferred') noticeSteerDeferred();
}

import { toast } from '@huaye/ui';
import { api } from './api';

export function openInNewWindow(conversationId: string): void {
  void api.window.openConversation(conversationId).catch((e: Error) => toast.error(e.message));
}

import { useEffect } from 'react';
import { toast } from '@huaye/ui';
import type { ScheduledTask } from '@huaye/shared';
import type { ScheduledTaskInfo } from '../../../../shared/api';
import { api, onEvent } from '../../lib/api';
import { t } from '../../i18n/core';
import { useApp } from '../../stores/app';
import { attempt } from '../panel/shared';
import { describeReason } from './describe';

export async function runTask(task: ScheduledTask): Promise<void> {
  const run = await attempt(() => api.scheduled.runNow(task.id));
  if (!run) return;
  const params = { name: task.name };
  const id = run.conversationId;
  if (run.status === 'started') {
    toast.success(t('scheduled.runStarted', params), id ? { action: { label: t('common.open'), onClick: () => useApp.getState().selectConversation(id) } } : undefined);
  } else if (run.status === 'skipped') toast.warning(t('scheduled.runSkipped', params), { description: describeReason(run.reason) });
  else toast.error(t('scheduled.runFailed', params), { description: describeReason(run.reason) });
}

export function setTaskEnabled(task: ScheduledTask, enabled: boolean): Promise<ScheduledTaskInfo | undefined> {
  return attempt(() => api.scheduled.setEnabled(task.id, enabled));
}

/** 任务有变化、或有会话跑完时刷新 */
export function useScheduledRefresh(reload: () => Promise<void>): void {
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    // run_end 发出时主进程还没把这个会话从运行列表里拿掉，稍等再读，否则会一直停在「运行中」
    const soon = (): void => {
      clearTimeout(timer);
      timer = setTimeout(() => void reload(), 300);
    };
    const offs = [
      onEvent('scheduled:changed', () => void reload()),
      onEvent('conversation:updated', soon),
      onEvent('agent:event', (e) => {
        if (e.type === 'run_end') soon();
      }),
    ];
    return () => {
      clearTimeout(timer);
      offs.forEach((off) => off());
    };
  }, [reload]);
}

import { create } from 'zustand';
import { toastUndo } from '@huaye/ui';
import type { ScheduledTask } from '@huaye/shared';
import { api } from '../../lib/api';
import { t } from '../../i18n/core';
import { attempt } from '../panel/shared';

/**
 * 删除会连同运行历史一起清掉，补不回来，所以先只从界面隐藏，撤销提示消失后才真正删除。
 * 放在模块级：提示是全局的，切到别的页面后仍然能撤销。
 */
export const usePendingDelete = create<{ hidden: ReadonlySet<string> }>(() => ({ hidden: new Set() }));

const pending = new Set<string>();

function setHidden(id: string, hide: boolean): void {
  const next = new Set(usePendingDelete.getState().hidden);
  if (hide) next.add(id);
  else next.delete(id);
  usePendingDelete.setState({ hidden: next });
}

async function commit(id: string): Promise<void> {
  if (!pending.delete(id)) return;
  const ok = await attempt(async () => {
    await api.scheduled.delete(id);
    return true;
  }, t('common.deleteFailed'));
  // 成功后不恢复显示：列表刷新前会闪一下已删除的任务
  if (!ok) setHidden(id, false);
}

export function deleteTask(task: ScheduledTask): void {
  if (pending.has(task.id)) return;
  pending.add(task.id);
  setHidden(task.id, true);
  toastUndo(
    t('scheduled.deleted', { name: task.name }),
    () => {
      if (pending.delete(task.id)) setHidden(task.id, false);
    },
    // 时机跟着提示走而不是另设定时器：鼠标停在提示上时它不会消失
    { onAutoClose: () => void commit(task.id), onDismiss: () => void commit(task.id) },
  );
}

// 提示还没消失就关窗口：不提交的话，下次打开任务又回来了，还会继续定时运行
window.addEventListener('pagehide', () => {
  for (const id of [...pending]) void commit(id);
});

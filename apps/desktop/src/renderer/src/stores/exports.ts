import { create } from 'zustand';
import { toast } from '@huaye/ui';
import { api } from '../lib/api';
import { t, type MessageKey } from '../i18n';

type ExportKind = 'markdown' | 'deck' | 'asset';

/** run 返回 false 表示用户在保存对话框里取消了 */
const KINDS: Record<ExportKind, { run(id: string): Promise<boolean>; loading: MessageKey; done: MessageKey; failed: MessageKey }> = {
  markdown: { run: (id) => api.conversations.exportMarkdown(id), loading: 'works.exporting', done: 'chat.exported', failed: 'deck.exportFailed' },
  deck: { run: (id) => api.decks.exportPptx(id), loading: 'works.exporting', done: 'deck.exported', failed: 'deck.exportFailed' },
  asset: { run: (id) => api.assets.saveAs(id), loading: 'works.saving', done: 'common.saved', failed: 'common.saveFailed' },
};

const keyOf = (kind: ExportKind, id: string): string => `${kind}:${id}`;

/** 正在导出的内容。放在共享状态里：同一份文稿在对话、面板、作品页都有导出按钮，在一处导出时另一处也不能再点 */
const useExports = create<{ busy: Record<string, true | undefined> }>(() => ({ busy: {} }));

export function useExporting(kind: ExportKind, id: string | undefined): boolean {
  return useExports((s) => id !== undefined && !!s.busy[keyOf(kind, id)]);
}

/**
 * 导出或另存为。进度用提示显示而不只靠按钮：菜单项点完就收起了，图片上的按钮鼠标移开就看不见。
 * 同一份内容还没导出完时再次调用不做任何事，免得弹出两个保存对话框。
 */
export async function exportToFile(kind: ExportKind, id: string): Promise<void> {
  const key = keyOf(kind, id);
  if (useExports.getState().busy[key]) return;
  const setBusy = (on: boolean): void => useExports.setState((s) => ({ busy: { ...s.busy, [key]: on || undefined } }));
  const { run, loading, done, failed } = KINDS[kind];
  setBusy(true);
  const toastId = toast.loading(t(loading));
  try {
    if (await run(id)) toast.success(t(done), { id: toastId });
    else toast.dismiss(toastId);
  } catch (e) {
    toast.error(t(failed), { id: toastId, description: e instanceof Error ? e.message : String(e) });
  } finally {
    setBusy(false);
  }
}

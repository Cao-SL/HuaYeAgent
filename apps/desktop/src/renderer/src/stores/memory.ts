import { create } from 'zustand';
import { toast, toastUndo } from '@huaye/ui';
import type { MemoryInput, MemoryRecord } from '@huaye/shared';
import { t } from '../i18n/core';
import { api, onEvent } from '../lib/api';

/** 已存的记忆。设置页和对话里「记住了」那一行共用一份，一处删了另一处马上知道 */

interface MemoryStore {
  /** null：还没读到。最近修改的在前 */
  records: MemoryRecord[] | null;
  loadFailed: boolean;
  load(): Promise<void>;
  /** 失败时已经提示过，返回 null */
  save(input: MemoryInput): Promise<MemoryRecord | null>;
  /** 删除并给出「撤销」 */
  remove(id: string): Promise<void>;
}

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** 每次读取或本地改动加一：在这之前发出的读取可能带着改动前的内容，回来了也不能用 */
let version = 0;

export const useMemory = create<MemoryStore>((set, get) => {
  const put = (record: MemoryRecord): void => {
    version++;
    const { records } = get();
    // 还没读到列表时不能只放这一条，会被当成全部；随后的读取会带上它
    if (records) set({ records: [record, ...records.filter((m) => m.id !== record.id)].sort((a, b) => b.updatedAt - a.updatedAt) });
  };
  const drop = (id: string): void => {
    version++;
    set({ records: get().records?.filter((m) => m.id !== id) ?? null });
  };

  const restore = async (record: MemoryRecord): Promise<void> => {
    put(record);
    try {
      await api.memory.restore(record);
    } catch (e) {
      drop(record.id);
      toast.error(t('memory.restoreFailed'), { description: message(e) });
    }
    await get().load();
  };

  return {
    records: null,
    loadFailed: false,

    async load() {
      const mine = ++version;
      try {
        const records = await api.memory.list();
        if (mine === version) set({ records, loadFailed: false });
      } catch {
        // 读过的内容留着：总比换成一片空白有用
        if (mine === version) set({ loadFailed: true });
      }
    },

    async save(input) {
      try {
        const saved = await api.memory.save(input);
        put(saved);
        void get().load();
        return saved;
      } catch (e) {
        toast.error(t('common.saveFailed'), { description: message(e) });
        return null;
      }
    },

    async remove(id) {
      const record = get().records?.find((m) => m.id === id);
      if (!record) return;
      drop(id);
      try {
        await api.memory.delete(id);
      } catch (e) {
        put(record);
        toast.error(t('common.deleteFailed'), { description: message(e) });
        void get().load();
        return;
      }
      toastUndo(t('memory.deleted', { title: record.title }), () => void restore(record));
      void get().load();
    },
  };
});

// AI 存的、别的窗口里改的都要反映过来。没人要看记忆之前不用读
onEvent('memory:changed', () => {
  if (version > 0) void useMemory.getState().load();
});

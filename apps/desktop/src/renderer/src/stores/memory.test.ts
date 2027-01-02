import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { MemoryInput, MemoryRecord } from '@huaye/shared';

const list = vi.fn<() => Promise<MemoryRecord[]>>();
const save = vi.fn<(input: MemoryInput) => Promise<MemoryRecord>>();
const del = vi.fn<(id: string) => Promise<void>>();
const restore = vi.fn<(record: MemoryRecord) => Promise<void>>();
const listeners = new Map<string, () => void>();
vi.mock('../lib/api', () => ({
  api: { memory: { list: () => list(), save: (i: MemoryInput) => save(i), delete: (id: string) => del(id), restore: (r: MemoryRecord) => restore(r) } },
  onEvent: (event: string, cb: () => void) => {
    listeners.set(event, cb);
    return () => listeners.delete(event);
  },
}));
const toast = { error: vi.fn() };
const toastUndo = vi.fn<(message: string, undo: () => void) => void>();
vi.mock('@huaye/ui', () => ({ toast, toastUndo }));

const { useMemory } = await import('./memory');

const memo = (id: string, updatedAt: number, patch: Partial<MemoryRecord> = {}): MemoryRecord => ({
  id,
  scope: 'global',
  type: 'user',
  title: `标题 ${id}`,
  description: '',
  content: '正文',
  source: 'ai',
  createdAt: 0,
  updatedAt,
  ...patch,
});
const ids = (): string[] | undefined => useMemory.getState().records?.map((m) => m.id);
const settle = (): Promise<void> => new Promise((r) => setTimeout(r));

/** 主进程里的记忆：接口都改它，读到的就是改完之后的 */
let db: MemoryRecord[] = [];

it('没人看过记忆时，收到变化也不去读', () => {
  list.mockResolvedValue([]);
  listeners.get('memory:changed')!();
  expect(list).not.toHaveBeenCalled();
});

describe('记忆的状态', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    db = [memo('b', 2), memo('a', 1)];
    list.mockReset().mockImplementation(async () => [...db]);
    save.mockReset().mockImplementation(async (i) => {
      const saved = memo(i.id ?? 'new', 9, { title: i.title });
      db = [saved, ...db.filter((m) => m.id !== saved.id)];
      return saved;
    });
    del.mockReset().mockImplementation(async (id) => {
      db = db.filter((m) => m.id !== id);
    });
    restore.mockReset().mockImplementation(async (r) => {
      db = [...db, r].sort((x, y) => y.updatedAt - x.updatedAt);
    });
    useMemory.setState({ records: null, loadFailed: false });
    await useMemory.getState().load();
  });

  it('AI 存了新的：重新拉列表', async () => {
    db = [memo('c', 3), ...db];
    listeners.get('memory:changed')!();
    await settle();
    expect(ids()).toEqual(['c', 'b', 'a']);
  });

  it('读取失败：标记失败，读过的内容留着；再读成功就恢复', async () => {
    list.mockRejectedValueOnce(new Error('x'));
    await useMemory.getState().load();
    expect(useMemory.getState().loadFailed).toBe(true);
    expect(ids()).toEqual(['b', 'a']);
    await useMemory.getState().load();
    expect(useMemory.getState().loadFailed).toBe(false);
  });

  it('保存后立刻排到最前；失败时提示并返回 null，列表不变', async () => {
    const saved = await useMemory.getState().save({ id: 'a', scope: 'global', type: 'user', title: '新标题', content: 'x' });
    expect(saved?.title).toBe('新标题');
    expect(ids()).toEqual(['a', 'b']);
    save.mockRejectedValueOnce(new Error('到上限了'));
    expect(await useMemory.getState().save({ scope: 'global', type: 'user', title: 't', content: 'x' })).toBeNull();
    expect(toast.error).toHaveBeenCalledWith('保存失败', { description: '到上限了' });
    expect(ids()).toEqual(['a', 'b']);
  });

  it('删除立刻消失，撤销后原样回来', async () => {
    const removed = db[0]!;
    const done = useMemory.getState().remove('b');
    expect(ids()).toEqual(['a']);
    await done;
    expect(del).toHaveBeenCalledWith('b');
    expect(toastUndo).toHaveBeenCalledWith('已删除记忆「标题 b」', expect.any(Function));
    toastUndo.mock.calls[0]![1]();
    expect(ids()).toEqual(['b', 'a']);
    expect(restore).toHaveBeenCalledWith(removed);
    await settle();
    expect(ids()).toEqual(['b', 'a']);
  });

  it('删除失败：放回列表，不给撤销', async () => {
    del.mockRejectedValueOnce(new Error('x'));
    await useMemory.getState().remove('b');
    expect(ids()).toEqual(['b', 'a']);
    expect(toastUndo).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledTimes(1);
  });

  it('撤销失败：不留在列表里装作恢复了', async () => {
    await useMemory.getState().remove('b');
    restore.mockRejectedValueOnce(new Error('x'));
    toastUndo.mock.calls[0]![1]();
    await settle();
    expect(ids()).toEqual(['a']);
    expect(toast.error).toHaveBeenCalledWith('没有恢复成功', { description: 'x' });
  });

  it('删除之前发出的读取晚回来：不会让删掉的那条又冒出来', async () => {
    let finish: (r: MemoryRecord[]) => void = () => undefined;
    list.mockImplementationOnce(() => new Promise((r) => (finish = r)));
    const stale = useMemory.getState().load();
    const before = [...db];
    const done = useMemory.getState().remove('b');
    finish(before);
    await stale;
    expect(ids()).toEqual(['a']);
    await done;
    await settle();
    expect(ids()).toEqual(['a']);
  });

  it('不在列表里的不重复删', async () => {
    await useMemory.getState().remove('zzz');
    expect(del).not.toHaveBeenCalled();
  });
});

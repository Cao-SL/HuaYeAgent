import { beforeEach, describe, expect, it, vi } from 'vitest';

const exportPptx = vi.fn<(id: string) => Promise<boolean>>();
vi.mock('../lib/api', () => ({ api: { decks: { exportPptx: (id: string) => exportPptx(id) } } }));
const toast = vi.hoisted(() => ({ loading: vi.fn(() => 7), success: vi.fn(), error: vi.fn(), dismiss: vi.fn() }));
vi.mock('@huaye/ui', () => ({ toast }));

const { exportToFile } = await import('./exports');

describe('exportToFile', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    exportPptx.mockReset();
  });

  it('进行中显示提示，完成后同一条提示变成成功', async () => {
    let finish = (_: boolean): void => undefined;
    exportPptx.mockImplementationOnce(() => new Promise((r) => (finish = r)));
    const done = exportToFile('deck', 'd');
    expect(toast.loading).toHaveBeenCalledTimes(1);
    expect(toast.success).not.toHaveBeenCalled();
    finish(true);
    await done;
    expect(toast.success).toHaveBeenCalledWith(expect.any(String), { id: 7 });
  });

  it('没导出完时再点不会导出第二次；别的文稿不受影响；完成后可以再导出', async () => {
    let finish = (_: boolean): void => undefined;
    exportPptx.mockImplementationOnce(() => new Promise((r) => (finish = r))).mockResolvedValue(true);
    const first = exportToFile('deck', 'd');
    await exportToFile('deck', 'd');
    expect(exportPptx).toHaveBeenCalledTimes(1);
    await exportToFile('deck', 'other');
    expect(exportPptx).toHaveBeenCalledTimes(2);
    finish(true);
    await first;
    await exportToFile('deck', 'd');
    expect(exportPptx).toHaveBeenCalledTimes(3);
  });

  it('用户取消时收起提示；失败时说明原因，之后可以重试', async () => {
    exportPptx.mockResolvedValueOnce(false);
    await exportToFile('deck', 'd');
    expect(toast.dismiss).toHaveBeenCalledWith(7);
    expect(toast.success).not.toHaveBeenCalled();
    exportPptx.mockRejectedValueOnce(new Error('磁盘已满'));
    await exportToFile('deck', 'd');
    expect(toast.error).toHaveBeenCalledWith(expect.any(String), { id: 7, description: '磁盘已满' });
    exportPptx.mockResolvedValueOnce(true);
    await exportToFile('deck', 'd');
    expect(toast.success).toHaveBeenCalledTimes(1);
  });
});

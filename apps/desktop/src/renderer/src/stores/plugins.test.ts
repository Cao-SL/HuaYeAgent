import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PluginCommand, PluginInfo } from '../../../shared/api';

const plugins = {
  list: vi.fn<() => Promise<PluginInfo[]>>(),
  commands: vi.fn<() => Promise<PluginCommand[]>>(),
  setEnabled: vi.fn<(name: string, enabled: boolean) => Promise<PluginInfo>>(),
  uninstall: vi.fn<(name: string) => Promise<string>>(),
  undoUninstall: vi.fn<(token: string) => Promise<PluginInfo | null>>(),
};
vi.mock('../lib/api', () => ({ api: { plugins }, onEvent: () => () => undefined }));
const toast = { error: vi.fn() };
const toastUndo = vi.fn<(message: string, undo: () => void) => void>();
vi.mock('@huaye/ui', () => ({ toast, toastUndo }));

const { usePlugins } = await import('./plugins');

const info = (name: string, enabled = true): PluginInfo => ({
  name,
  description: '',
  skills: [],
  commands: [],
  mcpServers: [],
  unsupported: [],
  enabled,
  installedAt: 0,
  dir: `/plugins/${name}`,
});
const state = (): Array<[string, boolean]> | undefined => usePlugins.getState().plugins?.map((p) => [p.name, p.enabled]);
const settle = (): Promise<void> => new Promise((r) => setTimeout(r));

/** 主进程里装着的插件 */
let db: PluginInfo[] = [];

it('没打开过插件页时，收到变化只读命令', async () => {
  plugins.commands.mockResolvedValue([{ name: 'a:x', plugin: 'a', description: '' }]);
  usePlugins.getState().refresh();
  await settle();
  expect(plugins.list).not.toHaveBeenCalled();
  expect(usePlugins.getState().commands.map((c) => c.name)).toEqual(['a:x']);
});

describe('插件的状态', () => {
  beforeEach(async () => {
    vi.resetAllMocks();
    db = [info('a'), info('b', false)];
    plugins.list.mockImplementation(async () => [...db]);
    plugins.commands.mockResolvedValue([]);
    usePlugins.setState({ plugins: null, loadFailed: false, commands: [] });
    await usePlugins.getState().load();
  });

  it('启停先改界面；失败时拨回去并说明', async () => {
    plugins.setEnabled.mockRejectedValue(new Error('写不进去'));
    const done = usePlugins.getState().setEnabled('a', false);
    expect(state()).toEqual([['a', false], ['b', false]]);
    await done;
    expect(state()).toEqual([['a', true], ['b', false]]);
    expect(toast.error).toHaveBeenCalledWith('操作失败', { description: '写不进去' });
  });

  it('改动之前发出的读取回来晚了，不盖掉改动', async () => {
    let late: (list: PluginInfo[]) => void = () => undefined;
    plugins.list.mockImplementationOnce(() => new Promise((r) => (late = r)));
    const slow = usePlugins.getState().load();
    plugins.setEnabled.mockImplementation(async (name, enabled) => {
      db = db.map((p) => (p.name === name ? { ...p, enabled } : p));
      return db.find((p) => p.name === name)!;
    });
    await usePlugins.getState().setEnabled('b', true);
    late([info('a'), info('b', false)]);
    await slow;
    expect(state()).toEqual([['a', true], ['b', true]]);
  });

  it('卸载后能撤销', async () => {
    plugins.uninstall.mockImplementation(async (name) => {
      db = db.filter((p) => p.name !== name);
      return 'token';
    });
    plugins.undoUninstall.mockImplementation(async () => {
      db = [info('a'), ...db];
      return db[0]!;
    });
    await usePlugins.getState().uninstall('a');
    expect(state()).toEqual([['b', false]]);
    expect(toastUndo.mock.calls[0]![0]).toBe('已卸载插件「a」');
    toastUndo.mock.calls[0]![1]();
    await settle();
    expect(plugins.undoUninstall).toHaveBeenCalledWith('token');
    expect(state()).toEqual([['a', true], ['b', false]]);
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('撤不回来时说明；卸载失败时还留在列表里，没有「撤销」', async () => {
    plugins.uninstall.mockResolvedValueOnce('token').mockRejectedValueOnce(new Error('占用中'));
    plugins.undoUninstall.mockResolvedValue(null);
    await usePlugins.getState().uninstall('a');
    toastUndo.mock.calls[0]![1]();
    await settle();
    expect(toast.error).toHaveBeenCalledWith('没能恢复插件「a」', expect.anything());

    await usePlugins.getState().uninstall('b');
    expect(toastUndo).toHaveBeenCalledTimes(1);
    expect(toast.error).toHaveBeenCalledWith('卸载失败', { description: '占用中' });
    expect(state()).toEqual([['a', true], ['b', false]]);
  });

  it('读不到时留着上一份', async () => {
    plugins.list.mockRejectedValue(new Error('x'));
    plugins.commands.mockRejectedValue(new Error('x'));
    usePlugins.setState({ commands: [{ name: 'a:x', plugin: 'a', description: '' }] });
    usePlugins.getState().refresh();
    await settle();
    expect(usePlugins.getState().loadFailed).toBe(true);
    expect(state()).toHaveLength(2);
    expect(usePlugins.getState().commands).toHaveLength(1);
  });
});

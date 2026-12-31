import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CliInfo } from '../../../shared/api';

const info = vi.fn<(refresh?: boolean) => Promise<CliInfo>>();
const checkLatest = vi.fn<(force?: boolean) => Promise<CliInfo>>();
const update = vi.fn<() => Promise<CliInfo>>();
const listeners = new Map<string, (payload: CliInfo) => void>();
vi.mock('../lib/api', () => ({
  api: {
    settings: { setKv: async () => undefined },
    system: { openExternal: async () => undefined },
    cli: { info: (r?: boolean) => info(r), checkLatest: (f?: boolean) => checkLatest(f), update: () => update() },
  },
  onEvent: (event: string, cb: (payload: CliInfo) => void) => {
    listeners.set(event, cb);
    return () => listeners.delete(event);
  },
}));
const toast = Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() });
vi.mock('@huaye/ui', () => ({ toast }));

const { canUpdateInApp, checkCliUpdates, recheckCli, startCliUpdate, updateAvailable, updateBlockedReason, useCli } = await import('./cli');
const { useApp } = await import('./app');

const make = (extra: Partial<CliInfo> = {}): CliInfo => ({
  state: 'ok',
  version: '2.1.50',
  minVersion: '2.1.0',
  path: '/usr/local/bin/claude',
  installMethod: 'npm',
  latest: { state: 'ok', version: '2.1.50', checkedAt: 1 },
  update: { state: 'idle' },
  busy: false,
  manualCommand: 'claude update',
  ...extra,
});
const latest = (version: string): Partial<CliInfo> => ({ latest: { state: 'ok', version, checkedAt: 1 } });

beforeEach(() => {
  useCli.setState({ info: null, loadFailed: false, checking: false, updating: false, justChecked: false });
  useApp.setState({ settingsOpen: true, settingsTab: 'models' });
  info.mockReset().mockResolvedValue(make());
  checkLatest.mockReset().mockResolvedValue(make());
  update.mockReset();
  toast.mockReset();
  toast.success.mockReset();
  toast.error.mockReset();
});

describe('updateAvailable', () => {
  it.each([
    ['2.1.51', true],
    ['2.2.0', true],
    ['3.0.0', true],
    // 逐段按数字比，不能按字符串比
    ['2.1.100', true],
    ['2.1.50', false],
    ['2.1.9', false],
    ['1.9.99', false],
    ['next', false],
  ])('本机 2.1.50，最新 %s → %s', (version, expected) => {
    expect(updateAvailable(make(latest(version)))).toBe(expected);
  });

  it('没查到最新版本、不知道本机版本时都不算有更新', () => {
    expect(updateAvailable(make({ latest: { state: 'unknown' } }))).toBe(false);
    expect(updateAvailable(make({ latest: { state: 'error', message: 'x', checkedAt: 1 } }))).toBe(false);
    expect(updateAvailable(make({ version: undefined, ...latest('9.0.0') }))).toBe(false);
  });
});

it('canUpdateInApp：找到了 CLI，并且不是包管理器装的', () => {
  expect(canUpdateInApp(make())).toBe(true);
  expect(canUpdateInApp(make({ state: 'too_old', installMethod: 'native' }))).toBe(true);
  expect(canUpdateInApp(make({ installMethod: 'unknown' }))).toBe(true);
  expect(canUpdateInApp(make({ installMethod: 'homebrew' }))).toBe(false);
  expect(canUpdateInApp(make({ installMethod: 'winget' }))).toBe(false);
  expect(canUpdateInApp(make({ state: 'not_found' }))).toBe(false);
  expect(canUpdateInApp(make({ state: 'unusable' }))).toBe(false);
});

it('updateBlockedReason：安装方式、正在更新、有会话在运行', () => {
  expect(updateBlockedReason(make())).toBeNull();
  expect(updateBlockedReason(make({ busy: true }))).toBe('cli.blocked.busy');
  expect(updateBlockedReason(make({ update: { state: 'running', startedAt: 1 }, busy: true }))).toBe('cli.update.running');
  expect(updateBlockedReason(make({ installMethod: 'homebrew', busy: true }))).toBe('cli.blocked.homebrew');
  expect(updateBlockedReason(make({ installMethod: 'winget' }))).toBe('cli.blocked.winget');
});

describe('状态', () => {
  it('cli:changed 直接更新，包括别的窗口发起的更新', () => {
    const next = make({ update: { state: 'running', startedAt: 1 } });
    listeners.get('cli:changed')?.(next);
    expect(useCli.getState().info).toBe(next);
  });

  it('读取失败时记下来并抛给调用方，之后读到了就清掉', async () => {
    info.mockRejectedValueOnce(new Error('x'));
    await expect(useCli.getState().load()).rejects.toThrow('x');
    expect(useCli.getState().loadFailed).toBe(true);
    await useCli.getState().load();
    expect(useCli.getState()).toMatchObject({ loadFailed: false, info: { version: '2.1.50' } });
  });

  it('更新还没结束时再点，只发一次请求；结束后可以再发', async () => {
    let finish!: (i: CliInfo) => void;
    update.mockReturnValueOnce(new Promise((r) => (finish = r)));
    const first = useCli.getState().update();
    const second = useCli.getState().update();
    void startCliUpdate();
    expect(update).toHaveBeenCalledTimes(1);
    expect(useCli.getState().updating).toBe(true);
    finish(make());
    expect(await second).toBe(await first);
    expect(useCli.getState().updating).toBe(false);
    update.mockResolvedValueOnce(make());
    await useCli.getState().update();
    expect(update).toHaveBeenCalledTimes(2);
  });
});

describe('检查更新', () => {
  it('先重新检测本机，再查最新；查到了标记为刚检查过', async () => {
    await checkCliUpdates();
    expect(info).toHaveBeenCalledWith(true);
    expect(checkLatest).toHaveBeenCalledWith(true);
    expect(useCli.getState()).toMatchObject({ checking: false, justChecked: true });
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('查不到时提示原因，不说已是最新', async () => {
    checkLatest.mockResolvedValue(make({ latest: { state: 'error', message: '连接超时', checkedAt: 1 } }));
    await checkCliUpdates();
    expect(toast.error).toHaveBeenCalledWith(expect.any(String), { description: '连接超时' });
    expect(useCli.getState().justChecked).toBe(false);
  });

  it('没装时不去查最新；正在更新时什么都不做', async () => {
    info.mockResolvedValue(make({ state: 'not_found', version: undefined }));
    await checkCliUpdates();
    expect(checkLatest).not.toHaveBeenCalled();
    useCli.setState({ info: make({ update: { state: 'running', startedAt: 1 } }) });
    await checkCliUpdates();
    expect(info).toHaveBeenCalledTimes(1);
  });

  it('重新检测时查不到最新版本不提示', async () => {
    checkLatest.mockRejectedValue(new Error('x'));
    await recheckCli();
    expect(checkLatest).toHaveBeenCalledWith(undefined);
    expect(toast.error).not.toHaveBeenCalled();
  });
});

describe('更新结束后的提示', () => {
  const failed: CliInfo['update'] = { state: 'failed', message: '没有权限', output: 'EACCES', finishedAt: 5 };

  it('版本变了：说明更新到哪个版本，并给出更新说明', async () => {
    update.mockResolvedValue(make({ version: '2.1.60', update: { state: 'done', from: '2.1.50', to: '2.1.60', changed: true, finishedAt: 5 } }));
    await startCliUpdate();
    expect(toast.success).toHaveBeenCalledWith(expect.stringContaining('2.1.60'), { action: expect.objectContaining({ label: '更新说明' }) });
  });

  it('本来就是最新', async () => {
    update.mockResolvedValue(make({ update: { state: 'done', changed: false, finishedAt: 5 } }));
    await startCliUpdate();
    expect(toast.success).toHaveBeenCalledWith('已是最新版本');
  });

  it('命令没报错但没装上新版本：不说已是最新，页面上还写着可更新', async () => {
    update.mockResolvedValue(make({ ...latest('2.1.60'), update: { state: 'done', changed: false, finishedAt: 5 } }));
    await startCliUpdate();
    expect(toast.success).not.toHaveBeenCalled();
    expect(toast).toHaveBeenCalledWith('没有装上新版本，仍是 2.1.50', { description: expect.stringContaining('2.1.60') });
  });

  it('失败：在模型服务页时由页面显示，离开后才提示', async () => {
    update.mockResolvedValue(make({ update: failed }));
    await startCliUpdate();
    expect(toast.error).not.toHaveBeenCalled();
    useCli.setState({ info: null });
    useApp.setState({ settingsOpen: false });
    await startCliUpdate();
    expect(toast.error).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ description: '没有权限' }));
  });

  it('主进程没有执行、返回上一次的结果时，不当成这次的', async () => {
    const old = make({ update: { state: 'done', to: '2.1.50', changed: true, finishedAt: 5 }, busy: true });
    useCli.setState({ info: old });
    update.mockResolvedValue(old);
    await startCliUpdate();
    expect(toast.success).not.toHaveBeenCalled();
    expect(toast).toHaveBeenCalledWith('有会话正在由 Claude CLI 运行，结束后再更新');
  });
});

import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Store } from '@huaye/storage';
import type { PrCheck, PrInfo, PrStatus } from '../shared/api';
import { conversationsAt, failureKey, MAX_ATTEMPTS, pendingFailures, PrWatcher, type PrWatchDeps } from './pr-watch';

const url = (run: number, job: number) => `https://github.com/o/r/actions/runs/${run}/job/${job}`;
const failed = (name: string, extra: Partial<PrCheck> = {}): PrCheck => ({ name, state: 'failure', url: url(1, 1), completedAt: 'T1', ...extra });
const pr = (checks: PrCheck[], extra: Partial<PrInfo> = {}): PrInfo => ({
  number: 7,
  title: 't',
  url: 'https://github.com/o/r/pull/7',
  state: 'open',
  draft: false,
  branch: 'feat/x',
  base: 'main',
  mergeable: 'mergeable',
  autoMerge: false,
  checks,
  ...extra,
});

it('conversationsAt：同一目录的所有会话，路径写法不同和已归档的也算', () => {
  const store = new Store(':memory:');
  try {
    const [a, b, c] = [join('/w', 'app'), join('/w', 'app', 'x', '..') + '/', join('/w', 'app2')].map((path) => store.addProject({ name: 'p', path }));
    const one = store.createConversation({ projectId: a!.id });
    const two = store.createConversation({ projectId: b!.id, archivedAt: 1 });
    store.createConversation({ projectId: c!.id });
    store.createConversation();
    expect(conversationsAt(store, a!.path).sort()).toEqual([one.id, two.id].sort());
  } finally {
    store.close();
  }
});

describe('failureKey', () => {
  it('同一次失败相同；重跑、换检查、换仓库都不同', () => {
    const base = failureKey(pr([]), failed('a'));
    expect(failureKey(pr([]), failed('a'))).toBe(base);
    expect(failureKey(pr([]), failed('a', { completedAt: 'T2' }))).not.toBe(base);
    expect(failureKey(pr([]), failed('b'))).not.toBe(base);
    expect(failureKey(pr([], { url: 'https://github.com/o/other/pull/7' }), failed('a'))).not.toBe(base);
  });
});

describe('pendingFailures', () => {
  it('去掉发过的，只留新的失败', () => {
    const p = pr([failed('a'), failed('b'), { name: 'c', state: 'success' }]);
    expect(pendingFailures(p, new Set()).map((c) => c.name)).toEqual(['a', 'b']);
    expect(pendingFailures(p, new Set([failureKey(p, p.checks[0]!)])).map((c) => c.name)).toEqual(['b']);
  });

  it('同一次运行还没结束时先等着，其他运行不受影响', () => {
    const p = pr([failed('a'), { name: 'b', state: 'pending', url: url(1, 2) }, failed('c', { url: url(2, 1) }), failed('ext', { url: 'https://ci/1' })]);
    expect(pendingFailures(p, new Set()).map((c) => c.name)).toEqual(['c', 'ext']);
  });

  it('已合并或关闭的 PR 不处理', () => {
    expect(pendingFailures(pr([failed('a')], { state: 'merged' }), new Set())).toEqual([]);
  });
});

describe('PrWatcher', () => {
  let kv: Map<string, unknown>;
  let current: PrStatus;
  let running: Set<string>;
  let deps: { [K in keyof PrWatchDeps]: ReturnType<typeof vi.fn<PrWatchDeps[K]>> };
  let watcher: PrWatcher;

  beforeEach(() => {
    kv = new Map();
    running = new Set();
    current = { availability: 'ok', branch: 'feat/x', pr: pr([failed('a')]) };
    deps = {
      getKv: vi.fn((k: string) => kv.get(k)),
      setKv: vi.fn((k: string, v: unknown) => void kv.set(k, v)),
      projectPath: vi.fn((): string | undefined => '/p'),
      conversationsAt: vi.fn(() => ['c1', 'c2', 'other']),
      isRunning: vi.fn((id: string) => running.has(id)),
      alreadyInChat: vi.fn(() => false),
      status: vi.fn(async () => current),
      logs: vi.fn(async (_path: string, p: PrInfo) => p.checks.filter((c) => c.state === 'failure').map((c) => ({ name: c.name, log: `log of ${c.name}` }))),
      send: vi.fn(async (): Promise<unknown> => undefined),
      notify: vi.fn(),
    };
    watcher = new PrWatcher(deps);
  });

  it('开关保存在 kv 里；内容损坏时当作没开', () => {
    expect(watcher.isEnabled('c1')).toBe(false);
    watcher.setEnabled('c1', true);
    watcher.setEnabled('c1', true);
    watcher.setEnabled('c2', true);
    expect(kv.get('pr.autofix')).toEqual(['c1', 'c2']);
    expect(new PrWatcher(deps).isEnabled('c1')).toBe(true);
    watcher.setEnabled('c1', false);
    expect(watcher.isEnabled('c1')).toBe(false);
    kv.set('pr.autofix', { broken: true });
    expect(watcher.isEnabled('c2')).toBe(false);
  });

  it('没开的会话不检查', async () => {
    await watcher.tick();
    expect(deps.status).not.toHaveBeenCalled();
  });

  it('同一次失败只发一次，再次失败会再发', async () => {
    watcher.setEnabled('c1', true);
    await watcher.tick();
    await watcher.tick();
    expect(deps.send).toHaveBeenCalledTimes(1);
    expect(deps.send.mock.calls[0]).toEqual(['c1', expect.stringContaining('log of a')]);

    current = { availability: 'ok', pr: pr([failed('a', { completedAt: 'T2' })]) };
    await watcher.tick();
    expect(deps.send).toHaveBeenCalledTimes(2);
  });

  it('后来又有别的检查失败时，只发新的那项', async () => {
    watcher.setEnabled('c1', true);
    await watcher.tick();
    current = { availability: 'ok', pr: pr([failed('a'), failed('b')]) };
    await watcher.tick();
    const text = deps.send.mock.calls[1]?.[1];
    expect(text).toContain('log of b');
    expect(text).not.toContain('log of a');
  });

  it('会话运行中先不发，空闲后再发；取日志期间开始运行或关掉开关也不发', async () => {
    watcher.setEnabled('c1', true);
    running.add('c1');
    await watcher.tick();
    expect(deps.status).not.toHaveBeenCalled();

    running.clear();
    deps.logs.mockImplementationOnce(async () => {
      running.add('c1');
      return [];
    });
    await watcher.tick();
    running.clear();
    deps.logs.mockImplementationOnce(async () => {
      watcher.setEnabled('c1', false);
      return [];
    });
    await watcher.tick();
    expect(deps.send).not.toHaveBeenCalled();

    watcher.setEnabled('c1', true);
    await watcher.tick();
    expect(deps.send).toHaveBeenCalledTimes(1);
  });

  it('同一目录上有别的会话在运行时，这一轮跳过；取日志期间开始运行也不发', async () => {
    watcher.setEnabled('c1', true);
    running.add('other');
    await watcher.tick();
    expect(deps.status).not.toHaveBeenCalled();
    running.clear();
    deps.logs.mockImplementationOnce(async () => {
      running.add('other');
      return [];
    });
    await watcher.tick();
    expect(deps.send).not.toHaveBeenCalled();
    running.clear();
    await watcher.tick();
    expect(deps.send).toHaveBeenCalledTimes(1);
  });

  it('同一目录上的别的会话已经收到过这次失败时不再发', async () => {
    watcher.setEnabled('c1', true);
    deps.alreadyInChat.mockImplementation((id: string) => id === 'other');
    await watcher.tick();
    expect(deps.send).not.toHaveBeenCalled();
  });

  describe('次数上限', () => {
    const failAgain = async (n: number): Promise<void> => {
      current = { availability: 'ok', pr: pr([failed('a', { completedAt: `T${n}` })]) };
      await watcher.tick();
    };

    it('连续修 3 次仍失败时关掉开关并通知，重新打开后从头算', async () => {
      watcher.setEnabled('c1', true);
      watcher.setEnabled('c2', true);
      watcher.setEnabled('elsewhere', true);
      const onAtStop: boolean[] = [];
      const onStopped = vi.fn<(ids: string[]) => void>(() => void onAtStop.push(watcher.isEnabled('c1')));
      watcher.onStopped = onStopped;
      for (let i = 1; i <= MAX_ATTEMPTS; i++) await failAgain(i);
      expect(deps.send).toHaveBeenCalledTimes(3);
      expect(deps.notify).not.toHaveBeenCalled();
      expect(onStopped).not.toHaveBeenCalled();
      deps.projectPath.mockImplementation((id) => (id === 'elsewhere' ? undefined : '/p'));
      await failAgain(9);
      expect(deps.send).toHaveBeenCalledTimes(3);
      expect(deps.notify).toHaveBeenCalledTimes(1);
      expect(deps.notify.mock.calls[0]?.[1]).toContain('PR #7');
      // 同一目录上的都关掉，否则另一个会接着修同一个 PR
      expect(kv.get('pr.autofix')).toEqual(['elsewhere']);
      expect(onStopped.mock.calls).toEqual([[['c1', 'c2']]]);
      // 界面收到通知后可能马上重新读开关，那时必须已经是关
      expect(onAtStop).toEqual([false]);
      watcher.setEnabled('c1', true);
      await watcher.tick();
      expect(deps.send).toHaveBeenCalledTimes(4);
    });

    it('全部通过一次就清零；没有检查不算通过', async () => {
      watcher.setEnabled('c1', true);
      await failAgain(1);
      await failAgain(2);
      current = { availability: 'ok', pr: pr([]) };
      await watcher.tick();
      expect(kv.get('pr.autofix.attempts')).toEqual({ [pr([]).url]: 2 });
      current = { availability: 'ok', pr: pr([{ name: 'a', state: 'success' }]) };
      await watcher.tick();
      expect(kv.get('pr.autofix.attempts')).toEqual({});
      for (let i = 3; i < 6; i++) await failAgain(i);
      expect(deps.send).toHaveBeenCalledTimes(5);
      expect(watcher.isEnabled('c1')).toBe(true);
    });
  });

  it('两个会话在同一个项目上时只交给一个', async () => {
    watcher.setEnabled('c1', true);
    watcher.setEnabled('c2', true);
    await watcher.tick();
    expect(deps.send.mock.calls.map((c) => c[0])).toEqual(['c1']);
  });

  it('用户手动发过的不再重复发；已归档等没有目录的跳过', async () => {
    watcher.setEnabled('c1', true);
    deps.alreadyInChat.mockReturnValue(true);
    await watcher.tick();
    deps.alreadyInChat.mockReturnValue(false);
    deps.projectPath.mockReturnValue(undefined);
    await watcher.tick();
    expect(deps.send).not.toHaveBeenCalled();
  });

  it('一个会话出错不影响其他会话；发送失败下次重试', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    watcher.setEnabled('c1', true);
    watcher.setEnabled('c2', true);
    deps.send.mockRejectedValueOnce(new Error('boom'));
    await watcher.tick();
    expect(deps.send.mock.calls.map((c) => c[0])).toEqual(['c1', 'c2']);
    warn.mockRestore();
  });

  it('上一轮没结束时不重叠执行；停止后不再触发', async () => {
    vi.useFakeTimers();
    try {
      watcher.setEnabled('c1', true);
      await Promise.all([watcher.tick(), watcher.tick()]);
      expect(deps.status).toHaveBeenCalledTimes(1);
      watcher.start();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(deps.status).toHaveBeenCalledTimes(2);
      watcher.stop();
      await vi.advanceTimersByTimeAsync(180_000);
      expect(deps.status).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});

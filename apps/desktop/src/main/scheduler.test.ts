import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Store } from '@huaye/storage';
import type { TaskSchedule } from '@huaye/shared';
import { SchedulerService, staggerMs } from './scheduler';

const at = (month: number, d: number, h = 0, mi = 0): number => new Date(2027, month - 1, d, h, mi).getTime();
const MIN = 60_000;
const DAILY: TaskSchedule = { kind: 'daily', hour: 9, minute: 0 };

describe('SchedulerService', () => {
  let store: Store;
  let running: Set<string>;
  let started: string[];
  let notify: ReturnType<typeof vi.fn<(title: string, body: string) => void>>;
  let onChanged: ReturnType<typeof vi.fn<() => void>>;
  let startRun: ReturnType<typeof vi.fn<(task: { id: string }) => Promise<string>>>;
  let s: SchedulerService;

  const make = (): SchedulerService =>
    new SchedulerService({ store, now: () => Date.now(), isRunning: (id) => running.has(id), startRun, notify, onChanged });

  /** 新建任务时的系统时间就是创建时间 */
  const add = (schedule: TaskSchedule, extra: { projectId?: string; enabled?: boolean } = {}) =>
    s.upsert({ name: '日报', prompt: '整理', mode: 'auto', schedule, ...extra });
  const advance = (ms: number): Promise<unknown> => vi.advanceTimersByTimeAsync(ms);
  const history = (id: string) => store.listScheduledRuns(id).map((r) => [r.status, r.reason, r.scheduledFor]);

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    vi.setSystemTime(at(1, 5, 8));
    store = new Store(':memory:');
    running = new Set();
    started = [];
    notify = vi.fn();
    onChanged = vi.fn();
    startRun = vi.fn(async (task: { id: string }) => {
      started.push(task.id);
      return `cnv_${started.length}`;
    });
    s = make();
  });
  afterEach(() => {
    s.stop();
    store.close();
    vi.useRealTimers();
  });

  it('到点运行一次，不重复，第二天再运行', async () => {
    const task = add(DAILY);
    s.start();
    await advance(59 * MIN);
    expect(startRun).not.toHaveBeenCalled();
    await advance(10 * MIN);
    expect(startRun).toHaveBeenCalledTimes(1);
    expect(history(task.id)).toEqual([['started', undefined, at(1, 5, 9)]]);
    await advance(20 * 60 * MIN);
    expect(startRun).toHaveBeenCalledTimes(1);
    await advance(4 * 60 * MIN);
    expect(startRun).toHaveBeenCalledTimes(2);
    expect(notify).not.toHaveBeenCalled();
    expect(onChanged).toHaveBeenCalled();
    expect(store.getScheduledTask(task.id)!.lastRunAt).toBeGreaterThanOrEqual(at(1, 6, 9));
  });

  it('按 ID 错开 0–120 秒，结果固定', async () => {
    const offsets = Array.from({ length: 200 }, (_, i) => staggerMs(`sch_${i}`));
    expect(Math.min(...offsets)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...offsets)).toBeLessThanOrEqual(120_000);
    expect(new Set(offsets).size).toBeGreaterThan(50);
    expect(staggerMs('sch_1')).toBe(staggerMs('sch_1'));

    const task = add(DAILY);
    const due = at(1, 5, 9) + staggerMs(task.id);
    vi.setSystemTime(due - 1);
    await s.tick();
    // 错开 0 秒的任务在整点前一毫秒也不该运行
    expect(startRun).not.toHaveBeenCalled();
    vi.setSystemTime(due);
    await s.tick();
    expect(startRun).toHaveBeenCalledTimes(1);
  });

  it('补跑：只跑最近错过的一次，更早的只记一条，并发通知', async () => {
    const task = add(DAILY);
    vi.setSystemTime(at(1, 8, 12));
    s.start();
    await advance(5 * MIN);
    expect(startRun).toHaveBeenCalledTimes(1);
    expect(history(task.id)).toEqual([
      ['started', undefined, at(1, 8, 9)],
      ['skipped', 'asleep', at(1, 7, 9)],
    ]);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith('补跑错过的定时任务', '日报');
    await advance(60 * MIN);
    // 重启后也不再补
    s.stop();
    s = make();
    s.start();
    await advance(10 * MIN);
    expect(startRun).toHaveBeenCalledTimes(1);
  });

  it('补跑只看最近七天', async () => {
    const task = add({ kind: 'cron', expr: '0 9 6 1 *' });
    vi.setSystemTime(at(1, 20, 12));
    s.start();
    await advance(5 * MIN);
    expect(startRun).not.toHaveBeenCalled();
    expect(history(task.id)).toEqual([]);
  });

  it('运行中途睡眠：唤醒后补最近一次', async () => {
    const task = add(DAILY);
    s.start();
    await advance(MIN);
    vi.setSystemTime(at(1, 5, 15));
    await advance(5 * MIN);
    expect(history(task.id)).toEqual([['started', undefined, at(1, 5, 9)]]);
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it('上一次还在跑时跳过并记录，之后和重启后都不补这一次', async () => {
    const task = add(DAILY);
    s.start();
    await advance(65 * MIN);
    running.add('cnv_1');
    expect(s.list()[0]).toMatchObject({ running: true });
    await advance(24 * 60 * MIN);
    expect(startRun).toHaveBeenCalledTimes(1);
    expect(history(task.id)[0]).toEqual(['skipped', 'previous-running', at(1, 6, 9)]);
    running.clear();
    s.stop();
    s = make();
    s.start();
    await advance(60 * MIN);
    expect(startRun).toHaveBeenCalledTimes(1);
    await advance(24 * 60 * MIN);
    expect(startRun).toHaveBeenCalledTimes(2);
  });

  it('项目已移除时跳过', async () => {
    const p = store.addProject({ name: 'p', path: 'D:/p' });
    const task = add(DAILY, { projectId: p.id });
    store.removeProject(p.id);
    expect(await s.runNow(task.id)).toMatchObject({ status: 'skipped', reason: 'disabled-project' });
    expect(startRun).not.toHaveBeenCalled();
  });

  it('手动任务和暂停的任务不自动运行', async () => {
    add({ kind: 'manual' });
    add(DAILY, { enabled: false });
    s.start();
    await advance(3 * 24 * 60 * MIN);
    expect(startRun).not.toHaveBeenCalled();
    expect(s.list().map((t) => t.nextRunAt)).toEqual([null, null]);
  });

  it('暂停期间错过的，恢复后不补', async () => {
    const task = add(DAILY, { enabled: false });
    s.start();
    await advance(5 * 60 * MIN);
    expect(s.setEnabled(task.id, true)).toMatchObject({ enabled: true, nextRunAt: at(1, 6, 9) });
    await advance(60 * MIN);
    expect(startRun).not.toHaveBeenCalled();
  });

  it('等待错开的间隙里：改名不丢这一次，改频率或暂停则取消', async () => {
    const [a, b, c] = [add(DAILY), add(DAILY), add(DAILY)];
    vi.setSystemTime(at(1, 5, 9));
    const base = { prompt: '整理', mode: 'auto' as const };
    s.upsert({ ...base, id: a.id, name: '改名', schedule: DAILY });
    s.upsert({ ...base, id: b.id, name: '日报', schedule: { kind: 'daily', hour: 18, minute: 0 } });
    s.setEnabled(c.id, false);
    vi.setSystemTime(at(1, 5, 9, 3));
    await s.tick();
    expect(started).toEqual([a.id]);
  });

  it('改成今天已经过去的时间，不会马上当作错过来补', async () => {
    const task = add({ kind: 'daily', hour: 18, minute: 0 });
    vi.setSystemTime(at(1, 5, 12));
    s.upsert({ id: task.id, name: '日报', prompt: '整理', mode: 'auto', schedule: DAILY });
    s.start();
    await advance(30 * MIN);
    expect(startRun).not.toHaveBeenCalled();
  });

  it('runNow：不看计划和暂停状态；还在跑时跳过；不影响之后的计划', async () => {
    const task = add(DAILY, { enabled: false });
    const run = await s.runNow(task.id);
    expect(run).toMatchObject({ status: 'started', conversationId: 'cnv_1', startedAt: at(1, 5, 8) });
    expect(run.scheduledFor).toBeUndefined();
    running.add('cnv_1');
    expect(await s.runNow(task.id)).toMatchObject({ status: 'skipped', reason: 'previous-running' });
    running.clear();
    s.setEnabled(task.id, true);
    s.start();
    await advance(65 * MIN);
    expect(startRun).toHaveBeenCalledTimes(2);
    expect(() => s.runNow('nope')).toThrow('定时任务不存在');
  });

  it('连点两次立即运行只启动一次', async () => {
    const task = add(DAILY);
    const [a, b] = await Promise.all([s.runNow(task.id), s.runNow(task.id)]);
    expect([a.status, b.status]).toEqual(['started', 'skipped']);
  });

  describe('系统时间被调快过又调回来', () => {
    it('任务是在「未来」建的：照常按计划运行，不补以前的，也不重复', async () => {
      vi.setSystemTime(at(1, 20, 8));
      const task = add(DAILY);
      vi.setSystemTime(at(1, 5, 8));
      s.start();
      await advance(59 * MIN);
      expect(startRun).not.toHaveBeenCalled();
      await advance(10 * MIN);
      expect(history(task.id)).toEqual([['started', undefined, at(1, 5, 9)]]);
      s.stop();
      s = make();
      s.start();
      await advance(10 * 60 * MIN);
      expect(startRun).toHaveBeenCalledTimes(1);
      await advance(14 * 60 * MIN);
      expect(startRun).toHaveBeenCalledTimes(2);
      expect(history(task.id)[0]).toEqual(['started', undefined, at(1, 6, 9)]);
    });

    it('上次运行在「未来」：照常运行，同一次计划不重复', async () => {
      const task = add(DAILY);
      vi.setSystemTime(at(1, 10, 9, 10));
      await s.runNow(task.id);
      vi.setSystemTime(at(1, 5, 8, 30));
      expect(store.getScheduledTask(task.id)!.lastRunAt).toBeGreaterThan(Date.now());
      s.start();
      await advance(40 * MIN);
      expect(startRun).toHaveBeenCalledTimes(2);
      await advance(10 * 60 * MIN);
      expect(startRun).toHaveBeenCalledTimes(2);
    });

    it('按写入顺序找上一次运行：「未来」的旧记录不能盖掉正在跑的那次', async () => {
      const task = add(DAILY);
      vi.setSystemTime(at(1, 10));
      await s.runNow(task.id);
      vi.setSystemTime(at(1, 5, 8));
      await s.runNow(task.id);
      running.add('cnv_2');
      expect(s.list()[0]).toMatchObject({ running: true });
      expect(await s.runNow(task.id)).toMatchObject({ status: 'skipped', reason: 'previous-running' });
    });
  });

  it('启动失败时记下原因，不反复重试', async () => {
    const task = add(DAILY);
    startRun.mockRejectedValue(new Error('还没有选择模型'));
    s.start();
    await advance(3 * 60 * MIN);
    expect(startRun).toHaveBeenCalledTimes(1);
    expect(history(task.id)).toEqual([['failed', '还没有选择模型', at(1, 5, 9)]]);
  });

  it('启动过程中任务被删除，不报错也不留历史', async () => {
    const task = add(DAILY);
    startRun.mockImplementation(async () => {
      s.delete(task.id);
      return 'cnv_x';
    });
    expect(await s.runNow(task.id)).toMatchObject({ status: 'started', conversationId: 'cnv_x' });
    expect(s.list()).toEqual([]);
  });
});

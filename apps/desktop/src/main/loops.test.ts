import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LOOP_MAX_AGE_MS, type LoopChange, type RunEndReason } from '@huaye/shared';
import { BUSY_RETRY_MS, LoopService } from './loops';

const MIN = 60_000;
const T0 = new Date(2027, 0, 1, 9, 0, 0).getTime();

let busy: Set<string>;
let gone: Set<string>;
let changes: LoopChange[];
let sent: Array<{ cid: string; text: string; round: number; at: number }>;
let send: ReturnType<typeof vi.fn<(cid: string, text: string, round: number, opts: object) => Promise<void>>>;
let loops: LoopService;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
  busy = new Set();
  gone = new Set();
  changes = [];
  sent = [];
  send = vi.fn(async (cid, text, round) => {
    sent.push({ cid, text, round, at: Date.now() - T0 });
    busy.add(cid);
  });
  loops = new LoopService({
    now: () => Date.now(),
    send,
    isBusy: (cid) => busy.has(cid),
    exists: (cid) => !gone.has(cid),
    onChanged: (c) => changes.push(c),
  });
});
afterEach(() => {
  loops.dispose();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const start = (intervalMs: number | null, prompt = '检查部署', cid = 'c') => loops.start({ conversationId: cid, prompt, intervalMs });
/** 与对话服务的顺序一致：先广播 run_end，之后会话才变为空闲 */
const endRun = async (reason: RunEndReason = 'done', cid = 'c') => {
  loops.onRunEnd(cid, reason);
  busy.delete(cid);
  await vi.advanceTimersByTimeAsync(0);
};
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const ended = () => changes.filter((c) => c.ended).map((c) => c.ended);
const rounds = () => sent.map((s) => s.round);

describe('固定间隔', () => {
  it('开启后立刻发起第一轮，之后从发起的时刻起按间隔发起；思考设置沿用开启时的', async () => {
    const s = loops.start({ conversationId: 'c', prompt: '检查部署', intervalMs: 5 * MIN, thinking: true, thinkingEffort: 'low' });
    expect(s).toEqual({ conversationId: 'c', prompt: '检查部署', intervalMs: 5 * MIN, startedAt: T0, rounds: 1, running: true, nextAt: T0 + 5 * MIN });
    expect(send).toHaveBeenCalledWith('c', '检查部署', 1, { thinking: true, thinkingEffort: 'low' });
    expect(changes.map((c) => [c.state?.rounds, c.state?.running])).toEqual([[0, false], [1, true]]);
    await pass(MIN);
    await endRun();
    expect(loops.get('c')).toMatchObject({ running: false, nextAt: T0 + 5 * MIN });
    await pass(4 * MIN - 1);
    expect(rounds()).toEqual([1]);
    await pass(1);
    expect(sent.at(-1)).toEqual({ cid: 'c', text: '检查部署', round: 2, at: 5 * MIN });
    expect(ended()).toEqual([]);
  });

  it('一轮跑得比间隔久：结束后马上发起，只发一次，不补跑错过的', async () => {
    start(MIN);
    await pass(3.5 * MIN);
    expect(rounds()).toEqual([1]);
    await endRun();
    expect(sent.at(-1)).toMatchObject({ round: 2, at: 3.5 * MIN });
    await pass(1000);
    await endRun();
    expect(rounds()).toEqual([1, 2]);
    // 下一轮从第二轮发起的时刻算
    await pass(MIN - 1000);
    expect(sent.at(-1)).toMatchObject({ round: 3, at: 4.5 * MIN });
  });

  it('没有收尾到底的结局（步数用尽、回复不完整）也接着排下一轮', async () => {
    start(MIN);
    await endRun('max_steps');
    await pass(MIN);
    await endRun('incomplete');
    expect(loops.get('c')).toMatchObject({ rounds: 2, running: false });
  });
});

describe('AI 决定间隔', () => {
  it('这一轮说了多久后回来：结束后按它排；下一轮开始时清掉上一轮的时间和原因', async () => {
    expect(start(null)).toMatchObject({ rounds: 1, running: true, nextAt: null });
    await pass(10_000);
    expect(loops.wake('c', 300, '等部署')).toEqual({ ok: true, seconds: 300, clamped: false, nextAt: T0 + 310_000 });
    expect(changes.at(-1)?.state).toMatchObject({ running: true, nextAt: T0 + 310_000, reason: '等部署' });
    await pass(10_000);
    await endRun();
    await pass(290_000 - 1);
    expect(rounds()).toEqual([1]);
    await pass(1);
    expect(rounds()).toEqual([1, 2]);
    expect(loops.get('c')).toMatchObject({ running: true, nextAt: null });
    expect(loops.get('c')).not.toHaveProperty('reason');
  });

  it('这一轮还没跑完就过了约定的时间：不打断，结束后马上发起', async () => {
    start(null);
    loops.wake('c', 60, '等');
    await pass(2 * MIN);
    expect(rounds()).toEqual([1]);
    await endRun();
    expect(rounds()).toEqual([1, 2]);
  });

  it('这一轮没说多久后回来：循环结束', async () => {
    start(null);
    await endRun();
    expect(changes.at(-1)).toEqual({ conversationId: 'c', state: null, ended: 'finished' });
    await pass(3600_000);
    expect(rounds()).toEqual([1]);
  });

  it('秒数夹到允许的范围', () => {
    start(null);
    expect(loops.wake('c', 5, '等')).toMatchObject({ seconds: 60, clamped: true });
    expect(loops.wake('c', 99_999, '等')).toMatchObject({ seconds: 3600, clamped: true, nextAt: T0 + 3600_000 });
    expect(loops.wake('c', 60, '等')).toMatchObject({ seconds: 60, clamped: false });
  });

  it('在用户自己的那一轮里改时间：直接重排，原来的时间作废', async () => {
    start(null);
    loops.wake('c', 60, '等');
    await endRun();
    await pass(10_000);
    busy.add('c');
    loops.wake('c', 600, '还要久一点');
    expect(changes.at(-1)?.state).toMatchObject({ running: false, reason: '还要久一点', nextAt: T0 + 610_000 });
    await endRun();
    await pass(599_999);
    expect(rounds()).toEqual([1]);
    await pass(1);
    expect(rounds()).toEqual([1, 2]);
  });

  it('没有循环、固定间隔的循环：返回错误，不改时间', () => {
    expect(loops.wake('c', 60, '等')).toEqual({ ok: false, error: 'none' });
    start(5 * MIN);
    expect(loops.wake('c', 60, '等')).toEqual({ ok: false, error: 'fixed' });
    expect(loops.get('c')?.nextAt).toBe(T0 + 5 * MIN);
  });
});

describe('让路', () => {
  it('到点时会话正忙：不打断、不改下次时间，空闲后发起', async () => {
    start(MIN);
    await endRun();
    busy.add('c');
    await pass(MIN + 3 * BUSY_RETRY_MS);
    expect(rounds()).toEqual([1]);
    expect(loops.get('c')).toMatchObject({ running: false, nextAt: T0 + MIN });
    // 用户自己的那一轮结束，不影响循环
    const before = changes.length;
    await endRun('cancelled');
    expect(changes).toHaveLength(before);
    await pass(BUSY_RETRY_MS);
    expect(rounds()).toEqual([1, 2]);
  });

  it('开启时会话正忙：第一轮等它空闲', async () => {
    busy.add('c');
    expect(start(MIN)).toMatchObject({ rounds: 0, running: false, nextAt: T0 });
    await pass(BUSY_RETRY_MS);
    expect(sent).toEqual([]);
    await endRun('error');
    await pass(BUSY_RETRY_MS);
    expect(rounds()).toEqual([1]);
    expect(ended()).toEqual([]);
  });

  it('用户自己的那一轮以任何方式结束，都不影响循环', async () => {
    start(null);
    loops.wake('c', 600, '等');
    await endRun();
    for (const reason of ['done', 'cancelled', 'error'] as const) {
      busy.add('c');
      await endRun(reason);
    }
    expect(loops.get('c')).toMatchObject({ rounds: 1, nextAt: T0 + 600_000 });
    expect(ended()).toEqual([]);
  });
});

describe('结束', () => {
  it.each(['cancelled', 'error'] as const)('循环发起的那一轮以 %s 结束：循环停止', async (reason) => {
    start(MIN);
    await endRun(reason);
    expect(changes.at(-1)).toEqual({ conversationId: 'c', state: null, ended: reason });
    await pass(10 * MIN);
    expect(rounds()).toEqual([1]);
  });

  it('发不出去：停止，原因是出错', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    send.mockRejectedValueOnce(new Error('没有配置模型'));
    start(MIN);
    await pass(0);
    expect(changes.at(-1)).toEqual({ conversationId: 'c', state: null, ended: 'error' });
    expect(loops.list()).toEqual([]);
  });

  it('发送失败时循环已经换成新的：不影响新的', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    let fail = (_e: Error): void => undefined;
    send.mockImplementationOnce(() => new Promise((_r, reject) => (fail = reject)));
    start(MIN, '旧');
    busy.add('c');
    start(null, '新');
    fail(new Error('x'));
    await pass(0);
    expect(ended()).toEqual(['replaced']);
    expect(loops.get('c')).toMatchObject({ prompt: '新', rounds: 0 });
  });

  it('那一轮没有给出结束事件就没了：按出错处理，不会一直停在运行中', async () => {
    start(MIN);
    await pass(2 * MIN);
    expect(loops.get('c')?.running).toBe(true);
    busy.delete('c');
    await pass(30_000);
    expect(ended()).toEqual(['error']);
  });

  it('满 7 天：到期停止', async () => {
    start(24 * 3600_000);
    await endRun();
    for (let day = 1; day < 7; day++) {
      await pass(24 * 3600_000);
      await endRun();
    }
    expect(rounds()).toHaveLength(7);
    await pass(LOOP_MAX_AGE_MS - (Date.now() - T0));
    expect(rounds()).toHaveLength(7);
    expect(ended()).toEqual(['expired']);
  });

  it('会话不在了：到点时停止；删除或归档时立刻停止', async () => {
    start(MIN);
    await endRun();
    gone.add('c');
    await pass(MIN);
    expect(ended()).toEqual(['removed']);
    start(MIN, 'x', 'd');
    loops.remove('d');
    loops.remove('d');
    expect(ended()).toEqual(['removed', 'removed']);
  });

  it('用户停止、AI 结束：不再发起，正在跑的那一轮结束时不再有动静；没有循环时什么也不做', async () => {
    start(MIN);
    loops.stop('c');
    expect(ended()).toEqual(['user']);
    const before = changes.length;
    await endRun();
    await pass(10 * MIN);
    loops.stop('c');
    expect(changes).toHaveLength(before);
    expect(rounds()).toEqual([1]);

    expect(loops.finish('c')).toBe(false);
    start(MIN);
    expect(loops.finish('c')).toBe(true);
    expect(ended()).toEqual(['user', 'finished']);
    expect(loops.get('c')).toBeNull();
  });
});

describe('替换', () => {
  it('结束旧的，新的等旧的那一轮跑完再开始，旧的那一轮怎么结束都不影响新的', async () => {
    start(MIN, '旧');
    start(2 * MIN, '新');
    expect(ended()).toEqual(['replaced']);
    expect(loops.list()).toMatchObject([{ prompt: '新', rounds: 0, running: false }]);
    await endRun('cancelled');
    await pass(BUSY_RETRY_MS);
    expect(sent.map((s) => [s.text, s.round])).toEqual([['旧', 1], ['新', 1]]);
  });

  it('旧的那一轮还在跑时，它的安排和结束不算到新的头上', async () => {
    start(null, '旧');
    start(null, '新');
    expect(loops.wake('c', 3600, '等')).toEqual({ ok: false, error: 'replaced' });
    expect(loops.finish('c')).toBe(true);
    expect(loops.get('c')).toMatchObject({ prompt: '新', nextAt: T0 });
    await endRun();
    await pass(BUSY_RETRY_MS);
    expect(sent.at(-1)).toMatchObject({ text: '新', round: 1 });
    expect(loops.wake('c', 60, '等')).toMatchObject({ ok: true });
    expect(loops.finish('c')).toBe(true);
    expect(loops.get('c')).toBeNull();
  });
});

describe('立即运行', () => {
  it('空闲时马上发起，下一轮从现在重新算', async () => {
    start(10 * MIN);
    await endRun();
    await pass(MIN);
    expect(loops.runNow('c')).toMatchObject({ rounds: 2, running: true, nextAt: T0 + 11 * MIN });
    await endRun();
    await pass(10 * MIN - 1);
    expect(rounds()).toEqual([1, 2]);
    await pass(1);
    expect(rounds()).toEqual([1, 2, 3]);
  });

  it('没有循环、这一轮还在跑、会话正忙时返回 null', async () => {
    expect(loops.runNow('c')).toBeNull();
    start(MIN);
    busy.delete('c');
    expect(loops.runNow('c')).toBeNull();
    await endRun();
    busy.add('c');
    expect(loops.runNow('c')).toBeNull();
    expect(rounds()).toEqual([1]);
  });
});

it('几个会话的循环互不影响；给出去的状态是副本', async () => {
  start(MIN, '甲', 'a');
  start(2 * MIN, '乙', 'b');
  await endRun('done', 'a');
  await endRun('done', 'b');
  loops.list()[0]!.prompt = '改';
  loops.get('a')!.prompt = '改';
  changes[0]!.state!.prompt = '改';
  await pass(MIN);
  expect(sent.map((s) => s.text)).toEqual(['甲', '乙', '甲']);
});

it('dispose 之后不再发起，也不再通知', async () => {
  start(MIN, '甲', 'a');
  await endRun('done', 'a');
  start(MIN, '乙', 'b');
  const before = changes.length;
  loops.dispose();
  loops.onRunEnd('b', 'cancelled');
  await pass(10 * MIN);
  expect(rounds()).toEqual([1, 1]);
  expect(changes).toHaveLength(before);
  expect(vi.getTimerCount()).toBe(0);
});

describe('给模型的说明', () => {
  it('没有循环时没有；轮数、时间、原因变化后逐字节不变', async () => {
    expect(loops.reminder('c', 'schedule_wakeup')).toBeNull();
    start(null);
    const text = loops.reminder('c', 'mcp__huaye__schedule_wakeup');
    expect(text).toContain('间隔由你决定');
    expect(text).toContain('调用 mcp__huaye__schedule_wakeup');
    expect(text).toContain('60 到 3600');
    loops.wake('c', 60, '等部署');
    await endRun();
    await pass(MIN);
    expect(loops.get('c')?.rounds).toBe(2);
    expect(loops.reminder('c', 'mcp__huaye__schedule_wakeup')).toBe(text);
    loops.stop('c');
    expect(loops.reminder('c', 'schedule_wakeup')).toBeNull();
  });

  it.each([
    [5 * MIN, '5 分钟'],
    [90_000, '90 秒'],
    [90 * MIN, '90 分钟'],
    [120 * MIN, '2 小时'],
    [24 * 60 * MIN, '1 天'],
  ])('固定间隔 %d 写成人能读的', async (ms, readable) => {
    start(ms);
    const text = loops.reminder('c', 'schedule_wakeup');
    expect(text).toContain(`每隔 ${readable}会`);
    expect(text).toContain('stop: true');
    await endRun();
    await pass(ms);
    expect(loops.get('c')?.rounds).toBe(2);
    expect(loops.reminder('c', 'schedule_wakeup')).toBe(text);
  });
});

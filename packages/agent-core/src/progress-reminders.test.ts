import { describe, expect, it } from 'vitest';
import type { CanonicalMessage, TurnContext } from '@huaye/shared';
import { ANTHROPIC_STYLE } from './profile';
import { latestPlan } from './harness-tools';
import {
  GOAL_REMIND_EVERY,
  LOOP_FAILS,
  NO_PROGRESS_STEPS,
  REMIND_MIN_GAP,
  TODO_STALE_STEPS,
  renderProgressReminders,
} from './progress-reminders';

let seq = 0;
const ctx = (goal?: string): TurnContext => ({ date: '2026-12-06', mode: 'auto', ...(goal ? { goal } : {}) });
const user = (text: string, context: TurnContext | undefined = ctx()): CanonicalMessage => ({
  id: `u${seq++}`,
  role: 'user',
  createdAt: 0,
  content: [{ type: 'text', text }],
  ...(context ? { meta: { context } } : {}),
});

interface Call {
  name: string;
  input: unknown;
  error?: boolean;
}
/** 一步 = 一条助手消息（带工具调用）+ 一条工具结果消息 */
function step(calls: Call[]): CanonicalMessage[] {
  const ids = calls.map(() => `c${seq++}`);
  return [
    { id: `a${seq++}`, role: 'assistant', createdAt: 0, content: calls.map((c, i) => ({ type: 'tool_call', id: ids[i]!, name: c.name, input: c.input })) },
    {
      id: `t${seq++}`,
      role: 'tool',
      createdAt: 0,
      content: calls.map((c, i) => ({ type: 'tool_result', callId: ids[i]!, name: c.name, content: [{ type: 'text', text: 'ok' }], ...(c.error ? { isError: true } : {}) })),
    },
  ];
}
const read = (n = 0): Call => ({ name: 'read_file', input: { path: `f${n}.ts` } });
const steps = (n: number, make: (i: number) => Call[] = (i) => [read(i)]) => Array.from({ length: n }, (_, i) => step(make(i))).flat();
const todo = (todos: Array<[string, 'pending' | 'in_progress' | 'completed']>, goal?: string): Call => ({
  name: 'todo_write',
  input: { todos: todos.map(([content, status]) => ({ content, status })), ...(goal ? { goal } : {}) },
});

/** 每条工具结果消息上附加的提醒文本（按工具结果消息的顺序，没有提醒为空串） */
function reminders(rendered: CanonicalMessage[]): string[] {
  return rendered
    .filter((m) => m.role === 'tool')
    .map((m) => {
      const last = [...m.content].reverse().find((b) => b.type === 'tool_result');
      if (!last || last.type !== 'tool_result') return '';
      return last.content
        .filter((c) => c.type === 'text' && c.text.includes('<system-reminder>'))
        .map((c) => (c.type === 'text' ? c.text : ''))
        .join('\n');
    });
}
const firstHit = (list: string[], needle: string) => list.findIndex((r) => r.includes(needle));

describe('renderProgressReminders', () => {
  it('清单久未更新时提醒目标、进行中项与剩余数；更新清单后重新计数', () => {
    const hist = [
      user('好，按刚才说的开始吧'),
      ...step([todo([['改解析器', 'in_progress'], ['补测试', 'pending'], ['更新文档', 'pending']], '解析器支持注释，测试通过')]),
      ...steps(TODO_STALE_STEPS + 3),
    ];
    const list = reminders(renderProgressReminders(hist, { profile: ANTHROPIC_STYLE }));
    const at = firstHit(list, '任务清单已经');
    // 第 1 步是 todo_write，之后第 TODO_STALE_STEPS 步触发
    expect(at).toBe(TODO_STALE_STEPS);
    expect(list[at]).toContain('本次目标：解析器支持注释，测试通过');
    expect(list[at]).toContain('[进行中] 改解析器');
    expect(list[at]).toContain('未完成的 3 项');
    expect(list[at]).toContain('TodoWrite');
    // 用户消息原文不能被当作目标
    expect(list.join('')).not.toContain('按刚才说的开始吧');
    // 两次提醒至少间隔 REMIND_MIN_GAP 步
    expect(list.slice(at + 1, at + REMIND_MIN_GAP).every((r) => !r.includes('任务清单已经'))).toBe(true);

    const updated = [...hist.slice(0, -2), ...step([todo([['改解析器', 'completed'], ['补测试', 'in_progress'], ['更新文档', 'pending']])]), ...steps(3)];
    const after = reminders(renderProgressReminders(updated));
    expect(after.slice(-4).every((r) => !r.includes('任务清单已经'))).toBe(true);
  });

  it('目标优先级：/goal > 清单 goal > 兜底；都没有时不提醒目标', () => {
    const plan = step([todo([['a', 'in_progress']], '清单里的目标')]);
    const stale = steps(TODO_STALE_STEPS);
    const byUserGoal = reminders(renderProgressReminders([user('x', ctx('用户设定的目标')), ...plan, ...stale], { goal: '兜底' }));
    expect(byUserGoal.join('')).toContain('本次目标：用户设定的目标');
    const byPlan = reminders(renderProgressReminders([user('x'), ...plan, ...stale], { goal: '兜底' }));
    expect(byPlan.join('')).toContain('本次目标：清单里的目标');

    // 没有清单：每 GOAL_REMIND_EVERY 步重复目标
    const long = steps(GOAL_REMIND_EVERY * 2);
    const byFallback = reminders(renderProgressReminders([user('x'), ...long], { goal: '子代理任务' }));
    expect(firstHit(byFallback, '本次目标：子代理任务')).toBe(GOAL_REMIND_EVERY - 1);
    expect(byFallback.filter((r) => r.includes('本次目标')).length).toBe(2);
    const none = reminders(renderProgressReminders([user('一大段讨论之后：开始吧'), ...long]));
    expect(none.some((r) => r.includes('本次目标'))).toBe(false);
  });

  it('清单省略 goal 时沿用之前写过的目标', () => {
    const hist = [user('x'), ...step([todo([['a', 'in_progress'], ['b', 'pending']], '最初的目标')]), ...step([todo([['a', 'completed'], ['b', 'in_progress']])])];
    expect(latestPlan(hist)?.goal).toBe('最初的目标');
    const list = reminders(renderProgressReminders([...hist, ...steps(TODO_STALE_STEPS)]));
    expect(list.join('')).toContain('本次目标：最初的目标');
  });

  it('同一操作在窗口内反复失败时提醒换思路；参数不同不算', () => {
    const fail = (cmd: string): Call => ({ name: 'shell', input: { command: cmd }, error: true });
    const same = reminders(renderProgressReminders([user('x'), ...steps(LOOP_FAILS, () => [fail('  pnpm test ')]), ...step([fail('pnpm test')])], { profile: ANTHROPIC_STYLE }));
    const at = firstHit(same, '最近已经失败');
    expect(at).toBe(LOOP_FAILS - 1);
    expect(same[at]).toContain('Bash：pnpm test');
    // 同种提醒间隔 REMIND_MIN_GAP
    expect(same[at + 1]).not.toContain('最近已经失败');

    const different = reminders(renderProgressReminders([user('x'), ...steps(LOOP_FAILS, (i) => [fail(`pnpm test ${i}`)])]));
    expect(different.some((r) => r.includes('最近已经失败'))).toBe(false);
  });

  it('长时间没有改文件、清单也没推进时提醒；成功写文件会重置', () => {
    const idle = reminders(renderProgressReminders([user('x'), ...steps(NO_PROGRESS_STEPS + 1)]));
    expect(firstHit(idle, '没有修改文件')).toBe(NO_PROGRESS_STEPS - 1);

    const write: Call = { name: 'edit_file', input: { path: 'a.ts' } };
    const busy = reminders(renderProgressReminders([user('x'), ...steps(NO_PROGRESS_STEPS + 5, (i) => [i % 10 === 9 ? write : read(i)])]));
    expect(busy.some((r) => r.includes('没有修改文件'))).toBe(false);
  });

  it('新的一轮重新计数', () => {
    const hist = [user('x'), ...steps(NO_PROGRESS_STEPS - 1), user('继续'), ...steps(NO_PROGRESS_STEPS - 1)];
    expect(reminders(renderProgressReminders(hist)).some((r) => r !== '')).toBe(false);
  });

  it('纯函数：结果确定，已有消息的渲染不因后续消息改变，也不修改入参', () => {
    const hist = [user('x', ctx('目标')), ...step([todo([['a', 'in_progress']])]), ...steps(NO_PROGRESS_STEPS + 5)];
    const snapshot = JSON.stringify(hist);
    const r1 = renderProgressReminders(hist);
    expect(JSON.stringify(r1)).toBe(JSON.stringify(renderProgressReminders(hist)));
    expect(JSON.stringify(hist)).toBe(snapshot);
    for (let n = 1; n < hist.length; n++) {
      expect(JSON.stringify(renderProgressReminders(hist.slice(0, n)))).toBe(JSON.stringify(r1.slice(0, n)));
    }
  });

  it('提醒附在最后一个工具结果里，不新增消息', () => {
    const hist = [user('x'), ...steps(NO_PROGRESS_STEPS - 1), ...step([read(1), read(2)])];
    const out = renderProgressReminders(hist);
    expect(out.length).toBe(hist.length);
    const last = out[out.length - 1]!;
    const [first, second] = last.content;
    expect(first?.type === 'tool_result' && first.content.length).toBe(1);
    expect(second?.type === 'tool_result' && second.content.length).toBe(2);
  });
});

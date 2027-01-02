import { describe, expect, it } from 'vitest';
import type { CanonicalMessage } from '@huaye/shared';
import { currentTodoPlan } from './todo-plan';

let seq = 0;
const user = (text: string): CanonicalMessage => ({ id: `u${seq++}`, role: 'user', createdAt: 0, content: [{ type: 'text', text }] });
type Status = 'pending' | 'in_progress' | 'completed';
const plan = (todos: Array<[string, Status]>, goal?: string) => ({ todos: todos.map(([content, status]) => ({ content, status })), ...(goal !== undefined ? { goal } : {}) });
const call = (input: unknown): CanonicalMessage[] => {
  const id = `c${seq++}`;
  return [
    { id: `a${seq++}`, role: 'assistant', createdAt: 0, content: [{ type: 'tool_call', id, name: 'todo_write', input }] },
    { id: `t${seq++}`, role: 'tool', createdAt: 0, content: [{ type: 'tool_result', callId: id, name: 'todo_write', content: [{ type: 'text', text: 'ok' }] }] },
  ];
};

describe('currentTodoPlan', () => {
  it('取最近的清单，目标沿用同一轮里之前写过的（并压缩空白）', () => {
    const msgs = [user('开始'), ...call(plan([['a', 'in_progress'], ['b', 'pending']], '  修复\n解析器 ')), ...call(plan([['a', 'completed'], ['b', 'in_progress']]))];
    expect(currentTodoPlan(msgs, [], false)).toEqual({
      todos: [
        { content: 'a', status: 'completed', activeForm: undefined },
        { content: 'b', status: 'in_progress', activeForm: undefined },
      ],
      goal: '修复 解析器',
    });
  });

  it('不跨轮找目标', () => {
    const msgs = [user('一'), ...call(plan([['a', 'in_progress']], '旧目标')), user('二'), ...call(plan([['x', 'in_progress']]))];
    expect(currentTodoPlan(msgs, [], false)?.goal).toBeUndefined();
  });

  it('一轮结束时钩子的输出不算新的一轮：清单和目标都还在', () => {
    const hook: CanonicalMessage = { ...user('没有通过'), meta: { hook: { command: 'npm test' } } };
    expect(currentTodoPlan([user('一'), ...call(plan([['a', 'in_progress']], '目标')), hook], [], false)?.goal).toBe('目标');
    const check: CanonicalMessage = { ...user('请核实'), meta: { check: { kind: 'citations', urls: [] } } };
    expect(currentTodoPlan([user('一'), ...call(plan([['a', 'in_progress']], '目标')), check], [], false)?.goal).toBe('目标');
  });

  it('空白 goal 视为没写', () => {
    expect(currentTodoPlan([user('x'), ...call(plan([['a', 'pending']], '   '))], [], false)?.goal).toBeUndefined();
  });

  it('流式中的调用优先，参数不完整时看更早的', () => {
    const msgs = [user('x'), ...call(plan([['a', 'in_progress']], '目标'))];
    const live = [plan([['a', 'completed'], ['b', 'in_progress']]), { todos: [{ content: 'b' }] }];
    const r = currentTodoPlan(msgs, live, true);
    expect(r?.todos.map((t) => t.status)).toEqual(['completed', 'in_progress']);
    expect(r?.goal).toBe('目标');
  });

  it('不在运行时，全部完成的清单或上一轮的清单不显示', () => {
    expect(currentTodoPlan([user('x'), ...call(plan([['a', 'completed']], '目标'))], [], false)).toBeNull();
    expect(currentTodoPlan([user('x'), ...call(plan([['a', 'pending']])), user('另一件事')], [], false)).toBeNull();
    expect(currentTodoPlan([user('x'), ...call(plan([['a', 'pending']])), user('继续')], [], true)?.todos).toHaveLength(1);
  });
});

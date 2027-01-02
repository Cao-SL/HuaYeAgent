import { describe, expect, it } from 'vitest';
import type { AgentEvent, CanonicalMessage, HookNote } from '@huaye/shared';
import { nextHookNotes, NO_HOOK_NOTES, placeTurnHooks, type HookNotes } from './hook-notes';

const note = (outcome: HookNote['outcome'], patch: Partial<HookNote> = {}): HookNote => ({ event: 'after_tool', command: 'lint', outcome, detail: '', ...patch });
const hook = (n: HookNote, callId?: string, runId = 'r'): AgentEvent => ({ type: 'hook', runId, ...(callId ? { callId } : {}), note: n });
const end = (id: string, runId = 'r', role: CanonicalMessage['role'] = 'assistant'): AgentEvent => ({ type: 'message_end', runId, message: { id, role, content: [], createdAt: 0 } });
const after = (...events: AgentEvent[]): HookNotes => events.reduce(nextHookNotes, NO_HOOK_NOTES);

describe('nextHookNotes', () => {
  it('一个调用可以有多条，按先后排', () => {
    const s = after(hook(note('feedback'), 'a'), hook(note('failed'), 'a'), hook(note('blocked'), 'b'));
    expect(s.calls.a?.notes.map((n) => n.outcome)).toEqual(['feedback', 'failed']);
    expect(s.calls.b?.notes.map((n) => n.outcome)).toEqual(['blocked']);
  });

  it('同一个会话里调用编号又被另一轮用到：换成新的，不接在旧的后面', () => {
    const s = after(hook(note('blocked'), 'a', 'r1'), hook(note('failed'), 'a', 'r2'));
    expect(s.calls.a).toEqual({ runId: 'r2', notes: [note('failed')] });
  });

  it('一轮结束时的：挂在这一轮最后一条回复上，AI 接着做了就跟着往后移', () => {
    const first = after(end('m1'), hook(note('failed')));
    expect(first.turns.r).toEqual({ after: 'm1', notes: [note('failed')] });
    expect(nextHookNotes(first, end('m2')).turns.r?.after).toBe('m2');
    // 别的轮次、用户消息和工具结果不影响它
    expect(nextHookNotes(first, end('x', 'other')).turns.r?.after).toBe('m1');
    expect(nextHookNotes(first, end('u', 'r', 'user'))).toBe(first);
  });

  it('不会挂到上一轮的回复上', () => {
    expect(after(end('old', 'r0'), hook(note('failed'))).turns.r?.after).toBeUndefined();
  });

  it('同一条钩子一轮里反复出错只留最后一次；不同命令的各留各的', () => {
    const s = after(hook(note('failed', { detail: '1' })), hook(note('failed', { command: 'test' })), hook(note('failed', { detail: '2' })), hook(note('capped')), hook(note('capped', { command: 'test' })));
    expect(s.turns.r?.notes.map((n) => [n.outcome, n.command, n.detail])).toEqual([
      ['failed', 'test', ''],
      ['failed', 'lint', '2'],
      ['capped', 'test', ''],
    ]);
  });

  it('没有变化时返回原对象', () => {
    const s = after(end('m'), hook(note('failed')));
    expect(nextHookNotes(s, { type: 'text_delta', runId: 'r', messageId: 'm', text: '字' })).toBe(s);
    expect(nextHookNotes(s, { type: 'run_end', runId: 'r', reason: 'done' })).toBe(s);
    // 一轮结束时同一条消息会带着结束原因再来一次
    expect(nextHookNotes(s, end('m'))).toBe(s);
    // 换了对象时，没动过的部分也保持原样，工具行才不用重渲染
    expect(nextHookNotes(s, end('m2')).calls).toBe(s.calls);
  });
});

describe('placeTurnHooks', () => {
  it('还没结束的一轮不显示；「一轮结束时」的反馈已经是一条消息，不重复；子代理的反馈没有别处可看，要显示', () => {
    const feedback = note('feedback', { event: 'turn_end' });
    const { turns } = after(end('m'), hook(feedback), hook(note('failed')));
    expect(placeTurnHooks(turns, 'r').size).toBe(0);
    expect(placeTurnHooks(turns, undefined).get('m')).toEqual({ runId: 'r', notes: [note('failed')] });
    expect(placeTurnHooks(after(end('m'), hook(feedback)).turns, undefined).size).toBe(0);
    expect(placeTurnHooks(after(end('m'), hook(note('feedback'))).turns, undefined).get('m')?.notes).toEqual([note('feedback')]);
    expect(placeTurnHooks(undefined, undefined).size).toBe(0);
  });
});

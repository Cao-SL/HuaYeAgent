import { describe, expect, it, vi } from 'vitest';
import type { AskUserInput, AskUserQuestion, CanonicalMessage, QuestionAnswer } from '@huaye/shared';
import { checkAnswers, PendingQuestions } from './pending-questions';

const single: AskUserQuestion = { question: '用哪个库？', options: [{ label: 'A' }, { label: 'B' }] };
const multi: AskUserQuestion = { question: '要哪些？', options: [{ label: 'X' }, { label: 'Y' }], multiSelect: true };
const input: AskUserInput = { questions: [single] };
const pick = (...selected: string[]): QuestionAnswer => ({ selected });
const live = () => new AbortController().signal;
const resp = (callId: string, ...answers: QuestionAnswer[]) => ({ conversationId: 'c', callId, answers });

describe('checkAnswers', () => {
  it.each<[string, AskUserQuestion[], QuestionAnswer[], QuestionAnswer[] | null]>([
    ['单选', [single], [pick('A')], [pick('A')]],
    ['只写其他', [single], [{ selected: [], other: ' 自己写 ' }], [{ selected: [], other: '自己写' }]],
    ['多选加其他', [multi], [{ selected: ['X', 'Y'], other: 'Z' }], [{ selected: ['X', 'Y'], other: 'Z' }]],
    ['选项前后的空白不算差别', [single], [pick(' A ')], [pick('A')]],
    ['空的其他不保存', [single], [{ selected: ['A'], other: '  ' }], [pick('A')]],
    ['数量不一致', [single, multi], [pick('A')], null],
    ['有一题没答', [single, multi], [pick('A'), pick()], null],
    ['不是给出的选项', [single], [pick('C')], null],
    ['单选选了两个', [single], [pick('A', 'B')], null],
    ['单选选了又写其他', [single], [{ selected: ['A'], other: 'x' }], null],
    ['同一项选了两次', [multi], [pick('X', 'X')], null],
  ])('%s', (_name, questions, answers, expected) => {
    expect(checkAnswers(questions, answers)).toEqual(expected);
  });
});

describe('PendingQuestions', () => {
  const asks = (id: string, body: unknown = input, name = 'ask_user') => {
    const message: CanonicalMessage = { id: `m-${id}`, role: 'assistant', content: [{ type: 'tool_call', id, name, input: body }], createdAt: 0 };
    return { type: 'message_end' as const, runId: 'r', conversationId: 'c', message };
  };

  it('等到回答；不合规的回答不影响继续等；只能答一次', async () => {
    const onWaiting = vi.fn();
    const q = new PendingQuestions(onWaiting);
    const p = q.wait('c', 't1', input, live());
    expect(onWaiting).toHaveBeenCalledWith('c', input);
    expect(q.current('c')).toEqual({ callId: 't1', questions: [single] });
    expect(q.answer(resp('t1', pick('C')))).toBe(false);
    expect(q.answer(resp('other', pick('A')))).toBe(false);
    expect(q.answer({ ...resp('t1', pick('A')), conversationId: 'd' })).toBe(false);
    expect(q.answer(resp('t1', pick('A')))).toBe(true);
    expect(q.answer(resp('t1', pick('B')))).toBe(false);
    expect(await p).toEqual([pick('A')]);
    expect(q.current('c')).toBeUndefined();
  });

  it('同一会话只等一个，别的会话不受影响', async () => {
    const q = new PendingQuestions();
    const p = q.wait('c', 't1', input, live());
    await expect(q.wait('c', 't2', input, live())).rejects.toThrow('已有一个提问');
    void q.wait('d', 't3', input, live()).catch(() => undefined);
    expect(q.current('d')?.callId).toBe('t3');
    q.answer(resp('t1', pick('A')));
    await p;
  });

  it('中止后作废，晚到的回答返回 false', async () => {
    const q = new PendingQuestions();
    const ctrl = new AbortController();
    const p = q.wait('c', 't1', input, ctrl.signal);
    ctrl.abort();
    await expect(p).rejects.toMatchObject({ name: 'AbortError' });
    expect(q.answer(resp('t1', pick('A')))).toBe(false);
    await expect(q.wait('c', 't2', input, ctrl.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(q.current('c')).toBeUndefined();
  });

  it('运行结束时作废整个会话', async () => {
    const q = new PendingQuestions();
    const p = q.wait('c', 't1', input, live());
    q.track({ type: 'run_end', runId: 'r', conversationId: 'c', reason: 'cancelled' });
    await expect(p).rejects.toMatchObject({ name: 'AbortError' });
    expect(q.answer(resp('t1', pick('A')))).toBe(false);
  });

  it('卡片已显示、工具还没轮到执行时的回答先存着，执行时直接取走，也不发通知', async () => {
    const onWaiting = vi.fn();
    const q = new PendingQuestions(onWaiting);
    q.track(asks('t1'));
    expect(q.current('c')).toBeUndefined();
    expect(q.answer(resp('t1', pick('C')))).toBe(false);
    expect(q.answer(resp('t1', pick('B')))).toBe(true);
    expect(await q.wait('c', 't1', input, live())).toEqual([pick('B')]);
    expect(onWaiting).not.toHaveBeenCalled();
  });

  it('已经有结果的调用、别的工具、参数不合规的调用都不能回答', () => {
    const q = new PendingQuestions();
    q.track(asks('t1'));
    q.track({ type: 'tool_result', runId: 'r', conversationId: 'c', durationMs: 0, result: { type: 'tool_result', callId: 't1', name: 'ask_user', content: [], isError: true } });
    q.track(asks('t2', input, 'read_file'));
    q.track(asks('t3', { questions: [] }));
    for (const id of ['t1', 't2', 't3']) expect(q.answer(resp(id, pick('A')))).toBe(false);
  });
});

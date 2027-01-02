import { describe, expect, it } from 'vitest';
import type { ToolContext, ToolDescribeContext } from '@huaye/agent-core';
import { createPermissionChecker } from '@huaye/permissions';
import type { AskUserInput, PermissionMode } from '@huaye/shared';
import type { ToolServices } from '@huaye/tools';
import { PendingQuestions } from '../pending-questions';
import { askTools } from './ask-tools';

const input: AskUserInput = {
  questions: [
    { question: '用哪个库？', options: [{ label: 'A（推荐）' }, { label: 'B' }] },
    { question: '要哪些功能？', options: [{ label: 'X' }, { label: 'Y' }], multiSelect: true },
  ],
};
const answers = [{ selected: ['A（推荐）'] }, { selected: ['X', 'Y'], other: '还要 Z' }];

function setup() {
  const questions = new PendingQuestions();
  const [tool] = askTools(questions)({ conversationId: 'c', projectRoot: null });
  const run = (callId: string, runId = 'r', signal = new AbortController().signal) =>
    tool!.execute(input, { conversationId: 'c', runId, callId, signal } as unknown as ToolContext<ToolServices>);
  return { questions, tool: tool!, run, answer: (callId: string) => questions.answer({ conversationId: 'c', callId, answers }) };
}

describe('ask_user', () => {
  it('常驻、不限时，任何权限模式下都不用批准', () => {
    const { tool } = setup();
    expect(tool).toMatchObject({ name: 'ask_user', readOnly: true, timeoutMs: 0, awaitsUser: true });
    expect(tool.loading).not.toBe('deferred');
    const action = tool.describe(input, {} as ToolDescribeContext);
    expect(action.summary).toBe('向用户提问：用哪个库？');
    for (const mode of ['ask', 'auto', 'full', 'plan'] satisfies PermissionMode[]) {
      expect(createPermissionChecker().check(action, { mode, projectRoot: null, rules: [] }).verdict).toBe('allow');
    }
  });

  it('回答交给模型，也留给界面', async () => {
    const { run, answer } = setup();
    const p = run('t1');
    expect(answer('t1')).toBe(true);
    const r = await p;
    expect(r.isError).toBeFalsy();
    expect(r.content).toEqual([{ type: 'text', text: '用哪个库？ → A（推荐）\n要哪些功能？ → X、Y、还要 Z\n\n这是用户的回答，按它继续。' }]);
    expect(r.display).toEqual([{ type: 'question_result', answers }]);
  });

  it('已有提问在等时第二个直接报错，不占次数；一轮最多三次', async () => {
    const { run, answer } = setup();
    const first = run('t1');
    expect(await run('dup')).toMatchObject({ isError: true });
    answer('t1');
    await first;
    for (const id of ['t2', 't3']) {
      const p = run(id);
      answer(id);
      expect((await p).isError).toBeFalsy();
    }
    expect(await run('t4')).toMatchObject({ isError: true, content: [{ text: expect.stringContaining('3 次') as string }] });
    const next = run('t5', 'r2');
    expect(answer('t5')).toBe(true);
    await next;
  });

  it('被停止时抛出取消错误，由循环按停止处理', async () => {
    const { run } = setup();
    const ctrl = new AbortController();
    const p = run('t1', 'r', ctrl.signal);
    ctrl.abort();
    await expect(p).rejects.toMatchObject({ name: 'AbortError' });
  });
});

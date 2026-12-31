import { describe, expect, it } from 'vitest';
import type { AskUserInput, ToolCallBlock, ToolResultBlock } from '@huaye/shared';
import {
  EMPTY_DRAFT,
  buildAnswers,
  chooseOption,
  chooseOther,
  digitIndex,
  emptyDrafts,
  enterAction,
  moveIndex,
  nextIncomplete,
  parseQuestions,
  questionPhase,
  remainingCount,
  splitQuestions,
  writeOther,
} from './question-card';

const single = { question: '用哪个数据库？', options: [{ label: 'SQLite' }, { label: 'PostgreSQL' }] };
const multi = { question: '要哪些测试？', options: [{ label: '单元' }, { label: '集成' }, { label: '端到端' }], multiSelect: true };
const input: AskUserInput = { questions: [single, multi] };
const call = (id: string, name = 'ask_user', args: unknown = input): ToolCallBlock => ({ type: 'tool_call', id, name, input: args });
const result = (patch: Partial<ToolResultBlock> = {}): ToolResultBlock => ({ type: 'tool_result', callId: 'q', name: 'ask_user', content: [], ...patch });

describe('识别提问', () => {
  it('两种引擎的名字都认得，别的工具和别的 MCP 服务不认', () => {
    expect(parseQuestions(call('q'))).toEqual(input);
    expect(parseQuestions(call('q', 'mcp__huaye__ask_user'))).toEqual(input);
    expect(parseQuestions(call('q', 'mcp__other__ask_user'))).toBeNull();
    expect(parseQuestions(call('q', 'read_file'))).toBeNull();
  });

  it('参数不合格的按普通调用处理，和相邻的调用合在一起', () => {
    const bad = call('q', 'ask_user', { questions: [{ question: '只有一个选项？', options: [{ label: 'A' }] }] });
    expect(parseQuestions(bad)).toBeNull();
    expect(splitQuestions([call('1', 'grep'), bad])).toMatchObject([{ kind: 'calls', calls: [{ id: '1' }, { id: 'q' }] }]);
  });

  it('提问单独成段，前后的调用各自成组，顺序不变', () => {
    const parts = splitQuestions([call('1', 'grep'), call('2', 'grep'), call('q'), call('3', 'grep')]);
    expect(parts.map((p) => (p.kind === 'question' ? p.call.id : p.calls.map((c) => c.id)))).toEqual([['1', '2'], 'q', ['3']]);
    expect(splitQuestions([])).toEqual([]);
  });
});

describe('卡片状态', () => {
  const answers = [{ selected: ['SQLite'] }, { selected: [], other: '都不要' }];

  it('没有结果而且在运行：等待；那一轮已经结束：没有回答', () => {
    expect(questionPhase('running', undefined)).toEqual({ kind: 'waiting' });
    expect(questionPhase('error', undefined)).toEqual({ kind: 'unanswered' });
  });

  it('结果里有答案：已回答；结果是错误：没有回答，即使刚提交过', () => {
    expect(questionPhase('done', result({ display: [{ type: 'question_result', answers }] }))).toEqual({ kind: 'answered', answers });
    expect(questionPhase('error', result({ isError: true }), answers)).toEqual({ kind: 'unanswered' });
  });

  it('提交后结果还没到：先用提交的答案；别的窗口回答的只知道已回答', () => {
    expect(questionPhase('running', undefined, answers)).toEqual({ kind: 'answered', answers });
    expect(questionPhase('done', undefined)).toEqual({ kind: 'answered' });
  });

  it('提交后这一轮被停掉：没有回答', () => {
    expect(questionPhase('error', undefined, answers)).toEqual({ kind: 'unanswered' });
  });

  it('回复还没收完、结果里没有答案：按普通调用显示', () => {
    expect(questionPhase('pending', undefined)).toEqual({ kind: 'plain' });
    expect(questionPhase('done', result())).toEqual({ kind: 'plain' });
  });
});

describe('选择', () => {
  it('单选互相替换，再点一次不取消', () => {
    const a = chooseOption(single, EMPTY_DRAFT, 0);
    expect(a.selected).toEqual([0]);
    expect(chooseOption(single, a, 0).selected).toEqual([0]);
    expect(chooseOption(single, a, 1).selected).toEqual([1]);
  });

  it('多选逐个切换，按选项顺序排', () => {
    const a = chooseOption(multi, chooseOption(multi, EMPTY_DRAFT, 2), 0);
    expect(a.selected).toEqual([0, 2]);
    expect(chooseOption(multi, a, 2).selected).toEqual([0]);
  });

  it('单选的「其他」和选项二选一，改选后写过的字还在', () => {
    const a = writeOther(single, chooseOption(single, EMPTY_DRAFT, 0), 'MySQL');
    expect(a).toEqual({ selected: [], other: 'MySQL', otherOn: true });
    const b = chooseOption(single, a, 1);
    expect(b).toEqual({ selected: [1], other: 'MySQL', otherOn: false });
    expect(chooseOther(single, b)).toEqual({ selected: [], other: 'MySQL', otherOn: true });
  });

  it('多选的「其他」和选项可以同时有，清空文字就取消', () => {
    const a = writeOther(multi, chooseOption(multi, EMPTY_DRAFT, 0), '压测');
    expect(a).toEqual({ selected: [0], other: '压测', otherOn: true });
    expect(writeOther(multi, a, '')).toEqual({ selected: [0], other: '', otherOn: false });
    expect(chooseOther(multi, a).otherOn).toBe(false);
  });
});

describe('能否提交', () => {
  const done = [chooseOption(single, EMPTY_DRAFT, 0), chooseOption(multi, EMPTY_DRAFT, 1)];

  it('全部答完才有答案，按问题顺序排', () => {
    expect(buildAnswers(input, emptyDrafts(input))).toBeNull();
    expect(remainingCount(input, [done[0]!, EMPTY_DRAFT])).toBe(1);
    expect(buildAnswers(input, done)).toEqual([{ selected: ['SQLite'] }, { selected: ['集成'] }]);
  });

  it('没选中的「其他」不提交，选中的去掉首尾空白', () => {
    const left = chooseOption(single, writeOther(single, EMPTY_DRAFT, 'MySQL'), 0);
    expect(buildAnswers(input, [left, writeOther(multi, done[1]!, ' 压测 ')])).toEqual([{ selected: ['SQLite'] }, { selected: ['集成'], other: '压测' }]);
  });

  it('选了「其他」却没写，多选里有别的选项也不能提交', () => {
    expect(buildAnswers(input, [done[0]!, chooseOther(multi, done[1]!)])).toBeNull();
  });

  it('文字相同的选项只提交一次', () => {
    const q = { question: '？', options: [{ label: 'A' }, { label: 'A' }], multiSelect: true };
    expect(buildAnswers({ questions: [q] }, [{ ...EMPTY_DRAFT, selected: [0, 1] }])).toEqual([{ selected: ['A'] }]);
  });

  it('从当前问题往后找没答的，绕回开头', () => {
    expect(nextIncomplete(input, emptyDrafts(input), -1)).toBe(0);
    expect(nextIncomplete(input, emptyDrafts(input), 0)).toBe(1);
    expect(nextIncomplete(input, [EMPTY_DRAFT, done[1]!], 1)).toBe(0);
    expect(nextIncomplete(input, [EMPTY_DRAFT, done[1]!], 0)).toBe(0);
    expect(nextIncomplete(input, done, 0)).toBe(-1);
  });
});

describe('键盘', () => {
  it('数字键对应选项，最后一个是「其他」，超出的不管', () => {
    expect(['1', '2', '3', '4', '0', 'a', '12'].map((k) => digitIndex(k, 2))).toEqual([0, 1, 2, null, null, null, null]);
  });

  it('上下移动首尾相接', () => {
    expect(moveIndex(2, 1, 2)).toBe(0);
    expect(moveIndex(0, -1, 2)).toBe(2);
    expect(moveIndex(0, 1, 2)).toBe(1);
  });

  it('Enter 先选中眼前这一项，已选中才提交或去下一题', () => {
    const one: AskUserInput = { questions: [single] };
    const picked = [chooseOption(single, EMPTY_DRAFT, 0)];
    expect(enterAction(one, [EMPTY_DRAFT], 0, 0)).toBe('choose');
    expect(enterAction(one, picked, 0, 0)).toBe('submit');
    // 选中的是第一项、焦点在第二项：不能把第一项交出去
    expect(enterAction(one, picked, 0, 1)).toBe('choose');
    expect(enterAction(input, [picked[0]!, EMPTY_DRAFT], 0, 0)).toBe('next');
  });

  it('多选答完后停在没勾的项上，Enter 是提交而不是再勾一个', () => {
    const drafts = [chooseOption(single, EMPTY_DRAFT, 0), chooseOption(multi, EMPTY_DRAFT, 0)];
    expect(enterAction(input, drafts, 1, 2)).toBe('submit');
    expect(enterAction(input, [drafts[0]!, EMPTY_DRAFT], 1, 2)).toBe('choose');
  });

  it('「其他」选中但没写时 Enter 不提交', () => {
    expect(enterAction({ questions: [single] }, [chooseOther(single, EMPTY_DRAFT)], 0, 2)).toBe('choose');
  });
});

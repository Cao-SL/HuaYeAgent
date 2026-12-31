import { describe, expect, it } from 'vitest';
import type { CanonicalMessage, ContentBlock, ToolCallBlock, ToolResultBlock } from '@huaye/shared';
import { displayBlocks, layoutTranscript, splitSteps, summarizeSteps, type LayoutItem, type ToolStatus, type ToolStep } from './tool-summary';

const call = (id: string, name = 'read_file', input: unknown = { path: `${id}.ts` }): ToolCallBlock => ({ type: 'tool_call', id, name, input });
const text = (t: string): ContentBlock => ({ type: 'text', text: t });
const thinking = (t: string): ContentBlock => ({ type: 'thinking', text: t });
const assistant = (id: string, content: ContentBlock[], meta?: CanonicalMessage['meta']): CanonicalMessage => ({ id, role: 'assistant', createdAt: 0, content, ...(meta ? { meta } : {}) });
const user = (id: string): CanonicalMessage => ({ id, role: 'user', createdAt: 0, content: [text('问题')] });

const NORMAL = { merge: true, showThinking: false };
const THINKING = { merge: true, showThinking: true };
const VERBOSE = { merge: false, showThinking: true };
const all = () => true;

/** 把布局压成便于比较的形状：文本写原文，工具组写调用 ID */
const shape = (items: LayoutItem[]) => items.map((i) => (i.kind === 'text' ? i.text : i.calls.map((c) => c.id)));
const shapes = (messages: CanonicalMessage[], o = NORMAL) => {
  const { byId } = layoutTranscript(messages, all, o);
  return Object.fromEntries([...byId].map(([id, l]) => [id, shape(l.items)]));
};

describe('layoutTranscript', () => {
  it('同一条消息里相邻的调用为一组，文字把它们分开，空白文字不算', () => {
    const m = assistant('a', [text('先看'), call('1'), text(' \n'), call('2'), text('再改'), call('3')]);
    expect(shapes([user('u'), m])).toEqual({ a: ['先看', ['1', '2'], '再改', ['3']] });
  });

  it('跨消息合并到第一条上，后面的消息没有内容可显示', () => {
    const { byId, openGroup } = layoutTranscript([user('u'), assistant('a', [text('看看'), call('1')]), assistant('b', [call('2')]), assistant('c', [call('3')])], all, NORMAL);
    expect(shape(byId.get('a')!.items)).toEqual(['看看', ['1', '2', '3']]);
    expect(byId.get('b')).toMatchObject({ items: [], blank: true });
    expect(openGroup).toBe('a');
  });

  it('组的 key 是第一个调用，后面并进新调用时不变', () => {
    const first = [user('u'), assistant('a', [call('1')])];
    const key = (ms: CanonicalMessage[]) => layoutTranscript(ms, all, NORMAL).byId.get('a')!.items[0]!.key;
    expect(key([...first, assistant('b', [call('2')])])).toBe(key(first));
  });

  it('文字、用户消息、消息末尾的提示都会断开分组', () => {
    expect(shapes([assistant('a', [call('1')]), assistant('b', [text('好'), call('2')])])).toEqual({ a: [['1']], b: ['好', ['2']] });
    expect(shapes([assistant('a', [call('1')]), user('u'), assistant('b', [call('2')])])).toEqual({ a: [['1']], b: [['2']] });
    expect(shapes([assistant('a', [call('1')], { interrupted: true }), assistant('b', [call('2')])])).toEqual({ a: [['1']], b: [['2']] });
  });

  it('普通方式下思考不显示也不断开分组；带思考时显示并断开', () => {
    const ms = [user('u'), assistant('a', [thinking('想一想'), call('1')]), assistant('b', [thinking('再想想'), call('2')])];
    expect(shapes(ms)).toEqual({ a: [['1', '2']], b: [] });
    expect(layoutTranscript(ms, all, NORMAL).byId.get('a')!.thinking).toBe('');
    expect(shapes(ms, THINKING)).toEqual({ a: [['1']], b: [['2']] });
    expect(layoutTranscript(ms, all, THINKING).byId.get('b')!.thinking).toBe('再想想');
  });

  it('详细方式每个调用各占一行，流式调用也不并进前面', () => {
    const ms = [user('u'), assistant('a', [call('1'), call('2')]), assistant('b', [call('3')])];
    expect(shapes(ms, VERBOSE)).toEqual({ a: [['1'], ['2']], b: [['3']] });
    expect(layoutTranscript(ms, all, VERBOSE).openGroup).toBeNull();
  });

  it('末尾是文字或用户消息时，流式调用不能并进前面', () => {
    expect(layoutTranscript([assistant('a', [call('1'), text('完成')])], all, NORMAL).openGroup).toBeNull();
    expect(layoutTranscript([assistant('a', [call('1')]), user('u')], all, NORMAL).openGroup).toBeNull();
  });

  it('没有结果的调用记在显示它的那条消息上', () => {
    const { byId } = layoutTranscript([assistant('a', [call('1')]), assistant('b', [call('2')])], (id) => id === '1', NORMAL);
    expect(byId.get('a')!.unresolved).toBe(true);
    expect(byId.get('b')!.unresolved).toBe(false);
  });

  it('continuation 只看前面真正显示出来的内容，每轮重新开始', () => {
    const { byId } = layoutTranscript([user('u'), assistant('a', [thinking('只有思考')]), assistant('b', [text('好')]), assistant('c', [text('完')]), user('v'), assistant('d', [text('嗯')])], all, NORMAL);
    expect(['a', 'b', 'c', 'd'].map((id) => byId.get(id)!.continuation)).toEqual([false, false, true, false]);
    expect(byId.get('a')!.blank).toBe(true);
  });
});

const step = (id: string, status: ToolStatus = 'done', name?: string, input?: unknown): ToolStep => ({ call: call(id, name, input), status });

describe('summarizeSteps', () => {
  it('按类别计数，顺序固定；同一文件只算一次', () => {
    const s = summarizeSteps([
      step('1', 'done', 'shell', { command: 'pnpm test' }),
      step('2', 'done', 'read_file', { path: 'a.ts' }),
      step('3', 'done', 'Read', { file_path: 'a.ts' }),
      step('4', 'done', 'read_file', { path: 'b.ts' }),
      step('5', 'done', 'grep', { pattern: 'x' }),
      step('6', 'done', 'grep', { pattern: 'x' }),
      step('7', 'done', 'mcp__github__issues', {}),
    ]);
    expect(s.counts).toEqual([
      { category: 'read', count: 2 },
      { category: 'search', count: 2 },
      { category: 'run', count: 1 },
      { category: 'other', count: 1 },
    ]);
    expect(s).toMatchObject({ lines: null, failed: 0, current: undefined });
  });

  it('编辑合计增删行数，补丁按里面的文件数计', () => {
    const s = summarizeSteps([
      step('1', 'done', 'edit_file', { path: 'a.ts', old_string: 'x', new_string: 'y\nz' }),
      step('2', 'done', 'apply_patch', { patch: '*** Update File: a.ts\n@@\n+k\n*** Add File: b.ts\n+n' }),
    ]);
    expect(s.counts).toEqual([{ category: 'edit', count: 2 }]);
    expect(s.lines).toEqual({ added: 4, removed: 1 });
  });

  it('失败的编辑不计入行数；有一处算不出就整个不显示', () => {
    const edit = (id: string, status: ToolStatus, extra = {}) => step(id, status, 'edit_file', { path: `${id}.ts`, old_string: 'x', new_string: 'y', ...extra });
    expect(summarizeSteps([edit('1', 'done'), edit('2', 'error')])).toMatchObject({ failed: 1, lines: { added: 1, removed: 1 } });
    expect(summarizeSteps([edit('1', 'done'), edit('2', 'done', { replace_all: true })]).lines).toBeNull();
  });

  it('当前一步优先取正在执行的，没有才取刚生成的', () => {
    expect(summarizeSteps([step('1'), step('2', 'running'), step('3', 'running'), step('4', 'pending')]).current?.call.id).toBe('2');
    expect(summarizeSteps([step('1'), step('2', 'pending'), step('3', 'pending')]).current?.call.id).toBe('3');
  });
});

it('等待批准的调用不进摘要', () => {
  const { merged, waiting } = splitSteps([step('1'), step('2', 'waiting'), step('3', 'running')]);
  expect(merged.map((s) => s.call.id)).toEqual(['1', '3']);
  expect(waiting.map((s) => s.call.id)).toEqual(['2']);
});

it('产物单独取出，同一份演示文稿只留最新一份', () => {
  const result = (callId: string, display: ToolResultBlock['display']): ToolResultBlock => ({ type: 'tool_result', callId, name: 'x', content: [], display });
  const image = { type: 'media_output', kind: 'image', assetId: 'i1', mimeType: 'image/png' } as const;
  const steps: ToolStep[] = [
    { ...step('1'), result: result('1', [{ type: 'deck', deckId: 'd', title: '旧' }]) },
    { ...step('2'), result: result('2', [image]) },
    { ...step('3'), result: result('3', [{ type: 'deck', deckId: 'd', title: '新' }]) },
    step('4'),
  ];
  expect(displayBlocks(steps)).toEqual([{ type: 'deck', deckId: 'd', title: '新' }, image]);
});

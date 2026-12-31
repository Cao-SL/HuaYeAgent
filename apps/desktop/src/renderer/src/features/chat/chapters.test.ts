import { describe, expect, it, vi } from 'vitest';
import type { CanonicalMessage, ChapterBlock, ContentBlock, ToolCallBlock, ToolResultBlock } from '@huaye/shared';

vi.mock('../../lib/api', () => ({ api: {}, onEvent: () => () => undefined }));

const { chapterPhase, chaptersOf, currentChapter, splitChapters } = await import('./chapters');

const call = (id: string, name = 'mark_chapter', input: unknown = { title: `标题 ${id}` }): ToolCallBlock => ({ type: 'tool_call', id, name, input });
const block = (title: string, summary?: string): ChapterBlock => ({ type: 'chapter', title, ...(summary ? { summary } : {}) });
const result = (callId: string, patch: Partial<ToolResultBlock> = {}): ToolResultBlock => ({ type: 'tool_result', callId, name: 'mark_chapter', content: [], ...patch });

describe('拆出章节标记', () => {
  it('保持顺序，前后的调用各自成组，两种引擎的名字都认', () => {
    const segments = splitChapters([call('a', 'read_file'), call('b', 'grep'), call('x'), call('y', 'mcp__huaye__mark_chapter'), call('c', 'shell')]);
    expect(segments.map((s) => (s.kind === 'chapter' ? s.call.id : s.calls.map((c) => c.id)))).toEqual([['a', 'b'], 'x', 'y', ['c']]);
  });

  it('第三方扩展的同名工具不算', () => {
    expect(splitChapters([call('a', 'read_file'), call('b', 'mcp__other__mark_chapter')])).toMatchObject([{ kind: 'calls', calls: [{ id: 'a' }, { id: 'b' }] }]);
  });
});

describe('那个位置显示什么', () => {
  it('结果还没到：用入参里的标题和概括', () => {
    const c = call('a', 'mark_chapter', { title: ' 排查登录失败 ', summary: '先复现' });
    for (const status of ['pending', 'running', 'done'] as const) {
      expect(chapterPhase(status, c, undefined)).toEqual({ kind: 'chapter', title: '排查登录失败', summary: '先复现' });
    }
  });

  it('成功的结果：以展示块为准', () => {
    expect(chapterPhase('done', call('a'), result('a', { display: [block('结果里的标题')] }))).toMatchObject({ kind: 'chapter', title: '结果里的标题' });
  });

  it('失败、停止、等批准、入参不合法、结果里没有章节：按普通工具调用显示', () => {
    expect(chapterPhase('error', call('a'), result('a', { isError: true })).kind).toBe('plain');
    expect(chapterPhase('error', call('a'), undefined).kind).toBe('plain');
    expect(chapterPhase('waiting', call('a'), undefined).kind).toBe('plain');
    for (const input of [{}, { title: '  ' }, { title: '长'.repeat(41) }, null]) expect(chapterPhase('running', call('a', 'mark_chapter', input), undefined).kind).toBe('plain');
    expect(chapterPhase('done', call('a'), result('a')).kind).toBe('plain');
  });
});

describe('目录', () => {
  const message = (id: string, role: CanonicalMessage['role'], content: ContentBlock[]): CanonicalMessage => ({ id, role, content, createdAt: 0 });

  it('只收标成了的，按出现的顺序；结果分散在后面的消息里', () => {
    const messages = [
      message('1', 'user', [{ type: 'text', text: '开始' }]),
      message('2', 'assistant', [call('a'), call('bad'), call('read', 'read_file')]),
      // 结果的先后和调用不一致，目录仍按调用的顺序
      message('3', 'tool', [result('bad', { isError: true }), result('read'), result('a', { display: [block('第一章', '概括')] })]),
      message('4', 'assistant', [{ type: 'text', text: '继续' }, call('b', 'mcp__huaye__mark_chapter'), call('other', 'mcp__other__mark_chapter')]),
      message('5', 'user', [result('b', { display: [block('第二章')] }), result('other', { display: [block('别人的')] })]),
      message('6', 'assistant', [call('running')]),
    ];
    expect(chaptersOf(messages)).toEqual([
      { id: 'a', title: '第一章', summary: '概括' },
      { id: 'b', title: '第二章' },
    ]);
  });

  it('没有章节时是空的', () => {
    expect(chaptersOf([message('1', 'assistant', [call('r', 'read_file')])])).toEqual([]);
  });
});

describe('正在看哪一章', () => {
  const at = (...tops: number[]) => tops.map((top, i) => ({ id: `c${i + 1}`, top }));
  const view = { height: 500, atEnd: false };

  it('最后一条滚过顶部的；跳过去后停在顶部下方一点也算', () => {
    expect(currentChapter(at(-900, -100, 300), view)).toBe('c2');
    expect(currentChapter(at(-900, 16, 300), view)).toBe('c2');
  });

  it('都没滚过顶部：视口里最靠上的；都在视口下方则没有', () => {
    expect(currentChapter(at(200, 400, 900), view)).toBe('c1');
    expect(currentChapter(at(500, 900), view)).toBeNull();
    expect(currentChapter([], view)).toBeNull();
  });

  it('滚到底：最后一条，哪怕它到不了顶部', () => {
    expect(currentChapter(at(-900, 100, 300), { ...view, atEnd: true })).toBe('c3');
  });
});

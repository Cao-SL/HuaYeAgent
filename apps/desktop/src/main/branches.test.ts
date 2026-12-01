import { describe, expect, it } from 'vitest';
import type { CanonicalMessage } from '@huaye/shared';
import { anchorAt, fork, ROOT, startOf, summarize, switchTo, type BranchBook } from './branches';

const msg = (id: string, role: CanonicalMessage['role'] = 'assistant'): CanonicalMessage => ({
  id,
  role,
  content: [{ type: 'text', text: id }],
  createdAt: 0,
});

describe('branches', () => {
  it('重新生成：保存旧回复，新回复成为第 2 个版本，可来回切换', () => {
    const line = [msg('u1', 'user'), msg('a1')];
    const anchor = anchorAt(line, 1);
    expect(anchor).toBe('u1');
    let book: BranchBook = fork({}, anchor, line.slice(1));
    expect(book.u1).toMatchObject({ active: 1 });
    // 新回复写入后的当前线
    const now = [line[0]!, msg('a2')];
    expect(summarize(book, now)).toEqual({ u1: { count: 2, active: 1 } });
    const r = switchTo(book, 'u1', now.slice(1), 0)!;
    expect(r.tail.map((m) => m.id)).toEqual(['a1']);
    book = r.book;
    expect(book.u1!.versions[1]!.map((m) => m.id)).toEqual(['a2']);
    expect(switchTo(book, 'u1', r.tail, 0)).toBeNull();
  });

  it('再次重新生成会更新当前版本并追加新版本', () => {
    let book = fork({}, 'u1', [msg('a1')]);
    book = fork(book, 'u1', [msg('a2')]);
    expect(book.u1!.versions.map((v) => v.map((m) => m.id))).toEqual([['a1'], ['a2'], []]);
    expect(book.u1!.active).toBe(2);
  });

  it('编辑第一条消息以 ROOT 为分叉点', () => {
    const line = [msg('u1', 'user'), msg('a1')];
    expect(anchorAt(line, 0)).toBe(ROOT);
    const book = fork({}, ROOT, line);
    expect(startOf([msg('u2', 'user')], ROOT)).toBe(0);
    expect(summarize(book, [msg('u2', 'user')])).toEqual({ [ROOT]: { count: 2, active: 1 } });
  });

  it('不在当前线上的分叉点不显示', () => {
    const book = fork({}, 'gone', [msg('a1')]);
    expect(summarize(book, [msg('u1', 'user')])).toEqual({});
  });
});

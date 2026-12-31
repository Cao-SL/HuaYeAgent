import { beforeEach, describe, expect, it } from 'vitest';
import { commentsOnDiff, countOnFile, draftKey, useReviewComments, type PendingComment } from './review-comments';

const input = (over: Partial<PendingComment> = {}): Omit<PendingComment, 'id'> => ({
  file: 'src/a.ts',
  side: 'modified',
  line: 3,
  lineText: 'x',
  text: '评论',
  doc: 'worktree',
  ...over,
});
const store = () => useReviewComments.getState();
const list = (key: string) => store().comments[key] ?? [];

describe('review comments store', () => {
  beforeEach(() => useReviewComments.setState({ comments: {} }));

  it('keeps comments per conversation', () => {
    store().add('c1', input());
    store().add('c2', input({ text: '另一条' }));
    expect(list('c1').map((c) => c.text)).toEqual(['评论']);
    expect(list('c2').map((c) => c.text)).toEqual(['另一条']);
  });

  it('edits, removes and restores', () => {
    store().add('c1', input());
    store().add('c1', input({ line: 9 }));
    const [first] = list('c1');
    store().edit('c1', first!.id, '改过');
    expect(list('c1')[0]!.text).toBe('改过');
    const gone = store().remove('c1', [first!.id]);
    expect(list('c1').map((c) => c.line)).toEqual([9]);
    store().restore('c1', gone);
    store().restore('c1', gone);
    expect(list('c1').map((c) => c.line)).toEqual([9, 3]);
  });

  it('moves draft comments to the created conversation', () => {
    store().add(draftKey('p'), input());
    store().move(draftKey('p'), 'c1');
    expect(list(draftKey('p'))).toEqual([]);
    expect(list('c1')).toHaveLength(1);
  });

  it('treats both path separators as the same file', () => {
    store().add('c1', input({ file: 'src\\a.ts' }));
    expect(countOnFile(list('c1'), 'src/a.ts')).toBe(1);
  });
});

describe('commentsOnDiff', () => {
  beforeEach(() => useReviewComments.setState({ comments: {} }));

  it('shows a comment only in diffs that contain that version of the file', () => {
    store().add('c1', input({ doc: 'worktree' }));
    store().add('c1', input({ doc: 'checkpoint:1', side: 'original', line: 5 }));
    const all = list('c1');
    expect(commentsOnDiff(all, 'src/a.ts', { original: 'checkpoint:1', modified: 'worktree' }).map((c) => [c.side, c.line])).toEqual([
      ['modified', 3],
      ['original', 5],
    ]);
    expect(commentsOnDiff(all, 'src/a.ts', { original: 'head', modified: 'worktree' })).toHaveLength(1);
    expect(commentsOnDiff(all, 'src/a.ts', { original: 'head', modified: 'index' })).toEqual([]);
    expect(commentsOnDiff(all, 'src/b.ts', { original: 'head', modified: 'worktree' })).toEqual([]);
  });
});

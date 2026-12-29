import { unifiedMergeView } from '@codemirror/merge';
import { EditorState, type EditorView } from '@uiw/react-codemirror';
import { describe, expect, it } from 'vitest';
import { DEFAULT_UI_STRINGS } from '../lib/ui-strings';
import { collapsedRanges, commentAnchor, commentField, deletedLinesAt, diffComments, syncDiffComments, type DiffComment } from './diff-comments';

// 测试环境没有 DOM：只测状态层（评论挂在哪、折叠区域有没有展开），界面交互在浏览器里验证

const lines = (n: number, edit: (i: number) => string | null = (i) => `line ${i}`): string =>
  Array.from({ length: n }, (_, i) => edit(i + 1))
    .filter((l) => l !== null)
    .join('\n');

function unified(original: string, modified: string, collapse = false): EditorView {
  const state = EditorState.create({
    doc: modified,
    extensions: [
      unifiedMergeView({ original, mergeControls: false, ...(collapse ? { collapseUnchanged: { margin: 3, minSize: 6 } } : {}) }),
      diffComments({ layout: 'unified', canAdd: false, strings: DEFAULT_UI_STRINGS, handlers: { current: {} } }),
    ],
  });
  const view = {
    state,
    dispatch(spec: Parameters<EditorState['update']>[0]) {
      view.state = view.state.update(spec).state;
    },
  };
  return view as unknown as EditorView;
}

const comment = (side: DiffComment['side'], line: number, id = `${side}${line}`): DiffComment => ({ id, side, line, text: 'x' });

/** 评论块的位置：[所在行号, 在这一行的上面还是下面] */
function placed(view: EditorView): Array<[number, 'above' | 'below']> {
  const out: Array<[number, 'above' | 'below']> = [];
  view.state.field(commentField).decorations.between(0, view.state.doc.length, (from, _to, deco) => {
    out.push([view.state.doc.lineAt(from).number, deco.spec.side > 0 ? 'below' : 'above']);
  });
  return out;
}

describe('unified diff comments', () => {
  // 第 5、6 行被删掉，第 10 行改写
  const original = lines(12);
  const modified = lines(12, (i) => (i === 5 || i === 6 ? null : i === 10 ? 'changed' : `line ${i}`));

  it('places comments on the new file below their line', () => {
    const view = unified(original, modified);
    syncDiffComments([view], [comment('modified', 2), comment('modified', 8)]);
    expect(placed(view)).toEqual([
      [2, 'below'],
      [8, 'below'],
    ]);
  });

  it('places comments on deleted lines after the deleted block', () => {
    const view = unified(original, modified);
    // 删除的内容显示在新文件第 5 行（原第 7 行）上方
    expect(deletedLinesAt(view.state, view.state.doc.line(5).from)).toEqual({ first: 5, count: 2 });
    syncDiffComments([view], [comment('original', 6)]);
    expect(placed(view)).toEqual([[5, 'above']]);
  });

  it('maps comments on unchanged lines of the old file to the matching new line', () => {
    const view = unified(original, modified);
    syncDiffComments([view], [comment('original', 2), comment('original', 8), comment('original', 12)]);
    expect(placed(view)).toEqual([
      [2, 'below'],
      [6, 'below'],
      [10, 'below'],
    ]);
  });

  it('keeps out-of-range lines at the end instead of throwing', () => {
    const view = unified(original, modified);
    expect(commentAnchor(view.state, 'unified', { side: 'modified', line: 999 }).pos).toBe(view.state.doc.length);
    expect(() => syncDiffComments([view], [comment('original', 999), comment('modified', 999)])).not.toThrow();
  });

  it('handles empty files on either side', () => {
    for (const view of [unified('', 'a\nb'), unified('a\nb', '')]) {
      expect(() => syncDiffComments([view], [comment('original', 1), comment('modified', 1)])).not.toThrow();
      expect(placed(view)).toHaveLength(2);
    }
  });

  it('drops the decorations when comments are removed', () => {
    const view = unified(original, modified);
    syncDiffComments([view], [comment('modified', 2)]);
    syncDiffComments([view], []);
    expect(placed(view)).toEqual([]);
  });
});

describe('collapsed regions', () => {
  // 两段折叠区域，中间第 50 行有改动
  const original = lines(100);
  const modified = lines(100, (i) => (i === 50 ? 'changed' : `line ${i}`));

  it('expands only the region that contains a comment', () => {
    const view = unified(original, modified, true);
    expect(collapsedRanges(view.state)).toHaveLength(2);
    syncDiffComments([view], [comment('modified', 80)]);
    const left = collapsedRanges(view.state);
    expect(left).toHaveLength(1);
    expect(view.state.doc.lineAt(left[0]!.from).number).toBe(1);
  });

  it('leaves everything collapsed when the comment is already visible', () => {
    const view = unified(original, modified, true);
    syncDiffComments([view], [comment('modified', 50), comment('original', 50)]);
    expect(collapsedRanges(view.state)).toHaveLength(2);
  });
});

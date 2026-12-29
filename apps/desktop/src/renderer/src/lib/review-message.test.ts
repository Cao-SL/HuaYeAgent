import { describe, expect, it } from 'vitest';
import type { ReviewFinding } from '@huaye/shared';
import { buildCommentsMessage, buildFixMessage, buildReviewPrompt, type ReviewComment } from './review-message';

const comment = (over: Partial<ReviewComment>): ReviewComment => ({
  id: Math.random().toString(),
  file: 'src/a.ts',
  side: 'modified',
  line: 1,
  lineText: 'const a = 1;',
  text: '改成 2',
  ...over,
});

const finding = (over: Partial<ReviewFinding>): ReviewFinding => ({
  id: 'f1',
  file: 'src/a.ts',
  line: 12,
  severity: 'high',
  title: '空值没有处理',
  detail: 'name 可能是 undefined。',
  ...over,
});

describe('buildCommentsMessage', () => {
  it('includes the file, line, source line and text of every comment', () => {
    expect(buildCommentsMessage([comment({ line: 12 })])).toBe(
      ['请根据下面的评论修改代码。', '## src/a.ts', 'src/a.ts:12\n```\nconst a = 1;\n```\n评论：改成 2'].join('\n\n'),
    );
  });

  it('groups by file in the order first commented, sorted by line within a file', () => {
    const text = buildCommentsMessage([comment({ file: 'b.ts', line: 9 }), comment({ file: 'a.ts', line: 3 }), comment({ file: 'b.ts', line: 2 })]);
    const order = [...text.matchAll(/^(?:## (\S+)|(\S+:\d+))$/gm)].map((m) => m[1] ?? m[2]);
    expect(order).toEqual(['b.ts', 'b.ts:2', 'b.ts:9', 'a.ts', 'a.ts:3']);
  });

  it('marks comments on deleted lines', () => {
    expect(buildCommentsMessage([comment({ side: 'original', line: 4 })])).toContain('src/a.ts:4（删除的行');
    expect(buildCommentsMessage([comment({})])).not.toContain('删除的行');
  });

  it('uses a longer fence when the line itself contains backticks', () => {
    expect(buildCommentsMessage([comment({ lineText: '```ts' })])).toContain('````\n```ts\n````');
  });
});

describe('buildFixMessage', () => {
  it('describes a single finding', () => {
    const text = buildFixMessage([finding({})]);
    for (const part of ['空值没有处理', 'src/a.ts:12', 'name 可能是 undefined。']) expect(text).toContain(part);
  });

  it('numbers several findings and omits a missing line', () => {
    const text = buildFixMessage([finding({}), finding({ id: 'f2', file: 'b.ts', line: undefined, title: '没有关闭文件' })]);
    expect(text).toContain('以下 2 个问题');
    expect(text).toContain('2. 没有关闭文件\n位置：b.ts\n');
  });
});

describe('buildReviewPrompt', () => {
  it('lists the files changed in the session', () => {
    const files = [{ path: '/p/a.ts', relPath: 'a.ts', added: 3, removed: 1, status: 'modified' as const }];
    const text = buildReviewPrompt({ kind: 'session', summary: { files, added: 3, removed: 1 } });
    expect(text).toContain('- a.ts（修改，+3 −1）');
    expect(text).toContain('report_review');
  });

  it('caps the file list', () => {
    const files = Array.from({ length: 60 }, (_, i) => ({ path: `/p/${i}.ts`, relPath: `${i}.ts`, added: 1, removed: 0, status: 'added' as const }));
    const text = buildReviewPrompt({ kind: 'session', summary: { files, added: 60, removed: 0 } });
    expect(text).toContain('另有 10 个文件');
    expect(text).not.toContain('- 55.ts');
  });

  it('points at the working tree when reviewing Git changes', () => {
    const text = buildReviewPrompt({ kind: 'git' });
    expect(text).toContain('git diff HEAD');
    expect(text).toContain('report_review');
  });
});

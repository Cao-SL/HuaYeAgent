import { describe, expect, it } from 'vitest';
import type { PrInfo } from './api';
import { actionsRunId, buildPrFixMessage, canCreatePr, checksSummary } from './pr';

const pr = { number: 12, title: '新布局', url: 'https://github.com/o/r/pull/12', branch: 'feat/x' };

describe('actionsRunId', () => {
  it.each([
    ['https://github.com/o/r/actions/runs/123/job/456', '123'],
    ['https://github.com/o/r/actions/runs/123', '123'],
    ['https://ghe.example.com/o/r/actions/runs/9?pr=1', '9'],
    ['https://ci.example.com/build/123', undefined],
    ['https://github.com/o/r/actions/runs/abc/', undefined],
    [undefined, undefined],
  ])('%s → %s', (url, id) => {
    expect(actionsRunId(url)).toBe(id);
  });
});

describe('checksSummary', () => {
  it('没有检查不等于通过；通过和跳过都算通过，其余都不算', () => {
    expect(checksSummary([])).toBe('none');
    expect(checksSummary([{ name: 'a', state: 'success' }, { name: 'b', state: 'skipped' }])).toBe('passed');
    for (const state of ['pending', 'failure', 'cancelled'] as const) {
      expect(checksSummary([{ name: 'a', state: 'success' }, { name: 'b', state }])).toBe('not-passed');
    }
  });
});

describe('canCreatePr', () => {
  it('没有 PR，或已有的 PR 已经合并、关闭时可以新建', () => {
    const withPr = (state: PrInfo['state']) => ({ availability: 'ok' as const, branch: 'feat/x', pr: { state } as PrInfo });
    expect(canCreatePr({ availability: 'ok', branch: 'feat/x' })).toBe(true);
    expect(canCreatePr(withPr('merged'))).toBe(true);
    expect(canCreatePr(withPr('closed'))).toBe(true);
    expect(canCreatePr(withPr('open'))).toBe(false);
    expect(canCreatePr({ availability: 'ok' })).toBe(false);
    expect(canCreatePr({ availability: 'not-logged-in', branch: 'feat/x' })).toBe(false);
  });
});

describe('buildPrFixMessage', () => {
  it('包含 PR、检查名称、链接和日志', () => {
    const text = buildPrFixMessage(pr, [{ name: 'CI / test', url: 'https://x/1', log: 'expected 1\n' }]);
    expect(text).toContain('PR #12「新布局」（分支 feat/x）有 1 项检查没有通过');
    expect(text).toContain('## CI / test\nhttps://x/1\n\n```\nexpected 1\n```');
  });

  it('日志里的反引号不会提前结束代码块', () => {
    const text = buildPrFixMessage(pr, [{ name: 'lint', log: 'a\n````\nb' }]);
    expect(text).toContain('`````\na\n````\nb\n`````');
  });

  it('没有日志时说明；超过 8 项只列名称', () => {
    expect(buildPrFixMessage(pr, [{ name: 'x', log: ' ' }])).toContain('没有取到这项检查的日志');
    const many = Array.from({ length: 10 }, (_, i) => ({ name: `job-${i}`, url: `https://x/${i}`, log: `log-${i}` }));
    const text = buildPrFixMessage(pr, many);
    expect(text).toContain('有 10 项检查');
    expect(text).toContain('log-7');
    expect(text).not.toContain('log-8');
    expect(text).toContain('- job-9：https://x/9');
  });
});

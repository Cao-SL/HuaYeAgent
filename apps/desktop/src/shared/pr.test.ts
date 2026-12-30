import { describe, expect, it } from 'vitest';
import type { PrInfo } from './api';
import { actionsRunId, autoMergeWouldNotWait, buildPrFixMessage, canCreatePr, checksNotRegisteredYet, checksSummary } from './pr';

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

describe('autoMergeWouldNotWait', () => {
  it('检查没通过而 GitHub 认为现在就能合并时为真', () => {
    const failing = [{ name: 'a', state: 'failure' as const }];
    for (const mergeState of ['CLEAN', 'HAS_HOOKS', 'UNSTABLE']) expect(autoMergeWouldNotWait({ mergeState, checks: failing })).toBe(true);
    expect(autoMergeWouldNotWait({ mergeState: 'BLOCKED', checks: failing })).toBe(false);
    expect(autoMergeWouldNotWait({ mergeState: 'UNKNOWN', checks: failing })).toBe(false);
    expect(autoMergeWouldNotWait({ checks: failing })).toBe(false);
  });

  it('检查已通过或没有检查时不用提醒', () => {
    expect(autoMergeWouldNotWait({ mergeState: 'CLEAN', checks: [{ name: 'a', state: 'success' }] })).toBe(false);
    expect(autoMergeWouldNotWait({ mergeState: 'CLEAN', checks: [] })).toBe(false);
  });
});

describe('checksNotRegisteredYet', () => {
  const at = Date.parse('2026-12-30T10:00:00Z');
  const fresh = { state: 'open' as const, checks: [], createdAt: '2026-12-30T09:59:30Z' };

  it('刚创建且还没有检查时为真，两分钟后不再算', () => {
    expect(checksNotRegisteredYet(fresh, at)).toBe(true);
    expect(checksNotRegisteredYet(fresh, at + 2 * 60_000)).toBe(false);
  });

  it('已有检查、不是打开状态、没有创建时间或时间在未来都不算', () => {
    expect(checksNotRegisteredYet({ ...fresh, checks: [{ name: 'a', state: 'pending' }] }, at)).toBe(false);
    expect(checksNotRegisteredYet({ ...fresh, state: 'merged' }, at)).toBe(false);
    expect(checksNotRegisteredYet({ state: 'open', checks: [] }, at)).toBe(false);
    expect(checksNotRegisteredYet({ ...fresh, createdAt: '2026-12-30T10:05:00Z' }, at)).toBe(false);
    expect(checksNotRegisteredYet({ ...fresh, createdAt: 'x' }, at)).toBe(false);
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
    expect(canCreatePr({ availability: 'ok', branch: 'main', onDefaultBranch: true })).toBe(false);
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

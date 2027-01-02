import { describe, expect, it } from 'vitest';
import type { CanonicalMessage, ResearchSource, ResearchSummary } from '@huaye/shared';
import { activeResearch, nextResearch } from './research';

const source = (status: ResearchSource['status']): ResearchSource => ({ url: `https://a.com/${status}`, status, cited: false });
const summary = (...statuses: Array<ResearchSource['status']>): ResearchSummary => ({ sources: statuses.map(source), checks: 0 });

describe('研究的进度', () => {
  const live = { runId: 'r', summary: summary('read') };

  it('每次事件都换成完整的一份', () => {
    const next = nextResearch(live, { type: 'research', runId: 'r', summary: summary('read', 'read') });
    expect(next?.summary.sources).toHaveLength(2);
  });

  it('运行结束和新的运行开始时清掉；别的运行结束不影响', () => {
    expect(nextResearch(live, { type: 'run_end', runId: 'r', reason: 'cancelled' })).toBeUndefined();
    expect(nextResearch(live, { type: 'run_end', runId: 'old', reason: 'done' })).toBe(live);
    expect(nextResearch(live, { type: 'run_start', runId: 'r2', conversationId: 'c' })).toBeUndefined();
  });

  it('流式输出时对象不变', () => {
    expect(nextResearch(live, { type: 'text_delta', runId: 'r', messageId: 'm', text: '字' })).toBe(live);
  });
});

describe('要不要显示进行中的来源', () => {
  const message = (meta?: CanonicalMessage['meta']): CanonicalMessage => ({ id: 'm', role: 'assistant', content: [], createdAt: 0, ...(meta ? { meta } : {}) });
  const live = { runId: 'r', summary: summary('read') };

  it('只在那次运行进行中显示，晚到的进度不显示', () => {
    expect(activeResearch(live, 'r', [message()])).toBe(live);
    expect(activeResearch(live, undefined, [])).toBeUndefined();
    expect(activeResearch(live, 'r2', [])).toBeUndefined();
  });

  it('还没读过网页时不显示', () => {
    expect(activeResearch({ runId: 'r', summary: summary('snippet') }, 'r', [])).toBeUndefined();
  });

  it('消息里已经存了来源，以它为准', () => {
    expect(activeResearch(live, 'r', [message({ sources: summary('read') })])).toBeUndefined();
  });
});

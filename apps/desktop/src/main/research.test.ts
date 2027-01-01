import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ResearchSummary } from '@huaye/shared';
import { createResearchRun } from './research';
import type { FetchResult } from './web-service';

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

const live = new AbortController().signal;
const page = (url: string, o: Partial<FetchResult> = {}): FetchResult => ({ status: 200, contentType: 'text/html', body: `<title>${url.slice(-1)} &amp; co</title>`, finalUrl: url, ...o });

function setup(respond: (url: string) => FetchResult = (u) => page(u)) {
  const events: ResearchSummary[] = [];
  const run = createResearchRun((s) => events.push(s));
  const web = run.track({ fetch: async (u) => respond(u), search: async () => [{ title: '摘要', url: 'https://a.test/s', snippet: '' }] });
  return { events, run, web };
}

describe('研究的一轮', () => {
  it('读到的记下标题并发事件，500 毫秒内合成一次；搜到的不发', async () => {
    const { events, web } = setup();
    await web.search!('q', live);
    expect(events).toEqual([]);
    for (const p of ['1', '2', '3']) await web.fetch(`https://a.test/${p}`, live);
    expect(events).toHaveLength(1);
    expect(events[0]).toEqual({ sources: [{ url: 'https://a.test/1', title: '1 & co', status: 'read', cited: false }], checks: 0 });
    vi.advanceTimersByTime(499);
    expect(events).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(events.map((e) => e.sources.length)).toEqual([1, 3]);
  });

  it('请求失败的不算；打开了但不是文本的只算见过', async () => {
    const { run, web } = setup((u) => page(u, u.endsWith('pdf') ? { contentType: 'application/pdf', unreadable: true } : { status: 404 }));
    await web.fetch('https://a.test/gone', live);
    await web.fetch('https://a.test/x.pdf', live);
    expect(run.finish('https://a.test/gone https://a.test/x.pdf').sources.map((s) => s.status)).toEqual(['unseen', 'snippet']);
  });

  it('结束时发最后一次；没发出去的和之后才到的都不再发', async () => {
    const { events, run, web } = setup();
    await web.fetch('https://a.test/1', live);
    await web.fetch('https://a.test/2', live);
    const last = run.finish('[二](https://a.test/2)');
    expect(events.at(-1)).toBe(last);
    expect(last.sources.map((s) => [s.url, s.cited])).toEqual([['https://a.test/2', true], ['https://a.test/1', false]]);
    await web.fetch('https://a.test/3', live);
    vi.advanceTimersByTime(5000);
    expect(events).toHaveLength(2);
  });

  it('没有搜索服务时不凭空多出搜索', () => {
    expect(createResearchRun(() => undefined).track({ fetch: async (u) => page(u) }).search).toBeUndefined();
  });
});

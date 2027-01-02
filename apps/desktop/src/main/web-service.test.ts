import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Store } from '@huaye/storage';

const fetch = vi.hoisted(() => vi.fn());
vi.mock('electron', () => ({ net: { fetch } }));
const { WebService } = await import('./web-service');

const live = new AbortController().signal;
let dir: string;
let store: Store;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'huaye-web-'));
  store = new Store(':memory:');
  fetch.mockReset();
  vi.stubEnv('HUAYE_MOCK', undefined);
  vi.stubEnv('HUAYE_MOCK_SEARCH', undefined);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  store.close();
  await rm(dir, { recursive: true, force: true });
});

/** 配好真实的搜索服务 */
const configure = () => {
  store.updateSettings({ searchProvider: 'tavily' });
  store.setSecret('search_api_key', 'k');
  fetch.mockImplementation(async () => new Response(JSON.stringify({ results: [{ title: '真', url: 'https://real.test', content: '' }] })));
};

describe('演示搜索', () => {
  it('都没设：按真实配置', async () => {
    const web = new WebService(store);
    expect(web.searchAvailable()).toBe(false);
    configure();
    expect(web.searchAvailable()).toBe(true);
    expect((await web.search('q', live)).map((r) => r.title)).toEqual(['真']);
  });

  it('演示模式：固定的两条，配置了真实的也不调用', async () => {
    configure();
    vi.stubEnv('HUAYE_MOCK', '1');
    const web = new WebService(store);
    expect(web.searchAvailable()).toBe(true);
    const r = await web.search('q', live);
    expect(r).toHaveLength(2);
    for (const x of r) expect(x.url).toMatch(/^https:\/\/example\.com\//);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('给了文件：不开演示模式也生效；读不到、格式不对时是空结果', async () => {
    configure();
    const file = join(dir, 'r.json');
    const results = [{ title: '甲', url: 'http://127.0.0.1:1/a', snippet: '摘要' }];
    await writeFile(file, JSON.stringify(results));
    vi.stubEnv('HUAYE_MOCK_SEARCH', file);
    const web = new WebService(store);
    expect(web.searchAvailable()).toBe(true);
    expect(await web.search('q', live)).toEqual(results);
    for (const bad of ['{', '[{"title":"缺链接"}]']) {
      await writeFile(file, bad);
      expect(await web.search('q', live)).toEqual([]);
    }
    vi.stubEnv('HUAYE_MOCK_SEARCH', join(dir, 'none.json'));
    expect(web.searchAvailable()).toBe(true);
    expect(await web.search('q', live)).toEqual([]);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('none：演示模式下也关掉，按真实配置', () => {
    vi.stubEnv('HUAYE_MOCK', '1');
    vi.stubEnv('HUAYE_MOCK_SEARCH', 'none');
    const web = new WebService(store);
    expect(web.searchAvailable()).toBe(false);
    configure();
    expect(web.searchAvailable()).toBe(true);
  });
});

it('不是文本的内容标出没有正文', async () => {
  fetch.mockResolvedValueOnce(new Response('%PDF', { headers: { 'content-type': 'application/pdf' } })).mockResolvedValueOnce(new Response('好', { headers: { 'content-type': 'text/plain' } }));
  const web = new WebService(store);
  expect((await web.fetch('https://a.test/x.pdf', live)).unreadable).toBe(true);
  expect(await web.fetch('https://a.test/x', live)).toMatchObject({ body: '好' });
});

describe('读取网页', () => {
  it('Electron 的响应不带地址时，最终地址退回用请求的地址', async () => {
    // 手工构造的 Response 和 net.fetch 返回的一样，url 是空串
    fetch.mockImplementation(async () => new Response('<title>页</title>', { headers: { 'content-type': 'text/html' } }));
    const r = await new WebService(store).fetch('https://a.test/page', live);
    expect(r.finalUrl).toBe('https://a.test/page');
  });

  it('响应带地址时用它（跳转后的地址）', async () => {
    fetch.mockImplementation(async () => {
      const res = new Response('ok', { headers: { 'content-type': 'text/plain' } });
      Object.defineProperty(res, 'url', { value: 'https://a.test/moved' });
      return res;
    });
    const r = await new WebService(store).fetch('https://a.test/page', live);
    expect(r.finalUrl).toBe('https://a.test/moved');
  });
});

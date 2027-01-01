import { readFile } from 'node:fs/promises';
import { net } from 'electron';
import { z } from 'zod';
import type { Store } from '@huaye/storage';

export interface FetchResult {
  status: number;
  contentType: string;
  body: string;
  finalUrl: string;
  /** 不是文本内容（PDF、图片等）：body 只是一句说明，没有正文 */
  unreadable?: boolean;
}

export interface SearchResult {
  title: string;
  url: string;
  snippet: string;
}

const MAX_BODY = 3 * 1024 * 1024;
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) HuaYeAgent/0.1 Safari/537.36';

const MockResultsSchema = z.array(z.object({ title: z.string(), url: z.string(), snippet: z.string() }));
const MOCK_RESULTS: SearchResult[] = [
  { title: '演示来源一', url: 'https://example.com/a', snippet: '演示搜索的固定结果，不访问网络。' },
  { title: '演示来源二', url: 'https://example.com/b', snippet: '演示搜索的固定结果，不访问网络。' },
];

/**
 * 演示搜索：端到端测试和实测不能访问真实的搜索服务。返回 null 表示没有开启，按真实配置来。
 * HUAYE_MOCK_SEARCH 是结果文件（JSON）的路径，不开演示模式也有效；设为 none 时关闭；没设时跟随演示模式，返回固定的两条
 */
function mockSearch(): (() => Promise<SearchResult[]>) | null {
  const file = process.env.HUAYE_MOCK_SEARCH;
  if (file === 'none') return null;
  if (file) {
    return async () => {
      try {
        return MockResultsSchema.parse(JSON.parse(await readFile(file, 'utf8')));
      } catch {
        return [];
      }
    };
  }
  return process.env.HUAYE_MOCK === '1' ? async () => MOCK_RESULTS : null;
}

/**
 * Electron 的 net.fetch 返回的 Response 不带地址（url 是空串），所以跳转后的最终地址拿不到，退回用请求的地址。
 * 不退回的话，工具结果里的「来源：」是空的，模型引用时只能凭印象写链接
 */
const finalUrl = (res: Response, requested: string): string => res.url || requested;

/** 用 Electron net 发请求，自动走系统代理 */
export class WebService {
  constructor(private readonly store: Store) {}

  async fetch(url: string, signal: AbortSignal): Promise<FetchResult> {
    const res = await net.fetch(url, { signal, headers: { 'user-agent': UA, accept: 'text/html,application/xhtml+xml,text/plain,application/json;q=0.9,*/*;q=0.5' } });
    const contentType = res.headers.get('content-type') ?? '';
    if (!/text|json|xml|javascript/.test(contentType) && contentType) {
      return { status: res.status, contentType, body: `（非文本内容：${contentType}）`, finalUrl: finalUrl(res, url), unreadable: true };
    }
    const buf = new Uint8Array(await res.arrayBuffer());
    const charset = /charset=([\w-]+)/i.exec(contentType)?.[1] ?? 'utf-8';
    let body: string;
    try {
      body = new TextDecoder(charset).decode(buf.subarray(0, MAX_BODY));
    } catch {
      body = new TextDecoder().decode(buf.subarray(0, MAX_BODY));
    }
    return { status: res.status, contentType, body, finalUrl: finalUrl(res, url) };
  }

  searchAvailable(): boolean {
    if (mockSearch()) return true;
    const s = this.store.getSettings();
    return !!s.searchProvider && s.searchProvider !== 'none' && !!this.store.getSecret('search_api_key');
  }

  async search(query: string, signal: AbortSignal): Promise<SearchResult[]> {
    const mock = mockSearch();
    if (mock) return mock();
    const s = this.store.getSettings();
    const key = this.store.getSecret('search_api_key');
    if (!key) throw new Error('未配置搜索 API Key');
    switch (s.searchProvider) {
      case 'tavily': {
        const res = await net.fetch('https://api.tavily.com/search', {
          method: 'POST',
          signal,
          headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
          body: JSON.stringify({ query, max_results: 8 }),
        });
        if (!res.ok) throw new Error(`Tavily 搜索失败：HTTP ${res.status}`);
        const j = (await res.json()) as { results?: Array<{ title?: string; url?: string; content?: string }> };
        return (j.results ?? []).map((r) => ({ title: r.title ?? '', url: r.url ?? '', snippet: (r.content ?? '').slice(0, 400) }));
      }
      case 'brave': {
        const res = await net.fetch(`https://api.search.brave.com/res/v1/web/search?count=8&q=${encodeURIComponent(query)}`, {
          signal,
          headers: { accept: 'application/json', 'x-subscription-token': key },
        });
        if (!res.ok) throw new Error(`Brave 搜索失败：HTTP ${res.status}`);
        const j = (await res.json()) as { web?: { results?: Array<{ title?: string; url?: string; description?: string }> } };
        return (j.web?.results ?? []).map((r) => ({ title: r.title ?? '', url: r.url ?? '', snippet: (r.description ?? '').replace(/<[^>]+>/g, '') }));
      }
      case 'bing': {
        const res = await net.fetch(`https://api.bing.microsoft.com/v7.0/search?count=8&q=${encodeURIComponent(query)}`, {
          signal,
          headers: { 'ocp-apim-subscription-key': key },
        });
        if (!res.ok) throw new Error(`Bing 搜索失败：HTTP ${res.status}`);
        const j = (await res.json()) as { webPages?: { value?: Array<{ name?: string; url?: string; snippet?: string }> } };
        return (j.webPages?.value ?? []).map((r) => ({ title: r.name ?? '', url: r.url ?? '', snippet: r.snippet ?? '' }));
      }
      default:
        throw new Error('未配置搜索服务');
    }
  }
}

import { net } from 'electron';
import type { Store } from '@huaye/storage';

export interface FetchResult {
  status: number;
  contentType: string;
  body: string;
  finalUrl: string;
}

export interface SearchResult {
  title: string;
  url: string;
  snippet: string;
}

const MAX_BODY = 3 * 1024 * 1024;
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) HuaYeAgent/0.1 Safari/537.36';

/** 用 Electron net 发请求，自动走系统代理 */
export class WebService {
  constructor(private readonly store: Store) {}

  async fetch(url: string, signal: AbortSignal): Promise<FetchResult> {
    const res = await net.fetch(url, { signal, headers: { 'user-agent': UA, accept: 'text/html,application/xhtml+xml,text/plain,application/json;q=0.9,*/*;q=0.5' } });
    const contentType = res.headers.get('content-type') ?? '';
    if (!/text|json|xml|javascript/.test(contentType) && contentType) {
      return { status: res.status, contentType, body: `（非文本内容：${contentType}）`, finalUrl: res.url };
    }
    const buf = new Uint8Array(await res.arrayBuffer());
    const charset = /charset=([\w-]+)/i.exec(contentType)?.[1] ?? 'utf-8';
    let body: string;
    try {
      body = new TextDecoder(charset).decode(buf.subarray(0, MAX_BODY));
    } catch {
      body = new TextDecoder().decode(buf.subarray(0, MAX_BODY));
    }
    return { status: res.status, contentType, body, finalUrl: res.url };
  }

  searchAvailable(): boolean {
    const s = this.store.getSettings();
    return !!s.searchProvider && s.searchProvider !== 'none' && !!this.store.getSecret('search_api_key');
  }

  async search(query: string, signal: AbortSignal): Promise<SearchResult[]> {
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

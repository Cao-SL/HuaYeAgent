/**
 * 测试专用：用假 fetch 回放录制风格的 HTTP 响应，让适配器走完整的 SDK 链路而不访问网络。
 * 不从 index.ts 导出。
 */
import type { CanonicalMessage, ContentBlock, ProviderConfig, StreamEvent } from '@huaye/shared';

export interface RecordedRequest {
  url: string;
  method: string;
  headers: Headers;
  body: unknown;
}

export type ResponseFactory = (req: RecordedRequest) => Response | Promise<Response>;

/** 依次返回给定响应；用完后重复最后一个。每次调用都新建 Response（body 只能读一次）。 */
export function fakeFetch(...factories: ResponseFactory[]): { fetch: typeof fetch; requests: RecordedRequest[] } {
  const requests: RecordedRequest[] = [];
  const impl = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    let body: unknown = init?.body;
    if (typeof body === 'string') {
      try {
        body = JSON.parse(body);
      } catch {
        // 非 JSON 原样保留
      }
    }
    const req: RecordedRequest = { url, method: init?.method ?? 'GET', headers: new Headers(init?.headers), body };
    requests.push(req);
    if (init?.signal?.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
    const factory = factories[Math.min(requests.length - 1, factories.length - 1)];
    if (!factory) throw new Error('fakeFetch: 没有配置响应');
    return factory(req);
  };
  return { fetch: impl as typeof fetch, requests };
}

export interface SseEvent {
  event?: string;
  data: unknown;
}

function encodeSse(events: Array<SseEvent | string>): string {
  return events
    .map((e) => {
      if (typeof e === 'string') return `data: ${e}\n\n`;
      const data = typeof e.data === 'string' ? e.data : JSON.stringify(e.data);
      return `${e.event ? `event: ${e.event}\n` : ''}data: ${data}\n\n`;
    })
    .join('');
}

export function sse(events: Array<SseEvent | string>, init: ResponseInit = {}): ResponseFactory {
  return () => new Response(encodeSse(events), { status: 200, ...init, headers: { 'content-type': 'text/event-stream', ...(init.headers ?? {}) } });
}

/** 发出前几个事件后让连接中断，模拟流到一半断网。 */
export function brokenSse(events: Array<SseEvent | string>, error: Error): ResponseFactory {
  return () => {
    const enc = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(enc.encode(encodeSse(events)));
        setTimeout(() => controller.error(error), 5);
      },
    });
    return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
  };
}

export function json(body: unknown, status = 200, headers: Record<string, string> = {}): ResponseFactory {
  return () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
}

export async function collect(iter: AsyncIterable<StreamEvent>): Promise<StreamEvent[]> {
  const out: StreamEvent[] = [];
  for await (const ev of iter) out.push(ev);
  return out;
}

export function textOf(events: StreamEvent[], type: 'text_delta' | 'thinking_delta' = 'text_delta'): string {
  return events.map((e) => (e.type === type ? e.text : '')).join('');
}

/** 把工具调用事件聚合为 { id, name, args }，用于断言参数分片拼接结果。 */
export function toolCalls(events: StreamEvent[]): Array<{ id: string; name: string; args: string; ended: boolean; signature?: string }> {
  const calls = new Map<string, { id: string; name: string; args: string; ended: boolean; signature?: string }>();
  for (const e of events) {
    if (e.type === 'tool_call_start') calls.set(e.id, { id: e.id, name: e.name, args: '', ended: false, ...(e.signature ? { signature: e.signature } : {}) });
    else if (e.type === 'tool_call_delta') {
      const c = calls.get(e.id);
      if (!c) throw new Error(`delta before start: ${e.id}`);
      c.args += e.argsJson;
    } else if (e.type === 'tool_call_end') {
      const c = calls.get(e.id);
      if (!c) throw new Error(`end before start: ${e.id}`);
      c.ended = true;
    }
  }
  return [...calls.values()];
}

export const FAST_RETRY = { baseDelayMs: 1, maxDelayMs: 5, random: () => 0 };

let seq = 0;
export function msg(
  role: CanonicalMessage['role'],
  content: ContentBlock[] | string,
  meta?: CanonicalMessage['meta'],
): CanonicalMessage {
  seq++;
  return {
    id: `m${seq}`,
    role,
    content: typeof content === 'string' ? [{ type: 'text', text: content }] : content,
    createdAt: seq,
    ...(meta ? { meta } : {}),
  };
}

export function config(protocol: ProviderConfig['protocol'], extra: Partial<ProviderConfig> = {}): ProviderConfig {
  return { id: `${protocol}-test`, name: protocol, protocol, apiKey: 'test-key', enabled: true, ...extra };
}

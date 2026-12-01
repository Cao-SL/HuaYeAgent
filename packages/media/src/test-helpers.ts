/**
 * 测试专用：可编程的假 fetch，记录每次请求并按 handler 返回响应，保证测试不访问网络。
 * 不从 index.ts 导出。
 */
export interface RecordedRequest {
  url: string;
  method: string;
  headers: Headers;
  /** JSON 请求体会被解析；FormData 原样保留；无请求体为 undefined */
  body: unknown;
  signal?: AbortSignal;
}

export type FetchHandler = (req: RecordedRequest, index: number) => Response | Promise<Response>;

export function fakeFetch(handler: FetchHandler): { fetch: typeof fetch; calls: RecordedRequest[] } {
  const calls: RecordedRequest[] = [];
  const impl = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
    const signal = init?.signal ?? undefined;
    let body: unknown = init?.body ?? undefined;
    if (typeof body === 'string') {
      try {
        body = JSON.parse(body) as unknown;
      } catch {
        // 保留原始字符串
      }
    }
    const req: RecordedRequest = { url, method, headers, body, signal };
    calls.push(req);
    if (signal?.aborted) throw abortError();
    const index = calls.length - 1;
    return await new Promise<Response>((resolve, reject) => {
      const onAbort = () => reject(abortError());
      signal?.addEventListener('abort', onAbort, { once: true });
      Promise.resolve(handler(req, index)).then(
        (r) => {
          signal?.removeEventListener('abort', onAbort);
          resolve(r);
        },
        (e: unknown) => {
          signal?.removeEventListener('abort', onAbort);
          reject(e instanceof Error ? e : new Error(String(e)));
        },
      );
    });
  };
  // OpenAI SDK 通过 fetch.Response 探测 FormData 支持；不提供时它会请求 `data:,`，污染调用记录
  return { fetch: Object.assign(impl, { Response }) as typeof fetch, calls };
}

function abortError(): Error {
  const e = new Error('This operation was aborted');
  e.name = 'AbortError';
  return e;
}

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

export function bytesResponse(bytes: Uint8Array, contentType: string, status = 200): Response {
  return new Response(new Uint8Array(bytes), { status, headers: { 'content-type': contentType } });
}

/** 永不返回、直到被中止的处理器，用于测试进行中的取消。 */
export function hang(): Promise<Response> {
  return new Promise<Response>(() => undefined);
}

/** 1x1 透明 PNG */
export const PNG_1X1_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

/** 最小的 MP4 头（ftyp box），足够让 MIME 嗅探识别 */
export const FAKE_MP4 = new Uint8Array([
  0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0x00, 0x00, 0x02, 0x00, 0x69, 0x73, 0x6f,
  0x6d, 0x6d, 0x70, 0x34, 0x31,
]);

export const noSleep = (): Promise<void> => Promise.resolve();

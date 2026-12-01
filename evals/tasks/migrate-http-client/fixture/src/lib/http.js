/**
 * HTTP client. All outgoing requests go through the transport, which tests replace with `setTransport`.
 *
 *   const { status, data, headers } = await request({ url, method, query, body, headers, responseType });
 *
 * - `query`: object, serialized with URLSearchParams and appended to `url`
 * - `body`: any JSON-serializable value; sets content-type: application/json
 * - `responseType`: 'json' (default) or 'text'
 * - status >= 400 throws HttpError with `.status` and `.data` (parsed body)
 */
export class HttpError extends Error {
  constructor(status, data, url) {
    super(`HTTP ${status} for ${url}`);
    this.name = 'HttpError';
    this.status = status;
    this.data = data;
    this.url = url;
  }
}

async function fetchTransport({ url, method, headers, body }) {
  const res = await fetch(url, { method, headers, body });
  return { status: res.status, headers: Object.fromEntries(res.headers), text: await res.text() };
}

let transport = fetchTransport;

/** Replace the transport (tests). Returns the previous one. */
export function setTransport(fn) {
  const prev = transport;
  transport = fn;
  return prev;
}

export async function request({ url, method = 'GET', query, body, headers = {}, responseType = 'json' }) {
  const qs = query ? new URLSearchParams(query).toString() : '';
  const fullUrl = qs ? `${url}${url.includes('?') ? '&' : '?'}${qs}` : url;
  const res = await transport({
    url: fullUrl,
    method,
    headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let data;
  if (responseType === 'text') data = res.text;
  else data = res.text ? JSON.parse(res.text) : null;
  if (res.status >= 400) throw new HttpError(res.status, data, fullUrl);
  return { status: res.status, headers: res.headers ?? {}, data };
}

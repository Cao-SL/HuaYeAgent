/** 内置浏览器里不依赖 Electron 的部分：网址处理、在页面里执行的固定脚本、控制台缓冲 */

export type BrowserLanguage = 'zh-CN' | 'en-US';

const BARE_LOCAL = /^(localhost|[\w-]+(\.[\w-]+)*\.localhost|127\.0\.0\.1|\[::1\])(:\d+)?([/?#]|$)/i;
/** 「主机:端口」会被 URL 解析成协议，只有后面跟的不是端口号时才当成协议 */
const HAS_SCHEME = /^[a-z][a-z0-9+.-]*:(?!\d+([/?#]|$))/i;

/** 地址栏输入 → 可以打开的网址；不是 http/https 或根本不是网址时返回 null */
export function normalizeUrl(input: string): string | null {
  const s = input.trim();
  if (!s || /\s/.test(s)) return null;
  const withScheme = HAS_SCHEME.test(s) ? s : `${BARE_LOCAL.test(s) ? 'http' : 'https'}://${s}`;
  try {
    const u = new URL(withScheme);
    return isHttp(u.href) && u.hostname ? u.href : null;
  } catch {
    return null;
  }
}

export function isHttp(url: string): boolean {
  return /^https?:\/\//i.test(url);
}

export function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname || null;
  } catch {
    return null;
  }
}

/** 本机地址不用批准。只认这几种写法：0.0.0.0、局域网地址都可能不是自己启动的服务 */
export function isLocalHost(host: string): boolean {
  const h = host.toLowerCase();
  return h === 'localhost' || h.endsWith('.localhost') || h === '127.0.0.1' || h === '[::1]' || h === '::1';
}

const LOAD_ERRORS: Record<string, [zh: string, en: string]> = {
  ERR_CONNECTION_REFUSED: ['连接被拒绝，服务可能没有启动', 'The connection was refused. The server may not be running'],
  ERR_NAME_NOT_RESOLVED: ['找不到这个网址的服务器', 'The server could not be found'],
  ERR_INTERNET_DISCONNECTED: ['没有网络连接', 'There is no internet connection'],
  ERR_CONNECTION_TIMED_OUT: ['连接超时', 'The connection timed out'],
  ERR_TIMED_OUT: ['连接超时', 'The connection timed out'],
  ERR_CONNECTION_RESET: ['连接被中断', 'The connection was reset'],
  ERR_CONNECTION_CLOSED: ['连接被关闭', 'The connection was closed'],
  ERR_EMPTY_RESPONSE: ['服务器没有返回内容', 'The server sent no data'],
  ERR_TOO_MANY_REDIRECTS: ['重定向次数过多', 'There were too many redirects'],
  ERR_ADDRESS_UNREACHABLE: ['无法访问这个地址', 'The address is unreachable'],
};

export function describeLoadError(code: string, lang: BrowserLanguage): string {
  const zh = lang === 'zh-CN';
  const known = LOAD_ERRORS[code];
  if (known) return `${known[zh ? 0 : 1]} (${code})`;
  if (code.startsWith('ERR_CERT_')) return `${zh ? '网站的安全证书无效' : 'The site’s security certificate is not valid'} (${code})`;
  return zh ? `无法打开页面 (${code || '未知错误'})` : `The page could not be opened (${code || 'unknown error'})`;
}

// ───────────── 控制台 ─────────────

export type ConsoleLevel = 'debug' | 'info' | 'warning' | 'error';

export interface ConsoleEntry {
  level: ConsoleLevel;
  message: string;
  /** 「文件:行号」 */
  source?: string;
}

const CONSOLE_LIMIT = 200;
const CONSOLE_TEXT_LIMIT = 2000;

export class ConsoleBuffer {
  private entries: ConsoleEntry[] = [];

  push(e: ConsoleEntry): void {
    const message = e.message.length > CONSOLE_TEXT_LIMIT ? `${e.message.slice(0, CONSOLE_TEXT_LIMIT)}…` : e.message;
    this.entries.push({ ...e, message });
    if (this.entries.length > CONSOLE_LIMIT) this.entries.shift();
  }

  clear(): void {
    this.entries = [];
  }

  list(): ConsoleEntry[] {
    return [...this.entries];
  }
}

// ───────────── 页面脚本 ─────────────
// 脚本是固定的，调用方只能给参数；参数一律经 JSON.stringify 写进去，不能变成代码。

export interface ClickTarget {
  selector?: string;
  text?: string;
}

export type ActionResult =
  | { ok: true; label: string }
  /** candidates：没找到时，页面上可以点的东西的文字，方便换一个再试 */
  | { ok: false; error: 'bad-selector' | 'not-found' | 'disabled' | 'not-editable' | 'no-option'; candidates?: string[] };

const HELPERS = `
  const norm = (s) => String(s || '').replace(/\\s+/g, ' ').trim();
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden';
  };
  // 输入框里的内容不当名字用：可能是密码
  const nameOf = (el) => norm(el.getAttribute('aria-label') || el.innerText || (/^(submit|button|reset)$/.test(el.type) && el.value) || el.title || el.placeholder);
  const label = (el) => (el.tagName.toLowerCase() + ' ' + nameOf(el)).trim().slice(0, 80);
  const query = (sel) => { try { return [...document.querySelectorAll(sel)]; } catch { return null; } };
`;

/** 生成「把参数交给固定函数」的表达式。U+2028/2029 在旧引擎里是换行，一并转义 */
function call(body: string, args: unknown): string {
  const json = JSON.stringify(args).replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
  return `((args) => {${HELPERS}${body}})(${json})`;
}

export function clickScript(target: ClickTarget): string {
  return call(
    `
  const CLICKABLE = 'a,button,summary,label,select,input,[role=button],[role=link],[role=tab],[role=menuitem],[role=option],[role=checkbox],[role=radio],[role=switch],[onclick]';
  let list = query(args.selector || CLICKABLE);
  if (!list) return { ok: false, error: 'bad-selector' };
  if (args.text) {
    const want = norm(args.text).toLowerCase();
    const pick = (els) => {
      const named = els.filter(visible).map((el) => [el, nameOf(el).toLowerCase()]);
      const hit = named.filter(([, n]) => n === want);
      const hits = hit.length ? hit : named.filter(([, n]) => n.includes(want));
      // 名字最短的最贴近要找的那个；外层容器的文字总是更长
      return hits.sort((a, b) => a[1].length - b[1].length).map(([el]) => el);
    };
    const clickable = list;
    list = pick(clickable);
    // 有些页面把点击事件挂在普通元素上
    if (!list.length && !args.selector) {
      list = pick([...document.querySelectorAll('body *')].filter((el) => [...el.childNodes].some((n) => n.nodeType === 3 && norm(n.data))));
    }
    if (!list.length) {
      return { ok: false, error: 'not-found', candidates: [...new Set(clickable.filter(visible).map((el) => nameOf(el).slice(0, 60)).filter(Boolean))].slice(0, 20) };
    }
  }
  const el = list.find(visible) || list[0];
  if (!el) return { ok: false, error: 'not-found' };
  if (el.disabled || el.getAttribute('aria-disabled') === 'true') return { ok: false, error: 'disabled' };
  const name = label(el);
  el.scrollIntoView({ block: 'center', inline: 'nearest' });
  const r = el.getBoundingClientRect();
  const init = { bubbles: true, cancelable: true, composed: true, button: 0, clientX: r.x + r.width / 2, clientY: r.y + r.height / 2 };
  // 不少组件库在 pointerdown 时就响应，只调用 click() 打不开它们的菜单
  el.dispatchEvent(new PointerEvent('pointerdown', { ...init, buttons: 1, pointerId: 1, isPrimary: true, pointerType: 'mouse' }));
  el.dispatchEvent(new MouseEvent('mousedown', { ...init, buttons: 1 }));
  if (el.focus) el.focus({ preventScroll: true });
  el.dispatchEvent(new PointerEvent('pointerup', { ...init, pointerId: 1, isPrimary: true, pointerType: 'mouse' }));
  el.dispatchEvent(new MouseEvent('mouseup', init));
  if (el.click) el.click(); else el.dispatchEvent(new MouseEvent('click', init));
  return { ok: true, label: name };
`,
    target,
  );
}

export function typeScript(selector: string, text: string, submit = false): string {
  return call(
    `
  const list = query(args.selector);
  if (!list) return { ok: false, error: 'bad-selector' };
  const el = list.find(visible) || list[0];
  if (!el) return { ok: false, error: 'not-found' };
  if (el.disabled || el.readOnly) return { ok: false, error: 'disabled' };
  const fire = (type) => el.dispatchEvent(new Event(type, { bubbles: true }));
  el.scrollIntoView({ block: 'center', inline: 'nearest' });
  el.focus({ preventScroll: true });
  if (el instanceof HTMLSelectElement) {
    const opt = [...el.options].find((o) => o.value === args.text || norm(o.text) === norm(args.text));
    if (!opt) return { ok: false, error: 'no-option', candidates: [...el.options].map((o) => norm(o.text).slice(0, 60)).slice(0, 20) };
    el.value = opt.value;
    fire('input');
    fire('change');
  } else if (/^(checkbox|radio|file|submit|button|reset|image)$/.test(el.type)) {
    return { ok: false, error: 'not-editable' };
  } else if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
    // React 受控输入会忽略直接给 value 赋的值，要走原型上的 setter
    const proto = el instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
    try { Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, args.text); } catch { return { ok: false, error: 'not-editable' }; }
    fire('input');
    fire('change');
  } else if (el.isContentEditable) {
    getSelection().selectAllChildren(el);
    document.execCommand('insertText', false, args.text);
  } else {
    return { ok: false, error: 'not-editable' };
  }
  const name = el.tagName.toLowerCase() + (el.name ? '[name=' + String(el.name).slice(0, 60) + ']' : '');
  if (args.submit) {
    const key = { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true };
    const go = el.dispatchEvent(new KeyboardEvent('keydown', key));
    el.dispatchEvent(new KeyboardEvent('keyup', key));
    // 脚本派发的回车不会触发浏览器自带的提交
    if (go && el.form && !(el instanceof HTMLTextAreaElement)) el.form.requestSubmit();
  }
  return { ok: true, label: name };
`,
    { selector, text, submit },
  );
}

export function pageTextScript(maxChars: number): string {
  return call(
    `
  const text = document.body ? document.body.innerText : '';
  return { text: text.slice(0, args.max), total: text.length };
`,
    { max: maxChars },
  );
}

/** 等页面真正画出两帧；页面不出帧时由调用方的超时兜底 */
export const NEXT_PAINT_SCRIPT = 'new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))';

/**
 * PDF 的文字提取和生成（M7-11），由主进程提供给工具（ToolServices.documents）。
 * 提取用 pdf.js，生成用 Chromium 自带的打印，都不需要新的依赖。
 */
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { BrowserWindow, session, type Session } from 'electron';
import { DocumentError, type ToolServices } from '@huaye/tools';

type DocumentService = NonNullable<ToolServices['documents']>;
type PdfJs = typeof import('pdfjs-dist/legacy/build/pdf.mjs');

export interface DocumentServiceOptions {
  /** 放 pdf.js 字符映射表（.bcmap）的目录。默认是构建时拷到主进程产物旁边的那一份，见 electron.vite.config.ts */
  cMapDir?: string;
}

export function createDocumentService({ cMapDir = join(__dirname, 'pdf-cmaps') }: DocumentServiceOptions = {}): DocumentService {
  return {
    pdfText: (bytes, range, signal) => pdfText(bytes, range, signal, cMapDir),
    htmlToPdf: enqueuePrint,
  };
}

/** 取消时立刻返回，不等 work：pdf.js 和打印都不保证被销毁后一定会结束自己的 promise */
function abortable<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(signal.reason as Error);
    if (signal.aborted) onAbort();
    signal.addEventListener('abort', onAbort, { once: true });
    void work.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));

// ---------- 提取文字 ----------

let pdfjs: Promise<PdfJs> | undefined;

/** 第一次用到才加载：打包后合计约 2.5 MB，不该拖慢应用启动 */
function loadPdfJs(): Promise<PdfJs> {
  pdfjs ??= (async () => {
    // pdf.js 在模块顶层就 new DOMMatrix()，没有它导入会直接失败。它自己会去找 @napi-rs/canvas 来补，
    // 但安装包里没有这个库（开发时恰好有，所以问题只会在打包后出现）。提取文字不画图，空的类就够
    for (const name of ['DOMMatrix', 'ImageData', 'Path2D']) {
      if (!Reflect.has(globalThis, name)) Reflect.set(globalThis, name, class {});
    }
    // worker 也静态写明路径：pdf.js 默认在运行时拼路径去 import，打包后找不到；
    // 先导入它，它会挂到 globalThis.pdfjsWorker，pdf.js 看到后直接在当前线程里用
    const [lib] = await Promise.all([import('pdfjs-dist/legacy/build/pdf.min.mjs'), import('pdfjs-dist/legacy/build/pdf.worker.min.mjs')]);
    return lib;
  })();
  // 加载失败不缓存，下次还能再试
  pdfjs.catch(() => (pdfjs = undefined));
  return pdfjs;
}

async function pdfText(bytes: Uint8Array, range: { from: number; to: number }, signal: AbortSignal, cMapDir: string): Promise<{ pages: string[]; pageCount: number }> {
  signal.throwIfAborted();
  const lib = await abortable(loadPdfJs(), signal);
  const task = lib.getDocument({
    // 一定要拷贝：pdf.js 会转移传入的缓冲区，不拷贝的话调用方手里的数组会变空；它也不接受 Node 的 Buffer
    data: new Uint8Array(bytes),
    // pdf.js 要求以斜杠结尾。在 Node 里它用 fs 读这个路径，Electron 的 fs 能读 asar 里的文件
    cMapUrl: `${cMapDir}/`,
    verbosity: lib.VerbosityLevel.ERRORS,
  });
  try {
    const doc = await abortable(task.promise, signal);
    const pages: string[] = [];
    const last = Math.min(range.to, doc.numPages);
    for (let n = Math.max(1, range.from); n <= last; n++) {
      const page = await abortable(doc.getPage(n), signal);
      const content = await abortable(page.getTextContent(), signal);
      pages.push(joinTextItems(content.items));
      page.cleanup();
    }
    return { pages, pageCount: doc.numPages };
  } catch (e) {
    if (signal.aborted) throw signal.reason;
    throw toDocumentError(e);
  } finally {
    // 不等它：销毁只是释放内存，出错也不该盖过真正的结果
    void task.destroy().catch(() => undefined);
  }
}

export function toDocumentError(e: unknown): DocumentError {
  const name = e instanceof Error ? e.name : '';
  if (name === 'PasswordException') return new DocumentError('这个 PDF 加了密码，无法读取');
  if (name === 'InvalidPDFException') return new DocumentError('不是有效的 PDF 文件');
  return new DocumentError(`读取 PDF 失败：${messageOf(e)}`);
}

/** getTextContent 的条目里用得到的字段 */
interface TextItem {
  str: string;
  /** [a, b, c, d, x, y]：(a, b) 是文字前进的方向，(x, y) 是起点 */
  transform: number[];
  width: number;
  height: number;
  hasEOL: boolean;
}

// 韩文单词之间要空格，不算在内
const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\u3000-\u303F\uFF00-\uFFEF]/u;

/**
 * 把一页的条目拼成文字。换行听 pdf.js 的（hasEOL，它已经按坐标判断过）；空格要自己再判断一次：
 * 它在中文字之间稍有空隙也会给空格，而从右往左跳着画的同一行（先画右栏再画左栏）又不给。
 */
export function joinTextItems(items: ReadonlyArray<object>): string {
  const lines: string[] = [];
  let line = '';
  let prev: TextItem | undefined;
  let spaced = false;
  const endLine = (): void => {
    if (line.trim()) lines.push(line.trimEnd());
    line = '';
    prev = undefined;
    spaced = false;
  };
  for (const raw of items) {
    // 另一种条目是标记内容的起止，没有文字
    if (!('str' in raw)) continue;
    const item = raw as TextItem;
    if (item.str.trim()) {
      if (prev && needsSpace(prev, item, spaced)) line += ' ';
      line += item.str;
      prev = item;
      spaced = false;
    } else if (item.str) {
      spaced = true;
    }
    if (item.hasEOL) endLine();
  }
  endLine();
  return lines.join('\n');
}

function needsSpace(prev: TextItem, next: TextItem, spaced: boolean): boolean {
  if (/\s$/.test(prev.str) || /^\s/.test(next.str)) return false;
  const gap = gapBetween(prev, next);
  const em = Math.max(prev.height, next.height);
  // 中文字之间的小空隙是排版调整；空出一个字以上的多半是分栏或表格的列，要隔开
  if (CJK.test([...prev.str].at(-1) ?? '') && CJK.test([...next.str][0] ?? '')) return em > 0 && gap >= em;
  return spaced || (em > 0 && gap > em * 0.15);
}

/** 两段文字沿书写方向隔了多远；谁先画都一样。重叠时是负数 */
function gapBetween(prev: TextItem, next: TextItem): number {
  const [a = 1, b = 0, , , px = 0, py = 0] = prev.transform;
  const [, , , , nx = 0, ny = 0] = next.transform;
  const offset = ((nx - px) * a + (ny - py) * b) / (Math.hypot(a, b) || 1);
  return Math.max(offset - prev.width, -offset - next.width);
}

// ---------- 生成 ----------

const PRINT_SCHEME = 'huaye-print';
const PRINT_TIMEOUT_MS = 60_000;
// 文档来自模型写的内容，当成不可信的：只许用内联样式和内联图片，别的一律不加载（包括框架和本机文件）
const PRINT_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:";

/** 等着打印的文档，键是它的地址 */
const documents = new Map<string, string>();
let printSession: Promise<Session> | undefined;

/** 打印用的窗口能请求什么：只有我们自己给的文档和内联数据 */
export function isAllowedPrintRequest(url: string): boolean {
  return url.startsWith(`${PRINT_SCHEME}:`) || url.startsWith('data:');
}

/**
 * 文档经自定义协议交给页面：data: 地址有长度上限；写临时文件会把用户的内容落到磁盘上，
 * 而且 file:// 的页面能引用本机的其他文件。
 */
function preparePrintSession(): Promise<Session> {
  printSession ??= (async () => {
    // 名字不带 persist:，只在内存里，和应用、内置浏览器的登录状态都不相通
    const ses = session.fromPartition(PRINT_SCHEME);
    ses.protocol.handle(PRINT_SCHEME, (req) => {
      const html = documents.get(req.url);
      if (html === undefined) return new Response(null, { status: 404 });
      return new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': PRINT_CSP } });
    });
    ses.webRequest.onBeforeRequest((details, done) => done({ cancel: !isAllowedPrintRequest(details.url) }));
    ses.setPermissionRequestHandler((_wc, _permission, done) => done(false));
    ses.setPermissionCheckHandler(() => false);
    ses.on('will-download', (e) => e.preventDefault());
    // <link rel="preconnect"> 这类预连接不算请求，上面拦不到；代理指向一个没人监听的端口，连不出去
    await ses.setProxy({ mode: 'fixed_servers', proxyRules: 'http://127.0.0.1:1', proxyBypassRules: '<-loopback>' });
    return ses;
  })();
  return printSession;
}

let printQueue: Promise<unknown> = Promise.resolve();

/** 一次只打印一份：每个窗口是一个渲染进程，内存小的机器同时开几个会很吃力 */
function enqueuePrint(html: string, signal: AbortSignal): Promise<Uint8Array> {
  const job = printQueue.then(() => print(html, signal));
  printQueue = job.catch(() => undefined);
  // 还在排队时取消也马上返回；轮到它时 print 自己会发现已经取消
  return abortable(job, signal);
}

async function print(html: string, signal: AbortSignal): Promise<Uint8Array> {
  signal.throwIfAborted();
  const ses = await preparePrintSession();
  signal.throwIfAborted();
  const halt = new AbortController();
  const timer = setTimeout(() => halt.abort(new DocumentError('生成 PDF 超时')), PRINT_TIMEOUT_MS);
  const url = `${PRINT_SCHEME}://page/${randomUUID()}`;
  documents.set(url, html);
  let win: BrowserWindow | undefined;
  try {
    win = new BrowserWindow({
      show: false,
      webPreferences: { session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: false, webviewTag: false, spellcheck: false },
    });
    const wc = win.webContents;
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));
    wc.on('will-navigate', (e) => e.preventDefault());
    wc.on('render-process-gone', () => halt.abort(new DocumentError('生成 PDF 失败：页面进程意外退出')));
    const work = (async () => {
      // loadURL 等到页面加载完才返回
      await wc.loadURL(url);
      // 纸张和边距由文档自己的 @page 规则定（markdownToHtml 写了）；这里再给边距会和它叠加
      return wc.printToPDF({ pageSize: 'A4', printBackground: true, preferCSSPageSize: true, margins: { top: 0, bottom: 0, left: 0, right: 0 } });
    })();
    return new Uint8Array(await abortable(work, AbortSignal.any([signal, halt.signal])));
  } catch (e) {
    if (signal.aborted) throw signal.reason;
    throw e instanceof DocumentError ? e : new DocumentError(`生成 PDF 失败：${messageOf(e)}`);
  } finally {
    clearTimeout(timer);
    documents.delete(url);
    if (win && !win.isDestroyed()) win.destroy();
  }
}

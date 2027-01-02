import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

interface FakeSession extends EventEmitter {
  handler?: (req: { url: string }) => Response;
  filter?: (d: { url: string }, done: (r: { cancel: boolean }) => void) => void;
  setProxy: ReturnType<typeof vi.fn>;
}

interface FakeWindow {
  options: { show: boolean; webPreferences: Record<string, unknown> };
  destroyed: boolean;
  open?: () => { action: string };
  webContents: EventEmitter & { loadURL: (url: string) => Promise<void>; printToPDF: (o: unknown) => Promise<Buffer> };
}

const electron = vi.hoisted(() => ({
  windows: [] as FakeWindow[],
  partitions: [] as string[],
  session: undefined as FakeSession | undefined,
  /** 每个用例决定加载和打印的结果 */
  load: (async () => undefined) as (url: string) => Promise<void>,
  printed: (async () => Buffer.from('%PDF-fake')) as (options: unknown) => Promise<Buffer>,
}));

vi.mock('electron', () => ({
  BrowserWindow: class {
    destroyed = false;
    open?: () => { action: string };
    webContents = Object.assign(new EventEmitter(), {
      loadURL: (url: string) => electron.load(url),
      printToPDF: (o: unknown) => electron.printed(o),
      setWindowOpenHandler: (fn: () => { action: string }) => (this.open = fn),
    });
    constructor(readonly options: FakeWindow['options']) {
      electron.windows.push(this);
    }
    isDestroyed = () => this.destroyed;
    destroy = () => (this.destroyed = true);
  },
  session: {
    fromPartition: (name: string) => {
      electron.partitions.push(name);
      const ses: FakeSession = Object.assign(new EventEmitter(), {
        protocol: { handle: (_scheme: string, fn: FakeSession['handler']) => (ses.handler = fn) },
        webRequest: { onBeforeRequest: (fn: FakeSession['filter']) => (ses.filter = fn) },
        setPermissionRequestHandler: vi.fn(),
        setPermissionCheckHandler: vi.fn(),
        setProxy: vi.fn(async () => undefined),
      });
      electron.session = ses;
      return ses;
    },
  },
}));

const { createDocumentService, isAllowedPrintRequest, joinTextItems, toDocumentError } = await import('./documents');

const cMapDir = join(dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json')), 'cmaps');
const service = createDocumentService({ cMapDir });
const never = (): AbortSignal => new AbortController().signal;

/** 拼一个最小的 PDF：对象从 1 号开始依次排，偏移量现算 */
function pdf(objects: string[], trailer = ''): Uint8Array {
  let out = '%PDF-1.7\n';
  const offsets = objects.map((body, i) => {
    const at = out.length;
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
    return at;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R ${trailer} >>\nstartxref\n${xref}\n%%EOF\n`;
  return new Uint8Array(Buffer.from(out, 'latin1'));
}

const HELVETICA = ['<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>'];
/** 没有内嵌字体和 ToUnicode 的中文字体：编码要靠 CMap 文件才能换成文字 */
const SONG = [
  '<< /Type /Font /Subtype /Type0 /BaseFont /STSong-Light /Encoding /UniGB-UCS2-H /DescendantFonts [4 0 R] >>',
  '<< /Type /Font /Subtype /CIDFontType0 /BaseFont /STSong-Light /CIDSystemInfo << /Registry (Adobe) /Ordering (GB1) /Supplement 2 >> /DW 1000 /FontDescriptor 5 0 R >>',
  '<< /Type /FontDescriptor /FontName /STSong-Light /Flags 6 /FontBBox [-25 -254 1000 880] /ItalicAngle 0 /Ascent 880 /Descent -120 /CapHeight 880 /StemV 93 >>',
];

/** 每个元素是一页的绘制指令 */
function pages(contents: string[], font = HELVETICA, trailer = ''): Uint8Array {
  const first = 3 + font.length;
  const kids = contents.map((_, i) => `${first + i * 2} 0 R`).join(' ');
  return pdf(
    [
      '<< /Type /Catalog /Pages 2 0 R >>',
      `<< /Type /Pages /Kids [${kids}] /Count ${contents.length} >>`,
      ...font,
      ...contents.flatMap((c, i) => [
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents ${first + i * 2 + 1} 0 R >>`,
        `<< /Length ${c.length} >>\nstream\n${c}\nendstream`,
      ]),
    ],
    trailer,
  );
}

const text = (s: string): string => `BT /F1 12 Tf 72 720 Td (${s}) Tj ET`;
const readAll = async (bytes: Uint8Array): Promise<string[]> => (await service.pdfText(bytes, { from: 1, to: 99 }, never())).pages;

describe('pdfText', () => {
  // 第一次加载 pdf.js 要读近 2 MB 的代码，机器忙时会超过单个用例的时限
  beforeAll(() => readAll(pages([text('warm up')])), 60_000);

  it('按页取文字，范围超出时按实际页数收拢', async () => {
    const file = pages([text('Page one'), text('Page two'), text('Page three')]);
    await expect(service.pdfText(file, { from: 2, to: 2 }, never())).resolves.toEqual({ pages: ['Page two'], pageCount: 3 });
    await expect(service.pdfText(file, { from: 0, to: 99 }, never())).resolves.toEqual({ pages: ['Page one', 'Page two', 'Page three'], pageCount: 3 });
    await expect(service.pdfText(file, { from: 4, to: 9 }, never())).resolves.toEqual({ pages: [], pageCount: 3 });
  });

  it('不动调用方的数组，也接受 Buffer', async () => {
    const file = pages([text('Hello')]);
    const size = file.byteLength;
    await expect(readAll(file)).resolves.toEqual(['Hello']);
    expect(file.byteLength).toBe(size);
    await expect(readAll(Buffer.from(file))).resolves.toEqual(['Hello']);
  });

  it('字距不拆词，换行和词间距还原出来', async () => {
    const stream = 'BT /F1 12 Tf 72 720 Td [(Hel) -20 (lo) -400 (world)] TJ 0 -16 Td <5365636F6E64> Tj 60 0 Td (column) Tj ET';
    await expect(readAll(pages([stream]))).resolves.toEqual(['Hello world\nSecond column']);
  });

  it('没有文字的页是空串', async () => {
    await expect(readAll(pages(['0 0 100 100 re f', text('x')]))).resolves.toEqual(['', 'x']);
  });

  it('靠 CMap 的中文能取出来，同时取几份互不影响', async () => {
    const song = pages(['BT /F1 12 Tf 72 720 Td <4E2D65876587672C> Tj 0 -16 Td <7B2C4E8C884C> Tj ET'], SONG);
    await expect(Promise.all([readAll(song), readAll(pages([text('Latin')]))])).resolves.toEqual([['中文文本\n第二行'], ['Latin']]);
  });

  it('损坏的、空的、加密的文件给出中文说明', async () => {
    const invalid = { name: 'DocumentError', message: '不是有效的 PDF 文件' };
    await expect(readAll(new TextEncoder().encode('not a pdf'))).rejects.toMatchObject(invalid);
    await expect(readAll(new Uint8Array())).rejects.toMatchObject(invalid);
    const encrypt = `/Encrypt << /Filter /Standard /V 1 /R 2 /Length 40 /P -4 /O <${'11'.repeat(32)}> /U <${'22'.repeat(32)}> >> /ID [<${'00'.repeat(16)}> <${'00'.repeat(16)}>]`;
    await expect(readAll(pages([text('secret')], HELVETICA, encrypt))).rejects.toMatchObject({ name: 'DocumentError', message: '这个 PDF 加了密码，无法读取' });
  });

  it('其他错误带上原因', () => {
    expect(toDocumentError(new Error('boom')).message).toBe('读取 PDF 失败：boom');
  });

  it('取消后抛出取消的原因', async () => {
    const file = pages([text('a')]);
    await expect(service.pdfText(file, { from: 1, to: 1 }, AbortSignal.abort())).rejects.toMatchObject({ name: 'AbortError' });
    const ctrl = new AbortController();
    const p = service.pdfText(file, { from: 1, to: 1 }, ctrl.signal);
    ctrl.abort();
    await expect(p).rejects.toMatchObject({ name: 'AbortError' });
    // 销毁一份不影响之后再读
    await expect(readAll(file)).resolves.toEqual(['a']);
  });
});

describe('joinTextItems', () => {
  const at = (str: string, x: number, width: number, more: object = {}) => ({ str, transform: [10, 0, 0, 10, x, 0], width, height: 10, hasEOL: false, ...more });
  const space = { str: ' ', transform: [10, 0, 0, 10, 0, 0], width: 0, height: 0, hasEOL: false };

  it('中文字之间的小空隙不加空格，隔开一个字以上才加', () => {
    expect(joinTextItems([at('中', 0, 10), space, at('文', 13, 10)])).toBe('中文');
    expect(joinTextItems([at('姓名', 0, 20), space, at('年龄', 60, 20)])).toBe('姓名 年龄');
    expect(joinTextItems([at('用', 0, 10), space, at('Word', 12, 20)])).toBe('用 Word');
  });

  it('紧挨着的不加空格，跳着画的同一行要隔开', () => {
    expect(joinTextItems([at('bo', 0, 10), at('ld', 10, 10)])).toBe('bold');
    expect(joinTextItems([at('right', 100, 20), at('left', 0, 20)])).toBe('right left');
  });

  it('忽略标记内容，去掉空行', () => {
    expect(joinTextItems([{ type: 'beginMarkedContent' }, at('a', 0, 5, { hasEOL: true }), at('', 0, 0, { hasEOL: true }), at('b', 0, 5)])).toBe('a\nb');
  });
});

describe('htmlToPdf', () => {
  beforeEach(() => {
    electron.windows.length = 0;
    electron.load = async () => undefined;
    electron.printed = async () => Buffer.from('%PDF-fake');
  });
  afterEach(() => {
    vi.useRealTimers();
  });
  const allDestroyed = (): boolean => electron.windows.length > 0 && electron.windows.every((w) => w.destroyed);

  it('只许自己的文档和内联数据', () => {
    expect(isAllowedPrintRequest('huaye-print://page/1')).toBe(true);
    expect(isAllowedPrintRequest('data:image/png;base64,AA')).toBe(true);
    for (const url of ['https://example.com/a.png', 'http://127.0.0.1/', 'file:///C:/Windows/win.ini', 'ws://x/', 'blob:x', 'huaye-printer://x']) expect(isAllowedPrintRequest(url)).toBe(false);
  });

  it('在受限的隐藏窗口里打印，文档经自定义协议给出，用完就取不到了', async () => {
    let url = '';
    let served: Response | undefined;
    electron.load = async (u) => {
      url = u;
      served = electron.session?.handler?.({ url: u });
    };
    let options: unknown;
    electron.printed = async (o) => {
      options = o;
      return Buffer.from('%PDF-fake');
    };
    const out = await service.htmlToPdf('<h1>你好</h1>', never());
    expect(Buffer.from(out).toString()).toBe('%PDF-fake');
    expect(options).toMatchObject({ pageSize: 'A4', printBackground: true });
    await expect(served?.text()).resolves.toBe('<h1>你好</h1>');
    expect(served?.headers.get('content-security-policy')).toContain("default-src 'none'");
    expect(electron.session?.handler?.({ url }).status).toBe(404);

    const win = electron.windows[0]!;
    expect(win.options).toMatchObject({ show: false, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: false, session: electron.session } });
    expect(electron.partitions.every((p) => !p.startsWith('persist:'))).toBe(true);
    expect(win.open?.()).toEqual({ action: 'deny' });
    const nav = { preventDefault: vi.fn() };
    win.webContents.emit('will-navigate', nav);
    expect(nav.preventDefault).toHaveBeenCalled();
    const done = vi.fn();
    electron.session?.filter?.({ url: 'https://example.com/' }, done);
    expect(done).toHaveBeenCalledWith({ cancel: true });
    expect(electron.session?.setProxy).toHaveBeenCalledWith(expect.objectContaining({ mode: 'fixed_servers' }));
    expect(allDestroyed()).toBe(true);
  });

  it('加载失败、页面崩溃都销毁窗口并说明', async () => {
    electron.load = async () => Promise.reject(new Error('ERR_FAILED'));
    await expect(service.htmlToPdf('x', never())).rejects.toMatchObject({ name: 'DocumentError', message: '生成 PDF 失败：ERR_FAILED' });
    electron.load = () => {
      electron.windows.at(-1)?.webContents.emit('render-process-gone');
      return new Promise(() => undefined);
    };
    await expect(service.htmlToPdf('x', never())).rejects.toThrow('页面进程意外退出');
    expect(electron.windows).toHaveLength(2);
    expect(allDestroyed()).toBe(true);
  });

  it('超时后销毁窗口，不挡住下一份', async () => {
    vi.useFakeTimers();
    electron.printed = () => new Promise(() => undefined);
    const failed = expect(service.htmlToPdf('x', never())).rejects.toThrow('生成 PDF 超时');
    await vi.advanceTimersByTimeAsync(60_000);
    await failed;
    expect(allDestroyed()).toBe(true);
    electron.printed = async () => Buffer.from('ok');
    await expect(service.htmlToPdf('y', never())).resolves.toHaveLength(2);
  });

  it('一次只开一个窗口；排队时取消马上返回，也不再开窗口', async () => {
    let finish: (b: Buffer) => void = () => undefined;
    electron.printed = () => new Promise((r) => (finish = r));
    const first = service.htmlToPdf('1', never());
    const ctrl = new AbortController();
    const second = service.htmlToPdf('2', ctrl.signal);
    await vi.waitFor(() => expect(electron.windows).toHaveLength(1));
    ctrl.abort();
    await expect(second).rejects.toMatchObject({ name: 'AbortError' });
    finish(Buffer.from('one'));
    await expect(first).resolves.toHaveLength(3);
    electron.printed = async () => Buffer.from('three');
    await service.htmlToPdf('3', never());
    expect(electron.windows).toHaveLength(2);
  });

  it('打印中取消：销毁窗口，抛出取消的原因', async () => {
    electron.printed = () => new Promise(() => undefined);
    const ctrl = new AbortController();
    const p = service.htmlToPdf('x', ctrl.signal);
    await vi.waitFor(() => expect(electron.windows).toHaveLength(1));
    ctrl.abort();
    await expect(p).rejects.toMatchObject({ name: 'AbortError' });
    await vi.waitFor(() => expect(allDestroyed()).toBe(true));
  });
});

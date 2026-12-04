/**
 * pdf.js 运行时按需请求的数据：CMap（中日韩 PDF 需要）、标准字体、图像解码 wasm。
 *
 * 默认实现按 URL 用 fetch / XHR 读取，而打包后的页面是 file://，Chromium 不允许 fetch 本地文件。
 * 这里用 import.meta.glob + ?inline 把每个文件编进各自的懒加载 chunk（data URL），
 * 用到哪个才加载哪个，不进首屏包，也不依赖目录布局。`@pdfjs-data` 别名见 electron.vite.config.ts。
 */
type Loader = () => Promise<string>;

const cmaps = import.meta.glob<string>('@pdfjs-data/cmaps/*.bcmap', { query: '?inline', import: 'default' });
const fonts = import.meta.glob<string>(['@pdfjs-data/standard_fonts/*.pfb', '@pdfjs-data/standard_fonts/*.ttf'], { query: '?inline', import: 'default' });
// 只要图像解码用的 wasm；quickjs-eval 是 PDF 表单脚本引擎，我们不执行 PDF 里的脚本
const wasm = import.meta.glob<string>(['@pdfjs-data/wasm/jbig2.wasm', '@pdfjs-data/wasm/openjpeg.wasm', '@pdfjs-data/wasm/qcms_bg.wasm'], { query: '?inline', import: 'default' });

function byName(table: Record<string, Loader>): Map<string, Loader> {
  return new Map(Object.entries(table).map(([k, v]) => [k.slice(k.lastIndexOf('/') + 1), v]));
}

const tables: Record<string, Map<string, Loader>> = {
  cMapUrl: byName(cmaps),
  standardFontDataUrl: byName(fonts),
  wasmUrl: byName(wasm),
};

export function decodeDataUrl(url: string): Uint8Array {
  const comma = url.indexOf(',');
  const meta = url.slice(0, comma);
  const body = url.slice(comma + 1);
  if (meta.endsWith(';base64')) {
    const bin = atob(body);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  return new TextEncoder().encode(decodeURIComponent(body));
}

/** 传给 getDocument 的 BinaryDataFactory：接口与 pdf.js 内置的 DOMBinaryDataFactory 一致 */
export class BundledDataFactory {
  async fetch({ kind, filename }: { kind: string; filename: string }): Promise<Uint8Array> {
    const load = tables[kind]?.get(filename);
    if (!load) throw new Error(`pdf.js data not bundled: ${kind}/${filename}`);
    return decodeDataUrl(await load());
  }
}

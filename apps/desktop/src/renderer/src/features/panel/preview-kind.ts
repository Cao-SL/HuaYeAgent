import { documentKindOf, isLegacyOffice } from '@huaye/shared';

/**
 * 文件面板能渲染的预览类型。md / html / svg 有源码视图，image / pdf / docx / xlsx 只有预览。
 * legacy 是老格式的 Office 文件：看不了，只给说明。
 */
export type PreviewKind = 'markdown' | 'html' | 'svg' | 'image' | 'pdf' | 'docx' | 'xlsx' | 'legacy';

const BY_EXT: Record<string, PreviewKind> = {
  md: 'markdown',
  markdown: 'markdown',
  mdx: 'markdown',
  html: 'html',
  htm: 'html',
  svg: 'svg',
  png: 'image',
  jpg: 'image',
  jpeg: 'image',
  gif: 'image',
  webp: 'image',
  bmp: 'image',
  ico: 'image',
  avif: 'image',
};

export function previewKind(path: string): PreviewKind | null {
  const doc = documentKindOf(path) ?? (isLegacyOffice(path) ? 'legacy' : null);
  if (doc) return doc;
  const m = /\.([^./\\]+)$/.exec(path);
  return m ? (BY_EXT[m[1]!.toLowerCase()] ?? null) : null;
}

/** 由 DocumentViewer 显示的类型：内容由主进程解析，不走文本编辑器那一套读取、草稿、保存 */
export function isOfficeKind(kind: PreviewKind | null): kind is 'docx' | 'xlsx' | 'legacy' {
  return kind === 'docx' || kind === 'xlsx' || kind === 'legacy';
}

/**
 * 文件监听报告的路径是不是面板里打开的这个文件。监听给的是相对项目根的路径，
 * 而从对话的工具行打开时可能是绝对路径，所以两头都要比。偶尔多认一个只是多读一次，漏掉则会显示旧内容。
 */
export function samePath(changed: string, path: string): boolean {
  const c = changed.replace(/\\/g, '/');
  const p = path.replace(/\\/g, '/');
  return c === p || c.endsWith(`/${p}`) || p.endsWith(`/${c}`);
}

export function hasSourceView(kind: PreviewKind | null): kind is 'markdown' | 'html' | 'svg' {
  return kind === 'markdown' || kind === 'html' || kind === 'svg';
}

/**
 * 项目内文件的 `huaye-file:` 地址（主进程只放行图片类型）。
 * 项目 id 放在路径里：standard scheme 会把主机名转成小写。`dir` 为 true 时以 / 结尾，用作相对路径的基准。
 */
export function fileUrl(projectId: string, path: string, opts: { version?: number; dir?: boolean } = {}): string {
  const segs = path.split('/').filter(Boolean).map(encodeURIComponent);
  const tail = segs.length > 0 ? `/${segs.join('/')}` : '';
  const url = `huaye-file://local/${encodeURIComponent(projectId)}${tail}${opts.dir ? '/' : ''}`;
  return opts.version ? `${url}?v=${opts.version}` : url;
}

export function dirOf(path: string): string {
  const i = path.lastIndexOf('/');
  return i < 0 ? '' : path.slice(0, i);
}

const SCHEME = /^[a-z][a-z0-9+.-]*:/i;

/**
 * 把文档里的相对引用（`./img/a.png`、`../b.md`、`/docs/c.md`）解析成项目内路径。
 * 越出项目根目录返回 null：交给 URL 解析的话，多余的 `..` 会吃掉地址里的项目 id 段。
 */
export function resolveProjectPath(fromDir: string, ref: string): string | null {
  if (!ref || SCHEME.test(ref) || ref.startsWith('//') || ref.startsWith('#')) return null;
  let raw = ref.replace(/[?#].*$/, '');
  try {
    raw = decodeURIComponent(raw);
  } catch {
    // 不是合法的百分号编码就按字面路径处理
  }
  const parts = raw.startsWith('/') ? [] : fromDir.split('/').filter(Boolean);
  for (const seg of raw.replace(/\\/g, '/').split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      if (parts.length === 0) return null;
      parts.pop();
    } else parts.push(seg);
  }
  return parts.length > 0 ? parts.join('/') : null;
}

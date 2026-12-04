/** 文件面板能渲染的预览类型。md / html / svg 有源码视图，image / pdf 只有预览。 */
export type PreviewKind = 'markdown' | 'html' | 'svg' | 'image' | 'pdf';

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
  pdf: 'pdf',
};

export function previewKind(path: string): PreviewKind | null {
  const m = /\.([^./\\]+)$/.exec(path);
  return m ? (BY_EXT[m[1]!.toLowerCase()] ?? null) : null;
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

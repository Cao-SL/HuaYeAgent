import { open, realpath, stat } from 'node:fs/promises';
import { extname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { touchesForeignHost } from '@huaye/sandbox';

/**
 * 系统会直接执行（或可借以执行代码）的类型。链接由模型生成，点一下就运行太危险，
 * 这些文件只在文件夹中定位，由用户自己决定。
 */
const EXECUTABLE = new Set(
  (
    '.exe .com .bat .cmd .ps1 .psm1 .psd1 .ps1xml .psc1 .vbs .vbe .vb .js .jse .mjs .cjs .wsf .wsh .ws .msi .msp .mst .scr .lnk ' +
    '.url .website .pif .cpl .hta .reg .inf .scf .msc .chm .jar .dll .sys .ocx .drv .gadget .appref-ms .application ' +
    '.settingcontent-ms .library-ms .searchconnector-ms .diagcab .xll .xlam .docm .xlsm .pptm .py .pyw .pl .rb ' +
    '.sh .bash .zsh .command .tool .terminal .workflow .app .pkg .dmg .desktop .appimage .run .deb .rpm'
  ).split(' '),
);

/** 不含 NUL 字节但不适合在编辑器里看的文档，交给默认程序 */
const DOCUMENT = new Set(['.pdf', '.rtf', '.ps', '.eps']);

const TEXT_SNIFF_BYTES = 8000;
const PANEL_MAX_BYTES = 5 * 1024 * 1024;

export type LinkPlan =
  | { kind: 'panel'; abs: string; rel: string }
  | { kind: 'open'; abs: string }
  | { kind: 'reveal'; abs: string }
  /** path 是链接里写的路径，提示给用户看；abs 是解析结果 */
  | { kind: 'missing'; abs: string; path: string }
  /** 项目在远程，链接指的多半是那边的文件：本机上打不开，也不该拿本机上碰巧同名的文件顶替 */
  | { kind: 'remote' }
  | { kind: 'ignored' };

/** Markdown 链接地址 → 本地路径；网页链接、未知协议返回 null */
export function parseLocalHref(href: string): string | null {
  const s = href.trim();
  if (!s || s.startsWith('#') || s.startsWith('//')) return null;
  if (/^file:/i.test(s)) {
    try {
      return fileURLToPath(s);
    } catch {
      return null;
    }
  }
  const drive = /^[a-z]:(?:[\\/]|%5c)/i.test(s);
  if (!drive && /^[a-z][a-z0-9+.-]*:/i.test(s)) return null;
  // Markdown 会把非 ASCII、空格、反斜杠编码成 %XX；? 和 # 之后是查询与锚点（如 a.md#L3），不是文件名
  const bare = s.replace(/[?#].*$/, '');
  try {
    return decodeURIComponent(bare);
  } catch {
    return bare;
  }
}

export function isWithin(root: string, target: string): boolean {
  const r = relative(root, target);
  return r === '' || (r !== '..' && !r.startsWith(`..${sep}`) && !isAbsolute(r));
}

async function canonical(p: string): Promise<string> {
  try {
    return await realpath(p);
  } catch {
    return resolve(p);
  }
}

async function looksText(abs: string, size: number): Promise<boolean> {
  if (size > PANEL_MAX_BYTES) return false;
  const fh = await open(abs, 'r');
  try {
    const buf = Buffer.alloc(Math.min(size, TEXT_SNIFF_BYTES));
    const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
    return !buf.subarray(0, bytesRead).includes(0);
  } finally {
    await fh.close();
  }
}

/**
 * 决定点击链接后怎么处理。相对路径按会话工作目录（项目根或 workspace）解析；远程项目不传 projectRoot、传 remote；
 * 比较前都解析真实路径，避免工作区里的符号链接把范围检查绕到外面去。
 */
export async function planLocalLink(href: string, roots: { projectRoot?: string; workspace: string; remote?: boolean }): Promise<LinkPlan> {
  const p = parseLocalHref(href);
  if (p === null) return { kind: 'ignored' };
  const base = roots.projectRoot ?? roots.workspace;
  const abs = isAbsolute(p) ? resolve(p) : resolve(base, p);

  // 链接是模型写的。点一下 \\主机\共享\… 就会连接那台主机并带上登录凭据，所以只认项目或工作目录自己所在的共享
  if (await touchesForeignHost(abs, [...(roots.projectRoot ? [roots.projectRoot] : []), roots.workspace])) return { kind: 'ignored' };

  let real: string;
  try {
    real = await realpath(abs);
  } catch {
    return roots.remote ? { kind: 'remote' } : { kind: 'missing', abs, path: p };
  }
  const st = await stat(real);
  const project = roots.projectRoot ? await canonical(roots.projectRoot) : undefined;
  const inProject = project !== undefined && isWithin(project, real);
  const inWorkspace = isWithin(await canonical(roots.workspace), real);
  // 远程项目里只有会话工作目录是本机的（生成的图片、PPT 存在那里），别处的一律不碰
  if (roots.remote && !inWorkspace) return { kind: 'remote' };

  if (st.isDirectory() || (!inProject && !inWorkspace)) return { kind: 'reveal', abs: real };
  const ext = extname(real).toLowerCase();
  // 文件面板只读写文本、从不执行，所以项目里的脚本也可以放心在面板里打开
  // Word 和 Excel 是二进制的，但文件面板能显示提取出的内容
  const previewable = ext === '.docx' || ext === '.xlsx';
  if (project !== undefined && inProject && !DOCUMENT.has(ext) && (previewable || (await looksText(real, st.size)))) {
    return { kind: 'panel', abs: real, rel: relative(project, real).split(sep).join('/') };
  }
  if (EXECUTABLE.has(ext)) return { kind: 'reveal', abs: real };
  return { kind: 'open', abs: real };
}

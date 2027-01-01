import { watch, type FSWatcher } from 'node:fs';
import { mkdir, readdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { realpathNearest, touchesForeignHost } from '@huaye/sandbox';
import {
  DOCUMENT_MAX_BYTES,
  DOCUMENT_PREVIEW_MAX_CHARS,
  SHEET_PREVIEW_COLS,
  SHEET_PREVIEW_ROWS,
  documentKindOf,
  type ApprovalRequest,
  type GuardedFs,
  type DocumentPreview,
} from '@huaye/shared';
import { readDocx, readXlsx } from '@huaye/tools';
import type { FileNode } from '../shared/api';

/** 独立副本放在项目的 .huaye/worktrees 下，是整个项目的另一份拷贝：文件树和 @ 搜索里出现只会带来重复结果 */
function isWorktreesDir(parent: string, name: string): boolean {
  return name === 'worktrees' && basename(parent) === '.huaye';
}

export const IGNORED_DIRS = new Set([
  'node_modules',
  '.git',
  '.svn',
  '.hg',
  'dist',
  'out',
  'build',
  '.next',
  '.nuxt',
  '.turbo',
  '.cache',
  'coverage',
  '__pycache__',
  '.venv',
  'venv',
  'target',
  '.idea',
  '.DS_Store',
]);

/** 相对 root 的路径，就是 root 时为空串，不在里面时为 null。只比较写法；名字以 .. 开头的文件（..notes.txt）算在里面 */
function relInside(root: string, abs: string): string | null {
  const rel = relative(root, abs);
  return rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel) ? null : rel;
}

/** 解析项目内的相对路径，越界时抛错。只比较写法；绝对路径可能是另一种写法时用 locateInProject */
export function resolveInProject(root: string, rel: string): string {
  const abs = isAbsolute(rel) ? resolve(rel) : resolve(root, rel);
  if (relInside(resolve(root), abs) === null) throw new Error(`路径不在项目内：${rel}`);
  return abs;
}

/**
 * 绝对路径相对项目根的路径，不在项目内时为 null。项目根是用户添加时的写法，模型和 CLI 给的常是真实路径：
 * 根是 Windows 短路径（RUNNER~1）或在链接之下时，字面上对不上，都解析成真实路径再比。
 * 解析后仍在项目外的（包括经项目里的链接指到外面的）不算；解析不了也不算。
 */
export async function relInProject(root: string, file: string): Promise<string | null> {
  const abs = resolve(file);
  const literal = relInside(resolve(root), abs);
  if (literal !== null) return literal;
  try {
    // 解析网络路径会连接那台主机，Windows 还会带上当前用户的登录凭据；路径可能来自模型，只有项目自己就在那个共享上才解析
    if (await touchesForeignHost(abs, [root])) return null;
    return relInside(await realpathNearest(root), await realpathNearest(abs));
  } catch {
    return null;
  }
}

/** 同 resolveInProject，另外认得指向项目内同一位置的其他写法；返回的路径总在 root 这种写法之下 */
export async function locateInProject(root: string, p: string): Promise<string> {
  const rel = isAbsolute(p) ? await relInProject(root, p) : null;
  return rel === null ? resolveInProject(root, p) : join(resolve(root), rel);
}

export function toRel(root: string, abs: string): string {
  return relative(root, abs).split(sep).join('/');
}

export async function listDir(root: string, dir: string): Promise<FileNode[]> {
  const abs = await locateInProject(root, dir || '.');
  const entries = await readdir(abs, { withFileTypes: true });
  const nodes: FileNode[] = [];
  for (const e of entries) {
    if (e.isDirectory() && (IGNORED_DIRS.has(e.name) || isWorktreesDir(abs, e.name))) continue;
    if (e.name === '.DS_Store' || e.name === 'Thumbs.db') continue;
    const type = e.isDirectory() ? 'dir' : 'file';
    nodes.push({ name: e.name, path: toRel(root, join(abs, e.name)), type });
  }
  return nodes.sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name, 'zh-CN') : a.type === 'dir' ? -1 : 1));
}

export function looksBinary(buf: Buffer): boolean {
  const n = Math.min(buf.length, 8000);
  for (let i = 0; i < n; i++) if (buf[i] === 0) return true;
  return false;
}

export async function readProjectFile(
  root: string,
  rel: string,
): Promise<{ content: string; binary: boolean; size: number }> {
  return readTextFile(await locateInProject(root, rel));
}

/**
 * 审批卡要显示「会被覆盖的内容」，而要写的文件可能在项目之外（会话的额外文件夹）。
 * 只读正在等批准的那一次写入的目标：渲染进程指定的是审批，不是路径，所以不会变成任意读文件的入口。
 * 文件还不存在时返回 null：AI 要新建文件是正常情况，抛错会让主进程每次都打印一条错误。
 */
export async function readApprovalTarget(request: ApprovalRequest | undefined): Promise<{ content: string; binary: boolean; size: number } | null> {
  const target = request?.action.kind === 'write' ? request.action.paths?.[0] : undefined;
  if (!target || !isAbsolute(target)) throw new Error('approval has no file to preview');
  try {
    return await readTextFile(target);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw e;
  }
}

/** 同上，项目在远程时经远程的文件接口读：审批里的路径是远程的，不能拿到本机上去找 */
export async function readRemoteApprovalTarget(
  fs: Pick<GuardedFs, 'stat' | 'readBytes'>,
  request: ApprovalRequest | undefined,
): Promise<{ content: string; binary: boolean; size: number } | null> {
  const target = request?.action.kind === 'write' ? request.action.paths?.[0] : undefined;
  if (!target || !target.startsWith('/')) throw new Error('approval has no file to preview');
  return readTextThroughFs(fs, target);
}

/** 经文件接口读一个文本文件（远程项目）；不存在或不是普通文件时为 null */
export async function readTextThroughFs(
  fs: Pick<GuardedFs, 'stat' | 'readBytes'>,
  path: string,
): Promise<{ content: string; binary: boolean; size: number } | null> {
  const s = await fs.stat(path);
  if (!s || s.type !== 'file') return null;
  if (s.size > TEXT_MAX_BYTES) return { content: '', binary: true, size: s.size };
  const buf = Buffer.from(await fs.readBytes(path));
  if (looksBinary(buf)) return { content: '', binary: true, size: s.size };
  return { content: buf.toString('utf8'), binary: false, size: s.size };
}

/** 超过这个大小的不当文本读进界面 */
const TEXT_MAX_BYTES = 5 * 1024 * 1024;

async function readTextFile(abs: string): Promise<{ content: string; binary: boolean; size: number }> {
  const s = await stat(abs);
  if (s.size > TEXT_MAX_BYTES) return { content: '', binary: true, size: s.size };
  const buf = await readFile(abs);
  if (looksBinary(buf)) return { content: '', binary: true, size: s.size };
  return { content: buf.toString('utf8'), binary: false, size: s.size };
}

export async function writeProjectFile(root: string, rel: string, content: string): Promise<void> {
  const abs = await locateInProject(root, rel);
  await mkdir(dirname(abs), { recursive: true });
  await writeFile(abs, content, 'utf8');
}

export async function createEntry(root: string, rel: string, type: 'file' | 'dir'): Promise<void> {
  const abs = await locateInProject(root, rel);
  if (type === 'dir') await mkdir(abs, { recursive: true });
  else {
    await mkdir(dirname(abs), { recursive: true });
    await writeFile(abs, '', { flag: 'wx' });
  }
}

export async function renameEntry(root: string, from: string, to: string): Promise<void> {
  const a = await locateInProject(root, from);
  const b = await locateInProject(root, to);
  await mkdir(dirname(b), { recursive: true });
  await rename(a, b);
}

/**
 * 文件名模糊搜索（子序列匹配，按匹配紧凑度排序）。目录也参与匹配，以 `/` 结尾返回，
 * 这样 @ 引用可以把整个目录交给模型（"看看 src/api/ 下的实现"）。
 */
export async function searchFiles(root: string, query: string, limit = 50): Promise<string[]> {
  const q = query.toLowerCase().replace(/\\/g, '/');
  const results: Array<{ path: string; score: number }> = [];
  let visited = 0;
  const walk = async (dir: string): Promise<void> => {
    if (visited > 20000) return;
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      visited++;
      if (e.isDirectory()) {
        if (IGNORED_DIRS.has(e.name) || isWorktreesDir(dir, e.name)) continue;
        const rel = toRel(root, join(dir, e.name));
        // 不带 / 计分才能拿到「命中最后一段」的加分；用户输入以 / 结尾时再按带 / 的形式匹配
        const score = fuzzyScore(rel.toLowerCase(), q) ?? fuzzyScore(`${rel.toLowerCase()}/`, q);
        if (score !== null) results.push({ path: `${rel}/`, score });
        await walk(join(dir, e.name));
        continue;
      }
      const rel = toRel(root, join(dir, e.name));
      const score = fuzzyScore(rel.toLowerCase(), q);
      if (score !== null) results.push({ path: rel, score });
    }
  };
  await walk(root);
  return results
    // 同分时浅层优先：空查询（刚敲下 @）先看到顶层文件和目录，而不是某个很短的深层路径
    .sort((a, b) => a.score - b.score || depth(a.path) - depth(b.path) || a.path.length - b.path.length)
    .slice(0, limit)
    .map((r) => r.path);
}

const depth = (p: string): number => p.replace(/\/$/, '').split('/').length;

/** 越小越好；命中文件名末尾 / 最后一段的分数是负数，所以「没匹配」只能用 null 表示 */
export function fuzzyScore(text: string, q: string): number | null {
  if (!q) return 0;
  const direct = text.indexOf(q);
  if (direct >= 0) return direct - (text.endsWith(q) ? 1000 : 0) - (text.lastIndexOf('/') < direct ? 500 : 0);
  let ti = 0;
  let gaps = 0;
  for (const ch of q) {
    const idx = text.indexOf(ch, ti);
    if (idx < 0) return null;
    gaps += idx - ti;
    ti = idx + 1;
  }
  return 1000 + gaps;
}

/** 监听项目目录变化，节流后回调（忽略 node_modules/.git 等） */
export function watchProject(root: string, onChange: (paths: string[]) => void): () => void {
  let pending = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let watcher: FSWatcher | null = null;
  try {
    watcher = watch(root, { recursive: true }, (_ev, filename) => {
      if (!filename) return;
      const rel = filename.toString().split(sep).join('/');
      const first = rel.split('/')[0] ?? '';
      if (IGNORED_DIRS.has(first) || rel.includes('/node_modules/') || rel.includes('/.git/') || rel.startsWith('.huaye/worktrees/')) return;
      pending.add(rel);
      if (!timer)
        timer = setTimeout(() => {
          const paths = [...pending];
          pending = new Set();
          timer = null;
          onChange(paths);
        }, 300);
    });
    watcher.on('error', () => undefined);
  } catch {
    // 某些文件系统不支持递归监听，忽略：界面仍可手动刷新
  }
  return () => {
    watcher?.close();
    if (timer) clearTimeout(timer);
  };
}

/**
 * `huaye-file:` 协议只放行这些类型：给文件面板预览图片、给 Markdown / HTML 预览里的相对路径图片用。
 * 白名单而不是黑名单，避免这个协议变成渲染进程读任意项目文件的通道。
 */
const PREVIEW_MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
  ico: 'image/x-icon',
  avif: 'image/avif',
  svg: 'image/svg+xml',
};

export function previewMime(path: string): string | undefined {
  const m = /\.([^./\\]+)$/.exec(path);
  return m ? PREVIEW_MIME[m[1]!.toLowerCase()] : undefined;
}

/**
 * 解析 `huaye-file://local/<projectId>/<相对路径>`。项目 id 放在路径而不是主机名：
 * standard scheme 会把主机名转成小写，id 一旦含大写就对不上。
 */
export function parseFileUrl(url: string): { projectId: string; path: string } | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.protocol !== 'huaye-file:' || u.hostname !== 'local') return null;
  const segs = u.pathname.split('/').filter(Boolean);
  if (segs.length < 2) return null;
  try {
    const [pid, ...rest] = segs.map((s) => decodeURIComponent(s));
    return { projectId: pid!, path: rest.join('/') };
  } catch {
    return null;
  }
}

/** PDF 交给渲染进程的 pdf.js 解析；上限防止误开超大文件把内存吃满 */
export const MAX_PDF_BYTES = 100 * 1024 * 1024;

export async function readProjectPdf(root: string, rel: string): Promise<Uint8Array> {
  if (!/\.pdf$/i.test(rel)) throw new Error(`不是 PDF 文件：${rel}`);
  const abs = await locateInProject(root, rel);
  const s = await stat(abs);
  if (s.size > MAX_PDF_BYTES) throw new Error(`PDF 超过 ${MAX_PDF_BYTES / 1024 / 1024} MB，无法预览`);
  return new Uint8Array(await readFile(abs));
}

/** Word / Excel 的只读预览：解析在主进程做，界面只拿结果 */
export async function previewProjectDocument(root: string, rel: string): Promise<DocumentPreview> {
  const abs = await locateInProject(root, rel);
  return previewDocument(rel, async () => (await stat(abs)).size, async () => new Uint8Array(await readFile(abs)));
}

/** 文件从哪里来由调用方给（本机读盘，远程经文件接口），种类、大小上限和解析在这里 */
export async function previewDocument(rel: string, size: () => Promise<number>, read: () => Promise<Uint8Array>): Promise<DocumentPreview> {
  const kind = documentKindOf(rel);
  if (kind !== 'docx' && kind !== 'xlsx') throw new Error(`不是 Word 或 Excel 文件：${rel}`);
  if ((await size()) > DOCUMENT_MAX_BYTES) throw new Error(`文件超过 ${DOCUMENT_MAX_BYTES / 1024 / 1024} MB，无法预览`);
  const bytes = await read();
  if (kind === 'docx') return { kind, ...(await readDocx(bytes, { maxChars: DOCUMENT_PREVIEW_MAX_CHARS })) };
  const { sheets } = await readXlsx(bytes, { maxRows: SHEET_PREVIEW_ROWS, maxCols: SHEET_PREVIEW_COLS });
  return { kind, sheets };
}

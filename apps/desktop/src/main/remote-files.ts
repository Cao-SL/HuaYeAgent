import { posix } from 'node:path';
import type { DocumentPreview, GuardedFs } from '@huaye/shared';
import type { FileNode } from '../shared/api';
import { IGNORED_DIRS, MAX_PDF_BYTES, fuzzyScore, previewDocument, readTextThroughFs } from './files';

/**
 * 远程项目的文件面板：和 files.ts 里那组函数一一对应，只是都经远程的文件接口。
 * 文件接口的 cwd 就是项目根，所以这里的路径都是项目相对路径。
 * 写操作的越界检查文件接口自己做（只许写项目里）；读操作它放得宽（和 AI 的文件工具一样可以读项目外），
 * 面板是「这个项目的文件」，所以读之前在这里再卡一次。
 */

/** 要读的文件不存在（或不是普通文件）。和连不上这类失败分开，调用方有的要把它当成「空」 */
export class RemoteMissingError extends Error {
  constructor(rel: string) {
    super(`文件不存在：${rel}`);
    this.name = 'RemoteMissingError';
  }
}

/** 规整项目相对路径；出了项目根的拒绝。只比较写法，经链接指到外面的由 locate 拦 */
export function remoteRel(rel: string): string {
  const clean = posix.normalize(rel.replace(/\\/g, '/') || '.');
  if (rel.includes('\0') || posix.isAbsolute(clean) || clean === '..' || clean.startsWith('../')) throw new Error(`路径不在项目内：${rel}`);
  return clean === '.' ? '' : clean.replace(/\/+$/, '');
}

const within = (root: string, real: string): boolean => real === root || real.startsWith(root.endsWith('/') ? root : `${root}/`);

/** 读之前确认真实路径还在项目里：项目里的链接可以指到任何地方 */
async function locate(fs: GuardedFs, rel: string): Promise<string> {
  const clean = remoteRel(rel);
  const [root, real] = await Promise.all([fs.resolve('.', 'read'), fs.resolve(clean || '.', 'read')]);
  if (!within(root, real)) throw new Error(`路径不在项目内：${rel}`);
  return clean;
}

export async function listRemoteDir(fs: GuardedFs, dir: string): Promise<FileNode[]> {
  const clean = await locate(fs, dir);
  const nodes: FileNode[] = [];
  for (const e of await fs.list(clean || '.')) {
    if (e.type === 'dir' && IGNORED_DIRS.has(e.name)) continue;
    if (e.name === '.DS_Store' || e.name === 'Thumbs.db') continue;
    nodes.push({ name: e.name, path: clean ? `${clean}/${e.name}` : e.name, type: e.type });
  }
  return nodes.sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name, 'zh-CN') : a.type === 'dir' ? -1 : 1));
}

export async function readRemoteFile(fs: GuardedFs, rel: string): Promise<{ content: string; binary: boolean; size: number }> {
  const clean = await locate(fs, rel);
  const r = await readTextThroughFs(fs, clean);
  if (!r) throw new RemoteMissingError(rel);
  return r;
}

export async function writeRemoteFile(fs: GuardedFs, rel: string, content: string): Promise<void> {
  const clean = remoteRel(rel);
  if (!clean) throw new Error(`路径不在项目内：${rel}`);
  const parent = posix.dirname(clean);
  if (parent !== '.') await fs.mkdir(parent);
  await fs.writeText(clean, content);
}

export async function createRemoteEntry(fs: GuardedFs, rel: string, type: 'file' | 'dir'): Promise<void> {
  const clean = remoteRel(rel);
  if (!clean) throw new Error(`路径不在项目内：${rel}`);
  if (type === 'dir') return fs.mkdir(clean);
  // 新建不能盖掉已有的文件；和本机的报错同一个写法，界面上提示一致
  if (await fs.stat(clean)) throw Object.assign(new Error(`EEXIST: file already exists, open '${rel}'`), { code: 'EEXIST' });
  await writeRemoteFile(fs, clean, '');
}

export async function renameRemoteEntry(fs: GuardedFs, from: string, to: string): Promise<void> {
  const a = remoteRel(from);
  const b = remoteRel(to);
  if (!a || !b) throw new Error(`路径不在项目内：${a ? to : from}`);
  const parent = posix.dirname(b);
  if (parent !== '.') await fs.mkdir(parent);
  await fs.rename(a, b);
}

/** 远程没有回收站：直接删，不能恢复 */
export async function deleteRemoteEntry(fs: GuardedFs, rel: string): Promise<void> {
  const clean = remoteRel(rel);
  if (!clean) throw new Error(`路径不在项目内：${rel}`);
  await fs.remove(clean);
}

/** 读一个文件的全部字节（图片预览、PDF）；超过上限或不是普通文件时抛错 */
export async function readRemoteBytes(fs: GuardedFs, rel: string, maxBytes: number = MAX_PDF_BYTES): Promise<Uint8Array> {
  const clean = await locate(fs, rel);
  const s = await fs.stat(clean);
  if (!s || s.type !== 'file') throw new RemoteMissingError(rel);
  if (s.size > maxBytes) throw new Error(`文件超过 ${Math.round(maxBytes / 1024 / 1024)} MB，无法预览`);
  return fs.readBytes(clean);
}

export async function readRemotePdf(fs: GuardedFs, rel: string): Promise<Uint8Array> {
  if (!/\.pdf$/i.test(rel)) throw new Error(`不是 PDF 文件：${rel}`);
  const clean = await locate(fs, rel);
  const s = await fs.stat(clean);
  if (!s || s.type !== 'file') throw new RemoteMissingError(rel);
  if (s.size > MAX_PDF_BYTES) throw new Error(`PDF 超过 ${MAX_PDF_BYTES / 1024 / 1024} MB，无法预览`);
  return fs.readBytes(clean);
}

export async function previewRemoteDocument(fs: GuardedFs, rel: string): Promise<DocumentPreview> {
  const clean = await locate(fs, rel);
  return previewDocument(
    rel,
    async () => (await fs.stat(clean))?.size ?? 0,
    () => fs.readBytes(clean),
  );
}

const SEARCH_MAX_FILES = 20_000;
const SEARCH_CACHE_MS = 30_000;

const depth = (p: string): number => p.replace(/\/$/, '').split('/').length;

/**
 * 文件名搜索（@ 引用）。本机是每次现走一遍目录；远程走一遍要一次往返、几万个文件要传回来，
 * 而用户是一个字一个字敲的，所以清单按项目留一小会儿，打分在本机做。
 */
export class RemoteFileSearch {
  private readonly lists = new Map<string, { at: number; paths: Promise<string[]> }>();

  constructor(private readonly now: () => number = Date.now) {}

  /** key 区分项目（位置串）。文件有变化时调 invalidate */
  async search(key: string, fs: GuardedFs, query: string, limit = 50): Promise<string[]> {
    const q = query.toLowerCase().replace(/\\/g, '/');
    const results: Array<{ path: string; score: number }> = [];
    for (const path of await this.list(key, fs)) {
      const bare = path.endsWith('/') ? path.slice(0, -1) : path;
      // 目录不带 / 计分才能拿到「命中最后一段」的加分；用户输入以 / 结尾时再按带 / 的形式匹配
      const score = fuzzyScore(bare.toLowerCase(), q) ?? (path.endsWith('/') ? fuzzyScore(path.toLowerCase(), q) : null);
      if (score !== null) results.push({ path, score });
    }
    return results
      .sort((a, b) => a.score - b.score || depth(a.path) - depth(b.path) || a.path.length - b.path.length)
      .slice(0, limit)
      .map((r) => r.path);
  }

  invalidate(key: string): void {
    this.lists.delete(key);
  }

  private list(key: string, fs: GuardedFs): Promise<string[]> {
    const hit = this.lists.get(key);
    if (hit && this.now() - hit.at < SEARCH_CACHE_MS) return hit.paths;
    const paths = fs.glob('**/*', { limit: SEARCH_MAX_FILES, dot: true }).then((files) => {
      // glob 只给文件；目录从文件路径推出来（空目录搜不到，引用它也没有意义）
      const dirs = new Set<string>();
      for (const f of files) {
        for (let d = posix.dirname(f); d !== '.' && !dirs.has(d); d = posix.dirname(d)) dirs.add(d);
      }
      return [...[...dirs].map((d) => `${d}/`), ...files];
    });
    this.lists.set(key, { at: this.now(), paths });
    // 失败的不留：下一次搜索重新取
    paths.catch(() => this.lists.get(key)?.paths === paths && this.lists.delete(key));
    return paths;
  }
}

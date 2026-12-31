import { promises as fsp } from 'node:fs';
import path from 'node:path';
import { glob as tinyglob } from 'tinyglobby';
import { PathViolationError, type DirEntry, type FileStat, type GuardedFs } from '@huaye/shared';
import { defaultSensitivePaths, isWithin, realpathNearest, realRoots, samePath, toSlash, touchesForeignHost } from './path-guard';

export const DEFAULT_GLOB_IGNORES = ['node_modules', '.git', 'dist', 'out', 'build', '.next', 'coverage'];

export interface GuardedFsOptions {
  /** 相对路径的基准目录 */
  cwd: string;
  /** 可读根目录；空数组表示读取不限制（敏感目录仍然禁止） */
  readRoots: string[];
  /** 可写根目录；空数组表示禁止一切写入。可写根目录同时可读。 */
  writeRoots: string[];
  /** 删除时移入回收站（由 Electron 主进程注入 shell.trashItem），未提供则直接删除 */
  trash?: (absPath: string) => Promise<void>;
  /** glob 额外忽略的目录名或模式 */
  ignore?: string[];
  /** 额外禁止访问的路径（绝对路径） */
  denyPaths?: string[];
  /** 敏感目录基于此家目录计算，默认 os.homedir()（测试用） */
  homeDir?: string;
}

function errCode(e: unknown): string | undefined {
  return typeof e === 'object' && e !== null && 'code' in e ? String((e as { code: unknown }).code) : undefined;
}

function toIgnorePattern(entry: string): string {
  const s = toSlash(entry);
  return s.includes('/') || s.includes('*') ? s : `**/${s}/**`;
}

class GuardedFsImpl implements GuardedFs {
  readonly cwd: string;
  private readonly sensitive: string[];

  constructor(private readonly opts: GuardedFsOptions) {
    this.cwd = path.resolve(opts.cwd);
    this.sensitive = [...defaultSensitivePaths(opts.homeDir), ...(opts.denyPaths ?? [])];
  }

  async resolve(p: string, mode: 'read' | 'write'): Promise<string> {
    if (typeof p !== 'string' || p.length === 0) throw new PathViolationError(String(p), '路径不能为空');
    if (p.includes('\0')) throw new PathViolationError(p, '路径包含非法字符');
    const abs = path.resolve(this.cwd, p);
    // 读取不限制范围时也拦：路径来自模型，Windows 一碰 \\主机\共享 就会把登录凭据发给那台主机
    if (await touchesForeignHost(abs, [this.cwd, ...this.opts.readRoots, ...this.opts.writeRoots])) {
      throw new PathViolationError(p, `不能访问其他主机上的网络路径：${p}`);
    }
    const real = await realpathNearest(abs);

    const realSensitive = await realRoots(this.sensitive);
    if (this.sensitive.some((s) => isWithin(abs, s)) || realSensitive.some((s) => isWithin(real, s))) {
      throw new PathViolationError(p, `禁止访问敏感目录：${p}`);
    }

    const roots = mode === 'write' ? this.opts.writeRoots : this.opts.readRoots.length > 0 ? [...this.opts.readRoots, ...this.opts.writeRoots] : null;
    if (roots !== null) {
      const allowed = await realRoots(roots);
      if (!allowed.some((r) => isWithin(real, r))) {
        throw new PathViolationError(p, `路径不在允许${mode === 'write' ? '写入' : '读取'}的范围内：${p}`);
      }
    }
    return real;
  }

  async readText(p: string): Promise<string> {
    return fsp.readFile(await this.resolve(p, 'read'), 'utf8');
  }

  async readBytes(p: string): Promise<Uint8Array> {
    const buf = await fsp.readFile(await this.resolve(p, 'read'));
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  }

  async writeText(p: string, content: string): Promise<void> {
    const abs = await this.resolve(p, 'write');
    await fsp.mkdir(path.dirname(abs), { recursive: true });
    await fsp.writeFile(abs, content, 'utf8');
  }

  async writeBytes(p: string, data: Uint8Array): Promise<void> {
    const abs = await this.resolve(p, 'write');
    await fsp.mkdir(path.dirname(abs), { recursive: true });
    await fsp.writeFile(abs, data);
  }

  async stat(p: string): Promise<FileStat | null> {
    const abs = await this.resolve(p, 'read');
    try {
      const st = await fsp.stat(abs);
      return { type: st.isDirectory() ? 'dir' : 'file', size: st.size, mtimeMs: st.mtimeMs };
    } catch (e) {
      if (errCode(e) === 'ENOENT' || errCode(e) === 'ENOTDIR') return null;
      throw e;
    }
  }

  async list(dir: string): Promise<DirEntry[]> {
    const abs = await this.resolve(dir, 'read');
    const entries = await fsp.readdir(abs, { withFileTypes: true });
    const out: DirEntry[] = [];
    for (const e of entries) {
      let type: DirEntry['type'] = e.isDirectory() ? 'dir' : 'file';
      if (e.isSymbolicLink()) {
        const st = await fsp.stat(path.join(abs, e.name)).catch(() => null);
        type = st?.isDirectory() ? 'dir' : 'file';
      }
      out.push({ name: e.name, type });
    }
    return out.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  }

  async mkdir(dir: string): Promise<void> {
    await fsp.mkdir(await this.resolve(dir, 'write'), { recursive: true });
  }

  private async assertNotRoot(abs: string, p: string): Promise<void> {
    const roots = await realRoots([...this.opts.writeRoots, ...this.opts.readRoots, this.cwd]);
    if (roots.some((r) => samePath(r, abs))) throw new PathViolationError(p, `不允许删除或移动根目录：${p}`);
  }

  async remove(p: string): Promise<void> {
    const abs = await this.resolve(p, 'write');
    await this.assertNotRoot(abs, p);
    // 先确认存在，保证 trash / rm 行为一致（不存在时抛 ENOENT）
    await fsp.lstat(abs);
    if (this.opts.trash) await this.opts.trash(abs);
    else await fsp.rm(abs, { recursive: true, force: false });
  }

  async rename(from: string, to: string): Promise<void> {
    const src = await this.resolve(from, 'write');
    const dst = await this.resolve(to, 'write');
    await this.assertNotRoot(src, from);
    await fsp.mkdir(path.dirname(dst), { recursive: true });
    try {
      await fsp.rename(src, dst);
    } catch (e) {
      if (errCode(e) !== 'EXDEV') throw e;
      // 跨盘符 / 跨设备时 rename 不可用，退化为复制 + 删除
      await fsp.cp(src, dst, { recursive: true, errorOnExist: true, force: false });
      await fsp.rm(src, { recursive: true, force: true });
    }
  }

  async glob(pattern: string | string[], opts: { cwd?: string; limit?: number; dot?: boolean } = {}): Promise<string[]> {
    const base = await this.resolve(opts.cwd ?? this.cwd, 'read');
    const patterns = (Array.isArray(pattern) ? pattern : [pattern]).map((p) => (process.platform === 'win32' ? toSlash(p) : p));
    for (const p of patterns) {
      if (path.isAbsolute(p) || /^[a-zA-Z]:/.test(p) || /(^|\/)\.\.(\/|$)/.test(p)) {
        throw new PathViolationError(p, `glob 模式不能是绝对路径或包含 ..，请改用 cwd 参数：${p}`);
      }
    }
    if (patterns.length === 0) return [];
    const ignore = [...DEFAULT_GLOB_IGNORES, ...(this.opts.ignore ?? [])].map(toIgnorePattern);
    const results = await tinyglob(patterns, {
      cwd: base,
      ignore,
      dot: opts.dot ?? false,
      onlyFiles: true,
      followSymbolicLinks: false,
      expandDirectories: false,
      caseSensitiveMatch: process.platform !== 'win32',
    });
    const filtered = results
      .map(toSlash)
      .filter((rel) => !this.sensitive.some((s) => isWithin(path.join(base, rel), s)))
      .sort();
    return opts.limit !== undefined && opts.limit >= 0 ? filtered.slice(0, opts.limit) : filtered;
  }
}

export function createGuardedFs(opts: GuardedFsOptions): GuardedFs {
  return new GuardedFsImpl(opts);
}

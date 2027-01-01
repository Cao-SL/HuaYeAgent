import { randomBytes } from 'node:crypto';
import { posix } from 'node:path';
import picomatch from 'picomatch';
import { PathViolationError, type DirEntry, type FileStat, type GuardedFs } from '@huaye/shared';
import { DEFAULT_GLOB_IGNORES } from '../guarded-fs';
import { RemoteFsError } from './frame';
import { LINE_BREAKS, quoteLineArg } from './quote';
import { remoteContext, type RemoteContext } from './script';
import type { RemoteCallOptions, RemoteSession } from './session';

export interface RemoteFsOptions {
  session: RemoteSession;
  /** 远程的绝对路径 */
  cwd: string;
  /** 空数组 = 读取不限制（敏感目录仍然禁止） */
  readRoots: string[];
  /** 空数组 = 禁止一切写入。可写根目录同时可读 */
  writeRoots: string[];
  /** 远程用户的主目录，敏感目录据它计算 */
  home: string;
  /** glob 额外忽略的目录名或模式 */
  ignore?: string[];
  /** 额外禁止访问的远程路径（绝对路径） */
  denyPaths?: string[];
  /**
   * 同上，但按不分大小写比较，只看路径的写法。给 WSL 里挂载的 Windows 盘用：
   * 那里的文件名不分大小写，而远程的检查是区分的，换个大小写就绕过去了。
   */
  denyPathsIgnoreCase?: string[];
}

/** 一行请求里 base64 的长度是它的 4/3，即 32000 字符。取 3 的倍数，每块各自编码后可以直接拼接 */
const WRITE_CHUNK_BYTES = 24_000;
/** 一行里最多放多少字节的路径 */
const MAX_ARGS_BYTES = 32_000;
/** readMany 一次回应里文件内容的总量上限：太大的回应要整个放进内存，还要经过 base64 */
const READ_MANY_BUDGET = 4 * 1024 * 1024;
/** glob 工具会接着对每个结果调 stat；缓存只为省掉这一轮往返，时间短到不影响「文件被别的程序改了」的判断 */
const STAT_CACHE_MS = 5000;

/** 与 path-guard.ts 的 defaultSensitivePaths 里非 Windows 的部分相同，按远程的主目录计算 */
export function remoteSensitivePaths(home: string): string[] {
  const names = [
    '.ssh',
    '.aws',
    '.gnupg',
    '.azure',
    '.kube',
    '.docker/config.json',
    '.config/gcloud',
    '.netrc',
    '.git-credentials',
    '.pgpass',
    '.password-store',
    '.local/share/keyrings',
    '.mozilla',
    '.config/google-chrome',
    '.config/chromium',
    '.config/BraveSoftware',
    '.config/microsoft-edge',
    'Library/Keychains',
    'Library/Cookies',
    'Library/Safari',
    'Library/Application Support/Google/Chrome',
    'Library/Application Support/Firefox',
    'Library/Application Support/Microsoft Edge',
  ];
  return [...names.map((n) => posix.join(home, n)), '/etc/shadow', '/etc/sudoers'];
}

/** 相对路径会被 path 按本机的当前目录补全，在 Windows 上得到的是带盘符的路径，所以一律要求绝对路径 */
function absoluteRemotePath(p: string, what: string): string {
  if (!posix.isAbsolute(p)) throw new Error(`${what}必须是远程的绝对路径：${p}`);
  const s = posix.normalize(p);
  return s.length > 1 && s.endsWith('/') ? s.slice(0, -1) : s;
}

export function isWithinRemote(child: string, parent: string): boolean {
  return child === parent || child.startsWith(parent === '/' ? '/' : `${parent}/`);
}

const ERROR_TEXT: Record<string, string> = {
  ENOENT: '文件或目录不存在',
  EACCES: '没有权限',
  ENOTDIR: '不是目录',
  EISDIR: '是一个目录',
  EEXIST: '已存在',
  ENOTEMPTY: '目标目录不是空的',
  ENOSPC: '磁盘空间不足',
  EROFS: '文件系统是只读的',
  ELOOP: '符号链接层级过深或指向无法处理的路径',
};

function toIgnorePattern(entry: string): string {
  return entry.includes('/') || entry.includes('*') ? entry : `**/${entry}/**`;
}

/** 与 tinyglobby 对模式的规范化一致：去掉结尾的 /，折叠 ./ 和重复的 / */
function normalizePattern(p: string): string {
  return posix.normalize(p.endsWith('/') ? p.slice(0, -1) : p);
}

export interface GlobPlan {
  match: (rel: string) => boolean;
  /** find 的参数：把一定不会有结果的目录剪掉，只影响快慢，不影响结果 */
  prune: string[];
}

/** 匹配语义照搬本机 tinyglobby 的调用：同一个 picomatch、同样的选项、! 开头的当忽略 */
export function planGlob(patterns: string[], ignores: string[], dot: boolean): GlobPlan {
  const match: string[] = [];
  const ignore = ignores.map(toIgnorePattern).map(normalizePattern);
  for (const p of patterns) {
    if (!p) continue;
    if (p[0] !== '!' || p[1] === '(') match.push(normalizePattern(p));
    else if (p[1] !== '!' || p[2] === '(') ignore.push(normalizePattern(p.slice(1)));
  }
  const options = { dot, posix: true };
  const isMatch = picomatch(match, options);
  const isIgnored = picomatch(ignore, options);
  const ignoredDirs = new Map<string, boolean>();
  const inIgnoredDir = (rel: string): boolean => {
    const dir = posix.dirname(rel);
    if (dir === '.') return false;
    let hit = ignoredDirs.get(dir);
    if (hit === undefined) {
      hit = isIgnored(dir) || inIgnoredDir(dir);
      ignoredDirs.set(dir, hit);
    }
    return hit;
  };

  const tests: string[][] = ignores.filter((n) => /^[\w.@-]+$/.test(n)).map((n) => ['-name', n]);
  // 没有哪一段写明要匹配点开头的名字时，点开头的目录里不会有结果（.venv、.cache 之类可能很大）
  if (!dot && !match.some((p) => /(?:^|[/{,(|[!\\])\./.test(p))) tests.push(['-name', '.?*']);
  // 模式里没有 ** 时层数是固定的，更深的目录不用进
  if (match.length > 0 && !match.some((p) => p.includes('**') || /[{(]/.test(p))) {
    const depth = Math.max(...match.map((p) => p.split('/').length));
    tests.push(['-path', `.${'/*'.repeat(depth)}`]);
  }
  const prune = tests.length > 0 ? ['(', '-type', 'd', '(', ...tests.flatMap((t, i) => (i === 0 ? t : ['-o', ...t])), ')', '-prune', ')', '-o'] : [];
  return { match: (rel) => isMatch(rel) && !isIgnored(rel) && !inIgnoredDir(rel), prune };
}

/** 「大小 修改时间 路径」，修改时间是秒，可能带小数 */
function parseStatLine(line: string): { size: number; mtimeMs: number; name: string } | null {
  const m = /^(\d+) (-?\d+(?:\.\d+)?) ([\s\S]*)$/.exec(line);
  return m ? { size: Number(m[1]), mtimeMs: Number(m[2]) * 1000, name: m[3]! } : null;
}

class RemoteFs implements GuardedFs {
  readonly cwd: string;
  private readonly session: RemoteSession;
  private readonly sensitive: string[];
  private readonly sensitiveIgnoreCase: string[];
  private readonly context: RemoteContext;
  private readonly ignores: string[];
  private readonly statCache = new Map<string, FileStat>();
  private statCacheUntil = 0;
  /** 每次改动加一：查找途中发生的改动也要让随后写进缓存的结果作废 */
  private generation = 0;

  constructor(opts: RemoteFsOptions) {
    this.session = opts.session;
    this.cwd = absoluteRemotePath(opts.cwd, '工作目录');
    const roots = (list: string[]) => list.map((r) => absoluteRemotePath(r, '根目录'));
    const read = roots(opts.readRoots);
    const write = roots(opts.writeRoots);
    this.sensitive = [...remoteSensitivePaths(absoluteRemotePath(opts.home, '主目录')), ...(opts.denyPaths ?? []).map((p) => absoluteRemotePath(p, '禁止访问的路径'))];
    this.sensitiveIgnoreCase = (opts.denyPathsIgnoreCase ?? []).map((p) => absoluteRemotePath(p, '禁止访问的路径').toLowerCase());
    // 这些路径同时按普通规则登记：经符号链接绕过去的由远程的检查拦住
    this.sensitive.push(...(opts.denyPathsIgnoreCase ?? []).map((p) => absoluteRemotePath(p, '禁止访问的路径')));
    this.ignores = [...DEFAULT_GLOB_IGNORES, ...(opts.ignore ?? [])];
    this.context = remoteContext({
      sensitive: this.sensitive,
      read: read.length > 0 ? [...read, ...write] : null,
      write,
      roots: [...write, ...read, this.cwd],
    });
  }

  /** 按写法能判断的先在本机拦下；真实路径的检查在远程，和操作同一个请求 */
  private lexical(p: string): string {
    if (typeof p !== 'string' || p.length === 0) throw new PathViolationError(String(p), '路径不能为空');
    if (LINE_BREAKS.test(p)) throw new PathViolationError(p, '路径包含非法字符');
    const abs = posix.resolve(this.cwd, p);
    if (this.sensitive.some((s) => isWithinRemote(abs, s))) throw new PathViolationError(p, `禁止访问敏感目录：${p}`);
    const lower = abs.toLowerCase();
    if (this.sensitiveIgnoreCase.some((s) => isWithinRemote(lower, s))) throw new PathViolationError(p, `禁止访问敏感目录：${p}`);
    return abs;
  }

  private async call(fn: string, p: string, args: string[], opts: RemoteCallOptions = {}): Promise<Buffer> {
    try {
      return await this.session.call(fn, [this.context.id, ...args], { ...opts, context: this.context });
    } catch (e) {
      throw this.translate(e, p);
    }
  }

  private translate(e: unknown, p: string): unknown {
    if (!(e instanceof RemoteFsError)) return e;
    if (e.code === 'EVIOLATION') {
      if (e.message === 'sensitive') return new PathViolationError(p, `禁止访问敏感目录：${p}`);
      return new PathViolationError(p, `路径不在允许${e.message === 'w' ? '写入' : '读取'}的范围内：${p}`);
    }
    if (e.code === 'EROOT') return new PathViolationError(p, `不允许删除或移动根目录：${p}`);
    const text = ERROR_TEXT[e.code] ?? e.message;
    return new RemoteFsError(e.code, `${e.code}: ${text}，${p}`);
  }

  async resolve(p: string, mode: 'read' | 'write'): Promise<string> {
    return (await this.call('hy_resolve', p, [mode === 'write' ? 'w' : 'r', this.lexical(p)])).toString('utf8');
  }

  async readBytes(p: string): Promise<Uint8Array> {
    const buf = await this.call('hy_read', p, [this.lexical(p)]);
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  }

  async readText(p: string): Promise<string> {
    return (await this.call('hy_read', p, [this.lexical(p)])).toString('utf8');
  }

  /**
   * 一次往返读一批文件。内容之间用这次请求随机生成的分隔行隔开，所以不依赖事先量好的大小：
   * 量完到读之间文件变了也不会错位。
   */
  async readMany(paths: string[], opts: { maxBytes: number }): Promise<Array<{ path: string; text: string | null }>> {
    const results: Array<{ path: string; text: string | null }> = [];
    const send: string[] = [];
    let bytes = 0;
    for (const p of paths) {
      let abs: string;
      try {
        abs = this.lexical(p);
      } catch {
        // 不允许访问的直接算跳过；为了保持「按顺序返回前面若干个」，它后面的留到下一次
        if (send.length > 0) break;
        results.push({ path: p, text: null });
        continue;
      }
      const size = Buffer.byteLength(quoteLineArg(abs)) + 1;
      if (send.length > 0 && bytes + size > MAX_ARGS_BYTES) break;
      send.push(abs);
      bytes += size;
      results.push({ path: p, text: null });
    }
    if (send.length === 0) return results;
    const first = results.length - send.length;
    const sep = randomBytes(24).toString('hex');
    const out = await this.call('hy_readmany', paths[first]!, [sep, String(Math.max(0, Math.floor(opts.maxBytes))), String(READ_MANY_BUDGET), ...send]);
    const needle = Buffer.from(`\n${sep} `);
    let at = out.indexOf(needle);
    let i = first;
    while (at >= 0 && i < results.length) {
      const status = String.fromCharCode(out[at + needle.length] ?? 0);
      const start = at + needle.length + 2;
      const next = out.indexOf(needle, start);
      // 总量到了上限：这个和后面的都没读，留给调用方下一次要
      if (status === 'm') break;
      if (status === 'f') results[i]!.text = out.toString('utf8', start, next < 0 ? out.length : next);
      i += 1;
      at = next;
    }
    return results.slice(0, Math.max(i, first + 1));
  }

  async writeText(p: string, content: string): Promise<void> {
    await this.writeBytes(p, Buffer.from(content, 'utf8'));
  }

  /** 先写到同目录的临时文件再改名：断线或空间不足时不会留下写了一半的文件 */
  async writeBytes(p: string, data: Uint8Array): Promise<void> {
    const abs = this.lexical(p);
    const buf = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
    const tmp = `.huaye-${randomBytes(8).toString('hex')}.tmp`;
    const before = [`hy_w0 ${this.context.id} ${quoteLineArg(abs)} ${tmp}`];
    for (let i = 0; i < buf.length; i += WRITE_CHUNK_BYTES) before.push(`hy_w1 ${buf.toString('base64', i, Math.min(buf.length, i + WRITE_CHUNK_BYTES))}`);
    await this.mutate(() => this.call('hy_w2', p, [abs], { before }));
  }

  async stat(p: string): Promise<FileStat | null> {
    const abs = this.lexical(p);
    const cached = Date.now() < this.statCacheUntil ? this.statCache.get(abs) : undefined;
    if (cached) return { ...cached };
    let text: string;
    try {
      text = (await this.call('hy_stat1', p, [abs])).toString('utf8');
    } catch (e) {
      if (e instanceof RemoteFsError && (e.code === 'ENOENT' || e.code === 'ENOTDIR')) return null;
      throw e;
    }
    const space = text.indexOf(' ');
    const st = parseStatLine(text.slice(space + 1));
    if (!st) throw new RemoteFsError('EIO', `远程的 stat 返回了无法识别的内容：${p}`);
    return { type: text.slice(0, space) === 'dir' ? 'dir' : 'file', size: st.size, mtimeMs: st.mtimeMs };
  }

  async list(dir: string): Promise<DirEntry[]> {
    const out = (await this.call('hy_list', dir, [this.lexical(dir)])).toString('utf8');
    return out
      .split('\0')
      .filter((e) => e.length > 1)
      .map((e): DirEntry => ({ name: e.slice(1), type: e[0] === 'd' ? 'dir' : 'file' }))
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  }

  async mkdir(dir: string): Promise<void> {
    const abs = this.lexical(dir);
    await this.mutate(() => this.call('hy_mkdir', dir, [abs]));
  }

  /** 远程没有回收站，直接删除 */
  async remove(p: string): Promise<void> {
    const abs = this.lexical(p);
    await this.mutate(() => this.call('hy_remove', p, [abs], { slow: true }));
  }

  async rename(from: string, to: string): Promise<void> {
    const src = this.lexical(from);
    const dst = this.lexical(to);
    await this.mutate(() => this.call('hy_rename', `${from} → ${to}`, [src, dst], { slow: true }));
  }

  private async mutate(run: () => Promise<unknown>): Promise<void> {
    this.invalidate();
    try {
      await run();
    } finally {
      this.invalidate();
    }
  }

  private invalidate(): void {
    this.generation += 1;
    this.statCache.clear();
    this.statCacheUntil = 0;
  }

  async glob(pattern: string | string[], opts: { cwd?: string; limit?: number; dot?: boolean } = {}): Promise<string[]> {
    const patterns = Array.isArray(pattern) ? pattern : [pattern];
    for (const p of patterns) {
      if (posix.isAbsolute(p) || /^[a-zA-Z]:/.test(p) || /(^|\/)\.\.(\/|$)/.test(p)) {
        throw new PathViolationError(p, `glob 模式不能是绝对路径或包含 ..，请改用 cwd 参数：${p}`);
      }
    }
    const given = opts.cwd ?? this.cwd;
    const base = this.lexical(given);
    const plan = planGlob(patterns, this.ignores, opts.dot ?? false);
    const generation = this.generation;
    const out = (await this.call('hy_glob', given, [base, ...plan.prune], { slow: true })).toString('utf8');

    // 开头是起始目录的真实路径和敏感目录的真实路径，空的一项之后才是文件
    const headerEnd = out.indexOf('\0\0');
    const [real = base, ...realSensitive] = out.slice(0, headerEnd).split('\0');
    const blocked = (rel: string): boolean =>
      this.sensitive.some((s) => isWithinRemote(posix.join(base, rel), s)) ||
      realSensitive.some((s) => isWithinRemote(posix.join(real, rel), s)) ||
      this.sensitiveIgnoreCase.some((s) => isWithinRemote(posix.join(base, rel).toLowerCase(), s) || isWithinRemote(posix.join(real, rel).toLowerCase(), s));
    const files = out
      .slice(headerEnd + 2)
      .split('\0')
      .filter(Boolean)
      .map((f) => f.slice(2))
      // 名字里有换行的文件用这个接口的其他方法也访问不了，不列出来
      .filter((rel) => !LINE_BREAKS.test(rel) && plan.match(rel) && !blocked(rel))
      .sort();
    const result = opts.limit !== undefined && opts.limit >= 0 ? files.slice(0, opts.limit) : files;
    await this.prefetchStats(given, base, real, result, generation);
    return result;
  }

  private async prefetchStats(given: string, base: string, real: string, files: string[], generation: number): Promise<void> {
    const found = new Map<string, FileStat>();
    for (const batch of batches(files.map((f) => `./${f}`))) {
      const out = (await this.call('hy_stats', given, [base, ...batch])).toString('utf8');
      for (const line of out.split('\n')) {
        const st = parseStatLine(line);
        if (!st) continue;
        const entry: FileStat = { type: 'file', size: st.size, mtimeMs: st.mtimeMs };
        found.set(posix.join(base, st.name), entry);
        found.set(posix.join(real, st.name), entry);
      }
    }
    if (this.generation !== generation) return;
    this.statCache.clear();
    for (const [k, v] of found) this.statCache.set(k, v);
    this.statCacheUntil = Date.now() + STAT_CACHE_MS;
  }
}

function* batches(args: string[]): Generator<string[]> {
  let batch: string[] = [];
  let bytes = 0;
  for (const a of args) {
    const size = Buffer.byteLength(quoteLineArg(a)) + 1;
    if (batch.length > 0 && bytes + size > MAX_ARGS_BYTES) {
      yield batch;
      batch = [];
      bytes = 0;
    }
    batch.push(a);
    bytes += size;
  }
  if (batch.length > 0) yield batch;
}

export function createRemoteFs(opts: RemoteFsOptions): GuardedFs {
  return new RemoteFs(opts);
}

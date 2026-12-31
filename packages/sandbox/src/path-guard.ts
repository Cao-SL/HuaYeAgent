import { promises as fsp } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** Windows 与 macOS（默认 APFS）大小写不敏感 */
export const CASE_INSENSITIVE = process.platform === 'win32' || process.platform === 'darwin';

function norm(p: string): string {
  let s = path.resolve(p).replace(/\\/g, '/');
  if (s.length > 1 && s.endsWith('/') && !/^[a-zA-Z]:\/$/.test(s)) s = s.slice(0, -1);
  return CASE_INSENSITIVE ? s.toLowerCase() : s;
}

export function isWithin(child: string, parent: string): boolean {
  const c = norm(child);
  const p = norm(parent);
  if (c === p) return true;
  return c.startsWith(p.endsWith('/') ? p : `${p}/`);
}

export function samePath(a: string, b: string): boolean {
  return norm(a) === norm(b);
}

function errCode(e: unknown): string | undefined {
  return typeof e === 'object' && e !== null && 'code' in e ? String((e as { code: unknown }).code) : undefined;
}

/**
 * realpath 的「不存在也能用」版本：对最近存在的祖先做 realpath，再拼上尚不存在的部分。
 * 悬空符号链接会被跟随到目标，防止 `link -> /outside/new-file` 这类写入逃逸。
 */
export async function realpathNearest(p: string, depth = 0): Promise<string> {
  const abs = path.resolve(p);
  if (depth > 32) throw new Error(`符号链接层级过深：${p}`);
  const rest: string[] = [];
  let cur = abs;
  for (;;) {
    try {
      const real = await fsp.realpath(cur);
      return rest.length > 0 ? path.join(real, ...rest.reverse()) : real;
    } catch (e) {
      const code = errCode(e);
      if (code !== 'ENOENT' && code !== 'ENOTDIR') throw e;
      const st = await fsp.lstat(cur).catch(() => null);
      if (st?.isSymbolicLink()) {
        const target = await fsp.readlink(cur);
        const resolved = path.resolve(path.dirname(cur), target);
        return realpathNearest(rest.length > 0 ? path.join(resolved, ...[...rest].reverse()) : resolved, depth + 1);
      }
      const parent = path.dirname(cur);
      if (parent === cur) return abs;
      rest.push(path.basename(cur));
      cur = parent;
    }
  }
}

/**
 * 沙箱侧的敏感目录清单（与 @huaye/permissions 的黑名单各自实现，形成两道防线）。
 */
export function defaultSensitivePaths(homeDir: string = os.homedir()): string[] {
  const h = (...p: string[]) => path.join(homeDir, ...p);
  const list = [
    h('.ssh'),
    h('.aws'),
    h('.gnupg'),
    h('.azure'),
    h('.kube'),
    h('.docker', 'config.json'),
    h('.config', 'gcloud'),
    h('.netrc'),
    h('.git-credentials'),
    h('.pgpass'),
    h('.password-store'),
    h('.local', 'share', 'keyrings'),
    h('.mozilla'),
    h('.config', 'google-chrome'),
    h('.config', 'chromium'),
    h('.config', 'BraveSoftware'),
    h('.config', 'microsoft-edge'),
    h('Library', 'Keychains'),
    h('Library', 'Cookies'),
    h('Library', 'Safari'),
    h('Library', 'Application Support', 'Google', 'Chrome'),
    h('Library', 'Application Support', 'Firefox'),
    h('Library', 'Application Support', 'Microsoft Edge'),
  ];
  if (process.platform === 'win32') {
    list.push(
      h('AppData', 'Local', 'Google', 'Chrome', 'User Data'),
      h('AppData', 'Local', 'Microsoft', 'Edge', 'User Data'),
      h('AppData', 'Local', 'BraveSoftware'),
      h('AppData', 'Roaming', 'Mozilla', 'Firefox'),
      h('AppData', 'Local', 'Microsoft', 'Credentials'),
      h('AppData', 'Roaming', 'Microsoft', 'Credentials'),
      h('AppData', 'Roaming', 'Microsoft', 'Protect'),
    );
  } else {
    list.push('/etc/shadow', '/etc/sudoers');
  }
  return list;
}

/**
 * Windows 上 \\主机\共享\… 这类路径一碰（哪怕只是解析真实路径）就会连接那台主机，并带上当前用户的登录凭据。
 * 路径来自模型，可能是被网页或文件里的内容诱导出来的，所以只认「允许的根目录自己就在上面」的共享；
 * \\?\、\\.\ 这类设备写法也一并算在内。返回 true 时调用方不应解析、也不应访问这个路径。
 * p 和 platform 只为了能在别的系统上测试。
 */
export function isForeignNetworkPath(abs: string, roots: readonly string[], p: Pick<typeof path, 'parse'> = path, platform: string = process.platform): boolean {
  if (platform !== 'win32') return false;
  const volume = (s: string): string => p.parse(s).root.replace(/[\\/]+$/, '').replace(/\//g, '\\').toLowerCase();
  const own = volume(abs);
  if (!own.startsWith('\\\\')) return false;
  return !roots.some((r) => volume(r) === own);
}

/**
 * 预先 realpath 的根目录集合。根目录可能尚不存在（如产物目录），所以用 realpathNearest，
 * 并且每次检查时都重新计算 —— 代价很小，换来根目录被替换为链接时不会用到过期结果。
 */
export async function realRoots(roots: string[]): Promise<string[]> {
  return Promise.all(roots.map((r) => realpathNearest(r)));
}

/**
 * 路径是否在「允许的根目录都不在上面」的主机上。必须在解析真实路径之前问：解析本身就会连接那台主机。
 * 根目录是用户自己配置的，解析它们没有这个问题；项目在映射的盘符上时，根的真实路径才是 \\主机\共享 的写法，所以两种写法都认。
 */
export async function touchesForeignHost(p: string, roots: readonly string[]): Promise<boolean> {
  const abs = path.resolve(p);
  if (!isForeignNetworkPath(abs, [])) return false;
  return isForeignNetworkPath(abs, [...roots, ...(await realRoots([...roots]))]);
}

export function toSlash(p: string): string {
  return p.replace(/\\/g, '/');
}

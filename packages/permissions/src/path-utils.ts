import os from 'node:os';
import path from 'node:path';

/**
 * 平台相关的路径环境。权限判定是纯函数，不访问文件系统，
 * 因此平台与家目录作为参数注入，便于在任一系统上测试 Windows / POSIX 行为。
 */
export interface PathEnv {
  platform: NodeJS.Platform;
  homeDir: string;
  api: path.PlatformPath;
  /** Windows 与 macOS（默认 APFS）文件系统大小写不敏感 */
  caseInsensitive: boolean;
}

export interface PathEnvOptions {
  platform?: NodeJS.Platform;
  homeDir?: string;
}

export function createPathEnv(opts: PathEnvOptions = {}): PathEnv {
  const platform = opts.platform ?? process.platform;
  const api = platform === 'win32' ? path.win32 : path.posix;
  const homeDir = api.resolve(opts.homeDir ?? os.homedir());
  return { platform, homeDir, api, caseInsensitive: platform === 'win32' || platform === 'darwin' };
}

export function toSlash(p: string): string {
  return p.replace(/\\/g, '/');
}

/** 绝对化 + `/` 分隔 + 去尾部分隔符（保留根），大小写不敏感平台统一小写，用于比较。 */
export function normalizeForCompare(env: PathEnv, p: string): string {
  let s = toSlash(env.api.resolve(p));
  if (s.length > 1 && s.endsWith('/') && !/^[a-zA-Z]:\/$/.test(s)) s = s.slice(0, -1);
  return env.caseInsensitive ? s.toLowerCase() : s;
}

export function isWithin(env: PathEnv, child: string, parent: string): boolean {
  const c = normalizeForCompare(env, child);
  const p = normalizeForCompare(env, parent);
  if (c === p) return true;
  const prefix = p.endsWith('/') ? p : `${p}/`;
  return c.startsWith(prefix);
}

export function samePath(env: PathEnv, a: string, b: string): boolean {
  return normalizeForCompare(env, a) === normalizeForCompare(env, b);
}

/** 是否为文件系统根：`/`、`C:\`。 */
export function isFsRoot(env: PathEnv, p: string): boolean {
  const resolved = env.api.resolve(p);
  return env.api.parse(resolved).root === resolved || toSlash(resolved) === '/';
}

/** 相对 base 的 `/` 分隔路径；不在 base 内时返回 null。 */
export function relativeInside(env: PathEnv, base: string, target: string): string | null {
  if (!isWithin(env, target, base)) return null;
  const rel = toSlash(env.api.relative(env.api.resolve(base), env.api.resolve(target)));
  return rel;
}

/**
 * 把命令行里的路径记号展开为绝对路径：`~`、`$HOME`、`${HOME}`、`$env:USERPROFILE`、`%USERPROFILE%`，
 * 以及 Git Bash / WSL 的盘符挂载写法 `/c/...`、`/mnt/c/...`（仅 Windows）。
 * cwd 为 null 时相对路径以家目录为基准（保守：纯对话场景下 shell 默认在家目录）。
 */
export function expandCommandPath(env: PathEnv, token: string, cwd: string | null): string {
  let t = token;
  const homeVar = /^(~|\$HOME|\$\{HOME\}|\$env:USERPROFILE|\$env:HOME|%USERPROFILE%|%HOMEPATH%)(?=$|[\\/])/i;
  const m = homeVar.exec(t);
  if (m) t = env.homeDir + t.slice(m[0].length);
  if (env.platform === 'win32') {
    const mount = /^\/(?:mnt\/)?([a-zA-Z])(?=$|\/)/.exec(t);
    if (mount) t =`${mount[1]!.toUpperCase()}:/${t.slice(mount[0].length)}`;
  }
  if (env.platform === 'win32' && /^[a-zA-Z]:$/.test(t)) t = `${t}\\`;
  return env.api.resolve(cwd ?? env.homeDir, t);
}

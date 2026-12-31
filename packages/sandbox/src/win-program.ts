import { existsSync } from 'node:fs';
import path from 'node:path';

/**
 * Windows 启动不带目录的程序名时会先找工作目录，项目里放一个同名程序就会被执行。
 * 所以这个包启动的程序都先换成绝对路径。
 */

/** 「\x」「C:x」也取决于当前盘符和目录，不算绝对路径 */
const ABSOLUTE = /^(?:[a-z]:[\\/]|[\\/]{2})/i;

/** 环境变量名在 Windows 上不分大小写，但展开过的普通对象分 */
export function getEnv(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const key = Object.keys(env).find((k) => k.toUpperCase() === name.toUpperCase());
  return key === undefined ? undefined : env[key];
}

/** PATH 里的目录，去掉最终会落到当前目录的相对条目 */
export function absolutePathDirs(env: NodeJS.ProcessEnv): string[] {
  return (getEnv(env, 'PATH') ?? '')
    .split(';')
    .map((d) => d.trim().replace(/^"(.*)"$/, '$1'))
    .filter((d) => ABSOLUTE.test(d));
}

/** 系统自带程序的绝对路径，relative 相对 System32；不检查是否存在，启动时自然会报找不到 */
export function system32(relative: string, env: NodeJS.ProcessEnv = process.env): string {
  const root = getEnv(env, 'SystemRoot') ?? '';
  return path.win32.join(ABSOLUTE.test(root) ? root : 'C:\\Windows', 'System32', relative);
}

export interface ResolveProgramOptions {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  exists?: (p: string) => boolean;
}

/** 把程序名（不含 .exe）换成 PATH 里的绝对路径；已经带目录的原样返回 */
export function resolveProgram(name: string, opts: ResolveProgramOptions = {}): string {
  if ((opts.platform ?? process.platform) !== 'win32' || /[\\/]/.test(name)) return name;
  const exists = opts.exists ?? existsSync;
  const file = absolutePathDirs(opts.env ?? process.env)
    .map((dir) => path.win32.join(dir, `${name}.exe`))
    .find((p) => exists(p));
  if (!file) throw Object.assign(new Error(`spawn ${name} ENOENT`), { code: 'ENOENT' });
  return file;
}

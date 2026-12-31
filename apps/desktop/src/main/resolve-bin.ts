import { existsSync, statSync } from 'node:fs';
import path from 'node:path';

/**
 * execFile 不经过 shell，只能直接启动这两种；.cmd / .bat 会抛 EINVAL。
 * 系统自己按名字查找时也只认它们，所以 PATH 里排在前面的同名批处理要跳过，继续往后找。
 */
const LAUNCHABLE = ['.COM', '.EXE'];

const cache = new Map<string, { key: string; file: string }>();

/** 「\x」「C:x」也取决于当前盘符和目录，不算绝对路径 */
const ABSOLUTE = /^(?:[a-z]:[\\/]|[\\/]{2})/i;

const isFile = (p: string): boolean => statSync(p, { throwIfNoEntry: false })?.isFile() ?? false;

/** 环境变量名在 Windows 上不分大小写，但展开过的普通对象分 */
function envValue(env: NodeJS.ProcessEnv, name: string): string {
  return Object.entries(env).find(([k]) => k.toUpperCase() === name)?.[1] ?? '';
}

/** PATH 里的目录。空条目、「.」和其他相对路径最终都会落到某个当前目录，所以不要 */
export function absolutePathDirs(pathVar: string): string[] {
  return pathVar.split(';').map((d) => d.trim().replace(/^"(.*)"$/, '$1')).filter((d) => ABSOLUTE.test(d));
}

/** 与 execFile 找不到程序时的错误同形，调用方按 code 判断「没安装」的代码不用改 */
export function notFound(name: string): NodeJS.ErrnoException {
  return Object.assign(new Error(`spawn ${name} ENOENT`), { code: 'ENOENT', syscall: `spawn ${name}`, path: name });
}

/**
 * 把程序名换成 PATH 里的绝对路径。
 * Windows 启动不带路径的程序名时，会先在工作目录里找：在用户打开的项目里运行 git / gh，
 * 等于允许项目自带一个 git.exe 来代替它。所以在项目目录里启动的程序都要先经过这里。
 */
export function resolveBin(name: string, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  if (platform !== 'win32') return name;
  const pathVar = envValue(env, 'PATH');
  const pathExt = envValue(env, 'PATHEXT');
  const key = `${pathVar}\n${pathExt}`;
  const hit = cache.get(name);
  // 程序可能在应用运行期间被卸载或换了位置
  if (hit?.key === key && existsSync(hit.file)) return hit.file;

  const listed = pathExt.split(';').map((e) => e.trim().toUpperCase()).filter((e) => LAUNCHABLE.includes(e));
  const exts = listed.length ? listed : LAUNCHABLE;
  for (const dir of absolutePathDirs(pathVar)) {
    for (const ext of exts) {
      const file = path.win32.join(dir, name + ext.toLowerCase());
      if (isFile(file)) {
        cache.set(name, { key, file });
        return file;
      }
    }
  }
  throw notFound(name);
}

/**
 * Windows 自带的程序，relative 相对 System32。
 * env 必须是应用自己的环境：合并过项目配置的那份里，SystemRoot 可能指向项目里的目录。
 */
export function systemBin(relative: string, env: NodeJS.ProcessEnv = process.env, exists: (p: string) => boolean = isFile): string {
  const root = envValue(env, 'SYSTEMROOT');
  if (ABSOLUTE.test(root)) {
    const file = path.win32.join(root, 'System32', relative);
    if (exists(file)) return file;
  }
  return resolveBin(path.win32.parse(relative).name, env, 'win32');
}

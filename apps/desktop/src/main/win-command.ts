import { existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { absolutePathDirs, notFound, systemBin } from './resolve-bin';

export interface ResolvedCommand {
  file: string;
  args: string[];
  /** 参数已经按 cmd.exe 的规则写好，spawn 不要再加引号 */
  verbatim?: boolean;
}

const isFile = (p: string) => existsSync(p) && statSync(p).isFile();

function envValue(env: Record<string, string | undefined>, name: string): string | undefined {
  const key = Object.keys(env).find((k) => k.toUpperCase() === name);
  return key ? env[key] : undefined;
}

/** 按 PATH 和 PATHEXT 找可执行文件，不看当前目录；带目录的写法相对 cwd */
function locate(command: string, cwd: string, env: Record<string, string | undefined>): string | null {
  const exts = (envValue(env, 'PATHEXT') ?? '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean);
  const dirs = /[\\/]/.test(command) ? [cwd] : absolutePathDirs(envValue(env, 'PATH') ?? '');
  // 没写后缀时先补后缀再找：npm 旁边就有一个给 Git Bash 用的同名脚本，Windows 运行不了它
  const names = path.win32.extname(command) ? [command, ...exts.map((e) => command + e)] : exts.map((e) => command + e);
  for (const dir of dirs) {
    for (const name of names) {
      const p = path.resolve(dir, name);
      if (isFile(p)) return p;
    }
  }
  return null;
}

const META = /([()\][%!^"`<>&|;, *?])/g;

/** 与 cross-spawn 相同的转义。批处理里的 %* 会让参数再被解析一遍，所以要转义两次 */
function escapeArg(arg: string): string {
  const quoted = `"${arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, '$1$1')}"`;
  return quoted.replace(META, '^$1').replace(META, '^$1');
}

/**
 * Windows 上 npm、pnpm 这类命令其实是 .cmd 批处理，不能直接启动，要经过 cmd.exe。
 * 不用 spawn 的 shell: true：它不转义参数，配置里的 & | 会变成另一条命令。
 * env 里有项目 launch.json 写的变量，COMSPEC 可能被它改掉，所以 cmd.exe 的位置只按 systemEnv（应用自己的环境）找。
 */
export function resolveWindowsCommand(command: string, args: string[], cwd: string, env: Record<string, string | undefined>, systemEnv: NodeJS.ProcessEnv = process.env): ResolvedCommand | null {
  const file = locate(command, cwd, env);
  if (!file) return null;
  if (!/\.(cmd|bat)$/i.test(file)) return { file, args };
  const line = [file.replace(META, '^$1'), ...args.map(escapeArg)].join(' ');
  return { file: systemBin('cmd.exe', systemEnv), args: ['/d', '/s', '/c', `"${line}"`], verbatim: true };
}

/**
 * 把不带目录的命令名换成绝对路径，批处理也算。
 * 交给 cross-spawn 启动的命令要先经过这里：它在 Windows 上会先找应用的当前目录，从项目目录启动应用时那就是项目。
 */
export function absoluteCommand(command: string, env: Record<string, string | undefined>, platform: NodeJS.Platform = process.platform): string {
  if (platform !== 'win32' || /[\\/]/.test(command)) return command;
  const file = locate(command.replace(/"/g, ''), '', env);
  if (!file) throw notFound(command);
  return file;
}

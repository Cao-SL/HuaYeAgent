import type { ActionDescriptor } from '@huaye/shared';
import { commandName, stripWrappers } from './command-analysis';
import { createPathEnv, relativeInside, toSlash, type PathEnvOptions } from './path-utils';
import { parseShell } from './shell-parse';

/** 这些命令的第二个词后面紧跟的才是真正的动作（npm run build、python -m pytest） */
const RUNNER_SUBCOMMANDS: Record<string, string[]> = {
  npm: ['run', 'run-script', 'exec'],
  pnpm: ['run', 'exec', 'dlx'],
  yarn: ['run', 'dlx'],
  bun: ['run', 'x'],
  python: ['-m'],
  python3: ['-m'],
  py: ['-m'],
  dotnet: ['tool'],
};

/** 只给出命令名就等于放行任意代码的解释器 —— 这种情况只建议精确匹配 */
const INTERPRETERS = new Set(['node', 'python', 'python3', 'py', 'bash', 'sh', 'zsh', 'pwsh', 'powershell', 'cmd', 'ruby', 'perl', 'deno', 'bun', 'npx', 'php', 'eval']);

function isPathLike(t: string): boolean {
  return /[\\/]/.test(t) || /\.[A-Za-z0-9]{1,5}$/.test(t) || t.includes('=') || /^["'$`]/.test(t);
}

function suggestShell(command: string): string {
  const seg = parseShell(command).segments[0];
  if (!seg) return `Shell(${command.trim()})`;
  const argv = stripWrappers(seg.argv).argv;
  const first = argv[0];
  if (!first) return `Shell(${seg.raw})`;
  const name = commandName(first);
  const take = RUNNER_SUBCOMMANDS[name]?.includes(argv[1] ?? '') ? 3 : 2;
  const words: string[] = [first];
  for (const w of argv.slice(1, take)) {
    if (isPathLike(w)) break;
    words.push(w);
  }
  if (words.length === 1 && INTERPRETERS.has(name)) return `Shell(${seg.raw})`;
  return `Shell(${words.join(' ')}*)`;
}

function dirPattern(abs: string, projectRoot: string | null, opts: PathEnvOptions, isDirTarget: boolean): string {
  const env = createPathEnv(opts);
  const rel = projectRoot ? relativeInside(env, projectRoot, abs) : null;
  if (rel !== null) {
    if (rel === '' || isDirTarget) return rel === '' ? '**' : `${rel}/**`;
    const dir = toSlash(env.api.dirname(rel));
    return dir === '.' ? rel : `${dir}/**`;
  }
  const absDir = toSlash(isDirTarget ? env.api.resolve(abs) : env.api.dirname(env.api.resolve(abs)));
  return `${absDir.replace(/\/$/, '')}/**`;
}

/**
 * 为审批弹窗的「总是允许」生成规则模式：
 *  - 命令：取前两个词（npm run / python -m 类取三个）+ `*`，如 `Shell(npm run build*)`
 *  - 写文件：目录级 `Write(src/**)`；项目根下的文件精确到文件名
 *  - 读文件：同上 `Read(...)`
 *  - 网络：`Network(host)`
 *  - 其他：`Tool(工具名)`
 * 多个子命令时以第一个子命令为准，其余子命令仍按各自规则判定。
 */
export function suggestPattern(action: ActionDescriptor, projectRoot: string | null, opts: PathEnvOptions = {}): string {
  if (action.command !== undefined && action.command.trim()) return suggestShell(action.command);
  const first = action.paths?.[0];
  if ((action.kind === 'write' || action.kind === 'read') && first) {
    const prefix = action.kind === 'write' ? 'Write' : 'Read';
    return `${prefix}(${dirPattern(first, projectRoot, opts, false)})`;
  }
  const host = action.hosts?.[0];
  if (action.kind === 'network' && host) return `Network(${host.replace(/^[a-z]+:\/\//i, '').replace(/[/:].*$/, '')})`;
  return `Tool(${action.tool})`;
}

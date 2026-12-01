import { execFile } from 'node:child_process';

/**
 * 从 Finder / Dock 启动的 macOS 应用不会经过用户的登录 shell，PATH 只有 /usr/bin:/bin:/usr/sbin:/sbin，
 * Homebrew、nvm、pyenv 装的 node / git / python 全都找不到，Agent 命令、终端和 stdio MCP 服务都会失败。
 * 这里用登录交互 shell 跑一次自身（ELECTRON_RUN_AS_NODE）把环境以 JSON 打印出来，再合并进当前进程。
 */

const MARK = '__HUAYE_ENV__';

export interface LoginEnvOptions {
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
  /** 当前可执行文件（Electron 以 node 模式运行它来打印环境） */
  execPath: string;
  timeoutMs?: number;
  run?: (file: string, args: string[], env: NodeJS.ProcessEnv, timeoutMs: number) => Promise<string>;
}

/** 从 shell 输出中取出标记之间的 JSON；rc 文件打印的欢迎语、nvm 提示等都在标记之外 */
export function parseEnvOutput(out: string): Record<string, string> | null {
  const start = out.indexOf(MARK);
  const end = out.lastIndexOf(MARK);
  if (start < 0 || end <= start) return null;
  try {
    const parsed: unknown = JSON.parse(out.slice(start + MARK.length, end));
    if (!parsed || typeof parsed !== 'object') return null;
    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed)) if (typeof v === 'string') env[k] = v;
    return env;
  } catch {
    return null;
  }
}

/** 登录环境的 PATH 在前（用户期望的优先级），原有 PATH 中缺少的目录补在后面 */
export function mergePath(login: string | undefined, current: string | undefined): string | undefined {
  if (!login) return current;
  const dirs = login.split(':').filter(Boolean);
  for (const d of (current ?? '').split(':')) if (d && !dirs.includes(d)) dirs.push(d);
  return dirs.join(':');
}

/** 只补充缺失的变量并合并 PATH，不覆盖已有值：命令行启动或测试时传入的环境优先 */
export function mergeLoginEnv(current: NodeJS.ProcessEnv, login: Record<string, string>): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = { ...current };
  for (const [k, v] of Object.entries(login)) {
    // 这些变量描述的是那次 shell 子进程自身，不属于用户环境
    if (k === 'ELECTRON_RUN_AS_NODE' || k === '_' || k === 'SHLVL' || k === 'PWD' || k === 'OLDPWD') continue;
    if (out[k] === undefined) out[k] = v;
  }
  out.PATH = mergePath(login.PATH, current.PATH);
  return out;
}

const defaultRun: NonNullable<LoginEnvOptions['run']> = (file, args, env, timeoutMs) =>
  new Promise((resolve, reject) => {
    execFile(
      file,
      args,
      { env, timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024, encoding: 'utf8' },
      (err, stdout) => {
        if (err) reject(err);
        else resolve(stdout);
      },
    );
  });

/** 读取登录 shell 的环境；Windows 不需要（GUI 进程本来就继承完整用户环境），失败或超时返回 null */
export async function readLoginShellEnv(o: LoginEnvOptions): Promise<Record<string, string> | null> {
  if (o.platform === 'win32') return null;
  const shell = o.env.SHELL || (o.platform === 'darwin' ? '/bin/zsh' : '/bin/bash');
  const script = `process.stdout.write(${JSON.stringify(MARK)}+JSON.stringify(process.env)+${JSON.stringify(MARK)})`;
  const cmd = `'${o.execPath.replace(/'/g, `'\\''`)}' -e '${script.replace(/'/g, `'\\''`)}'`;
  try {
    const out = await (o.run ?? defaultRun)(
      shell,
      ['-ilc', cmd],
      { ...o.env, ELECTRON_RUN_AS_NODE: '1' },
      o.timeoutMs ?? 5000,
    );
    return parseEnvOutput(out);
  } catch {
    return null;
  }
}

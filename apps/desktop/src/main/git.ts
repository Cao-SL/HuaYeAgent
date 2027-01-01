import { execFile } from 'node:child_process';
import { shellQuote } from '@huaye/sandbox';
import type { SandboxExecutor } from '@huaye/shared';
import type { GitStatus } from '../shared/api';
import { resolveBin } from './resolve-bin';

/** 跑一条 git 命令，返回标准输出；非零退出时抛出标准错误里的文字 */
export type GitRun = (args: string[], input?: string) => Promise<string>;

/** 在哪里跑 git：本机的目录，或者一个跑法（远程项目，见 remoteGit） */
export type GitWhere = string | GitRun;

const runner = (where: GitWhere): GitRun => (typeof where === 'string' ? (args, input) => git(where, args, input) : where);

const MAX_OUTPUT = 20 * 1024 * 1024;

/**
 * 远程跑的 git 自己答了「不行」（fatal，退出码 128），不是连接出了问题。
 * 只认 128：ssh 连不上是 255，wsl.exe 启动失败、远程没装 git（127）是别的数，这些都不能当成 git 的回答
 */
const gitAnswered = (e: unknown): boolean => (e as { exitCode?: unknown } | null)?.exitCode === 128;

const NOT_A_REPO = /not a git repository|must be run in a work tree/i;

/**
 * 在远程项目里跑 git：经远程的执行器，每条命令是一次新的连接。
 * 参数逐个加单引号，不经过任何一层的解释；要从标准输入读的内容（提交说明）用 printf 送进去。
 */
export function remoteGit(exec: SandboxExecutor, root: string): GitRun {
  return async (args, input) => {
    const command = `${input === undefined ? '' : `printf '%s' ${shellQuote(input)} | `}git ${args.map(shellQuote).join(' ')}`;
    let out = '';
    let err = '';
    let exit: { code: number | null; timedOut?: boolean; truncated?: boolean } = { code: null };
    // LANGUAGE 只管提示文字用哪种语言，不动字符集：钩子里的程序照常按对方的设置处理中文
    const opts = { cwd: root, timeoutMs: 60_000, network: true, maxOutputBytes: MAX_OUTPUT, env: { GIT_TERMINAL_PROMPT: '0', LANGUAGE: 'en' } };
    for await (const ev of exec.run(command, opts, new AbortController().signal)) {
      if (ev.type === 'stdout') out += ev.data;
      else if (ev.type === 'stderr') err += ev.data;
      else exit = ev;
    }
    if (exit.timedOut) throw new Error('git timed out');
    if (exit.code !== 0) {
      const e = new Error(err.trim() || out.trim() || `git exited with code ${exit.code}`);
      throw typeof exit.code === 'number' ? Object.assign(e, { exitCode: exit.code }) : e;
    }
    // 截断的输出解析出来是错的（状态、文件内容），不如报错
    if (exit.truncated) throw new Error('git output is too large');
    return out;
  };
}

function git(cwd: string, args: string[], input?: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      resolveBin('git'),
      args,
      { cwd, maxBuffer: MAX_OUTPUT, windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C.UTF-8' } },
      (err, stdout, stderr) => {
        if (err) reject(new Error(stderr.trim() || err.message));
        else resolve(stdout);
      },
    );
    if (input !== undefined) {
      child.stdin?.end(input);
    }
  });
}

export async function isGitRepo(where: GitWhere): Promise<boolean> {
  try {
    return (await runner(where)(['rev-parse', '--is-inside-work-tree'])).trim() === 'true';
  } catch {
    return false;
  }
}

export async function gitStatus(where: GitWhere): Promise<GitStatus> {
  const run = runner(where);
  let out: string;
  try {
    // 只是看状态，不去抢索引的锁：界面随时会刷新，不能和正在进行的暂存、提交撞上
    out = await run(['--no-optional-locks', '-c', 'core.quotepath=false', 'status', '--porcelain=v1', '-b', '-z', '--untracked-files=all']);
  } catch (e) {
    // 直接取状态，失败了才分辨「不是仓库」和真的出错：远程项目里每条命令是一次连接，平时省掉一次
    if (NOT_A_REPO.test(e instanceof Error ? e.message : '')) return { isRepo: false, files: [] };
    if (typeof where === 'string') {
      if (!(await isGitRepo(run))) return { isRepo: false, files: [] };
      throw e;
    }
    // 远程：连不上不能说成「不是仓库」（界面会给出「初始化」）。只有 git 自己答了「不在工作区里」才算
    const inside = await run(['rev-parse', '--is-inside-work-tree']).then(
      (o) => o.trim() === 'true',
      (err: unknown) => (gitAnswered(err) ? false : Promise.reject(err)),
    );
    if (!inside) return { isRepo: false, files: [] };
    throw e;
  }
  const parts = out.split('\0').filter(Boolean);
  const status: GitStatus = { isRepo: true, files: [] };
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i]!;
    if (p.startsWith('## ')) {
      const m = p.match(/^## (?:No commits yet on )?([^.\s]+)(?:\.\.\.\S+)?(?: \[(?:ahead (\d+))?(?:, )?(?:behind (\d+))?\])?/);
      if (m) {
        status.branch = m[1];
        status.ahead = m[2] ? Number(m[2]) : 0;
        status.behind = m[3] ? Number(m[3]) : 0;
      }
      continue;
    }
    const index = p[0]!;
    const worktree = p[1]!;
    const path = p.slice(3);
    status.files.push({ path, index, worktree });
    // 重命名项后面跟着原路径
    if (index === 'R' || index === 'C') i++;
  }
  return status;
}

export async function gitShow(where: GitWhere, rev: string, path: string): Promise<string> {
  try {
    return await runner(where)(['show', `${rev}:${path}`]);
  } catch (e) {
    // 那个版本里没有这个文件是正常情况（新文件）。远程连不上则要报出来，不然对比会显示成整个文件新增
    if (typeof where !== 'string' && !gitAnswered(e)) throw e;
    return '';
  }
}

export async function gitStage(where: GitWhere, paths: string[]): Promise<void> {
  await runner(where)(['add', '--', ...paths]);
}

export async function gitUnstage(where: GitWhere, paths: string[]): Promise<void> {
  const run = runner(where);
  try {
    await run(['restore', '--staged', '--', ...paths]);
  } catch {
    // 尚无提交时 restore 不可用
    await run(['rm', '--cached', '-r', '--', ...paths]);
  }
}

export async function gitCommit(where: GitWhere, message: string): Promise<void> {
  await runner(where)(['commit', '-F', '-'], message);
}

export async function gitBranches(where: GitWhere): Promise<{ current: string; all: string[] }> {
  const out = await runner(where)(['branch', '--format=%(HEAD) %(refname:short)']);
  let current = '';
  const all: string[] = [];
  for (const line of out.split('\n').filter(Boolean)) {
    const name = line.slice(2);
    if (line.startsWith('*')) current = name;
    all.push(name);
  }
  return { current, all };
}

export async function gitCheckout(where: GitWhere, branch: string): Promise<void> {
  const run = runner(where);
  const { all } = await gitBranches(run);
  if (all.includes(branch)) await run(['checkout', branch]);
  else await run(['checkout', '-b', branch]);
}

export async function gitInit(where: GitWhere): Promise<void> {
  await runner(where)(['init']);
}

/** 会话开始时给模型的 git 快照：分支、改动文件、最近提交。非仓库或出错时返回 undefined */
export async function gitSnapshot(where: GitWhere): Promise<string | undefined> {
  const run = runner(where);
  try {
    // 不先问「是不是仓库」：不是的话 status 自己会失败，远程项目里少一次连接
    const [status, log] = await Promise.all([
      run(['--no-optional-locks', '-c', 'core.quotepath=false', 'status', '-sb', '--untracked-files=normal']),
      run(['log', '--oneline', '-5']).catch(() => ''),
    ]);
    const lines = status.trimEnd().split('\n');
    const shown = lines.slice(0, 40).join('\n') + (lines.length > 40 ? `\n…（另有 ${lines.length - 40} 项）` : '');
    return `${shown}${log.trim() ? `\n\n最近提交：\n${log.trim()}` : ''}`;
  } catch {
    return undefined;
  }
}

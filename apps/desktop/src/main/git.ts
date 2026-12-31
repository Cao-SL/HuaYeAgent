import { execFile } from 'node:child_process';
import type { GitStatus } from '../shared/api';
import { resolveBin } from './resolve-bin';

function git(cwd: string, args: string[], input?: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      resolveBin('git'),
      args,
      { cwd, maxBuffer: 20 * 1024 * 1024, windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C.UTF-8' } },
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

export async function isGitRepo(cwd: string): Promise<boolean> {
  try {
    return (await git(cwd, ['rev-parse', '--is-inside-work-tree'])).trim() === 'true';
  } catch {
    return false;
  }
}

export async function gitStatus(cwd: string): Promise<GitStatus> {
  if (!(await isGitRepo(cwd))) return { isRepo: false, files: [] };
  const out = await git(cwd, ['-c', 'core.quotepath=false', 'status', '--porcelain=v1', '-b', '-z', '--untracked-files=all']);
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

export async function gitShow(cwd: string, rev: string, path: string): Promise<string> {
  try {
    return await git(cwd, ['show', `${rev}:${path}`]);
  } catch {
    return '';
  }
}

export async function gitStage(cwd: string, paths: string[]): Promise<void> {
  await git(cwd, ['add', '--', ...paths]);
}

export async function gitUnstage(cwd: string, paths: string[]): Promise<void> {
  try {
    await git(cwd, ['restore', '--staged', '--', ...paths]);
  } catch {
    // 尚无提交时 restore 不可用
    await git(cwd, ['rm', '--cached', '-r', '--', ...paths]);
  }
}

export async function gitCommit(cwd: string, message: string): Promise<void> {
  await git(cwd, ['commit', '-F', '-'], message);
}

export async function gitBranches(cwd: string): Promise<{ current: string; all: string[] }> {
  const out = await git(cwd, ['branch', '--format=%(HEAD) %(refname:short)']);
  let current = '';
  const all: string[] = [];
  for (const line of out.split('\n').filter(Boolean)) {
    const name = line.slice(2);
    if (line.startsWith('*')) current = name;
    all.push(name);
  }
  return { current, all };
}

export async function gitCheckout(cwd: string, branch: string): Promise<void> {
  const { all } = await gitBranches(cwd);
  if (all.includes(branch)) await git(cwd, ['checkout', branch]);
  else await git(cwd, ['checkout', '-b', branch]);
}

export async function gitInit(cwd: string): Promise<void> {
  await git(cwd, ['init']);
}

/** 会话开始时给模型的 git 快照：分支、改动文件、最近提交。非仓库或出错时返回 undefined */
export async function gitSnapshot(cwd: string): Promise<string | undefined> {
  try {
    if (!(await isGitRepo(cwd))) return undefined;
    const [status, log] = await Promise.all([
      git(cwd, ['-c', 'core.quotepath=false', 'status', '-sb', '--untracked-files=normal']),
      git(cwd, ['log', '--oneline', '-5']).catch(() => ''),
    ]);
    const lines = status.trimEnd().split('\n');
    const shown = lines.slice(0, 40).join('\n') + (lines.length > 40 ? `\n…（另有 ${lines.length - 40} 项）` : '');
    return `${shown}${log.trim() ? `\n\n最近提交：\n${log.trim()}` : ''}`;
  } catch {
    return undefined;
  }
}

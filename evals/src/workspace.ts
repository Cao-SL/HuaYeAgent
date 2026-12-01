import { spawn } from 'node:child_process';
import { cp, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { sanitizeEnv } from '@huaye/sandbox';
import type { EvalTask } from './task';

/** 每次运行都用 fixture 的全新副本，放在系统临时目录：不污染仓库，也让不同 agent 之间互不影响。 */
export async function prepareWorkDir(task: EvalTask, agent: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), `huaye-eval-${task.id}-${agent}-`));
  await cp(task.fixtureDir, dir, { recursive: true });
  await initGitRepo(dir);
  return dir;
}

/**
 * 真实项目几乎都是 git 仓库，模型也习惯用 `git diff` / `git status` 自查；
 * 不建仓库会让模型在“不是 git 仓库”的报错上白白浪费步数，测出来的不是 harness 的问题。
 * 没装 git 时跳过。
 */
async function initGitRepo(dir: string): Promise<void> {
  const git = (args: string[]) =>
    runProcess('git', ['-c', 'user.name=eval', '-c', 'user.email=eval@localhost', '-c', 'core.autocrlf=false', ...args], {
      cwd: dir,
      timeoutMs: 30_000,
    });
  const init = await git(['init', '-q']);
  if (init.code !== 0) return;
  // 写进仓库配置：模型之后自己跑 git 时，全局 autocrlf 不应把 CRLF 用例的 diff 弄乱
  await git(['config', 'core.autocrlf', 'false']);
  await git(['add', '-A']);
  await git(['commit', '-q', '--no-verify', '-m', 'initial']);
}

export async function removeWorkDir(dir: string): Promise<void> {
  // Windows 上刚结束的子进程可能还占着文件句柄，重试几次
  await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}

export interface ProcessResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

export function runProcess(
  cmd: string,
  args: string[],
  opts: { cwd: string; env?: NodeJS.ProcessEnv; timeoutMs: number; input?: string; shell?: boolean },
): Promise<ProcessResult> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, {
      cwd: opts.cwd,
      env: opts.env ?? process.env,
      shell: opts.shell ?? false,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    child.stdout.setEncoding('utf8').on('data', (d: string) => (stdout += d));
    child.stderr.setEncoding('utf8').on('data', (d: string) => (stderr += d));
    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child.pid);
    }, opts.timeoutMs);
    child.on('error', (e) => {
      clearTimeout(timer);
      resolve({ code: null, stdout, stderr: stderr + String(e), timedOut });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr, timedOut });
    });
    child.stdin.end(opts.input ?? '');
  });
}

function killTree(pid: number | undefined): void {
  if (pid === undefined) return;
  if (process.platform === 'win32') {
    // shell:true 时 pid 是 cmd.exe，只杀它会留下孤儿进程
    spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
  } else {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // 进程已退出
    }
  }
}

export interface JudgeResult {
  pass: boolean;
  /** 判定脚本输出的尾部，失败时说明原因 */
  output: string;
}

export async function runJudge(task: EvalTask, workDir: string): Promise<JudgeResult> {
  // 判定会执行模型写出的代码，不能把密钥带进去
  const env = sanitizeEnv(process.env);
  const r = await runProcess(process.execPath, [task.judgePath], { cwd: workDir, env, timeoutMs: 120_000 });
  const output = `${r.stdout}${r.stderr}`.trim().slice(-2000);
  if (r.timedOut) return { pass: false, output: `判定脚本超时\n${output}` };
  return { pass: r.code === 0, output };
}

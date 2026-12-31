import { existsSync, promises as fsp } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PathViolationError, type ExecEvent, type ExecOptions } from '@huaye/shared';
import { sanitizeEnv } from './env';
import { HostRestrictedExecutor } from './host-executor';
import { detectShell } from './shell';

let tmp: string;
const shell = detectShell();
const posixShell = shell.kind !== 'powershell';
const isWin = process.platform === 'win32';

interface Collected {
  stdout: string;
  stderr: string;
  exit: Extract<ExecEvent, { type: 'exit' }>;
  events: ExecEvent[];
}

async function collect(iter: AsyncIterable<ExecEvent>, onEvent?: (e: ExecEvent) => void): Promise<Collected> {
  let stdout = '';
  let stderr = '';
  const events: ExecEvent[] = [];
  let exit: Collected['exit'] | undefined;
  for await (const e of iter) {
    events.push(e);
    onEvent?.(e);
    if (e.type === 'stdout') stdout += e.data;
    else if (e.type === 'stderr') stderr += e.data;
    else exit = e;
  }
  if (!exit) throw new Error('no exit event');
  return { stdout, stderr, exit, events };
}

beforeAll(async () => {
  tmp = await fsp.realpath(await fsp.mkdtemp(path.join(os.tmpdir(), 'huaye-exec-')));
  await fsp.mkdir(path.join(tmp, 'sub'), { recursive: true });
});

afterAll(async () => {
  await fsp.rm(tmp, { recursive: true, force: true });
});

const opts = (extra: Partial<ExecOptions> = {}): ExecOptions => ({ cwd: tmp, timeoutMs: 20_000, network: true, ...extra });
const exec = (extra: Partial<ConstructorParameters<typeof HostRestrictedExecutor>[0]> = {}) =>
  new HostRestrictedExecutor({ allowedRoots: [tmp], ...extra });

/** node 一行脚本（双引号包裹，内部只用单引号），bash 与 PowerShell 都能原样传递 */
const nodeEval = (js: string) => `node -e "${js}"`;

describe('detectShell', () => {
  it('Windows 优先 Git Bash', () => {
    const s = detectShell({
      platform: 'win32',
      env: { ProgramFiles: 'C:\\Program Files', PATH: 'C:\\Windows\\System32' },
      exists: (p) => p === 'C:\\Program Files\\Git\\bin\\bash.exe',
    });
    expect(s).toEqual({ kind: 'bash', path: 'C:\\Program Files\\Git\\bin\\bash.exe' });
  });
  it('Windows 从 PATH 找 bash，排除 WSL 启动器', () => {
    const s = detectShell({
      platform: 'win32',
      env: { Path: 'C:\\Windows\\System32;D:\\Tools\\Git\\cmd', SystemRoot: 'C:\\Windows' },
      exists: (p) => p === 'C:\\Windows\\System32\\bash.exe' || p === 'D:\\Tools\\Git\\bin\\bash.exe',
    });
    expect(s).toEqual({ kind: 'bash', path: 'D:\\Tools\\Git\\bin\\bash.exe' });
  });
  it('Windows 没有 Git Bash 时用 PowerShell', () => {
    const s = detectShell({
      platform: 'win32',
      env: { PATH: 'C:\\Windows\\System32', SystemRoot: 'C:\\Windows' },
      exists: (p) => p === 'C:\\Windows\\System32\\bash.exe' || p.endsWith('powershell.exe'),
    });
    expect(s).toEqual({ kind: 'powershell', path: 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe' });
  });
  it('POSIX 用 /bin/bash，否则 /bin/sh', () => {
    expect(detectShell({ platform: 'linux', exists: (p) => p === '/bin/bash' })).toEqual({ kind: 'bash', path: '/bin/bash' });
    expect(detectShell({ platform: 'darwin', exists: () => false })).toEqual({ kind: 'sh', path: '/bin/sh' });
  });
});

describe('sanitizeEnv', () => {
  it('删除疑似密钥，保留白名单，叠加固定值与 extra', () => {
    const env = sanitizeEnv(
      { PATH: '/bin', OPENAI_API_KEY: 'a', GITHUB_TOKEN: 'b', DB_PASSWORD: 'c', AWS_SECRET_ACCESS_KEY: 'd', GOOGLE_APPLICATION_CREDENTIALS: 'e', KEEP_TOKEN: 'k', HOME: '/h' },
      { allowlist: ['keep_token'], extra: { FOO: 'bar', CI: 'override' }, platform: 'linux' },
    );
    expect(env).toMatchObject({ PATH: '/bin', HOME: '/h', KEEP_TOKEN: 'k', FOO: 'bar', CI: 'override', NO_COLOR: '1', TERM: 'dumb', GIT_TERMINAL_PROMPT: '0', PAGER: 'cat' });
    for (const k of ['OPENAI_API_KEY', 'GITHUB_TOKEN', 'DB_PASSWORD', 'AWS_SECRET_ACCESS_KEY', 'GOOGLE_APPLICATION_CREDENTIALS']) {
      expect(env).not.toHaveProperty(k);
    }
  });
  it('Windows 下变量名大小写不敏感去重', () => {
    const env = sanitizeEnv({ Path: 'C:\\a' }, { extra: { PATH: 'C:\\b' }, platform: 'win32' });
    expect(Object.keys(env).filter((k) => k.toUpperCase() === 'PATH')).toEqual(['PATH']);
    expect(env.PATH).toBe('C:\\b');
  });
});

describe('HostRestrictedExecutor', () => {
  it('cwd 不在允许根目录内时拒绝', async () => {
    await expect(collect(exec().run('echo hi', opts({ cwd: os.tmpdir() }), new AbortController().signal))).rejects.toBeInstanceOf(PathViolationError);
    await expect(collect(exec({ allowedRoots: [] }).run('echo hi', opts(), new AbortController().signal))).rejects.toBeInstanceOf(PathViolationError);
  });

  it('子目录作为 cwd 允许', async () => {
    const r = await collect(exec().run(nodeEval("process.stdout.write(process.cwd())"), opts({ cwd: path.join(tmp, 'sub') }), new AbortController().signal));
    expect(r.stdout.toLowerCase()).toBe(path.join(tmp, 'sub').toLowerCase());
  });

  it.skipIf(!posixShell)('流式输出 stdout / stderr 与退出码', async () => {
    const r = await collect(exec().run('echo out; echo err 1>&2; exit 3', opts(), new AbortController().signal));
    expect(r.stdout).toBe('out\n');
    expect(r.stderr).toBe('err\n');
    expect(r.exit).toMatchObject({ type: 'exit', code: 3, timedOut: false, truncated: false });
  });

  it('输出按块流式到达（不是结束后一次性给出）', async () => {
    const cmd = nodeEval("let i=0;const t=setInterval(()=>{console.log('tick'+i);if(++i===3)clearInterval(t)},150)");
    const times: number[] = [];
    const start = Date.now();
    const r = await collect(exec().run(cmd, opts(), new AbortController().signal), (e) => {
      if (e.type === 'stdout') times.push(Date.now() - start);
    });
    expect(r.stdout.replace(/\r/g, '')).toBe('tick0\ntick1\ntick2\n');
    expect(times.length).toBeGreaterThanOrEqual(2);
    expect(times[times.length - 1]! - times[0]!).toBeGreaterThan(100);
  });

  it.skipIf(!posixShell)('中文输出与参数不乱码', async () => {
    const r = await collect(exec().run('echo 中文输出测试，你好', opts(), new AbortController().signal));
    expect(r.stdout).toBe('中文输出测试，你好\n');
  });

  it('子进程的 UTF-8 输出正确解码', async () => {
    const r = await collect(exec().run(nodeEval("process.stdout.write('\\u4f60\\u597d\\uff0c\\u4e16\\u754c')"), opts(), new AbortController().signal));
    expect(r.stdout).toBe('你好，世界');
  });

  it('stdin 关闭，读取 stdin 的命令不会挂住', async () => {
    const r = await collect(exec().run(nodeEval("process.stdin.resume();process.stdin.on('end',()=>console.log('eof'))"), opts({ timeoutMs: 10_000 }), new AbortController().signal));
    expect(r.exit.timedOut).toBe(false);
    expect(r.stdout.trim()).toBe('eof');
  });

  it('超时杀掉整个进程树', async () => {
    const marker = path.join(tmp, 'timeout-marker.txt');
    // node 是 shell 的子进程（后面还有 echo，shell 不会 exec 替换自己），确认孙进程也被杀
    const afterMarker = path.join(tmp, 'after-marker.txt');
    const cmd = `${nodeEval(`setTimeout(()=>require('fs').writeFileSync('timeout-marker.txt','x'),2000)`)}; ${nodeEval(
      `require('fs').writeFileSync('after-marker.txt','x')`,
    )}; echo after`;
    const start = Date.now();
    const r = await collect(exec().run(cmd, opts({ timeoutMs: 600 }), new AbortController().signal));
    expect(Date.now() - start).toBeLessThan(1900);
    expect(r.exit).toMatchObject({ code: null, signal: 'SIGKILL', timedOut: true });
    expect(r.stdout).not.toContain('after');
    await new Promise((res) => setTimeout(res, 2200));
    expect(existsSync(marker)).toBe(false);
    // shell 本身也被杀：后续命令不会执行
    expect(existsSync(afterMarker)).toBe(false);
  });

  it('AbortSignal 中止并杀进程树', async () => {
    const ac = new AbortController();
    const cmd = `${nodeEval("console.log('started');setInterval(()=>{},1000)")}; echo after`;
    const start = Date.now();
    const r = await collect(exec().run(cmd, opts(), ac.signal), (e) => {
      if (e.type === 'stdout' && e.data.includes('started')) ac.abort();
    });
    expect(Date.now() - start).toBeLessThan(10_000);
    expect(r.exit).toMatchObject({ code: null, signal: 'SIGKILL', timedOut: false });
  });

  it('已中止的 signal 不启动进程', async () => {
    const ac = new AbortController();
    ac.abort();
    const r = await collect(exec().run('echo should-not-run', opts(), ac.signal));
    expect(r.stdout).toBe('');
    expect(r.exit.code).toBeNull();
  });

  it('消费方提前退出时杀掉进程', async () => {
    const marker = path.join(tmp, 'break-marker.txt');
    const cmd = `${nodeEval(`console.log('go');setTimeout(()=>require('fs').writeFileSync('break-marker.txt','x'),1500)`)}; echo after`;
    for await (const e of exec().run(cmd, opts(), new AbortController().signal)) {
      if (e.type === 'stdout') break;
    }
    await new Promise((res) => setTimeout(res, 2000));
    expect(existsSync(marker)).toBe(false);
  });

  it.skipIf(!posixShell)('环境变量清洗', async () => {
    const e = exec({
      baseEnv: { ...process.env, MY_API_KEY: 'k1', GITHUB_TOKEN: 't1', SAFE_VAR: 'ok', KEEP_TOKEN: 'kept' },
      envAllowlist: ['KEEP_TOKEN'],
    });
    const r = await collect(
      e.run('echo "[$MY_API_KEY|$GITHUB_TOKEN|$SAFE_VAR|$KEEP_TOKEN|$EXTRA|$CI|$NO_COLOR|$TERM|$GIT_TERMINAL_PROMPT|$PAGER]"', opts({ env: { EXTRA: 'e' } }), new AbortController().signal),
    );
    expect(r.stdout.trim()).toBe('[||ok|kept|e|1|1|dumb|0|cat]');
  });

  it('超过 maxOutputBytes 截断并标记', async () => {
    const r = await collect(exec().run(nodeEval("process.stdout.write('x'.repeat(200000))"), opts({ maxOutputBytes: 1000 }), new AbortController().signal));
    expect(r.stdout.length).toBe(1000);
    expect(r.exit).toMatchObject({ code: 0, truncated: true });
  });

  it('命令不存在时以非零码退出', async () => {
    const r = await collect(exec().run('definitely-not-a-command-huaye', opts(), new AbortController().signal));
    expect(r.exit.code).not.toBe(0);
  });

  it.skipIf(!isWin)('PowerShell 后备：中文输出与退出码', async () => {
    const e = exec({ shell: { kind: 'powershell', path: 'powershell.exe' } });
    // CI 上 PowerShell 冷启动很慢：Windows arm64 的机器上出现过输出已经到了、20 秒内却没等到退出码。
    // 命令和用例的时限都放宽；比较整个退出信息，再失败时能看出是超时还是被结束
    const r = await collect(e.run("Write-Output '中文输出'; exit 4", opts({ timeoutMs: 60_000 }), new AbortController().signal));
    expect(r.stdout.replace(/\r/g, '')).toBe('中文输出\n');
    expect(r.exit).toMatchObject({ code: 4, timedOut: false });
  }, 90_000);
});

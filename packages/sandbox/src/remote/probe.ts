import { spawn as nodeSpawn } from 'node:child_process';
import { isValidWslDistro } from '@huaye/shared';
import { runProcess, type SpawnFn } from '../process-runner';
import { system32 } from '../win-program';
import { decodeClientOutput, RemoteConnectFailure, type RemoteConnectError } from './connect-error';
import { RemoteSession } from './session';
import type { RemoteTransport } from './transport';

export interface RemoteInfo {
  os: string;
  arch: string;
  home: string;
  shell: string;
  user: string;
  hostname: string;
  /** git --version 的输出，没装时没有这一项 */
  git?: string;
  /** 缺少的必需命令，空数组表示可以用 */
  missing: string[];
}

export interface ProbeOptions {
  timeoutMs?: number;
}

export type ProbeResult = { ok: true; info: RemoteInfo } | { ok: false; error: RemoteConnectError };

/** 在一条已有的会话上问远程的情况。连不上时抛 RemoteConnectFailure */
export async function readRemoteInfo(session: RemoteSession): Promise<RemoteInfo> {
  // 纯文本回应：远程缺 base64 时也要能问出缺什么
  const text = (await session.call('hy_info', [], { plain: true })).toString('utf8');
  const values = new Map<string, string>();
  for (const line of text.split('\n')) {
    const space = line.indexOf(' ');
    if (space > 0) values.set(line.slice(0, space), line.slice(space + 1).trim());
  }
  const get = (k: string): string => values.get(k) ?? '';
  const info: RemoteInfo = {
    os: get('os'),
    arch: get('arch'),
    home: get('home'),
    shell: get('shell'),
    user: get('user'),
    hostname: get('hostname'),
    missing: session.missingCommands,
  };
  const git = get('git');
  return git ? { ...info, git } : info;
}

/** 连一次远程，报告它的情况；连不上时给出归好类的原因。不会抛错 */
export async function probeRemote(transport: RemoteTransport, opts: ProbeOptions = {}): Promise<ProbeResult> {
  const session = new RemoteSession({ transport, connectTimeoutMs: opts.timeoutMs, requestTimeoutMs: opts.timeoutMs });
  try {
    return { ok: true, info: await readRemoteInfo(session) };
  } catch (e) {
    if (e instanceof RemoteConnectFailure) return { ok: false, error: e.connect };
    return { ok: false, error: { kind: 'unknown', detail: e instanceof Error ? e.message : String(e) } };
  } finally {
    await session.close();
  }
}

export interface ListWslDistrosOptions {
  timeoutMs?: number;
  platform?: NodeJS.Platform;
  /** 测试注入 */
  spawn?: SpawnFn;
}

/** 本机装了哪些 WSL 发行版。不是 Windows、或没装 WSL 时返回空数组 */
export async function listWslDistros(opts: ListWslDistrosOptions = {}): Promise<string[]> {
  if ((opts.platform ?? process.platform) !== 'win32') return [];
  const chunks: Buffer[] = [];
  let code: number | null = null;
  const spawn = opts.spawn ?? nodeSpawn;
  for await (const ev of runProcess({
    file: system32('wsl.exe'),
    args: ['-l', '-q'],
    spawnOptions: { env: { ...process.env, WSL_UTF8: '1' } },
    timeoutMs: opts.timeoutMs ?? 10_000,
    maxOutputBytes: 64 * 1024,
    signal: new AbortController().signal,
    // 旧版 wsl.exe 输出 UTF-16，而 runProcess 按 UTF-8 解码会丢内容，所以自己留一份原始字节
    spawn: (file, args, options) => {
      const child = spawn(file, args, options);
      child.stdout?.on('data', (b: Buffer) => chunks.push(b));
      return child;
    },
  })) {
    if (ev.type === 'exit') code = ev.code;
  }
  if (code !== 0) return [];
  // 名字不合规的发行版没法安全地当作启动参数，列出来也用不了；没装 WSL 时的提示文字也会在这里被滤掉
  return decodeClientOutput(Buffer.concat(chunks))
    .split('\n')
    .map((l) => l.trim())
    .filter(isValidWslDistro);
}

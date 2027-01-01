import type { RemoteTransport } from './transport';

export type RemoteConnectError = { kind: 'auth' | 'host-key' | 'unreachable' | 'no-client' | 'no-distro' | 'unknown'; detail: string };

/** 会话没建立起来。connect 是归好类的原因，界面据此给出不同的提示 */
export class RemoteConnectFailure extends Error {
  constructor(
    label: string,
    public readonly connect: RemoteConnectError,
  ) {
    super(`连接 ${label} 失败：${connect.detail}`);
    this.name = 'RemoteConnectFailure';
  }
}

const MAX_DETAIL = 2000;

/**
 * 解码 ssh / wsl.exe 自己的输出。旧版 wsl.exe 不认 WSL_UTF8，报错是 UTF-16LE：
 * 正常的 UTF-8 文本里不会有 NUL，而 UTF-16 的换行和空格一定带 NUL，以此区分。
 */
export function decodeClientOutput(buf: Uint8Array): string {
  const b = Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength);
  const text = b.includes(0) ? b.subarray(0, b.length - (b.length % 2)).toString('utf16le') : b.toString('utf8');
  return text.replace(/[\uFEFF\0]/g, '').replace(/\r\n?/g, '\n');
}

/** 顺序有意义：主机指纹不对时 ssh 也可能接着报 Permission denied */
const SSH_RULES: Array<[RegExp, RemoteConnectError['kind']]> = [
  [/Host key verification failed|REMOTE HOST IDENTIFICATION HAS CHANGED|No \S+ host key is known for/i, 'host-key'],
  [/Permission denied|Too many authentication failures|No more authentication methods|Authentication failed/i, 'auth'],
  [
    /Could not resolve hostname|connect to host|Connection (?:refused|timed out|reset|closed)|Operation timed out|No route to host|Network is unreachable|kex_exchange_identification|banner exchange|Broken pipe/i,
    'unreachable',
  ],
];

/** wsl.exe 的报错会随系统语言翻译，但错误代码不会，所以先认代码 */
const WSL_RULES: Array<[RegExp, RemoteConnectError['kind']]> = [
  [/WSL_E_(?:DEFAULT_)?DISTRO_NOT_FOUND|no distribution with the supplied name|no installed distributions|没有(?:具有|使用)?所提供名称的分发|没有已安装的分发/i, 'no-distro'],
  [/WSL_E_WSL_OPTIONAL_COMPONENT_REQUIRED|REGDB_E_CLASSNOTREG|Subsystem for Linux (?:is not|has not been) (?:installed|enabled)|(?:未|没有)安装适用于 ?Linux 的 ?Windows 子系统|wsl(?:\.exe)? --install/i, 'no-client'],
];

export function classifyConnectError(kind: RemoteTransport['kind'], output: string, exitCode: number | null = null): RemoteConnectError {
  const text = output.trim();
  const detail = text.length > MAX_DETAIL ? `…${text.slice(-MAX_DETAIL)}` : text;
  const rules = kind === 'ssh' ? SSH_RULES : kind === 'wsl' ? WSL_RULES : [];
  const hit = rules.find(([re]) => re.test(text));
  return { kind: hit?.[1] ?? 'unknown', detail: detail || (exitCode === null ? '远程的 shell 没有启动' : `远程的 shell 没有启动（退出码 ${exitCode}）`) };
}

/** 本机的 ssh / wsl.exe 没能启动 */
export function spawnFailure(kind: RemoteTransport['kind'], error: unknown): RemoteConnectError {
  const message = error instanceof Error ? error.message : String(error);
  if ((error as NodeJS.ErrnoException | null)?.code !== 'ENOENT') return { kind: 'unknown', detail: message };
  const client = kind === 'wsl' ? 'wsl.exe' : kind === 'ssh' ? 'ssh' : 'sh';
  return { kind: 'no-client', detail: `本机没有找到 ${client}` };
}

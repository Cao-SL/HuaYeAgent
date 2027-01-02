/**
 * 工具执行时可用的受控能力接口。实现位于 @huaye/sandbox，工具只依赖这些接口。
 */

export interface FileStat {
  type: 'file' | 'dir';
  size: number;
  mtimeMs: number;
}

export interface DirEntry {
  name: string;
  type: 'file' | 'dir';
}

/** 受路径约束的文件系统。路径可以是绝对路径或相对 cwd，越界时抛出 PathViolationError。 */
export interface GuardedFs {
  readonly cwd: string;
  /** 解析为绝对路径并做越界检查（mode 分别对照可读 / 可写根目录）。 */
  resolve(path: string, mode: 'read' | 'write'): Promise<string>;
  readText(path: string): Promise<string>;
  readBytes(path: string): Promise<Uint8Array>;
  writeText(path: string, content: string): Promise<void>;
  writeBytes(path: string, data: Uint8Array): Promise<void>;
  stat(path: string): Promise<FileStat | null>;
  list(dir: string): Promise<DirEntry[]>;
  mkdir(dir: string): Promise<void>;
  /** 删除：优先移到回收站 */
  remove(path: string): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  /** 返回相对 cwd（或 opts.cwd）的匹配路径（/ 分隔），默认忽略 node_modules、.git 等 */
  glob(pattern: string | string[], opts?: { cwd?: string; limit?: number; dot?: boolean }): Promise<string[]>;
  /**
   * 可选：一次读一批文本文件。每读一个文件都要一次往返的实现（远程）才提供，给 grep 这类要扫很多文件的工具用。
   * 按顺序返回 paths 里**前面若干个**的结果（至少一个，可能不是全部：一次返回的内容有总量上限），调用方从没返回的那个接着要。
   * text 为 null 表示这个文件跳过了：不存在、不是普通文件、超过 maxBytes、读不了或不允许访问。
   */
  readMany?(paths: string[], opts: { maxBytes: number }): Promise<Array<{ path: string; text: string | null }>>;
}

export type ExecEvent =
  | { type: 'stdout'; data: string }
  | { type: 'stderr'; data: string }
  | { type: 'exit'; code: number | null; signal?: string | null; timedOut?: boolean; truncated?: boolean };

export interface ExecOptions {
  cwd: string;
  env?: Record<string, string>;
  timeoutMs: number;
  /** 是否允许网络（仅 docker 级别可强制） */
  network: boolean;
  /** 输出总字节上限，超出后截断 */
  maxOutputBytes?: number;
}

/** 项目设置里可选的执行方式 */
export type SandboxLevel = 'host-restricted' | 'docker';

/** 执行器实际所在的位置。远程由项目的位置决定，不是用户在设置里选的，所以不并进 SandboxLevel */
export type ExecutorLevel = SandboxLevel | 'remote';

export interface SandboxExecutor {
  readonly level: ExecutorLevel;
  run(command: string, opts: ExecOptions, signal: AbortSignal): AsyncIterable<ExecEvent>;
}

export class PathViolationError extends Error {
  constructor(
    public readonly path: string,
    message?: string,
  ) {
    super(message ?? `路径不在允许范围内：${path}`);
    this.name = 'PathViolationError';
  }
}

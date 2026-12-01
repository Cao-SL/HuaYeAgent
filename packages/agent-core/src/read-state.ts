/**
 * 会话内的文件读取状态（ADR 0002 §3）。
 *
 * Edit / Write 依赖它实现两条护栏：没读过的文件不许改；读过之后被外部改动（用户、其他程序、
 * 模型自己跑的命令）也不许改，必须重新读。这样模型永远基于真实内容编辑，而不是凭记忆。
 * 状态由宿主按会话持有并通过 ToolContext 传入，工具本身无状态。
 */
export interface FileReadRecord {
  mtimeMs: number;
  size: number;
  /** 只读了一部分（offset/limit）；仍允许编辑，但错误提示里会提醒 */
  partial: boolean;
}

export type ReadCheck =
  | { ok: true; record: FileReadRecord }
  | { ok: false; reason: 'never_read' }
  | { ok: false; reason: 'modified'; record: FileReadRecord };

export class FileReadState {
  private readonly records = new Map<string, FileReadRecord>();

  /** Windows 路径大小写不敏感、分隔符不统一，统一成一个键 */
  static key(absPath: string): string {
    const p = absPath.replace(/\\/g, '/');
    return /^[a-zA-Z]:\//.test(p) ? p.toLowerCase() : p;
  }

  get(absPath: string): FileReadRecord | undefined {
    return this.records.get(FileReadState.key(absPath));
  }

  set(absPath: string, record: FileReadRecord): void {
    this.records.set(FileReadState.key(absPath), record);
  }

  delete(absPath: string): void {
    this.records.delete(FileReadState.key(absPath));
  }

  clear(): void {
    this.records.clear();
  }

  get size(): number {
    return this.records.size;
  }

  /** 对照文件当前的 stat 判断是否可以编辑 */
  check(absPath: string, current: { mtimeMs: number; size: number }): ReadCheck {
    const record = this.get(absPath);
    if (!record) return { ok: false, reason: 'never_read' };
    // mtime 精度在不同文件系统上不同（FAT 2 秒、部分网络盘取整），容差 1ms 足以避免浮点误差又不会漏判
    if (Math.abs(record.mtimeMs - current.mtimeMs) > 1 || record.size !== current.size) {
      return { ok: false, reason: 'modified', record };
    }
    return { ok: true, record };
  }
}

export interface Frame {
  /** 标记后面的文字：「ready …」或请求的序号 */
  tag: string;
  /** 上一个标记行之后、这个标记行之前的全部内容 */
  body: Buffer;
}

/** 标记行里标记之后最多还有这么长，用来决定保留多少末尾字节去和下一块拼接 */
const MAX_TAG = 256;

/**
 * 按标记行把远程的输出切成一段段回应。标记行可能和前后的内容在同一块里，也可能被切在两块中间。
 * 标记是随机的，回应又是 base64（没有空格），所以不会误认。
 */
export class FrameParser {
  private readonly needle: Buffer;
  private parts: Buffer[] = [];
  /** 已收内容的末尾。大文件会分成很多块到达，每块都把全部内容拼起来再找，耗时会按平方增长 */
  private tail: Buffer = Buffer.alloc(0);

  constructor(marker: string) {
    this.needle = Buffer.from(`\n${marker} `);
  }

  push(chunk: Buffer): Frame[] {
    this.parts.push(chunk);
    const recent = Buffer.concat([this.tail, chunk]);
    this.keepTail(recent);
    if (!recent.includes(this.needle)) return [];

    const frames: Frame[] = [];
    let rest = Buffer.concat(this.parts);
    for (;;) {
      const at = rest.indexOf(this.needle);
      if (at < 0) break;
      const end = rest.indexOf(0x0a, at + this.needle.length);
      if (end < 0) break;
      frames.push({ tag: rest.toString('utf8', at + this.needle.length, end).trim(), body: rest.subarray(0, at) });
      rest = rest.subarray(end + 1);
    }
    this.parts = [rest];
    this.keepTail(rest);
    return frames;
  }

  /** 还没切成段的内容。没有就绪就退出时，wsl.exe 的报错可能在这里 */
  pending(): Buffer {
    return Buffer.concat(this.parts);
  }

  private keepTail(b: Buffer): void {
    this.tail = b.subarray(Math.max(0, b.length - this.needle.length - MAX_TAG));
  }
}

export class RemoteFsError extends Error {
  constructor(
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'RemoteFsError';
  }
}

/** 解出一段回应里的数据。结尾的「.」表示远程完整地执行到了最后，见 script.ts 的说明 */
export function decodeResponse(body: Buffer): Buffer {
  const raw = Buffer.from(body.toString('latin1'), 'base64');
  if (raw.length === 0 || raw[raw.length - 1] !== 0x2e) throw new RemoteFsError('EIO', '远程没有完整返回内容，可能是读取出错');
  const data = raw.subarray(0, raw.length - 1);
  if (data.subarray(0, 3).toString('latin1') === 'OK\n') return data.subarray(3);
  const err = /^ERR (\w+) ([\s\S]*)$/.exec(data.toString('utf8'));
  if (!err) throw new RemoteFsError('EIO', '远程返回了无法识别的内容');
  throw new RemoteFsError(err[1]!, err[2]!.trim());
}

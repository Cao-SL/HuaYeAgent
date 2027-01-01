import { describe, expect, it } from 'vitest';
import { decodeResponse, FrameParser, type Frame } from './frame';

const M = 'f'.repeat(64);
const b64 = (s: string | Buffer) => Buffer.from(s).toString('base64').replace(/(.{76})/g, '$1\n');

function feed(parser: FrameParser, data: Buffer, size: number): Frame[] {
  const out: Frame[] = [];
  for (let i = 0; i < data.length; i += size) out.push(...parser.push(data.subarray(i, i + size)));
  return out;
}

describe('回应的分帧', () => {
  const big = Buffer.from(Array.from({ length: 5000 }, (_, i) => i % 256));
  const stream = Buffer.from(`欢迎登录\n\n${M} ready stat\n${b64('OK\n.')}\n\n${M} 1\n${b64(Buffer.concat([Buffer.from('OK\n'), big, Buffer.from('.')]))}\n\n${M} 2\n`);

  it.each([1, 7, 64, 65, 1000, 1e6])('每块 %i 字节时切出的结果都一样', (size) => {
    const parser = new FrameParser(M);
    const frames = feed(parser, stream, size);
    expect(frames.map((f) => f.tag)).toEqual(['ready stat', '1', '2']);
    expect(decodeResponse(frames[1]!.body).length).toBe(0);
    expect(decodeResponse(frames[2]!.body).equals(big)).toBe(true);
    expect(parser.pending().length).toBe(0);
  });

  it('没切出来的内容可以取到，用来找连接失败的原因', () => {
    const parser = new FrameParser(M);
    parser.push(Buffer.from('no such '));
    parser.push(Buffer.from('distro'));
    expect(parser.pending().toString()).toBe('no such distro');
  });

  it('不是行首的标记、别的会话的标记都不算', () => {
    const parser = new FrameParser(M);
    expect(parser.push(Buffer.from(`x${M} 1\n\n${'e'.repeat(64)} 1\n`))).toEqual([]);
  });
});

describe('回应的内容', () => {
  const decode = (s: string) => decodeResponse(Buffer.from(b64(s)));

  it('成功时返回数据，数据里可以有任何内容', () => {
    expect(decode('OK\nERR x\n.\n.').toString()).toBe('ERR x\n.\n');
  });
  it('失败时抛出带代码的错误', () => {
    expect(() => decode('ERR ENOENT cat: x:\nNo such file.')).toThrow(expect.objectContaining({ code: 'ENOENT', message: 'cat: x:\nNo such file' }));
    expect(() => decode('ERR EROOT .')).toThrow(expect.objectContaining({ code: 'EROOT' }));
  });
  it('没有结尾的「.」说明内容不完整，不能当成读完了', () => {
    expect(() => decode('OK\nhalf a file')).toThrow('没有完整返回');
    expect(() => decode('')).toThrow('没有完整返回');
  });
});

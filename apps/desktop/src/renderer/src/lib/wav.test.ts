import { describe, expect, it } from 'vitest';
import { encodeWav, mixToMono, WAV_HEADER_BYTES } from './wav';

const ascii = (b: Uint8Array, from: number, to: number): string => String.fromCharCode(...b.subarray(from, to));
const view = (b: Uint8Array): DataView => new DataView(b.buffer, b.byteOffset, b.byteLength);

describe('encodeWav', () => {
  it('头里的各个字段', () => {
    const wav = encodeWav(new Float32Array(100), 16_000);
    const v = view(wav);
    expect(ascii(wav, 0, 4)).toBe('RIFF');
    expect(v.getUint32(4, true)).toBe(wav.length - 8);
    expect(ascii(wav, 8, 12)).toBe('WAVE');
    expect(ascii(wav, 12, 16)).toBe('fmt ');
    expect(v.getUint32(16, true)).toBe(16);
    expect(v.getUint16(20, true)).toBe(1);
    expect(v.getUint16(22, true)).toBe(1);
    expect(v.getUint32(24, true)).toBe(16_000);
    expect(v.getUint32(28, true)).toBe(32_000);
    expect(v.getUint16(32, true)).toBe(2);
    expect(v.getUint16(34, true)).toBe(16);
    expect(ascii(wav, 36, 40)).toBe('data');
    expect(v.getUint32(40, true)).toBe(200);
  });

  it('采样率写进头里，字节率跟着变', () => {
    const v = view(encodeWav(new Float32Array(1), 48_000));
    expect(v.getUint32(24, true)).toBe(48_000);
    expect(v.getUint32(28, true)).toBe(96_000);
  });

  it('长度是 44 字节头加每个采样 2 字节；空的也是合法的文件', () => {
    expect(encodeWav(new Float32Array(16_000), 16_000)).toHaveLength(WAV_HEADER_BYTES + 32_000);
    const empty = encodeWav(new Float32Array(0), 16_000);
    expect(empty).toHaveLength(44);
    expect(view(empty).getUint32(40, true)).toBe(0);
  });

  it('采样值按小端 16 位写入，超过 ±1 的夹住', () => {
    const v = view(encodeWav(new Float32Array([0, 0.5, -0.5, 1, -1, 1.7, -3]), 16_000));
    const got = Array.from({ length: 7 }, (_, i) => v.getInt16(44 + i * 2, true));
    expect(got).toEqual([0, 16_384, -16_384, 32_767, -32_768, 32_767, -32_768]);
  });
});

describe('mixToMono', () => {
  it('没有声道、一条、两条', () => {
    expect(mixToMono([])).toHaveLength(0);
    const one = new Float32Array([0.25, -0.5]);
    expect(mixToMono([one])).toBe(one);
    expect(Array.from(mixToMono([new Float32Array([1, 0, -1]), new Float32Array([0, 0.5, -1])]))).toEqual([0.5, 0.25, -1]);
  });

  it('长度不一时按短的算', () => {
    expect(mixToMono([new Float32Array(3), new Float32Array(2)])).toHaveLength(2);
  });
});

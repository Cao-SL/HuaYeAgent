/** 录音编码：语音转写的两种协议都认 16 位 PCM 的 WAV，浏览器没有现成的编码器 */

export const WAV_HEADER_BYTES = 44;
const BYTES_PER_SAMPLE = 2;

/** 多声道取平均混成单声道；只有一条时原样返回，不复制 */
export function mixToMono(channels: readonly Float32Array[]): Float32Array {
  const [first, ...rest] = channels;
  if (!first) return new Float32Array(0);
  if (rest.length === 0) return first;
  const out = new Float32Array(Math.min(...channels.map((c) => c.length)));
  for (let i = 0; i < out.length; i++) {
    let sum = 0;
    for (const c of channels) sum += c[i] ?? 0;
    out[i] = sum / channels.length;
  }
  return out;
}

/** 单声道 -1 到 1 的采样编成 16 位 PCM 的 WAV */
export function encodeWav(samples: Float32Array, sampleRate: number): Uint8Array {
  const dataBytes = samples.length * BYTES_PER_SAMPLE;
  const bytes = new Uint8Array(WAV_HEADER_BYTES + dataBytes);
  const view = new DataView(bytes.buffer);
  const ascii = (offset: number, text: string): void => {
    for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
  };
  ascii(0, 'RIFF');
  // RIFF 块的长度不含开头的「RIFF」和这个长度字段本身
  view.setUint32(4, WAV_HEADER_BYTES - 8 + dataBytes, true);
  ascii(8, 'WAVE');
  ascii(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // 1 = 未压缩 PCM
  view.setUint16(22, 1, true); // 单声道
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * BYTES_PER_SAMPLE, true);
  view.setUint16(32, BYTES_PER_SAMPLE, true);
  view.setUint16(34, BYTES_PER_SAMPLE * 8, true);
  ascii(36, 'data');
  view.setUint32(40, dataBytes, true);
  for (let i = 0; i < samples.length; i++) {
    // 超出范围的不夹住会在转成 16 位时绕回另一端，变成爆音
    const v = Math.max(-1, Math.min(1, samples[i] ?? 0));
    // 16 位整数的正负两端不对称：-32768 到 32767
    view.setInt16(WAV_HEADER_BYTES + i * BYTES_PER_SAMPLE, Math.round(v < 0 ? v * 0x8000 : v * 0x7fff), true);
  }
  return bytes;
}

/**
 * 从 base64 图片头部读取像素尺寸（PNG / JPEG / GIF / WebP），用于导出时按 cover 裁切。
 * 只解码前一段数据，Node 与浏览器通用。
 */

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const LOOKUP = new Map<string, number>([...B64].map((c, i) => [c, i]));

function decodePrefix(b64: string, maxBytes: number): Uint8Array {
  const clean = b64.replace(/^data:[^,]*,/, '').replace(/[^A-Za-z0-9+/]/g, '');
  const chars = Math.min(clean.length - (clean.length % 4), Math.ceil(maxBytes / 3) * 4);
  const out = new Uint8Array((chars / 4) * 3);
  let o = 0;
  for (let i = 0; i < chars; i += 4) {
    const n =
      ((LOOKUP.get(clean[i] ?? 'A') ?? 0) << 18) |
      ((LOOKUP.get(clean[i + 1] ?? 'A') ?? 0) << 12) |
      ((LOOKUP.get(clean[i + 2] ?? 'A') ?? 0) << 6) |
      (LOOKUP.get(clean[i + 3] ?? 'A') ?? 0);
    out[o++] = (n >> 16) & 255;
    out[o++] = (n >> 8) & 255;
    out[o++] = n & 255;
  }
  return out;
}

export interface ImageSize {
  width: number;
  height: number;
}

export function readImageSize(base64: string): ImageSize | null {
  const b = decodePrefix(base64, 256 * 1024);
  const at = (i: number): number => b[i] ?? 0;
  const be16 = (i: number): number => (at(i) << 8) | at(i + 1);
  const le16 = (i: number): number => at(i) | (at(i + 1) << 8);
  const ascii = (i: number, n: number): string => String.fromCharCode(...b.subarray(i, i + n));

  if (at(0) === 0x89 && ascii(1, 3) === 'PNG') {
    return { width: be16(16) * 65536 + be16(18), height: be16(20) * 65536 + be16(22) };
  }
  if (ascii(0, 4) === 'GIF8') {
    return { width: le16(6), height: le16(8) };
  }
  if (ascii(0, 4) === 'RIFF' && ascii(8, 4) === 'WEBP') {
    const kind = ascii(12, 4);
    if (kind === 'VP8 ') return { width: le16(26) & 0x3fff, height: le16(28) & 0x3fff };
    if (kind === 'VP8L') {
      const b0 = at(21);
      const b1 = at(22);
      const b2 = at(23);
      const b3 = at(24);
      return { width: 1 + (((b1 & 0x3f) << 8) | b0), height: 1 + (((b3 & 0xf) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6)) };
    }
    if (kind === 'VP8X') {
      return { width: 1 + (at(24) | (at(25) << 8) | (at(26) << 16)), height: 1 + (at(27) | (at(28) << 8) | (at(29) << 16)) };
    }
    return null;
  }
  if (at(0) === 0xff && at(1) === 0xd8) {
    let i = 2;
    while (i + 9 < b.length) {
      if (at(i) !== 0xff) {
        i += 1;
        continue;
      }
      const marker = at(i + 1);
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { width: be16(i + 7), height: be16(i + 5) };
      }
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0xff) {
        i += marker === 0xff ? 1 : 2;
        continue;
      }
      i += 2 + be16(i + 2);
    }
  }
  return null;
}

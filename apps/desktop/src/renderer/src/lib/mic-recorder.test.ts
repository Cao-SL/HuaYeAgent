import { describe, expect, it } from 'vitest';
import { levelOf } from './mic-recorder';

const tone = (amplitude: number): Float32Array => Float32Array.from({ length: 1024 }, (_, i) => amplitude * Math.sin(i / 5));

describe('音量', () => {
  it('静音是 0，满幅是 1，中间随响度增大', () => {
    expect(levelOf(new Float32Array(0))).toBe(0);
    expect(levelOf(new Float32Array(1024))).toBe(0);
    expect(levelOf(tone(1))).toBe(1);
    const quiet = levelOf(tone(0.01));
    const normal = levelOf(tone(0.1));
    expect(quiet).toBeGreaterThan(0);
    expect(normal).toBeGreaterThan(quiet);
    expect(normal).toBeLessThan(1);
  });
});

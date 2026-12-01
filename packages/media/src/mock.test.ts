import type { MediaProgress } from '@huaye/shared';
import { describe, expect, it } from 'vitest';
import { MediaGenerationError } from './errors';
import { hashString, MockImageGenerator, MockVideoGenerator, renderMockSvg } from './mock';
import { noSleep } from './test-helpers';
import { sniffMimeType } from './util';

const dec = new TextDecoder();

describe('MockImageGenerator', () => {
  const gen = new MockImageGenerator('mock');

  it('is deterministic for the same prompt', async () => {
    const a = await gen.generate({ prompt: '一只橘猫' }, new AbortController().signal);
    const b = await gen.generate({ prompt: '一只橘猫' }, new AbortController().signal);
    const c = await gen.generate({ prompt: '一只黑猫' }, new AbortController().signal);
    expect(a[0]!.mimeType).toBe('image/svg+xml');
    expect(a[0]!.data).toEqual(b[0]!.data);
    expect(a[0]!.data).not.toEqual(c[0]!.data);
    expect(hashString('x')).toBe(hashString('x'));
  });

  it('renders the prompt (escaped) at the requested size', async () => {
    const [img] = await gen.generate({ prompt: 'a <b> & "c"', size: '1536x1024' }, new AbortController().signal);
    const svg = dec.decode(img!.data);
    expect(svg.startsWith('<svg')).toBe(true);
    expect(svg).toContain('width="1536" height="1024"');
    expect(svg).toContain('a &lt;b&gt; &amp; &quot;c&quot;');
    expect(renderMockSvg({ prompt: 'p', aspectRatio: '9:16' })).toContain('width="576" height="1024"');
  });

  it('returns n distinct images', async () => {
    const out = await gen.generate({ prompt: 'p', n: 3 }, new AbortController().signal);
    expect(out).toHaveLength(3);
    expect(out[0]!.data).not.toEqual(out[1]!.data);
  });

  it('lists mock models and honours abort', async () => {
    expect(gen.listModels().map((m) => m.id)).toEqual(['mock-image']);
    const ctl = new AbortController();
    ctl.abort();
    await expect(gen.generate({ prompt: 'p' }, ctl.signal)).rejects.toMatchObject({ kind: 'cancelled' });
  });
});

describe('MockVideoGenerator', () => {
  it('reports three progress steps and returns a playable mp4', async () => {
    const gen = new MockVideoGenerator('mock', { sleep: noSleep });
    const progress: MediaProgress[] = [];
    const out = await gen.generate({ prompt: 'p' }, (p) => progress.push(p), new AbortController().signal);
    expect(progress).toHaveLength(3);
    expect(progress.map((p) => p.progress)).toEqual([0, 0.5, 1]);
    expect(out.mimeType).toBe('video/mp4');
    expect(sniffMimeType(out.data, 'x')).toBe('video/mp4');
    expect(out.data.length).toBe(3196);
  });

  it('can be cancelled between steps', async () => {
    const ctl = new AbortController();
    let n = 0;
    const gen = new MockVideoGenerator('mock', {
      sleep: async () => {
        if (++n === 2) ctl.abort();
      },
    });
    const progress: MediaProgress[] = [];
    const err = await gen.generate({ prompt: 'p' }, (p) => progress.push(p), ctl.signal).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(MediaGenerationError);
    expect((err as MediaGenerationError).kind).toBe('cancelled');
    expect(progress).toHaveLength(1);
  });

  it('default sleep is abortable', async () => {
    const ctl = new AbortController();
    const gen = new MockVideoGenerator('mock', { pollIntervalMs: 10_000 });
    const p = gen.generate({ prompt: 'p' }, () => undefined, ctl.signal);
    setTimeout(() => ctl.abort(), 5);
    await expect(p).rejects.toMatchObject({ kind: 'cancelled', name: 'AbortError' });
  });
});

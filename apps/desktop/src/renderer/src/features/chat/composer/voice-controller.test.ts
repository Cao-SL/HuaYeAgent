import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MicRecording } from '../../../lib/mic-recorder';
import { VoiceController, type VoiceDeps } from './voice-controller';

const WAV = new Uint8Array([1, 2, 3]);
const TARGET = { providerId: 'p', providerName: 'OpenAI', model: 'm' };

/** 可以从外面决定什么时候完成的 promise */
function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function setup(over: Partial<VoiceDeps> = {}) {
  let ended: () => void = () => undefined;
  const mic = { level: vi.fn(() => 0.5), stop: vi.fn(() => Promise.resolve(WAV)), release: vi.fn() } satisfies MicRecording;
  const deps = {
    target: vi.fn<VoiceDeps['target']>(() => Promise.resolve(TARGET)),
    openMic: vi.fn<VoiceDeps['openMic']>((onEnded) => {
      ended = onEnded;
      return Promise.resolve(mic);
    }),
    transcribe: vi.fn<VoiceDeps['transcribe']>(() => Promise.resolve({ text: '你好' })),
    cancel: vi.fn<VoiceDeps['cancel']>(() => Promise.resolve()),
    ...over,
  };
  const listener = { onState: vi.fn(), onInsert: vi.fn(), onNotice: vi.fn(), onAnnounce: vi.fn() };
  const voice = new VoiceController(deps, listener);
  return { voice, mic, deps, listener, end: () => ended() };
}

const flush = () => vi.advanceTimersByTimeAsync(0);
const created: VoiceController[] = [];
function make(over?: Partial<VoiceDeps>) {
  const s = setup(over);
  created.push(s.voice);
  return s;
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  // 占用标记是模块级的，不清掉会影响下一个用例
  for (const v of created.splice(0)) v.cancel();
  vi.useRealTimers();
});

async function record(s: ReturnType<typeof setup>, ms = 1000) {
  s.voice.start();
  await flush();
  expect(s.voice.state.phase).toBe('recording');
  await vi.advanceTimersByTimeAsync(ms);
}

describe('VoiceController', () => {
  it('录音、转写、填入文字', async () => {
    const s = make();
    await record(s, 2100);
    expect(s.voice.state).toMatchObject({ phase: 'recording', seconds: 2 });
    expect(s.voice.level()).toBe(0.5);
    s.voice.finish();
    await flush();
    expect(s.mic.stop).toHaveBeenCalledTimes(1);
    expect(s.deps.transcribe).toHaveBeenCalledWith({ id: expect.any(String), audio: WAV });
    expect(s.listener.onInsert).toHaveBeenCalledWith('你好');
    expect(s.voice.active).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('没有可用的服务：不打开麦克风', async () => {
    const s = make({ target: () => Promise.resolve(null) });
    s.voice.start();
    await flush();
    expect(s.deps.openMic).not.toHaveBeenCalled();
    expect(s.listener.onNotice).toHaveBeenCalledWith({ kind: 'no-service' });
    expect(s.voice.active).toBe(false);
  });

  it('打不开麦克风：给出原因，回到空闲', async () => {
    const s = make({ openMic: () => Promise.reject(new DOMException('x', 'NotAllowedError')) });
    s.voice.start();
    await flush();
    expect(s.listener.onNotice).toHaveBeenCalledWith({ kind: 'denied' });
    expect(s.voice.active).toBe(false);
  });

  it('录音时取消：放开麦克风，停掉计时，不转写', async () => {
    const s = make();
    await record(s);
    expect(s.voice.cancel()).toBe(true);
    expect(s.mic.release).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
    await flush();
    expect(s.deps.transcribe).not.toHaveBeenCalled();
    expect(s.voice.cancel()).toBe(false);
  });

  it('等权限时取消，麦克风随后才打开：立刻放开', async () => {
    const opening = deferred<MicRecording>();
    const s = make({ openMic: () => opening.promise });
    s.voice.start();
    await flush();
    s.voice.toggle();
    expect(s.voice.active).toBe(false);
    opening.resolve(s.mic);
    await flush();
    expect(s.mic.release).toHaveBeenCalledTimes(1);
    expect(s.voice.active).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('查服务时就取消了：不再打开麦克风', async () => {
    const asking = deferred<typeof TARGET>();
    const s = make({ target: () => asking.promise });
    s.voice.start();
    s.voice.cancel();
    asking.resolve(TARGET);
    await flush();
    expect(s.deps.openMic).not.toHaveBeenCalled();
  });

  it('太短的录音丢弃并放开麦克风', async () => {
    const s = make();
    await record(s, 100);
    s.voice.finish();
    await flush();
    expect(s.mic.release).toHaveBeenCalledTimes(1);
    expect(s.deps.transcribe).not.toHaveBeenCalled();
    expect(s.listener.onAnnounce).toHaveBeenLastCalledWith('tooShort');
  });

  it('到 5 分钟自动结束并转写', async () => {
    const s = make();
    await record(s, 299_000);
    expect(s.voice.state.phase).toBe('recording');
    await vi.advanceTimersByTimeAsync(1_200);
    expect(s.deps.transcribe).toHaveBeenCalledTimes(1);
    expect(s.listener.onInsert).toHaveBeenCalledWith('你好');
  });

  it('麦克风中途没了：已经录到的照样转写', async () => {
    const s = make();
    await record(s);
    s.end();
    await flush();
    expect(s.listener.onInsert).toHaveBeenCalledWith('你好');
  });

  it('转写时取消：通知主进程，随后的失败不再提示', async () => {
    const pending = deferred<{ text: string }>();
    const s = make({ transcribe: vi.fn<VoiceDeps['transcribe']>(() => pending.promise) });
    await record(s);
    s.voice.finish();
    await flush();
    const id = vi.mocked(s.deps.transcribe).mock.calls[0]![0].id;
    s.voice.cancel();
    expect(s.deps.cancel).toHaveBeenCalledWith(id);
    pending.reject(new Error('已取消'));
    await flush();
    expect(s.listener.onNotice).not.toHaveBeenCalled();
    expect(s.listener.onInsert).not.toHaveBeenCalled();
  });

  it('编码时取消：录音不再发出去', async () => {
    const encoding = deferred<Uint8Array>();
    const s = make();
    s.mic.stop.mockReturnValue(encoding.promise as Promise<typeof WAV>);
    await record(s);
    s.voice.finish();
    s.voice.cancel();
    encoding.resolve(WAV);
    await flush();
    expect(s.deps.transcribe).not.toHaveBeenCalled();
  });

  it('转写失败、编码失败：各自的提示带上原因', async () => {
    const a = make({ transcribe: () => Promise.reject(new Error('余额不足')) });
    await record(a);
    a.voice.finish();
    await flush();
    expect(a.listener.onNotice).toHaveBeenCalledWith({ kind: 'transcribe-failed', detail: '余额不足' });
    const b = make();
    b.mic.stop.mockRejectedValue(new Error('解码失败'));
    await record(b);
    b.voice.finish();
    await flush();
    expect(b.listener.onNotice).toHaveBeenCalledWith({ kind: 'record-failed', detail: '解码失败' });
    expect(b.voice.active).toBe(false);
  });

  it('同一时刻只有一个能用，转写完才让出来', async () => {
    const a = make();
    const b = make();
    await record(a);
    b.voice.start();
    expect(b.listener.onNotice).toHaveBeenCalledWith({ kind: 'elsewhere' });
    expect(b.voice.active).toBe(false);
    expect(VoiceController.busy).toBe(true);
    a.voice.finish();
    await flush();
    expect(VoiceController.busy).toBe(false);
    await record(b);
  });

  it('转写中再按一次开关：不丢掉说过的话', async () => {
    const pending = deferred<{ text: string }>();
    const s = make({ transcribe: () => pending.promise });
    await record(s);
    s.voice.toggle();
    await flush();
    s.voice.toggle();
    expect(s.voice.state.phase).toBe('transcribing');
    pending.resolve({ text: '还在' });
    await flush();
    expect(s.listener.onInsert).toHaveBeenCalledWith('还在');
  });
});

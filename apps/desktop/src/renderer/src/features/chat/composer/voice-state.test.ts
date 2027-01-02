import { describe, expect, it } from 'vitest';
import { SPEECH_MAX_SECONDS } from '@huaye/shared';
import { classifyMicError, formatClock, IDLE, remainingSeconds, transition, voiceKey, type VoiceEvent, type VoiceState } from './voice-state';

const starting: VoiceState = { phase: 'starting', id: 'a' };
const recording: VoiceState = { phase: 'recording', id: 'a', seconds: 3 };
const transcribing: VoiceState = { phase: 'transcribing', id: 'a' };
const step = (s: VoiceState, e: VoiceEvent) => transition(s, e);

describe('状态转换', () => {
  it('开始 → 就绪 → 完成 → 填入文字', () => {
    expect(step(IDLE, { type: 'start', id: 'a' })).toEqual({ state: starting, effects: [{ type: 'open', id: 'a' }] });
    expect(step(starting, { type: 'ready', id: 'a' })).toEqual({
      state: { phase: 'recording', id: 'a', seconds: 0 },
      effects: [{ type: 'announce', what: 'recording' }],
    });
    expect(step(recording, { type: 'finish', elapsedMs: 3200 })).toEqual({
      state: transcribing,
      effects: [{ type: 'announce', what: 'transcribing' }, { type: 'transcribe', id: 'a' }],
    });
    expect(step(transcribing, { type: 'result', id: 'a', text: ' 你好 \n' })).toEqual({
      state: IDLE,
      effects: [{ type: 'insert', text: '你好' }, { type: 'announce', what: 'inserted' }],
    });
  });

  it('已经开始了就不再开始一次', () => {
    for (const s of [starting, recording, transcribing]) expect(step(s, { type: 'start', id: 'b' })).toEqual({ state: s, effects: [] });
  });

  it('太短的录音直接丢弃，不去转写', () => {
    expect(step(recording, { type: 'finish', elapsedMs: 299 })).toEqual({ state: IDLE, effects: [{ type: 'close' }, { type: 'announce', what: 'tooShort' }] });
    expect(step(recording, { type: 'finish', elapsedMs: 300 }).state.phase).toBe('transcribing');
  });

  it('没在录音时「完成」不起作用', () => {
    for (const s of [IDLE, starting, transcribing]) expect(step(s, { type: 'finish', elapsedMs: 5000 })).toEqual({ state: s, effects: [] });
  });

  it('取消：录音时放开麦克风，转写时通知主进程', () => {
    expect(step(starting, { type: 'cancel' }).effects[0]).toEqual({ type: 'close' });
    expect(step(recording, { type: 'cancel' }).effects[0]).toEqual({ type: 'close' });
    expect(step(transcribing, { type: 'cancel' }).effects[0]).toEqual({ type: 'abort', id: 'a' });
    for (const s of [starting, recording, transcribing]) expect(step(s, { type: 'cancel' }).state).toBe(IDLE);
    expect(step(IDLE, { type: 'cancel' })).toEqual({ state: IDLE, effects: [] });
  });

  it('只有静音：提示没有听到，不填空字', () => {
    expect(step(transcribing, { type: 'result', id: 'a', text: ' \n' })).toEqual({ state: IDLE, effects: [{ type: 'notice', error: { kind: 'silent' } }] });
  });

  it('出错回到空闲，并放开麦克风', () => {
    const error = { kind: 'transcribe-failed', detail: '超时' } as const;
    for (const s of [starting, recording, transcribing]) {
      expect(step(s, { type: 'fail', id: 'a', error })).toEqual({ state: IDLE, effects: [{ type: 'close' }, { type: 'notice', error }] });
    }
  });

  it('上一次的结果晚到：不影响现在这一次', () => {
    const next: VoiceState = { phase: 'transcribing', id: 'b' };
    expect(step(next, { type: 'result', id: 'a', text: '旧的' })).toEqual({ state: next, effects: [] });
    expect(step(next, { type: 'fail', id: 'a', error: { kind: 'silent' } })).toEqual({ state: next, effects: [] });
    expect(step(IDLE, { type: 'result', id: 'a', text: '旧的' })).toEqual({ state: IDLE, effects: [] });
    expect(step({ phase: 'starting', id: 'b' }, { type: 'ready', id: 'a' }).state.phase).toBe('starting');
  });
});

describe('计时', () => {
  it('同一秒内状态对象不变，界面不用重画', () => {
    expect(step(recording, { type: 'tick', elapsedMs: 3900 }).state).toBe(recording);
    expect(step(recording, { type: 'tick', elapsedMs: 4000 }).state).toEqual({ ...recording, seconds: 4 });
  });

  it('到上限自动结束并转写', () => {
    const out = step({ ...recording, seconds: SPEECH_MAX_SECONDS - 1 }, { type: 'tick', elapsedMs: SPEECH_MAX_SECONDS * 1000 });
    expect(out.state).toEqual(transcribing);
    expect(out.effects).toContainEqual({ type: 'transcribe', id: 'a' });
  });

  it('剩 30 秒时说一次，之后不重复；跳过那一秒也会说', () => {
    const at = (from: number, to: number) => step({ ...recording, seconds: from }, { type: 'tick', elapsedMs: to * 1000 }).effects;
    expect(at(268, 269)).toEqual([]);
    expect(at(269, 270)).toEqual([{ type: 'announce', what: 'endingSoon' }]);
    expect(at(268, 272)).toEqual([{ type: 'announce', what: 'endingSoon' }]);
    expect(at(270, 271)).toEqual([]);
  });

  it('时长的写法和剩余时间', () => {
    expect([0, 7, 65, 300].map(formatClock)).toEqual(['0:00', '0:07', '1:05', '5:00']);
    expect([0, 269, 270, 299].map(remainingSeconds)).toEqual([null, null, 30, 1]);
  });
});

describe('麦克风的错误', () => {
  it.each([
    ['NotFoundError', 'no-mic'],
    ['NotAllowedError', 'denied'],
    ['SecurityError', 'denied'],
    ['NotReadableError', 'mic-busy'],
    ['AbortError', 'mic-busy'],
  ])('%s → %s', (name, kind) => {
    expect(classifyMicError(new DOMException('x', name))).toEqual({ kind });
  });

  it('其他错误带上原因', () => {
    expect(classifyMicError(new TypeError('坏了'))).toEqual({ kind: 'record-failed', detail: '坏了' });
    expect(classifyMicError('字符串')).toEqual({ kind: 'record-failed', detail: '字符串' });
  });
});

describe('按键', () => {
  const key = (k: string, over: Partial<KeyboardEvent> = {}) => ({ key: k, shiftKey: false, altKey: false, repeat: false, isComposing: false, ...over });

  it('Esc 取消，Enter 完成', () => {
    for (const phase of ['starting', 'recording', 'transcribing'] as const) {
      for (const place of ['input', 'control', 'page'] as const) expect(voiceKey(phase, key('Escape'), place)).toBe('cancel');
    }
    expect(voiceKey('recording', key('Enter'), 'input')).toBe('finish');
    expect(voiceKey('recording', key('Enter'), 'page')).toBe('finish');
  });

  it('空闲时、别处的按键、输入法选字都不管', () => {
    expect(voiceKey('idle', key('Escape'), 'input')).toBeNull();
    expect(voiceKey('recording', key('Escape'), 'outside')).toBeNull();
    expect(voiceKey('recording', key('Enter', { isComposing: true }), 'input')).toBeNull();
    expect(voiceKey('recording', key('Escape', { isComposing: true }), 'input')).toBeNull();
  });

  it('按钮上的回车是按下按钮；Shift+Enter 仍是换行', () => {
    expect(voiceKey('recording', key('Enter'), 'control')).toBeNull();
    expect(voiceKey('recording', key('Enter', { shiftKey: true }), 'input')).toBeNull();
  });

  it('按住不放的回车不算完成；等权限时的回车拦下', () => {
    expect(voiceKey('recording', key('Enter', { repeat: true }), 'input')).toBe('swallow');
    expect(voiceKey('starting', key('Enter'), 'input')).toBe('swallow');
  });
});

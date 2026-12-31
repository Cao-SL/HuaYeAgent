import { SPEECH_MAX_SECONDS } from '@huaye/shared';

/** 语音输入的状态机：只算「下一个状态」和「要做什么」，真正去做的是 VoiceController */

/** 短于这个长度多半是误触，不值得发出去 */
export const MIN_RECORDING_MS = 300;
/** 剩这么多秒时开始提示 */
export const ENDING_SOON_SECONDS = 30;

export type VoiceState =
  | { phase: 'idle' }
  /** 等权限、开麦克风 */
  | { phase: 'starting'; id: string }
  | { phase: 'recording'; id: string; seconds: number }
  | { phase: 'transcribing'; id: string };

export type VoiceError =
  | { kind: 'no-service' }
  | { kind: 'no-mic' }
  | { kind: 'denied' }
  | { kind: 'mic-busy' }
  | { kind: 'record-failed'; detail: string }
  | { kind: 'transcribe-failed'; detail: string }
  | { kind: 'silent' }
  /** 分屏的另一侧正在用 */
  | { kind: 'elsewhere' };

/** 读给读屏听的一句话，对应 speech.live.* */
export type VoiceAnnouncement = 'recording' | 'endingSoon' | 'transcribing' | 'inserted' | 'cancelled' | 'tooShort';

/** 带 id 的事件来自异步操作：回来时可能已经取消、甚至开始了下一次，对不上就忽略 */
export type VoiceEvent =
  | { type: 'start'; id: string }
  | { type: 'ready'; id: string }
  | { type: 'tick'; elapsedMs: number }
  | { type: 'finish'; elapsedMs: number }
  | { type: 'cancel' }
  | { type: 'result'; id: string; text: string }
  | { type: 'fail'; id: string; error: VoiceError };

export type VoiceEffect =
  | { type: 'open'; id: string }
  /** 停止录音、编码、交给主进程 */
  | { type: 'transcribe'; id: string }
  /** 丢弃录音并放开麦克风 */
  | { type: 'close' }
  | { type: 'abort'; id: string }
  | { type: 'insert'; text: string }
  | { type: 'notice'; error: VoiceError }
  | { type: 'announce'; what: VoiceAnnouncement };

export interface VoiceStep {
  state: VoiceState;
  effects: VoiceEffect[];
}

export const IDLE: VoiceState = { phase: 'idle' };

const stay = (state: VoiceState): VoiceStep => ({ state, effects: [] });

export function transition(state: VoiceState, event: VoiceEvent): VoiceStep {
  switch (event.type) {
    case 'start':
      if (state.phase !== 'idle') return stay(state);
      return { state: { phase: 'starting', id: event.id }, effects: [{ type: 'open', id: event.id }] };

    case 'ready':
      if (state.phase !== 'starting' || state.id !== event.id) return stay(state);
      return { state: { phase: 'recording', id: state.id, seconds: 0 }, effects: [{ type: 'announce', what: 'recording' }] };

    case 'tick': {
      if (state.phase !== 'recording') return stay(state);
      const seconds = Math.floor(event.elapsedMs / 1000);
      if (seconds >= SPEECH_MAX_SECONDS) return transition(state, { type: 'finish', elapsedMs: event.elapsedMs });
      // 同一秒内返回原对象，界面不用重画
      if (seconds === state.seconds) return stay(state);
      const threshold = SPEECH_MAX_SECONDS - ENDING_SOON_SECONDS;
      const endingSoon = state.seconds < threshold && seconds >= threshold;
      return { state: { ...state, seconds }, effects: endingSoon ? [{ type: 'announce', what: 'endingSoon' }] : [] };
    }

    case 'finish':
      if (state.phase !== 'recording') return stay(state);
      if (event.elapsedMs < MIN_RECORDING_MS) return { state: IDLE, effects: [{ type: 'close' }, { type: 'announce', what: 'tooShort' }] };
      return {
        state: { phase: 'transcribing', id: state.id },
        effects: [{ type: 'announce', what: 'transcribing' }, { type: 'transcribe', id: state.id }],
      };

    case 'cancel':
      if (state.phase === 'idle') return stay(state);
      return {
        state: IDLE,
        effects: [state.phase === 'transcribing' ? { type: 'abort', id: state.id } : { type: 'close' }, { type: 'announce', what: 'cancelled' }],
      };

    case 'result': {
      if (state.phase !== 'transcribing' || state.id !== event.id) return stay(state);
      const text = event.text.trim();
      return {
        state: IDLE,
        effects: text
          ? [{ type: 'insert', text }, { type: 'announce', what: 'inserted' }]
          : [{ type: 'notice', error: { kind: 'silent' } }],
      };
    }

    case 'fail':
      if (state.phase === 'idle' || state.id !== event.id) return stay(state);
      return { state: IDLE, effects: [{ type: 'close' }, { type: 'notice', error: event.error }] };
  }
}

/** getUserMedia 的错误只能靠名字区分 */
export function classifyMicError(e: unknown): VoiceError {
  const name = e instanceof Error || e instanceof DOMException ? e.name : '';
  switch (name) {
    case 'NotFoundError':
      return { kind: 'no-mic' };
    case 'NotAllowedError':
    case 'SecurityError':
      return { kind: 'denied' };
    // 被别的程序独占时报 NotReadableError，个别驱动报 AbortError
    case 'NotReadableError':
    case 'AbortError':
      return { kind: 'mic-busy' };
    default:
      return { kind: 'record-failed', detail: e instanceof Error ? e.message : String(e) };
  }
}

/** 7 → 0:07 */
export function formatClock(seconds: number): string {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

/** 快到上限时还剩几秒；还早时返回 null */
export function remainingSeconds(seconds: number): number | null {
  const left = SPEECH_MAX_SECONDS - seconds;
  return left <= ENDING_SOON_SECONDS ? left : null;
}

/** 按键落在哪里：输入框、输入框容器里的其他控件、没有焦点的页面、别处 */
export type KeyPlace = 'input' | 'control' | 'page' | 'outside';

/** 语音输入进行中，这次按键归它管时返回要做的事；swallow 表示只拦下、什么也不做 */
export function voiceKey(
  phase: VoiceState['phase'],
  e: Pick<KeyboardEvent, 'key' | 'shiftKey' | 'altKey' | 'repeat' | 'isComposing'>,
  place: KeyPlace,
): 'finish' | 'cancel' | 'swallow' | null {
  // 输入法选字时的回车和 Esc 是给输入法的
  if (phase === 'idle' || e.isComposing || place === 'outside') return null;
  if (e.key === 'Escape') return 'cancel';
  // 按钮上的回车是「按下这个按钮」；Shift+Enter 仍是换行
  if (e.key !== 'Enter' || e.shiftKey || e.altKey || place === 'control') return null;
  // 用回车按下麦克风按钮后还没松开时，焦点已经到了输入框，不能当成「完成」
  if (phase === 'recording') return e.repeat ? 'swallow' : 'finish';
  return phase === 'starting' ? 'swallow' : null;
}

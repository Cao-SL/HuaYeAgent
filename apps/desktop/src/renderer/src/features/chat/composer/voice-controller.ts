import type { SpeechTarget, TranscribeRequest, TranscribeResult } from '@huaye/shared';
import type { MicRecording } from '../../../lib/mic-recorder';
import {
  classifyMicError,
  IDLE,
  transition,
  type VoiceAnnouncement,
  type VoiceEffect,
  type VoiceError,
  type VoiceEvent,
  type VoiceState,
} from './voice-state';

export interface VoiceDeps {
  target(): Promise<SpeechTarget | null>;
  openMic(onEnded: () => void): Promise<MicRecording>;
  transcribe(req: TranscribeRequest): Promise<TranscribeResult>;
  cancel(id: string): Promise<void>;
}

export interface VoiceListener {
  onState(state: VoiceState): void;
  onInsert(text: string): void;
  onNotice(error: VoiceError): void;
  onAnnounce(what: VoiceAnnouncement): void;
}

const TICK_MS = 200;

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** 分屏时每侧一个输入框，麦克风只有一个：正在用它的那个。转写完才让出来 */
const inUse = new Set<VoiceController>();

/** 按状态机给出的副作用去开关麦克风、调主进程。不依赖 React，测试里换成假的麦克风 */
export class VoiceController {
  private current: VoiceState = IDLE;
  private mic: MicRecording | null = null;
  private timer: ReturnType<typeof setInterval> | undefined;
  private startedAt = 0;

  constructor(
    private readonly deps: VoiceDeps,
    private readonly listener: VoiceListener,
  ) {}

  get state(): VoiceState {
    return this.current;
  }

  get active(): boolean {
    return this.current.phase !== 'idle';
  }

  /** 有没有哪个输入框正在用 */
  static get busy(): boolean {
    return inUse.size > 0;
  }

  level(): number {
    return this.mic?.level() ?? 0;
  }

  start(): void {
    if (inUse.size > 0 && !inUse.has(this)) return this.listener.onNotice({ kind: 'elsewhere' });
    this.dispatch({ type: 'start', id: crypto.randomUUID() });
  }

  finish(): void {
    this.dispatch({ type: 'finish', elapsedMs: performance.now() - this.startedAt });
  }

  /** 丢弃正在进行的这一次；返回是否真的有东西被丢弃 */
  cancel(): boolean {
    const had = this.active;
    this.dispatch({ type: 'cancel' });
    return had;
  }

  /** 麦克风按钮和快捷键：开始，或结束正在录的 */
  toggle(): void {
    if (this.current.phase === 'idle') this.start();
    else if (this.current.phase === 'recording') this.finish();
    // 还在等权限就再按一次，是不想录了；转写中再按多半是没注意到已经结束，不能把说过的话丢掉
    else if (this.current.phase === 'starting') this.cancel();
  }

  private dispatch(event: VoiceEvent): void {
    const { state, effects } = transition(this.current, event);
    if (state !== this.current) {
      this.current = state;
      if (this.active) inUse.add(this);
      else inUse.delete(this);
      this.listener.onState(state);
    }
    for (const effect of effects) this.run(effect);
  }

  private run(effect: VoiceEffect): void {
    switch (effect.type) {
      case 'open':
        return void this.open(effect.id);
      case 'transcribe':
        return void this.transcribe(effect.id);
      case 'close':
        this.takeMic()?.release();
        return;
      case 'abort':
        void this.deps.cancel(effect.id).catch(() => undefined);
        return;
      case 'insert':
        return this.listener.onInsert(effect.text);
      case 'notice':
        return this.listener.onNotice(effect.error);
      case 'announce':
        return this.listener.onAnnounce(effect.what);
    }
  }

  private isCurrent(id: string): boolean {
    return this.current.phase !== 'idle' && this.current.id === id;
  }

  private takeMic(): MicRecording | null {
    clearInterval(this.timer);
    const mic = this.mic;
    this.mic = null;
    return mic;
  }

  private async open(id: string): Promise<void> {
    try {
      // 先查服务再开麦克风：说完了才发现没有地方转写，等于白说
      if (!(await this.deps.target())) return this.dispatch({ type: 'fail', id, error: { kind: 'no-service' } });
    } catch (e) {
      return this.dispatch({ type: 'fail', id, error: { kind: 'record-failed', detail: messageOf(e) } });
    }
    if (!this.isCurrent(id)) return;
    let mic: MicRecording;
    try {
      mic = await this.deps.openMic(() => {
        if (this.isCurrent(id)) this.finish();
      });
    } catch (e) {
      return this.dispatch({ type: 'fail', id, error: classifyMicError(e) });
    }
    // 权限框还开着时就取消了：麦克风这时才打开，要立刻放开
    if (!this.isCurrent(id)) return mic.release();
    this.mic = mic;
    this.startedAt = performance.now();
    this.timer = setInterval(() => this.dispatch({ type: 'tick', elapsedMs: performance.now() - this.startedAt }), TICK_MS);
    this.dispatch({ type: 'ready', id });
  }

  private async transcribe(id: string): Promise<void> {
    const mic = this.takeMic();
    if (!mic) return;
    let audio: Uint8Array;
    try {
      audio = await mic.stop();
    } catch (e) {
      return this.dispatch({ type: 'fail', id, error: { kind: 'record-failed', detail: messageOf(e) } });
    }
    // 编码期间取消的，录音不能再发出去
    if (!this.isCurrent(id)) return;
    try {
      const { text } = await this.deps.transcribe({ id, audio });
      this.dispatch({ type: 'result', id, text });
    } catch (e) {
      this.dispatch({ type: 'fail', id, error: { kind: 'transcribe-failed', detail: messageOf(e) } });
    }
  }
}

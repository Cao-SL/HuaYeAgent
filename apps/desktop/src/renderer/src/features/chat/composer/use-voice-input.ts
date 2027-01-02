import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import type { SpeechTarget } from '@huaye/shared';
import { toast } from '@huaye/ui';
import { api } from '../../../lib/api';
import { openMic } from '../../../lib/mic-recorder';
import { useApp } from '../../../stores/app';
import { t } from '../../../i18n/core';
import { VOICE_INPUT_EVENT } from '../../command/use-shortcuts';
import { VoiceController, type VoiceDeps } from './voice-controller';
import { IDLE, voiceKey, type KeyPlace, type VoiceError, type VoiceState } from './voice-state';

const DEPS: VoiceDeps = {
  target: () => api.speech.target(),
  openMic,
  transcribe: (req) => api.speech.transcribe(req),
  cancel: (id) => api.speech.cancel(id),
};

function showError(error: VoiceError): void {
  switch (error.kind) {
    case 'no-service':
      toast.warning(t('speech.error.noService'), {
        description: t('speech.error.noService.desc'),
        action: { label: t('speech.error.openSettings'), onClick: () => useApp.getState().openSettings('models') },
      });
      return;
    case 'no-mic':
      toast.error(t('speech.error.noMic'), { description: t('speech.error.noMic.desc') });
      return;
    case 'denied':
      toast.error(t('speech.error.denied'), { description: t('speech.error.denied.desc') });
      return;
    case 'mic-busy':
      toast.error(t('speech.error.micBusy'), { description: t('speech.error.micBusy.desc') });
      return;
    case 'record-failed':
      toast.error(t('speech.error.record'), { description: error.detail });
      return;
    case 'transcribe-failed':
      toast.error(t('speech.error.transcribe'), { description: error.detail });
      return;
    case 'silent':
      toast(t('speech.error.silent'));
      return;
    case 'elsewhere':
      toast(t('speech.error.elsewhere'));
  }
}

interface Options {
  /** 输入框的可见外框：判断是否看得见、按键是不是落在里面 */
  boxRef: RefObject<HTMLElement | null>;
  inputRef: RefObject<HTMLTextAreaElement | null>;
  /** 分屏时有没有焦点：快捷键只在有焦点的一侧开始 */
  focusedSide: RefObject<boolean>;
  /** 现在能不能开始（如正在发送时不行） */
  canStart: boolean;
  onInsert(text: string): void;
}

export interface VoiceInput {
  state: VoiceState;
  active: boolean;
  /** undefined 表示还不知道，null 表示没有可用的服务 */
  target: SpeechTarget | null | undefined;
  /** 给读屏的一句话 */
  announcement: string;
  toggle(): void;
  finish(): void;
  cancel(): void;
  /** 输入框换到别的会话时调用：文字不能填进不相干的会话 */
  abandon(): void;
  level(): number;
  refreshTarget(): void;
}

/** 语音输入的接线：状态和流程在 VoiceController，这里只连上 React、按键和提示 */
export function useVoiceInput(options: Options): VoiceInput {
  const [state, setState] = useState<VoiceState>(IDLE);
  const [announcement, setAnnouncement] = useState('');
  const latest = useRef(options);
  latest.current = options;

  const [controller] = useState(
    () =>
      new VoiceController(DEPS, {
        onState: setState,
        onInsert: (text) => latest.current.onInsert(text),
        onNotice: (error) => {
          // 提示条自己会被读屏读到；上一句「正在转成文字」已经不对了
          setAnnouncement('');
          showError(error);
        },
        onAnnounce: (what) => setAnnouncement(t(`speech.live.${what}`)),
      }),
  );

  const [target, setTarget] = useState<SpeechTarget | null>();
  const refreshTarget = useCallback(() => {
    // 取不到时按钮照常可点，点下去会再查一次并给出原因
    api.speech.target().then(setTarget, () => setTarget(undefined));
  }, []);
  const providers = useApp((s) => s.providers);
  const models = useApp((s) => s.models);
  const chosen = useApp((s) => `${s.settings.speechProviderId ?? ''}/${s.settings.speechModel ?? ''}`);
  useEffect(refreshTarget, [refreshTarget, providers, models, chosen]);

  const focusInput = useCallback(() => {
    const { focusedSide, inputRef } = latest.current;
    // 快捷键可以在分屏的另一侧结束这边的录音，那时不把焦点从正在打字的地方拿走
    if (focusedSide.current) inputRef.current?.focus();
  }, []);

  const toggle = useCallback(() => {
    if (!controller.active && !latest.current.canStart) return;
    controller.toggle();
    // 麦克风按钮随后会换成录音条，焦点放到输入框，回车和 Esc 才有着落
    focusInput();
  }, [controller, focusInput]);
  const finish = useCallback(() => {
    controller.finish();
    focusInput();
  }, [controller, focusInput]);
  const cancel = useCallback(() => {
    controller.cancel();
    focusInput();
  }, [controller, focusInput]);
  const abandon = useCallback(() => {
    if (controller.cancel()) toast(t('speech.abandoned'));
  }, [controller]);
  const level = useCallback(() => controller.level(), [controller]);

  // 离开对话页时输入框整个卸载，麦克风要跟着放开
  useEffect(() => abandon, [abandon]);

  useEffect(() => {
    const onToggle = (e: Event) => {
      const { boxRef, focusedSide } = latest.current;
      const visible = !!boxRef.current?.getClientRects().length && !useApp.getState().settingsOpen;
      // 有一侧正在用时，快捷键总是交给它，不管焦点在哪边
      if (!(VoiceController.busy ? controller.active : visible && focusedSide.current)) return;
      // 处理完可能已经空出来，不能让另一侧接着把同一次按键当成「开始」
      e.stopImmediatePropagation();
      toggle();
    };
    window.addEventListener(VOICE_INPUT_EVENT, onToggle);
    return () => window.removeEventListener(VOICE_INPUT_EVENT, onToggle);
  }, [controller, toggle]);

  useEffect(() => {
    // 刚用来完成 / 取消的键还按着时会连续触发，那时录音已经结束，放过去就成了发送或停止生成
    let held: string | null = null;
    const placeOf = (target: EventTarget | null): KeyPlace => {
      const { boxRef, inputRef } = latest.current;
      if (target === document.body) return 'page';
      if (!(target instanceof Node)) return 'outside';
      if (target === inputRef.current) return 'input';
      return boxRef.current?.contains(target) ? 'control' : 'outside';
    };
    const onKey = (e: KeyboardEvent) => {
      const swallow = () => {
        e.preventDefault();
        e.stopPropagation();
      };
      if (held && e.repeat && e.key === held) return swallow();
      held = null;
      const action = voiceKey(controller.state.phase, e, placeOf(e.target));
      if (!action) return;
      swallow();
      if (action === 'swallow') return;
      held = e.key;
      if (action === 'finish') finish();
      else cancel();
    };
    // 捕获阶段：要赶在输入框自己的回车（发送）和 Esc（停止生成）之前
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [controller, finish, cancel]);

  return { state, active: state.phase !== 'idle', target, announcement, toggle, finish, cancel, abandon, level, refreshTarget };
}

import { useEffect, useRef, type ReactElement } from 'react';
import { Button, Spinner, Tooltip } from '@huaye/ui';
import { useT } from '../../../i18n';
import { formatClock, remainingSeconds, type VoiceState } from './voice-state';

const BARS = 7;
const SAMPLE_MS = 90;
/** 没有声音时也留一点高度，看得出这里是音量 */
const MIN_SCALE = 0.15;

/** 最近几次的音量从左往右排。直接改样式，不经过 React：每秒十几次，不值得让整个输入框重画 */
function LevelMeter({ level }: { level(): number }): ReactElement {
  const root = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const history = Array.from({ length: BARS }, () => 0);
    const timer = setInterval(() => {
      history.shift();
      history.push(level());
      history.forEach((v, i) => {
        const bar = root.current?.children[i];
        if (bar instanceof HTMLElement) bar.style.transform = `scaleY(${Math.max(MIN_SCALE, v)})`;
      });
    }, SAMPLE_MS);
    return () => clearInterval(timer);
  }, [level]);
  return (
    <span ref={root} aria-hidden data-voice-level className="flex h-4 shrink-0 items-center gap-0.5 motion-reduce:hidden">
      {Array.from({ length: BARS }, (_, i) => (
        <span key={i} className="h-full w-0.5 rounded-full bg-danger transition-transform duration-fast" style={{ transform: `scaleY(${MIN_SCALE})` }} />
      ))}
    </span>
  );
}

/** 语音输入进行中，替换输入框工具条的左边和发送按钮；已输入的文字在它上方，不受影响 */
export function VoiceBar({
  state,
  level,
  onFinish,
  onCancel,
}: {
  state: Exclude<VoiceState, { phase: 'idle' }>;
  level(): number;
  onFinish(): void;
  onCancel(): void;
}): ReactElement {
  const t = useT();
  const left = state.phase === 'recording' ? remainingSeconds(state.seconds) : null;
  return (
    <div role="group" aria-label={t('speech.bar')} className="flex h-8 min-w-0 flex-1 animate-fade-in items-center gap-2 pl-2 text-sm">
      {state.phase === 'recording' ? (
        <>
          <span aria-hidden className="size-2 shrink-0 animate-shimmer rounded-full bg-danger" />
          <span className="min-w-0 truncate text-primary">{t('speech.recording')}</span>
          <span aria-label={t('speech.elapsed', { time: formatClock(state.seconds) })} role="timer" aria-live="off" className="shrink-0 text-secondary tabular-nums">
            {formatClock(state.seconds)}
          </span>
          <LevelMeter level={level} />
          {left !== null && <span className="shrink-0 text-xs text-warning tabular-nums">{t('speech.remaining', { time: formatClock(left) })}</span>}
        </>
      ) : (
        <>
          <Spinner size="sm" className="text-secondary" aria-hidden />
          <span className="min-w-0 truncate text-secondary">{t(state.phase === 'starting' ? 'speech.starting' : 'speech.transcribing')}</span>
        </>
      )}
      <span className="ml-auto flex shrink-0 items-center gap-1.5">
        <Tooltip content={t(state.phase === 'transcribing' ? 'speech.cancelTranscribe.hint' : 'speech.cancel.hint')} shortcut="Esc">
          <Button variant="ghost" onClick={onCancel}>
            {t('common.cancel')}
          </Button>
        </Tooltip>
        {state.phase === 'recording' && (
          <Tooltip content={t('speech.finish.hint')} shortcut="Enter">
            <Button variant="primary" onClick={onFinish}>
              {t('speech.finish')}
            </Button>
          </Tooltip>
        )}
      </span>
    </div>
  );
}

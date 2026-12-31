import { useEffect, useState, type ReactElement } from 'react';
import { CircleStop, Play, Repeat } from 'lucide-react';
import { IconButton } from '@huaye/ui';
import type { LoopState } from '@huaye/shared';
import { useChat } from '../../stores/chat';
import { useLoops } from '../../stores/loops';
import { useT } from '../../i18n';
import { formatClock, formatInterval, formatLeft, loopPhase } from './loop-format';

/** 到 at 之前每秒重新渲染一次。按剩余时间对齐到整秒，否则误差累积起来会跳过某一秒 */
function useCountdown(at: number | null): void {
  const [, tick] = useState(0);
  useEffect(() => {
    if (at === null) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = (): void => {
      const left = at - Date.now();
      if (left <= 0) return;
      timer = setTimeout(() => {
        tick((n) => n + 1);
        schedule();
      }, left % 1000 || 1000);
    };
    schedule();
    return () => clearTimeout(timer);
  }, [at]);
}

function LoopStatus({ loop, busy }: { loop: LoopState; busy: boolean }): ReactElement {
  useCountdown(loop.running ? null : loop.nextAt);
  const t = useT();
  const phase = loopPhase(loop, busy, Date.now());
  switch (phase.kind) {
    case 'running':
      return <>{t('loop.running', { round: loop.rounds })}</>;
    case 'waiting':
      return <>{t('loop.waiting')}</>;
    case 'starting':
      return <>{t('loop.starting')}</>;
    case 'scheduled':
      return (
        <>
          <span className="@max-[36rem]/side:hidden">{t('loop.nextAt', { time: formatClock(phase.at) })} · </span>
          {t('loop.left', { time: formatLeft(t, phase.left) })}
        </>
      );
  }
}

/**
 * 会话顶部的循环条，和目标条同一区域、同一样式。只在会话有循环时出现。
 * 变窄时先截断那句话，再依次收起原因、钟点、间隔；倒计时和按钮一直在。
 */
export function LoopBar({ conversationId }: { conversationId: string }): ReactElement | null {
  const loop = useLoops((s) => s.loops[conversationId]);
  const busy = useChat((s) => !!s.runs[conversationId]);
  const t = useT();
  if (!loop) return null;

  return (
    <div className="mx-auto w-full max-w-[760px] shrink-0 px-6 pt-1 @max-[26rem]/side:px-3">
      <div role="group" aria-label={t('loop.label')} className="flex h-8 items-center gap-2 rounded-lg border border-border bg-surface pr-1 pl-2.5 text-sm">
        <Repeat className="size-3.5 shrink-0 text-accent" strokeWidth={2} aria-hidden />
        <span className="shrink-0 text-xs text-tertiary @max-[30rem]/side:hidden">{t('loop.label')}</span>
        <span className="min-w-0 flex-1 truncate px-1.5 text-primary" title={loop.prompt}>
          {loop.prompt}
        </span>
        {/* 原因收起后，悬停在间隔上还能看到 */}
        <span className="flex min-w-0 text-xs text-tertiary @max-[30rem]/side:hidden" title={loop.reason}>
          <span className="shrink-0">{formatInterval(t, loop.intervalMs)}</span>
          {loop.reason && <span className="ml-1 max-w-40 min-w-0 truncate @max-[44rem]/side:hidden">· {loop.reason}</span>}
        </span>
        <span className="shrink-0 text-xs text-secondary tabular-nums">
          <LoopStatus loop={loop} busy={busy} />
        </span>
        <span className="flex shrink-0 items-center gap-0.5">
          <IconButton
            label={t('loop.runNow')}
            icon={<Play />}
            size="xs"
            disabled={loop.running || busy}
            onClick={() => void useLoops.getState().runNow(conversationId)}
          />
          <IconButton label={t('loop.stop')} icon={<CircleStop />} size="xs" onClick={() => void useLoops.getState().stop(conversationId)} />
        </span>
      </div>
    </div>
  );
}

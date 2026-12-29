import { resolveCompactionTrigger, type CanonicalMessage, type ConversationRecord, type Usage } from '@huaye/shared';
import { Progress, cn } from '@huaye/ui';
import { useEffect, useState, type ReactElement } from 'react';
import { useT } from '../../i18n';
import { api } from '../../lib/api';
import { contextTone, estimatedContextTokens, type ContextTone } from '../../lib/context-usage';
import { formatTokens } from '../../lib/format';
import { useApp } from '../../stores/app';
import { useSession } from '../../stores/session';
import { useModelRecord, type ModelChoice } from './pickers';

/** 上下文用量的取数与展示：输入框下的圆环浮层和会话详情面板共用 */

export const TONE_CLASS: Record<ContextTone, string> = {
  normal: 'text-tertiary',
  warning: 'text-warning',
  danger: 'text-danger',
};

export interface ContextUsage {
  used: number;
  window: number;
  /** 自动压缩的触发点 */
  trigger: number;
  tone: ContextTone;
  /** 0–100 */
  percent: number;
}

/** 还没有回复、或不知道模型的上下文窗口时为 null */
export function useContextUsage(
  conversation: ConversationRecord,
  messages: readonly CanonicalMessage[],
  liveUsage: Usage | undefined,
  model: ModelChoice,
): ContextUsage | null {
  const settings = useApp((s) => s.settings);
  const modelRec = useModelRecord(model);
  const estimate = useSession((s) => s.estimates[conversation.id]);
  const used = estimatedContextTokens(messages, liveUsage, estimate);
  const window = modelRec?.contextWindow ?? 0;
  if (used === null || window <= 0) return null;
  const trigger = resolveCompactionTrigger(
    window,
    { ratio: settings.compactRatio, maxTokens: settings.compactMaxTokens },
    conversation.compaction,
  );
  return { used, window, trigger, tone: contextTone(used, trigger), percent: Math.min(100, (used / window) * 100) };
}

/**
 * 这个会话是否压缩过。状态只在主进程的 kv 里，需要显示时（enabled）现查，不常驻订阅；
 * version 变化时重查。
 */
export function useCompactedBefore(conversationId: string, enabled: boolean, version?: unknown): boolean {
  const [compacted, setCompacted] = useState(false);
  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    void api.settings.getKv<unknown>(`compaction:${conversationId}`).then((v) => alive && setCompacted(v != null));
    return () => {
      alive = false;
    };
  }, [enabled, conversationId, version]);
  return compacted;
}

export function ContextUsageSummary({
  usage,
  compactedBefore,
  heading,
}: {
  usage: ContextUsage;
  compactedBefore: boolean;
  heading: string;
}): ReactElement {
  const t = useT();
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-baseline justify-between gap-2">
        <span className="font-medium text-primary">{heading}</span>
        <span className="tabular-nums text-secondary">
          {formatTokens(usage.used)} / {formatTokens(usage.window)}
        </span>
      </div>
      <Progress value={usage.percent} label={t('context.title')} />
      <p className={cn('text-xs', TONE_CLASS[usage.tone])}>
        {usage.tone === 'danger' ? t('context.willCompact') : t('context.compactAt', { tokens: formatTokens(usage.trigger) })}
      </p>
      {compactedBefore ? <p className="text-xs text-tertiary">{t('context.compactedBefore')}</p> : null}
    </div>
  );
}

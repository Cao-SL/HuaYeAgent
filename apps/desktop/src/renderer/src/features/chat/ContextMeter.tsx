import {
  COMPACT_MAX_TOKENS_MAX,
  COMPACT_MAX_TOKENS_MIN,
  resolveCompactionConfig,
  type CanonicalMessage,
  type CompactionConfig,
  type ConversationRecord,
  type Usage,
  type UsageTotals,
} from '@huaye/shared';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
  ProgressRing,
  Select,
  cn,
  toast,
} from '@huaye/ui';
import { useEffect, useState, type ReactElement } from 'react';
import { useT } from '../../i18n';
import { api } from '../../lib/api';
import { formatTokens } from '../../lib/format';
import { cacheHitRate, formatRate, totalTokens } from '../../lib/usage';
import { CONTEXT_RANGE, limitInvalidMessage, limitsUnverified, saveModelLimits } from '../../lib/model-limits';
import { TokenInput } from '../../components/TokenInput';
import { CostValue } from '../../components/UsageCost';
import { useApp, useIsFocusedSide } from '../../stores/app';
import { useChat } from '../../stores/chat';
import { MenuTooltip } from './composer/MenuTooltip';
import { ContextUsageSummary, TONE_CLASS, useCompactedBefore, useContextUsage } from './context-usage-view';
import { triggerClass, useModelRecord, type ModelChoice } from './pickers';

/** 0.50 … 0.95，与 COMPACT_RATIO_MIN/MAX 对齐 */
export const RATIO_STEPS = [0.5, 0.55, 0.6, 0.65, 0.7, 0.75, 0.8, 0.85, 0.9, 0.95] as const;
const FOLLOW = 'follow';

/** 命令面板通过这个事件打开浮层，避免把浮层状态提升到全局 store */
export const OPEN_CONTEXT_METER_EVENT = 'huaye:open-context-meter';

const percent = (r: number) => `${Math.round(r * 100)}%`;

export function ContextMeter({
  conversation,
  messages,
  liveUsage,
  model,
}: {
  conversation: ConversationRecord;
  messages: readonly CanonicalMessage[];
  liveUsage?: Usage;
  model: ModelChoice;
}): ReactElement | null {
  const settings = useApp((s) => s.settings);
  const modelRec = useModelRecord(model);
  const [open, setOpen] = useState(false);
  const focused = useIsFocusedSide();
  const runId = useChat((s) => s.runs[conversation.id]?.runId);
  const t = useT();

  useEffect(() => {
    if (!focused) return;
    const onOpen = () => setOpen(true);
    window.addEventListener(OPEN_CONTEXT_METER_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_CONTEXT_METER_EVENT, onOpen);
  }, [focused]);

  const compactedBefore = useCompactedBefore(conversation.id, open);
  const usage = useContextUsage(conversation, messages, liveUsage, model);
  if (!usage) return null;

  const { tone, percent: pct } = usage;
  const global: CompactionConfig = { ratio: settings.compactRatio, maxTokens: settings.compactMaxTokens };
  const globalResolved = resolveCompactionConfig(global);
  const label = t('context.meterLabel', { percent: `${Math.round(pct)}%` });

  const saveOverride = async (next: CompactionConfig) => {
    const clean: CompactionConfig = {};
    if (next.ratio !== undefined) clean.ratio = next.ratio;
    if (next.maxTokens !== undefined) clean.maxTokens = next.maxTokens;
    try {
      const c = await api.conversations.update(conversation.id, {
        compaction: clean.ratio !== undefined || clean.maxTokens !== undefined ? clean : null,
      });
      useApp.getState().upsertConversation(c);
    } catch (e) {
      toast.error(t('common.actionFailed'), { description: (e as Error).message });
    }
  };

  const override = conversation.compaction ?? {};
  const ratioOptions = [
    { value: FOLLOW, label: t('context.followGlobalValue', { value: percent(globalResolved.ratio) }) },
    ...RATIO_STEPS.map((r) => ({ value: String(r), label: percent(r) })),
  ];

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <MenuTooltip menuOpen={open} content={label}>
        <PopoverTrigger aria-label={label} className={cn(triggerClass, 'shrink-0 tabular-nums')}>
          <span className={cn('flex items-center gap-1', TONE_CLASS[tone])}>
            <ProgressRing value={pct} />
            {/* 输入框很窄时只留圆环（需要外层 @container，见 Composer） */}
            <span className="@max-[30rem]:hidden">{Math.round(pct)}%</span>
          </span>
        </PopoverTrigger>
      </MenuTooltip>
      <PopoverContent align="end" className="w-72 p-3">
        <div className="flex flex-col gap-3 text-sm">
          <ContextUsageSummary usage={usage} compactedBefore={compactedBefore} heading={t('context.title')} />

          <SessionUsage
            conversationId={conversation.id}
            open={open}
            // 有的请求不产生消息：一轮结束时再查一次；标题在一轮结束之后才生成，改名说明它的用量已经记下
            version={`${messages.length}:${runId ?? ''}:${conversation.title}`}
            onViewAll={() => {
              setOpen(false);
              useApp.getState().openSettings('usage');
            }}
          />

          {modelRec ? (
            <div className="flex flex-col gap-1.5 border-t border-border pt-3">
              <label className="flex items-center justify-between gap-2 text-xs text-secondary">
                <span className="whitespace-nowrap">{t('context.window')}</span>
                <TokenInput
                  className="w-36"
                  value={modelRec.limitOverrides?.contextWindow}
                  min={CONTEXT_RANGE.min}
                  max={CONTEXT_RANGE.max}
                  invalidMessage={limitInvalidMessage('context.window', CONTEXT_RANGE)}
                  placeholder={t('models.limits.auto', {
                    value: formatTokens(modelRec.autoLimits?.contextWindow ?? modelRec.contextWindow),
                  })}
                  ariaLabel={t('context.window')}
                  onCommit={(v) => void saveModelLimits(modelRec, { ...modelRec.limitOverrides, contextWindow: v })}
                />
              </label>
              <p className={cn('text-xs', limitsUnverified(modelRec) ? 'text-warning' : 'text-tertiary')}>
                {limitsUnverified(modelRec)
                  ? t('models.limits.defaultHint')
                  : t('context.windowHint', { name: modelRec.displayName || modelRec.id })}
              </p>
            </div>
          ) : null}

          <div className="flex flex-col gap-2 border-t border-border pt-3">
            <span className="text-xs font-medium text-secondary">{t('context.sessionSettings')}</span>
            <label className="flex items-center justify-between gap-2 text-xs text-secondary">
              <span className="whitespace-nowrap">{t('context.ratio')}</span>
              <Select
                size="sm"
                align="end"
                className="w-36 shrink-0"
                aria-label={t('context.ratio')}
                options={ratioOptions}
                value={override.ratio !== undefined ? String(override.ratio) : FOLLOW}
                onValueChange={(v) =>
                  void saveOverride({ ...override, ratio: v === FOLLOW ? undefined : Number(v) })
                }
              />
            </label>
            <label className="flex items-center justify-between gap-2 text-xs text-secondary">
              <span className="whitespace-nowrap">{t('context.maxTokens')}</span>
              <MaxTokensInput
                className="w-36 shrink-0"
                value={override.maxTokens}
                placeholder={
                  globalResolved.maxTokens
                    ? t('context.followGlobalValue', { value: formatTokens(globalResolved.maxTokens) })
                    : t('context.followGlobalNone')
                }
                onCommit={(v) => void saveOverride({ ...override, maxTokens: v })}
              />
            </label>
          </div>
        </div>
      </PopoverContent>
    </Popover>
  );
}

/** 压缩触发上限；空值表示不设置（会话里即跟随全局）。 */
export function MaxTokensInput({
  value,
  onCommit,
  placeholder,
  className,
}: {
  value: number | undefined;
  onCommit(v: number | undefined): void;
  placeholder: string;
  className?: string;
}): ReactElement {
  const t = useT();
  return (
    <TokenInput
      className={className}
      value={value}
      onCommit={onCommit}
      min={COMPACT_MAX_TOKENS_MIN}
      max={COMPACT_MAX_TOKENS_MAX}
      invalidMessage={t('context.maxTokensInvalid', { min: formatTokens(COMPACT_MAX_TOKENS_MIN) })}
      placeholder={placeholder}
      ariaLabel={t('context.maxTokens')}
    />
  );
}

/**
 * 本会话累计用量与缓存命中率。只在浮层打开时向主进程查询（会话可能很长，常驻计算没必要）；
 * version 变化说明又有新请求落库，重新查一次。
 */
function SessionUsage({
  conversationId,
  open,
  version,
  onViewAll,
}: {
  conversationId: string;
  open: boolean;
  version: string;
  onViewAll(): void;
}): ReactElement | null {
  const [totals, setTotals] = useState<UsageTotals | null>(null);

  useEffect(() => {
    if (!open) return;
    let alive = true;
    void api.usage
      .conversation(conversationId)
      .then((u) => alive && setTotals(u))
      .catch(() => alive && setTotals(null));
    return () => {
      alive = false;
    };
  }, [open, conversationId, version]);

  if (!totals || totals.requests === 0) return null;
  return <SessionUsageSummary totals={totals} onViewAll={onViewAll} />;
}

export function SessionUsageSummary({ totals, onViewAll }: { totals: UsageTotals; onViewAll(): void }): ReactElement {
  const t = useT();
  const rate = cacheHitRate(totals);
  const cells: Array<[string, number]> = [
    [t('usage.input'), totals.inputTokens],
    [t('usage.cacheRead'), totals.cacheReadTokens],
    [t('usage.cacheWrite'), totals.cacheWriteTokens],
    [t('usage.output'), totals.outputTokens],
  ];
  return (
    <div className="flex flex-col gap-2 border-t border-border pt-3">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-xs font-medium text-secondary">{t('usage.session')}</span>
        <span className="text-xs tabular-nums text-tertiary">
          {formatTokens(totalTokens(totals))} · {t('usage.requestCount', { count: totals.requests })}
        </span>
      </div>
      <div className="grid grid-cols-2 gap-x-4 gap-y-1 text-xs">
        {cells.map(([label, value]) => (
          <div key={label} className="flex items-baseline justify-between gap-2">
            <span className="text-tertiary">{label}</span>
            <span className="tabular-nums text-secondary" title={value.toLocaleString()}>
              {formatTokens(value)}
            </span>
          </div>
        ))}
      </div>
      <div className="flex items-center justify-between gap-2 text-xs">
        <span className="text-tertiary" title={rate === null ? t('usage.noCache') : t('usage.hitRate.hint')}>
          {t('usage.hitRate')}
        </span>
        <span className="font-medium tabular-nums text-primary">{formatRate(rate)}</span>
      </div>
      <div className="flex flex-col gap-0.5 text-xs">
        <div className="flex items-center justify-between gap-2">
          <span className="text-tertiary" title={t('usage.cost.hint')}>
            {t('usage.cost')}
          </span>
          <span className="font-medium tabular-nums text-primary">
            <CostValue cost={totals.cost} focusable={false} />
          </span>
        </div>
        {totals.cost?.partial ? <p className="text-tertiary">{t('usage.cost.partial')}</p> : null}
      </div>
      <button
        type="button"
        onClick={onViewAll}
        className="self-start rounded-sm text-xs text-accent hover:underline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent"
      >
        {t('usage.viewAll')}
      </button>
    </div>
  );
}

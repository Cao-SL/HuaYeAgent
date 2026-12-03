import {
  COMPACT_MAX_TOKENS_MAX,
  COMPACT_MAX_TOKENS_MIN,
  resolveCompactionConfig,
  resolveCompactionTrigger,
  type CanonicalMessage,
  type CompactionConfig,
  type ConversationRecord,
  type Usage,
} from '@huaye/shared';
import {
  Input,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Progress,
  ProgressRing,
  Select,
  cn,
  toast,
} from '@huaye/ui';
import { useEffect, useState, type ReactElement } from 'react';
import { useT } from '../../i18n';
import { api } from '../../lib/api';
import { contextTone, currentContextTokens, type ContextTone } from '../../lib/context-usage';
import { formatTokens } from '../../lib/format';
import { useApp } from '../../stores/app';
import { useModelRecord, type ModelChoice } from './pickers';

const TONE_CLASS: Record<ContextTone, string> = {
  normal: 'text-tertiary',
  warning: 'text-warning',
  danger: 'text-danger',
};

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
  const [compactedBefore, setCompactedBefore] = useState(false);
  const t = useT();

  useEffect(() => {
    const onOpen = () => setOpen(true);
    window.addEventListener(OPEN_CONTEXT_METER_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_CONTEXT_METER_EVENT, onOpen);
  }, []);

  // 压缩状态只在主进程的 kv 里，打开浮层时现查一次即可，不必常驻订阅
  useEffect(() => {
    if (!open) return;
    let alive = true;
    void api.settings
      .getKv<unknown>(`compaction:${conversation.id}`)
      .then((v) => alive && setCompactedBefore(v != null));
    return () => {
      alive = false;
    };
  }, [open, conversation.id]);

  const used = currentContextTokens(messages, liveUsage);
  const ctxWindow = modelRec?.contextWindow ?? 0;
  if (used === null || ctxWindow <= 0) return null;

  const global: CompactionConfig = { ratio: settings.compactRatio, maxTokens: settings.compactMaxTokens };
  const trigger = resolveCompactionTrigger(ctxWindow, global, conversation.compaction);
  const tone = contextTone(used, trigger);
  const pct = Math.min(100, (used / ctxWindow) * 100);
  const globalResolved = resolveCompactionConfig(global);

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
      <PopoverTrigger
        aria-label={t('context.meterLabel', { percent: `${Math.round(pct)}%` })}
        className={cn(
          'no-drag flex h-7 shrink-0 items-center gap-1 rounded-md px-1.5 text-xs tabular-nums outline-none transition-colors hover:bg-subtle focus-visible:ring-2 focus-visible:ring-accent data-[state=open]:bg-subtle',
          TONE_CLASS[tone],
        )}
      >
        <ProgressRing value={pct} />
        {/* 输入框很窄时只留圆环（需要外层 @container，见 Composer） */}
        <span className="@max-[30rem]:hidden">{Math.round(pct)}%</span>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-72 p-3">
        <div className="flex flex-col gap-3 text-sm">
          <div className="flex flex-col gap-1.5">
            <div className="flex items-baseline justify-between gap-2">
              <span className="font-medium text-primary">{t('context.title')}</span>
              <span className="tabular-nums text-secondary">
                {formatTokens(used)} / {formatTokens(ctxWindow)}
              </span>
            </div>
            <Progress value={pct} label={t('context.title')} />
            <p className={cn('text-xs', tone === 'normal' ? 'text-tertiary' : TONE_CLASS[tone])}>
              {tone === 'danger'
                ? t('context.willCompact')
                : t('context.compactAt', { tokens: formatTokens(trigger) })}
            </p>
            {compactedBefore ? <p className="text-xs text-tertiary">{t('context.compactedBefore')}</p> : null}
          </div>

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

/**
 * 失焦或回车时才提交：边打边存会把 "12" 这类中间值当成上限写进去。
 * 空值表示不设置（会话里即跟随全局）。
 */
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
  const [draft, setDraft] = useState(value !== undefined ? String(value) : '');
  useEffect(() => setDraft(value !== undefined ? String(value) : ''), [value]);

  const parsed = draft.trim() === '' ? undefined : Number(draft.replace(/[,_\s]/g, ''));
  const invalid =
    parsed !== undefined &&
    (!Number.isInteger(parsed) || parsed < COMPACT_MAX_TOKENS_MIN || parsed > COMPACT_MAX_TOKENS_MAX);

  const commit = () => {
    if (invalid) {
      toast.error(t('context.maxTokensInvalid', { min: formatTokens(COMPACT_MAX_TOKENS_MIN) }));
      setDraft(value !== undefined ? String(value) : '');
      return;
    }
    if (parsed !== value) onCommit(parsed);
  };

  // 宽度放在外层：放进 <label> 的 flex 行时，直接给 input 的宽度类不生效，会把整行撑出浮层
  return (
    <div className={cn('shrink-0', className)}>
      <Input
        size="sm"
        inputMode="numeric"
        className="tabular-nums"
        aria-label={t('context.maxTokens')}
        placeholder={placeholder}
        invalid={invalid}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            commit();
          }
        }}
      />
    </div>
  );
}

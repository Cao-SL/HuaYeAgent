import { RotateCcw } from 'lucide-react';
import type { ReactElement } from 'react';
import type { ModelRecord } from '@huaye/shared';
import { Button, Popover, PopoverContent, PopoverTrigger, cn, toastUndo } from '@huaye/ui';
import { TokenInput } from '../../components/TokenInput';
import { useT } from '../../i18n';
import { formatTokens } from '../../lib/format';
import {
  CONTEXT_RANGE,
  LIMIT_SOURCE_LABEL,
  OUTPUT_RANGE,
  limitInvalidMessage,
  limitsUnverified,
  saveModelLimits,
} from '../../lib/model-limits';

/**
 * 模型行里的上下文大小：平时只是一个数字，点开就地修改上下文与最大输出。
 * 兜底值用警示色，让「没认出来的模型」在列表里一眼可见；改过的右上角带圆点，与能力标签的修正标记一致。
 */
export function ModelLimitsButton({ model }: { model: ModelRecord }): ReactElement {
  const t = useT();
  const auto = model.autoLimits ?? { contextWindow: model.contextWindow, maxOutputTokens: model.maxOutputTokens };
  const overrides = model.limitOverrides ?? {};
  const unverified = limitsUnverified(model);
  const name = model.displayName || model.id;
  const label = t('models.limits.button', {
    context: formatTokens(model.contextWindow),
    output: formatTokens(model.maxOutputTokens),
  });

  const reset = async () => {
    const previous = model.limitOverrides ?? null;
    await saveModelLimits(model, null);
    toastUndo(t('models.limits.resetDone', { name }), () => void saveModelLimits(model, previous));
  };

  return (
    <Popover>
      <PopoverTrigger
        aria-label={label}
        title={label}
        className={cn(
          'relative h-5 w-12 shrink-0 rounded-sm px-1 text-right text-xs tabular-nums outline-none transition-colors duration-fast',
          'hover:bg-subtle focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent data-[state=open]:bg-subtle',
          unverified ? 'text-warning' : 'text-secondary',
        )}
      >
        {formatTokens(model.contextWindow)}
        {model.limitOverrides ? (
          <span aria-hidden className="absolute -top-0.5 -right-0.5 size-1.5 rounded-full bg-warning ring-2 ring-surface" />
        ) : null}
      </PopoverTrigger>
      <PopoverContent align="end" className="w-72 p-3">
        <div className="flex flex-col gap-3 text-sm">
          <div className="flex min-w-0 flex-col gap-0.5">
            <span className="font-medium text-primary">{t('models.limits.title')}</span>
            <span className="truncate font-mono text-xs text-tertiary" title={model.id}>
              {model.id}
            </span>
          </div>

          <div className="flex flex-col gap-2">
            <label className="flex items-center justify-between gap-2 text-xs text-secondary">
              <span className="whitespace-nowrap">{t('models.limits.context')}</span>
              <TokenInput
                className="w-32"
                value={overrides.contextWindow}
                min={CONTEXT_RANGE.min}
                max={CONTEXT_RANGE.max}
                invalidMessage={limitInvalidMessage('models.limits.context', CONTEXT_RANGE)}
                placeholder={t('models.limits.auto', { value: formatTokens(auto.contextWindow) })}
                ariaLabel={t('models.limits.context')}
                onCommit={(v) => void saveModelLimits(model, { ...overrides, contextWindow: v })}
              />
            </label>
            <label className="flex items-center justify-between gap-2 text-xs text-secondary">
              <span className="whitespace-nowrap">{t('models.limits.output')}</span>
              <TokenInput
                className="w-32"
                value={overrides.maxOutputTokens}
                min={OUTPUT_RANGE.min}
                max={OUTPUT_RANGE.max}
                invalidMessage={limitInvalidMessage('models.limits.output', OUTPUT_RANGE)}
                placeholder={t('models.limits.auto', { value: formatTokens(auto.maxOutputTokens) })}
                ariaLabel={t('models.limits.output')}
                onCommit={(v) => void saveModelLimits(model, { ...overrides, maxOutputTokens: v })}
              />
            </label>
          </div>

          <div className="flex flex-col gap-1 text-xs">
            {unverified ? (
              <p className="text-warning">{t('models.limits.defaultHint')}</p>
            ) : model.limitsSource ? (
              <p className="text-tertiary">{t('models.limits.source', { source: t(LIMIT_SOURCE_LABEL[model.limitsSource]) })}</p>
            ) : null}
            {overrides.maxOutputTokens ? <p className="text-tertiary">{t('models.limits.outputHint')}</p> : null}
          </div>

          {model.limitOverrides ? (
            <Button size="sm" variant="ghost" icon={<RotateCcw />} className="self-start" onClick={() => void reset()}>
              {t('models.limits.reset')}
            </Button>
          ) : null}
        </div>
      </PopoverContent>
    </Popover>
  );
}

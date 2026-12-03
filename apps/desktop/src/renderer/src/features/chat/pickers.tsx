import { useMemo, type ReactElement } from 'react';
import { Brain, Check, ChevronDown, Eye, Sparkles, Wrench } from 'lucide-react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Tooltip,
  cn,
} from '@huaye/ui';
import type { ModelRecord, PermissionMode } from '@huaye/shared';
import { MODES, modeMeta } from '../../lib/modes';
import { THINKING_LEVELS, thinkingLevelMeta, type ThinkingLevel } from '../../lib/thinking';
import { useApp } from '../../stores/app';
import { useT } from '../../i18n';
import { providerDisplayName } from '../settings/constants';

export interface ModelChoice {
  providerId?: string;
  model?: string;
}

export function useModelOptions(): Array<{
  providerId: string;
  providerName: string;
  models: ModelRecord[];
}> {
  const providers = useApp((s) => s.providers);
  const models = useApp((s) => s.models);
  // 演示服务名随语言显示，语言变化也要重算
  const lang = useApp((s) => s.settings.language);
  return useMemo(
    () =>
      providers
        .filter((p) => p.enabled && (p.hasKey || p.protocol === 'mock'))
        .map((p) => ({
          providerId: p.id,
          providerName: providerDisplayName(p),
          models: models.filter((m) => m.providerId === p.id && m.enabled),
        }))
        .filter((g) => g.models.length > 0),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- lang 不在回调里直接读取，但决定 providerDisplayName 的结果
    [providers, models, lang],
  );
}

export function useModelRecord(choice: ModelChoice): ModelRecord | undefined {
  return useApp((s) => s.models.find((m) => m.providerId === choice.providerId && m.id === choice.model));
}

// 输入框窄于 30rem 时（右侧面板打开、小屏）档位标签收起成图标，模型名截断得更短；@max-* 匹配 Composer 上的 @container。
// 「打开文件夹」的文字在 36rem 就先收起（见 Composer），让位给档位标签
const triggerClass =
  'no-drag flex h-7 max-w-[220px] min-w-0 items-center gap-1.5 rounded-md px-2 text-sm text-secondary outline-none transition-colors hover:bg-subtle hover:text-primary focus-visible:ring-2 focus-visible:ring-accent data-[state=open]:bg-subtle data-[state=open]:text-primary';

export function ModelPicker({
  value,
  onChange,
}: {
  value: ModelChoice;
  onChange(v: Required<ModelChoice>): void;
}): ReactElement {
  const groups = useModelOptions();
  const current = useModelRecord(value);
  const t = useT();
  const label = current?.displayName ?? value.model ?? t('picker.chooseModel');

  if (groups.length === 0) {
    return (
      <button
        type="button"
        className={cn(triggerClass, 'text-accent')}
        onClick={() => useApp.getState().openSettings('models')}
      >
        <Sparkles className="size-3.5" strokeWidth={1.75} />
        {t('picker.addModel')}
      </button>
    );
  }

  return (
    <DropdownMenu>
      <Tooltip content={t('picker.switchModel')}>
        <DropdownMenuTrigger className={cn(triggerClass, '@max-[30rem]:max-w-[150px]')}>
          <Sparkles className="size-3.5 shrink-0 text-accent" strokeWidth={1.75} />
          <span className="truncate">{label}</span>
          <ChevronDown className="size-3 shrink-0 text-tertiary" strokeWidth={2} />
        </DropdownMenuTrigger>
      </Tooltip>
      <DropdownMenuContent align="start" className="max-h-[420px] min-w-[260px] overflow-y-auto">
        {groups.map((g, gi) => (
          <div key={g.providerId}>
            {gi > 0 && <DropdownMenuSeparator />}
            <DropdownMenuLabel>{g.providerName}</DropdownMenuLabel>
            {g.models.map((m) => {
              const selected = m.providerId === value.providerId && m.id === value.model;
              return (
                <DropdownMenuItem
                  key={m.id}
                  onSelect={() => onChange({ providerId: m.providerId, model: m.id })}
                >
                  <span className="flex w-4 shrink-0 justify-center">
                    {selected && <Check className="size-3.5 text-accent" strokeWidth={2} />}
                  </span>
                  <span className="min-w-0 flex-1 truncate">{m.displayName}</span>
                  <span className="ml-3 flex shrink-0 items-center gap-1 text-tertiary">
                    {m.capabilities.vision && (
                      <Tooltip content={t('picker.vision')}>
                        <Eye className="size-3" strokeWidth={1.75} />
                      </Tooltip>
                    )}
                    {m.capabilities.tools && (
                      <Tooltip content={t('picker.tools')}>
                        <Wrench className="size-3" strokeWidth={1.75} />
                      </Tooltip>
                    )}
                  </span>
                </DropdownMenuItem>
              );
            })}
          </div>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => useApp.getState().openSettings('models')}>
          {t('picker.manageModels')}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function ModePicker({
  value,
  onChange,
}: {
  value: PermissionMode;
  onChange(m: PermissionMode): void;
}): ReactElement {
  const meta = modeMeta(value);
  const t = useT();
  return (
    <DropdownMenu>
      <Tooltip content={t('picker.modeHint')}>
        <DropdownMenuTrigger className={cn(triggerClass, 'shrink-0')} aria-label={t(meta.label)}>
          <span className={cn('size-2 shrink-0 rounded-full', meta.dot)} />
          <span className={cn('whitespace-nowrap @max-[30rem]:hidden', meta.text)}>{t(meta.label)}</span>
          <ChevronDown className="size-3 shrink-0 text-tertiary" strokeWidth={2} />
        </DropdownMenuTrigger>
      </Tooltip>
      <DropdownMenuContent align="start" className="w-[300px]">
        {MODES.map((m) => (
          <DropdownMenuItem key={m.id} onSelect={() => onChange(m.id)} className="items-start py-2">
            <span className={cn('mt-1.5 size-2 shrink-0 rounded-full', m.dot)} />
            <span className="min-w-0 flex-1">
              <span className="flex items-center gap-2 font-medium">
                {t(m.label)}
                {m.id === value && <Check className="size-3.5 text-accent" strokeWidth={2} />}
              </span>
              <span className="block text-xs whitespace-normal text-tertiary">{t(m.description)}</span>
            </span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** 思考档位：关 / 低 / 中 / 高。开启时触发器用强调色，一眼能看出本轮会深度思考。 */
export function ThinkingPicker({
  value,
  onChange,
}: {
  value: ThinkingLevel;
  onChange(level: ThinkingLevel): void;
}): ReactElement {
  const t = useT();
  const on = value !== 'off';
  return (
    <DropdownMenu>
      <Tooltip content={t('thinking.hint')}>
        <DropdownMenuTrigger
          aria-label={
            on ? t('thinking.trigger', { level: t(thinkingLevelMeta(value).label) }) : t('composer.thinking')
          }
          className={cn(
            triggerClass,
            'shrink-0',
            on &&
              'bg-accent-soft text-accent hover:bg-accent-soft hover:text-accent data-[state=open]:bg-accent-soft data-[state=open]:text-accent',
          )}
        >
          <Brain className="size-3.5 shrink-0" strokeWidth={1.75} />
          <span className="whitespace-nowrap @max-[30rem]:hidden">
            {on
              ? t('thinking.trigger', { level: t(thinkingLevelMeta(value).label) })
              : t('composer.thinking')}
          </span>
          <ChevronDown
            className={cn('size-3 shrink-0', on ? 'text-accent' : 'text-tertiary')}
            strokeWidth={2}
          />
        </DropdownMenuTrigger>
      </Tooltip>
      <DropdownMenuContent align="start" className="w-[260px]">
        <DropdownMenuLabel>{t('thinking.title')}</DropdownMenuLabel>
        {THINKING_LEVELS.map((l) => (
          <DropdownMenuItem key={l.id} onSelect={() => onChange(l.id)} className="items-start py-2">
            <span className="min-w-0 flex-1">
              <span className="flex items-center gap-2 font-medium">
                {t(l.label)}
                {l.id === value && <Check className="size-3.5 text-accent" strokeWidth={2} />}
              </span>
              <span className="block text-xs whitespace-normal text-tertiary">{t(l.description)}</span>
            </span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

import { useMemo, type ReactElement } from 'react';
import { Check, ChevronDown, Eye, Sparkles, Wrench } from 'lucide-react';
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
import { useApp } from '../../stores/app';

export interface ModelChoice {
  providerId?: string;
  model?: string;
}

export function useModelOptions(): Array<{ providerId: string; providerName: string; models: ModelRecord[] }> {
  const providers = useApp((s) => s.providers);
  const models = useApp((s) => s.models);
  return useMemo(
    () =>
      providers
        .filter((p) => p.enabled && (p.hasKey || p.protocol === 'mock'))
        .map((p) => ({ providerId: p.id, providerName: p.name, models: models.filter((m) => m.providerId === p.id && m.enabled) }))
        .filter((g) => g.models.length > 0),
    [providers, models],
  );
}

export function useModelRecord(choice: ModelChoice): ModelRecord | undefined {
  return useApp((s) => s.models.find((m) => m.providerId === choice.providerId && m.id === choice.model));
}

const triggerClass =
  'no-drag flex h-7 max-w-[220px] items-center gap-1.5 rounded-md px-2 text-sm text-secondary outline-none transition-colors hover:bg-subtle hover:text-primary focus-visible:ring-2 focus-visible:ring-accent data-[state=open]:bg-subtle data-[state=open]:text-primary';

export function ModelPicker({ value, onChange }: { value: ModelChoice; onChange(v: Required<ModelChoice>): void }): ReactElement {
  const groups = useModelOptions();
  const current = useModelRecord(value);
  const label = current?.displayName ?? value.model ?? '选择模型';

  if (groups.length === 0) {
    return (
      <button type="button" className={cn(triggerClass, 'text-accent')} onClick={() => useApp.getState().openSettings('models')}>
        <Sparkles className="size-3.5" strokeWidth={1.75} />
        添加模型
      </button>
    );
  }

  return (
    <DropdownMenu>
      <Tooltip content="切换模型">
        <DropdownMenuTrigger className={triggerClass}>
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
                <DropdownMenuItem key={m.id} onSelect={() => onChange({ providerId: m.providerId, model: m.id })}>
                  <span className="flex w-4 shrink-0 justify-center">{selected && <Check className="size-3.5 text-accent" strokeWidth={2} />}</span>
                  <span className="min-w-0 flex-1 truncate">{m.displayName}</span>
                  <span className="ml-3 flex shrink-0 items-center gap-1 text-tertiary">
                    {m.capabilities.vision && (
                      <Tooltip content="支持图片输入">
                        <Eye className="size-3" strokeWidth={1.75} />
                      </Tooltip>
                    )}
                    {m.capabilities.tools && (
                      <Tooltip content="支持工具调用">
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
        <DropdownMenuItem onSelect={() => useApp.getState().openSettings('models')}>管理模型服务…</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function ModePicker({ value, onChange }: { value: PermissionMode; onChange(m: PermissionMode): void }): ReactElement {
  const meta = modeMeta(value);
  return (
    <DropdownMenu>
      <Tooltip content="权限模式：决定 AI 修改文件、执行命令前是否需要你批准">
        <DropdownMenuTrigger className={triggerClass}>
          <span className={cn('size-2 shrink-0 rounded-full', meta.dot)} />
          <span className={meta.text}>{meta.label}</span>
          <ChevronDown className="size-3 shrink-0 text-tertiary" strokeWidth={2} />
        </DropdownMenuTrigger>
      </Tooltip>
      <DropdownMenuContent align="start" className="w-[300px]">
        {MODES.map((m) => (
          <DropdownMenuItem key={m.id} onSelect={() => onChange(m.id)} className="items-start py-2">
            <span className={cn('mt-1.5 size-2 shrink-0 rounded-full', m.dot)} />
            <span className="min-w-0 flex-1">
              <span className="flex items-center gap-2 font-medium">
                {m.label}
                {m.id === value && <Check className="size-3.5 text-accent" strokeWidth={2} />}
              </span>
              <span className="block text-xs whitespace-normal text-tertiary">{m.description}</span>
            </span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

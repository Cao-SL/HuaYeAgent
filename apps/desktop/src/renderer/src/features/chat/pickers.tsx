import { useEffect, useMemo, useRef, type ReactElement, type ReactNode, type RefObject } from 'react';
import { defaultEngine } from '@huaye/shared';
import { ChevronDown, Eye, Wrench } from 'lucide-react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Tooltip,
  cn,
} from '@huaye/ui';
import type { ModelRecord, PermissionMode } from '@huaye/shared';
import { MODES, modeMeta } from '../../lib/modes';
import { useKeys } from '../../lib/keybindings';
import { THINKING_LEVELS, thinkingLevelMeta, type ThinkingLevel } from '../../lib/thinking';
import { useApp } from '../../stores/app';
import { useT } from '../../i18n';
import { providerDisplayName } from '../settings/constants';
import { MenuTooltip } from './composer/MenuTooltip';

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
          models: models.filter((m) => m.providerId === p.id),
        }))
        .filter((g) => g.models.length > 0),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- lang 不在回调里直接读取，但决定 providerDisplayName 的结果
    [providers, models, lang],
  );
}

export function useModelRecord(choice: ModelChoice): ModelRecord | undefined {
  return useApp((s) => s.models.find((m) => m.providerId === choice.providerId && m.id === choice.model));
}

/**
 * 环境行里各项共用的无边框小按钮。打开态用 aria-expanded 而不是 data-state：
 * 外面套着 Tooltip，data-state 会被 Tooltip 自己的开合状态盖掉。
 */
export const triggerClass =
  'no-drag flex h-7 min-w-0 items-center gap-1.5 rounded-md px-2 text-sm text-secondary outline-none transition-colors duration-fast hover:bg-subtle hover:text-primary focus-visible:ring-2 focus-visible:ring-accent aria-expanded:bg-subtle aria-expanded:text-primary';

export function TriggerChevron(): ReactElement {
  return <ChevronDown className="size-3 shrink-0 text-tertiary @max-[28rem]:hidden" strokeWidth={2} />;
}

/** 带说明文字的单选项内容 */
export function OptionText({
  title,
  description,
  dot,
}: {
  title: ReactNode;
  description: ReactNode;
  /** 圆点颜色类 */
  dot?: string;
}): ReactElement {
  return (
    <span className="flex items-start gap-2">
      {dot && (
        <span
          className={cn(
            // 高亮项是主色底，给圆点描一圈边，同色的圆点才看得见
            'mt-1.5 size-2 shrink-0 rounded-full group-data-[highlighted]/item:ring-1 group-data-[highlighted]/item:ring-on-accent',
            dot,
          )}
        />
      )}
      <span className="min-w-0 flex-1">
        <span className="block font-medium">{title}</span>
        <span className="block text-xs whitespace-normal text-tertiary group-data-[highlighted]/item:text-on-accent/90">
          {description}
        </span>
      </span>
    </span>
  );
}

interface MenuControl {
  open: boolean;
  onOpenChange(open: boolean): void;
  /** 用快捷键打开时原来的焦点位置：关闭后还回去，而不是停在触发器上，方便接着打字 */
  returnFocus: RefObject<HTMLElement | null>;
}

function restoreFocus(e: Event, target: RefObject<HTMLElement | null>): void {
  const el = target.current;
  target.current = null;
  if (!el?.isConnected) return;
  e.preventDefault();
  el.focus();
}

/** 权限模式的单选列表：环境行的菜单与「+」里的子菜单共用 */
export function ModeMenuItems({
  value,
  onChange,
}: {
  value: PermissionMode;
  onChange(m: PermissionMode): void;
}): ReactElement {
  const t = useT();
  return (
    <DropdownMenuRadioGroup value={value} onValueChange={(v) => onChange(modeMeta(v as PermissionMode).id)}>
      {MODES.map((m) => (
        <DropdownMenuRadioItem key={m.id} value={m.id} className="py-2">
          <OptionText title={t(m.label)} description={t(m.description)} dot={m.dot} />
        </DropdownMenuRadioItem>
      ))}
    </DropdownMenuRadioGroup>
  );
}

export function ModePicker({
  value,
  onChange,
  open,
  onOpenChange,
  returnFocus,
}: {
  value: PermissionMode;
  onChange(m: PermissionMode): void;
} & MenuControl): ReactElement {
  const meta = modeMeta(value);
  const keys = useKeys('mode-menu');
  const t = useT();
  const label = t('composer.env.mode', { name: t(meta.label) });
  return (
    <DropdownMenu open={open} onOpenChange={onOpenChange}>
      <MenuTooltip menuOpen={open} content={label} shortcut={keys}>
        <DropdownMenuTrigger className={cn(triggerClass, 'shrink-0')} aria-label={label}>
          <span className={cn('size-2 shrink-0 rounded-full', meta.dot)} />
          <span className={cn('whitespace-nowrap @max-[28rem]:hidden', meta.text)}>{t(meta.label)}</span>
          <TriggerChevron />
        </DropdownMenuTrigger>
      </MenuTooltip>
      <DropdownMenuContent
        align="start"
        numberKeys
        className="w-[300px]"
        onCloseAutoFocus={(e) => restoreFocus(e, returnFocus)}
      >
        <ModeMenuItems value={value} onChange={onChange} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function EffortItems({
  value,
  onChange,
  focusCurrent,
  cli,
}: {
  value: ThinkingLevel;
  onChange(level: ThinkingLevel): void;
  focusCurrent: boolean;
  /** 这个模型由 Claude CLI 运行 */
  cli: boolean;
}): ReactElement {
  const t = useT();
  const group = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!focusCurrent) return;
    // 菜单打开时 Radix 会先聚焦第一项，等它做完再移到当前档位
    const frame = requestAnimationFrame(() =>
      group.current?.querySelector<HTMLElement>('[role="menuitemradio"][aria-checked="true"]')?.focus(),
    );
    return () => cancelAnimationFrame(frame);
  }, [focusCurrent]);
  return (
    <DropdownMenuRadioGroup
      ref={group}
      value={value}
      onValueChange={(v) => onChange(thinkingLevelMeta(v as ThinkingLevel).id)}
    >
      <DropdownMenuLabel>{t('thinking.title')}</DropdownMenuLabel>
      {THINKING_LEVELS.map((l) => (
        <DropdownMenuRadioItem key={l.id} value={l.id} className="py-1">
          {/* 新的 Claude 模型在 CLI 里关不掉思考：选「关」只是不显示，照实说明，免得用户以为省了用量 */}
          <OptionText title={t(l.label)} description={t(cli && l.id === 'off' ? 'thinking.off.cliDesc' : l.description)} />
        </DropdownMenuRadioItem>
      ))}
    </DropdownMenuRadioGroup>
  );
}

/** 模型与思考强度合在一个菜单里：强度只对支持思考的模型有意义，跟着模型一起选 */
export function ModelPicker({
  value,
  onChange,
  thinking,
  onThinkingChange,
  open,
  onOpenChange,
  focusEffort,
  returnFocus,
}: {
  value: ModelChoice;
  onChange(v: Required<ModelChoice>): void;
  thinking: ThinkingLevel;
  onThinkingChange(level: ThinkingLevel): void;
  /** 打开后焦点落在当前思考强度上 */
  focusEffort: boolean;
} & MenuControl): ReactElement {
  const groups = useModelOptions();
  const current = useModelRecord(value);
  const keys = useKeys('model-menu');
  const t = useT();
  const name = current?.displayName ?? value.model;
  const canThink = !!current?.capabilities.thinking;
  const level = canThink && thinking !== 'off' ? t(thinkingLevelMeta(thinking).label) : null;

  if (groups.length === 0) {
    return (
      <button
        type="button"
        className={cn(triggerClass, 'shrink-0')}
        onClick={() => useApp.getState().openSettings('models')}
      >
        {t('picker.addModel')}
      </button>
    );
  }

  const label = !name
    ? t('picker.chooseModel')
    : level
      ? t('composer.env.modelEffort', { name, level })
      : t('composer.env.model', { name });

  return (
    <DropdownMenu open={open} onOpenChange={onOpenChange}>
      <MenuTooltip menuOpen={open} content={label} shortcut={keys}>
        <DropdownMenuTrigger aria-label={label} className={cn(triggerClass, 'max-w-[240px] @max-[28rem]:max-w-[160px]')}>
          <span className="flex min-w-0">
            <span className="truncate">{name ?? t('picker.chooseModel')}</span>
            {level && <span className="shrink-0 whitespace-pre"> · {level}</span>}
          </span>
          <TriggerChevron />
        </DropdownMenuTrigger>
      </MenuTooltip>
      <DropdownMenuContent
        align="end"
        numberKeys
        className="w-[280px]"
        onCloseAutoFocus={(e) => restoreFocus(e, returnFocus)}
      >
        {/* 模型多时只滚动这一段，思考强度始终看得到 */}
        <div className="max-h-[min(280px,40vh)] overflow-y-auto">
          {groups.map((g, gi) => (
            <DropdownMenuRadioGroup
              key={g.providerId}
              value={g.providerId === value.providerId ? value.model : undefined}
              onValueChange={(model) => onChange({ providerId: g.providerId, model })}
            >
              {gi > 0 && <DropdownMenuSeparator />}
              <DropdownMenuLabel>{g.providerName}</DropdownMenuLabel>
              {g.models.map((m) => (
                <DropdownMenuRadioItem key={m.id} value={m.id}>
                  <span className="flex items-center gap-3">
                    <span className="min-w-0 flex-1 truncate" title={m.displayName}>
                      {m.displayName}
                    </span>
                    <span className="flex shrink-0 items-center gap-1">
                      {m.capabilities.vision && (
                        <Tooltip content={t('picker.vision')}>
                          <Eye strokeWidth={1.75} />
                        </Tooltip>
                      )}
                      {m.capabilities.tools && (
                        <Tooltip content={t('picker.tools')}>
                          <Wrench strokeWidth={1.75} />
                        </Tooltip>
                      )}
                    </span>
                  </span>
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          ))}
        </div>
        <DropdownMenuSeparator />
        <DropdownMenuItem inset onSelect={() => useApp.getState().openSettings('models')}>
          {t('picker.manageModels')}
        </DropdownMenuItem>
        {canThink && (
          <>
            <DropdownMenuSeparator />
            <EffortItems value={thinking} onChange={onThinkingChange} focusCurrent={focusEffort} cli={(current?.engine ?? defaultEngine(value.model ?? '')) === 'cli'} />
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

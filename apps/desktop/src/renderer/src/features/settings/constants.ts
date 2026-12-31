import type { AccentSetting, ModelRecord, PermissionMode, Protocol, ProviderError, ProviderErrorKind, ProviderRecord } from '@huaye/shared';
import { PERMISSION_MODES } from '@huaye/shared';
import type { BadgeTone, SelectOption } from '@huaye/ui';
import { DICTIONARIES, getLanguage, t, type MessageKey } from '../../i18n/core';

// 以下文案都在调用时翻译（而不是模块加载时求值），这样切换语言后重新渲染即可生效

const PROTOCOL_LABEL_KEYS: Record<Protocol, MessageKey | null> = {
  openai: 'protocol.openai',
  anthropic: null,
  gemini: null,
  mock: 'protocol.mock',
};
const PROTOCOL_BRANDS: Record<Protocol, string> = { openai: 'OpenAI', anthropic: 'Anthropic', gemini: 'Google Gemini', mock: '' };

export function protocolLabel(p: Protocol): string {
  const key = PROTOCOL_LABEL_KEYS[p];
  return key ? t(key) : PROTOCOL_BRANDS[p];
}

/** 新建服务时按协议给一个默认名字，省去用户命名；名字会存进数据库，取创建时的界面语言 */
export function protocolDefaultName(p: Protocol): string {
  return p === 'mock' ? t('protocol.mockName') : { openai: 'OpenAI', anthropic: 'Anthropic', gemini: 'Gemini' }[p];
}

/**
 * 显示用的服务名。演示服务的默认名是按创建时语言存进数据库的（E2E / 引导页自动创建），
 * 只要用户没改过名，就按当前语言显示；用户自己起的名字原样显示。
 */
export function providerDisplayName(p: Pick<ProviderRecord, 'name' | 'protocol'>): string {
  if (p.protocol !== 'mock') return p.name;
  const isDefault = Object.values(DICTIONARIES).some((d) => d['protocol.mockName'] === p.name);
  return isDefault ? t('protocol.mockName') : p.name;
}

export function protocolOptions(): SelectOption<Protocol>[] {
  return (['openai', 'anthropic', 'gemini'] as const).map((p) => ({ value: p, label: protocolLabel(p) }));
}

const MODE_LABEL_KEYS: Record<PermissionMode, MessageKey> = {
  plan: 'mode.plan',
  ask: 'mode.ask',
  auto: 'mode.auto',
  smart: 'mode.smart',
  full: 'mode.full',
};

/** 设置页用的模式说明，比输入框切换器里的更完整 */
const MODE_DETAIL_KEYS: Record<PermissionMode, MessageKey> = {
  plan: 'mode.plan.detail',
  ask: 'mode.ask.detail',
  auto: 'mode.auto.detail',
  smart: 'mode.smart.detail',
  full: 'mode.full.detail',
};

export function modeLabel(m: PermissionMode): string {
  return t(MODE_LABEL_KEYS[m]);
}

export function modeDetail(m: PermissionMode): string {
  return t(MODE_DETAIL_KEYS[m]);
}

/** 与输入框权限切换器的颜色提示一致（DESIGN 4.2，见 lib/modes.ts） */
export const MODE_TONES: Record<PermissionMode, BadgeTone> = {
  plan: 'neutral',
  ask: 'accent',
  auto: 'success',
  smart: 'strong',
  full: 'warning',
};

export function modeOptions(): SelectOption<PermissionMode>[] {
  return PERMISSION_MODES.map((m) => ({ value: m.id, label: modeLabel(m.id), description: modeDetail(m.id) }));
}

export const ACCENTS: Array<{ id: AccentSetting; label: MessageKey; swatch: string }> = [
  // 色块直接引用 theme.css 中的 --swatch-* token，而不是在这里写色值
  { id: 'indigo', label: 'accent.indigo', swatch: 'bg-(--swatch-indigo)' },
  { id: 'blue', label: 'accent.blue', swatch: 'bg-(--swatch-blue)' },
  { id: 'teal', label: 'accent.teal', swatch: 'bg-(--swatch-teal)' },
  { id: 'green', label: 'accent.green', swatch: 'bg-(--swatch-green)' },
  { id: 'orange', label: 'accent.orange', swatch: 'bg-(--swatch-orange)' },
  { id: 'rose', label: 'accent.rose', swatch: 'bg-(--swatch-rose)' },
];

const SEP = '::';

/** 下拉框只能承载一个字符串值，用「服务ID::模型ID」同时定位服务与模型 */
export function modelKey(providerId: string, modelId: string): string {
  return `${providerId}${SEP}${modelId}`;
}

export function parseModelKey(key: string): { providerId: string; modelId: string } | null {
  const i = key.indexOf(SEP);
  if (i <= 0) return null;
  return { providerId: key.slice(0, i), modelId: key.slice(i + SEP.length) };
}

/** 已启用服务中已添加的模型，作为下拉选项 */
export function chatModelOptions(providers: ProviderRecord[], models: ModelRecord[]): SelectOption[] {
  const enabled = new Map(providers.filter((p) => p.enabled).map((p) => [p.id, p]));
  return models
    .filter((m) => enabled.has(m.providerId))
    .map((m) => {
      const p = enabled.get(m.providerId);
      return { value: modelKey(m.providerId, m.id), label: m.displayName || m.id, description: p ? providerDisplayName(p) : undefined };
    });
}

export function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 10_000) return `${(n / 1000).toFixed(1)}K`;
  return n.toLocaleString(getLanguage());
}

const ERROR_HINTS: Partial<Record<ProviderErrorKind, MessageKey>> = {
  auth: 'provider.error.auth',
  rate_limit: 'provider.error.rateLimit',
  network: 'provider.error.network',
  server: 'provider.error.server',
  invalid_request: 'provider.error.invalidRequest',
};

/** 说人话的错误：先给可行动的提示，再附原始信息便于排查 */
export function describeProviderError(error: ProviderError): string {
  const key = ERROR_HINTS[error.kind];
  if (!key) return error.message;
  const hint = t(key);
  return error.message && error.message !== hint ? t('provider.error.withDetail', { hint, message: error.message }) : hint;
}

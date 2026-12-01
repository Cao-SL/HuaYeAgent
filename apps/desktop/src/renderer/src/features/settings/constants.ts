import type { AccentSetting, ModelRecord, PermissionMode, Protocol, ProviderError, ProviderErrorKind, ProviderRecord } from '@huaye/shared';
import { PERMISSION_MODES } from '@huaye/shared';
import type { BadgeTone, SelectOption } from '@huaye/ui';

export const PROTOCOL_LABELS: Record<Protocol, string> = {
  openai: 'OpenAI 兼容',
  anthropic: 'Anthropic',
  gemini: 'Google Gemini',
  mock: '演示（离线）',
};

/** 新建服务时按协议给一个默认名字，省去用户命名 */
export const PROTOCOL_DEFAULT_NAMES: Record<Protocol, string> = {
  openai: 'OpenAI',
  anthropic: 'Anthropic',
  gemini: 'Gemini',
  mock: '演示模型',
};

export const PROTOCOL_OPTIONS: SelectOption<Protocol>[] = (['openai', 'anthropic', 'gemini'] as const).map((p) => ({
  value: p,
  label: PROTOCOL_LABELS[p],
}));

export const MODE_LABELS: Record<PermissionMode, string> = {
  plan: '只读规划',
  ask: '请求批准',
  auto: '自动编辑',
  full: '完全访问',
};

/** 与输入框权限切换器的颜色提示一致（DESIGN 4.2：只读灰、请求蓝、自动绿、完全橙） */
export const MODE_TONES: Record<PermissionMode, BadgeTone> = {
  plan: 'neutral',
  ask: 'accent',
  auto: 'success',
  full: 'warning',
};

export const MODE_OPTIONS: SelectOption<PermissionMode>[] = PERMISSION_MODES.map((m) => ({
  value: m.id,
  label: MODE_LABELS[m.id],
  description: m.description,
}));

export const ACCENTS: Array<{ id: AccentSetting; label: string; swatch: string }> = [
  // 色块直接引用 theme.css 中的 --swatch-* token，而不是在这里写色值
  { id: 'indigo', label: '靛蓝', swatch: 'bg-(--swatch-indigo)' },
  { id: 'blue', label: '蓝色', swatch: 'bg-(--swatch-blue)' },
  { id: 'teal', label: '青色', swatch: 'bg-(--swatch-teal)' },
  { id: 'green', label: '绿色', swatch: 'bg-(--swatch-green)' },
  { id: 'orange', label: '橙色', swatch: 'bg-(--swatch-orange)' },
  { id: 'rose', label: '玫红', swatch: 'bg-(--swatch-rose)' },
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

/** 已启用服务中已启用的模型，作为下拉选项 */
export function chatModelOptions(providers: ProviderRecord[], models: ModelRecord[]): SelectOption[] {
  const enabled = new Map(providers.filter((p) => p.enabled).map((p) => [p.id, p]));
  return models
    .filter((m) => m.enabled && enabled.has(m.providerId))
    .map((m) => ({
      value: modelKey(m.providerId, m.id),
      label: m.displayName || m.id,
      description: enabled.get(m.providerId)?.name,
    }));
}

export function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 10_000) return `${(n / 1000).toFixed(1)}K`;
  return n.toLocaleString('zh-CN');
}

const ERROR_HINTS: Partial<Record<ProviderErrorKind, string>> = {
  auth: 'API Key 无效或没有权限',
  rate_limit: '请求过于频繁或额度不足',
  network: '网络连接失败，请检查网络或 Base URL',
  server: '服务端暂时不可用',
  invalid_request: '请求被拒绝，请检查 Base URL 与协议是否匹配',
};

/** 说人话的错误：先给可行动的提示，再附原始信息便于排查 */
export function describeProviderError(error: ProviderError): string {
  const hint = ERROR_HINTS[error.kind];
  if (!hint) return error.message;
  return error.message && error.message !== hint ? `${hint}：${error.message}` : hint;
}

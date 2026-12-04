import {
  CONTEXT_WINDOW_MAX,
  CONTEXT_WINDOW_MIN,
  MAX_OUTPUT_MAX,
  MAX_OUTPUT_MIN,
  type ModelLimitOverrides,
  type ModelLimitSource,
  type ModelRecord,
} from '@huaye/shared';
import { toast } from '@huaye/ui';
import { t, type MessageKey } from '../i18n';
import { useApp } from '../stores/app';
import { api } from './api';
import { formatTokenDraft } from './format';

export const LIMIT_SOURCE_LABEL: Record<ModelLimitSource, MessageKey> = {
  provider: 'models.limits.source.provider',
  suffix: 'models.limits.source.suffix',
  builtin: 'models.limits.source.builtin',
  inferred: 'models.limits.source.inferred',
  default: 'models.limits.source.default',
};

export const CONTEXT_RANGE = { min: CONTEXT_WINDOW_MIN, max: CONTEXT_WINDOW_MAX } as const;
export const OUTPUT_RANGE = { min: MAX_OUTPUT_MIN, max: MAX_OUTPUT_MAX } as const;

export function limitInvalidMessage(field: MessageKey, range: { min: number; max: number }): string {
  return t('models.limits.invalid', { field: t(field), min: formatTokenDraft(range.min), max: formatTokenDraft(range.max) });
}

/** 只有用户没改过、且自动值是兜底的才算「可疑」：改过就说明用户已经确认过 */
export function limitsUnverified(m: ModelRecord): boolean {
  return m.limitsSource === 'default' && !m.limitOverrides?.contextWindow;
}

/** 合并修正后保存；字段为 undefined 表示该项恢复自动，全部恢复时存 null。 */
export async function saveModelLimits(m: ModelRecord, next: ModelLimitOverrides | null): Promise<void> {
  const clean: ModelLimitOverrides = {};
  if (next?.contextWindow !== undefined) clean.contextWindow = next.contextWindow;
  if (next?.maxOutputTokens !== undefined) clean.maxOutputTokens = next.maxOutputTokens;
  try {
    await api.providers.setModelLimits(m.providerId, m.id, Object.keys(clean).length ? clean : null);
  } catch (e) {
    toast.error(t('common.actionFailed'), { description: e instanceof Error ? e.message : String(e) });
  }
  await useApp.getState().refreshProviders();
}

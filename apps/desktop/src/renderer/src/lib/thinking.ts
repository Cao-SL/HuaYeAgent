import type { AppSettings, ThinkingEffort } from '@huaye/shared';
import type { MessageKey } from '../i18n/core';

/** 界面上的思考档位：「关」对应 thinkingEnabled=false，其余对应开启 + 强度，两项设置合成一个选择。 */
export type ThinkingLevel = 'off' | ThinkingEffort;

export interface ThinkingLevelMeta {
  id: ThinkingLevel;
  label: MessageKey;
  description: MessageKey;
}

export const THINKING_LEVELS: ThinkingLevelMeta[] = [
  { id: 'off', label: 'thinking.off', description: 'thinking.off.desc' },
  { id: 'low', label: 'thinking.low', description: 'thinking.low.desc' },
  { id: 'medium', label: 'thinking.medium', description: 'thinking.medium.desc' },
  { id: 'high', label: 'thinking.high', description: 'thinking.high.desc' },
];

export function thinkingLevelOf(settings: Pick<AppSettings, 'thinkingEnabled' | 'thinkingEffort'>): ThinkingLevel {
  return settings.thinkingEnabled ? (settings.thinkingEffort ?? 'medium') : 'off';
}

/** 选「关」时保留原强度，再打开时回到用户上次的档位。 */
export function thinkingLevelPatch(level: ThinkingLevel): Partial<AppSettings> {
  return level === 'off' ? { thinkingEnabled: false } : { thinkingEnabled: true, thinkingEffort: level };
}

export function thinkingLevelMeta(level: ThinkingLevel): ThinkingLevelMeta {
  return THINKING_LEVELS.find((l) => l.id === level) ?? THINKING_LEVELS[2]!;
}

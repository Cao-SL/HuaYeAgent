import type { MemoryType } from '@huaye/shared';
import type { MessageKey } from '../i18n/core';

export const MEMORY_TYPE_LABELS: Record<MemoryType, MessageKey> = {
  user: 'memory.type.user',
  feedback: 'memory.type.feedback',
  project: 'memory.type.project',
  reference: 'memory.type.reference',
};

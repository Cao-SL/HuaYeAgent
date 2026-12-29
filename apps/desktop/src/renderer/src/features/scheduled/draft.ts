import { validateCron, type PermissionMode, type ScheduledTask, type TaskSchedule } from '@huaye/shared';
import type { ScheduledTaskInput } from '../../../../shared/api';
import { t } from '../../i18n/core';
import { clock } from './describe';

export const NAME_MAX = 80;
export const PROMPT_MAX = 20_000;

/** 表单里的原始内容。各种频率的输入都留着，来回切换频率时填过的不丢 */
export interface TaskDraft {
  name: string;
  prompt: string;
  /** 空串表示不使用文件夹 */
  projectId: string;
  /** 空串表示默认模型 */
  modelKey: string;
  mode: PermissionMode;
  kind: TaskSchedule['kind'];
  time: string;
  day: number;
  minute: string;
  expr: string;
}

export type DraftField = 'name' | 'prompt' | 'project' | 'schedule';
export type DraftErrors = Partial<Record<DraftField, string>>;

const SEP = '\n';

export function modelKey(choice: { providerId?: string; model?: string }): string {
  return choice.providerId && choice.model ? `${choice.providerId}${SEP}${choice.model}` : '';
}

export function parseModelKey(key: string): { providerId?: string; model?: string } {
  const i = key.indexOf(SEP);
  return i < 0 ? {} : { providerId: key.slice(0, i), model: key.slice(i + SEP.length) };
}

export function toDraft(task?: ScheduledTask): TaskDraft {
  const s = task?.schedule;
  return {
    name: task?.name ?? '',
    prompt: task?.prompt ?? '',
    projectId: task?.projectId ?? '',
    modelKey: task ? modelKey(task) : '',
    // 不跟随全局默认：定时运行时没人看着，默认「手动」的话第一步就会停住
    mode: task?.mode ?? 'auto',
    kind: s?.kind ?? 'daily',
    time: s && 'hour' in s ? clock(s) : '09:00',
    day: s?.kind === 'weekly' ? s.day : 1,
    minute: s?.kind === 'hourly' ? String(s.minute) : '0',
    expr: s?.kind === 'cron' ? s.expr : '0 9 * * 1',
  };
}

export function draftSchedule(d: TaskDraft): { schedule: TaskSchedule } | { error: string } {
  switch (d.kind) {
    case 'manual':
      return { schedule: { kind: 'manual' } };
    case 'hourly': {
      const text = d.minute.trim();
      const minute = Number(text);
      if (!/^\d{1,2}$/.test(text) || minute > 59) return { error: t('scheduled.error.minute') };
      return { schedule: { kind: 'hourly', minute } };
    }
    case 'cron': {
      const expr = d.expr.trim();
      const bad = validateCron(expr);
      if (bad) return { error: t(bad === 'syntax' ? 'scheduled.error.cronSyntax' : 'scheduled.error.cronFrequent') };
      return { schedule: { kind: 'cron', expr } };
    }
    default: {
      const m = /^(\d{2}):(\d{2})/.exec(d.time);
      if (!m) return { error: t('scheduled.error.time') };
      const at = { hour: Number(m[1]), minute: Number(m[2]) };
      return { schedule: d.kind === 'weekly' ? { kind: 'weekly', day: d.day, ...at } : { kind: d.kind, ...at } };
    }
  }
}

export function checkDraft(d: TaskDraft, hasProject: (id: string) => boolean): { input: ScheduledTaskInput } | { errors: DraftErrors } {
  const errors: DraftErrors = {};
  const name = d.name.trim();
  const prompt = d.prompt.trim();
  if (!name) errors.name = t('scheduled.error.nameEmpty');
  else if (name.length > NAME_MAX) errors.name = t('scheduled.error.nameLong', { max: NAME_MAX });
  if (!prompt) errors.prompt = t('scheduled.error.promptEmpty');
  else if (prompt.length > PROMPT_MAX) errors.prompt = t('scheduled.error.promptLong', { max: PROMPT_MAX });
  if (d.projectId && !hasProject(d.projectId)) errors.project = t('scheduled.error.projectGone');
  const s = draftSchedule(d);
  if ('error' in s) return { errors: { ...errors, schedule: s.error } };
  if (Object.keys(errors).length) return { errors };
  return {
    input: { name, prompt, ...(d.projectId ? { projectId: d.projectId } : {}), ...parseModelKey(d.modelKey), mode: d.mode, schedule: s.schedule },
  };
}

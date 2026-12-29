import type { ReactElement } from 'react';
import { nextRun, type TaskSchedule } from '@huaye/shared';
import { Input, Select } from '@huaye/ui';
import type { MessageKey } from '../../i18n/core';
import { useT } from '../../i18n';
import { DAY_KEYS, formatNext } from './describe';
import { draftSchedule, type TaskDraft } from './draft';

const KINDS: ReadonlyArray<{ value: TaskSchedule['kind']; label: MessageKey }> = [
  { value: 'hourly', label: 'scheduled.kind.hourly' },
  { value: 'daily', label: 'scheduled.kind.daily' },
  { value: 'weekdays', label: 'scheduled.kind.weekdays' },
  { value: 'weekly', label: 'scheduled.kind.weekly' },
  { value: 'manual', label: 'scheduled.kind.manual' },
  { value: 'cron', label: 'scheduled.kind.cron' },
];
/** 周一排在最前 */
const DAY_ORDER = [1, 2, 3, 4, 5, 6, 0];

/** 频率选择 + 随频率变化的时间输入。下方一行实时说明下次什么时候运行，或者哪里填错了 */
export function ScheduleFields({ id, draft, onChange }: { id: string; draft: TaskDraft; onChange(patch: Partial<TaskDraft>): void }): ReactElement {
  const t = useT();
  const r = draftSchedule(draft);
  const error = 'error' in r ? r.error : undefined;
  const next = 'error' in r ? null : nextRun(r.schedule, Date.now());
  const messageId = `${id}-message`;
  const describedBy = { invalid: !!error, 'aria-describedby': messageId };
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <Select
          id={id}
          className="w-52"
          value={draft.kind}
          onValueChange={(kind) => onChange({ kind })}
          options={KINDS.map((k) => ({ value: k.value, label: t(k.label) }))}
        />
        {draft.kind === 'weekly' && (
          <Select
            aria-label={t('scheduled.field.day')}
            className="w-32"
            value={String(draft.day)}
            onValueChange={(v) => onChange({ day: Number(v) })}
            options={DAY_ORDER.map((d) => ({ value: String(d), label: t(DAY_KEYS[d]!) }))}
          />
        )}
        {(draft.kind === 'daily' || draft.kind === 'weekdays' || draft.kind === 'weekly') && (
          <Input
            type="time"
            required
            aria-label={t('scheduled.field.time')}
            className="w-32"
            value={draft.time}
            onChange={(e) => onChange({ time: e.target.value })}
            {...describedBy}
          />
        )}
        {draft.kind === 'hourly' && (
          <Input
            inputMode="numeric"
            aria-label={t('scheduled.field.minute')}
            className="w-20"
            value={draft.minute}
            onChange={(e) => onChange({ minute: e.target.value })}
            {...describedBy}
          />
        )}
        {draft.kind === 'cron' && (
          <Input
            aria-label={t('scheduled.field.expr')}
            className="w-52 font-mono"
            spellCheck={false}
            autoComplete="off"
            maxLength={200}
            value={draft.expr}
            onChange={(e) => onChange({ expr: e.target.value })}
            {...describedBy}
          />
        )}
      </div>
      <p id={messageId} aria-live="polite" className={error ? 'text-xs text-danger' : 'text-xs text-tertiary'}>
        {error ??
          (draft.kind === 'manual'
            ? t('scheduled.nextManual')
            : next === null
              ? t('scheduled.nextNever')
              : t('scheduled.nextRun', { time: formatNext(next) }))}
      </p>
      {draft.kind === 'hourly' && <p className="text-xs text-tertiary">{t('scheduled.field.minute')}</p>}
      {draft.kind === 'cron' && <p className="text-xs text-tertiary">{t('scheduled.field.exprHint')}</p>}
    </>
  );
}

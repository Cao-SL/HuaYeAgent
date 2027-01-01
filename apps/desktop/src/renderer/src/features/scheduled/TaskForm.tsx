import { useId, useRef, useState, type FormEvent, type ReactElement, type ReactNode } from 'react';
import { ArrowLeft } from 'lucide-react';
import { Button, Input, Select, Textarea, cn } from '@huaye/ui';
import type { ProjectRecord } from '@huaye/shared';
import type { ScheduledTaskInfo } from '../../../../shared/api';
import { api } from '../../lib/api';
import { MODES } from '../../lib/modes';
import { projectPlace } from '../../lib/project-place';
import type { MessageKey } from '../../i18n/core';
import { useT } from '../../i18n';
import { useApp } from '../../stores/app';
import { useModelOptions } from '../chat/pickers';
import { attempt } from '../panel/shared';
import { checkDraft, modelKey, parseModelKey, toDraft, type DraftField, type TaskDraft } from './draft';
import { ScheduleFields } from './ScheduleFields';

const MODE_HINTS: Record<TaskDraft['mode'], MessageKey> = {
  ask: 'scheduled.modeHint.ask',
  auto: 'scheduled.modeHint.auto',
  smart: 'scheduled.modeHint.smart',
  plan: 'scheduled.modeHint.plan',
  full: 'scheduled.modeHint.full',
};
const FIELDS: readonly DraftField[] = ['name', 'prompt', 'project', 'schedule'];

function FormField({ id, label, error, hint, warn, children }: { id: string; label: string; error?: string; hint?: string; warn?: boolean; children: ReactNode }): ReactElement {
  return (
    <div className="flex flex-col items-start gap-1.5">
      <label htmlFor={id} className="text-xs font-medium text-secondary">
        {label}
      </label>
      {children}
      {(error ?? hint) && (
        <p id={`${id}-message`} className={cn('text-xs', error ? 'text-danger' : warn ? 'text-warning' : 'text-tertiary')}>
          {error ?? hint}
        </p>
      )}
    </div>
  );
}

/** 独立副本（git worktree）也登记成项目，但随时可能被清理，不适合当定时任务的文件夹 */
const isCopy = (p: ProjectRecord & { parentId?: string }): boolean => !!p.parentId;

export function TaskForm({ task, onCancel, onSaved }: { task?: ScheduledTaskInfo; onCancel(): void; onSaved(task: ScheduledTaskInfo): void }): ReactElement {
  const t = useT();
  const uid = useId();
  const ids: Record<DraftField | 'model' | 'mode', string> = {
    name: `${uid}-name`,
    prompt: `${uid}-prompt`,
    project: `${uid}-project`,
    schedule: `${uid}-schedule`,
    model: `${uid}-model`,
    mode: `${uid}-mode`,
  };
  const form = useRef<HTMLFormElement>(null);
  const [draft, setDraft] = useState(() => toDraft(task));
  const [submitted, setSubmitted] = useState(false);
  const [saving, setSaving] = useState(false);
  const patch = (p: Partial<TaskDraft>): void => setDraft((d) => ({ ...d, ...p }));

  const allProjects = useApp((s) => s.projects);
  // 编辑旧任务时，已经选中的即使是副本也要列出来，否则会显示成没选
  const projects = allProjects.filter((p) => !isCopy(p) || p.id === draft.projectId);
  const groups = useModelOptions();
  const defaultModel = useApp((s) => s.models.find((m) => m.providerId === s.settings.defaultProviderId && m.id === s.settings.defaultModel));

  const modelOptions = [
    {
      value: '',
      label: defaultModel ? t('scheduled.field.defaultModelNamed', { name: defaultModel.displayName }) : t('scheduled.field.defaultModel'),
    },
    ...groups.flatMap((g) => g.models.map((m) => ({ value: modelKey({ providerId: g.providerId, model: m.id }), label: m.displayName, description: g.providerName }))),
  ];
  if (!modelOptions.some((o) => o.value === draft.modelKey)) {
    modelOptions.push({ value: draft.modelKey, label: t('scheduled.field.modelGone', { name: parseModelKey(draft.modelKey).model ?? '' }) });
  }

  const checked = checkDraft(draft, (id) => projects.some((p) => p.id === id));
  // 还没点过保存时不标红，免得一打开就满屏错误；频率那一行例外，它本来就是实时说明
  const errors = submitted && 'errors' in checked ? checked.errors : {};

  const submit = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (saving) return;
    setSubmitted(true);
    if ('errors' in checked) {
      const first = FIELDS.find((f) => checked.errors[f]);
      if (first) form.current?.querySelector<HTMLElement>(`#${CSS.escape(ids[first])}`)?.focus();
      return;
    }
    setSaving(true);
    const saved = await attempt(() => api.scheduled.upsert({ ...checked.input, ...(task ? { id: task.id } : {}) }), t('common.saveFailed'));
    setSaving(false);
    if (saved) onSaved(saved);
  };

  return (
    <form ref={form} noValidate onSubmit={(e) => void submit(e)}>
      <Button variant="ghost" size="sm" icon={<ArrowLeft />} onClick={onCancel} className="-ml-2">
        {t('common.back')}
      </Button>
      <h2 className="mt-2 text-lg font-semibold text-primary">{task ? t('scheduled.editTitle') : t('scheduled.new')}</h2>

      <div className="mt-4 flex flex-col gap-4">
        <FormField id={ids.name} label={t('scheduled.field.name')} error={errors.name}>
          <Input
            id={ids.name}
            autoFocus
            autoComplete="off"
            placeholder={t('scheduled.field.namePlaceholder')}
            value={draft.name}
            invalid={!!errors.name}
            aria-describedby={errors.name ? `${ids.name}-message` : undefined}
            onChange={(e) => patch({ name: e.target.value })}
          />
        </FormField>
        <FormField id={ids.prompt} label={t('scheduled.field.prompt')} error={errors.prompt}>
          <Textarea
            id={ids.prompt}
            rows={5}
            autoResize
            placeholder={t('scheduled.field.promptPlaceholder')}
            value={draft.prompt}
            invalid={!!errors.prompt}
            aria-describedby={errors.prompt ? `${ids.prompt}-message` : undefined}
            onChange={(e) => patch({ prompt: e.target.value })}
          />
        </FormField>
        <FormField id={ids.schedule} label={t('scheduled.field.schedule')}>
          <ScheduleFields id={ids.schedule} draft={draft} onChange={patch} />
        </FormField>
        <FormField id={ids.project} label={t('scheduled.field.project')} error={errors.project}>
          <Select
            id={ids.project}
            className="w-80 max-w-full"
            value={draft.projectId}
            invalid={!!errors.project}
            onValueChange={(projectId) => patch({ projectId })}
            placeholder={t('scheduled.projectGone')}
            options={[
              { value: '', label: t('scheduled.field.noProject') },
              ...projects.map((p) => ({ value: p.id, label: p.name, description: <span className="block truncate">{projectPlace(p).text}</span> })),
            ]}
          />
        </FormField>
        <FormField id={ids.model} label={t('scheduled.field.model')}>
          <Select id={ids.model} className="w-80 max-w-full" value={draft.modelKey} onValueChange={(key) => patch({ modelKey: key })} options={modelOptions} />
        </FormField>
        <FormField id={ids.mode} label={t('scheduled.field.mode')} hint={t(MODE_HINTS[draft.mode])} warn={draft.mode === 'ask' || draft.mode === 'full'}>
          <Select
            id={ids.mode}
            className="w-80 max-w-full"
            value={draft.mode}
            onValueChange={(mode) => patch({ mode })}
            options={MODES.map((m) => ({ value: m.id, label: t(m.label), description: t(m.description) }))}
          />
        </FormField>
      </div>

      <div className="mt-6 flex items-center gap-2">
        <Button type="submit" variant="primary" loading={saving}>
          {t('common.save')}
        </Button>
        <Button onClick={onCancel}>{t('common.cancel')}</Button>
      </div>
    </form>
  );
}

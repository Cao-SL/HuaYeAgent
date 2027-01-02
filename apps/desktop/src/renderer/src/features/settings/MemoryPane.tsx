import { useEffect, useId, useRef, useState, type FormEvent, type ReactElement, type ReactNode } from 'react';
import { ChevronRight, MessageSquare, NotebookPen, Plus, Trash2 } from 'lucide-react';
import { MEMORY_TYPES, type MemoryRecord, type MemoryType, type ProjectRecord } from '@huaye/shared';
import { Badge, Button, cn, EmptyState, IconButton, Input, Select, Spinner, Switch, Textarea, type SelectOption } from '@huaye/ui';
import { useT, type MessageKey } from '../../i18n';
import { displayTitle } from '../../lib/format';
import { MEMORY_TYPE_LABELS } from '../../lib/memory-labels';
import { homeProject, topProjects } from '../../lib/worktree';
import { useApp } from '../../stores/app';
import { useMemory } from '../../stores/memory';
import { formatTime } from '../panel/shared';
import {
  countField,
  GLOBAL_SCOPE,
  groupMemories,
  isOverLimit,
  missingFields,
  sameDraft,
  toDraft,
  toInput,
  type MemoryDraft,
  type MemoryGroup,
  type MemoryTextField,
} from './memory-draft';
import { Field, groupRowClass, InlineStatus, SettingsGroup, SettingsPage, SettingsRow } from './parts';

const TYPE_HINTS: Record<MemoryType, MessageKey> = {
  user: 'memory.type.user.desc',
  feedback: 'memory.type.feedback.desc',
  project: 'memory.type.project.desc',
  reference: 'memory.type.reference.desc',
};
const REQUIRED: Partial<Record<MemoryTextField, MessageKey>> = {
  title: 'memory.field.title.required',
  content: 'memory.field.content.required',
};
const GROUP_FOOTERS: Record<MemoryGroup['kind'], MessageKey> = {
  global: 'memory.group.global.footer',
  project: 'memory.group.project.footer',
  removed: 'memory.group.removed.footer',
};

export function MemoryPane(): ReactElement {
  const t = useT();
  const enabled = useApp((s) => s.settings.memoryEnabled);
  const update = useApp((s) => s.updateSettings);
  const projects = useApp((s) => s.projects);
  const { records, loadFailed, load } = useMemory();
  const [creating, setCreating] = useState(false);
  const newButton = useRef<HTMLButtonElement>(null);
  /** 每条记忆可点开的那一行，按 id 记 */
  const rows = useRef(new Map<string, HTMLButtonElement>());

  useEffect(() => {
    void load();
  }, [load]);

  const groups = groupMemories(records ?? [], projects);
  const order = groups.flatMap((g) => g.items.map((m) => m.id));

  /** 按下的按钮随后会消失，焦点要有个去处；等列表按新内容画好再移 */
  const focusLater = (id: string | undefined): void => {
    requestAnimationFrame(() => ((id && rows.current.get(id)) || newButton.current)?.focus());
  };

  const remove = (id: string): void => {
    const i = order.indexOf(id);
    focusLater(order[i + 1] ?? order[i - 1]);
    void useMemory.getState().remove(id);
  };

  let list: ReactNode;
  if (!records) {
    list = (
      <SettingsGroup>
        {loadFailed ? (
          <EmptyState
            icon={<NotebookPen />}
            title={t('memory.loadFailed')}
            action={<Button onClick={() => void load()}>{t('common.retry')}</Button>}
          />
        ) : (
          <div className="flex justify-center py-4">
            <Spinner size="sm" />
          </div>
        )}
      </SettingsGroup>
    );
  } else if (!records.length) {
    list = creating ? null : (
      <SettingsGroup>
        <EmptyState
          icon={<NotebookPen />}
          title={t('memory.empty')}
          description={t(enabled ? 'memory.empty.desc' : 'memory.empty.off')}
          action={
            <Button icon={<Plus />} onClick={() => setCreating(true)}>
              {t('memory.new')}
            </Button>
          }
        />
      </SettingsGroup>
    );
  } else {
    list = groups.map((g) => (
      <SettingsGroup
        key={g.key}
        title={g.kind === 'global' ? t('memory.scope.global') : g.kind === 'project' ? g.name : t('memory.group.removed')}
        footer={t(GROUP_FOOTERS[g.kind])}
      >
        {g.items.map((m) => (
          <MemoryRow
            key={m.id}
            record={m}
            projects={projects}
            buttonRef={(el) => {
              if (el) rows.current.set(m.id, el);
              else rows.current.delete(m.id);
            }}
            onDone={() => focusLater(m.id)}
            onRemove={() => remove(m.id)}
          />
        ))}
      </SettingsGroup>
    ));
  }

  return (
    <SettingsPage
      title={t('settings.tab.memory')}
      description={t('memory.description')}
      actions={
        <Button ref={newButton} icon={<Plus />} disabled={creating} onClick={() => setCreating(true)}>
          {t('memory.new')}
        </Button>
      }
    >
      <SettingsGroup footer={t('memory.privacy')}>
        <SettingsRow label={t('memory.enabled')} description={t('memory.enabled.desc')}>
          <Switch aria-label={t('memory.enabled')} checked={enabled} onCheckedChange={(memoryEnabled) => void update({ memoryEnabled })} />
        </SettingsRow>
      </SettingsGroup>
      {!enabled && !!records?.length && <InlineStatus tone="neutral">{t('memory.off')}</InlineStatus>}
      {creating && (
        <NewMemory
          projects={projects}
          onClose={(id) => {
            setCreating(false);
            focusLater(id);
          }}
        />
      )}
      {list}
    </SettingsPage>
  );
}

function NewMemory({ projects, onClose }: { projects: ProjectRecord[]; onClose(id?: string): void }): ReactElement {
  const t = useT();
  const [draft, setDraft] = useState(() => toDraft());
  return (
    <SettingsGroup title={t('memory.new')}>
      <MemoryForm
        label={t('memory.new')}
        autoFocus
        draft={draft}
        projects={projects}
        onChange={setDraft}
        onCancel={() => onClose()}
        onSave={async () => {
          const saved = await useMemory.getState().save(toInput(draft));
          if (saved) onClose(saved.id);
        }}
      />
    </SettingsGroup>
  );
}

function MemoryRow({
  record,
  projects,
  buttonRef,
  onDone,
  onRemove,
}: {
  record: MemoryRecord;
  projects: ProjectRecord[];
  buttonRef(el: HTMLButtonElement | null): void;
  onDone(): void;
  onRemove(): void;
}): ReactElement {
  const t = useT();
  const formId = useId();
  const [open, setOpen] = useState(false);
  /** 改到一半的内容。收起时留着，再点开还在；没改过就跟着记忆走，AI 刚更新过的能马上看到 */
  const [edited, setEdited] = useState<MemoryDraft | null>(null);
  const conversation = useApp((s) => (record.conversationId ? s.conversations.find((c) => c.id === record.conversationId) : undefined));
  const saved = toDraft(record);
  const draft = edited ?? saved;
  const dirty = !sameDraft(draft, saved);

  const close = (): void => {
    setEdited(null);
    setOpen(false);
    onDone();
  };

  return (
    <div className={groupRowClass}>
      <div className="flex items-center gap-1 pr-2.5 transition-colors duration-fast hover:bg-subtle">
        <button
          ref={buttonRef}
          type="button"
          aria-expanded={open}
          aria-controls={open ? formId : undefined}
          onClick={() => setOpen(!open)}
          className="flex min-w-0 flex-1 items-start gap-2 py-2 pr-1 pl-3.5 text-left focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
        >
          <ChevronRight
            aria-hidden
            className={cn('mt-0.5 size-3.5 shrink-0 text-tertiary transition-transform duration-fast', open && 'rotate-90')}
            strokeWidth={1.75}
          />
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="flex min-w-0 items-center gap-2">
              <Badge>{t(MEMORY_TYPE_LABELS[record.type])}</Badge>
              <span className="min-w-0 truncate text-sm text-primary" title={record.title}>
                {record.title}
              </span>
              {dirty && !open && <Badge tone="warning">{t('memory.unsaved')}</Badge>}
            </span>
            {record.description && (
              <span className="truncate text-xs text-secondary" title={record.description}>
                {record.description}
              </span>
            )}
            <span className="text-xs text-tertiary">
              {t(record.source === 'ai' ? 'memory.source.ai' : 'memory.source.user')} · {formatTime(record.updatedAt)}
            </span>
          </span>
        </button>
        {record.source === 'ai' && conversation && (
          <IconButton
            size="sm"
            label={t('memory.openChat', { title: displayTitle(conversation.title) })}
            icon={<MessageSquare />}
            onClick={() => {
              const app = useApp.getState();
              app.closeSettings();
              app.selectConversation(conversation.id);
            }}
          />
        )}
        <IconButton size="sm" label={t('memory.delete', { title: record.title })} icon={<Trash2 />} onClick={onRemove} />
      </div>
      {open && (
        <div id={formId}>
          <MemoryForm
            label={record.title}
            draft={draft}
            projects={projects}
            onChange={setEdited}
            onCancel={close}
            onSave={async () => {
              if (!dirty || (await useMemory.getState().save(toInput(draft, record.id)))) close();
            }}
          />
        </div>
      )}
    </div>
  );
}

function MemoryForm({
  label,
  autoFocus,
  draft,
  projects,
  onChange,
  onSave,
  onCancel,
}: {
  label: string;
  autoFocus?: boolean;
  draft: MemoryDraft;
  projects: ProjectRecord[];
  onChange(draft: MemoryDraft): void;
  onSave(): Promise<void>;
  onCancel(): void;
}): ReactElement {
  const t = useT();
  const uid = useId();
  const inputs = useRef<Partial<Record<MemoryTextField, HTMLElement | null>>>({});
  const [submitted, setSubmitted] = useState(false);
  const [saving, setSaving] = useState(false);
  const missing = missingFields(draft);

  const submit = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (saving || isOverLimit(draft)) return;
    setSubmitted(true);
    if (missing[0]) return inputs.current[missing[0]]?.focus();
    setSaving(true);
    await onSave();
    setSaving(false);
  };

  /** 一个文本字段的提示：没填 > 超长 > 快满时的计数 > 平时的说明 */
  const field = (name: MemoryTextField, hint?: string) => {
    const { count, max, near, over } = countField(draft, name);
    const required = REQUIRED[name];
    // 还没点过保存时不标红，免得一打开就满屏错误
    const error = submitted && required && missing.includes(name) ? t(required) : over ? t('memory.field.over', { over, count, max }) : undefined;
    const text = error ?? (near ? t('memory.field.count', { count, max }) : hint);
    const id = `${uid}-${name}`;
    const note = text && <span id={`${id}-note`}>{text}</span>;
    return {
      wrap: { htmlFor: id, label: t(`memory.field.${name}`), ...(error ? { error: note } : { hint: note }) },
      input: { id, value: draft[name], invalid: !!error, 'aria-describedby': text ? `${id}-note` : undefined },
    };
  };
  const title = field('title');
  const description = field('description', t('memory.field.description.hint'));
  const content = field('content');

  const typeOptions = MEMORY_TYPES.map((type): SelectOption<MemoryType> => ({ value: type, label: t(MEMORY_TYPE_LABELS[type]), description: t(TYPE_HINTS[type]) }));
  const scopeOptions: SelectOption[] = [
    { value: GLOBAL_SCOPE, label: t('memory.scope.global'), description: t('memory.scope.global.desc') },
    ...topProjects(projects).map((p) => ({ value: p.id, label: p.name, description: t('memory.scope.project.desc') })),
  ];
  // 所属项目已经移除时也要列出来，否则会显示成没选
  if (!scopeOptions.some((o) => o.value === draft.scope)) {
    const project = homeProject(
      projects,
      projects.find((p) => p.id === draft.scope),
    );
    scopeOptions.push({ value: draft.scope, label: project?.name ?? t('memory.group.removed') });
  }

  return (
    <form noValidate aria-label={label} onSubmit={(e) => void submit(e)} className="flex animate-rise-in flex-col gap-3 bg-app/60 px-3.5 py-3">
      <Field {...title.wrap}>
        <Input
          {...title.input}
          ref={(el) => {
            inputs.current.title = el;
          }}
          autoFocus={autoFocus}
          autoComplete="off"
          onChange={(e) => onChange({ ...draft, title: e.target.value })}
        />
      </Field>
      <Field {...description.wrap}>
        <Input {...description.input} autoComplete="off" onChange={(e) => onChange({ ...draft, description: e.target.value })} />
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label={t('memory.field.type')} htmlFor={`${uid}-type`}>
          <Select<MemoryType> id={`${uid}-type`} options={typeOptions} value={draft.type} onValueChange={(type) => onChange({ ...draft, type })} />
        </Field>
        <Field label={t('memory.field.scope')} htmlFor={`${uid}-scope`} className="min-w-0">
          <Select id={`${uid}-scope`} contentClassName="max-w-80" options={scopeOptions} value={draft.scope} onValueChange={(scope) => onChange({ ...draft, scope })} />
        </Field>
      </div>
      <Field {...content.wrap}>
        <Textarea
          {...content.input}
          ref={(el) => {
            inputs.current.content = el;
          }}
          rows={4}
          autoResize
          onChange={(e) => onChange({ ...draft, content: e.target.value })}
        />
      </Field>
      <div className="flex items-center gap-2">
        <Button type="submit" size="sm" variant="primary" loading={saving} disabled={isOverLimit(draft)}>
          {t('common.save')}
        </Button>
        <Button size="sm" onClick={onCancel}>
          {t('common.cancel')}
        </Button>
      </div>
    </form>
  );
}

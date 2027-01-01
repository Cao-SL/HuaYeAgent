import { useEffect, useId, useRef, useState, type FormEvent, type ReactElement, type ReactNode } from 'react';
import { ChevronRight, Plus, Trash2, TriangleAlert, Webhook } from 'lucide-react';
import {
  HOOK_COMMAND_MAX,
  HOOK_EVENTS,
  HOOK_MATCHES,
  HOOK_MAX_CONTINUES,
  HOOK_MAX_RULES,
  HOOK_TIMEOUT_DEFAULT_SEC,
  HOOK_TIMEOUT_MAX_SEC,
  newId,
  type HookEvent,
  type HookMatch,
  type HookRule,
  type ProjectRecord,
} from '@huaye/shared';
import { Badge, Button, cn, EmptyState, IconButton, Input, Select, Switch, Textarea, toast, toastUndo, type SelectOption } from '@huaye/ui';
import { t as translate, useT, type MessageKey } from '../../i18n';
import { api } from '../../lib/api';
import { topProjects } from '../../lib/worktree';
import { useApp } from '../../stores/app';
import {
  ALL_PROJECTS,
  checkHookDraft,
  hookExamples,
  hookName,
  hookScope,
  restoreHook,
  sameHookDraft,
  toHookDraft,
  toHookRule,
  type HookDraft,
} from './hook-draft';
import { Disclosure, errorMessage, Field, groupRowClass, InlineStatus, SettingsGroup, SettingsPage } from './parts';

const NO_HOOKS: HookRule[] = [];

const ENV_VARS: Array<{ name: string; hint: MessageKey }> = [
  { name: 'HUAYE_HOOK_EVENT', hint: 'hooks.howto.env.event' },
  { name: 'HUAYE_PROJECT_DIR', hint: 'hooks.howto.env.dir' },
  { name: 'HUAYE_CONVERSATION_ID', hint: 'hooks.howto.env.conversation' },
  { name: 'HUAYE_TOOL', hint: 'hooks.howto.env.tool' },
  { name: 'HUAYE_TOOL_KIND', hint: 'hooks.howto.env.kind' },
  { name: 'HUAYE_FILE', hint: 'hooks.howto.env.file' },
  { name: 'HUAYE_FILES', hint: 'hooks.howto.env.files' },
  { name: 'HUAYE_COMMAND', hint: 'hooks.howto.env.command' },
];

// ───────────────────────────── 读写 ─────────────────────────────

/** 总是从最新的列表改起：撤销提示可能在别的改动之后才点。失败时已经提示过，返回 false */
async function changeHooks(change: (hooks: HookRule[]) => HookRule[]): Promise<boolean> {
  const { settings, updateSettings } = useApp.getState();
  const before = settings.hooks;
  try {
    await updateSettings({ hooks: change(before ?? []) });
    return true;
  } catch (e) {
    // updateSettings 先改界面再保存，没存进去就要退回，不然看起来像已经生效
    useApp.setState((s) => ({ settings: { ...s.settings, hooks: before } }));
    toast.error(translate('common.saveFailed'), { description: errorMessage(e) });
    return false;
  }
}

/** 立即删掉而不是等撤销的时限过了再删：等待期间钩子还会照常运行 */
async function removeHook(rule: HookRule): Promise<void> {
  const index = (useApp.getState().settings.hooks ?? []).findIndex((r) => r.id === rule.id);
  if (index < 0 || !(await changeHooks((hooks) => hooks.filter((r) => r.id !== rule.id)))) return;
  toastUndo(translate('hooks.deleted', { command: hookName(rule.command) }), () => {
    if ((useApp.getState().settings.hooks ?? []).length >= HOOK_MAX_RULES) toast.error(translate('hooks.restoreFull', { max: HOOK_MAX_RULES }));
    else void changeHooks((hooks) => restoreHook(hooks, rule, index));
  });
}

// ───────────────────────────── 页面 ─────────────────────────────

export function HooksPane(): ReactElement {
  const t = useT();
  const hooks = useApp((s) => s.settings.hooks) ?? NO_HOOKS;
  const projects = useApp((s) => s.projects);
  /** 正在新建的那条的初始内容 */
  const [creating, setCreating] = useState<HookDraft | null>(null);
  const [powershell, setPowershell] = useState(false);
  const newButton = useRef<HTMLButtonElement>(null);
  /** 每条钩子可点开的那一行，按 id 记 */
  const rows = useRef(new Map<string, HTMLButtonElement>());

  useEffect(() => {
    // 读不到就按 bash 的写法给例子，不值得为此报错
    void api.system.info().then(
      (info) => setPowershell(info.shell === 'powershell'),
      () => undefined,
    );
  }, []);

  const full = hooks.length >= HOOK_MAX_RULES;

  /** 按下的按钮随后会消失，焦点要有个去处；等列表按新内容画好再移 */
  const focusLater = (id: string | undefined): void => {
    requestAnimationFrame(() => ((id && rows.current.get(id)) || newButton.current)?.focus());
  };

  const remove = (rule: HookRule): void => {
    const i = hooks.indexOf(rule);
    focusLater((hooks[i + 1] ?? hooks[i - 1])?.id);
    void removeHook(rule);
  };

  let list: ReactNode = null;
  if (hooks.length) {
    list = (
      <SettingsGroup>
        {hooks.map((rule) => (
          <HookRow
            key={rule.id}
            rule={rule}
            projects={projects}
            buttonRef={(el) => {
              if (el) rows.current.set(rule.id, el);
              else rows.current.delete(rule.id);
            }}
            onDone={() => focusLater(rule.id)}
            onRemove={() => remove(rule)}
          />
        ))}
      </SettingsGroup>
    );
  } else if (!creating) {
    list = (
      <SettingsGroup>
        <EmptyState
          icon={<Webhook />}
          title={t('hooks.empty')}
          description={t('hooks.empty.desc')}
          action={hookExamples(powershell, t('hooks.example.push.message')).map((ex) => (
            <Button key={ex.id} size="sm" onClick={() => setCreating(ex.draft)}>
              {t(`hooks.example.${ex.id}`)}
            </Button>
          ))}
        />
      </SettingsGroup>
    );
  }

  return (
    <SettingsPage
      title={t('settings.tab.hooks')}
      description={t('hooks.description')}
      actions={
        <Button ref={newButton} icon={<Plus />} disabled={!!creating || full} onClick={() => setCreating(toHookDraft())}>
          {t('hooks.new')}
        </Button>
      }
    >
      <SettingsGroup>
        <div className="flex flex-col gap-3 px-3.5 py-3">
          <p className="text-sm text-secondary">{t('hooks.intro')}</p>
          <Disclosure label={t('hooks.howto')}>
            <HowTo />
          </Disclosure>
        </div>
      </SettingsGroup>
      {full && <InlineStatus tone="neutral">{t('hooks.full', { max: HOOK_MAX_RULES })}</InlineStatus>}
      {creating && (
        <NewHook
          initial={creating}
          projects={projects}
          onClose={(id) => {
            setCreating(null);
            focusLater(id);
          }}
        />
      )}
      {list}
    </SettingsPage>
  );
}

function HowTo(): ReactElement {
  const t = useT();
  const exits: Array<{ code: string; hint: MessageKey }> = [
    { code: '0', hint: 'hooks.howto.exit.pass' },
    { code: '2', hint: 'hooks.howto.exit.object' },
    { code: t('hooks.howto.exit.other'), hint: 'hooks.howto.exit.failed' },
  ];
  return (
    <>
      <HowToList title={t('hooks.howto.exit')} note={t('hooks.howto.exit.note', { max: HOOK_MAX_CONTINUES })} items={exits.map((e) => [e.code, t(e.hint)])} />
      <HowToList title={t('hooks.howto.env')} note={t('hooks.howto.env.note')} items={ENV_VARS.map((v) => [v.name, t(v.hint)])} />
    </>
  );
}

function HowToList({ title, items, note }: { title: string; items: Array<[name: string, hint: string]>; note: string }): ReactElement {
  return (
    <section className="flex flex-col gap-1.5 text-xs">
      <h4 className="font-medium text-primary">{title}</h4>
      <dl className="selectable grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
        {items.map(([name, hint]) => (
          <div key={name} className="contents">
            <dt className="font-mono text-primary">{name}</dt>
            <dd className="min-w-0 text-secondary">{hint}</dd>
          </div>
        ))}
      </dl>
      <p className="selectable text-secondary">{note}</p>
    </section>
  );
}

function NewHook({ initial, projects, onClose }: { initial: HookDraft; projects: ProjectRecord[]; onClose(id?: string): void }): ReactElement {
  const t = useT();
  const [draft, setDraft] = useState(initial);
  return (
    <SettingsGroup title={t('hooks.new')}>
      <HookForm
        label={t('hooks.new')}
        autoFocus
        draft={draft}
        projects={projects}
        onChange={setDraft}
        onCancel={() => onClose()}
        onSave={async () => {
          const rule = toHookRule(draft, { id: newId('hook'), enabled: true });
          if (await changeHooks((hooks) => [...hooks, rule])) onClose(rule.id);
        }}
      />
    </SettingsGroup>
  );
}

function HookRow({
  rule,
  projects,
  buttonRef,
  onDone,
  onRemove,
}: {
  rule: HookRule;
  projects: ProjectRecord[];
  buttonRef(el: HTMLButtonElement | null): void;
  onDone(): void;
  onRemove(): void;
}): ReactElement {
  const t = useT();
  const formId = useId();
  const [open, setOpen] = useState(false);
  /** 改到一半的内容。收起时留着，再点开还在 */
  const [edited, setEdited] = useState<HookDraft | null>(null);
  const saved = toHookDraft(rule);
  const draft = edited ?? saved;
  const dirty = !sameHookDraft(draft, saved);
  const name = hookName(rule.command);
  const scope = hookScope(rule.projectId, projects);

  const close = (): void => {
    setEdited(null);
    setOpen(false);
    onDone();
  };

  return (
    <div className={groupRowClass}>
      <div className="flex items-center gap-2 pr-2.5 transition-colors duration-fast hover:bg-subtle">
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
          <span className="flex min-w-0 flex-1 flex-col gap-1">
            <span className="flex min-w-0 items-center gap-2 text-xs text-secondary">
              <Badge tone={rule.enabled ? 'accent' : 'neutral'}>{t(`hooks.event.${rule.event}`)}</Badge>
              {rule.event !== 'turn_end' && <span className="shrink-0">{t(`hooks.match.${rule.match}`)}</span>}
              {scope.kind === 'removed' ? (
                <span className="flex min-w-0 items-center gap-1 text-warning">
                  <TriangleAlert className="size-3 shrink-0" strokeWidth={1.75} aria-hidden />
                  <span className="truncate">{t('hooks.project.removed.row')}</span>
                </span>
              ) : (
                <span className="min-w-0 truncate text-tertiary" title={scope.kind === 'project' ? scope.name : undefined}>
                  {scope.kind === 'project' ? scope.name : t('hooks.project.all')}
                </span>
              )}
              {dirty && !open && <Badge tone="warning">{t('hooks.unsaved')}</Badge>}
            </span>
            <code className={cn('truncate font-mono text-xs', rule.enabled ? 'text-primary' : 'text-tertiary')} title={rule.command}>
              {rule.command}
            </code>
          </span>
        </button>
        <Switch
          size="sm"
          aria-label={t('hooks.toggle', { command: name })}
          checked={rule.enabled}
          onCheckedChange={(enabled) => void changeHooks((hooks) => hooks.map((r) => (r.id === rule.id ? { ...r, enabled } : r)))}
        />
        <IconButton size="sm" label={t('hooks.delete', { command: name })} icon={<Trash2 />} onClick={onRemove} />
      </div>
      {open && (
        <div id={formId}>
          <HookForm
            label={t('hooks.edit', { command: name })}
            draft={draft}
            projects={projects}
            onChange={setEdited}
            onCancel={close}
            onSave={async () => {
              // 编辑期间开关可能动过，启用状态取最新的
              if (!dirty || (await changeHooks((hooks) => hooks.map((r) => (r.id === rule.id ? toHookRule(draft, r) : r))))) close();
            }}
          />
        </div>
      )}
    </div>
  );
}

function HookForm({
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
  draft: HookDraft;
  projects: ProjectRecord[];
  onChange(draft: HookDraft): void;
  onSave(): Promise<void>;
  onCancel(): void;
}): ReactElement {
  const t = useT();
  const uid = useId();
  const command = useRef<HTMLTextAreaElement>(null);
  const timeout = useRef<HTMLInputElement>(null);
  const [submitted, setSubmitted] = useState(false);
  const [saving, setSaving] = useState(false);
  const errors = checkHookDraft(draft);

  const submit = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (saving) return;
    setSubmitted(true);
    if (errors.command) return command.current?.focus();
    if (errors.timeout) return timeout.current?.focus();
    setSaving(true);
    await onSave();
    setSaving(false);
  };

  // 还没点过保存时不提示没填，免得一打开就标红；超长和填错是已经写下的内容，马上说
  const commandError =
    errors.command?.kind === 'over'
      ? t('hooks.field.command.over', { over: errors.command.over, max: HOOK_COMMAND_MAX })
      : errors.command && submitted
        ? t('hooks.field.command.required')
        : undefined;
  const timeoutError = errors.timeout ? t('hooks.field.timeout.range', { max: HOOK_TIMEOUT_MAX_SEC }) : undefined;

  const eventOptions = HOOK_EVENTS.map((event): SelectOption<HookEvent> => ({ value: event, label: t(`hooks.event.${event}`), description: t(`hooks.event.${event}.desc`) }));
  const matchOptions = HOOK_MATCHES.map((match): SelectOption<HookMatch> => ({ value: match, label: t(`hooks.match.${match}`) }));
  const projectOptions: SelectOption[] = [
    { value: ALL_PROJECTS, label: t('hooks.project.all') },
    // 独立副本沿用父项目的，不单独列
    ...topProjects(projects).map((p) => ({ value: p.id, label: p.name })),
  ];
  // 所属项目已经不在时也要列出来，否则会显示成没选
  if (!projectOptions.some((o) => o.value === draft.scope)) {
    const scope = hookScope(draft.scope, projects);
    projectOptions.push({ value: draft.scope, label: scope.kind === 'project' ? scope.name : t('hooks.project.removed') });
  }

  return (
    <form noValidate aria-label={label} onSubmit={(e) => void submit(e)} className="flex animate-rise-in flex-col gap-3 bg-app/60 px-3.5 py-3">
      <div className="grid grid-cols-2 gap-3">
        <Field label={t('hooks.field.event')} htmlFor={`${uid}-event`}>
          <Select<HookEvent> id={`${uid}-event`} options={eventOptions} value={draft.event} onValueChange={(event) => onChange({ ...draft, event })} />
        </Field>
        {draft.event !== 'turn_end' && (
          <Field label={t('hooks.field.match')} htmlFor={`${uid}-match`}>
            <Select<HookMatch> id={`${uid}-match`} options={matchOptions} value={draft.match} onValueChange={(match) => onChange({ ...draft, match })} />
          </Field>
        )}
      </div>
      <Field label={t('hooks.field.command')} htmlFor={`${uid}-command`} error={commandError && <span id={`${uid}-command-note`}>{commandError}</span>}>
        <Textarea
          id={`${uid}-command`}
          ref={command}
          autoFocus={autoFocus}
          rows={3}
          autoResize
          spellCheck={false}
          className="font-mono text-xs"
          value={draft.command}
          invalid={!!commandError}
          aria-describedby={commandError ? `${uid}-command-note` : undefined}
          onChange={(e) => onChange({ ...draft, command: e.target.value })}
        />
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label={t('hooks.field.project')} htmlFor={`${uid}-project`} className="min-w-0">
          <Select id={`${uid}-project`} contentClassName="max-w-80" options={projectOptions} value={draft.scope} onValueChange={(scope) => onChange({ ...draft, scope })} />
        </Field>
        <Field
          label={t('hooks.field.timeout')}
          htmlFor={`${uid}-timeout`}
          hint={<span id={`${uid}-timeout-note`}>{t('hooks.field.timeout.hint', { default: HOOK_TIMEOUT_DEFAULT_SEC })}</span>}
          error={timeoutError && <span id={`${uid}-timeout-note`}>{timeoutError}</span>}
        >
          <Input
            id={`${uid}-timeout`}
            ref={timeout}
            inputMode="numeric"
            autoComplete="off"
            value={draft.timeout}
            invalid={!!timeoutError}
            aria-describedby={`${uid}-timeout-note`}
            onChange={(e) => onChange({ ...draft, timeout: e.target.value })}
          />
        </Field>
      </div>
      <div className="flex items-center gap-2">
        <Button type="submit" size="sm" variant="primary" loading={saving}>
          {t('common.save')}
        </Button>
        <Button size="sm" onClick={onCancel}>
          {t('common.cancel')}
        </Button>
      </div>
    </form>
  );
}

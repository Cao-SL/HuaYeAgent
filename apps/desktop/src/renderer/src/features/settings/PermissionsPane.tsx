import { Plus, RefreshCw, ScrollText, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState, type ReactElement } from 'react';
import type { AuditEntry, PermissionRule, Verdict } from '@huaye/shared';
import { PERMISSION_MODES } from '@huaye/shared';
import { Badge, Button, cn, EmptyState, IconButton, Input, Select, Spinner, toast, type BadgeTone, type SelectOption } from '@huaye/ui';
import { api } from '../../lib/api';
import { topProjects } from '../../lib/worktree';
import { useApp } from '../../stores/app';
import { getLanguage, useT, type MessageKey } from '../../i18n';
import { ComputerAccessGroup } from './ComputerAccessGroup';
import { chatModelOptions, modeDetail, modeLabel, modelKey, MODE_TONES, parseModelKey } from './constants';
import { deleteWithUndo, errorMessage, groupRowClass, SettingsGroup, SettingsPage, SettingsRow, usePendingDeletes } from './parts';

type Effect = PermissionRule['effect'];

/** 与 packages/permissions/src/rules.ts 的 `Tool(pattern)` 语法保持一致 */
const EXAMPLES: Array<{ pattern: string; hint: MessageKey }> = [
  { pattern: 'Shell(npm test*)', hint: 'perm.example.npmTest' },
  { pattern: 'Shell(git status*)', hint: 'perm.example.gitStatus' },
  { pattern: 'Write(src/**)', hint: 'perm.example.writeSrc' },
  { pattern: 'Read(*)', hint: 'perm.example.readAll' },
  { pattern: 'Network(*.github.com)', hint: 'perm.example.github' },
  { pattern: 'Tool(mcp__github__*)', hint: 'perm.example.mcp' },
];

const PATTERN_RE = /^[A-Za-z0-9_.:\-*]+\s*(\([\s\S]*\))?$/;

const VERDICT: Record<Verdict, { label: MessageKey; tone: BadgeTone }> = {
  allow: { label: 'perm.allow', tone: 'success' },
  deny: { label: 'perm.deny', tone: 'danger' },
  ask: { label: 'perm.ask', tone: 'warning' },
};

const OUTCOME: Record<NonNullable<AuditEntry['outcome']>, MessageKey> = {
  ok: 'perm.outcome.ok',
  error: 'perm.outcome.error',
  denied: 'perm.outcome.denied',
  cancelled: 'perm.outcome.cancelled',
};

export function PermissionsPane(): ReactElement {
  const t = useT();
  return (
    <SettingsPage title={t('settings.tab.permissions')} description={t('perm.description')}>
      <ModesGroup />
      <AutoModeGroup />
      <ComputerAccessGroup />
      <RulesGroup />
      <AuditGroup />
    </SettingsPage>
  );
}

function ModesGroup(): ReactElement {
  const defaultMode = useApp((s) => s.settings.defaultMode);
  const t = useT();
  return (
    <SettingsGroup title={t('perm.modes')} footer={t('perm.modes.footer')}>
      {PERMISSION_MODES.map((m) => (
        <div key={m.id} className={cn(groupRowClass, 'flex min-h-11 items-center gap-3 px-3.5 py-2')}>
          <Badge tone={MODE_TONES[m.id]} dot className="w-20 justify-center">
            {modeLabel(m.id)}
          </Badge>
          <p className="min-w-0 flex-1 text-sm text-secondary">{modeDetail(m.id)}</p>
          {m.id === defaultMode ? <span className="shrink-0 text-xs text-tertiary">{t('perm.default')}</span> : null}
        </div>
      ))}
    </SettingsGroup>
  );
}

const FOLLOW = '__follow__';

function AutoModeGroup(): ReactElement {
  const providerId = useApp((s) => s.settings.reviewProviderId);
  const model = useApp((s) => s.settings.reviewModel);
  const providers = useApp((s) => s.providers);
  const models = useApp((s) => s.models);
  const update = useApp((s) => s.updateSettings);
  const t = useT();

  const options: SelectOption[] = [{ value: FOLLOW, label: t('autoMode.settings.follow') }, ...chatModelOptions(providers, models)];

  const pick = (v: string) => {
    const parsed = v === FOLLOW ? null : parseModelKey(v);
    void update({ reviewProviderId: parsed?.providerId, reviewModel: parsed?.modelId });
  };

  return (
    <SettingsGroup title={t('autoMode.settings.title')}>
      <p className={cn(groupRowClass, 'px-3.5 py-3 text-sm text-secondary')}>{t('autoMode.settings.desc')}</p>
      <SettingsRow label={t('autoMode.settings.model')} description={t('autoMode.settings.model.desc')}>
        <Select
          aria-label={t('autoMode.settings.model')}
          size="sm"
          className="w-56"
          align="end"
          options={options}
          value={providerId && model ? modelKey(providerId, model) : FOLLOW}
          // 选过的服务后来被删掉或停用时，列表里没有对应的一项
          placeholder={t('autoMode.settings.missing')}
          onValueChange={pick}
        />
      </SettingsRow>
    </SettingsGroup>
  );
}

function RulesGroup(): ReactElement {
  const projects = useApp((s) => s.projects);
  const pendingDeletes = usePendingDeletes();
  const [rules, setRules] = useState<PermissionRule[] | null>(null);
  const [effect, setEffect] = useState<Effect>('allow');
  const [pattern, setPattern] = useState('');
  const [scope, setScope] = useState('global');
  const [adding, setAdding] = useState(false);
  const t = useT();

  const effectOptions: SelectOption<Effect>[] = [
    { value: 'allow', label: t('perm.allow') },
    { value: 'deny', label: t('perm.deny') },
  ];

  const load = useCallback(async () => {
    try {
      setRules(await api.permissions.rules());
    } catch (e) {
      toast.error(t('perm.rules.loadFailed'), { description: errorMessage(e) });
      setRules([]);
    }
    // t 只用于报错文案，不应让语言切换触发重新拉取规则
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const scopeOptions = useMemo<SelectOption[]>(
    () => [
      { value: 'global', label: t('perm.scope.global') },
      // 独立副本沿用父项目的规则，不单独设
      ...topProjects(projects).map((p) => ({ value: p.id, label: p.name, description: t('perm.scope.projectOnly') })),
    ],
    [projects, t],
  );

  const scopeLabel = (r: PermissionRule): string => {
    if (r.scope === 'global') return t('perm.scope.global');
    if (r.scope === 'session') return t('perm.scope.session');
    return projects.find((p) => p.id === r.scopeId)?.name ?? t('perm.scope.project');
  };

  const trimmed = pattern.trim();
  const invalid = trimmed !== '' && !PATTERN_RE.test(trimmed);

  const add = async () => {
    if (!trimmed || invalid) return;
    setAdding(true);
    try {
      await api.permissions.addRule(
        scope === 'global' ? { effect, pattern: trimmed, scope: 'global' } : { effect, pattern: trimmed, scope: 'project', scopeId: scope },
      );
      setPattern('');
      await load();
    } catch (e) {
      toast.error(t('perm.rules.addFailed'), { description: errorMessage(e) });
    } finally {
      setAdding(false);
    }
  };

  const remove = (r: PermissionRule) => {
    deleteWithUndo(`rule:${r.id}`, t('perm.rules.deleted', { pattern: r.pattern }), async () => {
      try {
        await api.permissions.deleteRule(r.id);
      } catch (e) {
        toast.error(t('common.deleteFailed'), { description: errorMessage(e) });
      }
      await load();
    });
  };

  const visible = rules?.filter((r) => !pendingDeletes.has(`rule:${r.id}`)) ?? [];

  return (
    <SettingsGroup title={t('perm.rules')} footer={t('perm.rules.footer')}>
      {rules === null ? (
        <div className={cn(groupRowClass, 'flex justify-center py-4')}>
          <Spinner size="sm" />
        </div>
      ) : visible.length === 0 ? (
        <p className={cn(groupRowClass, 'px-3.5 py-3 text-sm text-tertiary')}>{t('perm.rules.empty')}</p>
      ) : (
        visible.map((r) => (
          <div key={r.id} className={cn(groupRowClass, 'group flex min-h-10 items-center gap-3 px-3.5 py-1.5')}>
            <Badge tone={r.effect === 'allow' ? 'success' : 'danger'} className="w-10 justify-center">
              {r.effect === 'allow' ? t('perm.allow') : t('perm.deny')}
            </Badge>
            <code className="min-w-0 flex-1 truncate font-mono text-xs text-primary" title={r.pattern}>
              {r.pattern}
            </code>
            <span className="max-w-32 shrink-0 truncate text-xs text-tertiary" title={scopeLabel(r)}>
              {scopeLabel(r)}
            </span>
            <IconButton
              size="xs"
              label={t('perm.rules.delete')}
              icon={<Trash2 />}
              className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
              onClick={() => remove(r)}
            />
          </div>
        ))
      )}
      <form
        className={cn(groupRowClass, 'flex flex-col gap-2 bg-app/60 px-3.5 py-3')}
        onSubmit={(e) => {
          e.preventDefault();
          void add();
        }}
      >
        <div className="flex items-center gap-2">
          <Select<Effect>
            aria-label={t('perm.rules.effect')}
            size="sm"
            className="w-20"
            options={effectOptions}
            value={effect}
            onValueChange={setEffect}
          />
          <Input
            size="sm"
            className="flex-1 font-mono"
            aria-label={t('perm.rules.pattern')}
            spellCheck={false}
            placeholder="Shell(npm test*)"
            invalid={invalid}
            value={pattern}
            onChange={(e) => setPattern(e.target.value)}
          />
          <Select aria-label={t('perm.rules.scope')} size="sm" className="w-28" align="end" options={scopeOptions} value={scope} onValueChange={setScope} />
          <Button type="submit" size="sm" icon={<Plus />} loading={adding} disabled={!trimmed || invalid}>
            {t('common.add')}
          </Button>
        </div>
        {invalid ? <p className="text-xs text-danger">{t('perm.rules.invalid')}</p> : null}
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-xs text-tertiary">{t('perm.rules.examples')}</span>
          {EXAMPLES.map((ex) => (
            <button
              key={ex.pattern}
              type="button"
              title={t(ex.hint)}
              onClick={() => setPattern(ex.pattern)}
              className="rounded-sm bg-subtle px-1.5 py-0.5 font-mono text-xs text-secondary transition-colors hover:bg-muted hover:text-primary focus-visible:outline-2 focus-visible:outline-accent"
            >
              {ex.pattern}
            </button>
          ))}
        </div>
      </form>
    </SettingsGroup>
  );
}

function formatTime(ts: number): string {
  const d = new Date(ts);
  const now = new Date();
  const time = d.toLocaleTimeString(getLanguage(), { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
  if (d.toDateString() === now.toDateString()) return time;
  return `${d.getMonth() + 1}/${d.getDate()} ${time}`;
}

function AuditGroup(): ReactElement {
  const [entries, setEntries] = useState<AuditEntry[] | null>(null);
  const [loading, setLoading] = useState(false);
  const t = useT();

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setEntries(await api.permissions.audit({ limit: 200 }));
    } catch (e) {
      toast.error(t('perm.audit.loadFailed'), { description: errorMessage(e) });
      setEntries([]);
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <SettingsGroup
      title={t('perm.audit')}
      footer={t('perm.audit.footer')}
      actions={<IconButton size="sm" label={t('common.refresh')} icon={<RefreshCw />} loading={loading} onClick={() => void load()} />}
    >
      {entries === null ? (
        <div className="flex justify-center py-4">
          <Spinner size="sm" />
        </div>
      ) : entries.length === 0 ? (
        <EmptyState icon={<ScrollText />} title={t('perm.audit.empty')} description={t('perm.audit.empty.desc')} />
      ) : (
        <div className="max-h-80 divide-y divide-border overflow-y-auto">
          {entries.map((e) => {
            const v = VERDICT[e.verdict];
            const summary = t.text(e.summaryRef, e.summary);
            const reason = t.text(e.reasonRef, e.reason);
            return (
              <div key={e.id} className="flex min-h-9 items-center gap-3 px-3.5 py-1.5 text-xs">
                <span className="w-24 shrink-0 font-mono text-tertiary tabular-nums">{formatTime(e.ts)}</span>
                <span className="w-28 shrink-0 truncate font-mono text-secondary" title={e.tool}>
                  {e.tool}
                </span>
                <span className="min-w-0 flex-1 truncate text-sm text-primary" title={reason ? `${summary}\n${reason}` : summary}>
                  {summary}
                </span>
                {e.outcome ? (
                  <span className={cn('shrink-0 text-tertiary', e.outcome === 'error' && 'text-danger')}>{t(OUTCOME[e.outcome])}</span>
                ) : null}
                <Badge tone={v.tone} className="w-10 justify-center">
                  {t(v.label)}
                </Badge>
              </div>
            );
          })}
        </div>
      )}
    </SettingsGroup>
  );
}

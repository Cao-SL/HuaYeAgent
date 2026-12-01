import { Plus, RefreshCw, ScrollText, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState, type ReactElement } from 'react';
import type { AuditEntry, PermissionRule, Verdict } from '@huaye/shared';
import { PERMISSION_MODES } from '@huaye/shared';
import { Badge, Button, cn, EmptyState, IconButton, Input, Select, Spinner, toast, type BadgeTone, type SelectOption } from '@huaye/ui';
import { api } from '../../lib/api';
import { useApp } from '../../stores/app';
import { MODE_LABELS, MODE_TONES } from './constants';
import { deleteWithUndo, errorMessage, groupRowClass, SettingsGroup, SettingsPage, usePendingDeletes } from './parts';

type Effect = PermissionRule['effect'];

const EFFECT_OPTIONS: SelectOption<Effect>[] = [
  { value: 'allow', label: '允许' },
  { value: 'deny', label: '拒绝' },
];

/** 与 packages/permissions/src/rules.ts 的 `Tool(pattern)` 语法保持一致 */
const EXAMPLES: Array<{ pattern: string; hint: string }> = [
  { pattern: 'Shell(npm test*)', hint: '以 npm test 开头的命令' },
  { pattern: 'Shell(git status*)', hint: 'git status 及其参数' },
  { pattern: 'Write(src/**)', hint: '写入项目 src 目录' },
  { pattern: 'Read(*)', hint: '所有读取' },
  { pattern: 'Network(*.github.com)', hint: 'GitHub 的子域名' },
  { pattern: 'Tool(mcp__github__*)', hint: '某个 MCP 服务的全部工具' },
];

const PATTERN_RE = /^[A-Za-z0-9_.:\-*]+\s*(\([\s\S]*\))?$/;

const VERDICT: Record<Verdict, { label: string; tone: BadgeTone }> = {
  allow: { label: '允许', tone: 'success' },
  deny: { label: '拒绝', tone: 'danger' },
  ask: { label: '询问', tone: 'warning' },
};

const OUTCOME: Record<NonNullable<AuditEntry['outcome']>, string> = {
  ok: '成功',
  error: '出错',
  denied: '已拒绝',
  cancelled: '已取消',
};

export function PermissionsPane(): ReactElement {
  return (
    <SettingsPage title="权限与安全" description="控制 Agent 能读写哪些文件、执行哪些命令、访问哪些网站。">
      <ModesGroup />
      <RulesGroup />
      <AuditGroup />
    </SettingsPage>
  );
}

function ModesGroup(): ReactElement {
  const defaultMode = useApp((s) => s.settings.defaultMode);
  return (
    <SettingsGroup
      title="权限模式"
      footer="无论哪种模式，删除系统目录、读取密钥文件等高危操作都会被安全黑名单拦截。可在输入框底栏随时切换模式。"
    >
      {PERMISSION_MODES.map((m) => (
        <div key={m.id} className={cn(groupRowClass, 'flex min-h-11 items-center gap-3 px-3.5 py-2')}>
          <Badge tone={MODE_TONES[m.id]} dot className="w-20 justify-center">
            {MODE_LABELS[m.id]}
          </Badge>
          <p className="min-w-0 flex-1 text-sm text-secondary">{m.description}</p>
          {m.id === defaultMode ? <span className="shrink-0 text-xs text-tertiary">默认</span> : null}
        </div>
      ))}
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

  const load = useCallback(async () => {
    try {
      setRules(await api.permissions.rules());
    } catch (e) {
      toast.error('读取规则失败', { description: errorMessage(e) });
      setRules([]);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const scopeOptions = useMemo<SelectOption[]>(
    () => [
      { value: 'global', label: '全局' },
      ...projects.map((p) => ({ value: p.id, label: p.name, description: '仅此项目' })),
    ],
    [projects],
  );

  const scopeLabel = (r: PermissionRule): string => {
    if (r.scope === 'global') return '全局';
    if (r.scope === 'session') return '本会话';
    return projects.find((p) => p.id === r.scopeId)?.name ?? '项目';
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
      toast.error('添加规则失败', { description: errorMessage(e) });
    } finally {
      setAdding(false);
    }
  };

  const remove = (r: PermissionRule) => {
    deleteWithUndo(`rule:${r.id}`, `已删除规则 ${r.pattern}`, async () => {
      try {
        await api.permissions.deleteRule(r.id);
      } catch (e) {
        toast.error('删除失败', { description: errorMessage(e) });
      }
      await load();
    });
  };

  const visible = rules?.filter((r) => !pendingDeletes.has(`rule:${r.id}`)) ?? [];

  return (
    <SettingsGroup
      title="自定义规则"
      footer="拒绝规则始终优先；允许规则可免去审批（只读规划模式下仍不会修改文件）。审批时选择「总是允许」也会在这里生成规则。"
    >
      {rules === null ? (
        <div className={cn(groupRowClass, 'flex justify-center py-4')}>
          <Spinner size="sm" />
        </div>
      ) : visible.length === 0 ? (
        <p className={cn(groupRowClass, 'px-3.5 py-3 text-sm text-tertiary')}>还没有规则。</p>
      ) : (
        visible.map((r) => (
          <div key={r.id} className={cn(groupRowClass, 'group flex min-h-10 items-center gap-3 px-3.5 py-1.5')}>
            <Badge tone={r.effect === 'allow' ? 'success' : 'danger'} className="w-10 justify-center">
              {r.effect === 'allow' ? '允许' : '拒绝'}
            </Badge>
            <code className="min-w-0 flex-1 truncate font-mono text-xs text-primary" title={r.pattern}>
              {r.pattern}
            </code>
            <span className="max-w-32 shrink-0 truncate text-xs text-tertiary" title={scopeLabel(r)}>
              {scopeLabel(r)}
            </span>
            <IconButton
              size="xs"
              label="删除规则"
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
          <Select<Effect> aria-label="规则效果" size="sm" className="w-20" options={EFFECT_OPTIONS} value={effect} onValueChange={setEffect} />
          <Input
            size="sm"
            className="flex-1 font-mono"
            aria-label="规则模式"
            spellCheck={false}
            placeholder="Shell(npm test*)"
            invalid={invalid}
            value={pattern}
            onChange={(e) => setPattern(e.target.value)}
          />
          <Select aria-label="作用范围" size="sm" className="w-28" align="end" options={scopeOptions} value={scope} onValueChange={setScope} />
          <Button type="submit" size="sm" icon={<Plus />} loading={adding} disabled={!trimmed || invalid}>
            添加
          </Button>
        </div>
        {invalid ? <p className="text-xs text-danger">格式应为「类型(模式)」，例如 Shell(npm test*)</p> : null}
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-xs text-tertiary">示例：</span>
          {EXAMPLES.map((ex) => (
            <button
              key={ex.pattern}
              type="button"
              title={ex.hint}
              onClick={() => setPattern(ex.pattern)}
              className="rounded-sm bg-subtle px-1.5 py-0.5 font-mono text-xs text-secondary outline-none transition-colors hover:bg-muted hover:text-primary focus-visible:outline-2 focus-visible:outline-accent"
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
  const time = d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
  if (d.toDateString() === now.toDateString()) return time;
  return `${d.getMonth() + 1}/${d.getDate()} ${time}`;
}

function AuditGroup(): ReactElement {
  const [entries, setEntries] = useState<AuditEntry[] | null>(null);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setEntries(await api.permissions.audit({ limit: 200 }));
    } catch (e) {
      toast.error('读取审计日志失败', { description: errorMessage(e) });
      setEntries([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <SettingsGroup
      title="审计日志"
      footer="记录 Agent 每次工具调用的权限判定，最近 200 条。"
      actions={<IconButton size="sm" label="刷新" icon={<RefreshCw />} loading={loading} onClick={() => void load()} />}
    >
      {entries === null ? (
        <div className="flex justify-center py-4">
          <Spinner size="sm" />
        </div>
      ) : entries.length === 0 ? (
        <EmptyState icon={<ScrollText />} title="暂无记录" description="Agent 调用工具后会在这里留下记录。" />
      ) : (
        <div className="max-h-80 divide-y divide-border overflow-y-auto">
          {entries.map((e) => {
            const v = VERDICT[e.verdict];
            return (
              <div key={e.id} className="flex min-h-9 items-center gap-3 px-3.5 py-1.5 text-xs">
                <span className="w-24 shrink-0 font-mono text-tertiary tabular-nums">{formatTime(e.ts)}</span>
                <span className="w-28 shrink-0 truncate font-mono text-secondary" title={e.tool}>
                  {e.tool}
                </span>
                <span className="min-w-0 flex-1 truncate text-sm text-primary" title={e.reason ? `${e.summary}\n${e.reason}` : e.summary}>
                  {e.summary}
                </span>
                {e.outcome ? (
                  <span className={cn('shrink-0 text-tertiary', e.outcome === 'error' && 'text-danger')}>{OUTCOME[e.outcome]}</span>
                ) : null}
                <Badge tone={v.tone} className="w-10 justify-center">
                  {v.label}
                </Badge>
              </div>
            );
          })}
        </div>
      )}
    </SettingsGroup>
  );
}

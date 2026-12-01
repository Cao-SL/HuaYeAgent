import { ChevronRight, Plug, Plus, RotateCw, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useState, type ReactElement } from 'react';
import type { McpServerRecord } from '@huaye/shared';
import { Badge, Button, cn, EmptyState, Input, SegmentedControl, Spinner, Switch, Textarea, toast, Tooltip, type BadgeTone } from '@huaye/ui';
import type { McpStatus } from '../../../../shared/api';
import { api, onEvent } from '../../lib/api';
import { deleteWithUndo, errorMessage, Field, InlineStatus, SettingsPage, usePendingDeletes } from './parts';
import { t as translate } from '../../i18n/core';
import { useT, type MessageKey } from '../../i18n';

type Transport = McpServerRecord['transport'];
type McpInput = Omit<McpServerRecord, 'id' | 'createdAt'> & { id?: string };

const NEW = '__new__';
const NAME_RE = /^[\w-]+$/;

const STATE: Record<McpStatus['state'], { label: MessageKey; tone: BadgeTone }> = {
  connected: { label: 'mcp.state.connected', tone: 'success' },
  connecting: { label: 'mcp.state.connecting', tone: 'accent' },
  disconnected: { label: 'mcp.state.disconnected', tone: 'neutral' },
  error: { label: 'mcp.state.error', tone: 'danger' },
};

/** 按空格切分参数，支持用引号包住含空格的参数 */
function parseArgs(text: string): string[] {
  const out: string[] = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  for (const m of text.matchAll(re)) out.push(m[1] ?? m[2] ?? m[3] ?? '');
  return out;
}

function formatArgs(args: string[] | undefined): string {
  return (args ?? []).map((a) => (/\s/.test(a) ? `"${a}"` : a)).join(' ');
}

function parseEnv(text: string): { env: Record<string, string>; error: string | null } {
  const env: Record<string, string> = {};
  for (const [i, raw] of text.split(/\r?\n/).entries()) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) return { env, error: translate('mcp.envLineError', { line: i + 1 }) };
    env[line.slice(0, eq).trim()] = line.slice(eq + 1).trim();
  }
  return { env, error: null };
}

function formatEnv(env: Record<string, string> | undefined): string {
  return Object.entries(env ?? {})
    .map(([k, v]) => `${k}=${v}`)
    .join('\n');
}

function recordInput(s: McpServerRecord, patch: Partial<McpInput> = {}): McpInput {
  return {
    id: s.id,
    name: s.name,
    transport: s.transport,
    command: s.command,
    args: s.args,
    env: s.env,
    url: s.url,
    enabled: s.enabled,
    ...patch,
  };
}

export function McpPane(): ReactElement {
  const [servers, setServers] = useState<McpServerRecord[] | null>(null);
  const [status, setStatus] = useState<Record<string, McpStatus>>({});
  const [expanded, setExpanded] = useState<string | null>(null);
  const pendingDeletes = usePendingDeletes();
  const t = useT();

  const load = useCallback(async () => {
    try {
      setServers(await api.mcp.list());
    } catch (e) {
      toast.error(translate('mcp.loadFailed'), { description: errorMessage(e) });
      setServers([]);
    }
  }, []);

  useEffect(() => {
    void load();
    const apply = (list: McpStatus[]) => setStatus(Object.fromEntries(list.map((s) => [s.id, s])));
    void api.mcp.status().then(apply);
    return onEvent('mcp:status', apply);
  }, [load]);

  const visible = servers?.filter((s) => !pendingDeletes.has(`mcp:${s.id}`)) ?? [];

  return (
    <SettingsPage
      title={t('settings.tab.mcp')}
      description={t('mcp.description')}
      actions={
        <Button icon={<Plus />} onClick={() => setExpanded(NEW)} disabled={expanded === NEW}>
          {t('models.add')}
        </Button>
      }
    >
      {expanded === NEW ? (
        <ServerCard
          expanded
          onToggle={() => setExpanded(null)}
          onSaved={(rec) => {
            setExpanded(rec.id);
            void load();
          }}
          onClose={() => setExpanded(null)}
          onChanged={load}
        />
      ) : null}
      {servers === null ? (
        <div className="flex justify-center py-8">
          <Spinner />
        </div>
      ) : (
        visible.map((s) => (
          <ServerCard
            key={s.id}
            server={s}
            status={status[s.id]}
            expanded={expanded === s.id}
            onToggle={() => setExpanded(expanded === s.id ? null : s.id)}
            onSaved={() => void load()}
            onClose={() => setExpanded(null)}
            onChanged={load}
          />
        ))
      )}
      {servers !== null && visible.length === 0 && expanded !== NEW ? (
        <EmptyState
          icon={<Plug />}
          title={t('mcp.empty')}
          description={t('mcp.empty.desc')}
          action={
            <Button variant="primary" icon={<Plus />} onClick={() => setExpanded(NEW)}>
              {t('models.add')}
            </Button>
          }
        />
      ) : null}
    </SettingsPage>
  );
}

function ServerCard({
  server,
  status,
  expanded,
  onToggle,
  onSaved,
  onClose,
  onChanged,
}: {
  server?: McpServerRecord;
  status?: McpStatus;
  expanded: boolean;
  onToggle: () => void;
  onSaved: (rec: McpServerRecord) => void;
  onClose: () => void;
  onChanged: () => Promise<void>;
}): ReactElement {
  const [reconnecting, setReconnecting] = useState(false);
  const state = status ? STATE[status.state] : server?.enabled ? STATE.connecting : STATE.disconnected;
  const t = useT();
  const stateLabel = t(state.label);

  const toggle = async (enabled: boolean) => {
    if (!server) return;
    try {
      await api.mcp.upsert(recordInput(server, { enabled }));
      await onChanged();
    } catch (e) {
      toast.error(t('common.actionFailed'), { description: errorMessage(e) });
    }
  };

  const reconnect = async () => {
    if (!server) return;
    setReconnecting(true);
    try {
      await api.mcp.reconnect(server.id);
    } catch (e) {
      toast.error(t('mcp.reconnectFailed'), { description: errorMessage(e) });
    } finally {
      setReconnecting(false);
    }
  };

  return (
    <div
      className={cn(
        'overflow-hidden rounded-lg border bg-surface transition-[border-color,box-shadow] duration-normal ease-standard',
        expanded ? 'border-border-strong shadow-control' : 'border-border',
      )}
    >
      <div className="flex min-h-12 items-center gap-3 px-3.5">
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={expanded}
          className="-mx-1 flex min-w-0 flex-1 items-center gap-2.5 rounded-md px-1 py-2 text-left outline-none focus-visible:outline-2 focus-visible:outline-accent"
        >
          <ChevronRight
            className={cn('size-4 shrink-0 text-tertiary transition-transform duration-normal ease-standard', expanded && 'rotate-90')}
            strokeWidth={1.75}
          />
          <span className="truncate font-mono text-sm font-medium text-primary" title={server?.name}>
            {server ? server.name : t('mcp.newServer')}
          </span>
          {server ? (
            <>
              <Badge>{server.transport === 'stdio' ? t('mcp.stdio') : 'HTTP'}</Badge>
              {server.enabled ? (
                <Tooltip content={status?.error ?? stateLabel} disabled={!status?.error}>
                  <Badge tone={state.tone} dot>
                    {stateLabel}
                  </Badge>
                </Tooltip>
              ) : null}
              {status?.state === 'connected' ? (
                <span className="ml-auto shrink-0 pl-2 text-xs text-tertiary">{t('mcp.toolCount', { count: status.tools.length })}</span>
              ) : null}
            </>
          ) : null}
        </button>
        {server?.enabled ? (
          <Button size="sm" variant="ghost" icon={<RotateCw />} loading={reconnecting} onClick={() => void reconnect()}>
            {t('mcp.reconnect')}
          </Button>
        ) : null}
        {server ? <Switch aria-label={t('common.enableName', { name: server.name })} checked={server.enabled} onCheckedChange={(v) => void toggle(v)} /> : null}
      </div>
      {expanded ? (
        <div className="animate-rise-in border-t border-border">
          {status?.state === 'error' && status.error ? (
            <div className="px-4 pt-4">
              <InlineStatus tone="danger">{status.error}</InlineStatus>
            </div>
          ) : null}
          <ServerEditor server={server} onSaved={onSaved} onClose={onClose} onChanged={onChanged} />
          {status?.state === 'connected' && status.tools.length ? (
            <div className="flex flex-wrap gap-1.5 border-t border-border bg-app/60 px-4 py-3">
              {status.tools.map((tool) => (
                <Badge key={tool} className="font-mono">
                  {tool}
                </Badge>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function ServerEditor({
  server,
  onSaved,
  onClose,
  onChanged,
}: {
  server?: McpServerRecord;
  onSaved: (rec: McpServerRecord) => void;
  onClose: () => void;
  onChanged: () => Promise<void>;
}): ReactElement {
  const [name, setName] = useState(server?.name ?? '');
  const [transport, setTransport] = useState<Transport>(server?.transport ?? 'stdio');
  const [command, setCommand] = useState(server?.command ?? '');
  const [args, setArgs] = useState(formatArgs(server?.args));
  const [envText, setEnvText] = useState(formatEnv(server?.env));
  const [url, setUrl] = useState(server?.url ?? '');
  const [saving, setSaving] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const t = useT();

  const save = async () => {
    const errs: Record<string, string> = {};
    const n = name.trim();
    if (!n) errs.name = t('models.nameRequired');
    else if (!NAME_RE.test(n)) errs.name = t('mcp.nameInvalid');
    const { env, error: envError } = parseEnv(envText);
    if (envError) errs.env = envError;
    if (transport === 'stdio' && !command.trim()) errs.command = t('mcp.commandRequired');
    if (transport === 'http') {
      try {
        new URL(url.trim());
      } catch {
        errs.url = t('mcp.urlInvalid');
      }
    }
    setErrors(errs);
    if (Object.keys(errs).length) return;

    const input: McpInput =
      transport === 'stdio'
        ? { id: server?.id, name: n, transport, command: command.trim(), args: parseArgs(args), env, enabled: server?.enabled ?? true }
        : { id: server?.id, name: n, transport, url: url.trim(), env, enabled: server?.enabled ?? true };
    setSaving(true);
    try {
      const rec = await api.mcp.upsert(input);
      toast.success(server ? t('common.saved') : t('models.added', { name: rec.name }));
      onSaved(rec);
    } catch (e) {
      setErrors({ form: errorMessage(e) });
    } finally {
      setSaving(false);
    }
  };

  const remove = () => {
    if (!server) return;
    onClose();
    deleteWithUndo(`mcp:${server.id}`, t('mcp.deleted', { name: server.name }), async () => {
      try {
        await api.mcp.delete(server.id);
      } catch (e) {
        toast.error(t('common.deleteFailed'), { description: errorMessage(e) });
      }
      await onChanged();
    });
  };

  const idp = server?.id ?? 'new-mcp';

  return (
    <form
      className="flex flex-col gap-4 px-4 py-4"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <div className="grid grid-cols-[1fr_auto] items-start gap-3">
        <Field label={t('models.name')} htmlFor={`${idp}-name`} hint={t('mcp.nameHint')} error={errors.name}>
          <Input
            id={`${idp}-name`}
            className="font-mono"
            autoFocus={!server}
            spellCheck={false}
            maxLength={64}
            placeholder="github"
            invalid={Boolean(errors.name)}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </Field>
        <Field label={t('mcp.transport')}>
          <SegmentedControl<Transport>
            aria-label={t('mcp.transport')}
            value={transport}
            onValueChange={setTransport}
            options={[
              { value: 'stdio', label: t('mcp.stdio') },
              { value: 'http', label: 'HTTP' },
            ]}
          />
        </Field>
      </div>

      {transport === 'stdio' ? (
        <div className="grid grid-cols-[2fr_3fr] gap-3">
          <Field label={t('mcp.command')} htmlFor={`${idp}-cmd`} error={errors.command}>
            <Input
              id={`${idp}-cmd`}
              className="font-mono"
              spellCheck={false}
              placeholder="npx"
              invalid={Boolean(errors.command)}
              value={command}
              onChange={(e) => setCommand(e.target.value)}
            />
          </Field>
          <Field label={t('mcp.args')} htmlFor={`${idp}-args`} hint={t('mcp.args.hint')}>
            <Input
              id={`${idp}-args`}
              className="font-mono"
              spellCheck={false}
              placeholder="-y @modelcontextprotocol/server-github"
              value={args}
              onChange={(e) => setArgs(e.target.value)}
            />
          </Field>
        </div>
      ) : (
        <Field label={t('mcp.url')} htmlFor={`${idp}-url`} error={errors.url}>
          <Input
            id={`${idp}-url`}
            className="font-mono"
            spellCheck={false}
            placeholder="https://example.com/mcp"
            invalid={Boolean(errors.url)}
            value={url}
            onChange={(e) => setUrl(e.target.value)}
          />
        </Field>
      )}

      <Field label={t('mcp.env')} htmlFor={`${idp}-env`} hint={t('mcp.env.hint')} error={errors.env}>
        <Textarea
          id={`${idp}-env`}
          rows={3}
          className="font-mono text-xs"
          spellCheck={false}
          placeholder="GITHUB_TOKEN=ghp_xxx"
          invalid={Boolean(errors.env)}
          value={envText}
          onChange={(e) => setEnvText(e.target.value)}
        />
      </Field>

      {errors.form ? <InlineStatus tone="danger">{errors.form}</InlineStatus> : null}

      <div className="flex items-center gap-2">
        {server ? (
          <Button variant="ghost" icon={<Trash2 />} className="text-danger hover:text-danger" onClick={remove}>
            {t('mcp.delete')}
          </Button>
        ) : null}
        <div className="flex-1" />
        <Button variant="ghost" onClick={onClose}>
          {server ? t('common.showLess') : t('common.cancel')}
        </Button>
        <Button type="submit" variant="primary" loading={saving}>
          {server ? t('common.save') : t('common.add')}
        </Button>
      </div>
    </form>
  );
}

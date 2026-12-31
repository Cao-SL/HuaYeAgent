import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react';
import { ChevronRight, CircleAlert, CircleCheck, CircleDashed, Copy, FilePlus2, Pencil, Play, ScrollText, Square } from 'lucide-react';
import { Button, IconButton, Spinner, Switch, Tooltip, cn, copyText, toast } from '@huaye/ui';
import type { DevServerInfo } from '../../../../../shared/api';
import { api, onEvent } from '../../../lib/api';
import { useApp } from '../../../stores/app';
import { useT, type MessageKey } from '../../../i18n';
import { attempt, errMsg } from '../shared';

const LAUNCH_FILE = '.claude/launch.json';
const LOG_LINES = 200;
const LOG_POLL_MS = 1000;

const SAMPLE = {
  version: '0.0.1',
  configurations: [{ name: 'dev', runtimeExecutable: 'npm', runtimeArgs: ['run', 'dev'], port: 3000 }],
};

type List = Awaited<ReturnType<typeof api.devServers.list>>;

const STATUS: Record<DevServerInfo['status'], { label: MessageKey; className: string }> = {
  running: { label: 'devServer.running', className: 'text-success' },
  starting: { label: 'devServer.starting', className: 'text-secondary' },
  stopped: { label: 'devServer.stopped', className: 'text-tertiary' },
  failed: { label: 'devServer.failed', className: 'text-danger' },
};

function StatusIcon({ status }: { status: DevServerInfo['status'] }): ReactElement {
  const icon = { className: 'size-3.5 shrink-0', strokeWidth: 1.75, 'aria-hidden': true } as const;
  if (status === 'starting') return <Spinner size="sm" aria-hidden />;
  if (status === 'running') return <CircleCheck {...icon} />;
  if (status === 'failed') return <CircleAlert {...icon} />;
  return <CircleDashed {...icon} />;
}

function Logs({ projectId, name }: { projectId: string; name: string }): ReactElement {
  const [text, setText] = useState('');
  const box = useRef<HTMLPreElement>(null);
  /** 用户往上翻看时不要把他拉回底部 */
  const stick = useRef(true);
  const t = useT();

  useEffect(() => {
    let live = true;
    const load = () =>
      api.devServers
        .logs(projectId, name, LOG_LINES)
        .then((s) => live && setText(s))
        .catch(() => undefined);
    void load();
    const timer = setInterval(() => void load(), LOG_POLL_MS);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [projectId, name]);

  useEffect(() => {
    if (stick.current && box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [text]);

  return (
    <div className="relative mt-1 mb-1">
      <pre
        ref={box}
        tabIndex={0}
        aria-label={t('devServer.logsName', { name })}
        onScroll={(e) => {
          const el = e.currentTarget;
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 16;
        }}
        className="max-h-40 overflow-auto rounded-md bg-subtle p-2 pr-8 font-mono text-xs whitespace-pre-wrap text-secondary select-text break-words focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
      >
        {text || t('devServer.noLogs')}
      </pre>
      {text && (
        <IconButton
          className="absolute top-1 right-1"
          size="sm"
          label={t('devServer.copyLogs')}
          tooltipSide="left"
          icon={<Copy strokeWidth={1.75} />}
          onClick={() => void copyText(text).then((ok) => ok && toast(t('common.copied')))}
        />
      )}
    </div>
  );
}

function ServerRow({ projectId, server, visible }: { projectId: string; server: DevServerInfo; visible: boolean }): ReactElement {
  const [logs, setLogs] = useState(false);
  const t = useT();
  const { name, status } = server;
  const busy = status === 'running' || status === 'starting';
  const s = STATUS[status];

  const start = async () => {
    try {
      const r = await api.devServers.start(projectId, name);
      if (r.status === 'running' && r.url) await api.browser.navigate(r.url);
      // 失败原因显示在行内，日志里通常有更具体的报错
      else if (r.status === 'failed') setLogs(true);
    } catch (e) {
      toast.error(t('devServer.failed'), { description: errMsg(e) });
    }
  };

  return (
    <li>
      <div className="flex h-7 items-center gap-2 text-sm">
        <span className={cn('flex shrink-0 items-center gap-1', s.className)}>
          <StatusIcon status={status} />
          <span className="text-xs">{t(s.label)}</span>
        </span>
        {status === 'running' && server.url ? (
          <button
            type="button"
            title={server.url}
            aria-label={t('devServer.open', { name })}
            onClick={() => void attempt(() => api.browser.navigate(server.url!))}
            className="min-w-0 truncate rounded-sm text-left text-primary hover:text-accent focus-visible:outline-2 focus-visible:outline-accent"
          >
            {name} <span className="text-xs text-tertiary">:{server.port}</span>
          </button>
        ) : (
          <span className="min-w-0 truncate text-primary" title={server.command}>
            {name}
          </span>
        )}
        <div className="ml-auto flex shrink-0 items-center gap-0.5">
          <IconButton size="sm" label={t('devServer.logsName', { name })} tooltipSide="top" active={logs} icon={<ScrollText strokeWidth={1.75} />} onClick={() => setLogs(!logs)} />
          {busy ? (
            <IconButton size="sm" label={t('devServer.stopName', { name })} tooltipSide="top" icon={<Square strokeWidth={1.75} />} onClick={() => void attempt(() => api.devServers.stop(projectId, name))} />
          ) : (
            <IconButton size="sm" label={t('devServer.startName', { name })} tooltipSide="top" icon={<Play strokeWidth={1.75} />} onClick={() => void start()} />
          )}
        </div>
      </div>
      {server.error && <p className="mb-1 text-xs break-words text-danger">{server.error}</p>}
      {logs && visible && <Logs projectId={projectId} name={name} />}
    </li>
  );
}

/** 项目的开发服务器：状态、启停、日志，以及自动验证开关 */
export function DevServerSection({ projectId, visible }: { projectId: string; visible: boolean }): ReactElement | null {
  const [list, setList] = useState<List | null>(null);
  const [open, setOpen] = useState(true);
  const [creating, setCreating] = useState(false);
  const t = useT();

  const refresh = useCallback(() => {
    // 项目刚被移除时会查不到，面板随后就会换掉
    api.devServers.list(projectId).then(setList, () => setList(null));
  }, [projectId]);

  useEffect(() => {
    if (!visible) return;
    refresh();
    const offs = [
      onEvent('devserver:changed', (e) => e.projectId === projectId && refresh()),
      onEvent('files:changed', (e) => e.projectId === projectId && e.paths.some((p) => p === LAUNCH_FILE || p === '.claude') && refresh()),
    ];
    return () => offs.forEach((off) => off());
  }, [visible, projectId, refresh]);

  if (!list) return null;

  const edit = () => useApp.getState().openPanel('files', { filePath: LAUNCH_FILE });

  if (!list.hasConfig) {
    const create = async () => {
      setCreating(true);
      const done = await attempt(async () => {
        await api.files.write(projectId, LAUNCH_FILE, `${JSON.stringify(SAMPLE, null, 2)}\n`);
        return true;
      });
      setCreating(false);
      if (!done) return;
      refresh();
      toast(t('devServer.sampleCreated'), { description: t('devServer.sampleCreatedDesc'), action: { label: t('devServer.editConfig'), onClick: edit } });
    };
    return (
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border px-3 py-2 text-xs text-secondary">
        <span className="min-w-40 flex-1">{t('devServer.none')}</span>
        <Button size="sm" variant="secondary" icon={<FilePlus2 strokeWidth={1.75} />} loading={creating} onClick={() => void create()}>
          {t('devServer.createSample')}
        </Button>
      </div>
    );
  }

  return (
    <section aria-label={t('devServer.title')} className="shrink-0 border-b border-border px-2 py-1">
      <div className="flex h-7 items-center gap-1">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className="flex min-w-0 items-center gap-1 rounded-sm pr-1 text-xs font-medium text-secondary hover:text-primary focus-visible:outline-2 focus-visible:outline-accent"
        >
          <ChevronRight className={cn('size-3.5 shrink-0 transition-transform duration-fast motion-reduce:transition-none', open && 'rotate-90')} strokeWidth={1.75} />
          <span className="truncate">{t('devServer.title')}</span>
        </button>
        <IconButton size="sm" label={t('devServer.editConfig')} tooltipSide="top" icon={<Pencil strokeWidth={1.75} />} onClick={edit} />
        <Tooltip content={t('devServer.autoVerifyDesc')} side="top">
          <label className="ml-auto flex shrink-0 items-center gap-1.5 text-xs text-secondary">
            {t('devServer.autoVerify')}
            <Switch
              size="sm"
              checked={list.autoVerify}
              onCheckedChange={(v) => {
                setList({ ...list, autoVerify: v });
                void attempt(() => api.devServers.setAutoVerify(projectId, v)).then(refresh);
              }}
            />
          </label>
        </Tooltip>
      </div>
      {open && (
        <div className="max-h-64 overflow-y-auto pl-1">
          {list.configError && (
            <p role="alert" className="mb-1 text-xs break-words text-danger">
              {t('devServer.configError')}: {list.configError}
            </p>
          )}
          {!list.configError && list.servers.length === 0 && <p className="mb-1 text-xs text-secondary">{t('devServer.emptyConfig')}</p>}
          <ul>
            {list.servers.map((s) => (
              <ServerRow key={s.name} projectId={projectId} server={s} visible={visible} />
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

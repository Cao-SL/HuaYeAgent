import { Check, ChevronDown, CircleX, Copy, ExternalLink, FolderOpen, RefreshCw, SquareTerminal } from 'lucide-react';
import { useEffect, useId, useState, type ReactElement, type ReactNode } from 'react';
import { Badge, Button, cn, copyText, IconButton, Skeleton, toast, Tooltip, type BadgeTone } from '@huaye/ui';
import type { CliInfo, CliInstallMethod, CliStatus } from '../../../../shared/api';
import { api, isMac } from '../../lib/api';
import { useT, type MessageKey } from '../../i18n';
import {
  canUpdateInApp,
  checkCliUpdates,
  cliFound,
  openCliChangelog,
  recheckCli,
  startCliUpdate,
  updateAvailable,
  updateBlockedReason,
  useCli,
} from '../../stores/cli';
import { attempt, formatTime } from '../panel/shared';

/** 关于页的同一项也用它，两处的说法保持一致 */
export const CLI_STATE: Record<CliStatus['state'], { tone: BadgeTone; label: MessageKey }> = {
  ok: { tone: 'success', label: 'models.cli.ok' },
  not_found: { tone: 'neutral', label: 'models.cli.notFound' },
  too_old: { tone: 'warning', label: 'models.cli.tooOld' },
  unusable: { tone: 'danger', label: 'models.cli.unusable' },
};

const METHOD: Record<CliInstallMethod, MessageKey> = {
  npm: 'cli.method.npm',
  native: 'cli.method.native',
  homebrew: 'cli.method.homebrew',
  winget: 'cli.method.winget',
  unknown: 'cli.method.unknown',
};

/** 模型页顶部的 Claude CLI 状态：可用且没有新版本时只占安静的一行，其余时候在下面说明能做什么 */
export function CliStatusRow({ optional = false }: { /** 没有哪个服务商能用 CLI：本机也没装时这一行与用户无关，不显示 */ optional?: boolean }): ReactElement | null {
  const { info, loadFailed, checking, updating, justChecked } = useCli();
  const t = useT();

  useEffect(() => {
    const { load, checkLatest } = useCli.getState();
    // 自动检查失败不提示：用户没有要求检查。读取失败由 loadFailed 显示
    load()
      .then(() => checkLatest(false))
      .catch(() => undefined);
    return () => useCli.setState({ justChecked: false });
  }, []);

  if (optional && !(info && cliFound(info))) return null;
  if (!info) {
    if (!loadFailed) return <Skeleton className="h-10 rounded-lg" />;
    return (
      <section aria-label="Claude CLI" className="flex items-center gap-2 rounded-lg border border-border bg-surface px-3.5 py-2">
        <p role="status" className="min-w-0 flex-1 text-sm text-secondary">
          {t('cli.load.failed')}
        </p>
        <Button size="sm" loading={checking} onClick={() => void recheckCli()}>
          {t('models.cli.recheck')}
        </Button>
      </section>
    );
  }
  return <CliStatusView info={info} checking={checking} updating={updating} justChecked={justChecked} />;
}

/** 只由参数决定的部分，与数据来源分开，每种状态都能单独渲染出来测试 */
export function CliStatusView({
  info,
  checking = false,
  updating = false,
  justChecked = false,
  defaultExpanded = false,
}: {
  info: CliInfo;
  checking?: boolean;
  updating?: boolean;
  justChecked?: boolean;
  defaultExpanded?: boolean;
}): ReactElement {
  const [expanded, setExpanded] = useState(defaultExpanded);
  const detailsId = useId();
  const noteId = useId();
  const t = useT();

  const { tone, label } = CLI_STATE[info.state];
  const found = cliFound(info);
  const available = found && updateAvailable(info);
  const needsUpdate = available || info.state === 'too_old';
  const inApp = canUpdateInApp(info);
  const running = updating || info.update.state === 'running';
  const blocked = running ? 'cli.update.running' : updateBlockedReason(info);
  const current = info.state === 'ok' && info.latest.state === 'ok' && !available;
  // 失败后用户可能已经在终端里自己更新好了，那时旧的失败信息就没有意义了
  const failure = info.update.state === 'failed' && !running && !current ? info.update : null;

  let note: MessageKey | null = null;
  if (running) note = 'cli.update.running';
  else if (!found) note = 'models.cli.installDesc';
  else if (needsUpdate && !inApp) note = info.state === 'too_old' ? 'models.cli.updateDesc' : blocked;
  else if (needsUpdate && blocked) note = blocked;
  else if (info.state === 'too_old') note = 'cli.update.tooOld';

  const showCommand = !running && (!found || (needsUpdate && !inApp) || failure !== null);

  return (
    <section aria-label="Claude CLI" className="flex flex-col gap-2 rounded-lg border border-border bg-surface px-3.5 py-2">
      <div className="flex min-h-6 flex-wrap items-center gap-x-2 gap-y-1">
        <SquareTerminal className="size-4 shrink-0 text-secondary" strokeWidth={1.75} />
        <span className="shrink-0 text-sm text-primary">Claude CLI</span>
        {info.version ? <span className="selectable shrink-0 text-xs text-tertiary tabular-nums">{info.version}</span> : null}
        <span role="status" className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <Badge tone={tone} dot title={info.detail}>
            {t(label, { version: info.minVersion })}
          </Badge>
          {/* 版本过低的徽标已经说明要更新，不再叠一个「可更新」 */}
          {available && info.state === 'ok' ? <Badge tone="accent">{t('cli.updateAvailable')}</Badge> : null}
          {available && info.latest.state === 'ok' ? (
            <span className="shrink-0 text-xs text-secondary tabular-nums">{t('cli.latestVersion', { version: info.latest.version })}</span>
          ) : null}
          {current && justChecked ? (
            <span className="inline-flex shrink-0 items-center gap-1 text-xs text-secondary">
              <Check className="size-3.5 text-success" strokeWidth={1.75} />
              {t('cli.upToDate')}
            </span>
          ) : null}
        </span>
        <span className="min-w-0 flex-1 truncate text-xs text-tertiary" title={info.state === 'ok' && !available ? t('models.cli.hint') : undefined}>
          {info.state === 'ok' && !available ? t('models.cli.hint') : null}
        </span>
        <span className="ml-auto flex shrink-0 items-center gap-1.5">
          {found && inApp && (needsUpdate || running) ? (
            <Tooltip content={blocked ? t(blocked) : null} disabled={!blocked || running}>
              {/* 禁用的按钮收不到悬停，提示要挂在外层 */}
              <span className="inline-flex">
                <Button
                  size="sm"
                  variant="primary"
                  loading={running}
                  disabled={blocked !== null || checking}
                  aria-describedby={blocked ? noteId : undefined}
                  onClick={() => void startCliUpdate()}
                >
                  {t('cli.update')}
                </Button>
              </span>
            </Tooltip>
          ) : null}
          {found ? (
            <>
              <IconButton
                size="xs"
                label={t('cli.check')}
                icon={<RefreshCw />}
                loading={checking}
                disabled={running}
                onClick={() => void checkCliUpdates()}
              />
              <IconButton
                size="xs"
                label={t('cli.details')}
                icon={<ChevronDown className={cn('transition-transform duration-normal ease-standard', expanded && 'rotate-180')} />}
                aria-expanded={expanded}
                aria-controls={expanded ? detailsId : undefined}
                onClick={() => setExpanded(!expanded)}
              />
            </>
          ) : (
            <Button size="sm" loading={checking} disabled={running} onClick={() => void recheckCli()}>
              {t('models.cli.recheck')}
            </Button>
          )}
        </span>
      </div>

      {failure ? (
        <div className="flex flex-col gap-1.5">
          <p role="alert" className="selectable flex items-start gap-1.5 text-xs text-danger">
            <CircleX className="mt-px size-3.5 shrink-0" strokeWidth={1.75} />
            <span className="min-w-0 break-words">{failure.message || t('cli.update.failed')}</span>
          </p>
          {failure.output.trim() ? (
            // 能滚动的区域要能用键盘聚焦，否则只用键盘看不到后面的内容
            <pre
              tabIndex={0}
              role="group"
              aria-label={t('cli.update.output')}
              className="selectable max-h-32 overflow-auto rounded-md bg-subtle px-2.5 py-2 font-mono text-xs break-words whitespace-pre-wrap text-secondary focus-visible:outline-2 focus-visible:outline-accent"
            >
              {failure.output.trim()}
            </pre>
          ) : null}
        </div>
      ) : null}
      {note ? (
        <p id={noteId} role={running ? 'status' : undefined} className="text-xs text-secondary">
          {t(note)}
        </p>
      ) : null}
      {showCommand ? (
        <>
          {failure && found && inApp ? <p className="text-xs text-secondary">{t('cli.update.manual')}</p> : null}
          <div className="flex items-center gap-2 rounded-md bg-subtle py-1 pr-1 pl-2.5">
            <code className="selectable min-w-0 flex-1 font-mono text-xs break-words text-primary">{info.manualCommand}</code>
            <CopyButton text={info.manualCommand} />
          </div>
        </>
      ) : null}

      {found && expanded ? <CliDetails id={detailsId} info={info} /> : null}
    </section>
  );
}

function CliDetails({ id, info }: { id: string; info: CliInfo }): ReactElement {
  const t = useT();
  const { path, latest } = info;
  return (
    <div id={id} className="flex animate-rise-in flex-col gap-2 border-t border-border pt-2">
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-4 gap-y-1.5 text-xs">
        {path ? (
          <Detail label={t('cli.path')}>
            <span className="flex items-start gap-1">
              {/* 换行而不是省略：看这一行多半是要确认用的是哪一份，中间被省掉就看不出来了 */}
              <code className="selectable min-w-0 font-mono break-all">{path}</code>
              <CopyButton text={path} />
              <IconButton
                size="xs"
                label={t(isMac ? 'common.showInFinder' : 'common.showInExplorer')}
                icon={<FolderOpen />}
                onClick={() => void attempt(() => api.system.showItemInFolder(path))}
              />
            </span>
          </Detail>
        ) : null}
        <Detail label={t('cli.method')}>{t(METHOD[info.installMethod ?? 'unknown'])}</Detail>
        <Detail label={t('cli.minVersion')}>
          <span className="tabular-nums">{info.minVersion}</span>
        </Detail>
        <Detail label={t('cli.lastChecked')}>
          {latest.state === 'unknown'
            ? t('cli.lastChecked.never')
            : latest.state === 'error'
              ? t('cli.lastChecked.failed', { time: formatTime(latest.checkedAt) })
              : formatTime(latest.checkedAt)}
        </Detail>
      </dl>
      <Button size="sm" variant="ghost" className="-ml-2 self-start" iconRight={<ExternalLink />} onClick={openCliChangelog}>
        {t('cli.changelog')}
      </Button>
    </div>
  );
}

function Detail({ label, children }: { label: string; children: ReactNode }): ReactElement {
  return (
    <>
      <dt className="text-tertiary">{label}</dt>
      <dd className="min-w-0 text-secondary">{children}</dd>
    </>
  );
}

function CopyButton({ text }: { text: string }): ReactElement {
  const [copied, setCopied] = useState(false);
  const t = useT();
  const copy = async () => {
    if (!(await copyText(text))) {
      toast.error(t('common.copyFailed'));
      return;
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 1200);
  };
  return <IconButton size="xs" label={copied ? t('common.copied') : t('common.copy')} icon={copied ? <Check /> : <Copy />} onClick={() => void copy()} />;
}

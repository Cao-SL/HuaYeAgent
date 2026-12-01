import { CircleCheck, FolderOpen, RefreshCw, RotateCw } from 'lucide-react';
import { useEffect, useState, type ReactElement, type ReactNode } from 'react';
import type { UsageSummary } from '@huaye/shared';
import { Badge, Button, Kbd, Progress, Spinner, toast } from '@huaye/ui';
import type { UpdateStatus } from '../../../../shared/api';
import { api, isMac } from '../../lib/api';
import { formatTime } from '../../lib/format';
import { formatTokens } from './constants';
import { errorMessage, SettingsGroup, SettingsPage, SettingsRow } from './parts';
import { AppMark } from './AppMark';
import { installUpdate, useUpdateStatus } from './use-update-status';
import { t as translate } from '../../i18n/core';
import { useT, type MessageKey } from '../../i18n';

type SystemInfo = Awaited<ReturnType<typeof api.system.info>>;

const SHORTCUTS: Array<{ keys: string[]; label: MessageKey }> = [
  { keys: ['Ctrl', 'K'], label: 'shortcuts.palette' },
  { keys: ['Ctrl', 'N'], label: 'common.newChat' },
  { keys: ['Ctrl', 'B'], label: 'command.toggleSidebar' },
  { keys: ['Ctrl', 'J'], label: 'command.togglePanel' },
  { keys: ['Ctrl', ','], label: 'common.settings' },
  { keys: ['Ctrl', '/'], label: 'shortcuts.list' },
];

export function AboutPane(): ReactElement {
  const [info, setInfo] = useState<SystemInfo | null>(null);
  const [usage, setUsage] = useState<UsageSummary[] | null>(null);
  const t = useT();

  useEffect(() => {
    let alive = true;
    api.system
      .info()
      .then((i) => alive && setInfo(i))
      .catch(() => undefined);
    api.conversations
      .usage()
      .then((u) => alive && setUsage([...u].sort((a, b) => b.inputTokens + b.outputTokens - (a.inputTokens + a.outputTokens))))
      .catch(() => alive && setUsage([]));
    return () => {
      alive = false;
    };
  }, []);

  const openDataDir = async () => {
    if (!info) return;
    try {
      await api.system.showItemInFolder(info.dataDir);
    } catch (e) {
      toast.error(t('about.openDirFailed'), { description: errorMessage(e) });
    }
  };

  const total = usage?.reduce(
    (acc, u) => ({ input: acc.input + u.inputTokens, output: acc.output + u.outputTokens, messages: acc.messages + u.messages }),
    { input: 0, output: 0, messages: 0 },
  );

  return (
    <SettingsPage title={t('settings.tab.about')}>
      <div className="flex items-center gap-4 px-1 py-2">
        <AppMark size="lg" />
        <div className="min-w-0">
          <div className="text-xl font-semibold text-primary">HuaYe Agent</div>
          <div className="mt-0.5 text-sm text-secondary">
            {info ? t('about.version', { version: info.version }) : t('common.loading')}
            {info ? <span className="text-tertiary"> · {platformName(info.platform)}</span> : null}
          </div>
        </div>
      </div>

      <UpdateGroup />

      <SettingsGroup title={t('about.environment')}>
        <SettingsRow label={t('about.dataDir')} description={info?.dataDir ?? t('common.loading')}>
          <Button size="sm" icon={<FolderOpen />} disabled={!info} onClick={() => void openDataDir()}>
            {t('common.open')}
          </Button>
        </SettingsRow>
        <SettingsRow label={t('about.shell')} description={t('about.shell.desc')}>
          <span className="max-w-60 truncate font-mono text-xs text-secondary" title={info?.shell}>
            {info?.shell ?? '—'}
          </span>
        </SettingsRow>
        <SettingsRow label={t('about.docker')} description={t('about.docker.desc')}>
          {info ? (
            <Badge tone={info.dockerAvailable ? 'success' : 'neutral'} dot>
              {info.dockerAvailable ? t('about.docker.available') : t('about.docker.missing')}
            </Badge>
          ) : null}
        </SettingsRow>
      </SettingsGroup>

      <SettingsGroup title={t('about.usage')} footer={t('about.usage.footer')}>
        {usage === null ? (
          <div className="flex justify-center py-4">
            <Spinner size="sm" />
          </div>
        ) : usage.length === 0 ? (
          <p className="px-3.5 py-3 text-sm text-tertiary">{t('about.usage.empty')}</p>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="text-xs text-tertiary">
                <th className="px-3.5 py-2 text-left font-medium">{t('about.usage.model')}</th>
                <th className="px-3.5 py-2 text-right font-medium">{t('about.usage.input')}</th>
                <th className="px-3.5 py-2 text-right font-medium">{t('about.usage.output')}</th>
                <th className="px-3.5 py-2 text-right font-medium">{t('about.usage.messages')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border border-t border-border">
              {usage.map((u) => (
                <tr key={u.model}>
                  <td className="max-w-60 truncate px-3.5 py-2 font-mono text-xs text-primary" title={u.model}>
                    {u.model}
                  </td>
                  <td className="px-3.5 py-2 text-right text-secondary tabular-nums">{formatTokens(u.inputTokens)}</td>
                  <td className="px-3.5 py-2 text-right text-secondary tabular-nums">{formatTokens(u.outputTokens)}</td>
                  <td className="px-3.5 py-2 text-right text-secondary tabular-nums">{u.messages}</td>
                </tr>
              ))}
              {total && usage.length > 1 ? (
                <tr className="bg-subtle/50 font-medium">
                  <td className="px-3.5 py-2 text-primary">{t('about.usage.total')}</td>
                  <td className="px-3.5 py-2 text-right text-primary tabular-nums">{formatTokens(total.input)}</td>
                  <td className="px-3.5 py-2 text-right text-primary tabular-nums">{formatTokens(total.output)}</td>
                  <td className="px-3.5 py-2 text-right text-primary tabular-nums">{total.messages}</td>
                </tr>
              ) : null}
            </tbody>
          </table>
        )}
      </SettingsGroup>

      <SettingsGroup title={t('about.shortcuts')} footer={t('about.shortcuts.footer', { mod: isMac ? '⌘' : 'Ctrl' })}>
        <div className="grid grid-cols-2 divide-border">
          {SHORTCUTS.map((s) => (
            <div key={s.label} className="flex min-h-10 items-center justify-between gap-3 border-b border-border px-3.5 py-2 odd:border-r [&:nth-last-child(-n+2)]:border-b-0">
              <span className="text-sm text-primary">{t(s.label)}</span>
              <Kbd keys={s.keys} />
            </div>
          ))}
        </div>
      </SettingsGroup>
    </SettingsPage>
  );
}

/** 每个状态对应的标题、说明与右侧操作；只有 ready 时出现主按钮，避免误触重启。 */
function UpdateGroup(): ReactElement {
  const status = useUpdateStatus();
  const [checking, setChecking] = useState(false);
  const t = useT();

  const check = async () => {
    setChecking(true);
    try {
      await api.updates.check();
    } catch (e) {
      toast.error(t('update.checkFailed'), { description: errorMessage(e) });
    } finally {
      setChecking(false);
    }
  };

  const checkButton = (label: string, disabled = false) => (
    <Button
      size="sm"
      icon={<RefreshCw />}
      loading={checking || status?.state === 'checking'}
      disabled={disabled}
      onClick={() => void check()}
    >
      {label}
    </Button>
  );

  const view = describe(status);
  let control: ReactNode;
  switch (status?.state) {
    case undefined:
    case 'disabled':
      control = checkButton(t('update.check'), true);
      break;
    case 'downloading':
      control = <span className="text-xs text-secondary tabular-nums">{status.percent}%</span>;
      break;
    case 'ready':
      control = (
        <Button size="sm" variant="primary" icon={<RotateCw />} onClick={() => void installUpdate()}>
          {t('update.restart')}
        </Button>
      );
      break;
    case 'error':
      control = checkButton(t('common.retry'));
      break;
    default:
      control = checkButton(t('update.check'));
  }

  return (
    <SettingsGroup title={t('update.title')}>
      <SettingsRow label={view.label} description={view.description}>
        {control}
      </SettingsRow>
      {status?.state === 'downloading' ? (
        <div className="px-3.5 pb-3">
          <Progress value={status.percent} label={t('update.progress')} />
        </div>
      ) : null}
    </SettingsGroup>
  );
}

// 在渲染期间调用（UpdateGroup 已订阅语言），所以用非 hook 的 t 也会随语言更新
function describe(s: UpdateStatus | null): { label: ReactNode; description: ReactNode } {
  const autoHint = translate('update.autoHint');
  switch (s?.state) {
    case undefined:
      return { label: translate('update.title'), description: translate('common.loading') };
    case 'disabled':
      return { label: s.reason, description: translate('update.disabledHint') };
    case 'idle':
      return { label: translate('update.idle'), description: autoHint };
    case 'checking':
      return { label: translate('update.checking'), description: autoHint };
    case 'latest':
      return {
        label: (
          <span className="inline-flex items-center gap-1.5">
            <CircleCheck className="size-4 text-success" strokeWidth={1.75} />
            {translate('update.latest')}
          </span>
        ),
        description: translate('update.lastChecked', { time: formatTime(s.checkedAt) }),
      };
    case 'downloading':
      return { label: translate('update.downloading', { version: s.version }).trim(), description: translate('update.downloading.desc') };
    case 'ready':
      return { label: translate('update.ready', { version: s.version }), description: translate('update.ready.desc') };
    case 'error':
      return { label: translate('update.checkFailed'), description: <span className="break-words text-danger">{s.message}</span> };
  }
}

function platformName(p: string): string {
  if (p === 'darwin') return 'macOS';
  if (p === 'win32') return 'Windows';
  if (p === 'linux') return 'Linux';
  return p;
}

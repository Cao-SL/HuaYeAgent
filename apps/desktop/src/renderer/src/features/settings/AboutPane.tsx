import { BarChart3, CircleCheck, FolderOpen, RefreshCw, RotateCw } from 'lucide-react';
import { useEffect, useState, type ReactElement, type ReactNode } from 'react';
import { Badge, Button, formatShortcut, Kbd, parseShortcut, Progress, Skeleton, toast } from '@huaye/ui';
import type { UpdateStatus } from '../../../../shared/api';
import { api } from '../../lib/api';
import { formatTime } from '../../lib/format';
import { keysOf } from '../../lib/keybindings';
import { errorMessage, SettingsGroup, SettingsPage, SettingsRow } from './parts';
import { useApp } from '../../stores/app';
import { canUseCli, type KeyCommand } from '@huaye/shared';
import { cliFound, updateAvailable, useCli } from '../../stores/cli';
import { CLI_STATE } from './CliStatusRow';
import { AppMark } from './AppMark';
import { installUpdate, useUpdateStatus } from './use-update-status';
import { t as translate } from '../../i18n/core';
import { useT, type MessageKey } from '../../i18n';

type SystemInfo = Awaited<ReturnType<typeof api.system.info>>;

const SHORTCUTS: Array<{ command: KeyCommand; label: MessageKey }> = [
  { command: 'palette', label: 'shortcuts.palette' },
  { command: 'new', label: 'common.newChat' },
  { command: 'toggle-sidebar', label: 'command.toggleSidebar' },
  { command: 'toggle-panel', label: 'command.togglePanel' },
  { command: 'settings', label: 'common.settings' },
  { command: 'shortcuts', label: 'shortcuts.list' },
];

export function AboutPane(): ReactElement {
  const [info, setInfo] = useState<SystemInfo | null>(null);
  const keybindings = useApp((s) => s.settings.keybindings);
  const listKeys = keysOf('shortcuts', keybindings);
  const t = useT();

  useEffect(() => {
    let alive = true;
    api.system
      .info()
      .then((i) => alive && setInfo(i))
      .catch(() => undefined);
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
        <CliRow />
      </SettingsGroup>

      <SettingsGroup>
        <SettingsRow label={t('about.usage')} description={t('about.usage.desc')} icon={<BarChart3 />}>
          <Button size="sm" onClick={() => useApp.getState().openSettings('usage')}>
            {t('about.usage.open')}
          </Button>
        </SettingsRow>
      </SettingsGroup>

      <SettingsGroup
        title={t('about.shortcuts')}
        footer={listKeys && t('about.shortcuts.footer', { keys: formatShortcut(listKeys) })}
        // 快捷键表和命令面板的键位都能被关掉，Windows 上又没有菜单栏：这里留一个总能点到的入口，才改得回来
        actions={
          <Button size="sm" onClick={() => useApp.getState().setShortcutsOpen(true)}>
            {t('keybindings.manage')}
          </Button>
        }
      >
        <div className="grid grid-cols-2 divide-border">
          {SHORTCUTS.map((s) => {
            const keys = keysOf(s.command, keybindings);
            return (
              <div key={s.label} className="flex min-h-10 items-center justify-between gap-3 border-b border-border px-3.5 py-2 odd:border-r [&:nth-last-child(-n+2)]:border-b-0">
                <span className="text-sm text-primary">{t(s.label)}</span>
                {keys ? <Kbd keys={parseShortcut(keys)} /> : <span className="text-xs text-tertiary">{t('keybindings.unset')}</span>}
              </div>
            );
          })}
        </div>
      </SettingsGroup>
    </SettingsPage>
  );
}

/** 只显示结果。检查和更新都在模型服务页做，这里给一个过去的入口 */
function CliRow(): ReactElement {
  const info = useCli((s) => s.info);
  const failed = useCli((s) => s.loadFailed);
  const relevant = useApp((s) => s.providers.some((p) => canUseCli(p.protocol)));
  const t = useT();
  useEffect(() => {
    useCli
      .getState()
      .load()
      .catch(() => undefined);
  }, []);

  let status: ReactNode = failed ? <span className="text-xs text-secondary">{t('cli.load.failed')}</span> : <Skeleton className="h-5 w-16" />;
  if (info) {
    const { tone, label } = CLI_STATE[info.state];
    status =
      info.state === 'ok' && info.latest.state === 'ok' && updateAvailable(info) ? (
        <Badge tone="accent" dot>
          {t('cli.about.updateTo', { version: info.latest.version })}
        </Badge>
      ) : (
        <Badge tone={tone} dot title={info.detail}>
          {t(label, { version: info.minVersion })}
        </Badge>
      );
  }
  return (
    <SettingsRow label="Claude CLI" description={info?.version ? t('cli.about.version', { version: info.version }) : undefined}>
      {status}
      {/* 模型服务页在这种情况下不显示 CLI 那一行，「管理」过去了也没有东西可管 */}
      {relevant || (info && cliFound(info)) ? (
        <Button size="sm" onClick={() => useApp.getState().openSettings('models')}>
          {t('cli.about.manage')}
        </Button>
      ) : null}
    </SettingsRow>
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

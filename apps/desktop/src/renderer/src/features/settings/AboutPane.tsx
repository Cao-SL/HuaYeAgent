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

type SystemInfo = Awaited<ReturnType<typeof api.system.info>>;

const SHORTCUTS: Array<{ keys: string[]; label: string }> = [
  { keys: ['Ctrl', 'K'], label: '命令面板' },
  { keys: ['Ctrl', 'N'], label: '新对话' },
  { keys: ['Ctrl', 'B'], label: '折叠 / 展开左栏' },
  { keys: ['Ctrl', 'J'], label: '切换右侧面板' },
  { keys: ['Ctrl', ','], label: '设置' },
  { keys: ['Ctrl', '/'], label: '快捷键速查' },
];

export function AboutPane(): ReactElement {
  const [info, setInfo] = useState<SystemInfo | null>(null);
  const [usage, setUsage] = useState<UsageSummary[] | null>(null);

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
      toast.error('无法打开目录', { description: errorMessage(e) });
    }
  };

  const total = usage?.reduce(
    (acc, u) => ({ input: acc.input + u.inputTokens, output: acc.output + u.outputTokens, messages: acc.messages + u.messages }),
    { input: 0, output: 0, messages: 0 },
  );

  return (
    <SettingsPage title="关于">
      <div className="flex items-center gap-4 px-1 py-2">
        <AppMark size="lg" />
        <div className="min-w-0">
          <div className="text-xl font-semibold text-primary">HuaYe Agent</div>
          <div className="mt-0.5 text-sm text-secondary">
            {info ? `版本 ${info.version}` : '读取中…'}
            {info ? <span className="text-tertiary"> · {platformName(info.platform)}</span> : null}
          </div>
        </div>
      </div>

      <UpdateGroup />

      <SettingsGroup title="运行环境">
        <SettingsRow label="数据目录" description={info?.dataDir ?? '读取中…'}>
          <Button size="sm" icon={<FolderOpen />} disabled={!info} onClick={() => void openDataDir()}>
            打开
          </Button>
        </SettingsRow>
        <SettingsRow label="终端" description="Agent 执行命令使用的 Shell">
          <span className="max-w-60 truncate font-mono text-xs text-secondary" title={info?.shell}>
            {info?.shell ?? '—'}
          </span>
        </SettingsRow>
        <SettingsRow label="Docker 沙箱" description="可用时可以把命令放进容器里执行">
          {info ? (
            <Badge tone={info.dockerAvailable ? 'success' : 'neutral'} dot>
              {info.dockerAvailable ? '可用' : '未检测到'}
            </Badge>
          ) : null}
        </SettingsRow>
      </SettingsGroup>

      <SettingsGroup title="用量统计" footer="按模型累计的 token 用量，仅统计本机记录。">
        {usage === null ? (
          <div className="flex justify-center py-4">
            <Spinner size="sm" />
          </div>
        ) : usage.length === 0 ? (
          <p className="px-3.5 py-3 text-sm text-tertiary">还没有用量记录。</p>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="text-xs text-tertiary">
                <th className="px-3.5 py-2 text-left font-medium">模型</th>
                <th className="px-3.5 py-2 text-right font-medium">输入</th>
                <th className="px-3.5 py-2 text-right font-medium">输出</th>
                <th className="px-3.5 py-2 text-right font-medium">消息</th>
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
                  <td className="px-3.5 py-2 text-primary">合计</td>
                  <td className="px-3.5 py-2 text-right text-primary tabular-nums">{formatTokens(total.input)}</td>
                  <td className="px-3.5 py-2 text-right text-primary tabular-nums">{formatTokens(total.output)}</td>
                  <td className="px-3.5 py-2 text-right text-primary tabular-nums">{total.messages}</td>
                </tr>
              ) : null}
            </tbody>
          </table>
        )}
      </SettingsGroup>

      <SettingsGroup title="常用快捷键" footer={`在任意位置按 ${isMac ? '⌘' : 'Ctrl'}+/ 查看全部快捷键。`}>
        <div className="grid grid-cols-2 divide-border">
          {SHORTCUTS.map((s) => (
            <div key={s.label} className="flex min-h-10 items-center justify-between gap-3 border-b border-border px-3.5 py-2 odd:border-r [&:nth-last-child(-n+2)]:border-b-0">
              <span className="text-sm text-primary">{s.label}</span>
              <Kbd keys={s.keys} />
            </div>
          ))}
        </div>
      </SettingsGroup>
    </SettingsPage>
  );
}

const AUTO_HINT = '启动时与每 6 小时自动检查，新版本在后台下载';

/** 每个状态对应的标题、说明与右侧操作；只有 ready 时出现主按钮，避免误触重启。 */
function UpdateGroup(): ReactElement {
  const status = useUpdateStatus();
  const [checking, setChecking] = useState(false);

  const check = async () => {
    setChecking(true);
    try {
      await api.updates.check();
    } catch (e) {
      toast.error('检查更新失败', { description: errorMessage(e) });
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
      control = checkButton('检查更新', true);
      break;
    case 'downloading':
      control = <span className="text-xs text-secondary tabular-nums">{status.percent}%</span>;
      break;
    case 'ready':
      control = (
        <Button size="sm" variant="primary" icon={<RotateCw />} onClick={() => void installUpdate()}>
          重启并更新
        </Button>
      );
      break;
    case 'error':
      control = checkButton('重试');
      break;
    default:
      control = checkButton('检查更新');
  }

  return (
    <SettingsGroup title="软件更新">
      <SettingsRow label={view.label} description={view.description}>
        {control}
      </SettingsRow>
      {status?.state === 'downloading' ? (
        <div className="px-3.5 pb-3">
          <Progress value={status.percent} label="更新下载进度" />
        </div>
      ) : null}
    </SettingsGroup>
  );
}

function describe(s: UpdateStatus | null): { label: ReactNode; description: ReactNode } {
  switch (s?.state) {
    case undefined:
      return { label: '软件更新', description: '读取中…' };
    case 'disabled':
      return { label: s.reason, description: '安装版会在启动时与每 6 小时自动检查' };
    case 'idle':
      return { label: '自动检查已开启', description: AUTO_HINT };
    case 'checking':
      return { label: '正在检查更新…', description: AUTO_HINT };
    case 'latest':
      return {
        label: (
          <span className="inline-flex items-center gap-1.5">
            <CircleCheck className="size-4 text-success" strokeWidth={1.75} />
            已是最新版本
          </span>
        ),
        description: `上次检查：${formatTime(s.checkedAt)}`,
      };
    case 'downloading':
      return { label: `正在下载新版本 ${s.version}`.trim(), description: '下载完成后会提示你重启，不会打断当前工作' };
    case 'ready':
      return { label: `新版本 ${s.version} 已就绪`, description: '重启应用即可完成更新' };
    case 'error':
      return { label: '检查更新失败', description: <span className="break-words text-danger">{s.message}</span> };
  }
}

function platformName(p: string): string {
  if (p === 'darwin') return 'macOS';
  if (p === 'win32') return 'Windows';
  if (p === 'linux') return 'Linux';
  return p;
}

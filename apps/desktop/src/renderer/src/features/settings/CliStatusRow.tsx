import { Check, Copy, RefreshCw, SquareTerminal } from 'lucide-react';
import { useEffect, useState, type ReactElement } from 'react';
import { Badge, Button, copyText, IconButton, Skeleton, type BadgeTone } from '@huaye/ui';
import type { CliStatus } from '../../../../shared/api';
import { api } from '../../lib/api';
import { useT } from '../../i18n';
import type { MessageKey } from '../../i18n/core';

/** 走 npm 而不是官方脚本：脚本托管在 claude.ai，部分网络访问不到 */
const INSTALL_COMMAND = 'npm install -g @anthropic-ai/claude-code';

const STATE: Record<CliStatus['state'], { tone: BadgeTone; label: MessageKey }> = {
  ok: { tone: 'success', label: 'models.cli.ok' },
  not_found: { tone: 'neutral', label: 'models.cli.notFound' },
  too_old: { tone: 'warning', label: 'models.cli.tooOld' },
  unusable: { tone: 'danger', label: 'models.cli.unusable' },
};

/** 模型页顶部的 Claude CLI 状态：可用时只占安静的一行，不可用时给出安装命令和重新检测 */
export function CliStatusRow(): ReactElement {
  const [status, setStatus] = useState<CliStatus | null>(null);
  const [checking, setChecking] = useState(false);
  const [copied, setCopied] = useState(false);
  const t = useT();

  const check = async (refresh: boolean) => {
    setChecking(true);
    try {
      setStatus(await api.providers.cliStatus(refresh));
    } finally {
      setChecking(false);
    }
  };
  useEffect(() => {
    void check(false);
  }, []);

  if (!status) return <Skeleton className="h-9 rounded-lg" />;
  const { tone, label } = STATE[status.state];
  const ok = status.state === 'ok';

  return (
    <section aria-label="Claude CLI" className="flex flex-col gap-2 rounded-lg border border-border bg-surface px-3.5 py-2">
      <div className="flex min-h-6 items-center gap-2">
        <SquareTerminal className="size-4 shrink-0 text-secondary" strokeWidth={1.75} />
        <span className="shrink-0 text-sm text-primary">Claude CLI</span>
        {status.version ? <span className="shrink-0 text-xs text-tertiary tabular-nums">{status.version}</span> : null}
        <Badge role="status" tone={tone} dot title={status.detail}>
          {t(label, { version: status.minVersion })}
        </Badge>
        <span className="min-w-0 flex-1 truncate text-xs text-tertiary" title={t('models.cli.hint')}>
          {ok ? t('models.cli.hint') : null}
        </span>
        {ok ? (
          <IconButton size="xs" label={t('models.cli.recheck')} icon={<RefreshCw />} loading={checking} onClick={() => void check(true)} />
        ) : (
          <Button size="sm" loading={checking} onClick={() => void check(true)}>
            {t('models.cli.recheck')}
          </Button>
        )}
      </div>
      {ok ? null : (
        <>
          <p className="text-xs text-secondary">{t(status.state === 'too_old' ? 'models.cli.updateDesc' : 'models.cli.installDesc')}</p>
          <div className="flex items-center gap-2 rounded-md bg-subtle py-1 pr-1 pl-2.5">
            <code className="selectable min-w-0 flex-1 truncate font-mono text-xs text-primary">{INSTALL_COMMAND}</code>
            <IconButton
              size="xs"
              label={copied ? t('common.copied') : t('common.copy')}
              icon={copied ? <Check /> : <Copy />}
              onClick={() =>
                void copyText(INSTALL_COMMAND).then(() => {
                  setCopied(true);
                  setTimeout(() => setCopied(false), 1200);
                })
              }
            />
          </div>
        </>
      )}
    </section>
  );
}

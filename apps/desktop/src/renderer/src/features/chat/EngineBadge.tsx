import type { ReactElement } from 'react';
import { Badge, Tooltip } from '@huaye/ui';
import type { CanonicalMessage, EngineFallback } from '@huaye/shared';
import { useT } from '../../i18n';
import type { MessageKey } from '../../i18n/core';

const REASON: Record<EngineFallback, MessageKey> = {
  docker: 'engine.fallback.docker',
  remote: 'engine.fallback.remote',
  attachments: 'engine.fallback.attachments',
  cli_missing: 'engine.fallback.missing',
  cli_outdated: 'engine.fallback.outdated',
  cli_unusable: 'engine.fallback.unusable',
};

/** 模型名旁的引擎标记：由 CLI 运行，或本该走 CLI 却用了内置引擎。其余情况不显示 */
export function EngineBadge({ meta }: { meta: CanonicalMessage['meta'] }): ReactElement | null {
  const t = useT();
  if (!meta?.engine) return null;
  const { engine, engineFallback: reason } = meta;
  return (
    <Tooltip content={engine === 'cli' ? t('engine.cli.hint') : reason ? t(REASON[reason]) : t('engine.builtin')}>
      <Badge tabIndex={0} className="ml-1.5 outline-none focus-visible:ring-2 focus-visible:ring-accent">
        {engine === 'cli' ? 'CLI' : t('engine.builtin')}
      </Badge>
    </Tooltip>
  );
}

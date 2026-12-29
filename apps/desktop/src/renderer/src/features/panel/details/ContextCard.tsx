import type { ReactElement } from 'react';
import { Shrink } from 'lucide-react';
import { Button } from '@huaye/ui';
import type { CanonicalMessage, ConversationRecord } from '@huaye/shared';
import { useT } from '../../../i18n';
import { useChat } from '../../../stores/chat';
import { useSession } from '../../../stores/session';
import { ContextUsageSummary, useCompactedBefore, useContextUsage } from '../../chat/context-usage-view';
import type { ModelChoice } from '../../chat/pickers';
import { CardNote, DetailCard } from './DetailCard';

export function ContextCard({
  conv,
  messages,
  model,
  visible,
}: {
  conv: ConversationRecord;
  messages: readonly CanonicalMessage[];
  model: ModelChoice;
  visible: boolean;
}): ReactElement {
  const t = useT();
  const running = useChat((s) => !!s.runs[conv.id]);
  const liveUsage = useChat((s) => s.runs[conv.id]?.usage);
  const compacting = useSession((s) => !!s.compacting[conv.id]);
  const usage = useContextUsage(conv, messages, liveUsage, model);
  const compactedBefore = useCompactedBefore(conv.id, visible, `${compacting}:${messages.length}`);
  const percent = usage ? `${Math.round(usage.percent)}%` : null;

  return (
    <DetailCard id="context" title={t('details.context')} aside={percent} className="flex flex-col items-stretch gap-2">
      {usage ? (
        <ContextUsageSummary usage={usage} compactedBefore={compactedBefore} heading={t('details.context.used')} />
      ) : (
        <CardNote>{t('details.context.none')}</CardNote>
      )}
      {messages.length > 0 && (
        <Button
          size="sm"
          className="self-start"
          icon={<Shrink />}
          loading={compacting}
          disabled={running}
          onClick={() => void useSession.getState().compact(conv.id)}
        >
          {t('details.context.compact')}
        </Button>
      )}
    </DetailCard>
  );
}

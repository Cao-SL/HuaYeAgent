import { useEffect, useState, type ReactElement } from 'react';
import { ScrollArea } from '@huaye/ui';
import type { CanonicalMessage } from '@huaye/shared';
import type { PrAvailability } from '../../../../shared/api';
import { useT } from '../../i18n';
import { isRemoteProject } from '../../lib/project-place';
import { useActiveConversation, useCurrentProject } from '../../stores/app';
import { useChat } from '../../stores/chat';
import { useSession } from '../../stores/session';
import { PrCard } from './PrCard';
import { RemoteUnsupported } from './RemoteUnsupported';
import { ChangesCard } from './details/ChangesCard';
import { ContextCard } from './details/ContextCard';
import { CardCollapseProvider, CardNote, DetailCard } from './details/DetailCard';
import { EnvironmentCard, useConversationModel } from './details/EnvironmentCard';
import { MemoryCard, RemoteMemoryCard } from './details/MemoryCard';
import { PlanCard } from './details/PlanCard';

const EMPTY: CanonicalMessage[] = [];

/** 不是 Git 仓库时整张不显示；PrCard 要挂着才知道是不是，所以先隐藏着渲染。换项目时由外层用 key 重建 */
function PrSection({ projectId, conversationId }: { projectId: string; conversationId?: string }): ReactElement {
  const t = useT();
  const [availability, setAvailability] = useState<PrAvailability | 'error' | null>(null);
  return (
    <DetailCard
      id="pr"
      title={t('details.pr')}
      hidden={availability === null || availability === 'no-repo'}
      // PrCard 自带卡片外框，放进这里要去掉，免得框套框
      className="[&>section]:rounded-none [&>section]:border-0 [&>section]:bg-transparent [&>section]:p-0"
    >
      <PrCard projectId={projectId} conversationId={conversationId} onAvailability={setAvailability} />
    </DetailCard>
  );
}

/** 会话详情：环境、PR、改动、上下文、目标与任务、项目说明 */
export function DetailsPane({ visible, projectId }: { visible: boolean; projectId?: string }): ReactElement {
  const t = useT();
  const conv = useActiveConversation();
  const project = useCurrentProject();
  const remote = isRemoteProject(project);
  const convId = conv?.id;
  const messages = useChat((s) => (convId ? (s.messages[convId] ?? EMPTY) : EMPTY));
  const model = useConversationModel(conv);

  // 平时由对话区加载；主区域显示作品、已归档等页面时对话区不在，这里补上
  useEffect(() => {
    if (!visible || !convId) return;
    const chat = useChat.getState();
    if (!chat.messages[convId] && !chat.loading[convId]) void chat.load(convId).catch(() => undefined);
    if (useSession.getState().goals[convId] === undefined) void useSession.getState().load(convId).catch(() => undefined);
  }, [visible, convId]);

  return (
    <CardCollapseProvider>
      <ScrollArea className="flex-1">
        <div className="flex min-w-0 flex-col gap-2 p-2">
          <EnvironmentCard conv={conv} project={project} model={model} messages={messages} visible={visible} />
          {projectId &&
            (remote ? (
              <DetailCard id="pr" title={t('details.pr')}>
                <RemoteUnsupported compact feature="pr" />
              </DetailCard>
            ) : (
              <PrSection key={projectId} projectId={projectId} conversationId={convId} />
            ))}
          {conv ? (
            <>
              <ChangesCard conversationId={conv.id} visible={visible} />
              <ContextCard key={conv.id} conv={conv} messages={messages} model={model} visible={visible} />
              <PlanCard conversationId={conv.id} messages={messages} visible={visible} />
            </>
          ) : (
            <div className="px-3 py-2">
              <CardNote>{t('details.noConversation')}</CardNote>
            </div>
          )}
          {projectId &&
            (remote ? (
              <RemoteMemoryCard projectId={projectId} conversationId={convId ?? null} />
            ) : (
              <MemoryCard key={`memory:${projectId}`} projectId={projectId} conversationId={convId ?? null} visible={visible} />
            ))}
        </div>
      </ScrollArea>
    </CardCollapseProvider>
  );
}

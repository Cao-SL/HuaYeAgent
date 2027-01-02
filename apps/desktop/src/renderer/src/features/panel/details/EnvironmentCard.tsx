import { useEffect, useState, type ReactElement, type ReactNode } from 'react';
import { FolderOpen } from 'lucide-react';
import { IconButton, Tooltip, cn } from '@huaye/ui';
import type { CanonicalMessage, CliAvailability, ConversationRecord, EngineFallback, ProjectRecord } from '@huaye/shared';
import { useT, type MessageKey } from '../../../i18n';
import { api, isMac } from '../../../lib/api';
import { modeMeta } from '../../../lib/modes';
import { projectPlace } from '../../../lib/project-place';
import { homeProject } from '../../../lib/worktree';
import { useApp } from '../../../stores/app';
import { useGitBranch } from '../../chat/composer/use-git-branch';
import { useModelOptions, useModelRecord, type ModelChoice } from '../../chat/pickers';
import { attempt } from '../shared';
import { DetailCard } from './DetailCard';
import { currentEngine } from './details';

const FALLBACK_REASON: Record<EngineFallback, MessageKey> = {
  docker: 'engine.fallback.docker',
  remote: 'engine.fallback.remote',
  attachments: 'engine.fallback.attachments',
  cli_missing: 'engine.fallback.missing',
  cli_outdated: 'engine.fallback.outdated',
  cli_unusable: 'engine.fallback.unusable',
};

/** 会话用的模型；会话没有指定或还是草稿时，与输入框一样取默认模型，再退到第一个可用的 */
export function useConversationModel(conv: ConversationRecord | undefined): ModelChoice {
  const settings = useApp((s) => s.settings);
  const groups = useModelOptions();
  if (conv?.providerId && conv.model) return { providerId: conv.providerId, model: conv.model };
  const { defaultProviderId, defaultModel } = settings;
  if (groups.some((g) => g.providerId === defaultProviderId && g.models.some((m) => m.id === defaultModel))) {
    return { providerId: defaultProviderId, model: defaultModel };
  }
  const first = groups[0];
  return first ? { providerId: first.providerId, model: first.models[0]?.id } : {};
}

/** 主进程有缓存，面板每次显示时问一次；没问到之前按可用算 */
function useCliState(visible: boolean): CliAvailability {
  const [state, setState] = useState<CliAvailability>('ok');
  useEffect(() => {
    if (!visible) return;
    let alive = true;
    void api.providers
      .cliStatus()
      .then((s) => alive && setState(s.state))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [visible]);
  return state;
}

function Row({ label, tip, action, children }: { label: string; tip?: string; action?: ReactNode; children: ReactNode }): ReactElement {
  return (
    <div className="flex min-h-7 min-w-0 items-center gap-2">
      <dt className="w-20 shrink-0 text-xs text-tertiary">{label}</dt>
      <dd className="flex min-w-0 flex-1 items-center gap-1">
        <Tooltip content={tip}>
          <span className="selectable min-w-0 flex-1 truncate text-primary">{children}</span>
        </Tooltip>
        {action}
      </dd>
    </div>
  );
}

export function EnvironmentCard({
  conv,
  project,
  model,
  messages,
  visible,
}: {
  conv: ConversationRecord | undefined;
  project: ProjectRecord | undefined;
  model: ModelChoice;
  messages: readonly CanonicalMessage[];
  visible: boolean;
}): ReactElement {
  const t = useT();
  const defaultMode = useApp((s) => s.settings.defaultMode);
  const parentName = useApp((s) => (project?.parentId ? homeProject(s.projects, project)?.name : undefined));
  const provider = useApp((s) => s.providers.find((p) => p.id === model.providerId));
  const record = useModelRecord(model);
  // 看不见时不跟踪分支：传 undefined 就不会监听文件变化，再次显示时会重新读
  const branch = useGitBranch(visible ? project?.id : undefined);
  const cli = useCliState(visible);

  const mode = modeMeta(conv?.mode ?? defaultMode);
  const place = project && projectPlace(project);
  const remote = place !== undefined && place.kind !== 'local';
  const location = remote ? place.label : t(project?.sandbox === 'docker' ? 'composer.env.docker' : 'composer.env.host');
  const modelName = record?.displayName || model.model;
  const route =
    provider && model.model
      ? currentEngine(messages, { protocol: provider.protocol, modelId: model.model, engine: record?.engine, sandbox: project?.sandbox, remote, cli })
      : undefined;
  const engineTip = !route
    ? undefined
    : route.engine === 'cli'
      ? t('engine.cli.hint')
      : route.fallback
        ? t(FALLBACK_REASON[route.fallback])
        : t('engine.builtin');

  return (
    <DetailCard id="environment" title={t('details.env')}>
      <dl className="flex min-w-0 flex-col">
        {project && place ? (
          <>
            <Row label={t('details.env.folder')} tip={project.name}>
              {project.name}
            </Row>
            <Row
              label={t('details.env.path')}
              tip={place.text}
              action={
                remote ? undefined : (
                  <IconButton
                    size="sm"
                    label={t(isMac ? 'common.showInFinder' : 'common.showInExplorer')}
                    icon={<FolderOpen />}
                    onClick={() => void attempt(() => api.system.showItemInFolder(project.path))}
                  />
                )
              }
            >
              {place.text}
            </Row>
          </>
        ) : (
          <Row label={t('details.env.folder')}>
            <span className="text-secondary">{t('composer.env.folder.none')}</span>
          </Row>
        )}
        {parentName !== undefined && (
          <Row label={t('worktree.toggle')} tip={t('details.env.worktreeOf', { name: parentName })}>
            {t('details.env.worktreeOf', { name: parentName })}
          </Row>
        )}
        {branch && (
          <Row label={t('details.env.branch')} tip={branch}>
            {branch}
          </Row>
        )}
        <Row label={t('details.env.location')} tip={location}>
          {location}
        </Row>
        {/* 新会话页里临时改的权限模式只有输入框知道，这里只能如实标成「默认」 */}
        <Row label={t(conv ? 'details.env.mode' : 'details.env.defaultMode')} tip={t(mode.description)}>
          <span aria-hidden className={cn('mr-1.5 inline-block size-2 rounded-full align-middle', mode.dot)} />
          {t(mode.label)}
        </Row>
        <Row label={t('details.env.model')} tip={model.model}>
          {modelName ?? <span className="text-secondary">{t('details.env.noModel')}</span>}
        </Row>
        {route && (
          <Row label={t('details.env.engine')} tip={engineTip}>
            {route.engine === 'cli' ? 'Claude CLI' : t('engine.builtin')}
            {route.fallback && <span className="text-tertiary"> · {t('details.env.engineFallback')}</span>}
          </Row>
        )}
      </dl>
    </DetailCard>
  );
}

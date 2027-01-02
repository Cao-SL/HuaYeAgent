import { useEffect, useRef, useState, type ReactElement, type ReactNode, type RefObject } from 'react';
import { Container, Folder, FolderOpen, GitBranch, GitFork, Monitor, Server } from 'lucide-react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Switch,
  Tooltip,
  cn,
  toast,
} from '@huaye/ui';
import type { PermissionMode, ProjectRecord } from '@huaye/shared';
import { api } from '../../../lib/api';
import type { ThinkingLevel } from '../../../lib/thinking';
import { projectPlace, remotePlace, type RemotePlace } from '../../../lib/project-place';
import { homeProject } from '../../../lib/worktree';
import { useApp } from '../../../stores/app';
import { useWorktreeDraft } from '../../../stores/worktree-draft';
import { addExtraDir, folderName, removeExtraDir, useExtraDirs } from '../../../stores/extra-dirs';
import { EXTRA_DIRS_MAX } from '../../../../../shared/api';
import { useT } from '../../../i18n';
import type { ComposerMenu } from '../../command/use-shortcuts';
import { openProjectFolder } from '../../sidebar/actions';
import { ModePicker, ModelPicker, OptionText, TriggerChevron, triggerClass, type ModelChoice } from '../pickers';
import { MenuTooltip } from './MenuTooltip';
import { recentProjects } from './recent-projects';
import { useGitBranch } from './use-git-branch';

type Sandbox = ProjectRecord['sandbox'];

const NO_FOLDER = 'none';

function LocationMenu({ project }: { project: ProjectRecord | undefined }): ReactElement {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [docker, setDocker] = useState<boolean | null>(null);

  useEffect(() => {
    if (!open) return;
    let alive = true;
    // 每次打开现查：Docker 可能刚启动
    void api.system
      .info()
      .then((info) => alive && setDocker(info.dockerAvailable))
      .catch(() => alive && setDocker(false));
    return () => {
      alive = false;
    };
  }, [open]);

  const inDocker = project?.sandbox === 'docker';
  const Icon = inDocker ? Container : Monitor;
  const name = t(inDocker ? 'composer.env.docker' : 'composer.env.host');
  const label = t('composer.env.location', { name });
  const face = (
    <>
      <Icon className="size-3.5 shrink-0" strokeWidth={1.75} />
      <span className="whitespace-nowrap @max-[32rem]:hidden">{name}</span>
    </>
  );

  if (!project) {
    return (
      <Tooltip content={t('composer.env.location.needsProject')}>
        {/* 用 aria-disabled 而不是 disabled：禁用的按钮收不到悬停和焦点，说明就出不来 */}
        <button
          type="button"
          aria-label={label}
          aria-disabled
          className={cn(triggerClass, 'shrink-0 cursor-default text-tertiary hover:bg-transparent hover:text-tertiary')}
        >
          {face}
        </button>
      </Tooltip>
    );
  }

  const change = async (sandbox: Sandbox): Promise<void> => {
    if (sandbox === project.sandbox) return;
    try {
      await api.projects.update(project.id, { sandbox });
      await useApp.getState().refreshProjects();
    } catch (e) {
      toast.error(t('common.actionFailed'), { description: (e as Error).message });
    }
  };

  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <MenuTooltip menuOpen={open} content={label}>
        <DropdownMenuTrigger aria-label={label} className={cn(triggerClass, 'shrink-0')}>
          {face}
          <TriggerChevron />
        </DropdownMenuTrigger>
      </MenuTooltip>
      <DropdownMenuContent align="start" className="w-[300px]">
        <DropdownMenuLabel>{t('composer.env.location.title')}</DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={project.sandbox}
          onValueChange={(v) => void change(v === 'docker' ? 'docker' : 'host-restricted')}
        >
          <DropdownMenuRadioItem value="host-restricted" className="py-2">
            <OptionText title={t('composer.env.host')} description={t('composer.env.host.desc')} />
          </DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="docker" disabled={docker !== true} className="py-2">
            <OptionText
              title={t('composer.env.docker')}
              description={t(docker === false ? 'composer.env.docker.missing' : 'composer.env.docker.desc')}
            />
          </DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** 远程项目在哪里运行是定好的：同一个位置只说明情况，没有可选的 */
function RemoteLocation({ place }: { place: RemotePlace }): ReactElement {
  const t = useT();
  const [open, setOpen] = useState(false);
  const label = t('composer.env.location', { name: place.label });
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <MenuTooltip menuOpen={open} content={label}>
        <PopoverTrigger aria-label={label} className={cn(triggerClass, 'max-w-[200px]')}>
          <Server className="size-3.5 shrink-0" strokeWidth={1.75} />
          <span className="truncate @max-[32rem]:hidden">{place.label}</span>
          <TriggerChevron />
        </PopoverTrigger>
      </MenuTooltip>
      <PopoverContent align="start" aria-label={t('composer.env.location.title')} className="w-[300px] p-3">
        <p className="selectable font-medium break-all text-primary">{place.text}</p>
        <p className="mt-1 text-xs break-words text-secondary">{t('remote.location.note', { place: place.label })}</p>
      </PopoverContent>
    </Popover>
  );
}

// 文件夹名比分支重要，窄的时候给它留一个固定上限，其余空间让给模型名
const folderClass = cn(triggerClass, 'max-w-[200px] @max-[30rem]:max-w-[120px]');

/** 独立副本显示父项目的名字，用标记说明它是副本：副本自己的目录名对用户没有意义 */
function useFolderLabels(project: ProjectRecord | undefined): { name?: string; label: string; tip?: string } {
  const t = useT();
  const name = useApp((s) => homeProject(s.projects, project)?.name);
  if (!project || name === undefined) return { label: t('composer.env.folder.choose') };
  if (!project.parentId) return { name, label: t('composer.env.folder', { name }), tip: projectPlace(project).text };
  const branch = project.branch ?? project.name;
  return { name, label: t('worktree.folderLabel', { name, branch }), tip: t('worktree.badge', { branch }) };
}

/** 主文件夹的说明加上全部额外的文件夹 */
function folderTip(tip: string, extra: readonly string[]): ReactNode {
  if (!extra.length) return tip;
  return [tip, ...extra].map((line) => (
    <span key={line} className="block break-all">
      {line}
    </span>
  ));
}

function FolderFace({ project, name, extra = 0 }: { project: ProjectRecord | undefined; name: string | undefined; extra?: number }): ReactElement {
  const t = useT();
  const Icon = project ? FolderOpen : Folder;
  return (
    <>
      <Icon className="size-3.5 shrink-0" strokeWidth={1.75} />
      <span className="truncate">{name ?? t('composer.env.folder.choose')}</span>
      {project?.parentId && <GitFork className="size-3 shrink-0 text-tertiary" strokeWidth={1.75} />}
      {/* 名字先截断，数量留着：它是唯一能看出还有别的文件夹的地方 */}
      {extra > 0 && <span className="shrink-0 text-tertiary tabular-nums">+{extra}</span>}
    </>
  );
}

/** 菜单里的「额外的文件夹」一组。草稿和已有会话共用，存在哪里由 stores/extra-dirs 决定 */
function ExtraFoldersGroup({ projectId, conversationId, dirs }: { projectId: string; conversationId: string | undefined; dirs: readonly string[] }): ReactElement {
  const t = useT();
  const target = { projectId, conversationId };
  const full = dirs.length >= EXTRA_DIRS_MAX;
  return (
    <>
      <DropdownMenuLabel>{t('folders.title')}</DropdownMenuLabel>
      {dirs.map((dir) => (
        // 路径只是说明，能操作的只有行尾的「移除」，所以整行不做成菜单项
        <div key={dir} className="flex min-h-6 items-center gap-2 pl-6" title={dir}>
          <span className="flex min-w-0 flex-1 items-baseline gap-2 text-sm">
            <span className="max-w-[60%] shrink-0 truncate text-primary">{folderName(dir)}</span>
            <span className="min-w-0 truncate text-xs text-tertiary">{dir}</span>
          </span>
          <DropdownMenuItem
            aria-label={t('folders.removeNamed', { name: folderName(dir) })}
            className="shrink-0 text-xs text-secondary"
            onSelect={() => void removeExtraDir(target, dir)}
          >
            {t('folders.remove')}
          </DropdownMenuItem>
        </div>
      ))}
      <DropdownMenuItem
        inset
        disabled={full}
        shortcut={full ? t('folders.limit', { max: EXTRA_DIRS_MAX }) : undefined}
        onSelect={() => void addExtraDir(target)}
      >
        {t('folders.add')}
      </DropdownMenuItem>
    </>
  );
}

/** 新会话：直接在这里换文件夹 */
function FolderMenu({
  project,
  onSwitchFolder,
  focusInput,
}: {
  project: ProjectRecord | undefined;
  onSwitchFolder(run: () => void | Promise<unknown>): void;
  focusInput(): void;
}): ReactElement {
  const t = useT();
  const projects = useApp((s) => s.projects);
  const [open, setOpen] = useState(false);
  const picked = useRef(false);
  const { name, label: folderLabel, tip } = useFolderLabels(project);
  const extra = useExtraDirs(project?.id, undefined);
  const label = extra.length ? t('folders.labelMore', { label: folderLabel, count: extra.length }) : folderLabel;

  const pick = (id: string): void => {
    picked.current = true;
    const next = id === NO_FOLDER ? null : id;
    if (next === (project?.id ?? null)) return;
    onSwitchFolder(() => useApp.getState().newConversation(next));
  };

  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <MenuTooltip menuOpen={open} content={folderTip(tip ?? label, extra)}>
        <DropdownMenuTrigger aria-label={label} className={folderClass}>
          <FolderFace project={project} name={name} extra={extra.length} />
          <TriggerChevron />
        </DropdownMenuTrigger>
      </MenuTooltip>
      <DropdownMenuContent
        align="start"
        className="w-[340px]"
        onCloseAutoFocus={(e) => {
          if (!picked.current) return;
          picked.current = false;
          e.preventDefault();
          focusInput();
        }}
      >
        <DropdownMenuRadioGroup value={project?.id ?? NO_FOLDER} onValueChange={pick}>
          {projects.length > 0 && <DropdownMenuLabel>{t('composer.env.folder.recent')}</DropdownMenuLabel>}
          {recentProjects(projects, homeProject(projects, project)?.id).map((p) => {
            const place = projectPlace(p).text;
            return (
              <DropdownMenuRadioItem key={p.id} value={p.id} title={place}>
                <span className="flex items-baseline gap-2">
                  <span className="max-w-[60%] shrink-0 truncate">{p.name}</span>
                  <span className="min-w-0 truncate text-xs text-tertiary group-data-[highlighted]/item:text-on-accent/90">{place}</span>
                </span>
              </DropdownMenuRadioItem>
            );
          })}
          <DropdownMenuRadioItem value={NO_FOLDER}>{t('composer.env.folder.none')}</DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          inset
          onSelect={() => {
            picked.current = true;
            onSwitchFolder(openProjectFolder);
          }}
        >
          {t('composer.env.folder.open')}
        </DropdownMenuItem>
        <DropdownMenuItem inset onSelect={() => onSwitchFolder(() => useApp.getState().setConnectRemoteOpen(true))}>
          {t('remote.connect.menu')}
        </DropdownMenuItem>
        {project && !remotePlace(project) && (
          <>
            <DropdownMenuSeparator />
            <ExtraFoldersGroup projectId={project.id} conversationId={undefined} dirs={extra} />
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** 已有会话：主文件夹定下来了，菜单里看文件、增减额外的文件夹 */
function ConversationFolderMenu({ project, conversationId }: { project: ProjectRecord; conversationId: string }): ReactElement {
  const t = useT();
  const [open, setOpen] = useState(false);
  const { name, label: folderLabel, tip } = useFolderLabels(project);
  const extra = useExtraDirs(project.id, conversationId);
  const label = extra.length ? t('folders.labelMore', { label: folderLabel, count: extra.length }) : folderLabel;
  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <MenuTooltip menuOpen={open} content={folderTip(tip ?? label, extra)}>
        <DropdownMenuTrigger aria-label={label} className={folderClass}>
          <FolderFace project={project} name={name} extra={extra.length} />
          <TriggerChevron />
        </DropdownMenuTrigger>
      </MenuTooltip>
      <DropdownMenuContent align="start" className="w-[340px]">
        <DropdownMenuItem inset onSelect={() => useApp.getState().openPanel('files')}>
          {t('folders.showFiles')}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <ExtraFoldersGroup projectId={project.id} conversationId={conversationId} dirs={extra} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** 已有的远程会话：可以看文件，还不能加文件夹 */
function RemoteFolderMenu({ project }: { project: ProjectRecord }): ReactElement {
  const t = useT();
  const [open, setOpen] = useState(false);
  const { name, label, tip } = useFolderLabels(project);
  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <MenuTooltip menuOpen={open} content={tip ?? label}>
        <DropdownMenuTrigger aria-label={label} className={folderClass}>
          <FolderFace project={project} name={name} />
          <TriggerChevron />
        </DropdownMenuTrigger>
      </MenuTooltip>
      <DropdownMenuContent align="start">
        <DropdownMenuItem onSelect={() => useApp.getState().openPanel('files')}>{t('folders.showFiles')}</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** 已有会话但没有文件夹：去选一个 */
function ChooseFolderButton(): ReactElement {
  const t = useT();
  return (
    <Tooltip content={t('composer.openFolderHint')}>
      <button type="button" aria-label={t('composer.env.folder.choose')} onClick={() => void openProjectFolder()} className={folderClass}>
        <FolderFace project={undefined} name={undefined} />
      </button>
    </Tooltip>
  );
}

function WorktreeToggle({ projectId }: { projectId: string }): ReactElement {
  const t = useT();
  const on = useWorktreeDraft((s) => !!s.enabled[projectId]);
  return (
    <Tooltip content={t('worktree.toggle.hint')}>
      <label className={cn(triggerClass, 'shrink-0 @max-[40rem]:hidden')}>
        <Switch size="sm" checked={on} onCheckedChange={(v) => useWorktreeDraft.getState().setEnabled(projectId, v)} />
        <span className="whitespace-nowrap">{t('worktree.toggle')}</span>
      </label>
    </Tooltip>
  );
}

/** 只有 Git 仓库才有的两项：当前分支，以及新会话的「独立副本」开关 */
function GitItems({ project, drafting }: { project: ProjectRecord; drafting: boolean }): ReactElement | null {
  const t = useT();
  const branch = useGitBranch(project.id);
  if (!branch) return null;
  const label = t('composer.env.branch', { name: branch });
  return (
    <>
      <Tooltip content={label}>
        <button
          type="button"
          aria-label={label}
          onClick={() => useApp.getState().openPanel('git')}
          className={cn(triggerClass, 'max-w-[160px] @max-[40rem]:hidden')}
        >
          <GitBranch className="size-3.5 shrink-0" strokeWidth={1.75} />
          <span className="truncate">{branch}</span>
        </button>
      </Tooltip>
      {/* 草稿已经在副本里时不再给开关：再开一个副本的意思容易误会成「副本的副本」 */}
      {/* 远程项目还不能开副本 */}
      {drafting && !project.parentId && !remotePlace(project) && <WorktreeToggle projectId={project.id} />}
    </>
  );
}

/**
 * 输入框下面的一行：左边「在哪里做、怎么做」，右边「用什么模型、上下文用了多少」。
 *
 * 始终一行。按 Composer 上的 @container 宽度分级收起：
 * 40rem 隐藏分支和「独立副本」开关 → 32rem 运行位置只剩图标 → 30rem 文件夹名收短、上下文只剩圆环 → 28rem 权限模式只剩圆点、模型名收短、下拉箭头隐藏。
 * 级与级之间放不下时，由文件夹、分支和模型名继续截断（它们可收缩，其余 shrink-0）。
 */
export function EnvironmentRow({
  project,
  conversationId,
  mode,
  onModeChange,
  model,
  onModelChange,
  thinking,
  onThinkingChange,
  contextMeter,
  menu,
  onMenuChange,
  returnFocus,
  onSwitchFolder,
  focusInput,
}: {
  project: ProjectRecord | undefined;
  conversationId: string | undefined;
  mode: PermissionMode;
  onModeChange(m: PermissionMode): void;
  model: ModelChoice;
  onModelChange(v: Required<ModelChoice>): void;
  thinking: ThinkingLevel;
  onThinkingChange(level: ThinkingLevel): void;
  contextMeter: ReactNode;
  /** 当前打开的菜单，由 Composer 持有，快捷键才能打开它们 */
  menu: ComposerMenu | null;
  onMenuChange(menu: 'mode' | 'model', open: boolean): void;
  returnFocus: RefObject<HTMLElement | null>;
  /** 换文件夹等于换一份草稿，由 Composer 负责把已经写的内容带过去 */
  onSwitchFolder(run: () => void | Promise<unknown>): void;
  focusInput(): void;
}): ReactElement {
  const t = useT();
  const remote = remotePlace(project);
  return (
    <div role="group" aria-label={t('composer.env.label')} className="mt-1 flex items-center">
      {remote ? <RemoteLocation place={remote} /> : <LocationMenu project={project} />}
      {conversationId ? (
        !project ? (
          <ChooseFolderButton />
        ) : remote ? (
          <RemoteFolderMenu project={project} />
        ) : (
          <ConversationFolderMenu project={project} conversationId={conversationId} />
        )
      ) : (
        <FolderMenu project={project} onSwitchFolder={onSwitchFolder} focusInput={focusInput} />
      )}
      {project && <GitItems project={project} drafting={!conversationId} />}
      <ModePicker
        value={mode}
        onChange={onModeChange}
        open={menu === 'mode'}
        onOpenChange={(open) => onMenuChange('mode', open)}
        returnFocus={returnFocus}
      />
      {/* 左右不分成两个容器：放不下时才能只压缩可截断的几项，而不是按容器比例挤到图标 */}
      <div className="flex-1" />
      <ModelPicker
        value={model}
        onChange={onModelChange}
        thinking={thinking}
        onThinkingChange={onThinkingChange}
        open={menu === 'model' || menu === 'effort'}
        onOpenChange={(open) => onMenuChange('model', open)}
        focusEffort={menu === 'effort'}
        returnFocus={returnFocus}
      />
      {contextMeter}
    </div>
  );
}

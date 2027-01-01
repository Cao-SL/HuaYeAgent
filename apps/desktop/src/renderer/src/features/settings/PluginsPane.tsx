import { ChevronRight, FolderInput, FolderOpen, Puzzle, Trash2, TriangleAlert } from 'lucide-react';
import { useEffect, useRef, useState, type ReactElement, type ReactNode } from 'react';
import { Badge, Button, cn, EmptyState, Spinner, Switch, toast } from '@huaye/ui';
import type { McpStatus, PluginContents, PluginInfo, PluginMcpServer, PluginPreview, PluginProblem } from '../../../../shared/api';
import { useT } from '../../i18n';
import { api, onEvent } from '../../lib/api';
import { usePlugins } from '../../stores/plugins';
import { MCP_STATE } from './mcp-state';
import { errorMessage, InlineStatus, SettingsPage } from './parts';
import { commandLine, contentsSummary, joinList, PROBLEM_TEXT, revealHidden, unsupportedText } from './plugin-text';

type StatusMap = Readonly<Record<string, McpStatus>>;

function useMcpStatus(): StatusMap {
  const [status, setStatus] = useState<StatusMap>({});
  useEffect(() => {
    let heard = false;
    const apply = (list: McpStatus[]): void => setStatus(Object.fromEntries(list.map((s) => [s.id, s])));
    const off = onEvent('mcp:status', (list) => {
      heard = true;
      apply(list);
    });
    // 事件里的更新：先到了就不用这次读到的。读不到时按「连接中」显示，不另外报错
    void api.mcp
      .status()
      .then((list) => !heard && apply(list))
      .catch(() => undefined);
    return off;
  }, []);
  return status;
}

/**
 * 插件：一个文件夹里的技能、斜杠命令和 MCP 服务，一次装上。
 * MCP 服务一启用就会在本机运行命令，所以选完文件夹先就地列出里面有什么，用户看过再点安装。
 */
export function PluginsPane(): ReactElement {
  const t = useT();
  const plugins = usePlugins((s) => s.plugins);
  const loadFailed = usePlugins((s) => s.loadFailed);
  const load = usePlugins((s) => s.load);
  const status = useMcpStatus();
  const [expanded, setExpanded] = useState<string | null>(null);
  const [choosing, setChoosing] = useState(false);
  const [preview, setPreview] = useState<PluginPreview | null>(null);
  const [rejected, setRejected] = useState<ReactNode>(null);
  const installButton = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    void load();
  }, [load]);

  // 等这次渲染完：空状态和页头里各有一个安装按钮，同一时刻只有一个在
  const focusInstall = (): void => void requestAnimationFrame(() => installButton.current?.focus());

  const choose = async (): Promise<void> => {
    setChoosing(true);
    let shown = false;
    try {
      const picked = await api.plugins.choose();
      // 取消了选择：正在看的那个插件还留着
      if (!picked) return;
      shown = !('problem' in picked);
      const problem = 'problem' in picked;
      setPreview(problem ? null : picked);
      setRejected(problem ? <PluginProblemText problem={picked.problem} detail={picked.detail} /> : null);
    } catch (e) {
      setPreview(null);
      setRejected(`${t('plugins.chooseFailed')} ${errorMessage(e)}`);
    } finally {
      setChoosing(false);
      // 等待时按钮是禁用的，焦点已经丢了；有预览时焦点归预览卡
      if (!shown) focusInstall();
    }
  };

  const openDir = (): void => {
    void api.plugins.openDir().catch((e: unknown) => toast.error(t('plugins.openDirFailed'), { description: errorMessage(e) }));
  };

  const closePreview = (): void => {
    setPreview(null);
    focusInstall();
  };

  const installFromFolder = (
    <Button ref={installButton} icon={<FolderInput />} loading={choosing} onClick={() => void choose()}>
      {t('plugins.install.fromFolder')}
    </Button>
  );
  const openFolder = (
    <Button variant="ghost" icon={<FolderOpen />} onClick={openDir}>
      {t('plugins.openDir')}
    </Button>
  );
  // 空状态里已经有这两个按钮，页头不重复放。正在看预览时不显示空状态
  const empty = plugins?.length === 0 && !preview;

  return (
    <SettingsPage
      title={t('settings.tab.plugins')}
      description={empty ? undefined : t('plugins.description')}
      actions={
        empty ? undefined : (
          <>
            {openFolder}
            {installFromFolder}
          </>
        )
      }
    >
      {rejected && <InlineStatus tone="danger">{rejected}</InlineStatus>}
      {preview && (
        <PluginPreviewCard
          // 换了一个文件夹就是另一张卡：上一次的安装错误不能留下来
          key={preview.source}
          preview={preview}
          onCancel={closePreview}
          onInstalled={(info) => {
            closePreview();
            setExpanded(info.name);
            toast.success(t('plugins.installed', { name: info.name }));
            void load();
          }}
        />
      )}
      {loadFailed && (
        <div className="flex items-center gap-2">
          <InlineStatus tone="danger">{t('plugins.loadFailed')}</InlineStatus>
          <Button size="sm" onClick={() => void load()}>
            {t('common.retry')}
          </Button>
        </div>
      )}
      {plugins === null && !loadFailed && (
        <div className="flex justify-center py-8">
          <Spinner />
        </div>
      )}
      {empty && (
        <EmptyState
          icon={<Puzzle />}
          title={t('plugins.empty')}
          description={t('plugins.empty.desc')}
          action={
            <>
              {installFromFolder}
              {openFolder}
            </>
          }
        />
      )}
      {!!plugins?.length && (
        <ul className="flex flex-col gap-3">
          {plugins.map((p) => (
            <li key={p.name}>
              <PluginCard plugin={p} status={status} expanded={expanded === p.name} onToggle={() => setExpanded(expanded === p.name ? null : p.name)} />
            </li>
          ))}
        </ul>
      )}
    </SettingsPage>
  );
}

export function PluginProblemText({ problem, detail }: { problem: PluginProblem; detail?: string }): ReactElement {
  const t = useT();
  return (
    <>
      {t(PROBLEM_TEXT[problem])}
      {detail && <span className="selectable mt-0.5 block font-mono break-all">{revealHidden(detail)}</span>}
    </>
  );
}

export function PluginPreviewCard({
  preview,
  onCancel,
  onInstalled,
}: {
  preview: PluginPreview;
  onCancel(): void;
  onInstalled(info: PluginInfo): void;
}): ReactElement {
  const t = useT();
  const [installing, setInstalling] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const card = useRef<HTMLElement>(null);
  const { replaces } = preview;

  // 系统对话框关掉后卡片才出现：把焦点带过来，读屏会读到它，列表滚到下面时也看得见
  useEffect(() => card.current?.focus(), []);

  const install = async (): Promise<void> => {
    setInstalling(true);
    setError(null);
    try {
      onInstalled(await api.plugins.install(preview.source));
    } catch (e) {
      setError(errorMessage(e));
      setInstalling(false);
    }
  };

  return (
    <section
      ref={card}
      tabIndex={-1}
      aria-label={t('plugins.preview.label', { name: preview.name })}
      className="animate-rise-in flex flex-col gap-4 rounded-lg border border-border-strong bg-surface p-4 shadow-control outline-none"
    >
      <div className="flex flex-col gap-1">
        <span className="text-xs font-medium text-secondary">{t('plugins.preview.title')}</span>
        <div className="flex min-w-0 items-baseline gap-2">
          <h3 className="min-w-0 truncate text-md font-semibold text-primary" title={preview.name}>
            {preview.name}
          </h3>
          <Version value={preview.version} />
        </div>
        {preview.description && <p className="text-sm break-words text-secondary">{preview.description}</p>}
        <p className="text-xs break-words text-tertiary">
          {[preview.author && t('plugins.author', { name: preview.author }), contentsSummary(t, preview)].filter(Boolean).join(' · ')}
        </p>
        <p className="selectable text-xs break-all text-tertiary">{t('plugins.preview.source', { path: preview.source })}</p>
      </div>
      {replaces && (
        <InlineStatus tone="neutral">
          {replaces.version ? t('plugins.preview.replacesVersion', { version: replaces.version }) : t('plugins.preview.replaces')}
        </InlineStatus>
      )}
      <PluginParts contents={preview} warn />
      {/* 内容一长按钮就掉到屏幕外面：让它贴在滚动区域的底边，随时看得到「安装」和「取消」 */}
      <div className="sticky bottom-0 -mx-4 -mb-4 flex flex-col gap-3 rounded-b-lg border-t border-border bg-surface px-4 py-3">
        {error && <InlineStatus tone="danger">{error}</InlineStatus>}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" disabled={installing} onClick={onCancel}>
            {t('common.cancel')}
          </Button>
          <Button variant="primary" loading={installing} onClick={() => void install()}>
            {t('plugins.preview.install')}
          </Button>
        </div>
      </div>
    </section>
  );
}

export function PluginCard({
  plugin,
  status,
  expanded,
  onToggle,
}: {
  plugin: PluginInfo;
  status: StatusMap;
  expanded: boolean;
  onToggle(): void;
}): ReactElement {
  const t = useT();
  const { setEnabled, uninstall } = usePlugins.getState();
  const failed = plugin.enabled && plugin.mcpServers.some((s) => status[s.id]?.state === 'error');
  const wrap = expanded ? 'break-words' : 'truncate';

  return (
    <div
      className={cn(
        'overflow-hidden rounded-lg border bg-surface transition-[border-color,box-shadow] duration-normal ease-standard',
        expanded ? 'border-border-strong shadow-control' : 'border-border',
      )}
    >
      <div className="flex items-center gap-3 px-3.5 py-1">
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={expanded}
          className="-mx-1 flex min-w-0 flex-1 items-start gap-2.5 rounded-md px-1 py-2 text-left focus-visible:outline-2 focus-visible:outline-accent"
        >
          <ChevronRight
            className={cn('mt-0.5 size-4 shrink-0 text-tertiary transition-transform duration-normal ease-standard', expanded && 'rotate-90')}
            strokeWidth={1.75}
          />
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="flex min-w-0 items-center gap-2">
              <span className="truncate text-sm font-medium text-primary" title={plugin.name}>
                {plugin.name}
              </span>
              <Version value={plugin.version} />
              {/* 收起时也要看得到出错，不然装好的服务连不上没人知道 */}
              {failed && (
                <Badge tone="danger" dot>
                  {t('plugins.serverError')}
                </Badge>
              )}
            </span>
            {plugin.description && (
              <span className={cn('text-xs text-secondary', wrap)} title={expanded ? undefined : plugin.description}>
                {plugin.description}
              </span>
            )}
            <span className={cn('text-xs text-tertiary', wrap)}>
              {[contentsSummary(t, plugin), plugin.author && t('plugins.author', { name: plugin.author })].filter(Boolean).join(' · ')}
            </span>
          </span>
        </button>
        <Switch
          aria-label={t('common.enableName', { name: plugin.name })}
          checked={plugin.enabled}
          onCheckedChange={(enabled) => void setEnabled(plugin.name, enabled)}
        />
      </div>
      {expanded && (
        <div className="flex animate-rise-in flex-col gap-4 border-t border-border px-4 py-3.5">
          <PluginParts contents={plugin} status={plugin.enabled ? status : undefined} />
          <div>
            <Button
              size="sm"
              variant="ghost"
              icon={<Trash2 />}
              className="-ml-2 text-danger hover:text-danger"
              aria-label={t('plugins.uninstallName', { name: plugin.name })}
              onClick={() => void uninstall(plugin.name)}
            >
              {t('plugins.uninstall')}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

function Version({ value }: { value?: string }): ReactElement | null {
  return value ? <span className="max-w-32 shrink-0 truncate text-xs text-tertiary tabular-nums">{value}</span> : null;
}

/** 里面有什么。会运行命令的排在最前面，不让一长串技能把它挤到看不见的地方 */
export function PluginParts({
  contents,
  status,
  warn,
}: {
  contents: PluginContents;
  /** 启用中的插件才有：各个 MCP 服务的连接状态 */
  status?: StatusMap;
  /** 安装之前：说明装上会发生什么 */
  warn?: boolean;
}): ReactElement {
  const t = useT();
  const { name, skills, commands, mcpServers, unsupported } = contents;
  const runs = mcpServers.some((s) => s.transport === 'stdio');
  return (
    <>
      {mcpServers.length > 0 && (
        <Section title={t('plugins.section.servers')}>
          {warn && (
            <p className="flex items-start gap-2 rounded-md bg-warning-soft px-2.5 py-2 text-sm font-medium text-primary">
              <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0 text-warning" strokeWidth={1.75} />
              {t(runs ? 'plugins.preview.runs' : 'plugins.preview.connects')}
            </p>
          )}
          <ul className="flex flex-col gap-3">
            {mcpServers.map((s) => (
              <ServerItem key={s.id} server={s} status={status && (status[s.id]?.state ?? 'connecting')} error={status?.[s.id]?.error} />
            ))}
          </ul>
        </Section>
      )}
      {skills.length > 0 && (
        <Section title={t('plugins.section.skills')}>
          <PartList items={skills.map((s) => ({ name: s.name, description: s.description }))} />
        </Section>
      )}
      {commands.length > 0 && (
        <Section title={t('plugins.section.commands')}>
          <PartList items={commands.map((c) => ({ name: `/${name}:${c.name}`, hint: c.argumentHint, description: c.description }))} />
        </Section>
      )}
      {unsupported.length > 0 && <p className="text-xs break-words text-secondary">{unsupportedText(t, unsupported)}</p>}
    </>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }): ReactElement {
  return (
    <div className="flex flex-col gap-2">
      <h4 className="text-xs font-medium text-secondary">{title}</h4>
      {children}
    </div>
  );
}

function PartList({ items }: { items: Array<{ name: string; hint?: string; description: string }> }): ReactElement {
  return (
    // 有的插件带几十个技能：在自己的区域里滚动，安装按钮不会被推得很远
    <ul className="flex max-h-48 flex-col gap-2 overflow-y-auto">
      {items.map((i) => (
        <li key={i.name} className="flex flex-col gap-0.5 text-xs">
          <span className="font-mono break-all text-primary">
            {i.name}
            {i.hint && <span className="text-tertiary"> {i.hint}</span>}
          </span>
          {i.description && (
            <span className="line-clamp-2 break-words text-secondary" title={i.description}>
              {i.description}
            </span>
          )}
        </li>
      ))}
    </ul>
  );
}

function ServerItem({ server, status, error }: { server: PluginMcpServer; status?: McpStatus['state']; error?: string }): ReactElement {
  const t = useT();
  return (
    <li className="flex flex-col gap-1.5">
      <div className="flex min-w-0 items-center gap-2">
        <span className="truncate font-mono text-xs font-medium text-primary" title={server.name}>
          {server.name}
        </span>
        <Badge>{server.transport === 'stdio' ? t('mcp.stdio') : 'HTTP'}</Badge>
        {status && (
          <Badge tone={MCP_STATE[status].tone} dot>
            {t(MCP_STATE[status].label)}
          </Badge>
        )}
      </div>
      {/* 完整显示、不截断：要看清楚的正是这一行 */}
      <code className="selectable max-h-40 overflow-y-auto rounded-md bg-subtle px-2.5 py-2 font-mono text-xs break-all whitespace-pre-wrap text-primary">
        {server.transport === 'stdio' ? commandLine(server.command ?? '', server.args) : revealHidden(server.url ?? '')}
      </code>
      {!!server.envKeys?.length && (
        <p className="text-xs break-all text-secondary">{t('plugins.env', { names: joinList(t, server.envKeys.map(revealHidden)) })}</p>
      )}
      {status === 'error' && error && <InlineStatus tone="danger">{error}</InlineStatus>}
    </li>
  );
}

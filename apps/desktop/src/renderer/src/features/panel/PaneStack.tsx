import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactElement, type ReactNode } from 'react';
import { ArrowDown, ArrowUp, ChevronsDownUp, ChevronsUpDown, X } from 'lucide-react';
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
  IconButton,
  SegmentedControl,
  cn,
} from '@huaye/ui';
import { isMac, isWin, modKey } from '../../lib/api';
import { PANE_ORDER, useApp, useCurrentProject, type PaneId } from '../../stores/app';
import { isRemoteProject } from '../../lib/project-place';
import { ResizeHandle } from '../../components/ResizeHandle';
import { ChangesTab } from './ChangesTab';
import { DeckTab } from './DeckTab';
import { FilesTab } from './FilesTab';
import { GitTab } from './GitTab';
import { NoProject } from './shared';
import { RemoteUnsupported } from './RemoteUnsupported';
import { TerminalView } from './TerminalView';
import { resizablePairs, resizeWeights } from './pane-layout';
import { PANES } from './registry';
import { usePaneDrag } from './use-pane-drag';
import { useT } from '../../i18n';

/** 面板再矮就连一行内容都看不全 */
const MIN_PANE_HEIGHT = 120;

function ChangesHeader(): ReactElement | null {
  const view = useApp((s) => s.panel.changesView);
  const hasProject = !!useCurrentProject();
  const t = useT();
  if (!hasProject) return null;
  return (
    <SegmentedControl
      size="sm"
      aria-label={t('pane.changes.scope')}
      value={view}
      onValueChange={(v) => useApp.getState().openPanel(v === 'git' ? 'git' : 'changes', { changesView: v })}
      options={[
        { value: 'session', label: t('pane.changes.session') },
        { value: 'git', label: t('panel.git') },
      ]}
    />
  );
}

/** remote：项目在 SSH 主机或 WSL 里。文件、终端、Git 在这里就换成说明，里面的组件不挂载，也就不会去调主进程 */
function PaneBody({ id, visible, projectId, remote }: { id: PaneId; visible: boolean; projectId?: string; remote: boolean }): ReactNode {
  const view = useApp((s) => s.panel.changesView);
  const def = PANES[id];
  const t = useT();
  if (def.needsProject && !projectId) return <NoProject description={t(def.needsProject)} />;
  switch (id) {
    case 'changes':
      if (view === 'git' && remote) return <RemoteUnsupported feature="git" />;
      return view === 'git' && projectId ? (
        <GitTab key={projectId} projectId={projectId} active={visible} />
      ) : (
        <ChangesTab active={visible} />
      );
    case 'files':
      if (remote) return <RemoteUnsupported feature="files" />;
      return projectId ? <FilesTab key={projectId} projectId={projectId} /> : null;
    case 'deck':
      return <DeckTab active={visible} />;
    case 'terminal':
      if (remote) return <RemoteUnsupported feature="terminal" />;
      return projectId ? <TerminalView projectId={projectId} /> : null;
    default: {
      const Body = def.Body;
      return Body ? <Body visible={visible} projectId={projectId} /> : null;
    }
  }
}

/** 标题条里的按钮区：在这里按下、双击都不算在操作标题条 */
const CONTROLS_ATTR = 'data-pane-controls';
const onControls = (target: EventTarget): boolean => target instanceof Element && !!target.closest(`[${CONTROLS_ATTR}]`);

/** 标题条：拖动排序、双击或按钮最小化、右键菜单；聚焦时 Alt+↑ / Alt+↓ 移动 */
function PaneHeader({
  id,
  index,
  count,
  minimized,
  focused,
  dragging,
  onDragStart,
}: {
  id: PaneId;
  index: number;
  count: number;
  minimized: boolean;
  focused: boolean;
  dragging: boolean;
  onDragStart(id: PaneId, e: PointerEvent<HTMLElement>): void;
}): ReactElement {
  const t = useT();
  const def = PANES[id];
  const name = t(def.label);
  const movable = count > 1;
  const move = (delta: number): void => {
    const to = index + delta;
    if (to >= 0 && to < count) useApp.getState().movePane(id, to);
  };
  const toggle = (): void => useApp.getState().toggleMinimizePane(id);
  const MinimizeIcon = minimized ? ChevronsUpDown : ChevronsDownUp;

  const onKeyDown = (e: KeyboardEvent<HTMLElement>): void => {
    if (e.target !== e.currentTarget || !e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
    e.preventDefault();
    move(e.key === 'ArrowUp' ? -1 : 1);
  };

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <header
          role="group"
          tabIndex={0}
          aria-label={name}
          aria-keyshortcuts={movable ? 'Alt+ArrowUp Alt+ArrowDown' : undefined}
          onKeyDown={onKeyDown}
          onPointerDown={(e) => {
            if (movable && !onControls(e.target)) onDragStart(id, e);
          }}
          onDoubleClick={(e) => {
            if (!onControls(e.target)) toggle();
          }}
          className={cn(
            'no-drag flex h-9 shrink-0 items-center gap-2 pr-1 pl-3 text-sm select-none',
            'transition-opacity duration-fast ease-standard motion-reduce:transition-none',
            'focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent',
            !minimized && 'border-b border-border',
            movable && 'touch-none',
            movable && !dragging && 'cursor-grab',
            dragging && 'cursor-grabbing opacity-60',
          )}
        >
          <span
            className={cn(
              'flex min-w-0 items-center gap-1.5 [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:[stroke-width:1.75]',
              focused ? 'text-primary' : 'text-secondary',
            )}
          >
            {def.icon}
            <span className="truncate font-medium">{name}</span>
          </span>
          <div {...{ [CONTROLS_ATTR]: '' }} className="ml-auto flex shrink-0 cursor-default items-center justify-end gap-1">
            {!minimized && id === 'changes' && <ChangesHeader />}
            {!minimized && def.Header && <def.Header />}
            <IconButton
              label={t(minimized ? 'paneAction.restoreName' : 'paneAction.minimizeName', { name })}
              tooltipSide="bottom"
              size="sm"
              icon={<MinimizeIcon />}
              onClick={toggle}
            />
            <IconButton
              label={t('pane.close', { name })}
              shortcut={focused ? `${modKey}+\\` : undefined}
              tooltipSide="bottom"
              size="sm"
              icon={<X />}
              onClick={() => useApp.getState().closePanel(id)}
            />
          </div>
        </header>
      </ContextMenuTrigger>
      <ContextMenuContent numberKeys>
        {movable && (
          <>
            <ContextMenuItem icon={<ArrowUp />} shortcut="Alt+Up" disabled={index === 0} onSelect={() => move(-1)}>
              {t('paneAction.moveUp')}
            </ContextMenuItem>
            <ContextMenuItem icon={<ArrowDown />} shortcut="Alt+Down" disabled={index === count - 1} onSelect={() => move(1)}>
              {t('paneAction.moveDown')}
            </ContextMenuItem>
            <ContextMenuSeparator />
          </>
        )}
        <ContextMenuItem icon={<MinimizeIcon />} onSelect={toggle}>
          {t(minimized ? 'paneAction.restore' : 'paneAction.minimize')}
        </ContextMenuItem>
        <ContextMenuItem icon={<X />} onSelect={() => useApp.getState().closePanel(id)}>
          {t('common.close')}
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}

/**
 * 右侧的面板列：可以同时打开多个，从上到下排列，拖动标题条调整顺序，拖动分隔线调整高度。
 * 打开过的面板关掉后只是隐藏：终端会话、文件树展开状态、滚动位置在再次打开时都还在。
 */
export function PaneStack(): ReactElement {
  const panes = useApp((s) => s.panel.panes);
  const minimized = useApp((s) => s.panel.minimized);
  const weights = useApp((s) => s.panel.weights);
  const focused = useApp((s) => s.panel.focused);
  const filePath = useApp((s) => s.panel.filePath);
  const project = useCurrentProject();
  const projectId = project?.id;
  const remote = isRemoteProject(project);
  const t = useT();
  const column = useRef<HTMLDivElement>(null);
  const refs = useRef<Partial<Record<PaneId, HTMLElement | null>>>({});
  const { drag, startDrag } = usePaneDrag(column, refs);

  const [visited, setVisited] = useState<ReadonlySet<PaneId>>(() => new Set(panes));
  if (panes.some((p) => !visited.has(p))) setVisited(new Set([...visited, ...panes]));

  // 切换到别的项目时，旧项目里打开的文件已无意义；但若同一时刻有人指定了新文件（对话里点击），保留它
  const prev = useRef({ projectId, filePath });
  useEffect(() => {
    const before = prev.current;
    prev.current = { projectId, filePath };
    if (before.projectId && before.projectId !== projectId && filePath && filePath === before.filePath) {
      useApp.setState((s) => ({ panel: { ...s.panel, filePath: undefined } }));
    }
  }, [projectId, filePath]);

  const allMinimized = panes.every((id) => minimized.includes(id));

  const resize = (above: PaneId, below: PaneId, dy: number): void => {
    const heights: Partial<Record<PaneId, number>> = {};
    for (const id of panes) if (!minimized.includes(id)) heights[id] = refs.current[id]?.getBoundingClientRect().height ?? 0;
    const next = resizeWeights(heights, above, below, dy, MIN_PANE_HEIGHT);
    if (next) useApp.getState().setPaneWeights(next);
  };

  return (
    // 上下顺序用 CSS order 排，DOM 顺序始终是 PANE_ORDER：在 DOM 里挪动节点会让里面的滚动位置归零、
    // 内嵌网页重新加载，只靠 key 不变保不住这些。reading-flow 让 Tab 键和读屏仍按看到的顺序走
    <div ref={column} className="relative flex h-full min-h-0 flex-col [reading-flow:flex-visual]">
      {/* Windows / Linux 的系统窗口按钮叠在窗口右上角。面板列窄的时候在标题条里让不出 140px，
          所以整列顶上留一条和系统按钮等高的空条，同时也是拖动窗口的地方。
          macOS 的按钮在左边，不用留位，但标题条不能拖动窗口，仍要留一条窄的；8px 时面板标题行正好和左边 52px 高的主标题栏对齐 */}
      {/* Windows 的标题栏按钮底色透明，面板标题行可以稍微伸进按钮区；Linux 上是不透明的一块（应用底色），要整个让开（44px），否则会切掉标题行的上沿。
          这一条在 Linux 上也用应用底色，按钮那块才不会在面板的底色上显出色差 */}
      <div className={cn('drag shrink-0', isMac ? 'h-2' : isWin ? 'h-8' : 'h-11 bg-app')} />
      {PANE_ORDER.filter((id) => visited.has(id)).map((id) => {
        const index = panes.indexOf(id);
        const open = index >= 0;
        const min = open && minimized.includes(id);
        return (
          <section
            key={id}
            ref={(el) => {
              refs.current[id] = el;
            }}
            aria-label={t(PANES[id].label)}
            hidden={!open}
            onPointerDownCapture={() => useApp.getState().focusPane(id)}
            onFocusCapture={() => useApp.getState().focusPane(id)}
            style={{
              order: index * 2 + 1,
              // 乘 100：展开着的面板权重之和小于 1 时，flex 不会把剩余高度分完
              ...(min ? { flex: '0 0 auto' } : { flex: `${(weights[id] ?? 1) * 100} 1 0`, minHeight: MIN_PANE_HEIGHT }),
            }}
            className={cn('min-w-0 flex-col', open ? 'flex' : 'hidden', index > 0 && 'border-t', allMinimized && index === panes.length - 1 && 'border-b', 'border-border')}
          >
            <PaneHeader
              id={id}
              index={index}
              count={panes.length}
              minimized={min}
              focused={focused === id}
              dragging={drag?.id === id}
              onDragStart={startDrag}
            />
            <div className={cn('min-h-0 flex-1 flex-col', min ? 'hidden' : 'flex')}>
              <PaneBody id={id} visible={open && !min} projectId={projectId} remote={remote} />
            </div>
          </section>
        );
      })}
      {resizablePairs(panes, minimized).map(({ above, below }) => (
        <div key={above} style={{ order: panes.indexOf(above) * 2 + 2 }} className="relative z-10 h-0 shrink-0">
          <ResizeHandle axis="y" onResize={(dy) => resize(above, below, dy)} />
        </div>
      ))}
      {drag && drag.line !== null && (
        <div
          aria-hidden
          style={{ top: drag.line }}
          className="pointer-events-none absolute inset-x-0 z-20 h-0.5 -translate-y-1/2 bg-accent transition-[top] duration-fast ease-standard motion-reduce:transition-none"
        />
      )}
    </div>
  );
}

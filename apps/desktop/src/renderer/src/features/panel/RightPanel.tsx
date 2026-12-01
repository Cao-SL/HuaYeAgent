import { useEffect, useRef, useState, type ReactElement, type ReactNode, type RefObject } from 'react';
import { FileDiff, Folder, GitBranch, Images, Presentation, SquareTerminal, X } from 'lucide-react';
import { IconButton, Tabs, TabsContent, TabsList, TabsTrigger, Tooltip, cn } from '@huaye/ui';
import { isWin } from '../../lib/api';
import { useApp, useCurrentProject, type PanelTab } from '../../stores/app';
import { ChangesTab } from './ChangesTab';
import { DeckTab } from './DeckTab';
import { FilesTab } from './FilesTab';
import { GitTab } from './GitTab';
import { MediaTab } from './MediaTab';
import { NoProject } from './shared';
import { TerminalView } from './TerminalView';
import { useT, type MessageKey } from '../../i18n';

interface TabDef {
  id: PanelTab;
  label: MessageKey;
  icon: ReactNode;
  /** 需要项目时给出的空状态说明；undefined 表示不依赖项目 */
  needsProject?: MessageKey;
}

const TABS: TabDef[] = [
  { id: 'files', label: 'panel.files', icon: <Folder />, needsProject: 'panel.files.needsProject' },
  { id: 'changes', label: 'panel.changes', icon: <FileDiff /> },
  { id: 'git', label: 'panel.git', icon: <GitBranch />, needsProject: 'panel.git.needsProject' },
  { id: 'deck', label: 'panel.deck', icon: <Presentation /> },
  { id: 'media', label: 'panel.media', icon: <Images /> },
  { id: 'terminal', label: 'panel.terminal', icon: <SquareTerminal />, needsProject: 'panel.terminal.needsProject' },
];

const isPanelTab = (v: string): v is PanelTab => TABS.some((t) => t.id === v);

/** Windows titleBarOverlay 原生窗口按钮占据窗口右上角的宽度（DESIGN 第 2 节：预留 140px） */
const WIN_CAPTION_WIDTH = 140;
/** 6 个“图标 + 文字”页签大约需要的宽度；不足时只显示图标（悬停出 Tooltip），避免挤压换行 */
const LABELS_MIN_WIDTH = 380;

/** 观察页签区实际可用宽度。量的是 flex-1 容器而不是页签本身，宽度不随内容变化，不会来回抖动 */
function useCompact(): [RefObject<HTMLDivElement | null>, boolean] {
  const ref = useRef<HTMLDivElement>(null);
  const [compact, setCompact] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = (): void => setCompact(el.clientWidth < LABELS_MIN_WIDTH);
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, compact];
}

export function RightPanel(): ReactElement {
  const tab = useApp((s) => s.panel.tab);
  const filePath = useApp((s) => s.panel.filePath);
  const project = useCurrentProject();
  const projectId = project?.id;
  const [wrapRef, compact] = useCompact();
  const t = useT();

  // 访问过的页签保持挂载（隐藏而不卸载）：终端会话、文件树展开状态、滚动位置在切换后都还在
  const [visited, setVisited] = useState<ReadonlySet<PanelTab>>(() => new Set([tab]));
  if (!visited.has(tab)) setVisited(new Set([...visited, tab]));

  // 切换到别的项目时，旧项目里打开的文件已无意义；但若同一时刻有人指定了新文件（对话里点击），保留它
  const prev = useRef({ projectId, filePath });
  useEffect(() => {
    const before = prev.current;
    prev.current = { projectId, filePath };
    if (before.projectId && before.projectId !== projectId && filePath && filePath === before.filePath) {
      useApp.setState((s) => ({ panel: { ...s.panel, filePath: undefined } }));
    }
  }, [projectId, filePath]);

  const renderTab = (def: TabDef): ReactNode => {
    if (def.needsProject && !projectId) return <NoProject description={t(def.needsProject)} />;
    const active = tab === def.id;
    switch (def.id) {
      case 'files':
        return projectId ? <FilesTab key={projectId} projectId={projectId} /> : null;
      case 'changes':
        return <ChangesTab active={active} />;
      case 'git':
        return projectId ? <GitTab key={projectId} projectId={projectId} active={active} /> : null;
      case 'deck':
        return <DeckTab active={active} />;
      case 'media':
        return <MediaTab active={active} />;
      case 'terminal':
        return projectId ? <TerminalView projectId={projectId} /> : null;
    }
  };

  return (
    <Tabs
      value={tab}
      onValueChange={(v) => {
        if (isPanelTab(v)) useApp.getState().openPanel(v);
      }}
      className="flex h-full min-h-0 flex-col"
    >
      <header
        className="drag flex h-10 shrink-0 items-stretch gap-1 border-b border-border pr-1.5 pl-3"
        style={isWin ? { paddingRight: WIN_CAPTION_WIDTH } : undefined}
      >
        <div ref={wrapRef} className="flex min-w-0 flex-1 items-stretch overflow-hidden">
          <TabsList variant="underline" aria-label={t('panel.tabs')} className={cn('h-full border-b-0', compact ? 'gap-0.5' : 'gap-4')}>
            {TABS.map((def) => {
              const label = t(def.label);
              const trigger = (
                <TabsTrigger
                  key={def.id}
                  value={def.id}
                  aria-label={label}
                  className={cn('[&_svg]:size-4', compact && 'px-1.5')}
                >
                  {def.icon}
                  {compact ? null : <span>{label}</span>}
                </TabsTrigger>
              );
              return compact ? (
                <Tooltip key={def.id} content={label} side="bottom">
                  {trigger}
                </Tooltip>
              ) : (
                trigger
              );
            })}
          </TabsList>
        </div>
        <div className="flex shrink-0 items-center">
          <IconButton
            label={t('panel.close')}
            shortcut="Ctrl+J"
            tooltipSide="bottom"
            size="sm"
            icon={<X />}
            onClick={() => useApp.getState().closePanel()}
          />
        </div>
      </header>

      {TABS.filter((def) => visited.has(def.id)).map((def) => (
        <TabsContent
          key={def.id}
          value={def.id}
          forceMount
          className="flex min-h-0 flex-1 flex-col focus-visible:outline-none data-[state=inactive]:hidden"
        >
          {renderTab(def)}
        </TabsContent>
      ))}
    </Tabs>
  );
}

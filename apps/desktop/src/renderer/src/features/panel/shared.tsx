import { useCallback, useEffect, useRef, type ReactElement, type ReactNode, type Ref, type RefObject } from 'react';
import {
  Braces,
  ChevronLeft,
  File,
  FileArchive,
  FileCode,
  FileCog,
  FileImage,
  FileMusic,
  FileSpreadsheet,
  FileText,
  FileType,
  FileVideoCamera,
  Folder,
  FolderOpen,
  type LucideProps,
} from 'lucide-react';
import { Button, EmptyState, IconButton, Tabs, TabsList, TabsTrigger, cn, toast } from '@huaye/ui';
import { api, isMac } from '../../lib/api';
import { useApp } from '../../stores/app';
import { getLanguage, t } from '../../i18n/core';
import { useT } from '../../i18n';

/** 面板内图标统一规格（DESIGN 3.5：行内 16 / 线宽 1.75） */
export const ICON: LucideProps = { size: 16, strokeWidth: 1.75 };

export function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** 失败统一走 Toast（DESIGN 4.5：可恢复的失败用 Toast），返回 undefined 便于调用方短路 */
export async function attempt<T>(fn: () => Promise<T>, fail?: string): Promise<T | undefined> {
  try {
    return await fn();
  } catch (e) {
    toast.error(fail ?? t('common.actionFailed'), { description: errMsg(e) });
    return undefined;
  }
}

export function baseName(p: string): string {
  const parts = p.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? p;
}

export function dirName(p: string): string {
  const i = Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\'));
  return i > 0 ? p.slice(0, i) : '';
}

export function joinPath(dir: string, name: string): string {
  return dir ? `${dir}/${name}` : name;
}

export function formatTime(ts: number): string {
  const diff = Date.now() - ts;
  if (diff < 60_000) return t('time.justNow');
  if (diff < 3_600_000) return t('time.minutesAgo', { count: Math.floor(diff / 60_000) });
  const d = new Date(ts);
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  const today = new Date();
  if (d.toDateString() === today.toDateString()) return hm;
  // 月日的写法因语言而异（6月1日 / Jun 1），交给 Intl 处理
  return `${d.toLocaleDateString(getLanguage(), { month: 'short', day: 'numeric' })} ${hm}`;
}

export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

const EXT_ICONS: Array<[RegExp, (p: LucideProps) => ReactElement]> = [
  [/\.(png|jpe?g|gif|webp|svg|bmp|ico|avif)$/i, (p) => <FileImage {...p} />],
  [/\.(mp4|mov|webm|mkv|avi)$/i, (p) => <FileVideoCamera {...p} />],
  [/\.(mp3|wav|flac|ogg|m4a)$/i, (p) => <FileMusic {...p} />],
  [/\.(zip|tar|gz|tgz|rar|7z)$/i, (p) => <FileArchive {...p} />],
  [/\.(json|jsonc|ya?ml|toml)$/i, (p) => <Braces {...p} />],
  [/\.(md|mdx|txt|rst|log|docx?|pdf)$/i, (p) => <FileText {...p} />],
  [/\.xlsx?$/i, (p) => <FileSpreadsheet {...p} />],
  [/\.(ttf|otf|woff2?)$/i, (p) => <FileType {...p} />],
  [/(^\.|\.(env|ini|conf|config|lock)$)/i, (p) => <FileCog {...p} />],
  [
    /\.(ts|tsx|js|jsx|mjs|cjs|py|rs|go|java|kt|swift|c|cc|cpp|h|hpp|cs|rb|php|sh|ps1|bat|css|scss|less|html|vue|svelte|sql|lua|dart)$/i,
    (p) => <FileCode {...p} />,
  ],
];

/** 按扩展名选文件图标；目录区分展开/折叠，扫一眼就能分辨类型 */
export function FileIcon({ name, dir, open, className }: { name: string; dir?: boolean; open?: boolean; className?: string }): ReactElement {
  const props: LucideProps = { ...ICON, className: cn('shrink-0', className) };
  if (dir) return open ? <FolderOpen {...props} /> : <Folder {...props} />;
  const hit = EXT_ICONS.find(([re]) => re.test(name));
  return hit ? hit[1](props) : <File {...props} />;
}

/** 面板内二级工具栏：与 Finder/Xcode 检查器一致的紧凑高度 + 发丝分隔线 */
export function Toolbar({
  children,
  className,
  ref,
}: {
  children: ReactNode;
  className?: string;
  ref?: Ref<HTMLDivElement>;
}): ReactElement {
  return (
    <div ref={ref} className={cn('flex h-9 shrink-0 items-center gap-1 border-b border-border px-2', className)}>
      {children}
    </div>
  );
}

/** 详情视图（编辑器 / Diff）的面包屑头：返回按钮 + 路径，窄面板里比左右分栏更清爽 */
export function DetailHeader({
  path,
  onBack,
  children,
}: {
  path: string;
  onBack: () => void;
  children?: ReactNode;
}): ReactElement {
  const ref = useRef<HTMLDivElement>(null);
  useBackShortcut(ref, onBack);
  const segs = path.split(/[\\/]/).filter(Boolean);
  const tr = useT();
  const last = segs.pop() ?? path;
  return (
    <Toolbar ref={ref}>
      {/* 用 chevron 而非箭头：与 macOS 导航栏“返回”形态一致 */}
      <IconButton label={tr('common.back')} shortcut="Alt+Left" size="sm" icon={<ChevronLeft />} onClick={onBack} />
      <div className="flex min-w-0 flex-1 items-center gap-1 text-sm" title={path}>
        {segs.length > 0 ? <span className="min-w-0 shrink truncate text-tertiary">{segs.join(' / ')} /</span> : null}
        <span className="max-w-full shrink-0 truncate font-medium text-primary">{last}</span>
      </div>
      {children}
    </Toolbar>
  );
}

/**
 * Alt+← 返回列表。页签切走时组件只是被隐藏（保持挂载），所以按下时要确认头部当前可见，
 * 否则在别的页签按快捷键会误关这里的编辑器。
 */
function useBackShortcut(ref: RefObject<HTMLElement | null>, onBack: () => void): void {
  const cb = useRef(onBack);
  cb.current = onBack;
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (!e.altKey || e.key !== 'ArrowLeft') return;
      // macOS 上 ⌥← 是按词移动光标（⌥⇧← 按词选择），在输入框和编辑器里不能抢
      if (isMac && e.target instanceof HTMLElement && (e.target.isContentEditable || e.target.matches('input, textarea'))) return;
      const el = ref.current;
      if (!el || el.offsetParent === null) return;
      e.preventDefault();
      cb.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [ref]);
}

/** 防抖回调：文件监听事件会成串到达，合并后再刷新，避免列表闪烁和 IPC 风暴 */
export function useDebouncedCallback<A extends unknown[]>(fn: (...args: A) => void, ms: number): (...args: A) => void {
  const fnRef = useRef(fn);
  fnRef.current = fn;
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  return useCallback(
    (...args: A) => {
      clearTimeout(timer.current);
      timer.current = setTimeout(() => fnRef.current(...args), ms);
    },
    [ms],
  );
}

/** 打开文件夹并挂到当前上下文：有会话则改会话所属项目，否则作为新对话草稿的项目 */
export async function openFolderForContext(): Promise<void> {
  const p = await attempt(() => api.projects.add(), t('panel.openFolderFailed'));
  if (!p) return;
  const s = useApp.getState();
  await s.refreshProjects();
  if (s.activeId) {
    const activeId = s.activeId;
    const c = await attempt(() => api.conversations.update(activeId, { projectId: p.id }), t('panel.linkProjectFailed'));
    if (c) useApp.getState().upsertConversation(c);
  } else {
    useApp.setState({ draftProjectId: p.id });
  }
}

export function NoProject({ description }: { description: string }): ReactElement {
  const tr = useT();
  return (
    <EmptyState
      className="flex-1"
      icon={<FolderOpen />}
      title={tr('panel.noProject')}
      description={description}
      action={
        <Button variant="primary" icon={<FolderOpen />} onClick={() => void openFolderForContext()}>
          {tr('common.openFolder')}
        </Button>
      }
    />
  );
}

export type Scope = 'conversation' | 'all';

/** “本会话 / 全部”分段控件（Mac Segmented Control 形态），演示与媒体页签共用 */
export function ScopeToggle({ value, onChange }: { value: Scope; onChange: (v: Scope) => void }): ReactElement {
  const tr = useT();
  return (
    <Tabs value={value} onValueChange={(v) => onChange(v === 'all' ? 'all' : 'conversation')}>
      <TabsList aria-label={tr('panel.scope')} className="h-7">
        <TabsTrigger value="conversation" className="px-2 text-xs">
          {tr('perm.scope.session')}
        </TabsTrigger>
        <TabsTrigger value="all" className="px-2 text-xs">
          {tr('panel.scope.all')}
        </TabsTrigger>
      </TabsList>
    </Tabs>
  );
}

/** 列表行共享样式：Mac 风格圆角高亮块，而不是整行色条 */
export const rowClass =
  'group/row flex h-7 w-full min-w-0 cursor-default items-center gap-1.5 rounded-sm pr-1 text-left text-sm text-primary ' +
  'transition-colors duration-fast hover:bg-subtle focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent ' +
  'data-[selected]:bg-accent-soft data-[selected]:text-primary';

/** 行尾悬停才出现的操作区；键盘聚焦时也显示，保证可达 */
export const rowActionsClass =
  'ml-auto flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity duration-fast group-hover/row:opacity-100 group-focus-within/row:opacity-100';

import { BarChart3, BookOpen, Cpu, Image as ImageIcon, Info, NotebookPen, Plug, Puzzle, Settings2, ShieldCheck, Webhook, X } from 'lucide-react';
import type { ReactElement, ReactNode } from 'react';
import { cn, Dialog, DialogContent, formatShortcut, IconButton } from '@huaye/ui';
import { useKeys } from '../../lib/keybindings';
import { useApp, type SettingsTab } from '../../stores/app';
import { AboutPane } from './AboutPane';
import { GeneralPane } from './GeneralPane';
import { HooksPane } from './HooksPane';
import { McpPane } from './McpPane';
import { MediaPane } from './MediaPane';
import { MemoryPane } from './MemoryPane';
import { ModelsPane } from './ModelsPane';
import { PermissionsPane } from './PermissionsPane';
import { PluginsPane } from './PluginsPane';
import { SkillsPane } from './SkillsPane';
import { UsagePane } from './UsagePane';
import { useT, type MessageKey } from '../../i18n';

const TABS: Array<{ id: SettingsTab; label: MessageKey; icon: ReactNode }> = [
  { id: 'general', label: 'settings.tab.general', icon: <Settings2 /> },
  { id: 'models', label: 'settings.tab.models', icon: <Cpu /> },
  { id: 'media', label: 'settings.tab.media', icon: <ImageIcon /> },
  { id: 'permissions', label: 'settings.tab.permissions', icon: <ShieldCheck /> },
  { id: 'hooks', label: 'settings.tab.hooks', icon: <Webhook /> },
  { id: 'memory', label: 'settings.tab.memory', icon: <NotebookPen /> },
  { id: 'skills', label: 'settings.tab.skills', icon: <BookOpen /> },
  { id: 'plugins', label: 'settings.tab.plugins', icon: <Puzzle /> },
  { id: 'mcp', label: 'settings.tab.mcp', icon: <Plug /> },
  { id: 'usage', label: 'settings.tab.usage', icon: <BarChart3 /> },
  { id: 'about', label: 'settings.tab.about', icon: <Info /> },
];

function Pane({ tab }: { tab: SettingsTab }): ReactElement {
  switch (tab) {
    case 'general':
      return <GeneralPane />;
    case 'models':
      return <ModelsPane />;
    case 'media':
      return <MediaPane />;
    case 'permissions':
      return <PermissionsPane />;
    case 'hooks':
      return <HooksPane />;
    case 'memory':
      return <MemoryPane />;
    case 'skills':
      return <SkillsPane />;
    case 'plugins':
      return <PluginsPane />;
    case 'mcp':
      return <McpPane />;
    case 'usage':
      return <UsagePane />;
    case 'about':
      return <AboutPane />;
  }
}

/**
 * macOS「系统设置」式偏好面板：左侧源列表切换分组，右侧为分组卡片。
 * 所有改动即时生效（无「应用 / 取消」按钮），与 Mac 的偏好设置习惯一致。
 */
export function SettingsDialog(): ReactElement {
  const open = useApp((s) => s.settingsOpen);
  const tab = useApp((s) => s.settingsTab);
  const keys = useKeys('settings');
  const t = useT();

  return (
    <Dialog open={open} onOpenChange={(o) => !o && useApp.getState().closeSettings()}>
      <DialogContent
        showClose={false}
        aria-label={t('common.settings')}
        className={cn(
          'h-[min(620px,calc(100vh-48px))] max-w-[880px] overflow-hidden p-0',
          // DialogContent 会把 children 包一层滚动容器；让它撑满，滚动交给各分组自己处理
          '[&>div]:flex [&>div]:min-h-0 [&>div]:flex-1',
        )}
      >
        <div className="flex min-h-0 w-full flex-1">
          <nav
            aria-label={t('settings.sections')}
            className="flex w-52 shrink-0 flex-col gap-0.5 border-r border-border bg-sidebar px-2.5 pt-4 pb-3 backdrop-blur-xl"
          >
            <div className="flex items-center justify-between px-2 pb-3">
              <span className="text-md font-semibold text-primary">{t('common.settings')}</span>
              <span className="text-xs text-tertiary">{keys && formatShortcut(keys)}</span>
            </div>
            {TABS.map((item) => {
              const active = item.id === tab;
              return (
                <button
                  key={item.id}
                  type="button"
                  aria-current={active ? 'page' : undefined}
                  onClick={() => useApp.getState().openSettings(item.id)}
                  className={cn(
                    'flex h-8 items-center gap-2.5 rounded-md px-2 text-left text-sm',
                    'transition-colors duration-fast ease-standard focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent',
                    // 与主侧栏一致的浅色高亮块：整块强调色在设置这种高频切换的列表里过于抢眼
                    active ? 'bg-muted font-medium text-primary' : 'text-secondary hover:bg-subtle hover:text-primary',
                  )}
                >
                  <span
                    className={cn(
                      'flex size-5 shrink-0 items-center justify-center [&_svg]:size-4 [&_svg]:[stroke-width:1.75]',
                      active ? 'text-accent' : 'text-tertiary',
                    )}
                  >
                    {item.icon}
                  </span>
                  <span className="truncate">{t(item.label)}</span>
                </button>
              );
            })}
          </nav>
          <div className="relative min-w-0 flex-1 bg-app">
            <IconButton
              label={t('common.close')}
              icon={<X />}
              size="sm"
              hideTooltip
              className="absolute top-4 right-4 z-10"
              onClick={() => useApp.getState().closeSettings()}
            />
            {/* key 让切换分组时重新挂载并播放淡入，各分组的草稿状态也随之重置 */}
            <div key={tab} className="h-full animate-fade-in">
              <Pane tab={tab} />
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

import { BookOpen, Cpu, Image as ImageIcon, Info, Plug, Settings2, ShieldCheck, X } from 'lucide-react';
import type { ReactElement, ReactNode } from 'react';
import { cn, Dialog, DialogContent, IconButton } from '@huaye/ui';
import { modKey } from '../../lib/api';
import { useApp, type SettingsTab } from '../../stores/app';
import { AboutPane } from './AboutPane';
import { GeneralPane } from './GeneralPane';
import { McpPane } from './McpPane';
import { MediaPane } from './MediaPane';
import { ModelsPane } from './ModelsPane';
import { PermissionsPane } from './PermissionsPane';
import { SkillsPane } from './SkillsPane';

const TABS: Array<{ id: SettingsTab; label: string; icon: ReactNode }> = [
  { id: 'general', label: '通用', icon: <Settings2 /> },
  { id: 'models', label: '模型服务', icon: <Cpu /> },
  { id: 'media', label: '图片与视频', icon: <ImageIcon /> },
  { id: 'permissions', label: '权限与安全', icon: <ShieldCheck /> },
  { id: 'skills', label: '技能与指示', icon: <BookOpen /> },
  { id: 'mcp', label: 'MCP 扩展', icon: <Plug /> },
  { id: 'about', label: '关于', icon: <Info /> },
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
    case 'skills':
      return <SkillsPane />;
    case 'mcp':
      return <McpPane />;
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

  return (
    <Dialog open={open} onOpenChange={(o) => !o && useApp.getState().closeSettings()}>
      <DialogContent
        showClose={false}
        aria-label="设置"
        className={cn(
          'h-[min(620px,calc(100vh-48px))] max-w-[880px] overflow-hidden p-0',
          // DialogContent 会把 children 包一层滚动容器；让它撑满，滚动交给各分组自己处理
          '[&>div]:flex [&>div]:min-h-0 [&>div]:flex-1',
        )}
      >
        <div className="flex min-h-0 w-full flex-1">
          <nav
            aria-label="设置分组"
            className="flex w-52 shrink-0 flex-col gap-0.5 border-r border-border bg-sidebar px-2.5 pt-4 pb-3 backdrop-blur-xl"
          >
            <div className="flex items-center justify-between px-2 pb-3">
              <span className="text-md font-semibold text-primary">设置</span>
              <span className="text-xs text-tertiary">{modKey}+,</span>
            </div>
            {TABS.map((t) => {
              const active = t.id === tab;
              return (
                <button
                  key={t.id}
                  type="button"
                  aria-current={active ? 'page' : undefined}
                  onClick={() => useApp.getState().openSettings(t.id)}
                  className={cn(
                    'flex h-8 items-center gap-2.5 rounded-md px-2 text-left text-sm outline-none',
                    'transition-colors duration-fast ease-standard focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent',
                    active ? 'bg-accent text-on-accent' : 'text-primary hover:bg-subtle',
                  )}
                >
                  <span
                    className={cn(
                      'flex size-5.5 shrink-0 items-center justify-center rounded-sm [&_svg]:size-3.5 [&_svg]:[stroke-width:2]',
                      active ? 'bg-on-accent/20 text-on-accent' : 'bg-accent text-on-accent',
                    )}
                  >
                    {t.icon}
                  </span>
                  <span className="truncate">{t.label}</span>
                </button>
              );
            })}
          </nav>
          <div className="relative min-w-0 flex-1 bg-app">
            <IconButton
              label="关闭"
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

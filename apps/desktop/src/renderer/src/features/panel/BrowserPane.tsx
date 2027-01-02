import { useEffect, useRef, useState, type KeyboardEvent, type ReactElement } from 'react';
import { ArrowLeft, ArrowRight, CircleAlert, ExternalLink, Globe, RotateCw, X } from 'lucide-react';
import { Button, EmptyState, IconButton, Input, toast } from '@huaye/ui';
import type { BrowserState } from '../../../../shared/api';
import { api, isMac, onEvent } from '../../lib/api';
import { isRemoteProject } from '../../lib/project-place';
import { useApp, useCurrentProject } from '../../stores/app';
import { useT } from '../../i18n';
import { RemoteUnsupported } from './RemoteUnsupported';
import { attempt } from './shared';
import { DevServerSection } from './browser/DevServerSection';
import { useNativeView } from './browser/use-native-view';

const BLANK: BrowserState = { url: '', title: '', loading: false, canGoBack: false, canGoForward: false };

// 在模块里监听而不是放进组件：面板从没打开过时组件还不存在，而这正是需要把它打开的时候
onEvent('browser:reveal', ({ conversationId }) => {
  const app = useApp.getState();
  // 后台会话在用浏览器时不要弹出来打扰正在看的会话
  if (app.activeId === conversationId && !(app.panel.panes.includes('browser') && !app.panel.minimized.includes('browser'))) app.openPanel('browser');
});

export function BrowserPane({ visible, projectId }: { visible: boolean; projectId?: string }): ReactElement {
  const [state, setState] = useState<BrowserState>(BLANK);
  /** 正在编辑的地址；null 表示没在编辑，显示当前地址 */
  const [draft, setDraft] = useState<string | null>(null);
  const address = useRef<HTMLInputElement>(null);
  const slot = useRef<HTMLDivElement>(null);
  const t = useT();
  // 网页本身照常能看，只是没有开发服务器
  const remote = isRemoteProject(useCurrentProject());
  const blank = !state.url;
  const covered = useNativeView(slot, visible && !blank && !state.error);

  useEffect(() => {
    let live = true;
    let updated = false;
    const offs = [
      onEvent('browser:state', (s) => {
        updated = true;
        setState(s);
      }),
      onEvent('browser:focus-address', () => address.current?.focus()),
      onEvent('browser:notice', ({ name }) => toast(t('browser.downloadBlocked', { name }), { description: t('browser.downloadBlockedDesc') })),
    ];
    // 查询期间已经收到过更新的状态时，不能再用旧的盖回去
    void api.browser.state().then((s) => live && !updated && setState(s));
    return () => {
      live = false;
      offs.forEach((off) => off());
    };
  }, [t]);

  const go = async (url: string) => {
    const ok = await attempt(async () => {
      await api.browser.navigate(url);
      return true;
    });
    if (!ok) return;
    setDraft(null);
    address.current?.blur();
  };

  const onKeyDown = (e: KeyboardEvent) => {
    const mod = isMac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
    if (!mod || e.shiftKey || e.altKey || e.key.toLowerCase() !== 'l') return;
    // 面板里的 Ctrl+L 归地址栏，不再传给全局快捷键（聚焦输入框）
    e.preventDefault();
    e.stopPropagation();
    address.current?.focus();
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col" onKeyDown={onKeyDown}>
      <div className="relative flex h-9 shrink-0 items-center gap-0.5 border-b border-border px-2">
        <IconButton size="sm" label={t('browser.back')} tooltipSide="top" disabled={!state.canGoBack} icon={<ArrowLeft strokeWidth={1.75} />} onClick={() => void api.browser.back()} />
        <IconButton size="sm" label={t('browser.forward')} tooltipSide="top" disabled={!state.canGoForward} icon={<ArrowRight strokeWidth={1.75} />} onClick={() => void api.browser.forward()} />
        {state.loading ? (
          <IconButton size="sm" label={t('browser.stop')} tooltipSide="top" icon={<X strokeWidth={1.75} />} onClick={() => void api.browser.stop()} />
        ) : (
          <IconButton size="sm" label={t('browser.reload')} tooltipSide="top" disabled={blank} icon={<RotateCw strokeWidth={1.75} />} onClick={() => void api.browser.reload()} />
        )}
        <form
          className="mx-1 min-w-0 flex-1"
          onSubmit={(e) => {
            e.preventDefault();
            const url = (draft ?? state.url).trim();
            if (url) void go(url);
          }}
        >
          <Input
            ref={address}
            size="sm"
            aria-label={t('browser.address')}
            placeholder={t('browser.addressPlaceholder')}
            title={state.title || undefined}
            spellCheck={false}
            autoComplete="off"
            value={draft ?? state.url}
            onChange={(e) => setDraft(e.target.value)}
            // 鼠标点进来时浏览器会先放光标，等它放完再全选
            onFocus={(e) => {
              const el = e.target;
              requestAnimationFrame(() => el.select());
            }}
            onBlur={() => setDraft(null)}
            onKeyDown={(e) => {
              if (e.key !== 'Escape') return;
              // 只取消编辑，不要顺带停掉正在运行的对话
              e.stopPropagation();
              setDraft(null);
              e.currentTarget.blur();
            }}
          />
        </form>
        <IconButton size="sm" label={t('browser.openExternal')} tooltipSide="top" disabled={blank} icon={<ExternalLink strokeWidth={1.75} />} onClick={() => void attempt(() => api.browser.openExternal())} />
        {state.loading && <div role="progressbar" aria-label={t('browser.loading')} className="absolute inset-x-0 bottom-0 h-0.5 animate-pulse bg-accent motion-reduce:animate-none" />}
      </div>

      {projectId &&
        (remote ? (
          <div className="shrink-0 border-b border-border px-3 py-2">
            <RemoteUnsupported compact feature="devServer" />
          </div>
        ) : (
          <DevServerSection key={projectId} projectId={projectId} visible={visible} />
        ))}

      {blank ? (
        <EmptyState className="flex-1" icon={<Globe />} title={t('browser.empty')} description={t(projectId && !remote ? 'browser.emptyDesc' : 'browser.emptyDescNoProject')} />
      ) : state.error ? (
        <EmptyState
          className="flex-1"
          icon={<CircleAlert />}
          title={t('browser.failed')}
          description={<span className="break-words">{state.error}</span>}
          action={
            <Button variant="secondary" icon={<RotateCw strokeWidth={1.75} />} onClick={() => void api.browser.reload()}>
              {t('common.retry')}
            </Button>
          }
        />
      ) : (
        <div ref={slot} className="flex min-h-0 flex-1 items-center justify-center bg-subtle p-4 text-center text-sm text-secondary">
          {covered && t('browser.covered')}
        </div>
      )}
    </div>
  );
}

import { useEffect, useId, useState, type ReactElement } from 'react';
import { ScanEye } from 'lucide-react';
import { Button, ChoiceItem, Kbd, Tooltip, toast } from '@huaye/ui';
import type { ComputerAccessRequest, ComputerAccessResultBlock, ComputerApp } from '@huaye/shared';
import { useT } from '../../i18n';
import { accessKey, useComputer } from '../../stores/computer';
import { ACCESS_KEY_GUARD_MS, accessShortcut, checkedApps, decisionNames } from './computer-access';

/** 焦点在输入的地方、弹窗或菜单里时，字母键是给那里用的 */
function keysBelongElsewhere(el: EventTarget | null): boolean {
  return el instanceof HTMLElement && (el.isContentEditable || !!el.closest('input, textarea, select, [role="dialog"], [role="menu"], [role="listbox"]'));
}

interface CardProps {
  conversationId: string;
  request: ComputerAccessRequest;
  /** 响应 Y / N；分屏的另一侧、同时有审批卡时不响应 */
  shortcuts: boolean;
}

/** 等用户决定的授权申请：就地选择，不弹模态框。不主动拿焦点，免得正在按的键替用户点了「允许」 */
export function ComputerAccessCard({ conversationId, request, shortcuts }: CardProps): ReactElement {
  const t = useT();
  const unchecked = useComputer((s) => s.unchecked[accessKey(conversationId, request.callId)]);
  const [busy, setBusy] = useState<'allow' | 'deny' | null>(null);
  const [failed, setFailed] = useState(false);
  const [shownAt] = useState(() => performance.now());
  const titleId = useId();
  const noticeId = useId();
  const checked = checkedApps(request, unchecked);
  const many = request.apps.length > 1;
  const none = checked.length === 0;
  // 都只能看的话，就是一次普通的查看申请
  const control = request.apps.some((a) => a.access === 'control');

  const respond = async (choice: 'allow' | 'deny'): Promise<void> => {
    if (busy || (choice === 'allow' && none)) return;
    setBusy(choice);
    setFailed(false);
    const outcome = await useComputer.getState().answer(conversationId, request, choice === 'allow' ? checked : []);
    if (outcome === 'ok') return;
    setBusy(null);
    // 失效时卡片已经收起，只能用提示条说明
    if (outcome === 'expired') toast(t('computer.card.expired'));
    else setFailed(true);
  };

  useEffect(() => {
    if (!shortcuts) return;
    const onKey = (e: KeyboardEvent): void => {
      const choice = keysBelongElsewhere(e.target) ? null : accessShortcut(e);
      if (!choice) return;
      // 刚出现时按下的键多半不是给这张卡的；吃掉它，也不让它落到别处
      if (performance.now() - shownAt < ACCESS_KEY_GUARD_MS) return void e.preventDefault();
      e.preventDefault();
      void respond(choice);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  return (
    <div
      role="group"
      aria-labelledby={titleId}
      aria-describedby={noticeId}
      aria-busy={busy !== null || undefined}
      className="msg-in my-2 overflow-hidden rounded-xl border border-border bg-surface shadow-sm"
    >
      <div className="flex">
        <div className="w-1 shrink-0 bg-warning" />
        <div className="min-w-0 flex-1 px-4 py-3">
          <div className="flex items-center gap-2 text-sm font-medium text-primary">
            <ScanEye className="size-4 shrink-0 text-warning" strokeWidth={1.75} aria-hidden />
            <span id={titleId} className="min-w-0 wrap-anywhere">
              {t(control ? 'computer.card.titleControl' : 'computer.card.title')}
            </span>
          </div>
          {/* 原因是模型写的：标明出处并单独框起来，不让它看起来像应用自己的说明 */}
          <div className="mt-2 rounded-md bg-subtle px-3 py-2">
            <div className="text-xs text-tertiary">{t('computer.card.reason')}</div>
            <p className="selectable mt-0.5 text-sm wrap-anywhere text-secondary">{request.reason}</p>
          </div>
          <div role="group" aria-label={t('computer.card.apps')} className="mt-2 flex flex-col gap-0.5">
            {request.apps.map((app) => (
              <Tooltip key={app.id} content={app.path} side="top" align="start">
                {many ? (
                  <ChoiceItem
                    type="checkbox"
                    checked={checked.includes(app)}
                    label={<AppLabel app={app} viewOnly={control && app.access === 'view'} />}
                    aria-disabled={busy !== null || undefined}
                    onClick={() => {
                      if (!busy) useComputer.getState().toggle(conversationId, request.callId, app.id);
                    }}
                  />
                ) : (
                  // 可以聚焦：完整路径在提示里，键盘也要看得到
                  <p role="note" tabIndex={0} className="rounded-md px-2 py-1.5 text-sm text-primary focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent">
                    <AppLabel app={app} viewOnly={false} />
                  </p>
                )}
              </Tooltip>
            ))}
          </div>
          <p id={noticeId} className="mt-2 text-xs wrap-anywhere text-tertiary">
            {t(control ? (many ? 'computer.card.noticeControl' : 'computer.card.noticeControlOne') : many ? 'computer.card.notice' : 'computer.card.noticeOne')}
          </p>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <Button size="sm" variant="primary" loading={busy === 'allow'} disabled={none || busy !== null} onClick={() => void respond('allow')}>
              {t('computer.card.allow')} {shortcuts && <Kbd size="sm" className="ml-1 opacity-70">Y</Kbd>}
            </Button>
            <Button size="sm" variant="secondary" loading={busy === 'deny'} disabled={busy !== null} onClick={() => void respond('deny')}>
              {t('computer.card.deny')} {shortcuts && <Kbd size="sm" className="ml-1">N</Kbd>}
            </Button>
            {failed ? (
              <span role="alert" className="min-w-0 text-xs text-danger">
                {t('computer.card.failed')}
              </span>
            ) : (
              none && <span className="min-w-0 text-xs text-tertiary">{t('computer.card.noneChecked')}</span>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function AppLabel({ app, viewOnly }: { app: ComputerApp; viewOnly: boolean }): ReactElement {
  const t = useT();
  return (
    <>
      <span className="wrap-anywhere">{app.name}</span> <span className="ml-1 text-xs wrap-anywhere text-tertiary">{app.exe}</span>
      {viewOnly && <span className="ml-1.5 rounded-sm bg-subtle px-1.5 py-0.5 text-xs whitespace-nowrap text-secondary">{t('computer.card.viewOnly')}</span>}
    </>
  );
}

/** 决定过的申请：一行说明同意了哪些 */
export function AccessDecided({ block }: { block: ComputerAccessResultBlock }): ReactElement {
  const t = useT();
  const { allowed, refused } = decisionNames(block);
  const join = (names: string[]): string => names.join(t('tool.listSeparator'));
  const control = block.apps.some((a) => a.access === 'control');
  // 一次申请里可能有的能操作、有的只能看：同意了什么要分开说
  const names = (access: 'view' | 'control'): string[] => block.apps.filter((a) => block.allowed.includes(a.exe) && (a.access ?? 'view') === access).map((a) => a.name);
  const text = !control
    ? !allowed.length
      ? t('computer.result.denied', { apps: join(refused) })
      : refused.length
        ? t('computer.result.partial', { apps: join(allowed), refused: join(refused) })
        : t('computer.result.allowed', { apps: join(allowed) })
    : [
        names('control').length ? t('computer.result.allowedControl', { apps: join(names('control')) }) : '',
        names('view').length ? t('computer.result.allowed', { apps: join(names('view')) }) : '',
        refused.length ? t('computer.result.deniedControl', { apps: join(refused) }) : '',
      ]
        .filter(Boolean)
        .join(t('computer.result.separator'));
  return (
    <div className="msg-in flex items-center gap-2 py-1 text-sm text-secondary">
      <AccessIcon />
      <span className="selectable min-w-0 truncate" title={text}>
        {text}
      </span>
    </div>
  );
}

/** 停止或被插话打断，没等到决定。names 是模型申请时写的名字 */
export function AccessCancelled({ names }: { names: string[] }): ReactElement {
  const t = useT();
  const text = names.join(t('tool.listSeparator'));
  return (
    <div className="msg-in flex items-center gap-2 py-1 text-sm text-tertiary">
      <AccessIcon />
      <span className="shrink-0">{t('computer.result.cancelled')}</span>
      {text && (
        <span className="min-w-0 truncate text-xs" title={text}>
          {text}
        </span>
      )}
    </div>
  );
}

function AccessIcon(): ReactElement {
  return (
    <span className="flex size-5 shrink-0 items-center justify-center rounded-md bg-subtle text-secondary">
      <ScanEye className="size-3.5" strokeWidth={1.75} aria-hidden />
    </span>
  );
}

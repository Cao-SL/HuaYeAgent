import { useEffect, useRef, useState, type ReactElement } from 'react';
import { Button, Tooltip } from '@huaye/ui';
import type { ComputerApp } from '@huaye/shared';
import { useT } from '../../../i18n';
import { useComputer } from '../../../stores/computer';
import { attempt } from '../shared';
import { CardNote, DetailCard } from './DetailCard';

/** 这个会话里 AI 可以使用的程序；一个都没有时整张不出现 */
export function ComputerCard({ conversationId, visible }: { conversationId: string; visible: boolean }): ReactElement | null {
  const t = useT();
  const grants = useComputer((s) => s.grants[conversationId]);
  const [revoking, setRevoking] = useState<string | null>(null);
  const list = useRef<HTMLUListElement>(null);

  useEffect(() => {
    if (visible) void useComputer.getState().refresh(conversationId);
  }, [conversationId, visible]);

  if (!grants?.length) return null;

  const revoke = async (app: ComputerApp, index: number): Promise<void> => {
    setRevoking(app.id);
    await attempt(() => useComputer.getState().revoke(conversationId, app.id), t('computer.grants.revokeFailed'));
    setRevoking(null);
    // 撤回的那一行连同按钮一起消失，焦点交给顶上来的那一行，键盘才能接着操作
    requestAnimationFrame(() => {
      if (document.activeElement !== document.body) return;
      const buttons = list.current?.querySelectorAll('button');
      buttons?.[Math.min(index, buttons.length - 1)]?.focus();
    });
  };

  return (
    <DetailCard id="computer" title={t('computer.grants.title')} className="flex flex-col gap-1">
      <CardNote>{t('computer.grants.note')}</CardNote>
      <ul ref={list} className="flex flex-col">
        {grants.map((app, i) => (
          <li key={app.id} className="flex min-h-8 min-w-0 items-center gap-2">
            <Tooltip content={app.path} side="left">
              {/* 可以聚焦：完整路径在提示里，键盘也要看得到 */}
              <p role="note" tabIndex={0} className="flex min-w-0 flex-1 items-baseline gap-1.5 rounded-sm focus-visible:outline-2 focus-visible:outline-accent">
                <span className="min-w-0 truncate text-primary">{app.name}</span>
                <span className="max-w-[45%] shrink-0 truncate text-xs text-tertiary">{app.exe}</span>
              </p>
            </Tooltip>
            <span className="shrink-0 text-xs text-secondary">{t(app.access === 'control' ? 'computer.grants.control' : 'computer.grants.view')}</span>
            <Button
              size="sm"
              variant="ghost"
              className="shrink-0"
              loading={revoking === app.id}
              disabled={revoking !== null}
              aria-label={t('computer.grants.revokeName', { name: app.name })}
              onClick={() => void revoke(app, i)}
            >
              {t('computer.grants.revoke')}
            </Button>
          </li>
        ))}
      </ul>
    </DetailCard>
  );
}

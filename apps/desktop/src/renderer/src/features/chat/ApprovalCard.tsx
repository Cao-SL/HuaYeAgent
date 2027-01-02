import { useEffect, useState, type ReactElement } from 'react';
import { ChevronDown, ShieldAlert } from 'lucide-react';
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Kbd,
  cn,
  toast,
} from '@huaye/ui';
import type { ApprovalChoice, ApprovalRequest } from '@huaye/shared';
import { api } from '../../lib/api';
import { sameFile, shortenProjectPaths } from '../../lib/approval-preview';
import { remotePlace } from '../../lib/project-place';
import { asInput, toolPath } from '../../lib/tool-call';
import { useApp } from '../../stores/app';
import { useT } from '../../i18n';
import { ApprovalPreview, useApprovalPreview, useRequestCall } from './ApprovalPreview';
import { LineCount } from './LineCount';

/** 路径多时先列这么多条，其余的点开看 */
const MAX_PATHS = 5;

function isTyping(el: EventTarget | null): boolean {
  const t = el as HTMLElement | null;
  return !!t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable);
}

/** 内联审批卡片（DESIGN 4.3）：不弹模态框，Y / A / N 快捷键 */
export function ApprovalCard({ request, primary }: { request: ApprovalRequest; primary: boolean }): ReactElement {
  const [busy, setBusy] = useState(false);
  const [allPaths, setAllPaths] = useState(false);
  const [denying, setDenying] = useState(false);
  const [feedback, setFeedback] = useState('');
  const { action } = request;
  const t = useT();
  const call = useRequestCall(request);
  const preview = useApprovalPreview(request, call);
  const root = useApp((s) => {
    const projectId = s.conversations.find((c) => c.id === request.conversationId)?.projectId;
    const project = s.projects.find((p) => p.id === projectId);
    return remotePlace(project)?.root ?? project?.path;
  });
  const paths = action.command ? [] : (action.paths ?? []);
  // 看得到改动时，标题里已有的路径不必再列一遍
  const showPaths = paths.length > 0 && !(preview && call && paths.length === 1 && sameFile(toolPath(asInput(call.input)), paths[0]!, root));
  const lines = preview && preview !== 'loading' ? preview.lines : null;
  const fullTitle = t.text(action.summaryRef, action.summary);
  const title = shortenProjectPaths(fullTitle, root);

  const respond = (choice: ApprovalChoice, fb?: string) => {
    if (busy) return;
    setBusy(true);
    // 没送到主进程时这次调用还在等：要让按钮恢复可点，否则这一轮就卡死了
    api.chat.respondApproval({ requestId: request.id, choice, feedback: fb }).catch(() => {
      setBusy(false);
      toast.error(t('approval.respondFailed'));
    });
  };

  useEffect(() => {
    if (!primary) return;
    const onKey = (e: KeyboardEvent) => {
      if (isTyping(e.target) || e.ctrlKey || e.metaKey || e.altKey) return;
      const k = e.key.toLowerCase();
      if (k === 'y') respond('allow_once');
      else if (k === 'a') respond('allow_session');
      else if (k === 'n') setDenying(true);
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  return (
    <div role="group" aria-label={t('approval.title')} className="msg-in my-2 overflow-hidden rounded-xl border border-border bg-surface shadow-sm">
      <div className="flex">
        <div className="w-1 shrink-0 bg-warning" />
        <div className="min-w-0 flex-1 px-4 py-3">
          <div className="flex items-center gap-2 text-sm font-medium text-primary">
            <ShieldAlert className="size-4 shrink-0 text-warning" strokeWidth={1.75} />
            <span className="line-clamp-2 min-w-0 flex-1 break-words" title={fullTitle}>
              {title}
            </span>
            {lines && <LineCount lines={lines} />}
          </div>
          {action.command && (
            <pre className="selectable mt-2 max-h-40 overflow-auto rounded-md bg-subtle px-3 py-2 font-mono text-xs whitespace-pre-wrap break-all text-primary">
              {action.command}
            </pre>
          )}
          {preview && <ApprovalPreview preview={preview} />}
          {showPaths && (
            <div className="selectable mt-2 space-y-0.5 font-mono text-xs text-secondary">
              {(allPaths ? paths : paths.slice(0, MAX_PATHS)).map((p) => (
                <div key={p} className="truncate" title={p}>
                  {p}
                </div>
              ))}
              {/* 批准的是全部路径：没列出来的要让人知道有，并且能看到 */}
              {!allPaths && paths.length > MAX_PATHS && (
                <button
                  type="button"
                  onClick={() => setAllPaths(true)}
                  className="rounded-sm font-sans text-accent hover:text-accent-hover focus-visible:outline-2 focus-visible:outline-accent"
                >
                  {t('approval.morePaths', { count: paths.length - MAX_PATHS })}
                </button>
              )}
            </div>
          )}
          {action.hosts && action.hosts.length > 0 && (
            <div className="mt-2 font-mono text-xs break-words text-secondary">{action.hosts.join(', ')}</div>
          )}
          <div className="mt-1.5 text-xs break-words text-tertiary">{t.text(request.reasonRef, request.reason)}</div>

          {denying ? (
            <div className="mt-3 flex items-center gap-2">
              <input
                autoFocus
                value={feedback}
                onChange={(e) => setFeedback(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') respond('deny', feedback.trim() || undefined);
                  if (e.key === 'Escape') setDenying(false);
                }}
                placeholder={t('approval.feedbackPlaceholder')}
                className="h-7 min-w-0 flex-1 rounded-md border border-border bg-surface px-2 text-sm outline-none focus:ring-2 focus:ring-accent"
              />
              <Button size="sm" variant="danger" loading={busy} onClick={() => respond('deny', feedback.trim() || undefined)}>
                {t('approval.deny')}
              </Button>
            </div>
          ) : (
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <Button size="sm" variant="primary" loading={busy} onClick={() => respond('allow_once')}>
                {t('approval.allow')} {primary && <Kbd size="sm" className="ml-1 opacity-70">Y</Kbd>}
              </Button>
              <div className="flex">
                <Button size="sm" variant="secondary" disabled={busy} onClick={() => respond('allow_session')} className="rounded-r-none">
                  {t('approval.allowSession')} {primary && <Kbd size="sm" className="ml-1">A</Kbd>}
                </Button>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button size="sm" variant="secondary" disabled={busy} aria-label={t('approval.moreOptions')} className="rounded-l-none border-l border-border px-1.5">
                      <ChevronDown className="size-3.5" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="start">
                    <DropdownMenuItem onSelect={() => respond('allow_always')}>
                      {t('approval.allowAlways')}
                      {request.suggestedPattern && <span className="ml-2 font-mono text-xs text-tertiary">{request.suggestedPattern}</span>}
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => setDenying(true)} className={cn('text-danger')}>
                {t('approval.deny')} {primary && <Kbd size="sm" className="ml-1">N</Kbd>}
              </Button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

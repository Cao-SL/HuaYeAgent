import { useEffect, useRef, useState, type ReactElement } from 'react';
import { Check, CircleCheck, Info, OctagonAlert, ScanSearch, TriangleAlert, type LucideIcon } from 'lucide-react';
import { Button, cn } from '@huaye/ui';
import type { ReviewBlock, ReviewFinding } from '@huaye/shared';
import { buildFixMessage } from '../../lib/review-message';
import { sendMessage } from '../../lib/send-message';
import { isRemoteProject } from '../../lib/project-place';
import { useApp, useCurrentProject, useScopedConversationId } from '../../stores/app';
import { useReviewFindings } from '../../stores/review-findings';
import { useT, type MessageKey } from '../../i18n';

const SEVERITY: Record<ReviewFinding['severity'], { icon: LucideIcon; label: MessageKey; className: string }> = {
  high: { icon: OctagonAlert, label: 'review.severity.high', className: 'text-danger' },
  medium: { icon: TriangleAlert, label: 'review.severity.medium', className: 'text-warning' },
  low: { icon: Info, label: 'review.severity.low', className: 'text-secondary' },
};

/** 说明默认只露两行；真的被截断了才给「展开」 */
function Detail({ text }: { text: string }): ReactElement {
  const ref = useRef<HTMLParagraphElement>(null);
  const [open, setOpen] = useState(false);
  const [clipped, setClipped] = useState(false);
  const t = useT();
  useEffect(() => {
    const el = ref.current;
    if (!el || open) return;
    const measure = (): void => setClipped(el.scrollHeight > el.clientHeight + 1);
    measure();
    // 面板开合会改变对话区宽度，同一段文字占的行数跟着变
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [open, text]);
  return (
    <>
      <p ref={ref} className={cn('mt-1 text-sm wrap-anywhere whitespace-pre-wrap text-secondary selectable', !open && 'line-clamp-2')}>
        {text}
      </p>
      {(clipped || open) && (
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className="rounded-sm text-xs text-tertiary transition-colors duration-fast hover:text-primary focus-visible:outline-2 focus-visible:outline-accent"
        >
          {t(open ? 'review.less' : 'review.more')}
        </button>
      )}
    </>
  );
}

function Finding({ finding, busy, onFix }: { finding: ReviewFinding; busy: boolean; onFix(): void }): ReactElement {
  const status = useReviewFindings((s) => s.status[finding.id]);
  const mark = useReviewFindings((s) => s.mark);
  const t = useT();
  // 文件面板打不开远程的文件，位置只当文字显示
  const remote = isRemoteProject(useCurrentProject());
  const { icon: Icon, label, className } = SEVERITY[finding.severity];
  const where = finding.line ? `${finding.file}:${finding.line}` : finding.file;
  const nameAt = where.lastIndexOf('/') + 1;
  const place = (
    <>
      {/* 放不下时截目录，文件名和行号总能看见 */}
      <span className="min-w-0 truncate">{where.slice(0, nameAt)}</span>
      <span className="max-w-full shrink-0 truncate">{where.slice(nameAt)}</span>
    </>
  );
  return (
    <li className="px-3 py-2.5">
      {/* 只淡化内容，不淡化「恢复」按钮 */}
      <div className={cn('transition-opacity duration-fast', status === 'ignored' && 'opacity-50')}>
        <div className="flex items-start gap-2">
          <span className={cn('flex h-5 shrink-0 items-center gap-1 text-xs font-medium', className)}>
            <Icon aria-hidden className="size-3.5" strokeWidth={1.75} />
            {t(label)}
          </span>
          <span className="line-clamp-2 min-w-0 flex-1 text-sm font-medium wrap-anywhere text-primary" title={finding.title}>
            {finding.title}
          </span>
        </div>
        {remote ? (
          <p title={where} className="selectable mt-0.5 flex max-w-full font-mono text-xs text-secondary">
            {place}
          </p>
        ) : (
          <button
            type="button"
            title={where}
            aria-label={t('review.openFile', { file: where })}
            onClick={() => useApp.getState().openPanel('files', { filePath: finding.file, line: finding.line })}
            className="mt-0.5 flex max-w-full rounded-sm font-mono text-xs text-accent hover:underline focus-visible:outline-2 focus-visible:outline-accent"
          >
            {place}
          </button>
        )}
        <Detail text={finding.detail} />
      </div>
      <div className="mt-1.5 flex items-center gap-1.5">
        {status === 'sent' ? (
          <span role="status" className="flex h-6 items-center gap-1 text-xs text-secondary">
            <Check aria-hidden className="size-3.5" strokeWidth={1.75} />
            {t('review.sent')}
          </span>
        ) : status === 'ignored' ? (
          <>
            <span className="text-xs text-tertiary">{t('review.ignored')}</span>
            <Button size="sm" variant="ghost" onClick={() => mark([finding.id], null)}>
              {t('review.restore')}
            </Button>
          </>
        ) : (
          <>
            <Button size="sm" disabled={busy} onClick={onFix}>
              {t('review.fix')}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => mark([finding.id], 'ignored')}>
              {t('review.ignore')}
            </Button>
          </>
        )}
      </div>
    </li>
  );
}

/** report_review 工具的结果：逐条列出问题，可以单独或一次交给 AI 修复 */
export function ReviewCard({ block }: { block: ReviewBlock }): ReactElement {
  const conversationId = useScopedConversationId();
  const status = useReviewFindings((s) => s.status);
  const [busy, setBusy] = useState(false);
  const t = useT();
  const { findings, summary } = block;
  const open = findings.filter((f) => !status[f.id]);

  const fix = async (list: ReviewFinding[]): Promise<void> => {
    setBusy(true);
    try {
      if (await sendMessage(conversationId, buildFixMessage(list))) useReviewFindings.getState().mark(list.map((f) => f.id), 'sent');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section
      aria-label={t('review.card.titleNone')}
      className="msg-in my-2 w-full max-w-[560px] overflow-hidden rounded-lg border border-border bg-surface"
    >
      <header className="px-3 py-2.5">
        <div className="flex items-center gap-2 text-sm font-medium text-primary">
          <ScanSearch aria-hidden className="size-4 shrink-0 text-secondary" strokeWidth={1.75} />
          <span className="min-w-0 truncate">
            {findings.length ? t('review.card.title', { count: findings.length }) : t('review.card.titleNone')}
          </span>
        </div>
        {!findings.length && (
          <p className="mt-1 flex items-center gap-1.5 text-sm text-secondary">
            <CircleCheck aria-hidden className="size-4 shrink-0 text-success" strokeWidth={1.75} />
            {t('review.card.none')}
          </p>
        )}
        {summary && <p className="mt-1 text-sm wrap-anywhere whitespace-pre-wrap text-secondary selectable">{summary}</p>}
      </header>
      {findings.length > 0 && (
        <ul className="divide-y divide-border border-t border-border">
          {findings.map((f) => (
            <Finding key={f.id} finding={f} busy={busy} onFix={() => void fix([f])} />
          ))}
        </ul>
      )}
      {findings.length > 1 && open.length > 0 && (
        <footer className="flex justify-end border-t border-border px-3 py-2">
          <Button size="sm" variant="primary" loading={busy} onClick={() => void fix(open)}>
            {t('review.fixAll', { count: open.length })}
          </Button>
        </footer>
      )}
    </section>
  );
}

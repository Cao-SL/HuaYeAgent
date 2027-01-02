import { useId, type ReactElement, type ReactNode } from 'react';
import { BookOpenCheck, Check, ChevronRight, SearchCheck, TextQuote, TriangleAlert } from 'lucide-react';
import { Spinner, cn } from '@huaye/ui';
import { researchUnseen, type CanonicalMessage, type ResearchSource, type ResearchSourceStatus, type ResearchSummary } from '@huaye/shared';
import { useT } from '../../i18n';
import { openLink } from '../../lib/open-link';
import { useExpanded } from './expanded';
import { LineIcon, NoteLine } from './NoteLine';
import { groupSources, sourceLabel } from './source-groups';

const FOCUS = 'outline-none focus-visible:ring-2 focus-visible:ring-accent';

/** 研究的这一轮引用和读过的来源。有没读取过的链接时默认展开：这是用户最该看到的 */
export function Sources({ id, summary }: { id: string; summary: ResearchSummary }): ReactElement {
  const t = useT();
  const unseen = researchUnseen(summary).length;
  const { cited, uncited, read } = groupSources(summary);
  if (!cited.length && !uncited.length) {
    return (
      <Panel className="mt-3">
        <p className="flex items-center gap-2 text-sm text-secondary">
          <BookOpenCheck className="size-4 shrink-0" strokeWidth={1.75} aria-hidden />
          {t('research.sources.none')}
        </p>
      </Panel>
    );
  }
  return (
    <Panel className="mt-3">
      <Disclosure
        id={`sources:${id}`}
        initial={unseen > 0}
        icon={<BookOpenCheck className="size-4 shrink-0 text-secondary" strokeWidth={1.75} aria-hidden />}
        className="text-sm text-primary"
        label={
          <>
            <span>{t('research.sources.title', { cited: cited.length, read })}</span>
            {unseen > 0 && (
              <span className="flex items-center gap-1 text-xs text-warning">
                <TriangleAlert className="size-3 shrink-0" strokeWidth={1.75} aria-hidden />
                {t('research.unseen', { count: unseen })}
              </span>
            )}
          </>
        }
      >
        {unseen > 0 && <p className="mt-1.5 text-xs text-secondary">{t('research.unseen.help')}</p>}
        {summary.checks > 0 && <p className="mt-1.5 text-xs text-secondary">{t('research.checks', { count: summary.checks })}</p>}
        {cited.length > 0 && <SourceList label={t('research.cited')} sources={cited} />}
        {uncited.length > 0 && (
          <div className="mt-1.5">
            <Disclosure
              id={`sources:${id}:uncited`}
              // 一个都没引用时，展开后只有这一组，不用再点一次
              initial={!cited.length}
              className="text-xs text-secondary"
              label={<span>{t('research.uncited.title', { count: uncited.length })}</span>}
            >
              <SourceList label={t('research.uncited')} sources={uncited} />
            </Disclosure>
          </div>
        )}
      </Disclosure>
    </Panel>
  );
}

/** 研究进行中：已经读了多少。引用要等写完才知道，这时只列读过的 */
export function LiveSources({ runId, summary }: { runId: string; summary: ResearchSummary }): ReactElement {
  const t = useT();
  const read = summary.sources.filter((s) => s.status === 'read');
  return (
    <Panel>
      <Disclosure
        id={`sources:live:${runId}`}
        icon={<Spinner size="sm" className="shrink-0 text-accent" aria-hidden />}
        className="text-sm text-secondary"
        label={<span className="tabular-nums">{t('research.reading', { count: read.length })}</span>}
      >
        <SourceList label={t('research.sources')} sources={read} />
      </Disclosure>
    </Panel>
  );
}

function Panel({ className, children }: { className?: string; children: ReactNode }): ReactElement {
  const t = useT();
  return (
    <section aria-label={t('research.sources')} className={cn('msg-in w-full max-w-[560px] rounded-lg border border-border bg-surface px-3 py-2', className)}>
      {children}
    </section>
  );
}

function Disclosure({
  id,
  initial = false,
  icon,
  label,
  className,
  children,
}: {
  id: string;
  initial?: boolean;
  icon?: ReactNode;
  label: ReactNode;
  className?: string;
  children: ReactNode;
}): ReactElement {
  const [open, toggle] = useExpanded(id, initial);
  const bodyId = useId();
  return (
    <>
      <button
        type="button"
        onClick={toggle}
        aria-expanded={open}
        aria-controls={open ? bodyId : undefined}
        className={cn('flex w-full items-center gap-2 rounded-sm py-0.5 text-left transition-colors duration-fast hover:text-primary', FOCUS, className)}
      >
        {icon}
        {/* 窄的时候警示换到下一行 */}
        <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-0.5">{label}</span>
        <ChevronRight className={cn('size-3.5 shrink-0 text-tertiary transition-transform duration-fast', open && 'rotate-90')} strokeWidth={1.75} aria-hidden />
      </button>
      {open && <div id={bodyId}>{children}</div>}
    </>
  );
}

function SourceList({ label, sources }: { label: string; sources: readonly ResearchSource[] }): ReactElement {
  return (
    <ol aria-label={label} className="mt-1.5 flex flex-col">
      {sources.map((s, i) => (
        <li key={s.url} className="flex min-w-0 items-center gap-2 py-0.5 text-sm">
          <span aria-hidden className="w-5 shrink-0 text-right text-xs text-tertiary tabular-nums">
            {i + 1}
          </span>
          <SourceLink source={s} />
          <Status status={s.status} />
        </li>
      ))}
    </ol>
  );
}

function SourceLink({ source }: { source: Pick<ResearchSource, 'url' | 'title'> }): ReactElement {
  const { title, domain } = sourceLabel(source);
  return (
    <a
      href={source.url}
      title={source.url}
      onClick={(e) => {
        e.preventDefault();
        void openLink(source.url);
      }}
      className={cn('group/link flex min-w-0 flex-1 items-baseline gap-2 rounded-sm', FOCUS)}
    >
      <span className="min-w-0 truncate text-primary group-hover/link:text-accent group-hover/link:underline">{title}</span>
      {/* 空格给读屏用：两段挨着会连读成一个词 */}
      {domain && <span className="max-w-[40%] shrink-0 truncate text-xs text-tertiary"> {domain}</span>}
    </a>
  );
}

function Status({ status }: { status: ResearchSourceStatus }): ReactElement {
  const t = useT();
  if (status === 'read') {
    return (
      <span role="img" aria-label={t('research.status.read')} title={t('research.status.read')} className="flex shrink-0 text-tertiary">
        <Check className="size-3.5" strokeWidth={1.75} aria-hidden />
      </span>
    );
  }
  const Icon = status === 'unseen' ? TriangleAlert : TextQuote;
  return (
    <span className={cn('flex shrink-0 items-center gap-1 text-xs', status === 'unseen' ? 'text-warning' : 'text-tertiary')}>
      <Icon className="size-3 shrink-0" strokeWidth={1.75} aria-hidden />
      {t(`research.status.${status}`)}
    </span>
  );
}

/** 宿主核对引用后写给模型的话。和钩子的反馈一样，协议上是用户消息，但不是用户说的 */
export function CheckMessage({ message }: { message: CanonicalMessage }): ReactElement {
  const t = useT();
  const urls = message.meta?.check?.urls ?? [];
  return (
    <NoteLine
      id={`check:${message.id}`}
      icon={
        <LineIcon>
          <SearchCheck />
        </LineIcon>
      }
      // 没有链接是另一种情况：读了网页，回答里却没有标出来源
      label={urls.length ? t('research.check', { count: urls.length }) : t('research.check.uncited')}
    >
      {urls.length ? (
        <ul className="flex flex-col gap-0.5">
          {urls.map((url) => (
            <li key={url} className="flex min-w-0">
              <SourceLink source={{ url }} />
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-tertiary">{t('research.check.uncitedHint')}</p>
      )}
    </NoteLine>
  );
}

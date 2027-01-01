import { ChevronRight, MessageSquare } from 'lucide-react';
import { useEffect, useState, type ReactElement, type ReactNode } from 'react';
import type { UsageReport, UsageRequestRecord, UsageTotals } from '@huaye/shared';
import { USAGE_REPORT_CONVERSATION_LIMIT } from '@huaye/shared';
import { Badge, Button, cn, Progress, SegmentedControl, Spinner, Tooltip } from '@huaye/ui';
import { CostValue, costText } from '../../components/UsageCost';
import { api } from '../../lib/api';
import { displayTitle, formatTime, formatTokens } from '../../lib/format';
import {
  cacheHitRate,
  fillDays,
  formatRate,
  formatShare,
  rangeQuery,
  totalTokens,
  withShare,
  type DayUsage,
  type UsageRange,
} from '../../lib/usage';
import { useApp } from '../../stores/app';
import { useT } from '../../i18n';
import { errorMessage, SettingsGroup, SettingsPage } from './parts';

type TokenFields = Pick<UsageTotals, 'inputTokens' | 'outputTokens' | 'cacheReadTokens' | 'cacheWriteTokens'>;

const RANGES: UsageRange[] = ['7d', '30d', 'all'];

/** 设置对话框里的「使用记录」：按时间范围汇总，按天 / 模型 / 会话分解，会话可就地展开逐次请求 */
export function UsagePane(): ReactElement {
  const t = useT();
  const [range, setRange] = useState<UsageRange>('30d');
  const [report, setReport] = useState<UsageReport | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    setError(null);
    api.usage
      .report(rangeQuery(range))
      .then((r) => alive && setReport(r))
      .catch((e) => alive && setError(errorMessage(e)));
    return () => {
      alive = false;
    };
  }, [range]);

  let body: ReactNode;
  if (error) {
    body = (
      <p role="alert" className="px-1 text-sm text-danger">
        {t('usage.loadFailed')}：{error}
      </p>
    );
  } else if (!report) {
    body = (
      <div className="flex justify-center py-10">
        <Spinner size="sm" />
      </div>
    );
  } else {
    body = <ReportView report={report} range={range} />;
  }

  return (
    <SettingsPage
      title={t('settings.tab.usage')}
      actions={
        <SegmentedControl
          size="sm"
          aria-label={t('usage.range')}
          value={range}
          onValueChange={setRange}
          options={RANGES.map((r) => ({ value: r, label: t(`usage.range.${r}`) }))}
        />
      }
    >
      {body}
    </SettingsPage>
  );
}

export function ReportView({ report, range }: { report: UsageReport; range: UsageRange }): ReactElement {
  const t = useT();
  return (
    <>
      <SettingsGroup
        title={t('usage.overview')}
        footer={
          <>
            {report.totals.requests === 0 ? null : <span className="block">{t('usage.cost.note')}</span>}
            <span className="block">{t('usage.footer')}</span>
          </>
        }
      >
        <Overview totals={report.totals} />
      </SettingsGroup>
      {report.totals.requests === 0 ? null : (
        <>
          <SettingsGroup title={t('usage.daily')} actions={<Legend />}>
            <DailyChart days={fillDays(report.byDay, range)} />
          </SettingsGroup>
          <SettingsGroup title={t('usage.byModel')}>
            <ModelTable rows={report.byModel} />
          </SettingsGroup>
          {/* 只有对话时这一组和概览是同一行数字，不显示 */}
          {report.byKind.some((k) => k.kind !== 'chat') ? (
            <SettingsGroup title={t('usage.byKind')}>
              <KindTable rows={report.byKind} />
            </SettingsGroup>
          ) : null}
          <SettingsGroup
            title={t('usage.byConversation')}
            footer={t('usage.byConversation.footer', { count: USAGE_REPORT_CONVERSATION_LIMIT })}
          >
            <div className="flex items-center gap-3 px-3.5 py-2 text-xs font-medium text-tertiary">
              <span className="w-3.5 shrink-0" />
              <span className="min-w-0 flex-1">{t('usage.conversation')}</span>
              <span className="w-20 shrink-0 text-right">{t('usage.lastUsed')}</span>
              <span className="w-16 shrink-0 text-right">{t('usage.total')}</span>
              <span className="w-20 shrink-0 text-right">{t('usage.cost.short')}</span>
              <span className="w-16 shrink-0 text-right">{t('usage.hitRate')}</span>
            </div>
            <div role="list" className="border-t border-border">
              {report.byConversation.map((c) => (
                <ConversationRow key={c.conversationId} row={c} />
              ))}
            </div>
          </SettingsGroup>
        </>
      )}
    </>
  );
}

export function Overview({ totals }: { totals: UsageTotals }): ReactElement {
  const t = useT();
  if (totals.requests === 0) return <p className="px-3.5 py-3 text-sm text-tertiary">{t('usage.empty')}</p>;
  const rate = cacheHitRate(totals);
  return (
    <div className="flex flex-col">
      <div className="grid grid-cols-4 divide-x divide-border">
        <Stat label={t('usage.total')} value={formatTokens(totalTokens(totals))} exact={totalTokens(totals)} large />
        <Stat label={t('usage.cost')} value={<CostValue cost={totals.cost} />} hint={t('usage.cost.hint')} large />
        <Stat
          label={t('usage.hitRate')}
          value={formatRate(rate)}
          hint={rate === null ? t('usage.noCache') : t('usage.hitRate.hint')}
          large
        />
        <Stat label={t('usage.requests')} value={String(totals.requests)} large />
      </div>
      <div className="grid grid-cols-4 divide-x divide-border border-t border-border">
        <Stat label={t('usage.input')} value={formatTokens(totals.inputTokens)} exact={totals.inputTokens} />
        <Stat label={t('usage.cacheRead')} value={formatTokens(totals.cacheReadTokens)} exact={totals.cacheReadTokens} />
        <Stat label={t('usage.cacheWrite')} value={formatTokens(totals.cacheWriteTokens)} exact={totals.cacheWriteTokens} />
        <Stat label={t('usage.output')} value={formatTokens(totals.outputTokens)} exact={totals.outputTokens} />
      </div>
    </div>
  );
}

function Stat({
  label,
  value,
  exact,
  hint,
  large,
}: {
  label: string;
  value: ReactNode;
  exact?: number;
  hint?: string;
  large?: boolean;
}): ReactElement {
  return (
    <div className={cn('flex min-w-0 flex-col gap-0.5 px-3.5', large ? 'py-3' : 'py-2.5')}>
      <span className="truncate text-xs text-secondary" title={hint}>
        {label}
      </span>
      <span
        // 传进来的是组件时，它自己带提示和焦点环：不截断（会裁掉焦点环），也不再加一层 title
        className={cn('font-semibold tabular-nums text-primary', large ? 'text-xl' : 'text-md', typeof value === 'string' && 'truncate')}
        title={typeof value !== 'string' ? undefined : exact !== undefined ? exact.toLocaleString() : hint}
      >
        {value}
      </span>
    </div>
  );
}

/** 柱状图各段：缓存读用浅色强调色，与「命中」的含义对应；未命中输入（含缓存写）用强调色；输出用成功色区分 */
const SEGMENTS = [
  { key: 'uncached', className: 'bg-accent', label: 'usage.legend.uncached', value: (d: TokenFields) => d.inputTokens + d.cacheWriteTokens },
  { key: 'cacheRead', className: 'bg-accent/35', label: 'usage.cacheRead', value: (d: TokenFields) => d.cacheReadTokens },
  { key: 'output', className: 'bg-success', label: 'usage.output', value: (d: TokenFields) => d.outputTokens },
] as const;

function Legend(): ReactElement {
  const t = useT();
  return (
    <span className="flex items-center gap-3 text-xs text-tertiary">
      {SEGMENTS.map((s) => (
        <span key={s.key} className="inline-flex items-center gap-1.5">
          <span className={cn('size-2 rounded-full', s.className)} />
          {t(s.label)}
        </span>
      ))}
    </span>
  );
}

function breakdown(t: ReturnType<typeof useT>, u: TokenFields): string {
  return [
    `${t('usage.input')} ${formatTokens(u.inputTokens)}`,
    `${t('usage.cacheRead')} ${formatTokens(u.cacheReadTokens)}`,
    `${t('usage.cacheWrite')} ${formatTokens(u.cacheWriteTokens)}`,
    `${t('usage.output')} ${formatTokens(u.outputTokens)}`,
  ].join(' · ');
}

function DailyChart({ days }: { days: DayUsage[] }): ReactElement {
  const t = useT();
  const max = Math.max(1, ...days.map((d) => totalTokens(d)));
  const label = (day: string | undefined) => (day ? day.slice(5).replace('-', '/') : '');
  return (
    <div className="flex flex-col gap-1.5 px-3.5 pt-3 pb-2.5">
      <div className="flex items-baseline justify-between text-xs text-tertiary tabular-nums">
        <span>{formatTokens(max)}</span>
      </div>
      <div className="flex h-28 items-end gap-px border-b border-border">
        {days.map((d) => {
          const total = totalTokens(d);
          return (
            <Tooltip
              key={d.day}
              content={
                total
                  ? `${d.day} · ${formatTokens(total)} · ${t('usage.requestCount', { count: d.requests })}\n${breakdown(t, d)}\n${t('usage.cost')} ${costText(t, d.cost)}`
                  : `${d.day} · 0`
              }
              className="whitespace-pre-line"
              delayDuration={0}
            >
              <div className="group flex h-full min-w-0 flex-1 flex-col-reverse hover:bg-subtle">
                {total
                  ? SEGMENTS.map((s) => {
                      const v = s.value(d);
                      return v ? (
                        <div
                          key={s.key}
                          className={cn('w-full transition-opacity duration-fast group-hover:opacity-80', s.className)}
                          style={{ height: `${(v / max) * 100}%` }}
                        />
                      ) : null;
                    })
                  : null}
              </div>
            </Tooltip>
          );
        })}
      </div>
      <div className="flex justify-between text-xs text-tertiary tabular-nums">
        <span>{label(days[0]?.day)}</span>
        {days.length > 2 ? <span>{label(days[Math.floor(days.length / 2)]?.day)}</span> : null}
        <span>{label(days.at(-1)?.day)}</span>
      </div>
    </div>
  );
}

const TH = 'px-2 py-2 text-right font-medium';
const TD = 'px-2 py-2 text-right text-secondary tabular-nums';

export function ModelTable({ rows }: { rows: UsageReport['byModel'] }): ReactElement {
  const t = useT();
  return (
    <table className="w-full table-fixed text-sm">
      <thead>
        <tr className="text-xs text-tertiary">
          <th className="py-2 pr-2 pl-3.5 text-left font-medium">{t('usage.model')}</th>
          <th className={cn(TH, 'w-22')}>{t('usage.total')}</th>
          <th className={cn(TH, 'w-22')}>{t('usage.cost.short')}</th>
          <th className={cn(TH, 'w-24')}>{t('usage.hitRate')}</th>
          <th className={cn(TH, 'w-16')}>{t('usage.output')}</th>
          <th className={cn(TH, 'w-20 pr-3.5')}>{t('usage.requests')}</th>
        </tr>
      </thead>
      <tbody className="divide-y divide-border border-t border-border">
        {rows.map((m) => (
          <tr key={m.model}>
            <td className="truncate py-2 pr-2 pl-3.5 font-mono text-xs text-primary" title={m.model}>
              {m.model}
            </td>
            <td className={TD} title={breakdown(t, m)}>
              {formatTokens(totalTokens(m))}
            </td>
            <td className={TD}>
              <CostValue cost={m.cost} />
            </td>
            <td className={TD}>{formatRate(cacheHitRate(m))}</td>
            <td className={TD}>{formatTokens(m.outputTokens)}</td>
            <td className={cn(TD, 'pr-3.5')}>{m.requests}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function KindTable({ rows }: { rows: UsageReport['byKind'] }): ReactElement {
  const t = useT();
  return (
    <table className="w-full table-fixed text-sm">
      <thead>
        <tr className="text-xs text-tertiary">
          <th className="py-2 pr-2 pl-3.5 text-left font-medium">{t('usage.kind')}</th>
          <th className={cn(TH, 'w-40')}>{t('usage.kind.share')}</th>
          <th className={cn(TH, 'w-22')}>{t('usage.total')}</th>
          <th className={cn(TH, 'w-22')}>{t('usage.cost.short')}</th>
          <th className={cn(TH, 'w-20 pr-3.5')}>{t('usage.requests')}</th>
        </tr>
      </thead>
      <tbody className="divide-y divide-border border-t border-border">
        {withShare(rows).map((k) => (
          <tr key={k.kind}>
            <td className="truncate py-2 pr-2 pl-3.5 text-primary">{t(`usage.kind.${k.kind}`)}</td>
            <td className={TD}>
              <div className="flex items-center gap-2">
                {/* 旁边就是百分比，读屏不用再念一遍进度条 */}
                <Progress aria-hidden value={k.share * 100} className="min-w-0 flex-1" />
                <span className="w-12 shrink-0">{formatShare(k.share)}</span>
              </div>
            </td>
            <td className={TD} title={breakdown(t, k)}>
              {formatTokens(totalTokens(k))}
            </td>
            <td className={TD}>
              <CostValue cost={k.cost} />
            </td>
            <td className={cn(TD, 'pr-3.5')}>{k.requests}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function ConversationRow({ row }: { row: UsageReport['byConversation'][number] }): ReactElement {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [requests, setRequests] = useState<UsageRequestRecord[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const toggle = () => {
    const next = !open;
    setOpen(next);
    if (next && requests === null) {
      setError(null);
      api.usage
        .requests(row.conversationId)
        .then(setRequests)
        .catch((e) => setError(errorMessage(e)));
    }
  };

  const openConversation = () => {
    const app = useApp.getState();
    app.closeSettings();
    app.selectConversation(row.conversationId);
  };

  const title = displayTitle(row.title);
  return (
    <div role="listitem" className="border-t border-border first:border-t-0">
      <button
        type="button"
        aria-expanded={open}
        onClick={toggle}
        className="flex w-full items-center gap-3 px-3.5 py-2 text-left text-sm transition-colors duration-fast hover:bg-subtle focus-visible:bg-subtle focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
      >
        <ChevronRight
          className={cn('size-3.5 shrink-0 text-tertiary transition-transform duration-fast', open && 'rotate-90')}
          strokeWidth={1.75}
        />
        <span className="min-w-0 flex-1 truncate text-primary" title={title}>
          {title}
        </span>
        <span className="w-20 shrink-0 text-right text-xs text-tertiary tabular-nums">{formatTime(row.lastAt)}</span>
        <span className="w-16 shrink-0 text-right text-secondary tabular-nums" title={breakdown(t, row)}>
          {formatTokens(totalTokens(row))}
        </span>
        <span className="w-20 shrink-0 text-right text-secondary tabular-nums">
          <CostValue cost={row.cost} focusable={false} />
        </span>
        <span className="w-16 shrink-0 text-right text-secondary tabular-nums" title={t('usage.hitRate')}>
          {formatRate(cacheHitRate(row))}
        </span>
      </button>
      {open ? (
        <div className="animate-fade-in border-t border-border pb-2">
          {error ? (
            <p role="alert" className="px-3.5 py-2 text-xs text-danger">
              {t('usage.loadFailed')}：{error}
            </p>
          ) : requests === null ? (
            <div className="flex justify-center py-3">
              <Spinner size="sm" />
            </div>
          ) : (
            <RequestTable rows={requests} />
          )}
          <div className="flex items-center justify-between gap-2 px-3.5 pt-1">
            <span className="text-xs text-tertiary">
              {t('usage.requestCount', { count: row.requests })}
              {/* 收起的行是一个按钮，里面的提示键盘够不着，展开后写出来 */}
              {row.cost?.partial ? ` · ${t('usage.cost.partial')}` : null}
            </span>
            <Button size="sm" variant="ghost" icon={<MessageSquare />} onClick={openConversation}>
              {t('usage.openConversation')}
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

export function RequestTable({ rows }: { rows: UsageRequestRecord[] }): ReactElement {
  const t = useT();
  // 列多，表头放不下时换行（英文按词断），不让文字压到隔壁列
  const th = 'px-1.5 py-1.5 text-right align-bottom font-medium';
  const td = 'px-1.5 py-1 text-right text-secondary tabular-nums';
  return (
    <div className="max-h-64 overflow-y-auto">
      <table className="w-full table-fixed text-xs">
        <thead className="sticky top-0 z-10 bg-surface">
          <tr className="text-tertiary">
            <th className={cn(th, 'w-24 pl-3.5 text-left')}>{t('usage.time')}</th>
            <th className={cn(th, 'text-left')}>{t('usage.model')}</th>
            <th className={cn(th, 'w-12')}>{t('usage.input')}</th>
            <th className={cn(th, 'w-14')}>{t('usage.cacheRead')}</th>
            <th className={cn(th, 'w-14')}>{t('usage.cacheWrite')}</th>
            <th className={cn(th, 'w-14')}>{t('usage.output')}</th>
            <th className={cn(th, 'w-18')}>{t('usage.cost.short')}</th>
            <th className={cn(th, 'w-22 pr-3.5')}>{t('usage.hitRate')}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id} className="align-top">
              <td className="py-1 pr-1.5 pl-3.5 text-tertiary tabular-nums">{formatTime(r.createdAt)}</td>
              <td className="px-1.5 py-1 text-secondary">
                <div className="truncate font-mono" title={r.model}>
                  {r.model}
                </div>
                {/* 模型列窄，用途放在下一行，不和模型名抢宽度；对话是多数，不标 */}
                {r.kind === 'chat' ? null : <Badge title={t(`usage.kind.${r.kind}`)}>{t(`usage.kind.${r.kind}`)}</Badge>}
              </td>
              <td className={td}>{formatTokens(r.inputTokens)}</td>
              <td className={td}>{formatTokens(r.cacheReadTokens)}</td>
              <td className={td}>{formatTokens(r.cacheWriteTokens)}</td>
              <td className={td}>{formatTokens(r.outputTokens)}</td>
              <td className={td}>
                <CostValue cost={r.costUsd === undefined ? undefined : { usd: r.costUsd, partial: false }} />
              </td>
              <td className={cn(td, 'pr-3.5')}>{formatRate(cacheHitRate(r))}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

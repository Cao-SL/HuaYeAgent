import { useCallback, useEffect, useRef, useState, type MouseEvent, type ReactElement, type ReactNode } from 'react';
import {
  Ban,
  ChevronDown,
  ChevronRight,
  CircleCheck,
  CircleDashed,
  CircleSlash,
  CircleX,
  ExternalLink,
  GitMerge,
  GitPullRequest,
  RefreshCw,
  SquareTerminal,
  TriangleAlert,
  Wrench,
  type LucideIcon,
} from 'lucide-react';
import {
  Badge,
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
  IconButton,
  Skeleton,
  Switch,
  Tooltip,
  cn,
  toast,
  type BadgeTone,
} from '@huaye/ui';
import type { PrAvailability, PrCheck, PrInfo, PrStatus } from '../../../../shared/api';
import { buildPrFixMessage, canCreatePr, checksSummary, PR_ERROR, type PrErrorCode } from '../../../../shared/pr';
import { api } from '../../lib/api';
import { useApp } from '../../stores/app';
import { useChat } from '../../stores/chat';
import { useT, type MessageKey, type Translator } from '../../i18n';
import { attempt, errMsg, rowClass } from './shared';

const REFRESH_MS = 60_000;
const CONFIRM_MS = 4000;
const MAX_LISTED_CHECKS = 6;

type CheckState = PrCheck['state'];
type MergeMethod = 'squash' | 'merge' | 'rebase';

const METHODS: readonly MergeMethod[] = ['squash', 'merge', 'rebase'];
/** 汇总里的顺序：需要处理的在前 */
const CHECK_ORDER: readonly CheckState[] = ['failure', 'pending', 'cancelled', 'success', 'skipped'];

const CHECK_ICON: Record<CheckState, { icon: LucideIcon; className: string }> = {
  success: { icon: CircleCheck, className: 'text-success' },
  failure: { icon: CircleX, className: 'text-danger' },
  pending: { icon: CircleDashed, className: 'text-warning' },
  cancelled: { icon: Ban, className: 'text-tertiary' },
  skipped: { icon: CircleSlash, className: 'text-tertiary' },
};

const ERROR_TEXT: Record<PrErrorCode, MessageKey> = {
  [PR_ERROR.noGh]: 'pr.noGh',
  [PR_ERROR.noBranch]: 'pr.noBranch',
  [PR_ERROR.timeout]: 'pr.error.timeout',
  [PR_ERROR.onDefaultBranch]: 'pr.error.onDefaultBranch',
  [PR_ERROR.checksNotPassed]: 'pr.error.checksNotPassed',
  [PR_ERROR.autoMergeWouldNotWait]: 'pr.error.autoMergeWouldNotWait',
};

/** 固定代码翻译成当前语言；其余是 gh / git 的原话，原样显示才好查 */
function errorText(t: Translator, e: unknown): string {
  const msg = errMsg(e);
  const key = (ERROR_TEXT as Record<string, MessageKey | undefined>)[msg];
  return key ? t(key) : msg;
}

const openUrl = (url: string): void => void attempt(() => api.system.openExternal(url));

/** 取 PR 状态并保持更新：挂载时、窗口重新获得焦点时、可见期间每分钟一次 */
function usePrStatus(projectId: string, el: HTMLElement | null) {
  const [status, setStatus] = useState<PrStatus | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(false);
  /** 只认最后一次请求：切换项目或刚执行完操作时，早先发出的请求可能后到 */
  const seq = useRef(0);
  const fetchedAt = useRef(0);

  const apply = useCallback((next: PrStatus) => {
    seq.current++;
    fetchedAt.current = Date.now();
    setStatus(next);
    setError(null);
    setLoading(false);
  }, []);

  const refresh = useCallback(async () => {
    const mine = ++seq.current;
    fetchedAt.current = Date.now();
    setLoading(true);
    try {
      const next = await api.pr.status(projectId);
      if (mine === seq.current) apply(next);
    } catch (e) {
      if (mine !== seq.current) return;
      setError(e);
      setLoading(false);
    }
  }, [projectId, apply]);

  useEffect(() => {
    setStatus(null);
    setError(null);
    void refresh();
    return () => {
      // eslint-disable-next-line react-hooks/exhaustive-deps -- seq 是计数器不是节点，清理时就是要改最新值，让在途的请求作废
      seq.current++;
    };
  }, [refresh]);

  useEffect(() => {
    // 面板关掉后组件仍然挂载，看不见时不必反复启动 gh
    const refreshIfVisible = (): void => {
      if (document.visibilityState === 'visible' && (!el || el.offsetParent !== null)) void refresh();
    };
    const timer = setInterval(refreshIfVisible, REFRESH_MS);
    window.addEventListener('focus', refreshIfVisible);
    // 重新打开面板时，隐藏期间没更新过的内容已经过时
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting) && Date.now() - fetchedAt.current >= REFRESH_MS) void refresh();
    });
    if (el) observer.observe(el);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', refreshIfVisible);
      observer.disconnect();
    };
  }, [el, refresh]);

  return { status, error, loading, refresh, apply };
}

/** 当前分支的 PR：标题、检查结果，以及创建、修复、合并。不是 Git 仓库时不显示 */
export function PrCard({
  projectId,
  conversationId,
  onAvailability,
}: {
  projectId: string;
  conversationId?: string;
  /** 告诉外层现在有没有内容可显示；还没取到结果时不调用 */
  onAvailability?: (availability: PrAvailability | 'error') => void;
}): ReactElement | null {
  const t = useT();
  const [el, setEl] = useState<HTMLElement | null>(null);
  const { status, error, loading, refresh, apply } = usePrStatus(projectId, el);
  const [creating, setCreating] = useState(false);

  const availability = status?.availability ?? (error ? 'error' : undefined);
  useEffect(() => {
    if (availability) onAvailability?.(availability);
  }, [availability, onAvailability]);

  if (status?.availability === 'no-repo') return null;
  const pr = status?.pr;

  const create = async (): Promise<void> => {
    setCreating(true);
    try {
      const next = await api.pr.create(projectId);
      apply(next);
      if (next.pr) toast.success(t('pr.created', { number: next.pr.number }));
    } catch (e) {
      toast.error(t('pr.createFailed'), { description: errorText(t, e) });
    } finally {
      setCreating(false);
    }
  };

  const createButton = (
    <Tooltip content={t('pr.createHint')}>
      <Button size="sm" icon={<GitPullRequest />} loading={creating} onClick={() => void create()}>
        {t('pr.create')}
      </Button>
    </Tooltip>
  );

  let body: ReactNode;
  if (!status) {
    body = error ? null : (
      <div className="flex flex-col gap-2">
        <Skeleton className="h-3 w-2/3" />
        <Skeleton className="h-3 w-1/2" />
      </div>
    );
  } else if (status.availability === 'no-gh') {
    body = (
      <Note text={t('pr.noGh')}>
        <Button size="sm" icon={<ExternalLink />} onClick={() => openUrl('https://cli.github.com')}>
          {t('pr.installGh')}
        </Button>
      </Note>
    );
  } else if (status.availability === 'not-logged-in') {
    body = (
      <Note text={t('pr.notLoggedIn')}>
        <Button size="sm" icon={<SquareTerminal />} onClick={() => useApp.getState().openPanel('terminal')}>
          {t('pr.openTerminal')}
        </Button>
      </Note>
    );
  } else if (status.availability === 'not-github') {
    body = <Note text={t('pr.notGithub')} />;
  } else if (pr) {
    // 换了 PR 就重新开始：二次确认、展开状态都不能带到另一个 PR 上
    body = (
      <>
        <PrBody key={pr.url} pr={pr} projectId={projectId} conversationId={conversationId} onStatus={apply} />
        {canCreatePr(status) ? <Note text={t('pr.createAnother')}>{createButton}</Note> : null}
      </>
    );
  } else if (status.branch) {
    body = (
      <Note text={t('pr.none', { branch: status.branch })}>
        {createButton}
      </Note>
    );
  } else {
    body = <Note text={t('pr.noBranch')} />;
  }

  return (
    <section ref={setEl} aria-label={t('pr.title')} className="flex flex-col gap-2 rounded-lg border border-border bg-surface p-3">
      <header className="flex min-w-0 items-center gap-2">
        <GitPullRequest size={16} strokeWidth={1.75} className="shrink-0 text-tertiary" />
        {pr ? (
          <button
            type="button"
            title={pr.title}
            aria-label={`${t('pr.openInBrowser', { number: pr.number })}: ${pr.title}`}
            className="min-w-0 truncate rounded-sm text-left text-sm font-medium text-primary hover:underline focus-visible:outline-2 focus-visible:outline-accent"
            onClick={() => openUrl(pr.url)}
          >
            <span className="text-tertiary">#{pr.number}</span> {pr.title}
          </button>
        ) : (
          <span className="text-sm font-medium text-primary">{t('pr.title')}</span>
        )}
        {pr ? <StateBadge pr={pr} /> : null}
        <IconButton
          className="ml-auto"
          label={t('common.refresh')}
          size="sm"
          icon={<RefreshCw />}
          loading={loading}
          onClick={() => void refresh()}
        />
      </header>
      {error ? (
        <p role="alert" className="selectable text-xs break-words text-danger">
          {t('pr.loadFailed', { error: errorText(t, error) })}
        </p>
      ) : null}
      {body}
    </section>
  );
}

function Note({ text, children }: { text: string; children?: ReactNode }): ReactElement {
  return (
    <div className="flex flex-col items-start gap-2">
      <p className="text-xs break-words text-secondary">{text}</p>
      {children}
    </div>
  );
}

function StateBadge({ pr }: { pr: PrInfo }): ReactElement {
  const t = useT();
  const kind = pr.state === 'open' && pr.draft ? 'draft' : pr.state;
  const tone: Record<typeof kind, BadgeTone> = { open: 'success', draft: 'neutral', merged: 'accent', closed: 'danger' };
  return <Badge tone={tone[kind]}>{t(`pr.state.${kind}`)}</Badge>;
}

function PrBody({
  pr,
  projectId,
  conversationId,
  onStatus,
}: {
  pr: PrInfo;
  projectId: string;
  conversationId?: string;
  onStatus: (s: PrStatus) => void;
}): ReactElement {
  const t = useT();
  const open = pr.state === 'open';
  return (
    <>
      <p className="truncate text-xs text-tertiary" title={t('pr.branches', { branch: pr.branch, base: pr.base })}>
        {t('pr.branches', { branch: pr.branch, base: pr.base })}
      </p>
      {open ? (
        <>
          <Checks checks={pr.checks} />
          {pr.mergeable === 'conflicting' ? (
            <p className="flex items-center gap-1.5 text-xs text-warning">
              <TriangleAlert size={14} strokeWidth={1.75} className="shrink-0" />
              <span className="min-w-0 break-words">{t('pr.conflict', { base: pr.base })}</span>
            </p>
          ) : null}
          {pr.autoMerge ? <p className="text-xs text-secondary">{t('pr.autoMergeOn')}</p> : null}
          <div className="flex flex-wrap items-center gap-2 empty:hidden">
            {conversationId && pr.checks.some((c) => c.state === 'failure') ? (
              <FixButton pr={pr} projectId={projectId} conversationId={conversationId} />
            ) : null}
            <MergeControl pr={pr} projectId={projectId} onStatus={onStatus} />
          </div>
          {conversationId ? <AutoFixSwitch pr={pr} conversationId={conversationId} /> : null}
        </>
      ) : null}
    </>
  );
}

function Checks({ checks }: { checks: PrCheck[] }): ReactElement {
  const t = useT();
  const [expanded, setExpanded] = useState(false);
  if (checks.length === 0) return <p className="text-xs text-tertiary">{t('pr.checks.none')}</p>;

  const sorted = [...checks].sort((a, b) => CHECK_ORDER.indexOf(a.state) - CHECK_ORDER.indexOf(b.state));
  const list = (
    <ul className="flex flex-col">
      {sorted.map((c) => (
        <li key={c.name}>
          <CheckRow check={c} />
        </li>
      ))}
    </ul>
  );
  if (checks.length <= MAX_LISTED_CHECKS) return list;

  const summary = CHECK_ORDER.map((state) => ({ state, count: checks.filter((c) => c.state === state).length }))
    .filter((s) => s.count > 0)
    .map((s) => t(`pr.checks.${s.state}`, { count: s.count }))
    .join(' · ');
  return (
    <div className="flex flex-col">
      <button type="button" aria-expanded={expanded} className={cn(rowClass, 'text-xs text-secondary')} onClick={() => setExpanded((v) => !v)}>
        <ChevronRight
          size={14}
          strokeWidth={1.75}
          className={cn('shrink-0 text-tertiary transition-transform duration-fast', expanded && 'rotate-90')}
        />
        <span className="min-w-0 truncate" title={summary}>
          {summary}
        </span>
      </button>
      {expanded ? list : null}
    </div>
  );
}

function CheckRow({ check }: { check: PrCheck }): ReactElement {
  const t = useT();
  const { icon: Icon, className } = CHECK_ICON[check.state];
  const content = (
    <>
      <Icon size={14} strokeWidth={1.75} className={cn('shrink-0', className)} aria-hidden />
      <span className="min-w-0 flex-1 truncate text-xs" title={check.name}>
        {check.name}
      </span>
      <span className="shrink-0 text-xs text-tertiary">{t(`pr.check.${check.state}`)}</span>
    </>
  );
  const url = check.url;
  return url ? (
    <button type="button" className={rowClass} onClick={() => openUrl(url)}>
      {content}
    </button>
  ) : (
    <div className={cn(rowClass, 'hover:bg-transparent')}>{content}</div>
  );
}

function FixButton({ pr, projectId, conversationId }: { pr: PrInfo; projectId: string; conversationId: string }): ReactElement {
  const t = useT();
  const [sending, setSending] = useState(false);

  const fix = async (): Promise<void> => {
    setSending(true);
    try {
      const failed = await api.pr.failedLogs(projectId);
      if (!failed.length) {
        toast.info(t('pr.fixNothing'));
        return;
      }
      const text = buildPrFixMessage(pr, failed);
      // 模型、权限模式、思考强度都不传：主进程会用会话自己的设置
      const r = await api.chat.send({ conversationId, text });
      if (r.queuedId) useChat.getState().addQueued(conversationId, { id: r.queuedId, text, attachments: [] });
      toast.success(t(r.queuedId ? 'pr.fixQueued' : 'pr.fixSent'));
    } catch (e) {
      toast.error(t('pr.fixFailed'), { description: errorText(t, e) });
    } finally {
      setSending(false);
    }
  };

  return (
    <Button size="sm" variant="primary" icon={<Wrench />} loading={sending} onClick={() => void fix()}>
      {t('pr.fix')}
    </Button>
  );
}

function AutoFixSwitch({ pr, conversationId }: { pr: PrInfo; conversationId: string }): ReactElement {
  const t = useT();
  /** null：还没读到，先禁用，避免点一下反而把已开启的关掉 */
  const [on, setOn] = useState<boolean | null>(null);
  /** 只认最后一次：读取还没返回时用户又点了开关，读到的旧值不能盖掉它 */
  const seq = useRef(0);
  const [unknown, setUnknown] = useState(false);

  useEffect(() => setOn(null), [conversationId]);
  // 多次修不好时主进程会自己关掉，所以每次刷新 PR 都重新读
  useEffect(() => {
    const mine = ++seq.current;
    api.pr
      .autoFix(conversationId)
      .then((v) => {
        if (mine !== seq.current) return;
        setOn(v);
        setUnknown(false);
      })
      // 开关保持禁用，要说明原因，不然看起来像是坏了
      .catch(() => mine === seq.current && setUnknown(true));
  }, [conversationId, pr]);

  const change = async (next: boolean): Promise<void> => {
    seq.current++;
    setOn(next);
    const saved = await attempt(() => api.pr.setAutoFix(conversationId, next), t('pr.autoFixFailed'));
    if (saved === undefined) setOn(!next);
  };

  return (
    <label className="flex items-center gap-3 border-t border-border pt-2">
      <span className="min-w-0 flex-1">
        <span className="block text-xs text-primary">{t('pr.autoFix')}</span>
        <span className="block text-xs text-tertiary">{t(unknown && on === null ? 'pr.autoFixUnknown' : 'pr.autoFixHint')}</span>
      </span>
      <Switch size="sm" aria-label={t('pr.autoFix')} checked={on ?? false} disabled={on === null} onCheckedChange={(v) => void change(v)} />
    </label>
  );
}

/** 全部通过或根本没有检查时是「合并」，否则是「通过后自动合并」；合并不可撤销，点两次才执行 */
function MergeControl({ pr, projectId, onStatus }: { pr: PrInfo; projectId: string; onStatus: (s: PrStatus) => void }): ReactElement | null {
  const t = useT();
  const [method, setMethod] = useState<MergeMethod>('squash');
  const [confirming, setConfirming] = useState(false);
  const [merging, setMerging] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const checks = checksSummary(pr.checks);
  const auto = checks === 'not-passed' || pr.mergeable !== 'mergeable';

  useEffect(() => () => clearTimeout(timer.current), []);
  // 等待确认时检查结果可能刷新，按钮含义随之改变，之前那一下不能算数
  useEffect(() => setConfirming(false), [auto, method]);

  if (pr.draft || pr.mergeable === 'conflicting' || (auto && pr.autoMerge)) return null;

  const click = async (e: MouseEvent): Promise<void> => {
    if (!confirming) {
      setConfirming(true);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setConfirming(false), CONFIRM_MS);
      return;
    }
    // 双击的第二下不是确认
    if (e.detail > 1) return;
    clearTimeout(timer.current);
    setConfirming(false);
    setMerging(true);
    try {
      const next = await api.pr.merge(projectId, { method, number: pr.number, ...(auto ? { auto } : {}) });
      onStatus(next);
      const done = next.pr?.number === pr.number ? next.pr : undefined;
      toast.success(done?.state === 'merged' ? t('pr.merged', { number: pr.number }) : t(done?.autoMerge ? 'pr.autoMergeOn' : 'pr.mergeRequested'));
    } catch (err) {
      toast.error(t('pr.mergeFailed'), { description: errorText(t, err) });
    } finally {
      setMerging(false);
    }
  };

  const label: MessageKey = confirming ? (auto ? 'pr.confirmMergeWhenReady' : 'pr.confirmMerge') : auto ? 'pr.mergeWhenReady' : 'pr.merge';
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1">
      <Button
        size="sm"
        variant={confirming ? 'danger' : auto ? 'secondary' : 'primary'}
        icon={<GitMerge />}
        loading={merging}
        onClick={(e) => void click(e)}
      >
        {t(label)}
      </Button>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <IconButton size="sm" label={t('pr.mergeMethod')} icon={<ChevronDown />} disabled={merging} />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" numberKeys>
          <DropdownMenuLabel>{t('pr.mergeMethod')}</DropdownMenuLabel>
          <DropdownMenuRadioGroup value={method} onValueChange={(v) => setMethod(METHODS.find((m) => m === v) ?? 'squash')}>
            {METHODS.map((m) => (
              <DropdownMenuRadioItem key={m} value={m}>
                {t(`pr.method.${m}`)}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      <span aria-live="polite" className="min-w-0 text-xs break-words text-secondary">
        {confirming ? t(checks === 'none' ? 'pr.confirmHintNoChecks' : 'pr.confirmHint', { method: t(`pr.method.${method}`), base: pr.base }) : null}
      </span>
    </div>
  );
}

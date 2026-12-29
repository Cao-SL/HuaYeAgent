import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import { ArrowDown, FolderTree, MoreHorizontal, PanelLeft, PanelRight, SquarePen, TerminalSquare, Download, Pin, Trash2 } from 'lucide-react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  IconButton,
  Skeleton,
  cn,
  toast,
} from '@huaye/ui';
import type { CanonicalMessage, PermissionMode } from '@huaye/shared';
import { api, isMac, isWin, modKey } from '../../lib/api';
import { noticeSteerDeferred, steerQueued } from '../../lib/steer';
import { displayTitle, formatDuration } from '../../lib/format';
import { useActiveConversation, useApp } from '../../stores/app';
import { indexToolResults, isToolResultMessage, useChat } from '../../stores/chat';
import { deleteConversation } from '../sidebar/Sidebar';
import { ApprovalCard } from './ApprovalCard';
import { Composer, type ComposerHandle, type ComposerValue } from './Composer';
import { ContextMeter } from './ContextMeter';
import { AssistantMessage, LiveAssistant, UserMessage, WorkingIndicator, type BranchControl, type ToolContextInfo } from './Messages';
import type { BranchInfo } from '../../../../shared/api';
import { useModelOptions, type ModelChoice } from './pickers';
import { thinkingLevelOf, thinkingLevelPatch } from '../../lib/thinking';
import { Welcome } from './Welcome';
import { ContextDivider, GoalBar } from './SessionBars';
import { useSession } from '../../stores/session';
import { TodoPanel, useCurrentTodos } from './TodoPanel';
import { useT } from '../../i18n';

const EMPTY: CanonicalMessage[] = [];

/** 新对话的默认模型：设置里的默认值 → 第一个可用模型 */
function useDefaultModel(): ModelChoice {
  const settings = useApp((s) => s.settings);
  const groups = useModelOptions();
  return useMemo(() => {
    const valid = groups.some((g) => g.providerId === settings.defaultProviderId && g.models.some((m) => m.id === settings.defaultModel));
    if (valid) return { providerId: settings.defaultProviderId, model: settings.defaultModel };
    const first = groups[0];
    return first ? { providerId: first.providerId, model: first.models[0]?.id } : {};
  }, [groups, settings.defaultProviderId, settings.defaultModel]);
}

// ───────────────────────────── 标题栏 ─────────────────────────────

function Header({ title, conversationId }: { title: string; conversationId?: string }): ReactElement {
  const collapsed = useApp((s) => s.sidebarCollapsed);
  const panelOpen = useApp((s) => s.panel.open);
  const conv = useActiveConversation();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(title);
  const t = useT();

  const commit = () => {
    setEditing(false);
    const next = draft.trim();
    if (!conv || !next || next === conv.title || next === displayTitle(conv.title)) return;
    void api.conversations.update(conv.id, { title: next }).then((c) => useApp.getState().upsertConversation(c));
  };

  return (
    <header
      className={cn(
        'drag flex h-[52px] shrink-0 items-center gap-1 px-3',
        // macOS 红绿灯 / Windows 标题栏按钮的避让区
        collapsed && isMac && 'pl-[78px]',
        isWin && !panelOpen && 'pr-[140px]',
      )}
    >
      {collapsed && (
        <div className="no-drag flex items-center gap-0.5">
          <IconButton label={t('chat.showSidebar')} shortcut={`${modKey}+B`} icon={<PanelLeft />} size="sm" onClick={() => useApp.getState().toggleSidebar()} />
          <IconButton label={t('common.newChat')} shortcut={`${modKey}+N`} icon={<SquarePen />} size="sm" onClick={() => useApp.getState().newConversation()} />
        </div>
      )}
      <div className="flex min-w-0 flex-1 justify-center">
        {editing ? (
          <input
            autoFocus
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={commit}
            onKeyDown={(e) => {
              if (e.key === 'Enter') commit();
              if (e.key === 'Escape') setEditing(false);
            }}
            className="no-drag h-7 w-full max-w-[360px] rounded-md border border-border bg-surface px-2 text-center text-sm font-medium text-primary outline-none focus:ring-2 focus:ring-accent"
          />
        ) : (
          <button
            type="button"
            disabled={!conversationId}
            onDoubleClick={() => {
              setDraft(title);
              setEditing(true);
            }}
            title={conversationId ? t('chat.doubleClickRename') : undefined}
            className="no-drag max-w-[420px] truncate rounded-md px-2 py-1 text-sm font-medium text-primary"
          >
            {title}
          </button>
        )}
      </div>
      <div className="no-drag flex items-center gap-0.5">
        {conv && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <IconButton label={t('common.more')} icon={<MoreHorizontal />} size="sm" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem
                icon={<Pin />}
                onSelect={() => void api.conversations.update(conv.id, { pinned: !conv.pinned }).then((c) => useApp.getState().upsertConversation(c))}
              >
                {conv.pinned ? t('sidebar.unpin') : t('sidebar.pin')}
              </DropdownMenuItem>
              <DropdownMenuItem
                icon={<Download />}
                onSelect={() => void api.conversations.exportMarkdown(conv.id).then((ok) => ok && toast.success(t('chat.exported')))}
              >
                {t('sidebar.exportMarkdown')}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem danger icon={<Trash2 />} onSelect={() => void deleteConversation(conv)}>
                {t('chat.deleteChat')}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
        <IconButton label={t('panel.files')} icon={<FolderTree />} size="sm" onClick={() => useApp.getState().togglePanel('files')} />
        <IconButton label={t('panel.terminal')} icon={<TerminalSquare />} size="sm" onClick={() => useApp.getState().togglePanel('terminal')} />
        <IconButton
          label={panelOpen ? t('chat.hideWorkspace') : t('chat.showWorkspace')}
          shortcut={`${modKey}+J`}
          icon={<PanelRight />}
          size="sm"
          active={panelOpen}
          onClick={() => useApp.getState().togglePanel()}
        />
      </div>
    </header>
  );
}

// ───────────────────────────── 消息列表 ─────────────────────────────

/**
 * 把分叉点映射到显示切换器的消息：编辑产生的分叉显示在那条用户消息下，
 * 重新生成产生的分叉显示在这一轮回复最后一步的操作栏上。
 */
function placeBranches(
  messages: CanonicalMessage[],
  branches: Record<string, BranchInfo> | undefined,
): Map<string, { anchor: string; info: BranchInfo }> {
  const out = new Map<string, { anchor: string; info: BranchInfo }>();
  if (!branches) return out;
  for (const [anchor, info] of Object.entries(branches)) {
    const start = anchor === '^' ? 0 : messages.findIndex((m) => m.id === anchor) + 1;
    const first = start > 0 || anchor === '^' ? messages[start] : undefined;
    if (!first) continue;
    if (first.role === 'user' && !isToolResultMessage(first)) {
      out.set(first.id, { anchor, info });
      continue;
    }
    let last: CanonicalMessage | undefined;
    for (let i = start; i < messages.length; i++) {
      const m = messages[i]!;
      if (m.role === 'user' && !isToolResultMessage(m)) break;
      if (m.role === 'assistant') last = m;
    }
    if (last) out.set(last.id, { anchor, info });
  }
  return out;
}

function useAutoScroll(dep: unknown) {
  const ref = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const [atBottom, setAtBottom] = useState(true);

  const onScroll = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    const near = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    pinned.current = near;
    setAtBottom(near);
  }, []);

  // 用户往上翻时不打断阅读；贴底时跟随流式输出
  useLayoutEffect(() => {
    const el = ref.current;
    if (el && pinned.current) el.scrollTop = el.scrollHeight;
  }, [dep]);

  const toBottom = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    pinned.current = true;
    el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
  }, []);

  return { ref, onScroll, atBottom, toBottom, pin: () => (pinned.current = true) };
}

function MessageList({
  conversationId,
  messages,
  editingId,
  setEditingId,
  scroll,
  onContinue,
}: {
  conversationId: string;
  messages: CanonicalMessage[];
  editingId: string | null;
  setEditingId(id: string | null): void;
  scroll: ReturnType<typeof useAutoScroll>;
  onContinue(): void;
}): ReactElement {
  const run = useChat((s) => s.runs[conversationId]);
  const durations = useChat((s) => s.durations);
  const loading = useChat((s) => s.loading[conversationId] && !s.messages[conversationId]);
  const results = useMemo(() => indexToolResults(messages), [messages]);
  const branchInfo = useChat((s) => s.branches[conversationId]);
  const placed = useMemo(() => placeBranches(messages, branchInfo), [messages, branchInfo]);
  const branchFor = (id: string): BranchControl | undefined => {
    const p = placed.get(id);
    if (!p) return undefined;
    return {
      ...p.info,
      disabled: !!run,
      onSwitch: (index) => void useChat.getState().switchBranch(conversationId, p.anchor, index).catch((e: Error) => toast.error(e.message)),
    };
  };
  const tools: ToolContextInfo = { results, durations, run };
  const visible = messages.filter((m) => !isToolResultMessage(m));
  // /clear 的起点可能是一条不显示的工具结果，分隔线挂在它之前最后一条可见消息后面
  const start = useSession((s) => s.starts[conversationId]);
  const dividerAfter = useMemo(() => {
    const idx = start ? messages.findIndex((m) => m.id === start) : -1;
    for (let i = idx; i >= 0; i--) if (!isToolResultMessage(messages[i]!)) return messages[i]!.id;
    return null;
  }, [messages, start]);
  const lastAssistantId = [...visible].reverse().find((m) => m.role === 'assistant')?.id;
  const busy = !!run;
  const t = useT();

  // 计时器只为「正在工作」提示刷新
  const [, tick] = useState(0);
  useEffect(() => {
    if (!run) return;
    const timer = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(timer);
  }, [run]);

  const idle = run && !run.live && run.approvals.length === 0 && Object.keys(run.running).length === 0;

  return (
    <div ref={scroll.ref} onScroll={scroll.onScroll} className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto flex w-full max-w-[760px] flex-col gap-5 px-6 pt-4 pb-8">
        {loading && (
          <div className="space-y-4">
            <Skeleton className="ml-auto h-10 w-2/5 rounded-2xl" />
            <Skeleton className="h-4 w-4/5" />
            <Skeleton className="h-4 w-3/5" />
          </div>
        )}
        {visible.map((m, i) => (
          <Fragment key={m.id}>
          {m.role === 'user' ? (
            <UserMessage
              key={m.id}
              message={m}
              conversationId={conversationId}
              editable={!busy}
              editing={editingId === m.id}
              onEditChange={(on) => setEditingId(on ? m.id : null)}
              branch={branchFor(m.id)}
            />
          ) : (
            <AssistantMessage
              key={m.id}
              message={m}
              tools={tools}
              // 一轮里的多步（文本→工具→文本）视觉上是一条回复：步间收紧，操作栏只挂在最后一步
              continuation={visible[i - 1]?.role === 'assistant'}
              showActions={(!busy || m.id !== lastAssistantId) && visible[i + 1]?.role !== 'assistant'}
              branch={branchFor(m.id)}
              onRegenerate={
                !busy && m.id === lastAssistantId
                  ? () => void api.chat.regenerate(conversationId).catch((e: Error) => toast.error(e.message))
                  : undefined
              }
              onContinue={!busy && m.id === lastAssistantId ? onContinue : undefined}
            />
          )}
          {m.id === dividerAfter && <ContextDivider conversationId={conversationId} disabled={busy} />}
          </Fragment>
        ))}
        {run?.compacted && <div className="text-center text-xs text-tertiary">{t('chat.compacted')}</div>}
        {run?.live && <LiveAssistant live={run.live} tools={tools} continuation={visible.at(-1)?.role === 'assistant'} />}
        {run?.approvals.map((a, i) => <ApprovalCard key={a.id} request={a} primary={i === 0} />)}
        {idle && <WorkingIndicator label={t('chat.thinkingFor', { time: formatDuration(Date.now() - run.startedAt) })} />}
      </div>
    </div>
  );
}

// ───────────────────────────── 主视图 ─────────────────────────────

export function ChatView(): ReactElement {
  const conv = useActiveConversation();
  const activeId = useApp((s) => s.activeId);
  const settings = useApp((s) => s.settings);
  const defaults = useDefaultModel();
  const messages = useChat((s) => (activeId ? (s.messages[activeId] ?? EMPTY) : EMPTY));
  const run = useChat((s) => (activeId ? s.runs[activeId] : undefined));
  const queued = useChat((s) => (activeId ? s.queued[activeId] : undefined));
  const returnedCount = useChat((s) => (activeId ? (s.returned[activeId]?.length ?? 0) : 0));
  const composer = useRef<ComposerHandle>(null);
  const plan = useCurrentTodos(messages, run);
  const [editingId, setEditingId] = useState<string | null>(null);
  const t = useT();

  // 草稿会话（尚未创建）的模型与模式
  const [draftModel, setDraftModel] = useState<ModelChoice>({});
  const [draftMode, setDraftMode] = useState<PermissionMode>(settings.defaultMode);

  useEffect(() => {
    if (activeId) void useChat.getState().load(activeId);
    if (activeId) void useSession.getState().load(activeId);
    setEditingId(null);
    if (!activeId) setDraftMode(useApp.getState().settings.defaultMode);
  }, [activeId]);

  const model: ModelChoice = conv?.providerId && conv.model ? { providerId: conv.providerId, model: conv.model } : draftModel.model ? draftModel : defaults;
  const mode = conv?.mode ?? draftMode;

  const liveText = run?.live ? run.live.text.length + run.live.thinking.length + run.live.toolCalls.length : 0;
  const scroll = useAutoScroll(`${messages.length}:${liveText}:${run?.approvals.length ?? 0}:${editingId ?? ''}`);

  const changeModel = (v: Required<ModelChoice>) => {
    // 记住最近使用的模型作为新对话默认值
    void useApp.getState().updateSettings({ defaultProviderId: v.providerId, defaultModel: v.model });
    if (conv) void api.conversations.update(conv.id, v).then((c) => useApp.getState().upsertConversation(c));
    else setDraftModel(v);
  };

  const changeMode = (m: PermissionMode) => {
    if (conv) void api.conversations.update(conv.id, { mode: m }).then((c) => useApp.getState().upsertConversation(c));
    else setDraftMode(m);
  };

  const send = async ({ text, attachments, steer }: ComposerValue): Promise<boolean> => {
    if (!model.providerId || !model.model) {
      toast.error(t('chat.noModel'));
      useApp.getState().openSettings('models');
      return false;
    }
    try {
      let cid = conv?.id;
      if (!cid) {
        const app = useApp.getState();
        const created = await api.conversations.create({
          projectId: app.draftProjectId ?? undefined,
          providerId: model.providerId,
          model: model.model,
          mode,
        });
        app.upsertConversation(created);
        useChat.getState().setMessages(created.id, []);
        app.selectConversation(created.id);
        cid = created.id;
        await useSession.getState().adoptDraftGoal(cid);
      }
      scroll.pin();
      const r = await api.chat.send({ conversationId: cid, text, attachments, providerId: model.providerId, model: model.model, mode, thinking: settings.thinkingEnabled, thinkingEffort: settings.thinkingEffort, ...(steer ? { steer } : {}) });
      if (r.steerDeferred) noticeSteerDeferred();
      if (r.queuedId) useChat.getState().addQueued(cid, { id: r.queuedId, text, attachments });
      return true;
    } catch (e) {
      toast.error((e as Error).message);
      return false;
    }
  };

  const editLast = () => {
    const last = [...messages].reverse().find((m) => m.role === 'user' && !isToolResultMessage(m));
    if (last && !run) setEditingId(last.id);
  };

  const composerEl = (
    <Composer
      ref={composer}
      draftKey={activeId ?? `draft:${useApp.getState().draftProjectId ?? ''}`}
      conversationId={conv?.id}
      running={!!run}
      model={model}
      onModelChange={changeModel}
      mode={mode}
      onModeChange={changeMode}
      thinking={thinkingLevelOf(settings)}
      onThinkingChange={(level) => void useApp.getState().updateSettings(thinkingLevelPatch(level))}
      onSend={send}
      onStop={() => activeId && void api.chat.stop(activeId)}
      onEditLast={editLast}
      queued={queued}
      onUnqueue={(id) => (activeId ? useChat.getState().unqueue(activeId, id) : Promise.resolve(null))}
      onSteer={() => void (activeId && steerQueued(activeId))}
      returnedCount={returnedCount}
      takeReturned={() => (activeId ? useChat.getState().takeReturned(activeId) : [])}
      contextMeter={conv ? <ContextMeter conversation={conv} messages={messages} liveUsage={run?.usage} model={model} /> : null}
    />
  );

  // 让命令面板 / 快捷键能聚焦输入框
  useEffect(() => {
    const focus = () => composer.current?.focus();
    const compose = (e: Event) => {
      if (e instanceof CustomEvent && typeof e.detail === 'string') composer.current?.setText(e.detail);
    };
    window.addEventListener('huaye:focus-composer', focus);
    window.addEventListener('huaye:compose', compose);
    return () => {
      window.removeEventListener('huaye:focus-composer', focus);
      window.removeEventListener('huaye:compose', compose);
    };
  }, []);

  if (!conv) {
    return (
      <>
        <Header title={t('common.newChat')} />
        <GoalBar conversationId={null} />
        <Welcome onPick={(p) => composer.current?.setText(p)} composer={composerEl} />
      </>
    );
  }

  return (
    <>
      <Header title={displayTitle(conv.title)} conversationId={conv.id} />
      <GoalBar conversationId={conv.id} />
      <div className="relative flex min-h-0 flex-1 flex-col">
        <MessageList conversationId={conv.id} messages={messages} editingId={editingId} setEditingId={setEditingId} scroll={scroll}
          onContinue={() => void send({ text: t('runEnd.continueText'), attachments: [] })}
        />
        {!scroll.atBottom && (
          <button
            type="button"
            aria-label={t('chat.scrollToBottom')}
            onClick={scroll.toBottom}
            className="glass absolute bottom-3 left-1/2 flex size-8 -translate-x-1/2 items-center justify-center rounded-full border border-border text-secondary shadow-sm transition-colors hover:text-primary"
          >
            <ArrowDown className="size-4" strokeWidth={1.75} />
          </button>
        )}
      </div>
      <div className="mx-auto w-full max-w-[760px] shrink-0 px-6 pb-4">
        {plan && <TodoPanel todos={plan.todos} goal={plan.goal} running={!!run} />}
        {composerEl}
        <div className="mt-1.5 text-center text-2xs text-tertiary">{t('chat.disclaimer')}</div>
      </div>
    </>
  );
}

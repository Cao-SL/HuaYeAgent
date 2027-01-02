import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import { ArrowDown } from 'lucide-react';
import { Skeleton, toast } from '@huaye/ui';
import type { CanonicalMessage, PermissionMode } from '@huaye/shared';
import { api } from '../../lib/api';
import { registerSender } from '../../lib/send-message';
import { noticeSteerDeferred, steerQueued } from '../../lib/steer';
import { formatDuration } from '../../lib/format';
import { useActiveConversation, useApp, useIsFocusedSide, useScopedConversationId } from '../../stores/app';
import { indexToolResults, isToolResultMessage, isUserTurn, useChat } from '../../stores/chat';
import { useComputer } from '../../stores/computer';
import { placeTurnHooks } from '../../stores/hook-notes';
import { activeResearch } from '../../stores/research';
import { Header } from './Header';
import { useChanges } from '../../stores/changes';
import { ApprovalCard } from './ApprovalCard';
import { Composer, type ComposerHandle, type ComposerValue, type LoopRequest } from './Composer';
import { APPEND_TO_COMPOSER_EVENT, type ComposerAppend } from './composer/append-text';
import { ContextMeter } from './ContextMeter';
import { HookMessage, TurnHookNotes } from './HookNotes';
import { CheckMessage, LiveSources } from './Sources';
import { AssistantMessage, LiveAssistant, UserMessage, WorkingIndicator, type BranchControl } from './Messages';
import type { ToolContextInfo } from './tool-status';
import { useTurnChanges } from './turn-changes-store';
import { useFollowGrowth } from './use-follow-growth';
import { layoutTranscript } from '../../lib/tool-summary';
import { placeTurnChanges } from '../../lib/turn-changes';
import type { BranchInfo } from '../../../../shared/api';
import { useModelOptions, type ModelChoice } from './pickers';
import { ensureResearchable } from './research-availability';
import { thinkingLevelOf, thinkingLevelPatch } from '../../lib/thinking';
import { Welcome } from './Welcome';
import { ContextDivider, GoalBar } from './SessionBars';
import { LoopBar } from './LoopBar';
import { useSession } from '../../stores/session';
import { resolveDraftProject, useWorktreeDraft } from '../../stores/worktree-draft';
import { clearDraftExtraDirs, draftExtraDirs } from '../../stores/extra-dirs';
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
    if (isUserTurn(first)) {
      out.set(first.id, { anchor, info });
      continue;
    }
    let last: CanonicalMessage | undefined;
    for (let i = start; i < messages.length; i++) {
      const m = messages[i]!;
      if (isUserTurn(m)) break;
      if (m.role === 'assistant') last = m;
    }
    if (last) out.set(last.id, { anchor, info });
  }
  return out;
}

/** 离底部不到这么远就算贴着底部，跟随新内容 */
const NEAR_BOTTOM = 80;

function useAutoScroll(dep: unknown) {
  const ref = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const [atBottom, setAtBottom] = useState(true);

  const onScroll = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    const near = el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_BOTTOM;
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
    // 用脚本指定的平滑滚动不受 theme.css 里「减少动态效果」规则的约束，要自己判断
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    el.scrollTo({ top: el.scrollHeight, behavior: reduced ? 'auto' : 'smooth' });
  }, []);

  /** 从目录跳到列表里的一处 */
  const jumpTo = useCallback((target: HTMLElement) => {
    const el = ref.current;
    if (!el) return;
    const bottom = el.scrollHeight - el.clientHeight;
    const to = el.scrollTop + target.getBoundingClientRect().top - el.getBoundingClientRect().top;
    if (to < bottom - NEAR_BOTTOM) {
      // 平滑滚动刚起步时还在底部附近，会被当成贴底，流式输出的下一个字就把列表拉回去了，所以先离开这一段
      pinned.current = false;
      el.scrollTop = Math.min(el.scrollTop, bottom - NEAR_BOTTOM - 1);
      // useFollowGrowth 只在用户操作列表时停下，而目录在列表外面，要替它发一个
      el.dispatchEvent(new WheelEvent('wheel'));
    }
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    target.scrollIntoView({ block: 'start', behavior: reduced ? 'auto' : 'smooth' });
  }, []);

  return { ref, onScroll, atBottom, toBottom, jumpTo, pin: () => (pinned.current = true) };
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
  const failedCalls = useChat((s) => s.failedCalls);
  const reviews = useChat((s) => s.reviews[conversationId]);
  const hookNotes = useChat((s) => s.hookNotes[conversationId]);
  const callHooks = hookNotes?.calls;
  const loading = useChat((s) => s.loading[conversationId] && !s.messages[conversationId]);
  const results = useMemo(() => indexToolResults(messages), [messages]);
  const branchInfo = useChat((s) => s.branches[conversationId]);
  const placed = useMemo(() => placeBranches(messages, branchInfo), [messages, branchInfo]);
  const busy = !!run;
  const branchControls = useMemo(() => {
    const out = new Map<string, BranchControl>();
    for (const [id, p] of placed) {
      out.set(id, {
        ...p.info,
        disabled: busy,
        onSwitch: (index) => void useChat.getState().switchBranch(conversationId, p.anchor, index).catch((e: Error) => toast.error(e.message)),
      });
    }
    return out;
  }, [placed, busy, conversationId]);
  const visible = useMemo(() => messages.filter((m) => !isToolResultMessage(m)), [messages]);

  // 分组只在消息或结果变化时重算；流式输出的每个字都会触发渲染，不能每次都扫一遍历史
  const transcript = useApp((s) => s.transcript);
  const showThinking = transcript !== 'normal';
  const merge = transcript !== 'verbose';
  const layout = useMemo(
    () => layoutTranscript(visible, (id) => results.has(id), { merge, showThinking }),
    [visible, results, merge, showThinking],
  );
  // 已经做完的消息拿不到 run，引用不变，就不会跟着流式输出重渲染
  const settled = useMemo((): ToolContextInfo => ({ results, durations, failed: failedCalls, reviews, hooks: callHooks }), [results, durations, failedCalls, reviews, callHooks]);
  const active: ToolContextInfo = { ...settled, run };
  const turnStart = useMemo(() => visible.findLastIndex((m) => m.role === 'user'), [visible]);

  const live = run?.live;
  const liveText = !!live?.text.trim() || (showThinking && !!live?.thinking);
  // 模型没说话就接着调用工具：并进前面那一组，看起来是同一行摘要在更新
  const joins = live && live.toolCalls.length > 0 && !liveText ? layout.openGroup : null;
  const liveBlank = !!live && !liveText && live.toolCalls.length === 0;

  const turns = useTurnChanges((s) => s.turns[conversationId]);
  const runId = run?.runId;
  // 刷新窗口后可能先拿到改动、后知道还在运行；没结束的这一轮不显示汇总
  const changes = useMemo(() => placeTurnChanges(visible, (turns ?? []).filter((c) => c.runId !== runId)), [visible, turns, runId]);
  const turnHooks = useMemo(() => placeTurnHooks(hookNotes?.turns, runId), [hookNotes?.turns, runId]);
  useEffect(() => {
    if (!busy) void useTurnChanges.getState().refresh(conversationId);
  }, [conversationId, busy]);

  // /clear 的起点可能是一条不显示的工具结果，分隔线挂在它之前最后一条可见消息后面
  const start = useSession((s) => s.starts[conversationId]);
  const dividerAfter = useMemo(() => {
    const idx = start ? messages.findIndex((m) => m.id === start) : -1;
    for (let i = idx; i >= 0; i--) if (!isToolResultMessage(messages[i]!)) return messages[i]!.id;
    return null;
  }, [messages, start]);
  const lastAssistantId = visible.findLast((m) => m.role === 'assistant')?.id;
  // 两侧同时等批准时，Y / A / N 只回应有焦点的一侧
  const focused = useIsFocusedSide();
  const t = useT();

  // 计时器只为「正在工作」提示刷新
  const [, tick] = useState(0);
  useEffect(() => {
    if (!run) return;
    const timer = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(timer);
  }, [run]);

  // 工具在执行时由它自己那一行表示进度；CLI 引擎不报告「开始执行」，只能看有没有等结果的调用
  const toolActive = visible.some((m, i) => i > turnStart && layout.byId.get(m.id)?.unresolved);
  // 不显示思考内容时，思考期间也只有这一行提示
  const idle = run && (!live || liveBlank) && run.approvals.length === 0 && Object.keys(run.running).length === 0 && !toolActive;

  // 小页面的高度要等它自己报告，打开会话或刚画完时会把后面的内容顶出屏幕
  const widgets = useMemo(() => [...results.values()].filter((r) => r.display?.some((d) => d.type === 'widget')).map((r) => r.callId), [results]);
  // 编排的进度块出现和长高时也没有新消息。拼成字符串再比，进度变化时就不用重新订阅
  const orchestrating = useChat((s) =>
    Object.entries(s.orchestrations[conversationId] ?? {})
      .flatMap(([id, o]) => (o.ended ? [] : [`orchestration:${id}`]))
      .join(),
  );
  // 授权卡要等主进程对上程序才出现，比那次调用晚，也没有新消息
  const accessing = useComputer((s) => s.pending[conversationId]?.callId);
  const liveResearch = useChat((s) => s.research[conversationId]);
  // 核对引用的那条消息也在这一轮里，所以从用户的上一句话算起
  const research = useMemo(() => activeResearch(liveResearch, runId, visible.slice(visible.findLastIndex(isUserTurn) + 1)), [liveResearch, runId, visible]);
  // 来源是补进最后一条回复里的，没有新消息，出现时也要跟着滚到底
  const sourced = visible.findLast((m) => m.meta?.sources)?.id;
  const content = useFollowGrowth(
    scroll.ref,
    scroll.atBottom,
    [...(run?.approvals.map((a) => a.id) ?? []), ...[...changes.values()].map((c) => c.runId), ...[...turnHooks.values()].map((h) => `hook:${h.runId}`), ...widgets, ...(orchestrating ? [orchestrating] : []), ...(accessing ? [`access:${accessing}`] : []), ...(research ? [`research:${research.runId}`] : []), ...(sourced ? [`sources:${sourced}`] : [])].join(),
  );

  return (
    <div ref={scroll.ref} onScroll={scroll.onScroll} className="min-h-0 flex-1 overflow-y-auto">
      <div ref={content} className="mx-auto flex w-full max-w-[760px] flex-col gap-5 px-6 pt-4 pb-8 @max-[26rem]/side:px-3">
        {loading && (
          <div className="space-y-4">
            <Skeleton className="ml-auto h-10 w-2/5 rounded-2xl" />
            <Skeleton className="h-4 w-4/5" />
            <Skeleton className="h-4 w-3/5" />
          </div>
        )}
        {visible.map((m, i) => (
          <Fragment key={m.id}>
          {m.meta?.hook ? (
            <HookMessage message={m} />
          ) : m.meta?.check ? (
            <CheckMessage message={m} />
          ) : m.role === 'user' ? (
            <UserMessage
              key={m.id}
              message={m}
              conversationId={conversationId}
              // 循环发的消息不是用户写的；要改那句话就重新开一个循环
              editable={!busy && !m.meta?.loop}
              editing={editingId === m.id}
              onEdit={setEditingId}
              branch={branchControls.get(m.id)}
            />
          ) : (
            <AssistantMessage
              key={m.id}
              message={m}
              conversationId={conversationId}
              layout={layout.byId.get(m.id)!}
              tools={i > turnStart && (layout.byId.get(m.id)!.unresolved || joins === m.id) ? active : settled}
              liveCalls={joins === m.id ? live?.toolCalls : undefined}
              change={changes.get(m.id)}
              // 一轮里的多步（文本→工具→文本）视觉上是一条回复，操作栏只挂在最后一步
              showActions={(!busy || m.id !== lastAssistantId) && visible[i + 1]?.role !== 'assistant'}
              branch={branchControls.get(m.id)}
              onRegenerate={
                !busy && m.id === lastAssistantId
                  ? () => void api.chat.regenerate(conversationId).catch((e: Error) => toast.error(e.message))
                  : undefined
              }
              onContinue={!busy && m.id === lastAssistantId ? onContinue : undefined}
            />
          )}
          {turnHooks.has(m.id) && <TurnHookNotes {...turnHooks.get(m.id)!} />}
          {m.id === dividerAfter && <ContextDivider conversationId={conversationId} disabled={busy} />}
          </Fragment>
        ))}
        {run?.compacted && <div className="text-center text-xs text-tertiary">{t('chat.compacted')}</div>}
        {live && !liveBlank && !joins && (
          <LiveAssistant
            live={live}
            tools={active}
            merge={merge}
            showThinking={showThinking}
            continuation={visible.some((m, i) => i > turnStart && !layout.byId.get(m.id)?.blank)}
          />
        )}
        {research && <LiveSources {...research} />}
        {run?.approvals.map((a, i) => <ApprovalCard key={a.id} request={a} primary={i === 0 && focused} />)}
        {idle && <WorkingIndicator label={t('chat.thinkingFor', { time: formatDuration(Date.now() - run.startedAt) })} />}
      </div>
    </div>
  );
}

// ───────────────────────────── 主视图 ─────────────────────────────

export function ChatView(): ReactElement {
  const conv = useActiveConversation();
  // 这个对话区自己的会话，分屏时不一定是全局的当前会话
  const activeId = useScopedConversationId();
  const focused = useIsFocusedSide();
  const onScreen = useApp((s) => !s.splitSingle) || focused;
  const settings = useApp((s) => s.settings);
  const draftProjectId = useApp((s) => s.draftProjectId);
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
    if (activeId) useChanges.getState().refresh(activeId);
  }, [activeId]);

  // 正看着的会话不算未读：打开时、以及它在眼前跑完时都标回已读
  const unread = conv?.unread;
  useEffect(() => {
    if (!activeId || !unread || !onScreen) return;
    const mark = (): void => {
      if (document.hasFocus()) void api.conversations.setUnread(activeId, false).then((c) => useApp.getState().upsertConversation(c));
    };
    mark();
    window.addEventListener('focus', mark);
    return () => window.removeEventListener('focus', mark);
  }, [activeId, unread, onScreen]);

  const model: ModelChoice = conv?.providerId && conv.model ? { providerId: conv.providerId, model: conv.model } : draftModel.model ? draftModel : defaults;
  const mode = conv?.mode ?? draftMode;

  const liveText = run?.live ? run.live.text.length + run.live.thinking.length + run.live.toolCalls.length : 0;
  // /clear 只在末尾加一条分隔线，消息数不变：不算进来的话它会停在输入框后面看不到
  const contextStart = useSession((s) => (activeId ? s.starts[activeId] : undefined));
  const scroll = useAutoScroll(`${messages.length}:${liveText}:${run?.approvals.length ?? 0}:${editingId ?? ''}:${contextStart ?? ''}`);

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

  const hasModel = (): boolean => {
    if (model.providerId && model.model) return true;
    toast.error(t('chat.noModel'));
    useApp.getState().openSettings('models');
    return false;
  };

  /** 草稿到发出第一句话时才创建会话 */
  const ensureConversation = async (text: string): Promise<string> => {
    if (conv) return conv.id;
    const app = useApp.getState();
    const draftProject = app.draftProjectId;
    const created = await api.conversations.create({
      projectId: await resolveDraftProject(draftProject, text),
      providerId: model.providerId,
      model: model.model,
      mode,
      extraDirs: draftExtraDirs(draftProject),
    });
    clearDraftExtraDirs(draftProject);
    if (draftProject) useWorktreeDraft.getState().setEnabled(draftProject, false);
    app.upsertConversation(created);
    useChat.getState().setMessages(created.id, []);
    app.selectConversation(created.id);
    await useSession.getState().adoptDraftGoal(created.id);
    return created.id;
  };

  const send = async ({ text, attachments, steer, research }: ComposerValue): Promise<boolean> => {
    if (!hasModel()) return false;
    try {
      // 在创建会话之前查，发不出去时不留下空会话
      if (research && !(await ensureResearchable(model))) return false;
      const cid = await ensureConversation(text);
      scroll.pin();
      const r = await api.chat.send({ conversationId: cid, text, attachments, providerId: model.providerId, model: model.model, mode, thinking: settings.thinkingEnabled, thinkingEffort: settings.thinkingEffort, ...(steer ? { steer } : {}), ...(research ? { research } : {}) });
      if (r.steerDeferred) noticeSteerDeferred();
      if (r.queuedId) useChat.getState().addQueued(cid, { id: r.queuedId, text, attachments, ...(research ? { research } : {}) });
      return true;
    } catch (e) {
      toast.error((e as Error).message);
      return false;
    }
  };

  /** 第一轮由主进程发起，那条消息经事件到达，这里不发送 */
  const startLoop = async ({ intervalMs, prompt }: LoopRequest): Promise<boolean> => {
    if (!hasModel()) return false;
    try {
      const conversationId = await ensureConversation(prompt);
      scroll.pin();
      await api.loops.start({ conversationId, prompt, intervalMs, thinking: settings.thinkingEnabled, thinkingEffort: settings.thinkingEffort });
      return true;
    } catch (e) {
      toast.error((e as Error).message);
      return false;
    }
  };

  const editLast = () => {
    const last = messages.findLast(isUserTurn);
    if (last && !last.meta?.loop && !run) setEditingId(last.id);
  };

  const composerEl = (
    <Composer
      ref={composer}
      draftKey={activeId ?? `draft:${draftProjectId ?? ''}`}
      conversationId={conv?.id}
      running={!!run}
      model={model}
      onModelChange={changeModel}
      mode={mode}
      onModeChange={changeMode}
      thinking={thinkingLevelOf(settings)}
      onThinkingChange={(level) => void useApp.getState().updateSettings(thinkingLevelPatch(level))}
      onSend={send}
      onStartLoop={startLoop}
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

  // 改动面板、审查卡片要替用户发消息：交给这里的 send，与在输入框里按发送一致
  const sendRef = useRef(send);
  sendRef.current = send;
  const senderId = conv?.id ?? null;
  useEffect(() => registerSender(senderId, (text) => sendRef.current({ text, attachments: [] })), [senderId]);

  // 让命令面板 / 快捷键能聚焦输入框
  useEffect(() => {
    if (!focused) return;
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
  }, [focused]);

  // 小页面里的 sendPrompt：按会话认，不看这一侧有没有焦点
  useEffect(() => {
    const append = (e: Event) => {
      if (!(e instanceof CustomEvent)) return;
      const { conversationId, text } = (e as CustomEvent<ComposerAppend>).detail;
      if (conversationId === activeId) composer.current?.appendText(text);
    };
    window.addEventListener(APPEND_TO_COMPOSER_EVENT, append);
    return () => window.removeEventListener(APPEND_TO_COMPOSER_EVENT, append);
  }, [activeId]);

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
      <Header conv={conv} transcript={{ list: scroll.ref, jumpTo: scroll.jumpTo }} />
      <GoalBar conversationId={conv.id} />
      <LoopBar conversationId={conv.id} />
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
      <div className="mx-auto w-full max-w-[760px] shrink-0 px-6 pb-4 @max-[26rem]/side:px-3">
        {plan && <TodoPanel todos={plan.todos} goal={plan.goal} running={!!run} />}
        {composerEl}
        <div className="mt-1.5 text-center text-2xs text-tertiary">{t('chat.disclaimer')}</div>
      </div>
    </>
  );
}

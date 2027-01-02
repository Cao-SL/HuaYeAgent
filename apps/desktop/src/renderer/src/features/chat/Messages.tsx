import { memo, useState, type ReactElement } from 'react';
import {
  AlertCircle,
  Brain,
  Check,
  ChevronLeft,
  ChevronRight,
  CircleStop,
  Copy,
  FileText,
  Pause,
  Pencil,
  Play,
  RefreshCw,
  Repeat,
  Settings2,
  Telescope,
  TriangleAlert,
  Zap,
} from 'lucide-react';
import { Button, IconButton, Markdown, Textarea, ZoomableImage, copyText, cn, toast } from '@huaye/ui';
import type { CanonicalMessage, ContentBlock, RunEndInfo, ToolCallBlock } from '@huaye/shared';
import { messageText } from '@huaye/shared';
import { api, assetUrl } from '../../lib/api';
import { formatTokens } from '../../lib/format';
import type { MessageLayout } from '../../lib/tool-summary';
import type { TurnChange } from '../../lib/turn-changes';
import { useApp } from '../../stores/app';
import type { LiveMessage } from '../../stores/chat';
import { Sources } from './Sources';
import { ToolGroup } from './ToolGroup';
import { TurnSummary } from './TurnSummary';
import { useExpanded } from './expanded';
import type { ToolContextInfo } from './tool-status';
import { DisplayBlocks } from './DisplayBlocks';
import { EngineBadge } from './EngineBadge';
import { openLink } from '../../lib/open-link';
import { useT } from '../../i18n';

const onLinkClick = (href: string): void => void openLink(href);

function mediaSrc(b: Extract<ContentBlock, { type: 'image' }>): string | undefined {
  if (b.source.kind === 'asset') return assetUrl(b.source.assetId);
  if (b.source.kind === 'url') return b.source.url;
  return `data:${b.mimeType};base64,${b.source.data}`;
}

function CopyButton({ text }: { text: string }): ReactElement {
  const [done, setDone] = useState(false);
  const t = useT();
  return (
    <IconButton
      size="xs"
      label={done ? t('common.copied') : t('common.copy')}
      icon={done ? <Check /> : <Copy />}
      onClick={() => {
        void copyText(text).then(() => {
          setDone(true);
          setTimeout(() => setDone(false), 1200);
        });
      }}
    />
  );
}

/** 分叉点的版本切换（‹ 2/3 ›）。有多个版本时常驻显示，否则用户发现不了旧回复还在 */
export interface BranchControl {
  count: number;
  active: number;
  disabled?: boolean;
  onSwitch(index: number): void;
}

function BranchSwitcher({ branch }: { branch: BranchControl }): ReactElement {
  const t = useT();
  return (
    <span className="flex items-center text-xs text-tertiary tabular-nums opacity-100" aria-label={t('message.versions')}>
      <IconButton
        size="xs"
        label={t('message.prevVersion')}
        icon={<ChevronLeft />}
        disabled={branch.disabled || branch.active === 0}
        onClick={() => branch.onSwitch(branch.active - 1)}
      />
      <span className="min-w-8 text-center">
        {branch.active + 1}/{branch.count}
      </span>
      <IconButton
        size="xs"
        label={t('message.nextVersion')}
        icon={<ChevronRight />}
        disabled={branch.disabled || branch.active >= branch.count - 1}
        onClick={() => branch.onSwitch(branch.active + 1)}
      />
    </span>
  );
}

// ───────────────────────────── 用户消息 ─────────────────────────────

export const UserMessage = memo(function UserMessage({
  message,
  conversationId,
  editable,
  editing,
  onEdit,
  branch,
}: {
  message: CanonicalMessage;
  conversationId: string;
  editable: boolean;
  editing: boolean;
  /** 传稳定的函数：每次渲染都换新的会让 memo 失效 */
  onEdit(messageId: string | null): void;
  branch?: BranchControl;
}): ReactElement {
  const text = messageText(message);
  const [draft, setDraft] = useState(text);
  const t = useT();
  const images = message.content.filter(
    (b): b is Extract<ContentBlock, { type: 'image' }> => b.type === 'image',
  );
  const files = message.content.filter(
    (b): b is Extract<ContentBlock, { type: 'file' }> => b.type === 'file',
  );
  // 粘贴的文本文件以 <file> 标签内联，展示时折叠为文件卡片。
  // 读不出内容的 Word / Excel 既有原文件、又有一段同名的说明，下面只显示一张卡片
  const inlineFiles = [...text.matchAll(/<file name="([^"]+)">/g)].map((m) => m[1]!);
  const visibleText = text.replace(/<file name="[^"]+">[\s\S]*?<\/file>\n?/g, '').trim();

  const submit = () => {
    const next = draft.trim();
    if (!next) return;
    onEdit(null);
    void api.chat.editAndResend(conversationId, message.id, next).catch((e: Error) => toast.error(e.message));
  };

  if (editing) {
    return (
      <div className="msg-in ml-auto w-full max-w-[85%]">
        <div className="rounded-2xl border border-border bg-surface p-2 focus-within:ring-2 focus-within:ring-accent">
          <Textarea
            autoFocus
            autoResize
            maxHeight={320}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                submit();
              }
              if (e.key === 'Escape') onEdit(null);
            }}
            className="border-0 bg-transparent text-md shadow-none focus-visible:ring-0"
          />
          <div className="flex justify-end gap-2 pt-1">
            <Button size="sm" variant="ghost" onClick={() => onEdit(null)}>
              {t('common.cancel')}
            </Button>
            <Button size="sm" variant="primary" onClick={submit}>
              {t('composer.send')}
            </Button>
          </div>
        </div>
        <div className="mt-1 pr-1 text-right text-xs text-tertiary">{t('message.editHint')}</div>
      </div>
    );
  }

  return (
    <div className="msg-in group flex flex-col items-end gap-1.5">
      {(images.length > 0 || files.length > 0 || inlineFiles.length > 0) && (
        <div className="flex max-w-[85%] flex-wrap justify-end gap-2">
          {images.map((b, i) => (
            <ZoomableImage
              key={i}
              src={mediaSrc(b)}
              alt={t('message.attachedImage')}
              className="h-28 max-w-56 rounded-xl border border-border object-cover"
            />
          ))}
          {[...files.map((f) => f.name), ...inlineFiles.filter((n) => !files.some((f) => f.name === n))].map((name, i) => (
            <div
              key={i}
              className="flex h-10 items-center gap-2 rounded-xl border border-border bg-surface px-3 text-sm text-secondary"
            >
              <FileText className="size-4 text-accent" strokeWidth={1.75} />
              <span className="max-w-48 truncate" title={name}>
                {name}
              </span>
            </div>
          ))}
        </div>
      )}
      {visibleText && (
        <div className="selectable max-w-[85%] rounded-2xl bg-muted px-4 py-2.5 text-md whitespace-pre-wrap break-words text-primary">
          {visibleText}
        </div>
      )}
      <div className="flex h-6 items-center gap-0.5">
        {branch && <BranchSwitcher branch={branch} />}
        <span className="flex items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
          <CopyButton text={visibleText} />
          {editable && (
            <IconButton
              size="xs"
              label={t('message.editResend')}
              icon={<Pencil />}
              onClick={() => {
                setDraft(visibleText);
                onEdit(message.id);
              }}
            />
          )}
        </span>
        {message.meta?.research && (
          <span className="flex items-center gap-1 pr-1 text-xs text-tertiary">
            <Telescope className="size-3 shrink-0" strokeWidth={1.75} aria-hidden />
            {t('research.label')}
          </span>
        )}
        {message.meta?.loop && (
          <span className="flex items-center gap-1 pr-1 text-xs text-tertiary">
            <Repeat className="size-3 shrink-0" strokeWidth={1.75} aria-hidden />
            {t('loop.round', { round: message.meta.loop.round })}
          </span>
        )}
      </div>
    </div>
  );
});

// ───────────────────────────── 助手消息 ─────────────────────────────

/** 思考内容。只在「带思考」和「详细」下出现，既然选了要看就默认展开，太长可以收起 */
function Thinking({ id, text, live }: { id: string; text: string; live?: boolean }): ReactElement {
  const [open, toggle] = useExpanded(`thinking:${id}`, true);
  const t = useT();
  return (
    <div className="mb-2">
      <button
        type="button"
        onClick={toggle}
        aria-expanded={open}
        className="flex items-center gap-1.5 rounded-md py-0.5 text-sm text-tertiary outline-none transition-colors hover:text-secondary focus-visible:ring-2 focus-visible:ring-accent"
      >
        <Brain className={cn('size-3.5', live && 'pulse-dot text-accent')} strokeWidth={1.75} />
        {live ? t('message.thinking') : t('message.thoughts')}
        <ChevronRight
          className={cn('size-3.5 transition-transform duration-fast', open && 'rotate-90')}
          strokeWidth={1.75}
        />
      </button>
      {open ? (
        <div className="selectable mt-1 border-l-2 border-border pl-3 text-sm leading-relaxed break-words whitespace-pre-wrap text-secondary">
          {text}
        </div>
      ) : (
        live && (
          <div className="fade-bottom mt-1 line-clamp-2 border-l-2 border-border pl-3 text-sm text-tertiary">
            {text.slice(-300)}
          </div>
        )
      )}
    </div>
  );
}

function ErrorCard({ error, onRetry, onContinue }: { error: string; onRetry?: () => void; onContinue?: () => void }): ReactElement {
  // 匹配主进程 / provider 返回的错误原文（可能是中文），据此把次按钮换成「检查 API Key」
  const authLike = /key|401|403|认证|无效|unauthor|permission/i.test(error);
  const t = useT();
  return (
    <div className="msg-in my-2 flex gap-3 rounded-xl border border-border bg-danger-soft px-4 py-3">
      <AlertCircle className="mt-0.5 size-4 shrink-0 text-danger" strokeWidth={1.75} />
      <div className="min-w-0 flex-1">
        <div className="selectable text-sm break-words text-primary">{error}</div>
        <div className="mt-2 flex gap-2">
          {onRetry && (
            <Button size="sm" variant="secondary" icon={<RefreshCw className="size-3.5" />} onClick={onRetry}>
              {t('common.retry')}
            </Button>
          )}
          {onContinue && (
            <Button size="sm" variant="secondary" icon={<Play className="size-3.5" />} onClick={onContinue}>
              {t('runEnd.continue')}
            </Button>
          )}
          <Button
            size="sm"
            variant="ghost"
            icon={<Settings2 className="size-3.5" />}
            onClick={() => useApp.getState().openSettings('models')}
          >
            {authLike ? t('message.checkKey') : t('message.modelSettings')}
          </Button>
        </div>
      </div>
    </div>
  );
}

/**
 * 一轮结束的原因。正常完成只是一行安静的小字；步数上限、回复不完整、已停止给出原因和「继续」，
 * 避免运行停下来却看不出是做完了还是半途而废。出错由 ErrorCard 负责，这里不重复。
 */
function RunEndNotice({ info, onContinue }: { info: RunEndInfo; onContinue?: () => void }): ReactElement | null {
  const t = useT();
  if (info.reason === 'error') return null;
  if (info.reason === 'done') {
    return (
      <span className="flex shrink-0 items-center gap-1 text-xs text-tertiary">
        <Check className="size-3.5" strokeWidth={1.75} />
        {info.steps > 1 ? t('runEnd.doneSteps', { steps: info.steps }) : t('runEnd.done')}
      </span>
    );
  }
  const warn = info.reason !== 'cancelled';
  const Icon = info.reason === 'max_steps' ? Pause : info.reason === 'cancelled' ? CircleStop : TriangleAlert;
  const label =
    info.reason === 'max_steps'
      ? t('runEnd.maxSteps', { steps: info.steps })
      : info.reason === 'cancelled'
        ? t('runEnd.cancelled')
        : t('runEnd.incomplete');
  return (
    <div className="msg-in mt-1 flex min-h-6 items-center gap-2 text-xs">
      <Icon className={cn('size-3.5 shrink-0', warn ? 'text-warning' : 'text-tertiary')} strokeWidth={1.75} />
      {/* 具体原因（截断 / 断流 / 内容策略）来自 agent-core，放在悬停提示里，正文保持简短 */}
      <span className={cn('min-w-0', warn ? 'text-secondary' : 'text-tertiary')} title={info.error}>
        {label}
      </span>
      {onContinue && (
        <Button size="sm" variant="ghost" icon={<Play className="size-3.5" />} onClick={onContinue}>
          {t('runEnd.continue')}
        </Button>
      )}
    </div>
  );
}

export const AssistantMessage = memo(function AssistantMessage({
  message,
  conversationId,
  layout,
  tools,
  liveCalls,
  change,
  showActions,
  onRegenerate,
  onContinue,
  branch,
}: {
  message: CanonicalMessage;
  conversationId: string;
  layout: MessageLayout;
  tools: ToolContextInfo;
  /** 正在流式输出、接着并进末尾那组的调用 */
  liveCalls?: ToolCallBlock[];
  /** 这一轮的改动合计，只给一轮的最后一条 */
  change?: TurnChange;
  showActions: boolean;
  onRegenerate?: () => void;
  /** 只给最新一轮：老的轮次「继续」没有意义 */
  onContinue?: () => void;
  branch?: BranchControl;
}): ReactElement | null {
  const text = messageText(message);
  const calls = message.content.filter((b) => b.type === 'tool_call');
  const media = message.content.filter((b) => b.type === 'media_output');
  const usage = message.meta?.usage;
  const model = message.meta?.model;
  const runEnd = message.meta?.runEnd;
  const saved = message.meta?.sources;
  // 停止或出错时多半还没开始读，这时说「没有读取网页」只是添乱；正常写完却没有来源才值得说
  const sources = saved && (saved.sources.length > 0 || runEnd?.reason === 'done') ? saved : undefined;
  const t = useT();
  const actions = showActions && (text || calls.length > 0);
  // 空的 div 也会占一份行距
  if (layout.blank && !actions && !change && !sources) return null;

  return (
    <div className={cn('group', layout.continuation && '-mt-3')}>
      {layout.thinking && <Thinking id={message.id} text={layout.thinking} />}
      {layout.items.map((item, i) =>
        item.kind === 'text' ? (
          <div key={item.key} className="selectable text-md text-primary">
            <Markdown content={item.text} onLinkClick={onLinkClick} />
          </div>
        ) : (
          <ToolGroup
            key={item.key}
            calls={liveCalls && i === layout.items.length - 1 ? [...item.calls, ...liveCalls] : item.calls}
            tools={tools}
          />
        ),
      )}
      {media.length > 0 && (
        <DisplayBlocks
          blocks={media.map((b) => (b.type === 'media_output' ? b : null)).filter((b) => b !== null)}
        />
      )}
      {message.meta?.error && <ErrorCard error={message.meta.error} onRetry={onRegenerate} onContinue={onContinue} />}
      {message.meta?.interrupted && (
        <div className="my-1 flex items-center gap-1 text-xs text-tertiary">
          <Zap className="size-3" strokeWidth={1.75} />
          {t('message.interrupted')}
        </div>
      )}
      {message.meta?.stopReason === 'max_tokens' && runEnd?.reason !== 'incomplete' && (
        <div className="my-1 text-xs text-warning">{t('message.truncated')}</div>
      )}
      {sources && <Sources id={message.id} summary={sources} />}
      {change && <TurnSummary conversationId={conversationId} change={change} />}
      {runEnd && runEnd.reason !== 'done' && <RunEndNotice info={runEnd} onContinue={onContinue} />}
      {(actions || runEnd?.reason === 'done') && (
        <div className="mt-1 flex h-6 items-center gap-0.5">
          {runEnd?.reason === 'done' && <RunEndNotice info={runEnd} />}
          {actions && branch && <BranchSwitcher branch={branch} />}
          <span className={cn('flex items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100', !actions && 'hidden', runEnd?.reason === 'done' && 'ml-2')}>
            {text && <CopyButton text={text} />}
            {onRegenerate && (
              <IconButton size="xs" label={t('message.regenerate')} icon={<RefreshCw />} onClick={onRegenerate} />
            )}
            {(model || usage) && (
              <span className="ml-2 text-xs text-tertiary">
                {model}
                {usage &&
                  ` · ${formatTokens(usage.inputTokens + (usage.cacheReadTokens ?? 0))} → ${formatTokens(usage.outputTokens)} tokens`}
              </span>
            )}
            <EngineBadge meta={message.meta} />
          </span>
        </div>
      )}
    </div>
  );
});

/** 正在流式输出的回复。merge 为 false 时每个调用单独一行 */
export function LiveAssistant({
  live,
  tools,
  merge,
  showThinking,
  continuation,
}: {
  live: LiveMessage;
  tools: ToolContextInfo;
  merge: boolean;
  showThinking: boolean;
  continuation: boolean;
}): ReactElement {
  const streaming = live.toolCalls.length === 0;
  const groups = merge ? [live.toolCalls] : live.toolCalls.map((c) => [c]);
  return (
    <div className={cn(continuation && '-mt-3')}>
      {showThinking && live.thinking && <Thinking id={live.id} text={live.thinking} live={!live.text && streaming} />}
      {live.text && (
        <div className={cn('selectable text-md text-primary', streaming && 'stream-caret')}>
          <Markdown content={live.text} streaming onLinkClick={onLinkClick} />
        </div>
      )}
      {groups.map((g) => g[0] && <ToolGroup key={g[0].id} calls={g} tools={tools} />)}
    </div>
  );
}

export function WorkingIndicator({ label }: { label: string }): ReactElement {
  return (
    <div className="msg-in flex items-center gap-2 py-1 text-sm text-tertiary">
      <span className="flex gap-1">
        {[0, 1, 2].map((i) => (
          <span
            key={i}
            className="pulse-dot size-1.5 rounded-full bg-accent"
            style={{ animationDelay: `${i * 160}ms` }}
          />
        ))}
      </span>
      {label}
    </div>
  );
}

export { ErrorCard };

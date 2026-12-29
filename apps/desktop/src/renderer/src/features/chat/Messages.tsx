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
  Settings2,
  TriangleAlert,
  Zap,
} from 'lucide-react';
import { Button, IconButton, Markdown, Textarea, ZoomableImage, copyText, cn, toast } from '@huaye/ui';
import type { CanonicalMessage, ContentBlock, RunEndInfo, ToolResultBlock } from '@huaye/shared';
import { messageText } from '@huaye/shared';
import { api, assetUrl } from '../../lib/api';
import { formatTokens } from '../../lib/format';
import { useApp } from '../../stores/app';
import type { LiveMessage, LiveRun } from '../../stores/chat';
import { ToolCallItem, type ToolStatus } from './ToolCallItem';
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
  onEditChange,
  branch,
}: {
  message: CanonicalMessage;
  conversationId: string;
  editable: boolean;
  editing: boolean;
  onEditChange(editing: boolean): void;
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
  // 粘贴的文本文件以 <file> 标签内联，展示时折叠为文件卡片
  const inlineFiles = [...text.matchAll(/<file name="([^"]+)">/g)].map((m) => m[1]!);
  const visibleText = text.replace(/<file name="[^"]+">[\s\S]*?<\/file>\n?/g, '').trim();

  const submit = () => {
    const next = draft.trim();
    if (!next) return;
    onEditChange(false);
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
              if (e.key === 'Escape') onEditChange(false);
            }}
            className="border-0 bg-transparent text-md shadow-none focus-visible:ring-0"
          />
          <div className="flex justify-end gap-2 pt-1">
            <Button size="sm" variant="ghost" onClick={() => onEditChange(false)}>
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
          {[...files.map((f) => f.name), ...inlineFiles].map((name) => (
            <div
              key={name}
              className="flex h-10 items-center gap-2 rounded-xl border border-border bg-surface px-3 text-sm text-secondary"
            >
              <FileText className="size-4 text-accent" strokeWidth={1.75} />
              <span className="max-w-48 truncate">{name}</span>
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
        <span className="flex items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100">
          <CopyButton text={visibleText} />
          {editable && (
            <IconButton
              size="xs"
              label={t('message.editResend')}
              icon={<Pencil />}
              onClick={() => {
                setDraft(visibleText);
                onEditChange(true);
              }}
            />
          )}
        </span>
      </div>
    </div>
  );
});

// ───────────────────────────── 助手消息 ─────────────────────────────

function Thinking({ text, live }: { text: string; live?: boolean }): ReactElement {
  const [open, setOpen] = useState(false);
  const t = useT();
  return (
    <div className="mb-2">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        className="flex items-center gap-1.5 rounded-md py-0.5 text-sm text-tertiary transition-colors hover:text-secondary"
      >
        <Brain className={cn('size-3.5', live && 'pulse-dot text-accent')} strokeWidth={1.75} />
        {live ? t('message.thinking') : t('message.thoughts')}
        <ChevronRight
          className={cn('size-3.5 transition-transform duration-fast', open && 'rotate-90')}
          strokeWidth={1.75}
        />
      </button>
      {open ? (
        <div className="selectable mt-1 border-l-2 border-border pl-3 text-sm leading-relaxed whitespace-pre-wrap text-secondary">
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

export interface ToolContextInfo {
  results: Map<string, ToolResultBlock>;
  durations: Record<string, number>;
  run?: LiveRun;
}

function toolStatus(callId: string, ctx: ToolContextInfo): ToolStatus {
  const r = ctx.results.get(callId);
  if (r) return r.isError ? 'error' : 'done';
  if (ctx.run?.approvals.some((a) => a.callId === callId)) return 'waiting';
  if (ctx.run?.running[callId]) return 'running';
  return ctx.run ? 'pending' : 'error';
}

export const AssistantMessage = memo(function AssistantMessage({
  message,
  tools,
  showActions,
  continuation,
  onRegenerate,
  onContinue,
  branch,
}: {
  message: CanonicalMessage;
  tools: ToolContextInfo;
  showActions: boolean;
  continuation?: boolean;
  onRegenerate?: () => void;
  /** 只给最新一轮：老的轮次「继续」没有意义 */
  onContinue?: () => void;
  branch?: BranchControl;
}): ReactElement {
  const text = messageText(message);
  const thinking = message.content
    .filter((b) => b.type === 'thinking')
    .map((b) => (b.type === 'thinking' ? b.text : ''))
    .join('\n')
    .trim();
  const calls = message.content.filter((b) => b.type === 'tool_call');
  const media = message.content.filter((b) => b.type === 'media_output');
  const usage = message.meta?.usage;
  const model = message.meta?.model;
  const runEnd = message.meta?.runEnd;
  const t = useT();
  const actions = showActions && (text || calls.length > 0);

  return (
    <div className={cn('group', continuation && '-mt-3')}>
      {thinking && <Thinking text={thinking} />}
      {message.content.map((b, i) => {
        if (b.type === 'text' && b.text.trim()) {
          return (
            <div key={i} className="selectable text-md text-primary">
              <Markdown content={b.text} onLinkClick={onLinkClick} />
            </div>
          );
        }
        if (b.type === 'tool_call') {
          return (
            <ToolCallItem
              key={b.id}
              call={b}
              result={tools.results.get(b.id)}
              status={toolStatus(b.id, tools)}
              progress={tools.run?.progress[b.id]}
              durationMs={tools.durations[b.id]}
            />
          );
        }
        return null;
      })}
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

export function LiveAssistant({
  live,
  tools,
  continuation,
}: {
  live: LiveMessage;
  tools: ToolContextInfo;
  continuation?: boolean;
}): ReactElement {
  const streamingText = live.toolCalls.length === 0;
  return (
    <div className={cn(continuation && '-mt-3')}>
      {live.thinking && <Thinking text={live.thinking} live={!live.text && live.toolCalls.length === 0} />}
      {live.text && (
        <div className={cn('selectable text-md text-primary', streamingText && 'stream-caret')}>
          <Markdown content={live.text} streaming onLinkClick={onLinkClick} />
        </div>
      )}
      {live.toolCalls.map((c) => (
        <ToolCallItem key={c.id} call={c} status="pending" progress={tools.run?.progress[c.id]} />
      ))}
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

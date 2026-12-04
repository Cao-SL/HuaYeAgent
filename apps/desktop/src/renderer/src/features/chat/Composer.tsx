import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState, type ReactElement, type ReactNode } from 'react';
import {
  ArrowUp,
  AtSign,
  Clock3,
  FileText,
  Folder,
  FolderOpen,
  ImagePlus,
  Paperclip,
  Presentation,
  Square,
  Video,
  X,
  Zap,
  ClipboardList,
  MessageSquarePlus,
} from 'lucide-react';
import { Badge, IconButton, Tooltip, cn, toast, toastUndo } from '@huaye/ui';
import type { PermissionMode } from '@huaye/shared';
import { QUEUE_LIMIT, TEXT_ATTACHMENT_MAX_CHARS, type Attachment } from '../../../../shared/api';
import type { QueuedItem } from '../../stores/chat';
import { api, modKey } from '../../lib/api';
import { basename, fileToBase64, formatBytes } from '../../lib/format';
import { useApp, useCurrentProject } from '../../stores/app';
import { ModePicker, ModelPicker, ThinkingPicker, useModelRecord, type ModelChoice } from './pickers';
import type { ThinkingLevel } from '../../lib/thinking';
import { classifyPaste, nextPastedName, type PasteDecision } from '../../lib/paste';
import { openProjectFolder } from '../sidebar/Sidebar';
import { t as translate, useT, type MessageKey } from '../../i18n';

export interface ComposerValue {
  text: string;
  attachments: Attachment[];
  /** 运行中立即插话：打断当前步骤，马上交给 AI */
  steer?: boolean;
}

export interface ComposerHandle {
  focus(): void;
  setText(text: string): void;
}

interface Props {
  running: boolean;
  model: ModelChoice;
  onModelChange(v: Required<ModelChoice>): void;
  mode: PermissionMode;
  onModeChange(m: PermissionMode): void;
  thinking: ThinkingLevel;
  onThinkingChange(level: ThinkingLevel): void;
  onSend(v: ComposerValue): Promise<boolean> | boolean;
  onStop(): void;
  /** 发送按钮左侧的状态位（上下文用量），由会话视图提供数据 */
  contextMeter?: ReactNode;
  /** 输入框为空时按 ↑ 编辑上一条消息 */
  onEditLast?(): void;
  /** 运行中排队的消息，显示在输入框上方 */
  queued?: QueuedItem[];
  /** 撤回排队项；已交给模型时返回 null */
  onUnqueue?(id: string): Promise<QueuedItem | null>;
  /** 把排队的消息立即插话（打断当前步骤） */
  onSteer?(): void;
  /** 运行被停止后退回的排队项条数；变化时调用 takeReturned 取走并放回输入框 */
  returnedCount?: number;
  takeReturned?(): QueuedItem[];
  placeholder?: string;
  autoFocus?: boolean;
  /** 草稿持久化键（每个会话独立） */
  draftKey: string;
}

interface PendingFile extends Attachment {
  size: number;
  preview?: string;
}

const MAX_FILE = 20 * 1024 * 1024;
const EMPTY_QUEUE: QueuedItem[] = [];

function toPending(a: Attachment): PendingFile {
  return {
    ...a,
    // base64 每 4 个字符对应 3 字节；只用于显示大小
    size: Math.floor((a.data.length * 3) / 4),
    preview: a.mimeType.startsWith('image/') ? `data:${a.mimeType};base64,${a.data}` : undefined,
  };
}

// 模板是发给模型的提示词起稿，跟随界面语言，让用户用自己的语言继续写
const COMMANDS: ReadonlyArray<{
  cmd: string;
  label: MessageKey;
  icon: typeof Presentation;
  template?: MessageKey;
}> = [
  { cmd: '/ppt', label: 'composer.cmd.ppt', icon: Presentation, template: 'composer.cmd.ppt.template' },
  { cmd: '/image', label: 'composer.cmd.image', icon: ImagePlus, template: 'composer.cmd.image.template' },
  { cmd: '/video', label: 'composer.cmd.video', icon: Video, template: 'composer.cmd.video.template' },
  { cmd: '/plan', label: 'composer.cmd.plan', icon: ClipboardList },
  { cmd: '/new', label: 'common.newChat', icon: MessageSquarePlus },
];

/** 模板里待填写主题的位置：中文模板用「」，英文模板用 "" 标出，光标落在两者之间 */
function caretSlot(s: string): number {
  for (const pair of ['「」', '""']) {
    const pos = s.indexOf(pair);
    if (pos >= 0) return pos + 1;
  }
  return s.length;
}

const drafts = new Map<string, string>();

export const Composer = forwardRef<ComposerHandle, Props>(function Composer(props, ref): ReactElement {
  const { running, model, mode, thinking, draftKey } = props;
  const queued = props.queued ?? EMPTY_QUEUE;
  const [text, setText] = useState(() => drafts.get(draftKey) ?? '');
  const [files, setFiles] = useState<PendingFile[]>([]);
  const [dragOver, setDragOver] = useState(false);
  const [sending, setSending] = useState(false);
  const [mention, setMention] = useState<{
    query: string;
    start: number;
    items: string[];
    index: number;
  } | null>(null);
  const [cmdIndex, setCmdIndex] = useState(0);
  const taRef = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const project = useCurrentProject();
  const modelRec = useModelRecord(model);
  const sendOnEnter = useApp((s) => s.settings.sendOnEnter);
  const steerKey = sendOnEnter ? `${modKey}+Enter` : `${modKey}+Shift+Enter`;
  const t = useT();

  useImperativeHandle(ref, () => ({
    focus: () => taRef.current?.focus(),
    setText: (value) => {
      setText(value);
      requestAnimationFrame(() => {
        const el = taRef.current;
        if (!el) return;
        el.focus();
        const caret = caretSlot(value);
        el.setSelectionRange(caret, caret);
      });
    },
  }));

  useEffect(() => {
    setText(drafts.get(draftKey) ?? '');
    setFiles([]);
    if (props.autoFocus !== false) requestAnimationFrame(() => taRef.current?.focus());
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 只在切换会话时重置
  }, [draftKey]);

  useEffect(() => {
    drafts.set(draftKey, text);
  }, [draftKey, text]);

  // 自动增高
  useEffect(() => {
    const el = taRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 280)}px`;
  }, [text]);

  /** 排队项放回输入框：它们先写，排在当前草稿前面 */
  const restore = (items: QueuedItem[]) => {
    if (!items.length) return;
    const texts = items.map((i) => i.text).filter((x) => x.trim());
    setText((cur) => [...texts, cur].filter((x) => x.trim()).join('\n\n'));
    setFiles((cur) => [...items.flatMap((i) => i.attachments.map(toPending)), ...cur]);
    requestAnimationFrame(() => taRef.current?.focus());
  };

  const { returnedCount, takeReturned } = props;
  useEffect(() => {
    if (!returnedCount || !takeReturned) return;
    restore(takeReturned());
    toast(translate('composer.queue.returned'));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 只在有新退回项、或切到有退回项的会话时处理一次
  }, [returnedCount, draftKey]);

  const pullBack = async (id: string) => {
    const item = await props.onUnqueue?.(id);
    if (item) restore([item]);
  };

  const withdraw = async (id: string) => {
    const item = await props.onUnqueue?.(id);
    // 撤销只放回输入框、不重新排队：此时运行可能已进入下一步，让用户自己决定何时再发
    if (item) toastUndo(translate('composer.queue.withdrawn'), () => restore([item]));
  };

  const commands = useMemo(() => {
    if (!/^\/\S*$/.test(text)) return [];
    return COMMANDS.filter((c) => c.cmd.startsWith(text.toLowerCase()));
  }, [text]);

  const addFiles = async (list: FileList | File[]) => {
    const next: PendingFile[] = [];
    for (const f of Array.from(list)) {
      if (f.size > MAX_FILE) {
        toast.error(translate('composer.fileTooLarge', { name: f.name }));
        continue;
      }
      const data = await fileToBase64(f);
      const mimeType = f.type || 'application/octet-stream';
      next.push({
        name: f.name || `${translate('composer.pastedImage')}.${mimeType.split('/')[1] ?? 'png'}`,
        mimeType,
        data,
        size: f.size,
        preview: mimeType.startsWith('image/') ? `data:${mimeType};base64,${data}` : undefined,
      });
    }
    if (next.some((f) => f.mimeType.startsWith('image/')) && modelRec && !modelRec.capabilities.vision) {
      toast.warning(translate('composer.noVision', { model: modelRec.displayName }));
    }
    setFiles((cur) => [...cur, ...next]);
  };

  /** 长文本不进输入框：转成文本附件，走与普通文本文件相同的发送链路 */
  const attachPastedText = async (
    pasted: string,
    decision: Extract<PasteDecision, { kind: 'attachment' }>,
    selection: { start: number; end: number },
  ) => {
    const name = nextPastedName(
      translate('composer.pastedText'),
      files.map((f) => f.name),
    );
    await addFiles([new File([pasted], name, { type: 'text/plain' })]);
    const params = {
      count: pasted.length.toLocaleString(),
      name,
      max: TEXT_ATTACHMENT_MAX_CHARS.toLocaleString(),
    };
    if (decision.truncated) {
      toast.warning(translate('composer.pastedAsFileTruncated', params));
    } else if (decision.undoable) {
      toastUndo(translate('composer.pastedAsFile', params), () => {
        setFiles((cur) => cur.filter((f) => f.name !== name));
        setText((cur) => cur.slice(0, selection.start) + pasted + cur.slice(selection.end));
      });
    } else {
      toast(translate('composer.pastedAsFile', params));
    }
  };

  const updateMention = (value: string, caret: number) => {
    if (!project) return setMention(null);
    const before = value.slice(0, caret);
    const m = /(^|\s)@([^\s@]*)$/.exec(before);
    if (!m) return setMention(null);
    const query = m[2]!;
    const start = caret - query.length - 1;
    void api.files.search(project.id, query).then((items) => {
      setMention((cur) =>
        cur && cur.start !== start ? cur : { query, start, items: items.slice(0, 8), index: 0 },
      );
    });
    setMention((cur) => (cur ? { ...cur, query, start } : { query, start, items: [], index: 0 }));
  };

  const applyMention = (path: string) => {
    if (!mention) return;
    const before = text.slice(0, mention.start);
    const after = text.slice(mention.start + 1 + mention.query.length);
    const next = `${before}@${path} ${after}`;
    setText(next);
    setMention(null);
    requestAnimationFrame(() => {
      const caret = before.length + path.length + 2;
      taRef.current?.setSelectionRange(caret, caret);
      taRef.current?.focus();
    });
  };

  const applyCommand = (c: (typeof COMMANDS)[number]) => {
    setCmdIndex(0);
    if (c.cmd === '/plan') {
      props.onModeChange('plan');
      setText('');
      toast(translate('composer.switchedToPlan'));
      return;
    }
    if (c.cmd === '/new') {
      setText('');
      useApp.getState().newConversation();
      return;
    }
    const template = c.template ? translate(c.template) : '';
    setText(template);
    requestAnimationFrame(() => {
      const caret = caretSlot(template);
      taRef.current?.setSelectionRange(caret, caret);
    });
  };

  const send = async (steer = false) => {
    if (sending) return;
    const trimmed = text.trim();
    if (!trimmed && files.length === 0) return;
    if (running && queued.length >= QUEUE_LIMIT) {
      toast.error(translate('composer.queue.full', { count: QUEUE_LIMIT }));
      return;
    }
    setSending(true);
    try {
      const ok = await props.onSend({
        text: trimmed,
        attachments: files.map(({ name, mimeType, data }) => ({ name, mimeType, data })),
        ...(steer && running ? { steer: true } : {}),
      });
      if (ok) {
        setText('');
        setFiles([]);
        drafts.delete(draftKey);
      }
    } finally {
      setSending(false);
    }
  };

  const canSend = (text.trim().length > 0 || files.length > 0) && !sending;

  return (
    <div
      className={cn(
        // @container：工具栏按输入框自身宽度收起标签，右侧面板挤压中间区时同样生效（与窗口宽度无关）
        '@container relative rounded-2xl border bg-surface shadow-sm transition-[border-color,box-shadow] duration-fast',
        dragOver
          ? 'border-accent ring-4 ring-accent-soft'
          : 'border-border focus-within:border-border-strong',
      )}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) {
          e.preventDefault();
          setDragOver(true);
        }
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragOver(false);
        if (e.dataTransfer.files.length) void addFiles(e.dataTransfer.files);
      }}
    >
      {/* 补全弹层：/ 命令 与 @ 文件 */}
      {(commands.length > 0 || (mention && mention.items.length > 0)) && (
        <div className="glass absolute bottom-full left-0 z-20 mb-2 w-[340px] overflow-hidden rounded-xl border border-border p-1 shadow-sm">
          {commands.length > 0
            ? commands.map((c, i) => (
                <button
                  key={c.cmd}
                  type="button"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    applyCommand(c);
                  }}
                  className={cn(
                    'flex h-8 w-full items-center gap-2.5 rounded-md px-2 text-left text-sm',
                    i === cmdIndex ? 'bg-accent text-on-accent' : 'text-primary hover:bg-subtle',
                  )}
                >
                  <c.icon className="size-4 shrink-0" strokeWidth={1.75} />
                  <span className="font-mono text-xs">{c.cmd}</span>
                  <span className={cn('text-sm', i === cmdIndex ? 'text-on-accent' : 'text-secondary')}>
                    {t(c.label)}
                  </span>
                </button>
              ))
            : mention!.items.map((p, i) => (
                <button
                  key={p}
                  type="button"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    applyMention(p);
                  }}
                  className={cn(
                    'flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-sm',
                    i === mention!.index ? 'bg-accent text-on-accent' : 'text-primary hover:bg-subtle',
                  )}
                >
                  {p.endsWith('/') ? (
                    <Folder className="size-4 shrink-0" strokeWidth={1.75} />
                  ) : (
                    <FileText className="size-4 shrink-0" strokeWidth={1.75} />
                  )}
                  <span className="shrink-0">{p.endsWith('/') ? `${basename(p)}/` : basename(p)}</span>
                  <span
                    className={cn(
                      'min-w-0 truncate text-xs',
                      i === mention!.index ? 'text-on-accent' : 'text-tertiary',
                    )}
                  >
                    {p}
                  </span>
                </button>
              ))}
        </div>
      )}

      {queued.length > 0 && (
        <ul aria-label={t('composer.queue.label')} className="flex flex-col gap-0.5 border-b border-border px-2 py-1.5">
          {queued.map((q) => {
            const label = q.text.trim() || q.attachments.map((a) => a.name).join('、');
            return (
              <li key={q.id} className="animate-rise-in flex h-8 items-center gap-2 rounded-md pr-1 pl-2 hover:bg-subtle">
                <Clock3 className="size-3.5 shrink-0 text-tertiary" strokeWidth={1.75} />
                <Tooltip content={label.slice(0, 300)}>
                  <button
                    type="button"
                    aria-label={t('composer.queue.edit', { text: label.slice(0, 80) })}
                    onClick={() => void pullBack(q.id)}
                    className="min-w-0 flex-1 truncate rounded-sm text-left text-sm text-secondary hover:text-primary"
                  >
                    {label}
                  </button>
                </Tooltip>
                {q.attachments.length > 0 && q.text.trim() ? (
                  <span className="flex shrink-0 items-center gap-1 text-xs text-tertiary">
                    <Paperclip className="size-3" strokeWidth={1.75} />
                    <span className="@max-[36rem]:hidden">{t('composer.queue.attachments', { count: q.attachments.length })}</span>
                  </span>
                ) : null}
                <Badge className="shrink-0">{t('composer.queue.badge')}</Badge>
                {props.onSteer && (
                  <IconButton size="xs" label={t('composer.queue.steer')} shortcut={steerKey} icon={<Zap />} onClick={props.onSteer} />
                )}
                <IconButton size="xs" label={t('composer.queue.withdraw')} icon={<X />} onClick={() => void withdraw(q.id)} />
              </li>
            );
          })}
        </ul>
      )}

      {files.length > 0 && (
        <div className="flex flex-wrap gap-2 px-3 pt-3">
          {files.map((f, i) => (
            <div key={i} className="group relative">
              {f.preview ? (
                <img
                  src={f.preview}
                  alt={f.name}
                  className="size-14 rounded-lg border border-border object-cover"
                />
              ) : (
                <div className="flex h-14 max-w-48 items-center gap-2 rounded-lg border border-border bg-subtle px-3">
                  <FileText className="size-5 shrink-0 text-accent" strokeWidth={1.75} />
                  <div className="min-w-0">
                    <div className="truncate text-sm text-primary">{f.name}</div>
                    <div className="text-xs text-tertiary">{formatBytes(f.size)}</div>
                  </div>
                </div>
              )}
              <button
                type="button"
                aria-label={t('composer.removeFile', { name: f.name })}
                onClick={() => setFiles((cur) => cur.filter((_, j) => j !== i))}
                className="absolute -top-1.5 -right-1.5 flex size-5 items-center justify-center rounded-full bg-inverse text-on-inverse opacity-0 shadow-sm transition-opacity group-hover:opacity-100"
              >
                <X className="size-3" strokeWidth={2.5} />
              </button>
            </div>
          ))}
        </div>
      )}

      <textarea
        ref={taRef}
        rows={1}
        value={text}
        placeholder={
          props.placeholder ??
          (running
            ? t('composer.placeholderRunning', { key: steerKey })
            : project
              ? t('composer.placeholderProject')
              : t('composer.placeholder'))
        }
        onChange={(e) => {
          setText(e.target.value);
          setCmdIndex(0);
          updateMention(e.target.value, e.target.selectionStart);
        }}
        onPaste={(e) => {
          const fs = Array.from(e.clipboardData.files);
          if (fs.length) {
            e.preventDefault();
            void addFiles(fs);
            return;
          }
          const pasted = e.clipboardData.getData('text/plain');
          const decision = classifyPaste(pasted);
          if (decision.kind === 'inline') return;
          e.preventDefault();
          const el = e.currentTarget;
          void attachPastedText(pasted, decision, { start: el.selectionStart, end: el.selectionEnd });
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (commands.length > 0) {
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault();
              setCmdIndex((i) => (i + (e.key === 'ArrowDown' ? 1 : commands.length - 1)) % commands.length);
              return;
            }
            if (e.key === 'Enter' || e.key === 'Tab') {
              e.preventDefault();
              applyCommand(commands[cmdIndex] ?? commands[0]!);
              return;
            }
          }
          if (mention && mention.items.length > 0) {
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault();
              const n = mention.items.length;
              setMention({ ...mention, index: (mention.index + (e.key === 'ArrowDown' ? 1 : n - 1)) % n });
              return;
            }
            if (e.key === 'Enter' || e.key === 'Tab') {
              e.preventDefault();
              applyMention(mention.items[mention.index]!);
              return;
            }
            if (e.key === 'Escape') {
              setMention(null);
              return;
            }
          }
          if (e.key === 'Escape' && running) {
            e.preventDefault();
            props.onStop();
            return;
          }
          if (e.key === 'ArrowUp' && !text && queued.length && files.length === 0) {
            e.preventDefault();
            void pullBack(queued[queued.length - 1]!.id);
            return;
          }
          if (e.key === 'ArrowUp' && !text && props.onEditLast) {
            e.preventDefault();
            props.onEditLast();
            return;
          }
          const mod = e.ctrlKey || e.metaKey;
          // 立即插话：在「发送」的组合键上再加一个修饰键，两种发送方式下都不和换行 / 发送冲突
          if (e.key === 'Enter' && mod && (sendOnEnter ? !e.shiftKey : e.shiftKey)) {
            e.preventDefault();
            if (running && !text.trim() && files.length === 0) {
              if (queued.length) props.onSteer?.();
            } else void send(true);
            return;
          }
          if (e.key === 'Enter' && ((sendOnEnter && !e.shiftKey && !mod) || (!sendOnEnter && mod))) {
            e.preventDefault();
            void send();
          }
        }}
        className="selectable block max-h-[280px] min-h-[52px] w-full resize-none bg-transparent px-4 pt-3.5 pb-1 text-md text-primary outline-none placeholder:truncate placeholder:text-tertiary"
      />

      <div className="flex items-center gap-0.5 px-2 pb-2">
        <input
          ref={fileInput}
          type="file"
          multiple
          hidden
          onChange={(e) => {
            if (e.target.files) void addFiles(e.target.files);
            e.target.value = '';
          }}
        />
        <IconButton
          label={t('composer.attach')}
          icon={<Paperclip />}
          size="sm"
          onClick={() => fileInput.current?.click()}
        />
        {project && (
          <IconButton
            label={t('composer.mention')}
            icon={<AtSign />}
            size="sm"
            onClick={() => {
              const el = taRef.current;
              const caret = el?.selectionStart ?? text.length;
              const next = `${text.slice(0, caret)}${caret > 0 && !/\s$/.test(text.slice(0, caret)) ? ' ' : ''}@${text.slice(caret)}`;
              setText(next);
              requestAnimationFrame(() => {
                el?.focus();
                const pos = next.indexOf('@', caret) + 1;
                el?.setSelectionRange(pos, pos);
                updateMention(next, pos);
              });
            }}
          />
        )}
        <div className="mx-1 h-4 w-px shrink-0 bg-border" />
        <div className="flex min-w-0 items-center gap-0.5">
          <ModelPicker value={model} onChange={props.onModelChange} />
          <ModePicker value={mode} onChange={props.onModeChange} />
          {modelRec?.capabilities.thinking && (
            <ThinkingPicker value={thinking} onChange={props.onThinkingChange} />
          )}
        </div>
        <div className="ml-auto flex shrink-0 items-center gap-1.5 pl-1">
          <Tooltip content={project ? project.path : t('composer.openFolderHint')}>
            <button
              type="button"
              aria-label={project ? project.name : t('common.openFolder')}
              onClick={() => void (project ? useApp.getState().openPanel('files') : openProjectFolder())}
              className="flex h-7 max-w-[160px] items-center gap-1.5 rounded-md px-2 text-sm text-tertiary transition-colors hover:bg-subtle hover:text-secondary"
            >
              <FolderOpen className="size-3.5 shrink-0" strokeWidth={1.75} />
              <span className="truncate @max-[36rem]:hidden">
                {project ? project.name : t('common.openFolder')}
              </span>
            </button>
          </Tooltip>
          {props.contextMeter}
          {running && (
            <Tooltip content={t('composer.stop')} shortcut="Esc">
              <button
                type="button"
                aria-label={t('composer.stop')}
                onClick={props.onStop}
                className="flex size-8 items-center justify-center rounded-full bg-inverse text-on-inverse transition-transform active:scale-95"
              >
                <Square className="size-3 fill-current" strokeWidth={0} />
              </button>
            </Tooltip>
          )}
          {/* 运行中有内容才出现发送（排队）：空输入框时停止是唯一的主操作 */}
          {(!running || canSend) && (
            <Tooltip
              content={running ? t('composer.queueSend') : t('composer.send')}
              shortcut={sendOnEnter ? 'Enter' : `${modKey}+Enter`}
            >
              <button
                type="button"
                aria-label={running ? t('composer.queueSend') : t('composer.send')}
                disabled={!canSend}
                onClick={() => void send()}
                className={cn(
                  'flex size-8 items-center justify-center rounded-full transition-all duration-fast active:scale-95',
                  canSend ? 'bg-accent text-on-accent hover:bg-accent-hover' : 'bg-muted text-tertiary',
                )}
              >
                <ArrowUp className="size-4" strokeWidth={2.25} />
              </button>
            </Tooltip>
          )}
        </div>
      </div>
    </div>
  );
});

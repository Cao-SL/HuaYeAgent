import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState, type ReactElement } from 'react';
import {
  ArrowUp,
  AtSign,
  Brain,
  FileText,
  FolderOpen,
  ImagePlus,
  Paperclip,
  Presentation,
  Square,
  Video,
  X,
  ClipboardList,
  MessageSquarePlus,
} from 'lucide-react';
import { IconButton, Tooltip, cn, toast } from '@huaye/ui';
import type { PermissionMode } from '@huaye/shared';
import type { Attachment } from '../../../../shared/api';
import { api, modKey } from '../../lib/api';
import { basename, fileToBase64, formatBytes } from '../../lib/format';
import { useApp, useCurrentProject } from '../../stores/app';
import { ModePicker, ModelPicker, useModelRecord, type ModelChoice } from './pickers';
import { openProjectFolder } from '../sidebar/Sidebar';

export interface ComposerValue {
  text: string;
  attachments: Attachment[];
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
  thinking: boolean;
  onThinkingChange(v: boolean): void;
  onSend(v: ComposerValue): Promise<boolean> | boolean;
  onStop(): void;
  /** 输入框为空时按 ↑ 编辑上一条消息 */
  onEditLast?(): void;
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

const COMMANDS = [
  { cmd: '/ppt', label: '制作演示文稿', icon: Presentation, template: '帮我制作一份关于「」的演示文稿，大约 8 页' },
  { cmd: '/image', label: '生成图片', icon: ImagePlus, template: '生成一张图片：' },
  { cmd: '/video', label: '生成视频', icon: Video, template: '生成一段视频：' },
  { cmd: '/plan', label: '切换到只读规划模式', icon: ClipboardList, template: '' },
  { cmd: '/new', label: '新对话', icon: MessageSquarePlus, template: '' },
] as const;

const drafts = new Map<string, string>();

export const Composer = forwardRef<ComposerHandle, Props>(function Composer(props, ref): ReactElement {
  const { running, model, mode, thinking, draftKey } = props;
  const [text, setText] = useState(() => drafts.get(draftKey) ?? '');
  const [files, setFiles] = useState<PendingFile[]>([]);
  const [dragOver, setDragOver] = useState(false);
  const [sending, setSending] = useState(false);
  const [mention, setMention] = useState<{ query: string; start: number; items: string[]; index: number } | null>(null);
  const [cmdIndex, setCmdIndex] = useState(0);
  const taRef = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const project = useCurrentProject();
  const modelRec = useModelRecord(model);
  const sendOnEnter = useApp((s) => s.settings.sendOnEnter);

  useImperativeHandle(ref, () => ({
    focus: () => taRef.current?.focus(),
    setText: (t) => {
      setText(t);
      requestAnimationFrame(() => {
        const el = taRef.current;
        if (!el) return;
        el.focus();
        const pos = t.indexOf('「」');
        const caret = pos >= 0 ? pos + 1 : t.length;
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

  const commands = useMemo(() => {
    if (!/^\/\S*$/.test(text)) return [];
    return COMMANDS.filter((c) => c.cmd.startsWith(text.toLowerCase()));
  }, [text]);

  const addFiles = async (list: FileList | File[]) => {
    const next: PendingFile[] = [];
    for (const f of Array.from(list)) {
      if (f.size > MAX_FILE) {
        toast.error(`「${f.name}」超过 20MB，暂不支持`);
        continue;
      }
      const data = await fileToBase64(f);
      const mimeType = f.type || 'application/octet-stream';
      next.push({
        name: f.name || `粘贴的图片.${mimeType.split('/')[1] ?? 'png'}`,
        mimeType,
        data,
        size: f.size,
        preview: mimeType.startsWith('image/') ? `data:${mimeType};base64,${data}` : undefined,
      });
    }
    if (next.some((f) => f.mimeType.startsWith('image/')) && modelRec && !modelRec.capabilities.vision) {
      toast.warning(`当前模型「${modelRec.displayName}」可能不支持图片输入`);
    }
    setFiles((cur) => [...cur, ...next]);
  };

  const updateMention = (value: string, caret: number) => {
    if (!project) return setMention(null);
    const before = value.slice(0, caret);
    const m = /(^|\s)@([^\s@]*)$/.exec(before);
    if (!m) return setMention(null);
    const query = m[2]!;
    const start = caret - query.length - 1;
    void api.files.search(project.id, query).then((items) => {
      setMention((cur) => (cur && cur.start !== start ? cur : { query, start, items: items.slice(0, 8), index: 0 }));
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
      toast('已切换到「只读规划」模式');
      return;
    }
    if (c.cmd === '/new') {
      setText('');
      useApp.getState().newConversation();
      return;
    }
    const t = c.template;
    setText(t);
    requestAnimationFrame(() => {
      const pos = t.indexOf('「」');
      const caret = pos >= 0 ? pos + 1 : t.length;
      taRef.current?.setSelectionRange(caret, caret);
    });
  };

  const send = async () => {
    if (running || sending) return;
    const t = text.trim();
    if (!t && files.length === 0) return;
    setSending(true);
    try {
      const ok = await props.onSend({ text: t, attachments: files.map(({ name, mimeType, data }) => ({ name, mimeType, data })) });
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
        'relative rounded-2xl border bg-surface shadow-sm transition-[border-color,box-shadow] duration-fast',
        dragOver ? 'border-accent ring-4 ring-accent-soft' : 'border-border focus-within:border-border-strong',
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
                  <span className={cn('text-sm', i === cmdIndex ? 'text-on-accent' : 'text-secondary')}>{c.label}</span>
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
                  <FileText className="size-4 shrink-0" strokeWidth={1.75} />
                  <span className="shrink-0">{basename(p)}</span>
                  <span className={cn('min-w-0 truncate text-xs', i === mention!.index ? 'text-on-accent' : 'text-tertiary')}>{p}</span>
                </button>
              ))}
        </div>
      )}

      {files.length > 0 && (
        <div className="flex flex-wrap gap-2 px-3 pt-3">
          {files.map((f, i) => (
            <div key={i} className="group relative">
              {f.preview ? (
                <img src={f.preview} alt={f.name} className="size-14 rounded-lg border border-border object-cover" />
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
                aria-label={`移除 ${f.name}`}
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
        placeholder={props.placeholder ?? (project ? `给 AI 布置任务，@ 引用文件，/ 使用命令…` : '有什么可以帮你？/ 使用命令，可粘贴图片或文件')}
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
          }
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
          if (e.key === 'ArrowUp' && !text && props.onEditLast) {
            e.preventDefault();
            props.onEditLast();
            return;
          }
          const mod = e.ctrlKey || e.metaKey;
          if (e.key === 'Enter' && ((sendOnEnter && !e.shiftKey && !mod) || (!sendOnEnter && mod))) {
            e.preventDefault();
            void send();
          }
        }}
        className="selectable block max-h-[280px] min-h-[52px] w-full resize-none bg-transparent px-4 pt-3.5 pb-1 text-md text-primary outline-none placeholder:text-tertiary"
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
        <IconButton label="添加图片或文件" icon={<Paperclip />} size="sm" onClick={() => fileInput.current?.click()} />
        {project && (
          <IconButton
            label="引用项目文件"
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
        <div className="mx-1 h-4 w-px bg-border" />
        <ModelPicker value={model} onChange={props.onModelChange} />
        <ModePicker value={mode} onChange={props.onModeChange} />
        {modelRec?.capabilities.thinking && (
          <Tooltip content={thinking ? '深度思考：已开启' : '深度思考：已关闭'}>
            <button
              type="button"
              aria-pressed={thinking}
              onClick={() => props.onThinkingChange(!thinking)}
              className={cn(
                'flex h-7 items-center gap-1 rounded-md px-2 text-sm transition-colors',
                thinking ? 'bg-accent-soft text-accent' : 'text-tertiary hover:bg-subtle hover:text-secondary',
              )}
            >
              <Brain className="size-3.5" strokeWidth={1.75} />
              思考
            </button>
          </Tooltip>
        )}
        <div className="ml-auto flex items-center gap-1.5">
          <Tooltip content={project ? project.path : '打开一个文件夹，让 AI 读写代码、执行命令'}>
            <button
              type="button"
              onClick={() => void (project ? useApp.getState().openPanel('files') : openProjectFolder())}
              className="flex h-7 max-w-[160px] items-center gap-1.5 rounded-md px-2 text-sm text-tertiary transition-colors hover:bg-subtle hover:text-secondary"
            >
              <FolderOpen className="size-3.5 shrink-0" strokeWidth={1.75} />
              <span className="truncate">{project ? project.name : '打开文件夹'}</span>
            </button>
          </Tooltip>
          {running ? (
            <Tooltip content="停止生成" shortcut="Esc">
              <button
                type="button"
                aria-label="停止生成"
                onClick={props.onStop}
                className="flex size-8 items-center justify-center rounded-full bg-inverse text-on-inverse transition-transform active:scale-95"
              >
                <Square className="size-3 fill-current" strokeWidth={0} />
              </button>
            </Tooltip>
          ) : (
            <Tooltip content="发送" shortcut={sendOnEnter ? 'Enter' : `${modKey}+Enter`}>
              <button
                type="button"
                aria-label="发送"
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

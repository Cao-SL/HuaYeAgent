import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState, type ReactElement, type ReactNode } from 'react';
import {
  ArrowUp,
  Check,
  Clock3,
  Cpu,
  Eraser,
  FileText,
  Folder,
  MessageCircleQuestion,
  MessagesSquare,
  Mic,
  Paperclip,
  Puzzle,
  Repeat,
  Sparkles,
  Square,
  Target,
  Telescope,
  X,
  Zap,
  type LucideIcon,
} from 'lucide-react';
import { Badge, IconButton, Kbd, Tooltip, cn, formatShortcut, toast, toastUndo } from '@huaye/ui';
import { RESEARCH_COMMAND, type PermissionMode } from '@huaye/shared';
import { QUEUE_LIMIT, TEXT_ATTACHMENT_MAX_CHARS, type Attachment, type SkillSummary } from '../../../../shared/api';
import { startCodeReview } from '../../lib/code-review';
import { startInitInstructions } from '../../lib/init-instructions';
import { filterByQuery, isGoalClear, matchCommands, matchPluginCommands, parseSlash, pluginCommandCall } from '../../lib/slash';
import { DRAFT_GOAL, useSession } from '../../stores/session';
import { useLoops } from '../../stores/loops';
import { usePlugins } from '../../stores/plugins';
import type { QueuedItem } from '../../stores/chat';
import { api, modKey } from '../../lib/api';
import { useKeys } from '../../lib/keybindings';
import { isRemoteProject } from '../../lib/project-place';
import { basename, displayTitle, fileToBase64, formatBytes } from '../../lib/format';
import { useApp, useCurrentProject, useIsFocusedSide, useScopedConversationId } from '../../stores/app';
import { openSideChat, useSideChat } from '../../stores/side-chat';
import { useSuggestions } from '../../stores/suggestions';
import { OPEN_COMPOSER_MENU_EVENT, type ComposerMenu } from '../command/use-shortcuts';
import { joinDraft } from './composer/append-text';
import { COMMANDS, type ComposerCommand } from './composer/commands';
import { EnvironmentRow } from './composer/EnvironmentRow';
import { PlusMenu } from './composer/PlusMenu';
import { RESEARCH_PREFIX, researchQuestion, restoredText } from './composer/research-command';
import { useVoiceInput } from './composer/use-voice-input';
import { VoiceBar } from './composer/VoiceBar';
import { formatInterval, loopAction } from './loop-format';
import { useModelOptions, useModelRecord, type ModelChoice } from './pickers';
import type { ThinkingLevel } from '../../lib/thinking';
import { classifyPaste, nextPastedName, type PasteDecision } from '../../lib/paste';
import { t as translate, useT } from '../../i18n';

export interface ComposerValue {
  text: string;
  attachments: Attachment[];
  /** 运行中立即插话：打断当前步骤，马上交给 AI */
  steer?: boolean;
  /** 这一轮做深度研究；text 是问题本身，不带 `/research` */
  research?: boolean;
}

export interface LoopRequest {
  /** null 表示由 AI 决定间隔 */
  intervalMs: number | null;
  prompt: string;
}

export interface ComposerHandle {
  focus(): void;
  setText(text: string): void;
  /** 接在已有内容后面，不发送 */
  appendText(text: string): void;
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
  /** `/loop …`：在这个会话里开启循环，草稿会先创建会话。返回 false 时输入的内容保留 */
  onStartLoop(v: LoopRequest): Promise<boolean>;
  onStop(): void;
  /** 环境行最右的状态位（上下文用量），由会话视图提供数据 */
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
  /** 当前会话；草稿（尚未创建）时为空。/compact、/clear、/goal、/loop 作用于它 */
  conversationId?: string;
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

/** 补全弹层的一行：命令名，或 /model、/skills、/goal、/loop 的参数候选 */
interface SlashRow {
  key: string;
  icon: LucideIcon;
  title: string;
  /** 命令名用等宽字体 */
  mono?: boolean;
  /** 命令要写什么参数，比说明淡一档 */
  hint?: string;
  detail?: string;
  /** 当前选中的值（如当前模型） */
  current?: boolean;
  /** 只是提示，不能选 */
  disabled?: boolean;
  run?(): void;
}

const MAX_ARG_ROWS = 40;

const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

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
  const [menu, setMenu] = useState<ComposerMenu | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const taRef = useRef<HTMLTextAreaElement>(null);
  // 分屏时没有焦点的一侧不能自己把键盘焦点抢过来：用户正在另一侧打字
  const focusedSide = useRef(true);
  focusedSide.current = useIsFocusedSide();
  const fileInput = useRef<HTMLInputElement>(null);
  const project = useCurrentProject();
  // 远程项目里的技能暂时读不到，和没有项目时一样只列个人的
  const skillsProjectId = isRemoteProject(project) ? undefined : project?.id;
  const modelRec = useModelRecord(model);
  const sendOnEnter = useApp((s) => s.settings.sendOnEnter);
  const voiceKeys = useKeys('voice-input');
  const steerKey = sendOnEnter ? `${modKey}+Enter` : `${modKey}+Shift+Enter`;
  const t = useT();

  const appendText = (value: string, focus = true) => {
    setText((cur) => joinDraft(cur, value));
    requestAnimationFrame(() => {
      const el = taRef.current;
      if (!el) return;
      if (focus) el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
    });
  };

  const voice = useVoiceInput({
    boxRef,
    inputRef: taRef,
    focusedSide,
    canStart: !sending,
    onInsert: (value) => appendText(value, focusedSide.current),
  });

  useImperativeHandle(ref, () => ({
    focus: () => taRef.current?.focus(),
    setText: (value) => {
      // 从旁聊、命令面板等处填入时，正在写的内容会被换掉
      if (value !== text) offerDraftUndo();
      setText(value);
      requestAnimationFrame(() => {
        const el = taRef.current;
        if (!el) return;
        el.focus();
        const caret = caretSlot(value);
        el.setSelectionRange(caret, caret);
      });
    },
    appendText: (value) => appendText(value),
  }));

  // 换文件夹时置位：草稿按文件夹分开存，但写到一半去选文件夹是同一件事，内容要带过去
  const carryDraft = useRef(false);
  const lastKey = useRef(draftKey);
  useEffect(() => {
    const from = lastKey.current;
    lastKey.current = draftKey;
    const carry = carryDraft.current && from !== draftKey && !props.conversationId;
    carryDraft.current = false;
    if (carry) {
      // 新位置由下面保存草稿的 effect 写入，这里只清掉旧的，避免同一段话留在两个文件夹里
      drafts.delete(from);
      return;
    }
    // 第一次挂载时没有东西可取消；之后走到这里就是换了会话
    voice.abandon();
    setText(drafts.get(draftKey) ?? '');
    setFiles([]);
    if (props.autoFocus !== false && focusedSide.current) requestAnimationFrame(() => taRef.current?.focus());
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 只在切换会话时重置
  }, [draftKey]);

  // 「连接远程文件夹」取消时不会换文件夹，标记要收回，否则之后切到别处会把这段草稿带过去。
  // 连上时也会走到这里，但上面的 effect 先执行，草稿已经带走了
  const connectRemoteOpen = useApp((s) => s.connectRemoteOpen);
  useEffect(() => {
    if (!connectRemoteOpen) carryDraft.current = false;
  }, [connectRemoteOpen]);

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

  const scopedId = useScopedConversationId();
  const inputEmpty = !text && files.length === 0;
  const inputEmptyRef = useRef(inputEmpty);
  inputEmptyRef.current = inputEmpty;
  const suggestion = useSuggestions((s) => (scopedId ? s.suggestions[scopedId] : undefined));
  const suggestionsOn = useApp((s) => s.settings.inputSuggestions);
  // 切走时注销，建议随之作废
  useEffect(() => (scopedId ? useSuggestions.getState().watch(scopedId, () => inputEmptyRef.current) : undefined), [scopedId]);
  useEffect(() => {
    // 不管内容是打字、粘贴还是命令填进来的，有了内容建议就作废
    if (scopedId && !inputEmpty) useSuggestions.getState().clear(scopedId);
  }, [scopedId, inputEmpty]);

  /** 排队项放回输入框：它们先写，排在当前草稿前面 */
  const restore = (items: QueuedItem[]) => {
    if (!items.length) return;
    setText((cur) => restoredText(items, cur));
    setFiles((cur) => [...items.flatMap((i) => i.attachments.map(toPending)), ...cur]);
    if (focusedSide.current) requestAnimationFrame(() => taRef.current?.focus());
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

  const switchFolder = (run: () => void | Promise<unknown>) => {
    carryDraft.current = text.trim().length > 0 || files.length > 0 || voice.active;
    void run();
  };

  const slash = useMemo(() => parseSlash(text), [text]);
  const modelGroups = useModelOptions();
  const hasModels = modelGroups.length > 0;

  // 快捷键打开菜单前的焦点位置，菜单关闭后还回去
  const menuReturnFocus = useRef<HTMLElement | null>(null);
  const menuRef = useRef(menu);
  menuRef.current = menu;
  useEffect(() => {
    const onOpenMenu = (e: Event) => {
      if (!(e instanceof CustomEvent)) return;
      const target = (e as CustomEvent<ComposerMenu>).detail;
      // 可能不止一个输入框：只有看得见的那个响应；设置页盖在上面时也不响应
      if (!rootRef.current?.getClientRects().length || useApp.getState().settingsOpen || !focusedSide.current) return;
      if (target !== 'mode' && !hasModels) return useApp.getState().openSettings('models');
      // 菜单已开着时焦点在菜单里，那不是要还回去的位置
      if (!menuRef.current && document.activeElement instanceof HTMLElement && document.activeElement !== document.body) {
        menuReturnFocus.current = document.activeElement;
      }
      setMenu(target);
    };
    window.addEventListener(OPEN_COMPOSER_MENU_EVENT, onOpenMenu);
    return () => window.removeEventListener(OPEN_COMPOSER_MENU_EVENT, onOpenMenu);
  }, [hasModels]);

  const changeMenu = (target: 'mode' | 'model', open: boolean) => {
    if (open) return setMenu(target);
    // 快捷键可以从一个菜单直接切到另一个：先开的那个随后关闭时，不能把后开的一起关掉
    setMenu((cur) => ((cur === 'mode') === (target === 'mode') ? null : cur));
  };
  const goal = useSession((s) => s.goals[props.conversationId ?? DRAFT_GOAL]) ?? null;
  const pluginCommands = usePlugins((s) => s.commands);
  const looping = useLoops((s) => !!props.conversationId && !!s.loops[props.conversationId]);
  const [skills, setSkills] = useState<SkillSummary[] | null>(null);
  const wantSkills = !!slash?.spaced && slash.name === 'skills';
  useEffect(() => {
    if (!wantSkills) return setSkills(null);
    let alive = true;
    // 每次进入 /skills 现查：技能目录随时可能被用户改动
    void api.skills.list(skillsProjectId).then((list) => alive && setSkills(list));
    return () => {
      alive = false;
    };
  }, [wantSkills, skillsProjectId]);

  /** 把输入框换成 value，光标放到末尾（进入参数输入时用） */
  const replaceText = (value: string) => {
    setText(value);
    requestAnimationFrame(() => {
      taRef.current?.focus();
      taRef.current?.setSelectionRange(value.length, value.length);
    });
  };

  const argRows = (name: string, arg: string): SlashRow[] => {
    if (name === 'model') {
      const all = modelGroups.flatMap((g) => g.models.map((m) => ({ g, m })));
      const hits = filterByQuery(all, arg, ({ g, m }) => `${m.displayName} ${m.id} ${g.providerName}`).slice(0, MAX_ARG_ROWS);
      if (!hits.length) return [{ key: 'model-empty', icon: Cpu, title: translate('slash.model.empty'), disabled: true }];
      return hits.map(({ g, m }) => ({
        key: `model:${g.providerId}:${m.id}`,
        icon: Cpu,
        title: m.displayName,
        detail: g.providerName,
        current: model.providerId === g.providerId && model.model === m.id,
        run: () => {
          props.onModelChange({ providerId: g.providerId, model: m.id });
          setText('');
        },
      }));
    }
    if (name === 'skills') {
      if (!skills) return [];
      if (!skills.length) {
        return [
          {
            key: 'skills-none',
            icon: Sparkles,
            title: translate('slash.skills.none'),
            run: () => {
              setText('');
              useApp.getState().openSettings('skills');
            },
          },
        ];
      }
      const hits = filterByQuery(skills, arg, (s) => `${s.name} ${s.description}`).slice(0, MAX_ARG_ROWS);
      if (!hits.length) return [{ key: 'skills-empty', icon: Sparkles, title: translate('slash.skills.empty'), disabled: true }];
      return hits.map((s) => ({
        key: `skill:${s.scope}:${s.name}`,
        icon: Sparkles,
        title: s.name,
        detail: s.description,
        // 模型从提醒里知道有哪些技能，点名后它会自己调用 skill 工具加载正文
        run: () => applySkill(s.name),
      }));
    }
    if (name === 'btw') {
      const cid = props.conversationId;
      if (!cid) return [{ key: 'btw-chat', icon: MessageCircleQuestion, title: translate('side.needChat'), disabled: true }];
      return [
        {
          key: 'btw',
          icon: MessageCircleQuestion,
          title: translate(arg ? 'side.btw.ask' : 'side.btw.open'),
          detail: arg || undefined,
          run: () => {
            // 上一个回答还没结束时不受理，问题留在输入框里
            if (arg && !useSideChat.getState().ask(cid, arg)) toast(translate('side.btw.busy'));
            else setText('');
            openSideChat();
          },
        },
      ];
    }
    if (name === 'goal') {
      const setGoal = (g: string | null) => {
        setText('');
        void useSession.getState().setGoal(props.conversationId ?? null, g);
      };
      const out: SlashRow[] = [];
      if (arg && !isGoalClear(arg)) {
        out.push({ key: 'goal-set', icon: Target, title: translate('slash.goal.set'), detail: arg, run: () => setGoal(arg) });
      } else if (!arg) {
        out.push({ key: 'goal-hint', icon: Target, title: translate('slash.goal.hint'), disabled: true });
      }
      if (goal) out.push({ key: 'goal-clear', icon: Eraser, title: translate('slash.goal.clear'), detail: goal, run: () => setGoal(null) });
      // 「/goal clear」而当前没有目标：没什么可做，只给提示
      return out.length ? out : [{ key: 'goal-hint', icon: Target, title: translate('slash.goal.hint'), disabled: true }];
    }
    if (name === 'loop') {
      const action = loopAction(translate, arg, { active: looping, attachments: files.length > 0 });
      switch (action.kind) {
        case 'start':
          return [
            {
              key: 'loop-start',
              icon: Repeat,
              title: translate(looping ? 'loop.cmd.replace' : 'loop.cmd.start'),
              detail: `${formatInterval(translate, action.intervalMs)} · ${action.prompt}`,
              run: () => void startLoop(action),
            },
          ];
        case 'stop':
          return [
            {
              key: 'loop-stop',
              icon: Repeat,
              title: translate('loop.stop'),
              run: () => {
                setText('');
                if (props.conversationId) void useLoops.getState().stop(props.conversationId);
              },
            },
          ];
        case 'hint':
          return [{ key: 'loop-hint', icon: Repeat, title: action.text, detail: action.detail, disabled: true }];
      }
    }
    // 只在还没写内容时提示：问题可能很长、要换行，弹层会占用回车和方向键
    if (name === 'research' && !arg) {
      return [{ key: 'research-hint', icon: Telescope, title: translate('research.cmd.usage'), detail: translate('research.cmd.usage.detail'), disabled: true }];
    }
    return [];
  };

  const rows: SlashRow[] = !slash
    ? []
    : slash.spaced
      ? argRows(slash.name, slash.arg)
      : [
          ...matchCommands(COMMANDS, slash).map((c) => ({
            key: c.cmd,
            icon: c.icon,
            title: c.cmd,
            mono: true,
            detail: translate(c.label),
            run: () => applyCommand(c),
          })),
          // 插件自带的说明是用户数据，原样显示，不走翻译
          ...matchPluginCommands(pluginCommands, slash).map((c) => ({
            key: `plugin:${c.name}`,
            icon: Puzzle,
            title: `/${c.name}`,
            mono: true,
            hint: c.argumentHint,
            detail: c.description,
            run: () => applyPluginCommand(c.name),
          })),
        ];
  const clampedRow = Math.min(cmdIndex, rows.length - 1);
  // 提示行不能选：落在它上面时改为第一条可选项，回车才有事可做
  const activeRow = rows[clampedRow]?.disabled ? rows.findIndex((r) => !r.disabled) : clampedRow;
  const rowsRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    rowsRef.current?.querySelector('[data-active="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [activeRow]);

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
    void api.files
      .search(project.id, query)
      .then((items) => {
        // 远程项目第一次搜索可能要几秒：这期间又打了字、按了 Esc 或已经发出去了，迟到的结果不能再弹出来
        setMention((cur) => (cur && cur.start === start && cur.query === query ? { ...cur, items: items.slice(0, 8), index: 0 } : cur));
      })
      // 搜不了就没有候选，照常可以手写路径
      .catch(() => undefined);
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

  const insertMention = () => {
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
  };

  /** keepText：从「+」菜单执行时输入框里是用户的草稿，不是命令本身，不该清掉 */
  const applyCommand = (c: ComposerCommand, keepText = false) => {
    const clear = () => {
      if (!keepText) setText('');
    };
    setCmdIndex(0);
    if (c.cmd === '/plan') {
      props.onModeChange('plan');
      clear();
      toast(translate('composer.switchedToPlan'));
      return;
    }
    if (c.cmd === '/new') {
      clear();
      useApp.getState().newConversation();
      return;
    }
    if (c.cmd === '/compact' || c.cmd === '/clear') {
      clear();
      const cid = props.conversationId;
      if (!cid) return void toast(translate('slash.needChat'));
      const session = useSession.getState();
      void (c.cmd === '/compact' ? session.compact(cid) : session.clearContext(cid));
      return;
    }
    if (c.cmd === '/btw') {
      clear();
      openSideChat();
      return;
    }
    if (c.cmd === '/code-review') {
      clear();
      void startCodeReview(props.conversationId ?? null, project?.id ?? null);
      return;
    }
    if (c.cmd === '/init') {
      clear();
      void startInitInstructions(props.conversationId ?? null, project?.id ?? null);
      return;
    }
    if (c.cmd === '/memory') {
      clear();
      useApp.getState().openSettings('memory');
      return;
    }
    // 从这里往下都会改写输入框
    if (keepText) offerDraftUndo();
    if (c.cmd === RESEARCH_COMMAND) return replaceText(RESEARCH_PREFIX);
    if (c.cmd === '/model' || c.cmd === '/skills' || c.cmd === '/goal' || c.cmd === '/loop') {
      // 进入参数输入；/goal 带上现有目标，直接改就行
      replaceText(c.cmd === '/goal' && goal ? `/goal ${goal}` : `${c.cmd} `);
      return;
    }
    const template = c.template ? translate(c.template) : '';
    setText(template);
    requestAnimationFrame(() => {
      const caret = caretSlot(template);
      taRef.current?.setSelectionRange(caret, caret);
    });
  };

  /** 菜单里的命令会换掉正在写的内容，给一次找回的机会 */
  const offerDraftUndo = () => {
    if (text.trim()) toastUndo(translate('composer.draftReplaced'), () => setText(text));
  };

  /** 只填进输入框，不发送：用户还要写参数 */
  const applyPluginCommand = (name: string) => {
    setCmdIndex(0);
    replaceText(`/${name} `);
  };

  const applySkill = (name: string) => replaceText(translate('composer.cmd.skills.template', { name }));

  const startLoop = async ({ intervalMs, prompt }: LoopRequest) => {
    if (sending || voice.active) return;
    setSending(true);
    try {
      if (await props.onStartLoop({ intervalMs, prompt })) {
        setText('');
        drafts.delete(draftKey);
      }
    } finally {
      setSending(false);
    }
  };

  const send = async (steer = false) => {
    // 话还没说完就发出去，转写的文字会落到下一条消息里；草稿还会因此换成新会话，录音随之作废
    if (sending || voice.active) return;
    const trimmed = text.trim();
    if (!trimmed && files.length === 0) return;
    // 点发送按钮不经过补全弹层；/loop 这行字不能当消息发出去
    const typed = parseSlash(trimmed);
    if (typed?.name === 'loop') {
      const [row] = argRows('loop', typed.arg);
      if (row?.run) row.run();
      else if (row) toast(row.title, row.detail ? { description: row.detail } : undefined);
      return;
    }
    const question = researchQuestion(trimmed);
    if (question === '') return void toast(translate('research.cmd.usage'));
    if (running && queued.length >= QUEUE_LIMIT) {
      toast.error(translate('composer.queue.full', { count: QUEUE_LIMIT }));
      return;
    }
    const call = pluginCommandCall(trimmed, pluginCommands);
    setSending(true);
    try {
      let body = question ?? trimmed;
      if (call) {
        try {
          // 列表还没来得及更新、命令其实已经没了时返回 null，按原文发
          body = (await api.plugins.expand(call.name, call.args)) ?? trimmed;
        } catch (e) {
          // 不能退回去发原文：模型只会收到一行看不懂的命令名
          toast.error(translate('plugins.slash.failed'), { description: errorText(e) });
          return;
        }
      }
      const ok = await props.onSend({
        text: body,
        attachments: files.map(({ name, mimeType, data }) => ({ name, mimeType, data })),
        ...(steer && running ? { steer: true } : {}),
        ...(question !== null ? { research: true } : {}),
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

  const shownSuggestion =
    suggestionsOn && inputEmpty && !running && !sending && !voice.active && queued.length === 0 && rows.length === 0 && !mention?.items.length ? suggestion : undefined;

  // 还没查到会发给哪个服务商时，提示里只写功能名
  const voiceHint =
    voice.target === null ? t('speech.hint.none') : voice.target ? t('speech.hint', { provider: voice.target.providerName }) : t('speech.command');

  const canSend = (text.trim().length > 0 || files.length > 0) && !sending;

  return (
    // @container：环境行和排队条按输入框自身宽度收起，右侧面板挤压中间区时同样生效（与窗口宽度无关）
    <div ref={rootRef} className="@container">
      <div
        ref={boxRef}
        className={cn(
          'relative rounded-2xl border bg-surface shadow-sm transition-[border-color,box-shadow] duration-fast',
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
        {(rows.length > 0 || (mention && mention.items.length > 0)) && (
          <div
            ref={rowsRef}
            role="listbox"
            className="glass absolute bottom-full left-0 z-20 mb-2 max-h-[min(360px,50vh)] w-[380px] max-w-full overflow-y-auto rounded-xl border border-border p-1 shadow-sm"
          >
            {rows.length > 0
              ? rows.map((r, i) => {
                  const active = i === activeRow && !r.disabled;
                  return (
                    <button
                      key={r.key}
                      type="button"
                      role="option"
                      aria-selected={active}
                      data-active={active}
                      disabled={r.disabled}
                      onMouseDown={(e) => {
                        e.preventDefault();
                        r.run?.();
                      }}
                      className={cn(
                        'flex h-8 w-full items-center gap-2.5 rounded-md px-2 text-left text-sm',
                        active ? 'bg-accent text-on-accent' : 'text-primary hover:bg-subtle',
                        r.disabled && 'cursor-default text-tertiary hover:bg-transparent',
                      )}
                    >
                      <r.icon className="size-4 shrink-0" strokeWidth={1.75} />
                      <span className={cn('max-w-[60%] shrink-0 truncate', r.mono && 'font-mono text-xs')} title={r.title}>
                        {r.title}
                      </span>
                      {r.hint && (
                        <span className={cn('max-w-[30%] shrink-0 truncate text-xs', active ? 'text-on-accent/90' : 'text-tertiary')} title={r.hint}>
                          {r.hint}
                        </span>
                      )}
                      {r.detail && (
                        <span className={cn('min-w-0 flex-1 truncate', active ? 'text-on-accent' : 'text-secondary')} title={r.detail}>
                          {r.detail}
                        </span>
                      )}
                      {r.current && (
                        <span className={cn('ml-auto flex shrink-0 items-center gap-1 text-xs', active ? 'text-on-accent' : 'text-accent')}>
                          <Check className="size-3.5" strokeWidth={2} />
                          {t('slash.model.current')}
                        </span>
                      )}
                    </button>
                  );
                })
              : mention!.items.map((p, i) => (
                  <button
                    key={p}
                    type="button"
                    role="option"
                    aria-selected={i === mention!.index}
                    title={p}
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
                    <span className="max-w-[60%] shrink-0 truncate">{p.endsWith('/') ? `${basename(p)}/` : basename(p)}</span>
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
              // 开头的来源说明是给模型看的，这里另外标出来源，只显示原话
              const label = q.from ? q.from.message : q.text.trim() || q.attachments.map((a) => a.name).join('、');
              const source = q.from && displayTitle(q.from.title);
              return (
                <li key={q.id} className="animate-rise-in flex h-8 items-center gap-2 rounded-md pr-1 pl-2 hover:bg-subtle">
                  <Clock3 className="size-3.5 shrink-0 text-tertiary" strokeWidth={1.75} />
                  <Tooltip content={label.slice(0, 300)}>
                    <button
                      type="button"
                      aria-label={
                        source
                          ? t('cross.queue.edit', { title: source, text: label.slice(0, 80) })
                          : t('composer.queue.edit', { text: label.slice(0, 80) })
                      }
                      onClick={() => void pullBack(q.id)}
                      className="min-w-0 flex-1 truncate rounded-sm text-left text-sm text-secondary hover:text-primary"
                    >
                      {label}
                    </button>
                  </Tooltip>
                  {q.research && (
                    <span className="flex shrink-0 items-center gap-1 text-xs text-secondary">
                      <Telescope className="size-3" strokeWidth={1.75} aria-hidden />
                      {t('research.label')}
                    </span>
                  )}
                  {source && (
                    <Tooltip content={t('cross.queue.from', { title: source })}>
                      <span className="flex max-w-[35%] shrink-0 items-center gap-1 text-xs text-secondary">
                        <MessagesSquare className="size-3 shrink-0" strokeWidth={1.75} />
                        <span className="truncate">{t('cross.queue.from', { title: source })}</span>
                      </span>
                    </Tooltip>
                  )}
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
                      <div className="truncate text-sm text-primary" title={f.name}>
                        {f.name}
                      </div>
                      <div className="text-xs text-tertiary">{formatBytes(f.size)}</div>
                    </div>
                  </div>
                )}
                <button
                  type="button"
                  aria-label={t('composer.removeFile', { name: f.name })}
                  onClick={() => setFiles((cur) => cur.filter((_, j) => j !== i))}
                  className="absolute -top-1.5 -right-1.5 flex size-5 items-center justify-center rounded-full bg-inverse text-on-inverse opacity-0 shadow-sm transition-opacity group-hover:opacity-100 focus-visible:opacity-100"
                >
                  <X className="size-3" strokeWidth={2.5} />
                </button>
              </div>
            ))}
          </div>
        )}

        <textarea
          ref={taRef}
          // 提问卡靠它认出输入框：空着时才能接过焦点。语音输入时回车和 Esc 归录音，焦点不能被接走
          data-composer={voice.active ? undefined : ''}
          rows={1}
          value={text}
          aria-description={shownSuggestion ? t('suggest.accept') : undefined}
          placeholder={
            shownSuggestion ??
            props.placeholder ??
            (running
              ? // 写进文字里的快捷键和快捷键表用同一种写法（macOS 上是 ⌘↩ 这类符号，不是 ⌘+Enter）
                t('composer.placeholderRunning', { key: formatShortcut(sendOnEnter ? 'Mod+Enter' : 'Mod+Shift+Enter') })
              : project
                ? t('composer.prompt.project')
                : t('composer.prompt.chat'))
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
            if (rows.length > 0) {
              if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault();
                setCmdIndex((i) => (Math.min(i, rows.length - 1) + (e.key === 'ArrowDown' ? 1 : rows.length - 1)) % rows.length);
                return;
              }
              if (e.key === 'Enter' || e.key === 'Tab') {
                // 提示行（如「输入目标后按回车」）也要吞掉回车，否则 "/goal " 会被当成消息发出去
                e.preventDefault();
                rows[activeRow]?.run?.();
                return;
              }
              if (e.key === 'Escape') {
                e.preventDefault();
                setText('');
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
            // 只在空输入框里有建议时拦下 Tab；Shift+Tab 不拦，键盘用户随时能移走焦点
            if (shownSuggestion && (e.key === 'Tab' || e.key === 'ArrowRight') && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
              e.preventDefault();
              replaceText(shownSuggestion);
              return;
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
          className={cn(
            'selectable block max-h-[280px] min-h-[52px] w-full resize-none bg-transparent px-4 pt-3.5 pb-1 text-md text-primary outline-none placeholder:truncate placeholder:text-tertiary',
            shownSuggestion && 'pr-14',
          )}
        />
        {/* 此时没有附件和排队条，文本区就在容器最上面，可以直接按容器定位 */}
        {shownSuggestion && (
          <Kbd size="sm" aria-hidden className="pointer-events-none absolute top-4 right-4">
            Tab
          </Kbd>
        )}

        <div className="flex items-center px-2 pb-2">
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
          {voice.state.phase === 'idle' ? (
            <PlusMenu
              canMention={!!project}
              skillsProjectId={skillsProjectId}
              onAttach={() => fileInput.current?.click()}
              onMention={insertMention}
              onCommand={(c) => applyCommand(c, true)}
              onSkill={(s) => {
                offerDraftUndo();
                applySkill(s.name);
              }}
              onPluginCommand={(name) => {
                offerDraftUndo();
                applyPluginCommand(name);
              }}
              mode={mode}
              onModeChange={props.onModeChange}
              focusInput={() => taRef.current?.focus()}
            />
          ) : (
            <VoiceBar state={voice.state} level={voice.level} onFinish={voice.finish} onCancel={voice.cancel} />
          )}
          <span aria-live="polite" className="sr-only">
            {voice.announcement}
          </span>
          <div className={cn('flex shrink-0 items-center gap-1.5', voice.active ? running && 'ml-1.5' : 'ml-auto')}>
            {!voice.active && (
              <IconButton
                label={voiceHint}
                aria-label={t('speech.command')}
                aria-description={voiceHint}
                shortcut={voiceKeys}
                icon={<Mic />}
                disabled={sending}
                onPointerEnter={voice.refreshTarget}
                onClick={voice.toggle}
              />
            )}
            {running && (
              // 语音输入时 Esc 是取消录音，不是停止
              <Tooltip content={t('composer.stop')} shortcut={voice.active ? undefined : 'Esc'}>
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
            {!voice.active && (!running || canSend) && (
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
      <EnvironmentRow
        project={project}
        conversationId={props.conversationId}
        mode={mode}
        onModeChange={props.onModeChange}
        model={model}
        onModelChange={props.onModelChange}
        thinking={thinking}
        onThinkingChange={props.onThinkingChange}
        contextMeter={props.contextMeter}
        menu={menu}
        onMenuChange={changeMenu}
        returnFocus={menuReturnFocus}
        onSwitchFolder={switchFolder}
        focusInput={() => taRef.current?.focus()}
      />
    </div>
  );
});

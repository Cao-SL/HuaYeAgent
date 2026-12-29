import type { CanonicalMessage, ContentBlock, DisplayBlock, ToolCallBlock, ToolResultBlock } from '@huaye/shared';
import { asInput, callLineChange, patchFiles, sumChanges, toolCategory, toolId, toolPath, str, type LineChange, type ToolCategory } from './tool-call';

export type ToolStatus = 'pending' | 'running' | 'done' | 'error' | 'waiting';

export interface ToolStep {
  call: ToolCallBlock;
  status: ToolStatus;
  result?: ToolResultBlock;
}

// ───────────────────────────── 分组 ─────────────────────────────

export type LayoutItem =
  | { kind: 'text'; key: string; text: string }
  /** key 取第一个调用的 ID：后面不断有新调用并进来，展开状态要跟着它走 */
  | { kind: 'tools'; key: string; calls: ToolCallBlock[] };

export interface MessageLayout {
  items: LayoutItem[];
  /** 要显示的思考内容；空串表示不显示 */
  thinking: string;
  /** 有调用还没有结果 */
  unresolved: boolean;
  /** 调用都并进了前面的消息，自己没有内容可显示 */
  blank: boolean;
  /** 这一轮回复里前面已经有显示出来的内容 */
  continuation: boolean;
}

export interface TranscriptLayout {
  byId: Map<string, MessageLayout>;
  /** 末尾那组调用所在的消息：正在流式输出的调用可以接着并进去。没有则为 null */
  openGroup: string | null;
}

export interface LayoutOptions {
  /** 合并相邻的工具调用；否则每个调用各占一行 */
  merge: boolean;
  showThinking: boolean;
}

export function thinkingText(content: ContentBlock[]): string {
  return content
    .map((b) => (b.type === 'thinking' ? b.text : ''))
    .filter(Boolean)
    .join('\n')
    .trim();
}

/** 消息末尾有提示、错误或生成的图片：后面的调用不能越过它并到前面去 */
function endsVisibly(m: CanonicalMessage): boolean {
  const { meta } = m;
  return !!(meta?.error || meta?.interrupted || meta?.runEnd || meta?.stopReason === 'max_tokens') || m.content.some((b) => b.type === 'media_output');
}

/**
 * 决定每条助手消息显示什么。一轮里的多步是多条消息，但看起来是一条回复，
 * 所以相邻的调用跨消息合并，挂在第一条上。
 *
 * @param messages 要显示的消息，不含工具结果消息
 */
export function layoutTranscript(messages: CanonicalMessage[], hasResult: (callId: string) => boolean, o: LayoutOptions): TranscriptLayout {
  const byId = new Map<string, MessageLayout>();
  let open: { owner: string; layout: MessageLayout; calls: ToolCallBlock[] } | null = null;
  let shown = false;

  for (const m of messages) {
    if (m.role !== 'assistant') {
      open = null;
      shown = false;
      continue;
    }
    const thinking = o.showThinking ? thinkingText(m.content) : '';
    if (thinking) open = null;
    const layout: MessageLayout = { items: [], thinking, unresolved: false, blank: false, continuation: shown };
    m.content.forEach((b, i) => {
      if (b.type === 'text' && b.text.trim()) {
        layout.items.push({ kind: 'text', key: `text:${i}`, text: b.text });
        open = null;
      } else if (b.type === 'tool_call') {
        if (!open || !o.merge) {
          const calls: ToolCallBlock[] = [];
          layout.items.push({ kind: 'tools', key: b.id, calls });
          open = { owner: m.id, layout, calls };
        }
        open.calls.push(b);
        if (!hasResult(b.id)) open.layout.unresolved = true;
      }
    });
    const visibleEnd = endsVisibly(m);
    if (visibleEnd) open = null;
    layout.blank = !layout.items.length && !thinking && !visibleEnd;
    if (!layout.blank) shown = true;
    byId.set(m.id, layout);
  }
  // 闭包里赋值，TS 认不出 open 可能非空
  const tail = open as { owner: string } | null;
  return { byId, openGroup: o.merge && tail ? tail.owner : null };
}

// ───────────────────────────── 摘要 ─────────────────────────────

const ORDER: readonly ToolCategory[] = ['read', 'search', 'edit', 'run', 'web', 'other'];

export interface ToolGroupSummary {
  /** 读取和编辑按文件数计（同一文件只算一次），其余按次数 */
  counts: Array<{ category: ToolCategory; count: number }>;
  /** 已完成的编辑合计；有一处算不出来就是 null */
  lines: LineChange | null;
  failed: number;
  /** 正在做的那一步；都做完了则没有 */
  current?: ToolStep;
}

function editedFiles(call: ToolCallBlock): string[] {
  const input = asInput(call.input);
  return toolId(call.name) === 'apply_patch' ? patchFiles(str(input.patch)) : [toolPath(input)];
}

export function summarizeSteps(steps: ToolStep[]): ToolGroupSummary {
  const times = new Map<ToolCategory, number>();
  const files = { read: new Set<string>(), edit: new Set<string>() };
  for (const { call } of steps) {
    const c = toolCategory(call.name);
    times.set(c, (times.get(c) ?? 0) + 1);
    // 参数里看不出是哪个文件时各算一个，宁可多算也不要漏掉
    if (c === 'read') files.read.add(toolPath(asInput(call.input)) || call.id);
    if (c === 'edit') for (const f of editedFiles(call)) files.edit.add(f || call.id);
  }
  const counts = ORDER.filter((c) => times.has(c)).map((category) => ({
    category,
    count: category === 'read' ? files.read.size : category === 'edit' ? Math.max(1, files.edit.size) : times.get(category)!,
  }));
  const edits = steps.filter((s) => s.status === 'done' && toolCategory(s.call.name) === 'edit');
  const lines = edits.length ? sumChanges(edits.map((s) => callLineChange(s.call))) : null;
  return {
    counts,
    lines: lines && lines.added + lines.removed > 0 ? lines : null,
    failed: steps.filter((s) => s.status === 'error').length,
    current: steps.find((s) => s.status === 'running') ?? steps.findLast((s) => s.status === 'pending'),
  };
}

export interface SplitSteps {
  /** 并进摘要的 */
  merged: ToolStep[];
  /** 在等批准，必须单独显示 */
  waiting: ToolStep[];
}

export function splitSteps(steps: ToolStep[]): SplitSteps {
  return {
    merged: steps.filter((s) => s.status !== 'waiting'),
    waiting: steps.filter((s) => s.status === 'waiting'),
  };
}

/** 一组调用产出的图片、视频、演示文稿。同一份演示文稿改了多次只显示一张卡片 */
export function displayBlocks(steps: ToolStep[]): DisplayBlock[] {
  const out = new Map<string, DisplayBlock>();
  for (const s of steps) {
    for (const [i, b] of (s.result?.display ?? []).entries()) {
      const key = b.type === 'deck' ? `deck:${b.deckId}` : b.type === 'media_output' ? `media:${b.assetId}` : `${b.type}:${s.call.id}:${i}`;
      out.set(key, b);
    }
  }
  return [...out.values()];
}

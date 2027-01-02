import { z } from 'zod';
import { defineTool, textResult, type ToolOutput } from '@huaye/agent-core';
import {
  MEMORY_CONTENT_MAX,
  MEMORY_DELETE_TOOL,
  MEMORY_DESCRIPTION_MAX,
  MEMORY_MAX_PER_SCOPE,
  MEMORY_READ_TOOL,
  MEMORY_SAVE_TOOL,
  MEMORY_SCOPES,
  MEMORY_TITLE_MAX,
  MEMORY_TYPES,
  summaryOf,
  type MemoryNoteBlock,
  type MemoryRecord,
} from '@huaye/shared';
import { MemoryStoreError, type Store } from '@huaye/storage';
import type { ToolServices } from '@huaye/tools';
import { memoryHeadline, memoryOwnerId, SCOPE_LABEL } from '../memory-context';
import type { HostTool, HostToolFactory, HostToolScope } from './index';

const READ_MAX = 10;

export interface MemoryToolsDeps {
  store: Pick<Store, 'getProject' | 'listMemoriesFor' | 'saveMemory' | 'deleteMemory'>;
  /** 设置里的总开关 */
  enabled(): boolean;
  /** 记忆有增删改，通知所有窗口 */
  changed(): void;
}

/** 超长时把上限和现在的长度都告诉模型，它才知道要删多少 */
const text = (what: string, max: number) =>
  z
    .string()
    .trim()
    .max(max, { error: (i) => `${what}最多 ${max} 个字${typeof i.input === 'string' ? `，现在有 ${i.input.length} 个` : ''}，请改短后重新调用` });

const MemoryId = z.string().trim().min(1);
const SaveInput = z.object({
  id: MemoryId.optional().describe('要修改的那条的 id；新建时不填'),
  scope: z.enum(MEMORY_SCOPES).describe('global：关于用户本人、所有项目都适用；project：只和当前项目有关。没有打开项目时只能用 global'),
  type: z.enum(MEMORY_TYPES).describe('user：用户是谁、偏好什么；feedback：用户对做法的纠正或认可；project：项目的约定和背景；reference：外部资料在哪里'),
  title: text('标题', MEMORY_TITLE_MAX).min(1, '标题不能为空').describe('一句话说清是什么事'),
  description: text('摘要', MEMORY_DESCRIPTION_MAX).optional().describe('一行摘要。记忆多了只会带上标题和摘要，要能据此判断该不该取正文。修改时不填则沿用原来的'),
  content: text('正文', MEMORY_CONTENT_MAX).min(1, '正文不能为空').describe('完整内容。写清适用的情况和原因；以后的会话看不到当前对话，日期写成具体的哪一天'),
});
const DeleteInput = z.object({ id: MemoryId.describe('要删除的那条的 id') });
const ReadInput = z.object({ ids: z.array(MemoryId).min(1).max(READ_MAX).describe(`要读取的记忆的 id，一次最多 ${READ_MAX} 条`) });

const sameTitle = (a: string, b: string): boolean => {
  const key = (s: string) => s.replace(/\s+/g, '').toLowerCase();
  return key(a) === key(b);
};

const note = (action: MemoryNoteBlock['action'], m: MemoryRecord): MemoryNoteBlock => ({
  type: 'memory_note',
  action,
  memoryId: m.id,
  scope: m.scope,
  memoryType: m.type,
  title: m.title,
  content: m.content,
});

/**
 * 存、删、读记忆。kind 都是 meta：只动应用自己的数据、不碰项目文件，所以任何权限模式（包括计划模式）下都不用批准。
 * 存和删不标 readOnly，免得与同一批里的其他调用并发。
 */
export function memoryTools(d: MemoryToolsDeps): HostToolFactory {
  return (scope: HostToolScope) => {
    if (!d.enabled()) return [];

    const owner = (): string | undefined => memoryOwnerId(d.store, scope.projectId);
    /** 只在这个会话看得到的范围里找，别的项目的记忆读不到也改不了 */
    const visible = (): MemoryRecord[] => d.store.listMemoriesFor(owner());
    const find = (id: string): MemoryRecord => {
      const m = visible().find((x) => x.id === id);
      if (!m) throw new Error(`没有 id 为「${id}」的记忆，可能已经删除。请核对 id。`);
      return m;
    };
    /** 可预期的失败直接把原因交给模型，不带「执行出错」之类的前缀 */
    const attempt = async (fn: () => ToolOutput): Promise<ToolOutput> => {
      try {
        // 工具在开跑时就给了模型，用户可能在这之后才关掉
        if (!d.enabled()) throw new Error('用户刚刚关闭了记忆功能，没有执行。');
        return fn();
      } catch (e) {
        return textResult(e instanceof Error ? e.message : String(e), true);
      }
    };

    const save = (i: z.infer<typeof SaveInput>): ToolOutput => {
      const projectId = i.scope === 'project' ? owner() : undefined;
      if (i.scope === 'project' && !projectId) throw new Error('当前会话没有打开项目，不能存项目记忆。确实对所有会话都适用的话，把 scope 改为 global。');
      const before = i.id === undefined ? visible().find((m) => m.scope === i.scope && sameTitle(m.title, i.title)) : find(i.id);
      let saved: MemoryRecord;
      try {
        saved = d.store.saveMemory({
          ...(before ? { id: before.id } : {}),
          scope: i.scope,
          ...(projectId ? { projectId } : {}),
          type: i.type,
          title: i.title,
          description: i.description ?? before?.description ?? '',
          content: i.content,
          source: 'ai',
          conversationId: scope.conversationId,
        });
      } catch (e) {
        if (!(e instanceof MemoryStoreError) || e.code !== 'full') throw e;
        throw new Error(`${SCOPE_LABEL[i.scope]}的记忆已经有 ${MEMORY_MAX_PER_SCOPE} 条，存不下了。先删掉过时的，或者把内容并进已有的某一条。`);
      }
      d.changed();
      const where = saved.scope === 'global' ? '全局，所有会话都会带上' : '当前项目，这个项目的会话都会带上';
      const did = !before ? '已存为新的记忆' : i.id === undefined ? '已有同名的记忆，更新了那一条' : '已更新记忆';
      return { ...textResult(`${did}「${saved.title}」。id：${saved.id}；范围：${where}。`), display: [note(before ? 'updated' : 'created', saved)] };
    };

    const remove = (id: string): ToolOutput => {
      const m = find(id);
      d.store.deleteMemory(m.id);
      d.changed();
      return { ...textResult(`已删除记忆「${m.title}」（id：${m.id}）。`), display: [note('deleted', m)] };
    };

    const read = (ids: string[]): ToolOutput => {
      const wanted = [...new Set(ids)];
      const all = visible();
      const found = wanted.flatMap((id) => all.find((m) => m.id === id) ?? []);
      const missing = wanted.filter((id) => !found.some((m) => m.id === id));
      const parts = found.map((m) => `${memoryHeadline(m)}\n范围：${SCOPE_LABEL[m.scope]}\n\n${m.content}`);
      if (missing.length) parts.push(`没有找到这些 id：${missing.join('、')}。可能已经删除，或属于别的项目。`);
      return textResult(parts.join('\n\n---\n\n'), !found.length);
    };

    return [
      defineTool<z.infer<typeof SaveInput>, ToolServices>({
        name: MEMORY_SAVE_TOOL,
        title: '存记忆',
        description:
          '存一条记忆，或修改已有的一条，以后的会话会自动带上。直接存，不必先问用户；对话里会显示存了什么，用户可以当场删掉。' +
          '该存的：用户纠正过的做法、明确说出的偏好、从代码里看不出来的项目背景和约定、外部资料的位置，以及用户说「记住……」的事。' +
          '不要存：当前任务的进度和计划、代码或项目说明里已经写明的事、只用一次的信息、密钥和个人敏感信息。' +
          '一条只讲一件事。存之前先看已有的记忆，有讲同一件事的就带上它的 id 修改，不要新建；修改是整条替换，原来还有用的内容要一起写上。同一范围里标题相同的，会当成修改那一条。',
        inputSchema: SaveInput,
        kind: 'meta',
        mainAgentOnly: true,
        describe: (i) => ({ tool: MEMORY_SAVE_TOOL, kind: 'meta', ...summaryOf('action.memorySave', { title: i.title }) }),
        execute: (i) => attempt(() => save(i)),
      }) as HostTool,

      defineTool<z.infer<typeof DeleteInput>, ToolServices>({
        name: MEMORY_DELETE_TOOL,
        title: '删记忆',
        description:
          '删除一条记忆。用户说「忘掉……」、或发现某条已经过时、不对时使用；只是内容有变化的，用 memory_save 带上 id 修改。只能删全局的和当前项目的。',
        inputSchema: DeleteInput,
        kind: 'meta',
        mainAgentOnly: true,
        describe: (i) => ({ tool: MEMORY_DELETE_TOOL, kind: 'meta', ...summaryOf('action.memoryDelete', { title: visible().find((m) => m.id === i.id)?.title ?? i.id }) }),
        execute: (i) => attempt(() => remove(i.id)),
      }) as HostTool,

      defineTool<z.infer<typeof ReadInput>, ToolServices>({
        name: MEMORY_READ_TOOL,
        title: '读记忆',
        description: '读取记忆的正文。记忆较多时，对话开头只列出一部分的标题和摘要；和当前任务有关的，用它取正文。已经给出正文的不用再读。只能读全局的和当前项目的。',
        inputSchema: ReadInput,
        kind: 'meta',
        readOnly: true,
        describe: (i) => ({ tool: MEMORY_READ_TOOL, kind: 'meta', ...summaryOf('action.memoryRead', { count: i.ids.length }) }),
        execute: (i) => attempt(() => read(i.ids)),
      }) as HostTool,
    ];
  };
}

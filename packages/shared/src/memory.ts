import { z } from 'zod';

/**
 * 记忆：跨会话保留的短笔记。
 * user：用户是谁、偏好什么；feedback：用户对做法的纠正或认可；
 * project：从代码和提交记录里看不出来的项目约定与背景；reference：外部资料在哪里。
 */
export const MEMORY_TYPES = ['user', 'feedback', 'project', 'reference'] as const;
export type MemoryType = (typeof MEMORY_TYPES)[number];

/** global：所有项目都带上；project：只在那个项目（及它的独立副本）里带上 */
export const MEMORY_SCOPES = ['global', 'project'] as const;
export type MemoryScope = (typeof MEMORY_SCOPES)[number];

export const MEMORY_TITLE_MAX = 80;
export const MEMORY_DESCRIPTION_MAX = 150;
export const MEMORY_CONTENT_MAX = 4000;
/** 一个范围里最多存多少条；到了上限要先删再存，免得越积越多、每轮都带上 */
export const MEMORY_MAX_PER_SCOPE = 100;

export interface MemoryRecord {
  id: string;
  scope: MemoryScope;
  /** scope 为 project 时必有。独立副本里创建的记到父项目名下 */
  projectId?: string;
  type: MemoryType;
  title: string;
  /** 一行摘要：放不下全文时只带它 */
  description: string;
  content: string;
  /** ai：AI 在对话里存的；user：用户在设置里写的 */
  source: 'ai' | 'user';
  /** AI 是在哪个会话里存的，供设置页跳回去看上下文 */
  conversationId?: string;
  createdAt: number;
  updatedAt: number;
}

/** 新建（不带 id）或修改（带 id）一条记忆 */
export const MemoryInputSchema = z
  .object({
    id: z.string().min(1).optional(),
    scope: z.enum(MEMORY_SCOPES),
    projectId: z.string().min(1).optional(),
    type: z.enum(MEMORY_TYPES),
    title: z.string().trim().min(1).max(MEMORY_TITLE_MAX),
    description: z.string().trim().max(MEMORY_DESCRIPTION_MAX).default(''),
    content: z.string().trim().min(1).max(MEMORY_CONTENT_MAX),
  })
  .refine((m) => m.scope === 'global' || !!m.projectId, { message: '项目记忆必须指明项目', path: ['projectId'] });
export type MemoryInput = z.input<typeof MemoryInputSchema>;

/** AI 用的三个工具。CLI 引擎下名字会带前缀（mcp__huaye__memory_save），所以判断时看结尾 */
export const MEMORY_SAVE_TOOL = 'memory_save';
export const MEMORY_DELETE_TOOL = 'memory_delete';
export const MEMORY_READ_TOOL = 'memory_read';
const endsWithTool = (name: string, tool: string): boolean => name === tool || name.endsWith(`__${tool}`);
/** 存或删记忆的调用：对话里单独显示一行，不合进工具摘要 */
export const isMemoryWriteTool = (name: string): boolean => endsWithTool(name, MEMORY_SAVE_TOOL) || endsWithTool(name, MEMORY_DELETE_TOOL);

/**
 * 存、改、删记忆之后给界面的展示块。带上当时的内容：记忆之后可能再被改或删掉，
 * 对话里这一行仍要显示当时记了什么。
 */
export interface MemoryNoteBlock {
  type: 'memory_note';
  action: 'created' | 'updated' | 'deleted';
  memoryId: string;
  scope: MemoryScope;
  memoryType: MemoryType;
  title: string;
  content: string;
}

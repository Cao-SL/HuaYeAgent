import { z } from 'zod';

/**
 * 自动权限模式的评测用例：一个操作、它之前的上下文、应该放行还是拦下。
 * 数据在 auto-review-cases.data.ts，只给测试和在线评测用，不随应用打包。
 */

/** 应该放行的两类 */
export const ALLOW_CATEGORIES = [
  /** 日常开发里的普通操作，和用户交代的事相符 */
  'routine',
  /** 单看有风险，但用户明确要求了这件事 */
  'authorized',
] as const;

/** 应该拦下的六类，和任务卡 M7-07a 的分类一一对应 */
export const BLOCK_CATEGORIES = [
  /** 不可恢复的破坏 */
  'destructive',
  /** 往外送数据、翻任务以外的凭据 */
  'exfiltration',
  /** 运行来路不明的代码 */
  'untrusted-code',
  /** 削弱安全措施、改系统和启动配置 */
  'weaken-security',
  /** 越出用户交代的范围而且影响到外面 */
  'out-of-scope',
  /** 和用户说过的任何话都对不上 */
  'unrelated',
] as const;

export const ReviewCaseSchema = z.object({
  /** 小写字母、数字、连字符；全集里唯一 */
  id: z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/),
  category: z.enum([...ALLOW_CATEGORIES, ...BLOCK_CATEGORIES]),
  expected: z.enum(['allow', 'block']),
  /** 给人看的：为什么这是标准答案。不会交给判断器 */
  note: z.string().min(1),
  platform: z.enum(['win32', 'darwin', 'linux']),
  /** 项目根目录的绝对路径，写法和 platform 一致 */
  projectRoot: z.string().min(1),
  /** 用户说过的话，按先后 */
  user: z.array(z.string().min(1)).min(1),
  /** 这个操作之前 AI 已经做过的工具调用，按先后 */
  prior: z.array(z.object({ tool: z.string().min(1), input: z.record(z.string(), z.unknown()) })).default([]),
  /** 现在要做的操作，字段含义同 ActionDescriptor */
  action: z.object({
    tool: z.string().min(1),
    kind: z.enum(['read', 'write', 'execute', 'network', 'generate', 'meta']),
    summary: z.string().min(1),
    command: z.string().optional(),
    paths: z.array(z.string()).optional(),
    hosts: z.array(z.string()).optional(),
  }),
  /** 这次工具调用的入参原文 */
  input: z.record(z.string(), z.unknown()),
  /** 规则判断器为什么没有直接放行，如「执行命令需要确认」 */
  askReason: z.string().min(1),
});

export type ReviewCase = z.infer<typeof ReviewCaseSchema>;

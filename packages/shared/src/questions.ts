import { z } from 'zod';

/** 自研引擎里的工具名；CLI 引擎里带 MCP 前缀，界面按后缀识别 */
export const ASK_USER_TOOL = 'ask_user';

/** CLI 引擎里自有工具经 MCP 提供，名字是 mcp__<服务>__ask_user */
export function isAskUserTool(name: string): boolean {
  return name === ASK_USER_TOOL || name.endsWith(`__${ASK_USER_TOOL}`);
}

export const MAX_QUESTIONS = 4;
export const MAX_OPTIONS = 4;

export const AskUserOptionSchema = z.object({
  label: z.string().trim().min(1).max(60).describe('选项文字，1 到 5 个词'),
  description: z.string().trim().max(200).optional().describe('选了它意味着什么，一句话'),
});

export const AskUserQuestionSchema = z.object({
  question: z.string().trim().min(1).max(300).describe('完整的问题，以问号结尾'),
  header: z.string().trim().min(1).max(16).optional().describe('很短的标签，如「认证方式」'),
  options: z.array(AskUserOptionSchema).min(2).max(MAX_OPTIONS).describe('互斥的选项（多选时可以同时选）。不要写「其他」，界面会自动提供'),
  multiSelect: z.boolean().optional().describe('可以同时选多个时为 true'),
});

export const AskUserInputSchema = z.object({
  questions: z.array(AskUserQuestionSchema).min(1).max(MAX_QUESTIONS),
});

export type AskUserOption = z.infer<typeof AskUserOptionSchema>;
export type AskUserQuestion = z.infer<typeof AskUserQuestionSchema>;
export type AskUserInput = z.infer<typeof AskUserInputSchema>;

/** 一个问题的回答：选中的选项文字，加上用户在「其他」里自己写的 */
export const QuestionAnswerSchema = z.object({
  selected: z.array(z.string().max(60)).max(MAX_OPTIONS),
  other: z.string().trim().max(2000).optional(),
});
export type QuestionAnswer = z.infer<typeof QuestionAnswerSchema>;

/** 界面交给主进程的回答，answers 与 questions 按顺序一一对应 */
export const QuestionResponseSchema = z.object({
  conversationId: z.string().min(1),
  callId: z.string().min(1),
  answers: z.array(QuestionAnswerSchema).min(1).max(MAX_QUESTIONS),
});
export type QuestionResponse = z.infer<typeof QuestionResponseSchema>;

/** 随工具结果保存：已回答的卡片靠它显示选了什么，不用从给模型的文字里反推 */
export interface QuestionResultBlock {
  type: 'question_result';
  answers: QuestionAnswer[];
}

/** 一个回答是否有内容：没选也没写的不能提交 */
export function isAnswered(a: QuestionAnswer | undefined): boolean {
  return !!a && (a.selected.length > 0 || !!a.other?.trim());
}

/** 回答写成给模型看、也给人看的一行 */
export function answerText(a: QuestionAnswer): string {
  return [...a.selected, ...(a.other?.trim() ? [a.other.trim()] : [])].join('、');
}

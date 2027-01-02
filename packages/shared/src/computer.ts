import { z } from 'zod';

/** 自研引擎里的工具名；CLI 引擎里带 MCP 前缀，界面按后缀识别 */
export const COMPUTER_ACCESS_TOOL = 'computer_request_access';
export const COMPUTER_SCREENSHOT_TOOL = 'computer_screenshot';
export const COMPUTER_ACTION_TOOL = 'computer_action';

export function isComputerAccessTool(name: string): boolean {
  return name === COMPUTER_ACCESS_TOOL || name.endsWith(`__${COMPUTER_ACCESS_TOOL}`);
}
export function isComputerScreenshotTool(name: string): boolean {
  return name === COMPUTER_SCREENSHOT_TOOL || name.endsWith(`__${COMPUTER_SCREENSHOT_TOOL}`);
}

export function isComputerActionTool(name: string): boolean {
  return name === COMPUTER_ACTION_TOOL || name.endsWith(`__${COMPUTER_ACTION_TOOL}`);
}

export const MAX_COMPUTER_APPS = 5;

export const ComputerAccessInputSchema = z.object({
  apps: z.array(z.string().trim().min(1).max(80)).min(1).max(MAX_COMPUTER_APPS).describe('要用的程序，用用户说的名字，如「Excel」「记事本」'),
  reason: z.string().trim().min(1).max(200).describe('为什么要用这些程序，一句话，会显示给用户'),
  control: z.boolean().optional().describe('要在里面点击、输入时写 true；只是看就不写'),
});
export type ComputerAccessInput = z.infer<typeof ComputerAccessInputSchema>;

/** 一个可以授权的程序。身份是可执行文件的完整路径，不是名字：同名的另一个程序不算同一个 */
export interface ComputerApp {
  /** 可执行文件的完整路径，小写 */
  id: string;
  /** 给人看的名字：程序自己的说明（如「Microsoft Excel」），没有就用文件名 */
  name: string;
  /** 可执行文件名，如 EXCEL.EXE */
  exe: string;
  /** 可执行文件的完整路径，原样 */
  path: string;
  /** 申请里：点了允许会给到哪一级；授权里：给了哪一级。control 包含查看 */
  access: 'view' | 'control';
}

/** 等用户决定的一次授权申请 */
export interface ComputerAccessRequest {
  callId: string;
  apps: ComputerApp[];
  reason: string;
}

/** 界面交给主进程的决定。allow 为真时 appIds 是用户同意的那几个（不给就是全部） */
export const ComputerAccessAnswerSchema = z.object({
  conversationId: z.string().min(1),
  callId: z.string().min(1),
  allow: z.boolean(),
  appIds: z.array(z.string().min(1).max(1024)).max(MAX_COMPUTER_APPS).optional(),
});
export type ComputerAccessAnswer = z.infer<typeof ComputerAccessAnswerSchema>;

/** 随工具结果保存：已经决定过的授权卡靠它显示当时问了什么、答了什么 */
export interface ComputerAccessResultBlock {
  type: 'computer_access_result';
  /** 申请时列出的程序 */
  apps: Array<Pick<ComputerApp, 'name' | 'exe'> & { /** 早先的记录里没有，当作只查看 */ access?: ComputerApp['access'] }>;
  /** 用户同意的那几个的 exe；空数组表示没同意 */
  allowed: string[];
}

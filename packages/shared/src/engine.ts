import type { Protocol } from './models';
import type { SandboxLevel } from './runtime';

/** 执行一轮对话的引擎：本机的 Claude CLI，或自研的 agent-core 循环（ADR 0003） */
export type EngineKind = 'cli' | 'builtin';

/** 模型设为由 CLI 运行、实际却用了内置引擎的原因 */
export type EngineFallback = 'docker' | 'remote' | 'attachments' | 'cli_missing' | 'cli_outdated' | 'cli_unusable';

export type CliAvailability = 'ok' | 'not_found' | 'too_old' | 'unusable';

/** 没有手动设置时的默认值：官方只支持 Claude 模型，其他模型要用户自己开启 */
export function defaultEngine(modelId: string): EngineKind {
  return isClaudeModel(modelId) ? 'cli' : 'builtin';
}

export function isClaudeModel(modelId: string): boolean {
  return /claude/i.test(modelId);
}

/** CLI 只会说 Anthropic 协议，其他协议的模型没有选择余地 */
export function canUseCli(protocol: Protocol): boolean {
  return protocol === 'anthropic';
}

export interface EngineRouteInput {
  protocol: Protocol;
  modelId: string;
  /** 用户的手动设置；没有则按默认值 */
  engine?: EngineKind;
  sandbox?: SandboxLevel;
  /** 项目在 SSH 主机或 WSL 里。CLI 只能在本机运行，碰不到远程的文件（ADR 0004） */
  remote?: boolean;
  /** 本轮消息带有 CLI 传不了的附件（常见图片和 PDF 以外的格式） */
  unsupportedAttachments: boolean;
  cli: CliAvailability;
}

export interface EngineRoute {
  engine: EngineKind;
  /** 只在「本该走 CLI」时才有；模型本来就用内置引擎不算退回 */
  fallback?: EngineFallback;
}

const CLI_FALLBACK: Record<Exclude<CliAvailability, 'ok'>, EngineFallback> = {
  not_found: 'cli_missing',
  too_old: 'cli_outdated',
  unusable: 'cli_unusable',
};

/** 决定这一轮用哪个引擎（ADR 0003 §1）。 */
export function routeEngine(i: EngineRouteInput): EngineRoute {
  if (!canUseCli(i.protocol) || (i.engine ?? defaultEngine(i.modelId)) !== 'cli') return { engine: 'builtin' };
  if (i.remote) return { engine: 'builtin', fallback: 'remote' };
  if (i.sandbox === 'docker') return { engine: 'builtin', fallback: 'docker' };
  if (i.unsupportedAttachments) return { engine: 'builtin', fallback: 'attachments' };
  if (i.cli !== 'ok') return { engine: 'builtin', fallback: CLI_FALLBACK[i.cli] };
  return { engine: 'cli' };
}

/** 多代理编排：AI 交出一份分阶段的计划，每个阶段并行派出几个子代理 */

export const ORCHESTRATE_TOOL = 'orchestrate';

export const ORCHESTRATE_MAX_STAGES = 6;
export const ORCHESTRATE_MAX_AGENTS_PER_STAGE = 8;
/** 一份计划里子代理的总数上限：每个都是一整轮模型调用，再多多半是计划写得太碎 */
export const ORCHESTRATE_MAX_AGENTS = 16;
/** 同一阶段里同时跑几个：再多容易撞上服务商的并发限制 */
export const ORCHESTRATE_CONCURRENCY = 4;
/** 引用进后续任务说明里的结果，每个最长这么多字 */
export const ORCHESTRATE_REF_MAX = 20_000;
/** 交回主代理、以及存下来给用户看的结论，每个最长这么多字 */
export const ORCHESTRATE_RESULT_MAX = 8000;
/** 交回主代理时，更早阶段的结果只留这么多字：它们已经喂给了后面的阶段 */
export const ORCHESTRATE_EARLY_RESULT_MAX = 1500;
/** 任务说明里引用上一阶段全部结果的写法 */
export const ORCHESTRATE_PREV_REF = '上一阶段';

export type OrchestrationAgentType = 'explore' | 'general';
export type OrchestrationAgentStatus = 'pending' | 'running' | 'done' | 'failed' | 'cancelled';

export interface OrchestrationAgent {
  label: string;
  type: OrchestrationAgentType;
  status: OrchestrationAgentStatus;
  /** 已经发起了几次工具调用 */
  steps: number;
  /** 正在做的那一步，给人看的一句话 */
  action?: string;
  durationMs?: number;
  /** 失败的原因 */
  error?: string;
  /** 结论。只出现在跑完后存下来的那一份里：运行中的进度事件发得很勤，带上它太重 */
  result?: string;
}

export interface OrchestrationStage {
  title: string;
  agents: OrchestrationAgent[];
}

export interface OrchestrationState {
  title: string;
  stages: OrchestrationStage[];
}

/** 工具结果里的展示块：跑完后的最终状态，每个子代理带结论 */
export interface OrchestrationBlock {
  type: 'orchestration';
  state: OrchestrationState;
}

export const orchestrationAgentCount = (s: OrchestrationState): number => s.stages.reduce((n, st) => n + st.agents.length, 0);

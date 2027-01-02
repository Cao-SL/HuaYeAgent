import type { ChatRequest, ModelProvider, StreamEvent, Usage } from '@huaye/shared';

/**
 * 给服务商包一层：每次请求结束时把这次请求的用量报出来。
 *
 * 标题、压缩、审核、旁聊这些请求不产生助手消息，用量没有地方落；它们各自只关心文本，
 * 逐个改成往外传用量不如在服务商这一层统一接住。
 * 调用方提前停止读取（超时、取消）时也报已经收到的部分：那部分同样计费。
 */
export function meterProvider(provider: ModelProvider, onUsage: (usage: Usage, model: string) => void): ModelProvider {
  return {
    config: provider.config,
    listModels: (signal) => provider.listModels(signal),
    async *stream(req: ChatRequest, signal: AbortSignal): AsyncIterable<StreamEvent> {
      let total: Usage | null = null;
      try {
        for await (const ev of provider.stream(req, signal)) {
          if (ev.type === 'usage') {
            // 一次请求里可能分几次报（先报输入、结束时报输出），和主循环一样相加
            const prev: Usage = total ?? { inputTokens: 0, outputTokens: 0 };
            total = {
              inputTokens: prev.inputTokens + ev.usage.inputTokens,
              outputTokens: prev.outputTokens + ev.usage.outputTokens,
              cacheReadTokens: (prev.cacheReadTokens ?? 0) + (ev.usage.cacheReadTokens ?? 0),
              cacheWriteTokens: (prev.cacheWriteTokens ?? 0) + (ev.usage.cacheWriteTokens ?? 0),
            };
          }
          yield ev;
        }
      } finally {
        if (total) {
          try {
            onUsage(total, req.model);
          } catch {
            // 记账出错不能让这次请求跟着失败
          }
        }
      }
    },
  };
}

import { z } from 'zod';
import { defineTool, textResult } from '@huaye/agent-core';
import { summaryOf } from '@huaye/shared';
import type { ToolServices } from '@huaye/tools';
import type { HostTool, HostToolFactory } from './index';
import { RunQuota } from './run-quota';

const MAX_SUGGESTIONS_PER_RUN = 2;

const SuggestInput = z.object({
  title: z.string().trim().min(1).max(80).describe('任务标题，一句话说清要做什么'),
  prompt: z
    .string()
    .trim()
    .min(1)
    .max(4000)
    .describe('新会话的第一条消息。新会话看不到当前对话，要写全背景、相关文件路径和期望结果'),
  reason: z.string().trim().max(300).optional().describe('为什么值得单独处理，给用户看'),
});

/** 建议任务卡：只把建议展示给用户，是否开始由用户点按钮决定 */
export function taskTools(): HostToolFactory {
  const quota = new RunQuota(MAX_SUGGESTIONS_PER_RUN);
  return ({ conversationId }) => [
    defineTool<z.infer<typeof SuggestInput>, ToolServices>({
      name: 'suggest_task',
      title: '建议任务',
      description:
        `把一件与当前任务无关、值得单独处理的事建议给用户，例如顺带看到的 bug、可以并行进行的独立工作。用户会看到一张卡片，可以选择开新会话去做、在当前会话做，或者忽略。一轮里最多建议 ${MAX_SUGGESTIONS_PER_RUN} 个。` +
        '不要用来汇报当前任务的进度或下一步，也不要用来代替本来就该完成的工作。子代理不要使用，把发现写进汇报即可。',
      summary: '发现与当前任务无关、值得单独处理的事时，建议用户另开会话去做',
      inputSchema: SuggestInput,
      kind: 'meta',
      readOnly: true,
      loading: 'deferred',
      describe: (i) => ({ tool: 'suggest_task', kind: 'meta', ...summaryOf('action.suggestTask', { title: i.title }) }),
      async execute(i, ctx) {
        if (!quota.take(conversationId, ctx.runId)) {
          return textResult(`这一轮已经建议了 ${MAX_SUGGESTIONS_PER_RUN} 个任务，不再展示新的建议。继续当前任务，其余发现可以在最后的回复里简单提一句。`, true);
        }
        return {
          ...textResult('已向用户展示建议，是否开始由用户决定；不要自己去做这件事，继续当前任务。'),
          display: [{ type: 'task_suggestion', title: i.title, prompt: i.prompt, ...(i.reason ? { reason: i.reason } : {}) }],
        };
      },
    }) as HostTool,
  ];
}

import { defineTool, textResult } from '@huaye/agent-core';
import { answerText, ASK_USER_TOOL, AskUserInputSchema, summaryOf, type AskUserInput } from '@huaye/shared';
import type { ToolServices } from '@huaye/tools';
import type { PendingQuestions } from '../pending-questions';
import type { HostTool, HostToolFactory } from './index';
import { RunQuota } from './run-quota';

const MAX_ASKS_PER_RUN = 3;

/** 提问卡：卡片由界面按这次调用的入参画出，这里只负责等回答 */
export function askTools(questions: PendingQuestions): HostToolFactory {
  const quota = new RunQuota(MAX_ASKS_PER_RUN);
  return ({ conversationId }) => [
    defineTool<AskUserInput, ToolServices>({
      name: ASK_USER_TOOL,
      title: '提问',
      description:
        '给用户一张带选项的卡片，等用户选完再继续。只在选择会明显影响结果、又无法从对话、代码或项目约定里判断时才用；能自己定的就自己定，并在回复里说明选了什么。' +
        '相关的问题放在一次调用里一起问，一轮里不要连续提问。推荐的选项放第一个，并在文字后加「（推荐）」。不要写「其他」选项，界面会自动提供。' +
        '不要用来征求执行操作的许可，需要批准的操作会自动询问用户。子代理不要使用，把疑问写进汇报即可。',
      inputSchema: AskUserInputSchema,
      kind: 'meta',
      readOnly: true,
      // 用户可能过很久才回来
      timeoutMs: 0,
      awaitsUser: true,
      describe: (i) => ({ tool: ASK_USER_TOOL, kind: 'meta', ...summaryOf('action.askUser', { question: i.questions[0]!.question }) }),
      async execute(i, ctx) {
        if (questions.current(conversationId)) {
          return textResult('已经有一个提问在等用户回答，这一个没有展示。需要问几件事时，放在同一次调用的 questions 里。', true);
        }
        if (!quota.take(conversationId, ctx.runId)) {
          return textResult(`这一轮已经提问 ${MAX_ASKS_PER_RUN} 次，不再展示新的提问。按现有信息自己决定，并在回复里说明你的选择。`, true);
        }
        const answers = await questions.wait(conversationId, ctx.callId, i, ctx.signal);
        const lines = i.questions.map((q, n) => `${q.question} → ${answerText(answers[n]!)}`);
        return { ...textResult(`${lines.join('\n')}\n\n这是用户的回答，按它继续。`), display: [{ type: 'question_result', answers }] };
      },
    }) as HostTool,
  ];
}

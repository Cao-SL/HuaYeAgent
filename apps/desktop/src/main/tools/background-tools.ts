import { z } from 'zod';
import { defineTool, textResult } from '@huaye/agent-core';
import { summaryOf } from '@huaye/shared';
import { truncateMiddle, type ToolServices } from '@huaye/tools';
import { statusText, type BackgroundTasks, type ReadResult } from '../background-tasks';
import type { HostTool, HostToolFactory } from './index';

/** 启动后先看这么久：端口被占、命令写错多半马上就会退出 */
const FIRST_LOOK_MS = 1000;
/** 等到第一段输出后再收集一小会儿，免得逐行打印的命令每次只返回一行 */
const SETTLE_MS = 300;
const MAX_WAIT_MS = 30_000;

const StartInput = z.object({
  command: z.string().trim().min(1).describe('要执行的命令'),
  description: z.string().optional().describe('用一句话说明这个命令的作用（展示给用户）'),
});
const TaskId = z.string().min(1).max(50).describe('后台命令的 ID，如 bg_1');
const OutputInput = z.object({
  id: TaskId,
  wait_ms: z.number().int().min(0).max(MAX_WAIT_MS).optional().describe('没有新输出时最多等多少毫秒，默认 0；有新输出或命令结束就提前返回'),
});
const KillInput = z.object({ id: TaskId });

function render(r: ReadResult): string {
  const body = truncateMiddle(r.output.trimEnd());
  return [...(r.dropped ? ['（输出太多，前面没读过的部分已丢弃）'] : []), body || '（没有新输出）', '', `[${r.task.id} ${statusText(r.task)}]`].join('\n');
}

const cancelled = (): Error => Object.assign(new Error('cancelled'), { name: 'AbortError' });

/** 让命令在后台运行、读取输出、停止。只能操作当前会话的后台命令 */
export function backgroundTools(tasks: BackgroundTasks): HostToolFactory {
  return ({ conversationId: cid, projectRoot }) => {
    // 与内置的 shell 一致：没打开项目就没有执行命令的能力
    if (!projectRoot) return [];

    const missing = (id: string) => {
      const ids = tasks.list(cid).map((t) => t.id);
      return textResult(`没有 ID 为「${id}」的后台命令。${ids.length ? `现有：${ids.join('、')}。` : '当前没有后台命令；重启应用后，之前的都已结束。'}`, true);
    };

    return [
      defineTool<z.infer<typeof StartInput>, ToolServices>({
        name: 'shell_background',
        title: '后台执行命令',
        description:
          '在项目目录中启动一个 shell 命令并让它在后台继续运行，马上返回 ID 和刚开始的输出。适合开发服务器、监听模式的构建或测试、耗时很长的命令；这一轮结束后命令仍会继续运行。' +
          '需要等结果才能继续的命令用普通的执行命令工具，不要用这个。用 shell_output 查看输出，不再需要时用 shell_kill 停止。' +
          '命令末尾不要加 &。环境变量里有 CI=1，需要监听模式时请显式写出参数（如 --watch）。',
        inputSchema: StartInput,
        kind: 'execute',
        describe: (i, ctx) => ({
          // 填 shell：用户针对执行命令设的允许 / 拒绝规则对后台命令同样有效，不能靠换个工具绕过
          tool: 'shell',
          kind: 'execute',
          ...(i.description
            ? summaryOf('action.shellBackgroundDescribed', { description: i.description, command: i.command })
            : summaryOf('action.shellBackground', { command: i.command })),
          command: i.command,
          paths: [ctx.cwd],
        }),
        async execute(i, ctx) {
          if (!ctx.exec) return textResult('当前会话不允许执行命令（未打开项目）。', true);
          let id: string;
          try {
            ({ id } = tasks.start({ conversationId: cid, command: i.command, description: i.description, exec: ctx.exec, cwd: ctx.cwd }));
          } catch (e) {
            return textResult(e instanceof Error ? e.message : String(e), true);
          }
          await tasks.wait(cid, id, { ms: FIRST_LOOK_MS, signal: ctx.signal });
          if (ctx.signal.aborted) {
            // 这次调用会被记为没有完成，模型拿不到 ID，命令不能留在后台没人管
            void tasks.kill(cid, id);
            throw cancelled();
          }
          const r = tasks.read(cid, id);
          if (!r) return missing(id);
          const { status } = r.task;
          const head =
            status === 'running' ? `已在后台启动，ID 为 ${id}。用 shell_output 查看输出，用 shell_kill 停止。` : `命令（${id}）启动后很快就结束了。`;
          return textResult(`${head}\n\n${render(r)}`, status !== 'running' && status !== 'exited');
        },
      }) as HostTool,

      defineTool<z.infer<typeof OutputInput>, ToolServices>({
        name: 'shell_output',
        title: '查看后台输出',
        description: '返回后台命令自上次查看以来的新输出和当前状态。要等它启动完成或跑完时用 wait_ms，不要连续反复查看。',
        inputSchema: OutputInput,
        kind: 'read',
        readOnly: true,
        describe: (i) => ({ tool: 'shell_output', kind: 'read', ...summaryOf('action.shellOutput', { id: i.id }) }),
        async execute(i, ctx) {
          const deadline = Date.now() + (i.wait_ms ?? 0);
          const left = (): number => Math.max(0, deadline - Date.now());
          if (i.wait_ms) {
            await tasks.wait(cid, i.id, { ms: left(), signal: ctx.signal, output: true });
            await tasks.wait(cid, i.id, { ms: Math.min(SETTLE_MS, left()), signal: ctx.signal });
          }
          // 取消后结果会被丢掉，这时读取会让这段输出再也看不到
          if (ctx.signal.aborted) throw cancelled();
          const r = tasks.read(cid, i.id);
          return r ? textResult(render(r)) : missing(i.id);
        },
      }) as HostTool,

      defineTool<z.infer<typeof KillInput>, ToolServices>({
        name: 'shell_kill',
        title: '停止后台命令',
        description: '停止一个后台命令，连同它启动的所有子进程。已经结束的命令再停止也没有影响。',
        inputSchema: KillInput,
        // meta 不需要批准：只能停掉本会话自己启动的命令，启动时已经批准过
        kind: 'meta',
        describe: (i) => ({ tool: 'shell_kill', kind: 'meta', ...summaryOf('action.shellKill', { id: i.id }) }),
        async execute(i) {
          await tasks.kill(cid, i.id);
          const r = tasks.read(cid, i.id);
          return r ? textResult(render(r)) : missing(i.id);
        },
      }) as HostTool,

      defineTool<Record<string, never>, ToolServices>({
        name: 'shell_list',
        title: '列出后台命令',
        description: '列出当前会话的后台命令：ID、状态、命令。',
        summary: '列出当前会话的后台命令及其状态',
        inputSchema: z.object({}) as z.ZodType<Record<string, never>>,
        kind: 'read',
        readOnly: true,
        loading: 'deferred',
        describe: () => ({ tool: 'shell_list', kind: 'read', ...summaryOf('action.shellList') }),
        async execute() {
          const list = tasks.list(cid);
          if (!list.length) return textResult('当前会话没有后台命令。');
          return textResult(list.map((t) => `- ${t.id}｜${statusText(t)}｜${t.command.replace(/\s+/g, ' ').trim().slice(0, 200)}`).join('\n'));
        },
      }) as HostTool,
    ];
  };
}

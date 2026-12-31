import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  buildSystemPrompt,
  createTodoWriteTool,
  FileReadState,
  runAgent,
  selectProfile,
  StepInterrupter,
  type AgentDeps,
  type ToolContext,
} from '@huaye/agent-core';
import { createPermissionChecker } from '@huaye/permissions';
import { createProvider, getModelInfo } from '@huaye/providers';
import { createExecutor, createGuardedFs, detectShell } from '@huaye/sandbox';
import { messageText, newId, type CanonicalMessage, type PermissionContext, type ToolResultBlock, type TurnContext, type Usage } from '@huaye/shared';
import { createBuiltinTools, type ToolServices } from '@huaye/tools';
// 直接用应用里的引擎代码：闸门、权限和工具清单都要与用户实际用到的一致
import { buildCliSystemPrompt, runCliTurn, withTurnContext, type CliTurnParams } from '../../apps/desktop/src/main/cli-engine';
import type { Endpoint } from './env';
import { emptyMetrics, type RunMetrics } from './metrics';
import type { EvalTask } from './task';
import { prepareWorkDir, removeWorkDir, runJudge } from './workspace';

export interface HarnessRunOptions {
  keep: boolean;
  thinking: boolean;
  verbose: boolean;
  /** 给出时由 Claude CLI 引擎运行，否则用自研循环 */
  cli?: CliTurnParams['command'];
  /** 写入完整对话记录的路径，便于事后分析模型在哪一步卡住 */
  transcriptPath?: string;
}

const MEMORY_FILES = ['AGENTS.md', 'CLAUDE.md', '.huaye/instructions.md'];

async function loadProjectMemory(root: string): Promise<string> {
  for (const name of MEMORY_FILES) {
    try {
      return await readFile(path.join(root, name), 'utf8');
    } catch {
      // 尝试下一个
    }
  }
  return '';
}

/** 评测里没有资产库：编程任务用不到，误用时给模型一个明确的错误而不是崩溃。 */
const evalServices: ToolServices = {
  assets: {
    save: () => Promise.reject(new Error('评测环境不提供资产存储')),
    read: () => Promise.resolve(null),
  },
};

function resultText(r: ToolResultBlock): string {
  return r.content.map((b) => (b.type === 'text' ? b.text : `[${b.type}]`)).join('\n');
}

function brief(input: unknown): string {
  const s = JSON.stringify(input) ?? '';
  return s.length > 120 ? `${s.slice(0, 117)}...` : s;
}

/**
 * 与 apps/desktop 的 AgentService 相同的装配方式（provider + 工具 + 权限 + 沙箱 + GuardedFs + runAgent），
 * 去掉了 Electron、存储、检查点与审批 UI。装配一旦偏离应用，评测分数就不代表用户实际体验，
 * 所以这里刻意不加任何评测专用的提示词或工具。
 */
export async function runHuaye(task: EvalTask, endpoint: Endpoint, opts: HarnessRunOptions): Promise<RunMetrics> {
  const m = emptyMetrics(task.id, 'huaye');
  const workDir = await prepareWorkDir(task, 'huaye');
  const log = (s: string) => {
    if (opts.verbose) console.log(`  [${task.id}/huaye] ${s}`);
  };
  const started = Date.now();
  const ctrl = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    ctrl.abort();
  }, task.timeoutSec * 1000);

  const produced: CanonicalMessage[] = [];
  let configDir: string | undefined;
  try {
    const providerConfig = {
      id: 'eval',
      name: `eval-${endpoint.protocol}`,
      protocol: endpoint.protocol,
      apiKey: endpoint.apiKey,
      enabled: true,
      ...(endpoint.baseURL ? { baseURL: endpoint.baseURL } : {}),
    };
    const provider = createProvider(providerConfig);
    const info = getModelInfo(endpoint.protocol, endpoint.model, 'eval');
    const fs = createGuardedFs({ cwd: workDir, readRoots: [], writeRoots: [workDir] });
    const exec = createExecutor('host-restricted', { workspaceRoot: workDir, allowedRoots: [workDir] });
    const shell = detectShell();
    const tools = createBuiltinTools({ files: true, shell: true, web: false, search: false, image: false, video: false, deck: false });
    // 与 agent-service 保持一致：harness 工具与 profile 同样参与评测
    tools.register(createTodoWriteTool<ToolServices>());
    const profile = selectProfile(endpoint.model, endpoint.protocol);
    const readState = new FileReadState();
    const checker = createPermissionChecker();
    const permissionContext = (): PermissionContext => ({ mode: 'auto', projectRoot: workDir, extraWritableRoots: [], rules: [] });

    const system = buildSystemPrompt({
      platform: process.platform,
      projectRoot: workDir,
      projectName: task.id,
      projectMemory: await loadProjectMemory(workDir),
      shell,
      sandboxLevel: 'host-restricted',
      profile,
    });

    const thinkingOn = opts.thinking && info.capabilities.thinking;
    const maxTokens = Math.min(info.maxOutputTokens || 8192, thinkingOn ? 32000 : 16000);
    const conversationId = newId('evalconv');
    const context: TurnContext = { date: new Date().toISOString().slice(0, 10), mode: 'auto' };
    const userMsg: CanonicalMessage = {
      id: newId('msg'),
      role: 'user',
      content: [{ type: 'text', text: task.prompt }],
      createdAt: Date.now(),
      meta: { context },
    };
    produced.push(userMsg);

    const deps: AgentDeps<ToolServices> = {
      provider,
      tools,
      permissions: checker,
      permissionContext,
      // auto 模式下仍会对少数操作请求批准；评测无人值守，一律放行并计数，次数本身也是体验指标
      requestApproval: async (req) => {
        m.approvals++;
        log(`auto-approve: ${req.action.summary}`);
        return { requestId: req.id, choice: 'allow_once' };
      },
      toolContext: (call, signal, progress): ToolContext<ToolServices> => ({
        cwd: workDir,
        projectRoot: workDir,
        conversationId,
        runId: 'eval',
        callId: call.id,
        fs,
        exec,
        signal,
        progress,
        readState,
        services: evalServices,
      }),
      describeContext: () => ({
        cwd: workDir,
        projectRoot: workDir,
        resolvePath: (p) => (path.isAbsolute(p) ? p : path.join(workDir, p)),
      }),
      emit: (e) => {
        if (e.type === 'message_end') {
          produced.push(e.message);
          if (e.message.role === 'assistant') {
            m.steps++;
            for (const b of e.message.content) {
              if (b.type !== 'tool_call') continue;
              m.toolUsage[b.name] = (m.toolUsage[b.name] ?? 0) + 1;
              log(`→ ${b.name} ${brief(b.input)}`);
            }
          }
        } else if (e.type === 'tool_result' && e.result.isError) {
          const message = resultText(e.result).slice(0, 400);
          m.toolErrorDetails.push({ tool: e.result.name, message });
          log(`✗ ${e.result.name}: ${message.split('\n')[0]}`);
        }
      },
    };

    const runCli = async (command: CliTurnParams['command']) => {
      configDir = await mkdtemp(path.join(tmpdir(), 'huaye-eval-cli-'));
      const r = await runCliTurn(deps, {
        runId: 'eval',
        conversationId,
        command,
        provider: providerConfig,
        model: endpoint.model,
        info,
        cwd: workDir,
        projectRoot: workDir,
        configDir,
        systemPrompt: buildCliSystemPrompt({ projectMemory: await loadProjectMemory(workDir) }),
        history: withTurnContext([userMsg], context),
        contextStart: null,
        session: null,
        maxSteps: task.maxSteps,
        thinking: { enabled: thinkingOn },
        interrupter: new StepInterrupter(),
        takeQueued: async () => [],
        signal: ctrl.signal,
        fs,
        snapshot: async () => undefined,
      });
      const usage: Usage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
      for (const u of r.messages.flatMap((x) => x.meta?.usage ?? [])) {
        usage.inputTokens += u.inputTokens;
        usage.outputTokens += u.outputTokens;
        usage.cacheReadTokens! += u.cacheReadTokens ?? 0;
        usage.cacheWriteTokens! += u.cacheWriteTokens ?? 0;
      }
      return { ...r, usage };
    };

    const runBuiltin = () => runAgent<ToolServices>(
      deps,
      {
        conversationId,
        model: endpoint.model,
        system,
        profile,
        history: [userMsg],
        maxSteps: task.maxSteps,
        maxTokens,
        thinking: thinkingOn ? { enabled: true, budgetTokens: 10000 } : undefined,
        toolsEnabled: true,
        signal: ctrl.signal,
      },
    );
    const result = opts.cli ? await runCli(opts.cli) : await runBuiltin();

    m.endReason = timedOut ? 'timeout' : result.reason;
    if (result.error) m.error = result.error;
    // 适配器的 inputTokens 不含缓存部分；这里按“总输入”统计，才能与 Claude Code 对照
    m.cacheReadTokens = result.usage.cacheReadTokens ?? 0;
    m.inputTokens = result.usage.inputTokens + m.cacheReadTokens + (result.usage.cacheWriteTokens ?? 0);
    m.outputTokens = result.usage.outputTokens;
    const lastAssistant = [...result.messages].reverse().find((x) => x.role === 'assistant');
    m.finalText = lastAssistant ? messageText(lastAssistant).slice(0, 600) : '';
  } catch (e) {
    m.endReason = 'error';
    m.error = e instanceof Error ? e.message : String(e);
  } finally {
    clearTimeout(timer);
    if (configDir) await rm(configDir, { recursive: true, force: true, maxRetries: 3 }).catch(() => undefined);
  }
  m.wallMs = Date.now() - started;
  m.toolCalls = Object.values(m.toolUsage).reduce((a, b) => a + b, 0);
  m.toolErrors = m.toolErrorDetails.length;

  const judge = await runJudge(task, workDir);
  m.success = judge.pass;
  m.judgeOutput = judge.output;
  m.status = judge.pass ? 'pass' : m.endReason === 'error' && m.steps === 0 ? 'error' : 'fail';

  if (opts.transcriptPath) {
    await writeFile(opts.transcriptPath, JSON.stringify({ task: task.id, agent: 'huaye', messages: produced }, null, 2));
  }
  if (opts.keep) m.workDir = workDir;
  else await removeWorkDir(workDir);
  return m;
}

import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import type { Endpoint } from './env';
import { emptyMetrics, type RunMetrics } from './metrics';
import type { EvalTask } from './task';
import { prepareWorkDir, removeWorkDir, runJudge, runProcess } from './workspace';

export interface ClaudeCli {
  path: string;
  /** npm 全局安装在 Windows 上是 .cmd 包装脚本，只能经由 shell 启动 */
  shell: boolean;
}

/** 在 PATH 中查找 claude；找不到返回 null，由调用方跳过对照组。 */
export function findClaudeCli(env: NodeJS.ProcessEnv = process.env): ClaudeCli | null {
  const pathVar = Object.entries(env).find(([k]) => k.toUpperCase() === 'PATH')?.[1] ?? '';
  const win = process.platform === 'win32';
  const names = win ? ['claude.exe', 'claude.cmd', 'claude.bat'] : ['claude'];
  for (const dir of pathVar.split(path.delimiter).filter(Boolean)) {
    for (const name of names) {
      const p = path.join(dir, name);
      if (existsSync(p)) return { path: p, shell: win && !name.endsWith('.exe') };
    }
  }
  return null;
}

// claude -p --output-format json 的结果对象，只取用得到的字段；其余字段随版本变化，不做约束
const ClaudeResultSchema = z
  .object({
    type: z.literal('result'),
    subtype: z.string(),
    is_error: z.boolean().optional(),
    num_turns: z.number().optional(),
    result: z.string().optional(),
    total_cost_usd: z.number().optional(),
    usage: z
      .object({
        input_tokens: z.number().optional(),
        output_tokens: z.number().optional(),
        cache_read_input_tokens: z.number().optional(),
        cache_creation_input_tokens: z.number().optional(),
      })
      .loose()
      .optional(),
  })
  .loose();

function parseResult(stdout: string): z.infer<typeof ClaudeResultSchema> | null {
  const lines = stdout.trim().split(/\r?\n/).reverse();
  for (const line of lines) {
    if (!line.trimStart().startsWith('{')) continue;
    try {
      const parsed = ClaudeResultSchema.safeParse(JSON.parse(line));
      if (parsed.success) return parsed.data;
    } catch {
      // 不是 JSON，继续往前找
    }
  }
  return null;
}

/**
 * 子进程环境：显式覆盖 ANTHROPIC_* 指向与 HuaYe 相同的端点和模型。
 * 去掉残留的 ANTHROPIC_AUTH_TOKEN：它优先于 API key，会让对照组悄悄换了身份或端点。
 */
function claudeEnv(endpoint: Endpoint): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const k of Object.keys(env)) if (/^ANTHROPIC_/i.test(k)) delete env[k];
  env['ANTHROPIC_API_KEY'] = endpoint.apiKey;
  if (endpoint.baseURL) env['ANTHROPIC_BASE_URL'] = endpoint.baseURL;
  env['ANTHROPIC_MODEL'] = endpoint.model;
  // 后台的小模型请求（标题、摘要）也要走同一模型，否则第三方端点会因模型名不存在而报错
  env['ANTHROPIC_SMALL_FAST_MODEL'] = endpoint.model;
  env['ANTHROPIC_DEFAULT_HAIKU_MODEL'] = endpoint.model;
  env['ANTHROPIC_DEFAULT_SONNET_MODEL'] = endpoint.model;
  env['ANTHROPIC_DEFAULT_OPUS_MODEL'] = endpoint.model;
  env['CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC'] = '1';
  return env;
}

export async function runClaudeCode(
  task: EvalTask,
  endpoint: Endpoint,
  cli: ClaudeCli,
  opts: { keep: boolean; transcriptPath?: string },
): Promise<RunMetrics> {
  const m = emptyMetrics(task.id, 'claude-code');
  m.toolCalls = null;
  m.toolErrors = null;
  const workDir = await prepareWorkDir(task, 'cc');
  const started = Date.now();
  const args = ['-p', '--output-format', 'json', '--permission-mode', 'bypassPermissions', '--max-turns', String(task.maxSteps)];
  // 提示词走 stdin：经 cmd.exe 启动 .cmd 时，引号和换行无法可靠地转义
  const r = await runProcess(cli.path, args, {
    cwd: workDir,
    env: claudeEnv(endpoint),
    timeoutMs: task.timeoutSec * 1000,
    input: task.prompt,
    shell: cli.shell,
  });
  m.wallMs = Date.now() - started;

  const res = parseResult(r.stdout);
  if (r.timedOut) m.endReason = 'timeout';
  else if (!res) {
    m.endReason = 'error';
    m.error = `无法解析 claude 输出（退出码 ${r.code}）：${(r.stderr || r.stdout).trim().slice(-400)}`;
  } else {
    m.endReason = res.subtype === 'success' ? 'done' : res.subtype === 'error_max_turns' ? 'max_steps' : res.subtype;
    if (res.is_error && res.result) m.error = res.result.slice(0, 400);
    m.steps = res.num_turns ?? 0;
    m.inputTokens = (res.usage?.input_tokens ?? 0) + (res.usage?.cache_creation_input_tokens ?? 0) + (res.usage?.cache_read_input_tokens ?? 0);
    m.outputTokens = res.usage?.output_tokens ?? 0;
    m.cacheReadTokens = res.usage?.cache_read_input_tokens ?? 0;
    if (res.total_cost_usd !== undefined) m.costUsd = res.total_cost_usd;
    m.finalText = (res.result ?? '').slice(0, 600);
  }

  const judge = await runJudge(task, workDir);
  m.success = judge.pass;
  m.judgeOutput = judge.output;
  m.status = judge.pass ? 'pass' : m.endReason === 'error' && m.steps === 0 ? 'error' : 'fail';

  if (opts.transcriptPath) {
    await writeFile(opts.transcriptPath, JSON.stringify({ task: task.id, agent: 'claude-code', stdout: r.stdout, stderr: r.stderr.slice(-4000) }, null, 2));
  }
  if (opts.keep) m.workDir = workDir;
  else await removeWorkDir(workDir);
  return m;
}

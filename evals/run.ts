/**
 * HuaYe harness 评测：`pnpm eval [选项]`。调用真实 API，不进 CI、不属于 `pnpm test`。
 * 用法见 evals/README.md。
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { ClaudeCliService } from '../apps/desktop/src/main/claude-cli-service';
import { findClaudeCli, runClaudeCode, type ClaudeCli } from './src/claude-code';
import { describeEndpoint, loadEnv, resolveEndpoint, type Endpoint, type EvalProtocol } from './src/env';
import { runHuaye } from './src/huaye';
import { aggregateRuns, emptyMetrics, type AgentKind, type RunMetrics } from './src/metrics';
import { formatByTag, formatResults, formatSummary, summarize } from './src/report';
import { loadTasks, type EvalTask } from './src/task';
import { prepareWorkDir, removeWorkDir, runJudge } from './src/workspace';

const EVALS_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(EVALS_DIR, '..');
const PROTOCOLS: readonly EvalProtocol[] = ['openai', 'anthropic', 'gemini'];

const HELP = `用法：pnpm eval [选项]

  --protocol <openai|anthropic|gemini>  使用的协议，默认 anthropic
  --model <id>                          模型，默认取 .env 中的 <PROTOCOL>_MODEL
  --base-url <url>                      覆盖 .env 中的 <PROTOCOL>_BASE_URL
  --task <id>                           只跑指定任务，可重复
  --concurrency <n>                     并发数，默认 2
  --repeat <n>                          每个任务重复跑 n 次，报告 pass@n / 通过率与步数、token 的均值±标准差
  --engine <builtin|cli>                HuaYe 用哪个引擎：自研循环（默认）或本机的 Claude CLI（仅 anthropic 协议）
  --ab claude                           同时用 Claude Code CLI 跑同一任务做对照
  --thinking                            开启扩展思考（模型支持时）
  --keep                                保留临时工作目录，便于排查
  --verbose                             打印每次工具调用
  --check                               不调用模型：校验任务清单，并确认未修改的 fixture 判定为失败
  --list                                列出全部任务
  --env-file <path>                     默认仓库根目录 .env
  -h, --help
`;

function parseCli() {
  const { values } = parseArgs({
    options: {
      protocol: { type: 'string' },
      model: { type: 'string' },
      'base-url': { type: 'string' },
      task: { type: 'string', multiple: true },
      concurrency: { type: 'string' },
      repeat: { type: 'string' },
      engine: { type: 'string' },
      ab: { type: 'string' },
      thinking: { type: 'boolean' },
      keep: { type: 'boolean' },
      verbose: { type: 'boolean' },
      check: { type: 'boolean' },
      list: { type: 'boolean' },
      'env-file': { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
    strict: true,
    allowPositionals: false,
  });
  const protocol = (values.protocol ?? 'anthropic') as EvalProtocol;
  if (!PROTOCOLS.includes(protocol)) throw new Error(`--protocol 只能是 ${PROTOCOLS.join(' / ')}`);
  const concurrency = Number(values.concurrency ?? 2);
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 16) throw new Error('--concurrency 必须是 1~16 的整数');
  const repeat = Number(values.repeat ?? 1);
  if (!Number.isInteger(repeat) || repeat < 1 || repeat > 20) throw new Error('--repeat 必须是 1~20 的整数');
  const engine = values.engine ?? 'builtin';
  if (engine !== 'builtin' && engine !== 'cli') throw new Error('--engine 只能是 builtin / cli');
  if (engine === 'cli' && protocol !== 'anthropic') throw new Error('--engine cli 只支持 anthropic 协议');
  if (values.ab !== undefined && values.ab !== 'claude') throw new Error('--ab 目前只支持 claude');
  return {
    protocol,
    model: values.model,
    baseURL: values['base-url'],
    tasks: values.task ?? [],
    concurrency,
    repeat,
    engine,
    ab: values.ab === 'claude',
    thinking: values.thinking ?? false,
    keep: values.keep ?? false,
    verbose: values.verbose ?? false,
    check: values.check ?? false,
    list: values.list ?? false,
    envFile: path.resolve(values['env-file'] ?? path.join(REPO_ROOT, '.env')),
    help: values.help ?? false,
  };
}

function selectTasks(all: EvalTask[], ids: string[]): EvalTask[] {
  if (!ids.length) return all;
  const unknown = ids.filter((id) => !all.some((t) => t.id === id));
  if (unknown.length) throw new Error(`未知任务：${unknown.join(', ')}。可用 --list 查看全部任务`);
  return all.filter((t) => ids.includes(t.id));
}

async function pool<T, R>(items: T[], concurrency: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));
  return out;
}

function gitRevision(): string {
  try {
    const rev = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: REPO_ROOT, encoding: 'utf8' }).trim();
    const dirty = execFileSync('git', ['status', '--porcelain', '--', 'packages'], { cwd: REPO_ROOT, encoding: 'utf8' }).trim();
    // 只看 packages/：harness 代码有未提交改动时，分数不能归到这个 commit 上
    return dirty ? `${rev}+dirty` : rev;
  } catch {
    return 'unknown';
  }
}

/** 未修改的 fixture 必须判定失败，否则任务本身没有区分度（或判定脚本写错了）。 */
async function checkTasks(tasks: EvalTask[]): Promise<number> {
  let bad = 0;
  for (const t of tasks) {
    const dir = await prepareWorkDir(t, 'check');
    const j = await runJudge(t, dir);
    await removeWorkDir(dir);
    if (j.pass) {
      bad++;
      console.log(`✗ ${t.id}：未修改的 fixture 竟然通过了判定`);
    } else {
      console.log(`✓ ${t.id}：${j.output.split('\n').find((l) => l.startsWith('FAIL')) ?? j.output.split('\n')[0]}`);
    }
  }
  return bad;
}

function timestamp(): string {
  return new Date().toISOString().replace(/[:.]/g, '-').replace('Z', '');
}

async function main(): Promise<number> {
  const opts = parseCli();
  if (opts.help) {
    process.stdout.write(HELP);
    return 0;
  }
  const allTasks = loadTasks(path.join(EVALS_DIR, 'tasks'));
  if (opts.list) {
    for (const t of allTasks) console.log(`${t.id.padEnd(26)} ${t.title}  [${t.tags.join(', ')}]`);
    return 0;
  }
  const tasks = selectTasks(allTasks, opts.tasks);
  if (opts.check) {
    const bad = await checkTasks(tasks);
    console.log(bad ? `\n${bad} 个任务有问题` : `\n${tasks.length} 个任务全部有效`);
    return bad ? 1 : 0;
  }

  const { vars, loadedFrom } = loadEnv(opts.envFile);
  const endpoint: Endpoint = resolveEndpoint(opts.protocol, vars, { model: opts.model, baseURL: opts.baseURL });

  // 不静默退回自研循环：那样得到的分数会记在错误的引擎上
  const detection = opts.engine === 'cli' ? await new ClaudeCliService().detect() : null;
  if (detection && !detection.ok) throw new Error(`--engine cli 需要可用的 Claude CLI（${detection.reason}）`);

  let claude: ClaudeCli | null = null;
  let claudeEndpoint: Endpoint | null = null;
  if (opts.ab) {
    claude = findClaudeCli();
    if (!claude) console.log('⚠ 未在 PATH 中找到 claude，跳过 Claude Code 对照组');
    else {
      // Claude Code 只说 Anthropic 协议：HuaYe 用别的协议时，对照组仍取 ANTHROPIC_* 配置
      claudeEndpoint =
        opts.protocol === 'anthropic' ? endpoint : resolveEndpoint('anthropic', vars, { model: opts.model });
    }
  }

  const stamp = timestamp();
  const resultsDir = path.join(EVALS_DIR, 'results');
  const transcriptDir = path.join(resultsDir, stamp);
  mkdirSync(transcriptDir, { recursive: true });

  console.log(`HuaYe 评测 · ${tasks.length} 个任务${opts.repeat > 1 ? ` × ${opts.repeat} 次` : ''} · 并发 ${opts.concurrency}`);
  console.log(`  端点：${describeEndpoint(endpoint)}${loadedFrom ? '（配置来自 .env）' : ''}`);
  if (detection?.ok) console.log(`  引擎：Claude CLI ${detection.version}`);
  if (claude && claudeEndpoint) console.log(`  对照：Claude Code（${claude.path}）· ${describeEndpoint(claudeEndpoint)}`);
  console.log('');

  type Job = { task: EvalTask; agent: AgentKind; attempt: number };
  // 按轮次排列而不是把同一任务的 N 次挤在一起：端点限流或抖动时，影响会分摊到各任务上
  const jobs: Job[] = Array.from({ length: opts.repeat }, (_, i) => i + 1).flatMap((attempt) =>
    tasks.flatMap((task) => [
      { task, agent: 'huaye' as const, attempt },
      ...(opts.ab ? [{ task, agent: 'claude-code' as const, attempt }] : []),
    ]),
  );

  const results = await pool(jobs, opts.concurrency, async ({ task, agent, attempt }): Promise<RunMetrics> => {
    const suffix = opts.repeat > 1 ? `.r${attempt}` : '';
    const transcriptPath = path.join(transcriptDir, `${task.id}.${agent}${suffix}.json`);
    let r: RunMetrics;
    try {
      if (agent === 'huaye') {
        r = await runHuaye(task, endpoint, { keep: opts.keep, thinking: opts.thinking, verbose: opts.verbose, transcriptPath, ...(detection?.ok ? { cli: detection.command } : {}) });
      } else if (claude && claudeEndpoint) {
        r = await runClaudeCode(task, claudeEndpoint, claude, { keep: opts.keep, transcriptPath });
      } else {
        r = { ...emptyMetrics(task.id, agent), status: 'skipped', endReason: 'skipped', toolCalls: null, toolErrors: null };
      }
    } catch (e) {
      r = { ...emptyMetrics(task.id, agent), endReason: 'error', error: e instanceof Error ? e.message : String(e) };
    }
    r.attempt = attempt;
    if (r.status !== 'skipped') {
      const tail = r.success ? '' : `  ${(r.error ?? r.judgeOutput.split('\n').find((l) => l.startsWith('FAIL')) ?? '').slice(0, 160)}`;
      const nth = opts.repeat > 1 ? ` #${attempt}` : '';
      console.log(`${r.success ? '✓' : '✗'} ${task.id}${nth} [${agent}] ${r.endReason} · ${r.steps} 步 · ${(r.wallMs / 1000).toFixed(0)}s${tail}`);
    }
    return r;
  });

  const summary = summarize(results);
  console.log(`\n${formatResults(results, tasks.map((t) => t.id))}\n`);
  console.log(formatSummary(summary));
  // 新增的难任务单独看：原有简单任务几乎都满分，混在一起会稀释差异
  if (tasks.some((t) => t.tags.includes('hard'))) {
    const hard = new Set(tasks.filter((t) => t.tags.includes('hard')).map((t) => t.id));
    console.log(`\n${formatByTag(results, (id) => [hard.has(id) ? 'hard' : 'basic'], ['basic', 'hard'])}`);
  }

  const outFile = path.join(resultsDir, `${stamp}.json`);
  writeFileSync(
    outFile,
    JSON.stringify(
      {
        startedAt: stamp,
        harnessRevision: gitRevision(),
        // 不写 key 和完整 URL，只写可用于比较的信息
        endpoint: describeEndpoint(endpoint),
        claudeEndpoint: claude && claudeEndpoint ? describeEndpoint(claudeEndpoint) : null,
        options: { concurrency: opts.concurrency, repeat: opts.repeat, engine: opts.engine, thinking: opts.thinking, ab: opts.ab },
        perTask: aggregateRuns(results),
        summary,
        results,
      },
      null,
      2,
    ),
  );
  console.log(`\n结果：${path.relative(REPO_ROOT, outFile)}（对话记录在 ${path.relative(REPO_ROOT, transcriptDir)}/）`);
  return 0;
}

main().then(
  (code) => process.exit(code),
  (e: unknown) => {
    console.error(`评测失败：${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  },
);

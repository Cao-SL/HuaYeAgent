/**
 * GitHub CLI（gh）封装：PR 状态、创建、合并、失败日志。
 * 登录和鉴权都交给用户自己装的 gh，应用不接触 token。
 */
import { execFile } from 'node:child_process';
import { isAbsolute } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { z } from 'zod';
import type { PrCheck, PrFailedCheck, PrInfo, PrStatus } from '../shared/api';
import { actionsRunId, canCreatePr, checksSummary, PR_ERROR } from '../shared/pr';
import { commandOverride } from './claude-cli-service';
import { isGitRepo } from './git';
import { mt } from './i18n';
import { resolveBin } from './resolve-bin';

const GH_TIMEOUT_MS = 20_000;
/** 推送要上传内容，大一点的分支 20 秒不够 */
const PUSH_TIMEOUT_MS = 120_000;
const LOG_TAIL_CHARS = 4000;
const MERGE_STATE_RETRY_MS = 1500;
const MERGE_STATE_RETRIES = 3;
const DEFAULT_BRANCH_TTL_MS = 60 * 60_000;
/** 没查到多半是网络暂时不通，早点再试 */
const DEFAULT_BRANCH_RETRY_MS = 10 * 60_000;

interface RunResult {
  /** 正常退出为 0；没能启动或被杀掉时为 null */
  code: number | null;
  stdout: string;
  stderr: string;
  missing: boolean;
  timedOut: boolean;
}

/** file 给绝对路径，或给程序名由 resolveBin 查找 */
function run(file: string, args: string[], cwd: string, env: NodeJS.ProcessEnv, timeout: number): Promise<RunResult> {
  return new Promise((resolve) => {
    try {
      if (!isAbsolute(file)) file = resolveBin(file);
    } catch (e) {
      resolve({ code: null, stdout: '', stderr: (e as Error).message, missing: true, timedOut: false });
      return;
    }
    const child = execFile(
      file,
      args,
      { cwd, timeout, maxBuffer: 50 * 1024 * 1024, windowsHide: true, env: { ...process.env, ...env } },
      (err, stdout, stderr) => {
        resolve({
          code: !err ? 0 : typeof err.code === 'number' ? err.code : null,
          stdout,
          stderr: stderr.trim() || (err && !stdout ? err.message : ''),
          missing: err?.code === 'ENOENT',
          timedOut: !!err?.killed,
        });
      },
    );
    // 万一仍有提问，读到文件结尾会直接失败，而不是一直等到超时
    child.stdin?.on('error', () => undefined);
    child.stdin?.end();
  });
}

function gh(cwd: string, args: string[]): Promise<RunResult> {
  // 每次读取环境变量，测试可以随时切换到假的 gh
  const override = commandOverride(process.env.HUAYE_GH);
  return run(
    override?.path ?? 'gh',
    [...(override?.prefixArgs ?? []), ...args],
    cwd,
    { GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1', NO_COLOR: '1' },
    GH_TIMEOUT_MS,
  );
}

function git(cwd: string, args: string[], timeout = GH_TIMEOUT_MS): Promise<RunResult> {
  // GCM_INTERACTIVE：Windows 的凭据管理器默认会弹登录窗口，不受 GIT_TERMINAL_PROMPT 控制
  return run('git', args, cwd, { GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never', LC_ALL: 'C.UTF-8' }, timeout);
}

function failure(r: RunResult): Error {
  if (r.missing) return new Error(PR_ERROR.noGh);
  if (r.timedOut) return new Error(PR_ERROR.timeout);
  return new Error(r.stderr || r.stdout.trim() || `exit code ${r.code}`);
}

async function mustGh(cwd: string, args: string[]): Promise<string> {
  const r = await gh(cwd, args);
  if (r.code !== 0) throw failure(r);
  return r.stdout;
}

/** 分离头指针时没有分支 */
async function currentBranch(cwd: string): Promise<string | undefined> {
  const r = await git(cwd, ['symbolic-ref', '--short', '-q', 'HEAD']);
  return r.code === 0 ? r.stdout.trim() || undefined : undefined;
}

// ───────────── gh 输出的校验与映射 ─────────────

const optionalText = z.string().nullish();
/** CheckRun（Actions 等）与 StatusContext（旧式提交状态）字段不同，合在一个宽松的结构里，由 checkState 区分 */
const RollupItem = z.object({
  name: optionalText,
  workflowName: optionalText,
  status: optionalText,
  conclusion: optionalText,
  detailsUrl: optionalText,
  startedAt: optionalText,
  completedAt: optionalText,
  context: optionalText,
  state: optionalText,
  targetUrl: optionalText,
});
type RollupItem = z.infer<typeof RollupItem>;

const PrView = z.object({
  number: z.number().int(),
  title: z.string(),
  url: z.string(),
  state: z.string(),
  isDraft: z.boolean(),
  headRefName: z.string(),
  baseRefName: z.string(),
  mergeable: z.string().nullish(),
  autoMergeRequest: z.unknown(),
  statusCheckRollup: z.array(RollupItem).nullish(),
  mergeStateStatus: z.string().nullish(),
  createdAt: z.string().nullish(),
});
const PR_FIELDS = 'number,title,url,state,isDraft,headRefName,baseRefName,mergeable,autoMergeRequest,statusCheckRollup,mergeStateStatus,createdAt';

function checkState(c: RollupItem): PrCheck['state'] {
  // StatusContext 只有 state；CheckRun 没跑完时 conclusion 为空
  const value = (c.state || (c.status === 'COMPLETED' ? c.conclusion : '') || '').toUpperCase();
  switch (value) {
    case 'SUCCESS':
      return 'success';
    case 'SKIPPED':
    case 'NEUTRAL':
      return 'skipped';
    case 'CANCELLED':
      return 'cancelled';
    case 'FAILURE':
    case 'ERROR':
    case 'TIMED_OUT':
    case 'ACTION_REQUIRED':
    case 'STARTUP_FAILURE':
      return 'failure';
    default:
      return 'pending';
  }
}

/** gh 把没有的时间写成空串或 Go 的零值 0001-01-01T00:00:00Z */
const validTime = (t: string | null | undefined): string | undefined => (t && !t.startsWith('0001-01-01') ? t : undefined);
/** 比任何时间字符串都大 */
const NOT_STARTED = '\uffff';

/** 不同运行的结论不一致时，数字小的说了算 */
const SEVERITY: Record<PrCheck['state'], number> = { failure: 0, pending: 1, cancelled: 2, success: 3, skipped: 4 };

type Attempt = { startedAt: string; check: PrCheck };

/**
 * 同名检查合并成一项。同一次运行里的重跑只看最近一次，否则重跑通过后旧的失败还在；
 * 不同的运行（例如 push 和 pull_request 各触发一次）互不替代，取更坏的那个，否则会藏掉失败。
 */
export function mapChecks(items: readonly RollupItem[]): PrCheck[] {
  const byName = new Map<string, Map<string, Attempt>>();
  for (const c of items) {
    const job = c.name || c.context;
    if (!job) continue;
    const name = c.workflowName ? `${c.workflowName} / ${job}` : job;
    const state = checkState(c);
    const url = c.detailsUrl || c.targetUrl;
    // 刚排上队的重跑还没有开始时间，它才是最新的
    const startedAt = validTime(c.startedAt) ?? (state === 'pending' ? NOT_STARTED : '');
    const completedAt = validTime(c.completedAt) ?? validTime(c.startedAt);
    // 只有 Actions 的链接带运行 ID；其他 CI 分不出是不是同一次运行，按重跑处理
    const run = actionsRunId(url ?? undefined) ?? (c.name ? 'check' : 'status');
    const runs = byName.get(name) ?? new Map<string, Attempt>();
    byName.set(name, runs);
    if ((runs.get(run)?.startedAt ?? '') > startedAt) continue;
    runs.set(run, {
      startedAt,
      check: { name, state, ...(url ? { url } : {}), ...(state !== 'pending' && completedAt ? { completedAt } : {}) },
    });
  }
  return [...byName.values()].map((runs) => worst([...runs.values()]));
}

function worst(attempts: Attempt[]): PrCheck {
  // 设了 cancel-in-progress 的工作流会取消旧的运行、改跑新的；被取代的那次没有结论，不能挡住新的结果
  const own = attempts.filter((a) => a.check.state !== 'cancelled' || !attempts.some((b) => b !== a && b.check.state !== 'cancelled' && b.startedAt >= a.startedAt));
  return own.reduce((a, b) => (SEVERITY[b.check.state] < SEVERITY[a.check.state] ? b : a)).check;
}

function parseJson<T>(schema: z.ZodType<T>, stdout: string): T {
  let raw: unknown;
  try {
    raw = JSON.parse(stdout);
  } catch {
    throw new Error(`gh: invalid JSON: ${stdout.slice(0, 200)}`);
  }
  return schema.parse(raw);
}

function toPrInfo(stdout: string): PrInfo {
  const v = parseJson(PrView, stdout);
  return {
    number: v.number,
    title: v.title,
    url: v.url,
    state: v.state === 'MERGED' ? 'merged' : v.state === 'CLOSED' ? 'closed' : 'open',
    draft: v.isDraft,
    branch: v.headRefName,
    base: v.baseRefName,
    mergeable: v.mergeable === 'MERGEABLE' ? 'mergeable' : v.mergeable === 'CONFLICTING' ? 'conflicting' : 'unknown',
    autoMerge: !!v.autoMergeRequest,
    checks: mapChecks(v.statusCheckRollup ?? []),
    ...(v.mergeStateStatus ? { mergeState: v.mergeStateStatus } : {}),
    ...(v.createdAt ? { createdAt: v.createdAt } : {}),
  };
}

/** 按项目目录缓存：状态每分钟刷新一次，默认分支却很少变，不值得每次多启动一个 gh */
const defaultBranches = new Map<string, { at: number; name: string | undefined }>();

async function queryDefaultBranch(cwd: string): Promise<string | undefined> {
  const repo = parseJson(
    z.object({ defaultBranchRef: z.object({ name: z.string() }).nullish() }),
    await mustGh(cwd, ['repo', 'view', '--json', 'defaultBranchRef']),
  );
  const name = repo.defaultBranchRef?.name;
  defaultBranches.set(cwd, { at: Date.now(), name });
  return name;
}

/** 只用来决定显示什么，查不到时返回 undefined。失败也记下来，免得断网时每次刷新都多等一次超时 */
async function cachedDefaultBranch(cwd: string): Promise<string | undefined> {
  const hit = defaultBranches.get(cwd);
  if (hit && Date.now() - hit.at < (hit.name ? DEFAULT_BRANCH_TTL_MS : DEFAULT_BRANCH_RETRY_MS)) return hit.name;
  try {
    return await queryDefaultBranch(cwd);
  } catch {
    defaultBranches.set(cwd, { at: Date.now(), name: undefined });
    return undefined;
  }
}

/** 能不能新建 PR 才和默认分支有关，已有打开的 PR 时不查 */
async function markDefaultBranch(cwd: string, status: PrStatus): Promise<PrStatus> {
  if (!canCreatePr(status) || (await cachedDefaultBranch(cwd)) !== status.branch) return status;
  return { ...status, onDefaultBranch: true };
}

// ───────────── 对外接口 ─────────────

export async function status(projectPath: string): Promise<PrStatus> {
  if (!(await isGitRepo(projectPath))) return { availability: 'no-repo' };
  const branch = await currentBranch(projectPath);
  const withBranch = branch ? { branch } : {};

  // 不先跑 auth status：它检查所有登录过的主机，任何一个账号失效都算失败，与当前仓库无关。
  // 是不是 GitHub 也交给 gh 判断：它认得 GitHub Enterprise 和 SSH 配置里的主机别名，自己解析远端地址会误判
  const view = await gh(projectPath, ['pr', 'view', '--json', PR_FIELDS]);
  if (view.missing) return { availability: 'no-gh', ...withBranch };
  if (view.timedOut) throw failure(view);
  if (view.code === 0) return markDefaultBranch(projectPath, { availability: 'ok', ...withBranch, pr: toPrInfo(view.stdout) });
  // 要先于登录判断：这条提示里也会建议运行 gh auth login
  if (/no git remotes|none of the git remotes/i.test(view.stderr)) return { availability: 'not-github', ...withBranch };
  // 退出码 4 是 gh 约定的「需要登录」；token 失效时是 HTTP 401
  if (view.code === 4 || /gh auth login|HTTP 401|bad credentials/i.test(view.stderr)) return { availability: 'not-logged-in', ...withBranch };
  if (!branch || /no pull requests? found/i.test(view.stderr)) return markDefaultBranch(projectPath, { availability: 'ok', ...withBranch });
  throw failure(view);
}

/** 当前分支还需要推送时返回推到哪个远端；远端上已经是最新时返回 undefined */
async function pushRemote(cwd: string, branch: string): Promise<string | undefined> {
  const config = async (key: string): Promise<string | undefined> => {
    const r = await git(cwd, ['config', '--get', key]);
    return r.code === 0 ? r.stdout.trim() || undefined : undefined;
  };
  const upstreamRemote = await config(`branch.${branch}.remote`);
  // 从 origin/main 切出来的分支，上游默认就是 origin/main：有上游不等于这个分支推送过。
  // 「.」表示上游是另一个本地分支
  const tracked = upstreamRemote !== undefined && upstreamRemote !== '.' && (await config(`branch.${branch}.merge`)) === `refs/heads/${branch}`;
  const remote = (await config(`branch.${branch}.pushRemote`)) ?? (await config('remote.pushDefault')) ?? (tracked ? upstreamRemote : 'origin');
  if (!tracked || remote !== upstreamRemote) return remote;
  // 查不出来说明远端分支已经不在了（例如上一个 PR 合并后被删除），也要重新推送
  const ahead = await git(cwd, ['rev-list', '--count', '@{upstream}..HEAD']);
  return ahead.code === 0 && Number(ahead.stdout.trim()) === 0 ? undefined : remote;
}

export async function create(projectPath: string, opts: { title?: string; body?: string; draft?: boolean } = {}): Promise<PrStatus> {
  const branch = await currentBranch(projectPath);
  if (!branch) throw new Error(PR_ERROR.noBranch);

  const remote = await pushRemote(projectPath, branch);
  if (remote) {
    // 先确认不在默认分支上再推送：否则点一下「创建 PR」就会把主分支直接推上去。
    // 这里不用缓存：推错了收不回来，值得多查一次
    if ((await queryDefaultBranch(projectPath)) === branch) throw new Error(PR_ERROR.onDefaultBranch);
    const push = await git(projectPath, ['push', '-u', remote, `refs/heads/${branch}:refs/heads/${branch}`], PUSH_TIMEOUT_MS);
    if (push.code !== 0) throw failure(push);
  }

  const args = ['pr', 'create'];
  // 标题和正文缺一项时由提交记录补齐；两项都不给又没有 --fill，gh 会要求交互输入
  if (opts.title === undefined || opts.body === undefined) args.push('--fill');
  if (opts.title !== undefined) args.push('--title', opts.title);
  if (opts.body !== undefined) args.push('--body', opts.body);
  if (opts.draft) args.push('--draft');
  await mustGh(projectPath, args);
  return status(projectPath);
}

const MergeView = z.object({
  mergeStateStatus: z.string().nullish(),
  statusCheckRollup: z.array(RollupItem).nullish(),
  headRefOid: z.string().min(1),
});

/**
 * 是否要带 --auto。gh 的 --auto 在 GitHub 认为「现在就能合并」时会直接合并而不是等检查，
 * 所以只有明确会等待的状态才带；检查已经全部通过时不需要等，直接合并。
 */
function needsAutoFlag(view: z.infer<typeof MergeView>): boolean {
  const state = view.mergeStateStatus || 'UNKNOWN';
  const checks = checksSummary(mapChecks(view.statusCheckRollup ?? []));
  switch (state) {
    case 'BLOCKED':
    case 'BEHIND':
      return true;
    case 'CLEAN':
    case 'HAS_HOOKS':
    case 'UNSTABLE':
      if (checks === 'passed' && state !== 'UNSTABLE') return false;
      throw new Error(checks === 'none' ? mt('pr.nothingToWaitFor') : PR_ERROR.autoMergeWouldNotWait);
    case 'UNKNOWN':
      throw new Error(mt('pr.mergeStateUnknown'));
    default:
      throw new Error(mt('pr.cannotAutoMerge', { state }));
  }
}

export async function merge(
  projectPath: string,
  opts: { auto?: boolean; method?: 'merge' | 'squash' | 'rebase'; number?: number } = {},
  wait: (ms: number) => Promise<unknown> = sleep,
): Promise<PrStatus> {
  const target = opts.number === undefined ? [] : [String(opts.number)];
  // 界面上的状态最多可能是一分钟前的，而合并不可撤销，执行前再看一次
  const query = async (): Promise<z.infer<typeof MergeView>> =>
    parseJson(MergeView, await mustGh(projectPath, ['pr', 'view', ...target, '--json', 'mergeStateStatus,statusCheckRollup,headRefOid']));
  let view = await query();
  let auto = false;
  if (opts.auto) {
    // GitHub 收到查询才开始计算能否合并，第一次常常返回 UNKNOWN
    for (let i = 0; i < MERGE_STATE_RETRIES && (view.mergeStateStatus || 'UNKNOWN') === 'UNKNOWN'; i++) {
      await wait(MERGE_STATE_RETRY_MS);
      view = await query();
    }
    auto = needsAutoFlag(view);
  } else if (checksSummary(mapChecks(view.statusCheckRollup ?? [])) === 'not-passed') {
    throw new Error(PR_ERROR.checksNotPassed);
  }
  // 不带合并方式时 gh 会进入交互。
  // 查询之后又有新的推送时，上面看到的检查结果就不算数了，让 GitHub 核对提交后再合并
  await mustGh(projectPath, ['pr', 'merge', ...target, `--${opts.method ?? 'squash'}`, '--match-head-commit', view.headRefOid, ...(auto ? ['--auto'] : [])]);
  return status(projectPath);
}

/** 失败日志的每行是「任务\t步骤\t时间 内容」；去掉前两列、时间和颜色码，把有限的字数留给内容 */
export function trimLog(raw: string, job?: string, max = LOG_TAIL_CHARS): string {
  const lines = raw.split(/\r?\n/);
  // 一次运行里可能有多个任务失败，只取这一项的；对不上名字时宁可全留
  const own = job ? lines.filter((l) => l.startsWith(`${job}\t`)) : [];
  const text = (own.length ? own : lines)
    .map((l) =>
      l
        .replace(/^[^\t]*\t[^\t]*\t/, '')
        .replace(/^\uFEFF?\d{4}-\d\d-\d\dT[\d:.]+Z ?/, '')
        // eslint-disable-next-line no-control-regex -- 颜色码本身就是控制字符
        .replace(/\u001b\[[\d;]*[A-Za-z]/g, ''),
    )
    .join('\n')
    .trim();
  return text.length > max ? `…\n${text.slice(-max)}` : text;
}

/** 一份 PR 状态里失败检查的日志；取不到时 log 为空串，不影响其他项 */
export async function logsForFailed(projectPath: string, pr: PrInfo): Promise<PrFailedCheck[]> {
  const failed = pr.checks.filter((c) => c.state === 'failure');
  // 同一次运行的多个任务共用一份日志，只下载一次
  const logs = new Map<string, string>();
  for (const id of new Set(failed.map((c) => actionsRunId(c.url)))) {
    if (!id) continue;
    const r = await gh(projectPath, ['run', 'view', id, '--log-failed']);
    if (r.code === 0) logs.set(id, r.stdout);
  }
  return failed.map((c) => {
    const raw = logs.get(actionsRunId(c.url) ?? '') ?? '';
    // 日志里只有任务名，检查名前面可能带「工作流 / 」；任务名本身也可能含「 / 」，所以逐级去掉前缀来找
    const parts = c.name.split(' / ');
    const lines = raw.split('\n');
    const job = parts.map((_, k) => parts.slice(k).join(' / ')).find((n) => lines.some((l) => l.startsWith(`${n}\t`)));
    return { name: c.name, ...(c.url ? { url: c.url } : {}), log: trimLog(raw, job) };
  });
}

export async function failedLogs(projectPath: string): Promise<PrFailedCheck[]> {
  const { pr } = await status(projectPath);
  return pr ? logsForFailed(projectPath, pr) : [];
}

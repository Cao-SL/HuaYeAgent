import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PR_ERROR } from '../shared/pr';
import { create, failedLogs, mapChecks, merge, status, trimLog } from './gh';

// 每个用例都要启动好几次 git 和假 gh，机器忙的时候一次就要一秒
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const FAKE = fileURLToPath(new URL('./testing/fake-gh.mjs', import.meta.url));

interface Reply {
  match: string;
  stdout?: unknown;
  stderr?: string;
  code?: number;
  after?: string;
}

let dir: string;
let repo: string;
let log: string;

const git = (...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, stdio: 'pipe' }).toString().trim();

function scenario(...replies: Reply[]): void {
  writeFileSync(join(dir, 'scenario.json'), JSON.stringify(replies));
}
function calls(): Array<{ args: string[]; prompt?: string; color?: string; cwd: string }> {
  if (!existsSync(log)) return [];
  return readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { args: string[]; cwd: string });
}
const callsOf = (prefix: string) => calls().filter((c) => c.args.join(' ').startsWith(prefix));

const noPr: Reply = { match: 'pr view', code: 1, stderr: 'no pull requests found for branch "feat/x"' };
const run = (o: Record<string, unknown>) => ({ __typename: 'CheckRun', status: 'COMPLETED', conclusion: 'SUCCESS', ...o });
const prJson = (o: Record<string, unknown> = {}) => ({
  number: 7,
  title: '新功能',
  url: 'https://github.com/o/r/pull/7',
  state: 'OPEN',
  isDraft: false,
  headRefName: 'feat/x',
  baseRefName: 'main',
  mergeable: 'MERGEABLE',
  autoMergeRequest: null,
  statusCheckRollup: [],
  ...o,
});

/** 建仓库要几百毫秒，只给真正要跑命令的分组用 */
function useRepo(): void {
  beforeEach(async () => {
    dir = realpathSync(await mkdtemp(join(tmpdir(), 'huaye-gh-')));
    repo = join(dir, 'repo');
    log = join(dir, 'calls.log');
    execFileSync('git', ['init', '-q', '-b', 'main', repo], { stdio: 'pipe' });
    git('commit', '-q', '--allow-empty', '-m', 'init');
    git('checkout', '-q', '-b', 'feat/x');
    vi.stubEnv('HUAYE_GH', JSON.stringify({ path: process.execPath, prefixArgs: [FAKE] }));
    vi.stubEnv('FAKE_GH_SCENARIO', join(dir, 'scenario.json'));
    vi.stubEnv('FAKE_GH_LOG', log);
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    await rm(dir, { recursive: true, force: true, maxRetries: 5 });
  });
}

describe('status', () => {
  useRepo();

  it('不是 Git 仓库', async () => {
    // dir 在系统临时目录里，本身不属于任何仓库
    expect(await status(dir)).toEqual({ availability: 'no-repo' });
    expect(calls()).toEqual([]);
  });

  it('没有安装 gh', async () => {
    vi.stubEnv('HUAYE_GH', JSON.stringify({ path: join(dir, 'no-such-gh') }));
    expect(await status(repo)).toEqual({ availability: 'no-gh', branch: 'feat/x' });
  });

  it('没有登录', async () => {
    scenario({ match: 'pr view', code: 4, stderr: 'To get started with GitHub CLI, please run:  gh auth login' });
    expect(await status(repo)).toEqual({ availability: 'not-logged-in', branch: 'feat/x' });
    scenario({ match: 'pr view', code: 1, stderr: 'HTTP 401: Bad credentials (https://api.github.com/graphql)\nTry authenticating with:  gh auth login' });
    expect(await status(repo)).toEqual({ availability: 'not-logged-in', branch: 'feat/x' });
  });

  it('别的主机上的账号失效不影响当前仓库', async () => {
    scenario({ match: 'auth status', code: 1, stderr: 'X Failed to log in to ghe.example.com' }, { match: 'pr view', stdout: prJson() });
    expect(await status(repo)).toMatchObject({ availability: 'ok', pr: { number: 7 } });
  });

  it('断网时报错，而不是说没登录', async () => {
    scenario({ match: 'pr view', code: 1, stderr: 'error connecting to api.github.com\ncheck your internet connection or https://githubstatus.com' });
    await expect(status(repo)).rejects.toThrow('error connecting to api.github.com');
  });

  it.each([
    'none of the git remotes configured for this repository point to a known GitHub host. To tell gh about a new GitHub host, please use `gh auth login`',
    'no git remotes found',
  ])('远端不是 GitHub：%s', async (stderr) => {
    scenario({ match: 'pr view', code: 1, stderr });
    expect(await status(repo)).toEqual({ availability: 'not-github', branch: 'feat/x' });
  });

  it('没有 PR 不算错误；其他失败把原因抛出来', async () => {
    scenario(noPr);
    expect(await status(repo)).toEqual({ availability: 'ok', branch: 'feat/x' });
    scenario({ match: 'pr view', code: 1, stderr: 'HTTP 502: Bad Gateway' });
    await expect(status(repo)).rejects.toThrow('HTTP 502: Bad Gateway');
  });

  it('没有 PR 且在默认分支上时标出来；默认分支只查一次', async () => {
    scenario(noPr, { match: 'repo view', stdout: { defaultBranchRef: { name: 'main' } } });
    expect(await status(repo)).toEqual({ availability: 'ok', branch: 'feat/x' });
    git('checkout', '-q', 'main');
    expect(await status(repo)).toEqual({ availability: 'ok', branch: 'main', onDefaultBranch: true });
    expect(await status(repo)).toMatchObject({ onDefaultBranch: true });
    expect(callsOf('repo view')).toHaveLength(1);
  });

  it('有打开的 PR 时不查默认分支；已经结束的 PR 才查', async () => {
    const main: Reply = { match: 'repo view', stdout: { defaultBranchRef: { name: 'feat/x' } } };
    scenario({ match: 'pr view', stdout: prJson() }, main);
    expect(await status(repo)).not.toHaveProperty('onDefaultBranch');
    expect(callsOf('repo view')).toEqual([]);
    scenario({ match: 'pr view', stdout: prJson({ state: 'MERGED' }) }, main);
    expect(await status(repo)).toMatchObject({ pr: { state: 'merged' }, onDefaultBranch: true });
  });

  it('查不到默认分支时照常返回，也不会每次刷新都重试', async () => {
    git('checkout', '-q', 'main');
    scenario(noPr, { match: 'repo view', code: 1, stderr: 'HTTP 502: Bad Gateway' });
    expect(await status(repo)).toEqual({ availability: 'ok', branch: 'main' });
    expect(await status(repo)).toEqual({ availability: 'ok', branch: 'main' });
    expect(callsOf('repo view')).toHaveLength(1);
  });

  it('分离头指针时没有分支', async () => {
    git('checkout', '-q', '--detach');
    scenario({ match: 'pr view', code: 1, stderr: 'could not determine current branch: not on any branch' });
    expect(await status(repo)).toEqual({ availability: 'ok' });
  });

  it('映射 PR，在项目目录里以非交互方式调用', async () => {
    scenario({
      match: 'pr view',
      stdout: prJson({
        isDraft: true,
        mergeable: 'CONFLICTING',
        autoMergeRequest: { mergeMethod: 'SQUASH' },
        statusCheckRollup: [run({ name: 'test', workflowName: 'CI', detailsUrl: 'https://github.com/o/r/actions/runs/1/job/2', completedAt: 'T2' })],
      }),
    });
    expect(await status(repo)).toEqual({
      availability: 'ok',
      branch: 'feat/x',
      pr: {
        number: 7,
        title: '新功能',
        url: 'https://github.com/o/r/pull/7',
        state: 'open',
        draft: true,
        branch: 'feat/x',
        base: 'main',
        mergeable: 'conflicting',
        autoMerge: true,
        checks: [{ name: 'CI / test', state: 'success', url: 'https://github.com/o/r/actions/runs/1/job/2', completedAt: 'T2' }],
      },
    });
    for (const c of calls()) expect(c).toMatchObject({ prompt: '1', color: '1', cwd: repo });
  });

  it.each([
    ['MERGED', 'merged'],
    ['CLOSED', 'closed'],
  ])('PR 状态 %s；没有检查时为空列表', async (raw, state) => {
    scenario({ match: 'pr view', stdout: prJson({ state: raw, mergeable: 'UNKNOWN', statusCheckRollup: null }) });
    expect((await status(repo)).pr).toMatchObject({ state, mergeable: 'unknown', checks: [] });
  });

  it('输出不符合预期时报错', async () => {
    scenario({ match: 'pr view', stdout: 'not json' });
    await expect(status(repo)).rejects.toThrow('invalid JSON');
    scenario({ match: 'pr view', stdout: { number: 'x' } });
    await expect(status(repo)).rejects.toThrow();
  });
});

describe('mapChecks', () => {
  it.each([
    [{ status: 'QUEUED', conclusion: '' }, 'pending'],
    [{ status: 'IN_PROGRESS', conclusion: '' }, 'pending'],
    [{ status: 'COMPLETED', conclusion: 'SUCCESS' }, 'success'],
    [{ status: 'COMPLETED', conclusion: 'FAILURE' }, 'failure'],
    [{ status: 'COMPLETED', conclusion: 'TIMED_OUT' }, 'failure'],
    [{ status: 'COMPLETED', conclusion: 'ACTION_REQUIRED' }, 'failure'],
    [{ status: 'COMPLETED', conclusion: 'CANCELLED' }, 'cancelled'],
    [{ status: 'COMPLETED', conclusion: 'SKIPPED' }, 'skipped'],
    [{ status: 'COMPLETED', conclusion: 'NEUTRAL' }, 'skipped'],
    [{ state: 'SUCCESS' }, 'success'],
    [{ state: 'PENDING' }, 'pending'],
    [{ state: 'EXPECTED' }, 'pending'],
    [{ state: 'FAILURE' }, 'failure'],
    [{ state: 'ERROR' }, 'failure'],
  ])('%j → %s', (item, state) => {
    expect(mapChecks([{ name: 'x', ...item }])[0]?.state).toBe(state);
  });

  it('StatusContext 用 context 和 targetUrl', () => {
    expect(mapChecks([{ context: 'ci/legacy', state: 'FAILURE', targetUrl: 'https://ci/1', startedAt: 'T1' }])).toEqual([
      { name: 'ci/legacy', state: 'failure', url: 'https://ci/1', completedAt: 'T1' },
    ]);
  });

  const actions = (id: number, o: Record<string, unknown>) =>
    run({ name: 'build', workflowName: 'CI', detailsUrl: `https://github.com/o/r/actions/runs/${id}/job/${Math.random()}`, ...o });

  it('push 和 pull_request 各跑一次时取更坏的结果，与先后无关', () => {
    const fail = actions(1, { conclusion: 'FAILURE', startedAt: '2026-01-01T00:00:00Z' });
    const pass = actions(2, { startedAt: '2026-01-01T00:00:05Z' });
    const pending = actions(3, { status: 'IN_PROGRESS', conclusion: '', startedAt: '2026-01-01T00:00:09Z' });
    for (const items of [[fail, pass], [pass, fail], [pending, fail, pass]]) expect(mapChecks(items).map((c) => c.state)).toEqual(['failure']);
    expect(mapChecks([pass, pending]).map((c) => c.state)).toEqual(['pending']);
  });

  it.each(['', null, '0001-01-01T00:00:00Z'])('重跑还在排队（开始时间为 %j）时是进行中，不用旧结果', (startedAt) => {
    const old = actions(1, { startedAt: '2026-01-01T00:00:00Z', completedAt: '2026-01-01T00:01:00Z' });
    const queued = actions(1, { status: 'QUEUED', conclusion: '', startedAt });
    expect(mapChecks([queued, old]).map((c) => c.state)).toEqual(['pending']);
    expect(mapChecks([old, queued]).map((c) => c.state)).toEqual(['pending']);
  });

  it('同一次运行里重跑通过后，旧的失败不再算', () => {
    const fail = actions(1, { conclusion: 'FAILURE', startedAt: '2026-01-01T00:00:00Z' });
    const pass = actions(1, { startedAt: '2026-01-01T01:00:00Z' });
    expect(mapChecks([pass, fail]).map((c) => c.state)).toEqual(['success']);
  });

  it('被新的运行取代而取消的不算；最后一次被取消的算', () => {
    const cancelled = (startedAt: string) => actions(1, { conclusion: 'CANCELLED', startedAt });
    const pass = actions(2, { startedAt: '2026-01-02T00:00:00Z' });
    expect(mapChecks([cancelled('2026-01-01T00:00:00Z'), pass]).map((c) => c.state)).toEqual(['success']);
    expect(mapChecks([cancelled('2026-01-03T00:00:00Z'), pass]).map((c) => c.state)).toEqual(['cancelled']);
  });

  it('没有运行 ID 时同名检查只留最近一次；不同工作流的同名任务都保留', () => {
    const checks = mapChecks([
      run({ name: 'build', workflowName: 'CI', startedAt: '2026-01-02T00:00:00Z' }),
      run({ name: 'build', workflowName: 'CI', startedAt: '2026-01-01T00:00:00Z', conclusion: 'FAILURE' }),
      run({ name: 'build', workflowName: 'Docs', startedAt: '2026-01-01T00:00:00Z' }),
    ]);
    expect(checks.map((c) => [c.name, c.state])).toEqual([
      ['CI / build', 'success'],
      ['Docs / build', 'success'],
    ]);
  });
});

describe('create', () => {
  useRepo();

  const created: Reply = { match: 'pr view', stdout: prJson(), after: 'pr create' };

  const mainIsDefault: Reply = { match: 'repo view', stdout: { defaultBranchRef: { name: 'main' } } };
  const addRemote = (name = 'origin'): string => {
    const remote = join(dir, `${name}.git`);
    execFileSync('git', ['init', '-q', '--bare', remote], { stdio: 'pipe' });
    git('remote', 'add', name, remote);
    return remote;
  };
  const remoteHead = (branch: string, remote = 'origin'): string => git('ls-remote', '--heads', remote, `refs/heads/${branch}`).split('\t')[0]!;

  it('上游是别的分支时也要推送，不会推到那个分支上', async () => {
    addRemote();
    git('push', '-q', 'origin', 'main');
    const main = remoteHead('main');
    git('checkout', '-q', '-b', 'feat/y', 'origin/main');
    git('commit', '-q', '--allow-empty', '-m', 'work');
    expect(git('rev-parse', '--abbrev-ref', '@{u}')).toBe('origin/main');
    scenario(mainIsDefault, { match: 'pr create' }, created);
    await create(repo);
    expect(remoteHead('feat/y')).toBe(git('rev-parse', 'HEAD'));
    expect(remoteHead('main')).toBe(main);
  });

  it('推送过之后又有新提交时，先推送再创建', async () => {
    addRemote();
    git('push', '-q', '-u', 'origin', 'feat/x');
    git('commit', '-q', '--allow-empty', '-m', 'more');
    scenario(mainIsDefault, { match: 'pr create' }, created);
    await create(repo);
    expect(remoteHead('feat/x')).toBe(git('rev-parse', 'HEAD'));
  });

  it('默认分支领先上游时也不推送', async () => {
    addRemote();
    git('checkout', '-q', 'main');
    git('push', '-q', '-u', 'origin', 'main');
    const before = remoteHead('main');
    git('commit', '-q', '--allow-empty', '-m', 'local only');
    scenario(mainIsDefault);
    await expect(create(repo)).rejects.toThrow(PR_ERROR.onDefaultBranch);
    expect(remoteHead('main')).toBe(before);
  });

  it('设置了 remote.pushDefault 时推到那里', async () => {
    addRemote();
    addRemote('fork');
    git('config', 'remote.pushDefault', 'fork');
    scenario(mainIsDefault, { match: 'pr create' }, created);
    await create(repo);
    expect(remoteHead('feat/x', 'fork')).toBe(git('rev-parse', 'HEAD'));
    expect(remoteHead('feat/x')).toBe('');
  });

  it('没有上游时先推送，再用提交记录创建', async () => {
    addRemote();
    scenario(mainIsDefault, { match: 'pr create' }, created);
    expect((await create(repo)).pr?.number).toBe(7);
    expect(callsOf('pr create')[0]?.args).toEqual(['pr', 'create', '--fill']);
    expect(git('rev-parse', '--abbrev-ref', '@{u}')).toBe('origin/feat/x');

    // 已推送且没有新提交：不再推送，也不用查默认分支
    await create(repo, { title: '标题', body: '正文', draft: true });
    expect(callsOf('repo view')).toHaveLength(1);
    expect(callsOf('pr create')[1]?.args).toEqual(['pr', 'create', '--title', '标题', '--body', '正文', '--draft']);
  });

  it('推送失败时返回 git 的原因，不创建 PR', async () => {
    scenario({ match: 'repo view', stdout: { defaultBranchRef: { name: 'main' } } });
    await expect(create(repo)).rejects.toThrow(/origin/);
    expect(callsOf('pr create')).toEqual([]);
  });

  it('在默认分支或没有分支时不推送', async () => {
    const remote = join(dir, 'remote.git');
    execFileSync('git', ['init', '-q', '--bare', remote], { stdio: 'pipe' });
    git('remote', 'add', 'origin', remote);
    git('checkout', '-q', 'main');
    scenario({ match: 'repo view', stdout: { defaultBranchRef: { name: 'main' } } });
    await expect(create(repo)).rejects.toThrow(PR_ERROR.onDefaultBranch);
    expect(git('ls-remote', '--heads', 'origin')).toBe('');
    git('checkout', '-q', '--detach');
    await expect(create(repo)).rejects.toThrow(PR_ERROR.noBranch);
  });
});

describe('merge', () => {
  useRepo();

  /** conclusion 为 null 表示没有任何检查 */
  const view = (mergeStateStatus: string, conclusion: string | null, extra: Partial<Reply> = {}): Reply => ({
    match: 'pr view',
    stdout: prJson({ mergeStateStatus, headRefOid: 'abc123', statusCheckRollup: conclusion === null ? [] : [run({ name: 'test', conclusion })] }),
    ...extra,
  });
  const head = ['--match-head-commit', 'abc123'];
  const wait = vi.fn(async () => undefined);
  beforeEach(() => wait.mockClear());
  const ok: Reply = { match: 'pr merge' };

  it('默认压缩合并，总是带上合并方式', async () => {
    scenario(view('CLEAN', 'SUCCESS'), ok);
    await merge(repo);
    await merge(repo, { method: 'rebase', number: 7 });
    expect(callsOf('pr merge').map((c) => c.args)).toEqual([
      ['pr', 'merge', '--squash', ...head],
      ['pr', 'merge', '7', '--rebase', ...head],
    ]);
  });

  it('没有检查时可以直接合并，但不能「等检查通过」', async () => {
    scenario(view('CLEAN', null), ok);
    await merge(repo);
    expect(callsOf('pr merge')).toHaveLength(1);
    await expect(merge(repo, { auto: true })).rejects.toThrow('没有任何检查可等');
    expect(callsOf('pr merge')).toHaveLength(1);
    scenario(view('BLOCKED', null), ok);
    await merge(repo, { auto: true });
    expect(callsOf('pr merge')[1]?.args).toContain('--auto');
  });

  it('取不到最新提交时不合并', async () => {
    scenario({ match: 'pr view', stdout: prJson({ mergeStateStatus: 'CLEAN' }) }, ok);
    await expect(merge(repo)).rejects.toThrow();
    expect(callsOf('pr merge')).toEqual([]);
  });

  it('自动合并：状态未知时重查，算出来以后按新的状态处理', async () => {
    scenario(view('BLOCKED', 'FAILURE', { after: 'pr view' }), view('UNKNOWN', 'FAILURE'), ok);
    await merge(repo, { auto: true }, wait);
    expect(wait.mock.calls).toEqual([[1500]]);
    expect(callsOf('pr merge').map((c) => c.args)).toEqual([['pr', 'merge', '--squash', ...head, '--auto']]);
  });

  it('自动合并：一直未知时重查 3 次后报错，不合并', async () => {
    scenario(view('UNKNOWN', 'SUCCESS'), ok);
    await expect(merge(repo, { auto: true }, wait)).rejects.toThrow('还没算出');
    expect(wait).toHaveBeenCalledTimes(3);
    expect(callsOf('pr view')).toHaveLength(4);
    expect(callsOf('pr merge')).toEqual([]);
  });

  it.each(['DIRTY', 'DRAFT', 'SOMETHING_NEW'])('自动合并：不认识或不会等待的状态 %s 一律拒绝', async (state) => {
    scenario(view(state, 'SUCCESS'), ok);
    await expect(merge(repo, { auto: true }, wait)).rejects.toThrow(state);
    expect(callsOf('pr merge')).toEqual([]);
  });

  it('自动合并：检查已经全部通过且可以合并时直接合并，不带 --auto', async () => {
    scenario(view('CLEAN', 'SUCCESS'), ok);
    await merge(repo, { auto: true }, wait);
    expect(callsOf('pr merge')[0]?.args).toEqual(['pr', 'merge', '--squash', ...head]);
  });

  it('检查没通过时不直接合并', async () => {
    scenario(view('BLOCKED', 'FAILURE'), ok);
    await expect(merge(repo)).rejects.toThrow(PR_ERROR.checksNotPassed);
    expect(callsOf('pr merge')).toEqual([]);
  });

  it('自动合并：有必需检查时交给 GitHub 等待，没有时拒绝（否则会立即合并）', async () => {
    scenario(view('BLOCKED', 'FAILURE'), ok);
    await merge(repo, { auto: true, method: 'merge' });
    expect(callsOf('pr merge')[0]?.args).toEqual(['pr', 'merge', '--merge', ...head, '--auto']);
    scenario(view('UNSTABLE', 'FAILURE'), ok);
    await expect(merge(repo, { auto: true })).rejects.toThrow(PR_ERROR.autoMergeWouldNotWait);
    expect(callsOf('pr merge')).toHaveLength(1);
  });

  it('gh 拒绝时返回它的原因', async () => {
    scenario(view('CLEAN', 'SUCCESS'), { match: 'pr merge', code: 1, stderr: 'Squash merges are not allowed' });
    await expect(merge(repo)).rejects.toThrow('Squash merges are not allowed');
  });
});

describe('失败日志', () => {
  useRepo();

  const line = (job: string, text: string) => `${job}\tRun tests\t2026-01-01T00:00:00.1234567Z ${text}`;

  it('每次运行只取一次日志，按任务分开；取不到时为空', async () => {
    const fail = (name: string, url: string) => run({ name, workflowName: 'CI', conclusion: 'FAILURE', detailsUrl: url });
    scenario(
      {
        match: 'pr view',
        stdout: prJson({
          statusCheckRollup: [
            fail('unit', 'https://github.com/o/r/actions/runs/11/job/1'),
            fail('a / lint', 'https://github.com/o/r/actions/runs/11/job/2'),
            fail('gone', 'https://github.com/o/r/actions/runs/12/job/3'),
            run({ name: 'ok', detailsUrl: 'https://github.com/o/r/actions/runs/13/job/4' }),
            { __typename: 'StatusContext', context: 'other-ci', state: 'FAILURE', targetUrl: 'https://ci.example.com/5' },
          ],
        }),
      },
      { match: 'run view 11 --log-failed', stdout: `${line('unit', 'unit broke')}\n${line('a / lint', '\u001b[31mlint broke\u001b[0m')}\n` },
      { match: 'run view 12 --log-failed', code: 1, stderr: 'log not found' },
    );
    expect((await failedLogs(repo)).map((c) => [c.name, c.log])).toEqual([
      ['CI / unit', 'unit broke'],
      ['CI / a / lint', 'lint broke'],
      ['CI / gone', ''],
      ['other-ci', ''],
    ]);
    expect(callsOf('run view')).toHaveLength(2);
  });

  it('没有 PR 时为空', async () => {
    scenario(noPr);
    expect(await failedLogs(repo)).toEqual([]);
  });

  it('只保留末尾', () => {
    const text = trimLog(Array.from({ length: 1000 }, (_, i) => line('unit', `line ${i}`)).join('\n'), 'unit');
    expect(text.length).toBeLessThanOrEqual(4002);
    expect(text.startsWith('…\n')).toBe(true);
    expect(text.endsWith('line 999')).toBe(true);
  });

  it('对不上任务名时全部保留', () => {
    expect(trimLog(line('unit', 'x'), 'other')).toBe('x');
  });
});

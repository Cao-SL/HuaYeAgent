import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { PrInfo } from '../shared/api';
import { create, logsForFailed, merge, status } from './gh';

// 用真实的 gh 对真实的仓库只做读取。应用里的 PR 功能平时只用假的 gh 测，
// 这里核对的是真 gh 的输出能不能被认出来。只在 CI 的一次性机器上跑（.github/workflows/platforms.yml）。
const LIVE = process.env.HUAYE_LIVE_GH === '1';
const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const STATES = ['pending', 'success', 'failure', 'skipped', 'cancelled'];

function ghJson<T>(schema: z.ZodType<T>, args: string[]): T {
  return schema.parse(JSON.parse(execFileSync('gh', args, { cwd: repo, encoding: 'utf8' })));
}

const tempDirs: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'huaye-gh-live-'));
  tempDirs.push(dir);
  return dir;
}

/** 配置目录也要换成空的：只改环境变量的话，机器上保存过的登录仍然有效 */
function stubLogin(token: string | undefined): void {
  vi.stubEnv('GH_TOKEN', token);
  // GH_TOKEN 没有值时 gh 会改用它
  vi.stubEnv('GITHUB_TOKEN', undefined);
  vi.stubEnv('GH_CONFIG_DIR', tempDir());
}

describe.skipIf(!LIVE)('live: 真实的 gh 和真实仓库', () => {
  afterEach(async () => {
    vi.unstubAllEnvs();
    // Windows 上刚退出的 git / gh 可能还占着文件，删除要能重试。rmSync 的 maxRetries 在 Windows 上遇到「被占用」不重试（Node 22 实测 1 毫秒就报错），异步的 rm 才会等
    for (const dir of tempDirs.splice(0)) await rm(dir, { recursive: true, force: true, maxRetries: 5 });
  });

  it('读出当前分支的 PR 和它的检查', async () => {
    const s = await status(repo);
    expect(s.availability).toBe('ok');
    expect(s.branch).toBeTruthy();

    const want = Number(process.env.HUAYE_LIVE_PR);
    // 手动触发时这个分支不一定有 PR
    if (!want) return;
    expect(s.pr).toMatchObject({ number: want, state: 'open', branch: s.branch });
    expect(s.pr?.url).toMatch(new RegExp(`/pull/${want}$`));
    expect(s.pr?.title).toBeTruthy();
    expect(s.pr?.base).toBeTruthy();
    expect(['mergeable', 'conflicting', 'unknown']).toContain(s.pr?.mergeable);
    // 这个任务自己就是其中一项检查，而且还没跑完
    const checks = s.pr?.checks ?? [];
    expect(checks.length).toBeGreaterThan(0);
    for (const c of checks) {
      expect(c.name).toBeTruthy();
      expect(STATES).toContain(c.state);
    }
    expect(checks.some((c) => c.state === 'pending')).toBe(true);
    expect(checks.every((c) => !c.url || /^https:\/\//.test(c.url))).toBe(true);
  }, 60_000);

  it('取到一个真实失败任务的日志', async (ctx) => {
    const runs = ghJson(z.array(z.object({ databaseId: z.number(), workflowName: z.string() })), [
      'run', 'list', '--status', 'failure', '--limit', '10', '--json', 'databaseId,workflowName',
    ]);
    const Jobs = z.object({ jobs: z.array(z.object({ name: z.string(), conclusion: z.string().nullish(), url: z.string() })) });
    let check: PrInfo['checks'][number] | undefined;
    for (const run of runs) {
      // 被 GitHub 取消（没排到机器）的运行也算失败，但里面没有失败的任务
      const job = ghJson(Jobs, ['run', 'view', String(run.databaseId), '--json', 'jobs']).jobs.find((j) => j.conclusion === 'failure');
      if (job) {
        check = { name: `${run.workflowName} / ${job.name}`, state: 'failure', url: job.url };
        break;
      }
    }
    // 仓库里最近没有失败过的任务，或者日志已经过期
    if (!check) return ctx.skip();

    const pr: PrInfo = { number: 0, title: '', url: '', state: 'open', draft: false, branch: '', base: '', mergeable: 'unknown', autoMerge: false, checks: [check] };
    const [failed] = await logsForFailed(repo, pr);
    expect(failed?.name).toBe(check.name);
    expect(failed?.log.trim().length ?? 0, '应取到失败日志').toBeGreaterThan(0);
    // 应用会去掉每行开头的任务名和时间，留下的是日志本身；失败的那一步总有一行错误标记
    expect(failed?.log).toMatch(/##\[error\]/);
    expect(failed?.log).not.toContain(`${check.name.split(' / ').slice(1).join(' / ')}\t`);
  }, 120_000);

  it('没有登录时报告未登录，仍给出分支', async () => {
    stubLogin(undefined);
    const s = await status(repo);
    expect(s.availability).toBe('not-logged-in');
    expect(s.branch).toBeTruthy();
  }, 60_000);

  it('token 无效时也报告未登录', async () => {
    // 有 token 就能通过 gh 自己的登录检查，要等 GitHub 拒绝才知道无效，走的是和上一条不同的判断
    stubLogin('ghp_invalid');
    const s = await status(repo);
    expect(s.availability).toBe('not-logged-in');
    expect(s.branch).toBeTruthy();
  }, 60_000);

  it('没有远端、或远端不在 GitHub 上时报告不是 GitHub 仓库', async () => {
    // 保留真实的 token：没登录时 gh 会先要求登录，走不到检查远端这一步
    const dir = tempDir();
    const git = (...args: string[]): void => {
      execFileSync('git', args, { cwd: dir, stdio: 'pipe' });
    };
    git('init');
    // 一次性机器上没有配置过提交身份
    git('-c', 'user.name=test', '-c', 'user.email=test@example.com', 'commit', '--allow-empty', '-m', 'init');
    expect((await status(dir)).availability).toBe('not-github');

    git('remote', 'add', 'origin', 'https://gitlab.com/example/example.git');
    expect((await status(dir)).availability).toBe('not-github');
  }, 60_000);
});

// 会改动真实仓库：建两个临时分支和一个测试 PR，把它合并进临时分支（不是默认分支），再删掉分支。
// 已合并的 PR 会作为记录留在仓库里，所以另设开关，只在明确要求时跑（platforms.yml 的 live-pr 任务）。
// 每条用例各留一条记录，所以开关的值是要跑的用例：all（或 1），或者 squash、rebase、merge、auto 里的几个，用逗号分开。
const CASES = (process.env.HUAYE_LIVE_GH_WRITE ?? '')
  .split(',')
  .map((c) => c.trim())
  .filter(Boolean);
const wants = (c: string): boolean => CASES.includes('all') || CASES.includes('1') || CASES.includes(c);
const runId = `${process.env.GITHUB_RUN_ID ?? Date.now()}-${process.env.GITHUB_RUN_ATTEMPT ?? 1}`;

const git = (...args: string[]): string => execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: 'pipe' }).trim();

interface TestPr {
  number: number;
  base: string;
  baseSha: string;
  headSha: string;
}

/** 建两个临时分支和一个开到临时分支上的 PR 交给 body 用；无论成败，结束时关掉没合并的 PR 并删掉分支 */
async function withTestPr(name: string, base: string, commits: number, body: (pr: TestPr) => Promise<void>): Promise<void> {
  const head = `live-test/head-${name}-${runId}`;
  const tryRun = (file: string, args: string[]): void => {
    try {
      execFileSync(file, args, { cwd: repo, stdio: 'pipe' });
    } catch {
      // 收尾尽力而为：前面没走到的步骤（分支没推上去、PR 没建成）在这里失败是正常的
    }
  };
  const original = git('rev-parse', '--abbrev-ref', 'HEAD');
  try {
    git('push', 'origin', `HEAD:refs/heads/${base}`);
    const baseSha = git('rev-parse', 'HEAD');
    git('checkout', '-b', head);
    for (let i = 1; i <= commits; i++) {
      writeFileSync(join(repo, `live-test-${i}.txt`), `${name} ${runId}\n`);
      git('add', `live-test-${i}.txt`);
      // 一次性机器上没有配置过提交身份
      git('-c', 'user.name=live-test', '-c', 'user.email=live-test@example.com', 'commit', '-m', `test: 真实 gh 的合并（${name}）${runId} ${i}/${commits}`);
    }
    // gh 默认把 PR 开到仓库的默认分支；这个配置让它开到临时分支
    git('config', `branch.${head}.gh-merge-base`, base);
    const created = await create(repo, {
      title: `[live-test] 真实 gh 的合并（${name}）${runId}`,
      body: '自动化测试创建的 PR：验证应用里「合并」对真实 gh 的调用。合并进临时分支后两个分支都会删除，不影响任何正式分支。',
    });
    // 目标不是临时分支就不能往下走：合并不可撤销
    expect(created.pr).toMatchObject({ state: 'open', branch: head, base });
    const number = created.pr?.number;
    if (number === undefined) throw new Error('没有建出 PR');
    await body({ number, base, baseSha, headSha: git('rev-parse', 'HEAD') });
  } finally {
    const open = (() => {
      try {
        return ghJson(z.array(z.object({ number: z.number() })), ['pr', 'list', '--head', head, '--state', 'open', '--json', 'number']);
      } catch {
        return [];
      }
    })();
    for (const pr of open) tryRun('gh', ['pr', 'close', String(pr.number)]);
    tryRun('git', ['push', 'origin', '--delete', head]);
    tryRun('git', ['push', 'origin', '--delete', base]);
    tryRun('git', ['checkout', '-f', original]);
    tryRun('git', ['branch', '-D', head]);
  }
}

/** 合并给临时分支带来了几个提交、最新一个有几个父提交：三种合并方式靠这两个数区分 */
function landed(pr: TestPr): { commits: number; parents: number } {
  git('fetch', 'origin', `refs/heads/${pr.base}`);
  return {
    commits: Number(git('rev-list', '--count', `${pr.baseSha}..FETCH_HEAD`)),
    parents: git('rev-list', '--parents', '-1', 'FETCH_HEAD').split(' ').length - 1,
  };
}

describe.skipIf(CASES.length === 0)('live: 真实的 gh 创建并合并 PR', () => {
  it.skipIf(!wants('rebase'))('rebase 合并：两个提交逐个落到目标分支上，没有合并提交', async () => {
    await withTestPr('rebase', `live-test/base-rebase-${runId}`, 2, async (pr) => {
      const merged = await merge(repo, { number: pr.number, method: 'rebase' });
      expect(merged.pr).toMatchObject({ number: pr.number, state: 'merged' });
      expect(landed(pr)).toEqual({ commits: 2, parents: 1 });
    });
  }, 5 * 60_000);

  it.skipIf(!wants('merge'))('merge 合并：目标分支上多出一个有两个父提交的合并提交', async () => {
    await withTestPr('merge', `live-test/base-merge-${runId}`, 2, async (pr) => {
      const merged = await merge(repo, { number: pr.number, method: 'merge' });
      expect(merged.pr).toMatchObject({ number: pr.number, state: 'merged' });
      expect(landed(pr)).toEqual({ commits: 3, parents: 2 });
    });
  }, 5 * 60_000);

  // 前提（仓库设置，测试自己建不了）：打开 Allow auto-merge，并有一条分支规则要求 live-test/auto-* 通过名为 live-test 的检查
  it.skipIf(!wants('auto'))('必需的检查还没过时开启自动合并，PR 保持打开；检查通过后由 GitHub 合并', async () => {
    await withTestPr('auto', `live-test/auto-${runId}`, 1, async (pr) => {
      const report = (state: 'pending' | 'success'): void => {
        execFileSync('gh', ['api', `repos/{owner}/{repo}/statuses/${pr.headSha}`, '-f', `state=${state}`, '-f', 'context=live-test'], { cwd: repo, stdio: 'pipe' });
      };
      report('pending');

      const waiting = await merge(repo, { auto: true, number: pr.number });
      expect(waiting.pr).toMatchObject({ number: pr.number, state: 'open', autoMerge: true });
      expect(waiting.pr?.checks).toContainEqual(expect.objectContaining({ name: 'live-test', state: 'pending' }));
      // 开启自动合并本身不应该动目标分支
      expect(landed(pr).commits).toBe(0);

      report('success');
      let state: string | undefined;
      for (let i = 0; i < 36 && state !== 'merged'; i++) {
        await new Promise((r) => setTimeout(r, 5_000));
        state = (await status(repo)).pr?.state;
      }
      expect(state).toBe('merged');
      expect(landed(pr)).toEqual({ commits: 1, parents: 1 });
    });
  }, 8 * 60_000);

  it.skipIf(!wants('squash'))('推送分支并创建 PR，拒绝不会等待的自动合并，合并后状态变为已合并', async () => {
    const id = `${process.env.GITHUB_RUN_ID ?? Date.now()}-${process.env.GITHUB_RUN_ATTEMPT ?? 1}`;
    const base = `live-test/base-${id}`;
    const head = `live-test/head-${id}`;
    const tryRun = (file: string, args: string[]): void => {
      try {
        execFileSync(file, args, { cwd: repo, stdio: 'pipe' });
      } catch {
        // 收尾尽力而为：前面没走到的步骤（分支没推上去、PR 没建成）在这里失败是正常的
      }
    };
    const original = git('rev-parse', '--abbrev-ref', 'HEAD');

    try {
      git('push', 'origin', `HEAD:refs/heads/${base}`);
      const baseSha = git('rev-parse', 'HEAD');
      git('checkout', '-b', head);
      writeFileSync(join(repo, 'live-test.txt'), `${id}\n`);
      git('add', 'live-test.txt');
      // 一次性机器上没有配置过提交身份
      git('-c', 'user.name=live-test', '-c', 'user.email=live-test@example.com', 'commit', '-m', `test: 真实 gh 的创建与合并 ${id}`);
      // gh 默认把 PR 开到仓库的默认分支；这个配置让它开到临时分支
      git('config', `branch.${head}.gh-merge-base`, base);

      const created = await create(repo, {
        title: `[live-test] 真实 gh 的创建与合并 ${id}`,
        body: '自动化测试创建的 PR：验证应用里「创建 PR」和「合并」对真实 gh 的调用。合并进临时分支后两个分支都会删除，不影响任何正式分支。',
      });
      expect(created.availability).toBe('ok');
      // 目标不是临时分支就不能往下走：下面的合并不可撤销
      expect(created.pr).toMatchObject({ state: 'open', branch: head, base });
      const number = created.pr?.number;
      expect(number).toBeGreaterThan(0);
      // 应用自己把分支推了上去
      expect(git('ls-remote', 'origin', `refs/heads/${head}`)).toContain(git('rev-parse', 'HEAD'));

      // 临时分支没有必需检查，gh 的 --auto 会立刻合并而不是等；应用应该拒绝，PR 保持打开
      await expect(merge(repo, { auto: true, number })).rejects.toThrow();
      expect((await status(repo)).pr).toMatchObject({ number, state: 'open' });

      const merged = await merge(repo, { number });
      expect(merged.pr).toMatchObject({ number, state: 'merged' });
      expect(git('ls-remote', 'origin', `refs/heads/${base}`)).not.toContain(baseSha);
    } finally {
      const open = (() => {
        try {
          return ghJson(z.array(z.object({ number: z.number() })), ['pr', 'list', '--head', head, '--state', 'open', '--json', 'number']);
        } catch {
          return [];
        }
      })();
      for (const pr of open) tryRun('gh', ['pr', 'close', String(pr.number)]);
      tryRun('git', ['push', 'origin', '--delete', head]);
      tryRun('git', ['push', 'origin', '--delete', base]);
      tryRun('git', ['checkout', '-f', original]);
      tryRun('git', ['branch', '-D', head]);
    }
  }, 5 * 60_000);
});

import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { PrInfo } from '../shared/api';
import { logsForFailed, status } from './gh';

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
  afterEach(() => {
    vi.unstubAllEnvs();
    // Windows 上刚退出的 git / gh 可能还占着文件，删除要能重试
    for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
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

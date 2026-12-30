import { execFileSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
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

describe.skipIf(!LIVE)('live: 真实的 gh 和真实仓库', () => {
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
});

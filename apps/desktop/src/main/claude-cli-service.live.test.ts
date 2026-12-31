import { describe, expect, it } from 'vitest';
import { ClaudeCliService } from './claude-cli-service';

// 对真实安装的 Claude CLI 走一遍应用里的「检查更新」和「更新」。会改动机器上装着的 CLI，
// 所以只在 CI 的一次性机器上跑（.github/workflows/platforms.yml 先装一个旧版本），不要在自己的电脑上开。
const LIVE = process.env.HUAYE_LIVE_CLI_UPDATE === '1';
const FROM = process.env.HUAYE_LIVE_CLI_FROM;
/** 这台机器上的 CLI 是怎么装的（npm / native）；检测结果要对得上，更新走的路不一样 */
const METHOD = process.env.HUAYE_LIVE_CLI_METHOD;

const parts = (v: string | undefined): number[] => (v ?? '0').split('.').map(Number);
const newer = (a: string | undefined, b: string | undefined): boolean => {
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  return false;
};

describe.skipIf(!LIVE)('live: 真实的 claude update', () => {
  it('查到最新版本，把旧版本更新上去；再更新一次时报告已是最新', async () => {
    const svc = new ClaudeCliService(undefined, { fetch: (url, init) => fetch(url, init) });

    const before = await svc.info(true);
    console.log('before', JSON.stringify(before));
    expect(before.version, before.detail).toBeTruthy();
    if (FROM) expect(before.version).toBe(FROM);
    expect(before.path).toBeTruthy();
    if (METHOD) expect(before.installMethod).toBe(METHOD);

    const checked = await svc.checkLatest(true);
    console.log('latest', JSON.stringify(checked.latest));
    expect(checked.latest.state).toBe('ok');
    const latest = checked.latest.state === 'ok' ? checked.latest.version : undefined;
    expect(newer(latest, before.version), `装的应是旧版本：${before.version} / ${latest}`).toBe(true);

    const after = await svc.update();
    console.log('after', JSON.stringify(after));
    expect(after.update, JSON.stringify(after.update)).toMatchObject({ state: 'done', from: before.version, changed: true });
    expect(newer(after.version, before.version), `${before.version} → ${after.version}`).toBe(true);

    const again = await svc.update();
    console.log('again', JSON.stringify(again.update));
    expect(again.update, JSON.stringify(again.update)).toMatchObject({ state: 'done', changed: false });
    expect(again.version).toBe(after.version);

    // 应用用 npm 上的 latest 判断「有没有新版本」：更新之后装上的应该就是它，否则界面会一直提示有更新
    expect(after.version).toBe(latest);
  }, 12 * 60_000);
});

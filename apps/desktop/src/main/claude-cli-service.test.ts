import { afterEach, describe, expect, it, vi } from 'vitest';
import { MIN_CLI_VERSION, type CliDetection } from '@huaye/claude-cli';
import { ClaudeCliService, commandOverride } from './claude-cli-service';

const ok: CliDetection = { ok: true, command: { path: 'claude' }, version: '2.1.358' };

describe('ClaudeCliService', () => {
  it('结果缓存，并发请求只检测一次；重新检测或出错后才再跑', async () => {
    const detect = vi.fn(async () => ok);
    const s = new ClaudeCliService(detect);
    await Promise.all([s.detect(), s.detect(), s.status()]);
    expect(detect).toHaveBeenCalledTimes(1);
    await s.status(true);
    expect(detect).toHaveBeenCalledTimes(2);
    s.invalidate();
    await s.detect();
    expect(detect).toHaveBeenCalledTimes(3);
  });

  it('状态只含界面需要的内容，不带本机路径', async () => {
    expect(await new ClaudeCliService(async () => ok).status()).toEqual({ state: 'ok', version: '2.1.358', minVersion: MIN_CLI_VERSION });
    const old = new ClaudeCliService(async () => ({ ok: false, reason: 'too_old', version: '2.0.1' }) as CliDetection);
    expect(await old.status()).toMatchObject({ state: 'too_old', version: '2.0.1' });
  });
});

describe('HUAYE_CLAUDE_CLI 只写了程序名', () => {
  afterEach(() => vi.unstubAllEnvs());

  it.runIf(process.platform === 'win32')('Windows：只在 PATH 里找，没有就是未安装', async () => {
    vi.stubEnv('HUAYE_CLAUDE_CLI', '{"path":"huaye-no-such-cli"}');
    expect(await new ClaudeCliService().detect()).toEqual({ ok: false, reason: 'not_found' });
  });
});

describe('commandOverride', () => {
  it.each([undefined, '', '不是 JSON', '{}', '{"path":""}', '{"path":1}'])('%s 当作没设置', (raw) => {
    expect(commandOverride(raw)).toBeUndefined();
  });
  it('读取启动命令', () => {
    expect(commandOverride('{"path":"node","prefixArgs":["a.mjs"]}')).toEqual({ path: 'node', prefixArgs: ['a.mjs'] });
  });
});

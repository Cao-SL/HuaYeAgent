import { describe, expect, it } from 'vitest';
import { realpath } from 'node:fs/promises';
import path from 'node:path';
import { buildCliArgs, buildCliEnv, buildCliSettings, isCliArtifact } from './launch';
import { compareVersions, detectClaudeCli, findClaudeCli } from './locate';
import { fileURLToPath } from 'node:url';

const third = { baseURL: 'https://gw.test', apiKey: 'sk-third', model: 'claude-x' };

describe('buildCliEnv', () => {
  it('清掉宿主留下的身份与运行参数，以及其他密钥', () => {
    const env = buildCliEnv(
      {
        PATH: '/bin',
        CLAUDECODE: '1',
        CLAUDE_CODE_SIMPLE: '1',
        CLAUDE_CODE_MESSAGING_TOKEN: 'x',
        ANTHROPIC_API_KEY: 'sk-host',
        anthropic_base_url: 'https://host',
        OPENAI_API_KEY: 'sk-openai',
        CLAUDE_CODE_GIT_BASH_PATH: 'D:/git/bash.exe',
      },
      third,
      '/cfg',
    );
    expect(env.PATH).toBe('/bin');
    expect(env.CLAUDE_CODE_GIT_BASH_PATH).toBe('D:/git/bash.exe');
    for (const k of ['CLAUDECODE', 'CLAUDE_CODE_SIMPLE', 'CLAUDE_CODE_MESSAGING_TOKEN', 'ANTHROPIC_API_KEY', 'anthropic_base_url', 'OPENAI_API_KEY']) {
      expect(env).not.toHaveProperty(k);
    }
    expect(env).toMatchObject({ CLAUDE_CONFIG_DIR: '/cfg', CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: '1' });
  });

  it('第三方地址同时发 Bearer 与 x-api-key，官方地址只用 API key', () => {
    const env = buildCliEnv({}, { ...third, headers: { 'X-Team': 'a\r\nInjected: 1' }, contextWindow: 200000 }, '/cfg');
    expect(env.ANTHROPIC_AUTH_TOKEN).toBe('sk-third');
    expect(env.ANTHROPIC_CUSTOM_HEADERS?.split('\n')).toEqual(['X-Team: a Injected: 1', 'x-api-key: sk-third']);
    expect(env.CLAUDE_CODE_MAX_CONTEXT_TOKENS).toBe('200000');
    const official = buildCliEnv({}, { apiKey: 'sk-off', model: 'claude-x' }, '/cfg');
    expect(official.ANTHROPIC_API_KEY).toBe('sk-off');
    expect(official).not.toHaveProperty('ANTHROPIC_AUTH_TOKEN');
    expect(official).not.toHaveProperty('ANTHROPIC_BASE_URL');
  });

  it('思考强度：关为 0，其余按档位给预算；不继承宿主的设置', () => {
    const of = (t?: Parameters<typeof buildCliEnv>[3]) => buildCliEnv({ MAX_THINKING_TOKENS: '999' }, third, '/cfg', t).MAX_THINKING_TOKENS;
    expect(of({ enabled: false, effort: 'high' })).toBe('0');
    expect(of({ enabled: true, effort: 'low' })).toBe('2048');
    expect(of({ enabled: true })).toBe('8192');
    expect(of({ enabled: true, effort: 'high' })).toBe('24576');
    expect(of()).toBeUndefined();
  });

  it('本机地址不走代理，保留用户原有的例外', () => {
    expect(buildCliEnv({ no_proxy: 'corp.test' }, third, '/cfg').NO_PROXY).toBe('corp.test,127.0.0.1,localhost');
  });
});

describe('isCliArtifact', () => {
  const cfg = path.resolve('/data/cli');
  it.each([
    ['projects/p/s/tool-results/a.txt', true],
    ['tmp/claude/x/tasks/b.output', true],
    ['projects/p/s.jsonl', false],
    ['run-1/mcp.json', false],
    ['tmp/../run-1/settings.json', false],
    ['../tool-results/a.txt', false],
  ])('%s → %s', (rel, expected) => {
    expect(isCliArtifact(cfg, path.join(cfg, rel))).toBe(expected);
  });
});

describe('启动参数', () => {
  it('不含会绕过闸门的选项，且失联时拦截', () => {
    const args = buildCliArgs({ settingsFile: 's.json', resume: 'id', maxTurns: 3, effort: 'low' });
    expect(args).not.toContain('--bare');
    expect(args.join(' ')).not.toMatch(/bypassPermissions|dangerously/);
    expect(args.join(' ')).toContain('--permission-prompts none --setting-sources user');
    expect(args.join(' ')).toContain('--effort low --max-turns 3 --resume id');
    expect(JSON.stringify(buildCliSettings({ url: 'u', token: 't' }))).toContain('"onFailure":"block"');
  });
});

describe('用户配置的钩子', () => {
  type Hooks = Record<string, Array<{ hooks: Array<Record<string, unknown>> }>>;
  const hooksOf = (gate: Parameters<typeof buildCliSettings>[0]) => buildCliSettings(gate).hooks as Hooks;

  it('没有处理函数时只有权限闸门', () => {
    expect(Object.keys(hooksOf({ url: 'u', token: 't' }))).toEqual(['PreToolUse']);
  });

  it('有时才注册，带令牌，失败时不拦；不注册子代理结束的事件', () => {
    const hooks = hooksOf({ url: 'u', token: 't', postToolUrl: 'p', stopUrl: 's' });
    expect(Object.keys(hooks)).toEqual(['PreToolUse', 'PostToolUse', 'Stop']);
    for (const [event, url] of [['PostToolUse', 'p'], ['Stop', 's']] as const) {
      const hook = hooks[event]![0]!.hooks[0]!;
      expect(hook).toMatchObject({ type: 'http', url, headers: { Authorization: 'Bearer t' } });
      expect(hook).not.toHaveProperty('onFailure');
      // 多条钩子逐条运行，每条最长 600 秒
      expect(hook.timeout).toBeGreaterThan(600);
    }
  });
});

describe('额外的文件夹', () => {
  it('每个文件夹一个 --add-dir；没有时不出现', () => {
    const args = buildCliArgs({ settingsFile: 's.json', resume: 'id', addDirs: ['D:/my lib', '/docs'] });
    expect(args.slice(-4)).toEqual(['--add-dir', 'D:/my lib', '--add-dir', '/docs']);
    expect(buildCliArgs({ settingsFile: 's.json' })).not.toContain('--add-dir');
  });
});

describe('查找 CLI', () => {
  const env = { Path: 'C:\\a;C:\\npm' };
  it('Windows：npm 的 .cmd 解析到真正的 exe', () => {
    const real = 'C:\\npm\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe';
    const files = new Set(['C:\\npm\\claude.cmd', real]);
    expect(findClaudeCli(env, 'win32', (p) => files.has(p))).toEqual({ path: real });
    files.delete(real);
    expect(findClaudeCli(env, 'win32', (p) => files.has(p))).toBeNull();
  });

  it('Windows：跳过 PATH 里的相对条目，否则会运行项目里的 claude.exe', () => {
    const isAbsolute = (p: string) => /^[A-Z]:\\/.test(p);
    const relative = '.;bin;\\x;C:x';
    expect(findClaudeCli({ PATH: relative }, 'win32', () => true)).toBeNull();
    expect(findClaudeCli({ PATH: `${relative};"C:\\my cli"` }, 'win32', (p) => !isAbsolute(p) || p === 'C:\\my cli\\claude.exe')).toEqual({ path: 'C:\\my cli\\claude.exe' });
  });

  it('POSIX', () => {
    expect(findClaudeCli({ PATH: '/x:/y' }, 'linux', (p) => p === '/y/claude')).toEqual({ path: '/y/claude' });
  });

  it('比较版本', () => {
    expect(compareVersions('2.1.358', '2.1.295')).toBeGreaterThan(0);
    expect(compareVersions('2.1.9', '2.1.295')).toBeLessThan(0);
    expect(compareVersions('2.1.295', '2.1.295')).toBe(0);
  });

  it('检测结果：可用、过低、无法启动、未安装，都不抛异常', async () => {
    const fake = { path: process.execPath, prefixArgs: [fileURLToPath(new URL('./testing/fake-cli.mjs', import.meta.url))] };
    const [ok, old, bad, none] = await Promise.all([
      detectClaudeCli({}, fake),
      detectClaudeCli({ FAKE_CLI_VERSION: '2.1.100' }, fake),
      detectClaudeCli({}, { path: '/no/such/claude' }),
      detectClaudeCli({ PATH: '' }),
    ]);
    const found = { command: fake, realPath: await realpath(process.execPath), installMethod: 'unknown' };
    expect(ok).toEqual({ ok: true, version: '2.1.358', ...found });
    // 版本过低时也带着启动命令：更新要用它
    expect(old).toEqual({ ok: false, reason: 'too_old', version: '2.1.100', ...found });
    expect(bad).toMatchObject({ ok: false, reason: 'unusable' });
    expect(none).toEqual({ ok: false, reason: 'not_found' });
  });
});

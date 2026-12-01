import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { mergeLoginEnv, mergePath, parseEnvOutput, readLoginShellEnv } from './login-env';

describe('login-env', () => {
  it('忽略 rc 文件在标记外打印的内容', () => {
    const out =
      'Welcome!\nnvm: using v22\n__HUAYE_ENV__{"PATH":"/opt/homebrew/bin:/usr/bin","N":1}__HUAYE_ENV__\nbye';
    expect(parseEnvOutput(out)).toEqual({ PATH: '/opt/homebrew/bin:/usr/bin' });
    expect(parseEnvOutput('no marker')).toBeNull();
    expect(parseEnvOutput('__HUAYE_ENV__{bad__HUAYE_ENV__')).toBeNull();
  });

  it('登录 PATH 优先，原有目录去重补在后面', () => {
    expect(mergePath('/opt/homebrew/bin:/usr/bin', '/usr/bin:/bin')).toBe('/opt/homebrew/bin:/usr/bin:/bin');
    expect(mergePath(undefined, '/usr/bin')).toBe('/usr/bin');
  });

  it('不覆盖已有变量，也不带入 shell 子进程自身的变量', () => {
    const merged = mergeLoginEnv(
      { PATH: '/usr/bin', HUAYE_DATA_DIR: '/tmp/x' },
      {
        PATH: '/opt/homebrew/bin',
        HUAYE_DATA_DIR: '/home',
        NVM_DIR: '/n',
        SHLVL: '2',
        ELECTRON_RUN_AS_NODE: '1',
      },
    );
    expect(merged).toEqual({ PATH: '/opt/homebrew/bin:/usr/bin', HUAYE_DATA_DIR: '/tmp/x', NVM_DIR: '/n' });
  });

  it('macOS 默认用登录交互 zsh 执行，并以 node 模式运行自身', async () => {
    let call: { file: string; args: string[]; env: NodeJS.ProcessEnv } | null = null;
    const env = await readLoginShellEnv({
      platform: 'darwin',
      env: {},
      execPath: '/Applications/HuaYe Agent.app/Contents/MacOS/HuaYe Agent',
      run: async (file, args, e) => {
        call = { file, args, env: e };
        return '__HUAYE_ENV__{"PATH":"/opt/homebrew/bin"}__HUAYE_ENV__';
      },
    });
    expect(env).toEqual({ PATH: '/opt/homebrew/bin' });
    expect(call!.file).toBe('/bin/zsh');
    expect(call!.args[0]).toBe('-ilc');
    expect(call!.args[1]).toContain("'/Applications/HuaYe Agent.app/Contents/MacOS/HuaYe Agent' -e");
    expect(call!.env.ELECTRON_RUN_AS_NODE).toBe('1');
  });

  it('Windows 不读取；shell 失败时返回 null', async () => {
    expect(await readLoginShellEnv({ platform: 'win32', env: {}, execPath: 'x' })).toBeNull();
    expect(
      await readLoginShellEnv({
        platform: 'darwin',
        env: {},
        execPath: 'x',
        run: () => Promise.reject(new Error('timeout')),
      }),
    ).toBeNull();
  });

  // 用真实 bash 跑一遍引号拼接（Windows 开发机上是 Git Bash，CI 的 macOS / Linux 是系统 bash）
  const bash = process.platform === 'win32' ? 'C:\\Program Files\\Git\\bin\\bash.exe' : '/bin/bash';
  it.skipIf(!existsSync(bash))(
    '真实 shell 中能取回环境',
    async () => {
      const env = await readLoginShellEnv({
        platform: 'linux',
        env: { ...process.env, SHELL: bash, HUAYE_PROBE: "it's ok" },
        execPath: process.execPath,
        timeoutMs: 20_000,
      });
      expect(env?.HUAYE_PROBE).toBe("it's ok");
      expect(env?.PATH).toBeTruthy();
    },
    30_000,
  );
});

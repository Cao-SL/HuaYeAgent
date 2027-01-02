import { describe, expect, it } from 'vitest';
import { buildSystemPrompt } from './prompt';

describe('系统提示词里的运行环境', () => {
  const base = { projectRoot: '/srv/app', projectName: 'app', shell: { kind: 'bash', path: '/bin/bash' } };

  it('本机项目：写本机的系统，不提远程', () => {
    const p = buildSystemPrompt({ ...base, platform: 'win32', projectRoot: 'D:\\code\\app', sandboxLevel: 'host-restricted' });
    expect(p).toContain('操作系统：Windows。');
    expect(p).toContain('- 根目录：D:\\code\\app');
    expect(p).toContain('沙箱级别：host-restricted');
    expect(p).not.toContain('远程主机');
  });

  it('远程项目：说明文件和命令都在远程主机上，系统和 shell 是远程的', () => {
    const p = buildSystemPrompt({ ...base, platform: 'linux', remoteHost: 'me@box' });
    expect(p).toContain('当前项目在远程主机上，那里的操作系统：Linux。');
    expect(p).toContain('- 位置：远程主机 me@box。文件工具和命令都在那台主机上执行');
    expect(p).toContain('- 根目录：/srv/app');
    expect(p).toContain('命令执行环境：bash（/bin/bash）');
    expect(p).not.toContain('沙箱级别');
  });
});

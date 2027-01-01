import { describe, expect, it } from 'vitest';
import { NEW_MEMORY_FILE, buildInitPrompt, findMemoryFiles } from './project-instructions';

describe('findMemoryFiles', () => {
  it('按 AI 读取的先后排，不分大小写，别的文件不算', () => {
    expect(findMemoryFiles(['README.md', 'claude.md', '.huaye/instructions.md', 'AGENTS.md'])).toEqual(['AGENTS.md', 'claude.md', '.huaye/instructions.md']);
    expect(findMemoryFiles(['README.md', 'docs/AGENTS.md'])).toEqual([]);
  });
});

describe('buildInitPrompt', () => {
  it('没有说明文件：新建应用最先读的那个，并规定写什么、不写什么', () => {
    const p = buildInitPrompt([]);
    expect(p).toContain(`保存到项目根目录的 ${NEW_MEMORY_FILE}`);
    expect(p).toContain('先调查，再动笔');
    expect(p).toContain('常用命令');
    expect(p).toContain('只写你在项目里查到确实存在的命令');
    expect(p).toContain('查不到的不要猜');
    expect(p).toContain('不要修改别的文件');
    expect(p).not.toContain('已经有项目说明');
  });

  it('已有说明文件：改进那一份，保留用户写的，不另建文件', () => {
    const p = buildInitPrompt(['CLAUDE.md']);
    expect(p).toContain('已经有项目说明 CLAUDE.md');
    expect(p).toContain('先读 CLAUDE.md');
    expect(p).toContain('再修改 CLAUDE.md');
    expect(p).toContain('不要整篇重写');
    expect(p).toContain('不需要修改');
    expect(p).not.toContain(`保存到项目根目录的 ${NEW_MEMORY_FILE}`);
    expect(p).not.toContain('项目里还有');
    // 两段清单的小标题在这种情况下并进了前面的句子，不该再单独出现
    expect(p).not.toContain('先调查，再动笔');
    expect(p).not.toContain('\n\n\n');
  });

  it('不知道有没有说明文件：让 AI 先看，有就改进、没有才新建', () => {
    const p = buildInitPrompt(null);
    expect(p).toContain('AGENTS.md、CLAUDE.md、.huaye/instructions.md');
    expect(p).toContain(`都没有：新建 ${NEW_MEMORY_FILE}`);
    expect(p).toContain('不要另建');
    expect(p).toContain('不要整篇重写');
    expect(p).toContain('先调查，再动笔');
  });

  it('有多个说明文件：只改应用会读的第一个，其余的不动', () => {
    const p = buildInitPrompt(['AGENTS.md', 'CLAUDE.md', '.huaye/instructions.md']);
    expect(p).toContain('已经有项目说明 AGENTS.md');
    expect(p).toContain('项目里还有 CLAUDE.md、.huaye/instructions.md');
    expect(p).toContain('只读 AGENTS.md');
    expect(p).toContain('不要修改或删除它们');
  });
});

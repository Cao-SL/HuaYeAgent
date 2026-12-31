import { afterEach, describe, expect, it } from 'vitest';
import { setLanguage } from '../i18n/core';
import { keptText, skippedText } from './worktree-notice';

afterEach(() => setLanguage('zh-CN'));

describe('keptText', () => {
  it('一个副本：原因和完整路径', () => {
    expect(keptText([{ path: 'D:\\p\\.huaye\\worktrees\\x', reason: 'changes', count: 3 }])).toEqual({
      title: '独立副本没有删除，还在磁盘上',
      description: '有 3 个文件没有提交。位置：D:\\p\\.huaye\\worktrees\\x',
    });
  });

  it('多个副本：逐个说原因，路径说到共同的文件夹', () => {
    const r = keptText([
      { path: '/p/.huaye/worktrees/x', reason: 'commits', count: 1 },
      { path: '/p/.huaye/worktrees/y', reason: 'failed', detail: '被占用' },
    ]);
    expect(r).toEqual({
      title: '2 个独立副本没有删除，还在磁盘上',
      description: 'x 有 1 个提交没有合并；y 清理时出错（被占用）。位置：/p/.huaye/worktrees',
    });
  });
});

describe('skippedText', () => {
  it('没有跳过时不提示', () => {
    expect(skippedText({ copied: 3, skipped: [] })).toBeNull();
  });

  it('说明复制了多少、跳过了多少、为什么', () => {
    const skipped = [
      { reason: 'tooLarge' as const, count: 1, examples: ['data.db'] },
      { reason: 'tooMany' as const, count: 12, examples: ['a', 'b', 'c'] },
    ];
    expect(skippedText({ copied: 2000, skipped })).toEqual({
      title: '有 13 项没有复制到独立副本',
      description: '按 .worktreeinclude 复制了 2000 个文件。没有复制：data.db（单个文件超过 50 MB）；a、b、c 等 12 项（最多复制 2000 个文件）',
    });
    setLanguage('en-US');
    expect(skippedText({ copied: 0, skipped: skipped.slice(0, 1) })).toEqual({
      title: '1 item was not copied to the worktree',
      description: 'Files copied from .worktreeinclude: 0. Not copied: data.db (larger than 50 MB)',
    });
  });
});

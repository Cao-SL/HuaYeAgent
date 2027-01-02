import { describe, expect, it } from 'vitest';
import { COMMANDS } from './commands';
import { researchQuestion, restoredText } from './research-command';

describe('/research 命令', () => {
  it('去掉命令，留下问题；换行照旧', () => {
    expect(researchQuestion('/research 固态电池进展')).toBe('固态电池进展');
    expect(researchQuestion('  /Research\n第一行\n\n第二行 ')).toBe('第一行\n\n第二行');
  });

  it('没写问题是空串；别的命令和句中的命令不算', () => {
    expect(researchQuestion('/research')).toBe('');
    expect(researchQuestion('/research  ')).toBe('');
    expect(researchQuestion('/researching x')).toBeNull();
    expect(researchQuestion('帮我 /research x')).toBeNull();
    expect(researchQuestion('/loop 5m x')).toBeNull();
  });

  it('登记在命令列表里', () => {
    expect(COMMANDS.some((c) => c.cmd === '/research')).toBe(true);
  });
});

describe('排队的消息退回输入框', () => {
  it('普通消息排在草稿前面，空的不留空行', () => {
    expect(restoredText([{ text: '一' }, { text: ' ' }], '草稿')).toBe('一\n\n草稿');
    expect(restoredText([{ text: '一' }], '')).toBe('一');
  });

  it('研究的补回命令，再发仍是研究', () => {
    const text = restoredText([{ text: '问题', research: true }], '');
    expect(text).toBe('/research 问题');
    expect(researchQuestion(text)).toBe('问题');
  });

  it('合成一段时命令只有一个，而且在最前面', () => {
    expect(restoredText([{ text: '一' }, { text: '二', research: true }], '草稿')).toBe('/research 一\n\n二\n\n草稿');
    expect(restoredText([{ text: '一' }], '/research 草稿')).toBe('/research 一\n\n草稿');
  });
});

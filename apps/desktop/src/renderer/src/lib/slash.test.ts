import { describe, expect, it } from 'vitest';
import { filterByQuery, isGoalClear, matchCommands, parseSlash } from './slash';

describe('parseSlash', () => {
  it('解析命令名与参数', () => {
    expect(parseSlash('/')).toEqual({ name: '', arg: '', spaced: false });
    expect(parseSlash('/Mo')).toEqual({ name: 'mo', arg: '', spaced: false });
    expect(parseSlash('/model ')).toEqual({ name: 'model', arg: '', spaced: true });
    expect(parseSlash('/goal  写完 README\n并发版 ')).toEqual({ name: 'goal', arg: '写完 README\n并发版', spaced: true });
  });

  it('不以 / 开头或是路径时不当作命令', () => {
    expect(parseSlash('帮我 /compact')).toBeNull();
    expect(parseSlash('/usr/bin/env')).toBeNull();
    expect(parseSlash(' /model')).toBeNull();
  });
});

describe('matchCommands', () => {
  const list = [{ cmd: '/compact' }, { cmd: '/clear' }, { cmd: '/model' }];
  it('按前缀补全，敲了空格后不再补全', () => {
    expect(matchCommands(list, parseSlash('/c')!).map((c) => c.cmd)).toEqual(['/compact', '/clear']);
    expect(matchCommands(list, parseSlash('/')!)).toHaveLength(3);
    expect(matchCommands(list, parseSlash('/model x')!)).toEqual([]);
  });
});

describe('filterByQuery', () => {
  const items = ['claude-sonnet-4 Anthropic', 'gpt-5 OpenAI', 'deepseek-chat DeepSeek'];
  it('每个词都要命中，不分大小写', () => {
    expect(filterByQuery(items, 'GPT', (s) => s)).toEqual(['gpt-5 OpenAI']);
    expect(filterByQuery(items, 'deep chat', (s) => s)).toEqual(['deepseek-chat DeepSeek']);
    expect(filterByQuery(items, '  ', (s) => s)).toEqual(items);
  });
});

describe('isGoalClear', () => {
  it('识别清除关键词', () => {
    expect(isGoalClear('clear')).toBe(true);
    expect(isGoalClear('清除')).toBe(true);
    expect(isGoalClear('clear the cache')).toBe(false);
  });
});

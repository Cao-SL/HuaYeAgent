import { describe, expect, it } from 'vitest';
import { filterByQuery, isGoalClear, matchCommands, matchPluginCommands, parseSlash, pluginCommandCall } from './slash';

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

describe('插件命令', () => {
  const list = [{ name: 'notes:daily' }, { name: 'notes:Weekly' }, { name: 'git-tools:daily-log' }, { name: 'a:b:c' }];
  const names = (text: string): string[] => matchPluginCommands(list, parseSlash(text)!).map((c) => c.name);

  it('按全名和冒号后面的部分都能补全，不分大小写', () => {
    expect(names('/')).toHaveLength(4);
    expect(names('/no')).toEqual(['notes:daily', 'notes:Weekly']);
    expect(names('/notes:w')).toEqual(['notes:Weekly']);
    expect(names('/daily')).toEqual(['notes:daily', 'git-tools:daily-log']);
    expect(names('/b:')).toEqual(['a:b:c']);
    expect(names('/tools')).toEqual([]);
  });

  it('敲了空格后在写参数，不再补全', () => {
    expect(names('/notes:daily ')).toEqual([]);
  });

  it('发送前认出插件命令，参数原样留着换行', () => {
    expect(pluginCommandCall('/notes:daily', list)).toEqual({ name: 'notes:daily', args: '' });
    expect(pluginCommandCall(' /notes:daily  周一 开会\n第二行 ', list)).toEqual({ name: 'notes:daily', args: '周一 开会\n第二行' });
  });

  it('大小写不同也认，返回列表里的原名；名字里可以还有冒号', () => {
    expect(pluginCommandCall('/Notes:weekly x', list)).toEqual({ name: 'notes:Weekly', args: 'x' });
    expect(pluginCommandCall('/a:b:c 1 2', list)).toEqual({ name: 'a:b:c', args: '1 2' });
  });

  it('不在列表里的、没写全的、句中的都不算', () => {
    for (const text of ['/notes:gone x', '/daily x', '/notes', '/goal 写完', '帮我 /notes:daily', '/notes:daily/x', '']) {
      expect(pluginCommandCall(text, list), text).toBeNull();
    }
    expect(pluginCommandCall('/notes:daily', [])).toBeNull();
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

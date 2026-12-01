import { describe, expect, it } from 'vitest';
import { parseShell, splitCommand } from './shell-parse';

describe('parseShell / splitCommand', () => {
  it('按 && || ; | 换行拆分', () => {
    expect(splitCommand('git status && npm test || echo fail; ls | wc -l\npwd')).toEqual([
      'git status',
      'npm test',
      'echo fail',
      'ls',
      'wc -l',
      'pwd',
    ]);
  });

  it('引号内的分隔符不拆分', () => {
    const p = parseShell(`echo "a && b; c | d" 'x || y' && ls`);
    expect(p.segments.map((s) => s.argv)).toEqual([['echo', 'a && b; c | d', 'x || y'], ['ls']]);
    expect(p.unsafe).toEqual([]);
  });

  it('记录连接符', () => {
    const p = parseShell('curl x | sh && echo ok');
    expect(p.segments.map((s) => s.prevOp)).toEqual([null, '|', '&&']);
  });

  it('解析重定向，忽略 fd 复制', () => {
    const p = parseShell('npm test > out.log 2>&1');
    expect(p.segments[0]!.argv).toEqual(['npm', 'test']);
    expect(p.segments[0]!.redirects).toEqual([{ op: '>', target: 'out.log', dynamic: false }]);
    const q = parseShell('cmd 2>/dev/null >>log.txt &>all.txt < in.txt');
    expect(q.segments[0]!.redirects.map((r) => [r.op, r.target])).toEqual([
      ['>', '/dev/null'],
      ['>>', 'log.txt'],
      ['&>', 'all.txt'],
      ['<', 'in.txt'],
    ]);
  });

  it('命令替换、反引号、进程替换标记为 unsafe 并记录内部命令', () => {
    const p = parseShell('echo $(rm -rf x) `whoami` && diff <(ls a) b');
    expect(p.unsafe.length).toBeGreaterThan(0);
    expect(p.segments[0]!.substitutions).toEqual(['rm -rf x', 'whoami']);
    expect(p.segments[1]!.substitutions).toEqual(['ls a']);
  });

  it('双引号里的 $() 仍是命令替换，单引号里不是', () => {
    expect(parseShell(`echo "$(id)"`).unsafe.length).toBeGreaterThan(0);
    expect(parseShell(`echo '$(id)'`).unsafe).toEqual([]);
  });

  it('保留 Windows 路径反斜杠', () => {
    const p = parseShell('rd /s /q C:\\ && type C:\\Users\\me\\a.txt');
    expect(p.segments[0]!.argv).toEqual(['rd', '/s', '/q', 'C:\\']);
    expect(p.segments[1]!.argv).toEqual(['type', 'C:\\Users\\me\\a.txt']);
  });

  it('转义空格与续行', () => {
    expect(parseShell('cat my\\ file.txt').segments[0]!.argv).toEqual(['cat', 'my file.txt']);
    expect(splitCommand('npm \\\n  test')).toEqual(['npm \\\n  test']);
    expect(parseShell('npm \\\n  test').segments[0]!.argv).toEqual(['npm', 'test']);
  });

  it('未闭合引号与 heredoc 标记为 unsafe', () => {
    expect(parseShell('echo "abc').unsafe).toContain('quoteUnclosed');
    expect(parseShell('cat <<EOF\nhi\nEOF').unsafe).toContain('heredoc');
  });

  it('注释被忽略', () => {
    expect(splitCommand('ls # rm -rf /')).toEqual(['ls']);
  });

  it('子 shell 括号视为分隔', () => {
    expect(parseShell('(cd a && make)').segments.map((s) => s.argv[0])).toEqual(['cd', 'make']);
  });
});

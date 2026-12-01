import { describe, expect, it } from 'vitest';
import type { ActionDescriptor, PermissionRule } from '@huaye/shared';
import { createPathEnv } from './path-utils';
import { matchHostPattern, matchPathPattern, matchRule, matchShellPattern, parseRule } from './rules';

const win = { platform: 'win32' as const, homeDir: 'C:\\Users\\alice' };
const lin = { platform: 'linux' as const, homeDir: '/home/alice' };

const rule = (pattern: string, effect: 'allow' | 'deny' = 'allow'): PermissionRule => ({
  id: pattern,
  effect,
  pattern,
  scope: 'project',
  createdAt: 0,
});
const write = (...paths: string[]): ActionDescriptor => ({ tool: 'write_file', kind: 'write', summary: '', paths });
const read = (...paths: string[]): ActionDescriptor => ({ tool: 'read_file', kind: 'read', summary: '', paths });
const sh = (command: string): ActionDescriptor => ({ tool: 'shell', kind: 'execute', summary: '', command });

describe('parseRule', () => {
  it('解析各类前缀', () => {
    expect(parseRule('Shell(git status*)')).toEqual({ type: 'shell', prefix: 'Shell', pattern: 'git status*' });
    expect(parseRule('Bash(ls)')?.type).toBe('shell');
    expect(parseRule('Write(src/**)')).toEqual({ type: 'write', prefix: 'Write', pattern: 'src/**' });
    expect(parseRule('Edit(src/**)')?.type).toBe('write');
    expect(parseRule('Read(*)')?.type).toBe('read');
    expect(parseRule('Network(*.example.com)')).toEqual({ type: 'network', prefix: 'Network', pattern: '*.example.com' });
    expect(parseRule('Tool(mcp__github__*)')).toEqual({ type: 'tool', prefix: 'Tool', pattern: '*', toolPattern: 'mcp__github__*' });
    expect(parseRule('web_fetch')).toEqual({ type: 'tool', prefix: 'web_fetch', pattern: '*', toolPattern: 'web_fetch' });
    expect(parseRule('Shell()')?.pattern).toBe('*');
  });
  it('非法格式返回 null', () => {
    expect(parseRule('')).toBeNull();
    expect(parseRule('Shell(git')).toBeNull();
    expect(parseRule('(abc)')).toBeNull();
  });
});

describe('Shell 规则', () => {
  it('前缀通配', () => {
    expect(matchShellPattern('git status*', 'git status')).toBe(true);
    expect(matchShellPattern('git status*', 'git   status --short')).toBe(true);
    expect(matchShellPattern('git status*', 'git push')).toBe(false);
    expect(matchShellPattern('npm run *', 'npm run build')).toBe(true);
    expect(matchShellPattern('git * --dry-run', 'git clean -fd --dry-run')).toBe(true);
  });
  it('无通配为精确匹配', () => {
    expect(matchShellPattern('npm test', 'npm test')).toBe(true);
    expect(matchShellPattern('npm test', 'npm test -- --watch')).toBe(false);
  });
  it('`:*` 词边界前缀', () => {
    expect(matchShellPattern('npm run test:*', 'npm run test')).toBe(true);
    expect(matchShellPattern('npm run test:*', 'npm run test --coverage')).toBe(true);
    expect(matchShellPattern('npm run test:*', 'npm run testevil')).toBe(false);
  });
  it('allow 规则要求每个子命令都匹配，防止前缀放行串联命令', () => {
    const r = rule('Shell(npm test*)');
    expect(matchRule(r, sh('npm test && npm test -- -u'), { projectRoot: null })).toBe(true);
    expect(matchRule(r, sh('npm test && rm -rf src'), { projectRoot: null })).toBe(false);
  });
  it('deny 规则任一子命令匹配即命中', () => {
    const r = rule('Shell(git push*)', 'deny');
    expect(matchRule(r, sh('git add . && git push origin main'), { projectRoot: null })).toBe(true);
  });
});

describe('路径规则', () => {
  const wenv = createPathEnv(win);
  const lenv = createPathEnv(lin);
  it('相对项目根的 glob', () => {
    expect(matchPathPattern('src/**', '/p/src/a/b.ts', '/p', lenv)).toBe(true);
    expect(matchPathPattern('src/**', '/p/test/a.ts', '/p', lenv)).toBe(false);
    expect(matchPathPattern('src/**', '/other/src/a.ts', '/p', lenv)).toBe(false);
    expect(matchPathPattern('*.md', '/p/docs/README.md', '/p', lenv)).toBe(true);
    expect(matchPathPattern('./src/*.ts', '/p/src/a.ts', '/p', lenv)).toBe(true);
  });
  it('点文件', () => {
    expect(matchPathPattern('**', '/p/.env', '/p', lenv)).toBe(true);
    expect(matchPathPattern('.env*', '/p/.env.local', '/p', lenv)).toBe(true);
  });
  it('无通配视为文件或目录前缀', () => {
    expect(matchPathPattern('src', '/p/src/x/y.ts', '/p', lenv)).toBe(true);
    expect(matchPathPattern('src/', '/p/src/x/y.ts', '/p', lenv)).toBe(true);
    expect(matchPathPattern('src', '/p/srcx/y.ts', '/p', lenv)).toBe(false);
  });
  it('Windows：反斜杠与大小写不敏感', () => {
    expect(matchPathPattern('src/**', 'D:\\Proj\\SRC\\App.ts', 'd:\\proj', wenv)).toBe(true);
    expect(matchPathPattern('src\\**', 'D:\\Proj\\src\\a\\b.ts', 'D:\\Proj', wenv)).toBe(true);
    expect(matchPathPattern('C:\\Temp\\**', 'c:\\temp\\x.txt', 'D:\\Proj', wenv)).toBe(true);
    expect(matchPathPattern('C:/Temp/*.log', 'C:\\TEMP\\a.LOG', null, wenv)).toBe(true);
  });
  it('Linux 大小写敏感', () => {
    expect(matchPathPattern('src/**', '/p/SRC/a.ts', '/p', lenv)).toBe(false);
  });
  it('绝对路径与 ~ 前缀', () => {
    expect(matchPathPattern('/tmp/**', '/tmp/a/b', '/p', lenv)).toBe(true);
    expect(matchPathPattern('~/notes/**', '/home/alice/notes/a.md', '/p', lenv)).toBe(true);
    expect(matchPathPattern('~/notes/**', 'C:\\Users\\Alice\\Notes\\a.md', null, wenv)).toBe(true);
  });
  it('没有项目根时相对规则不匹配', () => {
    expect(matchPathPattern('src/**', '/p/src/a.ts', null, lenv)).toBe(false);
  });
  it('matchRule：Write 与 Edit 别名、kind 必须一致', () => {
    expect(matchRule('Edit(src/**)', write('/p/src/a.ts'), { projectRoot: '/p' }, lin)).toBe(true);
    expect(matchRule('Write(src/**)', read('/p/src/a.ts'), { projectRoot: '/p' }, lin)).toBe(false);
    expect(matchRule('Read(*)', read('/anywhere/x'), { projectRoot: '/p' }, lin)).toBe(true);
  });
  it('allow 多路径需全部匹配，deny 任一匹配', () => {
    const a = write('/p/src/a.ts', '/p/package.json');
    expect(matchRule(rule('Write(src/**)'), a, { projectRoot: '/p' }, lin)).toBe(false);
    expect(matchRule(rule('Write(package.json)', 'deny'), a, { projectRoot: '/p' }, lin)).toBe(true);
  });
});

describe('Network 与 Tool 规则', () => {
  it('主机通配', () => {
    expect(matchHostPattern('api.github.com', 'API.GitHub.com')).toBe(true);
    expect(matchHostPattern('*.example.com', 'a.example.com')).toBe(true);
    expect(matchHostPattern('*.example.com', 'a.b.example.com')).toBe(true);
    expect(matchHostPattern('*.example.com', 'example.com')).toBe(false);
    expect(matchHostPattern('*.example.com', 'evilexample.com')).toBe(false);
    expect(matchHostPattern('example.com', 'https://example.com:8443/path')).toBe(true);
    expect(matchHostPattern('api-*.example.com', 'api-eu.example.com')).toBe(true);
    expect(matchHostPattern('api-*.example.com', 'api-eu.evil.example.com')).toBe(false);
    expect(matchHostPattern('*', 'anything.io')).toBe(true);
  });
  it('matchRule：Network', () => {
    const a: ActionDescriptor = { tool: 'web_fetch', kind: 'network', summary: '', hosts: ['docs.example.com'] };
    expect(matchRule('Network(*.example.com)', a, { projectRoot: null })).toBe(true);
    expect(matchRule('Network(github.com)', a, { projectRoot: null })).toBe(false);
  });
  it('Tool(name*) 按工具名匹配', () => {
    const a: ActionDescriptor = { tool: 'mcp__github__create_issue', kind: 'network', summary: '' };
    expect(matchRule('Tool(mcp__github__*)', a, { projectRoot: null })).toBe(true);
    expect(matchRule('Tool(mcp__slack__*)', a, { projectRoot: null })).toBe(false);
    expect(matchRule('mcp__github__create_issue', a, { projectRoot: null })).toBe(true);
  });
});

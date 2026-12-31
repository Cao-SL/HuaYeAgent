import { describe, expect, it } from 'vitest';
import {
  actionText,
  localizeAction,
  type ActionDescriptor,
  type PermissionContext,
  type PermissionMode,
  type PermissionRule,
  type ToolKind,
  type Verdict,
} from '@huaye/shared';
import { createPermissionChecker } from './checker';

const checker = createPermissionChecker({ platform: 'linux', homeDir: '/home/alice' });
const winChecker = createPermissionChecker({ platform: 'win32', homeDir: 'C:\\Users\\alice' });
const ROOT = '/home/alice/proj';

const ctx = (mode: PermissionMode, extra: Partial<PermissionContext> = {}): PermissionContext => ({
  mode,
  projectRoot: ROOT,
  rules: [],
  ...extra,
});
const rule = (pattern: string, effect: 'allow' | 'deny' = 'allow', id = pattern): PermissionRule => ({
  id,
  effect,
  pattern,
  scope: 'project',
  createdAt: 0,
});
const sh = (command: string): ActionDescriptor => ({ tool: 'shell', kind: 'execute', summary: command, command });

/** 每种 kind 的代表性动作：工作区内、无特殊命令 */
const sample: Record<ToolKind, ActionDescriptor> = {
  read: { tool: 'read_file', kind: 'read', summary: '读取', paths: [`${ROOT}/src/a.ts`] },
  write: { tool: 'write_file', kind: 'write', summary: '写入', paths: [`${ROOT}/src/a.ts`] },
  execute: sh('npm install lodash'),
  network: { tool: 'web_fetch', kind: 'network', summary: '抓取', hosts: ['example.com'] },
  generate: { tool: 'image_generate', kind: 'generate', summary: '生图' },
  meta: { tool: 'todo_write', kind: 'meta', summary: '更新待办' },
};

const MATRIX: Record<PermissionMode, Record<ToolKind, Verdict>> = {
  plan: { read: 'allow', write: 'deny', execute: 'deny', network: 'deny', generate: 'ask', meta: 'allow' },
  ask: { read: 'allow', write: 'ask', execute: 'ask', network: 'ask', generate: 'ask', meta: 'allow' },
  auto: { read: 'allow', write: 'allow', execute: 'ask', network: 'ask', generate: 'allow', meta: 'allow' },
  smart: { read: 'allow', write: 'allow', execute: 'ask', network: 'ask', generate: 'allow', meta: 'allow' },
  full: { read: 'allow', write: 'allow', execute: 'allow', network: 'allow', generate: 'allow', meta: 'allow' },
};

describe('模式默认表（kind × mode 全矩阵）', () => {
  for (const mode of Object.keys(MATRIX) as PermissionMode[]) {
    for (const kind of Object.keys(sample) as ToolKind[]) {
      it(`${mode} × ${kind} → ${MATRIX[mode][kind]}`, () => {
        const d = checker.check(sample[kind], ctx(mode));
        expect(d.verdict, d.reason).toBe(MATRIX[mode][kind]);
        expect(d.reason).toMatch(/[\u4e00-\u9fa5]/);
      });
    }
  }
});

describe('smart 的规则部分与 auto 逐条相同，只有原因里的模式名不同', () => {
  const write = (...paths: string[]): ActionDescriptor => ({ tool: 'write_file', kind: 'write', summary: '写入', paths });
  const read = (...paths: string[]): ActionDescriptor => ({ tool: 'read_file', kind: 'read', summary: '读取', paths });
  const cases: Array<[string, ActionDescriptor, Partial<PermissionContext>?]> = [
    ...Object.entries(sample).map(([kind, action]): [string, ActionDescriptor] => [`默认 ${kind}`, action]),
    ...['git status', 'npm test', 'npm install', 'git push', 'rm -rf dist', 'git status && npm install', 'git status; ls', 'echo $(git rev-parse HEAD)', 'bash -c "ls"', 'echo hi > out.txt', 'echo hi > /tmp/out.txt', 'echo hi > $OUT', '   ', 'rm -rf /', 'cat ~/.ssh/id_rsa'].map(
      (c): [string, ActionDescriptor] => [`命令 ${c}`, sh(c)],
    ),
    ['项目外写入', write('/etc/x')],
    ['额外文件夹写入', write('/data/x'), { extraWritableRoots: ['/data'] }],
    ['cd 进额外文件夹', sh('cd /data && npm test'), { extraWritableRoots: ['/data'] }],
    ['多路径取最严', write(`${ROOT}/a`, '/tmp/b')],
    ['没有路径的写入', { tool: 'x', kind: 'write', summary: 'x' }],
    ['没有命令的执行', { tool: 'x', kind: 'execute', summary: 'x' }],
    ['项目外读取', read('/home/alice/notes.txt')],
    ['敏感文件', read('/home/alice/.ssh/id_rsa')],
    ['没有项目：写入', write('/tmp/a'), { projectRoot: null }],
    ['没有项目：只读命令', sh('ls'), { projectRoot: null }],
    ['允许规则', sh('git push'), { rules: [rule('Bash(git push:*)')] }],
    ['拒绝规则', sh('npm test'), { rules: [rule('Bash(npm test)', 'deny')] }],
    ['工具规则', sample.network, { rules: [rule('Tool(web_fetch)')] }],
    ['主机规则', sample.network, { rules: [rule('Network(example.com)')] }],
  ];
  it.each(cases)('%s', (_name, action, extra) => {
    const auto = checker.check(action, ctx('auto', extra));
    const smart = checker.check(action, ctx('smart', extra));
    expect([smart.verdict, smart.ruleId, smart.reasonRef?.key]).toEqual([auto.verdict, auto.ruleId, auto.reasonRef?.key]);
    expect(smart.reason).toBe(auto.reason.replaceAll('接受编辑模式', '自动模式'));
    expect(smart.reason).not.toContain('接受编辑');
  });

  it('原因里写的是自己的模式名；上面的用例三种结论都有', () => {
    expect(checker.check(sh('npm install'), ctx('auto')).reason).toMatch(/^接受编辑模式：/);
    expect(checker.check(sh('npm install'), ctx('smart')).reason).toMatch(/^自动模式：/);
    expect(new Set(cases.map(([, a, extra]) => checker.check(a, ctx('smart', extra)).verdict))).toEqual(new Set(['allow', 'ask', 'deny']));
  });
});

describe('只读 / 安全命令白名单', () => {
  const readonly = ['git status', 'git diff HEAD~1', 'git log --oneline -n 5', 'ls -la', 'dir', 'cat package.json', 'node --version', 'pnpm ls', 'git branch', 'rg TODO src', 'find . -name "*.ts"'];
  const safeDev = ['npm test', 'pnpm test', 'npm run lint', 'pnpm typecheck', 'npx tsc --noEmit', 'vitest run', 'cargo test', 'node --test', 'node fib.test.js', 'node test/run.mjs'];
  const other = ['npm install', 'git push', 'git commit -m x', 'rm -rf dist', 'node script.js', 'node ../x.test.js', 'node -e "1"', 'python -c "print(1)"', 'git branch -D main', 'find . -delete', 'git -c core.pager=evil log', './run.sh', 'CI=1 npm test'];

  it.each(readonly)('plan 允许只读命令：%s', (cmd) => {
    expect(checker.check(sh(cmd), ctx('plan')).verdict).toBe('allow');
  });
  it.each(readonly)('auto 允许只读命令：%s', (cmd) => {
    expect(checker.check(sh(cmd), ctx('auto')).verdict).toBe('allow');
  });
  it.each(safeDev.filter((c) => !c.startsWith('npx')))('auto 允许安全开发命令：%s', (cmd) => {
    expect(checker.check(sh(cmd), ctx('auto')).verdict).toBe('allow');
  });
  it.each(safeDev)('plan 拒绝非只读命令：%s', (cmd) => {
    expect(checker.check(sh(cmd), ctx('plan')).verdict).toBe('deny');
  });
  it.each(other)('auto 对其他命令询问：%s', (cmd) => {
    expect(checker.check(sh(cmd), ctx('auto')).verdict).toBe('ask');
  });
  it('ask 模式下只读命令也询问', () => {
    expect(checker.check(sh('git status'), ctx('ask')).verdict).toBe('ask');
  });
});

describe('命令拆分判定', () => {
  it('任一子命令 ask → ask', () => {
    expect(checker.check(sh('git status && npm install'), ctx('auto')).verdict).toBe('ask');
  });
  it('全部只读 → allow', () => {
    expect(checker.check(sh('git status && git diff | head -20; ls'), ctx('auto')).verdict).toBe('allow');
  });
  it('任一子命令 deny → deny', () => {
    expect(checker.check(sh('ls && npm install'), ctx('plan')).verdict).toBe('deny');
  });
  it('引号内的分隔符不影响判定', () => {
    expect(checker.check(sh('echo "a && rm -rf b; c"'), ctx('plan')).verdict).toBe('allow');
  });
  it('命令替换降级为 ask，full 允许', () => {
    expect(checker.check(sh('echo $(git rev-parse HEAD)'), ctx('auto')).verdict).toBe('ask');
    expect(checker.check(sh('echo `whoami`'), ctx('auto')).verdict).toBe('ask');
    expect(checker.check(sh('echo $(git rev-parse HEAD)'), ctx('full')).verdict).toBe('allow');
  });
  it('plan 模式下替换内部的写命令被拒绝', () => {
    expect(checker.check(sh('echo $(touch x)'), ctx('plan')).verdict).toBe('deny');
  });
  it('嵌套 shell 脚本降级为 ask', () => {
    expect(checker.check(sh('bash -c "ls"'), ctx('auto')).verdict).toBe('ask');
  });
  it('重定向到工作区内：auto 允许，plan 拒绝', () => {
    expect(checker.check(sh('echo hi > out.txt'), ctx('auto')).verdict).toBe('allow');
    expect(checker.check(sh('echo hi > out.txt'), ctx('plan')).verdict).toBe('deny');
    expect(checker.check(sh('git status > /dev/null 2>&1'), ctx('plan')).verdict).toBe('allow');
  });
  it('重定向到工作区外降级为 ask', () => {
    const d = checker.check(sh('echo hi > /tmp/out.txt'), ctx('auto'));
    expect(d.verdict).toBe('ask');
    expect(d.reason).toContain('/tmp/out.txt');
    expect(checker.check(sh('echo hi > /tmp/out.txt'), ctx('full')).verdict).toBe('allow');
  });
  it('动态重定向目标询问', () => {
    expect(checker.check(sh('echo hi > $OUT'), ctx('auto')).verdict).toBe('ask');
  });
  it('空命令询问', () => {
    expect(checker.check(sh('   '), ctx('full')).verdict).toBe('ask');
  });
});

describe('工作区内外', () => {
  it('auto：工作区外写入询问，extraWritableRoots 内允许', () => {
    const outside: ActionDescriptor = { tool: 'write_file', kind: 'write', summary: '', paths: ['/tmp/a.txt'] };
    expect(checker.check(outside, ctx('auto')).verdict).toBe('ask');
    const d = checker.check(outside, ctx('auto', { extraWritableRoots: ['/tmp'] }));
    expect(d.verdict).toBe('allow');
    expect(d.reason).toBe('接受编辑模式：工作区内文件修改自动允许');
  });
  it('ask：工作区外读取询问，工作区内读取允许', () => {
    expect(checker.check({ tool: 'read_file', kind: 'read', summary: '', paths: ['/opt/x'] }, ctx('ask')).verdict).toBe('ask');
    expect(checker.check({ tool: 'read_file', kind: 'read', summary: '', paths: [`${ROOT}/x`] }, ctx('ask')).verdict).toBe('allow');
  });
  it('auto：路径前缀相似但不在工作区内', () => {
    const a: ActionDescriptor = { tool: 'write_file', kind: 'write', summary: '', paths: [`${ROOT}-evil/a`] };
    expect(checker.check(a, ctx('auto')).verdict).toBe('ask');
  });
  it('Windows：工作区判断大小写不敏感', () => {
    const a: ActionDescriptor = { tool: 'write_file', kind: 'write', summary: '', paths: ['d:\\project\\APP\\src\\a.ts'] };
    expect(winChecker.check(a, { mode: 'auto', projectRoot: 'D:\\Project\\app', rules: [] }).verdict).toBe('allow');
  });
  it('多路径取最严格', () => {
    const a: ActionDescriptor = { tool: 'move', kind: 'write', summary: '', paths: [`${ROOT}/a`, '/tmp/b'] };
    expect(checker.check(a, ctx('auto')).verdict).toBe('ask');
  });
  it('写入没有路径：auto 询问', () => {
    expect(checker.check({ tool: 'x', kind: 'write', summary: '' }, ctx('auto')).verdict).toBe('ask');
  });
});

describe('额外的文件夹（extraWritableRoots）', () => {
  // 与项目同级，比项目浅一层：相对路径按错目录解析时结论会不同
  const LIB = '/srv/lib';
  const extra = (mode: PermissionMode, more: Partial<PermissionContext> = {}) => ctx(mode, { extraWritableRoots: [LIB, '/home/alice/docs'], ...more });
  const verdict = (cmd: string, mode: PermissionMode = 'auto') => checker.check(sh(cmd), extra(mode)).verdict;

  it('读写与主文件夹同等对待，外面仍按原规则', () => {
    const read = (p: string): ActionDescriptor => ({ tool: 'read_file', kind: 'read', summary: '', paths: [p] });
    const write = (p: string): ActionDescriptor => ({ tool: 'write_file', kind: 'write', summary: '', paths: [p] });
    expect(checker.check(read(`${LIB}/a`), extra('ask')).verdict).toBe('allow');
    expect(checker.check(write(`${LIB}/a`), extra('auto')).verdict).toBe('allow');
    expect(checker.check(write(`${LIB}/a`), extra('ask')).verdict).toBe('ask');
    expect(checker.check(write(`${LIB}/a`), extra('plan')).verdict).toBe('deny');
    expect(checker.check(write(`${LIB}-other/a`), extra('auto')).verdict).toBe('ask');
  });

  it('敏感目录即使在额外文件夹里也拒绝', () => {
    const a: ActionDescriptor = { tool: 'read_file', kind: 'read', summary: '', paths: ['/home/alice/.ssh/id_rsa'] };
    expect(checker.check(a, ctx('full', { extraWritableRoots: ['/home/alice/.ssh'] })).verdict).toBe('deny');
  });

  it.each([
    [`cd ${LIB} && npm test`, 'allow'],
    [`cd "${LIB}/pkg" && git status`, 'allow'],
    ['cd ../docs && ls', 'allow'],
    [`cd ${LIB} && echo x > out.txt`, 'allow'],
    [`cd ${LIB} && npm install`, 'ask'],
    [`cd ${LIB}/.. && npm test`, 'ask'],
    ['cd /tmp && npm test', 'ask'],
    ['cd src && npm test', 'ask'],
    ['cd $DIR && npm test', 'ask'],
    ['cd - && ls', 'ask'],
  ] as const)('auto：%s → %s', (cmd, expected) => {
    expect(verdict(cmd)).toBe(expected);
  });

  it('cd 之后的相对重定向按新目录判断，不会借原目录蒙混过去', () => {
    // 按项目根解析是 /home/alice/docs/x（在额外文件夹里），实际写到 /srv/docs/x
    expect(verdict('echo x > ../docs/x')).toBe('allow');
    expect(verdict(`cd ${LIB} && echo x > ../docs/x`)).toBe('ask');
  });

  it('其他模式：只读模式能看不能改，请求模式照常询问', () => {
    expect(verdict(`cd ${LIB} && ls`, 'plan')).toBe('allow');
    expect(verdict(`cd ${LIB} && npm test`, 'plan')).toBe('deny');
    expect(verdict(`cd ${LIB} && ls`, 'ask')).toBe('ask');
  });

  it('没有额外文件夹时 cd 的判定不变', () => {
    expect(checker.check(sh(`cd ${LIB} && npm test`), ctx('auto')).verdict).toBe('ask');
  });
});

describe('没有项目根（纯对话）', () => {
  const noRoot = (mode: PermissionMode) => ctx(mode, { projectRoot: null });
  it('auto：写入与只读命令都询问', () => {
    expect(checker.check({ tool: 'w', kind: 'write', summary: '', paths: ['/home/alice/a.txt'] }, noRoot('auto')).verdict).toBe('ask');
    expect(checker.check(sh('git status'), noRoot('auto')).verdict).toBe('ask');
  });
  it('plan：只读命令询问，写入拒绝', () => {
    expect(checker.check(sh('ls'), noRoot('plan')).verdict).toBe('ask');
    expect(checker.check({ tool: 'w', kind: 'write', summary: '', paths: ['/home/alice/a.txt'] }, noRoot('plan')).verdict).toBe('deny');
  });
  it('full：仍然允许', () => {
    expect(checker.check(sh('npm install'), noRoot('full')).verdict).toBe('allow');
    expect(checker.check({ tool: 'w', kind: 'write', summary: '', paths: ['/home/alice/a.txt'] }, noRoot('full')).verdict).toBe('allow');
  });
  it('ask：读取询问（无工作区）', () => {
    expect(checker.check({ tool: 'r', kind: 'read', summary: '', paths: ['/home/alice/a.txt'] }, noRoot('ask')).verdict).toBe('ask');
  });
});

describe('规则优先级：黑名单 → deny → allow → 模式默认', () => {
  it('allow 规则放行 ask 模式下的命令并带 ruleId', () => {
    const d = checker.check(sh('git status --short'), ctx('ask', { rules: [rule('Shell(git status*)', 'allow', 'r1')] }));
    expect(d).toMatchObject({ verdict: 'allow', ruleId: 'r1' });
  });
  it('allow 规则不能放行串联的其他命令', () => {
    const d = checker.check(sh('git status && npm install'), ctx('ask', { rules: [rule('Shell(git status*)')] }));
    expect(d.verdict).toBe('ask');
  });
  it('deny 规则优先于 allow 规则', () => {
    const d = checker.check(
      sh('git push origin main'),
      ctx('full', { rules: [rule('Shell(git *)', 'allow'), rule('Shell(git push*)', 'deny', 'd1')] }),
    );
    expect(d).toMatchObject({ verdict: 'deny', ruleId: 'd1' });
  });
  it('deny 规则也作用于命令替换和嵌套脚本内部', () => {
    const rules = [rule('Shell(git push*)', 'deny')];
    expect(checker.check(sh('bash -c "git push"'), ctx('full', { rules })).verdict).toBe('deny');
    expect(checker.check(sh('echo $(git push)'), ctx('full', { rules })).verdict).toBe('deny');
  });
  it('Write 规则放行 ask 模式的写入', () => {
    const r = [rule('Write(src/**)')];
    expect(checker.check(sample.write, ctx('ask', { rules: r })).verdict).toBe('allow');
    const other: ActionDescriptor = { tool: 'write_file', kind: 'write', summary: '', paths: [`${ROOT}/package.json`] };
    expect(checker.check(other, ctx('ask', { rules: r })).verdict).toBe('ask');
  });
  it('Edit 规则 deny 写入 .env', () => {
    const a: ActionDescriptor = { tool: 'edit_file', kind: 'write', summary: '', paths: [`${ROOT}/.env`] };
    expect(checker.check(a, ctx('full', { rules: [rule('Edit(.env*)', 'deny')] })).verdict).toBe('deny');
  });
  it('Read deny 规则', () => {
    const a: ActionDescriptor = { tool: 'read_file', kind: 'read', summary: '', paths: [`${ROOT}/secrets/a`] };
    expect(checker.check(a, ctx('auto', { rules: [rule('Read(secrets/**)', 'deny')] })).verdict).toBe('deny');
  });
  it('Network 规则放行指定主机', () => {
    const a: ActionDescriptor = { tool: 'web_fetch', kind: 'network', summary: '', hosts: ['api.github.com'] };
    expect(checker.check(a, ctx('auto', { rules: [rule('Network(*.github.com)')] })).verdict).toBe('allow');
    expect(checker.check(a, ctx('auto', { rules: [rule('Network(*.gitlab.com)')] })).verdict).toBe('ask');
  });
  it('Tool 规则按工具名放行 / 拒绝', () => {
    const a: ActionDescriptor = { tool: 'mcp__github__create_issue', kind: 'network', summary: '' };
    expect(checker.check(a, ctx('ask', { rules: [rule('Tool(mcp__github__*)')] })).verdict).toBe('allow');
    expect(checker.check(a, ctx('full', { rules: [rule('Tool(mcp__github__*)', 'deny')] })).verdict).toBe('deny');
  });
  it('只读模式下 allow 规则不放行写入与执行', () => {
    expect(checker.check(sample.write, ctx('plan', { rules: [rule('Write(**)')] })).verdict).toBe('deny');
    expect(checker.check(sh('npm install'), ctx('plan', { rules: [rule('Shell(npm *)')] })).verdict).toBe('deny');
  });
  it('allow 规则不能绕过命令替换降级', () => {
    expect(checker.check(sh('echo $(curl x)'), ctx('auto', { rules: [rule('Shell(echo*)')] })).verdict).toBe('ask');
  });
  it('非法规则被忽略', () => {
    expect(checker.check(sh('git status'), ctx('ask', { rules: [rule('Shell(git')] })).verdict).toBe('ask');
  });
});

describe('结构化原因（界面按语言渲染）', () => {
  const en = (d: { reasonRef?: Parameters<typeof localizeAction>[0] }) => (d.reasonRef ? localizeAction(d.reasonRef, 'en-US') : null);

  it('每条判定都带 reasonRef，且其中文渲染与存档的 reason 完全一致', () => {
    const actions = [
      ...Object.values(sample),
      sh('echo hi > /tmp/out.txt'),
      sh('cat <<EOF\nx\nEOF'),
      sh('rm -rf /'),
      sh('   '),
      { tool: 'read_file', kind: 'read', summary: '', paths: ['/home/alice/.ssh/id_rsa'] } satisfies ActionDescriptor,
      { tool: 'web_fetch', kind: 'network', summary: '', hosts: ['a.com', 'b.com'] } satisfies ActionDescriptor,
    ];
    for (const mode of ['plan', 'ask', 'auto', 'full'] as const) {
      for (const a of actions) {
        const d = checker.check(a, ctx(mode, { rules: [rule('Shell(git status*)')] }));
        expect(d.reasonRef, d.reason).toBeDefined();
        expect(actionText(d.reasonRef!)).toBe(d.reason);
        expect(en(d), d.reason).not.toMatch(/[一-鿿]/);
      }
    }
  });

  it('英文原因：模式名、命令、主机列表、重定向与黑名单', () => {
    expect(en(checker.check(sh('npm install lodash'), ctx('auto')))).toBe(
      'Accept edits mode: “npm install lodash” isn’t on the auto-allow list, so it needs confirmation',
    );
    expect(en(checker.check({ tool: 'web_fetch', kind: 'network', summary: '', hosts: ['a.com', 'b.com'] }, ctx('ask')))).toBe(
      'Manual mode: network access (a.com, b.com) needs confirmation',
    );
    expect(en(checker.check(sh('echo hi > /tmp/out.txt'), ctx('auto')))).toBe(
      'Accept edits mode: modifying files outside the workspace needs confirmation (redirects to /tmp/out.txt)',
    );
    expect(en(checker.check({ tool: 'read_file', kind: 'read', summary: '', paths: ['/home/alice/.ssh/id_rsa'] }, ctx('full')))).toBe(
      'Blocked for safety: reading the SSH key folder isn’t allowed (/home/alice/.ssh/id_rsa)',
    );
    expect(en(checker.check(sh('git status'), ctx('ask', { rules: [rule('Shell(git status*)')] })))).toBe(
      'Matches allow rule Shell(git status*)',
    );
  });
});

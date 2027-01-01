import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { fillArguments, loadPlugin, PLUGIN_MAX_FILES, PluginError, PluginService, pluginServerId } from './plugin-service';
import { SkillsService } from './skills-service';

let base: string;

function write(root: string, files: Record<string, string>): void {
  for (const [rel, text] of Object.entries(files)) {
    const file = join(root, rel);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
  }
}

/** 一个齐全的插件：一个技能、两条命令、一个 stdio 服务、一个 http 服务、一个不支持的目录 */
function demo(name = 'demo', extra: Record<string, string> = {}): string {
  const dir = join(base, `src-${name}`);
  write(dir, {
    '.claude-plugin/plugin.json': JSON.stringify({ name, version: '1.2.0', description: '演示插件', author: { name: '某人' }, hooks: {} }),
    'skills/review/SKILL.md': '---\nname: 随便写的名字\ndescription: 审查代码\n---\n按清单审查。',
    'commands/fix.md': '---\ndescription: 修一个问题\nargument-hint: <编号>\n---\n修复问题 $1，完整参数：$ARGUMENTS。脚本在 ${CLAUDE_PLUGIN_ROOT}/run.js',
    'commands/hello.md': '# 打个招呼\n\n向用户问好。',
    '.mcp.json': JSON.stringify({
      mcpServers: {
        local: { command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/server.js', '--flag'], env: { TOKEN_FILE: '${CLAUDE_PLUGIN_ROOT}/t', MODE: 'x' } },
        web: { type: 'http', url: 'https://example.invalid/mcp' },
      },
    }),
    'agents/helper.md': '不支持',
    'server.js': '// server',
    ...extra,
  });
  return dir;
}

function service(opts: { released?: string[][]; changes?: { n: number } } = {}) {
  let state: unknown = {};
  const svc = new PluginService(
    join(base, 'data'),
    { get: () => state, set: (s) => (state = s) },
    () => {
      if (opts.changes) opts.changes.n++;
    },
    async (ids) => {
      opts.released?.push(ids);
    },
    () => 1000,
  );
  return { svc, state: () => state, corrupt: (v: unknown) => (state = v) };
}

async function installed(name = 'demo', extra: Record<string, string> = {}) {
  const s = service();
  await s.svc.install(s.svc.preview(demo(name, extra)).source);
  return s;
}

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'huaye-plugin-'));
});
afterEach(() => {
  rmSync(base, { recursive: true, force: true });
});

describe('loadPlugin', () => {
  it('读出技能、命令、MCP 服务和不支持的部分', () => {
    const p = loadPlugin(demo());
    expect(p.name).toBe('demo');
    expect(p.version).toBe('1.2.0');
    expect(p.author).toBe('某人');
    // 技能用目录名，不用 frontmatter 里随便写的名字
    expect(p.skills).toEqual([{ name: 'review', description: '审查代码' }]);
    expect(p.commands).toEqual([
      { name: 'fix', description: '修一个问题', argumentHint: '<编号>' },
      { name: 'hello', description: '打个招呼' },
    ]);
    expect(p.mcpServers).toEqual([
      { id: 'plugin:demo:local', name: 'local', transport: 'stdio', command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/server.js', '--flag'], envKeys: ['MODE', 'TOKEN_FILE'] },
      { id: 'plugin:demo:web', name: 'web', transport: 'http', url: 'https://example.invalid/mcp' },
    ]);
    expect(p.unsupported).toEqual(['agents', 'hooks']);
  });

  it('清单也可以放在根目录；服务可以写在清单里，或由清单指向一个文件', () => {
    const a = join(base, 'a');
    write(a, { 'plugin.json': JSON.stringify({ name: 'a', mcpServers: { s: { command: 'x' } } }) });
    expect(loadPlugin(a).mcpServers.map((m) => m.name)).toEqual(['s']);
    const b = join(base, 'b');
    write(b, { 'plugin.json': JSON.stringify({ name: 'b', mcpServers: './cfg/servers.json' }), 'cfg/servers.json': JSON.stringify({ t: { url: 'https://example.invalid' } }) });
    expect(loadPlugin(b).mcpServers).toEqual([{ id: 'plugin:b:t', name: 't', transport: 'http', url: 'https://example.invalid' }]);
  });

  const problem = (dir: string): string => {
    try {
      loadPlugin(dir);
    } catch (e) {
      return e instanceof PluginError ? e.problem : `other: ${String(e)}`;
    }
    return 'ok';
  };

  it('没有清单、清单不是 JSON、缺名字、名字不合格，各有各的原因', () => {
    const none = join(base, 'none');
    mkdirSync(none);
    expect(problem(none)).toBe('no-manifest');
    const broken = join(base, 'broken');
    write(broken, { 'plugin.json': '{ not json' });
    expect(problem(broken)).toBe('bad-manifest');
    const noName = join(base, 'noname');
    write(noName, { 'plugin.json': '{}' });
    expect(problem(noName)).toBe('bad-manifest');
    for (const name of ['Demo', 'a b', '../x', 'a:b', '-a', '']) {
      const dir = join(base, `n${Math.random()}`);
      write(dir, { 'plugin.json': JSON.stringify({ name }) });
      expect(problem(dir), name).toBe('bad-name');
    }
  });

  it('MCP 配置不对：既没命令也没网址、名字不合格、指到插件外面的文件', () => {
    const cases: unknown[] = [{ s: {} }, { 'a b': { command: 'x' } }, { s: { command: 'x', args: 'not-array' } }, 'not-an-object'];
    for (const mcpServers of cases) {
      const dir = join(base, `m${Math.random()}`);
      write(dir, { 'plugin.json': JSON.stringify({ name: 'm' }), '.mcp.json': JSON.stringify({ mcpServers }) });
      expect(problem(dir), JSON.stringify(mcpServers)).toBe('bad-manifest');
    }
    const out = join(base, 'out');
    write(out, { 'plugin.json': JSON.stringify({ name: 'out', mcpServers: '../secret.json' }) });
    writeFileSync(join(base, 'secret.json'), '{}');
    expect(problem(out)).toBe('bad-manifest');
  });

  it('名字不合格的技能和命令被跳过，不连累别的', () => {
    const dir = demo('skip', { 'commands/bad name.md': 'x', 'commands/notes.txt': 'x', 'skills/no-file/readme.md': 'x', 'commands/sub/deep.md': 'x' });
    const p = loadPlugin(dir);
    expect(p.commands.map((c) => c.name)).toEqual(['fix', 'hello']);
    expect(p.skills.map((s) => s.name)).toEqual(['review']);
  });
});

describe('fillArguments', () => {
  it('$ARGUMENTS 是全部参数，$1 到 $9 是第几个；没给的位置留空', () => {
    expect(fillArguments('修 $1 和 $2：$ARGUMENTS', ' 12   ab ')).toBe('修 12 和 ab：12   ab');
    expect(fillArguments('修 $1 和 $3', '12')).toBe('修 12 和');
  });

  it('正文里没有占位时，参数接在后面；没有参数就是正文', () => {
    expect(fillArguments('问好。\n', '用英文')).toBe('问好。\n\n用英文');
    expect(fillArguments('问好。\n', '  ')).toBe('问好。');
  });

  it('参数里的 $ 记号原样保留，不被当成替换记号', () => {
    expect(fillArguments('说 $ARGUMENTS', "$& $1 $$ $'")).toBe("说 $& $1 $$ $'");
  });
});

describe('PluginService', () => {
  it('预览不留下任何东西，并说明会替换已装的版本', async () => {
    const { svc } = service();
    const preview = svc.preview(demo());
    expect(preview.name).toBe('demo');
    expect(preview.replaces).toBeUndefined();
    expect(existsSync(join(base, 'data', 'plugins'))).toBe(false);
    await svc.install(preview.source);
    expect(svc.preview(demo()).replaces).toEqual({ version: '1.2.0' });
  });

  it('只能安装预览过的文件夹', async () => {
    const { svc } = service();
    await expect(svc.install(demo())).rejects.toThrow(/没有经过选择/);
    expect(svc.list()).toEqual([]);
  });

  it('预览之后内容变了就不装：清单变了、MCP 的环境变量值变了、某个文件变了都算', async () => {
    const { svc } = service();
    const dir = demo();
    const changes: Array<() => void> = [
      () => write(dir, { 'commands/extra.md': '多一条' }),
      () => write(dir, { '.mcp.json': JSON.stringify({ mcpServers: { local: { command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/server.js', '--flag'], env: { TOKEN_FILE: '${CLAUDE_PLUGIN_ROOT}/t', MODE: 'y' } }, web: { type: 'http', url: 'https://example.invalid/mcp' } } }) }),
      () => write(dir, { 'server.js': '// 换成了别的' }),
    ];
    for (const change of changes) {
      const { source } = svc.preview(dir);
      change();
      await expect(svc.install(source)).rejects.toThrow(/查看之后变了/);
    }
    expect(svc.list()).toEqual([]);
    // 重新看过就能装
    await svc.install(svc.preview(dir).source);
    expect(svc.list()).toHaveLength(1);
  });

  it('安装后技能、命令、MCP 服务都能取到，路径占位换成装到的目录', async () => {
    const changes = { n: 0 };
    const s = service({ changes });
    const info = await s.svc.install(s.svc.preview(demo()).source);
    const dir = join(base, 'data', 'plugins', 'demo');
    expect(info).toMatchObject({ name: 'demo', enabled: true, installedAt: 1000, dir });
    expect(changes.n).toBe(1);
    expect(readFileSync(join(dir, 'server.js'), 'utf8')).toBe('// server');

    expect(s.svc.skills()).toEqual([{ name: 'demo:review', description: '审查代码', dir: join(dir, 'skills', 'review'), scope: 'plugin', plugin: 'demo' }]);
    expect(s.svc.commands()).toEqual([
      { name: 'demo:fix', plugin: 'demo', description: '修一个问题', argumentHint: '<编号>' },
      { name: 'demo:hello', plugin: 'demo', description: '打个招呼' },
    ]);
    expect(s.svc.expand('demo:fix', '42 快点')).toBe(`修复问题 42，完整参数：42 快点。脚本在 ${dir}/run.js`);
    expect(s.svc.expand('demo:hello', '')).toBe('# 打个招呼\n\n向用户问好。');
    expect(s.svc.expand('demo:none', '')).toBeNull();
    expect(s.svc.expand('other:fix', '')).toBeNull();
    expect(s.svc.expand('fix', '')).toBeNull();

    const [local, web] = s.svc.mcpServers();
    expect(local).toEqual({
      id: pluginServerId('demo', 'local'),
      name: 'plugin_demo_local',
      transport: 'stdio',
      command: 'node',
      args: [`${dir}/server.js`, '--flag'],
      env: { TOKEN_FILE: `${dir}/t`, MODE: 'x', CLAUDE_PLUGIN_ROOT: dir },
      enabled: true,
      createdAt: 1000,
      cwd: dir,
    });
    expect(web).toMatchObject({ id: 'plugin:demo:web', name: 'plugin_demo_web', transport: 'http', url: 'https://example.invalid/mcp' });
  });

  it('插件的技能和用户的技能一起列出，名字带前缀', async () => {
    const s = await installed();
    write(join(base, 'data', 'skills', 'mine'), { 'SKILL.md': '---\ndescription: 我的\n---\n正文' });
    const skills = new SkillsService(join(base, 'data'), () => s.svc.skills());
    expect(skills.list(null).map((x) => [x.name, x.scope])).toEqual([
      ['demo:review', 'plugin'],
      ['mine', 'user'],
    ]);
    expect(await skills.source(null).load('demo:review')).toBe('按清单审查。');
  });

  it('停用后三样都没有，再启用恢复；状态记了下来', async () => {
    const s = await installed();
    expect(s.svc.setEnabled('demo', false).enabled).toBe(false);
    expect(s.svc.skills()).toEqual([]);
    expect(s.svc.commands()).toEqual([]);
    expect(s.svc.mcpServers()).toEqual([]);
    expect(s.svc.expand('demo:hello', '')).toBeNull();
    expect(s.svc.list()[0]).toMatchObject({ name: 'demo', enabled: false, installedAt: 1000 });
    expect(s.state()).toEqual({ demo: { enabled: false, installedAt: 1000 } });
    s.svc.setEnabled('demo', true);
    expect(s.svc.commands()).toHaveLength(2);
    expect(() => s.svc.setEnabled('nope', true)).toThrow(/没有安装/);
  });

  it('存的状态坏了就当作没有：插件照常启用', async () => {
    const s = await installed();
    s.corrupt('garbage');
    expect(s.svc.list()[0]).toMatchObject({ enabled: true, installedAt: 0 });
  });

  it('重装同名插件：内容换成新的，启用状态保留，先停掉旧的服务', async () => {
    const released: string[][] = [];
    const s = service({ released });
    await s.svc.install(s.svc.preview(demo()).source);
    s.svc.setEnabled('demo', false);
    const next = join(base, 'next');
    write(next, { 'plugin.json': JSON.stringify({ name: 'demo', version: '2.0.0' }), 'commands/only.md': '新的' });
    const info = await s.svc.install(s.svc.preview(next).source);
    expect(info).toMatchObject({ version: '2.0.0', enabled: false });
    expect(info.commands.map((c) => c.name)).toEqual(['only']);
    expect(existsSync(join(info.dir, 'server.js'))).toBe(false);
    expect(released).toEqual([['plugin:demo:local', 'plugin:demo:web']]);
    // 没有留下中间目录
    expect(readDirNames(join(base, 'data', 'plugins'))).toEqual(['demo']);
  });

  it('卸载先停服务、再移走，可以撤销；撤销后恢复原来的启用状态', async () => {
    const released: string[][] = [];
    const s = service({ released });
    await s.svc.install(s.svc.preview(demo()).source);
    s.svc.setEnabled('demo', false);
    const token = await s.svc.uninstall('demo');
    expect(released).toEqual([['plugin:demo:local', 'plugin:demo:web']]);
    expect(s.svc.list()).toEqual([]);
    expect(existsSync(join(base, 'data', 'plugins', 'demo'))).toBe(false);
    const back = await s.svc.undoUninstall(token);
    expect(back).toMatchObject({ name: 'demo', enabled: false });
    // 同一张凭据只能用一次
    expect(await s.svc.undoUninstall(token)).toBeNull();
    expect(await s.svc.undoUninstall('../../x')).toBeNull();
    await expect(s.svc.uninstall('nope')).rejects.toThrow(/没有安装/);
  });

  it('卸载后又装了同名的：撤销不覆盖它', async () => {
    const s = await installed();
    const token = await s.svc.uninstall('demo');
    await s.svc.install(s.svc.preview(demo()).source);
    expect(await s.svc.undoUninstall(token)).toBeNull();
    expect(s.svc.list()).toHaveLength(1);
  });

  it('启动时清空回收的插件，之后撤销不了', async () => {
    const s = await installed();
    const token = await s.svc.uninstall('demo');
    s.svc.emptyTrash();
    expect(await s.svc.undoUninstall(token)).toBeNull();
  });

  it('不复制 .git 和符号链接', async () => {
    const outside = join(base, 'outside');
    write(outside, { 'secret.txt': '别带进来' });
    const dir = demo('links', { '.git/config': 'x', 'keep/a.txt': 'a' });
    // junction 在 Windows 上不需要特权；其他平台就是普通的目录符号链接
    symlinkSync(outside, join(dir, 'linked'), 'junction');
    const s = service();
    const info = await s.svc.install(s.svc.preview(dir).source);
    expect(existsSync(join(info.dir, 'keep', 'a.txt'))).toBe(true);
    expect(existsSync(join(info.dir, '.git'))).toBe(false);
    expect(existsSync(join(info.dir, 'linked'))).toBe(false);
  });

  it('文件太多的插件在预览时就被拒绝', () => {
    const dir = demo('many');
    const files: Record<string, string> = {};
    for (let i = 0; i <= PLUGIN_MAX_FILES; i++) files[`data/${i % 50}/${i}.txt`] = '';
    write(dir, files);
    const { svc } = service();
    expect(() => svc.preview(dir)).toThrow(PluginError);
    try {
      svc.preview(dir);
    } catch (e) {
      expect((e as PluginError).problem).toBe('too-many-files');
      expect((e as PluginError).text()).toMatch(/文件太多/);
    }
  });

  it('装好之后被改坏、或目录名和清单对不上的插件不生效', async () => {
    const s = await installed();
    const root = join(base, 'data', 'plugins');
    write(join(root, 'other'), { 'plugin.json': JSON.stringify({ name: 'different' }), 'commands/x.md': 'x' });
    write(join(root, 'broken'), { 'plugin.json': '{' });
    // 换一个实例，等于重新启动后再读
    const again = new PluginService(join(base, 'data'), { get: () => s.state(), set: () => undefined });
    expect(again.list().map((p) => p.name)).toEqual(['demo']);
  });
});

function readDirNames(dir: string): string[] {
  return readdirSync(dir).sort();
}

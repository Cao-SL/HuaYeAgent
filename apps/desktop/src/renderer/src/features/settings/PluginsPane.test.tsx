import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '@huaye/shared';
import type { McpStatus, PluginInfo, PluginPreview } from '../../../../shared/api';

// vitest 没有接 React 插件，JSX 编译成 React.createElement，要有全局的 React
vi.stubGlobal('React', React);
vi.mock('../../lib/api', () => ({ api: {}, onEvent: () => () => undefined, isMac: false }));

const { useApp } = await import('../../stores/app');
const { usePlugins } = await import('../../stores/plugins');
const { translate } = await import('../../i18n');
const { PluginCard, PluginPreviewCard, PluginProblemText, PluginsPane } = await import('./PluginsPane');
const { commandLine, PROBLEM_TEXT, revealHidden } = await import('./plugin-text');
const { SkillSource } = await import('./SkillsPane');

Object.assign(useApp.getInitialState(), { settings: { ...DEFAULT_SETTINGS, language: 'zh-CN' } });

const stdio = { id: 'plugin:notes:db', name: 'db', transport: 'stdio' as const, command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/server.js', '--dir', 'my notes'], envKeys: ['NOTES_TOKEN'] };
const http = { id: 'plugin:notes:web', name: 'web', transport: 'http' as const, url: 'https://example.com/mcp' };
const preview: PluginPreview = {
  name: 'notes',
  version: '1.2.0',
  description: '记笔记',
  author: '小叶',
  skills: [{ name: 'summarize', description: '整理成摘要' }],
  commands: [{ name: 'daily', description: '写日报', argumentHint: '[日期]' }],
  mcpServers: [stdio],
  unsupported: ['agents', 'outputStyles', 'output-styles', 'bin'],
  source: 'D:\\plugins\\notes',
};
const plugin: PluginInfo = { ...preview, enabled: true, installedAt: 0, dir: '/data/plugins/notes' };
const RUNS = '这些命令会在你的电脑上运行';

const previewHtml = (patch: Partial<PluginPreview> = {}): string =>
  renderToStaticMarkup(<PluginPreviewCard preview={{ ...preview, ...patch }} onCancel={() => undefined} onInstalled={() => undefined} />);
const cardHtml = (patch: Partial<PluginInfo> = {}, status: McpStatus[] = [], expanded = true): string =>
  renderToStaticMarkup(<PluginCard plugin={{ ...plugin, ...patch }} status={Object.fromEntries(status.map((s) => [s.id, s]))} expanded={expanded} onToggle={() => undefined} />);

describe('安装前的预览', () => {
  it('列出内容、要运行的命令原文和环境变量名，并提醒', () => {
    const out = previewHtml();
    for (const text of ['notes', '1.2.0', '记笔记', '小叶', 'summarize', '整理成摘要', '/notes:daily', '[日期]', '写日报', '1 个技能 · 1 条命令 · 1 个 MCP 服务', 'NOTES_TOKEN', RUNS]) {
      expect(out).toContain(text);
    }
    expect(out).toContain('node ${CLAUDE_PLUGIN_ROOT}/server.js --dir &quot;my notes&quot;');
    expect(out).not.toContain('会替换');
  });

  it('不支持的部分用人话说，同一种东西只说一次；不认识的写原名', () => {
    expect(previewHtml()).toContain('已忽略：子代理、输出样式和bin');
    expect(previewHtml({ unsupported: [] })).not.toContain('已忽略');
  });

  it('没有 MCP 服务时不提醒；只有网址时不说会运行命令', () => {
    expect(previewHtml({ mcpServers: [] })).not.toContain('信任');
    const out = previewHtml({ mcpServers: [http] });
    expect(out).toContain('https://example.com/mcp');
    expect(out).toContain('应用会连接这些网址');
    expect(out).not.toContain(RUNS);
    expect(previewHtml({ mcpServers: [http, stdio] })).toContain(RUNS);
  });

  it('会替换已装的时说明', () => {
    expect(previewHtml({ replaces: { version: '1.0.0' } })).toContain('会替换已安装的版本 1.0.0');
    expect(previewHtml({ replaces: {} })).toContain('会替换已安装的同名插件');
  });
});

describe('已装的插件', () => {
  const status = (state: McpStatus['state'], error?: string): McpStatus => ({ id: stdio.id, state, tools: [], ...(error ? { error } : {}) });

  it('收起时有概要和开关，没有明细；服务出错时看得到', () => {
    const out = cardHtml({}, [status('error', '连不上')], false);
    for (const text of ['notes', '1.2.0', '记笔记', '小叶', '1 个技能', 'MCP 服务出错']) expect(out).toContain(text);
    expect(out).toMatch(/role="switch" aria-checked="true"[^>]*aria-label="启用 notes"/);
    expect(out).not.toContain('server.js');
  });

  it('展开后有明细、连接状态和卸载，不再出现安装前的提醒', () => {
    const out = cardHtml({}, [status('connected')]);
    for (const text of ['summarize', '/notes:daily', 'server.js', '已连接', 'aria-label="卸载插件「notes」"', '已忽略']) expect(out).toContain(text);
    expect(out).not.toContain(RUNS);
    expect(cardHtml({}, [status('error', '连不上')])).toContain('连不上');
  });

  it('停用时不显示连接状态', () => {
    const out = cardHtml({ enabled: false }, [status('error', '连不上')]);
    expect(out).toContain('aria-checked="false"');
    expect(out).not.toContain('连不上');
    expect(out).not.toContain('MCP 服务出错');
  });
});

describe('插件页', () => {
  const html = (plugins: PluginInfo[] | null, loadFailed = false): string => {
    Object.assign(usePlugins.getInitialState(), { plugins, loadFailed });
    return renderToStaticMarkup(<PluginsPane />);
  };

  it('空的时候说明插件是什么，安装按钮只有一个', () => {
    const out = html([]);
    for (const text of ['还没有插件', 'Claude Code', '打开插件目录']) expect(out).toContain(text);
    expect(out.split('从文件夹安装')).toHaveLength(2);
  });

  it('有插件时列出来；读取中和读不到是两种样子', () => {
    expect(html([plugin])).toContain('记笔记');
    expect(html(null)).toContain('animate-spin');
    expect(html(null)).not.toContain('还没有插件');
    const failed = html(null, true);
    expect(failed).toContain('读取插件失败');
    expect(failed).toContain('重试');
    expect(failed).not.toContain('animate-spin');
  });
});

describe('不能安装的原因', () => {
  it('每种原因中英文都有一句话，补充说明跟在后面', () => {
    for (const [problem, key] of Object.entries(PROBLEM_TEXT)) {
      expect(key).toBe(`plugins.problem.${problem}`);
      for (const lang of ['zh-CN', 'en-US'] as const) expect(translate(lang, key)).not.toBe(key);
    }
    const out = renderToStaticMarkup(<PluginProblemText problem="bad-name" detail="My Plugin" />);
    expect(out).toMatch(/名字不合格.*My Plugin/);
  });
});

describe('命令原文', () => {
  it('含空格、引号和空的参数加引号，其余原样', () => {
    expect(commandLine('npx', ['-y', 'a b', '', 'say "hi"'])).toBe('npx -y "a b" "" "say \\"hi\\""');
    expect(commandLine('C:\\tools\\x.exe')).toBe('C:\\tools\\x.exe');
  });

  it('看不见的字符写出来，不能藏东西', () => {
    expect(commandLine('sh', ['-c', 'echo ok\nrm -rf ~'])).toBe('sh -c "echo ok\\nrm -rf ~"');
    expect(revealHidden('a\u202eb\u200bc')).toBe('a\\u{202e}b\\u{200b}c');
    expect(revealHidden('中文 é')).toBe('中文 é');
  });
});

it('技能页标出来自哪个插件', () => {
  expect(renderToStaticMarkup(<SkillSource skill={{ scope: 'plugin', plugin: 'notes' }} />)).toContain('来自插件 notes');
  expect(renderToStaticMarkup(<SkillSource skill={{ scope: 'user' }} />)).toContain('个人');
});

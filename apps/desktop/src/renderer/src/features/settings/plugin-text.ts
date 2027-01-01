import type { PluginContents, PluginProblem } from '../../../../shared/api';
import type { MessageKey, Translator } from '../../i18n';

export const PROBLEM_TEXT: Record<PluginProblem, MessageKey> = {
  'no-manifest': 'plugins.problem.no-manifest',
  'bad-manifest': 'plugins.problem.bad-manifest',
  'bad-name': 'plugins.problem.bad-name',
  'too-large': 'plugins.problem.too-large',
  'too-many-files': 'plugins.problem.too-many-files',
  unreadable: 'plugins.problem.unreadable',
};

/** 目录和清单字段对同一种东西有不同的写法，给用户看时合成一个说法 */
const UNSUPPORTED_TEXT: Readonly<Record<string, MessageKey>> = {
  agents: 'plugins.unsupported.agents',
  hooks: 'plugins.unsupported.hooks',
  'output-styles': 'plugins.unsupported.outputStyles',
  outputStyles: 'plugins.unsupported.outputStyles',
  lsp: 'plugins.unsupported.lsp',
  '.lsp.json': 'plugins.unsupported.lsp',
  lspServers: 'plugins.unsupported.lsp',
};

export function joinList(t: Translator, items: readonly string[]): string {
  return new Intl.ListFormat(t.lang, { type: 'conjunction' }).format(items);
}

export function unsupportedText(t: Translator, names: readonly string[]): string {
  const parts = names.map((n) => {
    const key = Object.hasOwn(UNSUPPORTED_TEXT, n) ? UNSUPPORTED_TEXT[n] : undefined;
    return key ? t(key) : n;
  });
  return t('plugins.unsupported', { parts: joinList(t, [...new Set(parts)]) });
}

/** 「2 个技能 · 1 条命令 · 1 个 MCP 服务」，没有的不写 */
export function contentsSummary(t: Translator, c: PluginContents): string {
  const parts = [
    c.skills.length ? t('plugins.count.skills', { count: c.skills.length }) : '',
    c.commands.length ? t('plugins.count.commands', { count: c.commands.length }) : '',
    c.mcpServers.length ? t('plugins.count.servers', { count: c.mcpServers.length }) : '',
  ].filter(Boolean);
  return parts.length ? parts.join(' · ') : t('plugins.nothing');
}

/**
 * 换行、控制字符、零宽字符和改变文字方向的字符写成看得见的样子。
 * 用户是照着这行字决定信不信任插件的，不能让看到的和实际运行的不一样。
 */
export function revealHidden(text: string): string {
  return text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, (c) => {
    if (c === '\n') return '\\n';
    if (c === '\r') return '\\r';
    if (c === '\t') return '\\t';
    return `\\u{${c.codePointAt(0)!.toString(16)}}`;
  });
}

/** 把命令和参数拼成一行。含空格、引号的部分加上引号，分得清哪里是一个参数 */
export function commandLine(command: string, args: readonly string[] = []): string {
  return [command, ...args].map((part) => revealHidden(/^$|[\s"']/.test(part) ? `"${part.replaceAll('"', '\\"')}"` : part)).join(' ');
}

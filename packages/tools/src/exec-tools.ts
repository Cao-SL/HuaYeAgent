import { z } from 'zod';
import TurndownService from 'turndown';
import { summaryOf } from '@huaye/shared';
import { defineTool, textResult } from '@huaye/agent-core';
import type { ToolServices } from './services';

const MAX_OUTPUT_CHARS = 30_000;

/** 保留头尾，截掉中间，便于模型同时看到开头与结尾的报错 */
export function truncateMiddle(s: string, max = MAX_OUTPUT_CHARS): string {
  if (s.length <= max) return s;
  const head = Math.floor(max * 0.4);
  const tail = max - head;
  return `${s.slice(0, head)}\n\n…（省略 ${s.length - max} 个字符）…\n\n${s.slice(-tail)}`;
}

export const shellTool = defineTool<{ command: string; timeout_ms?: number; description?: string }, ToolServices>({
  name: 'shell',
  title: '执行命令',
  description:
    '在项目目录中执行 shell 命令并返回输出（stdout 与 stderr 合并）与退出码。适合运行构建、测试、git、包管理器等。不要执行需要交互输入的命令；长时间运行的服务（如 dev server）用 shell_background 启动。临时文件写在项目目录内并在用完后删除，不要用 /tmp：Windows 上 Git Bash 的 /tmp 与 Node 等程序看到的路径并不相同。',
  inputSchema: z.object({
    command: z.string().describe('要执行的命令'),
    timeout_ms: z.number().int().min(1000).max(600_000).optional().describe('超时毫秒数，默认 120000'),
    description: z.string().optional().describe('用一句话说明这个命令的作用（展示给用户）'),
  }),
  kind: 'execute',
  timeoutMs: 610_000,
  describe: (i, ctx) => ({
    tool: 'shell',
    kind: 'execute',
    ...(i.description
      ? summaryOf('action.shellDescribed', { description: i.description, command: i.command })
      : summaryOf('action.shell', { command: i.command })),
    command: i.command,
    paths: [ctx.cwd],
  }),
  async execute(i, ctx) {
    if (!ctx.exec) return textResult('当前会话不允许执行命令（未打开项目）。', true);
    let out = '';
    let code: number | null = null;
    let timedOut = false;
    let truncated = false;
    let lastProgress = 0;
    for await (const ev of ctx.exec.run(
      i.command,
      { cwd: ctx.cwd, timeoutMs: i.timeout_ms ?? 120_000, network: true, maxOutputBytes: 2 * 1024 * 1024 },
      ctx.signal,
    )) {
      if (ev.type === 'stdout' || ev.type === 'stderr') {
        out += ev.data;
        const now = Date.now();
        if (now - lastProgress > 200) {
          lastProgress = now;
          ctx.progress(out.slice(-4000));
        }
      } else {
        code = ev.code;
        timedOut = !!ev.timedOut;
        truncated = !!ev.truncated;
      }
    }
    ctx.progress(out.slice(-4000));
    // eslint-disable-next-line no-control-regex -- 需要匹配 ANSI 转义序列
    const body = truncateMiddle(out.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '').trimEnd());
    const status = timedOut ? '命令超时，已终止' : `退出码 ${code ?? '未知'}`;
    return textResult(`${body || '（无输出）'}\n\n[${status}${truncated ? '，输出过长已截断' : ''}]`, timedOut || (code ?? 0) !== 0);
  },
});

let turndown: TurndownService | null = null;
function htmlToMarkdown(html: string): string {
  turndown ??= new TurndownService({ headingStyle: 'atx', codeBlockStyle: 'fenced', bulletListMarker: '-' });
  turndown.remove(['script', 'style', 'noscript', 'iframe', 'svg', 'nav', 'footer', 'form']);
  return turndown.turndown(html);
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

/** 网页的标题；没有时为 undefined */
export function htmlTitle(html: string): string | undefined {
  const raw = html.match(/<title[^>]*>([^<]*)<\/title>/i)?.[1];
  const text = raw
    ?.replace(/&(?:#(\d+)|#x([\da-f]+)|(\w+));/gi, (all: string, dec?: string, hex?: string, name?: string) => {
      if (name) return ENTITIES[name.toLowerCase()] ?? all;
      const code = dec ? parseInt(dec, 10) : parseInt(hex ?? '', 16);
      // 超出范围时 fromCodePoint 会抛错，不能因为标题写坏了就读不了网页
      return code <= 0x10ffff ? String.fromCodePoint(code) : all;
    })
    .trim();
  return text || undefined;
}

export const webFetchTool = defineTool<{ url: string }, ToolServices>({
  name: 'web_fetch',
  title: '读取网页',
  description: '抓取网页并转换为 Markdown 文本返回（最多约 40000 字符）。只支持 http/https。',
  inputSchema: z.object({ url: z.string().url() }),
  kind: 'network',
  readOnly: true,
  timeoutMs: 60_000,
  describe: (i) => {
    let host = i.url;
    try {
      host = new URL(i.url).hostname;
    } catch {
      // 校验阶段已保证是 URL，这里只是兜底
    }
    return { tool: 'web_fetch', kind: 'network', ...summaryOf('action.webFetch', { url: i.url }), hosts: [host] };
  },
  async execute(i, ctx) {
    if (!/^https?:\/\//i.test(i.url)) return textResult('只支持 http/https 链接', true);
    if (!ctx.services.web) return textResult('网页读取服务不可用', true);
    const r = await ctx.services.web.fetch(i.url, ctx.signal);
    if (r.status >= 400) return textResult(`请求失败：HTTP ${r.status}`, true);
    let text = r.body;
    if (r.contentType.includes('html')) {
      const title = htmlTitle(r.body);
      text = (title ? `# ${title}\n\n` : '') + htmlToMarkdown(r.body);
    }
    text = text.replace(/\n{3,}/g, '\n\n').trim();
    if (text.length > 40_000) text = text.slice(0, 40_000) + '\n\n…（内容过长，已截断）';
    return textResult(`来源：${r.finalUrl}\n\n${text}`);
  },
});

export const webSearchTool = defineTool<{ query: string }, ToolServices>({
  name: 'web_search',
  title: '搜索网络',
  description: '使用搜索引擎搜索互联网，返回标题、链接与摘要。需要最新信息或不确定的事实时使用，之后可用 web_fetch 读取具体页面。',
  inputSchema: z.object({ query: z.string().min(1) }),
  kind: 'network',
  readOnly: true,
  timeoutMs: 30_000,
  describe: (i) => ({ tool: 'web_search', kind: 'network', ...summaryOf('action.webSearch', { query: i.query }), hosts: ['search'] }),
  async execute(i, ctx) {
    const search = ctx.services.web?.search;
    if (!search) return textResult('未配置搜索服务，请在设置 → 通用 中配置搜索 API Key。', true);
    const results = await search(i.query, ctx.signal);
    if (!results.length) return textResult('没有搜索结果');
    return textResult(results.map((r, n) => `${n + 1}. ${r.title}\n   ${r.url}\n   ${r.snippet}`).join('\n\n'));
  },
});

import path from 'node:path';
import { isWithin, sanitizeEnv } from '@huaye/sandbox';
import type { ThinkingEffort } from '@huaye/shared';
import type { Gate } from './gate';

export interface CliEndpoint {
  /** 不填为官方地址 */
  baseURL?: string;
  apiKey: string;
  model: string;
  headers?: Record<string, string>;
  /** 第三方模型名 CLI 不认识时会按 1M 窗口处理，导致压缩过晚，所以要显式告知 */
  contextWindow?: number;
  /** 单次回复的输出上限；不填用 CLI 的默认值 */
  maxOutputTokens?: number;
}

export interface CliThinking {
  enabled: boolean;
  effort?: ThinkingEffort;
}

/** 只对用固定预算思考的旧模型（4.5 系列）有意义，数值与 providers 的换算一致；自适应思考的模型只看 --effort */
const THINKING_BUDGET: Record<ThinkingEffort, number> = { low: 2_048, medium: 8_192, high: 24_576 };

/** 宿主在本机提供的 MCP 服务 */
export interface CliMcpServer {
  url: string;
  token: string;
}

/**
 * 不含定时任务、worktree、工作流、跨会话消息等工具：它们依赖常驻的 CLI 进程，而这里一轮一个进程。
 * WebSearch 由 Anthropic 服务端执行，第三方端点多半没有。
 */
export const DEFAULT_CLI_TOOLS = [
  'Read',
  'Edit',
  'Write',
  'NotebookEdit',
  'Bash',
  'PowerShell',
  'Glob',
  'Grep',
  'WebFetch',
  'Task',
  'TaskCreate',
  'TaskGet',
  'TaskList',
  'TaskUpdate',
  'TaskStop',
];

/** 审批可能要等用户很久；超时由 CLI 判为拦截，所以宁可设长 */
const GATE_TIMEOUT_SEC = 86_400;

/** 用户配置的钩子会逐条运行，每条最长 600 秒；这里只防永远等下去 */
const FEEDBACK_TIMEOUT_SEC = 3_600;

export function buildCliSettings(gate: Pick<Gate, 'url' | 'token' | 'postToolUrl' | 'stopUrl'>): Record<string, unknown> {
  const headers = { Authorization: `Bearer ${gate.token}` };
  // 不设 onFailure: 'block'：工具已经执行过、或者 AI 已经答完，联系不上时拦着没有意义
  const feedback = (url: string) => ({ type: 'http', url, headers, timeout: FEEDBACK_TIMEOUT_SEC });
  return {
    // 不设时新模型的思考块没有正文。用设置项而不是命令行参数：旧版 CLI 遇到不认识的参数会直接退出
    showThinkingSummaries: true,
    hooks: {
      PreToolUse: [
        {
          matcher: '*',
          hooks: [
            {
              type: 'http',
              url: gate.url,
              headers,
              timeout: GATE_TIMEOUT_SEC,
              // 默认是放行：不设这一项，主进程崩溃时工具会绕过权限检查
              onFailure: 'block',
            },
          ],
        },
      ],
      ...(gate.postToolUrl ? { PostToolUse: [{ matcher: '*', hooks: [feedback(gate.postToolUrl)] }] } : {}),
      // 这个事件不支持 matcher。子代理结束是另一个事件（SubagentStop），不注册：那不是一轮的结束
      ...(gate.stopUrl ? { Stop: [{ hooks: [feedback(gate.stopUrl)] }] } : {}),
    },
  };
}

/** 长耗时工具（视频生成等）由宿主自己控制超时，CLI 不应抢先放弃 */
const MCP_TIMEOUT_MS = 86_400_000;

export function buildMcpConfig(servers: Record<string, CliMcpServer>): Record<string, unknown> {
  return {
    mcpServers: Object.fromEntries(
      Object.entries(servers).map(([name, s]) => [
        name,
        { type: 'http', url: s.url, headers: { Authorization: `Bearer ${s.token}` }, timeout: MCP_TIMEOUT_MS },
      ]),
    ),
  };
}

export interface CliArgsInput {
  settingsFile: string;
  mcpConfigFile?: string;
  systemPromptFile?: string;
  resume?: string;
  maxTurns?: number;
  tools?: readonly string[];
  effort?: ThinkingEffort;
  /** 工作目录之外也可以访问的文件夹（绝对路径） */
  addDirs?: readonly string[];
}

export function buildCliArgs(o: CliArgsInput): string[] {
  const args = [
    '-p',
    '--verbose',
    // 图片、PDF 和运行中的打断请求都只能走这种输入
    '--input-format',
    'stream-json',
    '--output-format',
    'stream-json',
    '--include-partial-messages',
    '--permission-mode',
    'default',
    // hook 没有明确放行的操作一律拒绝，而不是等一个不存在的终端用户
    '--permission-prompts',
    'none',
    // 不加载 project / local：-p 模式没有信任确认，陌生仓库 .claude/settings.json 里的 hook 会直接执行
    '--setting-sources',
    'user',
    '--strict-mcp-config',
    '--settings',
    o.settingsFile,
    '--tools',
    (o.tools ?? DEFAULT_CLI_TOOLS).join(','),
  ];
  if (o.mcpConfigFile) args.push('--mcp-config', o.mcpConfigFile);
  if (o.systemPromptFile) args.push('--append-system-prompt-file', o.systemPromptFile);
  if (o.effort) args.push('--effort', o.effort);
  if (o.maxTurns !== undefined) args.push('--max-turns', String(o.maxTurns));
  if (o.resume) args.push('--resume', o.resume);
  for (const dir of o.addDirs ?? []) args.push('--add-dir', dir);
  return args;
}

/** CLI 的临时目录。放进配置目录，后台任务的输出才在已知位置 */
export function cliTmpDir(configDir: string): string {
  return path.join(configDir, 'tmp');
}

/**
 * 是否为 CLI 自己落盘的工具输出（过长的命令输出、后台任务日志）。它会让模型再去读这些文件，
 * 位置在项目外，不识别的话每次都要用户批准。配置目录里还有令牌和历史，所以只认这两处。
 */
export function isCliArtifact(configDir: string, file: string): boolean {
  if (isWithin(file, cliTmpDir(configDir))) return true;
  const projects = path.join(configDir, 'projects');
  return isWithin(file, projects) && path.relative(projects, file).split(path.sep).includes('tool-results');
}

/** 宿主（如 Claude Desktop）留下的身份与运行参数；CLAUDE_CODE_SIMPLE=1 还会让 hook 整个失效 */
const INHERITED = /^(ANTHROPIC_|CLAUDE|MAX_THINKING_TOKENS$)/i;
const LOOPBACK = ['127.0.0.1', 'localhost'];

export function buildCliEnv(base: NodeJS.ProcessEnv, endpoint: CliEndpoint, configDir: string, thinking?: CliThinking): Record<string, string> {
  const inherited: NodeJS.ProcessEnv = {};
  let noProxy = '';
  for (const [k, v] of Object.entries(base)) {
    // Git Bash 装在非默认位置时用户只能靠这个变量指路
    if (INHERITED.test(k) && k.toUpperCase() !== 'CLAUDE_CODE_GIT_BASH_PATH') continue;
    if (k.toUpperCase() === 'NO_PROXY') {
      noProxy = v ?? '';
      continue;
    }
    inherited[k] = v;
  }

  const headers: Record<string, string> = { ...endpoint.headers };
  const auth: Record<string, string> = {};
  if (endpoint.baseURL) {
    auth.ANTHROPIC_BASE_URL = endpoint.baseURL;
    auth.ANTHROPIC_AUTH_TOKEN = endpoint.apiKey;
    // 与 providers 的 Anthropic 适配器一致：不少中转只认 x-api-key
    if (!Object.keys(headers).some((h) => h.toLowerCase() === 'x-api-key')) headers['x-api-key'] = endpoint.apiKey;
  } else {
    auth.ANTHROPIC_API_KEY = endpoint.apiKey;
  }
  const headerLines = Object.entries(headers).map(([k, v]) => `${k}: ${v}`.replace(/[\r\n]+/g, ' '));
  if (headerLines.length) auth.ANTHROPIC_CUSTOM_HEADERS = headerLines.join('\n');

  const proxies = [...noProxy.split(',').map((s) => s.trim()), ...LOOPBACK].filter(Boolean);

  return sanitizeEnv(inherited, {
    // 不沿用执行器的 CI / TERM 等固定值：那是给单条命令用的，会改变 CLI 自身的行为
    fixed: { NO_COLOR: '1', GIT_TERMINAL_PROMPT: '0', GIT_PAGER: 'cat', PAGER: 'cat', PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' },
    extra: {
      ...auth,
      ANTHROPIC_MODEL: endpoint.model,
      // 后台与子代理请求按别名选模型，第三方端点没有这些名字，全部指向同一个
      ANTHROPIC_DEFAULT_HAIKU_MODEL: endpoint.model,
      ANTHROPIC_DEFAULT_SONNET_MODEL: endpoint.model,
      ANTHROPIC_DEFAULT_OPUS_MODEL: endpoint.model,
      ...(endpoint.contextWindow ? { CLAUDE_CODE_MAX_CONTEXT_TOKENS: String(endpoint.contextWindow) } : {}),
      ...(endpoint.maxOutputTokens ? { CLAUDE_CODE_MAX_OUTPUT_TOKENS: String(endpoint.maxOutputTokens) } : {}),
      // 0 是官方的关闭方式；关不掉思考的模型会忽略它
      ...(thinking ? { MAX_THINKING_TOKENS: String(thinking.enabled ? THINKING_BUDGET[thinking.effort ?? 'medium'] : 0) } : {}),
      CLAUDE_CONFIG_DIR: configDir,
      CLAUDE_CODE_TMPDIR: cliTmpDir(configDir),
      // 权限检查按项目根目录解析命令里的相对路径；不复位的话，cd 之后两边看到的就不是同一个文件
      CLAUDE_BASH_MAINTAIN_PROJECT_WORKING_DIR: '1',
      // 不设时模型执行的命令能从环境变量里读到 API key
      CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: '1',
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
      CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
      // 默认重试约 10 次、可达数分钟，期间界面没有任何反馈
      CLAUDE_CODE_MAX_RETRIES: '4',
      DISABLE_AUTOUPDATER: '1',
      // 闸门在本机，不能被系统代理截走
      NO_PROXY: [...new Set(proxies)].join(','),
    },
  });
}

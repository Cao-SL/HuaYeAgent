import { sanitizeEnv } from '@huaye/sandbox';

export interface CliEndpoint {
  /** 不填为官方地址 */
  baseURL?: string;
  apiKey: string;
  model: string;
  headers?: Record<string, string>;
  /** 第三方模型名 CLI 不认识时会按 1M 窗口处理，导致压缩过晚，所以要显式告知 */
  contextWindow?: number;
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

export function buildCliSettings(gate: { url: string; token: string }): Record<string, unknown> {
  return {
    hooks: {
      PreToolUse: [
        {
          matcher: '*',
          hooks: [
            {
              type: 'http',
              url: gate.url,
              headers: { Authorization: `Bearer ${gate.token}` },
              timeout: GATE_TIMEOUT_SEC,
              // 默认是放行：不设这一项，主进程崩溃时工具会绕过权限检查
              onFailure: 'block',
            },
          ],
        },
      ],
    },
  };
}

export interface CliArgsInput {
  settingsFile: string;
  systemPromptFile?: string;
  resume?: string;
  maxTurns?: number;
  tools?: readonly string[];
}

export function buildCliArgs(o: CliArgsInput): string[] {
  const args = [
    '-p',
    '--verbose',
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
  if (o.systemPromptFile) args.push('--append-system-prompt-file', o.systemPromptFile);
  if (o.maxTurns !== undefined) args.push('--max-turns', String(o.maxTurns));
  if (o.resume) args.push('--resume', o.resume);
  return args;
}

/** 宿主（如 Claude Desktop）留下的身份与运行参数；CLAUDE_CODE_SIMPLE=1 还会让 hook 整个失效 */
const INHERITED = /^(ANTHROPIC_|CLAUDE)/i;
const LOOPBACK = ['127.0.0.1', 'localhost'];

export function buildCliEnv(base: NodeJS.ProcessEnv, endpoint: CliEndpoint, configDir: string): Record<string, string> {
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
      CLAUDE_CONFIG_DIR: configDir,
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

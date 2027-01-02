# HuaYe Agent 架构设计

> 状态：v0.1 · 2026-12-01 · 技术选型理由见 [adr/0001-tech-stack.md](adr/0001-tech-stack.md) · Agent harness 设计见 [adr/0002-self-built-harness.md](adr/0002-self-built-harness.md) · Claude 模型走 CLI 见 [adr/0003-claude-models-via-cli.md](adr/0003-claude-models-via-cli.md)

## 1. 总览

```
┌──────────────────────────── Electron App ─────────────────────────────┐
│                                                                        │
│  Renderer（React UI，无 Node 权限）                                     │
│   ├─ 对话视图（富文本 / 媒体 / 审批卡片）  ├─ 项目 & 文件树 & 编辑器      │
│   ├─ PPT 预览                            └─ 设置中心                   │
│              │  typed IPC（preload 暴露，zod 校验）                      │
│  ────────────┼───────────────────────────────────────────────────────  │
│  Main（Node）│                                                          │
│   ├─ AppServices：会话 / 项目 / 设置 / 密钥（safeStorage）/ 媒体库       │
│   ├─ AgentRuntime ── agent-core（循环、上下文、事件流）                  │
│   │        ├─ providers（OpenAI / Anthropic / Gemini 适配器）           │
│   │        ├─ tools（fs / shell / web / media / pptx / mcp）            │
│   │        ├─ permissions（模式 + 规则 + 审批 + 审计）                  │
│   │        └─ sandbox（host-restricted / docker）                      │
│   └─ Storage：SQLite（drizzle）+ 数据目录（媒体、检查点、日志）           │
└────────────────────────────────────────────────────────────────────────┘
```

**原则**

1. **核心与 UI 解耦**：`packages/*` 不依赖 Electron，可在纯 Node / Vitest 中运行与测试。Electron 只是宿主。
2. **统一内部消息格式**：三家协议只在 provider 适配层出现，其余代码只认 `CanonicalMessage`。
3. **一切副作用经过权限引擎**：工具不直接碰文件系统/进程，必须通过 `ToolContext` 提供的受控能力。例外是 Claude CLI 引擎：工具由 CLI 执行，但每次调用前必须经过同一个权限引擎（见 3.3.1）。
4. **事件驱动**：Agent 运行产生事件流（`AgentEvent`），UI、落库、审计都是订阅者。
5. **单一数据源渲染 PPT**：Deck JSON → HTML 预览 与 Deck JSON → PPTX 导出，共用同一份布局计算。

## 2. 仓库结构（pnpm monorepo）

```
HuaYeAgent/
├─ apps/
│  └─ desktop/                 Electron 应用（electron-vite）
│     ├─ src/main/             主进程：服务装配、IPC handler、窗口
│     ├─ src/preload/          contextBridge 暴露 typed API
│     └─ src/renderer/         React UI
├─ packages/
│  ├─ shared/                  通用类型、zod schema、IPC 契约、工具函数
│  ├─ providers/               LLM 协议适配：openai / anthropic / gemini
│  ├─ agent-core/              Agent 循环、工具注册表、上下文压缩、事件
│  ├─ claude-cli/              Claude CLI 引擎：进程管理、事件转换、权限闸门、会话续接
│  ├─ permissions/             权限模式、规则匹配、审批队列、审计
│  ├─ sandbox/                 命令执行沙箱：host-restricted / docker
│  ├─ tools/                   内置工具实现（fs、shell、web、media、pptx）
│  ├─ media/                   图片/视频生成服务商适配、异步任务轮询
│  ├─ pptx/                    Deck DSL、布局引擎、HTML 渲染、PPTX 导出
│  ├─ storage/                 SQLite schema（drizzle）、仓储层、迁移
│  └─ ui/                      共享 React 组件（Markdown 渲染器、Slide 预览等）
├─ docs/                       PRD / 架构 / 路线图 / ADR / 任务卡
└─ e2e/                        Playwright（Electron）端到端测试
```

包依赖方向（只允许自上而下）：

```
apps/desktop
   ├─ ui ─────────────────────────────┐
   ├─ agent-core ─┬─ providers        │
   │              ├─ tools ─┬─ sandbox├─→ shared
   │              │         ├─ media  │
   │              │         └─ pptx   │
   │              └─ permissions      │
   └─ storage ────────────────────────┘
```

`claude-cli` 依赖 `agent-core`（工具名映射）、`sandbox`（环境清洗、结束进程树）和 `shared`，只由 `apps/desktop` 使用。

`packages/*` 之间禁止循环依赖；`shared` 不依赖任何内部包。由 ESLint（`import/no-cycle` + 自定义边界规则）在 CI 中强制。

## 3. 核心抽象

### 3.1 统一消息格式（packages/shared）

```ts
type ContentBlock =
  | { type: 'text'; text: string }
  | { type: 'image'; source: MediaSource; mimeType: string }
  | { type: 'file'; source: MediaSource; mimeType: string; name: string }
  | { type: 'thinking'; text: string; signature?: string }      // Anthropic 签名需原样回传
  | { type: 'tool_call'; id: string; name: string; input: unknown }
  | { type: 'tool_result'; callId: string; content: ContentBlock[]; isError?: boolean }
  | { type: 'media_output'; kind: 'image' | 'video'; assetId: string }
  | { type: 'deck'; deckId: string };

type MediaSource = { kind: 'asset'; assetId: string } | { kind: 'url'; url: string } | { kind: 'base64'; data: string };

interface CanonicalMessage {
  id: string;
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: ContentBlock[];
  meta?: { model?: string; usage?: Usage; providerRaw?: unknown };
}
```

### 3.2 Provider 适配器（packages/providers）

```ts
interface ModelProvider {
  readonly protocol: 'openai' | 'anthropic' | 'gemini';
  listModels(): Promise<ModelInfo[]>;
  stream(req: ChatRequest, signal: AbortSignal): AsyncIterable<StreamEvent>;
}

type StreamEvent =
  | { type: 'text_delta'; text: string }
  | { type: 'thinking_delta'; text: string }
  | { type: 'tool_call_start'; id: string; name: string }
  | { type: 'tool_call_delta'; id: string; argsJson: string }
  | { type: 'tool_call_end'; id: string }
  | { type: 'usage'; usage: Usage }
  | { type: 'done'; stopReason: 'end' | 'tool_use' | 'max_tokens' | 'stop' }
  | { type: 'error'; error: ProviderError };
```

- 每个协议一个适配器：`toWire(ChatRequest)` → SDK 请求，`fromWire(chunk)` → `StreamEvent`。
- 使用官方 SDK（`openai`、`@anthropic-ai/sdk`、`@google/genai`），均支持自定义 `baseURL`。
- 工具 schema 统一用 JSON Schema（由 zod 生成），适配器负责转成各家格式（Gemini 需裁剪不支持的关键字）。
- **测试**：每个适配器用录制好的 SSE fixture 做回放测试，不依赖真实网络；另有 `pnpm test:live` 用真实 key 冒烟（CI 不跑）。

### 3.3 Agent 循环（packages/agent-core）

```
用户消息 → 组装上下文(system + 项目记忆 + 历史[压缩]) → provider.stream
   ↓ 流式事件转发 UI
stopReason = tool_use ?
   ├─ 是 → 对每个 tool_call：校验入参 → permissions.check → (询问用户) → tool.execute(ctx)
   │        → tool_result 追加 → 回到 provider.stream
   └─ 否 → 结束本轮，落库
```

```ts
interface Tool<I = unknown, O = unknown> {
  name: string;
  description: string;
  inputSchema: ZodType<I>;
  kind: 'read' | 'write' | 'execute' | 'network' | 'generate';  // 权限分类
  describeAction(input: I): ActionDescriptor;                   // 给权限引擎和审批 UI 用
  execute(input: I, ctx: ToolContext): Promise<ToolOutput<O>>;
}

interface ToolContext {
  projectRoot: string | null;
  fs: GuardedFs;          // 已绑定路径约束
  exec: SandboxExecutor;  // 已绑定沙箱
  signal: AbortSignal;
  emit(e: ToolProgressEvent): void;
}
```

- 支持并发只读工具调用；写/执行类串行。
- 循环上限（默认 50 步）、单次工具超时、用户随时中断（AbortSignal 贯穿）。
- 记忆（跨会话的短笔记）存在数据库里，分全局和项目两种范围，项目记忆记在父项目名下。带给模型的方式两种引擎不同：自研引擎放在每条用户消息的环境信息里，变了才再给一次（ADR 0002 第 4 节）；CLI 引擎每轮都给完整的环境信息，所以记忆放在系统提示词里，免得在续接的会话里越积越多。存和删的工具标记 `mainAgentOnly`，子代理拿不到。
- 自动权限模式（`smart`）：规则判断器把它当作 `auto` 来判，结论相同。规则给出「询问」后，两种引擎都先走 `reviewAsk`（`packages/agent-core/src/review-ask.ts`），由宿主提供的 `AskReviewer`（`main/auto-review.ts`，每轮一个）调用判断器 `reviewAction`。判断器只看存下来的原始消息里用户的话和助手发起的调用，不看工具结果、助手的话、压缩摘要和别的会话送来的消息；任何失败都不放行。评测集和在线评测见 M7-07a。
- 钩子：用户在设置里写的命令，存在 `AppSettings.hooks`，不读项目里的任何文件。宿主每轮建一个 `createRunHooks`（`main/hooks.ts`），用和 `shell` 工具同一个执行器运行，调用的信息只走环境变量。自研引擎在 `runToolCall` 和一轮将要结束的地方调用它；Claude CLI 引擎的「调用前」接在闸门里，「调用后」「一轮结束时」用 CLI 的 `PostToolUse`、`Stop` HTTP 钩子。顺序：规则判断 → 调用前的钩子 → 自动审核 / 审批 → 执行 → 调用后的钩子。「一轮结束时」的反馈存成带 `meta.hook` 的用户角色消息，各处都不把它当成用户说的话。
- 深度研究：`/research` 发出的用户消息带 `meta.research`，这一轮的系统提示词多一节规程。宿主在联网服务（`ToolServices.web`）外面包一层来源账本，主代理和子代理、两种引擎读过的网页都记在里面（纯逻辑在 `packages/agent-core/src/research.ts`）。结束前的引用核对和「一轮结束时」的钩子共用 `beforeEnd`：回答里有这一轮没见过的链接、或者读了网页却没标来源，就退回一条带 `meta.check` 的消息让模型处理。宿主的检查（钩子、引用核对）写给模型的消息角色是 user 但不是用户说的，统一用 `isHostCheckMessage` 判断。来源在运行中走 `research` 事件，结束时写进最后一条助手消息的 `meta.sources`。
- 生成项目说明：`/init` 不是工具，也不在引擎里。渲染层拼一段固定的要求（`renderer/src/lib/project-instructions.ts`，纯函数），当作普通消息发出，AI 用现有的读写文件工具完成。写到哪个文件按 `AGENTS.md`、`CLAUDE.md`、`.huaye/instructions.md` 的顺序取第一个存在的，和主进程 `loadProjectMemory` 读取的顺序一致；两处要一起改。
- 思考块和对话的绑定：新版 Claude 的思考块只在产生它的那个对话里有效，系统提示词、工具、之前的消息有任何变化，回传时整个请求会被 400 拒绝。自研引擎每轮重拼系统提示词（项目说明、权限模式都在里面），工具也随延迟加载变化，所以 `packages/providers/src/anthropic.ts` 做两层处理：官方端点的请求带 `thinking.block_binding.prefix_mismatch_behavior: "drop_block"`（beta `thinking-binding-controls-2026-08-01`），由接口丢掉失效的块；别的端点不带（中转不一定认识这个字段），收到这个 400 后去掉全部思考块重发一次。两层都只丢思考块，正文和工具调用不动。根本的办法是让历史只追加，登记在 M7-27。
- Word / Excel / PDF：工具 `read_document`、`write_document`（`packages/tools/src/document-tools.ts`），两种引擎共用（Claude CLI 自带的读文件工具读不了这三种文件，所以单独做成宿主工具）。docx 和 xlsx 的解析、生成在 `packages/tools/src/office/`，是纯函数（字节进、文字出，或反过来），自己解析 XML 和 Markdown，只用 `jszip`；文件读写由工具经 `ToolContext.fs` 做，所以权限、沙箱、检查点照常生效。PDF 的两件事由宿主提供（`ToolServices.documents`，实现在 `main/documents.ts`）：提取文字在主进程里跑 pdf.js（第一次用到才加载；字符映射文件构建时拷到 `out/main/pdf-cmaps`），生成是把 Markdown 排成 HTML 后在一个不显示的窗口里打印——这个窗口用只在内存里的会话，关掉脚本，文档经自定义协议交给它，其他请求一律拦掉。文件面板的预览走 `files.previewDocument`，主进程解析、界面只显示。输入框里添加的 Word / Excel 附件，发给模型的是提取出的文字（`main/attachment-text.ts`）。
- 多代理编排：工具 `orchestrate` 收一份声明式的计划（阶段按顺序、阶段内并行、后面的阶段用 `{{标签}}` 引用前面的结果），不执行模型写的代码。顺序、并发、替换、状态在 `packages/agent-core/src/orchestrate.ts`（纯逻辑）；宿主复用 `task` 的子代理函数，所以权限、自动审核、钩子都一样。运行中的进度走 `orchestration` 事件，跑完的状态和结论在工具结果的 `display` 里。工具定义上的 `longRunning` 让 Claude CLI 引擎改在权限闸门里执行它（MCP 调用挂几分钟会被 CLI 中断），这时子代理由自研循环跑。
- 语音输入：录音只在界面里做（`MediaRecorder` 录完，解码成 16 kHz 单声道 WAV），整段交给主进程的 `SpeechService`，再由 `packages/media` 的 `createTranscriber` 按协议发给设置里选定的服务商（OpenAI 协议走 `/audio/transcriptions`，Gemini 协议把音频随一句指令发给模型），录音不落盘。主窗口的权限由 `main/app-permissions.ts` 判断：只有应用自己的页面、只要声音时才放行麦克风，回复里的小页面拿不到；其余权限保持 Electron 的默认行为。
- 会话内循环：`LoopService`（`main/loops.ts`）只把状态放在内存里，每个会话最多一个，应用退出就没有了。到点时走和用户发送相同的入口替用户发一条消息（消息带 `meta.loop`），会话正忙就等它空闲；从对话服务广播的 `run_end` 得知一轮结束。模型通过每轮动态信息里的 `loop` 知道自己在循环里，用 `schedule_wakeup` 决定下次时间或结束循环。
- 章节：`mark_chapter` 只在结果里带一个 `chapter` 展示块，不另存。分隔线和目录都由界面从当前分支的消息里算出来，所以切换分支、编辑重发之后自然跟着变。
- 回复内可视化：`show_chart` 只传结构化数据，由 `packages/ui` 的 `Chart` 用 SVG 画，不带脚本；`show_widget` 传 SVG 或 HTML，在只有 `allow-scripts` 的沙箱 `iframe` 里显示，文档开头固定注入内容安全策略（不能联网），与应用之间只有「报告高度」和「把一句话放进输入框」两种消息。
- 等用户操作的工具（如提问 `ask_user`）标记 `awaitsUser`、`timeoutMs: 0`（不限时）：自研循环直接等；CLI 引擎改在权限闸门里执行并存下结果，随后的 MCP 调用直接取走，因为挂着不动的 MCP 调用几分钟后会被 CLI 中断。子代理拿不到这类工具。
- 上下文压缩：接近窗口 80% 时，把早期轮次摘要为一条 system 消息，保留最近 N 轮原文。
- 工具对外名称与描述按模型 profile 区分（`anthropic-style` / `codex-style`），工具护栏规格、上下文组装与缓存策略、按需加载、评测集见 [ADR 0002](adr/0002-self-built-harness.md)。

#### 3.3.1 Claude CLI 引擎（packages/claude-cli + apps/desktop/src/main/cli-*.ts）

每轮开始时由 `routeEngine`（`packages/shared/src/engine.ts`）选择引擎：Anthropic 协议、模型开关为开（ID 含 `claude` 默认开）、不是 Docker 沙箱、本轮消息没有 CLI 传不了的附件（图片和 PDF 以外的格式）、CLI 可用，全部满足才走 CLI，否则走上面的自研循环。实际引擎和退回原因记在助手消息的 `meta.engine` / `meta.engineFallback`。

```
runClaudeCli(历史, 端点, gate 回调) → 启动 claude -p → stream-json → CliEventMapper → AgentEvent（顺序与自研循环一致）
                                          └─ 每次调用工具前 → 本机 HTTP 闸门 → gate 回调 → 放行 / 拒绝
```

- 一轮一个进程，输入输出都是 stream-json。标准输入保持打开到本轮 `result`（还有后台子代理时继续等），用来送附件和插话。
- 立即插话：与自研循环共用 `StepInterrupter`。向 CLI 发 `interrupt` 控制消息，等它收尾后在同一进程、同一 session 里送入排队的消息；已完成的工具结果保留，未完成的标为已中断。CLI 5 秒内没有响应、或标准输入已经关闭，就结束进程树，带着整理好的历史和新消息重开，仍算同一次运行。
- 附件：图片和 PDF 以内容块发送。`--resume` 时由 CLI 的 session 保留；重建 session 时按编号附在历史文本之后，最多 20 个、合计 16 MB，超出的在文本里注明未附上。
- 思考强度：低 / 中 / 高 同时传 `--effort` 和 `MAX_THINKING_TOKENS`（不同模型各认一个）；关为 `MAX_THINKING_TOKENS=0`，并丢弃仍然返回的思考内容。
- `gate` 由宿主注入，负责权限检查、审批、检查点；没有明确放行就不执行。
- CLI 的 session 只是缓存。`planTurn` 判断能否 `--resume`，对不上就把 HuaYe 的历史整理成文本带入新 session。
- 引擎不限制模型，哪些模型走 CLI 由上面的分流规则决定（[ADR 0003](adr/0003-claude-models-via-cli.md)）。
- 桌面端的闸门（`cli-engine.ts`）：`describeCliCall` 把 CLI 的工具调用转成 `ActionDescriptor` → 解析真实路径（含符号链接、`~`、`/c/…`）→ 权限引擎 → 审批 → 审计 → 文件快照 → 放行。认不出的工具按「执行」处理。
- HuaYe 自有工具和用户的 MCP 工具由本机 MCP 服务提供（`cli-host-tools.ts`，仅监听 127.0.0.1，带一次性令牌）。它只执行闸门刚放行的调用，参数以放行时的为准，不用请求里的。工具的展示内容（`display`）留在宿主侧，按调用 ID 装回 `tool_result`，不经过 CLI。
- CLI 的 session 状态存 kv `cliSession:<会话ID>`，切换分支、`/clear`、`/compact` 时清空。CLI 自己的配置和会话文件在 `<数据目录>/claude-cli`，与用户的 `~/.claude` 隔离。
- 插件（`apps/desktop/src/main/plugin-service.ts`，M7-15）：一个文件夹里的技能、斜杠命令、MCP 服务配置，格式取 Claude Code 插件里相同的那部分（`.claude-plugin/plugin.json`、`skills/`、`commands/`、`.mcp.json`）。装到 `<数据目录>/plugins/<名字>`，启用状态存 kv `plugins.state`。不另起一套运行机制，只是给现有的三处多一个来源：技能并进 `SkillsService`（名字 `<插件>:<技能>`），MCP 服务并进 `McpService`（不进数据库，编号 `plugin:<插件>:<服务>`，插件变化后 `sync()` 对齐连接），命令在渲染进程发送前由 `plugins.expand` 展开成普通文字。所以两种引擎都不用改。安全上靠三条：只能安装经系统对话框选过并预览过的文件夹；安装时内容必须和预览时一致；预览里列出 MCP 服务要运行的命令原文。

### 3.4 权限引擎（packages/permissions）

```ts
type PermissionMode = 'plan' | 'ask' | 'auto' | 'full';

interface ActionDescriptor {
  tool: string;
  kind: Tool['kind'];
  paths?: string[];       // 涉及的绝对路径
  command?: string;       // shell 命令原文
  hosts?: string[];       // 网络目标
}

type Decision = { verdict: 'allow' | 'deny' | 'ask'; reason: string; ruleId?: string };
```

判定顺序：**硬性黑名单 → 用户 deny 规则 → 用户 allow 规则 → 模式默认表（PRD F3.4）**。

- 规则语法：`Shell(git status*)`、`Write(src/**)`、`Network(api.github.com)`，作用域：全局 / 项目 / 本会话。
- 审批弹窗选项：允许一次 / 本会话允许 / 总是允许（写入项目规则）/ 拒绝（可附理由反馈给模型）。
- shell 命令解析：拆分 `&&`、`|`、`;` 子命令逐个判定；无法解析时降级为 `ask`。
- 所有判定与结果写入审计表 `audit_log`，设置中可查看。
- 电脑操作（`apps/desktop/src/main/computer`，ADR 0005）不走上面这套规则，单独一套：设置里的总开关（默认关，关着时这组工具不提供给模型）加按程序的授权。授权只能由用户在对话里的授权卡上点出来（`ComputerAccess`，没有按规则自动同意的入口），按会话存在主进程内存里，换会话、重启都要重新授权，可以撤回；关掉总开关、删除会话时作废。程序的身份是可执行文件的完整路径。本应用自己、密码管理器、系统的登录和安全界面不能授权；授权之前不向模型透露电脑上开着什么（没在运行和不能授权说成同一句话）。定时任务发起的会话和循环里不提供这组工具，子代理不能申请。
  - 授权分两级：`view`（截图）和 `control`（截图加操作）。终端、带终端的编辑器、浏览器、资源管理器和系统管理工具只能到 `view`（`apps.ts` 的 `isViewOnly`，命令行窗口按窗口类识别）。`computer_action` 对权限规则是 `meta`（批准已经在授权卡上给过，逐次询问会把目标窗口从前台换下来），计划模式由工具自己拒绝。
  - 操作在辅助进程的一个请求里完成：核对窗口和所属程序 → 切前台 → 确认前台和落点 → `SendInput`；输入文字每一小段之前重新确认，之后等目标处理完再发下一段（`Drain`），所以叫停后最多再冒出一两段。`SendInput` 每次发的都是成对的按下和松开，所以叫停时可以直接结束辅助进程，不会留下按着的键。
  - `ComputerControl` 管「正在操作」这件事：同一时间一个会话，从第一次操作到 `run_end`，期间显示提示条（`bar-window.ts`，单独的窗口和 preload，只能收状态和叫停，不能调用应用的 IPC）并注册全局快捷键。
  - 真实输入的集成测试是 `input.test.ts`：只发给测试自己编译的小窗口，会抢前台，默认跳过，设 `HUAYE_INPUT_TESTS=1` 并且有人在场时才跑。
  - 实现不加依赖：Windows 上常驻一个系统自带的 `powershell.exe`（写绝对路径），启动参数里只有一句固定的引导命令，脚本经标准输入送入、不落盘；脚本里用 `Add-Type` 编译一小段 C# 调 `user32` / `dwmapi`（列窗口、`PrintWindow` 截一个窗口）。一行一个 JSON 请求和回应，回应按外部输入用 zod 校验；空闲五分钟退出，应用退出时结束。截图时在同一个请求里核对窗口句柄仍然属于那个程序。

### 3.5 沙箱（packages/sandbox）

```ts
interface SandboxExecutor {
  readonly level: 'host-restricted' | 'docker';
  run(cmd: string, opts: { cwd: string; env?: Record<string, string>; timeoutMs: number; network: boolean }, signal: AbortSignal): AsyncIterable<ExecEvent>;
}
```

| 级别 | 实现 | 隔离强度 | 依赖 |
| --- | --- | --- | --- |
| host-restricted（默认） | 子进程；cwd 锁定工作区；清洗环境变量（去掉 *KEY*/*TOKEN*）；超时与输出上限；路径参数越界检测 | 弱（防误操作，不防恶意） | 无 |
| docker | 工作区以 bind mount 挂载到容器 `/workspace`；`--network none` 可选；CPU/内存限额；容器按项目复用 | 强 | Docker Desktop |

- 本机当前未安装 Docker，所以 host-restricted 必须完整可用；Docker 级别在检测到 Docker 时才可选。
- 文件工具（GuardedFs）独立于 shell 沙箱：所有路径 `realpath` 后校验是否在允许根目录内，防止 `..` 与符号链接逃逸。
- 远程（`packages/sandbox/src/remote`，ADR 0004）：项目在 SSH 主机或 WSL 里时，`GuardedFs` 和 `SandboxExecutor` 各有一个远程实现。文件操作走一条常驻的远程 `sh`（一行请求、一段 base64 回应，越界检查在远程和操作同一个请求里做）；每条命令单独启动一次 `ssh` / `wsl.exe`。启动参数里只有主机名（或发行版名）和端口，脚本、路径、内容都走标准输入。凭据和主机指纹全部留给系统的 `ssh`。项目记录的 `path` 存位置串（`ssh://主机[:端口]/绝对路径`、`wsl://发行版/绝对路径`），不加新列；主进程的 `remote-projects.ts` 按目标复用会话、缓存探测到的远程信息。远程项目只走自研引擎（`routeEngine` 的退回原因 `remote`），文件接口、执行器、权限判断、系统提示词、项目说明、检查点都换成远程的；凡是要本机目录的接口都经 `localProjectRoot()` 取，远程项目在那里报「暂不支持」，不会把远程路径当本机路径访问。文件面板（`remote-files.ts`）和 Git（`git.ts` 接受「怎么跑 git」的函数）经同一套远程文件接口和执行器；终端在本机伪终端里启动交互式的 `ssh -tt` / `wsl.exe -d`，连上后送一行 `cd`。远程没有文件监听：应用自己改了文件（AI 写文件、跑完命令、面板的写操作、撤销）时由 `RemoteChangeBatcher` 合并后发 `files:changed`，`paths` 为空数组表示不知道哪些变了。

### 3.6 媒体生成（packages/media）

- `ImageGenerator` / `VideoGenerator` 接口；视频为异步任务（提交 → 轮询 → 下载），进度以事件推给 UI。
- 产物统一存入数据目录 `assets/<sha256>.<ext>`，数据库记录元数据；消息中只存 `assetId`。
- 渲染进程通过自定义协议 `huaye-asset://<assetId>` 加载，不暴露文件路径。
- 项目内图片（文件面板预览、Markdown / HTML 预览里的相对路径图片）走只读协议 `huaye-file://local/<projectId>/<相对路径>`：路径经 `resolveInProject` 校验，只放行图片扩展名，响应带禁止脚本的 CSP。PDF 字节走 `files.readPdf` IPC（M6-21）。

### 3.7 PPT（packages/pptx）

```
LLM ──(tool: create_deck / update_slide, 参数为 Deck JSON)──▶ Deck DSL（zod 校验）
                                                         │
                               布局引擎（版式 → 元素绝对坐标，单位 EMU/inch）
                                   ├──▶ HTML/React 渲染 → 应用内预览
                                   └──▶ pptxgenjs → .pptx 导出
```

- Deck DSL：`Deck { theme, slides: Slide[] }`，`Slide { layout: 'title'|'section'|'bullets'|'two-column'|'image-text'|'chart'|'table'|'quote'..., ... }`。
  模型只填内容与版式名，不写坐标，降低出错率。
- 图片元素可引用 `media` 生成的 asset。图表用 pptxgenjs 原生 chart（可在 PowerPoint 中继续编辑）。
- 保真预览：主路径为 HTML 渲染（同一布局结果）；若检测到 LibreOffice，可额外提供"按 PowerPoint 实际渲染"预览（转 PDF）。

### 3.8 存储（packages/storage）

SQLite（better-sqlite3 + drizzle-orm），主要表：

| 表 | 说明 |
| --- | --- |
| `providers` | 服务商配置（协议、baseURL、密钥引用） |
| `models` | 模型及能力声明 |
| `projects` | 项目路径、权限模式、沙箱级别、默认模型 |
| `conversations` | 会话（可关联项目） |
| `messages` | 消息（content 为 JSON，增量写入） |
| `assets` | 媒体与附件元数据 |
| `decks` | PPT Deck JSON 与版本 |
| `permission_rules` | allow/deny 规则 |
| `audit_log` | 权限判定与工具执行记录 |
| `checkpoints` | 文件快照索引（内容存数据目录） |

密钥不入库，仅存 safeStorage 加密后的密文文件引用。

### 3.9 IPC

- `packages/shared/src/ipc` 定义契约：`{ channel, input: zod, output: zod }`；main 端注册 handler，preload 生成类型安全的 `window.huaye.*` 客户端。
- 流式数据（Agent 事件）走 `MessagePort`/事件通道，按 `runId` 订阅。
- Renderer 启用 `contextIsolation`、`sandbox: true`、`nodeIntegration: false`、严格 CSP。

## 4. 前端

- React 18 + TypeScript + Tailwind CSS + shadcn/ui（Radix）+ Zustand（UI 状态）+ TanStack Query（IPC 数据）。
- 富文本：`react-markdown` + `remark-gfm` + `remark-math`/`rehype-katex` + Shiki 高亮 + Mermaid；流式下对未闭合语法做补全后再解析。
- 编辑器：Monaco（文件编辑与 Diff）；终端：xterm.js。
- 消息列表虚拟化（`@tanstack/react-virtual`）。

## 5. 质量与工程

| 项 | 工具 |
| --- | --- |
| 包管理 | pnpm workspace（corepack 启用） |
| 构建 | electron-vite（app），tsup（packages） |
| 类型 | TypeScript strict，`tsc -b` 项目引用 |
| 规范 | ESLint（flat config）+ Prettier |
| 单测 | Vitest |
| E2E | Playwright（`_electron`） |
| 提交 | Conventional Commits + commitlint + husky + lint-staged |
| CI | GitHub Actions（接入远端后启用）：typecheck / lint / test / build |
| 打包 | electron-builder |

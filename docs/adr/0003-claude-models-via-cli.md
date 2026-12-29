# ADR 0003：Claude 模型默认走 Claude CLI，其他模型默认用自研 harness

- 状态：已接受（2026-12-30 由人确认）
- 日期：2026-12-30
- 关系：取代 [ADR 0002](0002-self-built-harness.md) 第 1 节中「不嵌入其他 Agent 运行时」对 Claude 模型的约束；0002 其余部分继续有效

## 背景

ADR 0002 决定 harness 全部自研，并否决了「Claude 用官方引擎、其他模型用自研」的混合方案（备选 C），理由是两套 harness 要重复维护。

2026-12-30 产品负责人决定改为按模型分流：**只让 Claude 模型走 Claude CLI，其他模型仍走自研**。用户接入的第三方 URL 背后两类模型都有，而官方对两类的态度不同：

- 通过网关使用 Claude 模型：支持（不为第三方网关本身背书）。
- 通过网关把 CLI 接到非 Claude 模型：明确不支持。

所以默认按模型分流，正好落在官方支持的范围内。

同日补充决定：M6-26 实测 DeepSeek 经 CLI 也能正常工作，因此给 Anthropic 协议的模型加一个开关。**Claude 默认走 CLI，其他模型默认走自研、可手动开启，界面注明官方不支持。**

约束：

- 架构原则 3「一切副作用经过权限引擎」不能因此失效。
- 同一会话可以中途换模型，还有分支、编辑重发、清空上下文，会话历史不能被某个引擎独占。
- 官方不允许第三方应用提供 Claude.ai 登录，也不允许替用户使用订阅额度。

## 决策

### 1. 分流规则

同时满足以下条件时走 CLI，否则走自研：

1. 服务商协议是 `anthropic`；
2. 该模型的「Claude CLI」开关为开。没改过时按默认值：模型 ID 含 `claude`（不区分大小写）为开，其他为关；
3. 项目沙箱不是 `docker`（CLI 在宿主机上执行，满足不了这个隔离承诺）；
4. 检测到可用的 CLI，且版本不低于 2.1.295（第 3 节的 hook 失败即拦截需要它）。

经 OpenAI 协议接入的 Claude 仍走自研，因为 CLI 只会说 Anthropic 协议。标题生成、手动压缩等辅助请求仍直接调用 provider。

第 4 条不满足时回退到自研，并在界面上说明原因，不让已有的 Claude 用户突然无法使用。

### 2. 直接启动用户安装的 CLI

- HuaYe 只检测 `claude` 的路径和版本，不随包分发，也不修改它。不使用 Claude Desktop 自带的那份 CLI：它不在 PATH 中，路径随版本变化，由桌面版自行更新。
- 每轮对话启动一个 `claude -p` 进程，用 `stream-json` 输出，转成现有的 `AgentEvent`。
- 端点和密钥取自 HuaYe 的服务商配置，请求头与现有 Anthropic 适配器一致：官方地址用 `ANTHROPIC_API_KEY`；第三方地址用 `ANTHROPIC_BASE_URL` + `ANTHROPIC_AUTH_TOKEN`（发 Bearer），并在 `ANTHROPIC_CUSTOM_HEADERS` 里补 `x-api-key` 和用户自定义头。先清掉继承来的 `ANTHROPIC_*`、`CLAUDE_*`、`CLAUDECODE`，再写入自己的值：HuaYe 若由 Claude Desktop 等宿主启动，会继承其身份和运行参数，其中 `CLAUDE_CODE_SIMPLE=1` 还会让 hook 失效。
- `CLAUDE_CONFIG_DIR` 指向 HuaYe 数据目录，不读写用户自己的 `~/.claude`，也不碰其登录凭据。
- `--setting-sources user`：不加载项目里的 `.claude/settings.json`。`-p` 模式没有信任确认，陌生仓库里的 hook 会直接执行。项目记忆由 HuaYe 读取后用 `--append-system-prompt` 传入。

### 3. 权限：PreToolUse hook 是唯一闸门

通过 `--settings` 注入一个 `http` 类型的 `PreToolUse` hook，匹配所有工具，指向主进程在 `127.0.0.1` 随机端口上的服务，每次运行使用一次性令牌。收到调用后：

1. 工具名和参数用 `HarnessProfile` 换回内部 ID，生成 `ActionDescriptor`；
2. 走现有的 `permissions.check`（模式、规则、黑名单）和审计；
3. 需要询问时弹出现有审批卡片，等用户选择后再应答；
4. 放行写文件类工具之前，先做检查点快照。

失败时一律拦截：

- hook 设 `onFailure: "block"`（默认是放行，必须显式设置）；闸门每次都要明确应答，空响应会让只读工具直接执行；
- 认不出的工具按「执行」类处理，需要审批，只读模式下直接拒绝；
- `--permission-mode default` 加 `--permission-prompts none`：hook 之外仍需确认的操作由 CLI 自己拒绝；
- 禁止使用 `bypassPermissions`；禁止使用 `--bare`（该模式下 hook 不运行）。

### 4. 会话：HuaYe 数据库是唯一事实来源

CLI 的 session 只当缓存。每轮结束记录 `{ sessionId, lastMessageId, providerId, model, contextStart }`：

- 记录与当前历史对得上：`--resume` 续接；
- 对不上（换过模型、切换分支、编辑重发、清空或压缩上下文、session 文件丢失）：新开 session，把 HuaYe 的历史整理成文本带入。

落库的消息仍是 `CanonicalMessage`，工具名用内部 ID，所以中途换回其他模型时历史可以直接使用。

### 5. HuaYe 自有工具

图片、视频、PPT 和用户配置的 MCP 工具，由同一个本地服务以 MCP 形式提供（`--mcp-config` + `--strict-mcp-config`），执行仍走 `ToolContext`。

### 6. 包边界与命名

新增 `packages/claude-cli`：进程管理、`stream-json` 解析、事件转换、hook 协议。不依赖 electron，权限和审批通过回调注入。

界面上只用文字说明「通过 Claude Code 运行」，不把它用作产品或功能名，也不使用其标志。

## 备选方案

| 方案 | 不选的原因 |
| --- | --- |
| A. 维持 ADR 0002，全部自研 | 产品负责人已决定 Claude 改走 CLI |
| B. 所有模型默认都走 CLI | 官方不支持非 Claude 模型，升级后可能失效；只作为用户主动开启的选项 |
| C. 用 Agent SDK 驱动 CLI | 审批、hook、中断都能在进程内回调，实现更简单；但要新增依赖，默认带各平台的原生二进制，或承担 SDK 与用户所装 CLI 版本不匹配的风险。第 3 节的 hook 方案已在 M6-26 验证通过，不需要改用 |
| D. 用 `--permission-prompt-tool` 做审批 | 只收到 CLI 认为需要询问的调用，黑名单、审计、检查点会漏 |
| E. 关掉 CLI 内置工具，全部换成 HuaYe 的 MCP 工具 | 沙箱最完整，但失去了用官方工具的意义，效果接近自研 |

## 后果

**好处**

- Claude 模型用上官方 harness；其他模型不受影响。
- 权限模式、规则、黑名单、审计、文件撤销在两个引擎下一致。

**代价**

- 两套引擎长期并存，新功能要考虑两边。这是 ADR 0002 当初否决混合方案的理由，现在明确接受。
- 命令由 CLI 直接执行，`host-restricted` 执行器的路径限制和环境变量清洗不再生效，只剩执行前的权限检查。**API key 会进入 CLI 的环境，默认情况下它启动的命令读得到**；设 `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB=1` 后读不到（M6-26 在 Windows 上实测，Bash 与 PowerShell 均有效）。
- 依赖用户安装和升级 CLI，行为会随版本变化。
- 会话重建时历史以文本带入，工具调用细节有损，缓存也会重新开始。
- 默认值只看模型名，第三方网关用 `claude` 名字转发其他模型时无法识别，用户可手动关闭。
- 用户为非 Claude 模型开启后，CLI 升级可能导致它失效；关掉开关即可回到自研。

**后续任务**

| ROADMAP | 内容 |
| --- | --- |
| M6-26 | 引擎包：进程、事件转换、hook 闸门、会话续接；真实 CLI 验证。不接入界面 |
| M6-27 | 桌面端接入：分流、审批、检查点、自有工具、CLI 检测与回退提示 |
| M6-28 | 功能对齐与评测：排队、立即插话、压缩、思考强度、用量；与自研 A/B 对照 |

M6-27 完成并验收前，Claude 模型继续走自研。

## 依据

查阅于 2026-12-30：[CLI 参数](https://code.claude.com/docs/en/cli-reference.md)、[Hooks](https://code.claude.com/docs/en/hooks.md)、[无界面模式](https://code.claude.com/docs/en/headless.md)、[网关](https://code.claude.com/docs/en/llm-gateway.md)、[环境变量](https://code.claude.com/docs/en/env-vars.md)、[法律与合规](https://code.claude.com/docs/en/legal-and-compliance.md)

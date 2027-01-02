# 路线图与任务看板

> **本文件是任务状态的唯一来源。** 开始/完成任务时必须更新"状态"列（流程见 [DEVELOPMENT.md](DEVELOPMENT.md)）。
> 状态：`TODO` 待做 · `DOING` 进行中 · `REVIEW` 待验收 · `DONE` 完成 · `BLOCKED` 阻塞
> 规模：`S` ≈ 一次短会话 · `M` ≈ 一次完整会话 · `L` 开工前必须再拆分

## 里程碑总览

| 里程碑 | 目标 | 可演示结果 | 状态 |
| --- | --- | --- | --- |
| M0 工程基建 | monorepo、Electron 壳、质量门禁、设计系统 | 带三栏布局与亮暗主题的空壳应用能启动，`pnpm verify` 全绿 | DONE |
| M1 模型 + 对话 | 三协议接入、富文本对话 | 配置 key 后与任一模型流式聊天，Markdown/公式/代码正常 | DONE |
| M2 Agent 核心 | 工具循环、文件工具、权限 | 在项目里让 Agent 读改文件，按模式弹出审批 | DONE |
| M3 编程工作台 | 项目/文件/沙箱/终端/Git/回滚 | 完整的"AI 改代码 → 看 Diff → 运行 → 回滚"闭环 | DONE |
| M4 多媒体 | 图片、视频生成与展示 | 对话中生成图片和视频并内联播放 | DONE |
| M5 PPT | Deck 生成、预览、导出 | 一句话生成 PPT，应用内预览，导出 .pptx 可在 PowerPoint 打开 | DONE |
| M6 扩展与发布 | MCP、搜索、i18n、打包更新 | 可安装的 v1.0 安装包 | DONE |
| M7 对标 Claude Desktop（二） | 提问卡、记忆、回复内可视化等 18 项 | 用惯 Claude Desktop 的人找得到对应的功能 | DOING |

## M0 工程基建

| ID | 任务 | 需求 | 依赖 | 规模 | 状态 |
| --- | --- | --- | --- | --- | --- |
| M0-01 | pnpm monorepo 骨架：workspace、TS 项目引用、tsconfig 基线、空包 | — | — | S | DONE |
| M0-02 | ESLint + Prettier + 包边界规则；husky + lint-staged + commitlint | — | M0-01 | S | DONE |
| M0-03 | Vitest 配置与覆盖率；`pnpm verify` 聚合脚本（typecheck+lint+test） | — | M0-01 | S | DONE |
| M0-04 | apps/desktop：electron-vite + React + Tailwind + shadcn/ui，安全基线（contextIsolation/sandbox/CSP） | F6.1 | M0-01 | M | DONE |
| M0-05 | typed IPC 框架（契约 + zod 校验 + preload 客户端 + 事件流通道） | — | M0-04 | M | DONE |
| M0-06 | storage：better-sqlite3 + drizzle、迁移机制、Windows 原生模块编译验证 | — | M0-01 | M | DONE |
| M0-07 | 日志（主进程文件日志）、数据目录约定、开发用种子数据 | F6.4 | M0-04 | S | DONE |
| M0-08 | Playwright Electron 冒烟 E2E；GitHub Actions CI 配置 | — | M0-03, M0-04 | S | DONE |
| M0-09 | 设计系统：CSS token（亮/暗/跟随系统）、字体打包、packages/ui 基础组件封装、组件预览页 | F6.7 | M0-04 | M | DONE |
| M0-10 | 窗口外观：无边框自定义标题栏、Mica/vibrancy、三栏布局骨架、窗口与面板状态记忆 | F6.7 | M0-09 | M | DONE |

## M1 模型接入 + 基础对话

| ID | 任务 | 需求 | 依赖 | 规模 | 状态 |
| --- | --- | --- | --- | --- | --- |
| M1-01 | shared：CanonicalMessage / StreamEvent / ModelInfo 类型与 zod schema | F1 | M0-01 | S | DONE |
| M1-02 | providers：OpenAI 适配器（流式、工具调用、视觉）+ fixture 回放测试 | F1.1 F1.5 | M1-01 | M | DONE |
| M1-03 | providers：Anthropic 适配器（thinking 签名回传、cache_control） | F1.2 F1.5 | M1-01 | M | DONE |
| M1-04 | providers：Gemini 适配器（schema 裁剪、内联图片） | F1.3 F1.5 | M1-01 | M | DONE |
| M1-05 | 重试/退避/错误归一化；模型能力注册表；`test:live` 冒烟脚本 | F1.5 F1.6 | M1-02 | S | DONE |
| M1-06 | 服务商与模型设置 UI；safeStorage 密钥存储；连接测试与模型列表拉取 | F1.4 F1.7 F1.9 | M0-05, M0-06 | M | DONE |
| M1-07 | 会话与消息仓储；会话侧边栏（新建/重命名/删除/搜索/置顶） | F2.1 | M0-06 | M | DONE |
| M1-08 | 对话主视图：输入框、流式渲染、停止、重试、虚拟列表 | F2.4 | M1-07, M1-05 | M | DONE |
| M1-09 | Markdown 渲染器：GFM、Shiki、KaTeX、Mermaid、复制代码、流式补全 | F2.2 F2.3 F2.4 | M0-04 | M | DONE |
| M1-10 | 附件：图片/文件粘贴拖拽、asset 存储、`huaye-asset://` 协议、多模态发送 | F2.5 | M1-08 | M | DONE |
| M1-11 | 思考过程折叠、自动标题、系统提示词预设、用量统计 | F2.7 F2.8 F1.8 | M1-08 | M | DONE |
| M1-12 | 编辑重发与回复分支切换 | F2.6 | M1-08 | M | DONE |
| M1-13 | 首次启动向导：Key 前缀识别协议、后台测连接与拉模型、示例提示卡片 | F6.5 | M1-06 | M | DONE |
| M1-14 | 命令面板（Ctrl+K）、全局快捷键、快捷键速查；输入框 `/` 命令与 `↑` 编辑 | F6.6 | M1-08 | M | DONE |

## M2 Agent 核心 + 权限

| ID | 任务 | 需求 | 依赖 | 规模 | 状态 |
| --- | --- | --- | --- | --- | --- |
| M2-01 | agent-core：Tool 接口、注册表、AgentEvent、循环（步数上限、取消、并发只读） | F3.3 | M1-05 | M | DONE |
| M2-02 | GuardedFs：realpath 越界检测、符号链接防逃逸 | F3.5 | M0-01 | S | DONE |
| M2-03 | fs 工具：read / write / edit（精确替换）/ glob / grep / list；按 ADR 0002 §3 护栏：`FileReadState` 先读后改、读后外部修改检测、可操作的错误信息 | F3.3 ADR0002 | M2-01, M2-02 | M | DONE |
| M2-04 | permissions：四模式默认表、规则语法与匹配、硬性黑名单、shell 命令拆分判定 | F3.4 | M0-01 | M | DONE |
| M2-05 | 审批队列 + UI 审批卡片（一次/本会话/总是/拒绝+理由）；规则持久化 | F3.4 | M2-04, M1-08 | M | DONE |
| M2-06 | 审计日志落库与查看页 | F3.4 | M2-04 | S | DONE |
| M2-07 | 工具调用在对话中的展示（参数、结果折叠、文件 Diff 卡片） | F3.6 | M2-03, M1-09 | M | DONE |
| M2-08 | 上下文管理：token 估算、自动压缩、AGENTS.md 项目记忆注入；按 ADR 0002 §4 组装：静态前缀（无日期/模式）+ 提醒注入通道 + 缓存断点 | F3.11 ADR0002 | M2-01, M1-03 | M | DONE |
| M2-09 | 计划模式（只读 → 输出计划 → 用户批准 → 切换执行模式） | F3.10 | M2-05 | S | DONE |
| M2-10 | HarnessProfile：`anthropic-style` / `codex-style`、工具对外名称映射与描述覆盖、按模型匹配 | ADR0002 | M2-01 | M | DONE |
| M2-11 | TodoWrite 工具 + 消息下方任务列表 UI（单一 in_progress） | ADR0002 | M2-07 | M | DONE |
| M2-12 | 评测集（10～20 个 fixture 任务 + 自动判定）+ 与 Claude Code 的 A/B 跑分脚本（真实 API，CI 不跑） | ADR0002 | M2-03, M2-08, M2-10 | M | DONE |

## M3 编程工作台

| ID | 任务 | 需求 | 依赖 | 规模 | 状态 |
| --- | --- | --- | --- | --- | --- |
| M3-01 | 项目管理：添加/移除项目、项目设置（模式/沙箱/模型）、项目内会话 | F3.1 | M1-07 | M | DONE |
| M3-02 | 文件树（监听变更）+ Monaco 预览编辑 + 新建/重命名/删除（走回收站） | F3.2 | M3-01 | M | DONE |
| M3-03 | sandbox：host-restricted 执行器（cwd 锁定、环境清洗、超时、输出截断） | F3.5 | M0-01 | M | DONE |
| M3-04 | sandbox：Docker 执行器（检测、镜像、挂载、网络开关、资源限额） | F3.5 | M3-03 | M | DONE |
| M3-05 | shell 工具接入沙箱与权限；流式输出展示；后台进程管理（后台运行 + 结束时向循环注入通知，ADR 0002 §3） | F3.3 ADR0002 | M3-03, M2-04 | M | DONE |
| M3-06 | 检查点：每轮写操作前快照、按轮回滚、Diff 对比 | F3.7 F3.6 | M2-03 | M | DONE |
| M3-07 | 集成终端（node-pty + xterm.js） | F3.8 | M3-01 | M | DONE |
| M3-08 | Git 面板：状态、Diff、暂存、提交、分支切换 | F3.9 | M3-02 | M | DONE |
| M3-09 | web_fetch 工具（HTML→Markdown，受网络权限控制） | F3.15 | M2-04 | S | DONE |
| M3-10 | codex-style 的 `apply_patch` 工具（参考 Codex CLI 实现，保留 Apache-2.0 声明），经 GuardedFs 写入 | ADR0002 | M2-10, M2-03 | M | DONE |

## M4 图片与视频

| ID | 任务 | 需求 | 依赖 | 规模 | 状态 |
| --- | --- | --- | --- | --- | --- |
| M4-01 | media：ImageGenerator 接口 + OpenAI / Gemini 实现 | F4.1 | M1-05 | M | DONE |
| M4-02 | media：VideoGenerator 异步任务（提交/轮询/下载/取消）+ Veo / Sora 实现 | F4.2 | M4-01 | M | DONE |
| M4-03 | generate_image / generate_video 工具；进度事件 | F4.1 F4.2 | M4-01, M2-01 | S | DONE |
| M4-04 | 对话内图片灯箱、视频播放器、下载另存 | F4.3 | M1-10 | S | DONE |
| M4-05 | 媒体库页面 | F4.4 | M4-04 | S | DONE |
| M4-06 | Artifacts：HTML/SVG 在 sandbox iframe 中预览 | F2.9 | M1-09 | M | DONE |

## M5 PPT 生成与预览

| ID | 任务 | 需求 | 依赖 | 规模 | 状态 |
| --- | --- | --- | --- | --- | --- |
| M5-01 | Deck DSL（zod）与 8 种基础版式定义；主题模型 | F5.1 F5.4 | M0-01 | M | DONE |
| M5-02 | 布局引擎：版式 → 元素坐标；文本溢出处理（缩字号/分页提示） | F5.1 | M5-01 | M | DONE |
| M5-03 | HTML 渲染器 + 预览界面（缩略图栏、大图、演示模式） | F5.2 | M5-02 | M | DONE |
| M5-04 | pptxgenjs 导出（文本、图片、原生图表、表格、备注） | F5.3 | M5-02 | M | DONE |
| M5-05 | create_deck / update_slide 工具 + 生成提示词；与媒体生成联动配图 | F5.1 F5.5 | M5-01, M2-01 | M | DONE |
| M5-06 | 内置 3 套主题；导出前校验；可选 LibreOffice 保真预览/导出 PDF | F5.4 F5.6 | M5-04 | M | DONE |

## M6 扩展与发布

| ID | 任务 | 需求 | 依赖 | 规模 | 状态 |
| --- | --- | --- | --- | --- | --- |
| M6-01 | MCP 客户端（stdio / HTTP），工具纳入权限体系 | F3.12 | M2-04 | M | DONE |
| M6-02 | 网页搜索工具（可配置搜索服务） | F3.15 | M3-09 | S | DONE |
| M6-03 | i18n（中/英） | F6.2 | M1-08 | M | DONE |
| M6-04 | electron-builder 打包（NSIS/dmg）+ 自动更新 | F6.3 | M0-04 | M | DONE |
| M6-05 | 自定义指令 / Skills | F3.14 | M2-01 | M | DONE |
| M6-06 | 子 Agent | F3.13 | M2-01 | M | DONE |
| M6-07 | 会话导出 | F2.10 | M1-07 | S | DONE |
| M6-08 | 工具与指南按需加载：deferred 工具 + `tool_search`；PPT/媒体指南移出常驻 system（与 M6-05 一起设计） | ADR0002 | M2-10, M6-05 | M | DONE |
| M6-09 | 模型能力手动覆盖（识图/思考）+ 思考强度分档（关/低/中/高） | F1.4 F1.6 F2.7 | M1-05, M1-06, M1-11 | M | DONE |
| M6-10 | 安装包文件名去空格，修复 GitHub Releases 自动更新（latest.yml 与上传文件名不一致） | F6.3 | M6-04 | S | DONE |
| M6-11 | 长文本粘贴自动转附件（修复长内容卡死）+ 窄窗口输入框布局自适应 | F2.5 | M1-08 | S | DONE |
| M6-12 | 上下文用量显示 + 压缩阈值配置（全局 / 会话） | F3.11 F1.6 | M2-08 | M | DONE |
| M6-13 | 模型按需添加（获取清单后选择添加，刷新不再覆盖）+ 模型行布局稳定 | F1.4 | M6-09 | M | DONE |
| M6-14 | 运行中继续输入：消息排队，工具调用间隙插话，答完后自动发送 | F2.5 F3 | M2-08, M6-11 | M | DONE |
| M6-15 | 对话中的本地文件链接可点击打开（项目文本文件进文件面板，其余用默认程序，可执行文件只定位） | F2.2 F3.2 | M1-09, M3-02 | S | DONE |
| M6-16 | 模型上下文窗口：识别名称后缀（@300k 等）、显示来源、设置页与用量浮层就地修改上下文 / 最大输出 | F1.4 F3.11 | M6-12, M6-13 | M | DONE |
| M6-17 | 用量按单次请求记录：修复运行结束后上下文圆环显示累计值（13.2M / 1M）、关于页用量重复累加 | F3.11 F1.8 | M6-12 | S | DONE |
| M6-18 | 文件预览无法滚动 / 翻页 | F3.2 | M3-02 | S | DONE |
| M6-19 | `@` 引用支持目录 | F3.2 | M1-14 | S | DONE |
| M6-20 | 使用记录：会话内缓存命中率与 token 明细，独立的用量详情页（按天 / 模型 / 会话） | F1.8 | M6-17 | M | DONE |
| M6-21 | 右侧富文本预览：Markdown 渲染、HTML / 图片 / SVG、PDF 翻页 | F3.2 F2.9 | M6-18 | M | DONE |
| M6-22 | `/` 命令扩展：/compact /clear /model /goal（记录会话目标）等 | F6.6 | M1-14 | M | DONE |
| M6-23 | 排查运行无提示中途停止；结束原因可见 | F3.3 | M2-01 | M | DONE |
| M6-24 | 运行中新输入的处理方式：除排队外支持立即插话 / 打断当前步骤 | F2.5 F3 | M6-14 | M | DONE |
| M6-25 | 长任务收敛：工作边界提示、运行中提醒目标与清单进度、原地打转检测，评测前后对比 | F3.3 | M6-22, M6-23 | M | DONE |
| M6-26 | Claude CLI 引擎包：进程管理、stream-json → AgentEvent、PreToolUse 权限闸门、会话续接与重建；真实 CLI 验证（不接入界面） | ADR0003 | M2-04, M2-10 | M | DONE |
| M6-27 | 模型分流到 Claude CLI：每模型开关（Claude 默认开，其他 Anthropic 协议模型可手动开启）、审批、检查点、自有工具（MCP）、CLI 检测与回退提示 | ADR0003 | M6-26 | M | DONE |
| M6-28 | CLI 引擎功能对齐与评测：图片 / PDF 附件、立即插话、思考强度、用量核对；与自研 A/B 对照 | ADR0003 | M6-27 | M | DONE |
| M6-29 | 界面重写（一）：主界面、输入框、侧栏。按 Claude Desktop 的布局和操作习惯（方案见 docs/design/，2026-12-30 用户确认并要求全部实现）：输入框下方环境行与「+」菜单、权限模式改名、多面板同时打开、侧栏归档 / 分组 / 排序 / 未读、快捷键 | F6.1 F6.6 | M6-27 | M | DONE |
| M6-30 | 界面重写（三）：面板拖动与最小化、会话分屏与新窗口、旁聊、会话详情面板 | F3.2 | M6-31 | M | DONE |
| M6-31 | 界面重写（二）：对话区。三种显示方式（普通 / 带思考 / 详细）、工具调用合并摘要、审批卡显示改动、每轮改动汇总 | F6.1 | M6-29 | M | DONE |
| M6-32 | 改动行内评论与代码审查：差异里写评论一次提交、/code-review 结果卡片逐条处理 | F3.2 | M6-30 | M | DONE |
| M6-33 | 独立副本（git worktree）与一个会话多个文件夹 | F3.1 | M6-29 | M | DONE |
| M6-34 | 内置浏览器面板、开发服务器预览（.claude/launch.json）、改动后自动验证 | F3.2 | M6-30 | M | DONE |
| M6-35 | 后台任务面板与本地定时任务 | F3.3 | M6-30 | M | DONE |
| M6-36 | PR 状态：通过 gh 查看 CI、自动修复、合并 | F3.2 | M6-33 | M | DONE |
| M6-37 | 跨会话协作、建议任务卡、输入建议 | F3.3 | M6-35 | M | DONE |
| M6-38 | Claude CLI 的版本查看与更新 | F3.1 | M6-27 | S | DONE |

## M7 对标 Claude Desktop（二）

> 2027-01-01 用户确认全部登记、按顺序做。三组：对话体验（M7-01 至 M7-06）、Agent 能力（M7-07 至 M7-12）、环境与其他（M7-13 至 M7-18）。
> 规模为 `L` 的三项开工前先拆分。任务卡在各任务开工时写。

| ID | 任务 | 需求 | 依赖 | 规模 | 状态 |
| --- | --- | --- | --- | --- | --- |
| M7-01 | 提问卡：AI 用选项卡片向用户提问，两种引擎都可用 | F7.1 | M6-37 | M | REVIEW |
| M7-02 | 记忆：跨会话保留的短笔记，AI 可以存，设置里可查看和编辑 | F7.2 | M6-27 | M | REVIEW |
| M7-03 | 回复内可视化：图表、流程图、小型交互页面在回复里内联显示（沙箱隔离） | F7.3 | M6-21 | M | REVIEW |
| M7-04 | 章节与目录：长会话分章节，目录跳转 | F7.4 | M6-31 | S | REVIEW |
| M7-05 | 会话内循环：定时重复一句话，或由 AI 决定何时回来检查 | F7.5 | M6-35 | M | REVIEW |
| M7-06 | 语音输入 | F7.6 | M6-29 | M | REVIEW |
| M7-07 | 自动权限模式：先建评测集，再做由模型判断的模式 | F7.7 | M2-04 | L | TODO |
| M7-08 | 钩子：工具调用前后、一轮结束时执行用户配置的命令 | F7.8 | M2-04 | M | TODO |
| M7-09 | 多代理编排：按脚本并行派出子代理并汇总 | F7.9 | M6-06 | M | TODO |
| M7-10 | 深度研究：多来源搜索、核对、成文 | F7.10 | M7-09 | M | TODO |
| M7-11 | Word / Excel / PDF 文件的读写 | F7.11 | M5-03 | M | TODO |
| M7-12 | 生成项目说明：一条命令扫描项目并写出说明文件 | F7.12 | M6-22 | S | TODO |
| M7-13 | SSH、WSL 上的远程项目 | F7.13 | M3-03 | L | TODO |
| M7-14 | 电脑操作：AI 操作本机的其他程序，单独的权限设计 | F7.14 | M2-04 | L | TODO |
| M7-15 | 插件：把技能、命令、MCP 配置打包安装 | F7.15 | M6-05 | M | TODO |
| M7-16 | 自定义快捷键 | F7.16 | M6-29 | S | TODO |
| M7-17 | 长任务运行时不让电脑休眠 | F7.17 | M6-35 | S | TODO |
| M7-18 | 用量补全：费用估算，标题生成和子代理的用量计入 | F7.18 | M6-20 | M | TODO |
| M7-19 | 修复：自研引擎按需加载工具后，官方端点上带思考的 Claude 请求被拒绝（M7-03 实测发现，与 ADR 0002 第 5 节冲突，先定方案） | — | M6-27 | M | TODO |
| M7-20 | 修复：往上翻过之后切换会话，对话区不回到底部（M7-03 实测发现） | — | M6-29 | S | TODO |
| M7-21 | 核对 Gemini 模型登记表：部分模型可能已关停或被转到新模型（M7-06 时子代理从 Google 的弃用页摘录里看到，原页面没有核实） | — | — | S | TODO |

## 关键路径

`M0-01 → M1-01 → M1-02 → M1-05 → M2-01 → M2-03/M2-04 → M2-05 → M3-*`
UI 类任务都依赖 M0-09 设计系统，开工前确认已完成。
M1-09（Markdown）、M5-01~04（PPT 引擎）、M2-04（权限引擎）、M3-03（沙箱）与主线相互独立，可并行开发。

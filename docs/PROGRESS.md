# 会话日志

> 每次 AI 开发会话结束时在**顶部**追加一条。新会话开始时先读最近 3 条。
> 格式：日期 · 任务 · 做了什么 · 状态 · 下一步 / 遗留

---

## 2026-12-01 · 自研 harness 落地、回复分支、技能/子代理、i18n、打包收尾

- **ADR 0002 harness 全部落地**（M2-03、M2-08、M2-10、M2-11、M3-10、M6-05、M6-06、M6-08）：
  - 先读后改护栏（FileReadState）；
  - 静态 system prompt，日期、模式、git 等动态信息改走 `<system-reminder>`；
  - HarnessProfile：anthropic-style / codex-style 的工具名与参数映射；
  - codex 风格的 `apply_patch`；
  - TodoWrite 加输入框上方的任务清单；
  - `task` 子代理（explore / general）；
  - Skills（SKILL.md）与全局指示设置页；
  - 媒体、PPT、MCP 工具改为 deferred，经 `tool_search` 按需加载。
- **M2-12 评测集**：12 个 fixture 任务，用 `pnpm eval` 跑真实端点，结果 12/12。根据评测发现做了两处改进：
  - 提示词：不要在 shell 里用 rg / find / cat，临时脚本用 node；
  - 权限：auto 模式下 `node --test` 和单个测试文件不再要求审批。
- **M1-12 回复分支**：重新生成和编辑重发会保留旧版本，可以在 ‹ n/m › 之间切换。
  - 修复：重新生成后，被截断的旧回复仍残留在界面上。原因是运行开始与服务端对齐消息时，按 createdAt 判断"新到"消息，误留了旧尾部。
- **M6-03 i18n**：简体中文和英文可即时切换。入口有三个：设置 → 通用、命令面板、首次启动按系统语言自动选择。
  - `packages/ui` 经 `UiStringsProvider` 取文案，主进程有独立的小字典（菜单、通知、更新）。
  - 给模型看的文本（提示词、工具结果）保持中文。
- **M6-04 打包**：重新打出 Windows 安装包（x64 / arm64 / 通用），实测打包版：
  - 集成终端走真实 PTY（resize 后宽度从 100 变为 77）；
  - 无更新源时，「关于」页显示「无法连接更新服务器」，不影响使用；
  - 修复：更新状态会重复推送给界面。
  - 新增 [RELEASE.md](RELEASE.md)。macOS 包无法在本机构建或测试，由 CI 的 macos-latest 跑 verify + E2E；签名和公证尚未配置，所需步骤写在 RELEASE.md 中。
- **验证**：
  - `pnpm verify`：717 个测试通过；
  - E2E：7/7；
  - 真实模型（openai 协议）亮/暗截图已检查，覆盖任务清单、版本切换、技能页和英文界面。
- **ROADMAP**：全部任务都已是 `REVIEW`，等待人工验收。
- **遗留**：
  - mac 真机验证与签名；
  - 更新服务器部署；
  - 权限摘要与 mock 回复的英文化；
  - 评测集难度不足，需要增加更难的任务并多次运行；
  - node-pty 在终端被 kill 时会向 stderr 打印 `AttachConsole failed`（上游已知问题，无功能影响）。

## 2026-12-01 · 真实模型联调、退出卡死修复、E2E 与打包

- **真实端点联调**：用户提供的 OpenAI/Anthropic 兼容中转（地址与 key 只放在被忽略的 `.env`，模板见 `.env.example`）。`pnpm test:live` 7 项全绿（OpenAI/Anthropic 的流式文本和工具调用，外加 gpt-image-1 生图）。
  - 坑：开发机外壳残留的 `ANTHROPIC_BASE_URL` 会覆盖 `.env`，导致 401。`vitest.live.config.ts` 改为直接解析 `.env` 并优先使用。
- **在应用里实测两个协议**（亮/暗截图已检查）：在项目中让 Agent 读文件、改 `fib.js`、用 node 验证、写测试并运行，全部跑通；KaTeX 和表格渲染正常。
- **修复 1，退出卡死（严重）**：`before-quit` 里先关了数据库，随后窗口 close 事件还要写窗口尺寸。写入抛错后，主进程错误弹窗阻塞事件循环，应用永远退不出去，在 Playwright 之外也能复现。现改为在 `will-quit` 关库，`Store.close()` 改为幂等。
- **修复 2，追问失败**：自动标题在运行生命周期内 await，回复结束后的几秒里追问会报「当前会话正在运行」。现改为后台生成，生成期间如被手动改名则不覆盖。
- **体验**：
  - 同一轮的多步（文本→工具→文本）收紧间距，操作栏只挂在最后一步；
  - 侧栏「还没有对话」在项目下已有对话时不再出现；
  - 设置对话框的无障碍名称从「对话框」改为「设置」。
- **E2E**：`e2e/app.spec.ts` 5 个用例（富文本、拒绝审批+反馈、PPT 预览、图片视频、命令面板/设置）全部通过，用时 17 秒（此前因退出卡死要 3 分多钟且失败）。
- **打包与 CI**：
  - main/preload 打包全部依赖，安装包内不再带 node_modules；
  - 新增 `electron-builder.yml`（mac dmg/zip 双架构、win NSIS x64/arm64）；
  - 新增 `.github/workflows/ci.yml`（Windows + macOS 跑 verify 和 E2E）。
- **ROADMAP**：已实现的任务改为 `REVIEW`。仍为 DOING / TODO 的：
  - M1-12：缺回复分支切换；
  - M2-03 / M2-08：与 ADR 0002 有差距，即先读后改护栏，以及 system 中的日期和模式；
  - M6-04：缺自动更新；
  - M2-10~12、M3-10、M6-03/05/06/08：未开始。
- 下一步：按 ADR 0002 补 M2-03 / M2-08；然后 M2-10 HarnessProfile、M2-11 TodoWrite。

## 2026-12-01 · ADR 0002 自研 Agent Harness

- 讨论一方 Agent（Claude Code / Codex）体验更好的原因，结论：harness 设计占大头，其他模型接入它们同样好用。
- 决定 harness 全部自研、不嵌入 Claude Agent SDK / Codex；在语义层对齐它们的工具协议，按模型分 `anthropic-style` / `codex-style` 两套 profile。新增 [ADR 0002](adr/0002-self-built-harness.md)（已接受），ARCHITECTURE 加上链接。
- ROADMAP：M2-03、M2-08、M3-05 补充 ADR 0002 要求；新增 M2-10 HarnessProfile、M2-11 TodoWrite、M2-12 评测集与 A/B、M3-10 apply_patch、M6-08 按需加载（共 66 个任务）。
- 遗留：`feat/m0-foundation` 工作区里已有的 fs 工具和 `buildSystemPrompt` 与 ADR 0002 有差距（见 ADR"后果"一节），由 M2-03 / M2-08 处理。

## 2026-12-01 · 易用与美观要求

- 新增产品核心目标：操作简单便捷、界面赏心悦目。
- 新建 [DESIGN.md](DESIGN.md)：设计原则、三栏布局、颜色/字体/间距/动效 token、首次启动向导、输入框与审批交互、快捷键、UI 验收清单。
- PRD 增加 F6.5~F6.8 与易用/美观非功能需求；ROADMAP 增加 M0-09 设计系统、M0-10 窗口外观、M1-13 首次启动向导、M1-14 命令面板（共 61 个任务）。
- CLAUDE.md / DEVELOPMENT.md / PR 模板加入 UI 规则与验收要求。
- 待定：品牌主色与整体视觉方向，建议在 M0-09 前出视觉稿确认。

## 2026-12-01 · 项目初始化

- 初始化本地 Git 仓库（`main` 分支，LF 行尾）。
- 编写 PRD、架构设计、ADR 0001（技术选型：Electron + TypeScript + pnpm monorepo）、路线图（M0~M6 共 57 个任务）、开发流程、CLAUDE.md。
- 环境：Node 22、npm 10、corepack 可用；**未安装 pnpm（M0-01 通过 corepack 启用）**；**未安装 Docker（沙箱默认 host-restricted）**。
- 下一步：M0-01 monorepo 骨架。

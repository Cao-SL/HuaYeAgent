# 会话日志

> 每次 AI 开发会话结束时在**顶部**追加一条。新会话开始时先读最近 3 条。
> 格式：日期 · 任务 · 做了什么 · 状态 · 下一步 / 遗留

---

## 2026-12-03 · M6-15 对话中的本地文件链接可点击打开

- 用户反馈：对话里列出的 PPT、txt 等文件看着能点，点了没反应。
- 根因：react-markdown 默认把 `C:\…`、`file://` 清空成空链接；对话页的 `openLink` 只处理网页链接，相对路径也被丢弃。
- 修复：
  - `packages/ui` 的 Markdown 对链接放行本地路径（图片地址不放行）；
  - 主进程新增 `files.openLink`：项目内文本文件进文件面板，其余用默认程序打开；可执行文件、目录和项目 / workspace 以外的文件只在文件夹中定位；不存在时提示。
- 测试：新增单测 10 例；实机在 mock 下逐类点击（shell 调用被替换为记录），亮色和暗色都截了图；`pnpm verify` 通过。
- 状态：DONE（已合并到 main，随 v0.2.0 发布）。
- 下一步 / 遗留：
  - 模型常把文件名写成行内代码而不是链接，那种情况仍不可点；
  - 含空格的路径需要写成 `<路径>` 才会被识别为链接。

## 2026-12-03 · M6-14 运行中继续输入（排队 + 插话）

- 运行中输入框可以继续发送，消息进入输入框上方的排队条。
  - 当前这批工具结束后，排队消息作为普通 user 消息插进对话，模型下一步就能看到。
  - 模型已经答完时，在同一轮里接着处理。
  - 收尾时才到的消息，由主进程另开一轮。
- 排队条支持点击拉回编辑、× 撤回（可撤销）；空输入框按 ↑ 拉回。Esc 停止后，未送出的内容退回输入框，不会自动发送。
- 实现：agent-core 新增 `takeQueued`；主进程新增 `InputQueue`、`chat.unqueue` 和 `queue_updated` 事件；渲染进程 chat store 新增 queued / returned。
- 测试：loop、适配器、队列、store 都补了单测，e2e 新增一例；实机在 mock 下走完整流程，亮色和暗色都截了图；`pnpm verify` 通过。
- 状态：DONE（已合并到 main，随 v0.2.0 发布）。
- 下一步 / 遗留：
  - 队列内容只保存在发起发送的窗口里，窗口刷新后排队条不再显示，但排队的消息仍会照常交给模型；
  - 可以考虑做 Codex 式的「排到本轮结束后」，目前不做。

## 2026-12-03 · M6-13 模型按需添加 + 模型行布局稳定

- 「获取模型列表」只拉取清单（缓存在主进程内存），在模型列表上方就地展开「可添加的模型」：可以搜索、全选当前结果，已添加的模型会标出来，选好后添加。
- 重新获取只更新已添加模型的元数据，不再删除手动添加的模型，能力修正也会保留（顺带修复了旧 `replaceModels` 的 bug）。
- 去掉了模型级启用开关。迁移时删除停用且没在用的模型，其余保留。
- 新建服务商后自动展开面板，并预选推荐模型；引导页只添加选中的默认模型。
- 「工具」标签和「恢复自动识别」改为固定槽位，切换能力时各行按钮不再错位。新增 `Checkbox` 组件。
- 实机验证：mock 模式加本机假 `/v1/models`（150 个模型）走完整流程；亮色和暗色都截了图；`pnpm verify` 通过。
- 状态：DONE（已合并到 main，随 v0.2.0 发布）。
- 下一步 / 遗留：
  - M6-11、M6-12、M6-13 三个分支等待合并；
  - ROADMAP 和 PROGRESS 顶部会有文本冲突，三边都保留即可。

## 2026-12-03 · M6-12 上下文用量显示 + 压缩阈值配置

- 发送键左侧新增上下文用量圆环：显示百分比，颜色按距离触发点分三档；点开可查看已用 / 窗口 / 触发点，以及本会话是否压缩过。
- 压缩触发点 = min(窗口 × 比例, 上限)。全局设置在「设置 → 通用 → 上下文压缩」，会话覆盖在圆环浮层里，命令面板也有入口。
- 新增 `conversations.compaction` 列和 `ProgressRing` 组件。agent-core 支持 `triggerTokens`，改完后下一次请求就生效。
- 实机验证：会话上限设为 8000 时确实触发了压缩。与 M6-11 临时合并后，960 宽、右侧面板打开时亮色和暗色都检查过，布局正常。
- 状态：DONE（已合并到 main，随 v0.2.0 发布）。
- 下一步 / 遗留：
  - M6-13 模型按需添加；
  - M6-11 和 M6-12 等待合并，合并时 Composer import 行和 ROADMAP 有冲突，两边保留即可。

## 2026-12-03 · M6-11 长文本粘贴转附件 + 窄窗口输入框布局

- 用户反馈：粘贴长内容后应用卡死，且无法恢复；低分辨率下展开右侧面板，输入框的控件挤成一团。
- 复现：
  - 卡死只发生在没有换行的超长文本上：50 万字粘贴耗时 25 秒，之后每打一个字卡 12 秒；同样长度但有换行的文本不卡。
  - 960 / 1024 宽时中间区只剩约 340px，「自动编辑」变成竖排，发送按钮被挤出可视区。
- 修复：
  - 粘贴 ≥ 1 万字的文本时自动转成「粘贴的文本 N.txt」附件。5 万字以内可以撤销；超过 20 万字时提示超出部分不会发送。
  - 输入框工具栏用容器查询分两档，把标签收起为图标。
  - 右侧面板宽度设上限，保证中间区至少 400px。
- 实测：粘贴约 0.4 秒完成，打字约 40ms；960 / 1024 / 1280 宽、亮色和暗色下，工具栏都是单行，发送按钮可见，没有横向滚动条。`pnpm verify` 通过。
- 状态：DONE（已合并到 main，随 v0.2.0 发布）。
- 下一步 / 遗留：
  - 人工验收后合并；
  - 人工发布 v0.1.0 草稿；
  - `apps/desktop/release-upd/` 重启后删除。


## 2026-12-02 · v0.1.0 发布 + M6-10 安装包文件名去空格

- v0.1.0 标签已推送，Release 工作流在第二次尝试时两平台都成功：第一次 macOS 排不到 GitHub 的 arm64 运行机被取消，重跑后通过。草稿里有 16 个文件，等待人工发布。
- 发现的问题：安装包名带空格，GitHub 上传时把空格改成点，而 `latest*.yml` 和 electron-updater 都按短横线找文件，从 v0.1.0 升级到下个版本会 404。
- M6-10：
  - `artifactName` 改为 `HuaYe-Agent-…`；
  - 新增 `scripts/check-update-manifest.mjs`，release 工作流打包后执行；
  - 本地打包验证文件名与 `latest.yml` 一致，冒烟测试通过。
- 状态：DONE（已合并到 main）。
- 下一步 / 遗留：
  - 人工发布 v0.1.0 草稿；
  - 下次发版时确认 macOS 产物名（`-x64.dmg` / `-x64-mac.zip`）；
  - `apps/desktop/release-upd/` 被占用删不掉，重启后删除。

---

## 2026-12-01 · M6-09 模型能力手动覆盖 + 思考强度分档

- 设置 → 模型：每个模型的「识图 / 思考」标签可点击切换。修正值单独存储，刷新列表、启停模型都不会丢；可「恢复自动识别」（支持撤销）。
- 思考改为关 / 低 / 中 / 高四档，输入框、设置 → 通用、命令面板三处同步。各协议的换算：
  - OpenAI 用 `reasoning_effort`；
  - Anthropic 4.6+ 用 `output_config.effort`（只发给 Claude 模型），4.5 及更早用 2048 / 8192 / 24576 的预算；
  - Gemini 用 2048 / -1 / 24576。
- 适配器以请求为准，不再用内置表否决，手动开启思考的未知模型也能生效。
- 修复：设置对话框里的 Toast「撤销」原本点不动（继承了模态的 pointer-events: none）。
- 按用户反馈，设置侧栏图标改为线性、无色块。
- 状态：DONE（已合并到 main）。
- 遗留：OpenAI 兼容的第三方模型（DeepSeek / Qwen 等）思考参数各家不同，暂不发送。`apps/desktop/release-upd/` 是本地升级测试的产物，可以删除。

---

## 2026-12-01 · macOS 适配、安装包冒烟测试、发布流水线、真实升级链路、评测加难与 harness 修正、全部验收

- **macOS 适配**（M6-04）：
  - `login-env.ts`：从 Finder / Dock 启动时读取登录 shell 的 PATH 并合并（上限 3 秒）；
  - 终端用 `$SHELL -l`（默认 zsh）；
  - node-pty `spawn-helper` 的可执行位由 `after-pack.cjs` 补上，运行时再兜底一次；
  - hardened runtime 与 entitlements。
- **安装包冒烟测试**：`e2e/packaged.spec.ts`，用 `pnpm test:packaged` 运行，4 项检查：
  - isPackaged 为真，node-pty 已解包、只带当前平台的预编译产物、spawn-helper 可执行；
  - mock 对话；
  - 真实 PTY 能执行命令并响应 resize；
  - 安装包内更新服务已启用。
  - 本机 Windows 结果 4/4。
- **CI 与发布**：
  - `ci.yml` 在 Windows 和 macOS 上各打一个 `--dir` 包跑冒烟测试，mac 用 ad-hoc 签名；
  - 新增 `release.yml`：推送 `v*` 标签后两平台打包 → 冒烟测试 → 发 GitHub Release 草稿；
  - 配了证书机密就签名，Apple 三项机密齐全时自动公证；仓库变量 `HUAYE_UPDATE_URL` 会写进安装包作为更新源。
- **真实升级链路**（Windows）全部通过：静默安装 0.1.0 → 本地更新源提供 0.1.1 → 应用内检查、下载 → 「重启并更新」→ 自动重新打开且版本为 0.1.1 → 静默卸载。
- **翻译补齐**：
  - 权限摘要 / 理由改为 `LocalizedText`（summaryRef / reasonRef），审计库 migration 3；
  - mock 英文回复；
  - 剩余的主进程字符串改走 `mt()`。
- **M2-12 评测加难**：
  - 新增 8 个困难任务，共 20 个；
  - `--repeat N` 统计 pass@N。
- **按评测发现修正 harness**：
  - 只有思考、或被 max_tokens 截断的回复不再当作完成：最多催促两次，催促消息不写入会话；
  - 提示词要求结束前对照需求和 README 核对；
  - shell 提示：临时文件放在项目内，不用 /tmp；
  - `list_dir` 空路径按项目根目录处理。
  - 复测真实模型：3/4，之前因空回复中断的 config-v3-loader 现已通过；trace-root-cause 属于模型能力不足。
- **验证**：
  - `pnpm verify`：744 个测试通过；
  - E2E：7/7；
  - 安装包冒烟测试：4/4。
- **ROADMAP**：经用户明确同意，全部任务与里程碑改为 `DONE`，`feat/m0-foundation` 合并到 `main`。
- **没有证书和更新服务器时的方案**：
  - 手动运行 Release 工作流，产出 ad-hoc 签名的 mac 包和未签名的 Windows 包，作为产物下载试用；
  - 未设置 `HUAYE_UPDATE_URL` 时，更新源自动改为本仓库的 GitHub Releases（需公开仓库、正式发布的 Release）。
- **需要外部资源的事项**（配置已就绪，提供后即可生效）：
  - Apple Developer ID 证书和公证账号、Windows 代码签名证书：填入仓库 Secrets；
  - 更新服务器地址：填入仓库变量 `HUAYE_UPDATE_URL`；
  - mac 包由 CI / release 流水线在 macOS 上构建并跑冒烟测试，本开发机是 Windows，无法本地构建或运行。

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

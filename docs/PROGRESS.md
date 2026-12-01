# 会话日志

> 每次 AI 开发会话结束时在**顶部**追加一条。新会话开始时先读最近 3 条。
> 格式：日期 · 任务 · 做了什么 · 状态 · 下一步 / 遗留

---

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

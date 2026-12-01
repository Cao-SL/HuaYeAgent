# 会话日志

> 每次 AI 开发会话结束时在**顶部**追加一条。新会话开始时先读最近 3 条。
> 格式：日期 · 任务 · 做了什么 · 状态 · 下一步 / 遗留

---

## 2026-12-01 · 项目初始化

- 初始化本地 Git 仓库（`main` 分支，LF 行尾）。
- 编写 PRD、架构设计、ADR 0001（技术选型：Electron + TypeScript + pnpm monorepo）、路线图（M0~M6 共 57 个任务）、开发流程、CLAUDE.md。
- 环境：Node 22、npm 10、corepack 可用；**未安装 pnpm（M0-01 通过 corepack 启用）**；**未安装 Docker（沙箱默认 host-restricted）**。
- 下一步：M0-01 monorepo 骨架。

# ADR 0001：技术选型

- 状态：已接受
- 日期：2026-12-01

## 背景

需要一个桌面端 AI Agent：接入多家模型 API、读写本地项目文件、执行命令（需沙箱）、生成媒体与 PPT。
项目主要由 AI 编写代码，技术栈应当：资料充足、类型强、单一语言、易于自动化测试。

## 决策

| 维度 | 选择 | 主要备选 | 理由 |
| --- | --- | --- | --- |
| 桌面框架 | **Electron** | Tauri | Agent 需要大量 Node 能力（子进程、pty、fs、各家官方 JS SDK、pptxgenjs）；全栈 TypeScript 单语言，AI 生成代码质量与可维护性最好。Tauri 包体更小但需要 Rust 侧桥接，增加复杂度。 |
| 语言 | **TypeScript（strict）** | — | 类型即文档，利于 AI 理解与重构 |
| UI | React 18 + Tailwind + shadcn/ui | Vue | 生态最大，富文本/编辑器组件成熟 |
| 构建 | electron-vite | electron-forge | 主/预加载/渲染三端统一 Vite 配置，HMR 体验好 |
| Monorepo | pnpm workspace | Nx / Turborepo | 中型项目足够；后续需要缓存再引入 Turborepo |
| 存储 | SQLite（better-sqlite3 + drizzle） | LowDB / IndexedDB | 结构化查询、事务、迁移；主进程同步 API 简单可靠 |
| 模型 SDK | 官方 `openai` / `@anthropic-ai/sdk` / `@google/genai` | 自写 HTTP | 协议细节（流式、重试、类型）由官方维护；均支持自定义 baseURL |
| PPT | pptxgenjs + 自研 Deck DSL | python-pptx | 纯 JS，无需打包 Python 运行时 |
| 沙箱 | host-restricted（默认）+ Docker（可选） | Windows Sandbox / WSL | 开发机未装 Docker，默认方案必须零依赖；Docker 提供强隔离选项 |
| 测试 | Vitest + Playwright | Jest | 与 Vite 一致，速度快；Playwright 原生支持 Electron |

## 后果

- 安装包体积较大（~100MB+），可接受。
- better-sqlite3 / node-pty 为原生模块，需在打包流程中 `electron-rebuild`，M0 需验证 Windows 上可编译。
- host-restricted 沙箱不能防御恶意命令，需要在 UI 中明确提示，并默认搭配"请求"或"自动"权限模式。

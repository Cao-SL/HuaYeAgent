# CLAUDE.md

HuaYe Agent：Electron 桌面端 AI Agent 工作台（多模型对话 / 编程 / 图片视频生成 / PPT）。
本项目主要由 AI 开发，**开始任何工作前先读本文件，再按需读下列文档**。

## 必读顺序

1. [docs/PROGRESS.md](docs/PROGRESS.md) 最近 3 条 —— 上次做到哪
2. [docs/ROADMAP.md](docs/ROADMAP.md) —— 任务看板，状态唯一来源
3. 当前任务卡 `docs/tasks/<ID>.md`（没有就按模板新建）
4. 需要时：[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)、[docs/PRD.md](docs/PRD.md)、[docs/DESIGN.md](docs/DESIGN.md)（UI 任务必读）、[docs/RELEASE.md](docs/RELEASE.md)（打包发布）、[docs/adr/](docs/adr/)

流程细节见 [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md)，以下是必须遵守的摘要。

## 工作规则

- **一次只做一个任务**，在 `feat/<id>-<desc>` 分支上做，不在 `main` 上直接写代码。
- 开工：写任务卡 → ROADMAP 状态改 `DOING` → 提交。M 规模任务先让人确认任务卡再写代码。
- 收工：`pnpm verify` 通过 → 填任务卡"实施记录" → ROADMAP 改 `REVIEW` → PROGRESS.md 顶部追加记录 → 提交。
- **不要自己把任务标为 `DONE`，不要自己合并到 `main`**，除非人明确要求。
- 不擅自扩大范围；与架构不一致时先停下说明，必要时起草 ADR（`docs/adr/NNNN-*.md`）。
- 提交信息：`<type>(<scope>): <描述> [<任务ID>]`，Conventional Commits。
- 不提交密钥、`.env`、个人数据；测试不访问真实网络（用 fixture）。

## 代码规则

- TypeScript strict；禁止 `any`（用 `unknown` + 收窄）、禁止无注释的 `@ts-ignore`。
- 包边界：`packages/*` **不得依赖 electron**、不得依赖 `apps/*`；`shared` 不依赖任何内部包；禁止循环依赖。
- 外部输入（IPC 入参、模型返回的工具参数、配置文件）一律用 zod 校验。
- 跨协议的消息只用 `CanonicalMessage`（`packages/shared`），协议细节只出现在 `packages/providers` 内。
- 工具实现不得直接 `import fs` / `child_process`，必须通过 `ToolContext` 提供的 `fs` / `exec`（保证权限与沙箱生效）。
- 渲染进程无 Node 能力，只通过 `window.huaye.*`（preload 暴露的 typed IPC）访问主进程。
- 文件命名 kebab-case；React 组件 PascalCase；测试文件与源码同目录 `*.test.ts`。

## UI 规则（产品核心目标：操作简单便捷、界面赏心悦目）

- 任何 UI 工作先读 [docs/DESIGN.md](docs/DESIGN.md)，严格按其布局、token、交互规范实现。
- 颜色、字号、间距、圆角、阴影、动效时长只能用设计 token（CSS 变量 / Tailwind 主题映射），禁止硬编码。
- 业务代码只用 `packages/ui` 封装的组件；缺组件先在 `packages/ui` 补齐并加入组件预览页。
- 优先就地操作与可撤销，不新增模态确认框；每个新功能考虑快捷键与命令面板入口。
- UI 任务收工前：实际启动应用，**亮色和暗色各截图检查**，逐项过 DESIGN.md 第 6 节 UI 验收清单。
- 注释写"为什么"，不写"做了什么"。

## 常用命令

> M0 完成后生效。当前环境未装 pnpm，首次执行：`corepack enable pnpm`

```bash
pnpm install          # 安装依赖
pnpm dev              # 启动桌面应用（开发模式）
pnpm verify           # typecheck + lint + test，提交前必跑
pnpm test             # 单元测试
pnpm test:e2e         # Electron 端到端测试
pnpm test:live        # 用真实 API key 跑 provider 冒烟（需要 .env，CI 不跑）
pnpm build            # 构建
pnpm -F @huaye/<pkg> test   # 只测某个包
```

## 环境备注

- 开发机：Windows 11，PowerShell；Node 22。
- 未安装 Docker：沙箱默认 `host-restricted`，Docker 相关测试需可跳过。
- 原生模块（better-sqlite3、node-pty）需随 Electron 版本重编译，安装失败先查 `electron-rebuild`。

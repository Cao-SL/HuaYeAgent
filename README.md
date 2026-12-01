# HuaYe Agent

桌面端 AI Agent 工作台：接入你自己的大模型 API，在一个应用里完成对话、编程、图片/视频生成和 PPT 制作。

> 🚧 开发中 —— 当前阶段：M0 工程基建。进度见 [docs/ROADMAP.md](docs/ROADMAP.md)。

## 功能（规划）

- **多模型接入**：OpenAI、Anthropic、Gemini 三种协议，支持自定义 Base URL 兼容第三方服务
- **富文本对话**：Markdown、代码高亮、数学公式、Mermaid、图片/文件附件
- **编程工作台**：项目与文件管理、Agent 读写代码与执行命令、Diff 与回滚、集成终端、Git
- **权限与沙箱**：只读 / 请求 / 自动 / 完全 四种权限模式；工作区隔离与可选 Docker 沙箱；审计日志
- **多媒体输出**：对话中生成并展示图片、视频
- **PPT**：一句话生成演示文稿，应用内预览，导出 .pptx

## 技术栈

Electron · TypeScript · React · Tailwind · pnpm monorepo · SQLite · Vitest · Playwright
（选型理由见 [ADR 0001](docs/adr/0001-tech-stack.md)）

## 文档

| 文档 | 内容 |
| --- | --- |
| [PRD](docs/PRD.md) | 产品需求 |
| [架构](docs/ARCHITECTURE.md) | 架构设计与核心接口 |
| [路线图](docs/ROADMAP.md) | 里程碑与任务看板 |
| [设计规范](docs/DESIGN.md) | 交互与视觉规范 |
| [开发流程](docs/DEVELOPMENT.md) | 分支、提交、任务、验收规范 |
| [CLAUDE.md](CLAUDE.md) | AI 开发规则 |

## 开发

```bash
corepack enable pnpm
pnpm install
pnpm dev
```

（M0 完成后可用）

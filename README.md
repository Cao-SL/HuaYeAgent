<div align="center">

# HuaYe Agent

**一个桌面应用，装下你的 AI 工作台。**
接入自己的大模型 API，在同一个窗口里聊天、写代码、生成图片视频、做 PPT。

[![CI](https://github.com/Cao-SL/HuaYeAgent/actions/workflows/ci.yml/badge.svg)](https://github.com/Cao-SL/HuaYeAgent/actions/workflows/ci.yml)
![平台](https://img.shields.io/badge/平台-macOS%20%7C%20Windows-6E56CF)
![版本](https://img.shields.io/badge/版本-0.1.0-6E56CF)
![Electron](https://img.shields.io/badge/Electron-38-47848F?logo=electron&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178C6?logo=typescript&logoColor=white)

[功能](#功能) · [截图](#截图) · [下载安装](#下载安装) · [从源码运行](#从源码运行) · [文档](#文档)

<br />

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/coding-dark.png" />
  <img src="docs/images/coding-light.png" alt="编程工作台：Agent 读改代码、跑测试，右侧 Git 面板查看改动" width="100%" />
</picture>

<sub>Agent 在项目里读代码、改代码、跑测试，右侧面板实时显示 Git 改动（截图为演示数据）</sub>

</div>

## 为什么是 HuaYe

- **你的模型，你的 Key**：OpenAI、Anthropic、Gemini 三种协议原生接入，支持自定义 Base URL，兼容各类第三方与国产模型服务。Key 用系统钥匙串加密保存，不经过任何中转。
- **不止聊天**：同一个对话里，Agent 可以改代码、跑命令、画图、出视频、做幻灯片，结果直接内联展示。
- **看得见、管得住**：每次文件改动都有 Diff 和检查点，可以按轮回滚；四档权限模式，危险操作一律先问你。
- **像原生 Mac 应用一样顺手**：三栏布局、亮/暗主题、毛玻璃侧栏，`Ctrl/⌘ K` 命令面板直达一切操作，macOS 与 Windows 体验一致。

## 功能

<table>
<tr>
<td width="50%" valign="top">

### 💬 富文本对话
- Markdown、GFM 表格、代码高亮、KaTeX 公式、Mermaid 图
- 粘贴或拖入图片和文件，多模态发送
- 思考过程折叠、自动标题、编辑重发与回复分支
- 会话搜索、置顶、导出 Markdown

</td>
<td width="50%" valign="top">

### 🛠 编程工作台
- 打开本地项目，Agent 读写文件、搜索代码、执行命令
- 每轮改动自动建检查点，Diff 对比、一键回滚
- 文件树 + Monaco 编辑器、集成终端、Git 面板
- 任务清单实时跟进 Agent 的进度

</td>
</tr>
<tr>
<td valign="top">

### 🔐 权限与沙箱
- 四档模式：**只读规划 / 请求批准 / 自动编辑 / 完全访问**
- 规则可细到单条命令，危险命令硬性拦截
- 工作区路径锁定、符号链接防逃逸，可选 Docker 沙箱
- 所有工具调用写入审计日志

</td>
<td valign="top">

### 🎨 图片与视频
- 对话中直接生成图片、视频（OpenAI / Gemini / Veo / Sora）
- 内联预览、灯箱查看、视频播放、另存为
- 媒体库集中管理所有生成结果
- HTML / SVG Artifacts 安全沙箱预览

</td>
</tr>
<tr>
<td valign="top">

### 📊 一句话做 PPT
- 描述主题，Agent 生成结构化幻灯片
- 8 种版式、3 套主题，文字溢出自动处理
- 应用内缩略图预览与演示模式
- 导出 `.pptx`，PowerPoint / Keynote / WPS 直接打开

</td>
<td valign="top">

### 🧩 可扩展
- MCP 客户端（stdio / HTTP），外部工具纳入权限体系
- 网页搜索与网页抓取
- 自定义指令与 Skills、子 Agent、`AGENTS.md` 项目记忆
- 中文 / English 界面，自动更新

</td>
</tr>
</table>

## 截图

<table>
<tr>
<td width="50%">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/chat-dark.png" />
  <img src="docs/images/chat-light.png" alt="富文本对话：表格、公式、代码高亮" />
</picture>
<p align="center"><sub>富文本对话：表格、公式、代码高亮一次渲染到位</sub></p>
</td>
<td width="50%">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/deck-dark.png" />
  <img src="docs/images/deck-light.png" alt="PPT 生成与预览" />
</picture>
<p align="center"><sub>一句话生成 PPT，右侧即时预览，可导出 .pptx</sub></p>
</td>
</tr>
<tr>
<td width="50%">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/image-dark.png" />
  <img src="docs/images/image-light.png" alt="对话中生成图片" />
</picture>
<p align="center"><sub>对话里直接出图，结果自动进入媒体库</sub></p>
</td>
<td width="50%">
<img src="docs/images/coding-dark.png" alt="暗色主题下的编程工作台" />
<p align="center"><sub>暗色主题（跟随系统自动切换）</sub></p>
</td>
</tr>
</table>

> 截图会跟随你的 GitHub 主题显示亮色或暗色版本。截图中的对话为演示数据。

## 下载安装

到 [Releases](https://github.com/Cao-SL/HuaYeAgent/releases) 下载对应平台的安装包：

| 平台 | 文件 | 说明 |
| --- | --- | --- |
| macOS 12+ | `*-arm64.dmg`（Apple Silicon）/ `*-x64.dmg`（Intel） | 拖入「应用程序」即可 |
| Windows 10 / 11 | `*-x64-setup.exe` / `*-arm64-setup.exe` | 双击安装，可自选安装目录 |

> [!NOTE]
> 目前的安装包**还没有代码签名**，首次打开时系统会拦一下，属于正常现象：
> - **macOS**：在「应用程序」里右键点 HuaYe Agent →「打开」；macOS 15 及以上请到「系统设置 → 隐私与安全性」点「仍要打开」。也可以在终端执行 `xattr -cr "/Applications/HuaYe Agent.app"`。
> - **Windows**：SmartScreen 提示时点「更多信息」→「仍要运行」。

首次启动会进入引导：粘贴 API Key，应用会根据 Key 前缀识别协议、测试连接并拉取模型列表，几秒钟就能开始对话。

## 从源码运行

需要 Node.js 22+。

```bash
corepack enable pnpm
pnpm install
pnpm dev                    # 开发模式启动
```

不想配 Key 也能体验完整界面：设置环境变量 `HUAYE_MOCK=1` 后启动，会自动添加一个本地演示模型。

<details>
<summary>更多开发命令</summary>

```bash
pnpm verify                 # typecheck + lint + 单元测试，提交前必跑
pnpm test                   # 单元测试
pnpm test:e2e               # Electron 端到端测试
pnpm build                  # 构建
pnpm -F @huaye/desktop exec electron-builder --config electron-builder.yml   # 打包安装包
```

打包、签名与发布流程见 [docs/RELEASE.md](docs/RELEASE.md)。

</details>

## 技术栈

**Electron 38** · **React 19** · **TypeScript (strict)** · **Tailwind CSS v4** · **pnpm monorepo** · **SQLite** · **Vitest** · **Playwright**

```
apps/desktop        Electron 主进程 + preload + React 渲染进程
packages/shared     跨包共享的消息模型（CanonicalMessage）与 zod schema
packages/providers  OpenAI / Anthropic / Gemini 协议适配
packages/agent-core Agent 循环、上下文管理、HarnessProfile
packages/tools      文件、Shell、搜索、媒体、PPT 等工具
packages/permissions 四档权限模式、规则匹配、危险命令黑名单
packages/sandbox    host-restricted / Docker 执行器
packages/media      图片与视频生成（OpenAI / Gemini / Veo / Sora）
packages/pptx       Deck DSL、版式引擎、HTML 预览与 .pptx 导出
packages/storage    SQLite 存储与迁移
packages/ui         设计系统组件
```

选型理由见 [ADR 0001](docs/adr/0001-tech-stack.md)，整体设计见 [架构文档](docs/ARCHITECTURE.md)。

## 文档

| 文档 | 内容 |
| --- | --- |
| [PRD](docs/PRD.md) | 产品需求 |
| [架构](docs/ARCHITECTURE.md) | 架构设计与核心接口 |
| [路线图](docs/ROADMAP.md) | 里程碑与任务看板 |
| [设计规范](docs/DESIGN.md) | 交互与视觉规范 |
| [发布](docs/RELEASE.md) | 打包、签名、自动更新 |
| [开发流程](docs/DEVELOPMENT.md) | 分支、提交、任务、验收规范 |
| [CLAUDE.md](CLAUDE.md) | AI 协作开发规则 |

## 致谢

`apply_patch` 工具的补丁格式参考了 [OpenAI Codex CLI](https://github.com/openai/codex)（Apache-2.0），详见 [NOTICE](NOTICE)。

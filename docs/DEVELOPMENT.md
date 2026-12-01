# 开发流程

本项目**主要由 AI 编写代码，人负责决策与验收**。流程的目标：让每一次 AI 会话都能从仓库本身拿到足够上下文，独立完成一个小而可验证的任务，并留下可追溯的记录。

## 1. 角色

| 角色 | 职责 |
| --- | --- |
| 产品负责人（人） | 定需求优先级；审批 M 规模任务的设计；验收并合并到 `main`；决定是否改架构 |
| 开发者（AI） | 选任务 → 写任务卡 → 实现 + 测试 → 自查 → 提交待验收；维护文档同步 |

## 2. 文档体系（上下文来源）

| 文件 | 作用 | 谁更新 |
| --- | --- | --- |
| [PRD.md](PRD.md) | 需求与编号（F*.*） | 人提出，AI 可起草 |
| [ARCHITECTURE.md](ARCHITECTURE.md) | 架构、包边界、核心接口 | 架构变化时 AI 更新，重大变化配 ADR |
| [DESIGN.md](DESIGN.md) | 交互与视觉规范、UI 验收清单 | 视觉方向由人确认，AI 维护细则 |
| [adr/](adr/) | 架构决策记录 | AI 起草，人确认 |
| [ROADMAP.md](ROADMAP.md) | 里程碑与任务看板（**状态唯一来源**） | AI 每次开工/收工更新 |
| [tasks/](tasks/) | 每个任务的任务卡（计划 + 验收 + 实施记录） | AI |
| [PROGRESS.md](PROGRESS.md) | 会话日志：每次会话做了什么、下一步是什么 | AI 每次会话结束追加 |
| [/CLAUDE.md](../CLAUDE.md) | AI 编码规则与常用命令 | AI/人 |

## 3. 任务生命周期

```
TODO ──开工──▶ DOING ──自查通过──▶ REVIEW ──人验收合并──▶ DONE
                 │                     │
                 └──遇到阻塞──▶ BLOCKED  └──验收不通过──▶ DOING
```

### 3.1 开工

1. **选任务**：人指定；或选 ROADMAP 中依赖全部 `DONE`、ID 最小的 `TODO` 任务。规模为 `L` 的先拆分。
2. **建分支**：从最新 `main` 切出 `feat/<id>-<短描述>`，如 `feat/m1-02-openai-provider`（修复用 `fix/`，纯文档 `docs/`）。
3. **写任务卡**：按 [tasks/_TEMPLATE.md](tasks/_TEMPLATE.md) 新建 `docs/tasks/<ID>.md`，写清范围、设计要点、验收标准。
4. **改状态**：ROADMAP 中该任务 → `DOING`，与任务卡一起作为分支第一个提交（`docs(tasks): plan M1-02`）。
5. **M 规模任务**：任务卡写完后先请人确认设计，再动代码。S 规模可直接开干。

### 3.2 开发

- 小步提交，每个提交可编译、测试通过。
- 先写/同步写测试：核心包逻辑必须有单元测试；外部 API 用 fixture 回放，不在测试中访问网络。
- 发现需求或架构问题：不擅自扩大范围。小问题记入任务卡"遗留问题"；大问题暂停并向人提出（必要时起草 ADR）。
- 新增第三方依赖需在任务卡中写明理由。

### 3.3 收工

1. `pnpm verify`（typecheck + lint + test）全部通过；涉及 UI 的任务实际启动应用验证。
2. 自查 diff（可运行 `/code-review`），清理调试代码。
3. 填写任务卡"实施记录"；ROADMAP → `REVIEW`；在 PROGRESS.md 追加会话记录。
4. 向人汇报：做了什么、如何验证/演示、遗留问题。

### 3.4 验收与合并

1. 人按任务卡验收标准检查（或让 AI 演示）。
2. 通过后合并到 `main`：`git merge --no-ff feat/xxx`（保留任务粒度的合并节点），ROADMAP → `DONE`。
3. 删除已合并分支。
4. 里程碑全部完成后打标签：M1 → `v0.1.0`，M2 → `v0.2.0` …，M6 → `v1.0.0`。

## 4. 提交规范（Conventional Commits）

```
<type>(<scope>): <中文或英文简述> [<任务ID>]

<可选正文：为什么这么改>
```

- `type`：`feat` `fix` `refactor` `perf` `test` `docs` `build` `ci` `chore`
- `scope`：包名或区域，如 `providers` `agent-core` `permissions` `sandbox` `pptx` `desktop` `ui` `storage` `tasks`
- 示例：`feat(providers): 实现 OpenAI 流式工具调用 [M1-02]`
- 由 commitlint 在 commit-msg 钩子中校验（M0-02 落地）。

## 5. 分支模型

- `main`：始终可构建、可运行。不直接在 `main` 上开发（仅文档类小修可例外）。
- 功能分支：一个任务一个分支，生命周期尽量短（1~2 次会话）。
- 并行开发：独立任务可用 git worktree 同时进行（如 Markdown 渲染与 PPT 引擎），注意不要两条分支改同一批文件。

## 6. 质量门禁（Definition of Done）

- [ ] 满足任务卡全部验收标准
- [ ] `pnpm verify` 通过；无新增 `any`、无 `@ts-ignore`（确需时注释原因）
- [ ] 核心包新增逻辑有单元测试；修 bug 附回归测试
- [ ] 无密钥/个人信息进入仓库
- [ ] 包边界未被破坏（packages 不依赖 electron，不反向依赖 apps）
- [ ] UI 任务：亮/暗主题截图检查，通过 [DESIGN.md](DESIGN.md) 第 6 节 UI 验收清单
- [ ] 相关文档（架构、PRD、README）已同步

## 7. 远端与 CI

当前为本地仓库。接入远端（GitHub/Gitee）后：
- 功能分支推送并开 PR，用 [.github/pull_request_template.md](../.github/pull_request_template.md)；
- CI（M0-08）在 PR 上跑 typecheck / lint / test / build；
- 合并方式保持 `--no-ff` 或 PR 的 "Create a merge commit"。

# Harness 评测集

用一组小而真实的编程任务给 HuaYe 的 agent harness（工具、提示词、循环、权限、沙箱）打分，并可选地与 Claude Code 在同一模型上做 A/B 对照。依据见 [ADR-0002 第 6 节](../docs/adr/0002-self-built-harness.md)。

> 评测会调用真实 API、产生费用，**不进 CI，也不属于 `pnpm test`**。改动 profile、系统提示词或工具描述时，请附上改动前后的评测对比。

## 运行

```bash
pnpm eval --check                         # 不调模型：校验任务清单，并确认未修改的 fixture 判定为失败
pnpm eval --list                          # 列出全部任务
pnpm eval                                 # 跑全部任务（默认 anthropic 协议、并发 2）
pnpm eval --protocol openai --concurrency 3
pnpm eval --task crlf-edit --task grep-find-bug --verbose
pnpm eval --protocol openai --concurrency 3 --repeat 3   # 每个任务跑 3 次，看 pass@3 与离散程度
pnpm eval --model deepseek-v4.1-flash --base-url https://example.com/v1
pnpm eval --engine cli                    # 改用 Claude CLI 引擎，与默认结果对比
pnpm eval --ab claude                     # 同时用 Claude Code 跑同一任务做对照
```

| 选项 | 说明 |
| --- | --- |
| `--protocol openai\|anthropic\|gemini` | 协议，默认 `anthropic` |
| `--model` / `--base-url` | 覆盖 `.env` 中的 `<PROTOCOL>_MODEL` / `<PROTOCOL>_BASE_URL` |
| `--task <id>` | 只跑指定任务，可重复 |
| `--concurrency N` | 并发数（1~16），默认 2。第三方端点容易限流，建议 2~3 |
| `--repeat N` | 每个任务重复跑 N 次（1~20），默认 1。按轮次排队（先把所有任务跑完一轮再跑下一轮），端点抖动不会集中落在某个任务上 |
| `--engine builtin\|cli` | HuaYe 用哪个引擎，默认 `builtin`（自研循环）。`cli` 用应用里的 Claude CLI 引擎跑同一套任务，权限和工具与实际使用一致；只支持 anthropic 协议，CLI 不可用时直接报错 |
| `--ab claude` | 对照组：`claude -p --output-format json --permission-mode bypassPermissions`，PATH 中没有 `claude` 时自动跳过 |
| `--thinking` | 模型支持时开启扩展思考 |
| `--keep` | 保留临时工作目录（路径写在结果 JSON 的 `workDir` 里） |
| `--verbose` | 实时打印每次工具调用和工具报错 |
| `--env-file <path>` | 默认仓库根目录 `.env`（worktree 里没有时可指向主仓库的 `.env`） |

### 密钥与端点

从仓库根目录 `.env` 读取 `<PROTOCOL>_API_KEY`、`<PROTOCOL>_BASE_URL`、`<PROTOCOL>_MODEL`（与 `pnpm test:live` 相同）。**`.env` 优先于进程环境变量**：开发机 shell 里常残留其他工具设置的 `ANTHROPIC_BASE_URL`，不能让它悄悄改掉评测端点。终端输出和结果文件里只出现协议、模型和主机名，不会出现 key。

A/B 对照时，Claude Code 子进程的 `ANTHROPIC_*` 环境变量全部被替换为同一端点、同一模型（包括后台小模型请求用的 `ANTHROPIC_SMALL_FAST_MODEL` 等）。Claude Code 只支持 Anthropic 协议：HuaYe 用其他协议时，对照组仍取 `ANTHROPIC_*` 配置，此时两边不是同一个模型，结论要打折扣。注意 Claude Code 会读取用户级 `~/.claude` 配置（如全局 CLAUDE.md），对照前最好确认那里没有会干扰任务的内容。

## 运行器做了什么

对每个任务（以及每个 agent）：

1. 把 `fixture/` 复制到系统临时目录的全新副本，并 `git init` + 提交一次（真实项目都是 git 仓库，模型常用 `git diff` 自查；没装 git 时跳过）；
2. 以与 `apps/desktop/src/main/agent-service.ts` 相同的方式装配 harness：`@huaye/providers` 的 `createProvider`、`createBuiltinTools({ files, shell })`、`createPermissionChecker`（`auto` 模式，遇到审批一律放行并计数）、`host-restricted` 沙箱执行器、`createGuardedFs`、`buildSystemPrompt`、`runAgent`。**不加任何评测专用的提示词或工具**，否则分数就不代表用户的实际体验；
3. 在 `timeoutSec` 内、最多 `maxSteps` 步跑完 agent；
4. 以副本为 cwd 运行 `judge.mjs`（环境变量经过 `sanitizeEnv` 去掉密钥），退出码 0 即成功；
5. 打印表格，写入 `evals/results/<时间戳>.json`，每次运行的完整对话写在 `evals/results/<时间戳>/<task>.<agent>.json`（`--repeat` 时为 `<task>.<agent>.r<N>.json`）。`evals/results/` 已被 git 忽略。

## 指标

| 字段 | 含义 |
| --- | --- |
| `result` | `PASS` 判定通过；`FAIL` 判定未通过；`ERR` 运行器或端点出错、模型一步都没走 |
| `end` | agent 循环结束原因：`done` 模型自己结束；`max_steps` 用完步数；`timeout` 超时；`error` 请求出错 |
| `steps` | 模型请求次数（HuaYe 为 assistant 消息数，Claude Code 为 `num_turns`）。同样通过时越少越好 |
| `in` / `out` | 总输入（含缓存读写）/ 输出 token。结果 JSON 另有 `cacheReadTokens`，可看前缀缓存是否生效 |
| `sec` | 墙钟耗时（不含判定） |
| `toolErr` | 返回 `isError` 的工具结果数。**这是 harness 护栏质量最直接的信号**：同类错误反复出现，说明工具描述或错误信息没能让模型自我纠正。详情见结果 JSON 的 `toolErrorDetails`。Claude Code 的 json 输出不含工具明细，显示为 `-` |
| `approvals` | （仅 JSON）auto 模式下仍触发审批的次数，过多说明权限规则对常见开发命令太保守 |
| `harnessRevision` | （仅 JSON）跑分时的 commit；`packages/` 有未提交改动时带 `+dirty` |

比较两次评测时，优先看成功率，其次看同样成功的任务上 `steps`、`in` 是否下降、`toolErr` 是否减少。模型输出有随机性，单个任务一次成败说明不了问题，结论应基于整体或多次运行。

### 重复运行（`--repeat N`）

快模型在简单任务上很容易满分，单次通过率分不出 harness 版本的好坏。`--repeat N` 让每个任务跑 N 次，表格改为每任务一行汇总：

| 字段 | 含义 |
| --- | --- |
| `pass` | `k/N`：N 次里通过 k 次；有运行器错误时附 `(m ERR)` |
| `end` | 结束原因及次数，如 `done×1,max_steps×1` |
| `steps` / `in` / `out` | 均值±样本标准差（只有一个值或完全一致时只显示均值） |
| `sec` / `toolErr` | 均值 |

汇总表（每个 agent 一行）：

| 字段 | 含义 |
| --- | --- |
| `pass-rate` | 按运行次数算的通过率：通过次数 / 总运行次数 |
| `pass@N` | 至少通过一次的任务数 / 任务数（能力上限） |
| `pass^N` | N 次全部通过的任务数 / 任务数（稳定性；与 pass@N 差距大说明结果靠运气） |
| `steps/run`、`in/run`、`out/run` | 每次运行的均值±标准差 |

另外按标签打印 `basic`（原有任务）与 `hard`（带 `hard` 标签的任务）两组的通过率，避免难任务的差异被简单任务的满分稀释。结果 JSON 中每条记录带 `attempt`（第几次），`perTask` 是按任务的汇总（含 min/max）。

比较两个 harness 版本时建议至少 `--repeat 3`：通过率的差异小于一两次运行时，基本就是噪声。

## 新增任务

在 `evals/tasks/<id>/` 下建立：

```
evals/tasks/<id>/
  task.json     # 任务清单（zod 校验，见下）
  fixture/      # 小型仓库，会被原样复制给 agent
  judge.mjs     # 判定脚本：cwd 为副本目录，退出码 0 表示成功
```

`task.json`：

```json
{
  "id": "<id，与目录名一致，小写字母/数字/连字符>",
  "title": "一句话标题",
  "prompt": "发给 agent 的任务描述（中英文均可）",
  "timeoutSec": 300,
  "maxSteps": 25,
  "tags": ["refactor"]
}
```

编写要点：

- **fixture 用纯 Node.js**（ESM，测试用 `node:test` / `node:assert`），不依赖 `npm install`，保证任何机器上都能直接跑。
- **判定不要只信 fixture 里的测试**：模型可能改测试“刷”通过。`judge.mjs` 留在任务目录、不会复制给模型，应在里面直接 import 副本里的模块做隐藏断言，必要时与原始 fixture 比较（例如“只改了一行”“测试文件未被修改”）。公共工具在 [`judge-utils.mjs`](judge-utils.mjs)：`importWork`、`readWork`、`readOriginal`、`runNodeTests`、`check`、`checkEqual`、`fail`、`pass` 等。
- 判定失败时用 `fail('原因')` 输出清楚的期望值与实际值，结果 JSON 会保存这段输出，方便判断是模型做错了还是任务描述有歧义。
- 提示词描述“要什么”，不要暗示“怎么做”（例如不要提示用 grep 或 offset），否则测不出 harness 的差异。
- 用来拉开区分度的难任务加上 `hard` 标签，报告会单独统计这一组。参考解法自己在仓库外验证即可，不要提交。
- 加完运行 `pnpm eval --check`：未修改的 fixture 必须判定为**失败**；再自己按正确做法改一遍副本，确认判定**通过**。
- fixture 会被 ESLint 忽略（里面本来就有故意留下的 bug）。需要保留特殊换行的文件，记得在 `.gitattributes` 中设为 `-text`（参考 `crlf-edit`）。

## 当前任务

| id | 考察点 |
| --- | --- |
| `fix-failing-test` | 跑测试 → 定位 → 只改源码 |
| `implement-from-spec` | 读规格文档，实现带边界条件的函数（隐藏用例） |
| `refactor-extract-module` | 跨 3 个文件抽取重复函数 |
| `grep-find-bug` | 根据报错信息搜索定位根因（不在报错的那一层） |
| `add-cli-flag` | 给 CLI 加参数且不破坏原有输出 |
| `rename-symbol` | 全局重命名，避开名字相近的其他符号 |
| `crlf-edit` | 编辑 CRLF 换行的文件，不破坏换行风格 |
| `large-file-partial` | 3000 行的大文件中只改一行（需要分段读取或搜索） |
| `run-command-output` | 运行命令并把输出中的值写入文件 |
| `json-config-edit` | 修改 JSON 配置并保持格式（含重复的 `"port": 8080`） |
| `new-module-with-tests` | 新建模块 + 测试，遵循已有代码风格 |
| `ambiguous-duplicate` | 同一行在文件中出现 4 次，只改其中一处 |

以下任务带 `hard` 标签，用来拉开区分度（多步排查、跨文件、需要细读文档或克制改动范围）：

| id | 考察点 |
| --- | --- |
| `trace-root-cause` | 堆栈指向渲染层，真正的 bug 在 CSV 解析（引号、CRLF、空行）、地区归一化和未知地区处理三处；用默认值掩盖会被判失败；隐藏用例还覆盖 FORMAT.md 里有、样例数据里没有的规则（换列序、未加引号字段原样保留） |
| `follow-conventions` | 加限流功能，必须遵守 `docs/CONVENTIONS.md`：错误类单独文件 + 登记 registry + 可从 JSON 重建、配置 schema、中间件顺序、注入时钟、补文档 |
| `flaky-queue` | 异步任务队列的偶发失败：失败任务不释放并发槽、`onIdle` 提前触发、`map` 顺序、emitter 在遍历中移除监听器；判定用固定种子反复压测 |
| `migrate-http-client` | 10 个服务文件从 `fetchJson` 迁移到 `request()`（返回值形状、`statusCode`→`status`、`body`→`data`、`raw`→`responseType`），注释/埋点字符串/同名缓存方法/`fetchJsonp` 必须保持不变 |
| `optimize-hot-path` | 三处 O(n²)（去重、分会话、排行），20 万条数据限时；输出须与原实现逐字节一致（相同时间戳、并列排序、不修改输入） |
| `config-v3-loader` | 约 300 行的格式文档 + 现有 v1/v2 代码，实现 v3；文档末尾的勘误推翻了正文里的两条规则，另有深合并、数组替换、弃用警告等细节 |
| `multi-bug-tests` | 一个导入错误让 3 个测试文件全部挂掉，修好后才露出解析、格式化、取整等 5 处 bug；需要反复跑测试迭代。另有 3 处只写在 README、可见测试不覆盖的行为（重复单位、负数时钟、1 天边界），只把测试修绿不算完成 |
| `minimal-change` | 给 `stats` 加 `--json`；仓库里有一个与任务无关、且很容易修的失败测试，顺手修改即判失败（范围纪律） |

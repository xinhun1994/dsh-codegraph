# dsh-codegraph

把本机 [CodeGraph](https://www.npmjs.com/package/@colbymchenry/codegraph) 接进 DSH。它同时做两件事：

1. **按会话项目挂工具**：读会话工作目录 → 向上定位 `.codegraph/` 索引 → 为该项目起一个受 DSH 托管的 `codegraph serve --mcp` 子进程，把它的 MCP 工具以 `mcp__codegraph__<tool>` 注册到**该会话的 agent scope**，并把上游 `initialize.instructions` 注入该会话的系统提示词。目录里没有索引的会话看不到这些工具。
<!-- @AI-Begin gA1h6 20261216 Claude Code -->
2. **侧栏面板**：查看索引状态、搜索符号、下钻 callers / callees / impact / node，执行增量 `sync`、全量 `index`、首次 `init`，切换项目，管理 Agent 工具挂载（把 CodeGraph MCP 挂载/卸载到本机 Claude Code、Cursor、Codex CLI 等工具的用户级全局配置），查看 per-agent 工具挂载台账、提示词开关、CLI 重新探测与取消进行中的命令。
<!-- @AI-End gA1h6 20261216 Claude Code -->
<!-- @AI-Begin XUDTr 20261215 Claude Code -->
3. **会话头部入口**：会话头部提供「CodeGraph」按钮，点击后跳转到当前会话所属工程的 CodeGraph 主面板（`main` 面板 key = `codegraph`）。
<!-- @AI-End XUDTr 20261215 Claude Code -->
4. **插件版本区**：面板页脚展示本插件的本地版本与 GitHub Release 最新版本，有新版本时提供一键升级；检测与升级复用 `dsh-plugin-groups` 的版本中心同源路由，路由不可用时降级提示「版本中心未启用」。
5. **CodeGraph CLI 版本区**：面板顶部拉取 npm 上的最新 CodeGraph 版本并与本机 CLI 版本比较；有新版可点击「更新」，本机没有 CodeGraph 时可点击「安装」（`npm install -g @colbymchenry/codegraph@<version|latest>`），完成后自动重新探测并校验实际生效版本。普通布局更新走 `codegraph upgrade <version>`；Windows 独立安装包改为下载校验后整目录原子切换，避免运行中的 MCP 服务锁定 `codegraph-kernel.node` 时 Copy-Item 覆盖失败并留下半更新目录。

## 为什么需要它

CodeGraph 的 MCP 服务只能从**自身进程 cwd** 推断「当前项目」，而 DSH 插件配置是 profile 级（全局）。写死一个 cwd 后，换项目就会静默查询错误的仓库。本插件因此：

- 每个项目根一个子进程，进程 cwd 就是项目根，查询不需要额外参数；
- 工具注册在 `agent.ctx` 上，模型工具列表按会话 scope 组装，新旧仓库不会并存；
- 子进程一律走 `ctx.subprocess`，插件 disabled 或宿主退出后不会残留。

它与 `@hyzyn/dsh-codegraph` 的关键区别：**不改写** `~/.dsh/cordis.patch.yml`，也不依赖 `@deepseek-ai/dsh-mcp-client`；MCP 行由本插件在自己的 agent scope 里直接托管。

## 安装

```bash
dsh plugin --profile <profile> add link:<本目录>
```

宿主需要能解析 peer 依赖 `@deepseek-ai/schemastery`（DSH 自带）。本包不安装任何运行时依赖。

## 配置

行配置（profile 补丁里按 `id: codegraph` 覆盖）：

| 键 | 默认值 | 说明 |
| --- | --- | --- |
| `enabled` | `true` | 总开关；关闭后不启动子进程、不挂载工具 |
| `serverName` | `codegraph` | 工具命名空间，公开名 `mcp__<serverName>__<tool>` |
| `command` | `codegraph` | 命令名或绝对路径，见下节「CLI 解析」 |
| `mcpArgs` | `['serve','--mcp']` | 拉起 MCP 服务的参数 |
| `toolCallTimeoutMs` | `60000` | 单次 MCP 工具调用超时 |
| `connectTimeoutMs` | `5000` | MCP 握手超时 |
| `cliTimeoutMs` | `60000` | 查询类 CLI 超时；`0` = 不限时 |
| `indexTimeoutMs` | `600000` | 索引类 CLI（sync/index/init）超时；`0` = 不限时 |
| `watchIntervalMs` | `2000` | 无索引会话的重新探测间隔；`0` = 每条消息都探测 |
| `injectInstructions` | `true` | 是否注入 `initialize.instructions` |
| `maxInstructionBytes` | `32768` | 注入指引的字节上限；超限只跳过注入 |
| `announceToAgent` | `true` | 公告段初始开关（settings.json 同名键优先） |
| `usageGuidance` | `true` | 使用指引段初始开关（settings.json 同名键优先） |
<!-- @AI-Begin Ta1s1 20261217 Claude Code -->
| `trustedAddresses` | `[]` | 面板路由额外放行的来源地址数组，支持精确 IPv4/IPv6 与 IPv4 CIDR（如 `100.73.254.60`、`100.64.0.0/10`）；`[]` 时只认本机回环 |
<!-- @AI-End Ta1s1 20261217 Claude Code -->

运行期设置存 `<DSH_HOME>/dsh-codegraph/settings.json`（`DSH_HOME` 缺省 `~/.dsh`），字段 `announceToAgent` / `usageGuidance` / `defaultPath` / `recentPaths`。原子写入；文件损坏时备份为 `.bak` 并回落默认值。

## CLI 解析（Windows 重点）

`command` 按以下顺序解析，结果在 `/settings` 的 `cli.layout` 里如实上报：

1. 绝对路径且不是 `.cmd` / `.bat` → `native`，直接执行；
2. 绝对路径是 `.cmd` / `.bat`，或 PATH 解析结果是 shim：
   - **独立安装布局**：`<root>\bin\codegraph.cmd` + `<root>\node.exe` + `<root>\lib\dist\bin\codegraph.js` → `node-entry`；
   - **npm 全局布局**：`<prefix>\node_modules\@colbymchenry\codegraph\node_modules\@colbymchenry\codegraph-<platform>-<arch>` 下的 `node.exe` + 入口 → `node-entry`；
   - 都不成立 → `cmd-shell`（`cmd.exe /d /s /c "<命令>"`）；
3. POSIX 普通可执行文件 → 直接执行（`path`）。

`node-entry` 让 DSH 的 terminate 直接命中真实 Node 进程，而不是 cmd.exe 壳。

## HTTP 路由

前缀 `/api/dsh-codegraph`。默认仅本机回环 + 同源<!-- @AI-Begin Ta1s2 20261217 Claude Code -->（配置 `trustedAddresses` 后可额外放行指定地址 / IPv4 CIDR，非回环 Host 仅在来源命中白名单时放行，`sec-fetch-site: cross-site` 仍拒绝）<!-- @AI-End Ta1s2 20261217 Claude Code -->；JSON 请求体上限 64KB；POST 的 `Content-Type` 必须是 `application/json`；畸形 body 一律 400。

<!-- @AI-Begin Ta1s3 20261217 Claude Code -->
### 非回环访问（Tailscale / 局域网）

面板路由默认只接受本机回环来源（`127.0.0.1` / `::1`）。当 DSH Web 通过 Tailscale 或局域网地址
（如 `100.73.254.60:3080`）访问时，`/api/dsh-codegraph/*` 会返回 403「仅允许本机回环访问（127.0.0.1 / localhost）」。
在 `cordis.patch.yml` 的配置里把来源地址加入 `trustedAddresses` 即可放行（默认 `[]`，未配置时行为与旧版一致）：

```yaml
config:
  trustedAddresses:
    - '100.73.254.60'     # 精确 IPv4（Tailscale 地址）
    - '100.64.0.0/10'     # IPv4 CIDR
    - 'fd7a:115c:a1e0::1' # 精确 IPv6
```

- 支持精确 IPv4 / IPv6（大小写不敏感，`::ffff:` 映射地址会归一化）与 IPv4 CIDR；IPv6 只支持精确地址；
- 非法或空规则会被忽略，不会放宽边界；
- `sec-fetch-site: cross-site` 仍一律拒绝，即使来源地址已放行；
- 不读取 `X-Forwarded-For`（该头可伪造），走反向代理时需放行代理地址。
<!-- @AI-End Ta1s3 20261217 Claude Code -->

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/health` | 版本、挂载数、CLI 是否可用、uptime |
| GET | `/status?path=` | 索引状态 + `status --json` 原样 + 过期信号 + CLI + 挂载 |
| GET | `/query?q=&path=&limit=&kind=` | 符号搜索 |
| GET | `/callers?symbol=&path=&limit=` | 调用者 |
| GET | `/callees?symbol=&path=&limit=` | 被调用者 |
| GET | `/impact?symbol=&path=&depth=` | 影响面 |
| GET | `/node?name=&path=&file=&offset=&limit=` | 符号/文件详情（markdown） |
| POST | `/sync` | 增量同步 `{ path }` |
| POST | `/index` | 全量重建 `{ path, force? }` |
| POST | `/init` | 首次初始化 `{ path }`；已有索引 → 409 |
| GET | `/projects?recent=` | 项目候选（挂载 / 默认 / 最近） |
<!-- @AI-Begin hB4i9 20261216 Claude Code -->
| GET | `/agents?path=` | per-agent 挂载台账 + 顶层 `agentTools`（可用 Agent 工具及挂载状态） |
| POST | `/agents` | 管理 Agent 工具挂载/卸载 `{ id, action: 'mount' \| 'unmount', path? }` |
<!-- @AI-End hB4i9 20261216 Claude Code -->
| GET | `/settings` | 生效配置 + 设置 + CLI 探测 + 生效路径 |
| POST | `/settings` | 改开关与默认项目 `{ announceToAgent?, usageGuidance?, defaultPath? }` |
| POST | `/reprobe` | 重新跑 `<command> --version` |
| POST | `/cancel` | 取消进行中的 CLI `{ path? }`（`{}` = 全部） |
| GET | `/version?force=1` | 本机 CodeGraph CLI 版本与 npm 最新版本对比；`force=1` 绕过 5 分钟内存缓存 |
| POST | `/version` | 手动安装或更新 CodeGraph CLI，body `{ action: 'install' \| 'update', version? }` |
| GET | `/diagnose?path=` | 纯文本诊断报告（不含凭据） |
| GET | `/graph?path=&level=&focus=&depth=&kinds=&edgeKinds=&includeContains=&limit=` | 代码图谱（只读索引库，见下节） |

`path` 省略时按「`query.path` → `settings.defaultPath` → 第一个已挂载项目根」解析；给定时必须是已存在的目录。索引判定与项目根统一走 `locateIndex()`（向上找第一个带 `*.db` 的 `.codegraph/`，到 git 根为止），因此 monorepo 子目录会归并到索引根。CLI 不可用时，`/status` 仍返回 `ok:true`（索引状态来自文件系统），需要 CLI 的路由返回 `200 { ok:false }` 供面板渲染错误条。
<!-- @AI-Begin iC7j3 20261216 Claude Code -->
`GET /agents` 顶层 `agentTools` 列出本机可用的 Agent 工具（Claude Code、Cursor、Codex CLI、opencode、Hermes Agent、Gemini CLI、Antigravity IDE、Kiro，以及内置的 DSH）及其 CodeGraph MCP 挂载状态；原有 `mounts`、`liveAgents`、`registry` 等字段语义不变。

`POST /agents` 的 body 为 `{ id, action: 'mount' | 'unmount', path? }`，内部调用 `codegraph install --target <id> --location global --yes` 或 `codegraph uninstall --target <id> --location global --yes --keep-cli`，挂载作用域为该 Agent 的用户级（全局）配置。DSH 由本插件随会话自动挂载，是内置条目，不支持手动挂载/卸载；CLI 不可用或执行失败时返回 `200 { ok:false }`。
<!-- @AI-End iC7j3 20261216 Claude Code -->

### CodeGraph CLI 安装与更新

- `GET /version` 先重新探测本机 `codegraph --version`，同时用 Node 内建 `fetch` 查询 `https://registry.npmjs.org/@colbymchenry/codegraph/latest`；registry 查询结果缓存 5 分钟（失败不缓存），查询失败仍返回 `ok:true` 并带 `error`，面板保留本机版本显示。
- `POST /version` 已安装时先探测布局：Windows 独立安装包（`<installDir>\current\bin\codegraph.cmd`）下载 `https://github.com/colbymchenry/codegraph/releases/download/v<version>/codegraph-win32-<arch>.zip`，在临时目录解压并校验包版本后，将原 `current` 整目录改名为 `current.old-<随机>` 备份，再把新目录移入 `current` 并用新 `codegraph.cmd --version` 冒烟；冒烟失败自动把备份改回 `current`。这不会覆盖运行中进程正在使用的 `node.exe` / `codegraph-kernel.node`，旧进程继续持有已改名的备份目录；成功后的 `current.old-<随机>` 可在重启 DSH 后删除。其它布局仍执行 `codegraph upgrade <version>`（不传 `version` 时先查 npm 最新版）；未安装时执行 `npm install -g @colbymchenry/codegraph@<version|latest>`（Windows 经 `cmd.exe /d /s /c` 启动 `npm.cmd`）。
- 安装或更新完成后重新探测 CLI；若命令成功但实际解析到的版本仍低于目标版本（例如 PATH 上被另一份旧安装遮蔽），返回 `200 { ok:false }` 并提示旧版本，不误报成功。
- 执行超时复用 `indexTimeoutMs`（默认 600000ms）；同一插件实例同时只允许一个安装/更新任务。

## 代码图谱

`GET /api/dsh-codegraph/graph` 给面板的「图谱」页签供数。它**不经过 CLI**：codegraph 没有图谱导出子命令（`--help` 已实测），因此改为用 `node:sqlite` **只读**打开 `<项目根>/.codegraph/codegraph.db`（`readOnly: true` + `PRAGMA busy_timeout = 3000`，`finally` 里关闭），不写入任何文件。

三种 level：

| level | 节点 | 边 | 用途 |
| --- | --- | --- | --- |
| `files`（默认） | `files` 表里的全部文件，节点 id 与 `file` 都是相对路径 | 符号级边按两端 `file_path` 聚合；同文件自环丢弃，同 `(s,t,kind)` 合并并累加 `weight` | 仓库级总览 |
| `symbols` | `nodes` 中 `kind NOT IN ('file','import')` | 两端都在节点集合内的边，重复边合并计权 | 符号关系 |
| `focus` | `focus` 命中的种子（name → file_path → id 逐级兜底）+ `depth` 跳无向邻域 | 邻域诱导子图，保留原始方向 | 从某个符号/文件出发 |

参数：`focus`（`level=focus` 必填，否则 400）、`depth`（1–3，默认 1）、`kinds` / `edgeKinds`（逗号分隔白名单）、`includeContains`（`1`/`true`，默认关；默认边类型已排除 `contains`）、`limit`（100–4000，默认 symbols/focus 1200、files 2000）。非法值一律 400 并点名参数；`focus` 找不到返回 404。

预算与降级（都会写进响应里的 `budget`）：

1. `symbols` 节点数超过 `limit` → 自动聚合到 `files` 级，`budget.degraded = "symbols→files"`；
2. `files` / `focus` 节点数超过 `limit` → 按度数保留前 `limit` 个，`budget.truncated = true`（focus 的种子优先保留）；
3. 边数超过 `limit × 8`（且不超过 32000）→ 按权重截断；
4. 响应序列化后超过 4MB → 先减半砍边、再按 80% 砍节点，并在 `reason` 追加说明。

硬上限：节点 ≤ 4000、边 ≤ 32000。索引缺失、表结构不完整、库被锁或宿主没有 `node:sqlite` 时返回 `200 { ok:false, error, hint }`，不抛错，插件与面板照常工作。

## 系统提示词

注册在 `agent.ctx` 上，三段：

| section | 条件 |
| --- | --- |
| `plugin:dsh-codegraph` | `settings.announceToAgent`（与 CLI 探测无关） |
| `plugin:dsh-codegraph:usage` | `settings.usageGuidance` 且本会话已挂载工具 且 CLI 探测可用 |
| `mcp:<serverName>` | `injectInstructions` 且上游 `instructions` 非空且未超 `maxInstructionBytes` |

排序位取 `systemPrompt.getSectionOrder('MCP_SERVERS')` 及其 `-2` / `-1`，缺失时回落 150 / 151 / 152。所有注入失败只 warn/debug 后跳过。

## 测试

```bash
cd dsh-codegraph
node --check index.js && for f in lib/*.js; do node --check "$f"; done
node test/locate.test.mjs && node test/resolve.test.mjs && node test/cli.test.mjs && node test/contract.test.mjs && node test/http.test.mjs
```

测试不启动真实子进程（`cli.test.mjs` 用假 `subprocess`），也不依赖真实 `~/.dsh`（临时目录，测完删除）。

## 本版不做

`affected` / `explore` / `context` / `files` / `uninit` / `unlock` / `telemetry` / 采纳率 / 会话跟随。也不处理任何凭据。

## 许可与归属

MIT。部分代码改编自 [dsh-codegraph-project](https://github.com/daimingxing/dsh-codegraph-project) 0.2.0（MIT），原文见 `NOTICE`。

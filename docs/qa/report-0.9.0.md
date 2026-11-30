# 独立 QA 报告 — dsh-code-editor 0.9.0（task-9 全功能黑盒测试）

- 任务：对 0.9.0（对话框 / 刷新与 SSE / 工具栏入口 / 双层对齐 / 测试不假通过 / 标签右键菜单）与整个插件做一次独立黑盒测试。
- 验收人：tester3（独立测试智能体，未参与实现）。
- 日期：2026-11-30 10:41–11:2x（Asia/Shanghai）。
- **结论：冻结版 `client.js`（sha256 `25bc8bfe…`）四条命令全绿、独立 Host 探针 107/107 PASS；测试期间在上一冻结版 `e9b0d423…` 上发现并已由 Lead 修复 1 个 P0（面板整体无法渲染的 TDZ 崩溃）；另有 1 个中危客户端缺陷 D-1（手输解释器三处显示不一致）与 5 个观察项，均未改源码。**
- 新增测试：客户端 **48 条**（`scripts/test-client.mjs`，271 → **319**）；独立 Host 探针 **107 条**（`docs/qa/probe-0.9.0.mjs`，真实 HTTP）。

---

## 1. 环境与被测对象

| 项 | 值 |
|---|---|
| 仓库 | `D:\workspace_ai\dsh-test\dsh-code-editor` |
| Git HEAD | `d98e216`（main）＋**未提交**工作区改动 |
| 被测文件（冻结） | `client.js` sha256 **`25bc8bfe7e0bb67555eaeafa601621d69ee59446de5d04971d081df26891bcd2`**（Lead 于 11:0x 冻结）；`lib/exec.js` `ceab7dbb…`、`lib/routes.js` `6895e7b6…`、`lib/tests.js` `8995797d…`、`README.md` `ef1f8304…` |
| 本报告新增/修改 | `scripts/test-client.mjs`（仅测试设施与用例）、`docs/qa/probe-0.9.0.mjs`、`docs/qa/logs-0.9.0/*`、本报告；**未改** `client.js` / `lib/**` / `README.md` / `package.json` / `scripts/verify.mjs` / `verify-live.mjs` / `test-host-entry.mjs` |
| package.json version | **0.8.1**（README 变更日志已写 0.9.0；版本号未随批更新，见 O-5，不在本任务写入范围） |
| Node / OS | v24.22.3 / Windows 11 家庭中文版 10.0.26300 |
| Python（插件 detected） | `D:\software\anaconda3\envs\deepseek-ocr2\python.exe` 3.12.9；**未安装 pytest**（`ModuleNotFoundError: No module named 'pytest'`） |
| ruff | 0.17.6（插件独立工具环境/PATH 探测可用；探针 lint/format/quickfix 均通过） |
| 运行中的 DSH 网关 | `http://127.0.0.1:54288` 在线，但**进程内插件是旧代码**：`POST /tests/run-all → 405`（新路由未注册）。因此本轮 Host 证据来自「按加载器方式 `apply()` ＋ 真实 loopback HTTP」的独立进程，而非该网关（见 §6 盲区）。 |

> 说明：任务板原写 `report-0.8.2.md`，而 Lead 明确要求 0.9.0（README 变更日志也以 0.9.0 记录本批），故主报告为 `report-0.9.0.md`，另留 `report-0.8.2.md` 指路。

---

## 2. 命令与数字

| 命令 | 起始基线（10:41 快照） | **最终（冻结版 25bc8bfe）** | 说明 |
|---|---|---|---|
| `node scripts/check-files.mjs` | PASS 7 / FAIL 0 | **PASS 7 / FAIL 0** | 无 BOM、JSON 可解析、manifest、入口 |
| `node scripts/verify.mjs` | PASS 166 / FAIL 0 / SKIP 1 | **PASS 166 / FAIL 0 / SKIP 1** | SKIP = 真实网关检查（无新鲜网关） |
| `node scripts/test-client.mjs` | PASS 271 / FAIL 0 | **PASS 319 / FAIL 0** | +48 条本轮新增（见 §4） |
| `node scripts/test-host-entry.mjs` | PASS 7 / FAIL 0 | **PASS 7 / FAIL 0** | 22 条路由注册/释放 |
| `node docs/qa/probe-0.9.0.mjs`（本轮新增，独立真实 HTTP） | — | **PASS 107 / FAIL 0 / SKIP 0** | 退出码 0 |

原始输出：`docs/qa/logs-0.9.0/`（`check-files.log`、`verify.log`、`test-client.log`、`test-host-entry.log`、`probe-0.9.0.log`）。

复现：

```powershell
cd D:\workspace_ai\dsh-test\dsh-code-editor
node scripts/check-files.mjs
node scripts/verify.mjs
node scripts/test-client.mjs
node scripts/test-host-entry.mjs
node docs/qa/probe-0.9.0.mjs
```

---

## 3. 功能矩阵（实际执行，不只看代码）

证据记号：`C:`＝`scripts/test-client.mjs` 的检查名（无头渲染桩驱动）；`P:`＝`docs/qa/probe-0.9.0.mjs` 的检查名（真实 HTTP）；`V:`＝`verify.mjs` 基线数字（作为交叉参考，不作为独立验收依据）；`L:`＝Lead 用真实 Windows Chromium 复现页得到的结论（引用，非本轮独立复现）。

### 3.1 会话与根目录

| 功能 | 操作 | 预期 | 实际 | 结论 |
|---|---|---|---|---|
| 默认 cwd | 打开面板 / `GET /info` | 从会话 cwd 起始，`/info` 给可用的 `defaultRoot` | 面板向 `/tree` 请求 `root=/tmp/work`；`/info` 无参返回存在的绝对 `defaultRoot` | PASS `C:tree requested the session folder`、`P:root: /info without root…` |
| 切换绝对路径 | 顶部输入 `/bad/root` 回车 | 树报错可读，不崩 | 显示「请选择一个存在的绝对路径」 | PASS `C:root: an invalid absolute root reports a readable error…`、`P:root: a relative root is rejected` |
| 非法 root | `GET /info?root=relative` / 不存在路径 | 返回 `valid:false` / 400 `invalid-root` | 与预期一致 | PASS `P:root: a relative root is rejected`、`P:security: a non-absolute root is 400 invalid-root` |
| 恢复会话目录 | 点「会话目录」 | 回到 cwd，标签按 root 切换清空 | 0 个标签，`/tree` 请求 `root=/tmp/work` | PASS `C:root: the session-folder button restores…` |
| 刷新 | 工具栏「刷新」 | 重列根与所有已展开目录，保留展开 | 见 §3.2 刷新行 | PASS |
| 快速打开 | `Ctrl/Cmd+P` 与工具栏「快速打开」 | 两种入口打开同一浮层 | 占位符与结果行数一致（19 行） | PASS `C:quick open: the toolbar button and Ctrl/Cmd+P open the same overlay` |
| `/info` 方法 | POST `/info` | 405 | 405 `method-not-allowed` | PASS `P:root: /info is GET-only` |

### 3.2 文件树

| 功能 | 操作 | 预期 | 实际 | 结论 |
|---|---|---|---|---|
| 列目录 | `GET /tree` | 目录优先、`{name,path,kind}` | 目录在前、字段齐全 | PASS `P:tree: folders sort before files` |
| 展开/折叠 | 点目录行 | 展开列子项；折叠不删缓存 | 展开后出现 `src/app.js`；`aria-expanded` 正确 | PASS `C:expanding a folder lists its files`、`C:refresh: …collapsed folder is not re-listed` |
| 新建文件夹（嵌套） | 行内 ⊞ 或工具栏，输入 `nested/deep` | 单次 `/mkdir` 相对路径，逐段创建 | `src_renamed/nested/deep` 一次提交并展开 | PASS `C:adversarial: a nested folder name is posted as one relative path`、`P:mkdir: creates missing parents along the path` |
| 新建文件 | 行内 ＋ / 工具栏，输入名字 | 创建并打开标签 | `/file {create:true}`，标签出现 | PASS `C:tree: new file posts a create to /file`、`C:header: new file posts a create…` |
| 重命名（文件/目录、标签跟随） | 行内 ✎ 输入新名 | `/rename`；打开标签 path 跟随；含 `/` 拒绝 | 目录重命名迁移全部嵌套标签；`/` 报「重命名只能填写文件名」 | PASS `C:adversarial: renaming a folder moves every nested open tab path`、`C:rename: a slash…rejected`、`P:rename: moves the file…` |
| 非法名 / 尾随空格 | `mkdir trail ` / `delete victim.txt ` / `rename to 'trimmed.txt '` | 400 `invalid-request`，不静默 trim | 三者均 400 且无副作用 | PASS `P:mkdir: a trailing space is 400…`、`P:delete: a trailing space is refused…`、`P:rename: a trailing space…` |
| 删除（文件/空目录/非空目录/取消） | 行内 ✕ + 确认框 | 文件/空目录直接删；非空 409 后二次确认；取消不发请求 | 与预期一致 | PASS `C:tree: delete asks for confirmation first`、`C:tree: a non-empty folder asks a second time…`、`C:tree: cancelling the delete confirmation never calls the host`、`P:delete: a non-empty folder is 409…` |
| 刷新保留展开 | 展开两级后点「刷新」 | 根＋所有展开目录逐一重列；展开状态保留 | 计数 `16/8/1 → 18/9/2`，`aria-expanded` 全 true | PASS `C:refresh: every expanded folder is re-listed…`、`C:refresh: every expansion level survives…` |
| SSE 新文件 | 改动流推两帧 create（新文件） | 300ms 去抖后自动刷新，新文件出现在已展开目录，不重置展开 | 新行 `docs_from_header/agent.txt` 出现，两级展开仍在；每目录只重载一次（根因 `['', ...expanded]` 会重根两次，见 O-1） | PASS `C:sse: a new file appears…`、`C:sse: a change burst is debounced…`、`P:watch: a file change is pushed as a JSON frame` |
| 树接口边界 | 越界 `../`、把文件当目录、POST | 403/400/405 | 与预期一致 | PASS `P:tree: a parent traversal is refused` 等 |

### 3.3 编辑 / 保存 / 冲突 / 查看方式

| 功能 | 操作 | 预期 | 实际 | 结论 |
|---|---|---|---|---|
| 打开/高亮 | 点文件 | textarea＋语法高亮＋行号＋标签 | 与预期一致 | PASS `C:opening a file shows an editor`、`C:syntax highlighting marks keywords` |
| 保存 `Ctrl/Cmd+S` | 改缓冲区后保存 | POST `/file`，脏标记清除 | 保存内容与缓冲区一致 | PASS `C:command palette runs the picked command (save)`、`P:save: a matching mtime saves atomically` |
| stale 冲突 | 磁盘 mtime 变后保存 | 409 `stale` + 差异/重载/强制保存入口 | 横幅出现「查看差异/重新加载/强制保存」 | PASS `C:dirty tab flags a disk change with a diff action`、`P:save: a stale mtime is 409 stale…` |
| 强制保存 | 冲突横幅「强制保存」 | `expectedMtimeMs:0` 覆盖并保存 | 覆盖成功 | PASS `P:save: expectedMtimeMs 0 forces the write`（客户端入口在既有基线用例中覆盖） |
| 跟随打开 | SSE `change` | 未打开文件自动打开；脏标签标 stale | `extra.py` 自动打开；`script.py` 脏标签出现差异按钮 | PASS `C:follow-along opens a changed file` |
| 差异视图 | 点「查看差异」 | 行级 add/del | 与预期一致 | PASS `C:diff marks added and removed lines` |
| 查看方式 | 标签 ⌄ | Markdown 三档；非 MD 两档 | 与预期一致 | PASS `C:mode menu lists three choices for Markdown`、`C:non-markdown tabs offer two modes` |
| 快速打开结果 | Ctrl+P 输入 | 过滤并 Enter 打开 | 与预期一致 | PASS `C:header: clicking quick open…`、`P:search: quick open finds files by name` |

### 3.4 查找替换

| 功能 | 操作 | 预期 | 实际 | 结论 |
|---|---|---|---|---|
| 打开/计数 | `Ctrl+F` 输入 | `1/3` 起的计数 | 与预期一致 | PASS `C:find: the match count is shown as 1/3` |
| 三开关 | Aa / W / .* | 各自重新匹配 | `Aa → 1/2`；`W → 0/0`；`.* → 1/1` | PASS `C:find: the Aa toggle…`、`C:find: the W toggle…`、`C:find: the .* toggle…` |
| F3 / Shift+F3 | 关闭后按 F3 | 重开并前进/后退 | `1/3 → 2/3 → 1/3` | PASS `C:find: F3 reopens the bar on the next match` |
| Ctrl+H | 快捷键 | 打开并聚焦替换框 | `data-focus-target=replace` | PASS `C:find: Ctrl/Cmd+H opens the bar with the replace box focused` |
| 替换/全部替换 | 点按钮 | 只改缓冲区（dirty），全部替换无残留 | 与预期一致；>10000 拒绝并提示 | PASS `C:find: replace rewrites only the current match…`、`C:find: replace-all refuses above the limit…` |
| 非法正则 | 打开 `.*` 输入 `[` | 提示且 0/0，不崩 | 显示「正则表达式无效」 | PASS `C:adversarial: an invalid regex shows a visible hint…` |
| 查找条中 F5 | 查找条打开按 F5 | 仍运行 | 运行请求 +1 | PASS `C:find: F5 still runs the file while the find bar is open` |
| 搜索高亮 | 打开 `find.txt` 查询 | 选中匹配并跳定位 | 与预期一致 | PASS（基线用例，见 `test-client.log`） |

### 3.5 工作区搜索

| 功能 | 操作 | 预期 | 实际 | 结论 |
|---|---|---|---|---|
| 快捷键 vs 按钮 | `Ctrl+Shift+F` / 工具栏「搜索」 | 同一面板（占位符/提示/aria-pressed 一致） | 签名完全一致 | PASS `C:search: the toolbar button and Ctrl/Cmd+Shift+F open the same panel` |
| 去抖 | 连续输入 | 只发一次 `/grep` | 无头桩中 4 次输入 → 1 次请求 | PASS `C:adversarial: a typing burst is debounced into one /grep request` |
| Aa/W | 点开关 | 重新请求并带参 | 与预期一致 | PASS `C:search: toggling Aa re-requests…` |
| 分组/跳转/truncated/空查询/Esc | 各类结果 | 分组、点击跳转、截断提示、空查询不请求 | 与预期一致 | PASS `C:search: results are grouped by file path` 等（基线 6 条） |
| 宿主侧搜索 | `/grep` | 大小写/整词/跳过目录/1000 上限 truncated | 与预期一致 | PASS `P:grep: …`（6 条） |

### 3.6 命令面板 / 大纲 / F12

| 功能 | 操作 | 预期 | 实际 | 结论 |
|---|---|---|---|---|
| 打开/过滤/方向键/执行/Esc | `Ctrl+Shift+P` | 16 条命令、过滤、↑↓+Enter 执行保存、Esc 关闭 | 与预期一致 | PASS `C:command palette filters by the typed text`、`C:command palette runs the picked command (save)` |
| 无标签时禁用 | 无活动标签打开面板 | 标签相关命令 disabled | 10 条依赖标签命令全 disabled；3 条安全命令可用 | PASS `C:adversarial: every tab-dependent palette command is disabled…` |
| 大纲 | 打开 `module.py` 点「大纲」 | class/function/method 层级、缩进、点击跳行 | 3 行、kind 正确、缩进递增、跳到第 8 行 | PASS `C:outline keeps class, function and method kinds apart`、`C:outline jumps to the symbol line` |
| F12 | 同文件/跨文件/未知/非 Python/无标识符 | 分别跳转或给出提示 | 与预期一致 | PASS `C:F12 sends the identifier under the cursor`、`C:F12 opens the file that holds the definition`、`C:F12 reports an unknown symbol…` |
| Host symbols/definition | 真实 HTTP | AST 结果、docstring 不误判、跨文件 scope=workspace | 与预期一致 | PASS `P:symbols: …`（4 条）、`P:definition: …`（4 条） |

### 3.7 Python：解释器、运行、launch

| 功能 | 操作 | 预期 | 实际 | 结论 |
|---|---|---|---|---|
| 解释器列表分组 | 点状态栏 🐍 | 工作区/Conda/uv/全局/Store 分组 | 4 个环境、3 个分组标题 | PASS `C:picker groups workspace, conda and uv interpreters` |
| 切换解释器 | 选 `.venv` / Conda / Python312 | 状态栏、运行配置菜单、输出头三处一致；运行用实际解释器 | 选 Conda demo：三处均为 demo 3.10.14；再切 Python312：三处均为 Python312 3.12.10（无旧标签残留） | PASS `C:interpreter: after picking Conda demo the status bar, run menu and output header agree`、`C:interpreter: switching again updates all three surfaces…` |
| /envs 立即生效（0.8.1 回归） | POST /config 后 GET /envs | `selected` 立刻等于新解释器 | 与预期一致；但发现 `active` 对「非发现列表内的手输路径」仍是旧回退，客户端只读 `active` → **D-1** | PASS `P:envs: a saved manual interpreter is reported as selected immediately`；D-1 见 §5 |
| 运行（流式/退出码/停止） | F5 / `▶ 运行` | NDJSON start→stdout→done；退出码/耗时；运行中「停止」 | 退出码 3、stdout/stderr 均捕获、done 带 interpreter/version；`P:run: …` 5 条 | PASS `C:output shows stdout and exit code`、`P:stream: …` |
| 参数 / 环境变量 | 「编辑运行参数」两个对话框 | 参数空格拆分、env 每行 K=V 生效 | `ARGS:one|--two`、`ENV:on` | PASS `C:dialog: both run-parameter dialogs feed the run request`、`P:run: passes args and env…` |
| 运行异常路径 | 越界 program / 非 .py | 403 / 400 | 与预期一致 | PASS `P:run: a program outside the root is 403…`、`P:run: a non-Python file is 400 not-python` |
| launch.json | 打开「运行配置 ⌄」 | JSONC、只取 Python、解析 `${workspaceFolder}`/args/env/cwd | Demo 配置参数/环境/目录正确；无 launch.json 工作区 `found:false` | PASS `C:launch menu lists configurations`、`P:launch: …`（3 条） |
| 创建 .venv | 环境面板「创建 .venv」 | POST `/envs {root,name}`，完成后选中 | **本轮跳过**（耗时；POST 仅验证非法 root 400）；用 `--without-pip` venv 覆盖「无 pytest」矩阵 | SKIP（见 §6） |

### 3.8 测试运行（Test Explorer）

| 功能 | 操作 | 预期 | 实际 | 结论 |
|---|---|---|---|---|
| 发现 | 打开 `.py` 点「运行测试」 | AST 列出当前文件 test_* / TestCase 方法 | 与预期一致 | PASS `C:test list shows discovered tests`、`P:tests: discovers the unittest method…` |
| 单测 | 测试行「运行」 | `/run {testId}`，行状态 pass/fail/error | 与预期一致 | PASS `C:running one test posts its id`、`C:test row is marked as passed` |
| 运行全部（通过） | 「运行全部」 | `/tests/run-all`，逐测 ✓/✗、摘要通过 1/1 | 与预期一致 | PASS `C:run all: posts /tests/run-all for the active file`、`P:run-all: returns per-test results…` |
| pytest-missing | 无 pytest + 普通 `def test_*` | 行标 error、不假通过、给安装命令 | 与预期一致；本机 detected 解释器确实无 pytest | PASS `C:run all: pytest-missing marks the row as error`、`C:run all: pytest-missing explains the install command`、`P:run test: without pytest a plain test_* file is pytest-missing…` |
| no-tests-run | unittest 文件未跑任何测试 / 0 用例 | 如实报错，绝不 ✓ | 与预期一致 | PASS `C:run all: no-tests-run marks the row as error`、`P:run test: a unittest file that executes zero tests is no-tests-run` |
| 零发现用例的运行全部 | 对无测试的 `module.py` 运行全部 | 结果为 `no-tests-run`，无任何 pass 行 | 输出「运行全部：0 个测试」＋「runner 没有执行任何测试」，无 ✓ | PASS `C:run all: zero results are reported as an error and never as a pass`、`P:run-all: a file with no discovered tests reports no-tests-run…` |
| 语法检查 | 打开 `broken.py` | 横幅显示行号/消息 | 「语法错误 第 2 行 invalid syntax」 | PASS `C:syntax errors surface as a banner`、`P:check: a syntax error carries line and message` |

### 3.9 ruff：诊断 / 格式化 / 快速修复 / 保存时格式化

| 功能 | 操作 | 预期 | 实际 | 结论 |
|---|---|---|---|---|
| 诊断 | 打开/编辑 `.py` 700ms 后 | 「问题」徽标计数、问题面板列出 code/行 | 徽标 1、面板 F401 | PASS `C:lint badge shows on the toolbar`、`P:lint: ruff reports the unused import…` |
| 格式化 | 工具栏「格式化」 | 缓冲区替换为 ruff 输出 | `x=1 → x = 1` | PASS `C:format applies the formatted buffer`、`P:format: ruff normalises…` |
| 快速修复 | 问题行「修复」 | 安全修复写回缓冲区 | 去掉未使用 import | PASS `C:quick fix rewrites the buffer`、`P:quickfix: …` |
| 保存时格式化 | 命令面板开/关后保存 | 开：先 `/format` 再写；失败不阻断保存；关：不调 /format | 与预期一致（含 500/unavailable/changed=false 四种分支） | PASS `C:save formats the buffer before writing…`、`C:a failing format never blocks the save`、`C:adversarial: format-on-save never formats a non-Python file` |

### 3.10 面板内对话框（0.9.0 核心修复）

| 功能 | 操作 | 预期 | 实际 | 结论 |
|---|---|---|---|---|
| 无 window.prompt/confirm | 静态计数 + 全流程 | `client.js` 出现 **0** 次 | 0/0；所有交互走 `.dsh-ce-dialog` | PASS `C:dialog: client.js contains zero window.prompt / window.confirm calls` |
| 新建文件/文件夹 | ＋/⊞ → 输入 → Enter | 面板内 input 对话框，Enter 提交 | 与预期一致 | PASS `C:dialog: Enter submits the new-file dialog and posts /file` |
| 重命名 | ✎ | 对话框预填当前 basename | 预填 `notes.txt`；取消后重开仍是当前名 | PASS `C:dialog: the rename dialog is prefilled with the basename`、`C:dialog: reopening a cancelled rename…` |
| 删除确认 | ✕ | 面板内 confirm；取消不发请求；确认才删 | 与预期一致；**Esc 也能取消**且不发 `/delete` | PASS `C:dialog: Esc cancels the delete confirmation without a host call` |
| 取消路径 | Esc / 取消按钮 / 点遮罩 | 三路关闭且不发请求 | 与预期一致 | PASS `C:dialog: Esc cancels…`、`C:dialog: the Cancel button closes…`、`C:dialog: clicking the backdrop cancels…` |
| 空名 Enter | 空输入直接 Enter | 关闭对话框、不创建（不会误发请求） | 与预期一致（行为与 VS Code 的「保持打开」不同，属可接受取舍） | PASS `C:dialog: Enter on an empty name closes the dialog…` |
| 快捷键不穿透 | 对话框打开按 F5/F12/Ctrl+S/Ctrl+Shift+F/Ctrl+P | 全部不触发；取消后恢复 | 0 次运行/保存、无搜索/快开浮层；取消后 F5 恢复 | PASS `C:dialog: F5/F12/Ctrl+Shift+F/Ctrl+P/Ctrl+S stay inert…`、`C:dialog: shortcuts work again after the dialog is cancelled` |
| 手输解释器路径 | 环境面板「输入解释器路径」 | 对话框 → `/config` | 与预期一致 | PASS `C:dialog: the manual interpreter flows through the dialog to /config` |
| 运行参数 | 「编辑运行参数」 | 参数、env 两个连续对话框，可沿用 | 与预期一致 | PASS `C:dialog: run parameters open the args dialog first` |

### 3.11 标签右键菜单（0.9.0 新增，Lead 要求纳入矩阵）

| 功能 | 操作 | 预期 | 实际 | 结论 |
|---|---|---|---|---|
| 打开菜单 | 右键标签 | `.dsh-ce-tab-menu` role=menu、aria-label「标签操作」 | 与预期一致 | PASS `C:tab menu: right-clicking a tab opens the in-panel menu` |
| 菜单项完整 | 查看 | 关闭/关闭其他/关闭右侧/关闭已保存/全部关闭/复制路径/相对/面包屑/重新打开方式/聊天引用（10 项 + 2 分隔） | 10 项 + 2 分隔符 | PASS `C:tab menu: every documented action is present`、`C:tab menu: separators group…` |
| 关闭其他（脏标签） | 有未保存标签时点 | 先弹面板内确认；取消全保留；确认只留目标 | 取消 0 变化；确认后仅 `script.py` | PASS `C:tab menu: close-others with unsaved tabs asks for one confirmation`、`C:tab menu: cancelling…`、`C:tab menu: confirming close-others keeps only the target tab` |
| 关闭右侧 | 非末位标签 | 只关右侧；末位时 disabled | 期望 disabled=true 分支与关闭结果均正确 | PASS `C:tab menu: close-right closes every tab to the right only`、`C:tab menu: close-right is refused when the tab is the last one` |
| 关闭已保存 | 一脏一净 | 只关干净的，脏标签留下 | 仅剩脏标签 | PASS `C:tab menu: close-saved keeps the dirty tab…` |
| 全部关闭 | 脏标签 | 先确认；取消保留；确认清空 | 与预期一致，空态「在左侧选择文件开始编辑」 | PASS `C:tab menu: cancelling close-all keeps the dirty tab`、`C:tab menu: confirming close-all empties the tab bar` |
| 复制三路径 + 聊天引用 | 点对应项 | 绝对/相对/`a > b`/`@path` 写入剪贴板并 toast | 与预期一致（剪贴板为桩；真实权限见 §6） | PASS `C:tab menu: copy-path / copy-relative / …copy the right strings`、`C:tab menu: a successful copy reports a toast` |
| 重新打开方式 | 点 | 交接给查看方式菜单（非 MD 两项） | 与预期一致 | PASS `C:tab menu: reopen-with hands over to the two-mode view menu` |
| Esc / 点外部关闭 | 键盘/鼠标 | 均关闭菜单 | 与预期一致 | PASS `C:tab menu: Escape closes the menu`、`C:tab menu: a click outside closes the menu` |
| 面板可渲染性 | 任意渲染 | 不得抛异常 | 上一冻结版会 TDZ 崩溃 → **P0（已修复）**；现冻结版整轮 319 条全过 | 修复后 PASS；P0 见 §5 |

### 3.12 对齐（CSS/结构/滚动桥）

| 检查 | 预期 | 实际 | 结论 |
|---|---|---|---|
| 结构 | 高亮层直接渲染进 `<pre>`，无 `<code>` 子元素，`aria-hidden` | 无 code、直接含 token span | PASS `C:align: the highlight <pre> is aria-hidden and directly holds the tokens` |
| 字体/度量 | 两层都 `font:inherit`、`line-height:inherit`、`letter-spacing:0`、`tab-size:inherit`、`font-variant-ligatures:none`、`overflow-anchor:none` | 与预期一致 | PASS `C:align: both layers inherit the same font metrics…`（另含基线 4 条） |
| 盒模型/内边距 | 两层 `box-sizing:border-box` 且同一 `padding:10px 16px` | 与预期一致 | PASS `C:align: both layers declare the same padding and box-sizing` |
| 占位滚动条 | textarea `scrollbar-width:none` + `::-webkit-scrollbar{width:0;height:0}`，`resize:none` | 与预期一致 | PASS `C:align: the textarea cannot add its own scrollbar or resize grip` |
| 文本变化同步 | 文本/语言变化后主动把 pre 的 scrollTop/Left 与 textarea 对齐 | fake ref 注入下 240/9 同步；切文本后归位 | PASS `C:align: the highlight layer is resynced…`、`C:align: a tab switch resyncs…` |
| 真实 Chromium（引用 Lead 证据） | 0.8.1：`<code>` 字体被 UA 覆盖（pre=monospace vs textarea=Consolas），textarea 占位滚动条使 maxScroll 1395 vs 1433，滚到底竖直线差 **51.17px（≈2.4 行）**；0.9.0：maxScroll 1380/1380、字体一致、竖直线差 **0.50px**；空行点击：0.8.1 caretLine 27 vs preGlyphLineAtY 26（差 **1.00 行**），0.9.0 27 vs 26.89（差 **0.11 行**，同一行） | 结论成立（证据页 `D:\workspace_ai\dsh-test\_ce_align\probe-empty.html?variant=old|new`，本地 64200） | 引用，非本轮独立复现（§6） |

### 3.13 边界与安全（Host 真实 HTTP）

| 检查 | 预期 | 实际 | 结论 |
|---|---|---|---|
| 路径包含 | `../` 读写/删/建 | 400/403 且不泄露 | 与预期一致 | PASS `P:file: a traversal read is refused` 等 5 条 |
| root 保护 | 对 `.`/空路径操作 | 403 `root-protected` | 与预期一致 | PASS `P:mkdir: the root itself is 403 root-protected`、`P:delete: the root itself is 403 root-protected` |
| 文件大小/二进制 | 读 >2MB / 二进制 | 413 `too-large` / 415 `binary` | 与预期一致 | PASS `P:file: a file above 2 MB is 413 too-large`、`P:file: a binary file is 415 binary` |
| 请求体上限 | POST 3MB 文本 | 413 `too-large` | 与预期一致 | PASS `P:security: an oversized body is refused…` |
| 跨站写 | 带 `Origin: http://evil.example` POST | 403 `origin-rejected`；GET 可读 | 与预期一致 | PASS `P:security: a cross-origin write is 403…`、`P:security: a cross-origin GET is still allowed` |
| 方法限制 | 对 GET-only 路由 POST、对 POST-only 路由 GET | 405 | 与预期一致 | PASS `P:root: /info is GET-only`、`P:tree: /tree is GET-only`、`P:delete: GET is 405`、`P:grep: GET is 405` |
| 目录移入自身子目录 | `/rename full → full/inside` | 4xx（不是 500） | 与预期一致（0.8.0 的 D-2 已修） | PASS `P:rename: moving a folder into its own child is a 4xx, not a 500` |

---

## 4. 新增对抗/回归测试清单

### 4.1 `scripts/test-client.mjs`：+48 条（271 → 319，全部 PASS）

分组与名称（原文见 `docs/qa/logs-0.9.0/test-client.log` 尾部 48 行）：

- **对话框（7）**：prompt/confirm 计数为 0；删除确认是面板内 confirm；Esc 取消确认框不发 `/delete`；对话框打开时 F5/F12/Ctrl+Shift+F/Ctrl+P/Ctrl+S 全部惰性；取消后快捷键恢复；空名 Enter 不创建；取消重命名后重开预填当前 basename。
- **刷新 / SSE（6）**：树内新建的嵌套目录自动展开并列出；刷新重列根/父/嵌套三层；每层展开状态保留；折叠目录不被重列；SSE 新文件出现在已展开目录且不折叠；一次 change 突发只触发一轮重载（断言实际形态：根因 `['', ...expanded]` 重根两次）。
- **按钮 vs 快捷键等价（2）**：搜索按钮与 `Ctrl+Shift+F` 面板签名一致；快速打开按钮与 `Ctrl+P` 浮层一致（占位符 + 结果行数）。
- **解释器三处一致（4）**：Conda demo 切换后状态栏/运行配置菜单/输出头均为 demo 3.10.14；再切 Python312 三处同步且无旧标签；`/config` 提交路径正确；**已知缺口**：手输且不在发现列表的解释器不会上屏（客户端只读 `/envs.active`，忽略 `selected`）。
- **运行全部零用例（3）**：对无测试文件发 `/tests/run-all`；零结果如实报错、无 pass 行；输出面板显示「运行全部：0 个测试」＋「runner 没有执行任何测试」。
- **标签右键菜单（18）**：嵌套 fixture 打开；右键打开菜单；10 项动作齐全；2 个分隔符；末位关闭右侧 disabled；复制四种字符串（绝对/相对/面包屑/`@引用`）；复制 toast；Esc 关闭；点外部关闭；重新打开方式交接；关闭其他确认/取消/确认结果；关闭右侧只关右侧；关闭已保存只留脏标签；全部关闭取消/确认清空。
- **根目录（2）**：非法 root 可读报错；「会话目录」恢复 root 并清空标签。
- **对齐（5）**：同 padding/box-sizing；同字体度量与禁用连字/字距；textarea 无滚动条/不可缩放；`<pre>` aria-hidden 且直接持有 token；注入 fake ref 后 scrollTop/Left 同步（240/9）。

### 4.2 `docs/qa/probe-0.9.0.mjs`：107 条独立 Host 探针

自建临时工作区 + 按加载器方式 `apply()` + 真实 loopback HTTP；覆盖：22 条路由注册、root 校验、树排序/越界、读写/409 stale/强制写/create/2MB/二进制、mkdir 嵌套/409/root-protected、rename 移动/unchanged/409/404/自身子目录、delete 文件/空目录/409/recursive/root/越界/404、尾随空格三项、`/search`、`/grep`（大小写/整词/跳过/1000 truncated/空查询）、config/envs（selected 即时生效、手输路径 active 回退）、run（退出码/args/env/越界/非 py）、stream（顺序/退出码）、launch（JSONC/Python-only/内置变量/无配置）、tests 发现、run-all（正常/pytest-missing/no-tests-run/零发现）、check、lint/format/quickfix、symbols/definition、watch SSE、跨站写/大请求体/非绝对 root。

> 探针退出码 0；若出现 FAIL 会打印失败名并以退出码 1 结束（与既有 probe 约定一致）。

---

## 5. 缺陷（最小复现 + 预期/实际）

### P0（已在冻结过程中修复）`copyToClipboard` 依赖数组触发 TDZ，整个面板无法渲染

- 发现时版本：`client.js` sha256 `e9b0d42380995f3667f42d6f316d9f1b7a368c523a24acae13f6040e7991e232`（Lead 首次冻结版）。
- 最小复现：`node scripts/test-client.mjs`
  - 实际：前 10 条 PASS 后崩溃退出码 1：
    `ReferenceError: Cannot access 'flash' before initialization`，位置 `client.js:2449`（`}, [flash])`）。
  - 预期：面板可渲染。
- 根因：`client.js:2435` 的 `copyToClipboard = useCallback(..., [flash])` 在 render 期求值依赖数组，而 `flash` 在 `client.js:2522` 才 `const` 声明；`useCallback` 依赖数组求值早于声明 → TDZ。真实浏览器/React 同样必崩（与无头桩无关）。
- 修复：Lead 把 `flashTimer`/`flash` 整体前移到 `copyToClipboard` 之前，**新冻结版 `25bc8bfe…`**；本轮在修复版上复跑 `test-client` **319 PASS / 0 FAIL**，`check-files` 7/7。
- 回归护栏：整轮客户端套件（319 条）现在都会在渲染第一屏时覆盖该路径。

### D-1（中危，仍存在，未改源码）手输/非发现解释器：三处显示与实际运行不一致

- 位置：Host 正确（`/envs` 同时返回 `selected`（设置值）与 `active`（探测回退））；客户端 `client.js:2784`（及状态栏/运行菜单/输出头）只取 `active`。
- 最小复现（真实 HTTP，已含在探针）：
  1. `POST /config {"interpreter":"<任意不在发现列表的 python 路径>"}` → 200；
  2. `GET /envs?root=…` → `selected` = 手输路径，但 `active` 仍是探测到的旧解释器，且 `interpreters[]` 里没有手输路径（`hasnp=false`）。
  3. 客户端随后只把 `active` 放进状态；状态栏/「运行配置」菜单显示旧环境；实际运行却用 `selected`（`resolveInterpreter(config)`）→ **三处显示与实际执行不一致**。
- 预期：状态栏/运行菜单/输出头应显示与实际运行一致的解释器（读 `selected ?? active`，或让 `/envs` 把 stored 解释器并入列表）。
- 证据：`P:envs: a saved manual interpreter is reported as selected immediately`、`P:envs: an undiscovered manual interpreter leaves active on the detected fallback`；客户端侧 `C:adversarial: a manually typed interpreter…stays off the three surfaces (known gap…)`（在桩里复刻 host 语义后断言当前行为）。真实浏览器未独立复现（§6）。
- 影响：只在「手输一个不在自动发现列表的路径」或「环境后来被移除/改名」时触发；从列表里选正常环境不受影响（已用例覆盖）。

### O-1（低，性能/请求冗余）每次刷新/SSE 会重复列一次根目录

- 位置：`client.js` TreePane 刷新 effect：`const dirs = ['', ...expanded]`，而 `expanded` 初始就包含 `''`。
- 证据：探针/无头断言的实际计数 `20/10/2 → 22/11/3`（根 +2，父/嵌套各 +1）；`C:sse: a change burst is debounced into one reload per expanded folder` 按真实形态断言。
- 建议：`const dirs = expanded.has('') ? [...expanded] : ['', ...expanded]`（或对 dirs 去重）。

### O-2（文档不一致）README 仍保留 0.9.0 已推翻的限制

- `README.md:199`「树内输入仍是 `window.prompt`，不是 VS Code 的内联输入框」——已改为面板内对话框。
- `README.md:202`「文件树本身不自动刷新」——0.9.0 已加 SSE 300ms 去抖自动刷新。
- 证据：`C:dialog: …` 全组通过；`C:sse: a change frame re-lists the tree…`、`C:sse: a new file appears…` 通过。

### O-3（文档数字过期）README「验证」一节计数与实测不符

- `README.md:178` verify「153 项」→ 实测 **166**；`:179` test-client「216 项」→ 冻结版 **319**；`:180`「21 条路由」→ 实测 **22**。
- 证据：§2 数字、`P:surface: 22 routes are registered`。

### O-4（版本号）`package.json` 仍是 0.8.1

- README 变更日志已列 0.9.0，但 manifest 版本未更新；属 Lead 发布范围（任务禁止本测试改 package.json）。

### O-5（已修复缺陷的回归确认，非本轮新缺陷）

- 0.8.0 报告的 D-1（路径 trim）→ 本轮探针三项「尾随空格 400」全 PASS；D-2（目录移入自身子目录 500）→ 现为 4xx PASS；D-3（替换一次不前进）/D-4（非法正则无提示）→ 客户端用例（期望「推进/显示正则无效」）PASS。上述均作为回归证据，不代表新问题。

---

## 6. 盲区（未验证/无法验证）

1. **没有真实 Electron/浏览器交互验证**（本轮无浏览器控制）：客户端 319 条全部跑在**无头桩**上（stub React、fake `fetch`、fake `EventSource`、无真实布局/焦点/滚动）。因此以下未验证：真实光标/选区、真实滚动条与 `scrollTop` clamp、真实键盘事件顺序、IME、剪贴板权限、真实 SSE 断线重连、真实网络时序。
2. **对齐的视觉结论引用 Lead 的真实 Chrome 证据**（0.8.1 51.17px/2.4 行、maxScroll 1395 vs 1433；0.9.0 1380/1380、0.50px；空行点击 1.00 行 → 0.11 行；证据页 `_ce_align\probe-empty.html`），本报告只独立验证了 CSS/结构/滚动桥（5+4 条）。负责任的结论是「CSS/结构层已对齐加固，真实像素级对齐有 Lead 的 Chromium 证据支持」，而不是本轮独立复现。
3. **新 Host 代码未经过真实 DSH 网关**：`127.0.0.1:54288` 在线但进程内插件是旧代码（`POST /tests/run-all → 405`）；`scripts/verify-live.mjs` 需要重启后的真实网关，本轮 **SKIP**。探针用 `apply()`＋真实 HTTP，验证的是「同一份代码的加载器口径」，不含 DSH 网关中间件/CORS/鉴权等外围。
4. **pytest 成功分支未覆盖**：本机 detected 解释器无 pytest（`ModuleNotFoundError`），pytest 分支只能靠实现方 `verify.mjs` 的解析单测覆盖；真实 pytest 项目的参数化/fixture/插件行为未测。
5. **内置回退 runner（task-13）尚未实现**：普通 `def test_*` 在本机仍 `pytest-missing`，无法执行；这一点已如实写进能力评估。
6. **`/envs` POST 创建 .venv**：本轮跳过（耗时、且会写工作区 `.venv`）；仅验证非法 root 400 与「无 pytest venv」用于测试矩阵。
7. **未复测**：>160KB 高亮降级、运行超时/取消（客户端桩内运行瞬时完成）、Windows 软链接/junction/ACL 语义（0.8.0 报告已覆盖）、多实例并发写同一文件、DSH 侧栏多标签/keepMounted 真实挂载。
8. **测试文件事故披露**：本轮为批量改名时误用 PowerShell `Set-Content` 把 `scripts/test-client.mjs` 的中文按 GBK 重编码损坏；已用「GBK 字节回滚 + 逐字修复 + 与 `client.js` 字典比对」恢复，并复核 319 条全部 PASS、`check-files` 7/7；报告的 48 条新增用例与既有 271 条均在同一份恢复文件上跑通（过程文件已清理）。

---

## 7. 客观评估：「运行测试」功能到底能做什么

现在（0.9.0 冻结版 + 本机环境：Python 3.12.9 **无 pytest**）：

**能做的**
- 只针对**当前打开的单文件**用 stdlib `ast` 发现测试（`test*` 顶层函数、`unittest.TestCase` 方法），给出名称/行号；
- 单测可运行：`unittest.TestCase` 走 `python -m unittest`（`module.Class.test`），真实执行并按通过/失败落状态；
- 「运行全部」走 `/tests/run-all`：逐个测试串行执行（≤50），每行独立 ✓/✗/error，摘要 `total/passed/failed`；
- **不再假通过**（0.9.0/0.9.0-task-11 修复）：无 pytest 的普通 `test_*` → `pytest-missing`（不执行、不假绿，给 `pip install pytest` 命令）；整文件 0 用例 → `no-tests-run`；0 发现 → `no-tests-run`；
- 语法错误即时横幅；ruff 诊断/格式化/快速修复独立可用。

**不能做/价值有限的**
- 本机没有 pytest：绝大多数现代 Python 项目的 `def test_xxx()`（无 unittest 类）**完全不能执行**，只会得到「没有 pytest」的红色提示——此时「运行测试」的价值 = 诚实的错误提示 + unittest 老式测试可跑；
- 无测试树/跨文件发现、无 coverage、无参数化/fixture/marker、无 pytest 参数（`-k`、`-x` 等）、无失败重跑、无输出详情（仅截断 stdout/stderr + 通过/失败/退出码）；
- 只解析语法级测试（AST），动态生成/参数化/插件式测试发现不到；
- 运行输出在编辑器内输出面板（不进 DSH 终端），长输出会截断（512KB 上限）。

**结论**：0.9.0 把「测试功能」从「不敢信的绿灯」修成了「可信的红灯/黄灯」——unittest 风格测试可用、错误如实；但对本机最常见的 pytest 风格 `test_*` 函数，在装 pytest 或实现 task-13 内置回退 runner 之前，实际用途仍接近于零。建议：安装 pytest（首选），或按 task-13 落内置回退 runner，并至少支持当前文件的函数级执行摘要。

---

## 8. 附：Lead 真实 Chromium 证据（引用）

- 证据页：`D:\workspace_ai\dsh-test\_ce_align\probe-empty.html`（`?variant=old|new`，本地服务端口 64200）。
- 0.8.1：两层字体不一致（pre=monospace vs textarea=Consolas）；textarea 占位滚动条导致 `maxScroll 1395 vs 1433`；滚到底竖直线差 **51.17px（≈2.4 行）**。
- 0.9.0：`maxScroll 1380/1380`、字体一致、竖直线差 **0.50px**。
- 空行点击写入下一行（同一根因）：0.8.1 `caretLine=27` vs `preGlyphLineAtY=26`（差 **1.00 行**）；0.9.0 `27` vs `26.89`（差 **0.11 行**，同一行）。

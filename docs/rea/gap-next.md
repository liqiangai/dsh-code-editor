# gap-next：VS Code 下一批可移植功能与实现规格

> 只读取证：未运行 VS Code、未安装、未改源码、未 commit。
> 对象：`dsh-code-editor@0.6.2`（commit `5a68115`；快照 2026-11-29 21:15，含另一智能体未提交改动）、VS Code **1.148.0**（commit `661626d0e7`）、Python 扩展 **2026.10.0**、debugpy **2026.6.0**、Pylance **2026.4.1**。
> 标记：**【检索】**＝本次在文件里实际定位到（给行号/offset/命令 id）；**【推断】**＝按 API 契约或产品行为推断，未在 25 MB `workbench.desktop.main.js` 里逐条检索（按约束未整份解析）。

---

## 结论：下一步只做这 2 项

### 1）单文件查找替换（P1，M）

- **为什么**：这是当前编辑器最高频的日常缺口，README 也明确承认“不提供查找替换面板”。它不需要 LSP、不需要新进程、不依赖外部 CLI，纯前端 + 现有高亮层即可完成。
- **证据强度：中—强**。API 侧【检索】`TextEditor.selections`（d.ts:585）、`TextEditorEdit.replace`（1408）、`revealRange`（1360）；核心命令 `actions.find` / `editor.action.startFindReplaceAction` 属【推断】。行为本身是编辑器常识，风险主要在实现细节而不是可行性。
- **不冲突**：与“命令面板 / 大纲 / 转到定义 / 保存时格式化”四项正交；命令面板落地后可再加一条“查找”入口。

### 2）测试闭环：pytest 参数 + `.env` + coverage（P2，M）

- **为什么**：现有测试面板只支持“发现 + 单测/全部运行”，没有参数、没有环境注入、没有覆盖率；而 VS Code 的对应行为是**一手可复核**的，且 coverage 完全不需要 DAP。
- **证据强度：强**。【检索】`python.testing.pytestArgs`（package.json:700）、`python.envFile`（443）、`launch.envFile`（982）、`python.testing.debugPort`（688）；Python 扩展的 coverage 实现是 `COVERAGE_ENABLED=True` → 自动追加 `--cov=. --cov-branch`（`python_files/vscode_pytest/run_pytest_script.py:38-50`）→ `coverage.Coverage().load()` 读回行覆盖（`vscode_pytest/__init__.py:497-577`）；测试控制器有 Run/Debug/Coverage 三个 profile（`extension.js@1016457/1016573/1016695`）。
- **打包理由**：三者共用同一条“解释器 → argv → env → 子进程”通道，分三次改动会重复改 `routes.js`/`exec.js`/`client.js`；一次做成一个 M 里程碑更划算。

**这一轮先不做**：DAP 调试、重命名、多根工作区、多光标/折叠/minimap、嵌入终端。它们要么需要协议/语义索引，要么需要换编辑器内核。

---

## 0. 现状对照（0.6.2 / 5a68115）

### 已实现（不要重复建议）

文件树、多标签、查看方式（含 Markdown 预览）、跟随打开 + 行级 diff、解释器选择（venv/conda/uv/全局/PATH，分组面板）、运行（流式 + 停止，支持 args/env/program/cwd）、测试发现 + 单测、语法检查、ruff 诊断/格式化/整文件快速修复、`.vscode/launch.json` 运行配置（program/args/env/cwd/python）、VS Code 风格排版。

【检索】截至快照，`lib/routes.js` 共 17 条路由：`/info,/tree,/file,/search,/config,/run,/envs,/tests,/check,/symbols,/definition,/watch,/run/stream,/lint,/format,/quickfix,/launch`；`settings.js` 有 `interpreter/followChanges/timeoutMs/formatOnSave` 四个字段。其中 `/symbols`、`/definition`、`formatOnSave` 是另一智能体正在落地的未提交改动（`lib/symbols.js` 21:14 出现）。

### 已在做（本报告只标注，不写规格）

命令面板、符号大纲、转到定义、保存时格式化——任务说明由另一实现智能体负责。

截至快照（`client.js` 138,702 bytes、最后提交 `5a68115`）：Host 侧**已开始落地**——`lib/symbols.js` 提供 `extractSymbols()`（AST 大纲）与 `findDefinition()`（先当前文件、再有界工作区扫描），`routes.js` 注册 `/symbols`、`/definition`，`settings.js` 增加 `formatOnSave`；但 `client.js` 仍是 21:09 的版本，**尚未接线**（无 palette/大纲/跳转 UI 关键字）。因此这四项仍按“已在做”处理，不写规格；其落地后，本报告中的“面包屑”“workspace symbol”可直接复用 `/symbols` 与 `findDefinition`。

### 真缺口（本报告评估）

| 类别 | 缺口 |
| --- | --- |
| 编辑 | 查找替换、单条 quick fix、选区格式化、format on type、多光标、折叠、minimap |
| 测试 | pytest 参数、`.env`、coverage、测试 debug |
| 导航 | 面包屑、workspace symbol、重命名 |
| 运行 | tasks.json、在终端中运行、DAP 调试 |
| 工程 | 多根工作区、git blame/diff |

---

## 1. 总表

工作量：**S** ≤0.5 天，**M** 1–3 天，**L** ≥1 周。证据单元格里的【检索】/【推断】表示证据来源。

| 功能 | VS Code 证据 | 面板可行性 | 工作量 | 风险 | 建议顺序 |
| --- | --- | --- | --- | --- | --- |
| 单文件查找替换 | `TextEditor.selections` d.ts:585；`TextEditorEdit.replace` 1408；`revealRange` 1360【检索】；核心命令【推断】 | 高：textarea + 现有高亮层 | M | 大文件、正则、撤销栈、IME | **P1** |
| pytest 参数 | `python.testing.pytestArgs` package.json:700；`pytestEnabled` 709；`pytestPath`（扩展默认 `"pytest"`，`extension.js@163194`）【检索】 | 高：设置项 + argv 拼装 | S | 参数拆分、引号 | **P2** |
| `.env` 注入 | `python.envFile` package.json:443；launch `envFile` 982、`env` 属性块【检索】 | 高：Host 解析后注入子进程 | S | 覆盖顺序、PATH | **P2** |
| coverage | `TestRunProfileKind` d.ts:18557；`loadDetailedCoverage` 18679；Python 扩展 `run_pytest_script.py:38-50`、`__init__.py:497-577`【检索】 | 高：`pytest --cov --cov-report=json` | M | pytest-cov 缺失、路径映射 | **P2** |
| 单条 quick fix（每行“修复”） | `CodeActionKind.QuickFix` d.ts:2742；ruff `fix.edits`【推断】 | 高：诊断里已有 `fixable` | S | unsafe fix、offset 漂移 | **P3**（顺手修） |
| 选区格式化 | `registerDocumentRangeFormattingEditProvider` d.ts:15378；Python 扩展 `textDocument/rangeFormatting` `extension.js@1973513`【检索】 | 高：ruff `--line-ranges` | S–M | ruff 版本、选区边界 | **P3**（与保存时格式化同批） |
| 面包屑 | `DocumentSymbolProvider` d.ts:3638；核心设置/命令【推断】 | 高：依赖大纲的 AST | S | 动态定义、语法错误文件 | **P4**（等大纲） |
| workspace symbol | `WorkspaceSymbolProvider` d.ts:3665、`registerWorkspaceSymbolProvider` 15290；LSP `workspace/symbol` `extension.js@33203`；本插件 `lib/symbols.js` 已有 `findDefinition` 有界扫描【检索】 | 中：需要全局符号列表/索引 | M | 索引成本、模糊排名 | **P4**（复用跳转扫描器） |
| tasks.json | `TaskProvider` d.ts:9227、`registerTaskProvider` 9359、`TaskDefinition` 8843【检索】 | 中：Host 跑 shell 命令 | M | 任意命令、信任边界 | **P5** |
| git blame / diff | 内置 git 扩展命令 `git.openChange`、`git.blame.toggleEditorDecoration`、`git.stageSelectedRanges`【检索】；`setDecorations` d.ts:1352 | 高：git CLI + 装饰层 | M | 大文件、未跟踪、git 缺失 | **P5** |
| format on type | `registerOnTypeFormattingEditProvider` d.ts:15393；Pylance `[python] editor.formatOnType: true`（package.json:309）、`python.analysis.formatOnTypeStyle`（2099）【检索】 | 中：要在输入循环里做轻量编辑 | M | 延迟、IME、撤销 | **P6** |
| 多根工作区 | `workspace.workspaceFolders` d.ts:14057、`getWorkspaceFolder` 14120；Python 扩展 `hasMultipleWorkspaces` `extension.js@3788`【检索】 | 中低：所有路由/设置要 root 化 | L | 设置/缓存/测试分片 | **P7** |
| 在终端中运行 | `Terminal.sendText` d.ts:7731；`shellIntegration.executeCommand` 7885；`python.execInTerminal`（package.json 命令）+ `extension.js@292551/324947`【检索】 | 低：右栏没有终端组件 | M | 终端生命周期、焦点、ANSI | 不做 |
| DAP 调试（debugpy） | `DebugAdapterExecutable` d.ts:17115；Python 扩展拉起 debugpy adapter `extension.js@421067`；debugpy 自带 `bundled/libs/debugpy/adapter`【检索】 | 低：浏览器↔Host 代理 + 调试 UI | L | 状态机、完整性、误导 | 单独立项 |
| 重命名 | `RenameProvider` d.ts:4209、`registerRenameProvider` 15316；LSP `textDocument/rename` `extension.js@34216`【检索】 | 低：需全工作区语义索引 | L | 改错引用 | 暂缓 |
| 多光标 / 折叠 / minimap | `TextEditor.selections` 585；`FoldingRangeProvider` 5803；minimap 无 API【检索/推断】 | 低：单个 `<textarea>` | L | 必须换内核 | 不做 |

---

## 2. 分项规格

### 2.1 单文件查找替换（P1）

**现状**：无。`client.js` 里的 `find` 只用于数组查找（`findIndex`/`find`），没有查找 UI；README:171 明确写“不提供查找替换面板”。

**做法要点**
- 在 `CodeEditor` 上叠一个查找条（`Ctrl/Cmd+F` 打开，`Esc` 关闭），状态放在当前 tab：`{ query, replacement, matchCase, wholeWord, regex, index }`。
- 匹配用 buffer 字符串计算 `[{start,end}]`；高亮复用现有高亮层（另起一个 decoration 容器），当前匹配用不同底色。
- `Enter`/`Shift+Enter` 循环；`Ctrl+H` 展开替换行；替换单个用 `setRangeText`，替换全部一次性重建 value（避免 N 次重排）。
- `Ctrl+Z` 要一次撤销整批：替换前把 `{text, selection}` 压入本地撤销栈，或统一走一个 `applyText(next, {undoGroup: true})`。

**依赖**：无外部 CLI/协议；纯浏览器 + 现有 `textarea`。

**验收标准（可测试）**
1. 打开包含 3 处 `foo` 的文件，`Ctrl+F` 输入 `foo`，高亮 3 处并显示 `1/3`；`Enter` 三次循环回第一处，每次滚动到可见。
2. 勾选 `Aa` 后 `Foo` 不再命中；勾选 `.*` 输入 `f.o` 命中 3 处；输入 `[` 显示“正则无效”且不崩溃。
3. `Ctrl+H` 替换单个后光标落到下一匹配；替换全部后 `dirty=true`，一次 `Ctrl+Z` 恢复替换前全文。
4. 关闭查找条后高亮全部清除；160 KB 以上文件仍可用，匹配数上限 1000 并提示“已截断”。
5. `scripts/test-client.mjs` 增加 ≥5 条断言（打开/计数/大小写/替换/撤销）。

**明确不做**：跨文件搜索替换（需要 ripgrep + 结果预览 + 批量写盘）；多光标同时替换；查找历史持久化。

---

### 2.2 pytest 参数（P2）

**现状**：`settings.js` 只有 `interpreter/followChanges/timeoutMs`；`tests.js` 的 `runSingleTest` 不接受额外参数。

**做法要点**
- `settings.js` 增加 `pytestArgs: string[]`（默认 `[]`）、`pytestPath: string`（默认 `"pytest"`）、`pytestCwd: string`（默认 root）。
- `/run` 的 `runOptions` 读取 settings，拼到 pytest 命令：`python -m pytest -q <pytestArgs...> <target>`；单测仍保留 `file::Class::test` 形式。
- 参数拆分必须 shell-safe：前端按“一行一个参数”输入，或用一个最小的引号解析器，禁止直接 `split(/\s+/)`（现有 launch 参数就是这么拆的，见 `client.js:2044`）。
- 设置 UI 放在“运行配置”菜单或设置面板，显示最终命令行以便核对。

**依赖**：pytest（已有探测 `pytestAvailable`）。

**验收标准**
1. 设置 `pytestArgs=["-k","smoke"]` 后运行全部，输出面板命令行包含 `-m pytest -q -k smoke`。
2. 参数含空格（`-k "not slow"`）时按一个参数传递，命令行引号正确。
3. 单测运行仍为 `file::Class::test`，且 `-k` 不会把单测过滤掉（或明确提示冲突）。
4. 设置写入 `~/.dsh/plugin-data/dsh-code-editor/settings.json`，重启后保留。
5. `scripts/verify.mjs` 增加 2 条断言（argv 拼装、引号保留）。

**明确不做**：读取/修改 `pytest.ini`/`pyproject.toml`（只把用户参数拼进去）；自动安装 pytest。

---

### 2.3 `.env` 注入（P2）

**现状**：无。只有 launch.json 的 `env` 会随单次运行传入；普通运行/测试不读 `.env`。

**做法要点**
- Host 新增 `lib/envfile.js`：解析 `KEY=VALUE`、`export KEY=VALUE`、`#` 注释、单/双引号、空行；`\n` 不展开，保持字面值。
- 优先级：`process.env` < `.env`（`python.envFile`，默认 `${workspaceFolder}/.env`）< launch.json `env` < 单次请求 `env`。
- 注入点统一在 `exec.js` 的 `runProcess({ env })`，运行、测试、coverage 共用。
- 设置项 `envFile` 可改路径；文件不存在静默跳过（与 VS Code 一致），解析失败给非阻断提示。

**依赖**：无。

**验收标准**
1. `.env` 写 `FOO=bar`，运行打印 `os.environ["FOO"]` 得 `bar`。
2. launch.json `env: { FOO: "baz" }` 覆盖 `.env` 的 `FOO`。
3. 请求体 `env` 覆盖前两者；`PATH` 不被空值覆盖。
4. 带引号/`export`/注释的 `.env` 解析正确；坏行不导致整个运行失败。
5. `scripts/verify.mjs` 增加 2 条断言（合并优先级、引号解析）。

**明确不做**：变量展开（`${HOME}`）、多文件 `envFile` 叠加、把 `.env` 写回磁盘。

---

### 2.4 coverage（P2）

**现状**：无。`exec.js` 里唯一出现 `coverage` 的地方是跳过目录的正则（`node_modules|...|coverage|...`）。

**做法要点**
- `/run` 增加 `coverage: true`（或 `mode: "coverage"`）：pytest 命令追加 `--cov=. --cov-report=json:<tmp>`（cwd 已设为 root）；若用户 `pytestArgs` 已含 `--cov` 则不重复加。
- 运行结束读 `<tmp>` JSON：`files[path].executed_lines` / `missing_lines`；把绝对路径归一化成 root 相对路径。
- 返回 `coverage: { files: { "a.py": { executed:[...], missing:[...] } }, totals: {percent} }`；前端在行号槽画绿/红，测试树显示百分比。
- 若 stderr 含 `unrecognized arguments: --cov` 或 `pytest-cov` 缺失：返回 `coverage-unavailable`，给“安装 pytest-cov 到当前解释器”的按钮（仍由用户点击）。
- 临时文件放 `os.tmpdir()`，运行结束删除；大项目限制返回文件数（如 2000）并提示截断。

**依赖**：pytest + pytest-cov + coverage.py（目标解释器环境）。

**验收标准**
1. 一个 3 行、覆盖 2 行的测试运行后，面板显示 `66%`，未覆盖行号显示红色。
2. 用户 `pytestArgs` 已含 `--cov=src` 时命令不重复追加。
3. 未安装 pytest-cov 时给出明确提示与安装按钮，不产生“全 0%”假结果。
4. 运行取消/超时后临时文件被清理，不残留。
5. `scripts/verify.mjs` 增加 2 条断言（JSON 解析、缺失插件错误码）。

**明确不做**：分支覆盖的 UI 细化（先只画行）、合并多次运行的 coverage、上传/对比历史。

---

### 2.5 单条 quick fix（P3，顺手修）

**现状**：README:24 说“「修复全部」与每行「修复」”；代码里每行按钮和顶部按钮都调用同一个 `fixProblems()`（`client.js:1035` → `2056`），点任意一行都会整文件 `ruff check --fix`。**这是交互误导**，也是最小的质量缺口。

**做法要点**
- `/lint` 已返回 `fixable`；把 ruff JSON 的 `fix.edits`（`content`/`location`/`end_location`）一并透出（或返回 `fixId`）。
- `/quickfix` 增加可选 `diagnosticIndex`/`code`：只应用该条 edits；不传时保持整文件行为。
- 前端每行“修复”传该条索引；顶部“修复全部”保持现状。
- 只接受 `applicability === "safe"`；unsafe 需要显式开关（默认不展示）。

**验收标准**
1. 两处可修诊断，点第一行“修复”后只有第一处变化，`fixedCount=1`。
2. 点“修复全部”两处都变，`fixedCount=2`。
3. 行号在修复后不漂移（按 offset 倒序应用）。
4. 不存在 unsafe fix 时，UI 不显示“修复”按钮。
5. `scripts/verify.mjs` 用两处 `F401` 样例断言单条/全部差异。

**明确不做**：跨文件 fix、`--unsafe-fixes` 默认开启、代码动作菜单（lightbulb）。

---

### 2.6 选区格式化（P3，与保存时格式化同批）

**现状**：只有整文件 `/format`（`routes.js:501`，`ruff.js` 的 `formatWithRuff` 走 stdin 整文件）；没有 range 参数。保存时格式化由另一智能体在做。

**做法要点**
- `/format` 增加 `range: { startLine, endLine }`；若 ruff 支持 `--line-ranges` 就直接传，否则“整文件格式化 → 只取与选区行交集最小的 edits”。
- 前端“格式化选区”按钮/快捷键；无选区时退回整文件。
- 与保存时格式化共用同一个 Host 函数，避免两套逻辑。

**验收标准**
1. 选中第 10–12 行格式化，只有这三行变化，其余字节完全一致。
2. 无选区时点击走整文件格式化（现有行为不变）。
3. ruff 不支持 range 时自动降级并提示“已按整文件格式化”。
4. 格式化失败不修改 buffer，显示错误。
5. `scripts/verify.mjs` 增加 1 条 range 断言。

**明确不做**：format on type（见 2.11）、格式化配置文件（`ruff.toml` 读取交给 ruff 自身）。

---

### 2.7 面包屑（P4，等大纲落地）

**现状**：无。编辑器只有文件树/标签，没有“文件 › 类 › 函数”路径。

**做法要点**
- 数据源直接复用 Host 已落地的 `lib/symbols.js#extractSymbols()`（`/symbols`）：给定光标行，取包含它的最深层符号链（`depth`/`endLine` 已返回）。
- 顶部渲染 `文件名 › 类 › 函数`，点击任一级 `scrollTop + setSelectionRange` 到对应行。
- 语法错误/空文件只显示文件名；不阻塞编辑。

**验收标准**
1. 光标在 `A.f` 内时显示 `mod.py › A › f`；点到 `A` 跳到类行。
2. 光标在模块顶层时只显示 `mod.py`。
3. 切文件 200 ms 内更新；解析失败时不显示空白条。
4. `scripts/test-client.mjs` 增加 2 条断言。

**明确不做**：完整 VS Code 式路径面包屑（含文件夹/符号下拉）、跨文件调用链。

---

### 2.8 workspace symbol（P4，复用转到定义索引）

**现状**：`/search` 只按**文件名**搜（`lib/files.js` 的 `searchFiles`，最多 8000 文件/400 结果），没有符号搜索。Host 侧已有 `lib/symbols.js` 的 `findDefinition()`（先当前文件、再有界扫描 2000 文件/深度 6），可直接复用为 workspace symbol 的扫描器；但还没有“全局符号列表”。

**做法要点**
- 复用 `findDefinition()` 的扫描器与 `SCAN_SKIP` 规则：遍历 `.py`，用 `ast` 收 `class/def` 顶层与类方法，记录 `{name, kind, path, line}`。
- 前端 `Ctrl/Cmd+T` 打开列表，按名称子串过滤，选择后打开文件并定位。
- 索引懒建（首次打开时后台建），上限（如 5000 符号/2000 文件），排除 `WALK_SKIP` 目录。

**验收标准**
1. 输入 `User` 返回 `class User` 与其方法，显示 `path:line`。
2. 选择后打开文件并定位到符号行。
3. 超过上限时提示“索引已截断”，不卡死 UI。
4. 索引未完成时显示“索引中…”而不是空列表。
5. `scripts/verify.mjs` 增加 1 条索引断言。

**明确不做**：模糊排名/拼写纠错、跨语言、LSP 级精确作用域。

---

### 2.9 tasks.json（P5）

**现状**：无。Python 扩展本身也没有 task 贡献（bundle 中 `registerTaskProvider`/`tasks.json` 0 次）——这是 VS Code 核心能力，不是 Python 扩展能力。

**做法要点**
- 复用 `launch.js` 的 `parseJsonc` 读 `.vscode/tasks.json`，只支持 `type: "shell"`（`command` + `args` + `options.cwd/env`）。
- 列出 `label`，用户点选后 `runProcess`，输出进现有输出面板，支持停止。
- `dependsOn` 首版不执行（或只支持一层）；`group`/`problemMatcher` 忽略。
- 安全：只在用户显式点击时执行；`runOn: folderOpen` 永不自动执行；工作区外路径拒绝。

**验收标准**
1. 含两个 task 的文件被解析出两个 `label`，选择后执行并流式输出。
2. `options.cwd` 与 `options.env` 生效；命令失败时退出码可见。
3. 不支持的 `type: "process"` 置灰并说明原因。
4. 含 `runOn: folderOpen` 的 task 不会在打开工作区时自动运行（单测断言）。
5. `scripts/verify.mjs` 增加 1 条解析断言。

**明确不做**：problem matcher、`dependsOn` 全图、自动运行、任务变量 `${workspaceFolder}` 之外的 VS Code 变量。

---

### 2.10 git blame / diff（P5）

**现状**：无 git 代码；但已有行级 diff 视图，可直接复用。

**做法要点**
- Host 用 `runProcess(["git","-C",root,"blame","--line-porcelain","--",path])` 解析每行 `author`/`author-time`/`summary`/`commit`。
- 前端在行尾画 decoration（灰色小字 `author, 2d`），点击弹出 commit 摘要；大文件只取可视区 ±200 行。
- diff：`git diff --no-color -- <path>` 或 `git show :<path>` 与缓冲区对比，复用现有 `DiffView`。
- `git` 不在 PATH 时整体降级并提示；未跟踪文件显示“未跟踪”。

**验收标准**
1. 已跟踪文件每行显示 `author, 相对时间`；点击显示 commit hash/message。
2. 修改一行后 diff 视图只显示该行 `+/-`。
3. 未跟踪文件不显示 blame，给出“未跟踪”提示。
4. `git` 缺失时功能隐藏，不影响编辑/运行。
5. `scripts/verify.mjs`（或独立脚本）用临时 git 仓库断言解析。

**明确不做**：stage/commit/push、分支图、merge 冲突解决、完整 SCM 视图。

---

### 2.11 format on type（P6）

**现状**：无。只有手动整文件格式化。

**做法要点**
- 借鉴 Pylance：`[python] editor.formatOnType` 默认 true（Pylance `package.json:309`），并用 `python.analysis.formatOnTypeStyle`（2099）选择 `pep8`/`black`。
- 轻量实现：输入 `:` 后下一行缩进、`(`/`[`/`{` 后回车补一层、`}` 后回退缩进；不调用 ruff（避免每次按键起进程）。
- 设置项 `formatOnType`（默认关或按语言开），延迟 <30ms；IME 组合输入期间不触发。

**验收标准**
1. 输入 `def f():` 回车后自动缩进 4 空格。
2. 输入 `(` 回车后多一层缩进，`Ctrl+Z` 一次撤销这次自动缩进。
3. 关闭设置后无任何自动编辑。
4. 连续快速输入不产生重复缩进/光标跳动。
5. `scripts/test-client.mjs` 增加 2 条 keydown 断言。

**明确不做**：基于 ruff/Pylance 的完整 on-type 格式化、自动补全括号。

---

### 2.12 多根工作区（P7）

**现状**：所有路由只接受单个 `root`；设置、解释器缓存、watch 都是单 root。

**做法要点**
- 前端文件树支持多个 root 分区（每个 root 一个可折叠组），标签记录所属 root。
- Host 路由保持 `root` 参数不变（天然支持多 root），但 `settings` 要按 root 存解释器/参数；`/envs`、`/tests`、`/watch` 按 root 调用。
- 首版不做“每 root 独立窗口”，只做同一面板内多 root 切换。

**验收标准**
1. 添加第二个 root 后文件树出现两个分区，各自懒加载。
2. 在 root B 选解释器不影响 root A；运行使用各自解释器。
3. 标签保留所属 root，切换 root 不丢标签。
4. `scripts/test-client.mjs` 增加 2 条多 root 断言。

**明确不做**：VS Code 级 workspace 文件、每 root 独立设置 UI、跨 root 搜索。

---

### 2.13 在终端中运行（不建议）

**现状**：无；输出面板是有意取舍（README:65）。

**VS Code 做法**：`python.execInTerminal` 先激活环境（`extension.js@292551` `sendText` + `sleep(500)`），有 shell integration 时用 `executeCommand`（`@324947`）。

**为什么不做**：右栏没有终端组件；要嵌终端就得处理 PTY、ANSI、焦点、清屏、会话生命周期，还要和 DSH 自己的终端面板抢状态。收益是“能交互”，但现有输出面板已覆盖非交互运行。

**若一定要做**：只提供“在 DSH 终端中运行”跳转（Host 返回命令字符串，由用户粘贴/由 DSH 终端 API 执行），不在插件内嵌终端。验收从略。

---

### 2.14 DAP 调试（单独立项，L）

**证据【检索】**：VS Code `DebugAdapterExecutable`（d.ts:17115）、`DebugConfigurationProvider`（17071）、`startDebugging`（17662）；Python 扩展 `extension.js@421067` 用 `getDebugpyPath()` + `join(n,"adapter")` 拉起 adapter，日志 `DAP Server launched with command`；debugpy 扩展自带 `bundled/libs/debugpy/adapter`。

**为什么是 L**：浏览器端要自己实现 DAP client + 调试 UI（断点、单步、调用栈、变量、watch、输出、异常断点），Host 还要做 WebSocket 双向代理与子进程生命周期。只做一半会变成“看起来能调试”。

**建议路径**：先做 attach + 断点 + 单步 + 调用栈 + 变量（不做 evaluate/条件断点），用 `python -m debugpy --listen 127.0.0.1:0 --wait-for-client <program>`，DAP 消息经 Host WebSocket 转发。**不要**和 P1/P2 混在同一里程碑。

**明确不做（首版）**：evaluate、条件断点、远程 attach、多线程全视图、Jupyter 调试。

---

### 2.15 重命名（暂缓）

**证据【检索】**：`RenameProvider`（d.ts:4209）、`registerRenameProvider`（15316）；Python 扩展 `textDocument/rename`（`extension.js@34216`），真实语义在 Pylance。

**判断**：没有全工作区引用索引就无法安全重命名；同文件正则改名会误伤字符串/注释。工作量 L，收益低于查找替换。**暂缓**；若做，只做“同文件、同名 token、预览 diff 后应用”，并在 UI 标注“不保证跨文件”。

---

### 2.16 多光标 / 折叠 / minimap（不做）

**证据【检索】**：`TextEditor.selections`（d.ts:585）说明 VS Code 支持多选区；`FoldingRangeProvider`（5803）。本插件 `client.js:1546` 是单个 `<textarea>`，`client.js:19/1466` 超 160 KB 降级纯文本。

**判断**：`<textarea>` 只有一个 caret，多光标不可能；折叠需要隐藏行 + 行号映射，minimap 需要逐行渲染。三者都要换 CodeMirror 6/Monaco 并重写高亮、滚动、快捷键，属于 L 级重构。**不做**，除非产品决定换内核。

---

### 2.17 已在做的四项（不重复规格）

| 功能 | 状态（21:15 快照） | 与本文的接口 |
| --- | --- | --- |
| 命令面板 | 另一智能体在做；`client.js` 尚未接线 | 落地后把“查找/格式化/运行测试”挂成命令 |
| 符号大纲 | Host 已落地：`lib/symbols.js#extractSymbols` + `/symbols`；前端未接线 | 面包屑（2.7）直接复用其 AST 树 |
| 转到定义 | Host 已落地：`findDefinition` + `/definition`；前端未接线 | workspace symbol（2.8）复用其扫描器 |
| 保存时格式化 | `settings.formatOnSave` 已落地；保存钩子/前端未接线 | 选区格式化（2.6）与其共用 Host 函数 |

> 这是共享工作区里的进行中改动，可能继续变化；若已提交，以其实现为准，本报告只保留接口约定。

---

## 3. README 与代码不一致

| # | README 说法 | 代码实际 | 证据 | 严重度 |
| --- | --- | --- | --- | --- |
| 1 | 变更日志最新一条是 **0.6.1**（README:202） | `package.json` 已是 **0.6.2**，0.6.2 无 changelog | `package.json:3`；`README.md:202-205`【检索】 | 低（版本管理） |
| 2 | “**运行/测试始终使用这里选中的解释器**”（README:20，加粗） | 与 README:25 自相矛盾；代码里 launch.json 的 `python` 会覆盖选中解释器 | `client.js:2032` 传 `interpreter: config.interpreter`；`launch.js` 返回 `interpreter`【检索】 | 中（文档自相矛盾，实现以 README:25 为准） |
| 3 | “「修复全部」与**每行「修复」**，应用 ruff 的安全修复” | 每行按钮与顶部按钮调用同一个 `fixProblems()` → 整文件 `ruff check --fix`；点单行也修全部 | `client.js:1035`（每行 `onClick: onFix`）→ `client.js:2056`（`/quickfix`）【检索】 | 中（交互误导，建议实现 2.5 或改文案） |
| 4 | 验证脚本 “verify **57** / test-client **63** / live **22** / host-entry **7** 项” | 脚本里 `check('` 字面次数为 **59 / 64 / 21 / 8**（可能有条件分支，未运行） | `README.md:155-158`；`scripts/*.mjs`【检索，未执行】 | 低（疑似过期；建议脚本自报数量） |
| 5 | Python 扩展“`sendText` → **等待 500ms 轮询**” | 源码是 `waitForCommandToProcess(){ await sleep(500) }`，是一次性 sleep，不是轮询 | `extension.js@292551`【检索】 | 低（措辞不准） |
| 6 | 界面风格表列“菜单与**命令面板**” | 当前没有命令面板实现（只有快速打开）；该行是预写样式 | `client.js` 无 palette；`README.md:145`【检索】 | 低（与“已在做”一致，落地后即消失） |

> 未发现“README 声称已实现、代码完全没有”的功能级虚假声明；主要问题是 0.6.2 版本记录、解释器描述自相矛盾、每行修复语义。
> 另有一类**进行中**的暂时不一致：`routes.js` 已新增 `/symbols`、`/definition`，`settings` 已新增 `formatOnSave`，但 README 的接口表（README:78-99）尚未包含；提交这批改动时应同步，不算 README 陈旧错误。

---

## 4. 建议排期

| 顺序 | 任务 | 工作量 | 前置 |
| --- | --- | --- | --- |
| P1 | 单文件查找替换 | M | 无 |
| P2 | pytest 参数 + `.env` + coverage | M | 现有测试面板 |
| P3 | 单条 quick fix + 选区格式化 | S + S–M | P1 之后或并行；选区格式化与“保存时格式化”同批 |
| P4 | 面包屑 + workspace symbol | S + M | 等“大纲/转到定义”落地，复用其数据 |
| P5 | tasks.json + git blame/diff | M + M | 无，但需安全/降级设计 |
| P6 | format on type | M | P1 的编辑栈稳定后 |
| P7 | 多根工作区 | L | 单根体验稳定 |
| 观察 | DAP、重命名、多光标/折叠/minimap、嵌入终端 | L | 单独立项，不与本轮混做 |

---

## 5. 证据与推断边界

**实际检索到**
- VS Code 1.148.0 / commit `661626d0e7`（`resources/app/package.json`、`product.json`）。
- `vscode.d.ts` 行号：`CodeActionKind` 2460、`CodeActionProvider` 2745、`DocumentSymbolProvider` 3638、`DefinitionProvider` 2925、`RenameProvider` 4209、range formatting 15378、on-type 15393、`FoldingRangeProvider` 5803、`TaskProvider` 9227/9359、`TaskDefinition` 8843、`DebugConfigurationProvider` 17071、`DebugAdapterExecutable` 17115、`startDebugging` 17662、`TestRunProfileKind` 18557、`loadDetailedCoverage` 18679、`Terminal.sendText` 7731、`shellIntegration.executeCommand` 7885、`workspaceFolders` 14057、`SymbolInformation` 3528、`SymbolKind` 3406。
- Python 扩展：`package.json` 的 `pytestArgs` 700、`pytestEnabled` 709、`debugPort` 688、`envFile` 443、launch `envFile` 982/`purpose` 1056；`extension.js` 的 `292551`（终端激活）、`324947`（shell integration）、`421067`（debugpy adapter）、`1016457/1016573/1016695`（Run/Debug/Coverage profile）、`33203`（workspace/symbol）、`34216`（rename）、`1973513`（rangeFormatting）、`163194`（pytestPath）。
- `python_files/vscode_pytest/run_pytest_script.py:38-50`、`vscode_pytest/__init__.py:121-129/497-577`、`testing_tools/socket_manager.py`。
- Pylance `package.json:309` `[python] editor.formatOnType=true`、`2099` `python.analysis.formatOnTypeStyle`。
- 内置 git 扩展命令 id：`git.openChange`、`git.blame.toggleEditorDecoration`、`git.stageSelectedRanges`、`git.timeline.openDiff`。
- 本插件：`lib/routes.js` 17 条路由（含进行中的 `/symbols`、`/definition`）、`lib/settings.js` 4 个字段（含 `formatOnSave`）、`lib/symbols.js` 的 `extractSymbols`/`findDefinition`、`lib/files.js` 的 `searchFiles`（文件名搜索）、`client.js:1035/2056`（fix-all）、`client.js:1546`（textarea）、`client.js:2032`（launch 解释器覆盖）。

**属于推断**
- 核心命令 id：`actions.find`、`editor.action.startFindReplaceAction`、`editor.action.formatSelection`、`breadcrumbs.toggle`、`workbench.action.showCommands`、`workbench.action.tasks.runTask`、`workbench.action.debug.start` 等。命名稳定，但按约束未在 25 MB bundle 内逐条检索。
- 核心设置：`editor.formatOnSave`、`breadcrumbs.enabled`、`editor.minimap.enabled`（d.ts 不含设置项）。
- ruff JSON 的 `fix.edits` 具体形状（由 `ruff.js:73` 消费 `item.fix` 与 ruff 公开输出推知，未打印真实样本）。
- “textarea 无法多光标/折叠/minimap”是对 `client.js:1546` 单 `<textarea>` 实现的直接推论。
- README 第 4 条测试数量不一致：只做了字面 `check('` 计数，未运行脚本，条件分支可能导致实际数量不同。

> 升级为“检索”的最小动作：对 `workbench.desktop.main.js` 做单条 `Select-String`（不整份解析），或打印一份真实 ruff `--output-format=json` 样本。本次按约束未做。

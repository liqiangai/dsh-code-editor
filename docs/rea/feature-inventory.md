# VS Code → DSH 右栏编辑器：可迁移功能盘点

> 只读取证，未运行 VS Code、未安装任何东西、未修改插件源码。
> 取证对象：本机 VS Code **1.148.0**（commit `661626d0e7`，`D:\software\Microsoft VS Code`）、Python 扩展 **2026.10.0**、同装的 debugpy **2026.6.0** / Pylance **2026.4.1**、以及当前工作区的 `dsh-code-editor@0.4.0`。
> 标记约定：**〔检索〕**＝本次在指定文件里实际定位到字符串/行号/offset；**〔推断〕**＝依据 API 契约、命令命名或产品行为推断，本次没有在 25 MB `workbench.desktop.main.js` 里逐条检索（按约束未整份解析该文件）。

---

## 结论：优先做这三步

1. **单条诊断的 quick fix（ruff `fix.edits`）+ 保存时/选区格式化**。ruff 的 JSON 已经带 `fix` 字段，插件也已把它折算成 `fixable`；现在只差“按单条诊断应用编辑”和“保存钩子”。不引入新进程、不引入协议，是投入产出比最高的一步。
2. **AST 符号大纲 + 命令面板 + 同文件/工作区近似“转到定义”**。不需要 LSP：插件已经用 `python -c "import ast..."` 做测试发现，同一通道可直接产出符号树和索引；命令面板复用现有 quick open 的浮层。
3. **测试侧增强：pytest 参数 + `.env` + coverage**。coverage 不必等 DAP，VS Code 自己也是 `pytest --cov` + 解析 `coverage` 数据；用 `--cov-report=json` 或 coverage API 输出即可在面板里画出每行覆盖。

**先别做**：debugpy/DAP 全链路、Pylance/IntelliSense、重命名、多光标/折叠/minimap。这些要么引入重型协议，要么需要换掉当前 textarea 编辑器内核。

---

## 0. 重要现状更正（与任务给的“未实现”清单冲突）

当前 `dsh-code-editor` 工作区代码里，以下两项**已经有实现**，不是空白：

| 项 | 证据〔检索〕 | 说明 |
| --- | --- | --- |
| `.vscode/launch.json` 运行配置 | `lib/launch.js:1` 注释即 “A small `.vscode/launch.json` reader”；`lib/launch.js:83` `readLaunchConfigurations()`；`lib/routes.js:547` 注册 `/launch`；`client.js:127-138` 有“运行配置/参数/环境变量”文案；`client.js:1889` 起有保存逻辑 | 已支持读取 `type: python/debugpy` 的 `program/args/env/cwd/console`，并在 UI 里编辑 args/env 后运行 |
| quick fix（ruff `--fix`） | `lib/ruff.js:102-125` `fixWithRuff()` 调 `ruff check --fix`；`lib/routes.js:524` `/quickfix`；`client.js:127-130` “修复/修复全部”；`client.js:1889` `fixProblems` | 但它是**整文件 Fix all**，没有“对某一条诊断单独修”的 code action 菜单；任务清单里说的“quick fix 未实现”更可能指后者 |

另外任务清单里“格式化”只写了 ruff 格式化，实际是**整文件格式化**（`/format`），没有“格式化选区”和“保存时格式化”。

> 建议：把这份盘点同步回 `docs` 的现状描述，避免后续规划重复立项。以下分节按“真实缺口”来写。

---

## 1. 证据基础（本次实际检索到的）

### 1.1 VS Code 外壳与 fuse

- 应用：`D:\software\Microsoft VS Code\Code.exe`，PE x86_64，236,933,952 bytes，sha256 `163a7899…33b503`〔检索，REA `inspect_electron_fuses`〕。
- 版本：`resources/app/package.json` → `Code 1.148.0`；`product.json` → commit `661626d0e7…`、date `2026-11-24`〔检索〕。
- fuse（offset `191709216`，wire v1，9 项）〔检索〕：

| fuse | 状态 | 对“迁移”的含义 |
| --- | --- | --- |
| RunAsNode | enabled | `Code.exe` 可当 Node 运行时用；但这只对“在宿主机跑 VS Code 的 JS”有意义，对浏览器面板无直接帮助 |
| EnableNodeOptionsEnvironmentVariable | enabled | 可注入 NODE_OPTIONS；同上 |
| EnableNodeCliInspectArguments | enabled | 可开 Inspector；调试别人时有用，做产品没用 |
| EnableEmbeddedAsarIntegrityValidation | disabled | asar 不校验，`out/**` 可直接读（本次取证的前提） |
| OnlyLoadAppFromAsar | disabled | 不强制只加载 app.asar |

结论：这些 fuse 说明“VS Code 本体可被拆开研究/复用”，**不构成**右栏面板的能力来源；面板仍只有浏览器 + Host Node。

### 1.2 Python 扩展的架构（决定了哪些能搬）

- `package.json`：`extensionPack = [ms-python.vscode-pylance, ms-python.debugpy, ms-python.vscode-python-envs]`〔检索〕。也就是说 **语言服务、调试器、环境管理是三件独立的东西**，Python 主扩展只做编排。
- `contributes.debuggers`：`type: "python"`，`configurationAttributes.launch` 27 个属性、`attach` 14 个属性；含 `program/module/args/env/envFile/cwd/console/purpose/justMyCode/python/pythonArgs/port/pathMappings` 等〔检索，`package.json:762` 起；`envFile` 982、`purpose` 1056、`console` 947、`justMyCode` 808/1006〕。
- 调试实现：`extension.js@421067` 附近 `getDebugpyPath()` → `join(n,"adapter")` → `new DebugAdapterExecutable(e, i)`，日志字样 `DAP Server launched with command`〔检索〕。**Python 扩展自己不是 DAP 服务端**，它用 `DebugAdapterExecutable` 拉起 debugpy 的 `adapter`。
- debugpy 扩展 `package.json`：`type: "debugpy"`（616 行）、命令 `debugpy.debugInTerminal` / `debugpy.debugUsingLaunchConfig`（89/96 行）、自带 `bundled/libs/debugpy/adapter`（目录存在）〔检索〕。
- LSP 客户端是**打包在 Python 扩展里的**：`extension.js@32962` `provideDocumentSymbols`、`@33273` `textDocument/codeAction`、`@1775064` `registerDefinitionProvider`、`@1886576` `registerRenameProvider`、`@1818916` `registerDocumentFormattingEditProvider`〔检索〕。真正提供 Python 语义的是 Pylance（`dist/extension.bundle.js`，`package.json` 有 100+ 个 `python.analysis.*` 设置）〔检索〕。
- 测试：`extension.js@1016457/1016573/1016695` 三个 profile —— `Run Tests` / `Debug Tests` / `Coverage Tests`（`TestRunProfileKind.Run/Debug/Coverage`）〔检索〕；`h.tests.createTestController("python-tests","Python Tests")` 在 `@1015755`〔检索〕。
- 测试执行器是**Python 脚本 + 本地 TCP socket**：`python_files/testing_tools/socket_manager.py:57-87` 建 `socket(AF_INET, SOCK_STREAM)` 连接 `localhost:<port>` 发 JSON；`vscode_pytest/__init__.py:121-129` 检查 `pytest_cov` 插件；`vscode_pytest/run_pytest_script.py:38-50` 在 `COVERAGE_ENABLED=True` 时自动追加 `--cov=. --cov-branch`；`__init__.py:497-577` 用 `coverage.Coverage().load()` 读回每文件行覆盖，`json.dumps` 后回传〔检索〕。
- 终端运行：`extension.js@292551` 环境激活命令 `sendText` 后 `sleep(500)`；`@324947` 有 shell integration 时走 `shellIntegration.executeCommand`，否则 `sendText`〔检索〕。
- 终端/环境相关设置：`python.envFile`（`package.json:443`）、`python.terminal.shellIntegration.enabled`（643）、`python.terminal.executeInFileDir`（625）、`python.testing.pytestArgs`（700）、`python.testing.debugPort=3000`（688）〔检索〕。

### 1.3 VS Code API 契约（`out/vscode-dts/vscode.d.ts`，775,182 bytes）〔检索〕

| 能力 | 声明位置 |
| --- | --- |
| code action / quick fix | `CodeActionKind` 2460、`CodeAction` 2657、`CodeActionProvider` 2745、`registerCodeActionsProvider` 15144、`QuickFix` 说明 2742 |
| 符号大纲 | `DocumentSymbolProvider` 3638、`registerDocumentSymbolProvider` 15278 |
| 转到定义 | `DefinitionProvider` 2925、`registerDefinitionProvider` 15170 |
| 重命名 | `RenameProvider` 4209、`registerRenameProvider` 15316 |
| 格式化（整文件/选区/输入时） | `registerDocumentFormattingEditProvider` 15361、`registerDocumentRangeFormattingEditProvider` 15378、`registerOnTypeFormattingEditProvider` 15393 |
| 折叠 | `FoldingRangeProvider` 5803、`registerFoldingRangeProvider` 15473 |
| 多光标 | `TextEditor.selections` 585、`Selection` 518 |
| 编辑应用 | `TextEditorEdit` 1400、`replace()` 1408、`WorkspaceEdit` 3969、`workspace.applyEdit` 14376 |
| Debug | `DebugConfigurationProvider` 17071（`provideDebugConfigurations` 17080、`resolveDebugConfigurationWithSubstitutedVariables` 17109）、`DebugAdapterExecutable` 17115、`DebugAdapterDescriptorFactory` 17238、`registerDebugAdapterDescriptorFactory` 17640、`debug.startDebugging` 17662 |
| Test | `TestRunProfileKind` 18557（含 Coverage） |
| Task | `TaskProvider` 9227、`tasks` namespace 9350 |
| 终端 | `TerminalOptions` 7689、`Terminal.sendText` 7731、`TerminalShellIntegration` 7831、`shellIntegration.executeCommand` 7885 |
| 环境变量 | `EnvironmentVariableCollection` 12894、`context.environmentVariableCollection` 8481 |
| 多根工作区 | `workspace.workspaceFolders` 14057、`WorkspaceFolder` 13764、`getWorkspaceFolder` 14120、`onDidChangeWorkspaceFolders` 14110 |
| 命令/选择器 | `commands.registerCommand` 10990、`window.showQuickPick` 11421 |
| 装饰（blame/覆盖率高亮） | `TextEditor.setDecorations` 1352、`createTextEditorDecorationType`（`window.` 版）1347 |

### 1.4 当前面板的真实底座（影响可行性判断）

- 编辑器是 **`<textarea>` + 高亮层**，不是 Monaco/CodeMirror：`client.js:1325` `CodeEditor({... textareaRef})`，`1398` `h('textarea', ...)`，`498` `highlight()`，`1318` 超 160k 字符降级为纯文本〔检索〕。
- 因此：单文件查找替换、选区格式化、保存钩子都能做；**多光标、代码折叠、minimap、面包屑**属于“换内核”级别。
- Host 能力：`lib/exec.js` 有 `runProcess`/`runPython`/`pytestAvailable`；`lib/tests.js` 用 `python -c AST_SCRIPT` 做测试发现（`tests.js:4-20`）；`lib/ruff.js` 走 `check/format --stdin-filename`；`lib/routes.js` 已有 `/run`、`/run/stream`、`/tests`、`/lint`、`/format`、`/quickfix`、`/launch`、`/search`〔检索〕。这套 Host 通道足以支撑下面“现在就能搬”的全部项。

---

## 2. 总表

工作量口径：**S** ≈ 0.5 天以内；**M** ≈ 1–3 天；**L** ≈ 1 周以上或需要新协议/新进程模型。

| 功能 | VS Code 证据 | 面板可行性 | 工作量 | 建议 |
| --- | --- | --- | --- | --- |
| 单条诊断 quick fix（code action） | `CodeActionKind.QuickFix` d.ts:2742；`CodeActionProvider` 2745；ruff JSON `fix`（`ruff.js:73`） | 高：Host 应用 `fix.edits`，前端一次替换 | S | **现在做（P1）** |
| 整文件 Fix all | `client.js:1889` 已实现；`ruff.js:102` | 已有 | — | 保持，补“单条”即可 |
| launch.json 运行配置 | `launch.js:83`；`package.json:762` 27 个 launch 字段 | 已有；补 `module/pythonArgs/console` | S | **补齐字段（P1.5）** |
| tasks.json | `TaskProvider` d.ts:9227；`tasks` 9350 | 中：读 jsonc + 跑命令，但需信任边界 | M | 值得做，限制白名单 |
| DAP 调试（debugpy） | `DebugAdapterExecutable` 17115；`extension.js@421067`；debugpy `adapter` 目录 | 低—中：浏览器↔Host 代理 DAP，UI 全套 | L | **单独 spike，不进本轮** |
| 符号大纲 | `DocumentSymbolProvider` 3638；`extension.js@32962` | 高：AST 产 `{name,kind,line}` | S | **现在做（P2）** |
| 转到定义 | `DefinitionProvider` 2925；`@1775064` | 中：同文件/工作区 AST 索引，近似 | M | 做“近似版”，别承诺 Pylance |
| 重命名 | `RenameProvider` 4209；`@1886576` | 低：需全工作区语义索引/引用 | L | 不建议（或仅同文件） |
| 查找替换 | `TextEditor.selections` 585；`TextEditorEdit.replace` 1408 | 高：textarea 上做匹配高亮 + 替换 | M | 现在做（单文件） |
| 格式化范围 / 保存时 | `registerDocumentRangeFormattingEditProvider` 15378 | 高：ruff `--line-ranges` 需验证版本 | S–M | **现在做（P1）** |
| 测试 Debug | `TestRunProfileKind.Debug` 18557；`@1016573`；`python.testing.debugPort` 688 | 低：依赖 DAP | L | 与 DAP 绑定，暂缓 |
| 测试 Coverage | `TestRunProfileKind.Coverage` 18557；`@1016695`；`run_pytest_script.py:38-50` | 高：`pytest --cov` + 覆盖率 JSON | M | **现在做（P3）** |
| pytest 参数 | `python.testing.pytestArgs`（700）；`pytestEnabled` 709 | 高：设置项 + argv 拼装 | S | **现在做（P3）** |
| 环境变量 / `.env` | `python.envFile`（443）；launch `envFile`（982）；`env` 1006 附近 | 高：Host 解析 `.env` 注入子进程 | S | **现在做（P3）** |
| 运行选中 / 终端中运行 | `python.execSelectionInTerminal`（keybinding shift+enter）；`extension.js@292551`、`@324947` | 中：面板无集成终端；可“运行选中到输出面板” | S–M | 做“运行选中”，不做终端复用 |
| 多根工作区 | `workspace.workspaceFolders` 14057；`@3788` `hasMultipleWorkspaces` | 中：Host 路由/设置要按 root 维度改造 | M–L | 有价值但优先级低 |
| git blame / 差异 | 内置 git 扩展命令 `git.openChange`、`git.blame.toggleEditorDecoration`、`git.stageSelectedRanges` | 高：Host `git` CLI + 装饰层；已有 diff 视图 | M | 做只读 blame + diff |
| 命令面板式操作 | `commands.registerCommand` 10990；`showQuickPick` 11421 | 高：复用 quick open 浮层 | S | **现在做（P2）** |
| 多光标 / 折叠 / minimap / 面包屑 | `selections` 585；`FoldingRangeProvider` 5803 | 低：textarea 内核不支持 | L | 不建议（除非换 CodeMirror） |
| Pylance / IntelliSense / Jupyter | Python 扩展 `extensionPack`；Pylance 包 | 低：需要完整 LSP/Notebook 生态 | L | 不建议 |

---

## 3. 分项说明

### 3.1 单条诊断 quick fix / code action

**证据〔检索〕**
- VS Code：`CodeActionKind.QuickFix`（d.ts:2742）在 Problems 视图展示；`languages.registerCodeActionsProvider`（15144）返回 `CodeAction[]`，`CodeAction.edit` 是 `WorkspaceEdit`（2657/3969）。
- 本插件：`lib/ruff.js:73` 已把 ruff JSON 的 `fix` 折算为 `fixable`；`/quickfix`（`routes.js:524`）走 `fixWithRuff()`（`ruff.js:102`），即整文件 `ruff check --fix`。
- ruff JSON 单条诊断含 `fix.edits[{content, location, end_location}]`〔推断：由 `ruff.js` 消费 `item.fix` 及 ruff 输出格式推知；本次未直接打印一份 ruff JSON〕。

**VS Code 做法**：`editor.action.quickFix`（〔推断〕核心命令 id）→ 光标处 `CodeActionProvider.provideCodeActions` → 选中后应用 `WorkspaceEdit`；也可在 Problems 视图逐条触发。

**迁移可行性**：高。当前 `/lint` 已返回诊断数组；把 `fix.edits` 一并透出，前端在 textarea 上按 `location` 做一次逆序替换即可。无需新进程。

**工作量**：S（Host 透出 edits + 前端一个菜单/按钮 + 测试）。

**风险/折衷**：ruff 的 fix 有 `applicability`（safe/unsafe），必须只默认应用 safe；多诊断同时应用要按 offset 倒序，否则位置漂移。

---

### 3.2 整文件 Fix all（已实现，作为对照）

**证据〔检索〕**：`client.js:127-130`、`1889-1907`；`routes.js:524-545`；`ruff.js:102-125`。
**结论**：不用再做。只建议把“Fix all”和新的“单条 Fix”在 UI 上分开命名，避免用户误以为已经支持 code action。

---

### 3.3 launch.json 运行配置（已实现，补字段）

**证据〔检索〕**
- 本插件：`lib/launch.js:83` 读 `.vscode/launch.json`，`parseJsonc` 支持注释/尾逗号；只收 `type: python|debugpy`；映射 `program/args/env/cwd/console`（`launch.js:100-116`）。`routes.js:547` 暴露 `/launch`；`client.js:2391` 起渲染菜单。
- VS Code：`package.json:762` 的 `contributes.debuggers` 给出 launch 的 27 个字段，含 `module`、`python`、`pythonArgs`、`console`、`purpose`、`justMyCode`、`subProcess`、`pathMappings`、`envFile`、`autoReload`。

**VS Code 做法**：`DebugConfigurationProvider.provideDebugConfigurations`（d.ts:17080）生成初始配置，`resolveDebugConfiguration`（17109）做变量替换，`debug.startDebugging`（17662）启动。

**迁移可行性**：高，属于“补字段”而非新功能。最值得补：`module`（`python -m`）、`pythonArgs`、`cwd`、`console`（决定是否弹终端；面板里可忽略但应提示）、`envFile`。

**工作量**：S。

**风险**：`console: "integratedTerminal"` 在面板里没有对应物，要在 UI 上明说“以输出面板运行”；`${command:...}` 变量暂不支持，遇到就降级为原样字符串并提示。

---

### 3.4 tasks.json

**证据〔检索〕**
- VS Code：`TaskProvider`（d.ts:9227）、`tasks` namespace（9350）；Python 扩展**完全没有** tasks 贡献（`registerTaskProvider` 在 2.3 MB bundle 中 0 次；`tasks.json` 0 次）。
- 本插件：无 task 相关代码。

**VS Code 做法**：`workbench.action.tasks.runTask`（〔推断〕）→ `TaskProvider.provideTasks` → `ShellExecution`/`ProcessExecution`。

**迁移可行性**：中。Host 读 `.vscode/tasks.json`（jsonc）、只支持 `type: shell`/`process`、按 `group`/`label` 列出，用户点选后 `runProcess`。本质上和现有 `/run` 同一通道。

**工作量**：M（jsonc 变体、变量替换、输出流、取消、并发）。

**风险**：tasks.json 是任意命令执行，必须放在“用户显式触发 + 工作区信任”边界内；不要自动运行 `runOn: folderOpen`。

---

### 3.5 调试（DAP / debugpy）

**证据〔检索〕**
- `extension.js@421067-421109`：`getDebugpyPath()` → `join(n,"adapter")` → `DebugAdapterExecutable(python, [adapterPath, ...])`，日志 `DAP Server launched with command`。
- `extension.js@434861`：`resolveDebugConfiguration` 按 `attach`/`launch`/`test` 分派；`@454259` 用 `getDebugConfiguration` + `startDebugging`；`@462040` 定义 `DebugPurpose = { DebugTest: "debug-test", DebugInTerminal: "debug-in-terminal" }`。
- `package.json:688` `python.testing.debugPort = 3000`；`package.json:1056` `purpose` 枚举 `debug-test` / `debug-in-terminal`。
- debugpy 扩展自带 `bundled/libs/debugpy/adapter`（目录存在）；`type: "debugpy"`（`package.json:616`）。
- VS Code API：`DebugAdapterDescriptorFactory`（17238）、`DebugAdapterExecutable`（17115）、`startDebugging`（17662）。

**VS Code 做法**：扩展注册 `DebugConfigurationProvider` + `DebugAdapterDescriptorFactory`，把 DAP adapter 作为子进程拉起（stdio 或 server 端口），VS Code 前端实现 DAP client。

**迁移可行性**：中偏低。浏览器端没有 DAP client；需要在 Host 起 debugpy adapter（`python -m debugpy.adapter` 或 bundled adapter），再用 WebSocket 把 DAP 消息双向转发给面板。面板还要实现：断点、暂停/继续/单步、调用栈、变量树、watch、evaluate、输出重定向。**这不是“接一个库”，而是一个调试器 UI**。

**工作量**：L（保守 1–2 周；只做“断点 + 单步 + 变量 + 输出”也要 1 周）。

**风险/折衷**：debugpy 必须能被**目标解释器** import（或把 adapter 目录塞进 `PYTHONPATH`）；子进程/多线程/远程 attach 会让状态机复杂度翻倍；一旦做不完整，“能调试”会变成误导。建议先做**只读调用栈 traceback**，不叫 debug。

---

### 3.6 符号大纲

**证据〔检索〕**
- VS Code：`DocumentSymbolProvider`（3638）；Python 扩展通过 `vscode-languageclient` 转发 `textDocument/documentSymbol`（`extension.js@32962`），真实数据来自 Pylance。
- 本插件：`lib/tests.js:4-20` 已用 `python -c` 跑 `ast.parse`，产出函数/类的 `{id,name,kind,line}`，这是同一类能力。

**VS Code 做法**：`outline.focus`（〔推断〕）打开 Outline 视图，数据来自 `DocumentSymbolProvider`；支持嵌套 `DocumentSymbol[]` 与扁平 `SymbolInformation[]`。

**迁移可行性**：高。扩展 AST_SCRIPT：类/函数/方法 + 赋值（模块级常量）+ `__all__`，返回 `{name, kind, line, children}`；前端在侧栏渲染树，点击 `revealRange`（d.ts:1360）等价物（textarea 用 `scrollTop` + `setSelectionRange`）。

**工作量**：S（Host 脚本 + 树 UI）。

**风险**：动态定义（`globals()`、装饰器生成）会漏；语法错误文件返回空树即可，不要报错打断编辑。

---

### 3.7 转到定义

**证据〔检索〕**
- VS Code：`DefinitionProvider`（2925）；Python 扩展的 `DefinitionFeature`（`extension.js@1775064`）只是 LSP 客户端；真实解析在 Pylance。
- 本插件：无。

**VS Code 做法**：`editor.action.revealDefinition`（〔推断〕）→ `provideDefinition` 返回 `Location | Location[]`，支持 peek。

**迁移可行性**：中。两条路：
1. **AST 近似**（推荐先做）：建“模块 → 顶层符号”索引，解析 `import x` / `from m import y` / `x.y` 的最长前缀，跳到定义行；跨文件用 `sys.path`/工作区根推断。命中率对普通项目够用。
2. **JediLSP**：Python 扩展里确实打包了 `python_files/lib/jedilsp`（pygls 实现的 Jedi LSP），可作为本地 LSP 进程。但这是复用 VS Code 扩展内的第三方代码，许可/版本/维护都要评估。

**工作量**：AST 版 M；LSP 版 L。

**风险**：近似版会“跳错”，必须在 UI 上标注“近似跳转”；不要承诺 Pylance 级。

---

### 3.8 重命名

**证据〔检索〕**：`RenameProvider`（4209）、`registerRenameProvider`（15316）；Python 扩展 `RenameFeature`（`@1886576`）；Pylance 有 `python.analysis.renameInDocstrings` 等设置。
**VS Code 做法**：`editor.action.rename`（〔推断〕）→ `prepareRename` + `provideRenameEdits` → `WorkspaceEdit`。
**迁移可行性**：低。没有语义索引就无法安全改引用；同文件正则改名会把字符串/注释改坏。
**工作量**：L。
**建议**：不做。若一定要，只做“同文件、同名 token、预览 diff 后确认”，并明确标注不安全。

---

### 3.9 查找替换

**证据〔检索〕**
- VS Code：`TextEditor.selections`（585）支持多选区；`TextEditorEdit.replace`（1408）应用替换；核心命令 `actions.find` / `editor.action.startFindReplaceAction`（〔推断〕）。
- 本插件：只有 quick open 的 `/search`（按文件名，`routes.js:185`），没有 buffer 内查找。

**VS Code 做法**：查找浮层支持正则/大小写/全字/选区，替换支持单个/全部；匹配高亮用 decoration。

**迁移可行性**：高（单文件）。textarea 上：`value.indexOf`/RegExp 找匹配 → 用 overlay 画高亮（现有 highlight 层已具备）→ 替换时 `setRangeText` + 保持 selection。
**工作量**：M（正则、大小写、全字、撤销栈、性能）。
**风险**：大文件（>160k 已降级纯文本）要限制匹配数；替换全部要一次 `setRangeText` 或重建 value，避免 N 次重排。

---

### 3.10 格式化：范围 / 保存时

**证据〔检索〕**
- VS Code：`registerDocumentRangeFormattingEditProvider`（15378）、`registerOnTypeFormattingEditProvider`（15393）；核心命令 `editor.action.formatDocument` / `editor.action.formatSelection`（〔推断〕）；保存时格式化是 `editor.formatOnSave` 设置（〔推断〕，本次未在检索文件中取得）。
- 本插件：`/format`（`routes.js:501`）整文件；`ruff.js:93` `ruff format --stdin-filename -`。

**VS Code 做法**：DocumentFormattingEditProvider 返回整文件 `TextEdit[]`；Range 版只返回选区内 edits；保存时由编辑器在 `onWillSave` 阶段调用。

**迁移可行性**：高。范围格式化可用 ruff 的 `--line-ranges`（需确认本机 ruff 版本支持；不支持就退化为“整文件格式化后只取交集 edits”）。保存时格式化在 `saveFile` 前调用 `/format` 即可。
**工作量**：S（保存时）/ S–M（范围，取决于 ruff 版本）。
**风险**：保存时格式化会改动用户内容，必须可撤销 + 设置项默认关闭；格式化失败不能阻断保存。

---

### 3.11 测试的 Debug

**证据〔检索〕**：`@1016573` 创建 `Debug Tests` profile（`TestRunProfileKind.Debug`）；测试调试用 `purpose: ["debug-test"]`（package.json:1056），`python.testing.debugPort`（688）。
**结论**：与 3.5 同源，依赖 DAP。**不建议**在 DAP 之前单独做“测试 debug”，否则只能得到 `pytest --pdb` 式交互，而面板没有 stdin 终端。

---

### 3.12 测试的 Coverage

**证据〔检索〕**
- Python 扩展：`@1016695` `Coverage Tests` profile；`run_pytest_script.py:38-50` 在 `COVERAGE_ENABLED=True` 时追加 `--cov=. --cov-branch`（用户已写 `--cov` 则不覆盖）；`__init__.py:121-129` 校验 `pytest_cov` 并给出“请先安装 pytest-cov”的错误；`__init__.py:497-577` 用 `coverage.Coverage().load()` + `analysis2/branch_stats` 生成 `lines_covered` 并 JSON 回传。
- VS Code API：`TestRunProfileKind.Coverage`（18557）。

**VS Code 做法**：TestRunProfile 的 Coverage kind；`loadDetailedCoverage` 返回 `FileCoverage`，编辑器用 decoration 画行覆盖。

**迁移可行性**：高。Host 跑 `pytest --cov --cov-report=json:<tmp>`（或 `coverage json`），读 `files[path].executed_lines/missing_lines`，前端用 decoration 画绿/红行；测试树节点显示百分比。
**工作量**：M（依赖安装检测、路径映射、分支覆盖、大文件性能）。
**风险**：`pytest-cov` 不在用户环境时要给“一键安装到 .venv”的明确提示，不能静默失败；coverage 数据里的路径可能是绝对路径/相对路径，需统一。

---

### 3.13 pytest 参数

**证据〔检索〕**：`python.testing.pytestArgs`（`package.json:700`）、`pytestEnabled`（709）、`pytestPath`（`extension.js@163194` 默认 `"pytest"`）、`cwd` 设置。
**VS Code 做法**：设置项 + 测试控制器拼 argv；也支持 `pytest.ini`/`pyproject.toml` 自动读取。
**迁移可行性**：高。设置里加 `pytestArgs: string[]`，拼到现有 `runSingleTest`/整文件测试命令后面；再加 `cwd`。
**工作量**：S。
**风险**：参数里可能有 `-k`/`--cov` 等会改变行为的项；要做 shell-safe 拆分（不要 `split(' ')`）。

---

### 3.14 环境变量与 `.env`

**证据〔检索〕**：`python.envFile` 默认 `${workspaceFolder}/.env`（443）；launch 配置块含 `env` 与 `envFile`（982 起，`justMyCode` 在 1006）；`extension.js@158802` 配置对象里有 `envFile` 字段；VS Code `EnvironmentVariableCollection`（12894）。
**VS Code 做法**：`python.envFile` 在扩展激活/运行/测试时解析为进程环境；launch 的 `env`/`envFile` 只作用于调试会话；终端激活时注入。
**迁移可行性**：高。Host 写一个 20 行的 dotenv 解析（KEY=VALUE、引号、`export`、注释），合并优先级 `process.env < .env < launch.env < 请求 env`。
**工作量**：S。
**风险**：不要覆盖 `PATH`/`PYTHONPATH` 之外的系统关键变量；UI 要能显示“最终生效的环境”以便排查。

---

### 3.15 运行选中 / 终端中运行

**证据〔检索〕**
- `python.execSelectionInTerminal`（`package.json` keybinding `shift+enter`）；`python.execInTerminal`；`extension.js@292551` 先 `sendText` 激活环境再 `sleep(500)`；`@324947` 有 shell integration 时 `executeCommand`，否则 `sendText`。
- 本插件：`/run` 只接受 `.py` 文件路径，不支持“选中文本”。

**VS Code 做法**：把选中文本写进临时文件或用 `python -c`，再发到集成终端；`python.terminal.executeInFileDir` 决定 cwd。
**迁移可行性**：中。面板没有集成终端；“运行选中”可以 `python -c "<选中>"` 或临时文件 + 输出面板，交互式 `input()` 会卡住。
**工作量**：S–M。
**风险**：多行选中 + 缩进容易 SyntaxError；应提示“选中片段按脚本运行，不含文件上下文”。**终端复用**（把 DSH Session 终端嵌进面板）不建议做——生命周期、焦点、清屏、ANSI 都是坑。

---

### 3.16 多根工作区

**证据〔检索〕**：`workspace.workspaceFolders`（14057）、`getWorkspaceFolder`（14120）、`onDidChangeWorkspaceFolders`（14110）；Python 扩展 `@3788` 有 `hasMultipleWorkspaces()`，测试/解释器按 workspace 维度缓存。
**VS Code 做法**：一个窗口多个 root，每个 root 独立设置/解释器/测试项目。
**迁移可行性**：中。当前 `routes.js` 所有接口都是单 `root`；要改成 `roots: string[]` + 每 root `settingsKey`，前端文件树做多根分区。
**工作量**：M–L（涉及设置、缓存、测试、解释器、watch 的全部 key）。
**建议**：等单根体验稳定后再做；先做“最近工作区切换”成本更低。

---

### 3.17 git blame / 差异

**证据〔检索〕**
- 内置 git 扩展 `resources/app/extensions/git/package.json` 的 `contributes.commands` 含：`git.openChange`（工作区 diff）、`git.timeline.openDiff`、`git.blame.toggleEditorDecoration`、`git.stageSelectedRanges`。
- VS Code API：`TextEditor.setDecorations`（1352）、`createTextEditorDecorationType`（1347）。
- 本插件：已有“跟随打开 + 差异”视图（任务描述），但没有 git 数据。

**VS Code 做法**：`git blame` 逐行 porcelain → 每行 decoration（作者/时间，灰色小字）；diff 用 `git.openChange` 或 SCM 视图。
**迁移可行性**：高（只读 blame/diff）。Host 跑 `git blame --line-porcelain -- <file>`（或 `git blame -L`），解析 `author time summary`；前端在行尾画 decoration。diff 已有现成视图，接 `git diff --no-color` 即可。
**工作量**：M（仓库发现、工作区外路径、大文件、二进制、未跟踪文件）。
**风险**：`git` 不在 PATH 要降级提示；blame 对未提交行显示 `Not Committed Yet`；不要在每次输入时重跑，按保存/切换节流。

---

### 3.18 命令面板式操作

**证据〔检索〕**：`commands.registerCommand`（10990）、`window.showQuickPick`（11421）；Python 扩展 `contributes.commands` 23 条 + `menus.commandPalette` 的 `when` 条件（`package.json` 的 menus 段）。
**VS Code 做法**：`workbench.action.showCommands`（〔推断〕）列出所有命令 + keybinding + when 过滤。
**迁移可行性**：高。复用现有 quick open 浮层，列出“运行文件/运行测试/格式化/修复/大纲/查找/切换解释器/打开 launch 配置”等动作，支持前缀过滤与最近使用。
**工作量**：S。
**风险**：命令要有 `enablement`（无 Python 文件时禁用运行），否则会出现“点了没反应”。

---

### 3.19 多光标 / 折叠 / minimap / 面包屑（编辑器内核类）

**证据〔检索〕**：`TextEditor.selections`（585）、`FoldingRangeProvider`（5803）、`registerFoldingRangeProvider`（15473）；本插件 `client.js:1398` 是单个 `<textarea>`。
**判断**：`<textarea>` 原生只有一个 selection/caret，**多光标不可能**在不换内核的前提下做好；折叠需要“隐藏行 + 行号映射”，在 textarea 上只能做假的（滚动错位）；minimap 需要逐行渲染；面包屑可基于 3.6 的大纲做，成本最低。
**工作量**：多光标/折叠/minimap = L（引入 CodeMirror 6 或 Monaco 并重写高亮/滚动/快捷键）；面包屑 = S（复用大纲）。
**建议**：不做前三者；面包屑可以在做大纲时顺手加。

---

### 3.20 Pylance / IntelliSense / Jupyter（不建议）

**证据〔检索〕**：Python 扩展 `extensionPack` 包含 `ms-python.vscode-pylance`；Pylance `package.json` 有 100+ `python.analysis.*` 设置，主入口 `dist/extension.bundle.js`；Jupyter 是另一套 `ms-toolsai.jupyter`。
**原因**：完整补全/类型检查/自动导入/Notebook 需要长期维护的语言服务器与 Notebook 运行时；右栏面板的定位是“轻量编辑 + 运行 + 诊断”，不是 IDE 替代。把 ruff 诊断做好、把大纲/跳转做到“近似可用”，收益远大于半个 IntelliSense。

---

## 4. 建议的落地顺序（按依赖关系）

1. **P1（1–2 天）**：单条 quick fix（safe only）+ 保存时格式化（默认关）+ 选区格式化（ruff 版本探测）。
2. **P1.5（半天）**：launch.json 补 `module/pythonArgs/cwd/console/envFile`，把“已实现”写回文档。
3. **P2（1–2 天）**：AST 大纲 + 面包屑 + 命令面板 + 同文件“转到定义（近似）”。
4. **P3（2–3 天）**：pytest 参数、`.env` 注入、coverage 行高亮、`.venv` 内 `pytest-cov` 检测/安装提示。
5. **观察项**：git blame/diff（只读）、tasks.json（白名单）。
6. **单独立项**：DAP/debugpy spike（先只做 attach + 断点 + 调用栈，不做 evaluate）。

---

## 5. 证据与推断边界

**本次实际检索到（可直接复核）**
- fuse 9 项及 offset（REA `inspect_electron_fuses`，`Code.exe` sha256）。
- VS Code 1.148.0 / commit `661626d0e7`（`package.json`、`product.json`）。
- Python 扩展 `package.json` 的 `extensionPack`、`contributes.debuggers`（launch 27 / attach 14 字段）、`python.testing.*`、`python.envFile`、`python.terminal.*` 行号。
- `extension.js` 的 offset：`172333`（命令枚举含 `python.debugInTerminal`）、`292551`（终端激活 + `sleep(500)`）、`324947`（shell integration vs `sendText`）、`421067`（`DebugAdapterExecutable` 拉起 debugpy adapter）、`434861`（`resolveDebugConfiguration` 分派）、`454259`（`debug-in-terminal` → `startDebugging`）、`462040`（`DebugPurpose`）、`1015755/1016457/1016573/1016695`（测试控制器与 Run/Debug/Coverage 三 profile）、`614218/615388`（仅 launch.json 的 code action）、`32962/33273/1775064/1886576/1818916`（LSP 客户端能力）。
- `python_files/vscode_pytest/run_pytest_script.py`、`__init__.py`、`testing_tools/socket_manager.py` 的 coverage/socket 行号。
- debugpy 扩展 `type: "debugpy"`、命令 id、`bundled/libs/debugpy/adapter` 目录。
- 内置 git 扩展的命令 id（`git.openChange`、`git.blame.toggleEditorDecoration` 等）。
- 本插件 `lib/launch.js`、`lib/ruff.js`、`lib/routes.js`、`lib/tests.js`、`client.js` 的实现与行号。

**属于推断（未在本次检索文件中直接取得）**
- VS Code 核心命令 id：`editor.action.quickFix`、`actions.find`、`editor.action.startFindReplaceAction`、`editor.action.formatDocument`、`editor.action.formatSelection`、`editor.action.rename`、`editor.action.revealDefinition`、`outline.focus`、`editor.fold`、`workbench.action.showCommands`、`workbench.action.tasks.runTask`、`workbench.action.debug.start`、`workbench.action.terminal.toggleTerminal`。这些是稳定的公开命令名，但按约束没有在 25 MB `workbench.desktop.main.js` 中逐条检索。
- `editor.formatOnSave` 为 VS Code 核心设置（d.ts 不包含设置项）。
- ruff JSON 的 `fix.edits` 字段形状（由 `ruff.js` 消费 `item.fix` 与 ruff 公开输出格式推知，未实际打印样本）。
- “textarea 无法多光标/折叠”属于对 `client.js:1398` 单 `<textarea>` 实现的直接推论。
- `python.envFile` 在运行/测试时的具体注入时机（扩展里只看到配置字段与 env 服务，未逐条追踪调用链）。

> 若要把其中任何“推断”升级为“检索”，最小复核动作：对 `workbench.desktop.main.js` 做**单条** `Select-String`（不整份解析），或打印一份真实 ruff `--output-format=json` 样本；本次按任务约束未做。

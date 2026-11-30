# gap-remaining：尚未迁移的 VS Code 有用功能（价值/成本排序）

> 只读取证：未运行 VS Code、未安装、未改源码/README、未 commit。唯一写入本文件。
> 对象：`dsh-code-editor@0.8.1`（commit `d98e216`）+ 10:16 时另一智能体**未提交**的 `client.js` / `scripts/test-client.mjs`（0.8.2 面板内对话框、刷新保留展开、测试空状态提示）；VS Code **1.148.0**（commit `661626d0e7`）、Python 扩展 **2026.10.0**。
> 标记：**【检索】**＝本次在文件中定位到（行号/offset/命令 id/默认值）；**【推断】**＝按 API 契约、Electron/Chromium 平台行为或产品交互推断；对 25 MB `workbench.desktop.main.js` 只做字面 `indexOf`，未整份解析。

---

## 0. 最值得做的 3 项

### 1）Test Explorer 2.0：让“运行测试”真的能跑、能看懂（M–L，P1）

- **为什么**：这是用户“运行测试没看出用处”的根因，不是 UI 问题。当前只解析**当前文件**的 `test*`；没装 pytest 时，单测回退 `unittest` 对普通 `test_foo()` 直接失败；整文件回退更糟：只要源码里出现 `unittest` 字样，就跑 `python -u file`，文件若没有 `unittest.main()` 会**一个测试都没跑却 exit 0 → 返回 `passed:true`（假通过）**（`exec.js:278-289`）。运行全部**不更新每条测试的状态**；没有 coverage、没有测试树、没有失败详情。README 却把 Test Explorer 标成 ✅（`README.md:126`）。0.8.2 WIP 只在空状态加了提示与示例（`tests.emptyHint`），没有修执行/结果。
- **做什么**：pytest 检测/一键安装 → `pytest --collect-only` 发现（没有 pytest 时明确提示而不是假回退）→ `--junitxml` 解析每条 pass/fail/duration/message → 测试树（文件/类/函数）→ coverage（`--cov-report=json`）→ pytest 参数与 `.env`。测试 debug 放到 DAP 立项，不在这一批。
- **证据强度：强**。代码侧 `lib/tests.js:6-57`、`lib/exec.js:258-289`、`client.js:2847-2896`；VS Code 侧 `tests.createTestController`（d.ts:18551）、`TestRunProfileKind`（18557）、`loadDetailedCoverage`（18679）；Python 扩展 `@1015755/1016457/1016573/1016695` 三个 profile、`run_pytest_script.py:38-50`、`__init__.py:497-577`。

### 2）0.8.2 对话框/根目录/刷新的收尾与验收（S，P1）

- **为什么**：0.8.1（已发布）有 7 处 `window.prompt`、3 处 `window.confirm`；Electron 渲染器不支持 `prompt`，新建/重命名/运行参数/手输解释器会静默失败或抛 `TypeError`。刷新会清空 `expanded` 并回到根目录；`cwd` 为空时 `root===''`，新建禁用、搜索报 `invalid-root`、刷新 no-op——正好是“搜索/刷新/新建失效”的三连。
- **做什么**：0.8.2 工作区 WIP 已把树/工具栏/关闭/参数/解释器全部换成 `DialogHost`，并让刷新保留展开；**但 package 仍是 0.8.1、未提交、README 仍写“树内输入仍是 window.prompt”**。需要：发布 0.8.2、确认 0 处功能 `prompt/confirm`、根目录空/失效时有明确引导、刷新保留展开、搜索在 root 空时禁用并解释。
- **证据强度：强（代码）+ 中（Electron 平台行为）**。`git show d98e216:client.js` 计数 7 prompt/3 confirm；工作区 WIP 现在功能 0 处（只剩注释），`DialogHost` 已挂载；`TreePane` 刷新逻辑 `client.js:1714-1737`；根目录状态 `client.js:2088/2150-2165/3443`。

### 3）搜索质量：`.gitignore` + 流式 + 全量匹配染色 + 替换撤销（M，P2）

- **为什么**：当前 `/grep` 是字面量、最多 1000 条/3000 文件、整包返回、每行只取第一个匹配、不读 `.gitignore`；文件内替换没有全量匹配染色、替换全部没有独立撤销、正则替换不展开 `$1`。用户说“搜索失效”可能是 root 空/过长 query，也可能是结果太慢/太少；先把搜索做成可信工具，再谈 replace in files。
- **做什么**：复用 `ignore` 规则（或读 `.gitignore`）、NDJSON 流式返回、每行多匹配/高亮、替换全部前快照（单次撤销）、错误信息直接显示；`replaceInFiles` 继续不做。
- **证据强度：强（代码与默认值）**。`lib/files.js:403-482`（1000/3000/1MiB、literal）、`grepFiles` 注释；VS Code `search.useIgnoreFiles` 默认 true（@20849226）、`search.maxResults` 默认 20000（@4315076）、`workbench.action.replaceInFiles`（@20825600）；当前 README:195-196 已承认部分限制。

---

## 1. 用户抱怨的静态分诊（搜索/刷新/新建失效）

| 症状 | 0.8.1 静态原因 | 0.8.2 WIP 状态 | 验证方法 |
| --- | --- | --- | --- |
| 新建/重命名/运行参数/手输解释器没反应 | `window.prompt` 在 Electron 渲染器不实现；工具栏 `createFile`/`createFolder` 只判断 `=== null`，`undefined` 会 `name.replace` 抛错；树内 `createEntry` 对非字符串静默 return | WIP 已改 `askText` + `DialogHost`（`client.js:2195-2230/3279/3297/4153`），功能 prompt 0 处 | 在 Electron/桌面端打开 → 新建文件/重命名/参数编辑；看控制台是否有 `prompt` 错误 |
| 刷新没反应/树被折叠 | 0.8.1 的 `reloadToken` effect 会 `setLevels({})`、`setExpanded(new Set(['']))`，刷新等于回到根并折叠 | WIP 改为保留 `expanded` 并逐个 `loadLevel`（`:1714-1737`）；SSE 也会 bump reload | 展开子目录 → 新建文件 → 点刷新；看子目录是否保留并出现新文件 |
| 搜索报错/没结果 | `root===''` 或 root 失效时 `/grep` 返回 `invalid-root`；空 query/超 200 字符返回 400；搜索按钮在 root 空时未禁用 | WIP 未改搜索；仍是字面量、1000/3000、整包 | 看搜索面板错误文案；检查 `root` 输入框是否为空/失效 |
| 三件一起失效 | `cwd` 未就绪/未注入 → `root===''`，树显示“没有可用的工作区目录”，新建禁用、搜索 `invalid-root`、刷新 no-op | 0.8.2 未改根目录初始化 | 打开面板先看根目录输入框；在控制台打印 `useSessions/sessionId` 的 cwd |
| 0.8.2 仍装的是 0.8.1 | package 仍是 `0.8.1`，WIP 未提交；README 仍写 `window.prompt` | 需要发版/提交 | `package.json:3`、`git status`、`README.md:197` |

> 结论：新建/刷新的最可能原因是 0.8.1 的 `prompt` 与刷新重置；搜索更可能是 root 空/失效或请求 400，而不是 `/grep` 算法本身。0.8.2 WIP 已修前两者，搜索和根目录引导未修。

---

## 2. 功能总表（价值/成本）

工作量：S ≤0.5 天、M 1–3 天、L ≥1 周。顺序：P1 现在做、P2 下一批、P3 可排期、P4 暂缓、❌ 不建议。

| 功能 | VS Code 证据 | 面板可行性 | 工作量 | 建议顺序 |
| --- | --- | --- | --- | --- |
| Test Explorer 2.0（发现/结果/树/coverage） | `tests.createTestController` d.ts:18551、`TestItem` 19061、`TestRunProfileKind` 18557、`loadDetailedCoverage` 18679；Python 扩展三 profile @1016457/1016573/1016695【检索】 | 高：Host 已有 Python/子进程；需要 pytest 与 XML 解析 | M–L | **P1** |
| 面板内对话框/根目录/刷新 | Electron `prompt` 不支持【推断】；WIP 已有 `DialogHost`；刷新/根目录为插件实现 | 高：纯前端 | S | **P1** |
| 搜索质量（`.gitignore`/流式/多匹配染色） | `search.useIgnoreFiles` true @20849226；`search.maxResults` 20000 @4315076；`workbench.action.findInFiles` @20817692【检索】 | 高：Host 已有 grep，可加 ignore 与 NDJSON | M | **P2** |
| coverage | `TestRunProfileKind.Coverage` 18557、`loadDetailedCoverage` 18679；`run_pytest_script.py:38-50`、`__init__.py:497-577`【检索】 | 高：`pytest --cov --cov-report=json` | M | **P2** |
| pytest 参数 + `.env` | `python.testing.pytestArgs` package.json:700；`python.envFile` 443；launch `envFile` 982【检索】 | 高：settings + `runProcess` env | S | **P2** |
| 面包屑 | `DocumentSymbolProvider` d.ts:3638；`breadcrumbs.enabled` 默认 true @7405863【检索】；UI 为【推断】 | 高：复用 0.8.1 大纲 | S | **P2** |
| workspace symbol | `WorkspaceSymbolProvider` 3665、`registerWorkspaceSymbolProvider` 15290；LSP `workspace/symbol` `extension.js@33203`【检索】 | 中：需要跨文件 AST 索引 | M | **P3** |
| git blame / diff | 内置 git 扩展命令 `git.openChange`、`git.blame.toggleEditorDecoration`【检索】；`setDecorations` d.ts:1352 | 高：git CLI + 现有 diff | M | **P3** |
| 选区格式化 | `registerDocumentRangeFormattingEditProvider` 15378；`editor.action.formatSelection` @3095081【检索】 | 高：ruff `--line-ranges` 或整文件裁剪 | S | **P3** |
| 单条 code action | `CodeActionKind.QuickFix` 2742、`CodeActionProvider` 2745；ruff `fix.edits`【推断】 | 高：已有诊断/`fixable` | S | **P3** |
| 粘贴格式化 | `registerDocumentPasteEditProvider` 15558；`editor.formatOnPaste` 设置【推断】 | 高：textarea paste 事件 | S | P4 |
| format on type | `registerOnTypeFormattingEditProvider` 15393；Pylance `[python] editor.formatOnType=true` package.json:309【检索】 | 中：轻量缩进，不跑 ruff | M | P4 |
| 消息提示/进度 | `window.withProgress` d.ts:11622、`showInformationMessage` 2173【检索】 | 中：现有 toast；长任务需要进度 | S–M | P4 |
| 设置 UI | `workbench.action.openSettings2` @601800【检索】 | 中：当前只有 JSON/命令 | M | P4 |
| tasks.json | `TaskProvider` 9227、`registerTaskProvider` 9359【检索】 | 中：读 jsonc + 执行 shell | M | P4（信任边界） |
| 多根工作区 | `workspace.workspaceFolders` 14057、`getWorkspaceFolder` 14120【检索】 | 中低：全链路 root 化 | L | P4 |
| find in files 替换 | `workbench.action.replaceInFiles` @20825600【检索】 | 中：写盘 + 撤销/预览 | M | P4（高风险） |
| 键位自定义 | `workbench.action.openGlobalKeybindings` @1369435；`contributes.keybindings`【检索】 | 中：前端 keymap | M | P4 |
| rename 符号 | `RenameProvider` 4209、`registerRenameProvider` 15316；`editor.action.rename` @3251301【检索】 | 低：无全工作区语义索引 | L | 暂缓 |
| 调试（debugpy/DAP） | `DebugAdapterExecutable` 17115、`DebugConfigurationProvider` 17071、`startDebugging` 17662；`extension.js@421067`【检索】 | 低：DAP 代理 + 调试 UI | L | 单独立项 |
| 断点 | `debug.addBreakpoints` d.ts:17676【检索】 | 低：随 DAP | L | 随调试 |
| call hierarchy | `CallHierarchyProvider` 5968、`registerCallHierarchyProvider` 15495【检索】 | 低：需要 LSP 语义 | L | 暂缓 |
| 多光标 | `TextEditor.selections` d.ts:585；`editor.action.insertCursorBelow` @3636023【检索】 | 低：单个 textarea | L | ❌ |
| 折叠 | `FoldingRangeProvider` 5803；`editor.fold` 命令【推断】 | 低：textarea 无行映射 | L | ❌ |
| minimap | `editor.action.toggleMinimap` @22934048【检索】 | 低：需要渲染层 | L | ❌ |
| 在终端中运行 | `Terminal.sendText` 7731、`shellIntegration.executeCommand` 7885；`extension.js@292551/324947`【检索】 | 低：面板无终端 | M | ❌ |
| Pylance / IntelliSense | Python 扩展 `extensionPack` 含 Pylance；Pylance 100+ `python.analysis.*`【检索】 | 低：LSP + 二进制 | L | ❌ |
| Jupyter | `ms-toolsai.jupyter` 已装；Notebook API【检索】 | 低：Notebook 运行时/UI | L | ❌ |
| 插件扩展点（VS Code API） | `vscode` 扩展宿主；DSH 是另一套插件 API【检索/推断】 | 低：不是 workbench | L | ❌ |

---

## 3. 推荐项的验收标准

### 3.1 Test Explorer 2.0（5 条）

- [ ] 未安装 pytest 时，测试面板显示“安装 pytest 到当前解释器”的可点击按钮；点击后 `pip install pytest` 成功，失败有 stderr。
- [ ] 对 `test_*.py` 执行 `pytest --collect-only -q`，测试树按“文件 → 类 → 函数”展示，参数化用例显示为 `test_x[param]` 且可单独运行。
- [ ] 运行全部后，每条测试分别显示 pass/fail/duration；失败项可展开看 traceback 首行与文件:行，不再只靠整文件退出码；若一个测试都没执行，显示“0 tests / 未执行”而不是 pass。
- [ ] 测试 debug 按钮暂时隐藏或禁用并说明“随 DAP 提供”，不出现点了没反应的假按钮。
- [ ] 测试运行使用 settings 里的 `pytestArgs` 与 `.env`；命令行在输出面板可见。

### 3.2 对话框/根目录/刷新（5 条）

- [ ] 在 Electron 桌面端新建文件、重命名、编辑运行参数、手输解释器：全部弹出面板内对话框；`window.prompt` 0 次调用（可在控制台 monkey-patch 断言）。
- [ ] 对话框支持 Enter 确认、Esc 取消、点遮罩取消、焦点自动进入输入框；取消不产生文件。
- [ ] 根目录为空或失效时，顶部显示明确引导（选择目录/重置），搜索按钮禁用并解释“先选择工作区”，新建禁用。
- [ ] 展开 `src` 后在 `src` 内新建文件、点刷新：`src` 仍展开，新文件出现；不会回到根目录。
- [ ] package.json 版本 ≥0.8.2，README 删除“树内输入仍是 window.prompt”，changelog 记录修复。

### 3.3 搜索质量（4 条）

- [ ] 根目录 `.gitignore` 写 `secret/` 后，`secret/` 不出现在结果；`node_modules`/`.git`/`.venv` 仍默认排除。
- [ ] 结果以 NDJSON/分批到达：输入后 <500ms 出现第一批；扫描中可取消，取消后进程停止。
- [ ] 同一行有 2 个匹配时返回 2 个 range（或至少 2 条），点击任一 range 选中正确文本。
- [ ] 超过 1000 条/3000 文件时显示截断提示；查询 201 字符/空串返回 400 并在面板显示原因。

### 3.4 coverage（3 条）

- [ ] 运行测试并开 coverage 后，文件行号槽显示绿/红；测试树显示覆盖率百分比。
- [ ] 未安装 pytest-cov 时返回 `coverage-unavailable` 并给安装按钮，不显示“全 0%”。
- [ ] 取消/超时后临时 coverage JSON 被清理；重复运行不会叠加旧数据。

### 3.5 pytest 参数 + `.env`（3 条）

- [ ] `pytestArgs=["-k","smoke"]` 后命令行包含 `-k smoke`；带空格参数按一个 argv 传递。
- [ ] `.env` 的 `FOO=bar` 在测试子进程可见；launch.json `env` 覆盖 `.env`；请求 `env` 覆盖两者。
- [ ] 坏 `.env` 行只提示不阻断；PATH 不被空值覆盖。

### 3.6 面包屑（3 条）

- [ ] 光标在 `A.f` 内显示 `mod.py › A › f`；点 `A` 跳到类行。
- [ ] 光标在模块顶层只显示 `mod.py`；语法错误文件不显示空白条。
- [ ] 切文件 200ms 内更新；与大纲共用 AST，不额外起进程。

### 3.7 workspace symbol（3 条）

- [ ] `Ctrl/Cmd+T` 输入 `User` 返回工作区类/函数，显示 `path:line`；选择后打开并定位。
- [ ] 索引上限（5000 符号/2000 文件）生效，超限提示截断，不冻结 UI。
- [ ] 索引未建好时显示“索引中…”而不是空列表；排除 `WALK_SKIP` 目录。

### 3.8 git blame（3 条）

- [ ] 已跟踪文件行尾显示 `author, 2d`；点击显示 commit hash/message。
- [ ] 修改一行后 diff 只显示该行；未跟踪文件提示“未跟踪”而不是报错。
- [ ] `git` 不在 PATH 时功能隐藏/提示，不影响编辑与运行。

### 3.9 选区格式化（3 条）

- [ ] 选中第 10–12 行格式化，仅这三行变化，其余字节不变。
- [ ] 无选区时走整文件格式化；失败不改 buffer。
- [ ] ruff 不支持 range 时降级整文件并提示，不静默改全文。

### 3.10 单条 code action（3 条）

- [ ] 两条可修诊断，点第一条只改第一条，`fixedCount=1`；点“修复全部”两条都改。
- [ ] 只应用 safe fix；unsafe 不显示或需显式开关。
- [ ] 修复后行号不漂移（按 offset 倒序），重新检查只显示剩余问题。

---

## 4. 交叉核对 README/代码：哪些是“假迁移/名不副实”

| # | README 声明 | 代码实际 | 判定 |
| --- | --- | --- | --- |
| 1 | `Test Explorer（pytest / unittest） ✅`（README:126） | 只解析**当前文件**的 `test*`（`tests.js:6-24`）；单测缺 pytest 时 `runSingleTest` 直接走 `unittest module.id`（`tests.js:42-57`），普通 `test_foo()` 必失败；运行全部不更新每条状态（`client.js:2481-2489`）；无测试树/coverage/debug；WIP 只加空状态提示 | **最明显的名不副实** |
| 2 | “pytest 可用时用 pytest，否则回退 unittest”（README:25/72） | 整文件回退只检查源码里是否有 `unittest` 字样，然后 `python -u file`；没有 `unittest.main()` 时可能 0 退出 → **假通过**（`exec.js:258-289`）；单测回退不检查，plain pytest 函数直接失败 | **overstated + 可能假通过** |
| 3 | `Search in Files ✅`（README:137） | 字面量、1000/3000、不读 `.gitignore`、不跟随 symlink、整包、每行只取第一个匹配（`files.js:403-482`） | **部分降级**（README:196 已承认部分） |
| 4 | 文件操作/新建/重命名 ✅（README:197） | 0.8.1 用 `window.prompt`；Electron 不支持，工具栏新建可能 `TypeError`；0.8.2 WIP 已换 `DialogHost`，但**未发布**、README 仍写 prompt | **环境性假迁移**（0.8.1） |
| 5 | 查找/替换 ✅（README:195） | 无全量匹配染色、替换全部无独立撤销、正则替换不展开 `$1`（README 已承认） | **部分降级** |
| 6 | 删除 ✅（README:197） | 永久删除、不进回收站、不可撤销（README 已承认） | **有意降级** |
| 7 | 发布说明/任务：“面板内对话框（0.8.2 修复中）” | 工作区 WIP 有 `DialogHost` 且已挂载；package 仍 0.8.1；无 README/changelog | **未发布**，不能算已完成 |
| 8 | 刷新/根目录（README 未承诺） | 0.8.1 刷新会折叠；WIP 已修；root 空仍无引导 | 0.8.1 bug，WIP 部分修复 |
| 9 | `client.js` 描述（README:222） | 仍写“标签/树/编辑/高亮/预览/跟随/差异/运行/问题/配置/快速打开”，没有文件操作/查找/搜索 | 文档过期 |
| 10 | 0.8.1 变更（README:229） | 只写工具栏新建；未写 prompt 兼容风险 | 需补 0.8.2 |

> “假迁移”结论：**Test Explorer ✅ 是最明显的假迁移**；**0.8.1 的新建/重命名在 Electron 上是环境性假迁移**；搜索/查找/删除是**有文档承认的降级**，不是完全虚构。0.8.2 对话框修复已写在工作区但未发布，不能按“已修复”对外宣称。

---

## 5. 明确不建议做

- **Pylance / IntelliSense / 类型检查**：需要 LSP + 语言服务器二进制 + 长期配置维护；面板定位是轻量编辑，投入产出比最低。
- **Jupyter / Notebook**：独立运行时、单元格 UI、输出渲染、内核管理，等于再做一个产品。
- **完整 DAP 调试 / 断点 / call hierarchy**：浏览器端要 DAP client + 调试 UI + 状态机；只做一半会“看起来能调试”。如必须，单独立项，先 attach + 断点 + 调用栈。
- **多光标 / 折叠 / minimap**：当前是“高亮层 + 单个 textarea”（`client.js:2043`），三者都要换 CodeMirror/Monaco 并重写滚动、行号、快捷键；L 级重构。
- **在终端中运行 / 终端复用**：右栏没有终端；PTY、ANSI、焦点、生命周期不值得，输出面板是有意取舍。
- **VS Code 插件扩展点 / 兼容 VS Code 扩展**：DSH 是另一套插件 API，不是 workbench；做兼容等于重做扩展宿主。
- **rename 符号**：无全工作区语义索引，正则改名会改坏字符串/注释；L 且风险高。
- **多根工作区**：所有路由/设置/测试/解释器要 root 化，L；需求低。
- **find in files 替换**：写盘 + 无全局撤销 + 预览成本，先不做；工作区搜索先做好。
- **键位自定义 / 设置 UI / 消息进度**：低价值/可后置；现有命令面板与 toast 够用。
- **tasks.json**：任意 shell 命令 + 信任边界；除非用户明确需要，先不做。
- **完整 git 集成（stage/commit/push）**：只做只读 blame/diff；写操作交给 git/终端。

---

## 6. 证据与推断边界

### 实际检索到

- VS Code 1.148.0 / commit `661626d0e7`；d.ts：`createTestController` 18551、`TestController` 18716、`TestItem` 19061、`TestRunProfile` 18594、`TestRunProfileKind` 18557、`loadDetailedCoverage` 18679、`DebugAdapterExecutable` 17115、`DebugConfigurationProvider` 17071、`startDebugging` 17662、`addBreakpoints` 17676、`TaskProvider` 9227/9359、`CallHierarchyProvider` 5968、`WorkspaceSymbolProvider` 3665、`RenameProvider` 4209、`FoldingRangeProvider` 5803、`registerOnTypeFormattingEditProvider` 15393、`registerDocumentRangeFormattingEditProvider` 15378、`registerDocumentPasteEditProvider` 15558、`Terminal.sendText` 7731、`shellIntegration.executeCommand` 7885、`withProgress` 11622、`workspaceFolders` 14057。
- workbench 字面定位：`workbench.action.replaceInFiles` @20825600、`workbench.action.findInFiles` @20817692、`workbench.action.tasks.runTask` @601767、`workbench.action.debug.start` @3766597、`workbench.action.openSettings2` @601800、`workbench.action.openGlobalKeybindings` @1369435、`editor.action.insertCursorBelow` @3636023、`editor.action.toggleMinimap` @22934048、`editor.action.formatSelection` @3095081、`editor.action.rename` @3251301、`breadcrumbs.enabled` true @7405863、`search.maxResults` 20000 @4315076、`search.useIgnoreFiles` true @20849226、`search.followSymlinks` true @20849656。
- Python 扩展：`python.testing.pytestArgs` package.json:700、`envFile` 443、`debugPort` 688；`extension.js@1015755/1016457/1016573/1016695`；`run_pytest_script.py:38-50`；`__init__.py:497-577`。
- 本插件：`lib/tests.js:6-57`、`lib/exec.js:258-289`、`client.js:1216/1714-1737/2088/2150-2165/2195-2230/2481-2489/2847-2896/3443/4153`；`git show d98e216:client.js` 7 prompt / 3 confirm / 0 DialogHost；工作区 WIP 功能 0 prompt/0 confirm、`DialogHost` 已挂载；README 行号见 §4。

### 属于推断

- Electron 渲染器不支持 `window.prompt`（返回 null/报 not supported）、`window.confirm` 阻塞：平台行为推断，本次未在 DSH 二进制中定位到该字符串；但 VS Code/Electron 生态一致。
- 用户“搜索/刷新/新建失效”的根因排序：root 为空/失效、0.8.1 prompt、刷新折叠；静态代码只能给出假设，需运行日志确认。
- VS Code 测试树的 UI、coverage 行内染色、blame 行尾装饰、面包屑交互：API/命令已检索，UI 细节推断。
- `editor.formatOnPaste` 默认值、`editor.fold` 命令 id：未逐条检索，按产品行为推断。
- `tasks.json` 信任边界、find-in-files 替换的预览/撤销行为：产品经验推断。

> 升级为检索的最小动作：对 `workbench.desktop.main.js` 单条 `indexOf`（不整份解析），或在 Electron 桌面端点一次“新建文件”看控制台；本次按“只读、不运行”约束未做。

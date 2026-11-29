# 独立 QA 报告 — dsh-code-editor 0.7.0 功能（task-3）

- 任务：独立验收 task-2 的命令面板 / 符号大纲 / 转到定义 / 保存时格式化 / `/symbols` / `/definition`
- 验收人：tester（独立测试智能体，未参与实现）
- 日期：2026-11-29 21:23–21:35（Asia/Shanghai）
- **结论：部分通过（PASS with non-blocking defects）。核心验收点全部 PASS；发现 2 个非阻塞缺陷（`/definition` 在 docstring 内误报、`/symbols` 对 UTF-8 BOM 文件失败），4 条观察/限制。未修改任何源码。**
- 任务板状态：按指令保持 **in_progress**，是否修复由 Lead 决定。

---

## 1. 环境与被测对象

| 项 | 值 |
|---|---|
| 仓库 | `D:\workspace_ai\dsh-test\dsh-code-editor` |
| Git HEAD | `c2acd9299a7479c4f8a1d439fd7f04a779c613fc` — *Correct the README claims the gap audit flagged* |
| 工作区状态 | **dirty**：task-2 实现已写入但**未提交**（`client.js`、`lib/routes.js`、`lib/settings.js`、新增 `lib/symbols.js`、`scripts/*`）。本报告的全部测试都在 dirty 工作区上执行。 |
| 提交号口径 | 被测代码 = HEAD `c2acd92` + 未提交 diff（`git diff --stat`：`client.js +495/−65`、`lib/routes.js +36`、`lib/settings.js +7/−2`、`scripts/*`） |
| package.json version | `0.6.2`（**与任务要求的报告名 0.7.0 不一致；版本号未随功能更新，见观察 O-3**） |
| Node | v24.22.3（win32 x64） |
| OS | Windows 11 家庭版 中文版 10.0.26300 |
| Python（插件自动检测选中） | `C:\Users\liqiang\AppData\Local\Programs\Python\Python312\python.exe` — Python 3.12.10 |
| ruff | 0.17.6（插件自带工具环境，`/lint` 返回的 version） |

并发说明：本会话开始时 `git status` 中没有 `README.md`，21:24:24 时 README.md 被**实现方**修改（+12 行功能说明）。该文件不在本任务的写入范围，也不是测试方的改动；本次测试的代码面（client/lib）未在测试期间变化（最后修改时间早于基线跑测）。

---

## 2. 命令与数字（基线 → 本次验收后）

| 命令 | 基线（task-2 实现方跑出） | 本次（含新增测试） | 说明 |
|---|---|---|---|
| `node scripts/check-files.mjs` | **PASS 7 / FAIL 0** | **PASS 7 / FAIL 0** | 新增 `docs/qa/*` 未破坏 BOM/JSON/manifest 检查 |
| `node scripts/verify.mjs` | **PASS 72 / FAIL 0 / SKIP 1** | **PASS 88 / FAIL 0 / SKIP 1** | +16 条宿主对抗测试；SKIP 仍是 live gateway（本机未启动 57573） |
| `node scripts/test-client.mjs` | **PASS 97 / FAIL 0** | **PASS 123 / FAIL 0** | +26 条客户端对抗测试，全部 PASS |
| `node scripts/test-host-entry.mjs` | **PASS 7 / FAIL 0** | **PASS 7 / FAIL 0** | 未改动该脚本 |
| `node docs/qa/probe-adversarial.mjs`（独立探针，新增） | — | **PASS 37 / FAIL 2**（39 项） | 2 个 FAIL 即本轮发现的 2 个缺陷，见 §5 |

> 数字口径：每条以行首 `PASS`/`FAIL`/`SKIP` 计数。原始输出存于 `docs/qa/logs/`。

复现：

```powershell
cd D:\workspace_ai\dsh-test\dsh-code-editor
node scripts/check-files.mjs
node scripts/verify.mjs
node scripts/test-client.mjs
node scripts/test-host-entry.mjs
node docs/qa/probe-adversarial.mjs   # 退出码 1 = 2 个缺陷仍存在
```

---

## 3. PASS/FAIL 矩阵（逐条对应 task-3 验收点）

“证据”列给出实际执行的断言（不是读代码判断）：`verify#N` = `scripts/verify.mjs` 中的检查，`client#N` = `scripts/test-client.mjs`，`probe#N` = `docs/qa/probe-adversarial.mjs`（独立 HTTP 探针，自建临时工作区）。

### 3.1 `/symbols`

| # | 验收点 | 结果 | 证据 |
|---|---|---|---|
| A1 | 合法 `.py` 返回 class/function/method 与行号 | **PASS** | probe#1–2（helper f:4、Widget C:8、render m:9、Inner C:12、deep m:13；depth 0/1/2，column 1/5/9）；verify `symbols: outlines…`、`methods and nested symbols carry depth`、`sorted by line…` |
| A2 | 非 `.py` → 400 | **PASS** | probe#6（`readme.md` → 400 `not-python`）；verify `symbols: refuses non-Python files`；probe#15（缺 path 字段也 400） |
| A3 | root 外 → 403 | **PASS** | probe#7（`../outside.py` → 403 `outside-root`）；verify `symbols: traversal refused` |
| A4 | 空文件 → 空数组 | **PASS** | probe#3（`empty.py` → `symbols: []`、`error: null`）；verify `symbols: an empty file is an empty list, not an error`；probe#4 注释文件同样空 |
| A5 | 语法错误 → 明确错误且不 500 | **PASS** | probe#5（200，`symbols: []`，`error: "line 1: invalid syntax"`）；verify `symbols: a syntax error is reported instead of failing the route` |
| A6（附加） | 未保存缓冲区可解析（`text` 覆盖磁盘） | **PASS** | probe#10–11；verify `symbols: an explicit buffer parses even without a disk file` |
| A7（附加） | 缺文件无 buffer → 404；GET → 405；`.PY` 大小写；非法 root | **PASS** | probe#9/#13/#14；verify 对应 3 条 |

### 3.2 `/definition`

| # | 验收点 | 结果 | 证据 |
|---|---|---|---|
| B1 | 同文件命中 | **PASS** | probe#17（`symbols_demo.py`/`render` → `scope:file, line:9, col:5`）；verify `definition: finds a symbol in the open file` |
| B2 | 跨文件命中（`scope: workspace`） | **PASS** | probe#18（`caller.py`/`helper` → `defs.py:1:1`）；verify `definition: falls back to a bounded workspace scan` |
| B3 | 不存在的名字 → `found:false` | **PASS** | probe#26（坐标全 null）；verify `definition: an unknown name reports not-found` |
| B4 | 非法 name → 400 | **PASS** | probe#27：`1bad`、`a.b`、空串、`名字`、`a-b`、`x y` 全部 `400 invalid-request`；verify `every illegal name shape is 400 invalid-request` |
| B5 | 越界 → 403 | **PASS** | probe#28（`../outside.py` → 403 `outside-root`）；verify `definition: traversal refused` |
| B6 | 扫描跳过 `.venv` / `node_modules` | **PASS** | probe#22–24：`venv_only`/`node_only` → `found:false`，正对照 `proj/src/real.py` 的 `visible_only` → 命中；verify 三条同义检查 |
| B7（附加） | 下划线名、大小写敏感、前缀不误匹配、同文件优先、异步 def、确定性 | **PASS** | probe#19–21/#23(dup)/#25…；verify 对应 6 条 |
| B8（附加） | 无 `path` 时回退工作区扫描；GET → 405；空 root → 400 | **PASS** | probe#29–31 |

### 3.3 命令面板

| # | 验收点 | 结果 | 证据 |
|---|---|---|---|
| C1 | `Ctrl+Shift+P` 打开 | **PASS** | client `command palette opens with Ctrl/Cmd+Shift+P`、`lists every command`（16 条）；对抗用例 `the command palette reopens after earlier use` |
| C2 | 输入过滤 | **PASS** | client `command palette filters by the typed text`；对抗用例 `an unmatched command query shows the empty state`、`renders no rows`（空态文案「没有匹配的命令」，无行） |
| C3 | ↑↓ + Enter 执行「保存」 | **PASS** | client `command palette selects rows with the arrow keys`、`runs the picked command (save)`（实际发出 `POST /file`，path=script.py） |
| C4 | Esc 关闭 | **PASS** | client `Escape closes the command palette`；对抗用例 `Escape closes the palette after an empty filter` |
| C5 | 无活动标签时危险命令不可用 | **PASS（增强覆盖）** | client 原断言只查「保存」；对抗用例扩展到 10 条（保存/运行/运行测试/运行配置/格式化/快速修复/问题/转到定义/关闭标签/切换查看方式）全部 `aria-disabled=true`，且全局命令（大纲/跟随开关/切换保存时格式化）保持可用；另 `Enter on a disabled command neither runs it nor closes the palette`（非 Python 文件时「运行」被按回车不会触发 `/run`） |

### 3.4 符号大纲

| # | 验收点 | 结果 | 证据 |
|---|---|---|---|
| D1 | `.py` 列出符号 | **PASS** | client `outline lists the symbols of the active Python file`（helper/Widget/render）、`keeps class, function and method kinds apart`；`outline asks the host for the live buffer`（body.text 含 `class Widget`） |
| D2 | 缩进层级正确 | **PASS（层级 0/1 客户端验证；深度 2 由宿主验证）** | client `outline indents nested symbols by depth`（render paddingLeft 20 > Widget 8）；host probe#2 验证 depth=2 的 `deep` 且 column=9；宿主 `symbols: methods and nested symbols carry depth` |
| D3 | 点击跳转行号 | **PASS** | client `outline jumps to the symbol line`（点击 Widget → 状态栏「第 8 行」） |
| D4 | 非 `.py` 空态 | **PASS** | client `outline shows an empty state for non-Python files`（「只有 Python 文件有符号大纲」）、`outline never asks the host about non-Python files` |
| D5 | 语法错误文件不崩 | **PASS（新增独立断言）** | 对抗用例 `the outline reports a syntax error instead of crashing`（显示「无法解析符号：line 1: invalid syntax」，无异常）、`a failed parse leaves no outline rows`；另有 `a Python file without symbols shows the empty outline state`（「当前文件没有符号」） |
| D6 | 去抖（打开后停止输入 500ms 刷新） | **PASS** | client `outline waits for the debounce instead of parsing on every keystroke`、`outline refreshes from the live buffer after the debounce` |

### 3.5 转到定义（F12）

| # | 验收点 | 结果 | 证据 |
|---|---|---|---|
| E1 | 同文件跳转 | **PASS** | client `F12 jumps inside the same file`（`changed` → 第 1 行）、`F12 sends the identifier under the cursor` |
| E2 | 跨文件打开并跳转 | **PASS** | client `F12 opens the file that holds the definition`（caller.py → module.py）、`F12 reports the jump`；对抗用例 `F12 sends an underscore identifier from the live buffer`（`_private` 含下划线，位置 11）、`F12 jumps across files for an underscore name` |
| E3 | 未知标识符给提示 | **PASS** | client `F12 reports an unknown symbol instead of failing`（「找不到「pass」的定义」）；对抗用例 `F12 at a punctuation offset reports no identifier and skips the host`（「光标处没有可跳转的标识符」，且**不再请求** `/definition`） |
| E4 | 非 `.py` 给提示 | **PASS** | client `F12 explains that only Python files can jump`（「转到定义只支持 Python 文件」）；无活动标签时「先打开一个文件再转到定义」 |

### 3.6 保存时格式化

| # | 验收点 | 结果 | 证据 |
|---|---|---|---|
| F1 | 开启后保存先格式化再落盘 | **PASS** | client `save formats the buffer before writing when the setting is on` + `save writes the formatted text`；对抗用例 `format-on-save still calls /format with the live buffer`、`a changed=false format still saves the buffer unchanged`、**`/format is called before the save write`（调用序号 77 < 78）** |
| F2 | `/format` 不可用/失败时仍保存并提示 | **PASS** | client `a failing format never blocks the save`（`available:false`）+ `a failing format warns about the save`；对抗用例 `an HTTP 500 from /format still saves the buffer` + `a rejected /format warns that the file was saved as-is`（HTTP 500 路径）；`a changed=false format shows no failure warning`（无变更不误报警） |
| F3 | 关闭时行为不变 | **PASS（新增独立断言）** | 对抗用例 `format-on-save never formats a non-Python file`（README.md 保存时 `/format` 调用数不变）、`with format-on-save off the save never calls /format`（从面板关闭开关后保存，`/format` 计数不变，`/file` 照常写入）、`turning format-on-save off reports the new state`（「保存时格式化：关」） |

---

## 4. 新增测试清单（≥6 条要求，实际 26 + 16 + 39）

### 4.1 客户端（`scripts/test-client.mjs`，新增 26 条，全部 PASS）

1. every tab-dependent palette command is disabled with no active tab
2. palette commands that need no tab stay enabled
3. the command palette reopens after earlier use
4. an unmatched command query shows the empty state
5. an unmatched command query renders no rows
6. Enter with no matches is a no-op and keeps the palette open
7. Escape closes the palette after an empty filter
8. Run is disabled while a non-Python file is active
9. Enter on a disabled command neither runs it nor closes the palette
10. the outline reports a syntax error instead of crashing
11. a failed parse leaves no outline rows
12. a Python file without symbols shows the empty outline state
13. F12 sends an underscore identifier from the live buffer
14. F12 jumps across files for an underscore name
15. F12 at a punctuation offset reports no identifier and skips the host
16. format-on-save still calls /format with the live buffer
17. a changed=false format still saves the buffer unchanged
18. a changed=false format shows no failure warning
19. /format is called before the save write
20. an HTTP 500 from /format still saves the buffer
21. a rejected /format warns that the file was saved as-is
22. format-on-save never formats a non-Python file
23. a non-Python file still saves normally with format-on-save on
24. format-on-save can be turned off from the palette
25. turning format-on-save off reports the new state
26. with format-on-save off the save never calls /format

（同时扩展了测试桩：`/format` 新增 `nochange`（`changed:false`）与 `error`（HTTP 500）两种行为；`/definition` 新增 `_private` 映射。）

### 4.2 宿主（`scripts/verify.mjs`，新增 16 条，全部 PASS）

`symbols: an empty file is an empty list, not an error` / `a comment-only file is an empty list` / `a missing file without a buffer is 404` / `an explicit buffer parses even without a disk file` / `GET is a method-not-allowed 405` / `.PY is treated as Python like the rest of the API` / `definition: a leading-underscore identifier resolves` / `lookup is case-sensitive (widget is not Widget)` / `a prefix of a symbol is not a definition` / `the open file wins over a same-named definition elsewhere` / `the workspace scan skips .venv` / `the workspace scan skips node_modules` / `the scan reaches a real nested file` / `every illegal name shape is 400 invalid-request` / `the bounded workspace scan is deterministic` / `GET is a method-not-allowed 405`。

### 4.3 独立探针（`docs/qa/probe-adversarial.mjs`，39 条：37 PASS / 2 FAIL）

自带临时 workspace + 真实 HTTP（`registerRoutes` 挂到一次性 `createServer`），覆盖：空/注释/语法错误文件、缺文件、`text` 覆盖、`.PY`、`../` 越界、`.venv`/`node_modules` 跳过、下划线/大小写/前缀/异步 def、同文件优先、扫描确定性、docstring、CRLF、BOM、模块级 `if/for` 内符号等。**FAIL 的 2 条即 §5 的 D-1/D-2。**

---

## 5. 缺陷（最小复现 + 预期/实际）

> 按任务指令：**未修改 `client.js` / `lib/`**。以下缺陷交由 Lead 决定是否修复。

### D-1（中低）`/definition` 把 docstring 里的 `def` 当成真实定义 —— 误报跳转

- 最小复现（探针已固化；也可手工 HTTP）：

```python
# docstring.py
def outer():
    """
    def ghost():
        pass
    """
    return 1
```

```powershell
# 在任意临时工作区放入 docstring.py 与 caller.py 后：
node docs/qa/probe-adversarial.mjs
# 观察：FAIL  definition: a name only inside a docstring is not a definition  found=true path=docstring.py line=3
```

```
POST /plugins/dsh-code-editor/definition
{"root":"<tmp>","path":"caller.py","name":"ghost"}
```

- 预期：`{"found":false, "path":null, "line":null, "column":null, "scope":null}`（Python 里 `ghost` 不存在）
- 实际：`{"found":true, "path":"docstring.py", "line":3, "column":5, "scope":"workspace"}`
- 影响：F12 / 命令面板「转到定义」会跳到**字符串字面量内部**的行，用户看到的是一个不存在的符号；与 B3「不存在的名字 → found:false」验收点冲突。
- 根因（仅定位，未改）：`lib/symbols.js` 的 `findDefinition` 用正则 `^\s*(?:async\s+)?(?:class|def)\s+<name>\b` 逐行文本扫描，不区分三引号字符串区间。仅出现在行首（含缩进）的 docstring 内容会命中；行内字符串（`x = "def f()"`）不会。
- 建议：给文件级命中改成 AST（复用 `extractSymbols` 的脚本按 `qualified`/`name` 建索引），或在正则在扫描时跳过 `"""`/`'''` 区间；若要最小改动，可先把 `#` 注释与三引号块替换同等空白再扫描。

### D-2（低）`/symbols` 对含 UTF-8 BOM 的 `.py` 报解析错误 —— 大纲不可用

- 最小复现：

```powershell
# bom.py 以 UTF-8 BOM 开头（0xEF 0xBB 0xBF + "def bom_only():\r\n    pass\r\n"）
node docs/qa/probe-adversarial.mjs
# 观察：FAIL  symbols: a UTF-8 BOM file still parses
#   {"names":[],"error":"line 1: invalid non-printable character U+FEFF"}
```

- 预期：`{"symbols":[{"name":"bom_only",...}], "error":null}`（CPython 直接运行带 BOM 的 `.py` 是合法的：tokenizer 会剥离 BOM）
- 实际：`200`，`symbols: []`，`error: "line 1: invalid non-printable character U+FEFF"`；客户端大纲显示「无法解析符号：…」，该文件永远没有大纲。
- 影响：低（BOM 保存的 Python 文件少见，但 Windows 编辑器/旧模板仍会遇到）；同一文件的 `/definition` 仍能命中，但 `column` 因 BOM 计 1 列而偏移（实际返回 column 2）。
- 根因（仅定位，未改）：`lib/files.js::decodeText` 不做 BOM 剥离（`readTextFile` 原样返回 `\uFEFF` 开头文本），`lib/symbols.js` 把该字符串直接喂给 `ast.parse`（`ast.parse` 不接受 str 内的 BOM，与 CPython 读文件时的行为不同）。
- 建议：在 `extractSymbols` 发送给 Python 前 `source.replace(/^\uFEFF/, '')`，或在 `readTextFile` 解码后统一剥离前导 BOM（后者同时修复 `/check` 的同类问题）。

---

## 6. 观察 / 已知限制（非缺陷、需 Lead 知晓）

- **L-1 大纲不遍历模块级 `if`/`for`/`try` 的 body**：`lib/symbols.js` 的 `walk()` 只递归 `ClassDef`/`FunctionDef`，所以 `if TYPE_CHECKING:`、`for …:` 里的 class/def 不出现在大纲（VS Code/Pylance 会显示）。探针已把它固化成 “known limitation” 断言（`conditional.py` → 0 符号），避免未来悄悄回归或被当成通过。
- **L-2 客户端未验证 depth≥2 的缩进**：测试桩 `module.py` 只提供 depth 0/0/1，客户端缩进只验证了 1 级 > 0 级；depth 2 由宿主探针/verify 验证（payload 正确），但“客户端把 depth 2 渲染成 8+2×12 px”没有像素级验证（见盲区）。
- **L-3 `/definition` 的扫描是有界且近似**：≤2000 个 `.py`、深度 ≤6、跳过 12 类目录；未做 2000+ 文件的压力与截断行为测试。跨包/别名/`from x import y as z` 不解析（README 已标 ⚠️ 近似）。
- **O-1 校验顺序不一致**：`/symbols` 先判扩展名再判越界，所以 `../outside.txt` 返回 400 `not-python` 而不是 403；`/file`、`/check`、`/run` 都是先查 containment。只影响错误码语义。
- **O-2 “当前文件优先”对任意文本生效**：`/definition` 不要求当前文件是 `.py`，所以把 Markdown 当活动文件时，README 代码块里的 `def markdown_def():` 会被当作命中（`scope:file, line:4`）。客户端只在 `.py` 上触发 F12，因此实际影响小；探针把它记录为 documented behaviour。
- **O-3 版本号未更新**：`package.json` 仍是 `0.6.2`，而任务/报告按 0.7.0 命名；`check-files` 只校验 semver 格式，所以通过。若 0.7.0 是预期发布号，需要实现方改 `package.json`（不在测试方写权限内）。
- **O-4 `/symbols`、`/definition` 无跨域校验**：两者是 POST 但未检查 `origin`（`/file` 的 POST 有 `origin-rejected`）。因为只读且需要绝对 `root`，风险低；与其它只读路线（如 `/lint`）一致。

---

## 7. 盲区（本报告无法证明的部分）

1. **视觉/像素**：无真实浏览器与截图能力。命令面板、大纲的 200px 上限、滚动、缩进像素、hover/选中态、颜色（主题变量）只验证了 DOM 结构与 CSS 字符串，没有渲染截图或像素对比。
2. **真实宿主集成**：live gateway 未启动（`verify.mjs` 的 gateway 检查 `SKIP (fetch failed)`），所有 HTTP 验证都是在自建 `createServer` 上挂 `registerRoutes`；未验证插件在真实 DSH profile 中加载、client bundle 的 HMR/缓存、以及 `sidebar.right.pane.tab` 在宿主中的实际挂载。
3. **真实输入事件**：无头桩直接调用 `props.onKeyDown` / `onChange`，未验证浏览器焦点、`Ctrl` vs `Cmd`、IME 组合输入、真实 `selectionStart`（桩里手工传位置）、拖选/多光标。
4. **并发与竞态**：保存时格式化与 follow-along 磁盘变更、快速连续 Ctrl+S、切换标签时的保存、格式化期间关闭标签等竞态未覆盖。
5. **性能**：2000 文件扫描耗时、超大文件（接近 2MB 上限）、500ms 去抖在真实网络延迟下的表现、内存占用均未测量。
6. **环境矩阵**：仅 Windows 11 + Python 3.12.10 + ruff 0.17.6；未测 Linux/macOS、无 Python 解释器、`no-interpreter` 分支（400）、损坏/缺失的 ruff 工具环境。
7. **无障碍**：只断言了 `role`/`aria-label`/`aria-disabled` 属性存在，未做屏幕阅读器或键盘 Tab 顺序实测。
8. **文件系统异常**：只读文件、权限拒绝、符号链接逃逸、超大目录、`.gitignore` 等错误路径未覆盖（`/symbols` 的 500 分支只在理论上存在）。
9. **安全**：未做安全审计；只顺带观察了 O-4 的 origin 校验缺失。

---

## 8. 结论

- **核心验收点：全部 PASS**（§3 的 A1–A5、B1–B6、C1–C5、D1–D6、E1–E4、F1–F3；共 0 个 FAIL 阻断）。
- **新增对抗测试：26 条客户端 + 16 条宿主 + 39 条独立探针**（均可在仓库内重复执行），远超“至少 6 条”的要求；断言未放宽，独立探针发现 2 个新增测试本身没有覆盖的缺陷。
- **非阻塞缺陷 2 个**：D-1 `/definition` docstring 误报（中低）、D-2 `/symbols` BOM 解析失败（低）；建议修复 D-1（误跳转直接违背“不存在→found:false”），D-2 可顺带修 `/check`。
- **未修改源码、未提交**。可写范围内改动：`scripts/test-client.mjs`（+26 断言与测试桩扩展）、`scripts/verify.mjs`（+16 断言与 fixture）、`docs/qa/**`（本报告、独立探针、日志）。
- 任务板：保持 **in_progress**，等待 Lead 对 D-1/D-2 的处理决定与是否发布 0.7.0。

## 9. 证据文件

| 文件 | 内容 |
|---|---|
| [report-0.7.0.md](./report-0.7.0.md) | 本报告 |
| [probe-adversarial.mjs](./probe-adversarial.mjs) | 独立 HTTP 探针（39 项，当前 2 FAIL = D-1/D-2） |
| [logs/check-files.log](./logs/check-files.log) | 基线命令原始输出 |
| [logs/verify.log](./logs/verify.log) | 宿主检查原始输出（88 PASS + 1 SKIP） |
| [logs/test-client.log](./logs/test-client.log) | 客户端检查原始输出（123 PASS） |
| [logs/test-host-entry.log](./logs/test-host-entry.log) | 入口检查原始输出（7 PASS） |
| [logs/probe-adversarial.log](./logs/probe-adversarial.log) | 独立探针原始输出（37 PASS / 2 FAIL） |

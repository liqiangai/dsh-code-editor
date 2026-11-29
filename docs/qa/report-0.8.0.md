# 独立 QA 报告 — dsh-code-editor 0.8.0 文件操作与查找搜索（task-6）

- 任务：独立验收 task-5 实现的 `/mkdir` `/rename` `/delete` `/grep` 与文件树操作、文件内查找替换、工作区搜索。
- 验收人：tester2（独立测试智能体，未参与实现）
- 日期：2026-11-29 21:54–22:40（Asia/Shanghai）
- **结论：task-6 §2 的显式验收条目除“非法名一律 400”（D-1 尾随空格）外全部 PASS；另发现 1 个宿主接口非阻塞缺陷（D-2 目录移入自身子目录返回 500）与 2 个客户端缺陷/缺口（D-3 替换不前进、D-4 非法正则无提示）。未修改任何源码；任务保持 in_progress，修复与否由 Lead 决定。**
- 新增测试：客户端 **20 条**对抗性检查（`scripts/test-client.mjs`）+ 独立宿主探针 **111 项**（`docs/qa/probe-0.8.0.mjs`，其中对抗角度 ~30 项），四套既有命令全部 PASS（探针退出码 1 = 4 个契约检查失败，全部对应 D-1/D-2）。

---

## 1. 环境与被测对象

| 项 | 值 |
|---|---|
| 仓库 | `D:\workspace_ai\dsh-test\dsh-code-editor` |
| Git HEAD | `d06ea40`（main）— *Hand the 0.7.0 editor batch over…* |
| 工作区状态 | **dirty**：task-5 实现已写入但**未提交**（`README.md`、`client.js`、`lib/files.js`、`lib/routes.js`、`scripts/test-client.mjs`、`scripts/test-host-entry.mjs`、`scripts/verify.mjs`，另有未跟踪 `docs/rea/gap-fileops.md`）。全部测试都在 dirty 工作区上执行。 |
| 被测代码口径 | HEAD `d06ea40` + 未提交 diff（测试方改动前 `git diff --stat`：7 files, +1777/−51；测试方只新增 `scripts/test-client.mjs` 的测试与 `docs/qa/probe-0.8.0.mjs`，未触碰 `client.js`/`lib`/`README`/`package.json`/`verify.mjs`） |
| package.json version | `0.7.0`（与任务名 0.8.0 不一致；**版本号未随功能更新**，见 O-6，不在本任务写入范围） |
| Node | v24.22.3（win32 x64） |
| OS | Windows 11 家庭版 中文版 10.0.26300 build 26300 |
| Shell | PowerShell 5.1（仅用于跑命令，不影响被测代码） |
| Python（插件检测） | 3.12.10（`verify` 的 run/envs 检查用到） |
| ruff | 0.17.6（`verify` 的 lint/format/quickfix 检查用到） |
| 真实网关 | **未启动**（`verify` 的 live gateway 检查保持 SKIP；客户端测试使用 stub React + fake fetch） |

被测新增表面（由 `lib/routes.js` 注册，共 21 条路由）：`POST /grep`、`POST /mkdir`、`POST /rename`、`POST /delete`；客户端：文件树行 hover 操作、`Ctrl/Cmd+F` 查找替换条、`Ctrl/Cmd+Shift+F` 工作区搜索。

---

## 2. 命令与数字

| 命令 | 基线（task-5 实现方） | 本次（测试方改动后） | 说明 |
|---|---|---|---|
| `node scripts/check-files.mjs` | PASS 7 / FAIL 0 | **PASS 7 / FAIL 0** | 新增 `docs/qa/*` 不破坏 BOM/JSON/manifest 检查 |
| `node scripts/verify.mjs` | PASS 151 / FAIL 0 / SKIP 1 | **PASS 151 / FAIL 0 / SKIP 1** | 未改动该脚本；其内含 59 条 file-op 检查（mkdir 15 / rename 14 / delete 11 / grep 19），作为**基线数字**记录，结论不依赖它（独立证据见探针） |
| `node scripts/test-client.mjs` | PASS 192 / FAIL 0 | **PASS 212 / FAIL 0** | +20 条对抗性客户端检查（改名/删除目录、同文件替换陷阱、非法正则、搜索竞态与去抖、hover CSS），全部 PASS |
| `node scripts/test-host-entry.mjs` | PASS 7 / FAIL 0 | **PASS 7 / FAIL 0** | 未改动该脚本；21 条路由注册确认 |
| `node docs/qa/probe-0.8.0.mjs`（新增，独立 HTTP 探针） | — | **PASS 107 / FAIL 4 / SKIP 0**（111 项，退出码 1） | 4 个 FAIL = D-1（3 条）与 D-2（1 条）；探针自建临时工作区、直连真实 route handler |

> 数字口径：每条以行首 `PASS`/`FAIL`/`SKIP` 计数；探针退出码非 0 表示仍有契约检查失败。原始输出保存在 `docs/qa/logs-0.8.0/`（`*.log` 已被 `.gitignore` 忽略，不进入提交）。

复现：

```powershell
cd D:\workspace_ai\dsh-test\dsh-code-editor
node scripts/check-files.mjs
node scripts/verify.mjs
node scripts/test-client.mjs
node scripts/test-host-entry.mjs
node docs/qa/probe-0.8.0.mjs     # 退出码 1 = 4 个契约检查仍失败（D-1/D-2）
```

独立性说明：探针不导入实现方的 `verify.mjs` fixture，而是 `import { registerRoutes } from '../../lib/routes.js'`，在临时目录新建工作区，用 `fetch` 走真实 HTTP；每条期望值来自 README 契约（`README.md` 的接口表与错误码清单）与 Windows 文件系统语义，而非阅读实现代码后反推。客户端测试扩展现有 stub 框架（既有 192 条 PASS 作为回归护栏）。

---

## 3. PASS/FAIL 矩阵（逐条对应 task-6 验收点）

证据写法：`probe: <检查名>` = `docs/qa/probe-0.8.0.mjs`；`client: <检查名>` = `scripts/test-client.mjs`；`verify: <检查名>` 仅作交叉参考。

### 3.1 `/mkdir`

| # | 验收点 | 结果 | 证据（实际执行） |
|---|---|---|---|
| M1 | 正常创建 | **PASS** | probe `mkdir: a normal folder is created`（200，`path:"made"`，磁盘存在） |
| M2 | 嵌套 `a/b/c` 逐段创建 | **PASS** | probe `mkdir: a/b/c creates every missing parent`（200，三级目录存在）；client `tree: new folder asks for a name and posts /mkdir`、`adversarial: a nested folder name is posted as one relative path`（`src_renamed/nested/deep`） |
| M3 | 已存在 409 `exists` | **PASS** | probe `mkdir: an existing folder is 409 exists` |
| M4 | `..` → 400 `invalid-request` | **PASS** | probe `mkdir: a ".." segment is 400 invalid-request`（`a/../b`）、`mkdir: a bare ".." is 400 invalid-request` |
| M5 | `.` / 空 / `/` → 403 `root-protected` | **PASS** | probe 三条 `mkdir: "." is 403 root-protected`、`an empty path is 403`、`"/" is 403` |
| M6 | Windows 保留名 400 | **PASS** | probe `con`、`com1.txt` 两条；`bad<name>`、尾点 `trailingdot.` 同样 400 |
| M7 | 越界 403 `outside-root` | **PASS** | probe `C:/tmp/escape`、`/abs/escape`、**经 root 外 junction 创建 `link_out_dir/escape`** 三条；并确认 root 外目录未被写入 |
| M8 | 父不存在 | **PASS（按 README）** | 实现为逐段创建父目录（probe M2）；task-6 描述写的“父不存在 400”与 README 契约冲突，按 README 判定（见 O-5） |
| M9 | 非法名/超长段/反斜杠 | **PASS** | probe `256-character segment is 400`、`200-character segment is accepted`、`backslash path is normalized` |
| M10 | 方法/根校验/跨站 | **PASS** | probe `GET is 405`、`relative root is 400 invalid-root`、`file as root is 400`、`missing root is 400`、`cross-origin POST is 403 origin-rejected` |
| M11 | **对抗：首尾空白** | **FAIL → D-1** | probe `mkdir: a trailing space in the requested name is 400 invalid-request`：实际 **200 且创建 `trail`**（请求 `"trail "` 被静默 trim 成 `"trail"`） |

### 3.2 `/rename`

| # | 验收点 | 结果 | 证据 |
|---|---|---|---|
| R1 | 正常改名 + `/tree` 可见 + 内容保留 | **PASS** | probe `rename: moves the file and reports both paths`、`/tree lists the new name and not the old one`、`content survives`、`/file reads the renamed file` |
| R2 | 目标已存在 409 `exists` | **PASS** | probe `an existing target is 409 exists`、`an existing folder as target is 409 exists`；client `tree: a rejected rename shows the readable error…` |
| R3 | `from` 缺失 404 `not-found` | **PASS** | probe `a missing source is 404 not-found` |
| R4 | `from === to` → 200 `unchanged` | **PASS** | probe `from === to is 200 unchanged`；client `adversarial: confirming the unchanged name sends no rename request`（4 → 4，无请求） |
| R5 | `..` → 400 | **PASS** | probe `a ".." source is 400`、`a ".." target is 400` |
| R6 | `.` / 空 → 403 `root-protected` | **PASS** | probe `"." as target is 403 root-protected`、`an empty source is 403` |
| R7 | 父目录缺失 → 400 `not-found` | **PASS** | probe `a missing target parent is 400 not-found`、`a file as the target parent is 400` |
| R8 | 跨目录移动（下移/上移/整目录改名） | **PASS** | probe `a move into an existing folder works`、`/tree of the target folder shows the moved file`、`a move back up works`、`a folder rename succeeds`、`the renamed folder appears in /tree` |
| R9 | 已打开文件改名后标签 path 更新 | **PASS** | client `tree: the open tab follows the rename and keeps its buffer`、`rename: the nested open tab follows the basename change`；**新增** `adversarial: renaming a folder moves every nested open tab path`（`src/` → `src_renamed/` 的两个标签同时迁移） |
| R10 | 重命名只提交 basename（含 `/` 拒绝） | **PASS** | client `rename: the UI submits dirname + the new basename`、`a slash in the new name is rejected without a host call` |
| R11 | 越界 / 经 junction 读取 | **PASS** | probe `reading through an out-of-root junction is 403`；`/file` 经 root 外 junction/文件符号链接读取均 403 `outside-root` |
| R12 | **对抗：目录移入自身子目录** | **FAIL → D-2** | probe `rename: moving a folder into its own child is refused with a 4xx`：实际 **500 `write-failed` + 原始 `EINVAL` 文案**；目录结构未被破坏 |
| R13 | **对抗：目标名尾随空格** | **FAIL → D-1** | probe `rename: a trailing space in the target name is 400`：实际 **200，改名成 `trimmed.txt`** |
| R14 | 观察：仅大小写不同的改名 | INFO（O-1） | probe `rename case-only observed` → **409 exists**（Windows 大小写不敏感）；文件未损坏。POSIX 上该操作会 200 |

### 3.3 `/delete`

| # | 验收点 | 结果 | 证据 |
|---|---|---|---|
| D1 | 删文件（kind file） | **PASS** | probe `removes a file and reports kind file`；client `tree: deleting a file closes its tab`、`the deleted entry disappears from the tree` |
| D2 | 删空目录（kind directory） | **PASS** | probe `removes an empty folder and reports kind directory` |
| D3 | 非空目录 409 `not-empty` 且不动 | **PASS** | probe `a non-empty folder is 409 not-empty`、`the refused non-empty folder is untouched` |
| D4 | `recursive:true` 成功 | **PASS** | probe `recursive removes the folder and its contents`；`recursive` 只认布尔（字符串 `"true"` → 409，严格比较） |
| D5 | 根 403 / `..` 400 / 不存在 404 | **PASS** | probe `"." is 403`、`empty path is 403`、`"/" is 403`、`".." is 400`、`missing path is 404` |
| D6 | **symlink 只删链接** | **PASS** | probe：文件符号链接（root 外目标）→ 200 `kind:"symlink"`，目标文件仍在；root 内 junction → 200 `kind:"symlink"`，目标目录仍在；root 外 junction → 200，root 外目标仍在；**含 junction 的目录 recursive 删除后 root 外目标仍在** |
| D7 | 客户端确认/递归确认/关闭标签 | **PASS** | client `tree: delete asks for confirmation first`、`delete posts /delete without recursive`、`a non-empty folder asks a second time and retries recursively`、`cancelling the delete confirmation never calls the host`；**新增** `declining the recursive confirm sends only the first delete`（第二次取消 → 只有 1 次调用、无错误、目录保留）、`deleting a folder closes every tab under it`、`the folder delete needed no recursive retry` |
| D8 | 方法 / 含空格文件名 | **PASS** | probe `GET is 405`、`a name containing an interior space works` |
| D9 | **对抗：路径尾随空格** | **FAIL → D-1** | probe `delete: a trailing space in the path is 400`：实际 **200，且删除了 `victim.txt`**（请求 `"victim.txt "`；响应 `path:"victim.txt"`）— 请求路径与实际删除路径不一致，属危险型静默归一化 |

### 3.4 `/grep`

| # | 验收点 | 结果 | 证据 |
|---|---|---|---|
| G1 | 命中行/列正确 | **PASS** | probe `case-insensitive literal search finds every line`（4 行）、`the column points at the match inside the line`（第 2 行 col 8） |
| G2 | caseSensitive | **PASS** | probe `caseSensitive=true only matches the exact case`（`Alpha` → 第 1、2 行；`alpha`/`ALPHA` 不命中） |
| G3 | wholeWord | **PASS** | probe `wholeWord=true only matches standalone words`（`needle`/`needles`/`needle_x`/`aneedle` 中仅 2 行） |
| G4 | 跳过 WALK_SKIP 目录 | **PASS** | probe `grep: .venv / node_modules / .git are skipped`（仅 `skips/visible.txt`）；verify 另覆盖 15 个跳过目录 |
| G5 | 空 / 纯空白 / 超长 q 400；边界 200 | **PASS** | probe：`""`、`"   "`、201 字符 → 400 `invalid-request`；200 字符 → 200；非字符串 q → 400；尾随换行容忍 |
| G6 | 上限 1000 + truncated | **PASS** | probe `the result set is capped at 1000 rows and flagged truncated`（1100 行 fixture → 1000 + `truncated:true`，且全部来自该文件） |
| G7 | 二进制 / 大文件不崩 | **PASS** | probe `a binary file is skipped without crashing`、`a file above the size budget is skipped`（>1 MB 跳过）、空文件不崩 |
| G8 | 字面量（非正则） | **PASS** | probe `a.b` 只命中第 1 行、`(` 0 结果 |
| G9 | 排序 / 文本截断 / 空白 trim | **PASS** | probe `sorted by path then line`（1000 行排序成立）、`text truncated to 400 characters`、`surrounding whitespace is trimmed` |
| G10 | 同一行多次命中 | **PASS（契约）** | probe `repeated hits on one line collapse to a single row at the first column`（`needle needle needle` → 1 行 col 1）。README 明示“One result per matching line”，故一行一条是设计而非缺陷 |
| G11 | 非 ASCII | **PASS** | probe `a non-ASCII line is searched and its column is UTF-16 based`（`中文needle` → col 3，UTF-16 code unit 口径，见 O-8） |
| G12 | 方法 / root / 越界 | **PASS** | probe `GET is 405`、`nonexistent root is 400 invalid-root` |
| G13 | 客户端消费 | **PASS** | client `search: typing calls /grep with the keyword`、`results are grouped by file path`、`row shows line number and line text`、`clicking a result opens the file and jumps to hit line/column`、`truncated result set shows the truncation hint`、`empty query never calls /grep`、`Esc closes`；**新增** race/去抖/空白查询（见 3.5） |

### 3.5 客户端（文件树 / 查找替换 / 工作区搜索）

| # | 验收点 | 结果 | 证据（除注明外均在 `scripts/test-client.mjs`，基线 192 条已覆盖的只列关键项） |
|---|---|---|---|
| C1 | 树行 hover 操作按钮 | **PASS** | 基线 `tree: a folder row offers new file, new folder, rename and delete`、`a file row offers rename and delete only`；**新增** `adversarial: tree row actions are hidden until hover or focus`（CSS `opacity:0` + `:hover/:focus-within → opacity:1`） |
| C2 | 新建文件夹/文件 | **PASS** | 基线 `new folder asks for a name and posts /mkdir`、`new file posts a create to /file`、`created file opens in a tab`；**新增** 嵌套文件夹单次 `mkdir` 路径与刷新 |
| C3 | 重命名同步标签 | **PASS** | 基线 2 条 + **新增**目录级（见 R9） |
| C4 | 删除确认 / 递归确认 / 删除关闭标签 | **PASS** | 基线 5 条 + **新增** 3 条（见 D7） |
| C5 | Ctrl+F 计数/下一个/上一个/Aa/W/正则/F3/Shift+F3/Ctrl+H/选区 seed | **PASS** | 基线 16 条全部 PASS（含 `1/3`、`2/3`、`1/2`、`0/0`、F3 重开、Shift+F3 回退、`\b` 组合见下） |
| C6 | 替换 / 全部替换 / 超限拒绝 | **PASS** | 基线 `replace rewrites only the current match`、`replace all rewrites every remaining match`、`more than 10000 matches are flagged`、`refuses above the limit and leaves the buffer alone`；**新增** `a "$&" replacement is inserted literally`（正则替换不展开，契约一致）、`wholeWord and regex combine on a \b-anchored pattern`（1/3） |
| C7 | 重叠/非重叠匹配 | **PASS** | **新增** `matches are non-overlapping and counted per hit on the same line`（`"aaaa aa"` 查 `aa` → 3 处，非 4） |
| C8 | 替换不前进 | **已知 gap → D-3** | **新增** `replace-one re-matches its own replacement instead of moving on (known gap…)`：`a`→`aa` 连点两次得到 `aaa$&x…`，始终替换第 0 个匹配 |
| C9 | 非法正则 | **已知 gap → D-4** | **新增** `an unbalanced regex degrades to 0/0 without throwing`（PASS：不崩）+ `an invalid regex has no visible "invalid pattern" hint (known gap…)` |
| C10 | Ctrl+Shift+F 去抖 | **PASS** | **新增** `a typing burst is debounced into one /grep request`（`n→ne→nee→need` 只发 1 次，`7 → 8`） |
| C11 | Aa/W 重发 | **PASS** | 基线 `toggling Aa re-requests with caseSensitive`、`toggling W re-requests with wholeWord`、`toggles render as pressed` |
| C12 | 分组结果 / 点击跳转 / truncated / 空输入不请求 / Esc | **PASS** | 基线 6 条 |
| C13 | 旧请求竞态 | **PASS** | **新增** `a late /grep response cannot overwrite the newer query results`（`slow` 请求晚到 400 ms 后被丢弃，仍显示 `needle` 的结果，无 `slow.txt`） |
| C14 | 空白查询清理 | **PASS** | **新增** `a whitespace-only search neither requests nor keeps stale rows`（`7 → 7`，无新请求）、`the whitespace query clears every previous result row` |

---

## 4. 新增对抗性测试清单（20 条客户端 + 探针对抗项）

### 4.1 `scripts/test-client.mjs` 新增 20 条（全部 PASS）

| # | 检查名 |
|---|---|
| A1 | `adversarial: a nested file under src is open before the folder rename` |
| A2 | `adversarial: renaming a folder moves every nested open tab path` |
| A3 | `adversarial: a nested folder name is posted as one relative path` |
| A4 | `adversarial: the created nested folder is re-listed` |
| A5 | `adversarial: confirming the unchanged name sends no rename request` |
| A6 | `adversarial: declining the recursive confirm sends only the first delete` |
| A7 | `adversarial: declining the recursive confirm keeps the folder row` |
| A8 | `adversarial: deleting a folder closes every tab under it` |
| A9 | `adversarial: the folder delete needed no recursive retry` |
| A10 | `adversarial: matches are non-overlapping and counted per hit on the same line` |
| A11 | `adversarial: a "$&" replacement is inserted literally (no regex expansion)` |
| A12 | `adversarial: an unbalanced regex degrades to 0/0 without throwing` |
| A13 | `adversarial: an invalid regex has no visible "invalid pattern" hint (known gap: findInvalid is computed but never rendered)` |
| A14 | `adversarial: wholeWord and regex combine on a \b-anchored pattern` |
| A15 | `adversarial: a late /grep response cannot overwrite the newer query results` |
| A16 | `adversarial: a whitespace-only search neither requests nor keeps stale rows` |
| A17 | `adversarial: the whitespace query clears every previous result row` |
| A18 | `adversarial: a typing burst is debounced into one /grep request` |
| A19 | `adversarial: replace-one re-matches its own replacement instead of moving on (known gap: findAt never advances)` |
| A20 | `adversarial: tree row actions are hidden until hover or focus` |

为支撑 A1–A19，`test-client.mjs` 的 stub 只做了 **4 处**测试设施扩充（不触碰产品代码）：新增 fixture `overlap.txt` / `replace.txt` / `nonempty2`（TREE 与 FILES 各一组）；`/delete` stub 对 `nonempty2` 也返回 409；`/grep` stub 增加 `slow` 分支（延迟 400 ms 的陈旧响应）。

### 4.2 `docs/qa/probe-0.8.0.mjs` 对抗/边界项（111 项中）

- 路径空白归一化 ×4（`trail ` / `ok/inner ` / `bad /inner` / rename target / delete path）→ D-1。
- 目录移入自身子目录 → D-2；大小写改名 → O-1；`x/.` 折叠 → O-3；超长总路径 → O-4。
- junction/symlink：mkdir 穿越、rename 穿越、`/file` 读取穿越（3 处均 403）；delete 只删链接 ×2、含 junction 目录递归删除不跟出 root。
- 保留名 `con`/`com1.txt`、禁字 `<>`、尾点、255/256 段、反斜杠、`..`（3 接口）、跨站 POST、严格布尔 `recursive`。
- grep：一行多命中、字面量 `.`/`(`、二进制/超 1 MB 跳过、200/201 字符边界、1000 上限与 truncated、非 ASCII 列、排序、400 字截断、空白 trim、非字符串 q、root 不存在。
- `tree` symlink 可见性（O-2）。

---

## 5. 缺陷（最小复现 + 预期/实际）

> 以下缺陷**均未修改源码**。行号基于当前 dirty 工作区。

### D-1（低–中）写接口把整段路径 `.trim()`，首尾空格被静默吞掉，越过了“尾随空格应 400”的校验

- 位置：`lib/files.js:153-182` `normalizeRelative()`。第 154 行 `const raw = ... .trim()` 先去掉整段路径的首尾空白，第 171 行 `/[. ]$/.test(segment)` 因而看不到尾随空格；`..`/绝对路径/空路径检查同样基于 trim 后的值。
- 影响接口：`/mkdir`、`/rename`、`/delete`。
- 最小复现（临时工作区 `root` 内含 `victim.txt`）：

```js
await fetch('http://127.0.0.1:<port>/plugins/dsh-code-editor/delete', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ root, path: 'victim.txt ' }),   // 注意尾随空格
})
// 实际: 200 {"path":"victim.txt","kind":"file"}，victim.txt 已从磁盘删除
// 预期: 400 {"error":"invalid-request"}（README：非法名一律拒绝），或至少回显请求路径而不是归一化后的路径
```

同理 `POST /mkdir {"path":"trail "}` → **200 且创建 `trail`**（预期 400）；`POST /rename {"from":"has space.txt","to":"trimmed.txt "}` → **200 且改名成 `trimmed.txt`**（预期 400）。探针中 3 条 FAIL 即此缺陷。
- 建议：对“用户可见名字”不做 trim，或对首尾空白直接 400；若保留归一化，响应中回显原始请求值并在 README 说明。

### D-2（低）`/rename` 把目录移入自己的子目录 → 500 `write-failed` 并外泄原始 OS 文案

- 位置：`lib/files.js:251-285` `renamePath()`；第 277-283 行的 catch 只把 `ENOENT→404`、`EEXIST/EPERM→409`，Windows 返回的 `EINVAL` 落到 `500 write-failed`。
- 最小复现：目录 `sub/` 存在 → `POST /rename {"root":root,"from":"sub","to":"sub/inner"}`
  - 实际：`500 {"error":"write-failed","message":"EINVAL: invalid argument, rename '...\\sub' -> '...\\sub\\inner'"}`
  - 预期：`400 invalid-request`（非法移动）；至少不应把内部 OS 错误文案直接返回并归为服务端错误。
- 数据安全：未破坏目录（探针确认 `sub/child.txt` 仍在）。
- 建议：把 `EINVAL`/`EACCES`/`ENOTEMPTY` 映射为 400/409，并给出可读信息。

### D-3（低，客户端）替换一个（replace-one）不会前进，会反复替换自己刚写入的文本

- 位置：`client.js:2924-2934` `replaceOne()`。替换后只 `updateActive`/`updateCursor`，从不 `setFindAt`；而自动聚焦 effect（`client.js:2963-2966`）的依赖不含 `text`，因此 `findAt` 停留原索引；若替换串本身包含查询串，下一次替换命中新写入的内容。
- 最小复现：打开内容 `ab ab` 的文件 → `Ctrl+H` → 查找 `a`、替换 `aa` → 连点两次「替换」
  - 实际：缓冲区依次变成 `aab ab` → `aaaab ab`（第 2 次仍替换第 0 位）
  - 预期：VS Code 语义——替换当前命中并把当前位置推进到其后，第二次应替换原来第 4 位的 `a`（`aaab aab` 一类结果）。
- 证据：client A19（断言的是当前行为，标注 known gap）。

### D-4（信息，客户端缺口）非法正则没有可见提示

- 位置：`client.js:2069` 计算了 `findInvalid`，但 `FindBar`（`client.js:3705-3783`）没有接收/渲染它；`collectMatches` 的 `invalid:true` 只让匹配数变 0。
- 最小复现：`Ctrl+F` → 打开 `.*` → 输入 `[` → 计数显示 `0/0`，界面无任何“正则无效”提示（用户无法区分“无匹配”和“表达式写错”）。
- 证据：client A12（不崩 PASS）、A13（无提示，known gap）。建议：把 `invalid` 传进 FindBar，在计数区显示错误样式/文案（如 VS Code 的 “Invalid regular expression”）。

---

## 6. 观察与已知限制（非阻塞）

| ID | 观察 |
|---|---|
| O-1 | **仅大小写不同的改名返回 409 `exists`**（Windows 大小写不敏感：`existsSync` 命中同一文件），因此 Explorer 无法完成 VS Code 的“只改大小写”改名；POSIX 上会 200。属平台限制，建议若需支持可做临时名两步 rename。 |
| O-2 | **文件树与搜索完全不显示 symlink/junction**：`listDirectory` 只保留 `dirent.isDirectory()/isFile()`（`lib/files.js:49-52`），junction/symlink 的 Dirent 两者皆 false；grep 同样跳过。README 只写“不跟随符号链接”，但用户也无法在 UI 里看到/删除链接（只能走 API）。探针 INFO `tree symlink visibility observed`（3 个链接全部 false）。 |
| O-3 | 路径中的 `.` 被折叠：`mkdir "x/."` → 200 创建 `x`；`a//b` 合并为 `a/b`。不报错、静默归一化（探针 INFO）。 |
| O-4 | 总路径超过 Windows MAX_PATH 的 `120/120/120` 嵌套在本机 Node 24/Windows 11 上 **200 成功**（长路径支持正常）；未测 >32k 极端值。 |
| O-5 | task-6 描述写“`/mkdir` 父不存在 400”，但实现与 README 都是“逐段创建父目录”（`mkdir: a/b/c creates every missing parent` PASS）。按 README 判定通过；两边文档口径需统一。 |
| O-6 | `package.json` version 仍是 `0.7.0`，未随 0.8.0 功能更新（本任务禁止改 package.json）。与 0.7.0 报告的同类观察一致。 |
| O-7 | `/grep` 一行只返回一条结果（列 = 首个命中列），与 `lib/files.js` 注释和 README 契约一致；不是“同一行多次命中漏报”。 |
| O-8 | `/grep` 的 column 按 UTF-16 code unit 计（`中文needle` → 3），与编辑器 textarea/VS Code 的列口径一致，但与“视觉字符列”不同；emoji 场景会有偏移。 |
| O-9 | `delete` 的“非空”判断在 `readdir` 之后、`rm` 之前，存在 TOCTOU 窗口；本机未构造并发用例（见盲区）。 |

---

## 7. 盲区（未覆盖 / 无法覆盖）

1. **真实浏览器与真实 DSH 侧边栏**：客户端测试是 stub React + fake fetch 的无头渲染；hover 触发（visually）、焦点流转、键盘事件冒泡、`scrollTop` 定位、CSS 变量与深色主题、真实 DevTools 错误均未验证。CSS 断言只是文本级。0.7.0 报告同样受此限制。
2. **真实网关/鉴权**：未启动 DSH Web，`verify` 的 live gateway 检查保持 SKIP；未测真实 `Origin`/CSP/同源策略、SSE（`/watch`）、会话 `cwd` 注入。
3. **平台**：仅 Windows 11 + NTFS + Node 24。POSIX 的大小写敏感、symlink 权限、macOS 未测；D-1/O-1/D-2 的行为在 Linux 上会不同（例如只改大小写会成功）。
4. **并发与压力**：未测多客户端并发写同一路径、mkdir/rename/delete 竞态、`grep` 的 `maxFiles=3000` 压满、8000 文件遍历、10k+ 结果性能、磁盘满/权限拒绝（EACCES）路径。
5. **编码**：未测非 UTF-8（GBK）、UTF-16 文本（会被 `decodeText` 当作二进制拒绝）、混合 CRLF、超长单行 >2 MB。grep 的 `\r` 处理只通过内容断言间接覆盖。
6. **`.gitignore`**：`/grep`/`/search` 只按硬编码 WALK_SKIP 跳过，不解析 `.gitignore`（README 已声明），未额外验证嵌套 ignore 语义。
7. **删除的不可逆性**：按 README 删除不进回收站，未做恢复/误删回滚验证（设计如此）。
8. **junction 的特殊形态**：仅 NTFS 本地卷；未测跨卷 junction、网络驱动器、OneDrive 占位文件、只读/受控文件夹（Windows Defender Controlled Folder Access）下的删除。

---

## 8. 结论与建议

- **核心验收点（task-6 §2 全部条目）PASS**：`/mkdir`、`/rename`、`/delete`、`/grep` 的正常/错误码/越界/限制行为均按 README 契约工作；客户端文件树操作、`Ctrl+F`/`Ctrl+H`、`Ctrl+Shift+F` 的交互路径与竞态处理均通过独立断言。
- **4 个缺陷均为非阻塞、低风险**：D-1（路径空白静默归一化，建议修，delete 场景最值得收紧）> D-2（500 应为 4xx，顺手修）> D-3（替换前进语义）≈ D-4（非法正则提示）。
- 四套既有命令保持 **0 FAIL**；新增 20 条客户端对抗测试与 111 项独立宿主探针已入库（均为测试/报告文件），未触碰 `client.js`/`lib`/`README`/`package.json`，未 commit。
- 按指令任务保持 **in_progress**，等待 Lead 决定是否修复 D-1/D-2/D-3/D-4 或接受为已知限制。

---

## 附：本次测试方新增/修改的文件

| 路径 | 说明 |
|---|---|
| `docs/qa/probe-0.8.0.mjs` | 新增：独立 HTTP 探针（111 项，含 4 条预期 FAIL 对应当前缺陷） |
| `docs/qa/report-0.8.0.md` | 新增：本报告 |
| `scripts/test-client.mjs` | 修改：新增 20 条对抗性客户端检查 + 3 处测试 fixture/stub 扩充 |
| `docs/qa/logs-0.8.0/*.log` | 新增：五条命令的原始输出（`*.log` 被 gitignore 忽略，不进入提交） |

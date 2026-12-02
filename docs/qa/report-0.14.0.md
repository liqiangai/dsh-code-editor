# 独立 QA 报告 — dsh-code-editor 0.14.0（task-33：在文件资源管理器中显示）

- 任务：对 task-32（标签右键 + 文件树行右键「在文件资源管理器中显示」、Host 新增 `POST /reveal`）做独立验收，可写测试与报告，不改源码。
- 验收人：**tester4**（独立测试智能体，未参与实现；只改测试脚本与 `docs/qa/`，未改 `client.js` / `lib/**` / `README.md` / `package.json`，未 commit）。
- 日期：2026-12-02 13:26–14:0x（Asia/Shanghai）。
- **结论：通过（0.14.0 可发布）。** Host dry-run 命令、root 越界/缺失/绝对路径/`..`/无 root/GET 方法校验、junction 越界拦截、argv 单参数无 shell 拼接；客户端标签菜单新项位置、树行右键菜单（打开/展开折叠/reveal/复制路径/重命名/删除/目录新建）、与标签/选区菜单互斥、树菜单打开时 Ctrl+S/F5/Ctrl+W 被拦、403/404/501 toast、失败后菜单关闭——全部实测 PASS，无 FAIL。
  - 仅 3 条非阻塞观察：空 path 被当作 workspace root（与任务矩阵「400」预期不一致，但等价于 `.`，无安全风险）；**live 实例（61601）尚未加载新路由**（GET `/reveal` 404），live 33 无法覆盖该路由，新路由由本地 fresh apply 验证；`/reveal` 对同源客户端返回 absolutePath/directory（信息暴露面，低）。
  - 已知遗留 **GAP-2**（0.13.0 起、POSIX 双引号 mention）与本功能无关，保留。
- 最终数字：四套件 **7 / 216 / 636 / 7**（**24 路由**；test-client 含 1 条已知 GAP-2）；真实网关 **33/33 PASS**（新地址 61601）。

---

## 1. 环境与被测对象

| 项 | 值 |
|---|---|
| 仓库 | `D:\workspace_ai\dsh-test\dsh-code-editor` |
| Git HEAD | `975c7f4` *Release 0.13.0*（0.14.0 未提交） |
| 工作区状态 | **dirty**：`client.js`、`lib/routes.js`、`scripts/test-client.mjs`、`scripts/test-host-entry.mjs`、`scripts/verify.mjs`（task-32 实现）；新增未跟踪 `lib/reveal.js`；`README.md` 为实现批改动；`docs/qa/*` 为验收产物 |
| 被测冻结件（sha256） | `client.js` **`18be3a15cfee9d4ae705efea7fefe45fc900fb3b12d04750828f09618ea41dca`**；`lib/reveal.js` **`b80f7ce20d194e1e871a758b0a75b49b9dd1963bfff8f39a6ba8f76802846913`**（与 Lead 给的一致） |
| 路由数 | **24**（新增 `/plugins/dsh-code-editor/reveal`；`test-host-entry` 逐条列出） |
| Node / OS | v24.22.3 / Windows 11 家庭版 中文版 10.0.26300，zh-CN |
| 真实 DSH 网关 | **`http://127.0.0.1:61601`**（新地址；live 33/33 PASS；该实例尚未加载 `/reveal`，见 §5 O-2） |

---

## 2. 命令与数字

| 命令 | 实现方基线 | **本轮最终** | 说明 |
|---|---|---|---|
| `node scripts/check-files.mjs` | 7 | **PASS 7 / FAIL 0** | |
| `node scripts/verify.mjs` | 205 | **PASS 216 / FAIL 0 / SKIP 1** | +11 条 reveal 对抗（含 junction 越界/内部解析）；SKIP=本地进程无 live 网关（预期） |
| `node scripts/test-client.mjs` | 622 | **PASS 636 / FAIL 0 / GAP 1** | +14 条独立复验；GAP=1 为已知 GAP-2（POSIX 双引号，0.13.0 遗留） |
| `node scripts/test-host-entry.mjs` | 7（24 路由） | **PASS 7 / FAIL 0（24 路由）** | |
| `node scripts/verify-live.mjs http://127.0.0.1:61601` | 33 | **PASS 33 / FAIL 0 / SKIP 0** | 该实例无 `/reveal`，未新增 live 检查（见 O-2） |

原始输出：`docs/qa/logs-0.14.0/`（5 个日志）。**所有 reveal 调用均为 `dryRun: true` 或客户端 stub，从未真的弹出资源管理器。**

复现：

```powershell
cd D:\workspace_ai\dsh-test\dsh-code-editor
node scripts/check-files.mjs
node scripts/verify.mjs
node scripts/test-client.mjs
node scripts/test-host-entry.mjs
node scripts/verify-live.mjs http://127.0.0.1:61601
```

---

## 3. Host `/reveal` 验收矩阵（全部 dryRun）

| 验收点 | 结果 | 证据 |
|---|---|---|
| Windows 文件 → `explorer.exe` + `['/select,<abs>']` | **PASS** | `reveal: a Windows file reveals with explorer.exe /select`（args 单元素 `/select,<abs>`） |
| 目录 → 打开目录自身 | **PASS** | `reveal: a directory opens the directory itself`（`directory === absolutePath`） |
| `.` → workspace root | **PASS** | `reveal: "." reveals the workspace root` |
| 含空格 + 中文的深层文件：相对路径精确、命令精确 | **PASS** | P `a spaced/unicode file keeps its relative path and receives the exact platform command`（`path` 保留 `空格/中文`，`/select,<abs>`） |
| argv 为单个原始参数、无引号/无 shell 元字符、无 `shell` 字段 | **PASS** | P `the file argv is a single raw argument (no quotes or shell metacharacters added)` |
| 超长文件名（100+ 字符）不截断 | **PASS** | P `a very long file name is resolved without truncation` |
| Windows 反斜杠输入归一化到同一目标 | **PASS** | P `a Windows-style backslash path is normalized to the same target` |
| 含空格/中文目录打开自身 | **PASS** | P `a spaced/unicode directory opens itself` |
| `..` 段（任意位置）→ 403 outside-root | **PASS** | 实现方 `a path climbing out…`；P `a ".." segment anywhere in the relative path is 403 outside-root` |
| 绝对路径 / `C:\…` → 400 invalid-request | **PASS** | 实现方 `absolute path…`；P `a Windows drive path is 400 invalid-request` |
| 不存在 → 404 not-found | **PASS** | `reveal: a missing path is 404 not-found` |
| 无效 root → 400 invalid-root | **PASS** | P `an invalid root is 400 invalid-root` |
| GET → 405 方法不允许 | **PASS** | `reveal: GET is a method-not-allowed 405` |
| **junction 指向 root 外 → 403**（软链接越界） | **PASS** | P `a junction pointing outside the workspace root is 403 outside-root`（realpath 校验生效） |
| junction 指向 root 内 → 解析到真实目标 | **PASS** | P `a junction inside the root resolves to its real target`（`path: 'src'`） |
| 空 path | 观测（O-1） | P `an empty path is treated as the workspace root (documented divergence from the 400 expectation)` |

Host 实现要点（读码）：`resolveRoot` 校验绝对目录 → `joinUnderRoot` 拦 `..`/绝对路径 → `stat` 区分 file/dir → `realpath` + `isInsideRootReal` 拦符号链接逃逸 → `spawn(command, argsArray, {detached, stdio:'ignore'})` 仅参数数组、无 shell；`dryRun` 在 spawn 前直接返回；spawn 失败映射 501 `unavailable`。

---

## 4. 客户端验收矩阵（全部实际执行，stub 拦截 `/reveal`，无真实弹窗）

| 验收点 | 结果 | 证据 |
|---|---|---|
| 标签右键菜单含「在文件资源管理器中显示」 | **PASS** | 实现方 `the tab menu offers Reveal in File Explorer after the copy group` |
| 位置：复制痕迹导航路径之后、重新打开之前；12 行、2 条分隔线不回归 | **PASS** | P `the tab menu item sits after the breadcrumb copy, before reopen, with 12 rows and 2 separators`（breadcrumb@7 reveal@8 reopen@9） |
| 点击 POST `/reveal`，body 仅 root+相对 path（无 dryRun） | **PASS** | 实现方 `posts the relative path without dryRun`；P `a spaced tab sends its relative path only…`（`a b.py`） |
| 成功 toast「已在资源管理器中显示」、菜单关闭 | **PASS** | 实现方 + P `a spaced tab sends…` |
| 成功 reveal 不保存/不运行/不关标签 | **PASS** | P `a successful reveal does not save, run or close tabs`（saves/runs/tabs 差 0） |
| 403 / 404 可读 toast | **PASS** | 实现方两条 `…from the host is explained in a toast` |
| 501 可读 toast（含宿主 message） | **PASS** | P `a 501 unavailable error surfaces a readable toast with the host message`（含 `spawn ENOENT`） |
| 点击后菜单在请求返回前已关闭 | **PASS** | P `the menu closes immediately on click, before the reveal request settles` |
| 树行右键菜单（文件）：打开/在资源管理器中显示/复制路径/重命名/删除，无目录项 | **PASS** | 实现方 `a file row context menu lists open/reveal/copy/rename/delete` |
| 树行右键菜单（目录）：展开/折叠、reveal、复制路径、重命名、删除、新建文件、新建文件夹 | **PASS** | 实现方 `a directory row adds new-file/new-folder…`；P `copying a directory path…`、`revealing a directory…` |
| 树菜单「打开」→ 打开文件标签 | **PASS** | 实现方 `the tree menu Open action opens the file tab` |
| 树菜单复制路径 + toast | **PASS** | 实现方 `copies the relative path`；P 目录复制 `nonempty2` + `已复制路径` |
| 目录 reveal 发送目录相对路径 | **PASS** | 实现方；P `revealing a directory from the tree menu sends the directory path without dryRun` |
| 新建/重命名/删除复用现有对话框，取消无副作用 | **PASS** | 实现方三条 dialog 检查 + `cancelling the tree-menu dialogs performs no mutation` |
| Esc / 点外部关闭树菜单 | **PASS** | 实现方两条 |
| 与标签菜单互斥（双向） | **PASS** | 实现方 `opening the tab menu closes the tree menu`、`opening the tree menu closes the tab menu` |
| **与选区菜单互斥（双向）** | **PASS** | P `opening the selection menu closes the tree menu`、`opening the tree menu closes the selection menu` |
| 树菜单打开时 Ctrl+S/F5 被拦、Esc 后恢复 | **PASS** | 实现方 `Ctrl+S/F5 do not fire…`、`Ctrl+S works again…` |
| **树菜单打开时 Ctrl+W 不关标签** | **PASS** | P `Ctrl+W does not close a tab while the tree menu is open` |
| 连续右键两个不同行：单菜单、切到最新行 | **PASS** | P `right-clicking another row replaces the tree menu instead of stacking menus`、`the switched tree menu reveals the latest row`（`script.py`） |
| reveal 失败后菜单已关闭、可再次打开 | **PASS** | P `a failed tree reveal explains it and closes the menu`、`the tree menu opens again after a failed reveal` |

---

## 5. 观察（非阻塞，未修）

### O-1（低）空 path 被当作 workspace root
任务矩阵期望「空 path → 400/403」，实现把 `path: ''` 视为 `.`（返回 200、kind=dir、root 本身）。与 `.` 行为一致、无越界风险；客户端也不会发送空 path（标签/树行路径非空）。已用检查记录当前行为，建议文档明确或改为 400。

### O-2（环境，非源码）live 实例尚未加载新路由
`http://127.0.0.1:61601` 的插件实例：`GET /reveal` → 404、`POST /reveal` → 405（`MethodNotAllowed`），说明运行中的 Host 还是旧版本；live 33 检查因此不覆盖 reveal。新路由已通过 `verify.mjs` 对 fresh `apply(ctx)` 的 24 路由验证与 `test-host-entry` 的 24 路由计数验证。**发布后建议重载插件，对真实实例做一次 `dryRun` 冒烟。**

### O-3（低，信息暴露）`/reveal` 响应含 absolutePath/directory
dryRun 与非 dryRun 都返回 `absolutePath`、`directory`（客户端只用 toast，不需要）。同源客户端本就能读文件，暴露面有限；建议生产响应也可只回 `path/kind`，`absolutePath` 仅 dryRun 返回。

### O-4（低）`dryRun` 是生产可达参数
任何同源脚本都可带 `dryRun:true` 调 `/reveal` 枚举路径（不弹窗），或省略 dryRun 弹资源管理器（骚扰面）。与插件其它接口同源限制一致；建议文档注明测试用参数。

### O-5（低）explorer.exe 退出码 1 被视为成功（设计如此）
实现只等 `spawn` 事件，explorer 常以 code 1 退出（已 handoff）。这符合桌面惯例，但意味着「命令启动失败」与「explorer 内部失败」无法区分（盲区见 §7）。

---

## 6. 新增检查清单（验收方独立）

**Host（verify.mjs，11 条，全 PASS）**

1. `reveal: a spaced/unicode file keeps its relative path and receives the exact platform command`
2. `reveal: the file argv is a single raw argument (no quotes or shell metacharacters added)`
3. `reveal: a very long file name is resolved without truncation`
4. `reveal: a Windows-style backslash path is normalized to the same target`
5. `reveal: a spaced/unicode directory opens itself`
6. `reveal: a ".." segment anywhere in the relative path is 403 outside-root`
7. `reveal: an empty path is treated as the workspace root (documented divergence from the 400 expectation)`
8. `reveal: a Windows drive path is 400 invalid-request`
9. `reveal: an invalid root is 400 invalid-root`
10. `reveal: a junction pointing outside the workspace root is 403 outside-root`
11. `reveal: a junction inside the root resolves to its real target`

**客户端（test-client.mjs，14 条，全 PASS）**

1. `reveal: the tab menu item sits after the breadcrumb copy, before reopen, with 12 rows and 2 separators`
2. `reveal: a spaced tab sends its relative path only, closes the menu and toasts`
3. `reveal: the menu closes immediately on click, before the reveal request settles`
4. `reveal: a 501 unavailable error surfaces a readable toast with the host message`
5. `reveal: right-clicking another row replaces the tree menu instead of stacking menus`
6. `reveal: the switched tree menu reveals the latest row`
7. `reveal: opening the selection menu closes the tree menu`
8. `reveal: opening the tree menu closes the selection menu`
9. `reveal: Ctrl+W does not close a tab while the tree menu is open`
10. `reveal: a failed tree reveal explains it and closes the menu`
11. `reveal: the tree menu opens again after a failed reveal`
12. `reveal: copying a directory path from the tree menu uses the relative directory path`
13. `reveal: revealing a directory from the tree menu sends the directory path without dryRun`
14. `reveal: a successful reveal does not save, run or close tabs`

实现方 task-32 的检查（verify 8 条 + client 21 条）作为回归保留并全部通过。

---

## 7. 安全与限制评估

- **root 包含性**：`resolveRoot` → `joinUnderRoot`（拦绝对路径、盘符、`..`）→ `realpath` + `isInsideRootReal`（拦符号链接/junction 逃逸，已实测 403）。argv 以数组传给 `spawn`，无 shell 拼接；响应中 args 无引号/元字符。
- **无文件修改**：reveal 只 `stat/realpath` 与启动文件管理器，不写盘。
- **dryRun** 在 spawn 前返回，测试全程未真实弹窗。
- 客户端只发送相对路径，不传 dryRun；错误统一 toast。
- 观察 O-3/O-4 的暴露面均为同源页面可控范围内，不构成新的越权。

---

## 8. 测试盲区

1. **真实资源管理器未弹出验证**：全部走 `dryRun`；只验证了命令/argv，未验证 explorer 是否真正选中文件（explorer 单实例/前置窗口行为无法在无头环境断言）。
2. **explorer 退出码**：实现只等 `spawn`，exit code 1 被忽略；「启动成功但资源管理器内部失败」未覆盖（O-5）。
3. **软链接（file symlink）**：Windows 建符号链接需管理员权限（本机 SKIP），只覆盖了 junction（目录）越界与内部解析；文件级 symlink 逃逸未实测（代码同一 realpath 校验，风险低）。
4. **Linux/macOS 语义**：`xdg-open` 无「选中文件」语义（打开父目录）、macOS `open -R` 未在真机验证；本轮仅 Windows。
5. **真实 Electron 右键交互**：真实右键事件、菜单定位/层级、窗口级 Esc/mousedown 未在渲染器验证（stub 驱动）。
6. **live 实例**：61601 运行的插件未加载 `/reveal`（O-2），live 未覆盖该路由；发布后需重载冒烟。
7. **并发/连续请求**：双击菜单项、并发 reveal 未压测（菜单关闭后重复点击不可达）。

---

## 9. 复现与日志

```powershell
cd D:\workspace_ai\dsh-test\dsh-code-editor
node scripts/check-files.mjs                          # PASS 7
node scripts/verify.mjs                               # PASS 216 / SKIP 1（本地无 live 网关）
node scripts/test-client.mjs                          # PASS 636 / GAP 1（已知 GAP-2）
node scripts/test-host-entry.mjs                      # PASS 7（24 路由）
node scripts/verify-live.mjs http://127.0.0.1:61601   # PASS 33
```

原始输出：`docs/qa/logs-0.14.0/`（5 个日志）。
本报告写入范围：`scripts/test-client.mjs`（+14 条）、`scripts/verify.mjs`（+11 条）、`docs/qa/report-0.14.0.md`、`docs/qa/logs-0.14.0/*`；**未改** `client.js` / `lib/**` / `README.md` / `package.json`；**未 commit**。

---

## 10. 任务板

- task-33：**复验完成，标记 completed**。Host `/reveal`（24 路由）与客户端标签/树行菜单验收通过，无 FAIL。
- 遗留：GAP-2（0.13.0 POSIX 双引号，已知、非本功能）与 O-1~O-5 观察；建议发布后重载插件对 `/reveal` 做一次 dryRun + 真机冒烟（真弹一次资源管理器）。

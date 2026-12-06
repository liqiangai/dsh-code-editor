# 独立 QA 报告 — dsh-code-editor 0.19.0 Git 多仓库 / 静默回收 / 长路径验收（task-60）

- 任务：验收 task-58（Git 多仓库扫描与 repo 选择器）与 task-59（静默系统回收站 + 长路径弹窗）；只写 `scripts/` 与 `docs/qa/`，不改 `client.js`/`lib`/`README.md`/`package.json`，未 commit。
- 验收人：**tester4**（独立测试智能体）。
- 日期：2026-12-06（Asia/Shanghai）。
- **结论：通过，可发布 0.19.0。** 四套件 + live 全绿；仓库扫描/`repo` 参数/静默回收/长路径对话框全部符合预期；未发现 FAIL 级源码缺陷，记录 3 条非阻塞契约/清理观察（§7）。

---

## 1. 环境与冻结指纹

| 项 | 值 |
|---|---|
| 仓库 | `D:\workspace_ai\dsh-test\dsh-code-editor` |
| Git HEAD | `a4b8b66` *Release 0.18.3: permanent-delete confirmation, undo, cross-volume moves and an optional OS recycle bin* |
| 工作区 | dirty：`client.js`/`lib/git.js`/`lib/routes.js`/`lib/trash.js`（0.19.0 未 commit）、`README.md`/`package.json`（发布批）、`scripts/test-client.mjs`/`scripts/verify.mjs`/`scripts/test-host-entry.mjs`（实现方 + 本轮新增） |
| `client.js` sha256 | **`86a3627f57c8e6c9535e36a3298bf6dfc3f6e965f6f3d1414115bd749e357d5b`** |
| `lib/git.js` sha256 | **`0badeb4ebcea6d87f1e2fcc63b4b53c42857ed5bb4c2eddc59041d8bb997c09e`** |
| `lib/routes.js` sha256 | **`96b80c9e6824a7bb795d8e960be89bc4484028d1c9f32f71a29b2a3c72b30179`** |
| `lib/trash.js` sha256 | **`2b00951dc8872c8ff257dff82e52107a0473c9e64d3f55f466f02fdac9c4aa3f`** |
| 路由 | **41**（`test-host-entry` 输出：git/repos、git/init 等两个新路由已注册） |
| live | **`http://127.0.0.1:54297`** → 38/38 PASS |
| OS | Windows 11 家庭版 中文版 10.0.26300（静默回收真机验证） |

---

## 2. 数字

| 命令 | 实现方基线 | **本轮最终** | 说明 |
|---|---|---|---|
| `node scripts/check-files.mjs` | 7 | **PASS 7 / FAIL 0** | |
| `node scripts/verify.mjs` | 391 | **PASS 399 / FAIL 0 / SKIP 1 / GAP 0** | +8 条 tester4 主机对抗（扫描预算/深度/repo 路由/501/静默回收/Unicode） |
| `node scripts/test-client.mjs` | 901 | **PASS 908 / FAIL 0 / GAP 0** | +7 条 tester4 客户端对抗（选择器记忆/竞态/init 失败/长路径） |
| `node scripts/test-host-entry.mjs` | 7 | **PASS 7 / FAIL 0（41 路由）** | |
| `node scripts/verify-live.mjs http://127.0.0.1:54297` | 38 | **PASS 38 / FAIL 0 / SKIP 0** | |
| i18n | 394 | **zh 394 / en 394，键集一致** | 客户端字典断言 |

**FAIL：0。** 日志：`docs/qa/logs-0.19.0/`（5 个）。

---

## 3. 仓库扫描矩阵

| 验收点 | 结果 | 证据 |
|---|---|---|
| 非仓库根 + 两个嵌套仓库 → 返回两项（path/name/branch 正确） | **PASS** | 实现方 `git repos: a non-repository root with two nested repositories returns both` |
| 仓库根报告 `path:'.'`、name=目录名 | **PASS** | 实现方 `a repository root is reported as path "."` |
| `node_modules` 等跳过目录内的仓库不被扫描 | **PASS** | 实现方 `git repos: node_modules and other skipped folders are not scanned` |
| 父仓库内子仓库独立出现 | **PASS** | 实现方 `git repos: a repository nested inside another repository is returned too` |
| 深度边界：depth 4 仓库可发现、depth 5 不发现，且**不误报 truncated** | **PASS** | 本轮 `the scan stops below depth 4 without reporting a budget truncation`（`["a/b/c/d"]`，truncated=false） |
| 仓库数量预算：>50 个仓库 → 列表截断为 50、`truncated:true` | **PASS** | 本轮 `a scan over the 50-repository budget reports truncated and caps the list`（repos=50） |
| Unicode/空格仓库名与点目录仓库被扫描；`repo="."` 指向根仓库 | **PASS** | 本轮 `unicode/space and dot-directory repositories are scanned and repo="." targets the root repo`（`[".hidden","中文 仓库"]`） |
| 无仓库工作区 → `repos:[]`（客户端显示空态） | **PASS** | 实现方 `git repos: zero repositories show the empty state with init and rescan` |
| 扫描失败（git-failed/git-unavailable）与空仓库区分 | **PASS** | 实现方 `git-unavailable is shown as an install hint…`；客户端有独立错误态 |

---

## 4. `repo` 参数覆盖（安全与全部 Git 路由）

### 4.1 全部路由

在临时工作区（含 `g`、`h` 两个仓库）对每条路由传 `repo=g`：

| 路由 | 方式 | 结果 |
|---|---|---|
| `git/status`、`git/log`、`git/show` | GET query | 200，`repo:"g"` |
| `git/diff`、`git/stage-hunks`、`git/unstage`、`git/stage`、`git/commit`、`git/discard` | POST body | 200，`repo:"g"`；stage-hunks/unstage/discard/commit 实际作用于 `g`（discard 后内容回到已提交版本） |
| `git/conflict`（无冲突文件） | GET query | **400 `not-conflicted`**（说明 repo 已正确解析到 `g`，只是该文件无冲突；符合契约） |

证据：本轮 `every remaining Git route honours the repo selector and echoes repo=g`（9 条成功 + conflict 400 not-conflicted）。

### 4.2 边界与规范化

| 输入 | 结果 |
|---|---|
| `repo=g/`、`repo=g\\`、`repo=./g` | 200，`repo:"g"`（分隔符/空段/. 规范化） |
| `repo=../g` | **403 outside-root** |
| `repo=g%2F..%2F..%2Fetc`（编码穿越） | **403 outside-root** |
| `repo=C:\\tmp`（绝对路径） | **400 invalid-repo-path** |
| `repo=nope`（不存在） | **400 invalid-repo** |
| `repo=` 且 root 为非仓库 | 200，`repo:false`（`status` 的既有契约：非仓库返回 `{repo:false}` 而非 4xx） |
| `repo` 指向存在的非仓库子目录 | 同 `status` 语义返回 `repo:false`；需要仓库的操作（diff 等）返回 4xx（实现方覆盖） |

证据：本轮 `repo selectors normalise separators and reject escapes/absolute/missing/non-repo paths`。

### 4.3 `git init`

| 验收点 | 结果 | 证据 |
|---|---|---|
| 空目录 init 成功，随后扫描到 `'.'` | **PASS** | 实现方 `git init: an empty folder initialises and is then found by the scan` |
| 已是仓库 → **400 already-repo** | **PASS** | 实现方 `initialising an existing repository is 400 already-repo` |
| Git 不在 PATH → **501 git-unavailable**（独立子进程清空 PATH 复验） | **PASS** | 本轮 `git init without Git on PATH returns git-unavailable/501`（`{code:"git-unavailable",status:501}`） |

---

## 5. 静默系统回收站

| 验收点 | 结果 | 证据 |
|---|---|---|
| Windows 计划使用 `SHFileOperation`（shell32），`FOF_ALLOWUNDO\|NOCONFIRMATION\|SILENT\|NOERRORUI\|NO_UI` 组合，**无** `Microsoft.VisualBasic`/`AllDialogs`/`SendToRecycleBin` | **PASS** | 本轮 `the Windows recycle script uses silent SHFileOperation flags and never embeds the path`（`0x0040 \| 0x0010 \| 0x0004 \| 0x0400 \| 0x0200`，含空格/中文路径仅经 `CE_TRASH_PATH` 传入，命令串无路径） |
| Windows 真机 system 模式删除文件 + 目录：源消失、`mode="system"`、不写 `.ce-trash`、不阻塞（无对话框等待） | **PASS** | 本轮 `a real silent system recycle removes a file and a directory quickly with no dialog window`：两次删除总耗时 **755ms**，窗口列表无含测试文件名/回收站确认字样的窗口，无 `.ce-trash` |
| 删除后不出现在工作区回收站列表 | **PASS** | 实现方 `windows recycle: silent shell operation removes a file and a folder without .ce-trash`；本轮断言列表/目录均无痕 |
| 非 Windows 策略回退 501 | **PASS** | 实现方 `the silent shell plan is available outside Windows too` + 0.18.3 的 501 分支仍通过 |

> 注：本轮与实现方测试产生的系统回收站条目**未用 COM 清理**——实现方已注释说明旧的 `InvokeVerb("delete")` 清理可能触发 Shell 确认框并阻塞（正是 task-60 要消除的对话框）；条目名均为 `dsh-ce-t60*`/`t57-*`，留在用户系统回收站内，不影响插件行为。

---

## 6. 长路径对话框 / toast

| 验收点 | 结果 | 证据 |
|---|---|---|
| 确认框完整显示含中文/空格的长路径（DOM 文本），无省略号 | **PASS** | 实现方 `dialogs: the delete confirmation shows the full original location…`；本轮独立复验 `the long-path delete dialog shows the complete path and cancelling sends no request`（label 162 字符含完整路径、无 `…`） |
| 取消发送 0 个 `/trash` 请求 | **PASS** | 本轮复验 trash 调用 +0 |
| 对话框消息 CSS 可换行/滚动：`white-space:pre-wrap; overflow-wrap:anywhere; word-break:break-word; max-height:40vh; overflow:auto`，**无** `text-overflow:ellipsis` | **PASS** | 实现方 `dialogs: the message area wraps and scrolls long paths instead of ellipsizing them` |
| toast 文本最多 2 行：`-webkit-line-clamp:2` + 换行规则，完整文本保留在 `title` | **PASS** | 实现方 `toasts: the toast text wraps to at most two lines…`；本轮 `a toast keeps its complete text in the title attribute and wraps instead of cutting it`（title=文本、无 `…`） |

---

## 7. Client 多仓库三态与观察

实现方覆盖（全部 PASS）：面板打开即扫描、单仓库不显示选择器、多仓库选择器带 name—branch(计数)、切换仓库后 status 带 `repo` 且计数刷新、重扫按钮、切换仓库清空历史并重新加载、截断警告、0 仓库空态（初始化 + 重扫）、init 后重扫并加载新仓库、git-unavailable 提示、窄栏选择器宽度安全。

本轮独立补充（全部 PASS）：

1. 关闭再打开面板恢复按 root 记忆的仓库（localStorage key `dsh-code-editor:git-repo:<root>`，选中 `sub` 且 status repo=sub）。
2. 记忆的仓库已不在扫描列表 → 回退 `'.'`。
3. 快速「选择仓库 + 重扫」竞态最终以选择器值为准，无陈旧 status。
4. 截断扫描时警告可见但选择器仍可用；干净重扫后警告消失。
5. init 返回 already-repo 400 → 显示「该工作区已经是 Git 仓库」toast，面板保持空态。
6. toast 完整文本在 `title` 且无省略。
7. 长路径删除对话框独立复验（见 §6）。

**观察（非阻塞）**

- **O-1**：`repo=` 指向非仓库根时，`git/status` 返回 200 `{repo:false}` 而非 400（既有单仓库契约）；task 描述的“非仓库 400”适用于需要仓库的操作（diff/log 等）与不存在路径。文档化即可，不视为缺陷。
- **O-2**：`git/conflict` 对无冲突文件返回 400 `not-conflicted`，属正确业务错误；`repo` 已正确解析。
- **O-3**：系统回收站真机测试条目未清理（避免 COM 清理触发 Shell 对话框），命名可辨识。

---

## 8. 新增对抗测试（15 条，全部 PASS）

**主机（`scripts/verify.mjs`，391→399，+8）**

1. `tester 0.19.0: a scan over the 50-repository budget reports truncated and caps the list`
2. `tester 0.19.0: the scan stops below depth 4 without reporting a budget truncation`
3. `tester 0.19.0: every remaining Git route honours the repo selector and echoes repo=g`
4. `tester 0.19.0: repo selectors normalise separators and reject escapes/absolute/missing/non-repo paths`
5. `tester 0.19.0: git init without Git on PATH returns git-unavailable/501`
6. `tester 0.19.0: the Windows recycle script uses silent SHFileOperation flags and never embeds the path`
7. `tester 0.19.0: a real silent system recycle removes a file and a directory quickly with no dialog window`
8. `tester 0.19.0: unicode/space and dot-directory repositories are scanned and repo="." targets the root repo`

**客户端（`scripts/test-client.mjs`，901→908，+7）**

9. `tester 0.19.0: reopening the panel restores the per-root saved repository and loads its status`
10. `tester 0.19.0: a saved repository missing from the scan falls back to repository "."`
11. `tester 0.19.0: a rapid select plus rescan settles on the final repository without a stale status`
12. `tester 0.19.0: a truncated scan warns but still selects, and a clean rescan clears the warning`
13. `tester 0.19.0: an already-repo init failure shows its specific toast and keeps the empty state`
14. `tester 0.19.0: a toast keeps its complete text in the title attribute and wraps instead of cutting it`
15. `tester 0.19.0: the long-path delete dialog shows the complete path and cancelling sends no request`

---

## 9. 盲区

1. **非 Windows 系统回收站**：macOS/Linux 静默回收只验证了命令构造与 501 回退，未真机执行。
2. **真机超长路径**：长路径用例约 60 字符中文/空格，未覆盖 Windows >260 字符（MAX_PATH/长路径策略）与 `\\?\` 前缀。
3. **目录预算**：只验证 50 仓库上限，未构造 3000 目录触发目录预算截断（深度边界已验）。
4. **符号链接逃逸**：Windows 创建符号链接需权限，未覆盖 symlink 指向 root 外的 `repo`（已覆盖 `..`/编码穿越/绝对路径）。
5. **多 root 记忆**：只验证同一 root 的记忆/回退，未切换两个不同 root 验证 key 隔离。
6. **真实 Electron**：选择器/对话框/toast 视觉由 stub 渲染与 CSS 断言验证，未在真实侧栏截图（本任务未要求 preview）。

---

## 10. 复现

```powershell
cd D:\workspace_ai\dsh-test\dsh-code-editor
node scripts/check-files.mjs
node scripts/verify.mjs
node scripts/test-client.mjs
node scripts/test-host-entry.mjs
node scripts/verify-live.mjs http://127.0.0.1:54297
```

日志：`docs/qa/logs-0.19.0/`（check-files / verify / test-client / test-host-entry / verify-live）。

---

## 11. 结论

- task-60：**completed**（报告生成后标记）。
- **0.19.0 验收通过，可发布**：四套件 7/**399**/**908**/7、41 路由、live 38/38、i18n 394/394；仓库扫描（root/嵌套/跳过/深度/预算 truncated）、`repo` 参数（全部 Git 路由 + 越界 403/绝对 400/不存在 400 + GET/POST + 规范化）、init（成功/400/501）、静默 SHFileOperation 真机文件+目录、长路径对话框/toast 全部 PASS，0 FAIL。

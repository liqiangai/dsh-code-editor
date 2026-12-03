# 独立 QA 报告 — dsh-code-editor 0.17.0（最终复验：hunk 暂存 / 冲突解决 / 变更树 / 提交历史）

- 任务：一次性独立验收 task-42（0.16.1：hunk 暂存、冲突解决、变更树形/列表、键盘可达）与 task-43（0.17：提交历史、日期分组、提交文件树、历史 diff），并复验 task-45 对 D-1～D-4 的修复。
- 验收人：**tester4**（独立测试智能体，未参与实现；只改测试脚本与 `docs/qa/`，未改 `client.js` / `lib/**` / `README.md` / `package.json`，未 commit）。
- 日期：2026-12-03 17:13–18:2x（Asia/Shanghai）。
- **结论：通过（0.17.0 可发布）。** 上轮报告的 4 项缺陷 **D-1（merge keep-ours 无法提交）、D-2（delete/modify 删除侧 500）、D-3（加载更多失败清空列表）、D-4（子目录 log 作用域）均已修复并复验**；0.16.1/0.17 主体与既有 Git 面板矩阵无回归。
  - 唯一遗留 **GAP-1**：0.13.0 起已知的 POSIX 双引号路径 mention 歧义（与本功能无关，Windows 不可达），保留。
- 最终数字：四套件 **7 / 318 / 777 / 7**（**35 路由**；test-client 含 1 条已知 GAP-1；verify 0 GAP）；真实网关 **38/38 PASS**（`http://127.0.0.1:57571`）。

---

## 1. 环境与被测对象

| 项 | 值 |
|---|---|
| 仓库 | `D:\workspace_ai\dsh-test\dsh-code-editor` |
| Git HEAD | `8d8f2b9` *Release 0.16.0*（0.17.0 未提交） |
| 工作区状态 | **dirty**：`client.js`、`lib/git.js`、`lib/routes.js`、`scripts/test-client.mjs`、`scripts/test-host-entry.mjs`、`scripts/verify.mjs`；`README.md`/`package.json` 为实现/发布批改动；`docs/qa/*` 为验收产物 |
| 被测冻结件（sha256） | `client.js` **`597db8fcb1cd57b359590f3ca1f6eb23cb10ba1011771b2647ea2cf37e51e649`**；`lib/git.js` **`13c6882e520e03d66939618e0fe74e8eebc70d149330f76ae173eab11458f312`**（task-44 时为 `7974dcfa…` / `7a10ca10…`） |
| 路由数 | **35**（`git/stage-hunks`、`git/conflict`、`git/resolve`、`git/log`、`git/show`） |
| git / Node / OS | git 2.41.0.windows.1 / v24.22.3 / Windows 11 家庭版 中文版 10.0.26300，zh-CN |
| 真实 DSH 网关 | **`http://127.0.0.1:57571`**（live 38/38 PASS） |

独立测试使用 `os.tmpdir()` 下真实临时仓库（多 hunk 文件、真实 merge/delete-modify 冲突、线性/长历史、子目录工作区、大文件提交），客户端用 `/git/*` stub。

---

## 2. 命令与数字

| 命令 | 实现方基线 | **本轮最终** | 说明 |
|---|---|---|---|
| `node scripts/check-files.mjs` | 7 | **PASS 7 / FAIL 0** | |
| `node scripts/verify.mjs` | 315 | **PASS 318 / FAIL 0 / SKIP 1 / GAP 0** | +6 条修复复验（D-1/D-2/D-4 + 非合并回归 + 根工作区回归） |
| `node scripts/test-client.mjs` | 777 | **PASS 777 / FAIL 0 / GAP 1** | D-3 修复转真实 check + 重试追加；GAP=1 为已知 GAP-1 |
| `node scripts/test-host-entry.mjs` | 7（35 路由） | **PASS 7 / FAIL 0（35 路由）** | |
| `node scripts/verify-live.mjs http://127.0.0.1:57571` | 38 | **PASS 38 / FAIL 0 / SKIP 0** | |

原始输出：`docs/qa/logs-0.17.0/`（5 个日志，已用最终运行刷新）。

复现：

```powershell
cd D:\workspace_ai\dsh-test\dsh-code-editor
node scripts/check-files.mjs
node scripts/verify.mjs
node scripts/test-client.mjs
node scripts/test-host-entry.mjs
node scripts/verify-live.mjs http://127.0.0.1:57571
```

---

## 3. D-1～D-4 修复复验（已修复并复验）

### D-1（原中）merge keep-ours 无法完成合并提交——已修复

修复（读码）：`commit()` 在 `git diff --cached --quiet` 预检前检查 `MERGE_HEAD`，合并进行中跳过 nothing-to-commit 预检。

| 验收点 | 结果 | 证据 |
|---|---|---|
| resolve ours 后 commit 成功 | **PASS** | P `git conflict: resolving a merge to ours commits with two parents and clears MERGE_HEAD`（commitStatus 200、subject 正确） |
| `MERGE_HEAD` 消失 | **PASS** | 同上（`rev-parse --verify --quiet MERGE_HEAD` 非 0） |
| 合并提交双 parent | **PASS** | 同上（`git log -1 --format=%P` 2 个 parent） |
| 非合并、index==HEAD 仍 400 nothing-to-commit | **PASS** | P `git conflict: a non-merge commit with no staged changes is still 400 nothing-to-commit` |

### D-2（原低/中）delete/modify 删除侧 500——已修复

修复（读码）：`resolveConflict` 先 `cat-file -e :2/:3` 判断该侧是否存在；被选侧已删除时用 `git rm -f` 标记删除并返回 `{resolved:true, deleted:true}`；两侧都缺才 400 not-conflicted。

| 验收点 | 结果 | 证据 |
|---|---|---|
| 解决到修改侧：内容正确、不再 conflicted、可提交 | **PASS** | D-1 检查（merge 提交成功、内容 `main side`） |
| 解决到删除侧：文件删除、index 记录删除（staged）、可提交结束 merge | **PASS** | P `git conflict: resolving a delete/modify conflict to the deleted side removes the file and commits the merge`（`deleted:true`、`index D staged:true`、commit 200、parents 2） |
| 已解决再次 resolve → 可读 400（非 500） | **PASS** | P `git conflict: re-resolving an already resolved conflict is a readable 400 (never 500)` |

### D-3（原低）加载更多失败清空历史列表——已修复

修复（读码）：`history.appendError` 单独记录；列表保留已加载提交，行内显示「加载更多失败 + 重试」；`loaded` 成功后不再进入全屏错误态。

| 验收点 | 结果 | 证据 |
|---|---|---|
| 加载更多失败：原 commits 保留 + 行内失败提示 + 重试按钮 | **PASS** | P `reverify D-3: a failed load-more keeps the commits on screen with an inline retry`（2 → 2、inline=true） |
| 重试成功：追加下一页并清除提示 | **PASS** | P `reverify D-3: retrying a failed load-more appends the next page and clears the error`（rows 4、inline=false、新提交出现） |
| 首次失败仍全屏错误态（无数据可保留） | **PASS** | 实现方 `a failed log request shows an error state` 回归 |

### D-4（原低）子目录 log 未按工作区收敛——已修复

修复（读码）：`log()` 在无 path 且 `prefix !== ''` 时追加 `-- :(top,literal)<prefix>/`；带 path 行为不变。

| 验收点 | 结果 | 证据 |
|---|---|---|
| root=repo/sub 的 log 不含只改仓库根的提交、含触及子树提交 | **PASS** | P `git history: an unfiltered log from a subdirectory workspace only lists commits touching its subtree`（commits `["sub only"]`、showFiles 0） |
| 带 path 过滤行为不变 | **PASS** | 同上（`path=inner.txt` 1 条） |
| 仓库根 root 仍看到完整历史 | **PASS** | P `git history: the repository-root workspace still sees the full history`（`["sub only","root only"]`） |

---

## 4. 回归矩阵（0.16.1 / 0.17 主体，全 PASS）

### 4.1 0.16.1

| 类别 | 结果 | 证据 |
|---|---|---|
| hunk：两处远隔修改只暂存第 1 块、staged+unstaged 并存、cached 只首块 | **PASS** | 实现方 + P `staging a remaining hunk after the index shifts works in sequence` |
| hunk：暂存后序号重排继续暂存、reverse 单块/全部、方向错误 400 no-changes | **PASS** | P 三条（见 §9） |
| hunk：重复/乱序去重排序、空/非法/负数/越界 400、越界路径 403/400 | **PASS** | P 三条 |
| hunk：二进制/未跟踪 400 no-changes；客户端 apply 失败保留浮层+hunk 按钮 | **PASS** | P 两条 |
| 冲突：base/ours/theirs、UU 分组/字母/Stage(标记已解决)、非冲突 400、非法 side 400、二进制提示 | **PASS** | 实现方 + 0.16.0 复验项 |
| 变更树：树形默认/localStorage、多级分组计数折叠、树/列表切换、已暂存/更改两组独立成树 | **PASS** | 实现方 tree 检查 |
| 键盘：行 treeitem、s/u/d、Enter、↑↓、←→（目录）、Esc | **PASS** | 实现方 keyboard 检查 |

### 4.2 0.17

| 类别 | 结果 | 证据 |
|---|---|---|
| log：字段/顺序/hasMore、offset 分页/越界、limit 0/101/NaN 400、path 过滤（含删除文件）、`../`/绝对 403/400 | **PASS** | 实现方 + P 三条 |
| show：rename oldPath/status、单文件 diff、非法 hash 400、未知 404、大文件截断 204800、删除提交 `-` 行 | **PASS** | 实现方 + P 三条 |
| 历史 UI：日期分组/折叠、refs 徽标、提交展开（同一时间一个）、文件目录树/折叠/计数、历史 diff、截断提示、加载更多、空/错误态、草稿保留、键盘 Enter/↑↓/Esc | **PASS** | 实现方 ~20 条 client 检查 |
| 加载更多保持已展开提交展开（不重复请求 show） | **PASS** | P `reverify 0.17: loading more history keeps an expanded commit expanded` |
| SSE 不重新请求 log、不清空已加载历史（status 仍刷新 1 次，O-1） | **PASS** | P `reverify 0.17: SSE ticks neither refetch nor clear the loaded history` |
| 空历史 → 有历史跨页签重载 | **PASS** | P `reverify 0.17: an empty history then a populated one reloads on the next tab switch` |
| 新端点方法约束（stage-hunks GET / conflict POST / show POST → 405） | **PASS** | P `git history: hunk/conflict/show endpoints reject the wrong HTTP method` |

---

## 5. 仍需保留的观察（非阻塞）

- **O-1**：History 页签下 SSE tick 仍会刷新一次 `/git/status`（log 不刷新、历史不被清空），无害但可省。
- **O-2**：已知 GAP-1（POSIX 双引号 mention，0.13.0 起，Windows 不可达）保留。
- **O-3**：hunk 只支持整块（无行级选择）；冲突只有文件级 ours/theirs，无三方合并编辑器。

---

## 6. 与 VS Code SCM 差距评估（0.17 更新，结论不变）

| 能力 | 本插件（0.17.0） | VS Code SCM | 差距 |
|---|---|---|---|
| 文件级状态/stage/unstage/discard/commit | ✅ | ✅ | 对齐 |
| **hunk 暂存** | ✅ 整块 stage/unstage（worktree/cached，reverse） | ✅ 行/块级 | 本轮补齐整块；无行级选择 |
| **冲突解决** | ✅ 文件级 ours/theirs（含删除侧）+ 合并提交闭环 | ✅ 三方合并编辑器 | 基本可用；无合并编辑器 |
| **提交历史** | ✅ 日期分组/refs/文件树/历史 diff/分页/子目录作用域 | ✅ 图形 log/分支图/搜索 | 已具备；无图形/搜索/过滤 UI |
| 变更树形/列表、localStorage、键盘可达 | ✅ | ✅ | 对齐 |
| 差异查看 | ✅ 工作区/暂存/历史、删除文件、截断 | ✅ 并排/inline/hunk 导航 | 基础对齐 |
| 分支切换/创建、远程 fetch/pull/push | ❌（设计无网络） | ✅ | 缺失 |
| 合并/变基/冲突三方可视化编辑、stash、amend、tag 管理 | ❌ | ✅ | 缺失 |
| 文件装饰（树/标签/状态栏计数）、gutter | ❌ | ✅ | 缺失 |
| 多仓库、.gitignore 管理、submodule | ❌ | ✅ | 缺失 |
| 自动刷新 | ✅ SSE + 去抖 + 手动 | ✅ | 对齐 |
| 快捷键/命令面板入口、a11y | ⚠️ 变更面板键盘已做，行操作仍 hover-only | ✅ | 部分 |

**总体**：已接近 VS Code SCM 的本地「部分暂存 + 冲突选择 + 历史浏览」子集，可发布；后续能力（网络/分支/合并编辑器/gutter/装饰）属于下一迭代。

---

## 7. 安全与限制评估

- git 调用均为参数数组 `spawn('git', ['-C', root, ...])`（hunk 通过 stdin 传 patch），`GIT_TERMINAL_PROMPT=0`；无网络操作。
- hunk 索引/列表、路径、side 均校验；`../`/绝对路径在执行 git 前拒绝（hunk 403/400、resolve 403、log/show 403/400）。
- 合并提交只在 `MERGE_HEAD` 存在时跳过 nothing-to-commit 预检；普通提交仍拒绝空暂存。
- 历史只读（log/show），无 checkout/reset；冲突只写工作区文件 + add/rm。
- 35 路由仍受 `requireRoot` 约束。

---

## 8. 测试盲区

1. **无真实 Electron**：树形/历史/冲突/差异的视觉、滚动、aria、键盘焦点在渲染器未验证（客户端 stub）。
2. **hunk apply-failed 真实仓库路径**：仅 stub 验证客户端 toast；真实 apply 冲突未构造。
3. **巨大仓库/历史**：log 全量 `--skip`、大提交 diff 截断、超大 untracked 未压测。
4. **非 UTF-8/引号/换行文件名、submodule** 未覆盖；git 版本仅 2.41.0（Windows）。
5. **live**：57571 live 38 未含新 `/git/*` UI 检查（客户端 stub 验证）。

---

## 9. 新增检查清单（本轮验收方，8 条全 PASS）

**Host（6 条）**

1. `git conflict: resolving a merge to ours commits with two parents and clears MERGE_HEAD`
2. `git conflict: a non-merge commit with no staged changes is still 400 nothing-to-commit`
3. `git conflict: resolving a delete/modify conflict to the deleted side removes the file and commits the merge`
4. `git conflict: re-resolving an already resolved conflict is a readable 400 (never 500)`
5. `git history: an unfiltered log from a subdirectory workspace only lists commits touching its subtree`
6. `git history: the repository-root workspace still sees the full history`

**Client（2 条）**

7. `reverify D-3: a failed load-more keeps the commits on screen with an inline retry`
8. `reverify D-3: retrying a failed load-more appends the next page and clears the error`

前一轮 task-44 的 21 条 Host + 6 条 Client 独立检查中，D-1/D-2/D-4 与 D-3 的 GAP 均已转为 PASS；实现方 task-42/43/45 的检查作为回归保留并通过。

---

## 10. 复现与日志

```powershell
cd D:\workspace_ai\dsh-test\dsh-code-editor
node scripts/check-files.mjs                          # PASS 7
node scripts/verify.mjs                               # PASS 318 / SKIP 1 / GAP 0
node scripts/test-client.mjs                          # PASS 777 / GAP 1（已知 GAP-1）
node scripts/test-host-entry.mjs                      # PASS 7（35 路由）
node scripts/verify-live.mjs http://127.0.0.1:57571   # PASS 38
```

原始输出：`docs/qa/logs-0.17.0/`（5 个日志）。
本报告写入范围：`scripts/verify.mjs`（+6 条修复复验）、`scripts/test-client.mjs`（+2 条 D-3 复验）、`docs/qa/report-0.17.0.md`、`docs/qa/logs-0.17.0/*`；**未改** `client.js` / `lib/**` / `README.md` / `package.json`；**未 commit**。

---

## 11. 任务板与发布结论

- task-46：**复验完成，标记 completed**。D-1～D-4 已修复并复验，0.16.1/0.17 主体与既有 Git 面板矩阵全绿。
- **0.17.0 验收通过，可发布**；仅保留已知 GAP-1（POSIX 双引号 mention，与本功能无关）与 §5/§8 的非阻塞观察/盲区。

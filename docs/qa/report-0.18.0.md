# 独立 QA 报告 — dsh-code-editor 0.18.0（含 0.17.1：行级暂存 / 历史搜索 / gitignore 搜索 / 回收站）

- 任务：一次性独立验收 task-47（0.17.1：GAP-1 复制回退、历史搜索、行级 hunk 暂存）与 task-48（0.18.0：grep 尊重 .gitignore、工作区回收站）。
- 验收人：**tester4**（独立测试智能体，未参与实现；只改测试脚本与 `docs/qa/`，未改 `client.js` / `lib/**` / `README.md` / `package.json`，未 commit）。
- 日期：2026-12-03 19:20–20:0x（Asia/Shanghai）。
- **结论：通过（0.18.0 可发布）。** 两批功能与既有 Git 面板/编辑器矩阵全部 PASS，本轮独立验收**未发现 FAIL，也未记录 GAP**；仅保留非阻塞观察（见 §5）与测试盲区（§8）。
  - 之前 GAP-1（POSIX 双引号 mention）已由 0.17.1 修复，套件 GAP 归零。
- 最终数字：四套件 **7 / 355 / 808 / 7**（**39 路由**；verify 0 GAP、test-client 0 GAP）；真实网关 **38/38 PASS**（`http://127.0.0.1:57571`）。

---

## 1. 环境与被测对象

| 项 | 值 |
|---|---|
| 仓库 | `D:\workspace_ai\dsh-test\dsh-code-editor` |
| Git HEAD | `e5a28f4` *Release 0.17.0 (includes 0.16.1)* |
| 工作区状态 | **dirty**：`client.js`、`lib/files.js`、`lib/git.js`、`lib/routes.js`、`scripts/test-client.mjs`、`scripts/test-host-entry.mjs`、`scripts/verify.mjs`；新增未跟踪 `lib/trash.js`；`README.md`/`package.json` 为实现/发布批改动；`docs/qa/*` 为验收产物 |
| 被测冻结件（sha256） | `client.js` **`bb37e1d25f2e7b54f07a40469b73aced01e5e24b23f4f0de076b43916df9960f`**；`lib/git.js` **`9d67777534a50c7e116b49ae0c5969e55f92602dfe7e8f9244a9370f89623375`**；`lib/files.js` **`4e0ae3fa88141dc969d1e5bd96cd543c80793b6890683e2fcca41476ea23a8d0`**；`lib/trash.js` **`e11945f0b4572959bb0b34d5552bface1d90849f048b8d9b0ddff2717a1c39fd`**（与 Lead 给的一致） |
| 路由数 | **39**（新增 `trash` GET/POST、`trash/list`、`trash/restore`、`trash/purge`；`grep` 增加 `respectGitignore`；`git/log` 增加 `grep`） |
| git / Node / OS | git 2.41.0.windows.1 / v24.22.3 / Windows 11 家庭版 中文版 10.0.26300，zh-CN |
| 真实 DSH 网关 | **`http://127.0.0.1:57571`**（live 38/38 PASS） |

独立测试使用 `os.tmpdir()` 下真实临时仓库与真实目录（多 hunk 文件、真实 git 历史、`.gitignore`、中文/空格目录、同名文件、子目录工作区），客户端用 `/git/*`、`/grep`、`/trash*` stub。

---

## 2. 命令与数字

| 命令 | 实现方基线 | **本轮最终** | 说明 |
|---|---|---|---|
| `node scripts/check-files.mjs` | 7 | **PASS 7 / FAIL 0** | |
| `node scripts/verify.mjs` | 339 | **PASS 355 / FAIL 0 / SKIP 1 / GAP 0** | +16 条独立 Host 检查（行级/历史搜索/gitignore/回收站） |
| `node scripts/test-client.mjs` | 801 | **PASS 808 / FAIL 0 / GAP 0** | +7 条独立客户端检查（含 GAP-1 已修复后 GAP 归零） |
| `node scripts/test-host-entry.mjs` | 7（39 路由） | **PASS 7 / FAIL 0（39 路由）** | |
| `node scripts/verify-live.mjs http://127.0.0.1:57571` | 38 | **PASS 38 / FAIL 0 / SKIP 0** | |

原始输出：`docs/qa/logs-0.18.0/`（5 个日志）。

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

## 3. 0.17.1 验收矩阵

### 3.1 GAP-1（复制回退）——已修复

| 验收点 | 结果 | 证据 |
|---|---|---|
| 路径含双引号 → 复制回退到裸 mention、不调用 insertText | **PASS** | 实现方 `file mention: a path containing a double quote avoids the ambiguous quoted form`、`copies the bare mention instead of inserting it` |
| 普通/空格路径仍正常插入（未误走回退） | **PASS** | 实现方既有 mention 检查回归 |
| 全套件 GAP 归零 | **PASS** | test-client GAP 0；`gaps === 0` |

### 3.2 历史搜索（`/git/log?grep=` + 客户端）

| 验收点 | 结果 | 证据 |
|---|---|---|
| 命中/大小写不敏感/未命中空页 | **PASS** | 实现方 `git log grep: a message search…`、`case-insensitive`、`a miss returns an empty page` |
| 与 path 组合、过滤后 hasMore 分页 | **PASS** | 实现方两条 + P `git log grep: pagination boundaries follow the filtered commits`（limit=1 三页 hasMore/末页/空页正确） |
| 空串/超长（>200）→ 400 invalid-request | **PASS** | 实现方 `empty or over-long searches are 400` |
| 客户端：输入不立即请求、去抖一次请求 grep+offset=0 | **PASS** | 实现方 `typing… does not fetch immediately`、`debounced search sends grep from offset 0`；P `rapid history-search typing sends one debounced request with the final text`（连输两次只发 1 次，grep=最终文本） |
| 本地 shortHash 过滤、无结果空态、清空恢复全列表并收起展开 | **PASS** | 实现方三条 |
| 本地**作者**过滤 | **PASS** | P `the local history filter also matches the commit author`（作者 Li Hua 命中、QA Bot 被滤掉） |

### 3.3 行级 hunk 暂存（真实仓库）

| 验收点 | 结果 | 证据 |
|---|---|---|
| 一个 hunk 多 `+` 行只选部分 → index 只含选中行、其余留在工作区 | **PASS** | 实现方 `only selected + lines enter the index`；P `one selected + line enters the index while its - line stays unstaged` |
| 只选 `-` 行 → 未选 `+` 降级为上下文，只暂存删除 | **PASS** | 实现方 `a selected - line is removed while unselected - lines become context`；P `a deletion-only selection stages the removal without the kept additions`（staged+unstaged 并存） |
| 选全部变更行 == 整块暂存 | **PASS** | P `selecting every change line stages the whole hunk` |
| reverse 只取消选中行 | **PASS** | 实现方 `reverse unstages only the selected + line`；P `reversing one selected line removes only that line from the index` |
| 非法行号/空 lines/负值/重复行级 hunk/混合整块+行级 → 400 | **PASS** | 实现方 out-of-range/mixed；P `duplicate, empty, out-of-range and mixed line requests are 400` |
| 客户端：每变更行复选框（上下文无）、已选计数、全选、清空禁用、请求 hunk/line 对象、staged 侧 reverse | **PASS** | 实现方 6 条 line-staging 客户端检查 |
| 客户端：两 hunk 全选 → 请求含两个有序 hunk 对象 | **PASS** | P `selecting all lines of two hunks posts two ordered hunk/line objects`（`[{index:0,lines:[0,1,2]},{index:1,lines:[0,1]}]`） |
| 客户端：行级 apply 失败保留浮层与勾选控件 + 可读 toast | **PASS** | P `a failed line-level stage keeps the diff open and the selection controls`（checks 5/5、应用补丁失败） |

---

## 4. 0.18.0 验收矩阵

### 4.1 grep 尊重 .gitignore（真实仓库）

| 验收点 | 结果 | 证据 |
|---|---|---|
| 忽略文件/目录默认不命中；tracked-but-ignored 仍命中 | **PASS** | 实现方 `ignored files are excluded by default but tracked ones still match`；P `ignored files and directories are excluded, tracked-but-ignored still matches`（`["tracked-old.txt","tracked.txt"]`） |
| `respectGitignore=false` 时包含忽略文件 | **PASS** | 实现方 + P（含 `ignored.txt`、`ignored-dir/secret.txt`） |
| `.ce-trash` 不被搜索（两种模式） | **PASS** | 实现方 `the local recycle bin is never searched`；P `.ce-trash is never searched even without the gitignore filter` |
| 非仓库回退普通遍历 | **PASS** | 实现方 `a non-repository workspace keeps the plain traversal` |
| 子目录工作区只搜自身子树、路径 root 相对 | **PASS** | P `a subdirectory workspace searches only its own subtree with root-relative paths`（`["inside.txt"]`，不出现仓库外文件） |
| 客户端：默认勾选 + 请求 `respectGitignore=true` + localStorage 持久化 | **PASS** | 实现方两条（on/off 持久化） |

### 4.2 工作区回收站（真实目录 + 客户端）

| 验收点 | 结果 | 证据 |
|---|---|---|
| trash 移动 + sidecar（id/name/originalPath/deletedAt/kind） | **PASS** | 实现方 move/list 检查；P `a Chinese/spaced directory moves with a sidecar and leaves the tree`（kind=dir、sidecar 可读） |
| list 字段/排序/size；restore 内容 | **PASS** | 实现方 list/restore 检查；P `restoring a directory brings back its nested content` |
| 同名文件连续 trash → 两个不同 id；恢复其一后恢复其二 → 409 | **PASS** | 实现方 conflict；P `trashing the same name twice creates two distinct entries`、`restoring the second same-name entry conflicts with the restored first` |
| purge 单条/全部、purge 后 restore → 404、空桶 purge → 0 | **PASS** | 实现方 `purge removes one entry and then clears the rest`；P `purging one entry makes it unrestorable and purging all drains the bin` |
| 路径安全：`../` 403、绝对 400、root 400、`.ce-trash` 保护 400、缺失 404、坏 id 400 | **PASS** | 实现方保护检查；P `escapes, absolute/root paths, .ce-trash and missing paths are refused` |
| 树不可见 `.ce-trash`；grep 不搜；quick-open WALK_SKIP | **PASS** | 实现方 tree 检查 + grep 检查 |
| 客户端：树删除走 `/trash` 单次确认、目录一次请求、取消不发请求 | **PASS** | 实现方 tree/dialog 检查；P `a tree delete sends one recycle-bin request and records the entry` |
| 客户端：面板列表/恢复/彻底删除/清空/空态/恢复冲突 toast/守卫/Esc/右键入口 | **PASS** | 实现方 9 条 trash 面板检查 |
| 客户端：面板外发生的 trash（外部变更）刷新后可见；恢复回到文件树 | **PASS** | P `refreshing the recycle-bin panel shows a change made outside it`、`restoring from the panel puts the file back into the file tree` |

---

## 5. 观察（非阻塞，无缺陷单）

- **O-1**：`彻底删除` / `清空回收站` 立即执行，没有二次确认；对不可恢复的破坏性操作，VS Code 会确认，建议 0.18.x 加确认（或至少 toast 带撤销期）。
- **O-2**：回收站是工作区内的 `.ce-trash`（非操作系统回收站），删除即移入工作区、不进入系统回收站；用户从外部删除仍不走此处——文档已注明，属设计取舍。
- **O-3**：行级暂存只允许选择变更行（`+`/`-`），不能选择上下文行；不支持按行反向编辑冲突（与 VS Code 接近，但无行级 discard）。
- **O-4**：历史搜索只在服务端 `--grep` 过滤后分页；搜索词变化会重置 offset（符合预期），但跨页搜索时展开状态未加载/保留（客户端清空展开，见实现方检查）。
- **O-5**：`.ce-trash` 内的 sidecar 若被外部删除，list 会以文件名做兜底展示；restore 兜底用文件名推断原路径（边界可用）。

---

## 6. 与 VS Code 差距评估（0.18.0 更新）

| 能力 | 本插件（0.18.0） | VS Code | 差距 |
|---|---|---|---|
| 文件级状态/stage/unstage/discard/commit | ✅ | ✅ | 对齐 |
| **hunk/行级暂存** | ✅ 整块 + 任意 `+/-` 行选择、reverse | ✅ 行/块级 | 基本对齐；无行级 discard/冲突块编辑 |
| **冲突解决** | ✅ 文件级 ours/theirs + 删除侧 + 合并提交 | ✅ 三方合并编辑器 | 基本可用；无合并编辑器 |
| **提交历史/搜索** | ✅ 日期分组/refs/文件树/历史 diff/分页/`--grep`/本地 shortHash+作者过滤 | ✅ 图形 log/搜索 | 已具备；无图形/分支图 |
| **搜索** | ✅ 文本/正则? 名称/内容 grep + **gitignore 感知** + 子目录作用域 | ✅ 搜索含 ignore 配置 | 搜索体验对齐核心 |
| **删除/回收站** | ✅ 工作区回收站（列表/恢复/彻底删除/清空、单次确认） | ✅ 系统回收站/确认/撤销 | 设计不同；无系统回收站与 undo 期（O-1/O-2） |
| 变更树形/列表、键盘可达 | ✅ | ✅ | 对齐 |
| 差异查看 | ✅ 工作区/暂存/历史、删除文件、截断 | ✅ 并排/inline/hunk 导航 | 基础对齐 |
| 分支切换/创建、远程 fetch/pull/push | ❌（设计无网络） | ✅ | 缺失 |
| 合并/变基可视化、stash、amend、tag 管理 | ❌ | ✅ | 缺失 |
| 文件装饰/gutter、多仓库、submodule | ❌ | ✅ | 缺失 |
| 自动刷新 | ✅ SSE + 去抖 + 手动 | ✅ | 对齐 |

**总体**：0.18.0 已覆盖 VS Code SCM 的本地核心（含部分暂存/行级暂存、冲突选择、历史+搜索、gitignore 感知搜索、工作区回收站），与「系统回收站/合并编辑器/网络」仍为设计边界。

---

## 7. 安全与限制评估

- 回收站移动使用 `rename`（跨盘 EXDEV 回退 `cp+rm`）；`resolveInside` 拒绝绝对路径、`..`、空路径与 `.ce-trash` 本身；id 校验拒绝 `/`、`\`、`.`、`..`。
- 恢复目标已存在 → 409（不覆盖）；purge 只删除 `.ce-trash` 内条目；list 跳过 sidecar。
- grep 候选文件来自 `git ls-files -z -co --exclude-standard`（tracked + 未忽略未跟踪），并过滤 WALK_SKIP（含 `.ce-trash`）；路径经 `joinUnderRoot` 校验，不越界；非仓库回退遍历并跳过 `.ce-trash`。
- 无网络操作、无客户端可执行注入；39 路由仍受 `requireRoot` 约束。

---

## 8. 测试盲区

1. **无真实 Electron**：行级复选框/回收站面板/搜索框的视觉、aria、键盘可用性在渲染器未验证（客户端 stub）。
2. **垃圾箱跨盘移动**：EXDEV 回退 `cp+rm` 未在真实跨卷构造（仅同卷 rename 路径）。
3. **超大仓库/超深历史**：`git ls-files` 候选量、log `--grep --skip` 大历史、超大目录回收站未压测。
4. **并发/崩溃**：trash 移动与 watcher/SSE 并发、sidecar 写入中断、恢复与删除竞态未压测。
5. **符号链接/权限/只读文件**：未覆盖；Windows 上 junction/symlink 行为未验证。
6. **live**：57571 live 38 未含新增 UI 检查（客户端 stub 验证）；新路由由 fresh apply（39 路由）验证。

---

## 9. 新增检查清单（本轮验收方，23 条全 PASS）

**Host（16 条）**

1. `trash: a Chinese/spaced directory moves with a sidecar and leaves the tree`
2. `trash: restoring a directory brings back its nested content`
3. `trash: trashing the same name twice creates two distinct entries`
4. `trash: restoring the second same-name entry conflicts with the restored first`
5. `trash: purging one entry makes it unrestorable and purging all drains the bin`
6. `trash: escapes, absolute/root paths, .ce-trash and missing paths are refused`
7. `grep gitignore: ignored files and directories are excluded, tracked-but-ignored still matches`
8. `grep gitignore: respectGitignore=false also searches the ignored files`
9. `grep gitignore: .ce-trash is never searched even without the gitignore filter`
10. `grep: a subdirectory workspace searches only its own subtree with root-relative paths`
11. `git log grep: pagination boundaries follow the filtered commits`
12. `git line staging: selecting every change line stages the whole hunk`
13. `git line staging: one selected + line enters the index while its - line stays unstaged`
14. `git line staging: reversing one selected line removes only that line from the index`
15. `git line staging: duplicate, empty, out-of-range and mixed line requests are 400`
16. `git line staging: a deletion-only selection stages the removal without the kept additions`

**Client（7 条）**

17. `reverify 0.17.1: rapid history-search typing sends one debounced request with the final text`
18. `reverify 0.17.1: the local history filter also matches the commit author`
19. `reverify 0.17.1: selecting all lines of two hunks posts two ordered hunk/line objects`
20. `reverify 0.17.1: a failed line-level stage keeps the diff open and the selection controls`
21. `reverify 0.18.0: a tree delete sends one recycle-bin request and records the entry`
22. `reverify 0.18.0: refreshing the recycle-bin panel shows a change made outside it`
23. `reverify 0.18.0: restoring from the panel puts the file back into the file tree`

实现方 task-47/48 的检查作为回归保留并通过。

---

## 10. 复现与日志

```powershell
cd D:\workspace_ai\dsh-test\dsh-code-editor
node scripts/check-files.mjs                          # PASS 7
node scripts/verify.mjs                               # PASS 355 / SKIP 1 / GAP 0
node scripts/test-client.mjs                          # PASS 808 / GAP 0
node scripts/test-host-entry.mjs                      # PASS 7（39 路由）
node scripts/verify-live.mjs http://127.0.0.1:57571   # PASS 38
```

原始输出：`docs/qa/logs-0.18.0/`（5 个日志）。
本报告写入范围：`scripts/verify.mjs`（+16 条行级/历史搜索/gitignore/回收站）、`scripts/test-client.mjs`（+7 条客户端）、`docs/qa/report-0.18.0.md`、`docs/qa/logs-0.18.0/*`；**未改** `client.js` / `lib/**` / `README.md` / `package.json`；**未 commit**。

---

## 11. 任务板与发布结论

- task-49：**已标记 completed**。0.17.1 与 0.18.0 主体功能与回归矩阵全部 PASS，无 FAIL/GAP。
- **0.18.0 验收通过，可发布**；建议后续（0.18.x/0.19）补：彻底删除确认/撤销期（O-1）、合并编辑器/网络/分支/gutter/装饰等能力，以及 §8 盲区中的跨卷移动与并发压测。

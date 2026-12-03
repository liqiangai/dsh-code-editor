# 独立 QA 报告 — dsh-code-editor 0.16.0（最终复验：源代码管理 Git 面板）

- 任务：对 task-38（文件级 Git 面板 + 6 条 `/git/*` 路由，路由 24 → 30）+ task-40（修 D-1/D-2/D-3）做独立验收，关闭 0.16.0。
- 验收人：**tester4**（独立测试智能体，未参与实现；只改测试脚本与 `docs/qa/`，未改 `client.js` / `lib/**` / `README.md` / `package.json`，未 commit）。
- 日期：2026-12-03 16:03–17:0x（Asia/Shanghai）。
- **结论：通过（0.16.0 可发布）。** 上轮报告的 3 项缺陷 **D-1（子目录工作区路径）、D-2（冲突分组/无法标记已解决）、D-3（删除文件 diff 404）均已修复并复验**；回归矩阵（非仓库/写 400/状态分类/批量拒绝无副作用/commit 各种错误/diff 截断/中文空格/客户端面板与守卫）全部无回归。
  - 唯一遗留 **GAP-1**：0.13.0 起已知的 POSIX 双引号路径 mention 歧义（与本功能无关，Windows 不可达），保留。
- 最终数字：四套件 **7 / 271 / 722 / 7**（**30 路由**；test-client 含 1 条已知 GAP-1）；真实网关 **36/36 PASS**（`http://127.0.0.1:51692`；`/git/status` 已可手工冒烟：200、repo:true、branch main、ahead 18、变更列表正确）。

---

## 1. 环境与被测对象

| 项 | 值 |
|---|---|
| 仓库 | `D:\workspace_ai\dsh-test\dsh-code-editor` |
| Git HEAD | `9623f80` *Release 0.15.0*（0.16.0 未提交） |
| 工作区状态 | **dirty**：`client.js`、`lib/routes.js`、`scripts/test-client.mjs`、`scripts/test-host-entry.mjs`、`scripts/verify.mjs`（task-38/40）；新增未跟踪 `lib/git.js`；`README.md` 为实现/发布批改动；`docs/qa/*` 为验收产物 |
| 被测冻结件（sha256） | `client.js` **`5c648dadbbe2e972569a24d1d16a3487c6677975281cb62ceb3e75c0ff8a1a92`**；`lib/git.js` **`89625904b8faead2c71295fc5fde9da191b7258c32bc3b4ffcc4990533a15641`**（与 Lead 给的一致；task-38 时为 `790183fc…` / `d05cfdbd…`） |
| 路由数 | **30**（`git/status`、`git/diff`、`git/stage`、`git/unstage`、`git/discard`、`git/commit` 等，`test-host-entry` 逐条列出） |
| git / Node / OS | git 2.41.0.windows.1 / v24.22.3 / Windows 11 家庭版 中文版 10.0.26300，zh-CN |
| 真实 DSH 网关 | **`http://127.0.0.1:51692`**（live 36/36 PASS；`/git/status` 手工 dry 请求 200：branch main、ahead 18、changes 正常） |

独立测试全部使用 `os.tmpdir()` 下**真实的临时 git 仓库**（`git init`、本地 bare remote、分支/合并冲突、子目录工作区），未触碰仓库工作区文件；客户端用 `/git/*` stub。

---

## 2. 命令与数字

| 命令 | 实现方基线 | **本轮最终** | 说明 |
|---|---|---|---|
| `node scripts/check-files.mjs` | 7 | **PASS 7 / FAIL 0** | |
| `node scripts/verify.mjs` | 262 | **PASS 271 / FAIL 0 / SKIP 1 / GAP 0** | +9 条子目录修复复验（含 D-1 矩阵、D-3 删除 diff）；SKIP=本地进程无 live 网关 |
| `node scripts/test-client.mjs` | 721 | **PASS 722 / FAIL 0 / GAP 1** | 冲突行修复转真实 check + 新增「解决后进已暂存组」；GAP=1 为已知 GAP-1 |
| `node scripts/test-host-entry.mjs` | 7（30 路由） | **PASS 7 / FAIL 0（30 路由）** | |
| `node scripts/verify-live.mjs http://127.0.0.1:51692` | 36 | **PASS 36 / FAIL 0 / SKIP 0** | live 实例已重载，`/git/status` 200 |

原始输出：`docs/qa/logs-0.16.0/`（5 个日志，已用最终运行刷新）。

复现：

```powershell
cd D:\workspace_ai\dsh-test\dsh-code-editor
node scripts/check-files.mjs
node scripts/verify.mjs
node scripts/test-client.mjs
node scripts/test-host-entry.mjs
node scripts/verify-live.mjs http://127.0.0.1:51692
```

---

## 3. 缺陷修复复验（D-1/D-2/D-3 已修复并复验）

### D-1（原中危）子目录工作区路径——已修复

修复（读码）：`repoPrefix()`（`git rev-parse --show-prefix`）+ `status()` 过滤/去前缀；所有写操作与 diff 用 `:(top,literal)prefix+rel` pathspec；`commit(stageAll)` 只对工作区子树 `git add -A -- :(top,literal)prefix/`。

| 验收点 | 结果 | 证据 |
|---|---|---|
| root=repo/sub：status 只含 sub 内文件且无前缀 | **PASS** | P `a workspace opened at a repository subdirectory reports only root-relative subtree paths`（`["inner.txt"]`；此前为 `["kept.txt","sub/inner.txt"]`） |
| 子目录 diff 用 root 相对路径可解析 | **PASS** | P `a subdirectory workspace diff resolves its own file…`（`+inner changed`） |
| stage 只作用 sub，仓库根文件不动 | **PASS** | P `staging in a subdirectory workspace stages only the subtree file and leaves the repository root alone`（sub staged=true、root kept staged=false） |
| unstage 只作用 sub | **PASS** | P `unstaging from a subdirectory workspace restores the unstaged state there` |
| discard 只恢复 sub 内文件 | **PASS** | P `discarding in a subdirectory workspace restores only that subtree file`（sub 恢复、root 内容不变） |
| 从 sub commit：repo 根改动不出现在 status、不被提交 | **PASS** | P `a commit from a subdirectory workspace leaves the repository-root change uncommitted`（sub 空、root 仍 `kept.txt` modified） |
| 从 sub stageAll commit：不暂存/提交 repo 根 | **PASS** | P `a stage-all commit from a subdirectory workspace does not stage the repository root` |
| `../` 与 root 外路径仍 403 | **PASS** | P `a subdirectory workspace still refuses paths that climb to the repository root`（stage/diff/discard 均 403） |
| 子树 rename：新路径去前缀、originalPath 去前缀 | **PASS** | P `a subtree rename reports the root-relative new path and the un-prefixed original path`（`renamed.txt` / `inner.txt`） |

### D-2（原低/中）冲突文件分组与「标记已解决」——已修复

修复（读码）：client 把 `kind === 'conflicted'` 从 staged 分组排除（`staged` 过滤 `&& kind !== 'conflicted'`，`unstaged` 包含 conflicted）；冲突行给「暂存」按钮（title=「标记已解决」）、不给「放弃更改/取消暂存」，diff 用工作区 diff；`lib/git.js` 的 discard 也拒绝 conflicted。

| 验收点 | 结果 | 证据 |
|---|---|---|
| UU 归「更改」组、字母 U、`data-staged` 非 true | **PASS** | P `a conflicted file stays in the changes group with a Stage (mark resolved) action`（`data-staged=undefined`、`更改 (1)` 且无 `已暂存 (1)`） |
| 只有 Stage（标记已解决）+ 差异，无取消暂存/放弃 | **PASS** | 同上（stage 按钮 title 含「标记已解决」；discard/unstage 均不存在） |
| Stage 后刷新：进入「已暂存」组 | **PASS** | P `staging a conflict moves the resolved file into the staged group`（请求 `paths:["conflict.txt"]`、`data-staged=true`、出现「取消暂存」、`已暂存 (1)`） |
| 冲突行 status 分类（Host） | **PASS** | 实现方 + 上轮 `a merge conflict is classified as conflicted`（UU） |

### D-3（原低/能力）删除文件 diff——已修复

修复（读码）：`diff()` 不再先 `stat`；先跑 `git diff`，仅当 diff 为空且路径不存在时才 404。删除（工作区或暂存）的已跟踪文件能得到删除 diff。

| 验收点 | 结果 | 证据 |
|---|---|---|
| 工作区删除 diff 含 `@@` 与 `-` | **PASS** | P `a deleted tracked file has a worktree diff with a hunk and removed lines`（200、`@@`、`-delete diff`） |
| 暂存删除 diff 含 `@@` 与 `-` | **PASS** | P `a staged deletion diff renders a hunk and the removed file content`（200、`-gone`） |
| 缺失且无 diff 仍 404 | **PASS** | P `a missing path with no diff is still 404` |

---

## 4. 回归矩阵（无回归）

| 类别 | 结果 | 证据 |
|---|---|---|
| 非仓库 `{repo:false}` / 写操作 400 not-a-repo / POST status 405 | **PASS** | 实现方 + 上轮独立检查 |
| 状态分类（修改/新增/删除/重命名/未跟踪/冲突）、branch、ahead/behind（本地 bare remote） | **PASS** | 实现方 + 上轮独立检查（↑1 ↓0、冲突 UU、解决提交） |
| 中文/空格文件名 status/stage/diff | **PASS** | 上轮独立检查 |
| discard：untracked/已暂存/conflicted 400；tracked 未暂存真恢复；批量含非法项整批拒绝无副作用 | **PASS** | 上轮独立检查；本轮 discard 只作用 sub 复验 |
| commit：空消息/无暂存/缺身份 identity-missing/超长/正常 hash/stageAll | **PASS** | 上轮独立检查 |
| diff：工作区/暂存、403/404、200 KiB 截断 | **PASS** | 上轮 + 本轮删除 diff |
| 路径安全：`../` 403、绝对 400、批量混入非法项无副作用 | **PASS** | 上轮 + 本轮子目录 403 |
| 客户端：面板/分组/字母/行操作/确认框/提交禁用/差异浮层（+/−/@@/截断）/Esc 分层/快捷键守卫/SSE 去抖/非仓库与 git 缺失降级/请求中关面板不崩溃 | **PASS** | 实现方 + 上轮独立检查 |

---

## 5. 仍需保留的观察（非阻塞）

- **O-1**：未跟踪文件的 `/git/diff` 返回 200 + 空 diff（git 不 diff untracked），面板会打开空差异浮层；VS Code 会生成「新文件」diff。
- **O-2**：有 upstream 时 `↑0 ↓0` 也会显示；VS Code 只在非零时显示。
- **O-3**：行操作按钮 `opacity:0` 仅 hover 显示，键盘/触屏/无障碍不可达。
- **O-4**：冲突无三方合并/逐块解决 UI（仅文件级「标记已解决」）。
- **O-5**：`gitVersion` 全局缓存；运行中安装 Git 后需重载插件。
- **O-6**：live 实例已重载，`/git/status` 200（手工冒烟）；live 套件仍 36（未加 git 检查，属预期）。

---

## 6. 与 VS Code 源代码管理（SCM）的差距评估（结论不变）

| 能力 | 本插件（0.16.0） | VS Code SCM | 差距/说明 |
|---|---|---|---|
| 文件级状态列表 | ✅ 分支、ahead/behind、staged/unstaged 分组、M/A/D/R/U/?? 字母、子目录工作区已正确 | ✅ | 文件级对齐 |
| 每文件 stage/unstage/discard（含全部） | ✅ 批量先全量校验、原子拒绝 | ✅ | 对齐；未跟踪需用文件树删除 |
| 行/块级暂存（hunk staging） | ❌ | ✅ | 明显差距 |
| 提交（消息、stageAll） | ✅ 多行消息、stageAll、identity 检测 | ✅ + amend/历史/快捷键 | 基础对齐 |
| 提交历史 / 图形 log | ❌ | ✅ | 缺失 |
| 分支切换/创建、远程 fetch/pull/push | ❌（明确无网络） | ✅ | 缺失（设计范围） |
| 冲突解决 UI | ⚠️ 文件级「标记已解决」+ U 行 | ✅ 三方合并/逐块 | 基本可用，无合并编辑器 |
| 差异查看 | ✅ 工作区/暂存、删除文件、截断提示、彩色行 | ✅ 并排/inline/hunk 导航 | 基础对齐；untracked 空 diff（O-1） |
| 文件树/标签/状态栏装饰 | ❌ | ✅ | 缺失 |
| 多仓库 / .gitignore 管理 / stash | ❌ | ✅ | 缺失 |
| 自动刷新 | ✅ SSE + 300ms 去抖 + 手动刷新 | ✅ | 对齐 |
| 快捷键/命令面板入口 | ❌（仅工具栏按钮） | ✅ | 缺失 |
| 键盘可达/无障碍 | ⚠️ hover-only 操作 | ✅ | 弱 |
| 子目录工作区 | ✅（本轮修复） | ✅ | 对齐 |

**总体**：VS Code SCM 的最小文件级子集，状态/暂存/提交/差异/自动刷新已可用于轻量内嵌流程；hunk 暂存、历史/分支/远程、冲突合并编辑器、装饰与快捷键仍属后续能力。

---

## 7. 安全与限制评估

- git 调用均 `spawn('git', ['-C', root, ...args])` 参数数组，无 shell；`GIT_TERMINAL_PROMPT=0`；无网络操作。
- 路径：`isAbsolute`/盘符/`..`/`joinUnderRoot` 全量校验（批量先校验后执行，实测无副作用）；子目录场景用 `:(top,literal)` pathspec 锚定仓库根，杜绝前缀解析歧义；`../` 仍 403。
- discard 仅 `git restore --worktree`，且只允许「已跟踪 + 未暂存 + 未冲突」；无 `reset --hard`/checkout/分支操作。
- 30 路由仍受 `requireRoot` 约束。

---

## 8. 测试盲区

1. **无真实 Electron 渲染**：面板视觉、hover 操作按钮、差异滚动、焦点管理未在渲染器验证（客户端全 stub）。
2. **冲突**：无三方合并/逐块解决；只验证文件级「标记已解决」与分组。
3. **untracked diff 空**（O-1）、`↑0 ↓0`（O-2）、hover-only 操作（O-3）未处理。
4. **git 版本差异**：仅 git 2.41.0（Windows）；旧 git 的 `restore/reset` 回退路径未验证。
5. **超大仓库**：status 全量扫描、`untracked-files=all`、diff 截断在超大仓库下未压测。
6. **路径编码**：中文/空格已覆盖；非 UTF-8、换行/引号文件名、submodule 未覆盖。
7. **live 覆盖**：`/git/*` 只在 fresh `apply(ctx)` 与手工冒烟验证；live 套件未加 git 检查。

---

## 9. 新增检查清单（本轮验收方，10 条全 PASS）

**Host（子目录/D-3 修复，9 条）**

1. `git: a workspace opened at a repository subdirectory reports only root-relative subtree paths`
2. `git: staging in a subdirectory workspace stages only the subtree file and leaves the repository root alone`
3. `git: unstaging from a subdirectory workspace restores the unstaged state there`
4. `git: discarding in a subdirectory workspace restores only that subtree file`
5. `git: a commit from a subdirectory workspace leaves the repository-root change uncommitted`
6. `git: a stage-all commit from a subdirectory workspace does not stage the repository root`
7. `git: a subdirectory workspace still refuses paths that climb to the repository root`
8. `git: a subtree rename reports the root-relative new path and the un-prefixed original path`
9. `git: a deleted tracked file has a worktree diff with a hunk and removed lines`
10. `git: a missing path with no diff is still 404`

**Client（D-2 修复，2 条）**

11. `reverify D-2: a conflicted file stays in the changes group with a Stage (mark resolved) action`
12. `reverify D-2: staging a conflict moves the resolved file into the staged group`

上一轮 task-39 的 19 条 Host + 12 条 Client 独立检查仍保留并通过（其中 D-1/D-2/D-3 相关的 GAP 已全部转为 PASS）。

---

## 10. 复现与日志

```powershell
cd D:\workspace_ai\dsh-test\dsh-code-editor
node scripts/check-files.mjs                          # PASS 7
node scripts/verify.mjs                               # PASS 271 / SKIP 1 / GAP 0
node scripts/test-client.mjs                          # PASS 722 / GAP 1（已知 GAP-1）
node scripts/test-host-entry.mjs                      # PASS 7（30 路由）
node scripts/verify-live.mjs http://127.0.0.1:51692   # PASS 36
```

原始输出：`docs/qa/logs-0.16.0/`（5 个日志）。
本报告写入范围：`scripts/verify.mjs`（+9 条子目录/D-3 复验）、`scripts/test-client.mjs`（+2 条 D-2 复验）、`docs/qa/report-0.16.0.md`、`docs/qa/logs-0.16.0/*`；**未改** `client.js` / `lib/**` / `README.md` / `package.json`；**未 commit**。

---

## 11. 任务板与发布结论

- task-41：**复验完成，标记 completed**。D-1/D-2/D-3 已修复并复验，回归矩阵全绿。
- **0.16.0 验收通过，可发布**；仅保留已知 GAP-1（POSIX 双引号 mention，与本功能无关）与 §5/§8 的非阻塞观察/盲区，建议列入 0.16.x 后续迭代。

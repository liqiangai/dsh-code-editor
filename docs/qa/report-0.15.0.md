# 独立 QA 报告 — dsh-code-editor 0.15.0（最终复验：跟随置顶标签 + 点标签定位树）

- 任务：对 task-34（跟随开启时树点击标签置顶；点标签定位文件树）+ task-36（修 D-1）做独立验收，关闭 0.15.0。
- 验收人：**tester4**（独立测试智能体，未参与实现；只改测试脚本与 `docs/qa/`，未改 `client.js` / `lib/**` / `README.md` / `package.json`，未 commit）。
- 日期：2026-12-02 15:32–16:0x（Asia/Shanghai）。
- **结论：通过（0.15.0 可发布）。** 上轮报告的 **D-1（关闭最后一个标签后树选中高亮残留）已修复并复验**：关闭最后一个标签后 tabs=0、无 `is-active`/`aria-selected`、无选中行，且展开状态保留；重新打开仍定位；关闭非最后标签高亮跟随；根切换清空。跟随置顶、逐级展开、滚动 token、快速打开定位、SSE/刷新兼容全部无回归。
  - 唯一遗留 **GAP-2**（0.13.0 起、POSIX 双引号 mention，Windows 不可达）与本功能无关，保留。
- 最终数字：四套件 **7 / 216 / 672 / 7**（**24 路由**；test-client 含 1 条已知 GAP-2）；真实网关 **36/36 PASS**（`http://127.0.0.1:61601`）。

---

## 1. 环境与被测对象

| 项 | 值 |
|---|---|
| 仓库 | `D:\workspace_ai\dsh-test\dsh-code-editor` |
| Git HEAD | `7e67ae1` *Release 0.14.0*（0.15.0 未提交） |
| 工作区状态 | **dirty**：`client.js`、`scripts/test-client.mjs`（task-34/36）；`README.md`/`package.json` 为实现/发布批改动；`docs/qa/*` 为验收产物 |
| 被测冻结件（sha256） | `client.js` **`bf8898e24da381ba5993244907ead913f768b08249d124db18c37180e6b72dbc`**（task-36 完成态；task-34 时为 `90414406…`） |
| 路由数 | **24**（本批未改 Host） |
| Node / OS | v24.22.3 / Windows 11 家庭版 中文版 10.0.26300，zh-CN |
| 真实 DSH 网关 | **`http://127.0.0.1:61601`**（live 36/36 PASS） |

---

## 2. 命令与数字

| 命令 | 实现方基线 | **本轮最终** | 说明 |
|---|---|---|---|
| `node scripts/check-files.mjs` | 7 | **PASS 7 / FAIL 0** | |
| `node scripts/verify.mjs` | 216 | **PASS 216 / FAIL 0 / SKIP 1** | 未改 verify；SKIP=本地进程无 live 网关（预期） |
| `node scripts/test-client.mjs` | 663 | **PASS 672 / FAIL 0 / GAP 1** | +9 条独立复验（D-1 修复 + 回归）；GAP=1 为已知 GAP-2 |
| `node scripts/test-host-entry.mjs` | 7（24 路由） | **PASS 7 / FAIL 0（24 路由）** | |
| `node scripts/verify-live.mjs http://127.0.0.1:61601` | 36 | **PASS 36 / FAIL 0 / SKIP 0** | |

原始输出：`docs/qa/logs-0.15.0/`（5 个日志，已刷新）。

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

## 3. D-1 修复复验（已修复并复验）

修复（读码）：`TreePane` 的 reveal 效果在 `activePath === ''` 时执行 `setSelectedPath('')` 后返回（不再提前 return），关闭最后一个标签后清空选中，同时保留展开状态；非空路径逻辑不变。

| 验收点 | 结果 | 证据 |
|---|---|---|
| 关闭最后一个标签 → tabs=0、无 `is-active`/`aria-selected`/选中行 | **PASS** | 实现方 `reveal tree: closing the last tab clears the tree selection and highlight`（tabs=0 activeRows=[]）；P `reverify D-1: closing the last tab clears tabs and the tree selection while keeping expansion`（before=1、tabs=0、activeRows=[]、expanded=true） |
| 清空后重新打开该文件仍能定位 | **PASS** | P `reverify D-1: reopening the file after the clear reveals its row again`（`["module.py"]`） |
| 关闭非最后标签 → 高亮跟随新活动标签 | **PASS** | P `reverify D-1: closing a non-last tab moves the highlight to the new active tab`（expected/active/rows 均为 `script.py`） |
| 根切换清空仍 PASS | **PASS** | P `reverify D-1: a root switch still clears tabs, selection and highlight` |
| 根切换后打开并点标签仍定位 | **PASS** | P `reverify D-1: a tab opened after the root switch still locates its row` |

---

## 4. 需求一：跟随开启时树点击置顶标签（全 PASS，含回归）

| 验收点 | 结果 | 证据 |
|---|---|---|
| 树点新文件 A → tabs[0] 且激活 | **PASS** | 实现方 + P `a tree click still pins the new tab first and activates it` |
| 再点新文件 B → B 在 0、A 保留后移 | **PASS** | 实现方 + P `the next tree click still goes first`（`["script.py","module.py"]`） |
| 点已打开文件 → 移到 0、不重复 | **PASS** | 实现方 `clicking an already open tree file moves its tab to index 0 without duplicating it`（上轮亦已实测） |
| dirty/查看方式随迁移不丢 | **PASS** | 上轮 P `switching back keeps the dirty buffer and the text view mode`（本轮无回归） |
| 跟随关：新文件追加、已打开文件激活不移动 | **PASS** | 实现方 append 检查 + 上轮 P `with follow off an open tree file activates without moving` |
| 开关即时生效 | **PASS** | 上轮与实现方检查 |

## 5. 需求二：点标签定位文件树（全 PASS，含回归）

| 验收点 | 结果 | 证据 |
|---|---|---|
| 祖先目录逐级展开（1 层 / 3 层深） | **PASS** | 实现方 1 层；P `quick open still appends and reveals the three-level row`（三层 `aria-expanded`） |
| 行 `is-active`/`aria-selected`/`data-path`；目录行不被选中 | **PASS** | 实现方 + 上轮同名目录检查（本轮无回归） |
| `scrollIntoView({block:'nearest'})` | **PASS** | 实现方 `clicking a tab scrolls its row into view with block=nearest` |
| 重复点同一标签重新滚动（revealToken） | **PASS** | P `repeated tab clicks still re-scroll through the reveal token`（`1 -> 2`） |
| 切标签定位跟随、旧行取消高亮 | **PASS** | 上轮 P `switching to another tab moves the selection with it` / `the previous row loses its highlight…` |
| 关闭活动标签 → 定位相邻标签 | **PASS** | 上轮 P `closing the active tab reveals the neighbour that becomes active`；本轮 D-1 非最后标签复验 |
| **关闭最后一个标签 → 清空** | **PASS（已修复）** | 见 §3 |
| 根切换清空/新根下点标签定位 | **PASS** | §3 |
| 刷新/SSE 保留展开与选中 | **PASS** | 实现方 `a refresh/SSE reload keeps the expansion and selected row` |
| 快速打开：追加（不置顶）但仍定位树 | **PASS** | P `quick open still appends and reveals the three-level row`（末位 + 三层展开 + 行选中） |
| 同名文件不同目录定位正确行 | **PASS** | 上轮 `sameA/sameB` 检查（本轮无回归） |

---

## 6. 新增检查清单（本轮验收方独立，9 条，全 PASS）

1. `reverify D-1: closing the last tab clears tabs and the tree selection while keeping expansion`
2. `reverify D-1: reopening the file after the clear reveals its row again`
3. `reverify D-1: closing a non-last tab moves the highlight to the new active tab`
4. `reverify D-1: a root switch still clears tabs, selection and highlight`
5. `reverify D-1: a tab opened after the root switch still locates its row`
6. `reverify regression: a tree click still pins the new tab first and activates it`
7. `reverify regression: the next tree click still goes first`
8. `reverify regression: quick open still appends and reveals the three-level row`
9. `reverify regression: repeated tab clicks still re-scroll through the reveal token`

上一轮 task-35 新增的 14 条（含已转为真实 check 的 D-1 原 GAP）继续作为回归保留并通过。

---

## 7. 已知遗留 GAP-2（与本功能无关）

0.13.0 起 POSIX 路径含 `"` 时 mention 引号歧义（Windows 不可达），保留在 test-client 的已知 GAP 中，不建议在 0.15.0 处理。

---

## 8. 实现审查要点（读码）

- `openPath(path, {fromTree})`：`pinFirst = fromTree && follow`；已开标签 pin 时移到 0；新标签 pin 时 `[tab, ...current]` + activeIndex 0；快速打开/搜索/SSE 不带 `fromTree` → 追加。
- `activateTab` 每次点标签 `setRevealToken(+1)`，同标签重复点也重滚。
- `TreePane`：`selectedPath` + `revealToken` 驱动祖先展开与 `scrollIntoView`；`activePath === ''` 时 `setSelectedPath('')`（D-1 修复）；行 `is-active`/`aria-selected` 以 `selectedPath` 为准、新增 `data-path` 与 `rowRefs`。
- 无 Host 改动（24 路由不变）。

---

## 9. 安全与限制评估

- 纯客户端 UI 行为，无新路由/权限/文件写入；树定位只展开目录（复用只读 `/tree`），不读文件内容。
- 无数据外泄面；不改变既有编辑/reveal/终端安全边界。

---

## 10. 测试盲区

1. **无真实 Electron 视觉/滚动**：`scrollIntoView` 用 stub 断言参数，真实滚动位置/容器可见性未验证；`is-active` 样式未在渲染器看。
2. **无头桩 ref**：行 DOM ref 由测试注入，真实 React ref 生命周期（折叠→展开、虚拟滚动）未覆盖。
3. **搜索面板**：快速打开已实测；搜索面板打开命中未单独跑（同一 `openPath` 路径，风险低），保留为观察。
4. **根切换 mock**：测试用同一 TREE 切根，真实不同根内容/权限未覆盖。
5. **SSE/刷新**：模拟 watcher 消息，真实文件系统事件时序未覆盖。
6. **规模**：少量标签；大量标签的滚动/顺序未压测。
7. **平台**：仅 Windows 11 zh-CN。

---

## 11. 复现与日志

```powershell
cd D:\workspace_ai\dsh-test\dsh-code-editor
node scripts/check-files.mjs                          # PASS 7
node scripts/verify.mjs                               # PASS 216 / SKIP 1
node scripts/test-client.mjs                          # PASS 672 / GAP 1（已知 GAP-2）
node scripts/test-host-entry.mjs                      # PASS 7（24 路由）
node scripts/verify-live.mjs http://127.0.0.1:61601   # PASS 36
```

原始输出：`docs/qa/logs-0.15.0/`（5 个日志）。
本报告写入范围：`scripts/test-client.mjs`（task-35 的 14 条 + task-37 的 9 条）、`docs/qa/report-0.15.0.md`、`docs/qa/logs-0.15.0/*`；**未改** `client.js` / `lib/**` / `README.md` / `package.json`；**未 commit**。

---

## 12. 任务板

- task-37：**复验完成，标记 completed**。D-1 已修复并复验，0.15.0 可发布。
- 遗留：GAP-2（POSIX 双引号，低）与 §10 盲区，建议后续小修。

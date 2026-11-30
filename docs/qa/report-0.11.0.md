# 独立 QA 报告 — dsh-code-editor 0.11.0（task-19/21：搜索面板文件名搜索）— 复验修订版

- 任务：对 task-18（工作区搜索面板支持文件名搜索）做独立验收；task-20 修复 D-1/O-2/O-3/O-5 后复验并关闭 0.11.0。
- 验收人：**tester4**（独立测试智能体，未参与实现；只改测试脚本与 `docs/qa/`，未改 `client.js` / `lib/**` / `README.md` / `package.json`，未 commit）。
- 日期：原始验收 2026-11-30 15:42–16:0x；**task-20 复验 15:56–16:2x**（Asia/Shanghai）。
- **结论：通过（0.11.0 验收关闭）。** task-20 后：
  - **D-1（stale 命中）→ 已修复并复验**：busy 窗口（loading 或 `resultsQuery !== needle`）内 Enter/点击旧行均为惰性，面板保持打开、无新 tab；busy 显示「正在搜索…」；busy 中 Esc 可关闭且重开干净。
  - **O-2（截断文案）→ 已修复并复验**：隐藏计数与截断提示是两行独立元素，截断提示「文件结果可能不完整（已达上限）」不含数字；60 条命中 + truncated 实测 50 行 + 「还有 10 个」。
  - **O-3（单源失败提示）→ 已修复并复验**：`/grep` 失败但文件命中在 → 保留文件列表并显示「内容搜索失败：…」；`/search` 失败但内容命中在 → 保留内容列表并显示「文件名搜索失败：…」；双源失败只显示原错误态、不叠加警告。
  - **O-5（Aa/W 说明）→ 已修复并复验**：面板常显「Aa/W 仅作用于内容搜索；文件名匹配不区分大小写」。
  - 最终数字：四套件 **7 / 198 / 456 / 7**（23 路由）；真实网关 **33/33 PASS**；无 FAIL / 无 GAP。
  - 仅余非阻塞观察（Host 既有上限语义、无障碍分组、极端 truncated-with-0 等，见 §5）。

---

## 1. 环境与被测对象

| 项 | 值 |
|---|---|
| 仓库 | `D:\workspace_ai\dsh-test\dsh-code-editor` |
| Git HEAD | `0be5679` *Release 0.10.0*（0.11.0 尚未提交） |
| 工作区状态 | **dirty**：`client.js`、`scripts/test-client.mjs`（task-18 + task-20 实现）；`README.md` 为实现批改动；`scripts/verify-live.mjs`、`docs/qa/*` 为验收产物 |
| 被测冻结件（sha256） | `client.js` **`2b866f7568b55b03fde4a1ad7466e019fdbae252e17b78415473f7c8f60dbbaf`**（task-20 完成态，与 Lead 给的一致；上一轮 task-18 为 `a34b861a…`） |
| Host 侧 | 本批**未改** host；`/search` 是既有路由（`lib/routes.js:187`、`lib/files.js:357 searchFiles`），通过真实网关与 `verify`/观察脚本验证 |
| Node / OS | v24.22.3 / Windows 11 家庭版 中文版 10.0.26300，zh-CN |
| 真实 DSH 网关 | `http://127.0.0.1:54288`（`/search`、`/grep` 可用；本轮 live 33/33 PASS） |

---

## 2. 命令与数字

| 命令 | task-18 基线（上一轮报告） | task-20 实现方 | **本轮复验（最终）** |
|---|---|---|---|
| `node scripts/check-files.mjs` | 7 | 7 | **PASS 7 / FAIL 0** |
| `node scripts/verify.mjs` | 198 | 198 | **PASS 198 / FAIL 0 / SKIP 1**（SKIP=本地进程无 live 网关，预期；未改 verify） |
| `node scripts/test-client.mjs` | 421 → 438（验收方 +17/+1 GAP） | 443 | **PASS 456 / FAIL 0 / GAP 0**（本轮再 +13 条独立复验/回归） |
| `node scripts/test-host-entry.mjs` | 7（23 路由） | 7（23 路由） | **PASS 7 / FAIL 0（23 路由）** |
| `node scripts/verify-live.mjs http://127.0.0.1:54288` | 32 | 33 | **PASS 33 / FAIL 0 / SKIP 0** |
| `docs/qa/logs-0.11.0/host-search-observation.log` | — | — | 10 条 Host 观察（大小写、skip、100 上限、长度校验、错误码） |

原始输出：`docs/qa/logs-0.11.0/`（`check-files.log`、`verify.log`、`test-client.log`、`test-host-entry.log`、`verify-live.log`、`host-search-observation.log`；`*.log` 被 `.gitignore` 忽略）。

复现：

```powershell
cd D:\workspace_ai\dsh-test\dsh-code-editor
node scripts/check-files.mjs
node scripts/verify.mjs
node scripts/test-client.mjs
node scripts/test-host-entry.mjs
node scripts/verify-live.mjs http://127.0.0.1:54288
```

---

## 3. 功能矩阵（最终，全部实际执行）

证据记号：`C:` = `scripts/test-client.mjs`（实现方 + 验收方）；`V:` = `scripts/verify.mjs`；`L:` = `scripts/verify-live.mjs`。

### 3.1 搜索行为

| 验收点 | 最终结果 | 证据 |
|---|---|---|
| 输入后**并行**请求 `/grep` 与 `/search`，同一 q | **PASS** | C `search files: typing requests grep and search in parallel with the same q`；P `spaces, quotes, * and & reach both sources trimmed and verbatim` |
| 去抖 300ms 只发一轮；连续快速输入只保留最后一轮；空查询零请求 | **PASS** | P `rapid typing collapses into one round for the last query only`、`clearing the query before the debounce fires sends no request`；C `a blank query sends neither /grep nor /search` |
| 「文件名匹配 (N)」分组、行显示相对路径 | **PASS** | C `file-name matches render in their own group`；P `the group header counts every server match while only 50 render` |
| 点击文件名命中打开文件、**不**跳行列 | **PASS** | C `clicking a file-name hit opens the file and closes the panel`、`opening from a file-name hit puts the cursor at 1:1`；P `clicking a name hit opens the file at line 1 column 1 (no row jump)` |
| 只有文件名命中/只有内容命中/两者都中/两者都空 | **PASS** | C `a files-only result shows no content group`、`content hits never show a file-name group`、`Enter opens the first file-name hit before content hits`、`no match from either source shows the empty state`；P `a file matching by name and content appears in both groups`、`an uppercase query still matches lower-case file names` |
| Enter 优先第一个文件名命中，否则内容第一条；无命中 no-op | **PASS** | C `Enter opens the first file-name hit before content hits`、`Enter falls back to the first content hit (line/column jump)`；P `Enter with no matches is a no-op that keeps the panel open` |
| >50 时渲染 50 行 +「还有 N 个」 | **PASS** | C `the file-name list renders at most 50 rows`、`51 matches … hidden match`；P `exactly 50 … no hidden-count line`、`the group header counts every server match while only 50 render` |
| 截断提示独立且不含数字（**O-2 修复**） | **PASS** | C `separates the hidden count from the truncation hint`；**P（task-21）** `reverify O-2: 60 truncated matches show 50 rows, 10 hidden, and a count-free truncation line`（`dsh-ce-search-truncated` 独立元素、无 60/10） |
| `/search` 失败 ↔ `/grep` 成功；双源失败（**O-3 修复**） | **PASS** | C `a failing /search still shows content hits`、`a failing /grep still shows file-name matches`、`only when both sources fail is an error shown`；P `reverify O-3: a failed /grep with file results warns about content search and lists files`、`… /search … warns about file search and lists hits`、`both sources failing shows the original error only, never two warnings` |
| 清空查询清空分组/计数 | **PASS** | P `clearing the query before the debounce fires sends no request`；P（task-21）`a later no-match query clears both groups` |
| 关闭再打开状态干净 | **PASS（harness 模拟卸载）** | P `closing and reopening starts clean (no stale rows, query or requests)`；P（task-21）`reopening after a busy Escape starts clean` |
| 深路径/长文件名完整显示 | **PASS** | P `a deep path with a long file name renders in full`（202 字符） |
| **D-1 修复：busy 窗口 Enter/点击旧行不打开旧文件** | **PASS** | C `stale rows are inert while the next query loads`、`Enter while a new query is still loading must not open a stale file hit`、`Enter with no matches after a stale query stays a no-op`；**P（task-21）** `the busy window renders 正在搜索 and no actionable rows`、`a retained content row clicked during the busy window is inert`、`Escape closes the panel while a query is busy`、`reopening after a busy Escape starts clean` |
| **O-5 修复：Aa/W 说明** | **PASS** | C `the panel explains that Aa/W only affect content search`；**P（task-21）** `the Aa/W scope hint is present in the empty state`；P（task-21）`toggling Aa during results re-enters the busy state`、`the Aa toggle re-queries content with caseSensitive and keeps the file list` |
| 回归：连续 query 变化替换两组结果 | **PASS** | P（task-21）`a file-only query replaces the previous content rows` |

### 3.2 Host `/search` 与真实网关

| 验收点 | 结果 | 证据 |
|---|---|---|
| Host：大小写不敏感、跳过 node_modules、405/400、空 query | **PASS** | 既有 V 2 条 + `host-search-observation.log`：`TEST-CLIENT`/`test-client` 同 6 结果；`q=node_modules` → 0；POST → 405 `allow: GET`；相对 root → 400 invalid-root |
| 真实网关文件名搜索 | **PASS** | L `live: search finds a file by name`（`_ce_live/name-search-live.txt`，truncated=false） |
| 既有 32 条 live 检查 | **PASS** | 文件/树/watch/envs/tests/ruff/符号/定义/文件操作/run-all/终端全 PASS |

---

## 4. 复验记录（task-20 修复项）

| 修复项 | 实现要点（读码 + 实测） | 独立复验（本验收方新增 13 条） |
|---|---|---|
| **D-1 stale 命中** | 新增 `resultsQuery`；`busy = loading \|\| resultsQuery !== needle`；行点击与 Enter 均通过 `busyRef` 守卫（ref 保持最新、避免闭包过期）；busy 时 body 显示「正在搜索…」且不渲染行 | `reverify D-1: the busy window renders 正在搜索 and no actionable rows`；`a retained content row clicked during the busy window is inert`；`Escape closes the panel while a query is busy`；`reopening after a busy Escape starts clean` |
| **O-2 截断文案** | `search.filesTruncated` 改为无计数的「文件结果可能不完整（已达上限）」，单独一行 `dsh-ce-search-truncated`；隐藏计数仍为独立 `filesMore` | `reverify O-2: 60 truncated matches show 50 rows, 10 hidden, and a count-free truncation line` |
| **O-3 单源失败提示** | 新增 `search.contentError` / `search.fileError` 两条独立 warning；仅当 `state.error === null`（非双源失败）时渲染；双源失败保留原错误态 | `reverify O-3: a failed /grep with file results warns about content search and lists files`；`… /search …`；`both sources failing shows the original error only, never two warnings` |
| **O-5 Aa/W 说明** | 新增 `search.scopeHint` 常显在输入框下方 | `reverify O-5: the Aa/W scope hint is present in the empty state`；`toggling Aa …`（附带确认 Aa 只重查内容且保留文件名列表） |
| 回归（并行请求/点击/Enter 优先级/50 行/空查询/清空重开） | 未回归 | `reverify regression: a file-only query replaces the previous content rows`、`a later no-match query clears both groups`、`the Aa toggle re-queries content with caseSensitive and keeps the file list`；其余由原有 C/P 检查覆盖 |

**新增测试（task-21，13 条，全部 PASS）**

1. `reverify D-1: the busy window renders 正在搜索 and no actionable rows`
2. `reverify D-1: a retained content row clicked during the busy window is inert`
3. `reverify D-1: Escape closes the panel while a query is busy`
4. `reverify D-1: reopening after a busy Escape starts clean`
5. `reverify O-3: a failed /grep with file results warns about content search and lists files`
6. `reverify O-3: a failed /search with content results warns about file search and lists hits`
7. `reverify O-3: both sources failing shows the original error only, never two warnings`
8. `reverify O-2: 60 truncated matches show 50 rows, 10 hidden, and a count-free truncation line`
9. `reverify O-5: the Aa/W scope hint is present in the empty state`
10. `reverify regression: a file-only query replaces the previous content rows`
11. `reverify regression: a later no-match query clears both groups`
12. `reverify regression: toggling Aa during results re-enters the busy state`
13. `reverify regression: the Aa toggle re-queries content with caseSensitive and keeps the file list`

（task-19 已交付的 18 条搜索对抗检查——含特殊字符、大小写、双分组、深路径、50/51 边界、truncated、快速输入、清空、重开等——继续保留并通过；实现方 task-20 另把旧 GAP 转为正式 check 并新增 5 条 O-2/O-3/O-5 检查，均 PASS。）

---

## 5. 仍保留的观察（非阻塞，未修）

- **O-4（Host 既有语义）**：`searchFiles` 命中后 `slice(0, 100)`，但 `truncated` 只表示遍历触及 `MAX_WALK_FILES`（8000），**不表示结果被 100 截断**；空 q / `q=e` 均返回 100 条且 `truncated:false`。另 `/search` 无 `/grep` 的 200 字符上限（300 字符 q → 200；POST `/grep` → 400）。证据：`docs/qa/logs-0.11.0/host-search-observation.log`。本批未改 host。
- **O-2b（低，边缘）**：`files=[]` 且 `truncated:true` 时文件分组不渲染，截断提示随之被吞（只有内容结果为空时显示「没有匹配的结果」）。现有 C 检查记录「不崩溃、不显示旧文案」，未要求修复。
- **O-3b（低）**：双源失败时 `state.error` 只保存内容搜索的错误，文件名搜索的错误信息被丢弃（只显示一个错误态）。符合「双源失败只显示原错误态」的要求，属文案取舍。
- **O-6（低，无障碍）**：文件名行是 `button[role="listitem"]`，但分组容器没有 `role="group"`/`aria-labelledby`，与内容行同处一个 `role="list"`，屏幕阅读器会平铺朗读；本批未改。
- **O-5 附注**：切换 Aa/W 会同时重发 `/grep` 与 `/search`（文件名搜索实际不受影响），属轻微多余请求；scopeHint 已向用户说明语义。

---

## 6. 安全与限制评估

- 本批只改客户端搜索面板的请求编排、状态守卫与提示文案；`/search` 仍是只读 GET（`searchFiles` 仅遍历目录），无写入面；root 由既有 `requireRoot` 约束，无新增任意路径/权限。
- 查询经 `callApi` 的 params 做 URL 编码（引号、`*`、`&`、空格实测原样到达），文件名搜索是字面量包含匹配，不做正则求值，无注入面。
- D-1 修复只影响交互正确性（不再打开旧结果），不改变权限或数据路径。
- Host 侧既有边界不变：`/search` 有界遍历 8000 文件、最多返回 100 条；`/grep` 200 字符 + 结果/文件/字节预算。

---

## 7. 测试盲区

1. **无真实 Electron/浏览器视觉**：分组间距、50 行滚动、hover/focus、长路径省略号、warning 颜色、`aria-live` 播报仍未在真实渲染器验证，只在 stub React + CSS 断言层。
2. **remount 用 harness 模拟**：关闭/重开、busy Esc 后重开是通过清空 `WorkspaceSearch` hook state 模拟 React 卸载；真实卸载路径与焦点恢复未在浏览器验证。
3. **时序**：busy 窗口用同步 stub + 真实 `setTimeout` 驱动；真实网络慢响应、请求在途竞态未压测（D-1 修复依赖 `busyRef`，已用保留旧节点点击覆盖，但非穷举）。
4. **Host 上限**：未构造 >100 命中或 >8000 文件的真实工作区验证截断语义；只用观察脚本确认 100 上限不置位。
5. **平台/并发**：仅 Windows 11 zh-CN；未验证多面板/多会话并发搜索。
6. **文案/无障碍**：warning 文案与分组语义只做字符串/结构断言，未做真实屏幕阅读器验证。

---

## 8. 复现与日志

```powershell
cd D:\workspace_ai\dsh-test\dsh-code-editor
node scripts/check-files.mjs                          # PASS 7
node scripts/verify.mjs                               # PASS 198 / SKIP 1（本地无 live 网关）
node scripts/test-client.mjs                          # PASS 456 / FAIL 0 / GAP 0
node scripts/test-host-entry.mjs                      # PASS 7（23 路由）
node scripts/verify-live.mjs http://127.0.0.1:54288   # PASS 33 / FAIL 0 / SKIP 0
```

原始输出：`docs/qa/logs-0.11.0/`。
本报告写入范围：`scripts/test-client.mjs`（新增 task-21 block 13 条复验/回归）、`scripts/verify-live.mjs`（1 条真实网关搜索检查）、`docs/qa/report-0.11.0.md`、`docs/qa/logs-0.11.0/*`；**未改** `client.js` / `lib/**` / `README.md` / `package.json`；**未 commit**。

---

## 9. 任务板

- task-21：**复验完成，标记 completed**；D-1/O-2/O-3/O-5 已修复并复验，0.11.0 可发布。
- 遗留仅 §5 的非阻塞观察（O-4 Host 上限语义、O-2b 边缘、O-3b 文案取舍、O-6 无障碍），不阻塞发布。

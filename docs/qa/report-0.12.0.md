# 独立 QA 报告 — dsh-code-editor 0.12.0（task-26：选中引用 + 右键编辑菜单最终复验）

- 任务：复验 task-24（选中引用 4 个缺陷修复）+ task-25（右键菜单补回撤销/重做/剪切/复制/粘贴/全选），关闭 0.12.0 验收。
- 验收人：**tester4**（独立测试智能体，未参与实现；只改测试脚本与 `docs/qa/`，未改 `client.js` / `lib/**` / `README.md` / `package.json`，未 commit）。
- 日期：2026-11-30 16:33–17:0x（Asia/Shanghai）。
- **结论：通过（0.12.0 可发布）。** task-24 的 **D-1/D-2/D-3/O-2 全部已修复并复验**；task-25 右键编辑菜单/撤销栈/剪贴板/全选全部实测 PASS；no FAIL。
  - 唯一新增**低危观察 D-4**：异步剪贴板操作在「等待期间切换标签」时会把结果写回**旧标签**（后台缓冲区被静默修改，当前标签不受影响），GAP 记录、不阻塞发布，建议后续加一行「await 后校验 activeIndex/tab」。详见 §6。
- 最终数字：四套件 **7 / 198 / 537 / 7**（23 路由；test-client 含 1 条 GAP=D-4）；真实网关 **33/33 PASS**。

---

## 1. 环境与被测对象

| 项 | 值 |
|---|---|
| 仓库 | `D:\workspace_ai\dsh-test\dsh-code-editor` |
| Git HEAD | `ea971d6` *Release 0.11.0*（0.12.0 未提交） |
| 工作区状态 | **dirty**：`client.js`、`scripts/test-client.mjs`（task-22/24/25 实现）；`README.md` 为实现批改动；`docs/qa/*` 为验收产物 |
| 被测冻结件（sha256） | `client.js` **`f2a81792dd23df51e5a15d4d827574c0bcf97ec6ca35d6ce19d13b2df7c007e2`**（task-25 完成态，与 Lead 给的一致；上一轮 task-22 为 `79f48d90…`） |
| Host 侧 | **未改**；本功能纯客户端，无新路由 |
| Node / OS | v24.22.3 / Windows 11 家庭版 中文版 10.0.26300，zh-CN |
| 真实 DSH 网关 | `http://127.0.0.1:54288`（live 33/33 PASS） |

---

## 2. 命令与数字

| 命令 | 实现方基线 | **本轮最终** | 说明 |
|---|---|---|---|
| `node scripts/check-files.mjs` | 7 | **PASS 7 / FAIL 0** | |
| `node scripts/verify.mjs` | 198 | **PASS 198 / FAIL 0 / SKIP 1** | 未改 verify；SKIP=本地进程无 live 网关（预期） |
| `node scripts/test-client.mjs` | 507 | **PASS 537 / FAIL 0 / GAP 1** | +31 条验收方独立复验/对抗（30 PASS + 1 GAP=D-4）；上一轮的 4 条 GAP（D-1/D-2/D-3 ×2）已全部转 PASS |
| `node scripts/test-host-entry.mjs` | 7（23 路由） | **PASS 7 / FAIL 0（23 路由）** | |
| `node scripts/verify-live.mjs http://127.0.0.1:54288` | 33 | **PASS 33 / FAIL 0 / SKIP 0** | 本功能无 Host 路由，未新增 live |

原始输出：`docs/qa/logs-0.12.0/`（`check-files.log`、`verify.log`、`test-client.log`、`test-host-entry.log`、`verify-live.log`；`*.log` 被 `.gitignore` 忽略）。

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

## 3. task-24 四项修复复验（全部「已修复并复验」）

| 编号 | 修复内容（读码） | 独立复验证据 |
|---|---|---|
| **D-1** 围栏注入 | 新增 `quoteFenceLength`：取 `max(3, 最长连续反引号数 + 1)`，开/闭围栏一致 | `reverify D-1: a selection with a six-backtick run uses a seven-backtick fence, opened and closed once`（fence=7、开=7+python、闭=7 且仅一次，体内 ``` / ```` 不再提前闭合）；`…one triple-backtick run uses a four-backtick fence` |
| **D-2** 行号多算 | `selectionLineRange` 在 `end>0 && text[end-1]==='\n'` 时 `endLine-1` | `selecting the first line including its newline reports line 1`；`a selection ending at line 4 start reports lines 2–3`；`selecting a file without a trailing newline reports all three lines`；上一轮的两条 GAP 检查也转 PASS |
| **D-3** 快捷键穿透 | `handlePanelKeyDown` 依赖数组补上 `selectionMenu` | 选区菜单与**无选区光标菜单**两种路径：`Ctrl+S is blocked while the caret menu is open`（saves=0）、`F5 is blocked`（runs=0）、`Ctrl+S saves again after the menu closes`（saves=1）；上一轮 Ctrl+S GAP 转 PASS |
| **O-2** void 返回 | `insertQuote(...) !== false` 即成功，仅显式 false/抛错回退 | `a void-returning insertQuote counts as success (toast, no clipboard write)`；显式 `false`/抛错仍走剪贴板回退并提示 |

旧 GAP 清零：上一轮 4 条 GAP（`Ctrl+S does not save…`、两条行号、`selection containing ``` …`）在本轮测试日志中均为 PASS（`GAP=1` 仅剩 D-4 新观察）。

---

## 4. task-25 右键编辑菜单复验（全部 PASS）

| 验收点 | 结果 | 证据 |
|---|---|---|
| 项顺序：撤销/重做 ▏剪切/复制/粘贴/全选 ▏添加到对话 | **PASS** | `reverify menu: items appear in the specified order`（7 项顺序完全一致） |
| 2 条分隔线 | **PASS** | `reverify menu: exactly two separators split the edit and chat groups`（2） |
| 无选区也弹菜单，剪切/复制/添加到对话禁用，粘贴/全选/撤销/重做可用 | **PASS** | `reverify menu: a collapsed caret still opens the menu with selection items disabled` |
| 复制写剪贴板 + toast + 不改缓冲区 | **PASS** | `reverify menu: copy writes the selection to the clipboard and reports it`（clipboard='one'、buffer 不变） |
| 剪切先复制成功再删除 | **PASS** | `cut copies first and then removes the selection`（clipboard='one'、text='\ntwo\nthree\n'） |
| 剪切失败不删除 | **PASS** | 实现方回归 `a failed cut clipboard write never deletes the selection` |
| 粘贴插入到光标 / 替换选区 | **PASS** | `paste inserts the clipboard at the caret`（'oneZZ\ntwo'）、`paste replaces the current selection`（'ZZ\ntwo'） |
| 空剪贴板 / 读取被拒 | **PASS** | `an empty clipboard leaves the buffer untouched`；`a denied clipboard read toasts and leaves the buffer untouched`（「无法读取剪贴板，请用 Ctrl+V」） |
| 全选 → 选中项恢复可用 → 添加到对话引用整文件行号 | **PASS** | `select all enables the selection-only items on reopen`；`select all then add-to-chat quotes the whole file with its line range`（`引用 module.py（第 1–3 行）` + 全文） |
| 撤销/重做（快照栈路径） | **PASS** | `undo restores a cut selection`、`redo re-applies the cut` |
| 撤销栈 50 步上限 | **PASS** | `the undo stack stops after 50 steps and keeps the oldest retained state`（52 次编辑后 50 次撤销停在 v2） |
| 空历史 toast | **PASS** | `undoing past the retained history reports an empty stack`（「没有可撤销的操作」） |
| 新编辑清空 redo | **PASS** | `a new edit clears the redo stack`（「没有可重做的操作」） |
| 切标签清空历史、不串标签 | **PASS** | `undo after a tab switch is empty and leaves the new buffer alone` |
| execCommand 抛异常降级 | **PASS** | `a throwing execCommand degrades to the snapshot undo`（快照恢复 'exe'） |
| execCommand 返回 true 但无 DOM area | **PASS** | `execCommand returning true without a DOM area still restores a snapshot`（快照恢复 'again'） |
| 与标签菜单互斥 | **PASS** | 实现方回归 `the tab menu and the selection menu are mutually exclusive`（两个方向） |
| 菜单打开时 F5/Ctrl+S 不穿透 | **PASS** | 见 §3 D-3 三条 |

---

## 5. 新增测试（验收方独立，31 条：30 PASS + 1 GAP）

D-1/D-2/O-2：

1. `reverify D-1: a selection with a six-backtick run uses a seven-backtick fence, opened and closed once`
2. `reverify D-1: a selection with one triple-backtick run uses a four-backtick fence`
3. `reverify D-2: selecting the first line including its newline reports line 1`
4. `reverify D-2: a selection ending at line 4 start reports lines 2–3`
5. `reverify D-2: selecting a file without a trailing newline reports all three lines`
6. `reverify O-2: a void-returning insertQuote counts as success (toast, no clipboard write)`
7. `reverify O-2: an explicit false still falls back to the clipboard`
8. `reverify O-2: a thrown insertQuote still falls back to the clipboard`

菜单与快捷键：

9. `reverify menu: items appear in the specified order`
10. `reverify menu: exactly two separators split the edit and chat groups`
11. `reverify menu: a collapsed caret still opens the menu with selection items disabled`
12. `reverify D-3: Ctrl+S is blocked while the caret menu is open`
13. `reverify D-3: F5 is blocked while the caret menu is open`
14. `reverify D-3: Ctrl+S saves again after the menu closes`

剪贴板/全选/历史：

15. `reverify menu: copy writes the selection to the clipboard and reports it`
16. `reverify menu: cut copies first and then removes the selection`
17. `reverify menu: undo restores a cut selection`
18. `reverify menu: redo re-applies the cut`
19. `reverify menu: paste inserts the clipboard at the caret`
20. `reverify menu: paste replaces the current selection`
21. `reverify menu: an empty clipboard leaves the buffer untouched`
22. `reverify menu: a denied clipboard read toasts and leaves the buffer untouched`
23. `reverify menu: select all enables the selection-only items on reopen`
24. `reverify menu: select all then add-to-chat quotes the whole file with its line range`
25. `reverify menu: the undo stack stops after 50 steps and keeps the oldest retained state`
26. `reverify menu: undoing past the retained history reports an empty stack`
27. `reverify menu: a new edit clears the redo stack`
28. `reverify menu: undo after a tab switch is empty and leaves the new buffer alone`
29. `reverify menu: a throwing execCommand degrades to the snapshot undo`
30. `reverify menu: execCommand returning true without a DOM area still restores a snapshot`
31. **GAP** `reverify menu: an async paste never lands in a tab that became active after the menu opened`（D-4）

实现方 task-22/24/25 的既有检查作为回归保留并全部通过。

---

## 6. 新增观察 D-4（低危，未修，不阻塞）

**现象**：`pasteSelection`/`cutSelection` 在 `await clipboard.readText()/writeText()` 之后继续使用**打开菜单那一帧**捕获的 `tab` 与 `replaceActiveText` 回调；若等待期间用户切换了标签，最终文本会写回**旧标签**（当前标签不受影响，但后台缓冲区被静默修改，之后保存会持久化）。修复前的代码路径没有在 await 后重新校验 `activeIndex`/tab 身份。

**最小复现**（已固化为 GAP，stub 驱动真实组件）：

```
C  GAP reverify menu: an async paste never lands in a tab that became active after the menu opened
   newTab "print(\"fixed\")\n" -> "print(\"fixed\")\n"
   oldTab "AAA" -> "ARACEAA"
```

步骤：module.py 文本 `AAA` → 光标处右键 → 点「粘贴」→ 让 `readText` 保持 pending → 切到 script.py → resolve 剪贴板 `RACE` → 当前标签不变，但切回 module.py 发现变成 `ARACEAA`。剪切路径同理（`writeText` pending 期间切标签）。

**影响**：低。需要剪贴板 IPC/权限提示延迟超过一次用户切换标签的时间（通常毫秒级）；但一旦命中会后台改错文件。**建议**（未改）：await 后判断 `tabsRef.current[activeIndex] === tab`（或 path/index 未变）再应用，否则静默放弃。

---

## 7. 仍保留的观察（非阻塞）

- **O-3（低，既有）**：CRLF 选中文本原样进入围栏（引用内含 `\r`），多数聊天输入会再规范化。
- **O-4（低）**：`handlePanelKeyDown` 的守卫依赖已修复；`execCommand` 返回 true 且真实 DOM 变化的成功分支在无头桩里无法构造真实 textareaRef，仅覆盖 available-but-false / absent / throw / true-without-DOM 四种情况（见 §8 盲区）。
- **O-5（低）**：撤销快照在每次 `onChange` 保存整份文本（上限 50 份），大文件（接近 2 MiB 上限）会带来内存/性能开销，属设计取舍。
- **O-6（低）**：粘贴空剪贴板静默无 toast；行为无害。

---

## 8. 安全与限制评估

- 本功能纯客户端：无新 Host 路由/权限；`insertQuote` 由用户显式点击触发；剪贴板经 `navigator.clipboard`，失败/无权限均有 toast。
- 选中内容可能含密钥/敏感代码，按用户操作进入对话；建议在 README 说明。
- D-1 围栏注入已修复（围栏按最长反引号串自适应），引用 Markdown 不再被内容提前闭合；不涉及脚本执行面。
- D-4 只在后台缓冲区层面影响数据正确性，不扩大权限。
- 撤销/重做栈为内存快照（≤50 份），不落盘；切换标签即清空。

---

## 9. 测试盲区

1. **真实 DSH 输入框（Lexical）未端到端验证**：`insertQuote` 对长 Markdown/围栏/换行的接受度、真实返回语义只能用 stub；O-2 的契约已按「非 false 即成功」实现，但真实 API 行为仍需人工确认。
2. **真实剪贴板权限弹窗/异步时序**：只在 mock 中模拟拒绝/pending；Electron 的真实权限与 IPC 延迟未验证（D-4 正属此类）。
3. **execCommand=true 且真实 DOM 变化的成功分支**：无头桩无法提供真实 textareaRef，只验证了降级路径。
4. **焦点/选区还原**：真实渲染器的 `focus()/setSelectionRange()`、rAF 时序未验证。
5. **真实右键/菜单视觉**：菜单定位、层级、键盘导航（↑↓/Enter）、无障碍播报未验证。
6. **鼠标拖选/双击选词/Shift 选择/IME 组合输入**下的 selectionStart/End 时序未覆盖。
7. **平台**：仅 Windows 11 zh-CN。

---

## 10. 复现与日志

```powershell
cd D:\workspace_ai\dsh-test\dsh-code-editor
node scripts/check-files.mjs                          # PASS 7
node scripts/verify.mjs                               # PASS 198 / SKIP 1（本地无 live 网关）
node scripts/test-client.mjs                          # PASS 537 / GAP 1（D-4）
node scripts/test-host-entry.mjs                      # PASS 7（23 路由）
node scripts/verify-live.mjs http://127.0.0.1:54288   # PASS 33
```

原始输出：`docs/qa/logs-0.12.0/`（5 个日志，已刷新）。
本报告写入范围：`scripts/test-client.mjs`（新增 task-26 block 31 条检查）、`docs/qa/report-0.12.0.md`、`docs/qa/logs-0.12.0/*`；**未改** `client.js` / `lib/**` / `README.md` / `package.json`；**未 commit**。

---

## 11. 任务板

- task-26：**复验完成，标记 completed**。D-1/D-2/D-3/O-2 与 task-25 全部验收点 PASS；0.12.0 可发布。
- 遗留：D-4（低危异步剪贴板竞态，GAP 记录）与 §7 的非阻塞观察，建议作为 0.12.1 小修（await 后校验 active tab 即可）。

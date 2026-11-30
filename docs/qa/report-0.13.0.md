# 独立 QA 报告 — dsh-code-editor 0.13.0（task-31：浮层快捷键守卫最终复验）

- 任务：复验 task-30（统一浮层快捷键守卫 + 聊天引用文案），关闭 0.13.0 验收。
- 验收人：**tester4**（独立测试智能体，未参与实现；只改测试脚本与 `docs/qa/`，未改 `client.js` / `lib/**` / `README.md` / `package.json`，未 commit）。
- 日期：2026-11-30 17:18–17:4x（Asia/Shanghai）。
- **结论：通过（0.13.0 可发布）。** 上轮报告的验收点 **D-1（浮层打开时 Ctrl+S/F5 穿透）已修复并复验**：9 类浮层（标签菜单/选区菜单/查看方式/运行配置/查找条/快速打开/命令面板/搜索面板/环境选择器/对话框）打开时 Ctrl+S 与 F5 均不触发，Esc 关闭后恢复；浮层切换快捷键（Ctrl+P/Ctrl+Shift+P/Ctrl+F/Ctrl+Shift+F 等）按产品取舍仍可用；「复制为聊天引用」toast 已自然化（「已复制聊天引用」）。task-29 的通过项无回归。
  - 唯一遗留 **GAP-2（低，已知）**：POSIX 路径含 `"` 时 mention 引号歧义，Windows 目标平台不可达，不阻塞发布。
- 最终数字：四套件 **7 / 198 / 601 / 7**（23 路由；test-client 含 1 条已知 GAP=GAP-2）；真实网关 **33/33 PASS**。

---

## 1. 环境与被测对象

| 项 | 值 |
|---|---|
| 仓库 | `D:\workspace_ai\dsh-test\dsh-code-editor` |
| Git HEAD | `1b849de` *Release 0.12.0*（0.13.0 未提交） |
| 工作区状态 | **dirty**：`client.js`、`scripts/test-client.mjs`（task-28/30 实现）；`README.md`/`package.json` 为实现/发布批改动；`docs/qa/*` 为验收产物 |
| 被测冻结件（sha256） | `client.js` **`19136114038923e4b81b648a8f0fb50df8b649e47ad0206124468da13c34adcf`**（task-30 完成态，与 Lead 给的一致；task-29 时为 `65ab015c…`） |
| Host 侧 | **未改**；本功能纯客户端，无新路由 |
| Node / OS | v24.22.3 / Windows 11 家庭版 中文版 10.0.26300，zh-CN |
| 真实 DSH 网关 | `http://127.0.0.1:54288`（live 33/33 PASS） |

---

## 2. 命令与数字

| 命令 | 实现方基线 | **本轮最终** | 说明 |
|---|---|---|---|
| `node scripts/check-files.mjs` | 7 | **PASS 7 / FAIL 0** | |
| `node scripts/verify.mjs` | 198 | **PASS 198 / FAIL 0 / SKIP 1** | 未改 verify；SKIP=本地进程无 live 网关（预期） |
| `node scripts/test-client.mjs` | 589 | **PASS 601 / FAIL 0 / GAP 1** | +12 条验收方独立复验（全 PASS）；GAP=1 为已知 GAP-2（POSIX 双引号，非本轮修复范围） |
| `node scripts/test-host-entry.mjs` | 7（23 路由） | **PASS 7 / FAIL 0（23 路由）** | |
| `node scripts/verify-live.mjs http://127.0.0.1:54288` | 33 | **PASS 33 / FAIL 0 / SKIP 0** | |

原始输出：`docs/qa/logs-0.13.0/`（5 个日志，已刷新）。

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

## 3. task-30 修复复验（D-1 已修复并复验）

修复内容（读码）：
- `handlePanelKeyDown` 引入统一 `hasOverlay`（`selectionMenu`/`tabMenu`/`modeMenu`/`launchMenu`/`envPicker`/`quickOpen`/`commandOpen`/`searchOpen`/`findOpen`），浮层打开时拦截 F5/F12/Ctrl+S/Ctrl+W；对话框仍然整体吞键；查找条的 F3/Esc 保持可用；浮层间切换快捷键（Ctrl+P/Shift+P/F/Shift+F/`）不受影响。所有浮层状态加入依赖数组，避免旧闭包。
- 复制为聊天引用改为 `t('tab.chatRefLabel')`，toast 由「已复制复制为聊天引用」变为「已复制聊天引用」。

| 验收点 | 结果 | 证据 |
|---|---|---|
| 标签菜单打开时 Ctrl+S 不保存 / F5 不运行 | **PASS** | P `reverify D-1: the tab menu blocks Ctrl+S, F5 and Ctrl+W`（saves=0 runs=0 tabs=0）；实现方 loop 同项 |
| Esc 关闭后 Ctrl+S / F5 恢复 | **PASS** | P `reverify D-1: Ctrl+S and F5 work again after the tab menu closes`（saved=true runs=1） |
| 查找条 / 搜索面板打开时 Ctrl+S 不保存 | **PASS** | P `Ctrl+Shift+F opens search while the find bar is open and Ctrl+S stays blocked`（find=true search=true saves=0）；P `Ctrl+S works after the find bar and search panel close`（saves=1） |
| 快速打开 / 命令面板打开时 Ctrl+S 不保存、切换快捷键可用 | **PASS** | P `quick open switches to the command palette and still swallows Ctrl+S`（quick=true command=true saves=0）；P `Ctrl+S works after quick open and the command palette close`（saves=1） |
| 对话框吞掉切换快捷键与 Ctrl+S | **PASS** | P `a dialog swallows the overlay-switching shortcut and Ctrl+S`（dialog=true quick=false saves=0） |
| 环境选择器打开时 Ctrl+S 不保存 | **PASS** | P `the environment picker swallows Ctrl+S`（open=true saves=0） |
| 查看方式菜单 / 运行配置菜单 / 选区菜单 | **PASS** | 实现方 loop `overlay guard: …` 覆盖 9 类浮层（含 mode/launch/selection）`swallows Ctrl+S and F5` + `closes on Esc and Ctrl+S works again` |
| 9 类浮层全量 | **PASS** | 实现方 loop 18 条检查全绿（本轮基线 589 已包含，重跑通过） |
| 「复制为聊天引用」toast 自然化 | **PASS** | P `reverify toast: the chat-reference copy toast reads naturally`（`已复制聊天引用`，不含「已复制复制」）；实现方同项 |

---

## 4. 验收方新增检查（12 条，全部 PASS）

1. `reverify D-1: the tab menu blocks Ctrl+S, F5 and Ctrl+W`
2. `reverify D-1: Ctrl+S and F5 work again after the tab menu closes`
3. `reverify D-1: Ctrl+Shift+F opens search while the find bar is open and Ctrl+S stays blocked`
4. `reverify D-1: Ctrl+S works after the find bar and search panel close`
5. `reverify D-1: quick open switches to the command palette and still swallows Ctrl+S`
6. `reverify D-1: Ctrl+S works after quick open and the command palette close`
7. `reverify D-1: a dialog swallows the overlay-switching shortcut and Ctrl+S`
8. `reverify D-1: the environment picker swallows Ctrl+S`
9. `reverify toast: the chat-reference copy toast reads naturally`
10. `reverify regression: the menu order and insertText payload are unchanged`
11. `reverify regression: an insertText rejection still copies the mention and explains it`
12. `reverify regression: a spaced path still becomes a quoted mention`

实现方 task-30 的 19 条检查（9 浮层 ×2 + 文案）作为回归保留并全部通过。

---

## 5. task-29 通过项回归（无回归）

| 项 | 结果 | 证据 |
|---|---|---|
| 菜单 11 项顺序（复制为聊天引用 → 将文件添加到对话）、2 条分隔线 | **PASS** | P `reverify regression: the menu order and insertText payload are unchanged`（11 行、add=copy+1） |
| `captureInsertion()`×1、`insertText('@module.py ', span)`×1 且 span 原引用 | **PASS** | 同上（`{"text":"@module.py ","span":{...}}`） |
| 含空格标签 → `@"a b.py" ` | **PASS** | P `reverify regression: a spaced path still becomes a quoted mention` |
| `insertText` false/throw、capture 抛错、无 inputActions/旧 API、剪贴板失败回退 | **PASS** | P `reverify regression: an insertText rejection still copies the mention and explains it`；实现方既有检查全绿 |
| 成功 toast / 菜单关闭 / 不运行 / 不关标签 | **PASS** | 实现方既有检查（重跑通过） |
| 选区引用（D-1/D-2/O-2）与右键编辑菜单 | **PASS** | 上轮全部检查与 GAP 已转 PASS，本轮重跑无回归 |

---

## 6. 遗留 GAP-2（已知，低，非本轮范围）

**POSIX 路径含双引号**：`formatFileMention('a"b.py')` → `@"a"b.py"`（内层引号未转义/未拒绝），mention 可能被解析错误。Windows 文件名不允许 `"`，目标平台不可达；跨平台（macOS/Linux）才可能命中。GAP 记录保留，建议 0.13.1 用可转义语法或直接拒绝。

---

## 7. 仍保留的观察（非阻塞）

- **O-2（低，契约风险）**：`insertText` 返回 undefined 视为成功（`!== false`）；若 DSH API 用 undefined 表示失败会静默成功，需与宿主契约对齐。
- **O-4（低，一致性）**：「复制为聊天引用」直接复制 `@${path}`，未复用 mention 的引号/尾随空格规则；带空格路径复制出去可能不是合法 mention（文案已修复，格式化规则未统一）。
- **O-5（低）**：`captureInsertion` 返回 null 时原样传给 `insertText`，语义取决于 DSH API。
- **旁注**：撤销快照整份文本（≤50）在超大文件上仍有内存/性能开销（0.12.0 遗留，不属本轮）。

---

## 8. 安全与限制评估

- 本功能纯客户端：无新 Host 路由/权限；用户显式操作后把 `@path ` 文本插入 DSH 输入框或复制到剪贴板；仅使用已打开标签路径，不读额外文件内容。
- `captureInsertion()/insertText()` 由宿主注入，插件不直接触碰 Lexical 内部。
- D-1 修复只影响快捷键遮挡，不扩大权限；浮层切换快捷键保留是产品取舍（已确认可接受：Ctrl+P/F/H 等只切换浮层，不执行编辑动作）。
- 剪贴板回退失败有 toast；无数据外泄面。

---

## 9. 测试盲区

1. **真实 DSH 输入框（Lexical）未端到端验证**：`insertText('@path ', span)` 是否渲染 chip、span `{start,end,draftRev}` 语义、长 mention 接受度只能靠 stub（O-2/O-5 风险源于此）。
2. **真实 Electron 浮层与键盘事件**：菜单/浮层真实层级、Ctrl+S/F5 冒泡、焦点与 Esc 处理未验证（本轮为 stub 驱动）。
3. **真实剪贴板权限**未验证。
4. **平台差异**：宏/Windows 反斜杠已覆盖；POSIX 双引号仅 helper 层验证（GAP-2）。
5. **视觉/无障碍**：菜单键盘导航（↑↓/Enter）、aria 播报未验证。
6. **多会话/多标签时序**：浮层打开期间外部变化、多会话切换未压测。

---

## 10. 复现与日志

```powershell
cd D:\workspace_ai\dsh-test\dsh-code-editor
node scripts/check-files.mjs                          # PASS 7
node scripts/verify.mjs                               # PASS 198 / SKIP 1（本地无 live 网关）
node scripts/test-client.mjs                          # PASS 601 / GAP 1（已知 GAP-2）
node scripts/test-host-entry.mjs                      # PASS 7（23 路由）
node scripts/verify-live.mjs http://127.0.0.1:54288   # PASS 33
```

原始输出：`docs/qa/logs-0.13.0/`（5 个日志）。
本报告写入范围：`scripts/test-client.mjs`（新增 task-31 block 12 条检查）、`docs/qa/report-0.13.0.md`、`docs/qa/logs-0.13.0/*`；**未改** `client.js` / `lib/**` / `README.md` / `package.json`；**未 commit**。

---

## 11. 任务板

- task-31：**复验完成，标记 completed**。D-1 已修复并复验；0.13.0 可发布。
- 遗留：GAP-2（POSIX 双引号，低）与 §7 观察，建议 0.13.1 小修（mention 转义 + 复制路径复用 formatFileMention + insertText 契约对齐）。

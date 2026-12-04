# 独立 QA 报告 — dsh-code-editor 0.18.2 分隔条拖拽验收（task-55）

- 任务：验收 task-54「文件树/编辑器分隔条可拖拽」（宽度持久化、拖拽/键盘/双击、窄栏隐藏、滚动条路径），并跑真实渲染预览（`--label splitter`）。
- 验收人：**tester4**（独立测试智能体）；只写 `scripts/` 与 `docs/qa/`，未改 `client.js`/`lib`/`README.md`/`package.json`，未 commit，未覆盖 `baseline`/`refactor` 产物。
- 日期：2026-12-04（Asia/Shanghai）。
- **结论：通过，可发布 0.18.2。** 四套件 + live 全绿；预览工具 **88 条断言全 PASS**、0 FAIL；未发现源码缺陷。仅记录 4 条非阻塞观察（§7）。

---

## 1. 环境与冻结指纹

| 项 | 值 |
|---|---|
| 仓库 | `D:\workspace_ai\dsh-test\dsh-code-editor` |
| Git HEAD | `09218bb` *Release 0.18.1: layout rework — root bar, nav grid, tab actions, tree head, SVG icons* |
| 工作区 | dirty：`client.js`（0.18.2 分隔条实现，未 commit）、`README.md`/`package.json`（发布批）、`scripts/test-client.mjs`（实现方 + 本轮新增）、`scripts/preview-ui.mjs`（本轮增强） |
| client.js sha256 | **`c5e23854d482d5dc623cac926882fc9a5b2255dc3031dc7179189db4651bec30`**（与 Lead 冻结一致） |
| 路由 | **39** |
| live | **`http://127.0.0.1:58882`** → 38/38 PASS |
| Chrome（预览） | Google Chrome 158.0.8127.89，headless=new + CDP Emulation |

---

## 2. 数字

| 命令 | 实现方基线 | **本轮最终** | 说明 |
|---|---|---|---|
| `node scripts/check-files.mjs` | 7 | **PASS 7 / FAIL 0** | |
| `node scripts/verify.mjs` | 355 | **PASS 355 / FAIL 0 / SKIP 1 / GAP 0** | 未改动 |
| `node scripts/test-client.mjs` | 854 | **PASS 863 / FAIL 0 / GAP 0** | +9 条 tester4 对抗（§6） |
| `node scripts/test-host-entry.mjs` | 7 | **PASS 7 / FAIL 0（39 路由）** | |
| `node scripts/verify-live.mjs http://127.0.0.1:58882` | 38 | **PASS 38 / FAIL 0 / SKIP 0** | |
| i18n | 375/375 | **zh 375 / en 375，键集一致** | 客户端字典断言 |
| `node scripts/preview-ui.mjs --worktree --label splitter --strict` | — | **88 PASS / 0 FAIL（exit 0）** | 320/360/380/420 + 3 变体 + 真实滚轮 |

**FAIL：0**（无源码缺陷）。日志：`docs/qa/logs-0.18.2/`（6 个）。

---

## 3. 实现摘要（验收覆盖）

- 分隔条：`.dsh-ce-splitter`（5px，`cursor:col-resize`，`touch-action:none`，`role=separator`，`aria-orientation=vertical`，`aria-valuemin=160`/`aria-valuemax`/`aria-valuenow`，`tabIndex=0`，hover/焦点/dragging 高亮线）。
- 状态：`sideWidth`（默认 240，localStorage key `dsh-code-editor:side-width`）；`sideMaxWidth = max(160, min(560, floor(container*0.6)))`，container 取 `bodyRef.clientWidth || window.innerWidth || 900`。
- 交互：pointerdown 捕获 `setPointerCapture`、锁定 `body.userSelect/cursor`；pointermove 以 `startWidth + delta` 计算并每次写 localStorage；pointerup/pointercancel 释放并恢复 body；双击复位 240；键盘 ←/→（16）与 Shift（48）、Home 复位。
- 窄栏：`@media (max-width:360px)` 下 `.dsh-ce-side{width:112px!important}` 且 `.dsh-ce-splitter{display:none}`；树栏原 `border-right` 移除，仅保留分隔条单线。

---

## 4. 拖拽矩阵（实测）

| 验收点 | 结果 | 证据 |
|---|---|---|
| 默认 240 + a11y 属性 | **PASS** | 实现方 `splitter: default tree width is 240px with separator a11y attributes`；本轮默认 240 基线 |
| 拖 +80 → 320 且 localStorage `320` | **PASS** | 实现方 `splitter: dragging +80px sets a 320px inline width and persists it` |
| 左极限夹 160 | **PASS** | 实现方 `dragging beyond the left edge clamps to 160px`；本轮 `dragging outside the container clamps to 420px (60% of 700) and 160px` |
| 右极限 min(560, 容器 60%) | **PASS** | 实现方 `dragging past the right edge clamps to min(560, container*0.6)`；本轮 700px 容器 → 420、1400px 容器 → 560 |
| 容器 resize 后夹紧 | **PASS** | 实现方 `a window resize re-clamps the stored width to 60% of the container`（700→420）；本轮窄 320→192、变宽恢复 192 |
| 双击复位 240 | **PASS** | 实现方 `double-click resets to 240px and writes it back`；本轮 `double-click resets to 240 and the next drag starts from the reset width` |
| 键盘 ←/→/Shift/Home | **PASS** | 实现方 ArrowLeft/ArrowRight/Shift+ArrowRight/Home 四条；本轮键盘上下限 160/560 |
| 拖拽中 body 选择/光标锁定 + setPointerCapture | **PASS** | 本轮 `dragging locks body select/cursor and uses setPointerCapture, then restores`（capture/release id=7；userSelect none/col-resize → 空） |
| 拖拽不触发树行打开/切 tab | **PASS** | 实现方 `splitter: dragging never opens a file or changes the tab set`（tabs 与 /file 调用数不变） |
| 拖拽后切 tab/保存不回归 | **PASS** | 实现方 `the editor still opens a tab after resizing`、`saving still works after a resize` |
| 窄栏 ≤360：splitter 隐藏、树 112px | **PASS** | 实现方 CSS 断言；预览 320/360：`splitter display=none`、`splitTreeWidth=112` |
| 变宽后恢复保存宽度 | **PASS** | 本轮窄 192 → 宽 192（saved）且 localStorage `192` |
| 树列表滚轮到底（滚动条路径） | **PASS** | 预览 `splitter: a real wheel event scrolls the tree list and the scrollbar reaches its bottom`：24 行、clientHeight 248 / scrollHeight 536，CDP 可信滚轮后 scrollTop=288（底部），程序滚到底同样 288 |

---

## 5. 预览工具结果（真实渲染）

命令：`node scripts/preview-ui.mjs --worktree --label splitter --strict`（**未覆盖** `baseline`/`refactor`；脚本对 worktree+baseline 有拒绝保护）。

产物：

| 类型 | 路径 |
|---|---|
| 320/360/380/420 | `docs/qa/ui-preview-splitter-320.png`、`-360.png`、`-380.png`、`-420.png` |
| 总览（四列） | `docs/qa/ui-preview-splitter-overview.png` |
| 英文长文案（320） | `docs/qa/ui-preview-splitter-320-long.png` |
| 8 标签（360） | `docs/qa/ui-preview-splitter-360-tabs8.png` |
| 树滚动到底（380，真实滚轮后截图） | `docs/qa/ui-preview-splitter-380-scroll.png` |
| 指标/断言 | `docs/qa/ui-metrics-splitter.txt`（88 PASS / 0 FAIL） |

本轮给预览 mock 增加了**真实分隔条演示区**（`.dsh-ce-body` > 240px 树 + `.dsh-ce-splitter` + 编辑区，24 行树）：

- 320/360：`splitter display:none`、树宽 **112px**（媒体查询生效）；380/420：splitter **5px**、树宽 **240px**（保存宽度）。
- 四档仍无 page/frame 横向溢出；分隔条右缘均在框内（320: none；380: splitter rect right=257 等）；树滚动容器 24 行，`scrollHeight 536 > clientHeight 248`，滚轮可到底。
- 附带回归：v2 根栏/导航/标签动作/树头/菜单/图标（88 条断言含此前 76 条 + 分隔条 9 条 + 滚轮 1 条 + 滚动变体 2 条）；320/360 窄栏契约（动作 24、导航 10px 换行、标签 88）仍 PASS。

---

## 6. 新增对抗测试（9 条，全部 PASS；套件 854→863）

1. `tester 0.18.2: a rapid drag burst ends on the final width and persists it`（三次 pointermove 不 paint，终点 360 & storage 360）
2. `tester 0.18.2: dragging outside the container clamps to 420px (60% of 700) and 160px`（拖出容器两端）
3. `tester 0.18.2: dragging locks body select/cursor and uses setPointerCapture, then restores`（capture/release、body 样式）
4. `tester 0.18.2: pointercancel stops the drag and clears the body lock`（取消后 move 被忽略）
5. `tester 0.18.2: double-click resets to 240 and the next drag starts from the reset width`（复位后继续拖到 304）
6. `tester 0.18.2: narrowing clamps to 60% (192px) and widening restores that saved width`（窄↔宽切换）
7. `tester 0.18.2: a resize during the drag re-clamps the in-flight width to the new 60% bound`（拖动中 resize 1400→700：560→420）
8. `tester 0.18.2: invalid drag coordinates clamp to a finite width and keyboard stops at 160/560`（非法 clientX 不写 NaN；键盘极限）
9. `tester 0.18.2: after a drag the tree rows, Git and search panels still work and the width holds`（拖后开树行、Git、搜索，宽度 300 保持）

预览新增断言：4 档 splitter 显示/尺寸、树 240/112、滚动容器溢出、scroll 变体在底部、**CDP 可信滚轮**到底（1 条）。

---

## 7. 缺陷与观察

**未发现 FAIL 级缺陷。** 观察：

- **O-1**：非法 `clientX`（如 `'not-a-number'`）被 `Number(...)||0` 归一为坐标 0，因此产生较大的负 delta（实测从 240 → 夹到 160），而不是回到默认 240。结果始终被 160..560 夹紧且落盘为数字，不会出现 NaN；行为可接受，记录备查。
- **O-2**：localStorage 非法存量值（如 `'abc'`、`'-5'`）在挂载时回退 240（`readStoredSideWidth` 校验 160..560）；harness 无法重挂载 Panel 做实测，本轮通过代码路径+非法输入路径覆盖，属测试盲区（§8）。
- **O-3**：树侧栏原 `border-right` 已移除，改由 splitter `::before` 单线绘制；CSS 断言确认无双重线。
- **O-4**：预览中的 240px 是静态演示值（由 inline width 模拟保存宽度），真实交互状态由客户端 harness 断言覆盖；两者互补。

---

## 8. 盲区

1. **无真实 Electron 指针/触控**：`setPointerCapture`、`touch-action:none`、拖拽中系统光标在真实渲染器未验；harness 为合成事件。
2. **localStorage 非法存量值的挂载路径**：未做“预置坏值 + 重新挂载 Panel”的实测（受 harness 单实例限制）。
3. **滚动条**：Chrome 桌面滚动条被 `--hide-scrollbars` 隐藏，Windows 经典滚动条占宽对 320px 的二次挤压未验；滚轮用 CDP 可信事件验证，未覆盖触控板惯性/横向滚轮。
4. **多屏/缩放/RTL**：多显示器 resize、HiDPI 缩放、RTL 布局未验。
5. **极端容器**：560 上限与 60% 容器取小值的边界只在 700/1400 两档验证，未穷举 320/360/420 以外的容器宽度（CSS ≤360 隐藏已由预览覆盖）。

---

## 9. 复现

```powershell
cd D:\workspace_ai\dsh-test\dsh-code-editor
node scripts/check-files.mjs
node scripts/verify.mjs
node scripts/test-client.mjs
node scripts/test-host-entry.mjs
node scripts/verify-live.mjs http://127.0.0.1:58882
# 分隔条真实渲染（4 档 + 长文案/8 标签/滚动变体 + 滚轮底 + 截图）
node scripts/preview-ui.mjs --worktree --label splitter --strict
```

产物：`docs/qa/ui-preview-splitter-*`、`docs/qa/ui-metrics-splitter.txt`、`docs/qa/logs-0.18.2/`（check-files / verify / test-client / test-host-entry / verify-live / preview-splitter）。

---

## 10. 结论

- task-55：**completed**（报告生成后标记）。
- **0.18.2 分隔条验收通过，可发布**：四套件 7/**355**/**863**/7、39 路由、live 38/38、i18n 375/375、预览 88/88 断言 PASS、0 FAIL；拖拽/键盘/双击/持久化/窄栏/滚动条路径全部符合预期。

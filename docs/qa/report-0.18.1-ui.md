# 独立 QA 报告 — dsh-code-editor 0.18.1 UI 重构验收（task-51）

- 任务：对 task-50/53 的 UI 外观重构做独立验收：真实渲染截图（320/360/380/420）、320/360 窄栏契约、SVG 图标校验、功能矩阵与对抗测试；只写 `scripts/` 与 `docs/qa/`，不改 `client.js`/`lib`/`README.md`/`package.json`，不 commit。
- 验收人：**tester4**（独立测试智能体）。
- 日期：2026-12-04（Asia/Shanghai）。
- **结论：通过，可发布 0.18.1。** 四套件 + live 全绿；预览工具 4 档宽度 **76 条断言全 PASS**、0 FAIL；未发现源码缺陷。旧 CSS 对照（baseline-v2）的 9 条预期失败正好证明本轮新增的窄栏/组件样式是必要的（见 §4）。

---

## 1. 环境与冻结指纹

| 项 | 值 |
|---|---|
| 仓库 | `D:\workspace_ai\dsh-test\dsh-code-editor` |
| Git HEAD | `659e389` *Release 0.18.0 (includes 0.17.1)* |
| 工作区 | **dirty**：`client.js`（0.18.1 重构，未 commit）、`scripts/test-client.mjs`（实现方 + 本轮验收新增） |
| client.js sha256 | **`061e427583ea5d61628475d53605ef3a4962627be808cdb525178a84c584cfcd`**（与 Lead 冻结一致） |
| 路由 | **39** |
| DSH Web GUI | **`http://127.0.0.1:58882`** |
| Chrome（预览工具） | Google Chrome 158.0.8127.89（本机 `C:\Program Files\Google\Chrome\Application\chrome.exe`） |
| 预览数据来源 | `--worktree`（工作区 client.js，sha 上表）；CSS 从 `const CSS = \`` 模板提取（52067 bytes，sha `fd60c613…` 系列按源计算） |

---

## 2. 数字

| 命令 | 实现方基线 | **本轮最终** | 说明 |
|---|---|---|---|
| `node scripts/check-files.mjs` | 7 | **PASS 7 / FAIL 0** | |
| `node scripts/verify.mjs` | 355 | **PASS 355 / FAIL 0 / SKIP 1 / GAP 0** | 未改动 |
| `node scripts/test-client.mjs` | 827 | **PASS 838 / FAIL 0 / GAP 0** | +11 条 tester4 对抗（§6） |
| `node scripts/test-host-entry.mjs` | 7 | **PASS 7 / FAIL 0（39 路由）** | |
| `node scripts/verify-live.mjs http://127.0.0.1:58882` | 38 | **PASS 38 / FAIL 0 / SKIP 0** | |
| `node scripts/preview-ui.mjs --worktree --label refactor --strict` | — | **76 PASS / 0 FAIL（exit 0）** | 320/360/380/420 + 2 变体 |
| i18n 字典 | 373/373 | **zh 373 / en 373，键集完全一致** | 由客户端检查独立断言 |

原始日志：`docs/qa/logs-0.18.1/`（7 个日志）。

---

## 3. 重构内容（本轮验收覆盖）

- **根栏**：`.dsh-ce-head.dsh-ce-rootbar` 单行 34px：📂（folder-open SVG）+ 输入框 + ⟳（refresh SVG）+ `⋯`（more SVG/根菜单）；移除可见「根目录」文本标签（只保留 input 的 `aria-label`）。
- **导航宫格**：`.dsh-ce-nav` 4 等分，`搜索 / 快速打开 / 源代码管理 / 回收站`，SVG 图标 16×16 + 文本；`aria-pressed` 联动。
- **标签栏 + 固定动作区**：`.dsh-ce-tabbar` > 可滚动 `.dsh-ce-tabs` + `.dsh-ce-actions`（保存/运行/测试/终端/⋯ 共 5 个）；标签关闭/模式图标改用 X/chevron SVG。
- **树头**：`.dsh-ce-tree-head`（资源管理器 + ＋/⊞/⟳/⌄ 四个 16×16 SVG icon）。
- **菜单**：统一 `.dsh-ce-menu` 212px/6px/26px/320px 契约；根菜单、动作菜单互斥并由 `placeMenu` 贴边夹紧。
- **窄栏媒体查询**（只有 `@media (max-width:360px)`）：动作按钮 24×24、导航字号 10px 且允许换行（`text-overflow:clip;white-space:normal;word-break:break-word`）、标签 `min-width:88px`、树侧栏 112px。
- **图标**：`ceIcon()` 统一输出 `svg width/height=16 viewBox="0 0 16 16" aria-hidden focusable=false stroke=currentColor`；移除旧文本伪元素图标。

---

## 4. 真实渲染指标（重构 vs 对照）

预览工具：从 `client.js` 提取真实 CSS，生成同规格 v2 结构（根栏/导航/标签栏+动作/树头/6 行树/上下文菜单/Git 头/搜索头），每档宽度用 Chrome Emulation 独立视口测量，并截图。

### 4.1 产物

| 类型 | 路径 |
|---|---|
| 重构 320 | `docs/qa/ui-preview-refactor-320.png` |
| 重构 360 | `docs/qa/ui-preview-refactor-360.png` |
| 重构 380 | `docs/qa/ui-preview-refactor-380.png` |
| 重构 420 | `docs/qa/ui-preview-refactor-420.png` |
| 重构总览（4 列） | `docs/qa/ui-preview-refactor-overview.png` |
| 英文长文案（320） | `docs/qa/ui-preview-refactor-320-long.png` |
| 8 标签溢出（360） | `docs/qa/ui-preview-refactor-360-tabs8.png` |
| 指标 | `docs/qa/ui-metrics-refactor.txt`（76 PASS / 0 FAIL） |
| 结构同构旧 CSS 对照 | `docs/qa/ui-preview-baseline-v2-*.png` / `ui-metrics-baseline-v2.txt` |
| 冻结 0.18.0 基线（旧 mock，未改动） | `docs/qa/ui-preview-baseline-*.png` / `ui-metrics-baseline.txt` |

> 命名/覆盖纪律：`--label` 进入所有文件名；`--worktree`/非 HEAD 源不允许写 baseline（脚本会拒绝）。本轮未覆盖 `baseline` 与 `iconpass` 产物（mtime 仍为 09:59/10:01）。

### 4.2 关键指标（clientWidth×clientHeight / scrollWidth，frame 内右边界）

| 宽度 | 容器 | 重构（0.18.1） | 同构旧 CSS（baseline-v2, 0.18.0） |
|---|---|---|---|
| 320 | frame | 318 / 318，无横向溢出 | 318 / 318，无横向溢出 |
| 320 | rootbar | **298×33**，无溢出 | 298×**64**，无溢出 |
| 320 | nav | 298×**42**，无溢出 | 298×41 |
| 320 | tabbar | **298×32** | 298×**82** |
| 320 | tabs | client 173 / scroll 402（内部滚动） | client 298 / scroll 396 |
| 320 | actions | **124×32，right=309**（框内） | 298×**46**（按钮 62px 一个） |
| 320 | treehead | **298×26** | 298×**48** |
| 320 | menu | 212×186，rect x=11 right=225（框内） | 200×166，rect right=213 |
| 360 | actions | 124×32，right=349；按钮 **24px** | 62px/按钮 |
| 380 | actions | 146×32，right=369；按钮 **26px** | 62px/按钮 |
| 420 | actions | 146×32，right=409；按钮 **26px** | 62px/按钮 |

**窄栏契约实测**（Chrome getComputedStyle）：

| 宽度 | action button width | nav font-size / white-space | tab min-width |
|---|---|---|---|
| 320 | **24px** | **10px / normal** | **88px** |
| 360 | **24px** | **10px / normal** | **88px** |
| 380 | 26px | 10.5px / normal | auto |
| 420 | 26px | 10.5px / normal | auto |

- 四档均 **无 page/frame/rootbar/nav/tabbar/treehead/githead/searchhead 横向溢出**；动作区右边界 309/349/369/409 均在框内；上下文菜单同样在框内。
- 8 标签变体（360）：`tabCount=8`、`tabs scrollWidth=582 > clientWidth=173`（内部滚动）、动作区仍 fixed 在 right=349，未被挤出。
- 英文长文案变体（320）：4 个导航标签 `scrollWidth <= clientWidth` 无省略裁切，动作按钮仍 24px、right=309。
- 指标差值（320 重构 vs 旧 CSS 同构）：根栏高 64→33（−31），标签栏高 82→32（−50），树头 48→26（−22），动作按钮 62→24（−38/个）且从整行 flex 收缩为 124px 固定区；菜单 200×166→212×186 但右缘仍夹在 320 框内（225）。
- 冻结 0.18.0 基线（旧 mock，320）：rootbar 36、tabbar 36、tabs client 133/scroll 375、actions 161（right=309）；重构后同区域更矮更紧凑，且 tabs 与 actions 同排固定。

### 4.3 图标校验（每档宽度均断言）

- SVG 数量 **25/帧**；**16×16 = 16**（根栏 3 + 导航 4 + 树头 4 + 动作 5）。
- 全部 SVG `aria-hidden="true"`、`focusable="false"`（`every()` 断言）；tab/close 使用 12×12 X/chevron SVG 且带 `aria-label`。
- CSS 源码中 **无 `⟳`/`⌨` 字符**（旧伪元素图标残留检查通过）。
- 根栏**无可见「根目录」**：无 `.dsh-ce-head-label` 元素，去掉 `.dsh-ce-sr-only` 后可见文本为 `""`；输入框仍保留 `aria-label=工作区`。

---

## 5. 功能矩阵（独立验证 + 实现方回归）

| 验收点 | 结果 | 证据 |
|---|---|---|
| 导航 4 宫格打开对应浮层、`aria-pressed` 联动 | **PASS** | 实现方 `v2: the search cell…`/`source-control cell…`；tester4 `the four navigation cells keep a single aria-pressed selection`（依次点 4 个，互斥且仅当前为 true） |
| 标签右侧固定动作 5 个（保存/运行/测试/终端/⋯）可点 | **PASS** | 实现方 `v2: the tab bar has a fixed right-side action area with five buttons`、`save/run/test/terminal keep their full accessible labels`；tester4 `nav, action and tree-head controls stay clickable…`（13/13 有 onClick） |
| ⋯ 菜单含大纲/格式化/问题/新建文件/新建文件夹/折叠/运行配置/跟随 | **PASS** | 实现方 `v2: the ⋯ menu holds outline/format/problems/new-file/new-folder/collapse-all and the extras`、`toolbar offers a run configuration menu` |
| 树头 4 icon 行为（刷新/折叠/新建文件/新建文件夹） | **PASS** | tester4 `tree-head refresh/collapse/new-file/new-folder icons perform their actions`（/tree 100→101；新建目录出现→展开 aria-expanded=true→折叠 false；新建文件/文件夹均弹对话框并可取消） |
| 菜单右下角贴边夹紧 | **PASS** | tester4 `a bottom-right action menu clamps to the 640x480 viewport`（left=408, top=126；placeMenu 公式） |
| 根菜单/动作菜单互斥 + Esc 关闭 | **PASS** | tester4 `the root menu and the action menu exclude each other`、`Escape dismisses a stacked action menu before the search overlay` |
| 快捷键与 hasOverlay 守卫 | **PASS** | 实现方 `v2: an open action menu keeps the overlay shortcut guard`；tester4 叠加/Esc 检查 |
| 关闭全部标签 → 保存/运行/测试 disabled、终端可用；打开 py → 恢复 | **PASS** | tester4 `closing every tab disables save/run/test while the terminal stays enabled`、`opening a Python file re-enables save/run/test` |
| 320/360 窄栏：动作 24、导航 10px 换行、标签 min 88 | **PASS** | 预览工具 4 档断言；实现方 `narrow: the 360px contract…` |
| 320px 下控件 DOM 可点 | **PASS** | tester4 `nav, action and tree-head controls stay clickable at narrow widths`（13 控件全有 onClick） |
| 英文长文案不挤压/不裁切 | **PASS** | 预览 long 变体 3 条断言 |
| 8 个标签溢出时动作区不被挤走 | **PASS** | 预览 tabs8 变体 2 条断言；tester4 `eight tabs stay in the scrollable strip and keep all five actions` |
| 键盘 Tab 顺序（根栏→导航→树头→标签→动作） | **PASS** | tester4 `keyboard focus order is root bar -> nav -> tree head -> editor actions` |
| i18n 373/373 键集一致 | **PASS** | tester4 `zh/en dictionaries stay in sync at 373 keys each` |
| 旧堆叠 header 移除 | **PASS** | 实现方 `v2: the old stacked header row is gone` |

---

## 6. 本轮新增对抗测试（11 条，全部 PASS）

客户端（`scripts/test-client.mjs`，套件 827→838）：

1. `tester 0.18.1: zh/en dictionaries stay in sync at 373 keys each`
2. `tester 0.18.1: closing every tab disables save/run/test while the terminal stays enabled`
3. `tester 0.18.1: opening a Python file re-enables save/run/test`
4. `tester 0.18.1: the four navigation cells keep a single aria-pressed selection`
5. `tester 0.18.1: the root menu and the action menu exclude each other`
6. `tester 0.18.1: a bottom-right action menu clamps to the 640x480 viewport`
7. `tester 0.18.1: eight tabs stay in the scrollable strip and keep all five actions`
8. `tester 0.18.1: keyboard focus order is root bar -> nav -> tree head -> editor actions`
9. `tester 0.18.1: Escape dismisses a stacked action menu before the search overlay`
10. `tester 0.18.1: nav, action and tree-head controls stay clickable at narrow widths`
11. `tester 0.18.1: tree-head refresh/collapse/new-file/new-folder icons perform their actions`

预览工具（`scripts/preview-ui.mjs`，76 条断言）覆盖 320/360/380/420 四档宽度、英文长文案（320）、8 标签（360）、图标（SVG 数量/16×16/aria-hidden/focusable）、无 `⟳/⌨` 残留、根栏无可见标签、菜单/动作区边界、窄栏计算样式契约。

---

## 7. 缺陷

**未发现 FAIL 级缺陷。** 仅记录非阻塞观察：

- **O-1（预期差异，非缺陷）**：结构同构旧 CSS 对照（baseline-v2，0.18.0 CSS）有 9 条预期失败（320/360 动作 62px、导航 13.3px、标签 min-width auto、380/420 动作 62px、英文长文案动作 62px）——这正是本轮新增 `.dsh-ce-actions`/`.dsh-ce-nav-label`/`@media (max-width:360px)` 组件的必要性证明，重构后全部 PASS。
- **O-2**：tabs8 的 360px 截图与默认截图像素一致（`--hide-scrollbars` 下多出的 5 个标签在滚动区外，视觉不可见）；8 标签能力由指标断言证明，不影响结论。
- **O-3**：预览工具中的 SVG path 为代表形状（非源码字节级复制）；真实 DOM 的 `ceIcon` 输出由客户端 harness 直接断言（16×16、aria-hidden、stroke/fill、X/chevron 等），两者互补。
- **O-4**：结构同构 baseline-v2 仅用于 CSS 公平对照，不替代冻结 `ui-preview-baseline-*`（后者是 0.18.0 旧 mock 的历史快照，按 Lead 要求未覆盖）。

---

## 8. 盲区

1. **无真实 Electron**：截图来自 Chrome headless + 主题 token fallback，未在真实 DSH 侧栏/深色主题/系统缩放下验证（颜色、字体渲染、HiDPI）。
2. **无像素级视觉回归基线**：本轮是结构级指标 + 人工看截图；未引入 pixel diff 阈值。
3. **交互状态截图有限**：只静态渲染代表性结构；菜单打开态、浮层叠加态由 DOM 断言而非截图覆盖。
4. **i18n 布局**：英文长文案只测导航标签/根输入/树标题/标签名；未覆盖全部 373 个键在 320px 的换行情况（仅抽样）。
5. **窄栏下真实滚动/触控**：Chrome 桌面滚动条被隐藏，未验证 Windows 经典滚动条占用宽度对 320px 的二次挤压。

---

## 9. 复现

```powershell
cd D:\workspace_ai\dsh-test\dsh-code-editor
node scripts/check-files.mjs
node scripts/verify.mjs
node scripts/test-client.mjs
node scripts/test-host-entry.mjs
node scripts/verify-live.mjs http://127.0.0.1:58882
# UI 预览（4 档宽度 + 2 变体 + 指标 + 截图）
node scripts/preview-ui.mjs --worktree --label refactor --strict
# 结构同构旧 CSS 对照（0.18.0 提交，不覆盖 baseline/iconpass）
node scripts/preview-ui.mjs --rev HEAD --label baseline-v2 --widths 320,360,380,420
```

原始输出：`docs/qa/logs-0.18.1/`（check-files / verify / test-client / test-host-entry / verify-live / preview-refactor / preview-baseline-v2）。

---

## 10. 任务板与发布结论

- task-51：**completed**（本报告生成后标记）。
- **0.18.1 UI 重构验收通过，可发布**；四套件 7/355/**838**/7、39 路由、live 38/38、i18n 373/373、预览 76/76 断言 PASS、0 FAIL。无源码改动、无 commit；未覆盖 `baseline`/`iconpass` 产物。

# dsh-code-editor

在 DeepSeek Harness Web 的**右侧栏**里打开一个类似 VS Code 的代码编辑器：浏览当前会话的工作区、多标签打开文件、语法高亮编辑，并直接保存回磁盘。

## 功能

- **右侧栏标签页**：在右侧栏的引导页里新增「代码编辑器」卡片，点击即打开；标签页在切换会话/面板时保留（`keepMounted`）。
- **文件树**：按目录懒加载，目录优先排序，点击文件名打开；可刷新。
- **多标签编辑器**：标签显示文件名、未保存圆点、关闭按钮；关闭有未保存内容时二次确认。右键标签打开菜单：关闭 / 关闭其他 / 关闭右侧标签页 / 关闭已保存 / 全部关闭、复制路径 / 相对路径 / 痕迹导航路径、**在文件资源管理器中显示**、重新打开编辑器的方式、复制为聊天引用（`@相对路径`）、**将文件添加到对话**（把 `@相对路径` 直接插入当前会话输入框；路径含空格时用 `@"..."`）。
- **Git 增强（0.17.1/0.18.0）**：差异浮层支持 **hunk 内行级暂存**（勾选 `+`/`-` 行后「暂存选中行 / 取消暂存选中行」）；历史页签支持**提交搜索**（`/git/log` 的 `grep`，300ms 去抖，可叠加本地 shortHash/作者过滤）；路径含双引号等特殊字符时 mention 改为复制回退，避免歧义。
- **工作区搜索尊重 .gitignore**：仓库内默认只搜索「已跟踪 + 未忽略的未跟踪文件」（`git ls-files --exclude-standard`），搜索面板可取消勾选以包含被忽略文件；非仓库仍按原遍历。
- **回收站（工作区本地）**：文件树删除改为**移到回收站**（`<root>/.ce-trash/`，可在插件内恢复），树工具栏/右键「回收站…」查看列表、恢复、彻底删除、清空；`.ce-trash` 不出现在文件树与搜索结果中。
- **多仓库扫描**：打开源代码管理自动扫描工作区（含子目录，深度 ≤4，跳过 node_modules/dist/.venv 等），列出仓库名/分支/ahead-behind/变更数；多仓库用选择器切换并记忆，0 仓库可一键「初始化仓库」。
- **源代码管理（Git）**：工具栏「源代码管理」打开文件级 Git 面板——当前分支与 ↑ahead ↓behind、已暂存/更改两组、行内状态字母（M/A/D/R/?/U）、暂存/取消暂存/放弃更改（确认框）/查看差异（unified diff，+/-/@@ 着色、超大截断提示）、提交信息与「提交」「全部暂存并提交」、全部暂存/取消暂存/刷新、SSE 变化自动刷新；非 Git 仓库与 git 未安装有明确空态。不做网络与分支操作（见「已知限制」）。
- **差异放大与分栏对比**：差异窗口右上角「放大查看」把 diff 铺到整个浏览器窗口（`document.body` 传送门，不受侧栏宽度限制），再点「还原窗口」收起，`Esc` 同样只收起不关面板；放大后的窗口**按住标题栏可拖动位置**、**拖动右下角可自由缩放大小**（最小 360×220，最大不超过视口），并可用 `Ctrl/⌘ + 滚轮` 或 `A−`/`A+` 缩放字号（10–22px，默认 12.5px）；放大后可选「分栏对比」（左右双栏、旧/新行号，删行与增行配对，类似 VS Code 的 side-by-side）与「统一视图」。新增/删除行用**红绿底色 + 左侧色条 + ± 符号**三重区分，不依赖文字颜色；分栏时两侧各自着色、对不齐的空位显示灰底。改动区差异与「历史」页签里的提交 diff 都支持。
- **文件树右键菜单**：在文件/目录行上右键可「打开 / 展开或折叠 / 在文件资源管理器中显示 / 复制相对路径 / 重命名 / 删除」，目录额外提供「新建文件… / 新建文件夹…」；与标签右键菜单、编辑器选区菜单互斥，菜单打开时 F5/Ctrl+S 不穿透。
- **查看方式下拉菜单**（类似 vs Code 的 Reopen Editor With / Markdown 预览）：活动标签上的 `⌄` 打开菜单，可在「代码编辑器 / Markdown 编辑器 / 文本编辑器 / Markdown 预览」之间切换；Markdown 文件提供渲染预览，非 Markdown 文件只提供两种编辑模式。选择会按文件记住。
- **PDF 阅读器（0.20.0）**：`.pdf` 不再走文本接口（二进制会被 415 拒绝），而是进入「PDF 阅读器」查看方式，用随插件打包的 pdf.js（`vendor/`，Apache-2.0，不走 CDN）逐页渲染到画布：连续滚动翻页、`‹ / ›` 上下页、`− / +` 缩放（40%–400%）、「适合宽度」、`Ctrl + 滚轮` 缩放，工具栏实时显示页码与缩放比例；页面按可视区域懒渲染，大文档也不一次性解码全部页。加载失败时显示错误原因并提供「在新标签页打开」回退（Electron 自带的 Chrome PDF 插件默认关闭，所以不能依赖 `<iframe>`）。
- **更多格式的查看方式（0.21.0）**：双击即用对应的查看器打开，不再落到文本编辑器报二进制错误——
  - **表格**（`csv`/`tsv`）：浏览器内按 RFC 4180 解析（引号、转义引号、CRLF），自动猜分隔符（`,`/Tab/`;`）、可切换「首行作表头」，粘性表头 + 斑马纹，超过 1500 行 × 60 列只渲染前段并提示；仍可切回代码/文本编辑。
  - **Excel**（`xlsx`/`xlsm`/`xls`）：用随包携带的 SheetJS 0.18.5（Apache-2.0）解析，多工作表用标签切换，日期/数字按单元格格式显示，同样走共享表格网格。
  - **网页**（`html`/`htm`）：以 `sandbox` iframe 预览（脚本可选开关、可重新加载）；宿主对 `/raw` 的 HTML/SVG 响应同时下发 `Content-Security-Policy: sandbox`，即使「在新标签页打开」也是不透明源，读不到 DSH 的接口权限。
  - **媒体**（`mp4`/`webm`/`mov`/`mp3`/`wav`/`m4a` 等）：原生 `<video>`/`<audio>` 播放器，依赖 `/raw` 的 Range 支持，可拖动进度。
  - **图片**（`png`/`jpg`/`gif`/`webp`/`avif`/`bmp`/`ico`/`svg`）：棋盘底、适应窗口 / 实际大小切换。
- **语法高亮**：JS/TS、JSON、CSS、HTML/XML/SVG、Markdown、Python/Shell/YAML、SQL、Go/Rust/Java/C、diff 等按扩展名识别。
- **编辑体验**：行号栏、Tab/Shift+Tab 缩进、回车自动缩进、`{`/`(` 后自动补一层缩进，状态栏显示行列号、编码、换行符。高亮层与输入层强制同字体/同行高/同盒模型、关闭连字、隐藏 textarea 占位滚动条，并在文本/标签变化后主动同步滚动位置（详见「已知限制」里的对齐说明）。
- **面板内对话框**：新建/重命名/删除确认/手输解释器路径都用面板内模态输入框（Enter 提交、Esc/取消、点遮罩关闭），不依赖 Electron 不支持的 `window.prompt`；对话框打开时编辑器快捷键不穿透。
- **保存**：`Ctrl/Cmd+S` 或工具栏按钮；写入是原子的（临时文件 + rename），并用打开时的 mtime 做冲突检测——磁盘上已被改过就提示「重新加载 / 强制保存」。
- **快速打开**：`Ctrl/Cmd+P` 按文件名搜索（有界的目录遍历，跳过 `node_modules`、`.git` 等）。
- **工作区根目录**：默认当前会话的 `cwd`，可手动输入其他绝对路径切换。
- **新建文件/文件夹**：工具栏「＋ 新建文件」「⊞ 新建文件夹」（相对工作区路径）或文件树行的「＋/⊞」（相对当前目录）；支持 `a/b` 逐段创建，创建文件后自动打开。
- **重命名/删除**：文件树行 hover 出现「✎ 重命名」「✕ 删除」；重命名只改文件名并同步已打开标签，删除二次确认（非空目录再确认递归）后关闭相关标签。
- **文件内查找替换**：标签栏右侧放大镜按钮或 `Ctrl/Cmd+F` 打开查找条（再点一次收起），`Ctrl/Cmd+H` 直接聚焦替换；**代码里高亮所有匹配、当前匹配加描边**；计数 `3/12`、上一个/下一个（`F3`/`Shift+F3`）、Aa 大小写、W 整词、`.*` 正则、替换/全部替换、Esc 关闭。
- **把选中内容添加到对话**：在编辑器里选中一段文本 → 右键 →「将内容添加到对话」，会把「文件路径 + 行号范围 + 带语言围栏的选中内容」通过 DSH 的 `inputActions.insertQuote` 插入当前会话输入框（无会话或插入被拒时自动复制到剪贴板并提示）。右键菜单同时保留标准编辑项：撤销 / 重做 / 剪切 / 复制 / 粘贴 / 全选（无选区时剪切、复制、添加到对话置灰）。
- **工作区搜索**：`Ctrl/Cmd+Shift+F` 或工具栏「搜索」——同时搜**文件名**（「文件名匹配 (N)」分组，点击直接打开文件）与**文本内容**（按文件分组列出 `路径:行 文本`，点击跳到行列）；文件名最多显示 50 条并提示剩余，内容支持 Aa/W 开关与截断提示；任一来源失败不影响另一个。
- **跟随打开（类似 VS Code Agent）**：Host 监听工作区变化并通过 SSE 推送；外部/会话改动文件时，编辑器自动打开新文件、刷新未修改的标签，正在编辑的标签则标记冲突并可一键看差异。开启跟随后，**在文件树里点文件会把它的标签放到标签栏最左边**（已打开的文件移到最左、不重复）；**点击标签栏的文件会自动展开文件树的祖先目录、选中并滚动到该文件**。
- **差异审阅**：磁盘版本与本地修改做行级 diff（+ / − 着色、行号），可直接「使用磁盘版本」或「保留我的修改」。
- **运行 Python**：工具栏 `▶ 运行`（`F5`）执行当前 `.py`，输出**流式**进入面板，运行中可点「停止」；`🧪 运行测试`（`Shift+F5`）打开测试列表，可单个运行或运行全部。
- **Python 环境选择**：状态栏 `🐍 3.12.10` 打开「选择 Python 环境」，按来源分组：工作区环境（推荐）/ Conda 环境 / uv 管理的 Python / 全局安装 / Microsoft Store，每项显示名称、版本、路径与来源标记；可切换、手输路径或一键创建 `.venv`。Conda 环境从 `~/.conda/environments.txt`、`CONDA_PREFIX` 与各磁盘的 anaconda/miniconda 安装目录发现，uv 从 `%APPDATA%\uv\python` 发现。**运行/测试默认使用这里选中的解释器**；`launch.json` 配置里的 `python` 字段可以为单个配置固定另一个解释器，「运行配置」菜单右侧也能直接切换。
- **选中环境一眼可见**：状态栏常驻 `🐍 环境名 版本`（虚拟环境/conda/uv 用不同颜色的图标，悬停显示完整路径），「运行配置」菜单右侧实时显示当前环境（名称 + 版本），输出面板标题栏显示**本次实际使用的解释器**（含 `launch.json` 里 `python` 固定的情况）；切换后弹出「已选用：xxx（Python x.y.z）」提示。
- **测试发现**：用 Python `ast` 解析当前文件的 `test*` 函数/方法，列出名称与行号；pytest 可用时用 pytest，否则回退 `unittest`。
- **ruff 诊断**：停止输入 700ms 后自动检查当前缓冲区，工具栏「问题」按钮显示数量，面板列出 `code · 行号 · 消息`，点击跳到对应行；ruff 由插件自带的工具环境提供。
- **快速修复**：有可修复项时「问题」面板出现「修复全部」，每行也有「修复」；两者都会应用 ruff 的**整文件安全修复**（不是只改那一行），随后重新检查（结果进入缓冲区，未保存）。
- **运行配置**：工具栏「运行配置 ⌄」读取 `.vscode/launch.json` 里的 `python` / `debugpy` 配置（`program`、`args`、`env`、`cwd`、`python` 解释器，支持 `${workspaceFolder}`/`${file}`/`${env:NAME}`），可一键按配置运行；配置里的 `python` 会覆盖当前选中的解释器。没有配置时可「编辑运行参数…」保存参数与环境变量（按文件记忆）。
- **格式化**：工具栏「格式化」用 `ruff format` 重排当前缓冲区（不直接落盘，保存后生效）。
- **语法检查**：打开/保存 `.py` 后编译校验，出错时在编辑器顶部显示「第 N 行：消息」。
- **输出面板**：四个标签「输出 / 测试 / 问题 / 终端」，显示命令行、退出码、耗时与 stderr，失败行标红；面板顶部有 4px 拖拽把手，可上下拖动调高度（120px ~ 编辑器高度 70%）、双击恢复默认 240px、`↑/↓` 键盘微调、`Home` 重置，高度记在 `localStorage`。
- **状态栏面板开关**：状态栏最右侧常驻「输出面板 ▾ / ▴」按钮，点击显示/隐藏底部输出面板，展开时用品牌色高亮；已关再开恢复上次停留的标签；`aria-pressed` 与 `title` 随开合切换。
- **终端**：面板内「终端」标签，输入命令按 Enter 执行（`cmd.exe /c`），输出流式显示、可停止；内置 `clear` / `cd`（限制在工作区内）/ `pwd` / `help`；`↑/↓` 翻最近 50 条历史；UTF-8 输出、ANSI 转义剥离为纯文本。**不是真 PTY**：每条命令是独立进程，不支持交互式 stdin / 全屏 TUI / 持久 shell 状态（详见「已知限制」）。
- **界面风格**：按 VS Code 的排版与尺寸定制——UI 用 Segoe UI 13px、代码用 Consolas 14px/21px 行高、35px 高的标签栏（带文件图标与顶部强调线）、22px 状态栏、22px 文件树行高与 8px 缩进、细滚动条；颜色仍用 DSH 主题变量，深浅色随宿主。
- **命令面板**：`Ctrl/Cmd+Shift+P` 打开，输入过滤、`↑`/`↓` 选择、`Enter` 执行、`Esc` 关闭；命令覆盖保存、运行、运行测试、格式化、快速修复、问题、大纲、转到定义、选择解释器、运行配置、跟随开关、新建文件、刷新文件树、关闭标签、切换查看方式、切换保存时格式化。没有活动标签时相关命令自动禁用。
- **符号大纲**：工具栏「大纲」显示当前 Python 文件的类/函数/方法（AST 解析，缩进反映嵌套层级，带行号），点击跳到对应行；打开面板并停止输入 500ms 后自动刷新，未保存的缓冲区也参与解析。
- **转到定义**：`F12` 或命令面板「转到定义」，取光标处标识符；先查当前文件，再在根目录做有界扫描（≤2000 个 `.py`、跳过 `.venv`/`node_modules` 等），命中后同文件跳转或跨文件打开并定位。
- **保存时格式化**：设置项 `formatOnSave`（命令面板「切换保存时格式化」），开启后保存 `.py` 先 `ruff format` 再落盘；ruff 不可用或格式化失败时**不阻断保存**，只提示警告。

## 安装

```bash
git clone https://github.com/liqiangai/dsh-code-editor.git
```

在 DSH 会话里让 Agent 安装这个本地目录：

```
plugin_manager  action: install_bundle  target: <克隆目录的绝对路径>
```

安装返回 `application: applied`（或 `restart-required` 时重启 DSH）后，打开右侧栏（会话右上角的侧栏按钮，或 `Ctrl/Cmd+Shift+B`）→ 在引导页点「代码编辑器」。刚安装完看不到时先刷新页面。

卸载：`plugin_manager` 的 `remove_bundle`，`target` 传 `dsh-code-editor`。

## 使用

1. 右侧栏引导页 → 「代码编辑器」。
2. 文件树默认是当前会话的工作目录；顶部可切换成其他绝对路径。
3. 点文件打开标签；`Ctrl/Cmd+S` 保存，`Ctrl/Cmd+P` 快速打开。
4. 活动标签上的 `⌄` 切换查看方式：Markdown 编辑器 / 文本编辑器 / Markdown 预览（预览仅 Markdown 文件提供）。
5. 打开 `.py` 后点 `▶ 运行` 或按 `F5`；点 `🧪 运行测试` 或按 `Shift+F5` 打开测试列表，单个运行或「运行全部」。
6. 「运行配置 ⌄」顶部显示当前运行解释器（点它直接换环境），下面列出 `.vscode/launch.json` 里的 Python 配置与「直接运行（当前文件）」；运行参数请在 `launch.json` 里配置。
7. 点状态栏的 `🐍 版本号` 切换解释器：列表按工作区 / Conda / uv / 全局 / Store 分组；底部可「输入解释器路径…」「创建 .venv 虚拟环境」。
8. 顶部「跟随打开：开/关」控制改动自动打开；冲突横幅里的「查看差异」进入行级差异视图。
9. `Ctrl/Cmd+Shift+P` 打开命令面板；`F12` 转到定义；工具栏「大纲」查看当前 Python 文件符号。
10. 文件树行 hover 可用「＋ / ⊞ / ✎ / ✕」新建文件/文件夹、重命名、删除；`Ctrl/Cmd+F` 查找、`Ctrl/Cmd+H` 替换、`Ctrl/Cmd+Shift+F` 工作区搜索。

### 运行/测试行为

- 解释器：`/envs` 探测并缓存 60 秒；设置里固定的路径优先，其次工作区 venv、PATH、`%LOCALAPPDATA%\Programs\Python\Python3*`、`C:\Python3*`、miniconda/anaconda，跳过 Microsoft Store 的 `WindowsApps` 别名（会拉起商店）。
- 创建 `.venv`：用当前解释器执行 `python -m venv .venv`，完成后自动写入设置并刷新列表。
- 运行前若标签有未保存修改会先保存，保证跑的是磁盘上的内容。
- 测试：pytest 可用时用 `python -m pytest -q <file>` / `<file>::<Class>::<test>`；否则 `python -m unittest`（单测用 `module.Class.test`）；两者都不可用时给出 `pytest-missing` 提示。
- 单次运行 120 秒上限（`/config` 的 `timeoutMs`），超时会结束子进程；输出上限 512 KB。
- 输出不进入 DSH 终端面板，而是在编辑器内输出面板显示；这是有意的取舍（不占用 Session 终端，也不影响 Agent 的终端状态）。
- ruff 不装进系统 Python：插件在 `~/.dsh/plugin-data/dsh-code-editor/tools/ruff-venv` 维护独立工具环境（探测顺序：该 venv → PATH `ruff` → `<python> -m ruff`）。诊断与修复都走 stdin，未保存的缓冲区也会被检查。
- 运行配置只读取 `.vscode/launch.json` 中 `type` 为 `python`/`debugpy` 的条目，取 `program`/`args`/`env`/`cwd`；`preLaunchTask`、`justMyCode`、`console` 等调试专用字段不生效。

## 使用的 DSH 扩展点

| 半边 | 内容 |
| --- | --- |
| Host | `index.js` + `lib/*`：`webServer` 上的同源文件接口（`/plugins/dsh-code-editor/*`）、Python 子进程执行、SSE 文件变化流 |
| Client | `client.js`：`ctx.sidebarRightTabs.register({ id, kind, title, guide, keepMounted })` 注册标签类型，`sidebar.right.pane.tab` / `sidebar.right.pane.tab.title` 键控槽位挂载面板与标签标题，`EventSource` 订阅变化流 |

浏览器半不依赖任何 `@deepseek-ai/*` 包，只用 `react` 与浏览器 API，无构建步骤；样式只使用 `--dsw-alias-*` 主题变量，深浅色随宿主。

## 本机 HTTP 接口

前缀 `/plugins/dsh-code-editor`，全部要求显式的绝对路径 `root`，路径被限制在 root 内（拒绝 `..`；写入/读取按 realpath 校验包含关系；目录遍历与搜索不跟随符号链接，删除只删链接本身）。

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/info?root=` | 校验 root，返回 `defaultRoot`、单文件上限 |
| GET | `/tree?root=&path=` | 列一层目录（目录优先，最多 2000 条） |
| GET | `/file?root=&path=` | 读取文本文件（≤2 MB；二进制/超大返回明确错误码） |
| GET/HEAD | `/raw?root=&path=` | 原始字节（PDF/图片/表格/Excel/HTML/音视频）：按扩展名给 content-type、`Content-Disposition: inline`、`Accept-Ranges: bytes`；支持单段 `Range` 返回 206 + `Content-Range`，越界 416，超大（>256 MB）413；HTML/SVG 额外带 `Content-Security-Policy: sandbox`；仍做 `..`/realpath 包含校验 |
| GET/HEAD | `/vendor/pdf.min.js`、`/vendor/pdf.worker.min.js`、`/vendor/xlsx.full.min.js` | 插件自带的 pdf.js、PDF worker 与 SheetJS（`text/javascript`，同源加载） |
| POST | `/file` | `{ root, path, text, expectedMtimeMs, create }` 原子保存，mtime 不匹配返回 409 `stale` |
| GET | `/search?root=&q=` | 有界遍历的快速打开（最多 8000 个文件） |
| POST | `/grep` | `{ root, q, caseSensitive?, wholeWord? }` 工作区搜索，返回 `{ results, truncated, scanned }` |
| POST | `/mkdir` | `{ root, path }` 新建文件夹（支持 `a/b` 逐段创建）；已存在 409 `exists` |
| POST | `/rename` | `{ root, from, to }` 重命名/移动（都在 root 内）；`from === to` 返回 `unchanged` |
| POST | `/delete` | `{ root, path, recursive? }` 删除；非空目录未带 `recursive` 返回 409 `not-empty` |
| GET | `/git/status?root=` | Git 状态：分支/ahead/behind、已暂存与工作区更改（含 untracked/rename/conflict）；非仓库返回 `{repo:false}` |
| POST | `/git/diff` | `{ root, path, staged? }` 返回 unified diff（200 KB 截断标记） |
| POST | `/git/stage` / `/git/unstage` | `{ root, paths }` 暂存/取消暂存（文件级） |
| POST | `/git/discard` | `{ root, paths }` 放弃已跟踪未暂存修改；untracked/已暂存 400 `discard-refused` |
| POST | `/git/commit` | `{ root, message, stageAll? }` 提交；空消息/无暂存/缺身份分别 400 |
| POST | `/git/stage-hunks` | `{ root, path, hunks: number[], reverse? }` 按 hunk 暂存/取消暂存（`git apply --cached --recount`） |
| GET | `/git/conflict?root=&path=` | 冲突文件的 base/ours/theirs 三份内容（200 KB 截断，二进制/缺失为 null） |
| POST | `/git/resolve` | `{ root, path, side: "ours"\|"theirs" }` 整文件选用一侧并 `git add` 标记已解决 |
| GET | `/git/log?root=&limit=&offset=&path=` | 提交历史（hash/短 hash/作者/时间/标题/refs）与 `hasMore` |
| GET | `/git/show?root=&hash=&path=` | 不带 path 返回提交文件列表（含 rename oldPath）；带 path 返回该文件在该提交的 diff |
| POST | `/trash` | `{ root, path }` 移到工作区回收站 `\<root\>/.ce-trash/`，返回 id/originalPath |
| GET | `/trash?root=` | 回收站条目列表（名称/原路径/删除时间/大小/类型） |
| POST | `/trash/restore` | `{ root, id }` 恢复到原路径；原路径已存在 409 |
| POST | `/trash/purge` | `{ root, id? }` 彻底删除单条或清空 |
| POST | `/reveal` | `{ root, path, dryRun? }` 在系统资源管理器里打开并选中文件/打开目录（Windows `explorer.exe /select,`、macOS `open -R`、Linux `xdg-open` 父目录）；路径限制在工作区内；`dryRun` 仅供测试/探针，只返回命令不启动 |
| GET/POST | `/config` | 读取/写入 `{ interpreter, followChanges, timeoutMs }`，附探测到的解释器与版本 |
| GET/POST | `/envs` | GET 列出探测到的解释器（含版本/种类/作用域）；POST `{ root, name }` 创建 `.venv` 并选中 |
| POST | `/run` | `{ root, path, mode: "file"\|"test" }` 或 `{ testId }` 执行 Python/单个测试；可选 `args`/`env`/`program`/`cwd` 覆盖运行参数，返回 `code/stdout/stderr/durationMs/commandLine` |
| POST | `/run/stream` | NDJSON 流：`{"type":"stdout","text"}`…最后 `{"type":"done","code",...}`；客户端断开即结束进程 |
| POST | `/terminal/stream` | NDJSON 流：`{"type":"start","cwd"}` → `stdout`/`stderr` → `{"type":"done","code","durationMs"}`；cwd 必须 realpath 在工作区内（越界 403、缺失 400），命令 1..4000 字符；客户端断开即终止子进程。**以 Host 用户权限执行任意命令** |
| POST | `/tests/run-all` | `{ root, path, interpreter? }` 串行运行当前文件所有测试（≤50），返回 `{ results:[{id,passed,code,error,durationMs,stdout,stderr}], summary }`；无 pytest 时普通 `test_*` 返回 `pytest-missing`，0 用例返回 `no-tests-run`（都不会假报通过） |
| GET | `/tests?root=&path=` | 用 `ast` 列出文件内的 `test*` 函数/方法（名称、行号） |
| POST | `/check` | `{ root, path }` 编译校验，返回 `{ ok, line, message }` |
| POST | `/lint` | `{ root, path, text }` 用 ruff 检查缓冲区，返回 `{ available, diagnostics, version }` |
| POST | `/quickfix` | `{ root, path, text }` 应用 ruff 安全修复，返回 `{ ok, text, changed, fixedCount, diagnostics }` |
| POST | `/format` | `{ root, path, text }` 用 `ruff format` 返回格式化后的文本（不写盘） |
| POST | `/symbols` | `{ root, path, text? }` 用 Python AST 返回 `[{name, qualified, kind, line, column, endLine, depth}]` |
| POST | `/definition` | `{ root, path, name }` 查找定义：先当前文件，再有界扫描工作区，返回 `{ found, path, line, column, scope }` |
| GET | `/launch?root=&path=` | 解析 `.vscode/launch.json`（JSONC），返回 `python`/`debugpy` 配置的 `program`/`args`/`env`/`cwd`/`python` |
| GET | `/watch?root=` | SSE：`data: {"path","kind","at"}`，跳过 `node_modules`/`.git`/`.venv` 等，120ms 去抖 + 20s 心跳 |

错误码：`outside-root`、`root-protected`、`not-found`、`not-directory`、`not-file`、`binary`、`too-large`、`stale`、`invalid-root`、`read-failed`、`write-failed`、`invalid-request`、`network`、`not-python`、`busy`、`no-interpreter`、`pytest-missing`、`env-exists`、`env-create-failed`、`exists`、`not-empty`。
带 `Origin` 头的跨站 POST 会被拒绝，第三方网页无法借这个接口改写你的文件或执行代码。

## Python Extension Pack 对照

| VS Code / Python 扩展功能 | 本插件 | 说明 |
| --- | --- | --- |
| Select Interpreter（状态栏切换） | ✅ | `/envs` 探测工作区 venv、Conda（`~/.conda/environments.txt` + 各磁盘安装）、uv、全局与 PATH，按来源分组 |
| Create Environment（venv） | ✅ | `python -m venv .venv` 后自动选中 |
| Run Python File | ✅ | `python -u <file>`，先保存，输出面板 |
| Test Explorer（pytest / unittest） | ⚠️ 部分 | `ast` 发现当前文件的测试；pytest 可用时用 pytest；**没有 pytest 时** `unittest.TestCase` 走 unittest、普通 `test_*` 函数走**内置回退 runner**（`importlib` 加载 → 逐个调用 → PASS/FAIL），用到 `import pytest`/fixture/parametrize 的文件仍如实报 `pytest-missing`；0 用例报 `no-tests-run`（不假通过）；「运行全部」有逐测 ✓/✗。没有测试树/coverage/debug |
| Syntax diagnostics | ⚠️ 部分 | 编译级语法检查（`compile`）+ ruff 诊断，没有 Pylance 类型检查 |
| IntelliSense / Pylance | ❌ | 需要 LSP 服务与 Pylance 二进制，未移植 |
| Debug（debugpy + DAP） | ❌ | 需要 DAP 会话与调试 UI，未移植 |
| Jupyter / 交互窗口 | ❌ | 未移植 |
| Formatting / Linting（ruff） | ✅ | 插件自带 ruff 工具环境；检查缓冲区、格式化不落盘 |
| Quick Fix（ruff --fix） | ✅ | 问题面板「修复全部」/ 每行「修复」，都应用整文件的 ruff 安全修复 |
| Command Palette | ✅ | `Ctrl/Cmd+Shift+P`，16 条命令，支持过滤与键盘操作 |
| Outline / Go to Definition | ⚠️ 近似 | AST + 文本扫描（同文件优先，再扫工作区）；没有类型解析，跨包/别名跳转可能不到 |
| Explorer 新建/重命名/删除 | ✅ | 新建文件夹（含 `a/b`）、重命名（仅 basename）、删除（非空目录需递归确认）；**不进回收站、不可撤销** |
| Find / Replace（`Ctrl+F` / `Ctrl+H`） | ✅ | 大小写/整词/正则、上一个/下一个（`F3`）、替换/全部替换；无全量匹配染色 |
| Search in Files（`Ctrl+Shift+F`） | ✅ | 字面量 + 大小写/整词、按文件分组、点击跳转；不读 `.gitignore`、不跟随 symlink、整包返回 |
| Format on save | ✅ | `formatOnSave` 设置 + 命令面板切换；失败不阻断保存 |
| Run Configuration（launch.json） | ⚠️ 部分 | 读取 `program`/`args`/`env`/`cwd` 并运行，不附加调试器 |
| Install packages / requirements | ❌ | 未移植（避免擅自改环境） |

## 设计来源：VS Code 的对应实现

用 REA 对**本机安装的 VS Code** 取了证，而不是凭印象设计：

- `Code.exe`（Electron 43 系，`sha256:163a7899…`）的 fuse 状态：`RunAsNode`、`EnableNodeOptionsEnvironmentVariable`、`EnableNodeCliInspectArguments` 开启，`EnableEmbeddedAsarIntegrityValidation` 与 `OnlyLoadAppFromAsar` 关闭——说明它允许 `ELECTRON_RUN_AS_NODE` 方式加载内部脚本，可用同一套 Electron 运行时读它的 `resources/app` 代码。
- 官方 Python 扩展（`ms-python.python-2026.10.0`，`out/client/extension.js`，2.3 MB）里，运行当前文件对应命令 **`python.execInTerminal`**（另有 `-icon` 变体），实现是「解析解释器 → 组装 shell 命令 → 在终端 `sendText` → `sleep(500)` 后再检查命令是否返回」；测试走 VS Code 的 `testing` API（`tests.createTestController`），配置项为 `python.testing.{pytestEnabled,pytestArgs,pytestPath,unittestEnabled}`；解释器选择走 `python.setInterpreter` 与 `python-envs` 的环境列表。
- 打开文件的语义来自安装包内的 `vscode.d.ts`：`window.showTextDocument(document, { viewColumn, preserveFocus, preview, selection })`——`preserveFocus` 决定「后台打开」，`viewColumn` 决定落点。本插件照此实现：跟随打开不抢焦点，冲突时保留原标签内容并可对比。

没有直接照搬的部分：VS Code 把运行结果放进集成终端；本插件把输出放进编辑器内输出面板（不占用 DSH 的 Session 终端，也不干扰 Agent 的终端状态）。整份 VS Code workbench（25 MB）没有做全量逆向，只对扩展与 API 语义取证。

可迁移功能的完整盘点（含证据、可行性、工作量与优先级）见 [docs/rea/feature-inventory.md](docs/rea/feature-inventory.md)。

### 界面风格（VS Code-like）

按 VS Code 的排版与几何尺寸实现，不照搬它的固定配色：

| 项目 | 取值 |
| --- | --- |
| UI 字体 | `"Segoe UI", "Segoe UI Variable Text", -apple-system, …` 13px |
| 代码字体 | `Consolas, "Cascadia Code", "Fira Code", ui-monospace` 14px / 21px 行高 |
| 标签栏 | 35px 高、右侧 1px 分隔、活动标签顶部 1px 强调线、带文件图标 |
| 状态栏 | 22px 高、12px 字、左侧解释器与路径、右侧行列/缩进/编码/换行/语言 |
| 文件树 | 22px 行高、每级 8px 缩进、16px 折叠箭头、选中行 2px 左侧强调条 |
| 输入/按钮 | 26px / 24px 高，2px 圆角，聚焦时 1px 强调色描边 |
| 菜单与命令面板 | 4px 圆角、24px 行高、轻阴影 |
| 滚动条 | 10px、透明轨道、悬停加深 |

颜色全部映射到 `--dsw-alias-*` 主题变量，所以深色/浅色都会跟随 DSH；如果你要的是 VS Code **Dark+ 的精确取色**（如状态栏蓝 `#007acc`），那需要单独一套主题覆盖，告诉我我再加开关。


## 验证

```bash
node scripts/check-files.mjs                # 7 项：无 BOM / JSON 可解析 / manifest / 客户端入口
node scripts/verify.mjs                     # 399 项：文件接口/操作 + 配置 + 执行/流 + 环境（含手输解释器即时生效）/测试（含回退 runner）/语法/ruff/quickfix/launch/symbols/definition/grep/tests-run-all/terminal + SSE
node scripts/test-client.mjs                # 908 项：无头渲染（注册/树/编辑/对齐/高亮/查看方式/运行/跟随/差异/环境/测试/语法/诊断/格式化/运行配置/修复/命令面板/大纲/F12/保存时格式化/树操作/工具栏/查找/搜索（文件+内容）/对话框/刷新/SSE/标签右键菜单/回退 runner/终端/面板拖拽）
node scripts/test-host-entry.mjs            # 7 项：按加载器方式跑 apply()，确认 41 条路由注册与释放
node scripts/verify-live.mjs                # 39 项：对运行中的网关做真实读写、执行、环境/测试（含 tests/run-all、回退 runner）/终端 echo 与非零退出码/语法/symbols/definition/mkdir/rename/delete/grep 与变化流
node scripts/preview-ui.mjs                # 无头 Chrome 渲染 320/360/380/420 截图 + 布局指标（--worktree --label refactor --strict）
node docs/qa/probe-0.7.0.mjs                # 39 项对抗探针（0.7.0 批次）
node docs/qa/probe-0.8.0.mjs                # 111 项对抗探针（0.8.0 批次：路径安全/软链接/保留名/grep 上限/查找替换边界）
node docs/qa/probe-0.9.0.mjs                # 107 项独立真实 HTTP 探针（0.9.0 批次：22 条路由、stale/强制写、文件边界、envs、run/stream、tests/run-all、watch）
node docs/qa/probe-0.10.0.mjs               # 30 项终端探针（GBK/UTF-8 混流、越界 cwd、子进程清理、断开杀进程等；23 条路由）
node scripts/verify.mjs http://127.0.0.1:59965   # 附带真实网关探测
```

已在运行中的 DSH 上确认（不是只看安装结果）：

- 右侧栏 body 与 title 两个键控槽位都出现 `dsh-code-editor` 且 active（标签类型与面板已挂载）；
- 真实网关 `/file` 读写、原子保存、`409 stale` 冲突、新建文件、列目录、`403 outside-root` 穿越拒绝全部通过（`scripts/verify-live.mjs`）。
- 真实 Python 3.12.10 上：脚本退出码 3 与 stderr 捕获、`python -m venv .venv` 创建、单测发现与运行、语法错误定位、ruff 诊断/格式化、流式运行、`pytest-missing` 提示、非 `.py` 拒绝、SSE 收到变更。
- 0.5.0 修复了 `package.json` 带 UTF-8 BOM 导致 `Unexpected token '﻿'` 的加载失败，并新增 `scripts/check-files.mjs` 在提交前拦截 BOM/坏 JSON。

**已知限制**：

- **编辑面是「高亮层 + 透明 textarea」实现，超长文件（>160 KB）自动降级为纯文本高亮；不提供多光标、折叠、minimap。**
- **查找/替换**：`Ctrl/Cmd+F`（替换用 `Ctrl/Cmd+H`）、`F3`/`Shift+F3`；支持大小写/整词/正则开关，替换只改缓冲区（需保存），正则替换不展开 `$1`（按字面）。只选中当前匹配，不做全部匹配染色；替换全部没有独立撤销；正则无效时显示提示并计 0/0。
- **工作区搜索**：`Ctrl/Cmd+Shift+F`，文件名（模糊匹配路径，最多 50 条显示）+ 文本内容（字面量 + 大小写/整词开关）两个分组，点击文件打开、点击内容跳行列；内容搜索不解析 `.gitignore`、不跟随符号链接、整包返回（上限 1000 条 / 3000 文件）；文件名搜索不跟随 Aa/W 开关、无子串高亮、无「加载更多」。
- **文件操作**：新建/重命名/删除都在 root 内校验；`..`、Windows 保留名、root 本身一律拒绝；路径不做 trim（尾随空格直接拒绝，避免请求路径与实际路径不一致）。删除是**永久删除**（不进回收站、不可撤销），非空目录必须二次确认；重命名只改文件名，不做拖拽移动；新建/重命名等的输入用面板内模态对话框，不是 VS Code 的行内输入框。
- 保存冲突只比较 mtime；同一时间戳内的外部修改无法检测。
- 高亮层与输入层做了对齐加固（统一字体/连字/盒模型、隐藏占位滚动条、文本变化后同步滚动），真实 Windows Chromium 实测滚动到底部竖直线差 0.50px、空行点击与落字同一行；尚未在真实 Electron 内做像素级回归。
- 文件树在跟随流（SSE）收到变化、或点「刷新」时自动重载已展开目录（保留展开状态），不需要手动折叠再展开。
- 二进制文件（含图片）不提供「预览」查看方式；查看方式菜单目前仅覆盖 Markdown。
- Python 执行使用 Host 的 `child_process`（不是 `ctx.subprocess`），因此不受 DSH 沙箱策略约束；只运行用户明确点击的文件或配置。
- **把选中内容添加到对话**：只在编辑器 textarea 里生效（Markdown 预览态没有该菜单）；v1 不传 `QuoteSummary`（插入的就是 Markdown 原文）；选中文本里的三反引号会原样进入围栏，极端情况下可能破坏围栏结构；CRLF 的 `\r` 会保留在选区文本里（行号仍正确）；剪贴板回退依赖 `navigator.clipboard`，不可用时只提示失败。
- **将文件添加到对话**：插入的是**普通 prompt 文本** mention（`@路径 ` / `@"含空格路径" `），不附带文件内容（模型按 `read` 工具自行读取），是否渲染成可视化 chip 取决于 DSH 输入框；路径内部的 `"` 与 `\` 未转义（极端文件名可能产生歧义）；无会话时回退为复制到剪贴板。
- **在文件资源管理器中显示**：Windows 的 explorer.exe 常以退出码 1 结束（按 spawn 成功判定）；Linux 没有「选中文件」语义，只打开父目录；dryRun 在生产路由也可用（仅同源检查，供测试/探针）；真实窗口弹出未纳入自动化验证。
- **源代码管理是文件级 v1**：只支持暂存/取消暂存/放弃/提交/看差异；**不做** pull/push/fetch、分支切换/合并/变基、reset --hard、冲突合并、hunk 级暂存、提交历史/amend/签名、stash、编辑器 gutter 标记。
- **SCM 增强的限制**：hunk 级暂存基于标准 `--unified=3` diff 重组 patch，上下文漂移/块间依赖时可能 `apply-failed`（有可读提示，无三方重试）；reverse 依据当前暂存区 diff 的序号，应用后会重排；冲突解决是**整文件**选用我方/对方后 `git add`，无三方合并编辑器与逐行选择；历史是线性列表（无 merge 图/parents/按作者过滤），日期「本周」按最近 7 天计算，展开与折叠状态只在内存；历史 diff 只读、无 hunk 操作；二进制无专门提示。
- **多仓库扫描限制**：只扫描当前 root（深度 ≤4、3000 目录/50 仓库预算），不做后台/增量扫描，新增仓库需手动重扫；`git init` 不自动首次提交（Windows 默认分支 `master`）；子模块按独立仓库显示，不展开子模块树；`repo` 参数只接受 root 内的相对路径。
- **回收站是工作区本地的**（`<root>/.ce-trash/`，插件内恢复），不是 Windows 系统回收站；恢复不覆盖已存在路径（409）；清空不可撤销；`.ce-trash` 会出现在仓库 untracked 状态里，建议加入 `.gitignore`。
- **行级暂存的限制**：`lines` 序号按该 hunk 内 `+`/`-` 行顺序（不含上下文），反向时未选 `+` 变上下文、未选 `-` 丢弃；整块与行级混合请求 400；二进制/截断 diff 不支持行级；每次应用后清空选择。
- **历史搜索**只搜提交标题（`--grep`），作者/哈希由客户端本地过滤；搜索不持久化。
- 输出面板有最大高度，长输出在面板内滚动；文件树不自动展开。
- **终端不是 PTY**：每条命令是独立的 `cmd.exe /c` 进程，不保留 shell 状态（`export`、shell 内 `cd`、别名、后台作业都不延续）；没有交互式 stdin（不能输入密码 / REPL / `y/n` 确认）；停止是终止进程（不是发送 Ctrl+C）；ANSI 颜色被剥离成纯文本，`\r` 统一成换行（进度条会变成多行）；`cd` 只做路径解析与工作区边界检查，目录是否存在由下一条命令的 Host 校验返回。
- **终端编码是启发式的**：优先 UTF-8，失败回退 GB18030（覆盖中文 Windows 的 cmd 内建输出）；Big5/Shift-JIS 等其它代码页不支持，GBK 双字节被 chunk 切断时可能显示替换字符，二进制输出会出现 `U+FFFD`。
- 终端入口不依赖已打开文件：工具栏「终端」按钮、命令面板「打开终端」、`Ctrl/Cmd+\`` 都能直接打开（cwd = 工作区根）。
- **终端安全边界**：命令以 **Host 用户权限**执行任意命令（无沙箱），仅限你自己在面板里输入；`cwd` 被限制在工作区内，但命令本身可以访问系统任意位置。不要把它当作隔离环境。
- IntelliSense、类型检查、调试器、Jupyter 均未移植（见上表），不要期望达到 Pylance 的体验。
- ruff 只应用安全修复（`--fix`），不做 `--unsafe-fixes`；修复结果进入缓冲区，仍需保存。
- 运行配置是 `.vscode/launch.json` 的简化版：只取运行所需字段，不执行 `preLaunchTask`，也不启动调试会话。
- 转到定义与大纲基于 Python AST + 文本扫描，不做类型推断/别名解析/跨包索引；工作区扫描上限 2000 个 `.py`、深度 6。定义扫描会先去掉注释与三引号字符串，docstring 里的 `def` 不会被误认；但大纲不遍历模块级 `if`/`for` 里定义的符号。命令面板里「运行配置」「切换查看方式」复用现有菜单，弹出位置是固定锚点而非按钮对齐。

## 目录

```
index.js            Host 入口（注册路由）
lib/routes.js       同源 HTTP 接口 + SSE 变化流
lib/files.js        列目录 / 读文件 / 原子保存 / 快速打开
lib/paths.js        root 校验与路径包含
lib/exec.js         解释器探测 / 命令组装 / Python 子进程执行（含流式与取消）
lib/envs.js         Python 环境发现与 .venv 创建
lib/tests.js        测试发现 / 单测执行 / 语法检查
lib/ruff.js         ruff 探测 / 诊断 / 格式化 / 安全修复
lib/launch.js       .vscode/launch.json（JSONC）解析
lib/settings.js     插件设置（解释器、跟随开关、超时）
client.js           浏览器半：标签类型、面板、文件树、编辑器、高亮、查看方式、Markdown 预览、跟随打开、差异、运行输出、问题面板、运行配置、快速打开
cordis.patch.yml    bundle 补丁
scripts/            开发期验证脚本（不随包安装；check-files.mjs 拦截 BOM/坏 JSON）
```

## 变更

- **0.21.5**：差异审阅可读性——「放大查看」用 `document.body` 传送门把 diff 铺满整个浏览器窗口，窗口**按住标题栏拖动**、**拖右下角缩放**（360×220 起、不超出视口），`A−`/`A+` 或 `Ctrl/⌘+滚轮` 调字号（10–22px）；新增「分栏对比」：按 hunk 头解析旧/新行号，把删除行与新增行配对成左右双栏，空位灰底，可切回统一视图；**新增/删除行改为红绿底色 + 左侧 3px 色条 + ± 符号**三重区分（原先只有文字变色，实际很难看出差异），并给 `color-mix` 配了 `rgba` 回退；`Esc` 只收起放大态并复位位置，点遮罩同样先收起。改动区 diff 与「历史」提交 diff 都支持。无头套件补 7 条用例（展开/分栏/字号/高亮着色/拖动/缩放/Esc 复位），共 937 条全过。
- **0.21.4**：文件内查找可视化——标签栏右侧新增放大镜按钮（再点一次收起，有按下态），查找条保持原样；**代码里高亮所有匹配**（`--dsw-alias-bg-document-selection` 底色），**当前匹配单独描边**（品牌色），`F3`/`Shift+F3` 切换时描边跟随；预览 / PDF / 查看器模式下按钮禁用。实现上按语法 token 边界切分并包 `<mark>`，不改变文本与对齐。无头套件补 4 条用例（按钮存在与文案、点击开、再点关、全部匹配高亮 + 当前匹配索引），并把两条写死的布局断言按新按钮数更新（5→6、13→14），共 918 条全过。
- **0.21.3**：修复 0.20.0 引入的回归——加 PDF 阅读器时误删了 CSS 末尾的 `@media (max-width:360px)` 窄屏块，`narrow: the 360px contract…` 断言（actions 24px / nav 10px / tabs 88px）因此一直失败。现恢复该块，并为 0.21.2 的状态栏开关补一条窄屏密度（`.dsh-ce-status-panel`），无头套件 912 条全过。
- **0.21.2**：状态栏最右侧新增「输出面板」开关——点击显示/隐藏底部输出面板（输出 / 测试 / 问题 / 终端），关闭再打开恢复上次停留的标签；展开时品牌色高亮，`aria-pressed` 与 `title` 随开合切换。无头套件补 4 条点击用例（按钮在状态栏、点击开、再点关、面板与标签数），并把过时的 i18n 键数断言（写死 394）改为实际 429。
- **0.21.1**：修 0.21.0 的两个缺陷——`/vendor/xlsx.full.min.js` 漏注册路由（Excel 查看器本会 404，现与 pdf 两个脚本一起服务）；`.xhtml` 客户端归为网页预览但服务端 MIME 表缺项（返回 `application/octet-stream` 且无沙箱头，现按 `text/html` + CSP sandbox 处理）。另外 `__test` 补导出 `modeKey`/`VIEWER_MODE_KEYS`，CSV 解析修正 `""` 这种单字段空行的边界，文件树按查看器类型着色。
- **0.21.0**：更多文件格式可直接打开——**CSV/TSV 表格查看器**（自动猜分隔符、首行表头开关、粘性表头，1500×60 上限提示）、**XLSX/XLSM/XLS 查看器**（随包 SheetJS 0.18.5，多工作表切换，按单元格格式显示日期数字）、**HTML/HTM 网页预览**（sandbox iframe、脚本开关、重载）、**音视频播放器**（mp4/webm/mov/mp3/wav/m4a 等，靠 Range 拖动）、**图片查看器**（png/jpg/gif/webp/avif/bmp/ico/svg，适应窗口/实际大小）。`/raw` 按扩展名补齐 MIME（text/csv、xlsx、text/html、video/mp4、audio/* 等）并对 HTML/SVG 下发 `Content-Security-Policy: sandbox`，即使新标签页打开也是不透明源；新增 `/vendor/xlsx.full.min.js`。PDF 仍走 0.20.0 的阅读器。
- **0.20.0**：新增 **PDF 阅读器**——`.pdf` 走新的「PDF 阅读器」查看方式，用随包携带的 pdf.js 逐页画布渲染（连续滚动、上下页、40%–400% 缩放、适合宽度、`Ctrl+滚轮` 缩放、懒渲染），不再落到文本编辑器报「二进制文件无法编辑」；加载失败有错误说明与「在新标签页打开」回退。路由 43 → **44**：`GET/HEAD /raw`（正确 content-type、`inline`、单段 Range 206/416、256 MB 上限、realpath 包含校验），以及 `/vendor/pdf.min.js`、`/vendor/pdf.worker.min.js` 两个只读静态路由（不计入旧路由数的独立注册，共 +3）。非 PDF 文件行为不变。
- **0.19.1**：修复真实网关 Git 状态检查（`repo` 现为相对路径字符串而非布尔），并新增 `/git/repos` 扫描的 live 检查（live 38 → 39）。无功能变更。
- **0.19.0**：源代码管理支持**多仓库**——打开面板自动扫描工作区（root 及子目录，深度 ≤4，跳过 node_modules/dist/.venv 等，预算截断提示），列出每个仓库的名称/分支/ahead-behind/变更数；多仓库时用选择器切换（按工作区记忆），0 仓库时提供「初始化仓库」（`git init`）；所有 `/git/*` 支持 `repo` 参数（越界 403/绝对 400/不存在 400）。系统回收站改用 **SHFileOperation 静默回收**（FOF_ALLOWUNDO/NOCONFIRMATION/SILENT，不再弹 Windows 截断路径的确认框）；插件确认框与 toast 改为**完整换行显示长路径**（`overflow-wrap:anywhere`，不省略）。路由 39 → **41**：`GET /git/repos`、`POST /git/init`。
- **0.18.3**：回收站增强——彻底删除单条/清空均**二次确认**（不可恢复）；移到回收站后 toast 提供**撤销**（6 秒，`/trash/restore`，冲突 409 不覆盖）；跨卷移动 `EXDEV` 回退为递归复制 + 删源（失败清理半成品）；新增 **系统回收站可选**（`trashMode: workspace | system`，Windows `SendToRecycleBin`、macOS Finder、Linux `gio trash`，不可用 501 并提示切回）；回收站面板可切换工作区/系统模式，系统模式不可枚举/恢复。
- **0.18.2**：文件树与编辑器之间新增**可拖拽分隔条**——左右拖动实时调整树宽（160px ~ min(560px, 容器 60%)），双击复位 240px，键盘 `←/→`（Shift 加速）与 `Home`，宽度记忆到 localStorage，拖拽不误触文件、移出窗口仍跟随；`≤360px` 自动隐藏并固定 112px。
- **0.18.1**：界面重构——**根目录栏**（打开/路径/刷新/更多）、**四宫格导航**（搜索/快速打开/源代码管理/回收站，打开态高亮）、**标签栏右侧固定动作区**（保存/运行/运行测试/终端/⋯ 菜单）、**资源管理器树头**（新建文件/新建文件夹/刷新/折叠）；**18 个内联 SVG 图标**替代字形；菜单统一（212px 最小宽、26px 行高、品牌色 hover、分组分隔线、320px 上限滚动、视口夹紧）；Git/搜索/回收站浮层标题统一；`≤360px` 窄侧栏（动作 24px icon-only、标签最小宽 88px、导航换行不省略）。新增 `scripts/preview-ui.mjs` 无头 Chrome 截图 + 320/380/420 指标验收（76 项断言）。
- **0.17.0**（含 0.16.1 内容）：源代码管理增强——变更列表**树形/列表**切换（默认树形、目录折叠与计数、记忆）、**hunk 级暂存/取消暂存**、冲突「基础/我方/对方」三栏与整文件解决、行键盘可达；新增「历史」页签：`/git/log` 提交按日期分组树（refs 徽标、加载更多），展开提交看**文件目录树**与单文件 diff。新增 5 条路由（30 → 35）：`/git/stage-hunks`、`/git/conflict`、`/git/resolve`、`/git/log`、`/git/show`。
- **0.16.0**：新增「源代码管理」文件级 Git 面板与 6 条路由（24 → 30）——分支与 ahead/behind、已暂存/更改分组、状态字母、暂存/取消暂存/放弃（确认）/查看 diff、提交与全部暂存并提交、全部暂存/取消暂存/刷新、SSE 去抖刷新；非仓库与 git 缺失有明确空态；不做网络/分支/冲突合并（见「已知限制」）。
- **0.15.0**：跟随打开开启时，文件树点击把标签置顶（新文件插到索引 0、已打开文件移到 0，跟随关闭仍追加到末尾）；点击标签会把文件树逐级展开到该文件、高亮选中并 scrollIntoView 定位（重复点击同一标签也会重新滚动）。修复置顶导致活动索引不变时选区/撤销栈、测试列表、lint 不刷新的问题（改为按活动文件路径变化）。
- **0.14.0**：新增「**在文件资源管理器中显示**」——标签右键菜单与新的文件树行右键菜单都可调用 POST /reveal（路由 23 → 24），Windows 用 explorer.exe /select, 选中文件/打开目录，macOS open -R，Linux xdg-open 父目录；路径限制在工作区内，绝对路径/越界/不存在分别 400/403/404；测试与探针走 dryRun，不会真的弹资源管理器。文件树右键菜单同时提供 打开/展开折叠/复制相对路径/重命名/删除/新建文件/新建文件夹，并接入统一的浮层快捷键守卫。
- **0.13.0**：标签右键菜单新增「**将文件添加到对话**」——把 `@相对路径`（含空格用 `@"..."`）通过 `inputActions.captureInsertion` + `insertText` 直接插入当前会话输入框；无会话/插入被拒/剪贴板失败各有回退与提示。插入的是普通 prompt 文本 mention（DSH 的文件引用本身就是文本，文件内容由模型用 `read` 读取），是否渲染成 chip 取决于 DSH 输入框；「复制为聊天引用」保留（只复制、不插入）。
- **0.12.0**：编辑器内**选中文本 → 右键 →「将内容添加到对话」**——生成「引用 `<路径>`（第 L1–L2 行）」+ 语言围栏代码块，通过 `inputActions.insertQuote` 插入当前会话输入框；无会话 / 插入被拒 / 剪贴板不可用各有回退与提示。右键菜单同时提供**撤销 / 重做 / 剪切 / 复制 / 粘贴 / 全选**（不再吞掉原生编辑项），无选区时剪切、复制、添加到对话置灰；围栏按选中文本最长反引号 run 自动加长（防 Markdown 注入），行号在选区结束于行首时不多算一行；与标签右键菜单互斥，菜单打开时编辑器快捷键不穿透。仅编辑器 textarea 生效（Markdown 预览无此菜单），v1 不传 `QuoteSummary`。
- **0.11.0**：「搜索」面板同时按**文件名**与**文本内容**搜索——新增「文件名匹配 (N)」分组（模糊匹配相对路径、最多显示 50 条、点击直接打开文件、`Enter` 优先打开文件命中），与内容分组并行请求（任一失败不影响另一个）；文件名分组无命中时自动隐藏，两源都空才显示「没有匹配的结果」。
- **0.10.0**：底部面板新增「终端」标签（流式执行、停止、`clear`/`cd`/`pwd`/`help`、50 条历史、UTF-8、ANSI 剥离），新增 `/terminal/stream` 路由（22 → 23）；底部面板支持拖拽调高度（120px ~ 70%，双击/键盘/`localStorage` 持久化）；终端在无打开文件时也能通过工具栏/命令面板/`Ctrl+\`` 进入；Windows 中文输出用「UTF-8 优先、GB18030 兜底」的流式解码器修正乱码，ANSI 序列跨 chunk 也能剥离。终端不是 PTY、无交互式 stdin、以 Host 用户权限执行命令（详见「已知限制」）。
- **0.9.1**：按用户要求移除运行配置菜单里的「编辑运行参数…」与「未找到 `.vscode/launch.json` 中的 Python 配置」两行——运行参数统一在 `launch.json` 里配置，菜单只保留当前解释器、`.vscode` 配置与「直接运行（当前文件）」。
- **0.9.0**：把工具栏/文件树里的原生 `prompt`/`confirm` 全部换成**面板内对话框**（修复 Electron 下新建/重命名/手输解释器/运行参数无反应）；「刷新」保留展开状态并重列所有已展开目录（去重），跟随流（SSE）300ms 去抖后自动刷新文件树；工具栏新增「搜索」「快速打开」按钮；标签右键菜单（关闭/关闭其他/关闭右侧/关闭已保存/全部关闭、复制路径/相对路径/痕迹导航路径、重新打开方式、复制为聊天引用）；编辑器双层对齐加固（去掉 `<code>` 包裹、统一字体/连字/盒模型、隐藏占位滚动条、文本变化后主动同步滚动，真实 Chromium 实测底部线差 51.17px → 0.50px、空行点击 1.00 行 → 同一行）；测试运行不再假通过（`pytest-missing` / `no-tests-run`），新增 `/tests/run-all` 逐测状态（路由 21 → 22），并新增**无 pytest 的内置回退 runner** 让普通 `test_*` 真能跑；手输不在发现列表的解释器后 `/envs` 的 `active` 会立即同步并显示为「手动设置」。
- **0.8.1**：修复切换 Python 解释器后 `/envs` 仍返回旧 active 的问题（环境发现缓存里带 `selected` 标记，保存设置时未失效，导致「提示已切换但再看还是旧环境」）；工具栏「工作区」一行新增「＋ 新建文件」「⊞ 新建文件夹」。
- **0.8.0**：文件树新建文件/文件夹（含 `a/b/c` 逐段创建）、重命名（仅 basename，同步标签）、删除（非空目录需二次确认）；文件内查找替换（`Ctrl+F`/`Ctrl+H`，大小写/整词/正则、`F3`/`Shift+F3`、替换/全部替换）；工作区搜索（`Ctrl+Shift+F`，Aa/W、按文件分组、点击跳转）。新增 `/mkdir`、`/rename`、`/delete`、`/grep` 四条路由（21 条）。安全加固：`..` 一律 400、root 保护 403 `root-protected`、Windows 保留名拒绝、路径不 trim（尾随空格拒绝）、删除走 `lstat` 不跟随软链接、重命名到自身返回 `unchanged`、文件夹移入自身子目录 400。修复查找替换的「替换一次不前进」与「非法正则无提示」。
- **0.7.0**：命令面板（`Ctrl/Cmd+Shift+P`，16 条命令）、Python 符号大纲（AST，点击跳转）、转到定义（`F12`，同文件优先 + 有界工作区扫描）、保存时格式化（`formatOnSave`，失败不阻断保存）；新增 `/symbols`、`/definition` 两条路由，并修复设置写入不返回保存值的问题。
- **0.6.2**：「运行配置」菜单右侧实时显示当前环境（名称 + 版本 + 展开箭头），每次打开菜单刷新列表；修复菜单依赖声明顺序导致的 TDZ 报错。
- **0.6.1**：选中的解释器在状态栏（`🐍 环境名 版本`，按来源着色）、运行配置菜单与输出面板标题栏（显示本次实际使用的解释器）三处可见，切换时给出提示。
- **0.6.0**：解释器发现覆盖 Conda（`environments.txt`/`CONDA_PREFIX`/各磁盘 anaconda·miniconda）与 uv 管理的 Python；环境选择面板按来源分组并显示路径/版本/推荐标记；「运行配置」菜单顶部可直接切换运行解释器；launch.json 的 python 字段可给单个配置固定解释器。
- **0.5.1**：VS Code 风格排版与几何（字体、标签栏、状态栏、文件树、输入框、菜单、滚动条），并加 CSS 回归检查。
- **0.5.0**：修复 `package.json` 的 UTF-8 BOM 导致插件加载失败（`Unexpected token '﻿'`）；新增 ruff 快速修复、`.vscode/launch.json` 运行配置（参数/环境变量/程序/工作目录）、`scripts/check-files.mjs` 仓库卫生检查。
- **0.4.0**：运行输出流式化 + 停止、ruff 诊断（问题面板/跳转）、ruff 格式化、自带 ruff 工具环境。
- **0.3.0**：Python 解释器选择与 `.venv` 创建、测试发现与单测、语法检查。
- **0.2.0**：跟随打开 + 差异审阅、运行/测试。
- **0.1.0**：右侧栏编辑器首个版本。

## 许可

MIT。与 Microsoft VS Code 无隶属关系；「类似 VS Code」仅指交互形态。

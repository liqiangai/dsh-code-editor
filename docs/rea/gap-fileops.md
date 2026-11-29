# gap-fileops：文件/文件夹操作与查找/搜索的语义判定与验收

> 只读取证：未运行 VS Code、未安装、未改源码/README、未 commit。唯一写入本文件。
> 对象：`dsh-code-editor@0.7.0`（commit `d06ea40`）+ 21:45 时另一智能体**未提交**的 `lib/files.js` / `lib/routes.js` / `client.js` / `scripts/verify.mjs`（`/grep`、`/mkdir`、`/rename`、`/delete` 及对应的树操作/查找 UI）；VS Code **1.148.0**（commit `661626d0e7`）。
> 标记：**【检索】**＝本次在文件中定位到（给行号/offset/命令 id）；**【推断】**＝按 API 契约或产品行为推断；对 25 MB `workbench.desktop.main.js` 只做**字面 indexOf 定位**，未做整份解析。

---

## 0. 结论：建议的交互取舍

| 决策点 | 建议 | 与 VS Code 的关系 |
| --- | --- | --- |
| 新建/重命名的输入方式 | **树内联输入**（行内 input，Enter 提交 / Esc 取消），不用 `window.prompt` | VS Code 就是内联；当前未提交实现仍用 `window.prompt`（新建 `client.js:1673`、重命名 `1699`、顶部新建 `3008`），建议统一 |
| 新建文件/文件夹的路径 | 允许相对路径（`a/b.py`、`a/b/`），**逐段创建缺失目录**；每一段创建前校验父目录 realpath 在 root 内 | VS Code 的 Explorer 输入框可带 `/`【推断】；当前 `/mkdir` 是单层、新文件在父目录不存在时会 403（见 §2） |
| 重命名范围 | 只改 **basename**（同目录），不提供拖拽移动；API 可保留 `from`/`to`，但 UI 不暴露跨目录 | VS Code 拖拽才移动；F2 是重命名。我们的 v1 不做移动 |
| 删除确认 | **自定义模态框**（不用 `window.confirm`），显示目标名与类型；目录显示“含 N 项”（递归计数上限 1000，超出显示 `1000+`） | VS Code `explorer.confirmDelete` 默认 true【检索】；当前未提交实现是两次 `window.confirm`（`client.js:1731/1738`），建议升级为模态框 |
| 删除是否进回收站 | **v1 不进回收站，永久删除**；文档明确写“不可撤销” | VS Code `files.enableTrash` 默认 true、优先 `moveFileToTrash`【检索】；我们偏离，换取无需跨平台 trash 依赖 |
| 删除是否递归 | **目录必须显式 `recursive:true`**；非空目录未带该标志返回 409 `not-empty`；UI 在用户确认后自动带上 | VS Code 删除目录是递归的【推断】 |
| 文件操作撤销 | **v1 不做文件操作撤销**（删除无法安全撤销，半套撤销会误导）；README 明确写 | VS Code `explorer.enableUndo` 默认 true【检索】；这是已知差异 |
| 文件内查找 | **支持大小写、整词、正则**三个开关；默认都关；默认从选中文本/光标词 seed；显示 `n/m`；循环查找 | VS Code `actions.find` + `toggleFindCaseSensitive/WholeWord/Regex`【检索】；seed 默认 `"always"`【检索】 |
| 文件内替换 | 替换单个/全部；**替换全部作为单次撤销**；正则替换 v1 **不做 `$1` 捕获组展开**（按字面替换） | VS Code 支持捕获组【推断】；我们明确降级并在 UI 标注 |
| 工作区搜索 | `Ctrl/Cmd+Shift+F`；**字面量、大小写不敏感**（可切大小写/整词）；**v1 不支持正则**；只在磁盘文件上搜 | VS Code 搜索支持正则【推断】；v1 降级，换取实现成本与回溯风险 |
| 搜索默认排除 | 统一用 `WALK_SKIP`：`node_modules`、`.git`、`.hg`、`.svn`、`.venv`、`venv`、`__pycache__`、`.pytest_cache`、`.mypy_cache`、`dist`、`build`、`coverage`、`.next`、`.turbo`、`.cache`、`target`、`.idea`、`.gradle`；再加 `bower_components`（VS Code `search.exclude` 默认项） | VS Code `search.exclude` 默认 `node_modules`/`bower_components`/`*.code-search`【检索】；`search.useIgnoreFiles` 默认 true【检索】。我们**不解析 `.gitignore`**（v1 明确不做） |
| 搜索上限 | **1000 条匹配 / 3000 个文件 / 单文件 1 MiB / 查询 200 字符**；超出返回 `truncated:true` | VS Code `search.maxResults` 默认 20000【检索】；面板更小，主动降额 |
| 搜索是否流式 | **v1 整包返回**（一次 JSON），不做 NDJSON；上限 1000 保证可接受；后续再流式 | VS Code 搜索结果是逐步出现的【推断】；这是已知体验差异 |
| 符号链接 | **不跟随**：搜索/列表不进入 symlink；新建/重命名/删除只操作 link 本身，不操作目标；父链含 symlink 创建时拒绝 | VS Code `search.followSymlinks` 默认 true【检索】；我们为安全偏离 |
| 打开标签的处理 | 重命名/删除前检查受影响标签：有未保存内容返回 409 `dirty-tabs`；目标路径已打开返回 409 `target-open`；成功后更新/关闭标签 | VS Code 会跟随文件重命名更新编辑器【推断】；我们更保守，避免脏缓冲区分裂 |

---

## 1. 语义表

| 操作 | VS Code 行为 | 本插件建议 | 风险 |
| --- | --- | --- | --- |
| 新建文件 | 命令 `explorer.newFile`【检索，@10273628】；Explorer 内联输入；已存在时提示/报错【推断】 | 内联输入；允许 `a/b.py`；父目录缺失则逐段创建；已存在返回 409 `exists`；空名/取消不动作 | 误创建到错误目录；`..`/绝对路径 |
| 新建文件夹 | 命令 `explorer.newFolder`【检索，@10273678】；内联输入 | 内联输入；允许 `a/b/`；逐段创建；已存在 409 `exists`；不允许把 root 当目标 | 与新建文件重复路径校验；父链 symlink |
| 重命名 | 命令 `renameFile`【检索，@10330302，F2】；内联输入；`workspace.fs.rename` 支持 `overwrite`【检索，d.ts:9845/9849】；打开编辑器跟随 `onDidRenameFiles`【检索，d.ts:14700】【推断：编辑器跟随】 | 只改 basename；`from==to` 返回 200 `unchanged`；目标存在 409；大小写-only 允许；成功后更新标签路径 | 脏标签、目标标签已打开、Windows 大小写 |
| 删除文件 | 命令 `deleteFile`（无回收站能力时）与 `moveFileToTrash`【检索，@10330619/@10330456】；`explorer.confirmDelete` 默认 true【检索】；`files.enableTrash` 默认 true【检索】 | 自定义确认；永久删除；不读内容；成功关闭标签（先做 dirty 检查） | 误删、不可撤销 |
| 删除目录 | 递归删除；`workspace.fs.delete` 有 `recursive`/`useTrash`【检索，d.ts:9827/9831/9835】；Explorer 不允许删 root（`!isRoot` 过滤）【检索，@10286340】 | 必须 `recursive:true`；非空未带标志 409 `not-empty`；确认框显示条目数；root/`path=''` 403 `root-protected` | 大目录、链接、权限 |
| 撤销文件操作 | `explorer.enableUndo` 默认 true；`explorer.confirmUndo` 默认 `"default"`；批量编辑带 `undoLabel`【检索，@20745617 / @10267816】 | **v1 不做**；README 写清；如未来做，优先插件回收站而不是系统回收站 | 与 VS Code 体验差距；用户误以为可撤销 |
| 打开查找 | `actions.find`【检索，@2611985】；替换 `editor.action.startFindReplaceAction`【检索，@2612430】；`nextMatchFindAction`/`previousMatchFindAction` 在同块【检索，@2611985 区块】；`F3`/`Shift+F3` 快捷键为【推断】 | 编辑器内浮层；`Ctrl+F`/`Ctrl+H`；`F3`/`Shift+F3`；`Esc` 关闭并清除高亮 | 与浏览器快捷键冲突（需 preventDefault） |
| 查找选项/计数 | `toggleFindCaseSensitive` / `toggleFindWholeWord` / `toggleFindRegex` / `toggleFindInSelection` / `togglePreserveCase`；`replaceOne`/`replaceAll`【检索，@2612561-2612826】；seed 默认 `"always"`、`autoFindInSelection:"never"`、`loop:true`、`globalFindClipboard:false`【检索，@412572】 | 开关：Aa、W、.*、选区；默认全关；显示 `n/m`，0 显示 No results；循环；seed 选中文本，否则光标词 | 正则回溯、超大文件高亮 |
| 替换 | 替换单个后跳到下一处；替换全部一次性应用；支持捕获组【推断】 | 单个/全部；全部为单次撤销；v1 不做 `$1`（按字面）；超过 10000 匹配拒绝“全部”并提示 | 撤销栈、`$` 字面量误解 |
| 工作区搜索 | 命令 `workbench.action.findInFiles`【检索，@20817692】；`search.maxResults` 默认 20000【检索，@4315076/@20849807】；结果逐步出现、点击定位【推断】 | `Ctrl/Cmd+Shift+F`；字面量 + 大小写/整词；磁盘文件；结果按文件分组；点击打开并选中 | 大仓库首屏慢；结果与脏缓冲区不一致 |
| 搜索排除 | `search.exclude` 默认 `node_modules`/`bower_components`/`*.code-search`【检索，@20848859】；`search.useIgnoreFiles` true、`useGlobalIgnoreFiles` false、`useParentIgnoreFiles` false【检索，@20849226 起】；`search.followSymlinks` true【检索，@20849656】 | 统一 `WALK_SKIP` + `bower_components`；不解析 `.gitignore`；不跟随 symlink；二进制/超大跳过 | 用户以为 `.gitignore` 生效；venv 噪声 |
| 搜索结果/定位 | 每条结果有文件、行、列/范围；点击打开并 reveal【推断】 | 只返回每行第一个匹配（v1）；点击打开文件并选中 `[column-1, column-1+len]`；文件超大/二进制给明确错误 | 一行多匹配只显示一条；脏缓冲区行号偏移 |

> Python 扩展侧：`package.json` 的 23 条命令里只有 `python.createNewFile`（New Python File）与“新建文件”沾边，没有文件夹/重命名/删除/查找/搜索命令；`explorer.*`、`actions.find`、`workbench.action.findInFiles` 都不在它的贡献点里【检索】。所以这一批语义以 workbench 核心为准，Python 扩展只影响“运行”而不影响文件树/搜索。

---

## 2. 当前代码对照（哪些其实已实现/正在实现）

### 2.1 已有（0.7.0）

- 新建文件：树内入口 `client.js:1672` `createEntry`（`window.prompt`，`:1673`），顶部旧入口 `client.js:3007` `createFile`（`window.prompt`，`:3008`）；Host 走 `POST /file` + `files.js:96` `writeTextFile(create:true)`；`files.js:109` 在 `mkdir` 之前调用 `isInsideRootReal(dirname(target))`。
- 快速打开：`files.js:268` `searchFiles`，最多 8000 文件扫描、最多返回 100 条（`found.slice(0,100)`）。
- 路径包含：`paths.js:29` `joinUnderRoot`（词法检查）、`paths.js:47` `isInsideRootReal`（realpath 检查）。
- 目录列表：`files.js:32` `listDirectory`，最多 2000 条；**没有** realpath 检查。

### 2.2 正在实现（21:40 未提交）

`files.js` / `routes.js` / `scripts/verify.mjs` 已出现：

| 端点/函数 | 行为 | 与本文建议的差距 |
| --- | --- | --- |
| `POST /grep` → `grepFiles`（`files.js:313`） | 字面量、大小写不敏感、每行只取第一个匹配；默认 200 条 / 2000 文件 / 1 MiB | 没有大小写/整词开关；上限低于建议（1000/3000）；`GREP_SKIP`（`files.js:300`）比 `WALK_SKIP` 少 |
| `POST /mkdir` → `createDirectory`（`files.js:159`） | 单层，父目录必须存在；已存在 409 `exists` | 不支持 `a/b` 逐段创建；root 报 `outside-root` 而非 `root-protected` |
| `POST /rename` → `renamePath`（`files.js:186`） | `from`/`to` 相对路径；目标父目录必须存在；目标存在 409；允许跨目录移动 | UI 应只用 basename；`normalizeRelative` 对 `..` 是 `continue`（跳过）而不是拒绝（`files.js:150`），语义错误 |
| `POST /delete` → `deletePath`（`files.js:223`） | `recursive` 显式；非空未递归 409 `not-empty`；`rm(..., {recursive:true})` | 用 `stat` 跟随 symlink；没有 `lstat`/link 语义；没有 root 专属错误码；无确认（确认应在 UI） |
| `normalizeRelative`（`files.js:140`） | 过滤空/`.`；`..` 在 `:150` 被 `continue` 跳过；检查 `<>:"|?*` 与控制字符、结尾 `.`/空格 | `..` 必须拒绝；缺 Windows 保留名（CON/PRN/AUX/NUL/COM1-9/LPT1-9）、段长 255、总长限制 |

客户端（未提交，21:45 快照；行号可能随并行改动漂移，以函数名为准）：

- 树节点操作：新建文件/新建文件夹/重命名/删除按钮（`client.js:1806-1809`）；新建与重命名用 `window.prompt`（`:1673`/`:1699`）；删除用两次 `window.confirm`（`:1731`/`:1738`），先 `recursive:false`，遇 `not-empty` 再确认递归。
- 文件内查找替换：状态在 `:1981` 起，UI 在 `:2865` 起，`collectMatches` 在 `:735`；目前**只有大小写开关、字面量匹配**，没有整词/正则/选区，也没有“单次撤销”快照。
- 工作区搜索：`WorkspaceSearch`（`:3653`）已接 `/grep`（`:3676`），300ms 防抖、按文件分组、点击结果打开；但仍是字面量、大小写不敏感、无大小写/整词/正则开关，整包返回、无取消。

### 2.3 尚未实现/待对齐

- 内联输入（当前是 prompt）、删除模态框与“含 N 项”计数、F2/Delete/右键菜单（当前是行内小按钮）。
- 文件内查找的整词/正则/选区开关、匹配上限提示、替换全部单次撤销。
- 工作区搜索的大小写/整词开关、上限提升（当前 200/2000）、结果流式/取消、`.gitignore` 支持。
- README 的接口表、错误码、已知限制、变更日志尚未更新。

---

## 3. 边界与错误码

| 场景 | 期望行为 | HTTP / 错误码 |
| --- | --- | --- |
| `root` 非绝对路径 / 不存在 / 不是目录 | 拒绝 | 400 `invalid-root` |
| `path=''`、`.`、`/`、root 自身 | 拒绝（不能删/改/建 root） | 403 `root-protected` |
| 路径含 `..` 段 | 拒绝（不要像当前实现那样跳过 `..`） | 400 `invalid-request`（或 403 `outside-root`，二选一并固定） |
| 绝对路径 / 盘符 / `\\server` | 拒绝 | 403 `outside-root` |
| 目标已存在（文件/文件夹） | 拒绝，不覆盖 | 409 `exists` |
| 非空目录删除但未带 `recursive` | 拒绝，提示需要递归确认 | 409 `not-empty` |
| 非法名（`<>:"|?*`、控制字符、结尾 `.`/空格） | 拒绝 | 400 `invalid-name` |
| Windows 保留名（CON/PRN/AUX/NUL/COM1-9/LPT1-9） | 拒绝 | 400 `invalid-name` |
| 单段 > 255 字节或相对路径 > 1024 字符 | 拒绝 | 400 `too-long` |
| 目标父目录不存在 | 新建：逐段创建；重命名：拒绝（不隐式建目录） | 422/400 `not-found` |
| 父链含 symlink（新建/重命名/删除） | 拒绝，避免写到链接目标 | 403 `symlink-parent` |
| 目标是 symlink | 只操作 link 本身（`lstat` + `unlink`/`rename`），不跟随目标 | 200，返回 `kind:"symlink"` |
| 文件是二进制 / >2 MiB | 重命名/删除允许（不读内容）；搜索跳过；打开报错 | 搜索不报错（跳过）；打开 415 `binary` / 413 `too-large` |
| 搜索单文件 >1 MiB | 跳过，计入 `scanned` | 200，`skippedLarge` 计数 |
| 搜索查询空 / >200 字符 | 拒绝 | 400 `invalid-query` |
| 重命名/删除影响未保存标签 | UI 先拦截；Host 不做标签判断 | 客户端错误 `dirty-tabs` |
| 重命名目标已在标签中打开 | UI 拦截 | 客户端错误 `target-open` |
| 源在检查后消失 | 404，不产生半成品 | 404 `not-found` |
| 目标在检查后出现 | 409，不覆盖 | 409 `exists` |
| 权限不足 / 只读 | 拒绝并保留原文件 | 403 `permission-denied` 或 500 `rename-failed`/`delete-failed` |
| 跨盘 rename（EXDEV） | 拒绝（v1 不做 copy+delete） | 500 `rename-failed` |
| 重命名大小写-only（Windows/mac） | 允许；目标比较用大小写不敏感；成功后刷新 | 200 |
| 并发两个删除/重命名 | 后到者 404/409；不静默成功 | 404/409 |

> 说明：当前实现把 rename/delete 的失败统一成 `write-failed`；本文建议拆成 `rename-failed`/`delete-failed` 便于 UI 提示，但保留 `write-failed` 也不算错，**验收以“有明确错误码且 UI 能区分”为准**。

---

## 4. 验收标准（共 44 条）

### 4.1 新建文件（4 条）

- [ ] 1. 在根目录新建 `hello.py`：文件出现在树中并自动打开；内容为空、`dirty=false`。
- [ ] 2. 在 `src/` 下新建 `src/a/b.py`（`src/a` 不存在）：自动创建 `a`，文件创建成功；父链每段都在 root 内。
- [ ] 3. 新建已存在的 `README.md`：返回 409 `exists`，不覆盖、不打开第二份标签；输入框保持打开并显示错误。
- [ ] 4. 输入 `../evil.py`、`/abs.py`、`C:\evil.py`、空名：全部拒绝，root 外不产生任何文件。

### 4.2 新建文件夹（4 条）

- [ ] 1. 新建 `pkg/`：树中出现目录节点，展开为空；不自动打开标签。
- [ ] 2. 新建 `pkg/sub/`（`pkg` 不存在）：逐段创建成功，`pkg` 与 `sub` 都出现；父链每段都在 root 内。
- [ ] 3. 新建已存在的目录：409 `exists`；大小写不同的同名（Windows）也视为存在。
- [ ] 4. 新建 `''`、`.`、`..`、`a/../b`、含 `?` 或 `CON`：全部 400，且不产生目录。

### 4.3 重命名（5 条）

- [ ] 1. F2 重命名 `a.py`→`b.py`：磁盘改名，标签标题/路径同步；`savedText` 与 `mtime` 更新；内容不变。
- [ ] 2. 目录 `pkg`→`lib`：目录改名；其下已打开的标签路径全部从 `pkg/...` 更新为 `lib/...`；未打开标签不受影响。
- [ ] 3. 目标 `b.py` 已存在：409 `exists`，不覆盖；原文件仍在；标签不变。
- [ ] 4. 只改大小写 `Foo.py`→`foo.py`（Windows/mac）：成功且只有一份标签；Linux 也成功。
- [ ] 5. 受影响标签有未保存内容：客户端拒绝并提示“先保存”，不调用 Host；目标路径已在标签中打开时返回 `target-open`，不产生重复标签。

### 4.4 删除（5 条）

- [ ] 1. 删除单个文件：弹出确认框（显示文件名）；确认后文件消失、标签关闭；取消则无任何变化。
- [ ] 2. 删除空目录：确认后目录消失；空目录允许 `recursive:false` 成功（与当前 `deletePath` 一致）。
- [ ] 3. 删除非空目录：确认框显示“含 N 项”；确认后带 `recursive:true` 成功；未带 `recursive` 的 API 调用返回 409 `not-empty`。
- [ ] 4. 删除 root 自身、`''`、`.`、`..`：403 `root-protected`，目录仍在。
- [ ] 5. 删除受影响标签有未保存内容：客户端拒绝并提示保存/放弃；放弃后才允许删除；删除成功后不残留幽灵标签。

### 4.5 撤销与回收站（3 条，负向验收）

- [ ] 1. 删除后按 `Ctrl+Z` **不会**恢复文件（v1 明确不支持），UI 不出现“可撤销”提示。
- [ ] 2. 重命名后按 `Ctrl+Z` **不会**改回原名；文档/提示明确“文件操作不可撤销”。
- [ ] 3. 删除确认框明确写“永久删除，不进回收站”；不出现“移到回收站”的假承诺。

### 4.6 文件内查找（5 条）

- [ ] 1. `Ctrl+F` 打开查找条；输入 `foo` 高亮全部匹配并显示 `1/N`；`Enter`/`Shift+Enter` 循环，滚动到可见。
- [ ] 2. `Aa` 开：`Foo` 不再命中；`W` 开：`foobar` 不命中；`.*` 开：`f.o` 命中；非法正则 `[` 显示错误且不崩溃。
- [ ] 3. `Esc` 关闭查找条并清除高亮；`F3`/`Shift+F3` 在关闭状态下仍可继续上一个查询（或明确禁用，二选一并验收）。
- [ ] 4. 有选中文本时打开查找，输入框预填选中文本；无选中时预填光标所在单词。
- [ ] 5. 160 KB 以上文件仍可查找；匹配超过 10000 时显示“仅显示前 1000 个高亮/共 N 个匹配”，不冻结 UI。

### 4.7 文件内替换（4 条）

- [ ] 1. `Ctrl+H` 展开替换行；替换单个后当前匹配被替换、光标跳到下一处；`N/M` 计数更新。
- [ ] 2. 替换全部：所有匹配被替换，`dirty=true`；一次 `Ctrl+Z` 恢复替换前全文（单次撤销）。
- [ ] 3. 正则模式下替换 `foo(\d+)`→`bar` 按字面写入（v1 不做 `$1`），UI 有“不支持捕获组”的说明；不产生 `undefined`。
- [ ] 4. 匹配数 >10000 时“替换全部”禁用并提示；0 匹配时按钮禁用，不写盘。

### 4.8 工作区搜索（5 条）

- [ ] 1. `Ctrl/Cmd+Shift+F` 打开搜索面板；输入 `needle` 返回按文件分组的结果（文件路径、行号、预览），点击打开并定位。
- [ ] 2. 默认大小写不敏感；开 `Aa` 后 `Needle` 不再命中；开 `W` 后 `needles` 不命中；正则开关不存在或明确禁用（v1 字面量）。
- [ ] 3. 默认排除：`node_modules/`、`.git/`、`.venv/`、`dist/`、`build/`、`coverage/`、`bower_components/` 中的内容不出现；根下普通文件出现。
- [ ] 4. 上限：构造 >1000 条匹配，返回 `truncated:true` 且结果数 ≤1000；扫描文件数 ≤3000；单文件 >1 MiB 跳过；查询 201 字符返回 400。
- [ ] 5. 二进制文件（含 NUL）不产生结果；`a/../b` 之类的查询/路径不会越界；symlink 目录不被进入。

### 4.9 搜索结果与定位（4 条）

- [ ] 1. 点击结果打开对应文件并选中匹配文本；行号/列号与磁盘内容一致（1-based 行、1-based 列）。
- [ ] 2. 文件超过 2 MiB：点击结果给出 `too-large` 明确提示，不打开半截内容。
- [ ] 3. 文件在编辑器中有未保存修改：点击结果仍能定位，但 UI 提示“结果基于磁盘版本，当前缓冲区未保存”，不覆盖缓冲区。
- [ ] 4. 搜索无结果：显示“没有结果”而不是空白；保留查询词与选项，便于修改。

### 4.10 边界与安全（5 条）

- [ ] 1. `root` 外的路径（`../x`、绝对路径、盘符）在 mkdir/rename/delete/grep 全部拒绝，root 外无副作用。
- [ ] 2. root 内 symlink → root 外：删除/重命名只动 link 本身（或明确拒绝），**绝不**删除/改名链接目标；搜索不进入。
- [ ] 3. 父链含 symlink 时新建文件/文件夹：拒绝 `symlink-parent`，root 外无文件产生。
- [ ] 4. 非法名/保留名/超长名：400，且不产生任何文件或目录；错误信息能指出是哪一段。
- [ ] 5. 重命名/删除与“目标已存在/源已消失”并发：返回 409/404，不覆盖、不静默成功、不产生半改名状态。

---

## 5. README 需要补/改的点

| # | 位置 | 现状 | 需要改成 |
| --- | --- | --- | --- |
| 1 | `README.md:5-33` 功能列表 | 只有「新建文件」，没有文件夹/重命名/删除/查找/搜索 | 新增 3 条 bullet：文件/文件夹操作、查找替换、工作区搜索；说明快捷键与限制 |
| 2 | `README.md:16` 新建文件 | “输入相对路径即可创建并打开” | 当前父目录不存在会 403（`files.js:109` 在 `mkdir` 前 realpath）；要么修代码支持逐段创建，要么改成“仅已有目录内”；不能保持现状文案 |
| 3 | `README.md:51-61` 使用 | 只列保存/快速打开/运行 | 增加 `Ctrl+F`/`Ctrl+H`/`Ctrl+Shift+F`/`F2`/`Delete`/右键菜单；说明删除不可撤销 |
| 4 | `README.md:85` 接口总述 | 声称“拒绝符号链接逃逸” | `/tree` 的 `listDirectory`（`files.js:32`）没有 realpath 校验；新 ops 必须统一加，否则把文案限定为“读/写/保存与文件操作” |
| 5 | `README.md:87-106` 接口表 | 没有 `/mkdir`、`/rename`、`/delete`、`/grep` | 增加 4 行；`/search` 明确只做“按文件名快速打开”，不要和内容搜索混淆 |
| 6 | `README.md:108` 错误码 | 没有 `exists`、`not-empty`、`invalid-name`、`too-long`、`root-protected`、`symlink-parent`、`delete-failed`、`rename-failed` | 补齐；并说明 `dirty-tabs`/`target-open` 是客户端错误不是 HTTP |
| 7 | `README.md:180-192` 已知限制 | 仍写“不提供查找替换面板”；没有删除/搜索限制 | 删除该句；新增：删除永久且不可撤销、不进回收站；搜索字面量/不解析 `.gitignore`/不跟 symlink/上限 1000·3000·1MiB/不流式；正则替换不支持 `$1` |
| 8 | `README.md:124` Quick Fix | 已改为“都应用整文件修复”，准确 | 不用改；与本次无关，保留 |
| 9 | `README.md:161-171` 验证 | 90/123/7/25/39 项，未含新 ops；`test-host-entry` 写“17 条路由” | 增加 fileops/查找/搜索测试后更新数字；路由数改为 **21**（+`/grep`、`/mkdir`、`/rename`、`/delete`）；最好由脚本自报，避免再次过期 |
| 10 | `README.md:194-209` 目录 | `lib/files.js` 只写“列目录/读/保存/快速打开” | 加“新建文件夹/重命名/删除/内容搜索”；`client.js` 加“查找替换/搜索/文件树操作” |
| 11 | `README.md:212-223` 变更 | 最后 0.7.0 | 新增 0.8.0：文件树操作、查找替换、工作区搜索；写明删除不可撤销、搜索字面量等取舍 |
| 12 | `README.md:111-129` Python Extension Pack 对照 | 没有 Explorer 文件操作 / Find & Search | 可加两行：Explorer file ops ✅/⚠️（无回收站/撤销）、Find & Search ⚠️（无正则搜索、无 `.gitignore`） |
| 13 | `README.md:30` 命令面板 | 写“16 条命令” | 新增命令后更新数量，或去掉硬编码数字 |
| 14 | `README.md:214` 0.7.0 变更 | 只写已完成的四项 | 保持；新批次另起 0.8.0，避免把未完成项写进 0.7.0 |

---

## 6. 明确不做

- 拖拽移动、复制/粘贴、跨 root 移动、文件属性/权限/时间戳编辑、压缩/解压。
- 系统回收站、文件操作撤销、删除历史（v1 永久删除 + 确认；未来若做，优先插件自有 trash 目录）。
- 文件内多光标、跨文件替换、工作区替换（`replace in files`）。
- 工作区搜索正则、`.gitignore` 解析、忽略文件设置 UI、流式结果（v1 整包 + 上限）。
- 搜索二进制/超大文件、symlink 跟随、搜索结果预览语法高亮。
- 重命名跨目录移动、路径式重命名（只改 basename）。
- 文件树拖拽排序/自动展开、删除 root、批量选择删除（可后续）。
- 对 VS Code `explorer.enableUndo` 的完整兼容（v1 明确不支持）。

---

## 7. 证据与推断边界

### 实际检索到

- VS Code 1.148.0 / commit `661626d0e7`（`resources/app/package.json`、`product.json`）。
- Explorer 命令：`explorer.newFile` @10273628、`explorer.newFolder` @10273678、`renameFile` @10330302、`moveFileToTrash` @10330456、`deleteFile` @10330619（`workbench.desktop.main.js` 字面 indexOf）。
- 设置默认值：`explorer.confirmDelete` true @20745538、`files.enableTrash` true @20741153、`explorer.enableUndo` true @20745617、`explorer.confirmUndo` `"default"` @20745617、`search.maxResults` 20000（`Ode=2e4` @4315076）、`search.exclude` 默认三项 @20848859、`search.useIgnoreFiles` true @20849226、`search.followSymlinks` true @20849656。
- Explorer root 过滤：`!t.isRoot` @10286340；批量编辑带 `undoLabel` @10267816。
- 查找命令：`actions.find` @2611985、`editor.action.startFindReplaceAction` @2612430、`toggleFindCaseSensitive`/`WholeWord`/`Regex`/`FindInSelection`/`PreserveCase` @2612561 区块、`editor.action.replaceOne`/`replaceAll` @2612826；默认 `seedSearchStringFromSelection:"always"`、`autoFindInSelection:"never"`、`loop:true`、`globalFindClipboard:false` @412572。
- 搜索命令：`workbench.action.findInFiles` @20817692。
- Python 扩展：`package.json` 的 23 条命令含 `python.createNewFile`，不含 explorer/find/search；其 `contributes` 中没有文件树/查找贡献点【检索】。
- `vscode.d.ts`：`workspace.fs.delete` 9827（`recursive` 9831、`useTrash` 9835）、`rename` 9845（`overwrite` 9849）、`createDirectory` 9803、`readDirectory` 9793、`onDidRenameFiles` 14700、`onDidDeleteFiles` 14676、`FileRenameEvent` 13728、`FileDeleteEvent` 13659。
- 本插件：`files.js:32` `listDirectory`、`:96-129` `writeTextFile`、`:109` create 前 realpath、`:268` `searchFiles`、`:159/186/223` in-progress `createDirectory`/`renamePath`/`deletePath`、`:140` `normalizeRelative`、`:150` 跳过 `..`、`:300` `GREP_SKIP`、`:313` `grepFiles`；`routes.js:198/214/226/238` in-progress `/grep`/`/mkdir`/`/rename`/`/delete`；`client.js:1672/1698/1730` 树操作、`:1981/2865` 查找、`:735` `collectMatches`、`:3653/3676` 搜索面板与 `/grep`；README 行号见 §5。

### 属于推断

- VS Code 新建文件/新建文件夹的内联输入、`a/b.py` 是否自动建父目录、删除确认框的具体按钮文案（Move to Trash / Delete Permanently）、删除目录是否默认递归、脏编辑器重命名是否允许：均按 VS Code 交互常识推断，未在 25 MB bundle 中逐条取证。
- 查找结果的 `n/m` 文案、F3 行为、替换全部是否单次撤销、正则替换捕获组：UI 行为推断（命令 id 已检索）。
- 搜索结果逐步出现（流式）、点击结果 reveal 的精确行为：推断；`search.maxResults` 默认值是检索到的。
- 当前实现中 `normalizeRelative` 的 `..` 行为是读代码直接看到的（`continue`），但“`a/../b` 会变成 `a/b`”是执行语义推断；未实际运行。
- `writeTextFile(create)` 在父目录不存在时返回 403 是读代码推断（`isInsideRootReal` 对 `realpathSync` 失败返回 false），未实际发请求验证。

> 升级为“检索”的最小动作：对 `workbench.desktop.main.js` 做单条 `Select-String`/`indexOf`（不整份解析），或对临时工作区发一次 `/file`、`/mkdir` 请求；本次按“只读、不运行”约束未做。

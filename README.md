# dsh-code-editor

在 DeepSeek Harness Web 的**右侧栏**里打开一个类似 VS Code 的代码编辑器：浏览当前会话的工作区、多标签打开文件、语法高亮编辑，并直接保存回磁盘。

## 功能

- **右侧栏标签页**：在右侧栏的引导页里新增「代码编辑器」卡片，点击即打开；标签页在切换会话/面板时保留（`keepMounted`）。
- **文件树**：按目录懒加载，目录优先排序，点击文件名打开；可刷新。
- **多标签编辑器**：标签显示文件名、未保存圆点、关闭按钮；关闭有未保存内容时二次确认。
- **查看方式下拉菜单**（类似 vs Code 的 Reopen Editor With / Markdown 预览）：活动标签上的 `⌄` 打开菜单，可在「代码编辑器 / Markdown 编辑器 / 文本编辑器 / Markdown 预览」之间切换；Markdown 文件提供渲染预览，非 Markdown 文件只提供两种编辑模式。选择会按文件记住。
- **语法高亮**：JS/TS、JSON、CSS、HTML/XML/SVG、Markdown、Python/Shell/YAML、SQL、Go/Rust/Java/C、diff 等按扩展名识别。
- **编辑体验**：行号栏、Tab/Shift+Tab 缩进、回车自动缩进、`{`/`(` 后自动补一层缩进，状态栏显示行列号、编码、换行符。
- **保存**：`Ctrl/Cmd+S` 或工具栏按钮；写入是原子的（临时文件 + rename），并用打开时的 mtime 做冲突检测——磁盘上已被改过就提示「重新加载 / 强制保存」。
- **快速打开**：`Ctrl/Cmd+P` 按文件名搜索（有界的目录遍历，跳过 `node_modules`、`.git` 等）。
- **工作区根目录**：默认当前会话的 `cwd`，可手动输入其他绝对路径切换。
- **新建文件**：工具栏「新建文件」，输入相对路径即可创建并打开。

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

## 使用的 DSH 扩展点

| 半边 | 内容 |
| --- | --- |
| Host | `index.js` + `lib/*`：`webServer` 上的同源文件接口（`/plugins/dsh-code-editor/*`） |
| Client | `client.js`：`ctx.sidebarRightTabs.register({ id, kind, title, guide, keepMounted })` 注册标签类型，`sidebar.right.pane.tab` / `sidebar.right.pane.tab.title` 键控槽位挂载面板与标签标题 |

浏览器半不依赖任何 `@deepseek-ai/*` 包，只用 `react` 与浏览器 API，无构建步骤；样式只使用 `--dsw-alias-*` 主题变量，深浅色随宿主。

## 本机 HTTP 接口

前缀 `/plugins/dsh-code-editor`，全部要求显式的绝对路径 `root`，路径被限制在 root 内（拒绝 `..` 穿越与符号链接逃逸）：

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/info?root=` | 校验 root，返回 `defaultRoot`、单文件上限 |
| GET | `/tree?root=&path=` | 列一层目录（目录优先，最多 2000 条） |
| GET | `/file?root=&path=` | 读取文本文件（≤2 MB；二进制/超大返回明确错误码） |
| POST | `/file` | `{ root, path, text, expectedMtimeMs, create }` 原子保存，mtime 不匹配返回 409 `stale` |
| GET | `/search?root=&q=` | 有界遍历的快速打开（最多 8000 个文件） |

错误码：`outside-root`、`not-found`、`not-directory`、`not-file`、`binary`、`too-large`、`stale`、`invalid-root`、`read-failed`、`write-failed`、`invalid-request`、`network`。
带 `Origin` 头的跨站 POST 会被拒绝，第三方网页无法借这个接口改写你的文件。

## 验证

```bash
node scripts/verify.mjs                     # 20 项：Host 文件接口（含保存/冲突/穿越/二进制/搜索）
node scripts/test-client.mjs                # 29 项：无头渲染（注册 + 文件树 + 打开文件 + 高亮 + 行号 + 查看方式菜单 + Markdown 预览）
node scripts/test-host-entry.mjs            # 7 项：按加载器方式跑 apply()，确认路由注册与释放
node scripts/verify-live.mjs                # 8 项：对运行中的网关做真实读写（可用第二个参数指定端口）
node scripts/verify.mjs http://127.0.0.1:57573   # 附带真实网关探测
```

已在运行中的 DSH 上确认（不是只看安装结果）：

- 右侧栏 body 与 title 两个键控槽位都出现 `dsh-code-editor` 且 active（标签类型与面板已挂载）；
- 真实网关 `/file` 读写、原子保存、`409 stale` 冲突、新建文件、列目录、`403 outside-root` 穿越拒绝全部通过（`scripts/verify-live.mjs`）。

**已知限制**：

- 编辑面是「高亮层 + 透明 textarea」实现，超长文件（>160 KB）自动降级为纯文本高亮；不提供多光标、折叠、查找替换面板。
- 保存冲突只比较 mtime；同一时间戳内的外部修改无法检测。
- 视觉呈现（配色、行高对齐、深浅色）未经真实浏览器截图确认——本会话没有浏览器控制能力。
- 不监听文件系统变化，tree/文件内容需手动刷新。
- 二进制文件（含图片）不提供「预览」查看方式；查看方式菜单目前仅覆盖 Markdown。

## 目录

```
index.js            Host 入口（注册路由）
lib/routes.js       同源 HTTP 接口
lib/files.js        列目录 / 读文件 / 原子保存 / 快速打开
lib/paths.js        root 校验与路径包含
client.js           浏览器半：标签类型、面板、文件树、编辑器、高亮、查看方式、Markdown 预览、快速打开
cordis.patch.yml    bundle 补丁
scripts/            开发期验证脚本（不随包安装）
```

## 许可

MIT。与 Microsoft VS Code 无隶属关系；「类似 VS Code」仅指交互形态。

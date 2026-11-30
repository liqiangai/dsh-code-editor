# 独立 QA 报告 — dsh-code-editor 0.10.0（task-16：终端标签 + 可拖拽底部面板）— 复验修订版

- 任务：对 task-15 的终端标签/`/terminal/stream`/拖拽底部面板做独立验收；task-17 修复后复验并关闭 0.10.0 验收。
- 验收人：**tester4**（独立测试智能体，未参与实现；只改测试脚本与 `docs/qa/`，未改 `client.js` / `lib/**` / `README.md` / `package.json`，未 commit）。
- 日期：原始验收 2026-11-30 12:02–12:2x；**task-17 复验 12:27–12:4x**（Asia/Shanghai）。
- **结论：通过（0.10.0 验收关闭）。** task-17 修复后：
  - **D-1 中文输出乱码 → 已修复（复验通过）**：`echo 中文输出测试`、`type` 一个 GBK 文件、GBK+UTF-8 混流三种路径都无 U+FFFD；
  - **D-2 无活动文件时终端入口缺失 → 已修复（复验通过）**：header「终端」按钮、命令面板「打开终端」、`Ctrl+\`` 三个入口在 tabs=0 时均可用并能执行命令；
  - **D-3 ANSI 跨 chunk 残留 → 已修复（复验通过）**：两种不同分块点（`\u001b[3`+`1m`、`\u001b[31`+`m`）都渲染为纯文本、无 ESC 残留。
  - 最终数字：四套件 **7 / 198 / 403 / 7**（23 路由）；真实网关 **32/32 PASS**；独立探针 **30/30 PASS**。
  - 未关闭项只剩非阻塞观测：O-2（`cd` 不存在的目录不即时报错）、O-4（root 为空路径未端到端执行）及安全/盲区说明（见 §6/§7）。

---

## 1. 环境与被测对象

| 项 | 值 |
|---|---|
| 仓库 | `D:\workspace_ai\dsh-test\dsh-code-editor` |
| Git HEAD | `9b0b878`（main）＋**未提交**工作区改动（task-15 + task-17） |
| 工作区 | **dirty**；`scripts/test-client.mjs`、`scripts/verify.mjs`、`scripts/verify-live.mjs` 含验收方与实现方测试改动 |
| 冻结件（task-17 复验，sha256） | `client.js` **`e11642d2b9824b47d5488736b5b1c7f138e499dc516e8ffe94c4e62b235e9cf9`**；`lib/terminal.js` `1cd53dfc883a62adc438f9c2390d5216e5f8c9236e849e72c611d88a83018b82`；`lib/exec.js` `3ed949a7efac33ac40302180b7a6f8cf646ed5370b59f9581ae43d08d0a86cfb`；`lib/routes.js` `5eb8c6f10b02311428b3b4877b3525457bd37ee6917537a2327b948418ca8a45` |
| 上一轮（task-15）冻结件 | `client.js` `b2e850fc…`、`lib/terminal.js` `5a9e8f21…`、`lib/exec.js` `58c4f29c…`、`lib/routes.js` `50d315a7…` |
| Node / OS | v24.22.3 / Windows 11 家庭版 中文版 10.0.26300，区域 zh-CN，OEM 代码页 **936** |
| 真实 DSH 网关 | `http://127.0.0.1:54288`，task-17 后**已重载插件**，`/terminal/stream` 已注册；`live` 32 条全 PASS（重载瞬间第一次运行出现过全路由 405 的短暂窗口，等待重载完成后恢复，见 O-8） |
| 说明 | Host 端证据来自「按加载器方式 `apply()`＋真实 loopback HTTP」的独立进程（`probe-0.10.0.mjs`/`verify.mjs`）以及真实网关（`verify-live.mjs`）；客户端证据来自 stub React 无头 harness（`test-client.mjs`） |

---

## 2. 命令与数字（原始验收 → task-17 复验）

数字口径：每行以行首 `PASS`/`FAIL`/`SKIP` 计数；`GAP` 是验收方登记的需求缺口（本轮已全部转成真实 check 并通过）。

| 命令 | task-15 实现基线 | 原始验收（发现 D-1/D-2/D-3） | **task-17 复验（最终）** |
|---|---|---|---|
| `node scripts/check-files.mjs` | 7 | 7 | **PASS 7 / FAIL 0** |
| `node scripts/verify.mjs` | 184 | 192（+8 真实 HTTP 终端检查） | **PASS 198 / FAIL 0 / SKIP 1**（+6 条 GBK/UTF-8 解码检查；SKIP=本地进程无 live 网关，属预期） |
| `node scripts/test-client.mjs` | 356 | 382（+26 对抗检查，2 GAP） | **PASS 403 / FAIL 0 / GAP 0**（实现方 task-17 把 2 条 GAP 转成 check、新增 15 条；验收方复验再加 6 条独立复核） |
| `node scripts/test-host-entry.mjs` | 7（23 路由） | 7（23 路由） | **PASS 7 / FAIL 0（23 路由）** |
| `node scripts/verify-live.mjs http://127.0.0.1:54288` | 30（任务描述称 31） | **30 PASS / 2 SKIP**（旧网关） | **PASS 32 / FAIL 0 / SKIP 0**（2 条终端 live 转 PASS） |
| `node docs/qa/probe-0.10.0.mjs` | — | 27 PASS / 1 FAIL（D-1） | **PASS 30 / FAIL 0 / SKIP 0**（新增 2 条独立 D-1 复验） |

原始输出：`docs/qa/logs-0.10.0/`（`check-files.log`、`verify.log`、`test-client.log`、`test-host-entry.log`、`verify-live.log`、`probe-0.10.0.log`、`cmd-encoding.log`；目录被 `.gitignore` 的 `*.log` 忽略）。

复现：

```powershell
cd D:\workspace_ai\dsh-test\dsh-code-editor
node scripts/check-files.mjs
node scripts/verify.mjs
node scripts/test-client.mjs
node scripts/test-host-entry.mjs
node scripts/verify-live.mjs http://127.0.0.1:54288
node docs/qa/probe-0.10.0.mjs
```

---

## 3. 功能矩阵（最终，全部实际执行）

证据记号：`C:` = `scripts/test-client.mjs`；`V:` = `scripts/verify.mjs`；`P:` = `docs/qa/probe-0.10.0.mjs`；`L:` = `scripts/verify-live.mjs`。

### 3.1 终端标签与入口

| 验收点 | 最终结果 | 证据 |
|---|---|---|
| 终端 tab 存在、点击切换 | **PASS** | C `terminal: the bottom panel has a terminal tab`、`terminal: clicking the tab shows the terminal view` |
| 与输出/测试/问题互斥 | **PASS** | C `adversarial: only the terminal view is mounted while its tab is active` |
| 空态提示 | **PASS** | C `terminal: clear wipes the output without a host request`（「终端已就绪」） |
| 无活动文件（面板开）时终端可用、cwd=root | **PASS** | C `adversarial: every tab can be closed for the no-file scenario`、`terminal still streams with no file open (cwd = workspace root)` |
| **无活动文件时能打开终端（D-2）** | **PASS（修复）** | C `adversarial: with no file open and the panel closed the terminal can be opened`；header 按钮、命令面板、`Ctrl+\`` 三条入口见 §4 |
| 面板关闭后再打开终端 | **PASS** | C `terminal: closing the panel hides it again`、`terminal: Ctrl+` reopens the bottom panel on the terminal tab` |
| 无活动文件时 header「终端」按钮打开并执行 | **PASS** | C `reverify D-2: the header terminal button exists with no active file and the panel closed`、`…opens the terminal view`、`…runs commands at the workspace root`（tabs=0，body.cwd=`/tmp/work`） |
| 命令面板「打开终端」 | **PASS** | C `reverify D-2: the command palette lists an Open terminal command`（17 行）、`…opens the terminal with no active file` |
| `Ctrl+\`` 切换底部面板并聚焦终端 | **PASS** | C `terminal: Ctrl+`' closes the bottom panel`、`…reopens … on the terminal tab`、`the shortcut-opened terminal executes commands` |

### 3.2 `/terminal/stream`（真实 HTTP）

| 验收点 | 最终结果 | 证据 |
|---|---|---|
| echo 流式输出（start→stdout→done） | **PASS** | V/P `terminal: echo streams stdout…` |
| 多行输出 | **PASS** | V `terminal: shell & runs both commands (multi-line output)`、P `terminal: shell operators produce multi-line output` |
| **中文输出（UTF-8 不乱码，D-1）** | **PASS（修复）** | V `terminal: cmd.exe GBK output is decoded instead of becoming U+FFFD`（`"中文输出测试"`）、`terminal: modern UTF-8 output is still decoded correctly`、`terminal: GBK and UTF-8 chunks can mix in one command`；P `terminal: Chinese output via the shell builtin is UTF-8 (D-1 re-verified)`、`terminal: GBK text from a legacy tool (type) is decoded…`、`terminal: GBK and UTF-8 output mix in one command` |
| 非零退出码 | **PASS** | V `terminal: reports a non-zero exit code`、P `…done.code`；客户端 C `adversarial: a non-zero exit code is surfaced as a 退出码 banner` |
| stderr 内容 | **PASS** | V/P `terminal: stderr is streamed as its own event kind` |
| GET → 405（allow: POST） | **PASS** | V `terminal: GET is a method-not-allowed 405`；P `terminal: GET is 405 with allow: POST` |
| 空命令 400 / 超长 400 / 4000 可执行 | **PASS** | V/P 对应检查：`blank command is 400`、`4001 characters is 400`、`a 4000-character command is accepted` |
| cwd 越界 403 / 不存在 400 / 文件 cwd 400 / 相对 cwd 400 | **PASS** | V `terminal: a cwd outside the root is 403 outside-root`；P 四条同组检查 + `terminal: a cwd behind a junction leaving the root is 403` |
| 非法 root 400；被拒请求不执行命令 | **PASS** | V `terminal: a non-absolute root is 400 invalid-root`；P 同名 + `terminal: a rejected cwd never executes the command` |
| 客户端断开后子进程被杀 | **PASS** | V `terminal: a client disconnect kills the running child`（pid 存活探测）；P 同名检查（tasklist） |
| 正常命令不被 res close 误取消 | **PASS** | V `terminal: a normal run is not cancelled by the response closing` |
| 并发流互不串扰 | **PASS** | P `terminal: two concurrent streams stay independent` |
| >512 KiB 输出打 truncated 标记 | **PASS** | P `terminal: stdout beyond 512 KiB sets done.truncated` |
| shell 元字符/引号原样进 shell | **PASS** | V `terminal: quoted & is literal and pipes reach the shell`；P `terminal: quoted metacharacters stay literal and pipes reach cmd`、`an unquoted && is shell syntax, not escaped`；C `adversarial: shell metacharacters and quotes are forwarded verbatim` |

### 3.3 内置命令、历史、停止

| 验收点 | 最终结果 | 证据 |
|---|---|---|
| `clear` 清屏不发 Host；`pwd`/`help` 本地应答 | **PASS** | C `terminal: clear wipes the output without a host request`、`adversarial: pwd and help are answered locally…` |
| `cd sub` / `cd ..` / 拒绝 `../..` 与绝对路径 | **PASS** | C `terminal: cd changes the directory locally`、`cd .. returns to the root prompt`、`cd refuses to leave the workspace root`、`adversarial: cd refuses an absolute Windows path locally` |
| **`cd "sub dir"` / `cd 'single dir'` 引号（O-1）** | **PASS（修复）** | C `terminal: cd accepts a double-quoted directory`、`…accepts a single-quoted directory`、`quoting does not move the prompt outside the root` |
| 命令在 cd 后目录执行 | **PASS** | C `terminal: commands run in the cd-ed directory` |
| 历史 ↑/↓、上限 50、回到底部清空 | **PASS** | C `terminal: ↑ recalls the previous command`、`↓ clears the input again`、`55 rapid commands…`、`history keeps the newest 50…`、`walking past the newest history entry clears the input` |
| 长命令 → 停止按钮；停止 abort + 「已停止」+ 隐藏按钮 | **PASS** | C `terminal: a running command offers a stop button`、`stop aborts the request and reports 已停止`、`adversarial: stop aborts…without a done banner` |
| 停止后立即再执行 | **PASS** | C `adversarial: a fresh command runs immediately after a stop` |
| 运行中再回车不产生并发流（且有提示，O-5） | **PASS（修复）** | C `adversarial: a command submitted while another is running never reaches the host`、`terminal: Enter while a command runs prints a hint instead of vanishing`（「命令运行中」） |
| Host 4xx 错误在输出中显示 | **PASS** | C `terminal: a host error message is surfaced in the output` |

### 3.4 可拖拽底部面板

| 验收点 | 最终结果 | 证据 |
|---|---|---|
| 默认 240；把手 `role=separator`/`aria-orientation=horizontal`/`tabIndex=0`/aria-valuemin-max-now | **PASS** | C `height: the bottom panel starts at the default height`、`the grip is an accessible horizontal separator`、`adversarial: the grip reports aria-valuemin/valuemax/valuenow`（120/560/240） |
| mousedown+mousemove 改高度；min 120 / max 70%；双击 240 | **PASS** | C `dragging up grows the panel`、`dragging stops at 70%…`（fallback 800→560）、`stops at the 120px minimum`、`double click restores the default height` |
| localStorage 持久化；损坏值 clamp；抛错/缺失回退 | **PASS** | C `the drag persists the height in localStorage`、`adversarial: corrupted and out-of-range stored heights clamp safely`、`a throwing localStorage…`、`a missing localStorage falls back without throwing` |
| 拖拽 user-select、mouseup 清理、连续拖拽不叠加 | **PASS** | C `dragging disables text selection`、`releasing the grip ends the drag`、`movement after release is ignored`、`adversarial: a second mousedown does not stack…`、`a second drag starts from the current height` |
| 键盘 ↑/↓ 24px、Home 重置 | **PASS** | C `height: ArrowUp grows by one step`、`ArrowDown shrinks by one step`、`Home restores the default height` |
| 切 tab 高度保持、切回内容保持 | **PASS** | C `adversarial: switching to the output tab…keeps the panel height`、`returning to the terminal keeps its output, cwd prompt and height` |
| **`pwd` 用平台分隔符（O-3）** | **PASS（修复）** | C `terminal: pwd uses the platform path separator`（`navigator.platform='Win32'` → `C:\tmp\work\sub\dir`） |

### 3.5 真实网关（54288，task-17 后已重载）

| 验收点 | 最终结果 | 证据 |
|---|---|---|
| 既有 30 条 live 检查（文件/树/watch/envs/tests/ruff/符号/定义/文件操作/run-all） | **PASS 30** | 全绿 |
| **echo 经网关跑通** | **PASS** | L `live: terminal echo streams through the gateway`（status 200，3 events，「live-gateway-terminal」） |
| **网关返回非零退出码** | **PASS** | L `live: terminal reports a non-zero exit code through the gateway`（done.code=5） |

---

## 4. 复验记录（task-17：修复项与独立验证）

### 4.1 D-1 中文编码（高，已修复并复验通过）

- **修复方式**：`lib/terminal.js` 新增流式解码器（挂载在 `/terminal/stream` 的 stdout/stderr 回调）：逐块先按 UTF-8 fatal 解码；末尾不完整序列截为 pending 等下一块；非 UTF-8 则按 `gb18030` 兜底；结束时 flush pending。
- **独立验证（本验收方新增，不复用实现方断言）**：
  - P `terminal: Chinese output via the shell builtin is UTF-8 (D-1 re-verified)`：`echo 中文输出测试` → `"中文输出测试\r\n"`，无 U+FFFD；
  - P `terminal: GBK text from a legacy tool (type) is decoded, not U+FFFD (D-1 re-verified)`：把 GBK 字节 `d6d0cec4` 写入 `gbk.txt` 后 `type gbk.txt` → `中文`（验证非 UTF-8 字节路径，不只 echo）；
  - P `terminal: GBK and UTF-8 output mix in one command`：`echo 中文-gbk & node -e "console.log('中文-utf8')"` → 两段都正确；
  - V 另含 3 条端到端 + 3 条解码器单测（`UTF-8 character split across chunks stays pending`、`GBK bytes fall back to gb18030`、`pending bytes are flushed as a last resort`）。
- 旧缺陷的最小复现（历史记录）仍见 `docs/qa/logs-0.10.0/cmd-encoding.log`：修复前 `echo 中文` 输出原始字节 `d6d0cec4` 被按 UTF-8 解码成 11 个 U+FFFD。

### 4.2 D-2 无文件时终端入口（中，已修复并复验通过）

- **修复方式**：header 新增「终端」按钮（root 非空即可用，不要求 active）；命令面板新增「打开终端」；`Ctrl+\``（可切换关闭/打开并聚焦终端）。
- **独立验证**：
  - C `reverify D-2: the header terminal button exists with no active file and the panel closed`（tabs=0，面板关闭，按钮存在）；
  - C `reverify D-2: the header button opens the terminal view`、`…runs commands at the workspace root`（真实发 `/terminal/stream`，body.root/cwd=`/tmp/work`）；
  - C `reverify D-2: the command palette lists an Open terminal command`（17 行中含「打开终端」）、`…opens the terminal with no active file`；
  - C `terminal: Ctrl+`' closes/reopens …`、`the shortcut-opened terminal executes commands`；
  - 面板关闭后仍可再次打开：C `terminal: closing the panel hides it again` + 上述入口。

### 4.3 D-3 ANSI 跨 chunk（低，已修复并复验通过）

- **修复方式**：append 层改为有状态 stripper（pending carry：`\u001b[3` + `1m` 拼接后再判断完整序列，未完成片段留在 pending；关闭/清空时 reset）。
- **独立验证**：
  - C `adversarial: ANSI sequences split across stream chunks are stripped as one sequence`（stub 分两块 `\u001b[3` / `1mred\u001b[0m tail` → `red tail`）；
  - 本验收方新增第二分块点 C `reverify D-3: a differently split ANSI sequence is stripped as one sequence`（`\u001b[31` / `mGREEN\u001b[0m done` → `GREEN done`，无 ESC）；
  - 真实 `split-ansi` 与 `split-ansi-2` 两种 chunk 边界都验证。

### 4.4 观察项修复（task-17 顺手项）

- **O-1 `cd` 引号**：C `cd accepts a double-quoted directory`、`…single-quoted directory`、`quoting does not move the prompt outside the root`（`cd "sub dir"` → prompt `sub dir>`；`pwd` 显示 `/tmp/work/sub dir`）。
- **O-5 运行中回车**：C `terminal: Enter while a command runs prints a hint instead of vanishing`（输出「命令运行中，按「停止」或等待完成」，且不发新请求）。
- **O-3 `pwd` 分隔符**：C `terminal: pwd uses the platform path separator`（`navigator.platform='Win32'` → `C:\tmp\work\sub\dir`；无头 harness 的默认 navigator 无 platform 时保持 `/`，与旧断言兼容）。

---

## 5. 缺陷处置表

| # | 缺陷 | 原严重度 | 状态 | 复验证据 |
|---|---|---|---|---|
| D-1 | `/terminal/stream` 中文输出乱码（cmd/OEM 字节按 UTF-8 解码） | 高 | **已修复（复验通过）** | P ×3 D-1 检查 + V ×6 解码检查；`echo 中文输出测试`、`type gbk.txt`、GBK+UTF-8 混流全部无 U+FFFD |
| D-2 | 无活动文件时终端入口缺失 | 中 | **已修复（复验通过）** | C header 按钮 ×3、命令面板 ×2、`Ctrl+\`` ×3；tabs=0 场景真实发请求 |
| D-3 | ANSI 序列跨 chunk 不被剥离 | 低 | **已修复（复验通过）** | C 两种分块点 + 真实 stub 流 |

### 仍保留的观测项（非阻塞）

- **O-2（未修）** `cd nope` 不校验目录存在：客户端只改 cwd，下一条命令才 400「The working directory does not exist.」。建议后续 cd 时就地提示。
- **O-4（未变）** root 为空：会话 cwd 为空时 root 恒为 `''`，终端发 `root:''`，Host 返回 400 invalid-root（P `a non-absolute root is 400 invalid-root` 覆盖 Host 侧）；客户端路径受单实例 harness 限制仍未端到端执行（见 §7）。
- **O-6（设计限制）** 每条命令新 shell：env/服务端 cd 不持久；cwd 由客户端模拟并逐条校验。
- **O-7（设计）** 停止后服务端以 `cancelled:true` 结束但无观察者；客户端显示「已停止」、不显示退出码（符合预期）。
- **O-8（已解决）** 真实网关旧进程：task-17 后已重载，`/terminal/stream` 注册；复验时 **live 32/32 PASS**。注意：重载刚完成瞬间第一次运行出现过全路由 405 的短暂窗口（插件的 host 路由注册切换中），等待数秒重跑即恢复——自动化脚本若紧接重载运行，建议先 `GET /plugins/dsh-code-editor/info` 探活再跑。
- **O-9（已过时）** 早期任务描述称 live 基线 31 条，实测旧版 30 条；本轮新增 2 条后为 32 条，全部 PASS。
- **O-10（安全，保留）** 插件层无 Origin/CSRF 校验（依赖网关），NDJSON 明文回显命令与输出（见 §6）。

---

## 6. 安全与限制评估（重点，复验后更新）

**结论不变：`/terminal/stream` 是一个「以 Host 用户权限执行任意命令」的真实终端，不是沙箱。**

1. **权限模型**：`lib/terminal.js` 把用户输入原样交给 shell（Windows `cmd.exe /d /s /c`，POSIX `/bin/sh -lc`），子进程继承 DSH Host 进程的用户身份与完整环境变量。命令可读写该用户可访问的任意文件（含工作区外、凭证）、访问网络、安装/启动程序、持久化。源码注释亦明确 “runs whatever the user types with the Host user's full privileges… a real shell, not a sandbox”。
2. **cwd 校验边界**：只保证**起始目录** realpath 在 workspace root 内（含 junction/symlink 逃逸检查，403/400 已实测），不阻止命令内部 `cd ..`、绝对路径或删除 root 外文件（P `the command itself may leave the workspace root` 证实）。不要把它当 workspace 沙箱。
3. **注入面**：不存在传统“命令注入”（用户就是命令作者）；`& | " % ^` 均按 shell 语义执行（需求）。真正的风险是**谁能触发该 POST**：路由在本机网关，插件层无 Origin/CSRF 校验（依赖 DSH 网关/同源策略）。若网关允许跨站 JSON 请求、或本机存在恶意进程/被提示注入的 agent 拿到同源权限，即等价 Host 命令执行。建议：网关/插件加 Origin 校验；终端做成显式确认/开关；不要在低信任页面/iframe 暴露该面板。
4. **编码（D-1 修复后）**：非 UTF-8 OEM 代码页 Windows 上，cmd 内建/传统程序输出由状态解码器按 gb18030 兜底，中文（GBK/GB18030）已正确；但这是**启发式**：其它本地代码页（Big5、Shift-JIS 等）仍可能错误解码，二进制输出会被当文本渲染（无崩溃但显示乱码）；极端情况下「恰好合法的 UTF-8 与 GBK 字节」存在歧义。UTF-8 子进程（node/python）与 GBK 混流已验证可用。
5. **资源与终止**：命令长度 4000；单流累积 512 KiB（truncated 标记，onData 仍全量下发、客户端 2000 行截断）；10 分钟超时；停止/断连 SIGTERM/taskkill 树 → 2s 后强制（实测子进程被杀）；stdin 为 `ignore`。
6. **交互能力限制**：无 PTY / 无 stdin / 每条命令新 shell → `vim`、`top`、`ssh` 密码提示、持续会话任务不可用；ANSI 颜色被剥离而非渲染（跨块已正确处理）；env 与 cd 不跨命令持久；`clear/cd/pwd/help` 为客户端模拟（不发 Host）。
7. **UI 提示**：终端底部有「内置命令：clear、cd、pwd、help；其余命令以 Host 用户权限执行」，但无二次确认、无危险命令拦截——设计选择，需在 README/发布说明明确写出。

---

## 7. 测试盲区（复验后）

1. **无真实 Electron/浏览器交互**：拖拽手感、光标变化、user-select 实际效果、滚动贴底、焦点环、aria-live 播报仍只在 stub React + CSS 断言层验证。
2. **真实 Windows 浏览器的 pwd 分隔符分支**：`navigator.platform='Win32'` 只用于单测替换；无头 harness 默认 navigator 无 platform，真实 Electron 里的 `\` 路径未端到端执行（逻辑单测已覆盖）。
3. **编码启发式边界**：只验证了 GBK/GB18030 与 UTF-8（含混流、split pending、flush）；其它代码页、非法字节、二进制输出未系统验证。
4. **无真实 PTY**：交互式程序、Ctrl+C、窗口缩放后的 70% clamp 真实高度（测试用 fallback 800）未验证。
5. **单实例 headless harness**：root 为空时的终端请求（O-4）、初始 localStorage 损坏值、刷新后高度恢复仍未端到端执行（clamp/回退有单测）。
6. **超时路径**：10 分钟超时未实测（避免测试过长）；停止/断连只在 2s grace + 4s 观察窗内验证。
7. **安全评估为设计/权限层判断**：未做渗透，未验证网关鉴权/跨站策略；未测多用户/多会话隔离。
8. **平台**：只在 Windows 11 zh-CN 执行；POSIX `/bin/sh -lc` 分支未运行。
9. **大输出可视区**：>512 KiB 只验证 truncated 标记；2000 行截断只做无头断言，未在真实滚动区验证性能。

---

## 8. 复现与日志

```powershell
cd D:\workspace_ai\dsh-test\dsh-code-editor
node scripts/check-files.mjs                          # PASS 7 / FAIL 0
node scripts/verify.mjs                               # PASS 198 / FAIL 0 / SKIP 1（本地无 live 网关）
node scripts/test-client.mjs                          # PASS 403 / FAIL 0 / GAP 0
node scripts/test-host-entry.mjs                      # PASS 7 / FAIL 0（23 路由）
node scripts/verify-live.mjs http://127.0.0.1:54288   # PASS 32 / FAIL 0 / SKIP 0（重载后）
node docs/qa/probe-0.10.0.mjs                         # PASS 30 / FAIL 0 / SKIP 0
```

原始输出：`docs/qa/logs-0.10.0/`（7 个日志，`*.log` 被 `.gitignore` 忽略）。
本报告写入范围：`docs/qa/probe-0.10.0.mjs`、`docs/qa/report-0.10.0.md`、`docs/qa/logs-0.10.0/*`、`scripts/test-client.mjs`、`scripts/verify.mjs`、`scripts/verify-live.mjs`；**未改** `client.js` / `lib/**` / `README.md` / `package.json`；**未 commit**。

---

## 9. 任务板

- task-16：**复验完成，标记 completed**（0.10.0 验收关闭）。
- 遗留：O-2、O-4 两条非阻塞观测 + §6/§7 的安全与盲区说明；如需继续，建议把 `cd` 目录存在性校验与 root-empty 客户端路径补成后续小任务。

# 独立 QA 报告 — dsh-code-editor 0.18.3 回收站增强验收（task-57）

- 任务：验收 task-56「彻底删除确认、撤销、跨卷回退、可选系统回收站」：确认框/撤销/EXDEV 注入矩阵/系统回收站（含 Windows 真机）+ UI 模式切换；只写 `scripts/` 与 `docs/qa/`，不改 `client.js`/`lib`/`README.md`/`package.json`，未 commit。
- 验收人：**tester4**（独立测试智能体）。
- 日期：2026-12-04（Asia/Shanghai）。
- **结论：通过，可发布 0.18.3。** 四套件 + live 全绿；EXDEV/系统回收站/撤销/确认矩阵全部符合预期；未发现 FAIL 级源码缺陷，记录 2 条非阻塞 UX 观察（§7）。

---

## 1. 环境与冻结指纹

| 项 | 值 |
|---|---|
| 仓库 | `D:\workspace_ai\dsh-test\dsh-code-editor` |
| Git HEAD | `c4cd9ee` *Release 0.18.2: draggable splitter between the file tree and the editor* |
| 工作区 | dirty：`client.js`/`lib/trash.js`/`lib/settings.js`/`lib/routes.js`（0.18.3 未 commit）、`README.md`/`package.json`（发布批）、`scripts/verify.mjs`/`scripts/test-client.mjs`（实现方 + 本轮新增） |
| `client.js` sha256 | **`1cbcc35a283d0f0b5a5d7f33085c43d684ccf539a9d9e0efebc8781cb954b5de`** |
| `lib/trash.js` sha256 | **`5578d4c7399a4827abd0011fa24eca991ba20bb80b4a674e7d469a65be875daa`** |
| `lib/settings.js` sha256 | **`c125870265a7e70cd4b87ba3c24acc5af0a05d7fe5fa8bfae52451ce43a447c7`** |
| 路由 | **39** |
| live | **`http://127.0.0.1:58882`** → 38/38 PASS |
| OS | Windows 11 家庭版 中文版 10.0.26300（系统回收站真机测试） |

---

## 2. 数字

| 命令 | 实现方基线 | **本轮最终** | 说明 |
|---|---|---|---|
| `node scripts/check-files.mjs` | 7 | **PASS 7 / FAIL 0** | |
| `node scripts/verify.mjs` | 368 | **PASS 377 / FAIL 0 / SKIP 1 / GAP 0** | +9 条 tester4 主机对抗（EXDEV/系统回收站/配置） |
| `node scripts/test-client.mjs` | 874 | **PASS 885 / FAIL 0 / GAP 0** | +11 条 tester4 客户端对抗（确认/撤销/模式） |
| `node scripts/test-host-entry.mjs` | 7 | **PASS 7 / FAIL 0（39 路由）** | |
| `node scripts/verify-live.mjs http://127.0.0.1:58882` | 38 | **PASS 38 / FAIL 0 / SKIP 0** | |
| i18n | 386 | **zh 386 / en 386，键集一致** | 客户端字典断言 |

**FAIL：0。** 日志：`docs/qa/logs-0.18.3/`（5 个）。

---

## 3. 确认框（彻底删除 / 清空）

| 验收点 | 结果 | 证据 |
|---|---|---|
| 单条彻底删除：确认框含条目名 + `不可恢复`；取消不发请求、不删行 | **PASS** | 实现方 `trash purge: cancelling…`；本轮 `the single-entry purge confirm names the item and cancelling sends no request`（label 含 `one.txt`/`不可恢复`，purge 调用 +0，行仍在） |
| 清空：确认框含**精确项数** + `不可恢复`；取消保留全部 | **PASS** | 实现方 `trash clear: cancelling…`；本轮 `the clear confirm states the item count and cancelling keeps all entries`（`2 项`，purge +0，两行仍存在） |
| 空回收站：清空按钮禁用、无条目行、空态文案 | **PASS** | 本轮 `an empty workspace bin disables clear and offers no rows`（disabled=true、rows=0、`回收站为空`） |
| 系统模式下清空禁用 | **PASS** | 实现方 `trash mode: system mode explains…`（`dsh-ce-trash-clear[disabled]`） |

---

## 4. 撤销（toast）

| 验收点 | 结果 | 证据 |
|---|---|---|
| 删除后 toast 出现「撤销」动作 | **PASS** | 实现方 `trash undo: deleting a file shows an undo action in the toast` |
| 点击撤销调用 `/trash/restore` 恢复最近一条并刷新树/面板 | **PASS** | 实现方 `clicking undo restores the latest entry and refreshes the tree` |
| 连续删除只撤销最近一条，前一条留在回收站 | **PASS** | 实现方 `only the most recent deletion is undone`；本轮 `undo restores only the most recent file and leaves the earlier one in the bin`（restore body=第二次删除的 id，仅 1 次请求） |
| 409 冲突不覆盖、条目保留、树不出现文件 | **PASS** | 实现方 `a conflict reports… without overwriting`；本轮 `a conflicting undo keeps the bin entry and never creates the file`（toast 含 `原路径已存在`/`未覆盖`；entry 仍在；树无该节点） |
| toast 6s 后自动消失（动作与文案均消失） | **PASS** | 本轮 `the undo action disappears after the six-second toast window`（等待 6.2s 后 action=0 且文案不再含「已移到回收站」） |
| 撤销后 toast 动作消失 | **PASS** | 实现方 `the undo toast disappears after it is used` |

---

## 5. EXDEV（跨卷）注入矩阵

通过 `movePathWithFallback(from, to, { rename, cp })` 注入真实 EXDEV 错误（独立于实现方测试的新增用例）：

| 验收点 | 结果 | 证据 |
|---|---|---|
| 同卷 rename 成功时不触发 copy 回退 | **PASS** | 本轮 `a same-volume rename succeeds without touching the copy fallback`（method=rename，cp 未被调用，目标存在） |
| EXDEV 文件 → copy+delete，内容完整、源消失 | **PASS** | 实现方 `EXDEV falls back to copy+delete for a file` |
| EXDEV 目录 → 递归 copy，嵌套内容完整 | **PASS** | 实现方 `EXDEV falls back to a recursive directory copy` |
| copy 失败：目标半成品清理、源保留（文件） | **PASS** | 实现方 `a failed copy keeps the source and cleans the destination`（ENOSPC） |
| copy 失败：目录部分拷贝回滚、源目录完整（目录） | **PASS** | 本轮 `a partial directory copy is rolled back and the source directory survives intact`（ENOSPC，`tree-partial` 不存在，源 `nested/keep.txt` 完好） |
| restore 完整性：中文/空格目录经回收站往返，嵌套内容保持 | **PASS** | 本轮 `directory restore keeps nested content and a restore conflict never overwrites`（trash 200 / restore 200 / 冲突 409，目标内容未被覆盖） |

---

## 6. 系统回收站

### 6.1 配置与平台计划

| 验收点 | 结果 | 证据 |
|---|---|---|
| `config.trashMode` 默认 workspace；POST system 持久化；未知值回退 workspace | **PASS** | 实现方 `config: trashMode defaults…`、`persists system and rejects unknown values`、`unknown trashMode falls back` |
| 非法类型（`42`、`null`、`bogus`）均回退 workspace | **PASS** | 本轮 `bogus, numeric and null trashMode values all fall back to workspace` |
| Windows 计划：路径只经 `CE_TRASH_PATH` 环境变量，绝不拼进命令串；file/dir 分支用 `DeleteFile`/`DeleteDirectory`+`SendToRecycleBin` | **PASS** | 实现方 + 本轮 `Windows system plans pass paths via env and never splice them into the command`（含空格/中文路径） |
| macOS 用 osascript argv、Linux 用 `gio trash --` | **PASS** | 实现方两条（`system trash: macOS/Linux…`） |
| 501：helper 缺失 → `system-trash-unavailable`/501 | **PASS** | 实现方 `a missing helper returns 501` |
| 501：helper 非零退出 → 501 + 「Switch back…」提示，源文件保留 | **PASS** | 本轮 `a non-zero system helper exit maps to 501 with the switch-back hint`（stderr=no such helper，源仍在） |

### 6.2 Windows 真机（文件 + 目录）

| 验收点 | 结果 | 证据 |
|---|---|---|
| config=system 后删除**文件**：源消失、`mode=system`、不写 `.ce-trash`、不出现在工作区列表 | **PASS** | 本轮 `real Windows system bin deletes a file and a directory without touching .ce-trash`（file 200/system、源不存在、无 `.ce-trash`、list=[]） |
| 显式 `mode:'system'` 删除**目录**（config 已回 workspace 也应覆盖）：源目录消失、`mode=system`、无 `.ce-trash` | **PASS** | 同上（dir 200/system、`dsh-ce-t57-osdir` 不存在） |
| 无仓库 root（普通临时目录）在系统模式下可用 | **PASS** | 以上两例均为非 git 临时目录 |
| 显式 `mode:'workspace'` 覆盖持久化的 system 配置：写 `.ce-trash` 且列表可见 | **PASS** | 本轮 `an explicit workspace mode overrides the persisted system config`（override.txt 在列表中，`.ce-trash` 存在） |
| 测试产生的系统回收站条目清理（按唯一前缀 `dsh-ce-t57-*` 用 Shell COM 永久删除） | **PASS（best-effort）** | 本轮 `this run's items were cleaned from the OS recycle bin (unique name prefix)`（PowerShell COM 执行成功；未二次枚举计数） |

---

## 7. UI 模式切换与观察

| 验收点 | 结果 | 证据 |
|---|---|---|
| 切到系统模式 POST `trashMode=system`，aria-pressed 联动；切回 workspace 持久化 | **PASS** | 实现方 `trash mode: switching to the system bin…`、`switching back…` |
| 系统模式文案说明 OS 回收站无法列出/恢复；清空按钮禁用 | **PASS** | 实现方 `system mode explains…` |
| 系统模式删除使用系统回收站措辞的确认与 toast，不写工作区回收站 | **PASS** | 实现方 `a system-mode delete uses the system-bin confirm and toast` |
| 系统模式不请求工作区列表；切回后控件恢复、手动刷新重新拉取 | **PASS** | 本轮 `system mode skips the list request, switching back restores controls and refresh refetches`（list 17→17→17→18） |
| config 写失败：错误 toast 展示，重试 workspace 成功并持久化 | **PASS** | 本轮 `a failed config write shows an error and retrying workspace mode persists it`（toast `操作失败：config write failed`，serverMode 仍 workspace，重试后 workspace） |

**观察（非阻塞，无缺陷单）**

- **O-1**：config 写失败时 UI 先乐观切到 system（`aria-pressed=true`），失败后不回滚，需再次点击 workspace 才恢复；服务端仍保持 workspace。属可接受的乐观更新 UX，但会短暂误导面板（本轮断言只要求错误提示 + 可重试）。
- **O-2**：从系统模式切回工作区模式后不自动重新拉取列表（`17→17`），需点「刷新」才重新读取（`→18`）。数据可能落后，但显式刷新可用。
- **O-3**：Windows 真机系统删除后，测试清理用 Shell COM 按唯一前缀永久删除回收站条目，未二次枚举验证；不排除 COM 静默失败。
- **O-4**：验收会临时切换真实用户配置（`~/.dsh/plugin-data/dsh-code-editor/settings.json` 的 `trashMode`），结束时已恢复原始值；其余配置未改。

---

## 8. 新增对抗测试（20 条，全部 PASS）

**主机（`scripts/verify.mjs`，368→377，+9）**

1. `tester 0.18.3: a same-volume rename succeeds without touching the copy fallback`
2. `tester 0.18.3: a partial directory copy is rolled back and the source directory survives intact`
3. `tester 0.18.3: directory restore keeps nested content and a restore conflict never overwrites`
4. `tester 0.18.3: Windows system plans pass paths via env and never splice them into the command`
5. `tester 0.18.3: a non-zero system helper exit maps to 501 with the switch-back hint`
6. `tester 0.18.3: bogus, numeric and null trashMode values all fall back to workspace`
7. `tester 0.18.3: real Windows system bin deletes a file and a directory without touching .ce-trash`
8. `tester 0.18.3: this run's items were cleaned from the OS recycle bin (unique name prefix)`
9. `tester 0.18.3: an explicit workspace mode overrides the persisted system config`

**客户端（`scripts/test-client.mjs`，874→885，+11）**

10. `tester 0.18.3: an empty workspace bin disables clear and offers no rows`
11. `tester 0.18.3: the single-entry purge confirm names the item and cancelling sends no request`
12. `tester 0.18.3: the clear confirm states the item count and cancelling keeps all entries`
13. `tester 0.18.3: the undo action disappears after the six-second toast window`
14. `tester 0.18.3: undo restores only the most recent file and leaves the earlier one in the bin`
15. `tester 0.18.3: a conflicting undo keeps the bin entry and never creates the file`
16. `tester 0.18.3: system mode skips the list request, switching back restores controls and refresh refetches`
17. `tester 0.18.3: a failed config write shows an error and retrying workspace mode persists it`
18. `tester 0.18.3: a double confirm click still sends exactly one purge request`
19. `tester 0.18.3: undoing, re-deleting and undoing again restores the file each time`
20. `tester 0.18.3: two rapid mode clicks persist the last choice (workspace)`

---

## 9. 盲区

1. **非 Windows 真机**：macOS osascript/Linux gio 只验证了命令构造与 501 回退，未在真机执行系统回收站删除。
2. **真实跨卷设备**：EXDEV 全部通过注入 `rename`/`cp` 模拟，未在真实双盘/网络盘上执行。
3. **权限/只读/被占用**：系统回收站删除只读文件、被进程占用文件、OneDrive 同步目录、网络共享路径未验。
4. **回收站清理**：OS 回收站条目未二次枚举确认，也未验证 `InvokeVerb('delete')` 在非中文 Windows 的可移植性。
5. **真实 Electron**：确认框/撤销 toast/模式按钮的视觉与键盘可达性由 stub 渲染验证，未在真实侧栏截图验证（本任务未要求）。
6. **高并发/连续删除**：多文件快速连续删除 + 撤销竞态、面板关闭期间 toast 动作、跨会话撤销未压测。

---

## 10. 复现

```powershell
cd D:\workspace_ai\dsh-test\dsh-code-editor
node scripts/check-files.mjs
node scripts/verify.mjs
node scripts/test-client.mjs
node scripts/test-host-entry.mjs
node scripts/verify-live.mjs http://127.0.0.1:58882
```

日志：`docs/qa/logs-0.18.3/`（check-files / verify / test-client / test-host-entry / verify-live）。

---

## 11. 结论

- task-57：**completed**（报告生成后标记）。
- **0.18.3 回收站增强验收通过，可发布**：四套件 7/**377**/**885**/7、39 路由、live 38/38、i18n 386/386；确认/撤销/EXDEV/系统回收站（Windows 真机文件与目录）/显式 mode 覆盖/配置非法回退全部 PASS，0 FAIL。

# VS Code Python 扩展取证笔记

对**本机安装**的 VS Code（`D:\software\Microsoft VS Code`，版本目录 `661626d0e7`）与 Python 扩展做了静态取证，目标是「照 VS Code 的语义实现，而不是凭印象拼功能」。所有结论均来自安装产物，不依赖联网源码。

## 1. Electron 外壳

- 目标：`Code.exe`，PE x86_64，sha256 `163a7899997bb1b791a7327e925d6dd58780af1ac28a96745243d5c18433b503`。
- 用 REA `inspect_electron_fuses` 读取 fuse 字节：

| fuse | 状态 |
| --- | --- |
| RunAsNode | enabled |
| EnableNodeOptionsEnvironmentVariable | enabled |
| EnableNodeCliInspectArguments | enabled |
| EnableEmbeddedAsarIntegrityValidation | disabled |
| OnlyLoadAppFromAsar | disabled |

含义：VS Code 允许以 `ELECTRON_RUN_AS_NODE` 方式运行内部脚本，且不强制 asar 完整性校验；这也是 `resources/app/out/*` 能直接读取的原因。证据包见 [vscode-electron-fuses.evidence.json](vscode-electron-fuses.evidence.json)。

## 2. Python 扩展（ms-python.python-2026.10.0）

入口 `out/client/extension.js`（2.3 MB，未压缩 bundle）。命令 ID 在 bundle 内的 `enum` 中集中定义（约 offset 172384）：

- `python.execInTerminal` / `python.execInTerminal-icon`：运行当前文件。
- 实现片段（offset ≈ 292767）：`getEnvironmentActivationCommands(...)` → `terminal.show({preserveFocus})` → `sendText(command)` → `waitForCommandToProcess()`（内部 `sleep(500)`）。这就是「先激活环境、再往终端发命令、再等半秒」的流程。
- 解释器选择：`python.setInterpreter`（诊断提示里也用它）；环境解析走 `EnvironmentApi.resolveEnvironment(scope)`，创建后轮询最多 5 秒（`raceTimeout(5e3)` + `sleep(200)`）。
- 测试：`tests.createTestController`，默认配置 `python.testing = { pytestEnabled, unittestEnabled, pytestPath: "pytest", pytestArgs, unittestArgs, debugPort: 3000, autoTestDiscoverOnSaveEnabled: true, autoTestDiscoverOnSavePattern: "**/*.py" }`。
- `tests` 的运行走测试控制器 + 调试/执行 profile，单测 id 形如 `file.py::Class::test_name`（pytest）或 `module.Class.test`（unittest）。

## 3. 打开文件语义

`resources/app/out/vscode-dts/vscode.d.ts`：

```ts
export function showTextDocument(document: TextDocument, options?: TextDocumentShowOptions): Thenable<TextEditor>
interface TextDocumentShowOptions { viewColumn?: ViewColumn; preserveFocus?: boolean; preview?: boolean; selection?: Range }
```

映射到 DSH 插件：

| VS Code | 本插件 |
| --- | --- |
| `viewColumn`（Beside/Active 等） | 右侧栏单面板内的多标签，落点由标签决定 |
| `preserveFocus: true`（后台打开） | 跟随打开时不改变输入焦点 |
| `preview`（斜体预览标签） | 未实现，标签均为持久标签 |
| `selection` | 未实现 |
| 集成终端执行 | 编辑器内输出面板（不占用 DSH Session 终端） |

## 4. 对照结论

已移植：解释器选择与 `.venv` 创建、运行文件、测试发现与单测运行、语法检查、文件跟随打开与差异。

未移植：Pylance（LSP + 二进制）、debugpy（DAP）、Jupyter、格式化/静态检查、包安装。这些都需要额外进程/协议与大量 UI，不适合塞进一个右侧栏面板，也容易把"能跑"说成"能调试"。

## 5. 复现

```bash
# fuse 证据（需要 REA MCP）
#   工具：inspect_electron_fuses，path=D:\software\Microsoft VS Code\Code.exe
# 扩展命令与实现片段：直接字符串检索 out/client/extension.js
```

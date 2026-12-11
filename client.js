// dsh-code-editor — browser half.
//
// A right-sidebar tab type that opens a VS Code-style editor for the Session
// workspace: file tree, tabs, syntax highlighting, quick open and save.
// Only `react` and browser APIs are used; no @deepseek-ai/* imports, no build step.

window.__ModuleLoader__.load({
  id: 'dsh-code-editor',
  factory(require) {
    const React = require('react')
    // `react-dom` is optional: the expanded diff portals to document.body when the
    // host exposes it (the real Web client does) and falls back to an in-pane
    // overlay in the headless harness.
    let ReactDOM = null
    try {
      ReactDOM = require('react-dom')
    } catch (error) {
      ReactDOM = null
    }
    const h = React.createElement
    const { useCallback, useEffect, useMemo, useRef, useState } = React

    const NS = 'dsh-code-editor'
    const TYPE_ID = 'dsh-code-editor'
    const KIND = 'code-editor'
    const ROUTE_PREFIX = 'plugins/dsh-code-editor/'
    const STORAGE_PREFIX = 'dsh-code-editor.v1.'
    const HIGHLIGHT_LIMIT = 160000
    const INDENT = '  '

    /* ------------------------------------------------------------------ */
    /* Terminal and bottom-panel geometry                                  */
    /* ------------------------------------------------------------------ */

    const OUTPUT_HEIGHT_KEY = 'dsh-code-editor:output-height'
    const OUTPUT_HEIGHT_MIN = 120
    const OUTPUT_HEIGHT_DEFAULT = 240
    const OUTPUT_HEIGHT_MAX_RATIO = 0.7
    const OUTPUT_HEIGHT_STEP = 24
    // Used when the editor host height cannot be measured (headless tests, first paint).
    const OUTPUT_HEIGHT_FALLBACK_HOST = 800
    const TERMINAL_MAX_LINES = 2000
    const TERMINAL_HISTORY_LIMIT = 50
    const ANSI_PATTERN = /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007]*(?:\u0007|\u001b\\)/g

    /** Clamp the bottom-panel height to [120px, 70% of the editor host]. */
    function clampOutputHeight(value, hostHeight) {
      const numeric = Number(value)
      if (!Number.isFinite(numeric)) return OUTPUT_HEIGHT_DEFAULT
      const host = Number(hostHeight)
      const available = Number.isFinite(host) && host > 0 ? host : OUTPUT_HEIGHT_FALLBACK_HOST
      const max = Math.max(OUTPUT_HEIGHT_MIN, Math.round(available * OUTPUT_HEIGHT_MAX_RATIO))
      return Math.max(OUTPUT_HEIGHT_MIN, Math.min(max, Math.round(numeric)))
    }

    function readStoredOutputHeight() {
      try {
        const raw = window.localStorage?.getItem(OUTPUT_HEIGHT_KEY)
        if (raw === null || raw === undefined || raw === '') return OUTPUT_HEIGHT_DEFAULT
        return clampOutputHeight(Number(raw))
      } catch {
        return OUTPUT_HEIGHT_DEFAULT
      }
    }

    function storeOutputHeight(value) {
      try {
        window.localStorage?.setItem(OUTPUT_HEIGHT_KEY, String(value))
      } catch {
        /* private mode or a missing localStorage: the panel still resizes this session */
      }
    }

    /** Terminal output stays plain text: ANSI colour codes are removed, not parsed. */
    function stripAnsi(text) {
      return String(text ?? '').replace(ANSI_PATTERN, '')
    }

    function normalizeTerminalText(text) {
      return stripAnsi(text).replace(/\r\n/g, '\n').replace(/\r/g, '\n')
    }

    function terminalPrompt(cwdRelative) {
      return cwdRelative === '' ? '.' : cwdRelative
    }

    /** Windows clients show `\` separators in pwd output; other platforms use `/`. */
    function terminalSeparator() {
      try {
        const platform = String(navigator?.platform ?? '')
        const agent = String(navigator?.userAgent ?? '')
        return /^Win/i.test(platform) || /Windows/i.test(agent) ? '\\' : '/'
      } catch {
        return '/'
      }
    }

    function terminalAbsolutePath(root, cwdRelative) {
      const separator = terminalSeparator()
      const trimmed = String(root).replace(/[\\/]+$/, '')
      const base = separator === '\\' ? trimmed.replace(/\//g, '\\') : trimmed.replace(/\\/g, '/')
      if (cwdRelative === '') return base
      return `${base}${separator}${cwdRelative.split('/').join(separator)}`
    }

    function stripMatchingQuotes(value) {
      const text = String(value ?? '').trim()
      if (text.length >= 2 && ((text.startsWith('"') && text.endsWith('"')) || (text.startsWith("'") && text.endsWith("'")))) {
        return text.slice(1, -1).trim()
      }
      return text
    }

    /**
     * Stateful ANSI stripper. A CSI sequence can straddle two stream chunks
     * (`\u001b[3` + `1m`), so a trailing partial escape is carried into the next
     * append instead of leaking ESC characters into the terminal.
     */
    function createAnsiStripper() {
      let pending = ''
      const couldComplete = (rest) => {
        if (rest === '\u001b') return true
        if (rest.startsWith('\u001b[')) return /^\u001b\[[0-9;?]*[ -/]*$/.test(rest)
        if (rest.startsWith('\u001b]')) return !rest.includes('\u0007') && !rest.includes('\u001b\\')
        return false
      }
      const completeAt = (rest) => {
        const match = /^\u001b(?:\[[0-9;?]*[ -/]*[@-~]|\][^\u0007]*(?:\u0007|\u001b\\))/.exec(rest)
        return match === null ? null : match[0]
      }
      return {
        push(text) {
          const combined = pending + String(text ?? '')
          pending = ''
          let output = ''
          let index = 0
          while (index < combined.length) {
            const escape = combined.indexOf('\u001b', index)
            if (escape < 0) {
              output += combined.slice(index)
              break
            }
            output += combined.slice(index, escape)
            const rest = combined.slice(escape)
            const sequence = completeAt(rest)
            if (sequence !== null) {
              index = escape + sequence.length
              continue
            }
            if (couldComplete(rest)) {
              pending = rest
              break
            }
            // A lone/unknown ESC is dropped so it cannot corrupt the rendered text.
            index = escape + 1
          }
          return output
        },
        flush() {
          const rest = pending
          pending = ''
          return rest
        },
        reset() {
          pending = ''
        },
      }
    }

    /**
     * Resolve `cd <dir>` against the current root-relative cwd. Only relative paths
     * are accepted and `..` may never climb above the workspace root.
     */
    function resolveTerminalDirectory(cwdRelative, argument) {
      const raw = String(argument ?? '').replace(/\\/g, '/').trim()
      if (raw.startsWith('/') || /^[a-zA-Z]:/.test(raw)) return null
      const parts = cwdRelative === '' ? [] : cwdRelative.split('/').filter((part) => part !== '')
      for (const segment of raw.split('/')) {
        if (segment === '' || segment === '.') continue
        if (segment === '..') {
          if (parts.length === 0) return null
          parts.pop()
          continue
        }
        parts.push(segment)
      }
      return parts.join('/')
    }

    /* ------------------------------------------------------------------ */
    /* Dictionaries                                                        */
    /* ------------------------------------------------------------------ */

    const ZH = {
      'type.label': '代码编辑器',
      'guide.title': '代码编辑器',
      'guide.description': '浏览工作区并编辑文件',
      'panel.root': '工作区',
      'panel.rootMenu': '工作区操作',
      'panel.copyPath': '复制路径',
      'panel.resetToSession': '重置为会话目录',
      'panel.actionsMenu': '更多操作',
      'splitter.label': '调整文件树宽度',
      'splitter.hint': '拖动调整宽度，双击复位',
      'panel.collapseAll': '折叠全部',
      'panel.treeTitle': '资源管理器',
      'panel.rootPlaceholder': '输入绝对路径',
      'panel.open': '打开',
      'panel.reset': '会话目录',
      'panel.refresh': '刷新',
      'panel.newFile': '新建文件',
      'panel.newFileName': '文件名（相对工作区）',
      'panel.newFolderName': '文件夹名（相对工作区）',
      'panel.empty': '在左侧选择文件开始编辑',
      'panel.noRoot': '没有可用的工作区目录',
      'panel.loading': '加载中…',
      'panel.retry': '重试',
      'panel.save': '保存',
      'panel.saving': '保存中…',
      'panel.saved': '已保存',
      'panel.unsaved': '未保存',
      'panel.close': '关闭',
      'panel.closeDirty': '有未保存的修改，关闭会丢失。确定关闭吗？',
      'panel.stale': '文件在磁盘上已变化',
      'panel.staleReload': '重新加载',
      'panel.staleOverwrite': '强制保存',
      'panel.binary': '二进制文件无法编辑',
      'panel.tooLarge': '文件过大，无法在此编辑',
      'panel.err': '操作失败：{message}',
      'panel.truncated': '目录条目过多，仅显示前 {count} 项',
      'panel.hidden': '隐藏文件',
      'tree.empty': '空目录',
      'tree.refresh': '刷新目录',
      'quick.title': '快速打开',
      'quick.placeholder': '按文件名搜索…',
      'quick.empty': '没有匹配的文件',
      'quick.hint': '↑↓ 选择 · Enter 打开 · Esc 关闭',
      'cmd.title': '命令面板',
      'cmd.placeholder': '输入命令名…',
      'cmd.empty': '没有匹配的命令',
      'cmd.hint': '↑↓ 选择 · Enter 执行 · Esc 关闭',
      'cmd.save': '保存',
      'cmd.run': '运行',
      'cmd.runTests': '运行测试',
      'cmd.format': '格式化',
      'cmd.quickFix': '快速修复',
      'cmd.problems': '问题',
      'cmd.outline': '大纲',
      'cmd.definition': '转到定义',
      'cmd.interpreter': '选择解释器',
      'cmd.runConfig': '运行配置',
      'cmd.follow': '跟随开关',
      'cmd.newFile': '新建文件',
      'cmd.refreshTree': '刷新文件树',
      'cmd.closeTab': '关闭标签',
      'cmd.switchMode': '切换查看方式',
      'cmd.toggleFormatOnSave': '切换保存时格式化',
      'cmd.terminal': '打开终端',
      'outline.label': '大纲',
      'outline.loading': '正在解析符号…',
      'outline.notPython': '只有 Python 文件有符号大纲',
      'outline.empty': '当前文件没有符号',
      'outline.error': '无法解析符号：{message}',
      'outline.kind.class': '类',
      'outline.kind.function': '函数',
      'outline.kind.method': '方法',
      'format.onSaveOn': '保存时格式化：开',
      'format.onSaveOff': '保存时格式化：关',
      'format.onSaveFailed': '格式化失败，已按原样保存',
      'define.notActive': '先打开一个文件再转到定义',
      'define.notPython': '转到定义只支持 Python 文件',
      'define.noIdentifier': '光标处没有可跳转的标识符',
      'define.notFound': '找不到「{name}」的定义',
      'define.jumped': '已跳转到 {path} 的 {name}',
      'status.line': '第 {line} 行，第 {col} 列',
      'status.spaces': '空格: 2',
      'status.utf8': 'UTF-8',
      'status.lf': 'LF',
      'status.crlf': 'CRLF',
      'status.dirty': '未保存',
      'status.tabs': '{count} 个标签',
      'status.panel': '输出面板',
      'status.panelShow': '显示输出面板',
      'status.panelHide': '隐藏输出面板',
      'mode.label': '查看方式',
      'mode.code': '代码编辑器',
      'mode.markdown': 'Markdown 编辑器',
      'mode.text': '文本编辑器',
      'mode.preview': 'Markdown 预览',
      'mode.pdf': 'PDF 阅读器',
      'mode.switch': '切换查看方式',
      'pdf.loading': '正在加载 PDF…',
      'pdf.pageOf': '第 {page} / {total} 页',
      'pdf.prev': '上一页',
      'pdf.next': '下一页',
      'pdf.zoomIn': '放大',
      'pdf.zoomOut': '缩小',
      'pdf.fitWidth': '适合宽度',
      'pdf.error': 'PDF 加载失败：{message}',
      'pdf.openRaw': '在新标签页打开',
      'pdf.hint': '滚动翻页，Ctrl + 滚轮缩放',
      'mode.sheet': '表格查看器',
      'mode.html': '网页预览',
      'mode.media': '媒体播放器',
      'mode.image': '图片查看器',
      'view.loading': '正在加载…',
      'view.error': '无法打开：{message}',
      'view.openRaw': '在新标签页打开',
      'view.reload': '重新加载',
      'view.retry': '重试',
      'view.rows': '{rows} 行 × {cols} 列',
      'view.truncated': '内容过大，只显示前 {rows} 行 × {cols} 列',
      'view.header': '首行作表头',
      'view.delimiter': '分隔符',
      'view.actual': '实际大小',
      'view.fit': '适合窗口',
      'view.scriptsOn': '启用脚本',
      'view.scriptsOff': '禁用脚本',
      'view.scriptsTitle': '允许网页里的脚本运行（沙箱隔离）',
      'view.sandboxNote': '网页在隔离沙箱中运行，无法访问 DSH 接口；相对路径的资源可能加载不到',
      'view.mediaError': '这个文件无法在该浏览器里播放',
      'view.unsupported': '暂不支持这种文件类型',
      'run.label': '运行',
      'run.test': '运行测试',
      'run.hint': '运行当前 Python 文件（会先保存）',
      'run.testHint': '用 pytest 运行测试，未安装时回退 unittest',
      'run.running': '运行中…',
      'run.exit': '退出码 {code}',
      'run.timeout': '超时',
      'run.duration': '{ms} ms',
      'run.close': '关闭输出',
      'run.output': '输出',
      'run.empty': '点「运行」执行当前 Python 文件',
      'run.interpreter': '解释器：{command}',
      'follow.on': '跟随打开：开',
      'follow.off': '跟随打开：关',
      'follow.hint': '文件被会话或外部改动时自动打开或刷新（类似 VS Code Agent）',
      'watch.live': '监听中',
      'watch.error': '监听中断',
      'toast.updated': '已自动刷新：{path}',
      'toast.opened': '已打开：{path}',
      'diff.label': '查看差异',
      'diff.title': '磁盘上的新版本',
      'diff.useDisk': '使用磁盘版本',
      'diff.keepMine': '保留我的修改',
      'diff.close': '关闭差异',
      'diff.empty': '没有可显示的差异',
      'env.label': 'Python 环境',
      'env.select': '选择 Python 环境',
      'env.none': '未检测到解释器',
      'env.count': '共 {count} 个',
      'env.sectionWorkspace': '工作区环境（推荐）',
      'env.sectionConda': 'Conda 环境',
      'env.sectionUv': 'uv 管理的 Python',
      'env.sectionGlobal': '全局安装',
      'env.sectionStore': 'Microsoft Store',
      'env.recommended': '推荐',
      'env.manual': '输入解释器路径…',
      'env.manualPrompt': '解释器绝对路径',
      'env.create': '创建 .venv 虚拟环境',
      'env.refresh': '刷新列表',
      'env.creating': '正在创建 .venv…',
      'env.created': '已创建并选用：{path}',
      'env.selected': '已选用：{path}',
      'env.selectedNamed': '已选用：{label}（Python {version}）',
      'env.statusTitle': '{label} · Python {version}\n{path}\n点击切换 Python 环境',
      'env.current': '当前',
      'env.hint': '点击切换 Python 解释器',
      'env.kind.venv': '虚拟环境',
      'env.kind.conda': 'conda',
      'env.kind.global': '全局',
      'env.kind.store': '应用商店',
      'tests.tab': '测试',
      'tests.empty': '当前文件没有发现测试',
      'tests.loading': '正在发现测试…',
      'tests.all': '运行全部',
      'tests.run': '运行',
      'problems.tab': '问题',
      'problems.empty': '没有发现问题',
      'problems.unavailable': '未安装 ruff，无法检查',
      'problems.count': '{count}',
      'terminal.tab': '终端',
      'terminal.label': '终端命令',
      'terminal.placeholder': '输入命令，Enter 执行，↑↓ 历史',
      'terminal.empty': '终端已就绪',
      'terminal.stop': '■ 停止',
      'terminal.stopped': '已停止',
      'terminal.hint': '内置命令：clear、cd、pwd、help；其余命令以 Host 用户权限执行',
      'terminal.helpText': '内置命令：clear 清空输出 / cd <目录> 切换目录 / pwd 显示当前目录 / help 显示帮助。其余命令通过 Host shell 执行。',
      'terminal.cdEscapes': 'cd: 不能离开工作区根目录',
      'terminal.exit': '退出码 {code}',
      'terminal.commandFailed': '命令失败',
      'terminal.busy': '命令运行中，按「停止」或等待完成',
      'terminal.resize': '调整底部面板高度',
      'format.label': '格式化',
      'format.done': '已格式化（记得保存）',
      'format.same': '无需格式化',
      'format.unavailable': '未安装 ruff，无法格式化',
      'fix.label': '修复',
      'fix.all': '修复全部',
      'fix.done': '已应用 {count} 处修复（记得保存）',
      'fix.none': '没有可自动修复的问题',
      'launch.label': '运行配置',
      'launch.plain': '直接运行（当前文件）',
      'launch.from': '来自 {file}',
      'launch.interpreter': '运行解释器',
      'launch.pickInterpreter': '选择 Python 环境…',
      'run.cancel': '停止',
      'run.cancelled': '已停止',
      'check.failed': '语法错误',
      'check.line': '第 {line} 行',
      'type.file': '文件',
      'error.outside-root': '路径超出了工作区范围',
      'error.not-found': '文件或目录不存在',
      'error.not-directory': '目标不是目录',
      'error.not-file': '目标不是文件',
      'error.binary': '二进制文件无法编辑',
      'error.too-large': '文件过大',
      'error.stale': '文件已变化，请重新加载或强制保存',
      'error.invalid-root': '请选择一个存在的绝对路径',
      'error.read-failed': '无法读取目录',
      'error.write-failed': '无法写入文件',
      'error.invalid-request': '请求无效',
      'error.network': '网络或服务连接失败',
      'error.generic': '未知错误',
      'error.exists': '同名文件或目录已存在',
      'error.not-empty': '目录不是空的',
      'tree.newFile': '新建文件',
      'tree.newFolder': '新建文件夹',
      'tree.newFilePrompt': '文件名（相对当前目录）',
      'tree.newFolderPrompt': '文件夹名（相对当前目录）',
      'tree.createdFolder': '已创建文件夹：{path}',
      'tree.rename': '重命名',
      'tree.delete': '删除',
      'tree.renamePrompt': '新名称或路径',
      'tree.deleteConfirm': '将「{path}」移到回收站（可恢复）？\n\n原位置：{path}',
      'tree.deleteRecursive': '「{path}」不是空目录，要连同其中的内容一起删除吗？',
      'find.placeholder': '查找',
      'find.button': '在文件中查找',
      'find.replacePlaceholder': '替换',
      'find.next': '下一个（Enter）',
      'find.prev': '上一个（Shift+Enter）',
      'find.case': '区分大小写',
      'find.replace': '替换',
      'find.replaceAll': '全部替换',
      'find.close': '关闭查找',
      'find.replaced': '已替换 {count} 处',
      'find.replacedOne': '已替换当前匹配',
      'search.label': '搜索',
      'search.title': '在工作区中搜索',
      'search.placeholder': '搜索工作区中的文本…',
      'search.hint': '输入关键字后自动搜索 · Esc 关闭',
      'search.empty': '输入关键字搜索工作区',
      'search.searching': '正在搜索…',
      'search.noResults': '没有匹配的结果',
      'search.count': '{count} 个结果',
      'search.truncated': '结果较多，仅显示前 {count} 条',
      'search.jumped': '已打开 {path} 的第 {line} 行',
      'search.filesCount': '文件名 {count} 个',
      'search.files': '文件名匹配 ({count})',
      'search.filesMore': '还有 {count} 个文件未显示',
      'search.filesTruncated': '文件结果可能不完整（已达上限）',
      'search.contentError': '内容搜索失败：{message}',
      'search.fileError': '文件名搜索失败：{message}',
      'search.scopeHint': 'Aa/W 仅作用于内容搜索；文件名匹配不区分大小写',
      'search.respectGitignore': '忽略 .gitignore 文件',
      'search.respectGitignoreHint': '勾选时只搜索已跟踪和未被 .gitignore 忽略的文件',
      'trash.title': '回收站',
      'trash.open': '回收站…',
      'trash.empty': '回收站为空',
      'trash.restore': '恢复',
      'trash.purge': '彻底删除',
      'trash.clear': '清空回收站',
      'trash.purgeConfirm': '彻底删除「{name}」？此操作不可恢复。',
      'trash.clearConfirm': '清空回收站将永久删除 {count} 项，不可恢复。',
      'trash.restoreConflict': '恢复失败：原路径已存在',
      'trash.restored': '已恢复',
      'trash.purged': '已彻底删除',
      'trash.trashed': '已移到回收站',
      'trash.trashedSystem': '已移到系统回收站，请到系统回收站恢复',
      'trash.undo': '撤销',
      'trash.undoDone': '已恢复',
      'trash.undoConflict': '恢复失败：原路径已存在，未覆盖',
      'trash.mode': '回收站位置',
      'trash.modeWorkspace': '工作区回收站',
      'trash.modeSystem': '系统回收站',
      'trash.modeWorkspaceOn': '已切换到工作区回收站',
      'trash.modeSystemOn': '已切换到系统回收站',
      'trash.systemEmpty': '系统回收站模式：删除的文件会进入操作系统回收站，本面板无法列出或恢复。',
      'tree.deleteConfirmSystem': '将「{path}」移到系统回收站？\n\n原位置：{path}',
      'error.root-protected': '不能对工作区根目录执行此操作',
      'tree.renameBasename': '重命名只能填写文件名，不能包含 / 或 \\',
      'tree.menuLabel': '文件树操作',
      'tree.open': '打开',
      'tree.expand': '展开',
      'tree.collapse': '折叠',
      'tree.copyPath': '复制路径',
      'tree.pathLabel': '路径',
      'reveal.title': '在文件资源管理器中显示',
      'reveal.done': '已在资源管理器中显示',
      'reveal.failed': '无法在资源管理器中显示：{message}',
      'git.title': '源代码管理',
      'git.refresh': '刷新',
      'git.detached': 'HEAD（分离）',
      'git.commitPlaceholder': '提交信息',
      'git.commit': '提交',
      'git.stageAllCommit': '全部暂存并提交',
      'git.stageFirst': '先暂存更改',
      'git.staged': '已暂存 ({count})',
      'git.changes': '更改 ({count})',
      'git.empty': '没有更改',
      'git.stage': '暂存',
      'git.unstage': '取消暂存',
      'git.discard': '放弃更改',
      'git.discardConfirm': '确定放弃「{path}」的未暂存修改？',
      'git.diff': '查看差异',
      'git.noRepo': '当前工作区不是 Git 仓库',
      'git.scanning': '正在扫描 Git 仓库…',
      'git.noRepos': '未找到 Git 仓库',
      'git.initRepo': '初始化仓库',
      'git.rescan': '重新扫描',
      'git.selectRepo': '选择仓库',
      'git.scanTruncated': '仓库扫描超出预算，结果可能不完整',
      'git.initialized': '已初始化 Git 仓库',
      'git.alreadyRepo': '该工作区已经是 Git 仓库',
      'git.unavailable': '未找到 Git，请先安装 Git 并确保它在 PATH 中',
      'git.nothingToCommit': '没有可提交的暂存内容',
      'git.identityMissing': '请先配置 Git 的 user.name 和 user.email',
      'git.discardRefused': '只能放弃已跟踪且未暂存的修改',
      'git.committed': '已提交',
      'git.stageAll': '全部暂存',
      'git.unstageAll': '全部取消暂存',
      'git.stagedLabel': '已暂存',
      'git.diffTruncated': '差异过大，已截断显示',
      'git.diffExpand': '放大查看',
      'git.diffRestore': '还原窗口',
      'git.split': '分栏对比',
      'git.unified': '统一视图',
      'git.zoomIn': '放大字号（Ctrl+滚轮）',
      'git.zoomOut': '缩小字号（Ctrl+滚轮）',
      'git.dragWindow': '拖动标题栏移动窗口',
      'git.resizeWindow': '拖动右下角调整大小',
      'git.markResolved': '标记已解决',
      'git.viewTree': '树形',
      'git.viewList': '列表',
      'git.stageHunk': '暂存此块',
      'git.unstageHunk': '取消暂存此块',
      'git.stageAllHunks': '暂存全部块',
      'git.unstageAllHunks': '取消暂存全部块',
      'git.hunkStaged': '已暂存所选块',
      'git.conflictTitle': '冲突',
      'git.base': '基础',
      'git.ours': '我方',
      'git.theirs': '对方',
      'git.useOurs': '用我方',
      'git.useTheirs': '用对方',
      'git.resolved': '冲突已解决',
      'git.binaryStage': '该版本为二进制或缺失，无法显示文本',
      'git.applyFailed': '应用补丁失败',
      'git.noChanges': '没有可应用的变更',
      'git.tabChanges': '更改',
      'git.tabHistory': '历史',
      'git.historyToday': '今天',
      'git.historyYesterday': '昨天',
      'git.historyWeek': '本周',
      'git.historyEarlier': '更早',
      'git.historyEmpty': '暂无提交历史',
      'git.historyNoFiles': '该提交没有文件变更',
      'git.loadMore': '加载更多',
      'git.loadMoreFailed': '加载更多失败',
      'git.retry': '重试',
      'git.historySearchPlaceholder': '搜索提交（标题/作者/哈希）',
      'git.historySearchEmpty': '没有匹配的提交',
      'git.selectedLines': '已选 {count} 行',
      'git.selectAllLines': '全选',
      'git.clearSelectedLines': '清空',
      'git.stageSelectedLines': '暂存选中行',
      'git.unstageSelectedLines': '取消暂存选中行',
      'find.wholeWord': '整词匹配',
      'find.regex': '正则匹配',
      'find.tooMany': '匹配数超过 {count}，已拒绝全部替换（请缩小查找范围）',
      'tab.menuLabel': '标签操作',
      'tab.close': '关闭',
      'tab.closeOthers': '关闭其他',
      'tab.closeRight': '关闭右侧标签页',
      'tab.closeSaved': '关闭已保存',
      'tab.closeAll': '全部关闭',
      'tab.copyPath': '复制路径',
      'tab.copyRelative': '复制相对路径',
      'tab.copyBreadcrumb': '复制痕迹导航路径',
      'tab.reopen': '重新打开编辑器的方式…',
      'tab.addToChat': '复制为聊天引用',
      'tab.chatRefLabel': '聊天引用',
      'tab.fileToChat': '将文件添加到对话',
      'tab.fileCopied': '已复制文件引用，可粘贴到对话',
      'tab.fileMentionCopiedSpecial': '路径含特殊字符，已复制，请手动粘贴',
      'tab.fileCopiedFallback': '插入失败，已复制文件引用，可粘贴到对话',
      'tab.fileCopyFailed': '复制文件引用失败',
      'selection.menuLabel': '选区菜单',
      'selection.addToChat': '将内容添加到对话',
      'selection.added': '已添加到对话输入框',
      'selection.copied': '已复制引用内容，可粘贴到对话',
      'selection.fallbackCopied': '插入失败，已复制引用内容，可粘贴到对话',
      'selection.copyFailed': '复制引用失败',
      'selection.undo': '撤销',
      'selection.redo': '重做',
      'selection.cut': '剪切',
      'selection.copy': '复制',
      'selection.paste': '粘贴',
      'selection.selectAll': '全选',
      'selection.undoEmpty': '没有可撤销的操作',
      'selection.redoEmpty': '没有可重做的操作',
      'selection.pasteUnavailable': '无法读取剪贴板，请用 Ctrl+V',
      'selection.copiedText': '已复制选中内容',
      'selection.tabChanged': '已切换文件，操作已取消',
      'tab.copyDone': '已复制{label}',
      'tab.copyFailed': '无法访问剪贴板，请手动复制路径',
      'tab.closingDirty': '有 {count} 个未保存的标签，仍要关闭吗？',
      'find.invalidRegex': '正则表达式无效',
      'find.literalReplace': '替换文本按字面插入，不展开 $1 捕获组',
      'dialog.ok': '确定',
      'dialog.cancel': '取消',
      'tests.emptyHint': '只识别 `test_*` 函数与 `unittest.TestCase` 的 `test_*` 方法；非 .py 文件不解析。普通 `test_*` 函数需要 pytest；只有 `unittest.TestCase` 的方法在没装 pytest 时可回退到 unittest。',
      'tests.exampleLabel': '示例（放进当前 .py 文件即可被发现）：',
      'tests.example': 'def test_add(): assert add(1, 2) == 3',
      'tests.pytestMissing': '当前解释器没有 pytest，普通 test_* 函数需要 pytest；安装：{python} -m pip install pytest',
      'tests.noneRan': 'runner 没有执行任何测试',
      'tests.summary': '通过 {passed}/{total}，失败 {failed}',
      'tests.runAllLine': '运行全部：{total} 个测试',
      'tests.errorShort': '错误',
      'tests.discoveryFailed': '测试发现失败：{message}',
      'tests.fallbackRunner': '内置回退运行器（未安装 pytest）',
    }

    const EN = {
      'type.label': 'Code editor',
      'guide.title': 'Code editor',
      'guide.description': 'Browse and edit workspace files',
      'panel.root': 'Workspace',
      'panel.rootMenu': 'Workspace actions',
      'panel.copyPath': 'Copy path',
      'panel.resetToSession': 'Reset to session folder',
      'panel.actionsMenu': 'More actions',
      'splitter.label': 'Resize file tree',
      'splitter.hint': 'Drag to resize, double-click to reset',
      'panel.collapseAll': 'Collapse all',
      'panel.treeTitle': 'Explorer',
      'panel.rootPlaceholder': 'Absolute path',
      'panel.open': 'Open',
      'panel.reset': 'Session folder',
      'panel.refresh': 'Refresh',
      'panel.newFile': 'New file',
      'panel.newFileName': 'File name (relative to the workspace)',
      'panel.newFolderName': 'Folder name (relative to the workspace)',
      'panel.empty': 'Pick a file on the left to start editing',
      'panel.noRoot': 'No workspace folder available',
      'panel.loading': 'Loading…',
      'panel.retry': 'Retry',
      'panel.save': 'Save',
      'panel.saving': 'Saving…',
      'panel.saved': 'Saved',
      'panel.unsaved': 'Unsaved',
      'panel.close': 'Close',
      'panel.closeDirty': 'This file has unsaved changes that will be lost. Close it?',
      'panel.stale': 'The file changed on disk',
      'panel.staleReload': 'Reload',
      'panel.staleOverwrite': 'Overwrite',
      'panel.binary': 'Binary files cannot be edited',
      'panel.tooLarge': 'This file is too large to edit here',
      'panel.err': 'Failed: {message}',
      'panel.truncated': 'Too many entries; showing the first {count}',
      'panel.hidden': 'Hidden files',
      'tree.empty': 'Empty folder',
      'tree.refresh': 'Refresh folder',
      'quick.title': 'Quick open',
      'quick.placeholder': 'Search by file name…',
      'quick.empty': 'No matching files',
      'quick.hint': '↑↓ choose · Enter open · Esc close',
      'cmd.title': 'Command palette',
      'cmd.placeholder': 'Type a command name…',
      'cmd.empty': 'No matching commands',
      'cmd.hint': '↑↓ choose · Enter run · Esc close',
      'cmd.save': 'Save',
      'cmd.run': 'Run',
      'cmd.runTests': 'Run tests',
      'cmd.format': 'Format',
      'cmd.quickFix': 'Quick fix',
      'cmd.problems': 'Problems',
      'cmd.outline': 'Outline',
      'cmd.definition': 'Go to definition',
      'cmd.interpreter': 'Select interpreter',
      'cmd.runConfig': 'Run configuration',
      'cmd.follow': 'Follow changes',
      'cmd.newFile': 'New file',
      'cmd.refreshTree': 'Refresh file tree',
      'cmd.closeTab': 'Close tab',
      'cmd.switchMode': 'Switch view mode',
      'cmd.toggleFormatOnSave': 'Toggle format on save',
      'cmd.terminal': 'Open terminal',
      'outline.label': 'Outline',
      'outline.loading': 'Reading symbols…',
      'outline.notPython': 'Only Python files have an outline',
      'outline.empty': 'No symbols in this file',
      'outline.error': 'Cannot read symbols: {message}',
      'outline.kind.class': 'class',
      'outline.kind.function': 'function',
      'outline.kind.method': 'method',
      'format.onSaveOn': 'Format on save: on',
      'format.onSaveOff': 'Format on save: off',
      'format.onSaveFailed': 'Formatting failed; saved as-is',
      'define.notActive': 'Open a file before jumping to a definition',
      'define.notPython': 'Go to definition only supports Python files',
      'define.noIdentifier': 'No identifier at the cursor',
      'define.notFound': 'No definition found for {name}',
      'define.jumped': 'Jumped to {name} in {path}',
      'status.line': 'Ln {line}, Col {col}',
      'status.spaces': 'Spaces: 2',
      'status.utf8': 'UTF-8',
      'status.lf': 'LF',
      'status.crlf': 'CRLF',
      'status.dirty': 'Unsaved',
      'status.tabs': '{count} tabs',
      'status.panel': 'Panel',
      'status.panelShow': 'Show panel',
      'status.panelHide': 'Hide panel',
      'mode.label': 'View mode',
      'mode.code': 'Code editor',
      'mode.markdown': 'Markdown editor',
      'mode.text': 'Text editor',
      'mode.preview': 'Markdown preview',
      'mode.pdf': 'PDF reader',
      'mode.switch': 'Switch view mode',
      'pdf.loading': 'Loading PDF…',
      'pdf.pageOf': 'Page {page} / {total}',
      'pdf.prev': 'Previous page',
      'pdf.next': 'Next page',
      'pdf.zoomIn': 'Zoom in',
      'pdf.zoomOut': 'Zoom out',
      'pdf.fitWidth': 'Fit width',
      'pdf.error': 'Could not load the PDF: {message}',
      'pdf.openRaw': 'Open in a new tab',
      'pdf.hint': 'Scroll to read, Ctrl + wheel to zoom',
      'mode.sheet': 'Table viewer',
      'mode.html': 'Web page preview',
      'mode.media': 'Media player',
      'mode.image': 'Image viewer',
      'view.loading': 'Loading…',
      'view.error': 'Could not open the file: {message}',
      'view.openRaw': 'Open in a new tab',
      'view.reload': 'Reload',
      'view.retry': 'Retry',
      'view.rows': '{rows} rows × {cols} columns',
      'view.truncated': 'Showing the first {rows} rows × {cols} columns',
      'view.header': 'First row is a header',
      'view.delimiter': 'Delimiter',
      'view.actual': 'Actual size',
      'view.fit': 'Fit to window',
      'view.scriptsOn': 'Enable scripts',
      'view.scriptsOff': 'Disable scripts',
      'view.scriptsTitle': 'Let the page run scripts inside the sandbox',
      'view.sandboxNote': 'The page runs in an isolated sandbox: it cannot reach the DSH API, and relative assets may not load',
      'view.mediaError': 'This file cannot be played in this browser',
      'view.unsupported': 'This file type has no viewer yet',
      'run.label': 'Run',
      'run.test': 'Run tests',
      'run.hint': 'Run the current Python file (saves first)',
      'run.testHint': 'Run tests with pytest, falling back to unittest',
      'run.running': 'Running…',
      'run.exit': 'Exit code {code}',
      'run.timeout': 'Timed out',
      'run.duration': '{ms} ms',
      'run.close': 'Close output',
      'run.output': 'Output',
      'run.empty': 'Press Run to execute the current Python file',
      'run.interpreter': 'Interpreter: {command}',
      'follow.on': 'Follow changes: on',
      'follow.off': 'Follow changes: off',
      'follow.hint': 'Open or refresh files changed by the session or outside editors (like the VS Code agent)',
      'watch.live': 'Watching',
      'watch.error': 'Watch interrupted',
      'toast.updated': 'Refreshed: {path}',
      'toast.opened': 'Opened: {path}',
      'diff.label': 'View diff',
      'diff.title': 'New on disk',
      'diff.useDisk': 'Use disk version',
      'diff.keepMine': 'Keep mine',
      'diff.close': 'Close diff',
      'diff.empty': 'No differences to show',
      'env.label': 'Python environment',
      'env.select': 'Select Python environment',
      'env.none': 'No interpreter detected',
      'env.count': '{count} found',
      'env.sectionWorkspace': 'Workspace environments (recommended)',
      'env.sectionConda': 'Conda environments',
      'env.sectionUv': 'uv-managed Pythons',
      'env.sectionGlobal': 'Global installs',
      'env.sectionStore': 'Microsoft Store',
      'env.recommended': 'recommended',
      'env.manual': 'Enter interpreter path…',
      'env.manualPrompt': 'Absolute interpreter path',
      'env.create': 'Create .venv environment',
      'env.refresh': 'Refresh list',
      'env.creating': 'Creating .venv…',
      'env.created': 'Created and selected: {path}',
      'env.selected': 'Selected: {path}',
      'env.selectedNamed': 'Selected: {label} (Python {version})',
      'env.statusTitle': '{label} · Python {version}\n{path}\nClick to switch the Python environment',
      'env.current': 'current',
      'env.hint': 'Click to switch the Python interpreter',
      'env.kind.venv': 'Venv',
      'env.kind.conda': 'conda',
      'env.kind.global': 'Global',
      'env.kind.store': 'Store',
      'tests.tab': 'Tests',
      'tests.empty': 'No tests found in this file',
      'tests.loading': 'Discovering tests…',
      'tests.all': 'Run all',
      'tests.run': 'Run',
      'problems.tab': 'Problems',
      'problems.empty': 'No problems found',
      'problems.unavailable': 'ruff is not installed; nothing to check with',
      'problems.count': '{count}',
      'terminal.tab': 'Terminal',
      'terminal.label': 'Terminal command',
      'terminal.placeholder': 'Type a command; Enter runs it, ↑↓ history',
      'terminal.empty': 'Terminal ready',
      'terminal.stop': '■ Stop',
      'terminal.stopped': 'Stopped',
      'terminal.hint': 'Built-in: clear, cd, pwd, help; other commands run with the Host user permissions',
      'terminal.helpText': 'Built-in: clear wipes the output / cd <dir> changes directory / pwd prints it / help shows this. Other commands run through the Host shell.',
      'terminal.cdEscapes': 'cd: cannot leave the workspace root',
      'terminal.exit': 'exit code {code}',
      'terminal.commandFailed': 'Command failed',
      'terminal.busy': 'A command is already running; press Stop or wait for it to finish',
      'terminal.resize': 'Resize the bottom panel',
      'format.label': 'Format',
      'format.done': 'Formatted (remember to save)',
      'format.same': 'Already formatted',
      'format.unavailable': 'ruff is not installed; cannot format',
      'fix.label': 'Fix',
      'fix.all': 'Fix all',
      'fix.done': 'Applied {count} fix(es); remember to save',
      'fix.none': 'Nothing ruff can fix automatically',
      'launch.label': 'Run configuration',
      'launch.plain': 'Run the current file',
      'launch.from': 'From {file}',
      'launch.interpreter': 'Interpreter',
      'launch.pickInterpreter': 'Select a Python environment…',
      'run.cancel': 'Stop',
      'run.cancelled': 'Stopped',
      'check.failed': 'Syntax error',
      'check.line': 'line {line}',
      'type.file': 'File',
      'error.outside-root': 'That path is outside the workspace',
      'error.not-found': 'That file or folder no longer exists',
      'error.not-directory': 'That path is not a folder',
      'error.not-file': 'That path is not a file',
      'error.binary': 'Binary files cannot be edited',
      'error.too-large': 'That file is too large',
      'error.stale': 'The file changed; reload or overwrite',
      'error.invalid-root': 'Choose an existing absolute path',
      'error.read-failed': 'Cannot read that folder',
      'error.write-failed': 'Cannot write that file',
      'error.invalid-request': 'The request was invalid',
      'error.network': 'Network or service connection failed',
      'error.generic': 'Something went wrong',
      'error.exists': 'A file or folder with that name already exists',
      'error.not-empty': 'That folder is not empty',
      'tree.newFile': 'New file',
      'tree.newFolder': 'New folder',
      'tree.newFilePrompt': 'File name (relative to this folder)',
      'tree.newFolderPrompt': 'Folder name (relative to this folder)',
      'tree.createdFolder': 'Created folder: {path}',
      'tree.rename': 'Rename',
      'tree.delete': 'Delete',
      'tree.renamePrompt': 'New name or path',
      'tree.deleteConfirm': 'Move "{path}" to the recycle bin (restorable)?\n\nOriginal location: {path}',
      'tree.deleteRecursive': '"{path}" is not empty. Delete everything inside too?',
      'find.placeholder': 'Find',
      'find.button': 'Find in file',
      'find.replacePlaceholder': 'Replace',
      'find.next': 'Next (Enter)',
      'find.prev': 'Previous (Shift+Enter)',
      'find.case': 'Match case',
      'find.replace': 'Replace',
      'find.replaceAll': 'Replace all',
      'find.close': 'Close find',
      'find.replaced': 'Replaced {count} occurrence(s)',
      'find.replacedOne': 'Replaced the current match',
      'search.label': 'Search',
      'search.title': 'Search the workspace',
      'search.placeholder': 'Search text in the workspace…',
      'search.hint': 'Type to search · Esc closes',
      'search.empty': 'Type a keyword to search the workspace',
      'search.searching': 'Searching…',
      'search.noResults': 'No matching results',
      'search.count': '{count} result(s)',
      'search.truncated': 'Too many results; showing the first {count}',
      'search.jumped': 'Opened {path} at line {line}',
      'search.filesCount': '{count} file(s)',
      'search.files': 'File name matches ({count})',
      'search.filesMore': '{count} more file(s) not shown',
      'search.filesTruncated': 'File results may be incomplete (limit reached)',
      'search.contentError': 'Content search failed: {message}',
      'search.fileError': 'File-name search failed: {message}',
      'search.scopeHint': 'Aa/W only affect content search; file-name matching is case-insensitive',
      'search.respectGitignore': 'Ignore .gitignore files',
      'search.respectGitignoreHint': 'When checked, only tracked and non-ignored files are searched',
      'trash.title': 'Recycle bin',
      'trash.open': 'Recycle bin…',
      'trash.empty': 'The recycle bin is empty',
      'trash.restore': 'Restore',
      'trash.purge': 'Delete permanently',
      'trash.clear': 'Empty recycle bin',
      'trash.purgeConfirm': 'Permanently delete "{name}"? This cannot be undone.',
      'trash.clearConfirm': 'Empty the recycle bin? This permanently deletes {count} item(s) and cannot be undone.',
      'trash.restoreConflict': 'Restore failed: the original path already exists',
      'trash.restored': 'Restored',
      'trash.purged': 'Permanently deleted',
      'trash.trashed': 'Moved to the recycle bin',
      'trash.trashedSystem': 'Moved to the system recycle bin; restore it from there',
      'trash.undo': 'Undo',
      'trash.undoDone': 'Restored',
      'trash.undoConflict': 'Restore failed: the original path already exists',
      'trash.mode': 'Recycle bin location',
      'trash.modeWorkspace': 'Workspace bin',
      'trash.modeSystem': 'System bin',
      'trash.modeWorkspaceOn': 'Switched to the workspace recycle bin',
      'trash.modeSystemOn': 'Switched to the system recycle bin',
      'trash.systemEmpty': 'System bin mode: deleted files go to the operating system recycle bin, which this panel cannot list or restore.',
      'tree.deleteConfirmSystem': 'Move "{path}" to the system recycle bin?\n\nOriginal location: {path}',
      'error.root-protected': 'The workspace root cannot be modified',
      'tree.renameBasename': 'Rename takes a file name only; / and \\ are not allowed',
      'tree.menuLabel': 'File tree actions',
      'tree.open': 'Open',
      'tree.expand': 'Expand',
      'tree.collapse': 'Collapse',
      'tree.copyPath': 'Copy path',
      'tree.pathLabel': 'path',
      'reveal.title': 'Reveal in File Explorer',
      'reveal.done': 'Revealed in the file manager',
      'reveal.failed': 'Cannot reveal in the file manager: {message}',
      'git.title': 'Source Control',
      'git.refresh': 'Refresh',
      'git.detached': 'HEAD (detached)',
      'git.commitPlaceholder': 'Commit message',
      'git.commit': 'Commit',
      'git.stageAllCommit': 'Stage all and commit',
      'git.stageFirst': 'Stage changes first',
      'git.staged': 'Staged ({count})',
      'git.changes': 'Changes ({count})',
      'git.empty': 'No changes',
      'git.stage': 'Stage',
      'git.unstage': 'Unstage',
      'git.discard': 'Discard',
      'git.discardConfirm': 'Discard unstaged changes in "{path}"?',
      'git.diff': 'View diff',
      'git.noRepo': 'The workspace is not a Git repository',
      'git.scanning': 'Scanning for Git repositories…',
      'git.noRepos': 'No Git repository found',
      'git.initRepo': 'Initialize repository',
      'git.rescan': 'Rescan',
      'git.selectRepo': 'Select repository',
      'git.scanTruncated': 'The repository scan hit its budget; results may be incomplete',
      'git.initialized': 'Git repository initialized',
      'git.alreadyRepo': 'This workspace is already a Git repository',
      'git.unavailable': 'Git was not found. Install Git and make sure it is on PATH',
      'git.nothingToCommit': 'There are no staged changes to commit',
      'git.identityMissing': 'Configure Git user.name and user.email first',
      'git.discardRefused': 'Only tracked files with unstaged changes can be discarded',
      'git.committed': 'Committed',
      'git.stageAll': 'Stage all',
      'git.unstageAll': 'Unstage all',
      'git.stagedLabel': 'staged',
      'git.diffTruncated': 'The diff is large and was truncated',
      'git.diffExpand': 'Expand',
      'git.diffRestore': 'Restore window',
      'git.split': 'Side by side',
      'git.unified': 'Unified view',
      'git.zoomIn': 'Larger text (Ctrl + wheel)',
      'git.zoomOut': 'Smaller text (Ctrl + wheel)',
      'git.dragWindow': 'Drag the title bar to move this window',
      'git.resizeWindow': 'Drag the corner to resize',
      'git.markResolved': 'Mark resolved',
      'git.viewTree': 'Tree',
      'git.viewList': 'List',
      'git.stageHunk': 'Stage hunk',
      'git.unstageHunk': 'Unstage hunk',
      'git.stageAllHunks': 'Stage all hunks',
      'git.unstageAllHunks': 'Unstage all hunks',
      'git.hunkStaged': 'Staged the selected hunks',
      'git.conflictTitle': 'Conflict',
      'git.base': 'Base',
      'git.ours': 'Ours',
      'git.theirs': 'Theirs',
      'git.useOurs': 'Use ours',
      'git.useTheirs': 'Use theirs',
      'git.resolved': 'Conflict resolved',
      'git.binaryStage': 'This side is binary or missing; no text to show',
      'git.applyFailed': 'Applying the patch failed',
      'git.noChanges': 'There are no changes to apply',
      'git.tabChanges': 'Changes',
      'git.tabHistory': 'History',
      'git.historyToday': 'Today',
      'git.historyYesterday': 'Yesterday',
      'git.historyWeek': 'This week',
      'git.historyEarlier': 'Earlier',
      'git.historyEmpty': 'No commit history yet',
      'git.historyNoFiles': 'This commit changed no files',
      'git.loadMore': 'Load more',
      'git.loadMoreFailed': 'Loading more failed',
      'git.retry': 'Retry',
      'git.historySearchPlaceholder': 'Search commits (message/author/hash)',
      'git.historySearchEmpty': 'No matching commits',
      'git.selectedLines': '{count} line(s) selected',
      'git.selectAllLines': 'Select all',
      'git.clearSelectedLines': 'Clear',
      'git.stageSelectedLines': 'Stage selected lines',
      'git.unstageSelectedLines': 'Unstage selected lines',
      'find.wholeWord': 'Match whole word',
      'find.regex': 'Use regular expression',
      'find.tooMany': 'More than {count} matches; replace-all was refused',
      'tab.menuLabel': 'Tab actions',
      'tab.close': 'Close',
      'tab.closeOthers': 'Close others',
      'tab.closeRight': 'Close tabs to the right',
      'tab.closeSaved': 'Close saved',
      'tab.closeAll': 'Close all',
      'tab.copyPath': 'Copy path',
      'tab.copyRelative': 'Copy relative path',
      'tab.copyBreadcrumb': 'Copy breadcrumb path',
      'tab.reopen': 'Reopen editor with…',
      'tab.addToChat': 'Copy as chat reference',
      'tab.chatRefLabel': 'chat reference',
      'tab.fileToChat': 'Add file to chat',
      'tab.fileCopied': 'File reference copied; paste it into the chat',
      'tab.fileMentionCopiedSpecial': 'The path contains special characters; it was copied for manual pasting',
      'tab.fileCopiedFallback': 'Insert failed; the file reference was copied for pasting',
      'tab.fileCopyFailed': 'Could not copy the file reference',
      'selection.menuLabel': 'Selection menu',
      'selection.addToChat': 'Add selection to chat',
      'selection.added': 'Added to the chat input',
      'selection.copied': 'Quote copied; paste it into the chat',
      'selection.fallbackCopied': 'Insert failed; the quote was copied for pasting',
      'selection.copyFailed': 'Could not copy the quote',
      'selection.undo': 'Undo',
      'selection.redo': 'Redo',
      'selection.cut': 'Cut',
      'selection.copy': 'Copy',
      'selection.paste': 'Paste',
      'selection.selectAll': 'Select all',
      'selection.undoEmpty': 'Nothing to undo',
      'selection.redoEmpty': 'Nothing to redo',
      'selection.pasteUnavailable': 'Cannot read the clipboard; use Ctrl+V',
      'selection.copiedText': 'Copied the selection',
      'selection.tabChanged': 'Switched files; the action was cancelled',
      'tab.copyDone': 'Copied {label}',
      'tab.copyFailed': 'Clipboard unavailable; copy the path manually',
      'tab.closingDirty': '{count} tab(s) have unsaved changes. Close anyway?',
      'find.invalidRegex': 'Invalid regular expression',
      'find.literalReplace': 'Replacement text is inserted literally; $1 capture groups are not expanded',
      'dialog.ok': 'OK',
      'dialog.cancel': 'Cancel',
      'tests.emptyHint': 'Only `test_*` functions and `unittest.TestCase` `test_*` methods are discovered; non-.py files are not parsed. Plain `test_*` functions need pytest; only `unittest.TestCase` methods can fall back to unittest when pytest is missing.',
      'tests.exampleLabel': 'Example (add it to the current .py file):',
      'tests.example': 'def test_add(): assert add(1, 2) == 3',
      'tests.pytestMissing': 'The current interpreter has no pytest; plain test_* functions need pytest. Install it with: {python} -m pip install pytest',
      'tests.noneRan': 'The runner did not execute any tests',
      'tests.summary': '{passed}/{total} passed, {failed} failed',
      'tests.runAllLine': 'Run all: {total} test(s)',
      'tests.errorShort': 'error',
      'tests.discoveryFailed': 'Test discovery failed: {message}',
      'tests.fallbackRunner': 'Built-in fallback runner (pytest is not installed)',
    }

    let boundTranslate = null

    function interpolate(text, params) {
      if (!params) return text
      let result = text
      for (const name of Object.keys(params)) result = result.split(`{${name}}`).join(String(params[name]))
      return result
    }

    function t(key, params) {
      let value = null
      try {
        if (typeof boundTranslate === 'function') value = boundTranslate(key)
      } catch (error) {
        value = null
      }
      if (typeof value !== 'string' || value.length === 0) {
        const fallback = ZH[key]
        value = typeof fallback === 'string' ? fallback : key
      }
      try {
        return interpolate(value, params)
      } catch (error) {
        return value
      }
    }

    const ERROR_KEYS = {
      'outside-root': 'error.outside-root',
      'not-found': 'error.not-found',
      'not-directory': 'error.not-directory',
      'not-file': 'error.not-file',
      binary: 'error.binary',
      'too-large': 'error.too-large',
      stale: 'error.stale',
      'invalid-root': 'error.invalid-root',
      'read-failed': 'error.read-failed',
      'write-failed': 'error.write-failed',
      'invalid-request': 'error.invalid-request',
      network: 'error.network',
      exists: 'error.exists',
      'not-empty': 'error.not-empty',
      'root-protected': 'error.root-protected',
    }

    function errorText(code, message) {
      if (code === 'binary') return t('panel.binary')
      if (code === 'too-large') return t('panel.tooLarge')
      const key = typeof code === 'string' ? ERROR_KEYS[code] : null
      if (key) return t(key)
      return message ? t('panel.err', { message }) : t('error.generic')
    }

    /* ------------------------------------------------------------------ */
    /* Host API                                                            */
    /* ------------------------------------------------------------------ */

    function endpoint(path, params) {
      const relative = ROUTE_PREFIX + path
      try {
        const url = new URL(relative, document.baseURI)
        if (params) for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value ?? '')
        return url.pathname + url.search
      } catch (error) {
        return `/${relative}`
      }
    }

    class ApiError extends Error {
      constructor(code, message, status) {
        super(message || code)
        this.code = code
        this.status = status
      }
    }

    async function callApi(path, { params, method = 'GET', body } = {}) {
      let response
      try {
        response = await fetch(endpoint(path, params), {
          method,
          credentials: 'same-origin',
          headers: {
            accept: 'application/json',
            ...(body === undefined ? {} : { 'content-type': 'application/json' }),
          },
          body: body === undefined ? undefined : JSON.stringify(body),
        })
      } catch (error) {
        throw new ApiError('network', 'network')
      }
      let payload = null
      try {
        payload = await response.json()
      } catch (error) {
        payload = null
      }
      if (!response.ok) {
        throw new ApiError(payload?.error ?? 'generic', payload?.message ?? `HTTP ${response.status}`, response.status)
      }
      return payload
    }

    /* ------------------------------------------------------------------ */
    /* Language detection and highlighting                                 */
    /* ------------------------------------------------------------------ */

    function languageOf(path) {
      const name = String(path).slice(String(path).lastIndexOf('/') + 1).toLowerCase()
      if (name === 'dockerfile' || name.startsWith('dockerfile')) return 'docker'
      const dot = name.lastIndexOf('.')
      const ext = dot < 0 ? '' : name.slice(dot + 1)
      const table = {
        js: 'js', mjs: 'js', cjs: 'js', jsx: 'js', ts: 'ts', tsx: 'ts', mts: 'ts', cts: 'ts',
        json: 'json', jsonc: 'json', webmanifest: 'json',
        css: 'css', scss: 'css', less: 'css',
        html: 'html', htm: 'html', vue: 'html', svelte: 'html', xml: 'html', svg: 'html',
        md: 'md', markdown: 'md', mdx: 'md',
        py: 'py', pyw: 'py',
        sh: 'sh', bash: 'sh', zsh: 'sh', ps1: 'sh', psm1: 'sh', bat: 'sh', cmd: 'sh',
        yml: 'yaml', yaml: 'yaml', toml: 'yaml', ini: 'yaml', env: 'yaml', properties: 'yaml',
        sql: 'sql',
        go: 'go', rs: 'rust', java: 'java', kt: 'java', c: 'c', h: 'c', cpp: 'c', cc: 'c', hpp: 'c', cs: 'c', php: 'java', rb: 'py', swift: 'c',
        diff: 'diff', patch: 'diff',
      }
      if (ext === '' && name.startsWith('.')) return 'yaml'
      return table[ext] ?? 'text'
    }

    function familyOf(language) {
      if (language === 'js' || language === 'ts' || language === 'go' || language === 'rust' || language === 'java' || language === 'c' || language === 'sql') return 'code'
      if (language === 'json') return 'json'
      if (language === 'css') return 'css'
      if (language === 'html') return 'html'
      if (language === 'md') return 'md'
      if (language === 'py' || language === 'sh' || language === 'yaml' || language === 'docker') return 'hash'
      if (language === 'diff') return 'diff'
      return 'text'
    }

    // Markdown fence info strings for the languages languageOf() can return.
    const QUOTE_FENCE_LANGUAGES = {
      py: 'python',
      sh: 'bash',
      md: 'markdown',
      js: 'javascript',
      ts: 'typescript',
      c: 'c',
      java: 'java',
      go: 'go',
      rust: 'rust',
      yaml: 'yaml',
      json: 'json',
      css: 'css',
      html: 'html',
      sql: 'sql',
      docker: 'dockerfile',
      diff: 'diff',
      text: 'text',
    }

    function quoteFenceLanguage(language) {
      const key = String(language ?? '').toLowerCase()
      return QUOTE_FENCE_LANGUAGES[key] ?? 'text'
    }

    /** 1-based inclusive line numbers for a [start, end) text selection. */
    function selectionLineRange(text, start, end) {
      const source = String(text ?? '')
      const safeStart = Math.max(0, Math.min(Number(start) || 0, source.length))
      const safeEnd = Math.max(safeStart, Math.min(Number(end) || 0, source.length))
      const startLine = source.slice(0, safeStart).split('\n').length
      // A selection that ends exactly at the next line's first character (its last
      // selected character is `\n`) stops on the previous line: selecting line 4 up to
      // the beginning of line 5 is still "line 4", and selecting to EOF after a final
      // newline must not add an empty last line.
      let endLine
      if (safeEnd > safeStart) {
        endLine = source.slice(0, safeEnd).split('\n').length
        if (safeEnd > 0 && source[safeEnd - 1] === '\n') endLine -= 1
      } else {
        endLine = startLine
      }
      const totalLines = source.split('\n').length
      return {
        startLine,
        endLine: Math.max(startLine, Math.min(endLine, totalLines)),
        text: source.slice(safeStart, safeEnd),
      }
    }

    /** Fence length: one more backtick than the longest run in the selected text. */
    function quoteFenceLength(selectedText) {
      let longest = 0
      for (const match of String(selectedText ?? '').matchAll(/`+/g)) {
        longest = Math.max(longest, match[0].length)
      }
      return Math.max(3, longest + 1)
    }

    function buildSelectionQuote({ path, text, start, end, language }) {
      const range = selectionLineRange(text, start, end)
      const fence = '`'.repeat(quoteFenceLength(range.text))
      const header = range.startLine === range.endLine
        ? `引用 ${path}（第 ${range.startLine} 行）：`
        : `引用 ${path}（第 ${range.startLine}–${range.endLine} 行）：`
      return {
        path,
        startLine: range.startLine,
        endLine: range.endLine,
        selected: range.text,
        language: quoteFenceLanguage(language),
        fence,
        markdown: `${header}\n\n${fence}${quoteFenceLanguage(language)}\n${range.text}\n${fence}\n`,
      }
    }

    /**
     * DSH file references are ordinary prompt text. A relative path becomes `@path`,
     * or `@"path"` when it contains whitespace/quotes/control characters.
     */
    function formatFileMention(path) {
      const text = String(path ?? '')
      // A double quote makes the quoted mention grammar ambiguous; emit the bare
      // form here and let addFileToChat use the clipboard fallback instead.
      if (text.includes('"')) return `@${text}`
      const needsQuotes = /[\s\u0000-\u001f]/.test(text)
      return needsQuotes ? `@"${text}"` : `@${text}`
    }

    function mentionNeedsCopyFallback(path) {
      const text = String(path ?? '')
      if (/["\u0000-\u001f]/.test(text)) return true
      // A quoted, backslash-containing path is ambiguous when pasted.
      return /[\\]/.test(text) && /\s/.test(text)
    }

    const JS_KEYWORDS = 'const let var function return if else for while do switch case break continue class extends new this super typeof instanceof in of delete void yield await async import export from as default try catch finally throw static get set interface type enum implements readonly public private protected abstract namespace declare'
    const KEYWORD_RE = new RegExp(`\\b(?:${JS_KEYWORDS.split(' ').join('|')})\\b`, 'y')

    function rulesFor(family) {
      const sticky = (source, cls, starts) => ({ re: new RegExp(source, 'y'), cls, starts })
      if (family === 'md') {
        return [
          sticky('^#{1,6}[^\\n]*', 'kw', '#'),
          sticky('```[\\s\\S]*?```', 'str', '`'),
          sticky('`[^`\\n]*`', 'str', '`'),
          sticky('\\*\\*[^*\\n]+\\*\\*', 'fn', '*'),
          sticky('\\[[^\\]\\n]*\\]\\([^)\\n]*\\)', 'num', '['),
          sticky('^\\s*(?:[-*+]|\\d+[.)])\\s', 'punct', '-*+0123456789'),
        ]
      }
      if (family === 'diff') {
        return [
          sticky('^\\+[^\\n]*', 'add', '+'),
          sticky('^-[^\\n]*', 'del', '-'),
          sticky('^@@[^\\n]*', 'kw', '@'),
          sticky('^diff[^\\n]*|^index[^\\n]*', 'punct', 'di'),
        ]
      }
      if (family === 'html') {
        return [
          sticky('<!--[\\s\\S]*?-->', 'cmt', '<'),
          sticky('</?[A-Za-z][\\w:.-]*', 'kw', '<'),
          sticky('(?:[A-Za-z_:][\\w:.-]*)\\s*=', 'fn', 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ_'),
          sticky('"[^"]*"|\'[^\']*\'', 'str', '\'"'),
          sticky('&[a-zA-Z#0-9]+;', 'num', '&'),
        ]
      }
      if (family === 'css') {
        return [
          sticky('\\/\\*[\\s\\S]*?\\*\\/', 'cmt', '/'),
          sticky('"[^"\\n]*"|\'[^\'\\n]*\'', 'str', '\'"'),
          sticky('@[A-Za-z-]+', 'kw', '@'),
          sticky('#[0-9a-fA-F]{3,8}\\b', 'num', '#'),
          sticky('\\b-?\\d+(?:\\.\\d+)?(?:px|em|rem|%|vh|vw|s|ms|deg|fr)?\\b', 'num', '0123456789-.'),
          sticky('[A-Za-z-]+(?=\\s*:)', 'fn', 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ-'),
          sticky('[.#]?[A-Za-z_][\\w-]*(?=\\s*\\{)', 'kw', '.#abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ_'),
        ]
      }
      if (family === 'json') {
        return [
          sticky('"[^"\\\\]*"', 'str', '"'),
          sticky('\\b(?:true|false|null)\\b', 'kw', 'tfn'),
          sticky('\\b-?\\d+(?:\\.\\d+)?(?:[eE][+-]?\\d+)?\\b', 'num', '0123456789-.'),
        ]
      }
      const hashComments = family === 'hash'
      const comments = hashComments
        ? [sticky('#[^\\n]*', 'cmt', '#')]
        : [
          sticky('\\/\\*[\\s\\S]*?\\*\\/', 'cmt', '/'),
          sticky('\\/\\/[^\\n]*', 'cmt', '/'),
        ]
      return [
        ...comments,
        sticky('`(?:\\\\[\\s\\S]|[^`\\\\])*`', 'str', '`'),
        sticky('"(?:\\\\[\\s\\S]|[^"\\\\\\n])*"', 'str', '"'),
        sticky('\'(?:\\\\[\\s\\S]|[^\'\\\\\\n])*\'', 'str', '\''),
        sticky('\\b(?:0[xX][0-9a-fA-F]+|\\d+(?:\\.\\d+)?(?:[eE][+-]?\\d+)?)\\b', 'num', '0123456789'),
        ...(hashComments ? [] : [{ re: KEYWORD_RE, cls: 'kw', starts: null }]),
        sticky('\\b(?:def|class|import|from|return|if|elif|else|for|while|try|except|finally|with|as|lambda|None|True|False|and|or|not|in|is|pass|raise|yield|async|await|global|nonlocal|assert|del)\\b', 'kw', 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ'),
        sticky('[{}()\\[\\];,.]', 'punct', '{}()[];,.' ),
      ]
    }

    function highlight(code, family) {
      if (family === 'text') return [{ text: code }]
      const rules = rulesFor(family)
      const out = []
      let index = 0
      let plainFrom = 0
      const length = code.length
      while (index < length) {
        const char = code[index]
        let matched = null
        for (const rule of rules) {
          if (rule.starts !== null && rule.starts !== undefined && rule.starts.indexOf(char) < 0) continue
          rule.re.lastIndex = index
          const result = rule.re.exec(code)
          if (result !== null && result[0].length > 0) {
            matched = { text: result[0], cls: rule.cls }
            break
          }
        }
        if (matched === null) {
          index += 1
          continue
        }
        if (index > plainFrom) out.push({ text: code.slice(plainFrom, index) })
        out.push({ text: matched.text, cls: matched.cls })
        index += matched.text.length
        plainFrom = index
      }
      if (plainFrom < length) out.push({ text: code.slice(plainFrom) })
      return out
    }

    /* ------------------------------------------------------------------ */
    /* Small helpers                                                       */
    /* ------------------------------------------------------------------ */

    function fileName(path) {
      const text = String(path ?? '')
      return text.slice(Math.max(text.lastIndexOf('/'), text.lastIndexOf('\\')) + 1) || text
    }

    function dirName(path) {
      const text = String(path ?? '')
      const at = text.lastIndexOf('/')
      return at < 0 ? '' : text.slice(0, at)
    }

    function joinPath(base, name) {
      const left = String(base ?? '').replace(/\/+$/, '')
      return left === '' ? name : `${left}/${name}`
    }

    /** The whole identifier under (or right before) one textarea cursor offset. */
    function identifierAtPosition(text, position) {
      if (typeof text !== 'string' || typeof position !== 'number' || !Number.isFinite(position)) return null
      const clamped = Math.max(0, Math.min(Math.trunc(position), text.length))
      let start = clamped
      while (start > 0 && /[A-Za-z0-9_]/.test(text[start - 1])) start -= 1
      let end = clamped
      while (end < text.length && /[A-Za-z0-9_]/.test(text[end])) end += 1
      const word = text.slice(start, end)
      return /^[A-Za-z_][A-Za-z0-9_]*$/.test(word) ? word : null
    }

    /** One-letter outline marker so a kind stays readable without relying on color. */
    function kindMarker(kind) {
      if (kind === 'class') return 'C'
      if (kind === 'method') return 'm'
      return 'f'
    }

    /** Escape one literal string so it can be used inside a RegExp. */
    function escapeRegExp(value) {
      return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    }

    const FIND_MATCH_LIMIT = 10000

    /**
     * Non-overlapping matches for the find bar. Case sensitivity, whole-word and
     * regular-expression modes are opt-in. The returned result keeps an `overflow`
     * flag (more than FIND_MATCH_LIMIT matches) so replace-all can refuse instead
     * of freezing the panel; `invalid` reports an uncompilable regular expression.
     */
    function collectMatches(text, query, options = {}) {
      const empty = { matches: [], overflow: false, invalid: false }
      if (typeof text !== 'string' || typeof query !== 'string' || query === '') return empty
      const flags = `${options.caseSensitive === true ? '' : 'i'}g`
      const source = options.regex === true ? String(query) : escapeRegExp(query)
      const wrapped = options.wholeWord === true ? `(?<![A-Za-z0-9_])(?:${source})(?![A-Za-z0-9_])` : source
      let pattern
      try {
        pattern = new RegExp(wrapped, flags)
      } catch (error) {
        return { ...empty, invalid: true }
      }
      const matches = []
      let overflow = false
      let found = pattern.exec(text)
      while (found !== null) {
        if (found[0] === '') {
          pattern.lastIndex += 1
          if (pattern.lastIndex > text.length) break
          found = pattern.exec(text)
          continue
        }
        if (matches.length >= FIND_MATCH_LIMIT) {
          overflow = true
          break
        }
        matches.push({ start: found.index, end: found.index + found[0].length })
        found = pattern.exec(text)
      }
      return { matches, overflow, invalid: false }
    }

    /** 1-based line and column for one character offset. */
    function offsetToPosition(text, offset) {
      const source = typeof text === 'string' ? text : ''
      const clamped = Math.max(0, Math.min(Number(offset) || 0, source.length))
      const before = source.slice(0, clamped)
      return { line: before.split('\n').length, column: clamped - before.lastIndexOf('\n') }
    }

    function storageKey(sessionId) {
      return `${STORAGE_PREFIX}${sessionId ?? 'session'}`
    }

    function readStored(sessionId) {
      try {
        const raw = window.localStorage.getItem(storageKey(sessionId))
        if (raw === null) return null
        const parsed = JSON.parse(raw)
        if (parsed === null || typeof parsed !== 'object') return null
        return {
          root: typeof parsed.root === 'string' ? parsed.root : '',
          tabs: Array.isArray(parsed.tabs) ? parsed.tabs.filter((item) => typeof item === 'string').slice(0, 30) : [],
          active: Number.isInteger(parsed.active) ? parsed.active : 0,
          modes: parsed.modes !== null && typeof parsed.modes === 'object' ? parsed.modes : {},
        }
      } catch (error) {
        return null
      }
    }

    function writeStored(sessionId, value) {
      try {
        window.localStorage.setItem(storageKey(sessionId), JSON.stringify(value))
      } catch (error) {
        /* storage is best effort */
      }
    }

    const RUN_KEY = 'dsh-code-editor.v1.run'

    function runKey(root, path) {
      return `${root}\u0000${path}`
    }

    function readRunStore() {
      try {
        const raw = window.localStorage.getItem(RUN_KEY)
        const parsed = raw === null ? {} : JSON.parse(raw)
        return parsed !== null && typeof parsed === 'object' ? parsed : {}
      } catch (error) {
        return {}
      }
    }

    function readRunParams(root, path) {
      const value = readRunStore()[runKey(root, path)]
      if (value === null || typeof value !== 'object') return { args: [], env: {} }
      return {
        args: Array.isArray(value.args) ? value.args.filter((item) => typeof item === 'string') : [],
        env: value.env !== null && typeof value.env === 'object' && !Array.isArray(value.env)
          ? Object.fromEntries(Object.entries(value.env).filter(([, item]) => typeof item === 'string'))
          : {},
      }
    }

    function writeRunParams(root, path, params) {
      try {
        const store = readRunStore()
        store[runKey(root, path)] = { args: params.args ?? [], env: params.env ?? {} }
        window.localStorage.setItem(RUN_KEY, JSON.stringify(store))
      } catch (error) {
        /* storage is best effort */
      }
    }

    function fileIconPath(path) {
      const viewer = viewerKindOf(path)
      if (viewer !== null) return viewer
      const language = languageOf(path)
      if (language === 'js' || language === 'ts') return 'js'
      if (language === 'json') return 'json'
      if (language === 'css') return 'css'
      if (language === 'html') return 'html'
      if (language === 'md') return 'md'
      if (language === 'py') return 'py'
      if (language === 'sh') return 'sh'
      if (language === 'yaml') return 'yaml'
      return 'file'
    }

    const OPENABLE_EXT = /\.(?:js|mjs|cjs|jsx|ts|tsx|json|jsonc|css|scss|less|html|htm|xml|svg|md|markdown|mdx|py|pyw|sh|bash|zsh|ps1|patch|diff|txt|log|yml|yaml|toml|ini|env|properties|sql|go|rs|java|kt|kts|c|h|cc|cpp|hpp|cs|php|rb|swift|vue|svelte|conf|cfg|lock)$/i

    /** Files worth auto-opening when the workspace changes (never binaries). */
    function isOpenablePath(path) {
      const name = String(path).split('/').pop() ?? ''
      if (/^(?:Dockerfile|Makefile|LICENSE|README|CHANGELOG|\.env.*|\.gitignore|\.editorconfig|\.npmrc)$/i.test(name)) return true
      return OPENABLE_EXT.test(name)
    }

    /* ------------------------------------------------------------------ */
    /* View modes and Markdown preview                                     */
    /* ------------------------------------------------------------------ */

    const MODE_CODE = 'code'
    const MODE_TEXT = 'text'
    const MODE_PREVIEW = 'preview'
    const MODE_PDF = 'pdf'
    const MODE_VIEW = 'view'

    /** True for binary PDFs: the panel renders them instead of editing text. */
    function isPdfPath(path) {
      return /\.pdf$/i.test(String(path ?? ''))
    }

    /** The "open with" choices for one file, mirroring an editor's view-mode menu. */
    function modesFor(path) {
      const kind = viewerKindOf(path)
      if (kind === 'pdf') return [{ id: MODE_PDF, key: 'mode.pdf' }]
      if (kind === 'sheet' || kind === 'html') {
        return [
          { id: MODE_VIEW, key: VIEWER_MODE_KEYS[kind] },
          { id: MODE_CODE, key: 'mode.code' },
          { id: MODE_TEXT, key: 'mode.text' },
        ]
      }
      if (kind !== null) return [{ id: MODE_VIEW, key: VIEWER_MODE_KEYS[kind] }]
      const markdown = languageOf(path) === 'md'
      const modes = [
        { id: MODE_CODE, key: markdown ? 'mode.markdown' : 'mode.code' },
        { id: MODE_TEXT, key: 'mode.text' },
      ]
      if (markdown) modes.push({ id: MODE_PREVIEW, key: 'mode.preview' })
      return modes
    }

    function modeKey(mode, path) {
      if (mode === MODE_VIEW) return VIEWER_MODE_KEYS[viewerKindOf(path)] ?? 'mode.code'
      if (mode === MODE_PDF) return 'mode.pdf'
      if (mode === MODE_PREVIEW) return 'mode.preview'
      if (mode === MODE_TEXT) return 'mode.text'
      return languageOf(path) === 'md' ? 'mode.markdown' : 'mode.code'
    }

    /* ------------------------------------------------------------------ */
    /* PDF viewing                                                         */
    /* ------------------------------------------------------------------ */

    const PDF_ZOOM_MIN = 0.4
    const PDF_ZOOM_MAX = 4
    const PDF_ZOOM_STEP = 0.15
    let pdfLibrary = null
    let pdfLibraryLoading = null

    function pdfAssetUrl(file) {
      return `/${ROUTE_PREFIX}vendor/${file}`
    }

    /** The raw-bytes URL for one PDF; the mtime is a cache-busting parameter only. */
    function pdfRawUrl(root, path, mtimeMs) {
      return endpoint('raw', { root, path, v: String(Number(mtimeMs) || 0) })
    }

    /** Load the vendored pdf.js once; its worker boots from the same origin. */
    function loadPdfJs() {
      if (pdfLibrary !== null) return Promise.resolve(pdfLibrary)
      if (pdfLibraryLoading !== null) return pdfLibraryLoading
      pdfLibraryLoading = new Promise((resolve, reject) => {
        const script = document.createElement('script')
        script.src = pdfAssetUrl('pdf.min.js')
        script.async = true
        script.onload = () => {
          const lib = window.pdfjsLib
          if (lib === undefined || lib === null) {
            reject(new Error('pdfjs-unavailable'))
            return
          }
          try {
            lib.GlobalWorkerOptions.workerSrc = pdfAssetUrl('pdf.worker.min.js')
          } catch (error) {
            /* a worker-less fallback still renders, more slowly */
          }
          pdfLibrary = lib
          resolve(lib)
        }
        script.onerror = () => { reject(new Error('pdfjs-load-failed')) }
        document.head.appendChild(script)
      }).catch((error) => {
        pdfLibraryLoading = null
        throw error
      })
      return pdfLibraryLoading
    }

    /** One lazily rendered PDF page: the canvas is drawn when the page nears the viewport. */
    function PdfPage({ doc, pageNumber, scale, onMount }) {
      const wrapRef = useRef(null)
      const canvasRef = useRef(null)
      const [visible, setVisible] = useState(false)
      const [size, setSize] = useState(null)

      useEffect(() => {
        const wrap = wrapRef.current
        if (wrap === null || typeof onMount !== 'function') return undefined
        onMount(wrap)
        return () => onMount(null)
      }, [onMount])

      useEffect(() => {
        const wrap = wrapRef.current
        if (wrap === null || typeof IntersectionObserver !== 'function') {
          setVisible(true)
          return undefined
        }
        const observer = new IntersectionObserver((entries) => {
          for (const entry of entries) {
            if (entry.isIntersecting) {
              setVisible(true)
              observer.disconnect()
            }
          }
        }, { rootMargin: '800px 0px' })
        observer.observe(wrap)
        return () => observer.disconnect()
      }, [])

      useEffect(() => {
        if (!visible || doc === null) return undefined
        let cancelled = false
        let task = null
        doc.getPage(pageNumber).then((page) => {
          if (cancelled) return
          const canvas = canvasRef.current
          if (canvas === null) return
          const viewport = page.getViewport({ scale })
          const ratio = Math.min(2, Number(window.devicePixelRatio) || 1)
          canvas.width = Math.max(1, Math.floor(viewport.width * ratio))
          canvas.height = Math.max(1, Math.floor(viewport.height * ratio))
          canvas.style.width = `${Math.floor(viewport.width)}px`
          canvas.style.height = `${Math.floor(viewport.height)}px`
          setSize({ width: Math.floor(viewport.width), height: Math.floor(viewport.height) })
          const context = canvas.getContext('2d')
          if (context === null) return
          try {
            task = page.render({
              canvasContext: context,
              viewport,
              transform: ratio === 1 ? undefined : [ratio, 0, 0, ratio, 0, 0],
            })
            const pending = task.promise
            if (pending !== undefined && pending !== null && typeof pending.catch === 'function') pending.catch(() => {})
          } catch (error) {
            /* a cancelled or superseded render leaves the last painted page */
          }
        }).catch(() => {})
        return () => {
          cancelled = true
          if (task !== null) {
            try { task.cancel() } catch (error) { /* already settled */ }
          }
        }
      }, [doc, pageNumber, scale, visible])

      return h('div', {
        ref: wrapRef,
        className: 'dsh-ce-pdf-page',
        style: size === null ? undefined : { width: `${size.width}px`, height: `${size.height}px` },
      },
        h('canvas', { ref: canvasRef, className: 'dsh-ce-pdf-canvas' }),
        size === null ? h('span', { className: 'dsh-ce-pdf-page-no' }, String(pageNumber)) : null,
      )
    }

    /** The PDF document pane: page list, page navigation, zoom and fit-to-width. */
    function PdfViewer({ root, path, mtimeMs }) {
      const [status, setStatus] = useState({ kind: 'loading', message: null })
      const [doc, setDoc] = useState(null)
      const [pageCount, setPageCount] = useState(0)
      const [page, setPage] = useState(1)
      const [zoom, setZoom] = useState(1)
      const [fitScale, setFitScale] = useState(1)
      const hostRef = useRef(null)
      const scrollRef = useRef(null)
      const pageRefs = useRef(new Map())
      const docRef = useRef(null)
      const pageRef = useRef(1)

      useEffect(() => {
        let cancelled = false
        setStatus({ kind: 'loading', message: null })
        setDoc(null)
        setPageCount(0)
        setPage(1)
        setZoom(1)
        pageRef.current = 1
        loadPdfJs()
          .then((lib) => lib.getDocument({ url: pdfRawUrl(root, path, mtimeMs), isEvalSupported: false }).promise)
          .then(async (next) => {
            if (cancelled) return
            const first = await next.getPage(1)
            if (cancelled) return
            const base = first.getViewport({ scale: 1 })
            const host = hostRef.current
            const width = host === null ? 720 : Math.max(240, host.clientWidth - 28)
            docRef.current = next
            setFitScale(Math.min(PDF_ZOOM_MAX, Math.max(0.2, width / Math.max(1, base.width))))
            setPageCount(next.numPages)
            setDoc(next)
            setStatus({ kind: 'ready', message: null })
          })
          .catch((error) => {
            if (cancelled) return
            setStatus({ kind: 'error', message: String(error?.message ?? error) })
          })
        return () => {
          cancelled = true
          const previous = docRef.current
          docRef.current = null
          if (previous !== null) {
            try { previous.destroy() } catch (error) { /* already gone */ }
          }
        }
      }, [root, path, mtimeMs])

      const scale = Math.min(PDF_ZOOM_MAX, Math.max(0.2, fitScale * zoom))

      const goToPage = useCallback((next) => {
        const total = pageCount
        if (total === 0) return
        const target = Math.min(total, Math.max(1, Math.round(Number(next) || 1)))
        pageRef.current = target
        setPage(target)
        const element = pageRefs.current.get(target)
        if (element !== undefined && element !== null && typeof element.scrollIntoView === 'function') {
          element.scrollIntoView({ block: 'start' })
        }
      }, [pageCount])

      const onScroll = useCallback(() => {
        const scroller = scrollRef.current
        if (scroller === null) return
        const top = scroller.scrollTop
        let current = 1
        for (const [number, element] of pageRefs.current) {
          if (element !== null && element.offsetTop - 32 <= top) current = Math.max(current, number)
        }
        if (current !== pageRef.current) {
          pageRef.current = current
          setPage(current)
        }
      }, [])

      const onWheel = useCallback((event) => {
        if (event.ctrlKey !== true && event.metaKey !== true) return
        event.preventDefault()
        setZoom((value) => {
          const next = event.deltaY < 0 ? value + PDF_ZOOM_STEP : value - PDF_ZOOM_STEP
          return Math.min(PDF_ZOOM_MAX, Math.max(PDF_ZOOM_MIN, Number(next.toFixed(2))))
        })
      }, [])

      const registerPage = useCallback((number, element) => {
        if (element === null) pageRefs.current.delete(number)
        else pageRefs.current.set(number, element)
      }, [])

      const toolbar = h('div', { className: 'dsh-ce-pdf-toolbar', role: 'toolbar', 'aria-label': t('mode.pdf') },
        h('span', { className: 'dsh-ce-pdf-name', title: path }, String(path).split('/').pop() ?? ''),
        h('span', { className: 'dsh-ce-pdf-count' }, t('pdf.pageOf', { page, total: pageCount })),
        h('button', {
          type: 'button',
          className: 'dsh-ce-btn',
          title: t('pdf.prev'),
          'aria-label': t('pdf.prev'),
          disabled: status.kind !== 'ready' || page <= 1,
          onClick: () => goToPage(page - 1),
        }, '‹'),
        h('button', {
          type: 'button',
          className: 'dsh-ce-btn',
          title: t('pdf.next'),
          'aria-label': t('pdf.next'),
          disabled: status.kind !== 'ready' || page >= pageCount,
          onClick: () => goToPage(page + 1),
        }, '›'),
        h('span', { className: 'dsh-ce-pdf-gap', 'aria-hidden': true }),
        h('button', {
          type: 'button',
          className: 'dsh-ce-btn',
          title: t('pdf.zoomOut'),
          'aria-label': t('pdf.zoomOut'),
          disabled: status.kind !== 'ready',
          onClick: () => setZoom((value) => Math.max(PDF_ZOOM_MIN, Number((value - PDF_ZOOM_STEP).toFixed(2)))),
        }, '−'),
        h('span', { className: 'dsh-ce-pdf-zoom' }, `${Math.round(scale * 100)}%`),
        h('button', {
          type: 'button',
          className: 'dsh-ce-btn',
          title: t('pdf.zoomIn'),
          'aria-label': t('pdf.zoomIn'),
          disabled: status.kind !== 'ready',
          onClick: () => setZoom((value) => Math.min(PDF_ZOOM_MAX, Number((value + PDF_ZOOM_STEP).toFixed(2)))),
        }, '+'),
        h('button', {
          type: 'button',
          className: 'dsh-ce-btn',
          title: t('pdf.fitWidth'),
          disabled: status.kind !== 'ready',
          onClick: () => setZoom(1),
        }, t('pdf.fitWidth')),
      )

      let body
      if (status.kind === 'loading') {
        body = h('div', { className: 'dsh-ce-pdf-state' }, t('pdf.loading'))
      } else if (status.kind === 'error') {
        body = h('div', { className: 'dsh-ce-pdf-state dsh-ce-pdf-state-error' },
          h('span', null, t('pdf.error', { message: status.message })),
          h('a', {
            className: 'dsh-ce-btn',
            href: pdfRawUrl(root, path, mtimeMs),
            target: '_blank',
            rel: 'noreferrer',
          }, t('pdf.openRaw')),
        )
      } else {
        body = h('div', {
          ref: scrollRef,
          className: 'dsh-ce-pdf-scroll',
          onScroll,
          onWheel,
        },
          ...Array.from({ length: pageCount }, (_, index) => h(PdfPage, {
            key: `page:${index + 1}`,
            doc,
            pageNumber: index + 1,
            scale,
            onMount: (element) => registerPage(index + 1, element),
          })),
        )
      }

      return h('div', { ref: hostRef, className: 'dsh-ce-pdf' },
        toolbar,
        body,
        h('div', { className: 'dsh-ce-pdf-hint' }, t('pdf.hint')),
      )
    }

    /* ------------------------------------------------------------------ */
    /* Tabular, web, media and image viewers                               */
    /* ------------------------------------------------------------------ */

    const VIEWER_MODE_KEYS = {
      sheet: 'mode.sheet',
      excel: 'mode.sheet',
      html: 'mode.html',
      media: 'mode.media',
      image: 'mode.image',
    }

    const VIEWER_RULES = [
      { kind: 'pdf', pattern: /\.pdf$/i },
      { kind: 'sheet', pattern: /\.(?:csv|tsv)$/i },
      { kind: 'excel', pattern: /\.(?:xlsx|xlsm|xls)$/i },
      { kind: 'html', pattern: /\.(?:html?|xhtml)$/i },
      { kind: 'media', pattern: /\.(?:mp4|m4v|webm|mov|ogv|mp3|wav|m4a|ogg|flac)$/i },
      { kind: 'image', pattern: /\.(?:png|jpe?g|gif|webp|avif|bmp|ico|svg)$/i },
    ]

    const TABLE_ROW_CAP = 1500
    const TABLE_COL_CAP = 60
    const RAW_TEXT_LIMIT = 32 * 1024 * 1024

    /** Which viewer a path needs, or null for ordinary text files. */
    function viewerKindOf(path) {
      const name = String(path ?? '')
      for (const rule of VIEWER_RULES) if (rule.pattern.test(name)) return rule.kind
      return null
    }

    /** True for kinds whose bytes are not text: the tab skips the text file API. */
    function needsRawBytes(path) {
      const kind = viewerKindOf(path)
      return kind !== null && kind !== 'sheet' && kind !== 'html'
    }

    async function fetchRawBuffer(root, path, mtimeMs) {
      const response = await fetch(pdfRawUrl(root, path, mtimeMs), { credentials: 'same-origin' })
      if (response.ok !== true) throw new Error(`HTTP ${response.status}`)
      return await response.arrayBuffer()
    }

    async function fetchRawText(root, path, mtimeMs) {
      const buffer = await fetchRawBuffer(root, path, mtimeMs)
      if (buffer.byteLength > RAW_TEXT_LIMIT) throw new Error('too-large')
      return new TextDecoder('utf-8').decode(buffer)
    }

    let sheetJsLoading = null

    /** Load the vendored SheetJS once, from this origin. */
    function loadSheetJs() {
      if (window.XLSX !== undefined && window.XLSX !== null) return Promise.resolve(window.XLSX)
      if (sheetJsLoading !== null) return sheetJsLoading
      sheetJsLoading = new Promise((resolve, reject) => {
        const script = document.createElement('script')
        script.src = pdfAssetUrl('xlsx.full.min.js')
        script.async = true
        script.onload = () => {
          if (window.XLSX === undefined || window.XLSX === null) reject(new Error('sheetjs-unavailable'))
          else resolve(window.XLSX)
        }
        script.onerror = () => { reject(new Error('sheetjs-load-failed')) }
        document.head.appendChild(script)
      }).catch((error) => {
        sheetJsLoading = null
        throw error
      })
      return sheetJsLoading
    }

    /** Guess the delimiter from the separators outside quotes on the first line. */
    function guessDelimiter(text) {
      const line = String(text ?? '').split('\n')[0] ?? ''
      const counts = { ',': 0, '\t': 0, ';': 0 }
      let quoted = false
      for (const ch of line) {
        if (ch === '"') quoted = !quoted
        else if (!quoted && Object.prototype.hasOwnProperty.call(counts, ch)) counts[ch] += 1
      }
      let best = ','
      for (const candidate of [',', '\t', ';']) if (counts[candidate] > counts[best]) best = candidate
      return best
    }

    /** RFC 4180-style parse: quoted fields, doubled quotes and CRLF. */
    function parseDelimited(text, delimiter) {
      const rows = []
      let row = []
      let field = ''
      let quoted = false
      // A row exists from its first character, which keeps a lone `""` a real empty
      // field while a trailing newline still does not add a phantom row.
      let rowStarted = false
      const source = String(text ?? '')
      for (let index = 0; index < source.length; index += 1) {
        const ch = source[index]
        if (quoted) {
          if (ch === '"') {
            if (source[index + 1] === '"') {
              field += '"'
              index += 1
            } else {
              quoted = false
            }
          } else {
            field += ch
          }
          continue
        }
        if (ch === '"') { quoted = true; rowStarted = true; continue }
        if (ch === delimiter) { row.push(field); field = ''; rowStarted = true; continue }
        if (ch === '\n') { row.push(field); rows.push(row); row = []; field = ''; rowStarted = false; continue }
        if (ch === '\r') continue
        field += ch
        rowStarted = true
      }
      if (rowStarted) { row.push(field); rows.push(row) }
      return rows
    }

    /** Trim a matrix to the rendering caps and say whether anything was dropped. */
    function clampTable(rows, rowCap = TABLE_ROW_CAP, colCap = TABLE_COL_CAP) {
      const seen = Array.isArray(rows) ? rows : []
      const width = seen.reduce((max, row) => Math.max(max, Array.isArray(row) ? row.length : 0), 0)
      const columns = Math.max(1, Math.min(width, colCap))
      const matrix = seen.slice(0, rowCap).map((row) => {
        const cells = Array.isArray(row) ? row : []
        const out = []
        for (let index = 0; index < columns; index += 1) {
          const value = cells[index]
          out.push(value === undefined || value === null ? '' : String(value))
        }
        return out
      })
      return { matrix, columns, truncated: seen.length > rowCap || width > colCap }
    }

    /** One shared table body: sticky header, zebra rows and a bounded cell count. */
    function TableGrid({ matrix, columns, header }) {
      return h('div', { className: 'dsh-ce-grid-scroll' },
        h('table', { className: 'dsh-ce-grid' },
          ...matrix.map((row, rowIndex) => h('tr', {
            key: `r${rowIndex}`,
            className: header && rowIndex === 0 ? 'dsh-ce-grid-head' : undefined,
          },
            ...Array.from({ length: columns }, (_, colIndex) => {
              const cell = row[colIndex] ?? ''
              const tag = header && rowIndex === 0 ? 'th' : 'td'
              return h(tag, { key: `c${colIndex}`, title: cell.length > 100 ? cell : undefined }, cell)
            }),
          )),
        ),
      )
    }

    function ViewerToolbar({ path, root, mtimeMs, children }) {
      return h('div', { className: 'dsh-ce-view-toolbar', role: 'toolbar' },
        h('span', { className: 'dsh-ce-view-name', title: path }, String(path).split('/').pop() ?? ''),
        ...(Array.isArray(children) ? children : children === undefined ? [] : [children]),
        h('span', { className: 'dsh-ce-view-gap', 'aria-hidden': true }),
        h('a', {
          className: 'dsh-ce-btn',
          href: pdfRawUrl(root, path, mtimeMs),
          target: '_blank',
          rel: 'noreferrer',
          title: t('view.openRaw'),
        }, t('view.openRaw')),
      )
    }

    function ViewerState({ status, root, path, mtimeMs, onRetry }) {
      if (status.kind === 'loading') return h('div', { className: 'dsh-ce-view-state' }, t('view.loading'))
      return h('div', { className: 'dsh-ce-view-state dsh-ce-view-error' },
        h('span', null, t('view.error', { message: status.message })),
        h('a', { className: 'dsh-ce-btn', href: pdfRawUrl(root, path, mtimeMs), target: '_blank', rel: 'noreferrer' }, t('view.openRaw')),
        onRetry === undefined ? null : h('button', { type: 'button', className: 'dsh-ce-btn', onClick: onRetry }, t('view.retry')),
      )
    }

    /** CSV/TSV: parsed in the browser, rendered as a capped table. */
    function TableView({ root, path, mtimeMs }) {
      const [status, setStatus] = useState({ kind: 'loading', message: null })
      const [source, setSource] = useState('')
      const [delimiter, setDelimiter] = useState(',')
      const [header, setHeader] = useState(true)
      const [attempt, setAttempt] = useState(0)

      useEffect(() => {
        let cancelled = false
        setStatus({ kind: 'loading', message: null })
        fetchRawText(root, path, mtimeMs)
          .then((text) => {
            if (cancelled) return
            setSource(text)
            setDelimiter(guessDelimiter(text))
            setStatus({ kind: 'ready', message: null })
          })
          .catch((error) => {
            if (cancelled) return
            setStatus({ kind: 'error', message: String(error?.message ?? error) })
          })
        return () => { cancelled = true }
      }, [root, path, mtimeMs, attempt])

      const table = useMemo(() => {
        if (status.kind !== 'ready') return null
        return clampTable(parseDelimited(source, delimiter))
      }, [status.kind, source, delimiter])

      const toolbar = h(ViewerToolbar, { path, root, mtimeMs },
        h('span', { className: 'dsh-ce-view-meta' }, table === null ? '' : t('view.rows', { rows: table.matrix.length, cols: table.columns })),
        h('label', { className: 'dsh-ce-view-label' },
          h('input', { type: 'checkbox', checked: header, onChange: (event) => setHeader(event.target.checked) }),
          t('view.header'),
        ),
        h('select', {
          className: 'dsh-ce-view-select',
          value: delimiter,
          title: t('view.delimiter'),
          onChange: (event) => setDelimiter(event.target.value),
        },
          h('option', { value: ',' }, ','),
          h('option', { value: '\t' }, 'tab'),
          h('option', { value: ';' }, ';'),
        ),
      )

      return h('div', { className: 'dsh-ce-view' },
        toolbar,
        status.kind !== 'ready' || table === null
          ? h(ViewerState, { status, root, path, mtimeMs, onRetry: () => setAttempt((value) => value + 1) })
          : h(React.Fragment, null,
            h(TableGrid, { matrix: table.matrix, columns: table.columns, header }),
            table.truncated
              ? h('div', { className: 'dsh-ce-view-hint' }, t('view.truncated', { rows: TABLE_ROW_CAP, cols: TABLE_COL_CAP }))
              : null,
          ),
      )
    }

    /** XLSX/XLS: parsed with the vendored SheetJS and rendered through the shared grid. */
    function ExcelView({ root, path, mtimeMs }) {
      const [status, setStatus] = useState({ kind: 'loading', message: null })
      const [book, setBook] = useState(null)
      const [sheetIndex, setSheetIndex] = useState(0)
      const [header, setHeader] = useState(true)
      const [attempt, setAttempt] = useState(0)

      useEffect(() => {
        let cancelled = false
        setStatus({ kind: 'loading', message: null })
        setBook(null)
        Promise.all([loadSheetJs(), fetchRawBuffer(root, path, mtimeMs)])
          .then(([lib, buffer]) => {
            if (cancelled) return
            const workbook = lib.read(new Uint8Array(buffer), { type: 'array', cellDates: true })
            setBook({ lib, workbook })
            setSheetIndex(0)
            setStatus({ kind: 'ready', message: null })
          })
          .catch((error) => {
            if (cancelled) return
            setStatus({ kind: 'error', message: String(error?.message ?? error) })
          })
        return () => { cancelled = true }
      }, [root, path, mtimeMs, attempt])

      const sheets = book === null ? [] : book.workbook.SheetNames
      const activeName = sheets.length === 0 ? '' : sheets[Math.min(sheetIndex, sheets.length - 1)]

      const table = useMemo(() => {
        if (book === null || activeName === '') return null
        const worksheet = book.workbook.Sheets[activeName]
        if (worksheet === undefined || worksheet === null) return null
        try {
          const rows = book.lib.utils.sheet_to_json(worksheet, { header: 1, raw: false, defval: '', blankrows: false })
          return clampTable(rows)
        } catch (error) {
          return null
        }
      }, [book, activeName])

      const toolbar = h(ViewerToolbar, { path, root, mtimeMs },
        h('span', { className: 'dsh-ce-view-meta' }, table === null ? '' : t('view.rows', { rows: table.matrix.length, cols: table.columns })),
        h('label', { className: 'dsh-ce-view-label' },
          h('input', { type: 'checkbox', checked: header, onChange: (event) => setHeader(event.target.checked) }),
          t('view.header'),
        ),
      )

      const body = status.kind !== 'ready' || table === null
        ? h(ViewerState, { status, root, path, mtimeMs, onRetry: () => setAttempt((value) => value + 1) })
        : h(React.Fragment, null,
          h(TableGrid, { matrix: table.matrix, columns: table.columns, header }),
          table.truncated
            ? h('div', { className: 'dsh-ce-view-hint' }, t('view.truncated', { rows: TABLE_ROW_CAP, cols: TABLE_COL_CAP }))
            : null,
        )

      return h('div', { className: 'dsh-ce-view' },
        toolbar,
        sheets.length > 1
          ? h('div', { className: 'dsh-ce-view-tabs' },
            ...sheets.map((name, index) => h('button', {
              key: `sheet:${name}`,
              type: 'button',
              className: 'dsh-ce-view-tab',
              'aria-pressed': index === Math.min(sheetIndex, sheets.length - 1),
              onClick: () => setSheetIndex(index),
            }, name)),
          )
          : null,
        body,
      )
    }

    /** HTML/SVG: an opaque-origin iframe, so workspace markup cannot call the DSH API. */
    function HtmlView({ root, path, mtimeMs }) {
      const [nonce, setNonce] = useState(0)
      const [scripts, setScripts] = useState(true)
      const reload = () => setNonce((value) => value + 1)
      const src = `${pdfRawUrl(root, path, mtimeMs)}${nonce > 0 ? `&r=${nonce}` : ''}`
      return h('div', { className: 'dsh-ce-view' },
        h(ViewerToolbar, { path, root, mtimeMs },
          h('button', { type: 'button', className: 'dsh-ce-btn', onClick: reload }, t('view.reload')),
          h('button', {
            type: 'button',
            className: 'dsh-ce-btn',
            'aria-pressed': scripts,
            title: t('view.scriptsTitle'),
            onClick: () => {
              setScripts((value) => !value)
              setNonce((value) => value + 1)
            },
          }, scripts ? t('view.scriptsOff') : t('view.scriptsOn')),
        ),
        h('iframe', {
          key: `${scripts ? 'js' : 'static'}:${nonce}`,
          className: 'dsh-ce-view-frame',
          src,
          title: path,
          sandbox: scripts ? 'allow-scripts allow-forms allow-popups allow-modals' : '',
          referrerPolicy: 'no-referrer',
        }),
        h('div', { className: 'dsh-ce-view-hint' }, t('view.sandboxNote')),
      )
    }

    /** MP4/WebM/MOV and audio: the browser's own player over the ranged raw route. */
    function MediaView({ root, path, mtimeMs }) {
      const audioOnly = /\.(?:mp3|wav|m4a|ogg|flac)$/i.test(path)
      const [failed, setFailed] = useState(false)
      const src = pdfRawUrl(root, path, mtimeMs)
      return h('div', { className: 'dsh-ce-view' },
        h(ViewerToolbar, { path, root, mtimeMs }),
        h('div', { className: 'dsh-ce-media' },
          failed
            ? h('div', { className: 'dsh-ce-view-state dsh-ce-view-error' }, t('view.mediaError'))
            : audioOnly
              ? h('audio', { className: 'dsh-ce-audio', controls: true, src, onError: () => setFailed(true) })
              : h('video', { className: 'dsh-ce-video', controls: true, src, onError: () => setFailed(true) }),
        ),
      )
    }

    /** PNG/JPEG/GIF/WebP/AVIF/BMP/ICO/SVG as an image, with fit and 1:1 modes. */
    function ImageView({ root, path, mtimeMs }) {
      const [actual, setActual] = useState(false)
      const [failed, setFailed] = useState(false)
      return h('div', { className: 'dsh-ce-view' },
        h(ViewerToolbar, { path, root, mtimeMs },
          h('button', {
            type: 'button',
            className: 'dsh-ce-btn',
            'aria-pressed': actual,
            onClick: () => setActual((value) => !value),
          }, actual ? t('view.fit') : t('view.actual')),
        ),
        h('div', { className: `dsh-ce-image-wrap${actual ? ' dsh-ce-image-actual' : ''}` },
          failed
            ? h('div', { className: 'dsh-ce-view-state dsh-ce-view-error' }, t('view.mediaError'))
            : h('img', {
              className: 'dsh-ce-image',
              src: pdfRawUrl(root, path, mtimeMs),
              alt: path,
              onError: () => setFailed(true),
            }),
        ),
      )
    }

    /** Dispatch one tab's bytes to the viewer its extension asks for. */
    function ViewerPane(props) {
      const kind = viewerKindOf(props.path)
      if (kind === 'sheet') return h(TableView, props)
      if (kind === 'excel') return h(ExcelView, props)
      if (kind === 'html') return h(HtmlView, props)
      if (kind === 'media') return h(MediaView, props)
      if (kind === 'image') return h(ImageView, props)
      return h('div', { className: 'dsh-ce-full' }, t('view.unsupported'))
    }

    function inlineNodes(text, prefix) {
      const pattern = /(`[^`\n]+`)|(\*\*[^*\n]+\*\*)|(\*[^*\n]+\*)|(\[[^\]\n]*\]\([^)\n]*\))/g
      const nodes = []
      let last = 0
      let index = 0
      let match = pattern.exec(text)
      while (match !== null) {
        if (match.index > last) nodes.push(text.slice(last, match.index))
        const token = match[0]
        const key = `${prefix}:${index++}`
        if (token.startsWith('`')) nodes.push(h('code', { key }, token.slice(1, -1)))
        else if (token.startsWith('**')) nodes.push(h('strong', { key }, token.slice(2, -2)))
        else if (token.startsWith('*')) nodes.push(h('em', { key }, token.slice(1, -1)))
        else {
          const link = /^\[([^\]]*)\]\(([^)]*)\)$/.exec(token)
          const label = link !== null && link[1] !== '' ? link[1] : (link?.[2] ?? token)
          const href = link?.[2] ?? ''
          nodes.push(href.startsWith('http://') || href.startsWith('https://')
            ? h('a', { key, href, target: '_blank', rel: 'noreferrer noopener' }, label)
            : h('span', { key, title: href }, label))
        }
        last = match.index + token.length
        match = pattern.exec(text)
      }
      if (last < text.length) nodes.push(text.slice(last))
      return nodes
    }

    const BLOCK_START = /^(?:#{1,6}\s|```|~~~|\s*>|\s*[-*+]\s+|\s*\d+[.)]\s+|\s*\|)/

    function parseMarkdown(source) {
      const lines = source.split('\n')
      const blocks = []
      let index = 0
      let key = 0
      while (index < lines.length) {
        const line = lines[index]
        if (/^\s*$/.test(line)) {
          index += 1
          continue
        }
        const fence = /^\s*(```|~~~)\s*([\w+-]*)\s*$/.exec(line)
        if (fence !== null) {
          const code = []
          index += 1
          while (index < lines.length && !new RegExp(`^\\s*${fence[1]}\\s*$`).test(lines[index])) {
            code.push(lines[index])
            index += 1
          }
          index += 1
          blocks.push(h('pre', { key: key++ }, h('code', { 'data-language': fence[2] || undefined }, code.join('\n'))))
          continue
        }
        const heading = /^(#{1,6})\s+(.*)$/.exec(line)
        if (heading !== null) {
          const level = heading[1].length
          blocks.push(h(`h${level}`, { key: key++ }, ...inlineNodes(heading[2], `h${key}`)))
          index += 1
          continue
        }
        if (/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
          blocks.push(h('hr', { key: key++ }))
          index += 1
          continue
        }
        if (/^\s*>/.test(line)) {
          const quote = []
          while (index < lines.length && /^\s*>/.test(lines[index])) {
            quote.push(lines[index].replace(/^\s*>\s?/, ''))
            index += 1
          }
          blocks.push(h('blockquote', { key: key++ }, h('p', null, ...inlineNodes(quote.join('\n'), `q${key}`))))
          continue
        }
        if (/^\s*[-*+]\s+/.test(line)) {
          const items = []
          while (index < lines.length && /^\s*[-*+]\s+/.test(lines[index])) {
            items.push(lines[index].replace(/^\s*[-*+]\s+/, ''))
            index += 1
          }
          blocks.push(h('ul', { key: key++ }, ...items.map((item, at) => h('li', { key: at }, ...inlineNodes(item, `u${key}:${at}`)))))
          continue
        }
        if (/^\s*\d+[.)]\s+/.test(line)) {
          const items = []
          while (index < lines.length && /^\s*\d+[.)]\s+/.test(lines[index])) {
            items.push(lines[index].replace(/^\s*\d+[.)]\s+/, ''))
            index += 1
          }
          blocks.push(h('ol', { key: key++ }, ...items.map((item, at) => h('li', { key: at }, ...inlineNodes(item, `o${key}:${at}`)))))
          continue
        }
        if (/^\s*\|/.test(line) && index + 1 < lines.length && /^\s*\|?[\s:|-]{3,}\|?\s*$/.test(lines[index + 1])) {
          const cells = (row) => row.replace(/^\s*\|/, '').replace(/\|\s*$/, '').split('|').map((cell) => cell.trim())
          const header = cells(line)
          index += 2
          const rows = []
          while (index < lines.length && /^\s*\|/.test(lines[index])) {
            rows.push(cells(lines[index]))
            index += 1
          }
          blocks.push(h('table', { key: key++ },
            h('thead', null, h('tr', null, ...header.map((cell, at) => h('th', { key: at }, ...inlineNodes(cell, `t${key}:${at}`))))),
            h('tbody', null, ...rows.map((row, rowIndex) => h('tr', { key: rowIndex }, ...row.map((cell, at) => h('td', { key: at }, ...inlineNodes(cell, `td${key}:${rowIndex}:${at}`)))))),
          ))
          continue
        }
        const paragraph = [line]
        index += 1
        while (index < lines.length && !/^\s*$/.test(lines[index]) && !BLOCK_START.test(lines[index])) {
          paragraph.push(lines[index])
          index += 1
        }
        blocks.push(h('p', { key: key++ }, ...inlineNodes(paragraph.join('\n'), `p${key}`)))
      }
      return blocks
    }

    function MarkdownPreview({ text }) {
      const blocks = useMemo(() => parseMarkdown(text), [text])
      if (typeof text !== 'string' || text.trim() === '') {
        return h('div', { className: 'dsh-ce-md' }, h('p', { className: 'dsh-ce-md-empty' }, t('panel.empty')))
      }
      return h('div', { className: 'dsh-ce-md' }, ...blocks)
    }

    /* ------------------------------------------------------------------ */
    /* Line diff (for changes that landed on disk while editing)           */
    /* ------------------------------------------------------------------ */

    function diffLines(before, after, limit = 1200) {
      const left = String(before).split('\n')
      const right = String(after).split('\n')
      if (left.length > limit || right.length > limit) {
        return [
          ...left.map((text, index) => ({ kind: 'del', no: index + 1, text })),
          ...right.map((text, index) => ({ kind: 'add', no: index + 1, text })),
        ]
      }
      const rows = []
      const width = right.length + 1
      const table = new Int32Array((left.length + 1) * width)
      for (let i = left.length - 1; i >= 0; i -= 1) {
        for (let j = right.length - 1; j >= 0; j -= 1) {
          table[i * width + j] = left[i] === right[j]
            ? table[(i + 1) * width + j + 1] + 1
            : Math.max(table[(i + 1) * width + j], table[i * width + j + 1])
        }
      }
      let i = 0
      let j = 0
      while (i < left.length && j < right.length) {
        if (left[i] === right[j]) {
          rows.push({ kind: 'same', no: j + 1, text: left[i] })
          i += 1
          j += 1
        } else if (table[(i + 1) * width + j] >= table[i * width + j + 1]) {
          rows.push({ kind: 'del', no: i + 1, text: left[i] })
          i += 1
        } else {
          rows.push({ kind: 'add', no: j + 1, text: right[j] })
          j += 1
        }
      }
      while (i < left.length) {
        rows.push({ kind: 'del', no: i + 1, text: left[i] })
        i += 1
      }
      while (j < right.length) {
        rows.push({ kind: 'add', no: j + 1, text: right[j] })
        j += 1
      }
      return rows
    }

    function DiffView({ diff, onUseDisk, onKeepMine, onClose }) {
      const rows = useMemo(() => diffLines(diff.before, diff.after), [diff.before, diff.after])
      const changes = rows.filter((row) => row.kind !== 'same').length
      return h('div', { className: 'dsh-ce-diff' },
        h('div', { className: 'dsh-ce-diff-head' },
          h('span', { className: 'dsh-ce-output-title' }, t('diff.title')),
          h('span', null, `${fileName(diff.path)} · +${rows.filter((row) => row.kind === 'add').length} −${rows.filter((row) => row.kind === 'del').length}`),
          changes === 0 ? h('span', null, t('diff.empty')) : null,
          h('span', { className: 'dsh-ce-output-spacer' }),
          h('button', { type: 'button', className: 'dsh-ce-btn', onClick: onUseDisk }, t('diff.useDisk')),
          h('button', { type: 'button', className: 'dsh-ce-btn dsh-ce-btn-primary', onClick: onKeepMine }, t('diff.keepMine')),
          h('button', { type: 'button', className: 'dsh-ce-btn', onClick: onClose }, t('diff.close')),
        ),
        h('div', { className: 'dsh-ce-diff-body' },
          ...rows.map((row, index) => h('div', {
            key: index,
            className: 'dsh-ce-diff-row',
            'data-kind': row.kind,
          },
            h('span', { className: 'dsh-ce-diff-no' }, row.no),
            h('span', { className: 'dsh-ce-diff-sign' }, row.kind === 'add' ? '+' : row.kind === 'del' ? '−' : ' '),
            h('span', { className: 'dsh-ce-diff-text' }, row.text === '' ? ' ' : row.text),
          )),
        ),
      )
    }

    /* ------------------------------------------------------------------ */
    /* Environments and test list                                          */
    /* ------------------------------------------------------------------ */

    function kindLabel(kind) {
      const key = `env.kind.${kind ?? 'global'}`
      const label = t(key)
      return label === key ? t('env.kind.global') : label
    }

    /** The interpreter entry for a path (or the active one), with a readable fallback. */
    function envInfoFor(envs, path, version) {
      const items = envs?.interpreters ?? []
      const explicit = typeof path === 'string' && path !== ''
      const wanted = explicit ? path : envs?.active ?? null
      const found = items.find((item) => item.path === wanted) ?? null
      if (found !== null) return found
      if (!explicit) return items[0] ?? null
      if (typeof wanted !== 'string' || wanted === '') return null
      return {
        path: wanted,
        label: fileName(wanted),
        version: typeof version === 'string' ? version : '',
        kind: 'global',
        detail: wanted,
      }
    }

    /** `🐍 base 3.12.7` — the compact chip shown in the status bar and output header. */
    function envChip(env) {
      if (env === null || env === undefined) return t('env.none')
      const name = typeof env.label === 'string' && env.label !== '' ? env.label : fileName(env.path)
      return env.version === '' ? `🐍 ${name}` : `🐍 ${name} ${env.version}`
    }

    function EnvPicker({ envs, busy, error, onPick, onManual, onCreate, onRefresh, onClose }) {
      const items = envs.interpreters ?? []
      const sections = [
        { id: 'workspace', key: 'env.sectionWorkspace', items: items.filter((item) => item.scope === 'workspace') },
        { id: 'conda', key: 'env.sectionConda', items: items.filter((item) => item.kind === 'conda') },
        { id: 'uv', key: 'env.sectionUv', items: items.filter((item) => item.kind === 'uv') },
        {
          id: 'global',
          key: 'env.sectionGlobal',
          items: items.filter((item) => item.scope !== 'workspace' && item.kind !== 'conda' && item.kind !== 'uv' && item.kind !== 'store'),
        },
        { id: 'store', key: 'env.sectionStore', items: items.filter((item) => item.kind === 'store') },
      ].filter((section) => section.items.length > 0)
      return h('div', { className: 'dsh-ce-envpick', role: 'dialog', 'aria-label': t('env.select') },
        h('div', { className: 'dsh-ce-envpick-head' },
          h('span', { className: 'dsh-ce-envpick-title' }, t('env.select')),
          h('span', { className: 'dsh-ce-env-count' }, t('env.count', { count: items.length })),
          h('span', { className: 'dsh-ce-output-spacer' }),
          h('button', { type: 'button', className: 'dsh-ce-btn', onClick: onRefresh }, t('env.refresh')),
          h('button', { type: 'button', className: 'dsh-ce-btn', onClick: onClose }, t('diff.close')),
        ),
        h('div', { className: 'dsh-ce-env-list' },
          items.length === 0 ? h('div', { className: 'dsh-ce-tree-msg' }, t('env.none')) : null,
          ...sections.flatMap((section) => [
            h('div', { key: `sec:${section.id}`, className: 'dsh-ce-env-section' }, t(section.key)),
            ...section.items.map((item) => h('button', {
              key: item.path,
              type: 'button',
              className: 'dsh-ce-env-row',
              'data-active': item.selected ? 'true' : 'false',
              title: item.path,
              onClick: () => onPick(item.path),
            },
              h('span', { className: 'dsh-ce-env-main' },
                h('span', { className: 'dsh-ce-menu-check' }, item.selected ? '✓' : ''),
                h('span', { className: 'dsh-ce-env-name' }, item.label),
                h('span', { className: 'dsh-ce-env-version' }, `Python ${item.version}`),
                item.recommended === true ? h('span', { className: 'dsh-ce-env-badge' }, t('env.recommended')) : null,
                h('span', { className: 'dsh-ce-env-kind' }, kindLabel(item.kind)),
              ),
              h('span', { className: 'dsh-ce-env-path' }, item.detail || item.path),
            )),
          ]),
        ),
        error !== null && error !== undefined ? h('div', { className: 'dsh-ce-tree-msg dsh-ce-output-bad' }, error) : null,
        busy ? h('div', { className: 'dsh-ce-tree-msg' }, t('env.creating')) : null,
        h('div', { className: 'dsh-ce-envpick-foot' },
          h('button', { type: 'button', className: 'dsh-ce-btn', onClick: onManual }, t('env.manual')),
          h('button', { type: 'button', className: 'dsh-ce-btn', onClick: onCreate, disabled: busy === true }, t('env.create')),
          h('span', { className: 'dsh-ce-output-spacer' }),
          h('span', { className: 'dsh-ce-env-foot-hint' }, t('env.hint')),
        ),
      )
    }

    function TestList({ tests, onRun, onRunAll, running }) {
      const items = tests.items ?? []
      const summary = tests.summary ?? null
      if (tests.loading === true) return h('div', { className: 'dsh-ce-tests' }, h('div', { className: 'dsh-ce-tree-msg' }, t('tests.loading')))
      if (items.length === 0) {
        return h('div', { className: 'dsh-ce-tests' },
          h('div', { className: 'dsh-ce-tests-empty' },
            h('div', { className: 'dsh-ce-tree-msg' }, tests.error ?? t('tests.empty')),
            h('div', { className: 'dsh-ce-tests-hint' }, t('tests.emptyHint')),
            h('div', { className: 'dsh-ce-tests-example-label' }, t('tests.exampleLabel')),
            h('pre', { className: 'dsh-ce-tests-example' }, t('tests.example')),
          ),
        )
      }
      const summaryText = summary === null
        ? ''
        : summary.error === 'pytest-missing'
          ? t('tests.pytestMissing', { python: tests.interpreter ?? 'python' })
          : summary.error === 'no-tests-run' || summary.error === 'discovery-failed'
            ? summary.error === 'discovery-failed'
              ? t('tests.discoveryFailed', { message: summary.message ?? '' })
              : t('tests.noneRan')
            : t('tests.summary', { passed: summary.passed ?? 0, failed: summary.failed ?? 0, total: summary.total ?? items.length })
      return h('div', { className: 'dsh-ce-tests' },
        h('div', { className: 'dsh-ce-tests-head' },
          h('span', null, `${items.length} ${t('tests.tab')}`),
          summaryText === '' ? null : h('span', { className: 'dsh-ce-tests-summary', 'data-error': summary?.error ? 'true' : undefined }, summaryText),
          summary?.runner === 'fallback'
            ? h('span', { className: 'dsh-ce-tests-runner', title: t('tests.fallbackRunner') }, t('tests.fallbackRunner'))
            : null,
          h('span', { className: 'dsh-ce-output-spacer' }),
          h('button', { type: 'button', className: 'dsh-ce-btn', disabled: running === true, onClick: onRunAll }, t('tests.all')),
        ),
        ...items.map((item) => h('div', {
          key: item.id,
          className: 'dsh-ce-test-row',
          title: typeof item.message === 'string' && item.message !== '' ? item.message : item.id,
        },
          h('span', { className: 'dsh-ce-test-state', 'data-state': item.status ?? 'idle' },
            item.status === 'pass' ? '✓' : item.status === 'fail' ? '✗' : item.status === 'error' ? '!' : item.status === 'running' ? '●' : '○'),
          h('span', { className: 'dsh-ce-test-name', title: item.id, onClick: () => onRun(item.id) }, item.name),
          h('span', { className: 'dsh-ce-test-line' }, item.line ? `:${item.line}` : ''),
          item.runner === 'fallback'
            ? h('span', { className: 'dsh-ce-test-runner', title: t('tests.fallbackRunner') }, 'fallback')
            : null,
          item.code !== null && item.code !== undefined
            ? h('span', { className: 'dsh-ce-test-code' }, `exit ${item.code}`)
            : item.error
              ? h('span', { className: 'dsh-ce-test-code', title: item.error }, item.error === 'pytest-missing' ? 'pytest-missing' : t('tests.errorShort'))
              : null,
          h('button', { type: 'button', className: 'dsh-ce-btn', disabled: running === true, onClick: () => onRun(item.id) }, t('tests.run')),
        )),
      )
    }

    /* ------------------------------------------------------------------ */
    /* Run output                                                          */
    /* ------------------------------------------------------------------ */

    function ProblemList({ problems, onJump, onFix }) {
      if (problems.available === false) {
        return h('div', { className: 'dsh-ce-tests' }, h('div', { className: 'dsh-ce-tree-msg' }, t('problems.unavailable')))
      }
      const items = problems.items ?? []
      if (items.length === 0) {
        return h('div', { className: 'dsh-ce-tests' }, h('div', { className: 'dsh-ce-tree-msg' }, problems.error ?? t('problems.empty')))
      }
      const fixable = items.filter((item) => item.fixable === true).length
      return h('div', { className: 'dsh-ce-tests' },
        fixable > 0
          ? h('div', { className: 'dsh-ce-tests-head' },
            h('span', null, `${items.length} ${t('problems.tab')}`),
            h('span', { className: 'dsh-ce-output-spacer' }),
            h('button', { type: 'button', className: 'dsh-ce-btn', onClick: onFix }, `${t('fix.all')} (${fixable})`),
          )
          : null,
        ...items.map((item, index) => h('div', {
          key: `${item.code ?? 'x'}:${index}`,
          className: 'dsh-ce-problem-row',
          title: item.message,
        },
          h('button', {
            type: 'button',
            className: 'dsh-ce-problem-jump',
            onClick: () => onJump(item.line, item.column),
          },
            h('span', { className: 'dsh-ce-problem-line' }, item.line ?? ''),
            h('span', { className: 'dsh-ce-problem-code' }, item.code ?? ''),
            h('span', { className: 'dsh-ce-problem-msg' }, item.message),
          ),
          item.fixable === true
            ? h('button', { type: 'button', className: 'dsh-ce-btn dsh-ce-problem-fixbutton', onClick: onFix }, t('fix.label'))
            : null,
        )),
      )
    }

    function TerminalView({ root, terminal, inputRef, outputRef, onInput, onKeyDown, onStop }) {
      const stickToBottom = useRef(true)
      const text = normalizeTerminalText(terminal.text)
      useEffect(() => {
        const node = outputRef.current
        if (stickToBottom.current && node !== null && typeof node.scrollHeight === 'number') {
          node.scrollTop = node.scrollHeight
        }
      }, [terminal.text, outputRef])
      const onScroll = () => {
        const node = outputRef.current
        if (node === null || typeof node.scrollHeight !== 'number') return
        const clientHeight = Number(node.clientHeight) || 0
        stickToBottom.current = node.scrollHeight - node.scrollTop - clientHeight <= 24
      }
      return h('div', { className: 'dsh-ce-terminal' },
        h('div', {
          className: 'dsh-ce-terminal-out',
          ref: outputRef,
          role: 'log',
          'aria-live': 'polite',
          'aria-label': t('terminal.tab'),
          onScroll,
        },
          text === ''
            ? h('div', { className: 'dsh-ce-tree-msg' }, t('terminal.empty'))
            : h('pre', { className: 'dsh-ce-terminal-pre' }, text)),
        h('div', { className: 'dsh-ce-terminal-inputline' },
          h('span', { className: 'dsh-ce-terminal-prompt' }, `${terminalPrompt(terminal.cwd)}>`),
          h('input', {
            ref: inputRef,
            className: 'dsh-ce-terminal-input',
            value: terminal.input,
            spellCheck: false,
            autoCapitalize: 'off',
            autoCorrect: 'off',
            'aria-label': t('terminal.label'),
            placeholder: t('terminal.placeholder'),
            onChange: (event) => onInput(event.target.value),
            onKeyDown,
          }),
          terminal.running
            ? h('button', { type: 'button', className: 'dsh-ce-btn dsh-ce-terminal-stop', onClick: onStop }, t('terminal.stop'))
            : null,
        ),
        h('div', { className: 'dsh-ce-terminal-hint' }, t('terminal.hint')),
      )
    }

    function OutputPanel({ root, output, tests, problems, runtime, activeTab, onTab, onRunTest, onRunAll, onCancel, onJump, onFix, onClose, onRunAgain, height, maxHeight, resizing, onGripMouseDown, onGripDoubleClick, onGripKeyDown, terminal, onTerminalInput, onTerminalKeyDown, onTerminalStop, terminalInputRef, terminalOutRef }) {
      const { result, error, running, mode, path, live } = output
      const problemCount = (problems?.items ?? []).length
      const body = running
        ? (typeof live === 'string' && live !== '' ? live : t('run.running'))
        : error !== null && error !== undefined
          ? error
          : result === null
            ? t('run.empty')
            : [
              result?.commandLine ? `$ ${result.commandLine}` : '',
              result?.note ? `# ${result.note}` : '',
              result?.error ? (result.message ?? '') : '',
              result?.stdout ?? '',
              result?.stderr ?? '',
              result !== null && result !== undefined && result.stdout === undefined && result.stderr === undefined && !result?.error ? (live ?? '') : '',
            ].filter((part) => typeof part === 'string' && part !== '').join('\n') || t('run.empty')
      const failed = result !== null && result !== undefined && result.error !== 'pytest-missing' && (result.passed === false || (result.code !== 0 && result.code !== null))
      const valueMax = Number.isFinite(Number(maxHeight)) ? Number(maxHeight) : clampOutputHeight(Number.MAX_SAFE_INTEGER)
      return h('div', {
        className: resizing === true ? 'dsh-ce-output dsh-ce-output-resizing' : 'dsh-ce-output',
        style: { height: `${Number.isFinite(Number(height)) ? Number(height) : OUTPUT_HEIGHT_DEFAULT}px` },
      },
        h('div', {
          className: 'dsh-ce-output-grip',
          role: 'separator',
          'aria-orientation': 'horizontal',
          'aria-label': t('terminal.resize'),
          'aria-valuemin': OUTPUT_HEIGHT_MIN,
          'aria-valuemax': valueMax,
          'aria-valuenow': Number.isFinite(Number(height)) ? Number(height) : OUTPUT_HEIGHT_DEFAULT,
          tabIndex: 0,
          onMouseDown: onGripMouseDown,
          onDoubleClick: onGripDoubleClick,
          onKeyDown: onGripKeyDown,
        }, h('span', { className: 'dsh-ce-output-grip-line' })),
        h('div', { className: 'dsh-ce-output-head' },
          h('span', { className: 'dsh-ce-output-tabs' },
            h('button', { type: 'button', className: 'dsh-ce-output-tab', 'data-active': activeTab === 'output' ? 'true' : undefined, onClick: () => onTab('output') }, t('run.output')),
            h('button', { type: 'button', className: 'dsh-ce-output-tab', 'data-active': activeTab === 'tests' ? 'true' : undefined, onClick: () => onTab('tests') }, `${t('tests.tab')}${(tests?.items ?? []).length > 0 ? ` ${tests.items.length}` : ''}`),
            h('button', { type: 'button', className: 'dsh-ce-output-tab', 'data-active': activeTab === 'problems' ? 'true' : undefined, onClick: () => onTab('problems') }, `${t('problems.tab')}${problemCount > 0 ? ` ${problemCount}` : ''}`),
            h('button', { type: 'button', className: 'dsh-ce-output-tab dsh-ce-output-tab-terminal', 'data-active': activeTab === 'terminal' ? 'true' : undefined, onClick: () => onTab('terminal') }, t('terminal.tab')),
          ),
          h('span', null, fileName(path)),
          runtime === null || runtime === undefined
            ? null
            : h('span', { className: 'dsh-ce-runtime', title: `${runtime.path}${runtime.version === '' ? '' : `\nPython ${runtime.version}`}` }, envChip(runtime)),
          running ? h('span', null, t('run.running')) : null,
          result?.runner === 'fallback'
            ? h('span', { className: 'dsh-ce-output-runner', title: t('tests.fallbackRunner') }, 'fallback')
            : null,
          result === null || result === undefined || running
            ? null
            : h('span', { className: failed ? 'dsh-ce-output-bad' : 'dsh-ce-output-ok' },
              result.error === 'pytest-missing'
                ? 'pytest'
                : result.error === 'no-tests-run'
                  ? t('tests.noneRan')
                  : result.cancelled === true
                    ? t('run.cancelled')
                    : result.code === null || result.timedOut === true
                      ? t('run.timeout')
                      : t('run.exit', { code: result.code })),
          result === null || result === undefined || running ? null : h('span', null, t('run.duration', { ms: result.durationMs })),
          h('span', { className: 'dsh-ce-output-spacer' }),
          running
            ? h('button', { type: 'button', className: 'dsh-ce-btn', onClick: onCancel }, t('run.cancel'))
            : null,
          activeTab === 'terminal'
            ? null
            : mode === 'test' || activeTab === 'tests'
              ? h('button', { type: 'button', className: 'dsh-ce-btn', onClick: onRunAll, disabled: running === true }, t('tests.all'))
              : h('button', { type: 'button', className: 'dsh-ce-btn', onClick: onRunAgain }, t('run.label')),
          h('button', { type: 'button', className: 'dsh-ce-btn', onClick: onClose }, t('run.close')),
        ),
        activeTab === 'terminal'
          ? h(TerminalView, {
            root,
            terminal: terminal ?? { text: '', cwd: '', input: '', running: false },
            inputRef: terminalInputRef,
            outputRef: terminalOutRef,
            onInput: onTerminalInput,
            onKeyDown: onTerminalKeyDown,
            onStop: onTerminalStop,
          })
          : activeTab === 'tests'
            ? h(TestList, { tests: tests ?? { items: [] }, onRun: onRunTest, onRunAll, running })
            : activeTab === 'problems'
              ? h(ProblemList, { problems: problems ?? { items: [] }, onJump, onFix })
              : h('pre', { className: 'dsh-ce-output-pre', 'data-kind': failed || (error !== null && error !== undefined) ? 'stderr' : 'stdout' }, body),
      )
    }

    /* ------------------------------------------------------------------ */
    /* Styles                                                              */
    /* ------------------------------------------------------------------ */

    const CSS = `
.dsh-ce-root{display:flex;flex-direction:column;height:100%;min-height:0;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font-size:12.5px}
.dsh-ce-head{display:flex;align-items:center;gap:6px;padding:6px 10px;border-bottom:1px solid var(--dsw-alias-border-l1);flex:none;flex-wrap:wrap}
.dsh-ce-head-label{font-size:11px;color:var(--dsw-alias-label-secondary);flex:none}
.dsh-ce-root-input{flex:1 1 140px;min-width:80px;font:inherit;font-size:12px;color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l2);border-radius:6px;padding:4px 7px}
.dsh-ce-root-input:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}
.dsh-ce-btn{font:inherit;font-size:11.5px;display:inline-flex;align-items:center;gap:4px;border-radius:6px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);padding:3px 9px;cursor:pointer;white-space:nowrap}
.dsh-ce-btn:hover:not(:disabled){background:var(--dsw-alias-bg-layer-2)}
.dsh-ce-btn:disabled{opacity:.5;cursor:default}
.dsh-ce-btn-primary{border-color:var(--dsw-alias-brand-primary);color:var(--dsw-alias-brand-primary)}
.dsh-ce-body{display:flex;flex:1;min-height:0}
.dsh-ce-side{width:216px;flex:none;display:flex;flex-direction:column;min-height:0}
.dsh-ce-tree-scroll{flex:1;min-height:0;overflow:auto;padding:4px 0}
.dsh-ce-node{display:flex;align-items:center;gap:4px;padding:2px 6px;cursor:pointer;border-radius:4px;user-select:none;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dsh-ce-node:hover{background:var(--dsw-alias-bg-layer-2)}
.dsh-ce-node[data-active='true']{background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-brand-primary)}
.dsh-ce-node.is-active{background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-brand-primary)}
.dsh-ce-node[data-kind='dir']{color:var(--dsw-alias-label-primary)}
.dsh-ce-twisty{width:12px;flex:none;display:inline-flex;justify-content:center;color:var(--dsw-alias-label-secondary);font-size:9px;line-height:1}
.dsh-ce-node-name{overflow:hidden;text-overflow:ellipsis}
.dsh-ce-tree-msg{padding:4px 12px;font-size:11px;color:var(--dsw-alias-label-secondary)}
.dsh-ce-main{flex:1;display:flex;flex-direction:column;min-width:0;min-height:0}
.dsh-ce-tabs{display:flex;align-items:stretch;gap:1px;overflow-x:auto;flex:none;border-bottom:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1)}
.dsh-ce-tab{display:flex;align-items:center;gap:5px;padding:5px 6px 5px 9px;font-size:11.5px;color:var(--dsw-alias-label-secondary);cursor:pointer;border-right:1px solid var(--dsw-alias-border-l1);max-width:190px;flex:none;white-space:nowrap}
.dsh-ce-tab[data-active='true']{background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);box-shadow:inset 0 -1px 0 var(--dsw-alias-brand-primary)}
.dsh-ce-tab-name{overflow:hidden;text-overflow:ellipsis}
.dsh-ce-dot{width:6px;height:6px;border-radius:50%;background:var(--dsw-alias-brand-primary);flex:none}
.dsh-ce-tab-close{border:none;background:transparent;color:inherit;cursor:pointer;font-size:12px;line-height:1;padding:0 2px;border-radius:3px;opacity:.6}
.dsh-ce-tab-close:hover{opacity:1;background:var(--dsw-alias-bg-layer-2)}
.dsh-ce-editor{flex:1;min-height:0;display:flex;flex-direction:column;position:relative}
.dsh-ce-banner{display:flex;align-items:center;gap:8px;padding:5px 10px;font-size:11.5px;color:var(--dsw-alias-state-error-primary);border-bottom:1px solid var(--dsw-alias-border-l1);flex:none;flex-wrap:wrap}
.dsh-ce-code{flex:1;min-height:0;display:flex;position:relative;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,"Liberation Mono",monospace;font-size:12.5px;line-height:20px;tab-size:2}
.dsh-ce-gutter{flex:none;width:auto;min-width:38px;padding:10px 8px 10px 6px;text-align:right;color:var(--dsw-alias-label-secondary);opacity:.75;user-select:none;overflow:hidden;border-right:1px solid var(--dsw-alias-border-l1);white-space:pre}
.dsh-ce-gutter-inner{will-change:transform}
.dsh-ce-scroll{position:relative;flex:1;min-width:0;min-height:0}
.dsh-ce-hl{position:absolute;inset:0;margin:0;padding:10px 14px;overflow:hidden;white-space:pre;pointer-events:none;color:var(--dsw-alias-label-primary);font:inherit;line-height:inherit;tab-size:inherit;font-variant-ligatures:none;letter-spacing:0;word-spacing:0;text-align:left;text-rendering:optimizeSpeed;overflow-anchor:none}
/* The highlight layer must inherit the exact same metrics as the textarea: the UA
   code{font-family:monospace} rule used to override the editor font and shift glyphs. */
.dsh-ce-hl code{font:inherit;font-size:inherit;line-height:inherit;letter-spacing:inherit;word-spacing:inherit;white-space:pre;tab-size:inherit;text-align:left}
.dsh-ce-input{position:absolute;inset:0;margin:0;padding:10px 14px;border:0;outline:none;resize:none;background:transparent;color:transparent;caret-color:var(--dsw-alias-label-primary);font:inherit;line-height:inherit;tab-size:inherit;white-space:pre;overflow:auto;box-sizing:border-box;font-variant-ligatures:none;letter-spacing:0;word-spacing:0;text-align:left;text-rendering:optimizeSpeed;overflow-anchor:none;scrollbar-width:none}
/* A classic Windows scrollbar reserves layout width and makes the viewports differ;
   the textarea still scrolls by wheel/trackpad, it just draws no bar of its own. */
.dsh-ce-input::-webkit-scrollbar{width:0;height:0}
.dsh-ce-hl,.dsh-ce-input{box-sizing:border-box}
.dsh-ce-input::selection{background:rgba(64,120,255,.28);color:transparent}
.dsh-ce-full{flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;color:var(--dsw-alias-label-secondary);font-size:12.5px;padding:24px;text-align:center}
.dsh-ce-status{display:flex;align-items:center;gap:12px;padding:3px 10px;flex:none;border-top:1px solid var(--dsw-alias-border-l1);font-size:11px;color:var(--dsw-alias-label-secondary);overflow:hidden;white-space:nowrap}
.dsh-ce-status-spacer{flex:1}
.dsh-ce-toast{position:absolute;right:10px;bottom:26px;background:var(--dsw-alias-bg-overlay);border:1px solid var(--dsw-alias-border-l2);border-radius:8px;padding:6px 10px;font-size:11.5px;box-shadow:0 4px 14px rgba(0,0,0,.18);max-width:280px;display:flex;align-items:center;gap:8px}
.dsh-ce-toast-text{min-width:0;white-space:normal;overflow-wrap:anywhere;word-break:break-word;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.dsh-ce-toast-action{flex:none;border:none;background:transparent;color:var(--dsw-alias-brand-primary);font:inherit;font-size:11.5px;font-weight:600;padding:0 2px;cursor:pointer;text-decoration:underline}
.dsh-ce-toast-action:hover{color:var(--dsw-alias-label-primary)}
.dsh-ce-trash-mode{display:flex;align-items:center;gap:2px;flex:none}
.dsh-ce-trash-mode .dsh-ce-btn{font-size:10.5px;height:20px;padding:0 6px;border:1px solid transparent;border-radius:3px;color:var(--dsw-alias-label-secondary)}
.dsh-ce-trash-mode .dsh-ce-btn[aria-pressed='true']{color:var(--dsw-alias-label-primary);border-color:var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1)}
.dsh-ce-trash-system-empty{line-height:1.5;max-width:340px;margin:0 auto}
.dsh-ce-quick{position:absolute;left:12px;right:12px;top:8px;z-index:5;background:var(--dsw-alias-bg-overlay);border:1px solid var(--dsw-alias-border-l2);border-radius:8px;box-shadow:0 8px 24px rgba(0,0,0,.22);overflow:hidden}
.dsh-ce-quick-input{width:100%;box-sizing:border-box;border:0;border-bottom:1px solid var(--dsw-alias-border-l1);background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;padding:7px 10px;outline:none}
.dsh-ce-quick-list{max-height:230px;overflow:auto;margin:0;padding:2px 0;list-style:none}
.dsh-ce-quick-row{display:flex;gap:6px;align-items:baseline;padding:3px 10px;cursor:pointer;font-size:11.5px}
.dsh-ce-quick-row[data-active='true']{background:var(--dsw-alias-bg-layer-2)}
.dsh-ce-quick-dir{color:var(--dsw-alias-label-secondary);font-size:10.5px;overflow:hidden;text-overflow:ellipsis}
.dsh-ce-quick-hint{border-top:1px solid var(--dsw-alias-border-l1);padding:4px 10px;font-size:10.5px;color:var(--dsw-alias-label-secondary)}
.dsh-ce-sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
.dsh-ce-kw{color:var(--dsw-alias-brand-primary)}
.dsh-ce-str{color:var(--dsw-alias-state-success-primary)}
.dsh-ce-num{color:var(--dsw-alias-state-warn-primary)}
.dsh-ce-cmt{color:var(--dsw-alias-label-secondary);font-style:italic}
.dsh-ce-fn{color:var(--dsw-alias-label-primary);font-weight:600}
.dsh-ce-punct{color:var(--dsw-alias-label-secondary)}
.dsh-ce-add{color:var(--dsw-alias-state-success-primary)}
.dsh-ce-del{color:var(--dsw-alias-state-error-primary)}
.dsh-ce-tab-mode{border:none;background:transparent;color:inherit;cursor:pointer;font-size:10px;line-height:1;padding:2px 4px;border-radius:3px;opacity:.7}
.dsh-ce-tab-mode:hover{opacity:1;background:var(--dsw-alias-bg-layer-2)}
.dsh-ce-tab-mode[aria-expanded='true']{opacity:1;background:var(--dsw-alias-bg-layer-2)}
.dsh-ce-menu{position:fixed;z-index:40;min-width:168px;background:var(--dsw-alias-bg-overlay);border:1px solid var(--dsw-alias-border-l2);border-radius:8px;box-shadow:0 8px 24px rgba(0,0,0,.22);padding:4px;margin:0;list-style:none}
.dsh-ce-menu-row{display:flex;align-items:center;gap:6px;width:100%;border:none;background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;text-align:left;padding:5px 8px;border-radius:5px;cursor:pointer}
.dsh-ce-menu-row:hover{background:var(--dsw-alias-bg-layer-2)}
.dsh-ce-menu-check{width:12px;flex:none;color:var(--dsw-alias-brand-primary);font-size:11px}
.dsh-ce-md{flex:1;min-height:0;overflow:auto;padding:14px 18px;font-size:13px;line-height:1.65;color:var(--dsw-alias-label-primary)}
.dsh-ce-md h1,.dsh-ce-md h2,.dsh-ce-md h3,.dsh-ce-md h4,.dsh-ce-md h5,.dsh-ce-md h6{margin:16px 0 8px;line-height:1.3;font-weight:600}
.dsh-ce-md h1{font-size:20px}
.dsh-ce-md h2{font-size:17px}
.dsh-ce-md h3{font-size:15px}
.dsh-ce-md h4,.dsh-ce-md h5,.dsh-ce-md h6{font-size:13.5px}
.dsh-ce-md p{margin:8px 0}
.dsh-ce-md ul,.dsh-ce-md ol{margin:8px 0;padding-left:22px}
.dsh-ce-md li{margin:3px 0}
.dsh-ce-md blockquote{margin:8px 0;padding:2px 12px;border-left:3px solid var(--dsw-alias-border-l2);color:var(--dsw-alias-label-secondary)}
.dsh-ce-md pre{margin:10px 0;padding:10px 12px;background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l1);border-radius:8px;overflow:auto;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12px;line-height:1.55}
.dsh-ce-md code{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12px;background:var(--dsw-alias-bg-layer-1);border-radius:4px;padding:1px 4px}
.dsh-ce-md pre code{background:transparent;padding:0}
.dsh-ce-md a{color:var(--dsw-alias-brand-primary);text-decoration:none}
.dsh-ce-md a:hover{text-decoration:underline}
.dsh-ce-md hr{border:none;border-top:1px solid var(--dsw-alias-border-l1);margin:14px 0}
.dsh-ce-md table{border-collapse:collapse;margin:10px 0;font-size:12.5px}
.dsh-ce-md th,.dsh-ce-md td{border:1px solid var(--dsw-alias-border-l2);padding:4px 9px;text-align:left}
.dsh-ce-md th{background:var(--dsw-alias-bg-layer-1);font-weight:600}
.dsh-ce-md-empty{color:var(--dsw-alias-label-secondary);font-size:12px}
.dsh-ce-runbar{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.dsh-ce-run-on{color:var(--dsw-alias-state-success-primary)}
.dsh-ce-output{flex:none;display:flex;flex-direction:column;border-top:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);min-height:90px;overflow:hidden}
.dsh-ce-output-resizing{user-select:none}
.dsh-ce-output-grip{height:4px;flex:none;display:flex;align-items:center;justify-content:center;cursor:ns-resize;background:transparent;touch-action:none}
.dsh-ce-output-grip:hover{background:var(--dsw-alias-border-l2)}
.dsh-ce-output-grip:focus-visible{outline:none;background:var(--dsw-alias-brand-primary)}
.dsh-ce-output-grip-line{height:1px;width:28px;background:var(--dsw-alias-border-l2)}
.dsh-ce-terminal{flex:1;min-height:0;display:flex;flex-direction:column}
.dsh-ce-terminal-out{flex:1;min-height:0;overflow:auto;padding:6px 10px;font-family:var(--ce-mono);font-size:12px;line-height:1.5}
.dsh-ce-terminal-pre{margin:0;white-space:pre-wrap;word-break:break-word;color:var(--dsw-alias-label-primary)}
.dsh-ce-terminal-inputline{display:flex;align-items:center;gap:6px;border-top:1px solid var(--dsw-alias-border-l1);padding:3px 10px;flex:none}
.dsh-ce-terminal-prompt{font-family:var(--ce-mono);font-size:12px;color:var(--dsw-alias-brand-primary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:45%}
.dsh-ce-terminal-input{flex:1;min-width:0;border:0;outline:none;background:transparent;color:var(--dsw-alias-label-primary);font-family:var(--ce-mono);font-size:12px;padding:2px 0}
.dsh-ce-terminal-stop{flex:none}
.dsh-ce-terminal-hint{flex:none;padding:1px 10px 4px;font-size:10.5px;color:var(--dsw-alias-label-secondary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dsh-ce-output-head{display:flex;align-items:center;gap:8px;padding:4px 10px;font-size:11px;color:var(--dsw-alias-label-secondary);border-bottom:1px solid var(--dsw-alias-border-l1);white-space:nowrap;overflow:hidden}
.dsh-ce-output-title{color:var(--dsw-alias-label-primary);font-weight:600}
.dsh-ce-output-ok{color:var(--dsw-alias-state-success-primary)}
.dsh-ce-output-bad{color:var(--dsw-alias-state-error-primary)}
.dsh-ce-output-spacer{flex:1}
.dsh-ce-output-pre{flex:1;min-height:0;overflow:auto;margin:0;padding:8px 10px;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11.5px;line-height:1.55;white-space:pre-wrap;word-break:break-word;color:var(--dsw-alias-label-primary)}
.dsh-ce-output-pre[data-kind='stderr']{color:var(--dsw-alias-state-error-primary)}
.dsh-ce-diff{flex:1;min-height:0;display:flex;flex-direction:column}
.dsh-ce-diff-head{display:flex;align-items:center;gap:8px;padding:5px 10px;border-bottom:1px solid var(--dsw-alias-border-l1);font-size:11.5px;color:var(--dsw-alias-label-secondary);flex-wrap:wrap}
.dsh-ce-diff-body{flex:1;min-height:0;overflow:auto;padding:6px 0;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12px;line-height:20px}
.dsh-ce-diff-row{display:flex;gap:8px;padding:0 10px;white-space:pre}
.dsh-ce-diff-row[data-kind='add']{background:rgba(46,160,67,.16)}
.dsh-ce-diff-row[data-kind='del']{background:rgba(248,81,73,.16)}
.dsh-ce-diff-no{width:34px;flex:none;text-align:right;color:var(--dsw-alias-label-secondary);opacity:.7;user-select:none}
.dsh-ce-diff-sign{width:10px;flex:none;color:var(--dsw-alias-label-secondary)}
.dsh-ce-diff-text{white-space:pre-wrap;word-break:break-word}
.dsh-ce-diff-row[data-kind='add'] .dsh-ce-diff-sign{color:var(--dsw-alias-state-success-primary)}
.dsh-ce-diff-row[data-kind='del'] .dsh-ce-diff-sign{color:var(--dsw-alias-state-error-primary)}
.dsh-ce-status-env{border:none;background:transparent;color:inherit;font:inherit;font-size:11px;cursor:pointer;padding:0 4px;border-radius:4px;white-space:nowrap}
.dsh-ce-status-env:hover{background:var(--dsw-alias-bg-layer-2)}
.dsh-ce-envpick{position:absolute;left:10px;right:10px;top:8px;z-index:24;display:flex;flex-direction:column;max-height:72%;background:var(--dsw-alias-bg-overlay);border:1px solid var(--dsw-alias-border-l2);border-radius:8px;box-shadow:0 10px 28px rgba(0,0,0,.26);overflow:hidden}
.dsh-ce-envpick-head{display:flex;align-items:center;gap:8px;padding:6px 10px;border-bottom:1px solid var(--dsw-alias-border-l1);font-size:11.5px}
.dsh-ce-env-list{overflow:auto;min-height:0;padding:2px 0}
.dsh-ce-env-row{display:flex;flex-direction:column;gap:1px;width:100%;border:none;background:transparent;color:var(--dsw-alias-label-primary);font:inherit;text-align:left;padding:5px 10px;cursor:pointer}
.dsh-ce-env-row:hover{background:var(--dsw-alias-bg-layer-2)}
.dsh-ce-env-row[data-active='true']{background:var(--dsw-alias-bg-layer-1)}
.dsh-ce-env-main{display:flex;align-items:center;gap:6px;font-size:12px}
.dsh-ce-env-version{margin-left:auto;font-size:10.5px;color:var(--dsw-alias-label-secondary)}
.dsh-ce-env-path{font-size:10.5px;color:var(--dsw-alias-label-secondary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsh-ce-envpick-title{font-size:13px;font-weight:600}
.dsh-ce-env-count{font-size:11px;color:var(--dsw-alias-label-secondary)}
.dsh-ce-env-section{padding:6px 10px 2px;font-size:11px;color:var(--dsw-alias-label-secondary);letter-spacing:.02em}
.dsh-ce-env-row{padding:4px 10px 6px;gap:2px}
.dsh-ce-env-name{font-size:12.5px;max-width:45%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsh-ce-env-version{font-size:11px;color:var(--dsw-alias-label-secondary);margin-left:0}
.dsh-ce-env-kind{font-size:10.5px;color:var(--dsw-alias-label-secondary);border:1px solid var(--dsw-alias-border-l1);border-radius:2px;padding:0 4px;margin-left:auto}
.dsh-ce-env-badge{font-size:10px;color:var(--dsw-alias-brand-primary);border:1px solid var(--dsw-alias-brand-primary);border-radius:2px;padding:0 4px}
.dsh-ce-env-foot-hint{font-size:11px;color:var(--dsw-alias-label-secondary);align-self:center}
.dsh-ce-menu-grow{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsh-ce-interp-right{display:flex;align-items:center;gap:4px;font-size:11.5px;color:var(--dsw-alias-label-secondary);max-width:56%;overflow:hidden;white-space:nowrap}
.dsh-ce-interp-name{color:var(--dsw-alias-label-primary);font-weight:600;overflow:hidden;text-overflow:ellipsis}
.dsh-ce-interp-version{color:var(--dsw-alias-label-secondary)}
.dsh-ce-interp-caret{opacity:.7}
.dsh-ce-menu-hint{font-size:11px;color:var(--dsw-alias-label-secondary)}
.dsh-ce-envpick-foot{display:flex;gap:6px;padding:6px 8px;border-top:1px solid var(--dsw-alias-border-l1);flex-wrap:wrap}
.dsh-ce-output-tabs{display:flex;gap:2px;align-items:center}
.dsh-ce-output-tab{border:none;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:11px;padding:2px 8px;border-radius:5px;cursor:pointer}
.dsh-ce-output-tab[data-active='true']{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary)}
.dsh-ce-tests{flex:1;min-height:0;overflow:auto;padding:2px 0}
.dsh-ce-tests-head{display:flex;align-items:center;gap:8px;padding:3px 10px;font-size:11px;color:var(--dsw-alias-label-secondary)}
.dsh-ce-test-row{display:flex;align-items:center;gap:8px;padding:3px 10px;font-size:11.5px}
.dsh-ce-test-row:hover{background:var(--dsw-alias-bg-layer-2)}
.dsh-ce-test-state{width:12px;flex:none;color:var(--dsw-alias-label-secondary)}
.dsh-ce-test-state[data-state='pass']{color:var(--dsw-alias-state-success-primary)}
.dsh-ce-test-state[data-state='fail']{color:var(--dsw-alias-state-error-primary)}
.dsh-ce-test-state[data-state='error']{color:var(--dsw-alias-state-warn-primary)}
.dsh-ce-tests-summary{font-size:10.5px;color:var(--dsw-alias-label-secondary)}
.dsh-ce-tests-summary[data-error='true']{color:var(--dsw-alias-state-error-primary)}
.dsh-ce-tests-runner{font-size:10px;color:var(--dsw-alias-state-warn-primary);border:1px solid var(--dsw-alias-state-warn-primary);border-radius:3px;padding:0 3px;flex:none}
.dsh-ce-output-runner{font-size:10.5px;color:var(--dsw-alias-state-warn-primary);border:1px solid var(--dsw-alias-state-warn-primary);border-radius:3px;padding:0 4px;flex:none}
.dsh-ce-test-code{font-size:10px;font-family:var(--ce-mono);color:var(--dsw-alias-state-error-primary);flex:none}
.dsh-ce-test-name{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;cursor:pointer;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11px}
.dsh-ce-test-line{color:var(--dsw-alias-label-secondary);font-size:10.5px}
.dsh-ce-syntax{display:flex;align-items:center;gap:8px;padding:4px 10px;font-size:11.5px;color:var(--dsw-alias-state-error-primary);background:rgba(248,81,73,.12);border-bottom:1px solid var(--dsw-alias-border-l1);flex-wrap:wrap}
.dsh-ce-problem-row{display:flex;align-items:center;gap:6px;width:100%;padding:1px 6px 1px 0}
.dsh-ce-problem-row:hover{background:var(--dsw-alias-bg-layer-2)}
.dsh-ce-problem-jump{display:flex;align-items:baseline;gap:8px;flex:1;min-width:0;border:none;background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:11.5px;text-align:left;padding:2px 4px 2px 10px;cursor:pointer}
.dsh-ce-problem-fixbutton{flex:none;font-size:10.5px;padding:1px 6px}
.dsh-ce-problem-line{width:32px;flex:none;text-align:right;color:var(--dsw-alias-label-secondary);font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:10.5px}
.dsh-ce-problem-code{flex:none;min-width:44px;color:var(--dsw-alias-state-warn-primary);font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:10.5px}
.dsh-ce-problem-msg{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsh-ce-problem-fix{flex:none;color:var(--dsw-alias-brand-primary);font-size:10px;border:1px solid var(--dsw-alias-border-l2);border-radius:4px;padding:0 4px}

/* --- VS Code-like typography and chrome --------------------------------- */
.dsh-ce-root{
  --ce-ui:"Segoe UI","Segoe UI Variable Text",-apple-system,BlinkMacSystemFont,"Helvetica Neue",Arial,sans-serif;
  --ce-mono:Consolas,"Cascadia Code","Cascadia Mono","Fira Code",ui-monospace,SFMono-Regular,Menlo,monospace;
  font-family:var(--ce-ui);
  font-size:13px;
}
.dsh-ce-head{padding:4px 8px;gap:4px}
.dsh-ce-head-label{font-size:12px}
.dsh-ce-root-input{height:26px;padding:0 8px;border-radius:2px;font-size:13px;font-family:var(--ce-ui);background:var(--dsw-alias-bg-base)}
.dsh-ce-root-input:focus-visible{outline:none;border-color:var(--dsw-alias-brand-primary);box-shadow:0 0 0 1px var(--dsw-alias-brand-primary)}
.dsh-ce-btn{height:24px;padding:0 8px;border-radius:2px;font-size:12px;font-family:var(--ce-ui);border-color:transparent;background:transparent}
.dsh-ce-btn:not(:disabled){border-color:var(--dsw-alias-border-l1)}
.dsh-ce-btn:hover:not(:disabled){background:var(--dsw-alias-bg-layer-2)}
.dsh-ce-btn-primary{border-color:var(--dsw-alias-brand-primary);color:var(--dsw-alias-brand-primary)}
.dsh-ce-side{width:240px}
.dsh-ce-tree-scroll{padding:2px 0 6px}
.dsh-ce-node{height:22px;padding:0 8px;border-radius:0;font-size:13px;gap:6px}
.dsh-ce-node[data-active='true']{background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);box-shadow:inset 2px 0 0 var(--dsw-alias-brand-primary)}
.dsh-ce-twisty{width:16px;font-size:12px}
.dsh-ce-tabs{background:var(--dsw-alias-bg-layer-1);border-bottom:1px solid var(--dsw-alias-border-l1)}
.dsh-ce-tab{height:35px;padding:0 10px;gap:6px;font-size:13px;border-right:1px solid var(--dsw-alias-border-l1);border-radius:0;max-width:240px}
.dsh-ce-tab[data-active='true']{background:var(--dsw-alias-bg-base);box-shadow:inset 0 1px 0 var(--dsw-alias-brand-primary);color:var(--dsw-alias-label-primary)}
.dsh-ce-tab:not([data-active='true']){color:var(--dsw-alias-label-secondary)}
.dsh-ce-tab-mode{font-size:12px;padding:2px 3px}
.dsh-ce-tab-close{width:16px;height:16px;font-size:12px;border-radius:2px;opacity:.55}
.dsh-ce-tab:hover .dsh-ce-tab-close{opacity:1}
.dsh-ce-code{font-family:var(--ce-mono);font-size:14px;line-height:21px}
.dsh-ce-gutter{font-family:var(--ce-mono);font-size:13px;padding:10px 12px 10px 8px;min-width:48px;border-right:1px solid var(--dsw-alias-border-l1)}
.dsh-ce-hl,.dsh-ce-input{padding:10px 16px}
.dsh-ce-status{height:22px;padding:0 8px;gap:12px;font-size:12px;font-family:var(--ce-ui);background:var(--dsw-alias-bg-layer-1);border-top:1px solid var(--dsw-alias-border-l1)}
.dsh-ce-status-env{height:22px;padding:0 4px;border-radius:2px;font-size:12px}
.dsh-ce-status-env{display:flex;align-items:center;gap:4px;border:1px solid transparent}
.dsh-ce-status-env:hover{background:var(--dsw-alias-bg-layer-2);border-color:var(--dsw-alias-border-l1)}
.dsh-ce-status-env[data-kind='conda'] .dsh-ce-status-env-chip{color:var(--dsw-alias-state-success-primary)}
.dsh-ce-status-env[data-kind='venv'] .dsh-ce-status-env-chip{color:var(--dsw-alias-brand-primary)}
.dsh-ce-status-env[data-kind='uv'] .dsh-ce-status-env-chip{color:var(--dsw-alias-state-warn-primary)}
.dsh-ce-status-env-name{font-weight:600;max-width:120px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsh-ce-status-env-version{color:var(--dsw-alias-label-secondary)}
.dsh-ce-runtime{font-size:11px;color:var(--dsw-alias-label-secondary);border:1px solid var(--dsw-alias-border-l1);border-radius:2px;padding:0 5px;white-space:nowrap}
.dsh-ce-status-item{white-space:nowrap}
.dsh-ce-status-panel{display:flex;align-items:center;gap:4px;height:22px;padding:0 6px;border:1px solid transparent;border-radius:2px;background:transparent;color:inherit;font:inherit;font-size:12px;font-family:var(--ce-ui);cursor:pointer;white-space:nowrap}
.dsh-ce-status-panel:hover{background:var(--dsw-alias-bg-layer-2);border-color:var(--dsw-alias-border-l1)}
.dsh-ce-status-panel[aria-pressed='true']{color:var(--dsw-alias-brand-primary)}
.dsh-ce-status-panel-arrow{font-size:9px;line-height:1}
.dsh-ce-status-path{max-width:42%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-secondary)}
.dsh-ce-menu{border-radius:4px;padding:4px 0;min-width:200px;box-shadow:0 2px 8px rgba(0,0,0,.32)}
.dsh-ce-menu-row{height:24px;padding:0 10px;border-radius:0;font-size:13px;font-family:var(--ce-ui)}
.dsh-ce-menu-check{width:14px}
.dsh-ce-tab-menu{min-width:236px;max-width:300px}
.dsh-ce-menu-shortcut{margin-left:auto;padding-left:18px;color:var(--dsw-alias-label-secondary);font-size:10.5px;font-family:var(--ce-ui)}
.dsh-ce-menu-sep{height:1px;margin:3px 0;background:var(--dsw-alias-border-l1)}
.dsh-ce-quick,.dsh-ce-envpick{border-radius:4px}
.dsh-ce-quick-input{height:28px;font-size:13px;padding:0 10px}
.dsh-ce-quick-row{height:24px;align-items:center}
.dsh-ce-output-tabs{gap:0}
.dsh-ce-output-tab{height:22px;border-radius:0;padding:0 10px;font-size:12px}
.dsh-ce-output-tab[data-active='true']{background:transparent;color:var(--dsw-alias-label-primary);box-shadow:inset 0 -1px 0 var(--dsw-alias-brand-primary)}
.dsh-ce-output-pre{font-family:var(--ce-mono);font-size:12px}
.dsh-ce-tests-head{height:24px}
.dsh-ce-test-row{height:24px}
.dsh-ce-problem-row{min-height:24px}
.dsh-ce-md{font-family:var(--ce-ui);font-size:14px;line-height:1.62}
.dsh-ce-toast{border-radius:4px;font-size:12px}
.dsh-ce-banner,.dsh-ce-syntax{font-size:12px;padding:4px 10px}
.dsh-ce-root ::-webkit-scrollbar{width:10px;height:10px}
.dsh-ce-root ::-webkit-scrollbar-thumb{background:var(--dsw-alias-border-l2);border:2px solid transparent;background-clip:content-box;border-radius:6px}
.dsh-ce-root ::-webkit-scrollbar-thumb:hover{background:var(--dsw-alias-label-secondary);border:2px solid transparent;background-clip:content-box}
.dsh-ce-root ::-webkit-scrollbar-track{background:transparent}

/* --- command palette and symbol outline --------------------------------- */
.dsh-ce-command-row{height:24px}
.dsh-ce-command-row[aria-disabled='true']{opacity:.45;cursor:default}
.dsh-ce-command-row[aria-disabled='true']:hover{background:transparent}
.dsh-ce-command-label{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsh-ce-command-shortcut{margin-left:auto;color:var(--dsw-alias-label-secondary);font-size:10.5px;font-family:var(--ce-mono)}
.dsh-ce-outline{flex:none;display:flex;flex-direction:column;max-height:200px;border-bottom:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);overflow:hidden}
.dsh-ce-outline-head{display:flex;align-items:center;gap:8px;padding:0 8px;height:24px;font-size:11px;color:var(--dsw-alias-label-secondary);border-bottom:1px solid var(--dsw-alias-border-l1);flex:none}
.dsh-ce-outline-title{font-size:12px;font-weight:600;color:var(--dsw-alias-label-primary)}
.dsh-ce-outline-count{font-size:11px;color:var(--dsw-alias-label-secondary)}
.dsh-ce-outline-list{display:flex;flex-direction:column;overflow:auto;min-height:0;padding:2px 0}
.dsh-ce-outline-row{display:flex;align-items:center;gap:6px;width:100%;height:22px;border:none;background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;font-family:var(--ce-ui);text-align:left;padding:0 8px;cursor:pointer;white-space:nowrap}
.dsh-ce-outline-row:hover{background:var(--dsw-alias-bg-layer-2)}
.dsh-ce-outline-kind{width:12px;flex:none;text-align:center;font-family:var(--ce-mono);font-size:10px}
.dsh-ce-outline-kind[data-kind='class']{color:var(--dsw-alias-brand-primary)}
.dsh-ce-outline-kind[data-kind='function']{color:var(--dsw-alias-state-success-primary)}
.dsh-ce-outline-kind[data-kind='method']{color:var(--dsw-alias-state-warn-primary)}
.dsh-ce-outline-name{overflow:hidden;text-overflow:ellipsis}
.dsh-ce-outline-line{margin-left:auto;color:var(--dsw-alias-label-secondary);font-size:10.5px;font-family:var(--ce-mono)}
.dsh-ce-outline-empty{padding:4px 10px;font-size:11px;color:var(--dsw-alias-label-secondary)}

/* --- file-tree row actions ---------------------------------------------- */
.dsh-ce-node-name{flex:1 1 auto;min-width:0}
.dsh-ce-node-actions{display:flex;align-items:center;gap:1px;flex:none;margin-left:auto;opacity:0;transition:opacity .12s}
.dsh-ce-node:hover .dsh-ce-node-actions,.dsh-ce-node:focus-within .dsh-ce-node-actions{opacity:1}
.dsh-ce-node-action{border:none;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:11px;line-height:1;padding:2px 3px;border-radius:2px;cursor:pointer;flex:none}
.dsh-ce-node-action:hover{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary)}
.dsh-ce-tree-op-error{color:var(--dsw-alias-state-error-primary)}

/* --- in-file find and replace ------------------------------------------- */
.dsh-ce-find{display:flex;align-items:center;gap:4px;padding:4px 8px;flex:none;flex-wrap:wrap;border-bottom:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1)}
.dsh-ce-find-input{height:24px;width:150px;box-sizing:border-box;font:inherit;font-size:12px;color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-base);border:1px solid var(--dsw-alias-border-l2);border-radius:2px;padding:0 6px}
.dsh-ce-find-input:focus-visible{outline:none;border-color:var(--dsw-alias-brand-primary);box-shadow:0 0 0 1px var(--dsw-alias-brand-primary)}
.dsh-ce-find-count{min-width:46px;text-align:center;font-size:11px;color:var(--dsw-alias-label-secondary);font-family:var(--ce-mono)}
.dsh-ce-find-case[data-active='true'],.dsh-ce-find-word[data-active='true'],.dsh-ce-find-regex[data-active='true'],.dsh-ce-search-case[data-active='true'],.dsh-ce-search-word[data-active='true']{border-color:var(--dsw-alias-brand-primary);color:var(--dsw-alias-brand-primary);background:var(--dsw-alias-bg-layer-2)}
.dsh-ce-find-hint{font-size:10.5px;color:var(--dsw-alias-state-warn-primary);white-space:nowrap}
.dsh-ce-find-hit{background:var(--dsw-alias-bg-document-selection);color:inherit;border-radius:2px;padding:0}
.dsh-ce-find-hit-active{outline:1px solid var(--dsw-alias-brand-primary);outline-offset:-1px;border-radius:2px}
.dsh-ce-find-close{font-size:14px;line-height:1;padding:0 6px}

/* --- workspace search panel --------------------------------------------- */
.dsh-ce-search{position:absolute;left:12px;right:12px;top:8px;z-index:6;display:flex;flex-direction:column;max-height:72%;background:var(--dsw-alias-bg-overlay);border:1px solid var(--dsw-alias-border-l2);border-radius:4px;box-shadow:0 8px 24px rgba(0,0,0,.24);overflow:hidden}
.dsh-ce-search-head{display:flex;align-items:center;gap:8px;padding:0 8px;height:28px;flex:none;border-bottom:1px solid var(--dsw-alias-border-l1);font-size:12px;color:var(--dsw-alias-label-secondary)}
.dsh-ce-search-title{font-weight:600;color:var(--dsw-alias-label-primary)}
.dsh-ce-search-count{font-size:11px;color:var(--dsw-alias-label-secondary)}
.dsh-ce-search-input{width:100%;box-sizing:border-box;height:28px;border:0;border-bottom:1px solid var(--dsw-alias-border-l1);background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;padding:0 10px;outline:none;flex:none}
.dsh-ce-search-body{overflow:auto;min-height:0;padding:2px 0}
.dsh-ce-search-group{padding:2px 0 4px}
.dsh-ce-search-file{padding:2px 10px;font-size:11px;color:var(--dsw-alias-label-secondary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsh-ce-search-row{display:flex;align-items:baseline;gap:8px;width:100%;height:22px;border:none;background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;font-family:var(--ce-mono);text-align:left;padding:0 10px 0 20px;cursor:pointer;white-space:nowrap;overflow:hidden}
.dsh-ce-search-row:hover{background:var(--dsw-alias-bg-layer-2)}
.dsh-ce-search-line{width:40px;flex:none;text-align:right;color:var(--dsw-alias-label-secondary);font-size:10.5px}
.dsh-ce-search-text{overflow:hidden;text-overflow:ellipsis}
.dsh-ce-search-hint{padding:6px 10px;font-size:11px;color:var(--dsw-alias-label-secondary)}
.dsh-ce-search-bad{padding:6px 10px;font-size:11px;color:var(--dsw-alias-state-error-primary)}
.dsh-ce-search-gitignore-label{display:flex;align-items:center;gap:3px;font-size:10.5px;color:var(--dsw-alias-label-secondary);white-space:nowrap}
.dsh-ce-search-gitignore{width:12px;height:12px;margin:0;accent-color:var(--dsw-alias-brand-primary)}
.dsh-ce-trash-panel{position:absolute;left:12px;right:12px;top:8px;bottom:8px;z-index:8;display:flex;flex-direction:column;background:var(--dsw-alias-bg-overlay);border:1px solid var(--dsw-alias-border-l2);border-radius:4px;box-shadow:0 8px 24px rgba(0,0,0,.24);overflow:hidden}
.dsh-ce-trash-head{display:flex;align-items:center;gap:6px;padding:4px 8px;border-bottom:1px solid var(--dsw-alias-border-l1);flex:none;font-size:12px}
.dsh-ce-trash-body{flex:1;min-height:0;overflow:auto}
.dsh-ce-trash-row{display:flex;align-items:center;gap:6px;padding:3px 8px;font-size:12px}
.dsh-ce-trash-row:hover{background:var(--dsw-alias-bg-layer-2)}
.dsh-ce-trash-name{font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:35%}
.dsh-ce-trash-path{flex:1;color:var(--dsw-alias-label-secondary);font-size:10.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsh-ce-trash-time{color:var(--dsw-alias-label-secondary);font-size:10.5px;flex:none}
.dsh-ce-trash-actions{display:flex;gap:4px;flex:none}
.dsh-ce-trash-foot{display:flex;align-items:center;gap:6px;padding:4px 8px;border-top:1px solid var(--dsw-alias-border-l1);flex:none}
.dsh-ce-trash-empty{padding:12px;font-size:11px;color:var(--dsw-alias-label-secondary)}
.dsh-ce-git-panel{position:absolute;right:12px;top:8px;width:380px;max-width:calc(100% - 24px);max-height:calc(100% - 16px);z-index:7;display:flex;flex-direction:column;background:var(--dsw-alias-bg-overlay);border:1px solid var(--dsw-alias-border-l2);border-radius:4px;box-shadow:0 8px 24px rgba(0,0,0,.24);overflow:hidden}
.dsh-ce-git-repo-bar{display:flex;align-items:center;gap:6px;padding:4px 8px;border-bottom:1px solid var(--dsw-alias-border-l1);flex:none;min-width:0}
.dsh-ce-git-repo-select{flex:1;min-width:0;max-width:100%;height:22px;box-sizing:border-box;border:1px solid var(--dsw-alias-border-l2);border-radius:3px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:11px;padding:0 4px;text-overflow:ellipsis}
.dsh-ce-git-repo-select:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:-2px}
.dsh-ce-git-rescan{flex:none;height:22px;font-size:10.5px;padding:0 6px}
.dsh-ce-git-scan-warn{flex:none;font-size:10px;color:var(--dsw-alias-state-warn-primary);max-width:140px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsh-ce-git-norepo{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;padding:18px 12px;flex:1;min-height:120px}
.dsh-ce-git-norepo-actions{display:flex;align-items:center;justify-content:center;gap:6px;flex-wrap:wrap}
.dsh-ce-git-init{height:24px;font-size:11px}
.dsh-ce-git-head{display:flex;align-items:center;gap:6px;padding:0 8px;height:28px;flex:none;border-bottom:1px solid var(--dsw-alias-border-l1);font-size:12px;color:var(--dsw-alias-label-secondary)}
.dsh-ce-git-title{font-weight:600;color:var(--dsw-alias-label-primary)}
.dsh-ce-git-branch{font-size:11px;color:var(--dsw-alias-label-secondary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsh-ce-git-body{overflow:auto;min-height:0;flex:1;display:flex;flex-direction:column}
.dsh-ce-git-commit{display:flex;flex-direction:column;gap:4px;padding:6px 8px;border-bottom:1px solid var(--dsw-alias-border-l1);flex:none}
.dsh-ce-git-message{width:100%;box-sizing:border-box;min-height:54px;resize:vertical;font:inherit;font-size:12px;color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l2);border-radius:4px;padding:4px 6px;outline:none}
.dsh-ce-git-commit-actions{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.dsh-ce-git-hint{font-size:11px;color:var(--dsw-alias-label-secondary)}
.dsh-ce-git-group{padding:2px 0 4px}
.dsh-ce-git-group-head{display:flex;align-items:center;gap:6px;padding:4px 8px;font-size:11px;color:var(--dsw-alias-label-secondary)}
.dsh-ce-git-row{display:flex;align-items:center;gap:6px;height:24px;padding:0 8px;font-size:12px;color:var(--dsw-alias-label-primary)}
.dsh-ce-git-row:hover{background:var(--dsw-alias-bg-layer-2)}
.dsh-ce-git-letter{width:14px;flex:none;text-align:center;font-family:var(--ce-mono);font-size:11px;font-weight:600;color:var(--dsw-alias-label-secondary)}
.dsh-ce-git-letter[data-kind='modified']{color:var(--dsw-alias-state-warning-primary,var(--dsw-alias-brand-primary))}
.dsh-ce-git-letter[data-kind='added']{color:var(--dsw-alias-state-success-primary,var(--dsw-alias-brand-primary))}
.dsh-ce-git-letter[data-kind='deleted']{color:var(--dsw-alias-state-error-primary)}
.dsh-ce-git-letter[data-kind='renamed']{color:var(--dsw-alias-brand-primary)}
.dsh-ce-git-letter[data-kind='conflicted']{color:var(--dsw-alias-state-error-primary)}
.dsh-ce-git-path{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsh-ce-git-row-actions{display:flex;gap:2px;flex:none;opacity:0}
.dsh-ce-git-row:hover .dsh-ce-git-row-actions{opacity:1}
.dsh-ce-git-row-actions button{border:none;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:11px;cursor:pointer;padding:0 3px;border-radius:3px}
.dsh-ce-git-row-actions button:hover{background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary)}
.dsh-ce-git-foot{display:flex;align-items:center;gap:6px;padding:5px 8px;border-top:1px solid var(--dsw-alias-border-l1);flex:none;flex-wrap:wrap}
.dsh-ce-git-empty{padding:10px;font-size:12px;color:var(--dsw-alias-label-secondary)}
.dsh-ce-git-bad{padding:10px;font-size:12px;color:var(--dsw-alias-state-error-primary)}
.dsh-ce-git-diff{position:absolute;left:12px;right:12px;top:8px;bottom:8px;z-index:8;display:flex;flex-direction:column;background:var(--dsw-alias-bg-overlay);border:1px solid var(--dsw-alias-border-l2);border-radius:4px;box-shadow:0 8px 24px rgba(0,0,0,.24);overflow:hidden}
.dsh-ce-git-diff-head{display:flex;align-items:center;gap:6px;padding:0 8px;height:28px;flex:none;border-bottom:1px solid var(--dsw-alias-border-l1);font-size:12px;color:var(--dsw-alias-label-secondary)}
.dsh-ce-git-diff-body{flex:1;min-height:0;overflow:auto;margin:0;padding:4px 0;font-family:var(--ce-mono);font-size:11.5px;line-height:1.45;color:var(--dsw-alias-label-primary);white-space:pre}
.dsh-ce-git-diff-body div{padding:0 10px}
.dsh-ce-git-diff-add{color:var(--dsw-alias-state-success-primary,var(--dsw-alias-label-primary));background:rgba(46,160,67,.18);background:color-mix(in srgb,var(--dsw-alias-file-diff-added-marker) 20%,transparent);box-shadow:inset 3px 0 0 var(--dsw-alias-file-diff-added-marker,var(--dsw-alias-state-success-primary))}
.dsh-ce-git-diff-del{color:var(--dsw-alias-state-error-primary);background:rgba(248,81,73,.18);background:color-mix(in srgb,var(--dsw-alias-file-diff-deleted-marker) 20%,transparent);box-shadow:inset 3px 0 0 var(--dsw-alias-file-diff-deleted-marker,var(--dsw-alias-state-error-primary))}
.dsh-ce-git-diff-hunk{color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-bg-layer-1)}
.dsh-ce-git-diff-file{color:var(--dsw-alias-brand-primary)}
.dsh-ce-git-diff[data-expanded='true']{position:fixed;left:3vw;top:20px;right:auto;bottom:auto;box-sizing:border-box;width:94vw;height:calc(100vh - 40px);min-width:360px;min-height:220px;max-width:94vw;max-height:calc(100vh - 40px);z-index:9000;resize:both;overflow:hidden;--ce-ui:"Segoe UI","Segoe UI Variable Text",-apple-system,BlinkMacSystemFont,"Helvetica Neue",Arial,sans-serif;--ce-mono:Consolas,"Cascadia Code","Cascadia Mono","Fira Code",ui-monospace,SFMono-Regular,Menlo,monospace;box-shadow:0 18px 60px rgba(0,0,0,.55)}
.dsh-ce-git-diff[data-expanded='true'] .dsh-ce-git-diff-body{font-family:var(--ce-mono);font-size:inherit;line-height:1.55}
.dsh-ce-git-diff[data-expanded='true'] .dsh-ce-git-diff-head{height:32px}
.dsh-ce-git-diff[data-expanded='true'] .dsh-ce-git-diff-head[data-drag-handle='true']{cursor:grab;user-select:none}
.dsh-ce-git-diff[data-dragging='true'] .dsh-ce-git-diff-head{cursor:grabbing}
.dsh-ce-git-diff[data-dragging='true']{cursor:grabbing}
.dsh-ce-git-diff-resize{position:absolute;right:2px;bottom:2px;width:16px;height:16px;cursor:nwse-resize;border-right:2px solid var(--dsw-alias-border-l2);border-bottom:2px solid var(--dsw-alias-border-l2);opacity:.75}
.dsh-ce-git-diff-resize:hover{opacity:1;border-color:var(--dsw-alias-brand-primary)}
.dsh-ce-git-diff[data-resizing='true']{cursor:nwse-resize}
.dsh-ce-git-diff-expand[aria-pressed='true']{border-color:var(--dsw-alias-brand-primary);color:var(--dsw-alias-brand-primary)}
.dsh-ce-git-split{display:flex;flex-direction:column;min-width:100%}
.dsh-ce-git-diff-body .dsh-ce-git-split-row{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);padding:0;border-bottom:1px solid var(--dsw-alias-border-l1)}
.dsh-ce-git-diff-body .dsh-ce-git-split-cell{display:flex;gap:8px;min-width:0;padding:0 8px}
.dsh-ce-git-diff-body .dsh-ce-git-split-cell + .dsh-ce-git-split-cell{border-left:1px solid var(--dsw-alias-border-l1)}
.dsh-ce-git-split-no{width:40px;flex:none;text-align:right;color:var(--dsw-alias-label-secondary);opacity:.7;user-select:none}
.dsh-ce-git-split-sign{width:12px;flex:none;text-align:center;color:inherit;opacity:.9;user-select:none}
.dsh-ce-git-split-cell[data-empty='true']{background:var(--dsw-alias-bg-layer-2);opacity:.55}
.dsh-ce-git-split-text{white-space:pre-wrap;overflow-wrap:anywhere;word-break:break-word;min-width:0}
.dsh-ce-git-diff-body .dsh-ce-git-split-wide{padding:0 10px;white-space:pre}
.dsh-ce-git-viewbar{display:flex;align-items:center;gap:4px;padding:3px 8px;border-bottom:1px solid var(--dsw-alias-border-l1);flex:none}
.dsh-ce-git-viewbar button{border:1px solid transparent;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:11px;padding:1px 6px;border-radius:3px;cursor:pointer}
.dsh-ce-git-viewbar button[aria-pressed='true']{border-color:var(--dsw-alias-border-l2);color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-layer-1)}
.dsh-ce-git-dir{display:flex;align-items:center;gap:4px;height:22px;font-size:12px;color:var(--dsw-alias-label-secondary);cursor:pointer;user-select:none}
.dsh-ce-git-dir:hover{background:var(--dsw-alias-bg-layer-2)}
.dsh-ce-git-dir-name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsh-ce-git-row:focus-visible,.dsh-ce-git-dir:focus-visible,.dsh-ce-git-row.is-focused,.dsh-ce-git-dir.is-focused{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:-2px}
.dsh-ce-git-hunk-head{display:flex;align-items:center;gap:6px;padding:0 6px;background:var(--dsw-alias-bg-layer-1)}
.dsh-ce-git-hunk-head .dsh-ce-git-diff-hunk{flex:1;padding:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsh-ce-git-hunk-action{height:18px;padding:0 6px;font-size:10.5px}
.dsh-ce-git-conflict{position:absolute;left:12px;right:12px;top:8px;bottom:8px;z-index:9;display:flex;flex-direction:column;background:var(--dsw-alias-bg-overlay);border:1px solid var(--dsw-alias-border-l2);border-radius:4px;box-shadow:0 8px 24px rgba(0,0,0,.24);overflow:hidden}
.dsh-ce-git-conflict-tabs{display:flex;gap:2px;padding:3px 8px;border-bottom:1px solid var(--dsw-alias-border-l1);flex:none}
.dsh-ce-git-conflict-tab{border:1px solid transparent;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:11px;padding:1px 8px;border-radius:3px;cursor:pointer}
.dsh-ce-git-conflict-tab[data-active='true']{border-color:var(--dsw-alias-border-l2);color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-layer-1)}
.dsh-ce-git-conflict-actions{display:flex;align-items:center;gap:6px;padding:4px 8px;border-bottom:1px solid var(--dsw-alias-border-l1);flex:none;flex-wrap:wrap}
.dsh-ce-git-conflict-body{flex:1;min-height:0;overflow:auto;margin:0;padding:8px 10px;font-family:var(--ce-mono);font-size:11.5px;line-height:1.45;white-space:pre;color:var(--dsw-alias-label-primary)}
.dsh-ce-git-tabs{display:flex;align-items:center;gap:2px;padding:3px 8px 0;border-bottom:1px solid var(--dsw-alias-border-l1);flex:none}
.dsh-ce-git-tab{border:1px solid transparent;border-bottom:none;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;padding:3px 10px;border-radius:3px 3px 0 0;cursor:pointer}
.dsh-ce-git-tab[aria-selected='true']{border-color:var(--dsw-alias-border-l2);color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-layer-1)}
.dsh-ce-git-history-bar{display:flex;align-items:center;gap:6px;padding:4px 8px;border-bottom:1px solid var(--dsw-alias-border-l1);flex:none}
.dsh-ce-git-log-group{padding:2px 0 4px}
.dsh-ce-git-log-group-head{display:flex;align-items:center;width:100%;border:none;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:11px;text-align:left;padding:4px 8px;cursor:pointer}
.dsh-ce-git-log-group-head:hover{background:var(--dsw-alias-bg-layer-2)}
.dsh-ce-git-log-commit{display:flex;align-items:center;gap:6px;padding:3px 8px;font-size:12px;cursor:pointer;color:var(--dsw-alias-label-primary)}
.dsh-ce-git-log-commit:hover{background:var(--dsw-alias-bg-layer-2)}
.dsh-ce-git-log-commit:focus-visible,.dsh-ce-git-log-commit.is-focused,.dsh-ce-git-log-file:focus-visible,.dsh-ce-git-log-file.is-focused,.dsh-ce-git-log-dir:focus-visible,.dsh-ce-git-log-dir.is-focused{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:-2px}
.dsh-ce-git-commit-twisty{width:10px;flex:none;color:var(--dsw-alias-label-secondary);font-size:9px}
.dsh-ce-git-commit-hash{font-family:var(--ce-mono);font-size:11px;color:var(--dsw-alias-brand-primary);flex:none}
.dsh-ce-git-commit-subject{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsh-ce-git-commit-meta{font-size:10.5px;color:var(--dsw-alias-label-secondary);flex:none;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:120px}
.dsh-ce-git-ref{font-size:9.5px;line-height:1.3;padding:0 4px;border-radius:7px;border:1px solid var(--dsw-alias-border-l2);color:var(--dsw-alias-label-secondary);flex:none;max-width:90px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsh-ce-git-ref[data-kind='head']{color:var(--dsw-alias-brand-primary);border-color:var(--dsw-alias-brand-primary)}
.dsh-ce-git-ref[data-kind='tag']{color:var(--dsw-alias-state-warning-primary,var(--dsw-alias-brand-primary))}
.dsh-ce-git-ref[data-kind='remote']{color:var(--dsw-alias-label-secondary)}
.dsh-ce-git-log-dir{display:flex;align-items:center;gap:4px;height:22px;font-size:12px;color:var(--dsw-alias-label-secondary);cursor:pointer;user-select:none}
.dsh-ce-git-log-dir:hover{background:var(--dsw-alias-bg-layer-2)}
.dsh-ce-git-log-file{display:flex;align-items:center;gap:6px;height:22px;font-size:12px;color:var(--dsw-alias-label-primary);cursor:pointer;user-select:none}
.dsh-ce-git-log-file:hover{background:var(--dsw-alias-bg-layer-2)}
.dsh-ce-git-history-more{margin:6px 8px}
.dsh-ce-git-history-diff{z-index:10}
.dsh-ce-git-history-search{flex:1;min-width:80px;max-width:240px;height:20px;border:1px solid var(--dsw-alias-border-l2);border-radius:3px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:11px;padding:0 6px}
.dsh-ce-git-line-tools{display:flex;align-items:center;gap:6px;padding:3px 8px;border-bottom:1px solid var(--dsw-alias-border-l1);flex:none;font-size:11px;color:var(--dsw-alias-label-secondary);flex-wrap:wrap}
.dsh-ce-git-selected-lines{margin-right:auto}
.dsh-ce-git-diff-row{display:flex;align-items:flex-start;gap:4px}
.dsh-ce-git-line-check{width:12px;height:12px;margin:2px 0 0;flex:none;accent-color:var(--dsw-alias-brand-primary)}
.dsh-ce-git-line-check-gap{width:12px;flex:none}
.dsh-ce-git-line-text{flex:1;white-space:pre;min-width:0}
.dsh-ce-search-file-row .dsh-ce-search-text{color:var(--dsw-alias-label-primary)}
.dsh-ce-search-files-head{padding:4px 10px 2px;font-size:11px;font-weight:600;color:var(--dsw-alias-label-secondary)}
.dsh-ce-search-more{padding:2px 10px 6px;font-size:10.5px;color:var(--dsw-alias-label-secondary)}
.dsh-ce-search-count-files{color:var(--dsw-alias-label-primary)}
.dsh-ce-search-scope{padding:3px 10px 2px;font-size:10.5px;line-height:1.4;color:var(--dsw-alias-label-secondary)}
.dsh-ce-search-warn{padding:3px 10px;font-size:10.5px;color:var(--dsw-alias-state-error-primary)}
.dsh-ce-search-foot{border-top:1px solid var(--dsw-alias-border-l1);padding:3px 10px;font-size:10.5px;color:var(--dsw-alias-label-secondary);flex:none}

/* --- in-panel dialog (Electron renderers do not support the prompt() API) --- */
.dsh-ce-dialog-mask{position:fixed;inset:0;z-index:60;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,.34)}
.dsh-ce-dialog{width:min(360px,calc(100% - 24px));box-sizing:border-box;display:flex;flex-direction:column;gap:8px;padding:12px;background:var(--dsw-alias-bg-overlay);border:1px solid var(--dsw-alias-border-l2);border-radius:6px;box-shadow:0 12px 32px rgba(0,0,0,.3)}
.dsh-ce-dialog-title{font-size:13px;font-weight:600;color:var(--dsw-alias-label-primary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsh-ce-dialog-message{font-size:12px;line-height:1.5;color:var(--dsw-alias-label-secondary);white-space:pre-wrap;overflow-wrap:anywhere;word-break:break-word;max-height:40vh;overflow:auto}
.dsh-ce-dialog-input{height:28px;box-sizing:border-box;width:100%;font:inherit;font-size:13px;color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-base);border:1px solid var(--dsw-alias-border-l2);border-radius:2px;padding:0 8px}
.dsh-ce-dialog-input:focus-visible{outline:none;border-color:var(--dsw-alias-brand-primary);box-shadow:0 0 0 1px var(--dsw-alias-brand-primary)}
.dsh-ce-dialog-actions{display:flex;justify-content:flex-end;gap:6px;margin-top:2px}

/* --- test list empty state ---------------------------------------------- */
.dsh-ce-tests-empty{display:flex;flex-direction:column;gap:6px;padding:10px 12px}
.dsh-ce-tests-hint{font-size:11px;line-height:1.55;color:var(--dsw-alias-label-secondary)}
.dsh-ce-tests-example-label{font-size:11px;color:var(--dsw-alias-label-secondary)}
.dsh-ce-tests-example{margin:0;padding:6px 8px;font-family:var(--ce-mono);font-size:11.5px;line-height:1.5;color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l1);border-radius:3px;white-space:pre-wrap;word-break:break-word}

/* --- v2 layout: root bar, navigation grid, tab actions, tree head, menus ---- */
.dsh-ce-head.dsh-ce-rootbar{display:flex;align-items:center;gap:6px;height:34px;padding:6px 8px;box-sizing:border-box;flex-wrap:nowrap}
.dsh-ce-rootbar .dsh-ce-root-input{flex:1;min-width:0;width:auto;height:24px;box-sizing:border-box;margin:0;padding:0 8px;font-size:11.5px;border:1px solid var(--dsw-alias-border-l1);border-radius:4px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);text-overflow:ellipsis}
.dsh-ce-icon-btn{display:inline-flex;align-items:center;justify-content:center;flex:none;width:24px;height:24px;padding:0;border:none;border-radius:4px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:13px;line-height:1;cursor:pointer}
.dsh-ce-icon-btn:hover{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary)}
.dsh-ce-icon-btn:disabled{opacity:.4;cursor:default;background:transparent}
.dsh-ce-icon-btn:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:-2px}
.dsh-ce-sr-only{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}
.dsh-ce-icon{display:block;flex:none}
.dsh-ce-nav-icon{display:flex;align-items:center;justify-content:center;height:16px;line-height:1}
.dsh-ce-nav-label{max-width:100%;overflow:visible;text-overflow:clip;white-space:normal;word-break:break-word;line-height:1.1;padding:0 2px}
.dsh-ce-nav{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));height:42px;flex:none;border-bottom:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1)}
.dsh-ce-nav-btn{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:1px;min-width:0;padding:2px 0;border:none;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:10.5px;line-height:1.15;cursor:pointer}
.dsh-ce-nav-btn:hover{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary)}
.dsh-ce-nav-btn[aria-pressed='true']{color:var(--dsw-alias-brand-primary);background:var(--dsw-alias-bg-layer-2);box-shadow:inset 0 -2px 0 var(--dsw-alias-brand-primary)}
.dsh-ce-nav-btn:disabled{opacity:.45;cursor:default}
.dsh-ce-nav-icon{font-size:14px;line-height:1}
.dsh-ce-nav-label{max-width:100%;overflow:visible;text-overflow:clip;white-space:normal;word-break:break-word;line-height:1.1;padding:0 2px}
.dsh-ce-tabbar{display:flex;align-items:stretch;flex:none;min-width:0;border-bottom:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1)}
.dsh-ce-tabbar .dsh-ce-tabs{flex:1;min-width:0;overflow-x:auto;overflow-y:hidden;border-bottom:none}
.dsh-ce-tabbar .dsh-ce-tab{height:32px;min-height:32px}
.dsh-ce-tabbar .dsh-ce-tab-close{width:18px;height:18px;font-size:11px}
.dsh-ce-actions{display:flex;align-items:center;gap:2px;flex:none;padding:0 4px;border-left:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1)}
.dsh-ce-actions .dsh-ce-btn{display:inline-flex;align-items:center;justify-content:center;width:26px;height:26px;min-height:26px;padding:0;border:none;border-radius:4px;background:transparent;color:var(--dsw-alias-label-secondary);font-size:13px;line-height:1}
.dsh-ce-actions .dsh-ce-btn:hover{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary)}
.dsh-ce-actions .dsh-ce-btn:disabled{opacity:.4;cursor:default;background:transparent}
.dsh-ce-actions .dsh-ce-btn[aria-pressed='true']{color:var(--dsw-alias-brand-primary)}
.dsh-ce-act-more{display:inline-flex;align-items:center;justify-content:center;width:26px;height:26px;padding:0;border:none;border-radius:4px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:13px;line-height:1;cursor:pointer}
.dsh-ce-act-more:hover{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary)}
.dsh-ce-tree-head{display:flex;align-items:center;gap:2px;height:26px;flex:none;padding:0 8px;border-bottom:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1)}
.dsh-ce-tree-title{flex:1;min-width:0;font-size:11px;letter-spacing:.4px;color:var(--dsw-alias-label-secondary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsh-ce-tree-head .dsh-ce-icon-btn{width:22px;height:22px;font-size:12px}
.dsh-ce-menu{min-width:212px;border-radius:6px;box-shadow:0 8px 24px rgba(0,0,0,.45);padding:4px 0;max-height:320px;overflow:auto}
.dsh-ce-menu-row{height:26px;padding:0 10px;border-radius:0;font-size:12px;color:var(--dsw-alias-label-primary)}
.dsh-ce-menu-row:hover,.dsh-ce-menu-row:focus-visible{background:var(--dsw-alias-brand-primary);color:#fff}
.dsh-ce-menu-sep{margin:5px 0;height:0;padding:0;border:none;border-top:1px solid var(--dsw-alias-border-l1)}
.dsh-ce-tab-menu{min-width:212px;max-width:300px}
.dsh-ce-search-head,.dsh-ce-git-head,.dsh-ce-trash-head{height:30px;padding:0 8px;box-sizing:border-box;gap:6px}
.dsh-ce-search-title,.dsh-ce-git-head .dsh-ce-git-title,.dsh-ce-trash-head .dsh-ce-git-title{font-size:12.5px;font-weight:600;color:var(--dsw-alias-label-primary)}
.dsh-ce-search-count{font-size:11px;color:var(--dsw-alias-label-secondary)}
.dsh-ce-search-body,.dsh-ce-git-body,.dsh-ce-trash-body{padding:0 0 6px}
.dsh-ce-git-empty,.dsh-ce-trash-empty,.dsh-ce-search-hint{display:flex;align-items:center;justify-content:center;min-height:64px;padding:12px;font-size:12px;color:var(--dsw-alias-label-secondary);text-align:center}
.dsh-ce-splitter{position:relative;z-index:6;flex:none;width:5px;cursor:col-resize;touch-action:none;background:transparent;user-select:none}
.dsh-ce-splitter::before{content:'';position:absolute;top:0;bottom:0;left:2px;width:1px;background:var(--dsw-alias-border-l1)}
.dsh-ce-splitter:hover::before,.dsh-ce-splitter:focus-visible::before,.dsh-ce-splitter[data-dragging='true']::before{left:1.5px;width:2px;background:var(--dsw-alias-brand-primary)}
.dsh-ce-splitter:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:-2px}
.dsh-ce-splitter[data-dragging='true']{cursor:col-resize}
@media (max-width:360px){
  .dsh-ce-side{width:112px!important}
  .dsh-ce-splitter{display:none}
}
.dsh-ce-pdf{flex:1;display:flex;flex-direction:column;min-height:0;min-width:0;background:var(--dsw-alias-bg-layer-1)}
.dsh-ce-pdf-toolbar{display:flex;align-items:center;gap:2px;height:30px;flex:none;padding:0 6px;border-bottom:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-2)}
.dsh-ce-pdf-name{font-size:11.5px;color:var(--dsw-alias-label-primary);max-width:42%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsh-ce-pdf-count{font-size:11px;color:var(--dsw-alias-label-secondary);margin-left:6px;font-variant-numeric:tabular-nums;white-space:nowrap}
.dsh-ce-pdf-gap{flex:1}
.dsh-ce-pdf-zoom{font-size:11px;color:var(--dsw-alias-label-secondary);min-width:40px;text-align:center;font-variant-numeric:tabular-nums}
.dsh-ce-pdf-scroll{flex:1;min-height:0;overflow:auto;padding:12px 14px 24px;display:flex;flex-direction:column;align-items:center;gap:12px;position:relative;background:var(--dsw-alias-bg-layer-1)}
.dsh-ce-pdf-page{position:relative;flex:none;background:#fff;box-shadow:0 1px 3px rgba(0,0,0,.18);border-radius:2px;overflow:hidden;min-height:120px;min-width:80px}
.dsh-ce-pdf-canvas{display:block}
.dsh-ce-pdf-page-no{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;font-size:11px;color:#9aa0a6}
.dsh-ce-pdf-state{flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;padding:24px;font-size:12px;color:var(--dsw-alias-label-secondary);text-align:center}
.dsh-ce-pdf-state-error{color:var(--dsw-alias-state-error-primary)}
.dsh-ce-pdf-hint{flex:none;padding:4px 8px;font-size:10.5px;color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary));border-top:1px solid var(--dsw-alias-border-l1)}
.dsh-ce-view{flex:1;display:flex;flex-direction:column;min-height:0;min-width:0;background:var(--dsw-alias-bg-layer-1)}
.dsh-ce-view-toolbar{display:flex;align-items:center;gap:4px;height:30px;flex:none;padding:0 6px;border-bottom:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-2)}
.dsh-ce-view-name{font-size:11.5px;color:var(--dsw-alias-label-primary);max-width:38%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsh-ce-view-meta{font-size:11px;color:var(--dsw-alias-label-secondary);margin-left:6px;font-variant-numeric:tabular-nums;white-space:nowrap}
.dsh-ce-view-gap{flex:1}
.dsh-ce-view-label{display:flex;align-items:center;gap:3px;font-size:11px;color:var(--dsw-alias-label-secondary);cursor:pointer;user-select:none}
.dsh-ce-view-select{height:20px;font-size:11px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);border:1px solid var(--dsw-alias-border-l1);border-radius:3px}
.dsh-ce-view-state{flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;padding:24px;font-size:12px;color:var(--dsw-alias-label-secondary);text-align:center}
.dsh-ce-view-error{color:var(--dsw-alias-state-error-primary)}
.dsh-ce-view-hint{flex:none;padding:4px 8px;font-size:10.5px;color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary));border-top:1px solid var(--dsw-alias-border-l1)}
.dsh-ce-grid-scroll{flex:1;min-height:0;overflow:auto;background:var(--dsw-alias-bg-layer-1)}
.dsh-ce-grid{border-collapse:separate;border-spacing:0;font-family:var(--ce-mono);font-size:11.5px;color:var(--dsw-alias-label-primary)}
.dsh-ce-grid th,.dsh-ce-grid td{border-right:1px solid var(--dsw-alias-border-l1);border-bottom:1px solid var(--dsw-alias-border-l1);padding:2px 6px;max-width:320px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;text-align:left}
.dsh-ce-grid tr:nth-child(even) td{background:var(--dsw-alias-bg-layer-2)}
.dsh-ce-grid-head th{position:sticky;top:0;z-index:1;background:var(--dsw-alias-bg-layer-2);font-weight:600}
.dsh-ce-view-tabs{display:flex;gap:2px;flex:none;padding:4px 6px;border-bottom:1px solid var(--dsw-alias-border-l1);overflow:auto}
.dsh-ce-view-tab{font-size:11px;padding:2px 8px;border-radius:3px;border:1px solid transparent;background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer;white-space:nowrap}
.dsh-ce-view-tab[aria-pressed='true']{color:var(--dsw-alias-label-primary);border-color:var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1)}
.dsh-ce-view-frame{flex:1;min-height:0;width:100%;border:none;background:#fff}
.dsh-ce-media{flex:1;min-height:0;display:flex;align-items:center;justify-content:center;padding:12px;background:var(--dsw-alias-bg-layer-1)}
.dsh-ce-video{max-width:100%;max-height:100%;background:#000;border-radius:3px}
.dsh-ce-audio{width:min(560px,100%)}
.dsh-ce-image-wrap{flex:1;min-height:0;display:flex;align-items:center;justify-content:center;overflow:auto;padding:12px;background-color:var(--dsw-alias-bg-layer-1);background-image:linear-gradient(45deg,var(--dsw-alias-bg-layer-2) 25%,transparent 25%,transparent 75%,var(--dsw-alias-bg-layer-2) 75%),linear-gradient(45deg,var(--dsw-alias-bg-layer-2) 25%,transparent 25%,transparent 75%,var(--dsw-alias-bg-layer-2) 75%);background-size:16px 16px;background-position:0 0,8px 8px}
.dsh-ce-image{max-width:100%;max-height:100%;object-fit:contain;box-shadow:0 1px 3px rgba(0,0,0,.18)}
.dsh-ce-image-actual .dsh-ce-image{max-width:none;max-height:none}
@media (max-width:360px){
  .dsh-ce-side{width:112px}
  .dsh-ce-head.dsh-ce-rootbar{gap:4px;padding:6px 6px}
  .dsh-ce-actions{gap:1px;padding:0}
  .dsh-ce-actions .dsh-ce-btn,.dsh-ce-act-more{width:24px;height:24px;min-height:24px;font-size:12px;padding:0}
  .dsh-ce-nav-btn{font-size:10px;padding:0 2px}
  .dsh-ce-tabbar .dsh-ce-tab{min-width:88px;max-width:none}
  .dsh-ce-tabbar .dsh-ce-tab-close{width:18px;height:18px}
  .dsh-ce-status-panel{padding:0 3px;font-size:11px}
  .dsh-ce-rootbar .dsh-ce-root-input{font-size:10.5px;padding:0 4px}
}
`

    /* ------------------------------------------------------------------ */
    /* Artwork                                                             */
    /* ------------------------------------------------------------------ */

    function EditorGlyph(props) {
      const size = typeof props?.size === 'number' && props.size > 0 ? Math.round(props.size) : 16
      return h('svg', {
        width: size,
        height: size,
        viewBox: '0 0 24 24',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.9,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': true,
        focusable: 'false',
        style: { display: 'block' },
      },
        h('path', { d: 'M9 7.5 4.5 12 9 16.5' }),
        h('path', { d: 'm15 7.5 4.5 4.5L15 16.5' }),
        h('path', { d: 'm13.2 5.5-2.4 13' }),
      )
    }

    function FileGlyph(props) {
      const kind = typeof props?.kind === 'string' ? props.kind : 'file'
      const color = {
        dir: 'var(--dsw-alias-state-warn-primary)',
        js: 'var(--dsw-alias-state-warn-primary)',
        json: 'var(--dsw-alias-state-warn-primary)',
        css: 'var(--dsw-alias-brand-primary)',
        html: 'var(--dsw-alias-state-error-primary)',
        md: 'var(--dsw-alias-brand-primary)',
        pdf: 'var(--dsw-alias-state-error-primary)',
        sheet: 'var(--dsw-alias-state-success-primary)',
        excel: 'var(--dsw-alias-state-success-primary)',
        media: 'var(--dsw-alias-brand-primary)',
        image: 'var(--dsw-alias-state-warn-primary)',
        py: 'var(--dsw-alias-brand-primary)',
        sh: 'var(--dsw-alias-state-success-primary)',
        yaml: 'var(--dsw-alias-state-success-primary)',
      }[kind] ?? 'var(--dsw-alias-label-secondary)'
      const size = 13
      if (kind === 'dir') {
        return h('svg', { width: size, height: size, viewBox: '0 0 16 16', 'aria-hidden': true, style: { flex: 'none' } },
          h('path', { d: 'M1.5 3.5h4l1.2 1.6h7.8v7.4H1.5z', fill: 'none', stroke: color, strokeWidth: 1.2, strokeLinejoin: 'round' }),
        )
      }
      return h('svg', { width: size, height: size, viewBox: '0 0 16 16', 'aria-hidden': true, style: { flex: 'none' } },
        h('path', { d: 'M3 1.6h6.2L13 5.4v9H3z', fill: 'none', stroke: color, strokeWidth: 1.2, strokeLinejoin: 'round' }),
        h('path', { d: 'M9 1.8v3.8h3.8', fill: 'none', stroke: color, strokeWidth: 1.2, strokeLinejoin: 'round' }),
      )
    }

    // Hand-drawn 16x16 inline icons (stroke = currentColor) so glyph rendering is
    // identical across fonts/platforms. `name` selects the path set.
    const CE_ICON_PATHS = {
      'folder-open': [
        'M2 6V4.2h4l1.3 1.6h5.2v1.4',
        'M2.4 7.2h11.3l-1.4 5.1H2.4z',
      ],
      refresh: [
        'M13 8a5 5 0 1 1-1.6-3.7',
        'M13.2 3.2v3.2H10',
      ],
      more: [
        'M3.6 8h.01M8 8h.01M12.4 8h.01',
      ],
      search: [
        'M7.1 3.2a3.9 3.9 0 1 1 0 7.8 3.9 3.9 0 0 1 0-7.8z',
        'M10 10l3.2 3.2',
      ],
      'arrow-right': [
        'M2.5 8h10.7',
        'M9.8 4.5 13.3 8l-3.5 3.5',
      ],
      'git-branch': [
        'M5 4.5a1.4 1.4 0 1 1 0 .01',
        'M5 11.5a1.4 1.4 0 1 1 0 .01',
        'M11 6.5a1.4 1.4 0 1 1 0 .01',
        'M5 5.9v4.2',
        'M11 7.9c0 1.8-2 2.2-4.1 2.8',
      ],
      trash: [
        'M3 4.5h10',
        'M5.4 4.5V3h5.2v1.5',
        'M4.4 4.5l.6 8.4h6l.6-8.4',
        'M6.6 6.8v3.9M9.4 6.8v3.9',
      ],
      save: [
        'M3.2 2.5h7.5l2.3 2.3v8.7H3.2z',
        'M5.2 2.5v3.7h5V2.5',
        'M5.2 9h5.6v4.5H5.2z',
      ],
      play: [
        'M5 3.4 12.2 8 5 12.6z',
      ],
      check: [
        'M3 8.4 6.4 11.8 13 4.4',
      ],
      terminal: [
        'M2.3 3.3h11.4v9.4H2.3z',
        'M4.6 6.6 7 8.6l-2.4 2',
        'M8.6 10.6h3',
      ],
      'chevron-down': [
        'M4 6.2 8 10.2 12 6.2',
      ],
      'chevron-right': [
        'M6 4 10 8 6 12',
      ],
      plus: [
        'M8 3v10',
        'M3 8h10',
      ],
      'folder-plus': [
        'M2.2 5.4V3.8h4.1l1.3 1.6h6.2v7H2.2z',
        'M8 8.3v3.4',
        'M6.3 10h3.4',
      ],
      x: [
        'M4 4 12 12',
        'M12 4 4 12',
      ],
      file: [
        'M4 2.5h5l3 3v8H4z',
        'M9 2.5V6h3',
      ],
      'file-code': [
        'M4 2.5h5l3 3v8H4z',
        'M9 2.5V6h3',
        'M6.6 8.5 5.6 9.8l1 1.3',
        'M9.4 8.5l1 1.3-1 1.3',
      ],
    }

    function ceIcon(name, size = 16) {
      const paths = CE_ICON_PATHS[name] ?? CE_ICON_PATHS.file
      return h('svg', {
        width: size,
        height: size,
        viewBox: '0 0 16 16',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.5,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': true,
        focusable: 'false',
        className: 'dsh-ce-icon',
        style: { flex: 'none', display: 'block' },
      }, ...paths.map((d, index) => h('path', { key: `p${index}`, d })))
    }

    /* ------------------------------------------------------------------ */
    /* Tree                                                                */
    /* ------------------------------------------------------------------ */

    function TreePane({ root, activePath, onOpen, onRenamed, onDeleted, onOperationError, askText, askConfirm, reloadToken, revealToken, onReveal, onCopyPath, onMenuOpenChange, treeMenuCloseRef, beforeMenuOpen, onOpenTrash, onNewFile, onNewFolder, collapseToken, sideWidth, trashMode = 'workspace', onTrashed }) {
      const [levels, setLevels] = useState({})
      const [expanded, setExpanded] = useState(() => new Set(['']))
      const [error, setError] = useState(null)
      const [opError, setOpError] = useState('')
      const [treeMenu, setTreeMenu] = useState(null)
      const [selectedPath, setSelectedPath] = useState('')
      const rowRefs = useRef(new Map())
      const levelsRef = useRef({})
      levelsRef.current = levels
      const rootRef = useRef('')
      const previousRootRef = useRef(null)
      const skipReloadTokenRef = useRef(null)

      // PanelInner exposes this close handle so opening the tab/selection menu can
      // dismiss the tree menu (all menus are mutually exclusive).
      useEffect(() => {
        if (treeMenuCloseRef !== null && treeMenuCloseRef !== undefined && typeof treeMenuCloseRef === 'object') {
          treeMenuCloseRef.current = () => setTreeMenu(null)
        }
      }, [treeMenuCloseRef])

      useEffect(() => {
        if (typeof onMenuOpenChange === 'function') onMenuOpenChange(treeMenu !== null)
      }, [onMenuOpenChange, treeMenu])
      useEffect(() => {
        if (typeof collapseToken === 'number' && collapseToken > 0) setExpanded(new Set(['']))
      }, [collapseToken])

      useEffect(() => {
        if (treeMenu === null) return undefined
        const onPointerDown = (event) => {
          const target = event.target
          if (target && typeof target.closest === 'function' && target.closest('.dsh-ce-tree-menu') !== null) return
          setTreeMenu(null)
        }
        const onEscape = (event) => { if (event.key === 'Escape') setTreeMenu(null) }
        window.addEventListener('mousedown', onPointerDown)
        window.addEventListener('keydown', onEscape)
        return () => {
          window.removeEventListener('mousedown', onPointerDown)
          window.removeEventListener('keydown', onEscape)
        }
      }, [treeMenu])

      const loadLevel = useCallback(async (relative) => {
        if (!root) return
        setLevels((current) => ({ ...current, [relative]: { status: 'loading', entries: current[relative]?.entries ?? [] } }))
        try {
          const payload = await callApi('tree', { params: { root, path: relative } })
          if (rootRef.current !== root) return
          setLevels((current) => ({
            ...current,
            [relative]: { status: 'ready', entries: Array.isArray(payload.entries) ? payload.entries : [], truncated: payload.truncated === true },
          }))
          setError(null)
        } catch (apiError) {
          if (rootRef.current !== root) return
          setLevels((current) => ({ ...current, [relative]: { status: 'error', entries: [], code: apiError.code } }))
          setError(apiError)
        }
      }, [root])

      // A different root starts from scratch: collapse everything and list the root.
      useEffect(() => {
        const changed = previousRootRef.current !== null && previousRootRef.current !== root
        previousRootRef.current = root
        // Switching roots often bumps reloadToken in the same commit; skip that reload
        // (the root listing below already covers it), but keep later refreshes working.
        if (changed) skipReloadTokenRef.current = reloadToken
        rootRef.current = root
        setLevels({})
        setExpanded(new Set(['']))
        setSelectedPath('')
        rowRefs.current.clear()
        if (root) void loadLevel('')
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [root, loadLevel])

      // Clicking a tab reveals its row: expand every ancestor directory and select the
      // path. revealToken makes clicking the same tab again scroll again.
      useEffect(() => {
        if (root === '' || typeof activePath !== 'string') return
        if (activePath === '') {
          // Closing the last tab leaves no active file: drop the tree selection so no
          // row keeps is-active/aria-selected. Expansion state is untouched.
          setSelectedPath('')
          return
        }
        setSelectedPath(activePath)
        const segments = activePath.split('/')
        const ancestors = []
        for (let index = 1; index < segments.length; index += 1) {
          ancestors.push(segments.slice(0, index).join('/'))
        }
        if (ancestors.length > 0) {
          setExpanded((current) => {
            const next = new Set(current)
            let changed = false
            for (const dir of ancestors) {
              if (!next.has(dir)) { next.add(dir); changed = true }
            }
            return changed ? next : current
          })
          for (const dir of ancestors) {
            const level = levelsRef.current[dir]
            if (!level || level.status !== 'ready') void loadLevel(dir)
          }
        }
      }, [activePath, revealToken, root, loadLevel])

      // Rows are vnodes; a DOM ref exists only in the real renderer, so tests attach a
      // stub node through the row ref and assert scrollIntoView from the effect.
      useEffect(() => {
        if (selectedPath === '') return
        const node = rowRefs.current.get(selectedPath)
        if (node && typeof node.scrollIntoView === 'function') node.scrollIntoView({ block: 'nearest' })
      }, [selectedPath, revealToken, levels])

      // A refresh keeps the expansion state and re-lists every open folder, so files
      // an agent wrote inside an already-expanded directory show up without collapsing
      // the tree. `reloadToken` is bumped by the toolbar, commands and the SSE stream.
      useEffect(() => {
        if (reloadToken === 0 || root === '') return undefined
        if (skipReloadTokenRef.current === reloadToken) return undefined
        let alive = true
        void (async () => {
          const dirs = [...new Set(['', ...expanded])]
          for (const dir of dirs) {
            if (!alive || rootRef.current !== root) return
            await loadLevel(dir)
          }
        })()
        return () => { alive = false }
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [reloadToken])

      const toggle = useCallback((relative) => {
        const willExpand = !expanded.has(relative)
        setExpanded((current) => {
          const next = new Set(current)
          if (next.has(relative)) next.delete(relative)
          else next.add(relative)
          return next
        })
        if (willExpand && (!levels[relative] || levels[relative].status === 'error')) void loadLevel(relative)
      }, [expanded, levels, loadLevel])

      // Targeted refresh: only the folders touched by a mutation are re-listed, so
      // the rest of the expanded tree keeps its state.
      const refreshLevels = useCallback(async (dirs) => {
        const unique = []
        for (const dir of dirs) {
          if (typeof dir !== 'string' || unique.includes(dir)) continue
          unique.push(dir)
        }
        for (const dir of unique) {
          if (rootRef.current !== root) return
          await loadLevel(dir)
        }
      }, [loadLevel, root])

      // A failed tree operation is never silent: it shows under the tree and as a toast.
      const reportOperationError = useCallback((apiError) => {
        const message = errorText(apiError?.code, apiError?.message)
        setOpError(message)
        if (typeof onOperationError === 'function') onOperationError(message)
      }, [onOperationError])

      const createEntry = useCallback(async (dirRel, kind) => {
        const isFolder = kind === 'dir'
        const answer = typeof askText === 'function'
          ? await askText({
            title: isFolder ? t('tree.newFolder') : t('tree.newFile'),
            message: isFolder ? t('tree.newFolderPrompt') : t('tree.newFilePrompt'),
            placeholder: isFolder ? t('tree.newFolderPrompt') : t('tree.newFilePrompt'),
          })
          : null
        if (typeof answer !== 'string') return
        const name = answer.replace(/\\/g, '/').replace(/^\/+/, '').trim()
        if (name === '') return
        const fullPath = joinPath(dirRel, name)
        try {
          if (isFolder) {
            await callApi('mkdir', { method: 'POST', body: { root, path: fullPath } })
            setExpanded((current) => {
              const next = new Set(current)
              next.add(fullPath)
              return next
            })
            await refreshLevels([dirRel, fullPath])
          } else {
            await callApi('file', { method: 'POST', body: { root, path: fullPath, text: '', create: true, expectedMtimeMs: 0 } })
            await refreshLevels([dirRel])
            onOpen(fullPath)
          }
          setOpError('')
        } catch (apiError) {
          reportOperationError(apiError)
        }
      }, [askText, onOpen, refreshLevels, root])

      const renameEntry = useCallback(async (entryPath) => {
        const currentName = fileName(entryPath)
        const answer = typeof askText === 'function'
          ? await askText({
            title: t('tree.rename'),
            message: t('tree.renamePrompt'),
            initial: currentName,
            placeholder: currentName,
          })
          : null
        if (typeof answer !== 'string') return
        // Rename edits the basename only (VS Code's F2 in the Explorer); moving a
        // file to another folder is not exposed here.
        const name = answer.replace(/\\/g, '/').trim()
        if (name === '' || name === currentName) return
        if (name.includes('/')) {
          const message = t('tree.renameBasename')
          setOpError(message)
          if (typeof onOperationError === 'function') onOperationError(message)
          return
        }
        const next = joinPath(dirName(entryPath), name)
        try {
          const payload = await callApi('rename', { method: 'POST', body: { root, from: entryPath, to: next } })
          if (payload?.unchanged === true) {
            setOpError('')
            return
          }
          const finalPath = typeof payload?.path === 'string' && payload.path !== '' ? payload.path : next
          setExpanded((current) => {
            const moved = new Set()
            for (const key of current) {
              if (key === entryPath) moved.add(finalPath)
              else if (key.startsWith(`${entryPath}/`)) moved.add(`${finalPath}${key.slice(entryPath.length)}`)
              else moved.add(key)
            }
            return moved
          })
          setLevels((current) => {
            const nextLevels = { ...current }
            for (const key of Object.keys(nextLevels)) {
              if (key === entryPath || key.startsWith(`${entryPath}/`)) delete nextLevels[key]
            }
            return nextLevels
          })
          await refreshLevels([dirName(entryPath), dirName(finalPath)])
          if (typeof onRenamed === 'function') onRenamed(entryPath, finalPath)
          setOpError('')
        } catch (apiError) {
          reportOperationError(apiError)
        }
      }, [askText, onOperationError, onRenamed, refreshLevels, root])

      const deleteEntry = useCallback(async (entryPath) => {
        const confirmed = typeof askConfirm === 'function'
          ? await askConfirm({
            title: `${t('tree.delete')}：${entryPath}`,
            message: trashMode === 'system'
              ? t('tree.deleteConfirmSystem', { path: entryPath })
              : t('tree.deleteConfirm', { path: entryPath }),
          })
          : false
        if (confirmed !== true) return
        try {
          const payload = await callApi('trash', { method: 'POST', body: { root, path: entryPath } })
          setLevels((current) => {
            const nextLevels = { ...current }
            for (const key of Object.keys(nextLevels)) {
              if (key === entryPath || key.startsWith(`${entryPath}/`)) delete nextLevels[key]
            }
            return nextLevels
          })
          setExpanded((current) => {
            const next = new Set()
            for (const key of current) {
              if (key === entryPath || key.startsWith(`${entryPath}/`)) continue
              next.add(key)
            }
            return next
          })
          await refreshLevels([dirName(entryPath)])
          if (typeof onDeleted === 'function') onDeleted(entryPath)
          if (typeof onTrashed === 'function') onTrashed(entryPath, payload)
          setOpError('')
        } catch (apiError) {
          if (apiError?.code === 'conflict') reportOperationError(apiError)
          else reportOperationError(apiError)
        }
      }, [askConfirm, onDeleted, onTrashed, refreshLevels, reportOperationError, root, trashMode])

      const openTreeMenu = useCallback((event, entry) => {
        if (event && typeof event.preventDefault === 'function') event.preventDefault()
        if (event && typeof event.stopPropagation === 'function') event.stopPropagation()
        const x = Number(event?.clientX) || 24
        const y = Number(event?.clientY) || 52
        const left = Math.max(8, Math.min(x, (window.innerWidth || 1200) - 224))
        const top = Math.max(8, Math.min(y, (window.innerHeight || 800) - 336))
        if (typeof beforeMenuOpen === 'function') beforeMenuOpen()
        setTreeMenu({ entry, left, top })
      }, [beforeMenuOpen])

      const rows = []
      const walk = (relative, depth) => {
        const level = levels[relative]
        if (!level) return
        if (level.status === 'loading' && level.entries.length === 0) {
          rows.push(h('div', { key: `${relative}:loading`, className: 'dsh-ce-tree-msg', style: { paddingLeft: 16 + depth * 8 } }, t('panel.loading')))
          return
        }
        if (level.status === 'error') {
          rows.push(h('div', { key: `${relative}:err`, className: 'dsh-ce-tree-msg', style: { paddingLeft: 16 + depth * 8 } }, errorText(level.code)))
          return
        }
        if (level.entries.length === 0 && relative === '') {
          rows.push(h('div', { key: 'empty', className: 'dsh-ce-tree-msg' }, t('tree.empty')))
        }
        for (const entry of level.entries) {
          const isDir = entry.kind === 'dir'
          const open = expanded.has(entry.path)
          const action = (name, label, glyph, run) => h('button', {
            type: 'button',
            className: 'dsh-ce-node-action',
            'data-action': name,
            title: label,
            'aria-label': label,
            onClick: (event) => { event.stopPropagation(); run() },
          }, glyph)
          rows.push(h('div', {
            key: `row:${entry.path}`,
            className: `dsh-ce-node${selectedPath === entry.path ? ' is-active' : ''}`,
            role: 'treeitem',
            'aria-expanded': isDir ? open : undefined,
            'aria-selected': selectedPath === entry.path ? true : undefined,
            'data-kind': isDir ? 'dir' : 'file',
            'data-path': entry.path,
            'data-active': !isDir && activePath === entry.path ? 'true' : undefined,
            ref: (node) => {
              if (node) rowRefs.current.set(entry.path, node)
              else rowRefs.current.delete(entry.path)
            },
            title: entry.path,
            style: { paddingLeft: 8 + depth * 8 },
            onClick: () => { if (isDir) toggle(entry.path); else onOpen(entry.path) },
            onContextMenu: (event) => openTreeMenu(event, entry),
          },
            h('span', { className: 'dsh-ce-twisty' }, isDir ? ceIcon(open ? 'chevron-down' : 'chevron-right', 12) : ''),
            h(FileGlyph, { kind: isDir ? 'dir' : fileIconPath(entry.name) }),
            h('span', { className: 'dsh-ce-node-name' }, entry.name),
            h('span', { className: 'dsh-ce-node-actions' },
              isDir ? action('new-file', t('tree.newFile'), ceIcon('plus', 12), () => { void createEntry(entry.path, 'file') }) : null,
              isDir ? action('new-folder', t('tree.newFolder'), ceIcon('folder-plus', 12), () => { void createEntry(entry.path, 'dir') }) : null,
              action('rename', t('tree.rename'), '✎', () => { void renameEntry(entry.path) }),
              action('delete', t('tree.delete'), '✕', () => { void deleteEntry(entry.path) }),
            ),
          ))
          if (isDir && open) walk(entry.path, depth + 1)
        }
      }
      walk('', 0)

      const closeTreeMenu = () => setTreeMenu(null)
      const menuRow = (key, label, run, disabled = false) => h('li', { key, role: 'none' },
        h('button', {
          type: 'button',
          className: 'dsh-ce-menu-row',
          role: 'menuitem',
          disabled,
          onClick: () => { closeTreeMenu(); run() },
        }, h('span', null, label)),
      )
      let menu = null
      if (treeMenu !== null) {
        const entry = treeMenu.entry
        const isDir = entry.kind === 'dir'
        const open = expanded.has(entry.path)
        menu = h('ul', {
          className: 'dsh-ce-menu dsh-ce-tree-menu',
          role: 'menu',
          'aria-label': t('tree.menuLabel'),
          style: { left: treeMenu.left, top: treeMenu.top },
        },
          menuRow('open', isDir ? (open ? t('tree.collapse') : t('tree.expand')) : t('tree.open'),
            () => { if (isDir) toggle(entry.path); else onOpen(entry.path) }),
          menuRow('reveal', t('reveal.title'), () => {
            if (typeof onReveal === 'function') onReveal(entry.path)
          }),
          menuRow('copyPath', t('tree.copyPath'), () => {
            if (typeof onCopyPath === 'function') onCopyPath(entry.path)
          }),
          h('li', { key: 'sep-edit', className: 'dsh-ce-menu-sep', 'aria-hidden': true }),
          menuRow('rename', t('tree.rename'), () => { void renameEntry(entry.path) }),
          menuRow('delete', t('tree.delete'), () => { void deleteEntry(entry.path) }),
          menuRow('trashOpen', t('trash.open'), () => {
            if (typeof onOpenTrash === 'function') onOpenTrash()
          }),
          isDir ? h('li', { key: 'sep-new', className: 'dsh-ce-menu-sep', 'aria-hidden': true }) : null,
          isDir ? menuRow('newFile', t('tree.newFile'), () => { void createEntry(entry.path, 'file') }) : null,
          isDir ? menuRow('newFolder', t('tree.newFolder'), () => { void createEntry(entry.path, 'dir') }) : null,
        )
      }

      return h('div', { className: 'dsh-ce-side', role: 'tree', 'aria-label': t('panel.treeTitle'), style: { width: typeof sideWidth === 'number' ? sideWidth : undefined } },
        h('div', { className: 'dsh-ce-tree-head' },
          h('span', { className: 'dsh-ce-tree-title', title: t('panel.treeTitle') }, t('panel.treeTitle')),
          h('button', {
            type: 'button',
            className: 'dsh-ce-btn dsh-ce-icon-btn dsh-ce-tree-newfile dsh-ce-head-newfile',
            title: t('cmd.newFile'),
            'aria-label': t('cmd.newFile'),
            disabled: root === '',
            onClick: () => { if (typeof onNewFile === 'function') onNewFile() },
          }, ceIcon('plus'), h('span', { className: 'dsh-ce-sr-only' }, t('cmd.newFile'))),
          h('button', {
            type: 'button',
            className: 'dsh-ce-btn dsh-ce-icon-btn dsh-ce-tree-newfolder dsh-ce-head-newfolder',
            title: t('tree.newFolder'),
            'aria-label': t('tree.newFolder'),
            disabled: root === '',
            onClick: () => { if (typeof onNewFolder === 'function') onNewFolder() },
          }, ceIcon('folder-plus'), h('span', { className: 'dsh-ce-sr-only' }, t('tree.newFolder'))),
          h('button', {
            type: 'button',
            className: 'dsh-ce-btn dsh-ce-icon-btn dsh-ce-tree-refresh dsh-ce-head-refresh',
            title: t('panel.refresh'),
            'aria-label': t('panel.refresh'),
            disabled: root === '',
            onClick: () => void refreshLevels(['']),
          }, ceIcon('refresh'), h('span', { className: 'dsh-ce-sr-only' }, t('panel.refresh'))),
          h('button', {
            type: 'button',
            className: 'dsh-ce-btn dsh-ce-icon-btn dsh-ce-tree-collapse',
            title: t('panel.collapseAll'),
            'aria-label': t('panel.collapseAll'),
            disabled: root === '',
            onClick: () => setExpanded(new Set([''])),
          }, ceIcon('chevron-down'), h('span', { className: 'dsh-ce-sr-only' }, t('panel.collapseAll'))),
        ),
        h('div', { className: 'dsh-ce-tree-scroll' }, rows),
        error === null ? null : h('div', { className: 'dsh-ce-tree-msg', role: 'status' }, errorText(error.code)),
        opError === '' ? null : h('div', { className: 'dsh-ce-tree-msg dsh-ce-tree-op-error', role: 'status' }, opError),
        menu,
      )
    }

    /* ------------------------------------------------------------------ */
    /* Editor                                                              */
    /* ------------------------------------------------------------------ */

    const NO_FIND_MATCHES = []

    /** Split highlighted tokens at the find-match boundaries and wrap the hits. */
    function highlightWithMatches(tokens, matches, activeStart) {
      const nodes = []
      let key = 0
      let offset = 0
      let index = 0
      const pushPlain = (token, text) => {
        if (text === '') return
        nodes.push(token.cls
          ? h('span', { key: key++, className: `dsh-ce-${token.cls}` }, text)
          : h('span', { key: key++ }, text))
      }
      for (const token of tokens) {
        const piece = typeof token.text === 'string' ? token.text : ''
        const end = offset + piece.length
        let at = offset
        while (at < end && index < matches.length) {
          const match = matches[index]
          if (match.end <= at) { index += 1; continue }
          if (match.start >= end) break
          const from = Math.max(match.start, at)
          const to = Math.min(match.end, end)
          pushPlain(token, piece.slice(at - offset, from - offset))
          nodes.push(h('mark', {
            key: key++,
            className: match.start === activeStart ? 'dsh-ce-find-hit dsh-ce-find-hit-active' : 'dsh-ce-find-hit',
          }, piece.slice(from - offset, to - offset)))
          at = to
          if (to >= match.end) index += 1
        }
        pushPlain(token, piece.slice(at - offset))
        offset = end
      }
      return nodes
    }

    function highlightNodes(code, language, matches = NO_FIND_MATCHES, activeStart = null) {
      const family = familyOf(language)
      const tokens = code.length > HIGHLIGHT_LIMIT || family === 'text'
        ? [{ text: code, cls: null }]
        : highlight(code, family)
      if (matches.length === 0) {
        return tokens.map((token, index) => token.cls
          ? h('span', { key: index, className: `dsh-ce-${token.cls}` }, token.text)
          : h('span', { key: index }, token.text))
      }
      return highlightWithMatches(tokens, matches, activeStart)
    }

    function CodeEditor({ text, language, onChange, onScrollState, textareaRef, preRef: injectedPreRef, onSelectionChange, onSelectionClear, onSelectionContextMenu, findMatches = NO_FIND_MATCHES, findActiveStart = null }) {
      const internalPreRef = useRef(null)
      const gutterRef = useRef(null)
      // Tests can inject a pre ref to observe the scroll bridge without a real DOM.
      const preRef = injectedPreRef !== null && typeof injectedPreRef === 'object' ? injectedPreRef : internalPreRef
      const scrollStateRef = useRef(onScrollState)
      scrollStateRef.current = onScrollState
      const lineCount = useMemo(() => text.split('\n').length, [text])
      const highlighted = useMemo(() => highlightNodes(text, language, findMatches, findActiveStart), [text, language, findMatches, findActiveStart])

      // `sync` must stay stable across renders: it used to depend on the inline
      // onScrollState callback, which would make the effect below run on every render.
      const sync = useCallback(() => {
        const area = textareaRef.current
        const pre = preRef.current
        const gutter = gutterRef.current
        if (!area || !pre) return
        pre.scrollTop = area.scrollTop
        pre.scrollLeft = area.scrollLeft
        if (gutter) gutter.style.transform = `translateY(${-area.scrollTop}px)`
        const notify = scrollStateRef.current
        if (typeof notify === 'function') notify({ scrollTop: area.scrollTop })
      }, [preRef, textareaRef])

      // Text/language changes can leave the highlight layer at a stale scroll offset
      // (a fresh tab resets the textarea's scrollTop to 0). Resync after every such
      // render instead of waiting for the next scroll event; a clamped pre scrollTop
      // simply follows the textarea's smaller value.
      useEffect(() => {
        sync()
      }, [text, language, sync])

      const numbers = useMemo(() => {
        const rows = []
        for (let line = 1; line <= lineCount; line += 1) rows.push(line)
        return rows.join('\n')
      }, [lineCount])

      const readSelection = (event) => {
        const area = event?.target ?? event?.currentTarget ?? textareaRef.current
        if (area === null || area === undefined) return null
        const start = Number(area.selectionStart)
        const end = Number(area.selectionEnd)
        if (!Number.isFinite(start) || !Number.isFinite(end)) return null
        return { start, end }
      }
      const notifySelection = (event) => {
        const range = readSelection(event)
        if (range === null) return
        if (typeof onSelectionChange === 'function') onSelectionChange(range)
      }

      const handleKeyDown = useCallback((event) => {
        const area = event.currentTarget
        if (event.key === 'Tab' && !event.ctrlKey && !event.metaKey) {
          event.preventDefault()
          const start = area.selectionStart
          const end = area.selectionEnd
          if (event.shiftKey) {
            const lineStart = text.lastIndexOf('\n', start - 1) + 1
            let remove = 0
            while (remove < INDENT.length && text[lineStart + remove] === ' ') remove += 1
            if (remove > 0) {
              const next = text.slice(0, lineStart) + text.slice(lineStart + remove)
              onChange(next)
              requestAnimationFrame(() => {
                area.selectionStart = area.selectionEnd = Math.max(lineStart, start - remove)
              })
            }
            return
          }
          const next = `${text.slice(0, start)}${INDENT}${text.slice(end)}`
          onChange(next)
          requestAnimationFrame(() => {
            area.selectionStart = area.selectionEnd = start + INDENT.length
          })
          return
        }
        if (event.key === 'Enter' && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
          const start = area.selectionStart
          const lineStart = text.lastIndexOf('\n', start - 1) + 1
          const indent = /^\s*/.exec(text.slice(lineStart, start))?.[0] ?? ''
          const before = text.slice(0, start)
          const opensBlock = /[{([]\s*$/.test(before)
          const extra = opensBlock ? INDENT : ''
          event.preventDefault()
          const insertion = `\n${indent}${extra}`
          const next = text.slice(0, start) + insertion + text.slice(area.selectionEnd)
          onChange(next)
          requestAnimationFrame(() => {
            area.selectionStart = area.selectionEnd = start + insertion.length
          })
        }
      }, [onChange, text])

      return h('div', { className: 'dsh-ce-code' },
        h('div', { className: 'dsh-ce-gutter' },
          h('div', { className: 'dsh-ce-gutter-inner', ref: gutterRef }, numbers),
        ),
        h('div', { className: 'dsh-ce-scroll' },
          h('pre', { className: 'dsh-ce-hl', ref: preRef, 'aria-hidden': true }, ...highlighted),
          h('textarea', {
            ref: textareaRef,
            className: 'dsh-ce-input',
            value: text,
            spellCheck: false,
            wrap: 'off',
            autoCapitalize: 'off',
            autoCorrect: 'off',
            'aria-label': t('type.file'),
            onChange: (event) => onChange(event.target.value),
            onScroll: sync,
            onKeyDown: handleKeyDown,
            onSelect: notifySelection,
            onMouseUp: notifySelection,
            onKeyUp: notifySelection,
            onBlur: () => { if (typeof onSelectionClear === 'function') onSelectionClear() },
            onContextMenu: (event) => { if (typeof onSelectionContextMenu === 'function') onSelectionContextMenu(event) },
          }),
        ),
      )
    }

    /* ------------------------------------------------------------------ */
    /* Panel                                                               */
    /* ------------------------------------------------------------------ */

    function Panel(props) {
      return h(Guard, null, h(PanelInner, props && typeof props === 'object' ? props : {}))
    }

    function useTabInfoSafe(props) {
      try {
        if (typeof props.useTabInfo === 'function') {
          const info = props.useTabInfo()
          return info && typeof info === 'object' ? info : {}
        }
      } catch (error) {
        /* fall through */
      }
      return {}
    }

    function TrashPanel({ root, askConfirm, onToast, onClose, onChanged, trashMode = 'workspace', onModeChange, refreshToken = 0 }) {
      const [state, setState] = useState({ loading: true, error: null, entries: [] })
      const [busy, setBusy] = useState('')
      const aliveRef = useRef(true)

      const load = useCallback(async () => {
        setState((current) => ({ ...current, loading: true, error: null }))
        try {
          const result = await callApi('trash', { params: { root } })
          if (!aliveRef.current) return
          setState({ loading: false, error: null, entries: Array.isArray(result?.entries) ? result.entries : [] })
        } catch (error) {
          if (!aliveRef.current) return
          setState({ loading: false, error, entries: [] })
        }
      }, [root])

      useEffect(() => {
        aliveRef.current = true
        void load()
        return () => { aliveRef.current = false }
      }, [load, refreshToken])

      useEffect(() => {
        const onKeyDown = (event) => {
          if (event.key !== 'Escape') return
          if (typeof event.preventDefault === 'function') event.preventDefault()
          onClose()
        }
        const onPointerDown = (event) => {
          const target = event.target
          if (target && typeof target.closest === 'function' && target.closest('.dsh-ce-trash-panel') !== null) return
          onClose()
        }
        window.addEventListener('keydown', onKeyDown)
        window.addEventListener('mousedown', onPointerDown)
        return () => {
          window.removeEventListener('keydown', onKeyDown)
          window.removeEventListener('mousedown', onPointerDown)
        }
      }, [onClose])

      const run = useCallback(async (label, action, successMessage) => {
        setBusy(label)
        try {
          await action()
          if (typeof onToast === 'function') onToast(successMessage)
          if (typeof onChanged === 'function') onChanged()
          await load()
        } catch (error) {
          const message = error?.code === 'conflict'
            ? t('trash.restoreConflict')
            : errorText(error?.code, error?.message)
          if (typeof onToast === 'function') onToast(message)
        } finally {
          setBusy('')
        }
      }, [load, onChanged, onToast])

      const restoreEntry = (entry) => run('restore',
        () => callApi('trash/restore', { method: 'POST', body: { root, id: entry.id } }),
        t('trash.restored'))
      const purgeEntry = async (entry) => {
        const confirmed = typeof askConfirm === 'function'
          ? await askConfirm({ title: t('trash.purge'), message: t('trash.purgeConfirm', { name: entry.name }) })
          : false
        if (confirmed !== true) return
        await run('purge', () => callApi('trash/purge', { method: 'POST', body: { root, id: entry.id } }), t('trash.purged'))
      }
      const clearAll = async () => {
        const confirmed = typeof askConfirm === 'function'
          ? await askConfirm({ title: t('trash.clear'), message: t('trash.clearConfirm', { count: state.entries.length }) })
          : false
        if (confirmed !== true) return
        await run('clear', () => callApi('trash/purge', { method: 'POST', body: { root } }), t('trash.purged'))
      }

      const entryRow = (entry) => h('div', { key: entry.id, className: 'dsh-ce-trash-row', 'data-id': entry.id, role: 'listitem' },
        h('span', { className: 'dsh-ce-trash-name', title: entry.name }, entry.name),
        h('span', { className: 'dsh-ce-trash-path', title: entry.originalPath ?? '' }, entry.originalPath ?? ''),
        h('span', { className: 'dsh-ce-trash-time' }, String(entry.deletedAt ?? '').slice(0, 19).replace('T', ' ')),
        h('span', { className: 'dsh-ce-trash-actions' },
          h('button', { type: 'button', className: 'dsh-ce-btn dsh-ce-trash-restore', disabled: busy !== '', onClick: () => void restoreEntry(entry) }, t('trash.restore')),
          h('button', { type: 'button', className: 'dsh-ce-btn dsh-ce-trash-purge', disabled: busy !== '', onClick: () => void purgeEntry(entry) }, t('trash.purge')),
        ),
      )

      let body
      if (trashMode === 'system') body = h('div', { className: 'dsh-ce-trash-empty dsh-ce-trash-system-empty', role: 'status' }, t('trash.systemEmpty'))
      else if (state.loading && state.entries.length === 0) body = h('div', { className: 'dsh-ce-trash-empty' }, t('panel.loading'))
      else if (state.error !== null) body = h('div', { className: 'dsh-ce-git-bad', role: 'status' }, errorText(state.error?.code, state.error?.message))
      else if (state.entries.length === 0) body = h('div', { className: 'dsh-ce-trash-empty' }, t('trash.empty'))
      else body = h('div', { className: 'dsh-ce-trash-body', role: 'list' }, ...state.entries.map(entryRow))

      return h('div', { className: 'dsh-ce-trash-panel', role: 'dialog', 'aria-label': t('trash.title') },
        h('div', { className: 'dsh-ce-trash-head' },
          h('span', { className: 'dsh-ce-git-title' }, t('trash.title')),
          h('span', { className: 'dsh-ce-output-spacer' }),
          h('div', { className: 'dsh-ce-trash-mode', role: 'group', 'aria-label': t('trash.mode') },
            h('button', {
              type: 'button',
              className: 'dsh-ce-btn dsh-ce-trash-mode-workspace',
              'aria-pressed': trashMode !== 'system',
              disabled: busy !== '',
              onClick: () => { if (typeof onModeChange === 'function') onModeChange('workspace') },
            }, t('trash.modeWorkspace')),
            h('button', {
              type: 'button',
              className: 'dsh-ce-btn dsh-ce-trash-mode-system',
              'aria-pressed': trashMode === 'system',
              disabled: busy !== '',
              onClick: () => { if (typeof onModeChange === 'function') onModeChange('system') },
            }, t('trash.modeSystem')),
          ),
          h('button', { type: 'button', className: 'dsh-ce-btn dsh-ce-trash-refresh', disabled: busy !== '', onClick: () => void load() }, t('git.refresh')),
          h('button', { type: 'button', className: 'dsh-ce-btn', onClick: onClose }, t('diff.close')),
        ),
        body,
        h('div', { className: 'dsh-ce-trash-foot' },
          h('button', { type: 'button', className: 'dsh-ce-btn dsh-ce-trash-clear', disabled: busy !== '' || trashMode === 'system' || state.entries.length === 0, onClick: () => void clearAll() }, t('trash.clear')),
        ),
      )
    }

    const GIT_VIEW_KEY = 'dsh-code-editor:git-view'

    function gitDiffHunks(diffText) {
      const lines = String(diffText ?? '').replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n')
      let index = 0
      const header = []
      while (index < lines.length && !lines[index].startsWith('@@')) {
        header.push(lines[index])
        index += 1
      }
      const hunks = []
      while (index < lines.length) {
        if (!lines[index].startsWith('@@')) { index += 1; continue }
        const hunkLines = [lines[index]]
        index += 1
        while (index < lines.length && !lines[index].startsWith('@@') && !lines[index].startsWith('diff --git ')) {
          hunkLines.push(lines[index])
          index += 1
        }
        hunks.push({ header: hunkLines[0], lines: hunkLines })
      }
      return { header, hunks }
    }

    function gitDiffLineClass(line) {
      if (line.startsWith('+++') || line.startsWith('---') || line.startsWith('diff ') || line.startsWith('index ')) return 'dsh-ce-git-diff-file'
      if (line.startsWith('@@')) return 'dsh-ce-git-diff-hunk'
      if (line.startsWith('+')) return 'dsh-ce-git-diff-add'
      if (line.startsWith('-')) return 'dsh-ce-git-diff-del'
      return 'dsh-ce-git-diff-line'
    }

    /**
     * Turn a parsed unified diff into two-column rows: removed lines pair up with
     * added lines (VS Code's side-by-side order), context lines fill both sides and
     * the old/new line numbers advance as the hunk header says.
     */
    function gitSplitRows(parsed) {
      const rows = []
      for (const hunk of parsed.hunks) {
        const match = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(hunk.header)
        let oldNo = match === null ? 0 : Number(match[1])
        let newNo = match === null ? 0 : Number(match[3])
        rows.push({ kind: 'hunk', text: hunk.header })
        let dels = []
        let adds = []
        const flush = () => {
          const count = Math.max(dels.length, adds.length)
          for (let index = 0; index < count; index += 1) {
            rows.push({ kind: 'pair', left: dels[index] ?? null, right: adds[index] ?? null })
          }
          dels = []
          adds = []
        }
        for (const line of hunk.lines.slice(1)) {
          if (line.startsWith('\\')) {
            flush()
            rows.push({ kind: 'meta', text: line })
            continue
          }
          const sign = line.slice(0, 1)
          const body = line.slice(1)
          if (sign === '-') { dels.push({ no: oldNo, text: body }); oldNo += 1; continue }
          if (sign === '+') { adds.push({ no: newNo, text: body }); newNo += 1; continue }
          flush()
          rows.push({ kind: 'context', left: { no: oldNo, text: body }, right: { no: newNo, text: body } })
          oldNo += 1
          newNo += 1
        }
        flush()
      }
      return rows
    }

    function GitPanel({ root, changeTick, askConfirm, onToast, onClose }) {
      const [state, setState] = useState({ loading: true, status: null, error: null })
      const [message, setMessage] = useState('')
      const [busy, setBusy] = useState('')
      const [diff, setDiff] = useState(null)
      const [conflict, setConflict] = useState(null)
      const [view, setView] = useState(() => {
        try {
          const saved = window.localStorage?.getItem(GIT_VIEW_KEY)
          return saved === 'list' ? 'list' : 'tree'
        } catch {
          return 'tree'
        }
      })
      const [collapsed, setCollapsed] = useState(() => new Set())
      const [focusedPath, setFocusedPath] = useState('')
      const [tab, setTab] = useState('changes')
      const [history, setHistory] = useState({ loading: false, loaded: false, error: null, appendError: null, commits: [], hasMore: false })
      const [historyExpanded, setHistoryExpanded] = useState('')
      const [historyFiles, setHistoryFiles] = useState(null)
      const [historyCollapsed, setHistoryCollapsed] = useState(() => new Set())
      const [historyDirCollapsed, setHistoryDirCollapsed] = useState(() => new Set())
      const [historyDiff, setHistoryDiff] = useState(null)
      const [historyFocus, setHistoryFocus] = useState('')
      const [historySearch, setHistorySearch] = useState('')
      const [historyQuery, setHistoryQuery] = useState('')
      const [selectedDiffLines, setSelectedDiffLines] = useState(() => new Set())
      const [diffExpanded, setDiffExpanded] = useState(false)
      const [diffSplit, setDiffSplit] = useState(false)
      const [diffZoom, setDiffZoom] = useState(12.5)
      const [historyDiffExpanded, setHistoryDiffExpanded] = useState(false)
      const [diffPos, setDiffPos] = useState(null)
      const [historyDiffPos, setHistoryDiffPos] = useState(null)
      const [dragging, setDragging] = useState(false)
      const [resizing, setResizing] = useState(false)

      /** Drag the expanded diff by its head; the first move pins an explicit size. */
      const beginWindowDrag = (event, setPos) => {
        const target = event?.target
        if (target !== null && target !== undefined && typeof target.closest === 'function' && target.closest('button') !== null) return
        if (typeof event?.button === 'number' && event.button !== 0) return
        const handle = event?.currentTarget
        const root = handle !== null && handle !== undefined && typeof handle.closest === 'function'
          ? handle.closest('.dsh-ce-git-diff')
          : null
        const rect = root !== null && typeof root.getBoundingClientRect === 'function' ? root.getBoundingClientRect() : null
        if (rect === null) return
        const startX = Number(event.clientX)
        const startY = Number(event.clientY)
        if (!Number.isFinite(startX) || !Number.isFinite(startY)) return
        if (typeof event.preventDefault === 'function') event.preventDefault()
        const width = Number(rect.width) || 0
        const height = Number(rect.height) || 0
        const originX = Number(rect.left) || 0
        const originY = Number(rect.top) || 0
        const viewWidth = Number(window.innerWidth) || 1920
        const viewHeight = Number(window.innerHeight) || 1080
        const clampX = (value) => Math.min(Math.max(0, viewWidth - 160), Math.max(0, value))
        const clampY = (value) => Math.min(Math.max(0, viewHeight - 48), Math.max(0, value))
        setPos({ x: clampX(originX), y: clampY(originY), width, height })
        setDragging(true)
        const move = (moveEvent) => {
          const dx = Number(moveEvent?.clientX) - startX
          const dy = Number(moveEvent?.clientY) - startY
          setPos({
            x: clampX(originX + (Number.isFinite(dx) ? dx : 0)),
            y: clampY(originY + (Number.isFinite(dy) ? dy : 0)),
            width,
            height,
          })
        }
        const up = () => {
          setDragging(false)
          window.removeEventListener('pointermove', move)
          window.removeEventListener('pointerup', up)
        }
        window.addEventListener('pointermove', move)
        window.addEventListener('pointerup', up)
      }

      const floatingStyle = (pos) => (pos === null
        ? undefined
        : { left: `${pos.x}px`, top: `${pos.y}px`, width: `${pos.width}px`, height: `${pos.height}px`, right: 'auto', bottom: 'auto' })

      /** Resize the expanded diff from its bottom-right corner (360×220 minimum). */
      const beginWindowResize = (event, setPos) => {
        if (typeof event?.button === 'number' && event.button !== 0) return
        const handle = event?.currentTarget
        const root = handle !== null && handle !== undefined && typeof handle.closest === 'function'
          ? handle.closest('.dsh-ce-git-diff')
          : null
        const rect = root !== null && typeof root.getBoundingClientRect === 'function' ? root.getBoundingClientRect() : null
        if (rect === null) return
        const startX = Number(event.clientX)
        const startY = Number(event.clientY)
        if (!Number.isFinite(startX) || !Number.isFinite(startY)) return
        if (typeof event.preventDefault === 'function') event.preventDefault()
        const originX = Number(rect.left) || 0
        const originY = Number(rect.top) || 0
        const originWidth = Number(rect.width) || 0
        const originHeight = Number(rect.height) || 0
        const viewWidth = Number(window.innerWidth) || 1920
        const viewHeight = Number(window.innerHeight) || 1080
        const clampWidth = (value) => Math.min(Math.max(360, viewWidth - originX - 8), Math.max(360, value))
        const clampHeight = (value) => Math.min(Math.max(220, viewHeight - originY - 8), Math.max(220, value))
        setPos({ x: originX, y: originY, width: clampWidth(originWidth), height: clampHeight(originHeight) })
        setResizing(true)
        const move = (moveEvent) => {
          const dw = Number(moveEvent?.clientX) - startX
          const dh = Number(moveEvent?.clientY) - startY
          setPos({
            x: originX,
            y: originY,
            width: clampWidth(originWidth + (Number.isFinite(dw) ? dw : 0)),
            height: clampHeight(originHeight + (Number.isFinite(dh) ? dh : 0)),
          })
        }
        const up = () => {
          setResizing(false)
          window.removeEventListener('pointermove', move)
          window.removeEventListener('pointerup', up)
        }
        window.addEventListener('pointermove', move)
        window.addEventListener('pointerup', up)
      }

      const historyRefs = useRef(new Map())
      const aliveRef = useRef(true)
      const rowRefs = useRef(new Map())
      const diffBoxRef = useRef(null)
      const historyDiffBoxRef = useRef(null)
      const repoStorageKey = `dsh-code-editor:git-repo:${root}`
      const readSavedRepo = () => {
        try {
          const saved = window.localStorage?.getItem?.(repoStorageKey)
          return typeof saved === 'string' ? saved : '.'
        } catch {
          return '.'
        }
      }
      const [repos, setRepos] = useState({ loading: true, scanned: false, list: [], truncated: false, error: null })
      const [repoRel, setRepoRel] = useState(readSavedRepo)

      const scanRepos = useCallback(async () => {
        setRepos((current) => ({ ...current, loading: true, error: null }))
        try {
          const result = await callApi('git/repos', { params: { root } })
          if (!aliveRef.current) return
          const list = Array.isArray(result?.repos) ? result.repos : []
          const saved = readSavedRepo()
          const preferred = list.find((item) => item.path === saved)
            ?? list.find((item) => item.path === '.')
            ?? list[0]
          setRepos({ loading: false, scanned: true, list, truncated: result?.truncated === true, error: null })
          setRepoRel(preferred === undefined ? '' : preferred.path)
        } catch (error) {
          if (!aliveRef.current) return
          setRepos({ loading: false, scanned: true, list: [], truncated: false, error })
          setRepoRel('')
        }
      }, [root])

      const load = useCallback(async () => {
        if (repoRel === '') {
          setState({ loading: false, status: null, error: null })
          return
        }
        setState((current) => ({ ...current, loading: true }))
        try {
          const status = await callApi('git/status', { params: { root, repo: repoRel } })
          if (!aliveRef.current) return
          setState({ loading: false, status, error: null })
        } catch (error) {
          if (!aliveRef.current) return
          setState({ loading: false, status: null, error })
        }
      }, [repoRel, root])

      useEffect(() => {
        aliveRef.current = true
        void scanRepos()
        return () => { aliveRef.current = false }
      }, [scanRepos])

      useEffect(() => {
        if (repoRel !== '') {
          try { window.localStorage?.setItem?.(repoStorageKey, repoRel) } catch { /* storage can be unavailable */ }
        }
      }, [repoRel, repoStorageKey])

      useEffect(() => {
        if (repoRel !== '') void load()
      }, [load, repoRel])

      useEffect(() => () => { aliveRef.current = false }, [])

      // Switching repositories must not leak history pages, expanded rows or an open
      // diff from the previous work tree.
      useEffect(() => {
        setHistory({ loading: false, loaded: false, error: null, appendError: null, commits: [], hasMore: false })
        setHistoryExpanded('')
        setHistoryFiles(null)
        setHistoryDiff(null)
        setHistorySearch('')
        setHistoryQuery('')
        setHistoryCollapsed(new Set())
        setHistoryDirCollapsed(new Set())
        setHistoryFocus('')
        setDiff(null)
        setConflict(null)
        setCollapsed(new Set())
        setFocusedPath('')
        setTab('changes')
      }, [repoRel])

      useEffect(() => {
        try {
          window.localStorage?.setItem?.(GIT_VIEW_KEY, view)
        } catch {
          /* storage can be unavailable */
        }
      }, [view])

      // SSE file changes while the panel is open refresh the status after a short
      // debounce so a burst of writes does not hammer git.
      useEffect(() => {
        if (typeof changeTick !== 'number') return undefined
        const timer = window.setTimeout(() => { void load() }, 300)
        return () => window.clearTimeout(timer)
      }, [changeTick, load])

      useEffect(() => {
        const onKeyDown = (event) => {
          if (event.key !== 'Escape') return
          if (typeof event.preventDefault === 'function') event.preventDefault()
          if (diffExpanded === true) { setDiffExpanded(false); setDiffPos(null) }
          else if (historyDiffExpanded === true) { setHistoryDiffExpanded(false); setHistoryDiffPos(null) }
          else if (conflict !== null) setConflict(null)
          else if (historyDiff !== null) setHistoryDiff(null)
          else if (diff !== null) setDiff(null)
          else onClose()
        }
        const onPointerDown = (event) => {
          const target = event.target
          if (target && typeof target.closest === 'function'
            && (target.closest('.dsh-ce-git-panel') !== null
              || target.closest('.dsh-ce-git-diff') !== null
              || target.closest('.dsh-ce-git-history-diff') !== null
              || target.closest('.dsh-ce-git-conflict') !== null)) return
          if (conflict !== null) setConflict(null)
          else if (diffExpanded === true) { setDiffExpanded(false); setDiffPos(null) }
          else if (historyDiffExpanded === true) { setHistoryDiffExpanded(false); setHistoryDiffPos(null) }
          else if (historyDiff !== null) setHistoryDiff(null)
          else if (diff !== null) setDiff(null)
          else onClose()
        }
        window.addEventListener('keydown', onKeyDown)
        window.addEventListener('mousedown', onPointerDown)
        return () => {
          window.removeEventListener('keydown', onKeyDown)
          window.removeEventListener('mousedown', onPointerDown)
        }
      }, [conflict, diff, diffExpanded, historyDiff, historyDiffExpanded, onClose])

      // 放大后的差异窗口：Ctrl/⌘ + 滚轮缩放字号（普通滚轮仍滚动内容）。
      useEffect(() => {
        const targets = []
        if (diffExpanded === true && diffBoxRef.current) targets.push(diffBoxRef.current)
        if (historyDiffExpanded === true && historyDiffBoxRef.current) targets.push(historyDiffBoxRef.current)
        if (targets.length === 0) return undefined
        const onWheel = (event) => {
          if (event.ctrlKey !== true && event.metaKey !== true) return
          if (typeof event.preventDefault === 'function') event.preventDefault()
          const step = event.deltaY < 0 ? 1 : -1
          setDiffZoom((current) => Math.min(22, Math.max(10, current + step)))
        }
        targets.forEach((node) => {
          if (node && typeof node.addEventListener === 'function') {
            node.addEventListener('wheel', onWheel, { passive: false })
          }
        })
        return () => targets.forEach((node) => {
          if (node && typeof node.removeEventListener === 'function') {
            node.removeEventListener('wheel', onWheel)
          }
        })
      }, [diffExpanded, historyDiffExpanded])

      const notifyError = useCallback((error) => {
        const code = error?.code
        if (code === 'nothing-to-commit') onToast(t('git.nothingToCommit'))
        else if (code === 'identity-missing') onToast(t('git.identityMissing'))
        else if (code === 'git-unavailable') onToast(t('git.unavailable'))
        else if (code === 'already-repo') onToast(t('git.alreadyRepo'))
        else if (code === 'discard-refused') onToast(t('git.discardRefused'))
        else if (code === 'apply-failed') onToast(t('git.applyFailed'))
        else if (code === 'no-changes') onToast(t('git.noChanges'))
        else onToast(errorText(code, error?.message))
      }, [onToast])
      const gitParams = useCallback((extra = {}) => ({ root, repo: repoRel, ...extra }), [repoRel, root])
      const gitBody = useCallback((extra = {}) => ({ root, repo: repoRel, ...extra }), [repoRel, root])

      const run = useCallback(async (label, action) => {
        setBusy(label)
        try {
          await action()
          await load()
        } catch (error) {
          notifyError(error)
        } finally {
          setBusy('')
        }
      }, [load, notifyError])

      const stagePaths = useCallback((paths) => run('stage', () => callApi('git/stage', { method: 'POST', body: gitBody({ paths }) })), [gitBody, run])
      const unstagePaths = useCallback((paths) => run('unstage', () => callApi('git/unstage', { method: 'POST', body: gitBody({ paths }) })), [gitBody, run])
      const discardPath = useCallback(async (path) => {
        const confirmed = typeof askConfirm === 'function'
          ? await askConfirm({ title: t('git.discard'), message: t('git.discardConfirm', { path }) })
          : false
        if (confirmed !== true) return
        await run('discard', () => callApi('git/discard', { method: 'POST', body: gitBody({ paths: [path] }) }))
      }, [askConfirm, gitBody, run])
      const openDiff = useCallback(async (path, staged) => {
        try {
          const result = await callApi('git/diff', { method: 'POST', body: gitBody({ path, staged }) })
          setSelectedDiffLines(new Set())
          setDiff(result)
        } catch (error) {
          notifyError(error)
        }
      }, [gitBody, notifyError])
      const openConflict = useCallback(async (path) => {
        setConflict({ path, tab: 'ours', loading: true, data: null })
        try {
          const result = await callApi('git/conflict', { params: gitParams({ path }) })
          setConflict((current) => current === null || current.path !== path ? current : { path, tab: current.tab, loading: false, data: result })
        } catch (error) {
          setConflict(null)
          notifyError(error)
        }
      }, [gitParams, notifyError])
      const resolveSide = useCallback(async (path, side) => {
        setBusy('resolve')
        try {
          await callApi('git/resolve', { method: 'POST', body: gitBody({ path, side }) })
          onToast(t('git.resolved'))
          setConflict(null)
          await load()
        } catch (error) {
          notifyError(error)
        } finally {
          setBusy('')
        }
      }, [gitBody, load, notifyError, onToast])
      const stageHunk = useCallback(async (indices) => {
        if (diff === null) return
        const parsed = gitDiffHunks(diff.diff)
        const selected = Array.isArray(indices) ? indices : parsed.hunks.map((_, index) => index)
        setBusy('hunk')
        try {
          await callApi('git/stage-hunks', {
            method: 'POST',
            body: gitBody({ path: diff.path, hunks: selected, reverse: diff.staged === true }),
          })
          onToast(t('git.hunkStaged'))
          await load()
          const refreshed = await callApi('git/diff', { method: 'POST', body: gitBody({ path: diff.path, staged: diff.staged === true }) })
          setSelectedDiffLines(new Set())
          setDiff(refreshed)
        } catch (error) {
          notifyError(error)
        } finally {
          setBusy('')
        }
      }, [diff, gitBody, load, notifyError, onToast])

      const toggleDiffLine = useCallback((hunkIndex, lineIndex) => {
        const key = `${hunkIndex}:${lineIndex}`
        setSelectedDiffLines((current) => {
          const next = new Set(current)
          if (next.has(key)) next.delete(key)
          else next.add(key)
          return next
        })
      }, [])

      const stageSelectedLines = useCallback(async () => {
        if (diff === null || selectedDiffLines.size === 0) return
        const grouped = new Map()
        for (const key of selectedDiffLines) {
          const [hunkText, lineText] = String(key).split(':')
          const hunkIndex = Number(hunkText)
          if (!grouped.has(hunkIndex)) grouped.set(hunkIndex, [])
          grouped.get(hunkIndex).push(Number(lineText))
        }
        const payload = [...grouped.entries()]
          .sort((left, right) => left[0] - right[0])
          .map(([index, lines]) => ({ index, lines: lines.sort((a, b) => a - b) }))
        setBusy('hunk')
        try {
          await callApi('git/stage-hunks', {
            method: 'POST',
            body: gitBody({ path: diff.path, hunks: payload, reverse: diff.staged === true }),
          })
          onToast(t('git.hunkStaged'))
          await load()
          const refreshed = await callApi('git/diff', { method: 'POST', body: gitBody({ path: diff.path, staged: diff.staged === true }) })
          setSelectedDiffLines(new Set())
          setDiff(refreshed)
        } catch (error) {
          notifyError(error)
        } finally {
          setBusy('')
        }
      }, [diff, gitBody, load, notifyError, onToast, selectedDiffLines])
      const commit = useCallback(async (stageAll) => {
        if (message.trim() === '') return
        setBusy('commit')
        try {
          await callApi('git/commit', { method: 'POST', body: gitBody({ message, stageAll }) })
          setMessage('')
          onToast(t('git.committed'))
          await load()
        } catch (error) {
          notifyError(error)
        } finally {
          setBusy('')
        }
      }, [gitBody, load, message, notifyError, onToast])

      const initRepository = useCallback(async () => {
        setBusy('init')
        try {
          await callApi('git/init', { method: 'POST', body: { root } })
          onToast(t('git.initialized'))
          await scanRepos()
        } catch (error) {
          notifyError(error)
        } finally {
          setBusy('')
        }
      }, [notifyError, onToast, root, scanRepos])

      const loadHistory = useCallback(async (append = false, queryOverride) => {
        setHistory((current) => ({ ...current, loading: true, error: null }))
        const offset = append ? history.commits.length : 0
        const effective = (queryOverride === undefined ? historyQuery : String(queryOverride)).trim()
        try {
          const params = gitParams({ limit: 30, offset })
          if (effective !== '') params.grep = effective
          const result = await callApi('git/log', { params })
          if (!aliveRef.current) return
          const incoming = Array.isArray(result?.commits) ? result.commits : []
          setHistory((current) => ({
            loading: false,
            loaded: true,
            error: null,
            appendError: null,
            commits: append ? [...current.commits, ...incoming] : incoming,
            hasMore: result?.hasMore === true,
          }))
        } catch (error) {
          if (!aliveRef.current) return
          // A failed "load more" must keep the commits already on screen.
          setHistory((current) => (append
            ? { ...current, loading: false, error: null, appendError: error }
            : { ...current, loading: false, error }))
        }
      }, [gitParams, history.commits.length, historyQuery])

      const historySearchTimer = useRef(null)
      const changeHistorySearch = useCallback((value) => {
        setHistorySearch(value)
        if (historySearchTimer.current !== null) window.clearTimeout(historySearchTimer.current)
        historySearchTimer.current = window.setTimeout(() => {
          const next = value.trim()
          setHistoryQuery(next)
          setHistoryExpanded('')
          setHistoryFiles(null)
          setHistoryDiff(null)
          void loadHistory(false, next)
        }, 300)
      }, [loadHistory])
      useEffect(() => () => {
        if (historySearchTimer.current !== null) window.clearTimeout(historySearchTimer.current)
      }, [])

      const switchTab = useCallback((next) => {
        setTab(next)
        if (next === 'history' && history.loaded === false && history.loading === false) void loadHistory(false)
      }, [history.loaded, history.loading, loadHistory])

      const toggleCommit = useCallback(async (commit) => {
        if (historyExpanded === commit.hash) {
          setHistoryExpanded('')
          setHistoryFiles(null)
          return
        }
        setHistoryExpanded(commit.hash)
        setHistoryFiles({ hash: commit.hash, loading: true, files: [], error: null })
        try {
          const result = await callApi('git/show', { params: gitParams({ hash: commit.hash }) })
          setHistoryFiles({ hash: commit.hash, loading: false, files: Array.isArray(result?.files) ? result.files : [], error: null })
        } catch (error) {
          setHistoryFiles({ hash: commit.hash, loading: false, files: [], error })
          notifyError(error)
        }
      }, [gitParams, historyExpanded, notifyError])

      const openHistoryFile = useCallback(async (hash, path) => {
        try {
          const result = await callApi('git/show', { params: gitParams({ hash, path }) })
          setHistoryDiff({ ...result, hash, path })
        } catch (error) {
          notifyError(error)
        }
      }, [gitParams, notifyError])

      const toggleHistoryGroup = useCallback((group) => {
        setHistoryCollapsed((current) => {
          const next = new Set(current)
          if (next.has(group)) next.delete(group)
          else next.add(group)
          return next
        })
      }, [])

      const toggleHistoryDir = useCallback((key) => {
        setHistoryDirCollapsed((current) => {
          const next = new Set(current)
          if (next.has(key)) next.delete(key)
          else next.add(key)
          return next
        })
      }, [])
      const status = state.status
      const repo = status !== null && status?.repo !== false
      const repoList = Array.isArray(repos.list) ? repos.list : []
      const hasRepoScan = repos.scanned === true
      const noRepo = hasRepoScan && repoList.length === 0 && repos.error === null
      const noRepoBody = noRepo
        ? h('div', { key: 'norepo', className: 'dsh-ce-git-norepo', role: 'status' },
          h('div', { className: 'dsh-ce-git-empty' }, t('git.noRepos')),
          h('div', { className: 'dsh-ce-git-norepo-actions' },
            h('button', {
              type: 'button',
              className: 'dsh-ce-btn dsh-ce-git-init',
              disabled: busy !== '' || repos.loading,
              onClick: () => void initRepository(),
            }, t('git.initRepo')),
            h('button', {
              type: 'button',
              className: 'dsh-ce-btn dsh-ce-git-rescan',
              disabled: busy !== '' || repos.loading,
              onClick: () => void scanRepos(),
            }, t('git.rescan')),
          ))
        : null
      const repoLabel = (item) => `${item.name} — ${item.branch || t('git.detached')}${typeof item.changes === 'number' ? ` (${item.changes})` : ''}`
      const repoBar = repoList.length > 1
        ? h('div', { key: 'repobar', className: 'dsh-ce-git-repo-bar' },
          h('select', {
            className: 'dsh-ce-git-repo-select',
            value: repoRel,
            title: repoRel,
            'aria-label': t('git.selectRepo'),
            onChange: (event) => setRepoRel(event.target.value),
          }, ...repoList.map((item) => h('option', { key: item.path, value: item.path, title: item.path }, repoLabel(item)))),
          h('button', { type: 'button', className: 'dsh-ce-btn dsh-ce-git-rescan', disabled: busy !== '' || repos.loading, onClick: () => void scanRepos() }, t('git.rescan')),
          repos.truncated ? h('span', { className: 'dsh-ce-git-scan-warn', role: 'status' }, t('git.scanTruncated')) : null,
        )
        : null
      const changes = Array.isArray(status?.changes) ? status.changes : []
      const staged = changes.filter((change) => change.staged === true && change.kind !== 'conflicted')
      const unstaged = changes.filter((change) => change.staged !== true || change.kind === 'conflicted')
      const canCommit = message.trim() !== '' && staged.length > 0 && busy === ''
      const letterFor = (change) => {
        if (change.kind === 'conflicted') return 'U'
        if (change.untracked === true) return '?'
        const raw = change.staged === true ? (change.index ?? '') : (change.worktree ?? '')
        const letter = String(raw).trim()
        return letter === '' ? 'M' : letter
      }
      const toggleDir = (key) => {
        setCollapsed((current) => {
          const next = new Set(current)
          if (next.has(key)) next.delete(key)
          else next.add(key)
          return next
        })
      }
      const dirKey = (groupKey, path) => `${groupKey}:${path}`
      const visibleEntries = []
      const onFileKeyDown = (event, change, groupKey) => {
        const key = event.key
        if (key === 'Enter') {
          event.preventDefault()
          if (change.kind === 'conflicted') void openConflict(change.path)
          else void openDiff(change.path, change.staged === true && change.kind !== 'conflicted')
        } else if (key === 's') {
          if (change.staged === true && change.kind !== 'conflicted') return
          event.preventDefault()
          void stagePaths([change.path])
        } else if (key === 'u') {
          if (change.staged !== true || change.kind === 'conflicted') return
          event.preventDefault()
          void unstagePaths([change.path])
        } else if (key === 'd' || key === 'D') {
          if (change.untracked === true || change.kind === 'conflicted' || change.staged === true) return
          event.preventDefault()
          void discardPath(change.path)
        } else if (key === 'ArrowDown' || key === 'ArrowUp') {
          event.preventDefault()
          moveFocus(change.path, key === 'ArrowDown' ? 1 : -1)
        } else if (key === 'Escape') {
          event.preventDefault()
          onClose()
        }
      }
      const onDirKeyDown = (event, key, dirPath) => {
        if (event.key === 'Enter' || event.key === 'ArrowRight') {
          event.preventDefault()
          setCollapsed((current) => {
            const next = new Set(current)
            next.delete(key)
            return next
          })
        } else if (event.key === 'ArrowLeft') {
          event.preventDefault()
          setCollapsed((current) => new Set(current).add(key))
        } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault()
          moveFocus(dirPath, event.key === 'ArrowDown' ? 1 : -1)
        } else if (event.key === 'Escape') {
          event.preventDefault()
          onClose()
        }
      }
      const moveFocus = (path, delta) => {
        const index = visibleEntries.findIndex((entry) => entry.path === path)
        if (index < 0) return
        const next = Math.max(0, Math.min(visibleEntries.length - 1, index + delta))
        const target = visibleEntries[next]
        setFocusedPath(target.path)
        const node = rowRefs.current.get(target.path)
        if (node && typeof node.focus === 'function') node.focus()
      }
      const row = (change, depth = 0, groupKey = '') => {
        const stagedRow = change.staged === true && change.kind !== 'conflicted'
        const actions = []
        if (stagedRow) {
          actions.push(h('button', { key: 'unstage', type: 'button', disabled: busy !== '', onClick: () => void unstagePaths([change.path]) }, t('git.unstage')))
        } else {
          actions.push(h('button', {
            key: 'stage',
            type: 'button',
            disabled: busy !== '',
            title: change.kind === 'conflicted' ? t('git.markResolved') : undefined,
            onClick: () => void stagePaths([change.path]),
          }, t('git.stage')))
          if (change.untracked !== true && change.kind !== 'conflicted') {
            actions.push(h('button', { key: 'discard', type: 'button', disabled: busy !== '', onClick: () => void discardPath(change.path) }, t('git.discard')))
          }
        }
        actions.push(h('button', {
          key: 'diff',
          type: 'button',
          disabled: busy !== '',
          onClick: () => { if (change.kind === 'conflicted') void openConflict(change.path); else void openDiff(change.path, stagedRow) },
        }, t('git.diff')))
        return h('div', {
          key: `${groupKey}:${stagedRow ? 's' : 'u'}:${change.path}`,
          className: `dsh-ce-git-row${focusedPath === change.path ? ' is-focused' : ''}`,
          role: 'treeitem',
          tabIndex: 0,
          'aria-selected': focusedPath === change.path,
          'data-kind': change.kind,
          'data-path': change.path,
          'data-staged': stagedRow ? 'true' : undefined,
          'data-group': groupKey,
          title: change.originalPath ? `${change.originalPath} -> ${change.path}` : change.path,
          style: { paddingLeft: 8 + depth * 10 },
          ref: (node) => {
            if (node) rowRefs.current.set(change.path, node)
            else rowRefs.current.delete(change.path)
          },
          onKeyDown: (event) => onFileKeyDown(event, change, groupKey),
        },
          h('span', { className: 'dsh-ce-git-letter', 'data-kind': change.kind }, letterFor(change)),
          h('span', { className: 'dsh-ce-git-path' }, change.path.split('/').pop()),
          h('span', { className: 'dsh-ce-git-row-actions' }, ...actions),
        )
      }
      const countFiles = (node) => {
        let count = node.files.length
        for (const dir of node.dirs.values()) count += countFiles(dir)
        return count
      }
      const renderTree = (node, depth, groupKey) => {
        const out = []
        for (const dir of [...node.dirs.values()].sort((left, right) => left.name.localeCompare(right.name))) {
          const key = dirKey(groupKey, dir.path)
          const isCollapsed = collapsed.has(key)
          out.push(h('div', {
            key: `d:${key}`,
            className: `dsh-ce-git-dir${focusedPath === dir.path ? ' is-focused' : ''}`,
            role: 'treeitem',
            tabIndex: 0,
            'aria-expanded': !isCollapsed,
            'aria-selected': focusedPath === dir.path,
            'data-kind': 'dir',
            'data-path': dir.path,
            'data-group': groupKey,
            style: { paddingLeft: 8 + depth * 10 },
            ref: (element) => {
              if (element) rowRefs.current.set(dir.path, element)
              else rowRefs.current.delete(dir.path)
            },
            onClick: () => toggleDir(key),
            onKeyDown: (event) => onDirKeyDown(event, key, dir.path),
          },
            h('span', { className: 'dsh-ce-twisty' }, ceIcon(isCollapsed ? 'chevron-right' : 'chevron-down', 12)),
            h('span', { className: 'dsh-ce-git-dir-name' }, `${dir.name} (${countFiles(dir)})`),
          ))
          visibleEntries.push({ kind: 'dir', path: dir.path })
          if (!isCollapsed) out.push(...renderTree(dir, depth + 1, groupKey))
        }
        for (const change of [...node.files].sort((left, right) => left.path.localeCompare(right.path))) {
          visibleEntries.push({ kind: 'file', path: change.path })
          out.push(row(change, depth, groupKey))
        }
        return out
      }
      const buildTree = (list) => {
        const tree = { dirs: new Map(), files: [] }
        for (const change of list) {
          const segments = change.path.split('/')
          let node = tree
          for (let index = 0; index < segments.length - 1; index += 1) {
            const path = segments.slice(0, index + 1).join('/')
            if (!node.dirs.has(path)) node.dirs.set(path, { name: segments[index], path, dirs: new Map(), files: [] })
            node = node.dirs.get(path)
          }
          node.files.push(change)
        }
        return tree
      }
      const groupRows = (list, groupKey) => {
        if (view === 'list') {
          for (const change of list) visibleEntries.push({ kind: 'file', path: change.path })
          return list.map((change) => row(change, 0, groupKey))
        }
        return renderTree(buildTree(list), 0, groupKey)
      }

      const historyGroupMeta = [
        { id: 'today', label: t('git.historyToday') },
        { id: 'yesterday', label: t('git.historyYesterday') },
        { id: 'week', label: t('git.historyWeek') },
        { id: 'earlier', label: t('git.historyEarlier') },
      ]
      const historyStartOfDay = (date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
      const historyGroupOf = (iso) => {
        const date = new Date(iso)
        if (Number.isNaN(date.getTime())) return 'earlier'
        const days = Math.round((historyStartOfDay(new Date()) - historyStartOfDay(date)) / 86400000)
        if (days <= 0) return 'today'
        if (days === 1) return 'yesterday'
        if (days < 7) return 'week'
        return 'earlier'
      }
      const historyVisible = []
      const historyMoveFocus = (key, delta) => {
        const index = historyVisible.findIndex((entry) => entry.key === key)
        if (index < 0) return
        const next = historyVisible[Math.max(0, Math.min(historyVisible.length - 1, index + delta))]
        setHistoryFocus(next.key)
        const node = historyRefs.current.get(next.key)
        if (node && typeof node.focus === 'function') node.focus()
      }
      const historyStatusKind = (status) => {
        const letter = String(status ?? '').charAt(0).toUpperCase()
        if (letter === 'A') return 'added'
        if (letter === 'D') return 'deleted'
        if (letter === 'R' || letter === 'C') return 'renamed'
        return 'modified'
      }
      const refBadges = (raw) => String(raw ?? '').split(',').map((item) => item.trim()).filter((item) => item !== '').map((token, index) => {
        const kind = token.includes('HEAD') ? 'head' : token.startsWith('tag:') ? 'tag' : token.includes('/') ? 'remote' : 'branch'
        return h('span', { key: `ref:${index}`, className: 'dsh-ce-git-ref', 'data-kind': kind, title: token }, token.replace(/^tag:\s*/, ''))
      })
      const buildHistoryTree = (files) => {
        const tree = { dirs: new Map(), files: [] }
        for (const file of files) {
          const segments = String(file.path).split('/')
          let node = tree
          for (let index = 0; index < segments.length - 1; index += 1) {
            const path = segments.slice(0, index + 1).join('/')
            if (!node.dirs.has(path)) node.dirs.set(path, { name: segments[index], path, dirs: new Map(), files: [] })
            node = node.dirs.get(path)
          }
          node.files.push(file)
        }
        return tree
      }
      const historyFileCount = (node) => {
        let total = node.files.length
        for (const dir of node.dirs.values()) total += historyFileCount(dir)
        return total
      }
      const historyFileKey = (hash, path) => `${hash}:${path}`
      const historyTreeRows = (node, depth, hash) => {
        const rows = []
        for (const dir of [...node.dirs.values()].sort((left, right) => left.name.localeCompare(right.name))) {
          const key = historyFileKey(hash, dir.path)
          const closed = historyDirCollapsed.has(key)
          rows.push(h('div', {
            key: `hd:${key}`,
            className: `dsh-ce-git-log-dir${historyFocus === key ? ' is-focused' : ''}`,
            role: 'treeitem',
            tabIndex: 0,
            'data-path': dir.path,
            'aria-expanded': !closed,
            style: { paddingLeft: 16 + depth * 10 },
            ref: (node) => {
              if (node && typeof node === 'object') historyRefs.current.set(key, node)
            },
            onClick: () => toggleHistoryDir(key),
            onKeyDown: (event) => {
              if (event.key === 'Enter' || event.key === 'ArrowRight') {
                event.preventDefault()
                setHistoryDirCollapsed((current) => {
                  const next = new Set(current)
                  next.delete(key)
                  return next
                })
              } else if (event.key === 'ArrowLeft') {
                event.preventDefault()
                setHistoryDirCollapsed((current) => new Set(current).add(key))
              } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                event.preventDefault()
                historyMoveFocus(key, event.key === 'ArrowDown' ? 1 : -1)
              } else if (event.key === 'Escape') {
                event.preventDefault()
                onClose()
              }
            },
          },
            h('span', { className: 'dsh-ce-twisty' }, ceIcon(closed ? 'chevron-right' : 'chevron-down', 12)),
            h('span', { className: 'dsh-ce-git-dir-name' }, `${dir.name} (${historyFileCount(dir)})`),
          ))
          historyVisible.push({ key })
          if (!closed) rows.push(...historyTreeRows(dir, depth + 1, hash))
        }
        for (const file of [...node.files].sort((left, right) => left.path.localeCompare(right.path))) {
          const key = historyFileKey(hash, file.path)
          rows.push(h('div', {
            key: `hf:${key}`,
            className: `dsh-ce-git-log-file${historyFocus === key ? ' is-focused' : ''}`,
            role: 'treeitem',
            tabIndex: 0,
            'data-path': file.path,
            title: file.oldPath ? `${file.oldPath} -> ${file.path}` : file.path,
            style: { paddingLeft: 16 + depth * 10 },
            ref: (node) => {
              if (node && typeof node === 'object') historyRefs.current.set(key, node)
            },
            onClick: () => void openHistoryFile(hash, file.path),
            onKeyDown: (event) => {
              if (event.key === 'Enter') {
                event.preventDefault()
                void openHistoryFile(hash, file.path)
              } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                event.preventDefault()
                historyMoveFocus(key, event.key === 'ArrowDown' ? 1 : -1)
              } else if (event.key === 'Escape') {
                event.preventDefault()
                onClose()
              }
            },
          },
            h('span', { className: 'dsh-ce-git-letter', 'data-kind': historyStatusKind(file.status) }, String(file.status ?? '').charAt(0)),
            h('span', { className: 'dsh-ce-git-path' }, file.path.split('/').pop()),
          ))
          historyVisible.push({ key })
        }
        return rows
      }
      const commitRow = (commit) => {
        const expanded = historyExpanded === commit.hash
        const row = h('div', {
          key: `log:${commit.hash}`,
          className: `dsh-ce-git-log-commit${historyFocus === commit.hash ? ' is-focused' : ''}`,
          role: 'button',
          tabIndex: 0,
          'data-hash': commit.hash,
          'aria-expanded': expanded,
          ref: (node) => {
            if (node && typeof node === 'object') historyRefs.current.set(commit.hash, node)
          },
          onClick: () => void toggleCommit(commit),
          onKeyDown: (event) => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault()
              void toggleCommit(commit)
            } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault()
              historyMoveFocus(commit.hash, event.key === 'ArrowDown' ? 1 : -1)
            } else if (event.key === 'Escape') {
              event.preventDefault()
              onClose()
            }
          },
        },
          h('span', { className: 'dsh-ce-git-commit-twisty' }, ceIcon(expanded ? 'chevron-down' : 'chevron-right', 12)),
          h('span', { className: 'dsh-ce-git-commit-hash' }, commit.shortHash),
          h('span', { className: 'dsh-ce-git-commit-subject' }, commit.subject),
          h('span', { className: 'dsh-ce-git-commit-meta' }, `${commit.author} · ${String(commit.date ?? '').slice(11, 16)}`),
          ...refBadges(commit.refs),
        )
        historyVisible.push({ key: commit.hash })
        const extras = [row]
        if (expanded) {
          if (historyFiles === null || historyFiles.hash !== commit.hash) {
            extras.push(h('div', { key: `log:${commit.hash}:loading`, className: 'dsh-ce-git-hint', style: { paddingLeft: 26 } }, t('panel.loading')))
          } else if (historyFiles.error !== null) {
            extras.push(h('div', { key: `log:${commit.hash}:err`, className: 'dsh-ce-git-bad', style: { paddingLeft: 26 } }, errorText(historyFiles.error?.code, historyFiles.error?.message)))
          } else if (historyFiles.files.length === 0) {
            extras.push(h('div', { key: `log:${commit.hash}:empty`, className: 'dsh-ce-git-hint', style: { paddingLeft: 26 } }, t('git.historyNoFiles')))
          } else {
            extras.push(...historyTreeRows(buildHistoryTree(historyFiles.files), 0, commit.hash))
          }
        }
        return extras
      }

      const tabBar = h('div', { key: 'tabs', className: 'dsh-ce-git-tabs' },
        h('button', {
          key: 'changes',
          type: 'button',
          className: 'dsh-ce-git-tab',
          'data-tab': 'changes',
          'aria-selected': tab === 'changes',
          onClick: () => switchTab('changes'),
        }, t('git.tabChanges')),
        h('button', {
          key: 'history',
          type: 'button',
          className: 'dsh-ce-git-tab',
          'data-tab': 'history',
          'aria-selected': tab === 'history',
          onClick: () => switchTab('history'),
        }, t('git.tabHistory')),
      )

      const historyBar = h('div', { key: 'hbar', className: 'dsh-ce-git-history-bar' },
        h('span', { className: 'dsh-ce-git-title' }, t('git.tabHistory')),
        h('input', {
          className: 'dsh-ce-git-history-search',
          type: 'search',
          value: historySearch,
          placeholder: t('git.historySearchPlaceholder'),
          'aria-label': t('git.historySearchPlaceholder'),
          onChange: (event) => changeHistorySearch(event.target.value),
        }),
        h('span', { className: 'dsh-ce-output-spacer' }),
        h('button', { type: 'button', className: 'dsh-ce-btn dsh-ce-git-history-refresh', disabled: history.loading, onClick: () => void loadHistory(false, historySearch.trim()) }, t('git.refresh')),
      )
      const historyNeedle = historyQuery.toLowerCase()
      const historyFiltered = historyNeedle === ''
        ? history.commits
        : history.commits.filter((commit) => String(commit.shortHash ?? '').toLowerCase().includes(historyNeedle)
          || String(commit.author ?? '').toLowerCase().includes(historyNeedle)
          || String(commit.subject ?? '').toLowerCase().includes(historyNeedle))
      let historyContent
      if (history.loading && history.loaded === false) {
        historyContent = h('div', { className: 'dsh-ce-git-empty' }, t('panel.loading'))
      } else if (history.error !== null) {
        historyContent = h('div', { className: 'dsh-ce-git-bad', role: 'status' },
          state.error?.code === 'git-unavailable' ? t('git.unavailable') : errorText(history.error?.code, history.error?.message))
      } else if (history.commits.length === 0) {
        historyContent = h('div', { className: 'dsh-ce-git-empty' }, t('git.historyEmpty'))
      } else if (historyFiltered.length === 0) {
        historyContent = h('div', { className: 'dsh-ce-git-empty dsh-ce-git-history-no-match' }, t('git.historySearchEmpty'))
      } else {
        const groups = historyGroupMeta.map((meta) => ({
          ...meta,
          commits: historyFiltered.filter((commit) => historyGroupOf(commit.date) === meta.id),
        })).filter((group) => group.commits.length > 0)
        historyContent = [
          ...groups.map((group) => h('div', { key: `group:${group.id}`, className: 'dsh-ce-git-log-group' },
            h('button', {
              key: 'head',
              type: 'button',
              className: 'dsh-ce-git-log-group-head',
              'data-group': group.id,
              'aria-expanded': !historyCollapsed.has(group.id),
              onClick: () => toggleHistoryGroup(group.id),
            }, `${group.label} (${group.commits.length})`),
            ...(historyCollapsed.has(group.id) ? [] : group.commits.flatMap(commitRow)),
          )),
          history.hasMore
            ? h('button', { key: 'more', type: 'button', className: 'dsh-ce-btn dsh-ce-git-history-more', disabled: history.loading, onClick: () => void loadHistory(true) }, t('git.loadMore'))
            : null,
          history.appendError !== null
            ? h('div', { key: 'moreError', className: 'dsh-ce-git-bad dsh-ce-git-history-append-error', role: 'status' },
              t('git.loadMoreFailed'),
              h('button', { type: 'button', className: 'dsh-ce-btn dsh-ce-git-history-retry', onClick: () => void loadHistory(true) }, t('git.retry')),
            )
            : null,
          history.loading ? h('div', { key: 'hloading', className: 'dsh-ce-git-hint' }, t('panel.loading')) : null,
        ]
      }
      const historyBody = [historyBar, ...(Array.isArray(historyContent) ? historyContent : [historyContent])]

      let changesBody
      if (repos.loading && !hasRepoScan) {
        changesBody = h('div', { className: 'dsh-ce-git-empty' }, t('git.scanning'))
      } else if (repos.error !== null) {
        changesBody = h('div', { className: 'dsh-ce-git-bad', role: 'status' },
          repos.error?.code === 'git-unavailable' ? t('git.unavailable') : errorText(repos.error?.code, repos.error?.message))
      } else if (noRepo) {
        changesBody = noRepoBody
      } else if (state.loading && status === null) {
        changesBody = h('div', { className: 'dsh-ce-git-empty' }, t('panel.loading'))
      } else if (state.error !== null) {
        changesBody = h('div', { className: 'dsh-ce-git-bad', role: 'status' },
          state.error?.code === 'git-unavailable' ? t('git.unavailable') : errorText(state.error?.code, state.error?.message))
      } else if (!repo) {
        changesBody = h('div', { className: 'dsh-ce-git-empty' }, t('git.noRepo'))
      } else {
        changesBody = [
          h('div', { key: 'commit', className: 'dsh-ce-git-commit' },
            h('textarea', {
              className: 'dsh-ce-git-message',
              value: message,
              placeholder: t('git.commitPlaceholder'),
              'aria-label': t('git.commitPlaceholder'),
              spellCheck: false,
              onChange: (event) => setMessage(event.target.value),
            }),
            h('div', { className: 'dsh-ce-git-commit-actions' },
              h('button', { type: 'button', className: 'dsh-ce-btn', disabled: !canCommit, onClick: () => void commit(false) }, t('git.commit')),
              h('button', { type: 'button', className: 'dsh-ce-btn', disabled: message.trim() === '' || busy !== '', onClick: () => void commit(true) }, t('git.stageAllCommit')),
              staged.length === 0 && unstaged.length > 0 ? h('span', { className: 'dsh-ce-git-hint' }, t('git.stageFirst')) : null,
            ),
          ),
          h('div', { key: 'viewbar', className: 'dsh-ce-git-viewbar' },
            h('button', { type: 'button', className: 'dsh-ce-git-view-tree', 'aria-pressed': view === 'tree', onClick: () => setView('tree') }, t('git.viewTree')),
            h('button', { type: 'button', className: 'dsh-ce-git-view-list', 'aria-pressed': view === 'list', onClick: () => setView('list') }, t('git.viewList')),
          ),
          staged.length > 0 ? h('div', { key: 'staged', className: 'dsh-ce-git-group' },
            h('div', { className: 'dsh-ce-git-group-head' }, t('git.staged', { count: staged.length })),
            ...groupRows(staged, 'staged'),
          ) : null,
          unstaged.length > 0 ? h('div', { key: 'unstaged', className: 'dsh-ce-git-group' },
            h('div', { className: 'dsh-ce-git-group-head' }, t('git.changes', { count: unstaged.length })),
            ...groupRows(unstaged, 'unstaged'),
          ) : null,
          changes.length === 0 ? h('div', { key: 'empty', className: 'dsh-ce-git-empty' }, t('git.empty')) : null,
        ]
      }
      const body = noRepo || repos.error !== null
        ? [repoBar, changesBody].filter(Boolean)
        : [repoBar, tabBar, ...(tab === 'history' ? (Array.isArray(historyBody) ? historyBody : [historyBody]) : (Array.isArray(changesBody) ? changesBody : [changesBody]))].filter(Boolean)

      const foot = repo && tab === 'changes'
        ? h('div', { className: 'dsh-ce-git-foot' },
          h('button', { type: 'button', className: 'dsh-ce-btn', disabled: busy !== '' || unstaged.length === 0, onClick: () => void stagePaths(unstaged.map((change) => change.path)) }, t('git.stageAll')),
          h('button', { type: 'button', className: 'dsh-ce-btn', disabled: busy !== '' || staged.length === 0, onClick: () => void unstagePaths(staged.map((change) => change.path)) }, t('git.unstageAll')),
          h('span', { className: 'dsh-ce-output-spacer' }),
          h('button', { type: 'button', className: 'dsh-ce-btn', disabled: busy !== '', onClick: () => void load() }, t('git.refresh')),
        )
        : null

      const branchLabel = repo
        ? `${status.branch || t('git.detached')}${status.ahead !== null && status.ahead !== undefined ? ` ↑${status.ahead}` : ''}${status.behind !== null && status.behind !== undefined ? ` ↓${status.behind}` : ''}`
        : ''

      const parsedDiff = diff === null ? null : gitDiffHunks(diff.diff)
      const diffHeadActions = []
      if (parsedDiff !== null && parsedDiff.hunks.length > 1) {
        diffHeadActions.push(h('button', {
          key: 'all',
          type: 'button',
          className: 'dsh-ce-btn dsh-ce-git-hunks-all',
          disabled: busy !== '',
          onClick: () => void stageHunk(parsedDiff.hunks.map((_, index) => index)),
        }, diff.staged === true ? t('git.unstageAllHunks') : t('git.stageAllHunks')))
      }
      const allDiffLineKeys = []
      if (parsedDiff !== null) {
        parsedDiff.hunks.forEach((hunk, index) => {
          let ordinal = 0
          for (const line of hunk.lines.slice(1)) {
            if (line.startsWith('+') || line.startsWith('-')) {
              allDiffLineKeys.push(`${index}:${ordinal}`)
              ordinal += 1
            }
          }
        })
      }
      const diffLines = []
      if (diff !== null) {
        if (parsedDiff.hunks.length === 0) {
          String(diff.diff ?? '').split('\n').forEach((line, index) => {
            diffLines.push(h('div', { key: `line:${index}`, className: gitDiffLineClass(line) }, line === '' ? ' ' : line))
          })
        } else {
          for (const headerLine of parsedDiff.header) {
            if (headerLine === '') continue
            diffLines.push(h('div', { key: `hdr:${headerLine}`, className: gitDiffLineClass(headerLine) }, headerLine))
          }
          parsedDiff.hunks.forEach((hunk, index) => {
            diffLines.push(h('div', { key: `hunk:${index}`, className: 'dsh-ce-git-hunk-head' },
              h('span', { className: 'dsh-ce-git-diff-hunk' }, hunk.header),
              h('button', {
                type: 'button',
                className: 'dsh-ce-btn dsh-ce-git-hunk-action',
                disabled: busy !== '',
                onClick: () => void stageHunk([index]),
              }, diff.staged === true ? t('git.unstageHunk') : t('git.stageHunk')),
            ))
            let ordinal = 0
            hunk.lines.slice(1).forEach((line, lineIndex) => {
              const isChange = line.startsWith('+') || line.startsWith('-')
              const currentOrdinal = ordinal
              if (isChange) ordinal += 1
              diffLines.push(h('div', {
                key: `hunk:${index}:${lineIndex}`,
                className: `${gitDiffLineClass(line)} dsh-ce-git-diff-row`,
              },
                isChange
                  ? h('input', {
                    type: 'checkbox',
                    className: 'dsh-ce-git-line-check',
                    'data-hunk': String(index),
                    'data-line': String(currentOrdinal),
                    checked: selectedDiffLines.has(`${index}:${currentOrdinal}`),
                    'aria-label': `${diff.path} ${index}:${currentOrdinal}`,
                    disabled: busy !== '',
                    onChange: () => toggleDiffLine(index, currentOrdinal),
                  })
                  : h('span', { className: 'dsh-ce-git-line-check-gap' }),
                h('span', { className: 'dsh-ce-git-line-text' }, line === '' ? ' ' : line),
              ))
            })
          })
        }
      }
      const overlayNode = (node, expanded) => (expanded === true
        && ReactDOM !== null
        && typeof ReactDOM.createPortal === 'function'
        && typeof document !== 'undefined'
        && document !== null
        && document.body !== undefined
        && document.body !== null
        ? ReactDOM.createPortal(node, document.body)
        : node)
      const splitRows = diff !== null && parsedDiff !== null && diffExpanded === true && diffSplit === true && parsedDiff.hunks.length > 0
        ? gitSplitRows(parsedDiff)
        : null
      const splitNodes = splitRows === null ? null : splitRows.map((row, index) => {
        if (row.kind === 'hunk' || row.kind === 'meta') {
          return h('div', { key: index, className: 'dsh-ce-git-split-wide' }, row.text)
        }
        const cell = (side) => {
          const value = row[side]
          const changed = row.kind !== 'context'
          const kindClass = changed ? side === 'left' ? ' dsh-ce-git-diff-del' : ' dsh-ce-git-diff-add' : ''
          return h('div', {
            key: side,
            className: `dsh-ce-git-split-cell${kindClass}`,
            'data-empty': value === null ? 'true' : undefined,
          },
            h('span', { className: 'dsh-ce-git-split-no' }, value === null ? '' : String(value.no)),
            changed && value !== null ? h('span', { className: 'dsh-ce-git-split-sign', 'aria-hidden': true }, side === 'left' ? '−' : '+') : null,
            h('span', { className: 'dsh-ce-git-split-text' }, value === null ? '' : (value.text === '' ? ' ' : value.text)),
          )
        }
        return h('div', { key: index, className: 'dsh-ce-git-split-row' }, cell('left'), cell('right'))
      })
      const diffView = diff === null ? null : overlayNode(h('div', {
        className: 'dsh-ce-git-diff',
        ref: diffBoxRef,
        role: 'dialog',
        'aria-label': t('git.diff'),
        'data-path': diff.path,
        'data-expanded': diffExpanded === true ? 'true' : undefined,
        'data-dragging': dragging === true ? 'true' : undefined,
        'data-resizing': resizing === true ? 'true' : undefined,
        style: floatingStyle(diffPos),
      },
        h('div', {
          className: 'dsh-ce-git-diff-head',
          'data-drag-handle': diffExpanded === true ? 'true' : undefined,
          title: diffExpanded === true ? t('git.dragWindow') : undefined,
          onPointerDown: (event) => { if (diffExpanded === true) beginWindowDrag(event, setDiffPos) },
        },
          h('span', { className: 'dsh-ce-git-title' }, `${diff.path}${diff.staged === true ? ` (${t('git.stagedLabel')})` : ''}`),
          ...diffHeadActions,
          h('span', { className: 'dsh-ce-output-spacer' }),
          h('button', {
            type: 'button',
            className: 'dsh-ce-btn dsh-ce-git-diff-expand',
            'aria-pressed': diffExpanded === true ? 'true' : 'false',
            title: diffExpanded === true ? t('git.diffRestore') : t('git.diffExpand'),
            onClick: () => {
              if (diffExpanded === true) {
                setDiffExpanded(false)
                setDiffPos(null)
              } else {
                setDiffExpanded(true)
              }
            },
          }, diffExpanded === true ? t('git.diffRestore') : t('git.diffExpand')),
          diffExpanded === true ? h('button', {
            type: 'button',
            className: 'dsh-ce-btn dsh-ce-git-diff-split',
            'aria-pressed': diffSplit === true ? 'true' : 'false',
            onClick: () => setDiffSplit((current) => !current),
          }, diffSplit === true ? t('git.unified') : t('git.split')) : null,
          diffExpanded === true ? h('button', {
            type: 'button',
            className: 'dsh-ce-btn dsh-ce-git-diff-zoom-out',
            disabled: diffZoom <= 10,
            title: t('git.zoomOut'),
            onClick: () => setDiffZoom((current) => Math.max(10, current - 1)),
          }, 'A−') : null,
          diffExpanded === true ? h('button', {
            type: 'button',
            className: 'dsh-ce-btn dsh-ce-git-diff-zoom-in',
            disabled: diffZoom >= 22,
            title: t('git.zoomIn'),
            onClick: () => setDiffZoom((current) => Math.min(22, current + 1)),
          }, 'A+') : null,
          h('button', { type: 'button', className: 'dsh-ce-btn dsh-ce-git-diff-close', onClick: () => { setDiff(null); setDiffExpanded(false); setDiffPos(null) } }, t('diff.close')),
        ),
        parsedDiff !== null && parsedDiff.hunks.length > 0 ? h('div', { className: 'dsh-ce-git-line-tools' },
          h('span', { className: 'dsh-ce-git-selected-lines' }, t('git.selectedLines', { count: selectedDiffLines.size })),
          h('button', {
            type: 'button',
            className: 'dsh-ce-btn dsh-ce-git-select-all-lines',
            disabled: busy !== '' || allDiffLineKeys.length === 0,
            onClick: () => setSelectedDiffLines(new Set(allDiffLineKeys)),
          }, t('git.selectAllLines')),
          h('button', {
            type: 'button',
            className: 'dsh-ce-btn dsh-ce-git-clear-lines',
            disabled: busy !== '' || selectedDiffLines.size === 0,
            onClick: () => setSelectedDiffLines(new Set()),
          }, t('git.clearSelectedLines')),
          h('button', {
            type: 'button',
            className: 'dsh-ce-btn dsh-ce-git-stage-selected-lines',
            disabled: busy !== '' || selectedDiffLines.size === 0,
            onClick: () => void stageSelectedLines(),
          }, diff.staged === true ? t('git.unstageSelectedLines') : t('git.stageSelectedLines')),
        ) : null,
        diff.truncated === true ? h('div', { className: 'dsh-ce-git-hint dsh-ce-git-diff-truncated' }, t('git.diffTruncated')) : null,
        h('pre', {
          className: 'dsh-ce-git-diff-body',
          style: diffExpanded === true ? { fontSize: `${diffZoom}px` } : undefined,
        }, splitNodes === null
          ? diffLines
          : h('div', { className: 'dsh-ce-git-split' }, ...splitNodes)),
        diffExpanded === true ? h('div', {
          className: 'dsh-ce-git-diff-resize',
          title: t('git.resizeWindow'),
          'aria-hidden': true,
          onPointerDown: (event) => beginWindowResize(event, setDiffPos),
        }) : null,
      ), diffExpanded)

      const conflictView = conflict === null ? null : (() => {
        const data = conflict.data
        const tab = conflict.tab
        const text = data === null || data === undefined ? '' : (tab === 'base' ? data.base : tab === 'ours' ? data.ours : data.theirs)
        const missing = data !== null && data !== undefined && (text === null || data.binary === true)
        return h('div', { className: 'dsh-ce-git-conflict', role: 'dialog', 'aria-label': t('git.conflictTitle'), 'data-path': conflict.path },
          h('div', { className: 'dsh-ce-git-diff-head' },
            h('span', { className: 'dsh-ce-git-title' }, `${conflict.path} — ${t('git.conflictTitle')}`),
            h('span', { className: 'dsh-ce-output-spacer' }),
            h('button', { type: 'button', className: 'dsh-ce-btn', onClick: () => setConflict(null) }, t('diff.close')),
          ),
          h('div', { className: 'dsh-ce-git-conflict-tabs' },
            ...['base', 'ours', 'theirs'].map((name) => h('button', {
              key: name,
              type: 'button',
              className: 'dsh-ce-git-conflict-tab',
              'data-tab': name,
              'data-active': tab === name ? 'true' : undefined,
              onClick: () => setConflict((current) => current === null ? current : { ...current, tab: name }),
            }, t(name === 'base' ? 'git.base' : name === 'ours' ? 'git.ours' : 'git.theirs'))),
          ),
          h('div', { className: 'dsh-ce-git-conflict-actions' },
            h('button', { type: 'button', className: 'dsh-ce-btn', disabled: busy !== '', onClick: () => void resolveSide(conflict.path, 'ours') }, t('git.useOurs')),
            h('button', { type: 'button', className: 'dsh-ce-btn', disabled: busy !== '', onClick: () => void resolveSide(conflict.path, 'theirs') }, t('git.useTheirs')),
            h('button', { type: 'button', className: 'dsh-ce-btn', disabled: busy !== '', onClick: () => { void stagePaths([conflict.path]); setConflict(null) } }, t('git.markResolved')),
          ),
          conflict.loading === true
            ? h('div', { className: 'dsh-ce-git-empty' }, t('panel.loading'))
            : missing
              ? h('div', { className: 'dsh-ce-git-empty dsh-ce-git-conflict-missing' }, t('git.binaryStage'))
              : h('pre', { className: 'dsh-ce-git-conflict-body' }, String(text ?? '')),
        )
      })()

      const historyDiffView = historyDiff === null ? null : (() => {
        const parsed = gitDiffHunks(historyDiff.diff)
        const lines = []
        if (parsed.hunks.length === 0) {
          String(historyDiff.diff ?? '').split('\n').forEach((line, index) => {
            lines.push(h('div', { key: `hl:${index}`, className: gitDiffLineClass(line) }, line === '' ? ' ' : line))
          })
        } else {
          for (const headerLine of parsed.header) {
            if (headerLine === '') continue
            lines.push(h('div', { key: `hdr:${headerLine}`, className: gitDiffLineClass(headerLine) }, headerLine))
          }
          parsed.hunks.forEach((hunk, index) => {
            hunk.lines.forEach((line, lineIndex) => {
              lines.push(h('div', { key: `hh:${index}:${lineIndex}`, className: gitDiffLineClass(line) }, line === '' ? ' ' : line))
            })
          })
        }
        const historySplitRows = parsed.hunks.length > 0 && historyDiffExpanded === true && diffSplit === true
          ? gitSplitRows(parsed)
          : null
        const historySplitNodes = historySplitRows === null ? null : historySplitRows.map((row, index) => {
          if (row.kind === 'hunk' || row.kind === 'meta') {
            return h('div', { key: index, className: 'dsh-ce-git-split-wide' }, row.text)
          }
          const cell = (side) => {
            const value = row[side]
            const changed = row.kind !== 'context'
            const kindClass = changed ? side === 'left' ? ' dsh-ce-git-diff-del' : ' dsh-ce-git-diff-add' : ''
            return h('div', {
              key: side,
              className: `dsh-ce-git-split-cell${kindClass}`,
              'data-empty': value === null ? 'true' : undefined,
            },
              h('span', { className: 'dsh-ce-git-split-no' }, value === null ? '' : String(value.no)),
              changed && value !== null ? h('span', { className: 'dsh-ce-git-split-sign', 'aria-hidden': true }, side === 'left' ? '−' : '+') : null,
              h('span', { className: 'dsh-ce-git-split-text' }, value === null ? '' : (value.text === '' ? ' ' : value.text)),
            )
          }
          return h('div', { key: index, className: 'dsh-ce-git-split-row' }, cell('left'), cell('right'))
        })
        return overlayNode(h('div', {
          className: 'dsh-ce-git-diff dsh-ce-git-history-diff',
          ref: historyDiffBoxRef,
          role: 'dialog',
          'aria-label': t('git.tabHistory'),
          'data-hash': historyDiff.hash,
          'data-path': historyDiff.path,
          'data-expanded': historyDiffExpanded === true ? 'true' : undefined,
          'data-dragging': dragging === true ? 'true' : undefined,
          'data-resizing': resizing === true ? 'true' : undefined,
          style: floatingStyle(historyDiffPos),
        },
          h('div', {
            className: 'dsh-ce-git-diff-head',
            'data-drag-handle': historyDiffExpanded === true ? 'true' : undefined,
            title: historyDiffExpanded === true ? t('git.dragWindow') : undefined,
            onPointerDown: (event) => { if (historyDiffExpanded === true) beginWindowDrag(event, setHistoryDiffPos) },
          },
            h('span', { className: 'dsh-ce-git-title' }, `${String(historyDiff.hash ?? '').slice(0, 7)} · ${historyDiff.path}`),
            h('span', { className: 'dsh-ce-output-spacer' }),
            h('button', {
              type: 'button',
              className: 'dsh-ce-btn dsh-ce-git-diff-expand',
              'aria-pressed': historyDiffExpanded === true ? 'true' : 'false',
              title: historyDiffExpanded === true ? t('git.diffRestore') : t('git.diffExpand'),
              onClick: () => {
                if (historyDiffExpanded === true) {
                  setHistoryDiffExpanded(false)
                  setHistoryDiffPos(null)
                } else {
                  setHistoryDiffExpanded(true)
                }
              },
            }, historyDiffExpanded === true ? t('git.diffRestore') : t('git.diffExpand')),
            historyDiffExpanded === true ? h('button', {
              type: 'button',
              className: 'dsh-ce-btn dsh-ce-git-diff-split',
              'aria-pressed': diffSplit === true ? 'true' : 'false',
              onClick: () => setDiffSplit((current) => !current),
            }, diffSplit === true ? t('git.unified') : t('git.split')) : null,
            historyDiffExpanded === true ? h('button', {
              type: 'button',
              className: 'dsh-ce-btn dsh-ce-git-diff-zoom-out',
              disabled: diffZoom <= 10,
              title: t('git.zoomOut'),
              onClick: () => setDiffZoom((current) => Math.max(10, current - 1)),
            }, 'A−') : null,
            historyDiffExpanded === true ? h('button', {
              type: 'button',
              className: 'dsh-ce-btn dsh-ce-git-diff-zoom-in',
              disabled: diffZoom >= 22,
              title: t('git.zoomIn'),
              onClick: () => setDiffZoom((current) => Math.min(22, current + 1)),
            }, 'A+') : null,
            h('button', { type: 'button', className: 'dsh-ce-btn', onClick: () => { setHistoryDiff(null); setHistoryDiffExpanded(false); setHistoryDiffPos(null) } }, t('diff.close')),
          ),
          historyDiff.truncated === true ? h('div', { className: 'dsh-ce-git-hint dsh-ce-git-diff-truncated' }, t('git.diffTruncated')) : null,
          h('pre', {
            className: 'dsh-ce-git-diff-body',
            style: historyDiffExpanded === true ? { fontSize: `${diffZoom}px` } : undefined,
          }, historySplitNodes === null
            ? lines
            : h('div', { className: 'dsh-ce-git-split' }, ...historySplitNodes)),
          historyDiffExpanded === true ? h('div', {
            className: 'dsh-ce-git-diff-resize',
            title: t('git.resizeWindow'),
            'aria-hidden': true,
            onPointerDown: (event) => beginWindowResize(event, setHistoryDiffPos),
          }) : null,
        ), historyDiffExpanded)
      })()

      return h('div', { className: 'dsh-ce-git-panel', role: 'dialog', 'aria-label': t('git.title') },
        h('div', { className: 'dsh-ce-git-head' },
          h('span', { className: 'dsh-ce-git-title' }, t('git.title')),
          repo ? h('span', { className: 'dsh-ce-git-branch', title: branchLabel }, branchLabel) : null,
          h('span', { className: 'dsh-ce-output-spacer' }),
          h('button', { type: 'button', className: 'dsh-ce-btn dsh-ce-git-refresh', disabled: busy !== '', onClick: () => void load() }, t('git.refresh')),
          h('button', { type: 'button', className: 'dsh-ce-btn', onClick: onClose, title: t('diff.close') }, t('diff.close')),
        ),
        h('div', { className: 'dsh-ce-git-body' }, ...(Array.isArray(body) ? body : [body])),
        foot,
        diffView,
        conflictView,
        historyDiffView,
      )
    }

    function PanelInner(props) {
      const tabInfo = useTabInfoSafe(props)
      const sessionId = typeof props.sessionId === 'string' ? props.sessionId : ''
      const useSessions = props.useSessions
      const cwd = typeof useSessions === 'function'
        ? useSessions((sessions) => sessions?.byId?.[sessionId]?.cwd ?? '')
        : ''
      const inputActions = props !== null && typeof props === 'object' ? props.inputActions : undefined

      const [root, setRoot] = useState('')
      const [rootDraft, setRootDraft] = useState('')
      const [tabs, setTabs] = useState([])
      const [activeIndex, setActiveIndex] = useState(0)
      const [status, setStatus] = useState({ kind: 'idle', message: null })
      const [quickOpen, setQuickOpen] = useState(false)
      const [reloadToken, setReloadToken] = useState(0)
      const [gitPanel, setGitPanel] = useState(false)
      const [trashOpen, setTrashOpen] = useState(false)
      const [gitChangeTick, setGitChangeTick] = useState(0)
      const [cursor, setCursor] = useState({ line: 1, col: 1 })
      const [modeMenu, setModeMenu] = useState(null)
      const [output, setOutput] = useState({ open: false, running: false, mode: 'file', path: '', result: null, error: null })
      const [follow, setFollow] = useState(true)
      const [watchState, setWatchState] = useState('idle')
      const [toast, setToast] = useState('')
      const [envs, setEnvs] = useState({ interpreters: [], active: null })
      const [envPicker, setEnvPicker] = useState(false)
      const [envBusy, setEnvBusy] = useState(false)
      const [envError, setEnvError] = useState(null)
      const [tests, setTests] = useState({ path: '', items: [], loading: false, error: null })
      const [outputTab, setOutputTab] = useState('output')
      const [launchMenu, setLaunchMenu] = useState(null)
      const [launchData, setLaunchData] = useState({ configs: [], found: false, error: null, file: '' })
      const [commandOpen, setCommandOpen] = useState(false)
      const [outlineOpen, setOutlineOpen] = useState(false)
      const [outline, setOutline] = useState({ path: '', loading: false, symbols: [], error: null })
      const [formatOnSave, setFormatOnSave] = useState(false)
      const [trashMode, setTrashMode] = useState('workspace')
      const [trashToken, setTrashToken] = useState(0)
      const [pendingJump, setPendingJump] = useState(null)
      const [findOpen, setFindOpen] = useState(false)
      const [findQuery, setFindQuery] = useState('')
      const [findReplacement, setFindReplacement] = useState('')
      const [findCase, setFindCase] = useState(false)
      const [findWord, setFindWord] = useState(false)
      const [findRegex, setFindRegex] = useState(false)
      const [findFocus, setFindFocus] = useState('query')
      const [findAt, setFindAt] = useState(0)
      const [searchOpen, setSearchOpen] = useState(false)
      const [dialog, setDialog] = useState(null)
      const [outputHeight, setOutputHeight] = useState(() => readStoredOutputHeight())
      const [resizingOutput, setResizingOutput] = useState(false)
      const [terminalText, setTerminalText] = useState('')
      const [terminalCwd, setTerminalCwd] = useState('')
      const [terminalInput, setTerminalInput] = useState('')
      const [terminalHistory, setTerminalHistory] = useState([])
      const [terminalHistoryIndex, setTerminalHistoryIndex] = useState(-1)
      const [terminalRunning, setTerminalRunning] = useState(false)
      const runAbortRef = useRef(null)
      const lintTimer = useRef(0)
      const savingRef = useRef(new Set())
      const changeRef = useRef(null)
      const quickInputRef = useRef(null)
      const commandInputRef = useRef(null)
      const findInputRef = useRef(null)
      const findReplaceRef = useRef(null)
      const dialogInputRef = useRef(null)
      const dialogWaiterRef = useRef(null)
      const dialogSeqRef = useRef(0)
      const watchReloadTimer = useRef(0)
      const textareaRef = useRef(null)
      const rootRef = useRef(null)
      const outputHeightRef = useRef(outputHeight)
      const outputDragRef = useRef(null)
      const terminalAbortRef = useRef(null)
      const terminalInputRef = useRef(null)
      const terminalOutRef = useRef(null)
      const ansiStripperRef = useRef(null)
      if (ansiStripperRef.current === null) ansiStripperRef.current = createAnsiStripper()
      const tabsRef = useRef([])
      tabsRef.current = tabs
      const activeIndexRef = useRef(activeIndex)
      activeIndexRef.current = activeIndex
      const storedRef = useRef(null)

      const active = tabs[activeIndex] ?? null
      const findText = active?.text ?? ''
      const findResult = useMemo(
        () => (findOpen
          ? collectMatches(findText, findQuery, { caseSensitive: findCase, wholeWord: findWord, regex: findRegex })
          : { matches: [], overflow: false, invalid: false }),
        [findOpen, findText, findQuery, findCase, findWord, findRegex],
      )
      const findMatches = findResult.matches
      const findOverflow = findResult.overflow
      const findInvalid = findResult.invalid
      const findPosition = findMatches.length === 0 ? 0 : Math.min(findAt, findMatches.length - 1)
      const styleRef = useRef(false)
      if (!styleRef.current) styleRef.current = true

      // Restore per-session state once cwd is known.
      useEffect(() => {
        if (root !== '' || cwd === '') return
        const stored = readStored(sessionId)
        storedRef.current = stored
        const nextRoot = stored?.root && stored.root !== '' ? stored.root : cwd
        setRoot(nextRoot)
        setRootDraft(nextRoot)
      }, [cwd, root, sessionId])

      useEffect(() => {
        if (root === '') return
        const stored = storedRef.current
        if (!stored || stored.root !== root || stored.tabs.length === 0) return
        storedRef.current = null
        void (async () => {
          const restored = []
          for (const path of stored.tabs) {
            try {
              let payload
              if (needsRawBytes(path)) {
                payload = { path, text: '', eol: '\n', mtimeMs: 0, readOnly: true }
              } else {
                try {
                  payload = await callApi('file', { params: { root, path } })
                } catch (error) {
                  if (viewerKindOf(path) === null) throw error
                  payload = { path, text: '', eol: '\n', mtimeMs: 0, readOnly: true }
                }
              }
              restored.push(makeTab(payload, stored.modes?.[path]))
            } catch (error) {
              /* a stale tab is skipped */
            }
          }
          if (restored.length === 0) return
          setTabs((current) => (current.length > 0 ? current : restored))
          setActiveIndex((index) => (index < restored.length ? index : 0))
        })()
      }, [root])

      useEffect(() => {
        if (root === '') return
        const modes = {}
        for (const tab of tabs) modes[tab.path] = tab.mode
        writeStored(sessionId, { root, tabs: tabs.map((tab) => tab.path), active: activeIndex, modes })
      }, [root, tabs, activeIndex, sessionId])

      /* ---- in-panel dialog API ------------------------------------------ */

      const settleDialog = useCallback((value) => {
        const waiter = dialogWaiterRef.current
        dialogWaiterRef.current = null
        setDialog(null)
        if (waiter !== null && typeof waiter.resolve === 'function') waiter.resolve(value)
      }, [])

      const openDialog = useCallback((next) => {
        const previous = dialogWaiterRef.current
        dialogWaiterRef.current = null
        // A second dialog replaces the first one; resolve the old promise as cancelled.
        if (previous !== null && typeof previous.resolve === 'function') {
          previous.resolve(previous.kind === 'confirm' ? false : null)
        }
        dialogSeqRef.current += 1
        const initial = typeof next.initial === 'string' ? next.initial : ''
        const kind = next.kind === 'confirm' ? 'confirm' : 'input'
        let resolveDialog = null
        const promise = new Promise((resolve) => { resolveDialog = resolve })
        dialogWaiterRef.current = { resolve: resolveDialog, kind }
        setDialog({
          id: dialogSeqRef.current,
          kind,
          title: typeof next.title === 'string' ? next.title : '',
          message: typeof next.message === 'string' ? next.message : '',
          initial,
          value: initial,
          placeholder: typeof next.placeholder === 'string' ? next.placeholder : '',
          confirmLabel: typeof next.confirmLabel === 'string' ? next.confirmLabel : undefined,
          resolve: resolveDialog,
        })
        return promise
      }, [])

      const askText = useCallback((options = {}) => openDialog({ ...options, kind: 'input' }), [openDialog])
      const askConfirm = useCallback((options = {}) => openDialog({ ...options, kind: 'confirm' }), [openDialog])
      const dialogKind = dialog === null ? null : dialog.kind
      const dialogId = dialog === null ? null : dialog.id
      const changeDialogValue = useCallback((value) => {
        setDialog((current) => (current === null ? current : { ...current, value }))
      }, [])
      const confirmDialog = useCallback((value) => settleDialog(value), [settleDialog])
      const cancelDialog = useCallback(() => settleDialog(dialogKind === 'confirm' ? false : null), [dialogKind, settleDialog])

      // Focus the input of a freshly opened dialog.
      useEffect(() => {
        if (dialogId === null) return undefined
        const timer = window.setTimeout(() => {
          const input = dialogInputRef.current
          if (input && typeof input.focus === 'function') input.focus()
        }, 0)
        return () => window.clearTimeout(timer)
      }, [dialogId])

      const closeTab = useCallback(async (index) => {
        const target = tabsRef.current[index]
        if (!target) return
        if (target.dirty) {
          const confirmed = await askConfirm({ title: t('panel.close'), message: t('panel.closeDirty') })
          if (confirmed !== true) return
        }
        setTabs((current) => current.filter((_, at) => at !== index))
        setActiveIndex((current) => {
          if (current > index) return current - 1
          if (current === index) return Math.max(0, Math.min(current, tabsRef.current.length - 2))
          return current
        })
      }, [askConfirm])

      // A rename keeps the open buffers, only their path/title follow the new name.
      const renameTabsForPath = useCallback((from, to) => {
        if (typeof from !== 'string' || typeof to !== 'string' || from === '' || to === '') return
        setTabs((current) => current.map((tab) => {
          if (tab.path === from) return { ...tab, path: to }
          if (tab.path.startsWith(`${from}/`)) return { ...tab, path: `${to}${tab.path.slice(from.length)}` }
          return tab
        }))
      }, [])

      // Deleting a path closes every tab that lived under it (no extra confirm: the
      // user already confirmed the delete itself).
      const closeTabsForPath = useCallback((target) => {
        if (typeof target !== 'string' || target === '') return
        const doomed = new Set()
        tabsRef.current.forEach((tab, index) => {
          if (tab.path === target || tab.path.startsWith(`${target}/`)) doomed.add(index)
        })
        if (doomed.size === 0) return
        const nextTabs = tabsRef.current.filter((_, index) => !doomed.has(index))
        setTabs(nextTabs)
        setActiveIndex((current) => (nextTabs.length === 0 ? 0 : Math.min(current, nextTabs.length - 1)))
      }, [])

      const openPath = useCallback(async (path, options = {}) => {
        // Tree clicks put the file's tab first while follow-along is on; SSE opens and
        // quick open keep appending so external changes do not reorder the tab bar.
        const pinFirst = options?.fromTree === true && follow === true
        const existing = tabsRef.current.findIndex((tab) => tab.path === path)
        if (existing >= 0) {
          if (pinFirst && existing !== 0) {
            setTabs((current) => {
              const at = current.findIndex((tab) => tab.path === path)
              if (at <= 0) return current
              const next = [...current]
              const [moved] = next.splice(at, 1)
              next.unshift(moved)
              return next
            })
            setActiveIndex(0)
          } else {
            setActiveIndex(existing)
          }
          setStatus({ kind: 'idle', message: null })
          return
        }
        setStatus({ kind: 'loading', message: t('panel.loading') })
        try {
          let payload
          if (needsRawBytes(path)) {
            payload = { path, text: '', eol: '\n', mtimeMs: 0, readOnly: true }
          } else {
            try {
              payload = await callApi('file', { params: { root, path } })
            } catch (error) {
              // A CSV/HTML file above the text limit still previews from raw bytes.
              if (viewerKindOf(path) === null) throw error
              payload = { path, text: '', eol: '\n', mtimeMs: 0, readOnly: true }
            }
          }
          const tab = makeTab(payload)
          setTabs((current) => {
            if (current.some((item) => item.path === tab.path)) return current
            return pinFirst ? [tab, ...current] : [...current, tab]
          })
          setActiveIndex(pinFirst ? 0 : tabsRef.current.length)
          setStatus({ kind: 'idle', message: null })
        } catch (error) {
          setStatus({ kind: 'error', message: errorText(error.code, error.message) })
        }
      }, [follow, root])

      const updateActive = useCallback((patch) => {
        setTabs((current) => current.map((tab, index) => (index === activeIndex ? { ...tab, ...patch } : tab)))
      }, [activeIndex])

      const applyMode = useCallback((mode) => {
        setTabs((current) => current.map((tab, index) => (index === activeIndex ? { ...tab, mode } : tab)))
        setModeMenu(null)
      }, [activeIndex])

      // Tab context menu: the same actions a VS Code tab offers, minus sharing.
      const flashTimer = useRef(0)
      const [toastAction, setToastAction] = useState(null)
      const flash = useCallback((message, options = {}) => {
        const action = typeof options?.onAction === 'function' && typeof options?.actionLabel === 'string'
          ? { label: options.actionLabel, run: options.onAction }
          : null
        setToast(message ?? '')
        setToastAction(action)
        window.clearTimeout(flashTimer.current)
        const ms = Number(options?.ms) > 0 ? Number(options.ms) : (action === null ? 2400 : 6000)
        flashTimer.current = window.setTimeout(() => {
          setToast('')
          setToastAction(null)
        }, ms)
      }, [])
      const dismissToast = useCallback(() => {
        window.clearTimeout(flashTimer.current)
        setToast('')
        setToastAction(null)
      }, [])
      const runToastAction = useCallback(() => {
        const action = toastAction
        dismissToast()
        if (action !== null) action.run()
      }, [dismissToast, toastAction])

      const [tabMenu, setTabMenu] = useState(null)
      const [selection, setSelection] = useState({ start: 0, end: 0 })
      const [selectionMenu, setSelectionMenu] = useState(null)
      const undoStackRef = useRef([])
      const redoStackRef = useRef([])
      const [treeMenuOpen, setTreeMenuOpen] = useState(false)
      const treeMenuCloseRef = useRef(null)
      const [revealToken, setRevealToken] = useState(0)
      const [rootMenu, setRootMenu] = useState(null)
      const [actionMenu, setActionMenu] = useState(null)
      const [collapseToken, setCollapseToken] = useState(0)
      const rootMoreRef = useRef(null)
      const actionMoreRef = useRef(null)

      // Splitter: drag/keyboard resizable tree width, persisted per profile.
      const SIDE_MIN_WIDTH = 160
      const SIDE_MAX_WIDTH = 560
      const SIDE_DEFAULT_WIDTH = 240
      const SIDE_STORAGE_KEY = 'dsh-code-editor:side-width'
      const readStoredSideWidth = () => {
        try {
          const raw = window.localStorage.getItem(SIDE_STORAGE_KEY)
          const value = Number(raw)
          if (Number.isFinite(value) && value >= SIDE_MIN_WIDTH && value <= SIDE_MAX_WIDTH) return Math.round(value)
        } catch {}
        return SIDE_DEFAULT_WIDTH
      }
      const [sideWidth, setSideWidth] = useState(readStoredSideWidth)
      const [sideDragging, setSideDragging] = useState(false)
      const bodyRef = useRef(null)
      const sideDragRef = useRef(null)
      const sideMaxWidth = useCallback(() => {
        const container = bodyRef.current?.clientWidth || window.innerWidth || 900
        return Math.max(SIDE_MIN_WIDTH, Math.min(SIDE_MAX_WIDTH, Math.floor(container * 0.6)))
      }, [])
      const applySideWidth = useCallback((next) => {
        setSideWidth((current) => {
          const raw = typeof next === 'function' ? next(current) : next
          const clamped = Math.max(SIDE_MIN_WIDTH, Math.min(sideMaxWidth(), Math.round(Number(raw) || SIDE_DEFAULT_WIDTH)))
          try { window.localStorage.setItem(SIDE_STORAGE_KEY, String(clamped)) } catch {}
          return clamped
        })
      }, [sideMaxWidth])
      useEffect(() => {
        const onResize = () => applySideWidth((current) => current)
        window.addEventListener('resize', onResize)
        return () => window.removeEventListener('resize', onResize)
      }, [applySideWidth])
      const beginSideDrag = useCallback((event) => {
        if (event?.button !== undefined && event.button !== 0) return
        event?.preventDefault?.()
        event?.stopPropagation?.()
        sideDragRef.current = { startX: Number(event?.clientX) || 0, startWidth: sideWidth }
        setSideDragging(true)
        try { event?.currentTarget?.setPointerCapture?.(event.pointerId) } catch {}
        try {
          if (document.body?.style) {
            document.body.style.userSelect = 'none'
            document.body.style.cursor = 'col-resize'
          }
        } catch {}
      }, [sideWidth])
      const moveSideDrag = useCallback((event) => {
        const drag = sideDragRef.current
        if (drag === null) return
        event?.preventDefault?.()
        const delta = (Number(event?.clientX) || 0) - drag.startX
        applySideWidth(drag.startWidth + delta)
      }, [applySideWidth])
      const endSideDrag = useCallback((event) => {
        if (sideDragRef.current === null) return
        sideDragRef.current = null
        setSideDragging(false)
        try { event?.currentTarget?.releasePointerCapture?.(event.pointerId) } catch {}
        try {
          if (document.body?.style) {
            document.body.style.userSelect = ''
            document.body.style.cursor = ''
          }
        } catch {}
      }, [])
      const resetSideWidth = useCallback(() => {
        applySideWidth(SIDE_DEFAULT_WIDTH)
      }, [applySideWidth])
      const handleSplitterKey = useCallback((event) => {
        const step = event?.shiftKey === true ? 48 : 16
        let next = null
        if (event?.key === 'ArrowLeft') next = sideWidth - step
        else if (event?.key === 'ArrowRight') next = sideWidth + step
        else if (event?.key === 'Home') next = SIDE_DEFAULT_WIDTH
        if (next === null) return
        event.preventDefault?.()
        event.stopPropagation?.()
        applySideWidth(next)
      }, [applySideWidth, sideWidth])

      const placeMenu = useCallback((element, width = 224, height = 340) => {
        const rect = element && typeof element.getBoundingClientRect === 'function'
          ? element.getBoundingClientRect()
          : { left: 8, right: 8, top: 34, bottom: 34 }
        const viewportWidth = window.innerWidth || 1200
        const viewportHeight = window.innerHeight || 800
        const left = Math.max(8, Math.min(rect.left, viewportWidth - width - 8))
        const below = rect.bottom + 4
        const top = below + height > viewportHeight - 8
          ? Math.max(8, rect.top - height - 4)
          : below
        return { left, top }
      }, [])

      const openRootMenu = useCallback((element) => {
        setActionMenu(null)
        setRootMenu({ ...placeMenu(element, 224, 120), anchor: element })
      }, [placeMenu])
      const openActionMenu = useCallback((element) => {
        setRootMenu(null)
        setActionMenu({ ...placeMenu(element, 224, 340), anchor: element })
      }, [placeMenu])

      useEffect(() => {
        if (rootMenu === null && actionMenu === null) return undefined
        const onPointerDown = (event) => {
          const target = event.target
          if (target && typeof target.closest === 'function'
            && (target.closest('.dsh-ce-root-menu') !== null
              || target.closest('.dsh-ce-action-menu') !== null
              || target.closest('.dsh-ce-root-more') !== null
              || target.closest('.dsh-ce-act-more') !== null)) return
          setRootMenu(null)
          setActionMenu(null)
        }
        const onKeyDown = (event) => {
          if (event.key !== 'Escape') return
          setRootMenu(null)
          setActionMenu(null)
        }
        window.addEventListener('mousedown', onPointerDown)
        window.addEventListener('keydown', onKeyDown)
        return () => {
          window.removeEventListener('mousedown', onPointerDown)
          window.removeEventListener('keydown', onKeyDown)
        }
      }, [actionMenu, rootMenu])

      // Every tab click bumps the token so clicking the already-active tab still asks
      // the tree to scroll its row into view.
      const activateTab = useCallback((index) => {
        setActiveIndex(index)
        setRevealToken((current) => current + 1)
      }, [])

      const closeTreeMenu = useCallback(() => {
        const close = treeMenuCloseRef.current
        if (typeof close === 'function') close()
      }, [])

      const handleTreeMenuOpenChange = useCallback((open) => {
        setTreeMenuOpen(open === true)
        if (open === true) {
          setTabMenu(null)
          setSelectionMenu(null)
          setModeMenu(null)
          setLaunchMenu(null)
        }
      }, [])

      const handleTreeMenuBeforeOpen = useCallback(() => {
        setTabMenu(null)
        setSelectionMenu(null)
      }, [])

      const recordSelection = useCallback((range) => {
        if (range === null || range === undefined || typeof range !== 'object') return
        const start = Number(range.start)
        const end = Number(range.end)
        if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
          setSelection({ start: 0, end: 0 })
          return
        }
        setSelection({ start, end })
      }, [])

      const clearSelection = useCallback(() => {
        setSelection({ start: 0, end: 0 })
      }, [])

      const openSelectionMenu = useCallback((event) => {
        if (event === null || event === undefined) return
        const area = event.target ?? event.currentTarget ?? null
        const tab = tabsRef.current[activeIndex] ?? null
        if (tab === null) return
        const areaStart = area !== null && area !== undefined ? Number(area.selectionStart) : Number.NaN
        const areaEnd = area !== null && area !== undefined ? Number(area.selectionEnd) : Number.NaN
        const rawStart = Number.isFinite(areaStart) ? areaStart : selection.start
        const rawEnd = Number.isFinite(areaEnd) ? areaEnd : selection.end
        // The standard edit items (paste/select-all) need the collapsed caret too, so the
        // menu opens with no selection as well; selection-only items are disabled inside.
        const start = Math.max(0, Math.min(rawStart, rawEnd, tab.text.length))
        const end = Math.max(start, Math.min(Math.max(rawStart, rawEnd), tab.text.length))
        if (typeof event.preventDefault === 'function') event.preventDefault()
        if (typeof event.stopPropagation === 'function') event.stopPropagation()
        const x = Number(event.clientX) || 24
        const y = Number(event.clientY) || 52
        const left = Math.max(8, Math.min(x, (window.innerWidth || 1200) - 224))
        const top = Math.max(8, Math.min(y, (window.innerHeight || 800) - 48))
        setTabMenu(null)
        closeTreeMenu()
        setSelection({ start, end })
        setSelectionMenu({ left, top, start, end, path: tab.path })
      }, [activeIndex, closeTreeMenu, selection.end, selection.start])

      const writeClipboard = useCallback(async (text) => {
        try {
          if (navigator !== undefined && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
            await navigator.clipboard.writeText(text)
            return true
          }
        } catch {
          /* fall through to the failure toast */
        }
        return false
      }, [])

      const revealPath = useCallback(async (relPath) => {
        try {
          await callApi('reveal', { method: 'POST', body: { root, path: relPath } })
          flash(t('reveal.done'))
        } catch (error) {
          flash(t('reveal.failed', { message: errorText(error.code, error.message) }))
        }
      }, [flash, root])

      // Insert a file mention into the current chat draft. The span comes from the
      // compose box so the mention lands where the caret already is.
      const addFileToChat = useCallback(async (path) => {
        if (mentionNeedsCopyFallback(path)) {
          const copied = await writeClipboard(`@${path}`)
          flash(copied ? t('tab.fileMentionCopiedSpecial') : t('tab.fileCopyFailed'))
          return
        }
        const mention = `${formatFileMention(path)} `
        const actions = inputActions
        if (actions !== null && actions !== undefined
          && typeof actions.captureInsertion === 'function'
          && typeof actions.insertText === 'function') {
          let accepted = false
          try {
            const span = actions.captureInsertion()
            accepted = actions.insertText(mention, span) !== false
          } catch {
            accepted = false
          }
          if (accepted) {
            flash(t('selection.added'))
            return
          }
          const copied = await writeClipboard(mention)
          flash(copied ? t('tab.fileCopiedFallback') : t('tab.fileCopyFailed'))
          return
        }
        const copied = await writeClipboard(mention)
        flash(copied ? t('tab.fileCopied') : t('tab.fileCopyFailed'))
      }, [flash, inputActions, writeClipboard])

      const addSelectionToChat = useCallback(async () => {
        const menu = selectionMenu
        const tab = tabsRef.current[activeIndex] ?? null
        if (menu === null || tab === null) {
          setSelectionMenu(null)
          return
        }
        const start = Math.max(0, Math.min(menu.start, tab.text.length))
        const end = Math.max(start, Math.min(menu.end, tab.text.length))
        const language = tab.mode === MODE_TEXT ? 'text' : languageOf(tab.path)
        const quote = buildSelectionQuote({ path: tab.path, text: tab.text, start, end, language })
        setSelectionMenu(null)
        const restoreFocus = () => {
          const area = textareaRef.current
          if (area === null || area === undefined) return
          if (typeof area.focus === 'function') area.focus()
          try {
            if (typeof area.setSelectionRange === 'function') area.setSelectionRange(start, end)
          } catch {
            /* selection restore is best-effort */
          }
        }
        if (inputActions !== null && inputActions !== undefined && typeof inputActions.insertQuote === 'function') {
          let accepted = false
          try {
            accepted = inputActions.insertQuote(quote.markdown) !== false
          } catch {
            accepted = false
          }
          if (accepted) {
            flash(t('selection.added'))
            restoreFocus()
            return
          }
          const copied = await writeClipboard(quote.markdown)
          flash(copied ? t('selection.fallbackCopied') : t('selection.copyFailed'))
          restoreFocus()
          return
        }
        const copied = await writeClipboard(quote.markdown)
        flash(copied ? t('selection.copied') : t('selection.copyFailed'))
        restoreFocus()
      }, [activeIndex, flash, inputActions, selectionMenu, writeClipboard])

      const pushUndoSnapshot = useCallback((previousText) => {
        const tab = tabsRef.current[activeIndex] ?? null
        if (tab === null) return
        const area = textareaRef.current
        const rawStart = area !== null && area !== undefined ? Number(area.selectionStart) : 0
        const rawEnd = area !== null && area !== undefined ? Number(area.selectionEnd) : rawStart
        const start = Number.isFinite(rawStart) ? rawStart : 0
        const end = Number.isFinite(rawEnd) ? rawEnd : start
        undoStackRef.current = [...undoStackRef.current, { path: tab.path, text: previousText, start, end }].slice(-50)
        redoStackRef.current = []
      }, [activeIndex])

      const restoreAreaSelection = useCallback((start, end) => {
        const apply = () => {
          const area = textareaRef.current
          if (area === null || area === undefined) return
          try {
            if (typeof area.focus === 'function') area.focus()
            if (typeof area.setSelectionRange === 'function') area.setSelectionRange(start, end)
          } catch {
            /* focus/selection restore is best-effort */
          }
        }
        if (typeof requestAnimationFrame === 'function') requestAnimationFrame(apply)
        else apply()
      }, [])

      const replaceActiveText = useCallback((nextText, selectionStart, selectionEnd) => {
        const tab = tabsRef.current[activeIndex] ?? null
        if (tab === null) return
        updateActive({ text: nextText, dirty: nextText !== tab.savedText })
        setSelection({ start: selectionStart, end: selectionEnd })
        restoreAreaSelection(selectionStart, selectionEnd)
      }, [activeIndex, restoreAreaSelection, updateActive])

      // execCommand first (it preserves the browser's native undo grouping), then the
      // lightweight snapshot stack for environments where the controlled textarea does
      // not reflect the DOM edit in React state.
      const applyHistory = useCallback((direction) => {
        const tab = tabsRef.current[activeIndex] ?? null
        if (tab === null) {
          setSelectionMenu(null)
          return
        }
        setSelectionMenu(null)
        // A tab switch (or tab close) during the synchronous execCommand call is not
        // expected, but the same path check keeps the snapshot stack honest.
        const activeTab = tabsRef.current[activeIndexRef.current] ?? null
        if (activeTab === null || activeTab.path !== tab.path) {
          undoStackRef.current = []
          redoStackRef.current = []
          flash(t('selection.tabChanged'))
          return
        }
        const area = textareaRef.current
        try {
          if (area !== null && area !== undefined && typeof area.focus === 'function') area.focus()
          if (typeof document !== 'undefined' && typeof document.execCommand === 'function') {
            const handled = document.execCommand(direction === 'undo' ? 'undo' : 'redo') === true
            const domText = area !== null && area !== undefined && typeof area.value === 'string' ? area.value : null
            if (handled && domText !== null && domText !== tab.text) {
              const rawStart = Number(area.selectionStart)
              const rawEnd = Number(area.selectionEnd)
              const start = Number.isFinite(rawStart) ? rawStart : 0
              const end = Number.isFinite(rawEnd) ? rawEnd : start
              replaceActiveText(domText, start, end)
              return
            }
          }
        } catch {
          /* fall through to the snapshot stack */
        }
        const stack = direction === 'undo' ? undoStackRef : redoStackRef
        const other = direction === 'undo' ? redoStackRef : undoStackRef
        const entry = stack.current[stack.current.length - 1]
        if (entry === undefined || entry.path !== tab.path) {
          flash(t(direction === 'undo' ? 'selection.undoEmpty' : 'selection.redoEmpty'))
          return
        }
        stack.current = stack.current.slice(0, -1)
        other.current = [...other.current, { path: tab.path, text: tab.text, start: selection.start, end: selection.end }].slice(-50)
        replaceActiveText(entry.text, entry.start, entry.end)
      }, [activeIndex, flash, replaceActiveText, selection.end, selection.start])

      const cutSelection = useCallback(async () => {
        const menu = selectionMenu
        const tab = tabsRef.current[activeIndex] ?? null
        if (menu === null || tab === null) {
          setSelectionMenu(null)
          return
        }
        const start = Math.max(0, Math.min(menu.start, tab.text.length))
        const end = Math.max(start, Math.min(menu.end, tab.text.length))
        if (end <= start) return
        setSelectionMenu(null)
        const copied = await writeClipboard(tab.text.slice(start, end))
        if (!copied) {
          flash(t('selection.copyFailed'))
          return
        }
        // The clipboard write is async: never edit a background buffer if the user
        // switched tabs while waiting.
        const activeTab = tabsRef.current[activeIndexRef.current] ?? null
        if (activeTab === null || activeTab.path !== tab.path) {
          flash(t('selection.tabChanged'))
          return
        }
        pushUndoSnapshot(tab.text)
        replaceActiveText(`${tab.text.slice(0, start)}${tab.text.slice(end)}`, start, start)
      }, [activeIndex, flash, pushUndoSnapshot, replaceActiveText, selectionMenu, writeClipboard])

      const copySelection = useCallback(async () => {
        const menu = selectionMenu
        const tab = tabsRef.current[activeIndex] ?? null
        if (menu === null || tab === null) {
          setSelectionMenu(null)
          return
        }
        const start = Math.max(0, Math.min(menu.start, tab.text.length))
        const end = Math.max(start, Math.min(menu.end, tab.text.length))
        if (end <= start) return
        setSelectionMenu(null)
        const copied = await writeClipboard(tab.text.slice(start, end))
        flash(copied ? t('selection.copiedText') : t('selection.copyFailed'))
      }, [activeIndex, flash, selectionMenu, writeClipboard])

      const pasteSelection = useCallback(async () => {
        const menu = selectionMenu
        const tab = tabsRef.current[activeIndex] ?? null
        if (menu === null || tab === null) {
          setSelectionMenu(null)
          return
        }
        const start = Math.max(0, Math.min(menu.start, tab.text.length))
        const end = Math.max(start, Math.min(menu.end, tab.text.length))
        setSelectionMenu(null)
        let value = null
        try {
          if (navigator !== undefined && navigator.clipboard && typeof navigator.clipboard.readText === 'function') {
            value = await navigator.clipboard.readText()
          }
        } catch {
          value = null
        }
        if (typeof value !== 'string') {
          flash(t('selection.pasteUnavailable'))
          return
        }
        if (value === '') return
        // readText is async: the active tab may have changed while waiting.
        const activeTab = tabsRef.current[activeIndexRef.current] ?? null
        if (activeTab === null || activeTab.path !== tab.path) {
          flash(t('selection.tabChanged'))
          return
        }
        pushUndoSnapshot(tab.text)
        const caret = start + value.length
        replaceActiveText(`${tab.text.slice(0, start)}${value}${tab.text.slice(end)}`, caret, caret)
      }, [activeIndex, flash, pushUndoSnapshot, replaceActiveText, selectionMenu])

      const selectAllText = useCallback(() => {
        const tab = tabsRef.current[activeIndex] ?? null
        setSelectionMenu(null)
        if (tab === null) return
        setSelection({ start: 0, end: tab.text.length })
        restoreAreaSelection(0, tab.text.length)
      }, [activeIndex, restoreAreaSelection])

      // A tab switch invalidates any stored selection (the offsets belong to the old
      // buffer). Key it by path: pinning a tree-opened tab can keep the numeric index
      // at 0 while the active file changes.
      const activeTabPath = active?.path ?? ''
      useEffect(() => {
        setSelection({ start: 0, end: 0 })
        setSelectionMenu(null)
        undoStackRef.current = []
        redoStackRef.current = []
      }, [activeTabPath])

      useEffect(() => {
        if (selectionMenu === null) return undefined
        const onPointerDown = (event) => {
          const target = event.target
          if (target && typeof target.closest === 'function' && target.closest('.dsh-ce-selection-menu') !== null) return
          setSelectionMenu(null)
        }
        const onEscape = (event) => {
          if (event.key === 'Escape') setSelectionMenu(null)
        }
        window.addEventListener('mousedown', onPointerDown)
        window.addEventListener('keydown', onEscape)
        return () => {
          window.removeEventListener('mousedown', onPointerDown)
          window.removeEventListener('keydown', onEscape)
        }
      }, [selectionMenu])

      const openTabMenu = useCallback((event, index) => {
        if (event && typeof event.preventDefault === 'function') event.preventDefault()
        if (event && typeof event.stopPropagation === 'function') event.stopPropagation()
        const width = 236
        const height = 330
        const x = Number(event?.clientX) || 24
        const y = Number(event?.clientY) || 52
        const left = Math.max(8, Math.min(x, (window.innerWidth || 1200) - width - 8))
        const top = Math.max(8, Math.min(y, (window.innerHeight || 800) - height - 8))
        setSelectionMenu(null)
        closeTreeMenu()
        setTabMenu({ index, left, top })
      }, [closeTreeMenu])

      const copyToClipboard = useCallback(async (text, label) => {
        try {
          if (navigator !== undefined && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
            await navigator.clipboard.writeText(text)
            flash(t('tab.copyDone', { label }))
            return true
          }
        } catch {
          /* fall through to the failure toast */
        }
        flash(t('tab.copyFailed'))
        return false
      }, [flash])

      // Close a set of tab indexes together; unsaved tabs ask once for the whole set.
      const closeTabSet = useCallback(async (indices, titleKey) => {
        const unique = [...new Set(indices)].filter((at) => typeof at === 'number' && at >= 0 && at < tabsRef.current.length)
        if (unique.length === 0) return
        const dirty = unique.filter((at) => tabsRef.current[at]?.dirty === true).length
        if (dirty > 0) {
          const confirmed = await askConfirm({ title: t(titleKey), message: t('tab.closingDirty', { count: dirty }) })
          if (confirmed !== true) return
        }
        const activePath = tabsRef.current[activeIndex]?.path
        const doomed = new Set(unique)
        const next = tabsRef.current.filter((_, at) => !doomed.has(at))
        setTabs(next)
        const kept = next.findIndex((tab) => tab.path === activePath)
        setActiveIndex(kept >= 0 ? kept : Math.max(0, Math.min(activeIndex, next.length - 1)))
      }, [activeIndex, askConfirm])

      const absolutePathOf = useCallback((relative) => {
        const base = String(root ?? '')
        if (base === '') return relative
        const separator = base.includes('\\') ? '\\' : '/'
        return `${base.replace(/[\\/]+$/, '')}${separator}${relative.split('/').join(separator)}`
      }, [root])

      const openModeMenu = useCallback((element) => {
        try {
          const rect = element.getBoundingClientRect()
          const width = 188
          const left = Math.max(8, Math.min(rect.left, (window.innerWidth || 1200) - width - 8))
          setModeMenu({ left, top: rect.bottom + 4 })
        } catch (error) {
          setModeMenu({ left: 12, top: 64 })
        }
      }, [])

      useEffect(() => {
        if (modeMenu === null) return undefined
        const onPointerDown = (event) => {
          const target = event.target
          if (target && typeof target.closest === 'function'
            && (target.closest('.dsh-ce-menu') !== null || target.closest('.dsh-ce-tab-mode') !== null)) return
          setModeMenu(null)
        }
        const onEscape = (event) => {
          if (event.key === 'Escape') setModeMenu(null)
        }
        window.addEventListener('mousedown', onPointerDown)
        window.addEventListener('keydown', onEscape)
        return () => {
          window.removeEventListener('mousedown', onPointerDown)
          window.removeEventListener('keydown', onEscape)
        }
      }, [modeMenu])

      useEffect(() => {
        if (tabMenu === null) return undefined
        const onPointerDown = (event) => {
          const target = event.target
          if (target && typeof target.closest === 'function' && target.closest('.dsh-ce-tab-menu') !== null) return
          setTabMenu(null)
        }
        const onEscape = (event) => {
          if (event.key === 'Escape') setTabMenu(null)
        }
        window.addEventListener('mousedown', onPointerDown)
        window.addEventListener('keydown', onEscape)
        return () => {
          window.removeEventListener('mousedown', onPointerDown)
          window.removeEventListener('keydown', onEscape)
        }
      }, [tabMenu])

      const saveActive = useCallback(async (force = false) => {
        const target = tabsRef.current[activeIndex]
        if (!target || target.loading || target.readOnly === true || target.mode === MODE_PDF) return
        let nextText = target.text
        // Format-on-save never blocks the write: a missing/broken ruff just warns.
        if (formatOnSave && /\.py$/i.test(target.path)) {
          try {
            const formatted = await callApi('format', { method: 'POST', body: { root, path: target.path, text: target.text } })
            if (formatted?.available === false || formatted?.ok === false) {
              flash(t('format.onSaveFailed'))
            } else if (formatted?.changed === true && typeof formatted.text === 'string') {
              nextText = formatted.text
              setTabs((current) => current.map((tab, index) => (index === activeIndex
                ? { ...tab, text: nextText, dirty: nextText !== tab.savedText }
                : tab)))
            }
          } catch (error) {
            flash(t('format.onSaveFailed'))
          }
        }
        savingRef.current.add(target.path)
        setStatus({ kind: 'saving', message: t('panel.saving') })
        try {
          const payload = await callApi('file', {
            method: 'POST',
            body: {
              root,
              path: target.path,
              text: nextText,
              expectedMtimeMs: force ? 0 : target.mtimeMs,
              create: target.created === true,
            },
          })
          updateActive({
            mtimeMs: payload.mtimeMs,
            text: nextText,
            savedText: nextText,
            dirty: false,
            stale: false,
            created: false,
            eol: target.eol,
            diff: null,
          })
          if (/\.py$/i.test(target.path)) void checkTab(target.path)
          setStatus({ kind: 'saved', message: t('panel.saved') })
          window.setTimeout(() => setStatus((current) => (current.kind === 'saved' ? { kind: 'idle', message: null } : current)), 1600)
        } catch (error) {
          if (error.code === 'stale') {
            updateActive({ stale: true })
            setStatus({ kind: 'stale', message: t('panel.stale') })
            return
          }
          setStatus({ kind: 'error', message: errorText(error.code, error.message) })
        } finally {
          window.setTimeout(() => savingRef.current.delete(target.path), 800)
        }
      }, [activeIndex, flash, formatOnSave, root, updateActive])

      const reloadActive = useCallback(async () => {
        const target = tabsRef.current[activeIndex]
        if (!target || target.readOnly === true || target.mode === MODE_PDF) return
        try {
          const payload = await callApi('file', { params: { root, path: target.path } })
          const tab = makeTab(payload)
          setTabs((current) => current.map((item, index) => (index === activeIndex ? tab : item)))
          setStatus({ kind: 'idle', message: null })
        } catch (error) {
          setStatus({ kind: 'error', message: errorText(error.code, error.message) })
        }
      }, [activeIndex, root])

      const openDiff = useCallback(async () => {
        const target = tabsRef.current[activeIndex]
        if (!target) return
        try {
          const payload = await callApi('file', { params: { root, path: target.path } })
          updateActive({
            stale: true,
            diff: {
              path: target.path,
              before: target.savedText,
              after: payload.text,
              mtimeMs: payload.mtimeMs,
              eol: payload.eol,
            },
          })
        } catch (error) {
          setStatus({ kind: 'error', message: errorText(error.code, error.message) })
        }
      }, [activeIndex, root, updateActive])

      const useDiskVersion = useCallback(() => {
        const target = tabsRef.current[activeIndex]
        const diff = target?.diff
        if (!target || !diff) return
        updateActive({
          text: diff.after,
          savedText: diff.after,
          mtimeMs: diff.mtimeMs,
          eol: diff.eol,
          dirty: false,
          stale: false,
          diff: null,
        })
        setStatus({ kind: 'idle', message: null })
      }, [activeIndex, updateActive])

      const keepMyVersion = useCallback(async () => {
        updateActive({ diff: null, stale: true })
        await saveActive(true)
      }, [saveActive, updateActive])

      const runCurrent = useCallback(async (mode, options = {}) => {
        const target = tabsRef.current[activeIndex]
        if (!target || !/\.py$/i.test(target.path)) return
        if (target.dirty) await saveActive(false)
        setOutputTab('output')
        const stored = readRunParams(root, target.path)
        const extra = {
          args: Array.isArray(options.args) ? options.args : stored.args,
          env: options.env ?? stored.env,
          ...(typeof options.program === 'string' ? { program: options.program } : {}),
          ...(typeof options.cwd === 'string' ? { cwd: options.cwd } : {}),
          ...(typeof options.interpreter === 'string' && options.interpreter !== '' ? { interpreter: options.interpreter } : {}),
        }
        if (mode === 'test') {
          setOutput({ open: true, running: true, mode, path: target.path, result: null, error: null, live: '' })
          try {
            const result = await callApi('run', { method: 'POST', body: { root, path: target.path, mode } })
            setOutput({ open: true, running: false, mode, path: target.path, result, error: null, live: '' })
          } catch (error) {
            setOutput({ open: true, running: false, mode, path: target.path, result: null, error: errorText(error.code, error.message), live: '' })
          }
          return
        }
        const controller = new AbortController()
        runAbortRef.current = controller
        setOutput({ open: true, running: true, mode, path: target.path, result: null, error: null, live: '' })
        let live = ''
        try {
          const response = await fetch(endpoint('run/stream'), {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'content-type': 'application/json', accept: 'application/x-ndjson' },
            body: JSON.stringify({ root, path: target.path, ...extra }),
            signal: controller.signal,
          })
          if (!response.ok || response.body === null) throw new Error(`HTTP ${response.status}`)
          const reader = response.body.getReader()
          const decoder = new TextDecoder()
          let buffer = ''
          for (;;) {
            const { value, done } = await reader.read()
            if (done) break
            buffer += decoder.decode(value, { stream: true })
            let index = buffer.indexOf('\n')
            while (index >= 0) {
              const line = buffer.slice(0, index).trim()
              buffer = buffer.slice(index + 1)
              index = buffer.indexOf('\n')
              if (line === '') continue
              let event
              try {
                event = JSON.parse(line)
              } catch {
                continue
              }
              if (event.type === 'stdout' || event.type === 'stderr') {
                live += event.text
                const snapshot = live
                setOutput((current) => (current.running ? { ...current, live: snapshot } : current))
              } else if (event.type === 'done') {
                setOutput({ open: true, running: false, mode, path: target.path, result: event, error: event.error === 'no-interpreter' ? t('error.no-interpreter') : null, live })
              }
            }
          }
        } catch (error) {
          if (error?.name === 'AbortError') {
            setOutput((current) => ({ ...current, running: false, live: current.live ?? '', error: t('run.cancelled') }))
          } else {
            setOutput({ open: true, running: false, mode, path: target.path, result: null, error: errorText(error?.code, error?.message), live: '' })
          }
        } finally {
          if (runAbortRef.current === controller) runAbortRef.current = null
        }
      }, [activeIndex, root, saveActive])

      const cancelRun = useCallback(() => {
        runAbortRef.current?.abort()
      }, [])

      const patchTab = useCallback((path, patch) => {
        setTabs((current) => current.map((tab) => (tab.path === path ? { ...tab, ...patch } : tab)))
      }, [])

      const checkTab = useCallback(async (path) => {
        if (!/\.py$/i.test(path)) return
        try {
          const result = await callApi('check', { method: 'POST', body: { root, path } })
          patchTab(path, { syntax: result })
        } catch (error) {
          /* a syntax check is best effort */
        }
      }, [root, patchTab])

      const lintTab = useCallback(async (path, text) => {
        if (!/\.py$/i.test(path)) return
        try {
          const result = await callApi('lint', { method: 'POST', body: { root, path, text } })
          patchTab(path, {
            problems: {
              items: result.diagnostics ?? [],
              available: result.available !== false,
              error: result.error ?? null,
            },
          })
        } catch (error) {
          patchTab(path, { problems: { items: [], available: true, error: errorText(error.code, error.message) } })
        }
      }, [root, patchTab])

      const formatCurrent = useCallback(async () => {
        const target = tabsRef.current[activeIndex]
        if (!target || !/\.py$/i.test(target.path)) return
        try {
          const result = await callApi('format', { method: 'POST', body: { root, path: target.path, text: target.text } })
          if (result.available === false) {
            flash(t('format.unavailable'))
            return
          }
          if (result.ok === false) {
            flash(result.error ?? t('error.generic'))
            return
          }
          if (result.changed === true) {
            updateActive({ text: result.text, dirty: result.text !== target.savedText })
            flash(t('format.done'))
          } else {
            flash(t('format.same'))
          }
        } catch (error) {
          flash(errorText(error.code, error.message))
        }
      }, [activeIndex, flash, root, updateActive])

      const openProblems = useCallback(() => {
        const target = tabsRef.current[activeIndex]
        if (!target) return
        setOutput((current) => ({ ...current, open: true }))
        setOutputTab('problems')
        if (/\.py$/i.test(target.path)) void lintTab(target.path, target.text)
      }, [activeIndex, lintTab])

      const loadEnvs = useCallback(async () => {
        try {
          const result = await callApi('envs', { params: { root } })
          setEnvs({ interpreters: result.interpreters ?? [], active: result.active ?? null })
          setEnvError(null)
          return result
        } catch (error) {
          setEnvError(errorText(error.code, error.message))
          return null
        }
      }, [root])

      useEffect(() => {
        if (root !== '') void loadEnvs()
      }, [root, loadEnvs])

      const loadLaunch = useCallback(async () => {
        const target = tabsRef.current[activeIndex]
        if (!target || !/\.py$/i.test(target.path)) return
        try {
          const result = await callApi('launch', { params: { root, path: target.path } })
          setLaunchData({
            configs: Array.isArray(result.configs) ? result.configs : [],
            found: result.found === true,
            error: result.error ?? null,
            file: result.path ?? '',
          })
        } catch (error) {
          setLaunchData({ configs: [], found: false, error: errorText(error.code, error.message), file: '' })
        }
      }, [activeIndex, root])

      const openLaunchMenu = useCallback((element) => {
        try {
          const rect = element.getBoundingClientRect()
          setLaunchMenu({ left: Math.max(8, Math.min(rect.left, (window.innerWidth || 1200) - 260)), top: rect.bottom + 4 })
        } catch {
          setLaunchMenu({ left: 12, top: 64 })
        }
        void loadEnvs()
        void loadLaunch()
      }, [loadEnvs, loadLaunch])

      const runWithConfig = useCallback((config) => {
        const target = tabsRef.current[activeIndex]
        setLaunchMenu(null)
        if (target) writeRunParams(root, target.path, { args: config.args ?? [], env: config.env ?? {} })
        void runCurrent('file', {
          program: config.program,
          args: config.args ?? [],
          env: config.env ?? {},
          cwd: config.cwd,
          ...(typeof config.interpreter === 'string' && config.interpreter !== '' ? { interpreter: config.interpreter } : {}),
        })
      }, [activeIndex, root, runCurrent])

      const fixProblems = useCallback(async () => {
        const target = tabsRef.current[activeIndex]
        if (!target || !/\.py$/i.test(target.path)) return
        try {
          const result = await callApi('quickfix', { method: 'POST', body: { root, path: target.path, text: target.text } })
          if (result.available === false) {
            flash(t('format.unavailable'))
            return
          }
          if (result.ok === false) {
            flash(result.error ?? t('error.generic'))
            return
          }
          if (result.changed === true) {
            updateActive({ text: result.text, dirty: result.text !== target.savedText })
            patchTab(target.path, { problems: { items: result.diagnostics ?? [], available: true, error: null } })
            flash(t('fix.done', { count: result.fixedCount ?? 0 }))
          } else {
            flash(t('fix.none'))
          }
        } catch (error) {
          flash(errorText(error.code, error.message))
        }
      }, [activeIndex, flash, patchTab, root, updateActive])

      useEffect(() => {
        if (launchMenu === null) return undefined
        const onPointerDown = (event) => {
          const target = event.target
          if (target && typeof target.closest === 'function'
            && (target.closest('.dsh-ce-menu') !== null || target.closest('.dsh-ce-launch') !== null)) return
          setLaunchMenu(null)
        }
        const onEscape = (event) => {
          if (event.key === 'Escape') setLaunchMenu(null)
        }
        window.addEventListener('mousedown', onPointerDown)
        window.addEventListener('keydown', onEscape)
        return () => {
          window.removeEventListener('mousedown', onPointerDown)
          window.removeEventListener('keydown', onEscape)
        }
      }, [launchMenu])

      const jumpTo = useCallback((line, column) => {
        const target = tabsRef.current[activeIndex]
        if (!target || typeof line !== 'number') return
        const lines = target.text.split('\n')
        const row = Math.max(0, Math.min(Math.trunc(line) - 1, lines.length - 1))
        const col = Math.max(1, Number(column) || 1)
        let offset = 0
        for (let index = 0; index < row; index += 1) offset += lines[index].length + 1
        offset += col - 1
        setCursor({ line: row + 1, col })
        if (target.mode !== MODE_CODE) updateActive({ mode: MODE_CODE })
        window.setTimeout(() => {
          const area = textareaRef.current
          if (!area || typeof area.focus !== 'function' || typeof area.setSelectionRange !== 'function') return
          area.focus()
          area.setSelectionRange(offset, offset)
          area.scrollTop = Math.max(0, row * 20 - 60)
        }, 0)
      }, [activeIndex, updateActive])

      // Go to definition (F12 or the command palette): same file jumps, other files
      // open first and the pending jump lands once the tab is active.
      const goToDefinition = useCallback(async (event) => {
        const target = tabsRef.current[activeIndex]
        if (!target) {
          flash(t('define.notActive'))
          return
        }
        if (!/\.py$/i.test(target.path)) {
          flash(t('define.notPython'))
          return
        }
        const area = textareaRef.current
        const fromArea = area !== null && area !== undefined && typeof area.selectionStart === 'number' ? area.selectionStart : null
        const fromEvent = typeof event?.target?.selectionStart === 'number' ? event.target.selectionStart : null
        const position = fromArea ?? fromEvent
        const name = identifierAtPosition(target.text, position)
        if (name === null) {
          flash(t('define.noIdentifier'))
          return
        }
        try {
          const result = await callApi('definition', { method: 'POST', body: { root, path: target.path, name } })
          if (result?.found !== true || typeof result.path !== 'string' || result.path === '') {
            flash(t('define.notFound', { name }))
            return
          }
          const line = Number(result.line) || 1
          const column = Number(result.column) || 1
          if (result.path === target.path || result.scope === 'file') {
            jumpTo(line, column)
            flash(t('define.jumped', { path: fileName(result.path), name }))
            return
          }
          setPendingJump({ path: result.path, line, column, name })
          await openPath(result.path)
        } catch (error) {
          flash(errorText(error.code, error.message))
        }
      }, [activeIndex, flash, jumpTo, openPath, root])

      useEffect(() => {
        if (pendingJump === null || pendingJump === undefined) return
        const tab = tabs[activeIndex]
        if (!tab || tab.path !== pendingJump.path) return
        jumpTo(pendingJump.line, pendingJump.column)
        if (typeof pendingJump.name === 'string' && pendingJump.name !== '') {
          flash(t('define.jumped', { path: fileName(pendingJump.path), name: pendingJump.name }))
        } else {
          flash(t('search.jumped', { path: fileName(pendingJump.path), line: pendingJump.line }))
        }
        setPendingJump(null)
      }, [activeIndex, flash, jumpTo, pendingJump, tabs])

      const pickEnv = useCallback(async (path) => {
        try {
          await callApi('config', { method: 'POST', body: { interpreter: path } })
          const next = await loadEnvs()
          setEnvPicker(false)
          const chosen = next?.interpreters?.find((item) => item.path === path) ?? null
          flash(chosen === null
            ? t('env.selected', { path: fileName(path) })
            : t('env.selectedNamed', { label: chosen.label, version: chosen.version }))
        } catch (error) {
          setEnvError(errorText(error.code, error.message))
        }
      }, [flash, loadEnvs])

      const createVenv = useCallback(async () => {
        setEnvBusy(true)
        setEnvError(null)
        try {
          const result = await callApi('envs', { method: 'POST', body: { root, name: '.venv' } })
          setEnvs({ interpreters: result.interpreters ?? [], active: result.active ?? null })
          setEnvPicker(false)
          flash(t('env.created', { path: '.venv' }))
        } catch (error) {
          setEnvError(errorText(error.code, error.message))
        } finally {
          setEnvBusy(false)
        }
      }, [flash, root])

      const manualEnv = useCallback(async () => {
        const value = await askText({ title: t('env.label'), message: t('env.manualPrompt'), initial: envs.active ?? '', placeholder: t('env.manualPrompt') })
        if (typeof value === 'string' && value.trim() !== '') void pickEnv(value.trim())
      }, [askText, envs.active, pickEnv])

      const loadTests = useCallback(async (path) => {
        if (!/\.py$/i.test(path)) {
          setTests({ path, items: [], loading: false, error: null })
          return
        }
        setTests({ path, items: [], loading: true, error: null })
        try {
          const result = await callApi('tests', { params: { root, path } })
          setTests({
            path,
            items: (result.tests ?? []).map((item) => ({ ...item, status: 'idle' })),
            loading: false,
            error: result.error ?? null,
            interpreter: typeof result.interpreter === 'string' ? result.interpreter : '',
            summary: null,
          })
        } catch (error) {
          setTests({ path, items: [], loading: false, error: errorText(error.code, error.message) })
        }
      }, [root])

      const openTests = useCallback(() => {
        const target = tabsRef.current[activeIndex]
        if (!target || !/\.py$/i.test(target.path)) return
        setOutput((current) => ({ ...current, open: true }))
        setOutputTab('tests')
        void loadTests(target.path)
      }, [activeIndex, loadTests])

      const resetTerminalOutput = useCallback(() => {
        if (ansiStripperRef.current !== null) ansiStripperRef.current.reset()
        setTerminalText('')
      }, [])

      const openTerminal = useCallback(() => {
        setOutput((current) => ({ ...current, open: true }))
        setOutputTab('terminal')
      }, [])

      const closeOutputPanel = useCallback(() => {
        if (ansiStripperRef.current !== null) ansiStripperRef.current.reset()
        setOutput((current) => ({ ...current, open: false }))
      }, [])

      const toggleTerminal = useCallback(() => {
        if (outputTab === 'terminal' && output.open === true) {
          closeOutputPanel()
          return
        }
        openTerminal()
      }, [closeOutputPanel, openTerminal, output.open, outputTab])

      const toggleOutputPanel = useCallback(() => {
        if (output.open === true) {
          closeOutputPanel()
          return
        }
        setOutput((current) => ({ ...current, open: true }))
      }, [closeOutputPanel, output.open])

      const runTest = useCallback(async (id) => {
        const target = tabsRef.current[activeIndex]
        if (!target) return
        setTests((current) => ({
          ...current,
          items: current.items.map((item) => (item.id === id ? { ...item, status: 'running' } : item)),
        }))
        setOutput({ open: true, running: true, mode: 'test', path: target.path, result: null, error: null })
        setOutputTab('tests')
        try {
          const result = await callApi('run', { method: 'POST', body: { root, path: target.path, testId: id } })
          const errored = typeof result?.error === 'string' && result.error !== ''
          const status = result?.passed === true && !errored ? 'pass' : errored ? 'error' : 'fail'
          setOutput({ open: true, running: false, mode: 'test', path: target.path, result, error: null })
          setTests((current) => ({
            ...current,
            items: current.items.map((item) => (item.id === id
              ? { ...item, status, code: result?.code ?? null, error: result?.error ?? null, message: result?.message ?? null, runner: result?.runner ?? null }
              : item)),
          }))
          if (result?.error === 'pytest-missing') flash(t('tests.pytestMissing', { python: envs.active ?? 'python' }))
          else if (result?.error === 'no-tests-run') flash(t('tests.noneRan'))
        } catch (error) {
          setOutput({ open: true, running: false, mode: 'test', path: target.path, result: null, error: errorText(error.code, error.message) })
          setTests((current) => ({
            ...current,
            items: current.items.map((item) => (item.id === id ? { ...item, status: 'error' } : item)),
          }))
        }
      }, [activeIndex, envs.active, flash, root])

      // "Run all" goes through /tests/run-all so every row gets its own verdict and a
      // run that executed nothing can never be displayed as a pass.
      const runAllTests = useCallback(async () => {
        const target = tabsRef.current[activeIndex]
        if (!target) return
        setTests((current) => ({
          ...current,
          summary: null,
          items: current.items.map((item) => ({ ...item, status: 'running' })),
        }))
        setOutput({ open: true, running: true, mode: 'test', path: target.path, result: null, error: null })
        setOutputTab('tests')
        try {
          const payload = await callApi('tests/run-all', { method: 'POST', body: { root, path: target.path } })
          const results = Array.isArray(payload?.results) ? payload.results : []
          const summary = payload?.summary ?? { total: results.length, passed: 0, failed: results.length, error: null }
          const byId = new Map(results.map((row) => [row.id, row]))
          setTests((current) => ({
            ...current,
            summary,
            interpreter: typeof payload?.interpreter === 'string' ? payload.interpreter : current.interpreter,
            items: current.items.map((item) => {
              const row = byId.get(item.id)
              if (row === undefined) return { ...item, status: 'error', code: null, error: summary.error ?? null }
              return {
                ...item,
                status: row.passed === true ? 'pass' : (typeof row.error === 'string' && row.error !== '' ? 'error' : 'fail'),
                code: row.code ?? null,
                error: row.error ?? null,
                message: row.message ?? null,
                runner: row.runner ?? null,
                durationMs: row.durationMs ?? 0,
              }
            }),
          }))
          const total = summary.total ?? results.length
          const passed = summary.passed ?? 0
          const failed = summary.failed ?? 0
          const errorCode = summary.error ?? null
          const runner = summary.runner ?? (results.length > 0 && results.every((row) => row.runner === results[0].runner) ? results[0].runner : null)
          const summaryText = errorCode === 'pytest-missing'
            ? t('tests.pytestMissing', { python: envs.active ?? 'python' })
            : errorCode === 'no-tests-run'
              ? t('tests.noneRan')
              : errorCode === 'discovery-failed'
                ? t('tests.discoveryFailed', { message: summary.message ?? '' })
                : t('tests.summary', { passed, failed, total })
          const ok = errorCode === null && failed === 0 && total > 0
          setOutput({
            open: true,
            running: false,
            mode: 'test',
            path: target.path,
            result: {
              commandLine: `$ ${t('tests.runAllLine', { total })}`,
              note: runner === 'fallback' ? `${summaryText}\n# ${t('tests.fallbackRunner')}` : summaryText,
              runner,
              passed: ok,
              code: ok ? 0 : 1,
              durationMs: results.reduce((sum, row) => sum + (Number(row.durationMs) || 0), 0),
              stdout: results.map((row) => `[${row.passed === true ? 'PASS' : 'FAIL'}] ${row.id}${typeof row.code === 'number' ? ` (exit ${row.code})` : ''}${typeof row.error === 'string' && row.error !== '' ? ` — ${row.error}` : ''}`).join('\n'),
              stderr: results.filter((row) => row.passed !== true).map((row) => `${row.id}\n${String(row.stderr ?? '').slice(-2000)}`).join('\n'),
            },
            error: null,
          })
          flash(summaryText)
        } catch (error) {
          setOutput({ open: true, running: false, mode: 'test', path: target.path, result: null, error: errorText(error.code, error.message) })
          setTests((current) => ({ ...current, items: current.items.map((item) => ({ ...item, status: 'error' })) }))
        }
      }, [activeIndex, envs.active, flash, root])

      /* ---- bottom-panel height (drag / keyboard / persisted) ------------------ */

      const applyOutputHeight = useCallback((value) => {
        const host = rootRef.current
        const hostHeight = host !== null && host !== undefined ? host.clientHeight : undefined
        const next = clampOutputHeight(value, hostHeight)
        outputHeightRef.current = next
        setOutputHeight(next)
        storeOutputHeight(next)
        return next
      }, [])

      const beginOutputResize = useCallback((event) => {
        if (event === null || event === undefined || typeof event !== 'object') return
        if (typeof event.preventDefault === 'function') event.preventDefault()
        if (outputDragRef.current !== null) return
        const startY = typeof event.clientY === 'number' ? event.clientY : 0
        const drag = { startY, startHeight: outputHeightRef.current, cleanup: null }
        const move = (moveEvent) => {
          const currentY = moveEvent !== null && typeof moveEvent === 'object' && typeof moveEvent.clientY === 'number'
            ? moveEvent.clientY
            : drag.startY
          applyOutputHeight(drag.startHeight + (drag.startY - currentY))
        }
        const up = () => {
          if (typeof outputDragRef.current?.cleanup === 'function') outputDragRef.current.cleanup()
        }
        const cleanup = () => {
          window.removeEventListener('mousemove', move)
          window.removeEventListener('mouseup', up)
          outputDragRef.current = null
          setResizingOutput(false)
        }
        drag.cleanup = cleanup
        outputDragRef.current = drag
        setResizingOutput(true)
        window.addEventListener('mousemove', move)
        window.addEventListener('mouseup', up)
      }, [applyOutputHeight])

      const resetOutputHeight = useCallback(() => {
        applyOutputHeight(OUTPUT_HEIGHT_DEFAULT)
      }, [applyOutputHeight])

      const handleOutputGripKeyDown = useCallback((event) => {
        if (event === null || event === undefined || typeof event.key !== 'string') return
        const adjust = event.key === 'ArrowUp'
          ? outputHeightRef.current + OUTPUT_HEIGHT_STEP
          : event.key === 'ArrowDown'
            ? outputHeightRef.current - OUTPUT_HEIGHT_STEP
            : null
        if (adjust !== null) {
          if (typeof event.preventDefault === 'function') event.preventDefault()
          applyOutputHeight(adjust)
          return
        }
        if (event.key === 'Home') {
          if (typeof event.preventDefault === 'function') event.preventDefault()
          resetOutputHeight()
        }
      }, [applyOutputHeight, resetOutputHeight])

      useEffect(() => () => {
        if (typeof outputDragRef.current?.cleanup === 'function') outputDragRef.current.cleanup()
      }, [])

      /* ---- terminal ----------------------------------------------------------- */

      const appendTerminal = useCallback((text) => {
        const stripper = ansiStripperRef.current
        const stripped = stripper === null ? stripAnsi(text) : stripper.push(text)
        const clean = normalizeTerminalText(stripped)
        if (clean === '') return
        setTerminalText((current) => {
          const next = current + clean
          const lines = next.split('\n')
          if (lines.length <= TERMINAL_MAX_LINES) return next
          return lines.slice(lines.length - TERMINAL_MAX_LINES).join('\n')
        })
      }, [])

      const stopTerminal = useCallback(() => {
        const controller = terminalAbortRef.current
        terminalAbortRef.current = null
        if (controller !== null && typeof controller.abort === 'function') controller.abort()
        setTerminalRunning(false)
        appendTerminal(`\n${t('terminal.stopped')}\n`)
      }, [appendTerminal])

      const runTerminalCommand = useCallback(async (rawCommand) => {
        const command = String(rawCommand ?? '').trim()
        if (command === '') return
        setTerminalHistory((current) => [...current, command].slice(-TERMINAL_HISTORY_LIMIT))
        setTerminalHistoryIndex(-1)
        appendTerminal(`${terminalPrompt(terminalCwd)}> ${command}\n`)
        if (command === 'clear' || command === 'cls') {
          resetTerminalOutput()
          return
        }
        if (command === 'help') {
          appendTerminal(`${t('terminal.helpText')}\n`)
          return
        }
        if (command === 'pwd') {
          appendTerminal(`${terminalAbsolutePath(root, terminalCwd)}\n`)
          return
        }
        const cdMatch = /^cd(?:\s+([\s\S]*))?$/.exec(command)
        if (cdMatch !== null) {
          const argument = stripMatchingQuotes(cdMatch[1] ?? '')
          if (argument === '' || argument === '~' || argument === '/') {
            setTerminalCwd('')
            return
          }
          const directory = resolveTerminalDirectory(terminalCwd, argument)
          if (directory === null) {
            appendTerminal(`${t('terminal.cdEscapes')}\n`)
            return
          }
          setTerminalCwd(directory)
          return
        }
        if (terminalRunning) return
        const controller = new AbortController()
        terminalAbortRef.current = controller
        setTerminalRunning(true)
        try {
          const response = await fetch(endpoint('terminal/stream'), {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'content-type': 'application/json', accept: 'application/x-ndjson' },
            body: JSON.stringify({ root, cwd: terminalAbsolutePath(root, terminalCwd), command }),
            signal: controller.signal,
          })
          if (!response.ok || response.body === null || response.body === undefined) {
            let message = `HTTP ${response.status}`
            try {
              const payload = await response.json()
              message = payload?.message ?? payload?.error ?? message
            } catch {
              /* keep the HTTP status text */
            }
            appendTerminal(`${message}\n`)
            return
          }
          const reader = response.body.getReader()
          const decoder = new TextDecoder()
          let buffer = ''
          for (;;) {
            const { value, done } = await reader.read()
            if (done) break
            buffer += decoder.decode(value, { stream: true })
            let index = buffer.indexOf('\n')
            while (index >= 0) {
              const line = buffer.slice(0, index).trim()
              buffer = buffer.slice(index + 1)
              index = buffer.indexOf('\n')
              if (line === '') continue
              let event
              try {
                event = JSON.parse(line)
              } catch {
                continue
              }
              if (event.type === 'stdout' || event.type === 'stderr') appendTerminal(event.text)
              else if (event.type === 'error') appendTerminal(`${event.message ?? event.code ?? 'error'}\n`)
              else if (event.type === 'done' && typeof event.code === 'number' && event.code !== 0) {
                appendTerminal(`\n${t('terminal.exit', { code: event.code })}\n`)
              }
            }
          }
        } catch (error) {
          if (error?.name === 'AbortError') return
          appendTerminal(`${t('terminal.commandFailed')}: ${errorText(error.code, error.message)}\n`)
        } finally {
          if (terminalAbortRef.current === controller) terminalAbortRef.current = null
          setTerminalRunning(false)
        }
      }, [appendTerminal, resetTerminalOutput, root, terminalCwd, terminalRunning])

      const handleTerminalKeyDown = useCallback((event) => {
        if (event === null || event === undefined || typeof event.key !== 'string') return
        const prevent = () => { if (typeof event.preventDefault === 'function') event.preventDefault() }
        if (event.key === 'Enter') {
          prevent()
          if (terminalRunning) {
            setTerminalInput('')
            appendTerminal(`${t('terminal.busy')}\n`)
            return
          }
          const command = terminalInput
          setTerminalInput('')
          void runTerminalCommand(command)
          return
        }
        if (event.key === 'ArrowUp') {
          prevent()
          if (terminalHistory.length === 0) return
          const nextIndex = terminalHistoryIndex === -1
            ? terminalHistory.length - 1
            : Math.max(0, terminalHistoryIndex - 1)
          setTerminalHistoryIndex(nextIndex)
          setTerminalInput(terminalHistory[nextIndex] ?? '')
          return
        }
        if (event.key === 'ArrowDown') {
          prevent()
          if (terminalHistoryIndex === -1) return
          const nextIndex = terminalHistoryIndex + 1
          if (nextIndex >= terminalHistory.length) {
            setTerminalHistoryIndex(-1)
            setTerminalInput('')
            return
          }
          setTerminalHistoryIndex(nextIndex)
          setTerminalInput(terminalHistory[nextIndex] ?? '')
        }
      }, [appendTerminal, runTerminalCommand, terminalHistory, terminalHistoryIndex, terminalInput, terminalRunning])

      useEffect(() => {
        if (outputTab !== 'terminal') return undefined
        const timer = window.setTimeout(() => {
          const input = terminalInputRef.current
          if (input !== null && typeof input?.focus === 'function') input.focus()
        }, 0)
        return () => window.clearTimeout(timer)
      }, [outputTab])

      // Symbol outline: /symbols parses the live buffer, so unsaved edits show too.
      const loadOutline = useCallback(async (path, text) => {
        if (!/\.py$/i.test(path)) {
          setOutline({ path, loading: false, symbols: [], error: null })
          return
        }
        try {
          const result = await callApi('symbols', { method: 'POST', body: { root, path, text } })
          setOutline({
            path,
            loading: false,
            symbols: Array.isArray(result?.symbols) ? result.symbols : [],
            error: typeof result?.error === 'string' && result.error !== '' ? result.error : null,
          })
        } catch (error) {
          setOutline({ path, loading: false, symbols: [], error: errorText(error.code, error.message) })
        }
      }, [root])

      // Follow-along: a change stream from the Host opens or refreshes the file,
      // the same way an agent's edit lands in an editor tab.
      changeRef.current = async (event) => {
        if (!follow || !event || typeof event.path !== 'string' || event.path === '') return
        const path = event.path
        if (savingRef.current.has(path) || !isOpenablePath(path)) return
        const index = tabsRef.current.findIndex((tab) => tab.path === path)
        if (index >= 0) {
          const tab = tabsRef.current[index]
          try {
            const payload = await callApi('file', { params: { root, path } })
            if (Math.abs(Number(payload.mtimeMs) - Number(tab.mtimeMs)) < 1) return
            if (tab.dirty) {
              setTabs((current) => current.map((item, at) => (at === index ? { ...item, stale: true } : item)))
              return
            }
            setTabs((current) => current.map((item, at) => (at === index
              ? { ...item, text: payload.text, savedText: payload.text, eol: payload.eol, mtimeMs: payload.mtimeMs, dirty: false, stale: false, diff: null }
              : item)))
            flash(t('toast.updated', { path: fileName(path) }))
          } catch {
            /* a deleted file keeps its tab */
          }
          return
        }
        await openPath(path)
        flash(t('toast.opened', { path: fileName(path) }))
      }

      useEffect(() => {
        if (root === '') return undefined
        if (typeof EventSource !== 'function') {
          setWatchState('error')
          return undefined
        }
        let source
        try {
          source = new EventSource(`/${ROUTE_PREFIX}watch?root=${encodeURIComponent(root)}`)
        } catch (error) {
          setWatchState('error')
          return undefined
        }
        setWatchState('live')
        source.onmessage = (message) => {
          try {
            void changeRef.current?.(JSON.parse(message.data))
          } catch {
            /* ignore malformed frames */
          }
          // Any change may also be a new/removed file or folder: re-list the tree
          // (keeping the expansion state) once the burst settles.
          window.clearTimeout(watchReloadTimer.current)
          watchReloadTimer.current = window.setTimeout(() => {
            setReloadToken((token) => token + 1)
            setGitChangeTick((tick) => tick + 1)
          }, 300)
        }
        source.onerror = () => setWatchState('error')
        return () => {
          window.clearTimeout(watchReloadTimer.current)
          source.close()
          setWatchState('idle')
        }
      }, [root])

      useEffect(() => {
        let alive = true
        void callApi('config').then((config) => {
          if (!alive) return
          if (typeof config?.followChanges === 'boolean') setFollow(config.followChanges)
          if (typeof config?.formatOnSave === 'boolean') setFormatOnSave(config.formatOnSave)
          if (config?.trashMode === 'system' || config?.trashMode === 'workspace') setTrashMode(config.trashMode)
        }).catch(() => {})
        return () => { alive = false }
      }, [])

      const toggleFollow = useCallback(() => {
        const next = !follow
        setFollow(next)
        void callApi('config', { method: 'POST', body: { followChanges: next } }).catch(() => {})
        flash(next ? t('follow.on') : t('follow.off'))
      }, [flash, follow])

      const toggleFormatOnSave = useCallback(() => {
        const next = !formatOnSave
        setFormatOnSave(next)
        void callApi('config', { method: 'POST', body: { formatOnSave: next } }).catch(() => {})
        flash(next ? t('format.onSaveOn') : t('format.onSaveOff'))
      }, [flash, formatOnSave])

      const changeTrashMode = useCallback(async (nextMode) => {
        const mode = nextMode === 'system' ? 'system' : 'workspace'
        setTrashMode(mode)
        try {
          await callApi('config', { method: 'POST', body: { trashMode: mode } })
          flash(mode === 'system' ? t('trash.modeSystemOn') : t('trash.modeWorkspaceOn'))
        } catch (error) {
          flash(errorText(error?.code, error?.message))
        }
      }, [flash])

      const undoTrash = useCallback(async (id) => {
        try {
          await callApi('trash/restore', { method: 'POST', body: { root, id } })
          flash(t('trash.undoDone'))
          setReloadToken((token) => token + 1)
          setTrashToken((token) => token + 1)
        } catch (error) {
          flash(error?.code === 'conflict' || error?.code === 'not-found'
            ? t('trash.undoConflict')
            : errorText(error?.code, error?.message))
          setTrashToken((token) => token + 1)
        }
      }, [flash, root])

      const handleTrashed = useCallback((entryPath, payload) => {
        setTrashToken((token) => token + 1)
        if (payload?.mode === 'system' || trashMode === 'system') {
          flash(t('trash.trashedSystem'))
          return
        }
        flash(t('trash.trashed'), {
          actionLabel: t('trash.undo'),
          ms: 6000,
          onAction: () => { if (payload?.id !== undefined) void undoTrash(payload.id) },
        })
      }, [flash, trashMode, undoTrash])

      const updateCursor = useCallback((nextText) => {
        const area = textareaRef.current
        if (!area) return
        const value = typeof nextText === 'string' ? nextText : (tabsRef.current[activeIndex]?.text ?? '')
        const before = value.slice(0, area.selectionStart)
        const line = before.split('\n').length
        const col = area.selectionStart - before.lastIndexOf('\n')
        setCursor({ line, col })
      }, [activeIndex])

      /* ---- in-file find and replace ------------------------------------- */

      const findOptions = useMemo(
        () => ({ caseSensitive: findCase, wholeWord: findWord, regex: findRegex }),
        [findCase, findWord, findRegex],
      )

      const focusFindMatch = useCallback((index) => {
        const target = tabsRef.current[activeIndex]
        if (!target) return
        const result = collectMatches(target.text, findQuery, findOptions)
        if (result.matches.length === 0) return
        const position = Math.max(0, Math.min(Number(index) || 0, result.matches.length - 1))
        const match = result.matches[position]
        setFindAt(position)
        const at = offsetToPosition(target.text, match.start)
        setCursor({ line: at.line, col: at.column })
        if (target.mode !== MODE_CODE) updateActive({ mode: MODE_CODE })
        window.setTimeout(() => {
          const area = textareaRef.current
          if (!area || typeof area.setSelectionRange !== 'function') return
          area.setSelectionRange(match.start, match.end)
          area.scrollTop = Math.max(0, (at.line - 1) * 20 - 60)
        }, 0)
      }, [activeIndex, findOptions, findQuery, updateActive])

      const closeFind = useCallback(() => {
        setFindOpen(false)
        window.setTimeout(() => {
          const area = textareaRef.current
          if (area && typeof area.focus === 'function') area.focus()
        }, 0)
      }, [])

      // Opening the bar seeds the query from the selection, else from the word at
      // the cursor (VS Code's seedSearchStringFromSelection:"always" behaviour).
      const openFindBar = useCallback(({ focus = 'query', start = null, end = null } = {}) => {
        const target = tabsRef.current[activeIndex]
        const keepQuery = findOpen === true && findQuery !== ''
        if (target && !keepQuery) {
          const area = textareaRef.current
          const from = area !== null && typeof area.selectionStart === 'number' ? area.selectionStart : start
          const to = area !== null && typeof area.selectionEnd === 'number' ? area.selectionEnd : end
          let seed = ''
          if (typeof from === 'number') {
            if (typeof to === 'number' && to > from) seed = target.text.slice(from, to)
            else seed = identifierAtPosition(target.text, from) ?? ''
          }
          if (seed !== '' && !seed.includes('\n')) setFindQuery(seed)
        }
        setFindAt(0)
        setFindFocus(focus)
        setSearchOpen(false)
        setFindOpen(true)
      }, [activeIndex, findOpen, findQuery])

      const findStep = useCallback((delta) => {
        const target = tabsRef.current[activeIndex]
        if (!target) return
        const result = collectMatches(target.text, findQuery, findOptions)
        if (result.matches.length === 0) return
        const base = Math.min(findAt, result.matches.length - 1)
        focusFindMatch((base + delta + result.matches.length) % result.matches.length)
      }, [activeIndex, findAt, findOptions, findQuery, focusFindMatch])

      const replaceOne = useCallback(() => {
        const target = tabsRef.current[activeIndex]
        if (!target) return
        const result = collectMatches(target.text, findQuery, findOptions)
        if (result.matches.length === 0) return
        const match = result.matches[Math.min(findAt, result.matches.length - 1)]
        const next = `${target.text.slice(0, match.start)}${findReplacement}${target.text.slice(match.end)}`
        updateActive({ text: next, dirty: next !== target.savedText })
        updateCursor(next)
        // Step past the text we just wrote so pressing Replace again advances to the
        // next match instead of replacing the same spot forever.
        const after = collectMatches(next, findQuery, findOptions)
        const position = match.start + findReplacement.length
        let nextIndex = after.matches.findIndex((item) => item.start >= position)
        if (nextIndex < 0) nextIndex = 0
        setFindAt(nextIndex)
        const nextMatch = after.matches[nextIndex]
        window.setTimeout(() => {
          const area = textareaRef.current
          if (area === null || area === undefined || typeof area.setSelectionRange !== 'function' || nextMatch === undefined) return
          area.setSelectionRange(nextMatch.start, nextMatch.end)
        }, 0)
        flash(t('find.replacedOne'))
      }, [activeIndex, findAt, findOptions, findQuery, findReplacement, flash, updateActive, updateCursor])

      const replaceEvery = useCallback(() => {
        const target = tabsRef.current[activeIndex]
        if (!target) return
        const result = collectMatches(target.text, findQuery, findOptions)
        if (result.matches.length === 0) return
        // A very large match set makes one synchronous rewrite a frozen panel; refuse
        // instead of pretending the replace ran. Regular-expression replacements are
        // always literal (no $1 expansion), which the UI title says.
        if (result.overflow === true) {
          flash(t('find.tooMany', { count: FIND_MATCH_LIMIT }))
          return
        }
        let next = ''
        let last = 0
        for (const match of result.matches) {
          next += `${target.text.slice(last, match.start)}${findReplacement}`
          last = match.end
        }
        next += target.text.slice(last)
        updateActive({ text: next, dirty: next !== target.savedText })
        updateCursor(next)
        setFindAt(0)
        flash(t('find.replaced', { count: result.matches.length }))
      }, [activeIndex, findOptions, findQuery, findReplacement, flash, updateActive, updateCursor])

      // Typing or changing an option highlights the first match automatically. The
      // effect deliberately ignores findOpen: reopening with F3 must keep its step.
      useEffect(() => {
        if (findOpen !== true || findQuery === '') return
        focusFindMatch(0)
      }, [findQuery, findCase, findWord, findRegex, focusFindMatch])

      // Focus lands on the requested box (query or replace) when the bar opens.
      useEffect(() => {
        if (!findOpen) return undefined
        const timer = window.setTimeout(() => {
          const input = findFocus === 'replace' ? findReplaceRef.current : findInputRef.current
          if (input && typeof input.focus === 'function') input.focus()
        }, 0)
        return () => window.clearTimeout(timer)
      }, [findOpen, findFocus])

      const openSearchResult = useCallback(async (result) => {
        if (result === null || typeof result !== 'object' || typeof result.path !== 'string' || result.path === '') return
        setSearchOpen(false)
        const line = Number(result.line) || 1
        const column = Number(result.column) || 1
        setPendingJump({ path: result.path, line, column, name: null })
        await openPath(result.path)
      }, [openPath])

      // A file-name hit opens the file itself (cursor at 1:1), unlike a content hit
      // which jumps to the matched line and column.
      const openSearchFile = useCallback(async (path) => {
        if (typeof path !== 'string' || path === '') return
        setSearchOpen(false)
        setPendingJump(null)
        await openPath(path)
        setCursor({ line: 1, col: 1 })
      }, [openPath])

      const handlePanelKeyDown = useCallback((event) => {
        if (!event || typeof event.key !== 'string') return
        // While a dialog is open the dialog owns the keyboard (Enter/Esc handled there),
        // so F5/F12/Ctrl+S and friends must not fire behind it.
        if (dialog !== null) return
        const prevent = () => { if (typeof event.preventDefault === 'function') event.preventDefault() }
        // The find bar is an overlay, but F3/Escape stay live for it while it is open.
        if (event.key === 'Escape' && findOpen === true) {
          prevent()
          closeFind()
          return
        }
        if (event.key === 'F3' && findOpen === true) {
          prevent()
          findStep(event.shiftKey ? -1 : 1)
          return
        }
        // Any other overlay (menus, palettes, search, env picker, dialogs) swallows the
        // editor-mutating shortcuts (save/run/jump/close-tab) so they cannot fire behind
        // it. Shortcuts that switch overlays (Ctrl+P/F/H, Ctrl+`) stay usable. Keep every
        // state here and in the dependency array: a missed dependency reads a stale closure.
        const hasOverlay = selectionMenu !== null || tabMenu !== null || modeMenu !== null
          || launchMenu !== null || envPicker === true || quickOpen === true
          || commandOpen === true || searchOpen === true || findOpen === true
          || treeMenuOpen === true || gitPanel === true || trashOpen === true
          || rootMenu !== null || actionMenu !== null
        const modifier = event.ctrlKey === true || event.metaKey === true
        const key = modifier ? event.key.toLowerCase() : ''
        if (hasOverlay && (event.key === 'F5' || event.key === 'F12' || (modifier && (key === 's' || key === 'w')))) {
          prevent()
          return
        }
        const source = event.target !== null && typeof event.target === 'object' ? event.target : null
        const position = source !== null && typeof source.selectionStart === 'number' ? source.selectionStart : null
        const selectionEnd = source !== null && typeof source.selectionEnd === 'number' ? source.selectionEnd : null
        if (event.key === 'F12') {
          prevent()
          void goToDefinition(event)
          return
        }
        if (event.key === 'F3') {
          prevent()
          if (findOpen !== true) setFindOpen(true)
          findStep(event.shiftKey ? -1 : 1)
          return
        }
        if (event.key === 'F5') {
          prevent()
          if (event.shiftKey) openTests()
          else void runCurrent('file')
          return
        }
        if (event.key === '`' && (event.ctrlKey === true || event.metaKey === true)) {
          prevent()
          toggleTerminal()
          return
        }
        if (!modifier) return
        if (key === 's') {
          prevent()
          void saveActive(false)
          return
        }
        if (key === 'f') {
          prevent()
          if (event.shiftKey) {
            setFindOpen(false)
            setSearchOpen(true)
            return
          }
          openFindBar({ focus: 'query', start: position, end: selectionEnd })
          return
        }
        if (key === 'h') {
          prevent()
          openFindBar({ focus: 'replace', start: position, end: selectionEnd })
          return
        }
        if (key === 'p') {
          prevent()
          if (event.shiftKey) setCommandOpen((current) => !current)
          else setQuickOpen((current) => !current)
          return
        }
        if (key === 'w' && event.altKey) {
          prevent()
          closeTab(activeIndex)
        }
      }, [activeIndex, actionMenu, closeFind, closeTab, commandOpen, dialog, envPicker, findOpen, findStep, gitPanel, goToDefinition, launchMenu, modeMenu, openFindBar, openTests, quickOpen, rootMenu, runCurrent, saveActive, searchOpen, selectionMenu, tabMenu, toggleTerminal, trashOpen, treeMenuOpen])

      // Keyboard shortcuts (F5, F12, Ctrl/Cmd+S/P/Shift+P) are handled on the panel
      // root through handlePanelKeyDown, so they only fire while the editor has focus.

      // Python files get their test list and a syntax check whenever they open,
      // reload or save. Key these by path: pinning a tree-opened tab can leave the
      // numeric active index unchanged while the active file changes.
      useEffect(() => {
        const path = active?.path
        if (typeof path === 'string' && /\.py$/i.test(path)) void loadTests(path)
      }, [activeTabPath, active?.mtimeMs, loadTests])

      useEffect(() => {
        const tab = active
        if (tab && /\.py$/i.test(tab.path)) void checkTab(tab.path)
      }, [activeTabPath, active?.mtimeMs, checkTab])

      // Lint the buffer shortly after typing stops, like an editor's on-type diagnostics.
      useEffect(() => {
        const tab = active
        if (!tab || !/\.py$/i.test(tab.path)) return undefined
        if (lintTimer.current !== 0) window.clearTimeout(lintTimer.current)
        const timer = window.setTimeout(() => { void lintTab(tab.path, tab.text) }, 700)
        lintTimer.current = timer
        return () => window.clearTimeout(timer)
      }, [activeTabPath, active?.text, lintTab])

      // The outline refreshes 500 ms after the active tab or its buffer changes.
      useEffect(() => {
        if (!outlineOpen) return undefined
        const tab = tabs[activeIndex]
        if (!tab) {
          setOutline({ path: '', loading: false, symbols: [], error: null })
          return undefined
        }
        if (!/\.py$/i.test(tab.path)) {
          setOutline({ path: tab.path, loading: false, symbols: [], error: null })
          return undefined
        }
        setOutline((current) => ({ ...current, path: tab.path, loading: true }))
        const timer = window.setTimeout(() => { void loadOutline(tab.path, tab.text) }, 500)
        return () => window.clearTimeout(timer)
      }, [outlineOpen, activeIndex, tabs[activeIndex]?.path, tabs[activeIndex]?.text, loadOutline])

      useEffect(() => {
        if (!quickOpen) return undefined
        const timer = window.setTimeout(() => quickInputRef.current?.focus(), 0)
        return () => window.clearTimeout(timer)
      }, [quickOpen])

      const openRoot = useCallback(() => {
        const next = rootDraft.trim()
        if (next === '') return
        setRoot(next)
        setTabs([])
        setActiveIndex(0)
        setReloadToken((token) => token + 1)
        setStatus({ kind: 'idle', message: null })
      }, [rootDraft])

      const createFile = useCallback(async () => {
        const name = await askText({ title: t('cmd.newFile'), message: t('panel.newFileName'), placeholder: t('panel.newFileName') })
        if (typeof name !== 'string') return
        const path = name.replace(/\\/g, '/').replace(/^\/+/, '').trim()
        if (path === '') return
        setStatus({ kind: 'saving', message: t('panel.saving') })
        try {
          const payload = await callApi('file', { method: 'POST', body: { root, path, text: '', create: true, expectedMtimeMs: 0 } })
          const tab = makeTab({ ...payload, path, text: '', eol: '\n', mtimeMs: payload.mtimeMs })
          setTabs((current) => [...current, tab])
          setActiveIndex(tabsRef.current.length)
          setReloadToken((token) => token + 1)
          setStatus({ kind: 'saved', message: t('panel.saved') })
        } catch (error) {
          setStatus({ kind: 'error', message: errorText(error.code, error.message) })
        }
      }, [askText, root])

      const createFolder = useCallback(async () => {
        if (root === '') return
        const name = await askText({ title: t('tree.newFolder'), message: t('panel.newFolderName'), placeholder: t('panel.newFolderName') })
        if (typeof name !== 'string') return
        const path = name.replace(/\\/g, '/').replace(/^\/+/, '').trim()
        if (path === '') return
        try {
          await callApi('mkdir', { method: 'POST', body: { root, path } })
          setReloadToken((token) => token + 1)
          flash(t('tree.createdFolder', { path }))
        } catch (error) {
          setStatus({ kind: 'error', message: errorText(error.code, error.message) })
        }
      }, [askText, flash, root])

      // Every command reuses an existing handler; tab-only commands are disabled
      // (not hidden) while no file is open.
      const commands = useMemo(() => {
        const hasTab = active !== null
        const isPython = hasTab && /\.py$/i.test(active.path)
        return [
          { id: 'save', label: t('cmd.save'), hint: 'Ctrl+S', disabled: !hasTab, run: () => { void saveActive(false) } },
          { id: 'run', label: t('cmd.run'), hint: 'F5', disabled: !isPython, run: () => { void runCurrent('file') } },
          { id: 'runTests', label: t('cmd.runTests'), hint: 'Shift+F5', disabled: !isPython, run: openTests },
          { id: 'format', label: t('cmd.format'), disabled: !isPython, run: () => { void formatCurrent() } },
          { id: 'quickFix', label: t('cmd.quickFix'), disabled: !isPython, run: () => { void fixProblems() } },
          { id: 'problems', label: t('cmd.problems'), disabled: !hasTab, run: openProblems },
          { id: 'terminal', label: t('cmd.terminal'), hint: 'Ctrl+`', disabled: root === '', run: openTerminal },
          { id: 'outline', label: t('cmd.outline'), disabled: false, run: () => setOutlineOpen((current) => !current) },
          { id: 'definition', label: t('cmd.definition'), hint: 'F12', disabled: !isPython, run: () => { void goToDefinition() } },
          { id: 'interpreter', label: t('cmd.interpreter'), disabled: root === '', run: () => { setEnvPicker(true); void loadEnvs() } },
          { id: 'runConfig', label: t('cmd.runConfig'), disabled: !isPython, run: () => { setLaunchMenu({ left: 12, top: 64 }); void loadEnvs(); void loadLaunch() } },
          { id: 'follow', label: t('cmd.follow'), disabled: false, run: toggleFollow },
          { id: 'newFile', label: t('cmd.newFile'), disabled: root === '', run: () => { void createFile() } },
          { id: 'refreshTree', label: t('cmd.refreshTree'), disabled: root === '', run: () => setReloadToken((token) => token + 1) },
          { id: 'closeTab', label: t('cmd.closeTab'), disabled: !hasTab, run: () => closeTab(activeIndex) },
          { id: 'switchMode', label: t('cmd.switchMode'), disabled: !hasTab, run: () => setModeMenu({ left: 12, top: 64 }) },
          { id: 'toggleFormatOnSave', label: t('cmd.toggleFormatOnSave'), disabled: false, run: toggleFormatOnSave },
        ]
      }, [active, activeIndex, closeTab, createFile, fixProblems, formatCurrent, goToDefinition, loadEnvs, loadLaunch, openProblems, openTerminal, openTests, root, runCurrent, saveActive, toggleFollow, toggleFormatOnSave])

      const language = active ? languageOf(active.path) : 'text'
      const dirtyCount = tabs.filter((tab) => tab.dirty).length

      // Rows for the tab context menu; hints only show for shortcuts we actually bind.
      const tabMenuItem = (key, label, hint, onClick, disabled = false) => h('li', { key, role: 'none' },
        h('button', {
          type: 'button',
          className: 'dsh-ce-menu-row',
          role: 'menuitem',
          disabled,
          onClick,
        },
          h('span', null, label),
          hint === '' ? null : h('span', { className: 'dsh-ce-menu-shortcut' }, hint),
        ),
      )


      const navButton = (name, icon, label, pressed, onClick, disabled = false) => {
        const legacy = name === 'search' ? ' dsh-ce-search-toggle'
          : name === 'quickopen' ? ' dsh-ce-head-quickopen'
            : name === 'git' ? ' dsh-ce-head-git'
              : name === 'trash' ? ' dsh-ce-head-trash'
                : ''
        return h('button', {
          type: 'button',
          className: `dsh-ce-nav-btn dsh-ce-nav-${name}${legacy}`,
          title: label,
          'aria-label': label,
          'aria-pressed': pressed === true,
          disabled,
          onClick: () => onClick(),
        },
          h('span', { className: 'dsh-ce-nav-icon', 'aria-hidden': true }, icon),
          h('span', { className: 'dsh-ce-nav-label' }, label),
        )
      }
      const menuItem = (key, label, onClick, disabled = false) => h('li', { key, role: 'none' },
        h('button', {
          type: 'button',
          className: 'dsh-ce-menu-row',
          role: 'menuitem',
          disabled,
          onClick: () => { onClick() },
        }, label),
      )
      const actionButton = (name, icon, label, disabled, onClick, pressed) => h('button', {
        type: 'button',
        className: name === 'terminal' ? 'dsh-ce-btn dsh-ce-head-terminal' : 'dsh-ce-btn',
        'data-act': name,
        title: label,
        'aria-label': label,
        'aria-pressed': pressed,
        disabled,
        onClick,
      }, name === 'terminal' ? null : icon, h('span', { className: 'dsh-ce-sr-only' }, label))

      return h('div', { className: 'dsh-ce-root', ref: rootRef, onKeyDown: handlePanelKeyDown },
        h('style', { 'data-dsh-ce-style': 'panel' }, CSS),
        h('div', { className: 'dsh-ce-head dsh-ce-rootbar' },
          h('button', {
            type: 'button',
            className: 'dsh-ce-btn dsh-ce-icon-btn dsh-ce-root-open',
            title: t('panel.open'),
            'aria-label': t('panel.open'),
            onClick: openRoot,
          }, ceIcon('folder-open'), h('span', { className: 'dsh-ce-sr-only' }, t('panel.open'))),
          h('input', {
            className: 'dsh-ce-root-input',
            value: rootDraft,
            spellCheck: false,
            placeholder: t('panel.rootPlaceholder'),
            'aria-label': t('panel.root'),
            onChange: (event) => setRootDraft(event.target.value),
            onKeyDown: (event) => { if (event.key === 'Enter') openRoot() },
          }),
          h('button', {
            type: 'button',
            className: 'dsh-ce-btn dsh-ce-icon-btn dsh-ce-root-refresh',
            title: t('panel.refresh'),
            'aria-label': t('panel.refresh'),
            onClick: () => setReloadToken((token) => token + 1),
          }, ceIcon('refresh'), h('span', { className: 'dsh-ce-sr-only' }, t('panel.refresh'))),
          h('button', {
            type: 'button',
            className: 'dsh-ce-btn dsh-ce-icon-btn dsh-ce-root-more',
            title: t('panel.rootMenu'),
            'aria-label': t('panel.rootMenu'),
            'aria-haspopup': 'menu',
            'aria-expanded': rootMenu !== null,
            onClick: (event) => openRootMenu(event.currentTarget),
          }, ceIcon('more'), h('span', { className: 'dsh-ce-sr-only' }, t('panel.rootMenu'))),
        ),
        rootMenu === null ? null : h('ul', { className: 'dsh-ce-menu dsh-ce-root-menu', role: 'menu', style: { left: rootMenu.left, top: rootMenu.top } },
          menuItem('reset', t('panel.resetToSession'), () => {
            setRootMenu(null)
            if (cwd !== '') {
              setRootDraft(cwd)
              setRoot(cwd)
              setTabs([])
              setActiveIndex(0)
            }
          }, cwd === ''),
          menuItem('copyRoot', t('panel.copyPath'), () => {
            setRootMenu(null)
            if (root !== '') void copyToClipboard(root, t('panel.copyPath'))
          }, root === ''),
        ),
        h('div', { className: 'dsh-ce-nav', role: 'toolbar', 'aria-label': t('panel.rootMenu') },
          navButton('search', ceIcon('search'), t('search.label'), searchOpen, () => {
            setQuickOpen(false)
            setGitPanel(false)
            setTrashOpen(false)
            setCommandOpen(false)
            setFindOpen(false)
            setSearchOpen(true)
          }, root === ''),
          navButton('quickopen', ceIcon('arrow-right'), t('quick.title'), quickOpen, () => {
            setSearchOpen(false)
            setGitPanel(false)
            setTrashOpen(false)
            setCommandOpen(false)
            setFindOpen(false)
            setQuickOpen(true)
          }, root === ''),
          navButton('git', ceIcon('git-branch'), t('git.title'), gitPanel, () => {
            setSearchOpen(false)
            setQuickOpen(false)
            setCommandOpen(false)
            setFindOpen(false)
            setTrashOpen(false)
            setGitPanel(true)
          }, root === ''),
          navButton('trash', ceIcon('trash'), t('trash.title'), trashOpen, () => {
            setSearchOpen(false)
            setQuickOpen(false)
            setCommandOpen(false)
            setFindOpen(false)
            setGitPanel(false)
            setTrashOpen(true)
          }, root === ''),
        ),
        h('div', { className: 'dsh-ce-body', ref: bodyRef },
          root === ''
            ? h('div', { className: 'dsh-ce-full' }, t('panel.noRoot'))
            : h(React.Fragment, null,
              h(TreePane, {
                root,
                sideWidth,
                activePath: active?.path ?? '',
                onOpen: (path) => void openPath(path, { fromTree: true }),
                onRenamed: renameTabsForPath,
                onDeleted: closeTabsForPath,
                onOperationError: (message) => flash(message),
                askText,
                askConfirm,
                reloadToken,
                revealToken,
                onReveal: (path) => void revealPath(path),
                onCopyPath: (path) => void copyToClipboard(path, t('tree.pathLabel')),
                onOpenTrash: () => setTrashOpen(true),
                onMenuOpenChange: handleTreeMenuOpenChange,
                treeMenuCloseRef,
                beforeMenuOpen: handleTreeMenuBeforeOpen,
                onNewFile: () => void createFile(),
                onNewFolder: () => void createFolder(),
                collapseToken,
                trashMode,
                onTrashed: handleTrashed,
              }),
              h('div', {
                className: 'dsh-ce-splitter',
                role: 'separator',
                'aria-orientation': 'vertical',
                'aria-label': t('splitter.label'),
                'aria-valuemin': SIDE_MIN_WIDTH,
                'aria-valuemax': sideMaxWidth(),
                'aria-valuenow': sideWidth,
                title: t('splitter.hint'),
                tabIndex: 0,
                'data-dragging': sideDragging ? 'true' : undefined,
                onPointerDown: beginSideDrag,
                onPointerMove: moveSideDrag,
                onPointerUp: endSideDrag,
                onPointerCancel: endSideDrag,
                onDoubleClick: (event) => { event?.preventDefault?.(); resetSideWidth() },
                onKeyDown: handleSplitterKey,
              }),
            ),
          h('div', { className: 'dsh-ce-main' },
            h('div', { className: 'dsh-ce-tabbar' },
              h('div', { className: 'dsh-ce-tabs', role: 'tablist' },
                ...tabs.map((tab, index) => h('div', {
                  key: tab.path,
                  className: 'dsh-ce-tab',
                  role: 'tab',
                  'aria-selected': index === activeIndex,
                  'data-active': index === activeIndex ? 'true' : undefined,
                  title: tab.path,
                  onClick: () => activateTab(index),
                  onAuxClick: (event) => { if (event.button === 1) closeTab(index) },
                  onContextMenu: (event) => openTabMenu(event, index),
                },
                  tab.dirty ? h('span', { className: 'dsh-ce-dot', 'aria-hidden': true }) : null,
                  h(FileGlyph, { kind: fileIconPath(tab.path) }),
                  h('span', { className: 'dsh-ce-tab-name' }, fileName(tab.path)),
                  index === activeIndex
                    ? h('button', {
                      type: 'button',
                      className: 'dsh-ce-tab-mode',
                      'aria-haspopup': 'menu',
                      'aria-expanded': modeMenu !== null,
                      'aria-label': t('mode.switch'),
                      title: `${t('mode.label')}: ${t(modeKey(tab.mode, tab.path))}`,
                      onClick: (event) => {
                        event.stopPropagation()
                        openModeMenu(event.currentTarget)
                      },
                    }, ceIcon('chevron-down', 12))
                    : null,
                  h('button', {
                    type: 'button',
                    className: 'dsh-ce-tab-close',
                    'aria-label': t('panel.close'),
                    onClick: (event) => { event.stopPropagation(); closeTab(index) },
                  }, ceIcon('x', 12)),
                )),
              ),
              h('div', { className: 'dsh-ce-actions', role: 'toolbar', 'aria-label': t('panel.actionsMenu') },
                actionButton('find', ceIcon('search'), t('find.button'), active === null || active.mode === MODE_PREVIEW || active.mode === MODE_PDF || active.mode === MODE_VIEW, () => { if (findOpen) closeFind(); else openFindBar() }, findOpen),
                actionButton('save', ceIcon('save'), t('panel.save'), root === '' || active === null, () => void saveActive(false)),
                actionButton('run', ceIcon('play'), t('run.label'), active === null || !/\.py$/i.test(active.path), () => void runCurrent('file')),
                actionButton('test', ceIcon('check'), t('run.test'), active === null || !/\.py$/i.test(active.path), openTests),
                actionButton('terminal', ceIcon('terminal'), t('terminal.tab'), root === '', openTerminal, outputTab === 'terminal' && output.open === true),
                h('button', {
                  type: 'button',
                  className: 'dsh-ce-act dsh-ce-act-more',
                  ref: actionMoreRef,
                  title: t('panel.actionsMenu'),
                  'aria-label': t('panel.actionsMenu'),
                  'aria-haspopup': 'menu',
                  'aria-expanded': actionMenu !== null,
                  onClick: (event) => openActionMenu(event.currentTarget),
                }, ceIcon('more')),
              ),
              actionMenu === null ? null : h('ul', {
                className: 'dsh-ce-menu dsh-ce-action-menu',
                role: 'menu',
                style: { left: actionMenu.left, top: actionMenu.top },
              },
                menuItem('outline', t('outline.label'), () => { setActionMenu(null); setOutlineOpen((current) => !current) }),
                menuItem('format', t('format.label'), () => { setActionMenu(null); void formatCurrent() }),
                menuItem('problems', `${t('problems.tab')}${(active?.problems?.items ?? []).length > 0 ? ` ${active.problems.items.length}` : ''}`, () => { setActionMenu(null); openProblems() }),
                h('li', { key: 'sep-actions', className: 'dsh-ce-menu-sep', 'aria-hidden': true }),
                menuItem('newFile', t('cmd.newFile'), () => { setActionMenu(null); void createFile() }),
                menuItem('newFolder', t('tree.newFolder'), () => { setActionMenu(null); void createFolder() }),
                menuItem('collapseAll', t('panel.collapseAll'), () => { setActionMenu(null); setCollapseToken((token) => token + 1) }),
                h('li', { key: 'sep-more', className: 'dsh-ce-menu-sep', 'aria-hidden': true }),
                menuItem('launch', t('launch.label'), () => { setActionMenu(null); openLaunchMenu(actionMoreRef.current) }),
                menuItem('follow', follow ? t('follow.on') : t('follow.off'), () => { setActionMenu(null); toggleFollow() }),
              ),
            ),
            outlineOpen
              ? h(OutlinePanel, {
                activePath: active === null ? '' : active.path,
                outline,
                onJump: jumpTo,
                onClose: () => setOutlineOpen(false),
              })
              : null,
            h('div', { className: 'dsh-ce-editor' },
              findOpen
                ? h(FindBar, {
                  inputRef: findInputRef,
                  replaceRef: findReplaceRef,
                  query: findQuery,
                  replacement: findReplacement,
                  caseSensitive: findCase,
                  wholeWord: findWord,
                  regex: findRegex,
                  overflow: findOverflow,
                  invalid: findInvalid,
                  focusTarget: findFocus,
                  matchCount: findMatches.length,
                  matchIndex: findPosition,
                  onQuery: (value) => { setFindQuery(value); setFindAt(0) },
                  onReplacement: setFindReplacement,
                  onToggleCase: () => { setFindCase((current) => !current); setFindAt(0) },
                  onToggleWord: () => { setFindWord((current) => !current); setFindAt(0) },
                  onToggleRegex: () => { setFindRegex((current) => !current); setFindAt(0) },
                  onNext: () => findStep(1),
                  onPrev: () => findStep(-1),
                  onReplace: replaceOne,
                  onReplaceAll: replaceEvery,
                  onClose: closeFind,
                })
                : null,
              active === null
                ? h('div', { className: 'dsh-ce-full' }, t('panel.empty'))
                : h(React.Fragment, null,
                  active.stale
                    ? h('div', { className: 'dsh-ce-banner', role: 'status' },
                      h('span', null, t('panel.stale')),
                      active.diff === null || active.diff === undefined
                        ? h('button', { type: 'button', className: 'dsh-ce-btn', onClick: () => void openDiff() }, t('diff.label'))
                        : null,
                      h('button', { type: 'button', className: 'dsh-ce-btn', onClick: () => void reloadActive() }, t('panel.staleReload')),
                      h('button', { type: 'button', className: 'dsh-ce-btn dsh-ce-btn-primary', onClick: () => void saveActive(true) }, t('panel.staleOverwrite')),
                    )
                    : null,
                  active.syntax !== null && active.syntax !== undefined && active.syntax.ok === false
                    ? h('div', { className: 'dsh-ce-syntax', role: 'status' },
                      h('span', null, t('check.failed')),
                      active.syntax.line ? h('span', null, t('check.line', { line: active.syntax.line })) : null,
                      h('span', null, active.syntax.message ?? ''),
                    )
                    : null,
                  active.diff !== null && active.diff !== undefined
                    ? h(DiffView, {
                      diff: active.diff,
                      onUseDisk: useDiskVersion,
                      onKeepMine: () => void keepMyVersion(),
                      onClose: () => updateActive({ diff: null }),
                    })
                    : active.mode === MODE_PDF
                      ? h(PdfViewer, { root, path: active.path, mtimeMs: active.mtimeMs })
                      : active.mode === MODE_VIEW
                      ? h(ViewerPane, { root, path: active.path, mtimeMs: active.mtimeMs })
                      : active.mode === MODE_PREVIEW
                      ? h(MarkdownPreview, { text: active.text })
                      : h(CodeEditor, {
                        text: active.text,
                        language: active.mode === MODE_TEXT ? 'text' : language,
                        findMatches: findOpen ? findMatches : NO_FIND_MATCHES,
                        findActiveStart: findOpen && findMatches.length > 0 ? findMatches[findPosition]?.start ?? null : null,
                        textareaRef,
                        onChange: (next) => {
                          pushUndoSnapshot(active.text)
                          updateActive({ text: next, dirty: next !== active.savedText })
                          updateCursor(next)
                        },
                        onScrollState: () => updateCursor(),
                        onSelectionChange: recordSelection,
                        onSelectionClear: clearSelection,
                        onSelectionContextMenu: openSelectionMenu,
                      }),
                ),
              tabMenu === null || tabs[tabMenu.index] === undefined
                ? null
                : (() => {
                  const index = tabMenu.index
                  const target = tabs[index]
                  const closeMenu = () => setTabMenu(null)
                  return h('ul', {
                    className: 'dsh-ce-menu dsh-ce-tab-menu',
                    role: 'menu',
                    'aria-label': t('tab.menuLabel'),
                    style: { left: tabMenu.left, top: tabMenu.top },
                  },
                    tabMenuItem('close', t('tab.close'), 'Ctrl+F4', () => { closeMenu(); void closeTab(index) }),
                    tabMenuItem('closeOthers', t('tab.closeOthers'), '', () => {
                      const others = tabs.map((_, at) => at).filter((at) => at !== index)
                      closeMenu()
                      void closeTabSet(others, 'tab.closeOthers')
                    }, tabs.length < 2),
                    tabMenuItem('closeRight', t('tab.closeRight'), '', () => {
                      const right = tabs.map((_, at) => at).filter((at) => at > index)
                      closeMenu()
                      void closeTabSet(right, 'tab.closeRight')
                    }, index >= tabs.length - 1),
                    tabMenuItem('closeSaved', t('tab.closeSaved'), '', () => {
                      const saved = tabs.map((_, at) => at).filter((at) => tabs[at].dirty !== true)
                      closeMenu()
                      void closeTabSet(saved, 'tab.closeSaved')
                    }, tabs.every((tab) => tab.dirty === true)),
                    tabMenuItem('closeAll', t('tab.closeAll'), '', () => {
                      closeMenu()
                      void closeTabSet(tabs.map((_, at) => at), 'tab.closeAll')
                    }),
                    h('li', { key: 'sep-copy', className: 'dsh-ce-menu-sep', 'aria-hidden': true }),
                    tabMenuItem('copyPath', t('tab.copyPath'), '', () => {
                      closeMenu()
                      void copyToClipboard(absolutePathOf(target.path), t('tab.copyPath'))
                    }),
                    tabMenuItem('copyRelative', t('tab.copyRelative'), '', () => {
                      closeMenu()
                      void copyToClipboard(target.path, t('tab.copyRelative'))
                    }),
                    tabMenuItem('copyBreadcrumb', t('tab.copyBreadcrumb'), '', () => {
                      closeMenu()
                      void copyToClipboard(target.path.split('/').join(' > '), t('tab.copyBreadcrumb'))
                    }),
                    tabMenuItem('reveal', t('reveal.title'), '', () => {
                      closeMenu()
                      void revealPath(target.path)
                    }),
                    h('li', { key: 'sep-reopen', className: 'dsh-ce-menu-sep', 'aria-hidden': true }),
                    tabMenuItem('reopen', t('tab.reopen'), '', () => {
                      setActiveIndex(index)
                      setTabMenu(null)
                      setModeMenu({ left: tabMenu.left, top: tabMenu.top })
                    }),
                    tabMenuItem('addToChat', t('tab.addToChat'), '', () => {
                      closeMenu()
                      void copyToClipboard(`@${target.path}`, t('tab.chatRefLabel'))
                    }),
                    tabMenuItem('addFileToChat', t('tab.fileToChat'), '', () => {
                      closeMenu()
                      void addFileToChat(target.path)
                    }),
                  )
                })(),
              selectionMenu === null
                ? null
                : (() => {
                  const hasSelection = selectionMenu.end > selectionMenu.start
                  const closeMenu = () => setSelectionMenu(null)
                  const row = (key, label, hint, action, disabled = false) => tabMenuItem(
                    key,
                    label,
                    hint,
                    () => { closeMenu(); action() },
                    disabled,
                  )
                  return h('ul', {
                    className: 'dsh-ce-menu dsh-ce-selection-menu',
                    role: 'menu',
                    'aria-label': t('selection.menuLabel'),
                    style: { left: selectionMenu.left, top: selectionMenu.top },
                  },
                    row('undo', t('selection.undo'), 'Ctrl+Z', () => applyHistory('undo')),
                    row('redo', t('selection.redo'), 'Ctrl+Y', () => applyHistory('redo')),
                    h('li', { key: 'sep-edit', className: 'dsh-ce-menu-sep', 'aria-hidden': true }),
                    row('cut', t('selection.cut'), 'Ctrl+X', () => { void cutSelection() }, !hasSelection),
                    row('copy', t('selection.copy'), 'Ctrl+C', () => { void copySelection() }, !hasSelection),
                    row('paste', t('selection.paste'), 'Ctrl+V', () => { void pasteSelection() }),
                    row('selectAll', t('selection.selectAll'), 'Ctrl+A', selectAllText),
                    h('li', { key: 'sep-chat', className: 'dsh-ce-menu-sep', 'aria-hidden': true }),
                    row('addToChat', t('selection.addToChat'), '', () => { void addSelectionToChat() }, !hasSelection),
                  )
                })(),
              modeMenu === null || active === null
                ? null
                : h('ul', { className: 'dsh-ce-menu', role: 'menu', style: { left: modeMenu.left, top: modeMenu.top } },
                  ...modesFor(active.path).map((mode) => h('li', { key: mode.id, role: 'none' },
                    h('button', {
                      type: 'button',
                      className: 'dsh-ce-menu-row',
                      role: 'menuitemradio',
                      'aria-checked': active.mode === mode.id,
                      onClick: () => applyMode(mode.id),
                    },
                      h('span', { className: 'dsh-ce-menu-check', 'aria-hidden': true }, active.mode === mode.id ? '✓' : ''),
                      h('span', null, t(mode.key)),
                    ),
                  ))),
              launchMenu === null
                ? null
                : h('ul', { className: 'dsh-ce-menu', role: 'menu', style: { left: launchMenu.left, top: launchMenu.top } },
                  h('li', { role: 'none' },
                    h('button', {
                      type: 'button',
                      className: 'dsh-ce-menu-row',
                      title: t('env.hint'),
                      onClick: () => {
                        setLaunchMenu(null)
                        setEnvPicker(true)
                        void loadEnvs()
                      },
                    },
                      h('span', { className: 'dsh-ce-menu-check' }, '🐍'),
                      h('span', { className: 'dsh-ce-menu-grow' }, t('launch.interpreter')),
                      (() => {
                        const env = envInfoFor(envs, envs.active)
                        return h('span', {
                          className: 'dsh-ce-interp-right',
                          title: env === null ? t('env.none') : `${env.path}\n${t('launch.pickInterpreter')}`,
                        },
                          env === null
                            ? t('env.none')
                            : [
                              h('span', { className: 'dsh-ce-interp-name' }, env.label),
                              env.version === '' ? null : h('span', { className: 'dsh-ce-interp-version' }, env.version),
                              h('span', { className: 'dsh-ce-interp-caret' }, '⌄'),
                            ])
                      })(),
                    ),
                  ),
                  h('li', { role: 'none' }, h('button', { type: 'button', className: 'dsh-ce-menu-row', onClick: () => { setLaunchMenu(null); void runCurrent('file') } },
                    h('span', { className: 'dsh-ce-menu-check' }),
                    h('span', null, t('launch.plain')),
                  )),
                  ...launchData.configs.map((config, index) => h('li', { key: `cfg:${index}`, role: 'none' },
                    h('button', {
                      type: 'button',
                      className: 'dsh-ce-menu-row',
                      title: `${config.program} ${(config.args ?? []).join(' ')}`,
                      onClick: () => runWithConfig(config),
                    },
                      h('span', { className: 'dsh-ce-menu-check' }),
                      h('span', null, config.name),
                    ),
                  )),
                  launchData.error !== null
                    ? h('li', { role: 'none' }, h('span', { className: 'dsh-ce-tree-msg' }, launchData.error))
                    : null,
                ),
              output.open
                ? h(OutputPanel, {
                  root,
                  output,
                  tests,
                  problems: active?.problems ?? { items: [], available: true, error: null },
                  runtime: envInfoFor(envs, output.result?.interpreter ?? output.interpreter ?? envs.active, output.result?.interpreterVersion),
                  activeTab: outputTab,
                  onTab: setOutputTab,
                  onRunTest: (id) => void runTest(id),
                  onRunAll: () => void runAllTests(),
                  onCancel: cancelRun,
                  onJump: jumpTo,
                  onFix: () => void fixProblems(),
                  onClose: closeOutputPanel,
                  onRunAgain: () => void runCurrent(output.mode),
                  height: outputHeight,
                  maxHeight: clampOutputHeight(Number.MAX_SAFE_INTEGER, rootRef.current?.clientHeight),
                  resizing: resizingOutput,
                  onGripMouseDown: beginOutputResize,
                  onGripDoubleClick: resetOutputHeight,
                  onGripKeyDown: handleOutputGripKeyDown,
                  terminal: { text: terminalText, cwd: terminalCwd, input: terminalInput, running: terminalRunning },
                  onTerminalInput: setTerminalInput,
                  onTerminalKeyDown: handleTerminalKeyDown,
                  onTerminalStop: stopTerminal,
                  terminalInputRef,
                  terminalOutRef,
                })
                : null,
              envPicker
                ? h(EnvPicker, {
                  envs,
                  busy: envBusy,
                  error: envError,
                  onPick: (path) => void pickEnv(path),
                  onManual: manualEnv,
                  onCreate: () => void createVenv(),
                  onRefresh: () => void loadEnvs(),
                  onClose: () => setEnvPicker(false),
                })
                : null,
              quickOpen ? h(QuickOpen, { root, inputRef: quickInputRef, onPick: (path) => { setQuickOpen(false); void openPath(path) }, onClose: () => setQuickOpen(false) }) : null,
              searchOpen ? h(WorkspaceSearch, {
                root,
                onOpenResult: (result) => void openSearchResult(result),
                onOpenFile: (path) => void openSearchFile(path),
                onClose: () => setSearchOpen(false),
              }) : null,
              gitPanel ? h(GitPanel, {
                root,
                changeTick: gitChangeTick,
                askConfirm,
                onToast: (message) => flash(message),
                onClose: () => setGitPanel(false),
              }) : null,
              trashOpen ? h(TrashPanel, {
                root,
                askConfirm,
                onToast: (message) => flash(message),
                onClose: () => setTrashOpen(false),
                onChanged: () => setReloadToken((token) => token + 1),
                trashMode,
                onModeChange: (mode) => void changeTrashMode(mode),
                refreshToken: trashToken,
              }) : null,
              commandOpen ? h(CommandPalette, {
                commands,
                inputRef: commandInputRef,
                onPick: (command) => { setCommandOpen(false); command.run() },
                onClose: () => setCommandOpen(false),
              }) : null,
              toast !== ''
                ? h('div', { className: 'dsh-ce-toast', role: 'status' },
                  h('span', { className: 'dsh-ce-toast-text', title: toast }, toast),
                  toastAction !== null
                    ? h('button', {
                      type: 'button',
                      className: 'dsh-ce-toast-action',
                      onClick: runToastAction,
                    }, toastAction.label)
                    : null)
                : status.kind === 'error' || status.kind === 'stale'
                  ? h('div', { className: 'dsh-ce-toast', role: 'status' }, status.message)
                  : status.kind === 'saved'
                    ? h('div', { className: 'dsh-ce-toast', role: 'status' }, status.message)
                    : null,
            ),
          ),
        ),
        h('div', { className: 'dsh-ce-status' },
          (() => {
            const env = envInfoFor(envs, envs.active)
            return h('button', {
              type: 'button',
              className: 'dsh-ce-status-env',
              'data-kind': env?.kind ?? 'none',
              title: env === null
                ? t('env.hint')
                : t('env.statusTitle', { label: env.label, version: env.version, path: env.path }),
              onClick: () => { setEnvPicker((current) => !current); void loadEnvs() },
            }, env === null
              ? t('env.none')
              : [
                h('span', { className: 'dsh-ce-status-env-chip' }, '🐍'),
                h('span', { className: 'dsh-ce-status-env-name' }, env.label),
                env.version === '' ? null : h('span', { className: 'dsh-ce-status-env-version' }, env.version),
              ])
          })(),
          h('span', { className: 'dsh-ce-status-path', title: active === null ? '' : active.path },
            active === null ? t('panel.empty') : active.path),
          active !== null && active.dirty ? h('span', { className: 'dsh-ce-status-item dsh-ce-status-dirty' }, `● ${t('status.dirty')}`) : null,
          h('span', { className: 'dsh-ce-status-spacer' }),
          watchState === 'error' ? h('span', { className: 'dsh-ce-output-bad dsh-ce-status-item' }, t('watch.error')) : null,
          follow ? h('span', { className: 'dsh-ce-run-on dsh-ce-status-item' }, t('watch.live')) : null,
          active === null ? null : h('span', { className: 'dsh-ce-status-item' }, t('status.line', { line: cursor.line, col: cursor.col })),
          h('span', { className: 'dsh-ce-status-item' }, t('status.spaces')),
          h('span', { className: 'dsh-ce-status-item' }, t('status.utf8')),
          active === null ? null : h('span', { className: 'dsh-ce-status-item' }, active.eol === '\r\n' ? t('status.crlf') : t('status.lf')),
          active === null ? null : h('span', { className: 'dsh-ce-status-item' }, t(modeKey(active.mode, active.path))),
          h('button', {
            type: 'button',
            className: 'dsh-ce-status-panel',
            'aria-pressed': output.open === true ? 'true' : 'false',
            title: output.open === true ? t('status.panelHide') : t('status.panelShow'),
            onClick: () => { toggleOutputPanel() },
          },
            h('span', null, t('status.panel')),
            h('span', { className: 'dsh-ce-status-panel-arrow', 'aria-hidden': true }, output.open === true ? '▴' : '▾'),
          ),
          dirtyCount > 0 ? h('span', { className: 'dsh-ce-status-item' }, t('status.tabs', { count: tabs.length })) : null,
        ),
        dialog !== null
          ? h(DialogHost, {
            dialog,
            inputRef: dialogInputRef,
            onChange: changeDialogValue,
            onConfirm: confirmDialog,
            onCancel: cancelDialog,
          })
          : null,
      )
    }

    function makeTab(payload, mode) {
      const text = typeof payload.text === 'string' ? payload.text : ''
      const path = String(payload.path ?? '')
      const kind = viewerKindOf(path)
      const readOnly = payload.readOnly === true
      const fallback = kind === 'pdf' ? MODE_PDF : kind === null ? MODE_CODE : MODE_VIEW
      let requested = typeof mode === 'string' && mode !== '' ? mode : fallback
      const known = [MODE_CODE, MODE_TEXT, MODE_PREVIEW, MODE_PDF, MODE_VIEW]
      if (known.includes(requested) !== true) requested = fallback
      if (requested === MODE_PREVIEW && languageOf(path) !== 'md') requested = MODE_CODE
      if (requested === MODE_VIEW && kind === null) requested = MODE_CODE
      const resolved = readOnly ? (kind === 'pdf' ? MODE_PDF : MODE_VIEW) : requested
      return {
        path,
        text,
        savedText: text,
        eol: payload.eol === '\r\n' ? '\r\n' : '\n',
        mtimeMs: Number(payload.mtimeMs) || 0,
        dirty: false,
        stale: false,
        loading: false,
        created: false,
        readOnly,
        mode: resolved,
      }
    }

    /* ------------------------------------------------------------------ */
    /* Symbol outline                                                      */
    /* ------------------------------------------------------------------ */

    function OutlinePanel({ activePath, outline, onJump, onClose }) {
      const symbols = Array.isArray(outline?.symbols) ? outline.symbols : []
      let body
      if (activePath === '') {
        body = h('div', { className: 'dsh-ce-outline-empty' }, t('panel.empty'))
      } else if (!/\.py$/i.test(activePath)) {
        body = h('div', { className: 'dsh-ce-outline-empty' }, t('outline.notPython'))
      } else if (typeof outline?.error === 'string' && outline.error !== '') {
        body = h('div', { className: 'dsh-ce-outline-empty' }, t('outline.error', { message: outline.error }))
      } else if (symbols.length === 0) {
        body = h('div', { className: 'dsh-ce-outline-empty' }, outline?.loading === true ? t('outline.loading') : t('outline.empty'))
      } else {
        body = h('div', { className: 'dsh-ce-outline-list', role: 'list' },
          ...symbols.map((symbol, index) => {
            const kind = typeof symbol.kind === 'string' ? symbol.kind : 'function'
            const qualified = typeof symbol.qualified === 'string' ? symbol.qualified : String(symbol.name ?? '')
            return h('button', {
              key: `${qualified}:${index}`,
              type: 'button',
              className: 'dsh-ce-outline-row',
              role: 'listitem',
              'data-kind': kind,
              title: `${qualified} · ${t('check.line', { line: symbol.line })}`,
              style: { paddingLeft: 8 + Math.max(0, Number(symbol.depth) || 0) * 12 },
              onClick: () => onJump(symbol.line, symbol.column),
            },
              h('span', { className: 'dsh-ce-outline-kind', 'data-kind': kind, title: t(`outline.kind.${kind}`) }, kindMarker(kind)),
              h('span', { className: 'dsh-ce-outline-name' }, symbol.name),
              h('span', { className: 'dsh-ce-outline-line' }, `:${symbol.line}`),
            )
          }),
        )
      }
      return h('div', { className: 'dsh-ce-outline', role: 'region', 'aria-label': t('outline.label') },
        h('div', { className: 'dsh-ce-outline-head' },
          h('span', { className: 'dsh-ce-outline-title' }, t('outline.label')),
          symbols.length > 0 ? h('span', { className: 'dsh-ce-outline-count' }, String(symbols.length)) : null,
          h('span', { className: 'dsh-ce-output-spacer' }),
          h('button', { type: 'button', className: 'dsh-ce-btn', onClick: onClose }, t('panel.close')),
        ),
        body,
      )
    }

    /* ------------------------------------------------------------------ */
    /* Command palette                                                     */
    /* ------------------------------------------------------------------ */

    function CommandPalette({ commands, inputRef, onPick, onClose }) {
      const [query, setQuery] = useState('')
      const [index, setIndex] = useState(0)
      const list = Array.isArray(commands) ? commands : []
      const needle = query.trim().toLowerCase()
      const visible = needle === '' ? list : list.filter((command) => String(command.label).toLowerCase().includes(needle))
      const selected = Math.max(0, Math.min(index, visible.length - 1))
      const choose = (command) => { if (command.disabled !== true) onPick(command) }
      const onKeyDown = (event) => {
        if (event.key === 'Escape') { event.preventDefault(); onClose(); return }
        if (event.key === 'ArrowDown') { event.preventDefault(); setIndex(Math.min(visible.length - 1, selected + 1)); return }
        if (event.key === 'ArrowUp') { event.preventDefault(); setIndex(Math.max(0, selected - 1)); return }
        if (event.key === 'Enter') {
          event.preventDefault()
          const picked = visible[selected]
          if (picked !== undefined) choose(picked)
        }
      }
      return h('div', { className: 'dsh-ce-quick dsh-ce-command', role: 'dialog', 'aria-label': t('cmd.title') },
        h('input', {
          ref: inputRef,
          className: 'dsh-ce-quick-input dsh-ce-command-input',
          value: query,
          spellCheck: false,
          placeholder: t('cmd.placeholder'),
          'aria-label': t('cmd.title'),
          onChange: (event) => { setQuery(event.target.value); setIndex(0) },
          onKeyDown,
        }),
        visible.length === 0
          ? h('div', { className: 'dsh-ce-quick-hint' }, t('cmd.empty'))
          : h('ul', { className: 'dsh-ce-quick-list dsh-ce-command-list', role: 'menu' },
            ...visible.map((command, at) => h('li', {
              key: command.id,
              className: 'dsh-ce-quick-row dsh-ce-command-row',
              role: 'menuitem',
              'data-active': at === selected ? 'true' : undefined,
              'data-disabled': command.disabled === true ? 'true' : undefined,
              'aria-disabled': command.disabled === true ? 'true' : undefined,
              title: command.hint ? `${command.label} (${command.hint})` : command.label,
              onMouseEnter: () => setIndex(at),
              onClick: () => choose(command),
            },
              h('span', { className: 'dsh-ce-command-label' }, command.label),
              command.hint ? h('span', { className: 'dsh-ce-command-shortcut' }, command.hint) : null,
            )),
          ),
        h('div', { className: 'dsh-ce-quick-hint' }, t('cmd.hint')),
      )
    }

    /* ------------------------------------------------------------------ */
    /* Quick open                                                          */
    /* ------------------------------------------------------------------ */

    function QuickOpen({ root, inputRef, onPick, onClose }) {
      const [query, setQuery] = useState('')
      const [files, setFiles] = useState([])
      const [index, setIndex] = useState(0)
      const [loading, setLoading] = useState(false)

      useEffect(() => {
        let active = true
        setLoading(true)
        const timer = window.setTimeout(async () => {
          try {
            const payload = await callApi('search', { params: { root, q: query.trim() } })
            if (!active) return
            setFiles(Array.isArray(payload.files) ? payload.files : [])
            setIndex(0)
          } catch (error) {
            if (active) setFiles([])
          } finally {
            if (active) setLoading(false)
          }
        }, 120)
        return () => { active = false; window.clearTimeout(timer) }
      }, [root, query])

      const onKeyDown = (event) => {
        if (event.key === 'Escape') { event.preventDefault(); onClose(); return }
        if (event.key === 'ArrowDown') { event.preventDefault(); setIndex((current) => Math.min(files.length - 1, current + 1)); return }
        if (event.key === 'ArrowUp') { event.preventDefault(); setIndex((current) => Math.max(0, current - 1)); return }
        if (event.key === 'Enter') {
          event.preventDefault()
          if (files[index]) onPick(files[index])
        }
      }

      return h('div', { className: 'dsh-ce-quick', role: 'dialog', 'aria-label': t('quick.title') },
        h('input', {
          ref: inputRef,
          className: 'dsh-ce-quick-input',
          value: query,
          spellCheck: false,
          placeholder: t('quick.placeholder'),
          onChange: (event) => setQuery(event.target.value),
          onKeyDown,
        }),
        files.length === 0
          ? h('div', { className: 'dsh-ce-quick-hint' }, loading ? t('panel.loading') : t('quick.empty'))
          : h('ul', { className: 'dsh-ce-quick-list' },
            ...files.map((path, at) => h('li', {
              key: path,
              className: 'dsh-ce-quick-row',
              'data-active': at === index ? 'true' : undefined,
              onMouseEnter: () => setIndex(at),
              onClick: () => onPick(path),
            },
              h('span', null, fileName(path)),
              h('span', { className: 'dsh-ce-quick-dir' }, dirName(path)),
            )),
          ),
        h('div', { className: 'dsh-ce-quick-hint' }, t('quick.hint')),
      )
    }

    /* ------------------------------------------------------------------ */
    /* In-file find bar                                                    */
    /* ------------------------------------------------------------------ */

    function FindBar({ inputRef, replaceRef, query, replacement, caseSensitive, wholeWord, regex, overflow, invalid, focusTarget, matchCount, matchIndex, onQuery, onReplacement, onToggleCase, onToggleWord, onToggleRegex, onNext, onPrev, onReplace, onReplaceAll, onClose }) {
      const empty = matchCount === 0
      const onKeyDown = (event) => {
        if (event.key === 'Escape') {
          event.preventDefault()
          onClose()
          return
        }
        if (event.key === 'Enter') {
          event.preventDefault()
          if (event.shiftKey) onPrev()
          else onNext()
        }
      }
      const count = empty ? '0/0' : `${matchIndex + 1}/${overflow ? `${FIND_MATCH_LIMIT}+` : matchCount}`
      const literalTitle = t('find.literalReplace')
      return h('div', {
        className: 'dsh-ce-find',
        role: 'search',
        'aria-label': t('find.placeholder'),
        'data-focus-target': focusTarget,
      },
        h('input', {
          ref: inputRef,
          className: 'dsh-ce-find-input dsh-ce-find-query',
          value: query,
          spellCheck: false,
          placeholder: t('find.placeholder'),
          'aria-label': t('find.placeholder'),
          onChange: (event) => onQuery(event.target.value),
          onKeyDown,
        }),
        h('span', { className: 'dsh-ce-find-count', 'aria-live': 'polite' }, count),
        h('button', { type: 'button', className: 'dsh-ce-btn dsh-ce-find-prev', title: t('find.prev'), 'aria-label': t('find.prev'), disabled: empty, onClick: onPrev }, '↑'),
        h('button', { type: 'button', className: 'dsh-ce-btn dsh-ce-find-next', title: t('find.next'), 'aria-label': t('find.next'), disabled: empty, onClick: onNext }, '↓'),
        h('button', {
          type: 'button',
          className: 'dsh-ce-btn dsh-ce-find-case',
          title: t('find.case'),
          'aria-label': t('find.case'),
          'aria-pressed': caseSensitive,
          'data-active': caseSensitive ? 'true' : undefined,
          onClick: onToggleCase,
        }, 'Aa'),
        h('button', {
          type: 'button',
          className: 'dsh-ce-btn dsh-ce-find-word',
          title: t('find.wholeWord'),
          'aria-label': t('find.wholeWord'),
          'aria-pressed': wholeWord,
          'data-active': wholeWord ? 'true' : undefined,
          onClick: onToggleWord,
        }, 'W'),
        h('button', {
          type: 'button',
          className: 'dsh-ce-btn dsh-ce-find-regex',
          title: t('find.regex'),
          'aria-label': t('find.regex'),
          'aria-pressed': regex,
          'data-active': regex ? 'true' : undefined,
          onClick: onToggleRegex,
        }, '.*'),
        h('input', {
          ref: replaceRef,
          className: 'dsh-ce-find-input dsh-ce-find-replace',
          value: replacement,
          spellCheck: false,
          title: literalTitle,
          placeholder: t('find.replacePlaceholder'),
          'aria-label': t('find.replacePlaceholder'),
          onChange: (event) => onReplacement(event.target.value),
          onKeyDown,
        }),
        h('button', { type: 'button', className: 'dsh-ce-btn dsh-ce-find-replace-one', title: literalTitle, disabled: empty, onClick: onReplace }, t('find.replace')),
        h('button', { type: 'button', className: 'dsh-ce-btn dsh-ce-find-replace-all', title: literalTitle, disabled: empty, onClick: onReplaceAll }, t('find.replaceAll')),
        h('button', { type: 'button', className: 'dsh-ce-btn dsh-ce-find-close', title: t('find.close'), 'aria-label': t('find.close'), onClick: onClose }, ceIcon('x', 12)),
        overflow ? h('span', { className: 'dsh-ce-find-hint' }, t('find.tooMany', { count: FIND_MATCH_LIMIT })) : null,
        invalid ? h('span', { className: 'dsh-ce-find-hint dsh-ce-find-bad' }, t('find.invalidRegex')) : null,
      )
    }

    /* ------------------------------------------------------------------ */
    /* Workspace search                                                    */
    /* ------------------------------------------------------------------ */

    const SEARCH_FILE_ROWS = 50

    function WorkspaceSearch({ root, onOpenResult, onOpenFile, onClose }) {
      const [query, setQuery] = useState('')
      const [caseSensitive, setCaseSensitive] = useState(false)
      const [wholeWord, setWholeWord] = useState(false)
      const [respectGitignore, setRespectGitignore] = useState(() => {
        try {
          return window.localStorage?.getItem('dsh-code-editor:grep-gitignore') !== '0'
        } catch {
          return true
        }
      })
      const [state, setState] = useState({
        loading: false,
        resultsQuery: '',
        results: [],
        files: [],
        contentTruncated: false,
        filesTruncated: false,
        scanned: 0,
        contentError: null,
        filesError: null,
        error: null,
      })
      const inputRef = useRef(null)
      const busyRef = useRef(false)

      useEffect(() => {
        try {
          window.localStorage?.setItem?.('dsh-code-editor:grep-gitignore', respectGitignore ? '1' : '0')
        } catch {
          /* storage can be unavailable */
        }
      }, [respectGitignore])

      useEffect(() => {
        const timer = window.setTimeout(() => {
          const input = inputRef.current
          if (input && typeof input.focus === 'function') input.focus()
        }, 0)
        return () => window.clearTimeout(timer)
      }, [])

      const needle = query.trim()
      useEffect(() => {
        if (needle === '') {
          setState({
            loading: false,
            resultsQuery: '',
            results: [],
            files: [],
            contentTruncated: false,
            filesTruncated: false,
            scanned: 0,
            contentError: null,
            filesError: null,
            error: null,
          })
          return undefined
        }
        let alive = true
        setState((current) => ({ ...current, loading: true, error: null, contentError: null, filesError: null }))
        const timer = window.setTimeout(async () => {
          // Content and file-name searches run in parallel and fail independently: one
          // broken source must not hide the other's results.
          const [contentOutcome, filesOutcome] = await Promise.allSettled([
            callApi('grep', {
              method: 'POST',
              body: { root, q: needle, caseSensitive: caseSensitive === true, wholeWord: wholeWord === true, respectGitignore: respectGitignore !== false },
            }),
            callApi('search', { params: { root, q: needle } }),
          ])
          if (!alive) return

          let results = []
          let contentTruncated = false
          let scanned = 0
          let contentError = null
          if (contentOutcome.status === 'fulfilled') {
            const payload = contentOutcome.value
            results = Array.isArray(payload?.results) ? payload.results : []
            contentTruncated = payload?.truncated === true
            scanned = Number(payload?.scanned) || 0
            if (typeof payload?.error === 'string' && payload.error !== '') contentError = errorText(payload.error, payload.message)
          } else {
            contentError = errorText(contentOutcome.reason?.code, contentOutcome.reason?.message)
          }

          let files = []
          let filesTruncated = false
          let filesError = null
          if (filesOutcome.status === 'fulfilled') {
            const payload = filesOutcome.value
            files = Array.isArray(payload?.files) ? payload.files.filter((path) => typeof path === 'string' && path !== '') : []
            filesTruncated = payload?.truncated === true
            if (typeof payload?.error === 'string' && payload.error !== '') filesError = errorText(payload.error, payload.message)
          } else {
            filesError = errorText(filesOutcome.reason?.code, filesOutcome.reason?.message)
          }

          setState({
            loading: false,
            resultsQuery: needle,
            results,
            files,
            contentTruncated,
            filesTruncated,
            scanned,
            contentError,
            filesError,
            error: contentError !== null && filesError !== null ? contentError : null,
          })
        }, 300)
        return () => {
          alive = false
          window.clearTimeout(timer)
        }
      }, [root, needle, caseSensitive, wholeWord, respectGitignore])

      const groups = useMemo(() => {
        const map = new Map()
        for (const result of state.results) {
          const path = typeof result?.path === 'string' ? result.path : ''
          if (!map.has(path)) map.set(path, [])
          map.get(path).push(result)
        }
        return [...map.entries()].map(([path, rows]) => ({ path, rows }))
      }, [state.results])

      const total = state.results.length
      const visibleFiles = state.files.slice(0, SEARCH_FILE_ROWS)
      const hiddenFiles = state.files.length - visibleFiles.length
      const hasResults = state.files.length > 0 || total > 0
      // Results from a previous query keep their state until the new request finishes;
      // they must never be actionable (Enter/click) while `busy` is true.
      const busy = state.loading === true || state.resultsQuery !== needle
      // Click handlers can outlive the render that created them (e.g. a row removed by a
      // newer query); the ref keeps the guard current without stale closures.
      busyRef.current = busy
      const warnings = []
      if (state.error === null) {
        if (state.contentError !== null) warnings.push(t('search.contentError', { message: state.contentError }))
        if (state.filesError !== null) warnings.push(t('search.fileError', { message: state.filesError }))
      }
      let body
      if (needle === '') body = h('div', { className: 'dsh-ce-search-hint' }, t('search.empty'))
      else if (state.error !== null) body = h('div', { className: 'dsh-ce-search-bad', role: 'status' }, state.error)
      else if (busy) body = h('div', { className: 'dsh-ce-search-hint' }, t('search.searching'))
      else if (!hasResults) body = h('div', { className: 'dsh-ce-search-hint' }, t('search.noResults'))
      else {
        body = h('div', { className: 'dsh-ce-search-body', role: 'list' },
          state.files.length === 0
            ? null
            : h('div', { key: 'name-group', className: 'dsh-ce-search-group' },
              h('div', { className: 'dsh-ce-search-files-head' }, t('search.files', { count: state.files.length })),
              ...visibleFiles.map((filePath) => h('button', {
                key: `name:${filePath}`,
                type: 'button',
                className: 'dsh-ce-search-row dsh-ce-search-file-row',
                role: 'listitem',
                title: filePath,
                onClick: () => { if (!busyRef.current) onOpenFile(filePath) },
              },
                h('span', { className: 'dsh-ce-search-line' }, '—'),
                h('span', { className: 'dsh-ce-search-text' }, filePath),
              )),
              hiddenFiles > 0
                ? h('div', { className: 'dsh-ce-search-more' }, t('search.filesMore', { count: hiddenFiles }))
                : null,
              state.filesTruncated
                ? h('div', { className: 'dsh-ce-search-more dsh-ce-search-truncated' }, t('search.filesTruncated'))
                : null,
            ),
          ...groups.flatMap((group) => [
            h('div', { key: `file:${group.path}`, className: 'dsh-ce-search-file' }, `${group.path} (${group.rows.length})`),
            ...group.rows.map((row, index) => h('button', {
              key: `hit:${group.path}:${row.line}:${row.column}:${index}`,
              type: 'button',
              className: 'dsh-ce-search-row',
              role: 'listitem',
              title: `${row.path}:${row.line}:${row.column}`,
              onClick: () => { if (!busyRef.current) onOpenResult(row) },
            },
              h('span', { className: 'dsh-ce-search-line' }, row.line),
              h('span', { className: 'dsh-ce-search-text' }, row.text),
            )),
          ]),
        )
      }
      const onKeyDown = (event) => {
        if (event.key === 'Escape') {
          event.preventDefault()
          onClose()
          return
        }
        if (event.key === 'Enter') {
          if (busyRef.current) {
            event.preventDefault()
            return
          }
          if (state.files.length > 0) {
            event.preventDefault()
            onOpenFile(state.files[0])
            return
          }
          if (state.results.length > 0) {
            event.preventDefault()
            onOpenResult(state.results[0])
          }
        }
      }
      return h('div', { className: 'dsh-ce-search', role: 'dialog', 'aria-label': t('search.title') },
        h('div', { className: 'dsh-ce-search-head' },
          h('span', { className: 'dsh-ce-search-title' }, t('search.title')),
          h('span', { className: 'dsh-ce-search-count dsh-ce-search-count-files' }, needle === '' || busy ? '' : t('search.filesCount', { count: state.files.length })),
          h('span', { className: 'dsh-ce-search-count dsh-ce-search-count-hits' }, needle === '' ? '' : busy ? t('search.searching') : t('search.count', { count: total })),
          h('span', { className: 'dsh-ce-output-spacer' }),
          h('button', {
            type: 'button',
            className: 'dsh-ce-btn dsh-ce-search-case',
            title: t('find.case'),
            'aria-label': t('find.case'),
            'aria-pressed': caseSensitive,
            'data-active': caseSensitive ? 'true' : undefined,
            onClick: () => setCaseSensitive((current) => !current),
          }, 'Aa'),
          h('button', {
            type: 'button',
            className: 'dsh-ce-btn dsh-ce-search-word',
            title: t('find.wholeWord'),
            'aria-label': t('find.wholeWord'),
            'aria-pressed': wholeWord,
            'data-active': wholeWord ? 'true' : undefined,
            onClick: () => setWholeWord((current) => !current),
          }, 'W'),
          h('label', { className: 'dsh-ce-search-gitignore-label', title: t('search.respectGitignoreHint') },
            h('input', {
              type: 'checkbox',
              className: 'dsh-ce-search-gitignore',
              checked: respectGitignore,
              'aria-label': t('search.respectGitignore'),
              onChange: (event) => setRespectGitignore(event.target.checked === true),
            }),
            t('search.respectGitignore'),
          ),
          h('button', { type: 'button', className: 'dsh-ce-btn dsh-ce-search-close', title: t('panel.close'), onClick: onClose }, ceIcon('x', 12)),
        ),
        h('input', {
          ref: inputRef,
          className: 'dsh-ce-search-input',
          value: query,
          spellCheck: false,
          placeholder: t('search.placeholder'),
          'aria-label': t('search.placeholder'),
          onChange: (event) => setQuery(event.target.value),
          onKeyDown,
        }),
        h('div', { className: 'dsh-ce-search-scope' }, t('search.scopeHint')),
        ...warnings.map((text, index) => h('div', { key: `warn:${index}`, className: 'dsh-ce-search-warn', role: 'status' }, text)),
        state.contentTruncated ? h('div', { className: 'dsh-ce-search-hint' }, t('search.truncated', { count: total })) : null,
        body,
        h('div', { className: 'dsh-ce-search-foot' }, t('search.hint')),
      )
    }

    /* ------------------------------------------------------------------ */
    /* In-panel dialog                                                     */
    /* ------------------------------------------------------------------ */
    //
    // Electron renderers do not implement the prompt() API; it returns null and logs
    // "not supported". The blocking confirm() API is likewise avoided. Every tree/header
    // create, rename, delete confirmation, interpreter path and run-parameter
    // prompt goes through this component instead.

    function DialogHost({ dialog, inputRef, onChange, onConfirm, onCancel }) {
      if (dialog === null || dialog === undefined) return null
      const isInput = dialog.kind === 'input'
      const value = typeof dialog.value === 'string' ? dialog.value : ''
      const submit = () => onConfirm(isInput ? value : true)
      const onKeyDown = (event) => {
        if (event.key === 'Escape') {
          event.preventDefault()
          onCancel()
          return
        }
        if (event.key === 'Enter') {
          event.preventDefault()
          submit()
        }
      }
      return h('div', {
        className: 'dsh-ce-dialog-mask',
        role: 'presentation',
        onMouseDown: (event) => {
          if (event.target === event.currentTarget) onCancel()
        },
      },
        h('div', {
          className: 'dsh-ce-dialog',
          role: 'dialog',
          'aria-modal': true,
          'aria-label': dialog.title,
          'data-kind': dialog.kind,
          onKeyDown,
        },
          h('div', { className: 'dsh-ce-dialog-title', title: dialog.title }, dialog.title),
          dialog.message !== undefined && dialog.message !== '' ? h('div', { className: 'dsh-ce-dialog-message' }, dialog.message) : null,
          isInput
            ? h('input', {
              ref: inputRef,
              className: 'dsh-ce-dialog-input',
              'data-autofocus': 'true',
              value,
              spellCheck: false,
              placeholder: dialog.placeholder ?? '',
              'aria-label': dialog.title,
              onChange: (event) => onChange(event.target.value),
              onKeyDown,
            })
            : null,
          h('div', { className: 'dsh-ce-dialog-actions' },
            h('button', { type: 'button', className: 'dsh-ce-btn dsh-ce-dialog-cancel', onClick: onCancel }, t('dialog.cancel')),
            h('button', { type: 'button', className: 'dsh-ce-btn dsh-ce-btn-primary dsh-ce-dialog-confirm', onClick: submit }, dialog.confirmLabel ?? t('dialog.ok')),
          ),
        ),
      )
    }

    /* ------------------------------------------------------------------ */
    /* Guard                                                               */
    /* ------------------------------------------------------------------ */

    class Guard extends React.Component {
      constructor(props) {
        super(props)
        this.state = { failed: false }
      }

      static getDerivedStateFromError() {
        return { failed: true }
      }

      componentDidCatch() {
        /* the entry renders nothing instead of breaking the slot */
      }

      render() {
        if (this.state.failed) return null
        return this.props.children
      }
    }

    function EditorTitle() {
      return h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: 6 } },
        h(EditorGlyph, { size: 14 }),
        h('span', null, t('type.label')),
      )
    }

    /* ------------------------------------------------------------------ */
    /* Registration                                                        */
    /* ------------------------------------------------------------------ */

    function apply(ctx) {
      ctx.effect(() => ctx.locale.register(NS, 'zh', ZH), 'dsh-code-editor: zh dictionary')
      ctx.effect(() => ctx.locale.register(NS, 'en', EN), 'dsh-code-editor: en dictionary')
      ctx.effect(() => {
        boundTranslate = ctx.locale.bind(NS)
        return () => { boundTranslate = null }
      }, 'dsh-code-editor: translator')

      ctx.effect(() => ctx.sidebarRightTabs.register({
        id: TYPE_ID,
        kind: KIND,
        priority: 'extension',
        keepMounted: true,
        title: () => t('type.label'),
        guide: [{
          id: 'editor',
          order: 30,
          title: () => t('guide.title'),
          description: () => t('guide.description'),
          icon: EditorGlyph,
        }],
      }), 'dsh-code-editor: tab type')

      ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
        name: 'sidebar.right.pane.tab',
        key: TYPE_ID,
        locale: NS,
      }, Panel)), 'dsh-code-editor: tab body')

      ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab.title', () => ctx.slots.register({
        name: 'sidebar.right.pane.tab.title',
        key: TYPE_ID,
        locale: NS,
      }, EditorTitle)), 'dsh-code-editor: tab title')
    }

    // `__test` exposes the alignment- and terminal-critical internals to the headless
    // harness; the loader ignores unknown fields.
    return {
      inject: ['slots', 'locale', 'sidebarRightTabs'],
      apply,
      __test: {
        CodeEditor,
        PDF_ZOOM_MAX,
        PDF_ZOOM_MIN,
        PdfPage,
        PdfViewer,
        MODE_PDF,
        MODE_VIEW,
        ExcelView,
        HtmlView,
        ImageView,
        MediaView,
        TableGrid,
        TableView,
        ViewerPane,
        ViewerToolbar,
        VIEWER_RULES,
        clampTable,
        guessDelimiter,
        isPdfPath,
        loadPdfJs,
        loadSheetJs,
        modesFor,
        modeKey,
        needsRawBytes,
        parseDelimited,
        pdfRawUrl,
        viewerKindOf,
        VIEWER_MODE_KEYS,
        CSS,
        OutputPanel,
        TerminalView,
        clampOutputHeight,
        resolveTerminalDirectory,
        stripAnsi,
        stripMatchingQuotes,
        terminalAbsolutePath,
        terminalPrompt,
        createAnsiStripper,
        selectionLineRange,
        quoteFenceLength,
        buildSelectionQuote,
        formatFileMention,
        OUTPUT_HEIGHT_KEY,
        OUTPUT_HEIGHT_MIN,
        OUTPUT_HEIGHT_DEFAULT,
        OUTPUT_HEIGHT_STEP,
      },
    }
  },
})

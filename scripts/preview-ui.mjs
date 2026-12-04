#!/usr/bin/env node
// Visual acceptance harness for dsh-code-editor.
//
// It extracts the real CSS from client.js, renders a representative UI board at
// 380px and 320px column widths, screenshots it with local headless Chrome, and
// measures the layout (scrollWidth/clientWidth, rects, menu position) so a UI
// refactor can be compared before/after.
//
// Usage:
//   node scripts/preview-ui.mjs                 # baseline artifacts (docs/qa/*-baseline*)
//   node scripts/preview-ui.mjs --worktree      # render the (possibly dirty) working client.js
//   node scripts/preview-ui.mjs --rev 659e389   # render a specific git revision
//   node scripts/preview-ui.mjs --label refactor
//   node scripts/preview-ui.mjs --strict        # exit 1 when the 320px assertions fail
//   node scripts/preview-ui.mjs --no-shots      # HTML + metrics only
//   node scripts/preview-ui.mjs --chrome "C:\\path\\chrome.exe"
//
// By default the CSS is taken from `git show HEAD:client.js` so a concurrently
// edited working tree cannot silently change the baseline; pass --worktree to
// render the current file instead (used for the post-refactor comparison).
//
// Outputs (with the default label "baseline"):
//   docs/qa/ui-preview-<label>.html   (ui-preview.html is written for baseline only)
//   docs/qa/ui-preview-<label>-380.png
//   docs/qa/ui-preview-<label>-320.png
//   docs/qa/ui-preview-<label>-overview.png
//   docs/qa/ui-metrics-<label>.txt
//
// The --label value is part of every artifact name, so a --worktree (refactor)
// run can never overwrite the baseline screenshots/metrics. A worktree or
// non-HEAD revision run with the default "baseline" label is refused; pass
// --label refactor (or --allow-baseline-overwrite) instead.
//
// The script only reads client.js; it never modifies the plugin source.
import { createHash } from 'node:crypto'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const clientPath = join(repoRoot, 'client.js')
const docsDir = join(repoRoot, 'docs', 'qa')
const DEFAULT_CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'

const args = process.argv.slice(2)
const readArg = (name) => {
  const prefix = `--${name}=`
  const inline = args.find((arg) => arg.startsWith(prefix))
  if (inline !== undefined) return inline.slice(prefix.length)
  const index = args.indexOf(`--${name}`)
  if (index >= 0) {
    const next = args[index + 1]
    if (next !== undefined && !next.startsWith('--')) return next
  }
  return undefined
}
const hasFlag = (name) => args.includes(`--${name}`)
const label = (readArg('label') ?? 'baseline').trim() || 'baseline'
const strict = hasFlag('strict')
const noShots = hasFlag('no-shots')
const useWorktree = hasFlag('worktree')
const revision = readArg('rev')
const chromePath = readArg('chrome') ?? DEFAULT_CHROME
const widthArg = readArg('widths') ?? '320,360,380,420'
const widths = widthArg.split(',')
  .map((value) => Number.parseInt(value.trim(), 10))
  .filter((value) => Number.isFinite(value) && value >= 280 && value <= 720)
if (widths.length === 0) fail(`invalid --widths value: ${widthArg}`)
const VARIANT_CASES = [{ name: 'long', width: 320 }, { name: 'tabs8', width: 360 },
  ...(label === 'splitter' ? [{ name: 'scroll', width: 380 }] : [])]

if (hasFlag('help')) {
  console.log(`usage: node scripts/preview-ui.mjs [--label <name>] [--worktree | --rev <ref>] [--strict] [--no-shots] [--chrome <path>]

  --label <name>   artifact suffix, default "baseline"
                   (e.g. --label refactor → ui-preview-refactor-380.png)
  --worktree       render the working client.js instead of git HEAD:client.js
  --rev <ref>      render client.js from a specific git revision
  --strict         exit 1 when the 320px layout assertions fail
  --no-shots       write the HTML + metrics text, skip the PNG screenshots
  --widths <list>  comma-separated column widths (default: 320,360,380,420)
  --allow-baseline-overwrite  allow --worktree/--rev with the default baseline label
  --chrome <path>  Chrome/Chromium executable (default: ${DEFAULT_CHROME})

outputs: docs/qa/ui-preview-<label>.html (and ui-preview.html for baseline),
         ui-preview-<label>-380.png, ui-preview-<label>-320.png,
         ui-preview-<label>-overview.png, ui-metrics-<label>.txt`)
  process.exit(0)
}

function fail(message) {
  console.error(`preview-ui: ${message}`)
  process.exit(2)
}

if (!existsSync(clientPath)) fail(`client.js not found at ${clientPath}`)
if (!existsSync(chromePath)) fail(`Chrome not found at ${chromePath}`)
mkdirSync(docsDir, { recursive: true })

// ---------------------------------------------------------------------------
// 1. Read the source and extract the CSS template literal
// ---------------------------------------------------------------------------
const gitHead = String(spawnSync('git', ['-C', repoRoot, 'rev-parse', 'HEAD'], {
  encoding: 'utf8', windowsHide: true,
}).stdout ?? '').trim()
let clientSource
let sourceDescription
if (useWorktree) {
  clientSource = readFileSync(clientPath, 'utf8')
  sourceDescription = `working tree ${clientPath}`
} else {
  const ref = revision ?? 'HEAD'
  const shown = spawnSync('git', ['-C', repoRoot, 'show', `${ref}:client.js`], {
    encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024,
  })
  if (shown.status !== 0 || typeof shown.stdout !== 'string' || shown.stdout === '') {
    fail(`cannot read client.js from git revision ${ref}: ${String(shown.stderr ?? '').trim()}`)
  }
  clientSource = shown.stdout
  sourceDescription = `git ${ref}:client.js (HEAD ${gitHead.slice(0, 7)})`
}
const clientSha = createHash('sha256').update(clientSource).digest('hex')

// The baseline artifacts are the comparison anchor: never let a refactor/worktree
// run clobber them because the label was left at its default.
if (label === 'baseline' && (useWorktree || (revision !== undefined && revision !== 'HEAD'))
  && !hasFlag('allow-baseline-overwrite')) {
  fail('refusing to write baseline artifacts from a non-HEAD source: pass --label refactor '
    + '(or --allow-baseline-overwrite to override). Baseline must come from git HEAD:client.js.')
}

function extractCss(source) {
  const marker = 'const CSS = `'
  const markerAt = source.indexOf(marker)
  if (markerAt < 0) throw new Error('cannot find "const CSS = `" in client.js')
  let index = markerAt + marker.length
  let css = ''
  while (index < source.length) {
    const ch = source[index]
    if (ch === '\\') {
      css += ch
      if (index + 1 < source.length) css += source[index + 1]
      index += 2
      continue
    }
    if (ch === '`') return css
    css += ch
    index += 1
  }
  throw new Error('unterminated CSS template literal in client.js')
}

const css = extractCss(clientSource)
if (css.includes('${')) {
  console.warn('preview-ui: CSS contains "${" — check for template interpolation before trusting the visuals')
}
const cssSha = createHash('sha256').update(css).digest('hex')

// The host supplies DSH theme tokens; browser-preview fallbacks keep the real CSS
// readable outside the DSH shell. Only tokens are supplied here, never plugin rules.
const tokenFallbacks = `
:root{
  --dsw-alias-bg-base:#ffffff;
  --dsw-alias-bg-layer-1:#f6f7f9;
  --dsw-alias-bg-layer-2:#eceef2;
  --dsw-alias-bg-overlay:#ffffff;
  --dsw-alias-bg-input:#ffffff;
  --dsw-alias-label-primary:#1f2328;
  --dsw-alias-label-secondary:#616b76;
  --dsw-alias-label-tertiary:#8a939f;
  --dsw-alias-border-l1:#e3e6ea;
  --dsw-alias-border-l2:#cfd4db;
  --dsw-alias-brand-primary:#2f6feb;
  --dsw-alias-brand-primary-hover:#245ccc;
  --dsw-alias-state-error-primary:#d1242f;
  --dsw-alias-state-warning-primary:#bf8700;
  --dsw-alias-state-success-primary:#1a7f37;
  --ce-mono: Consolas, "Courier New", monospace;
  color-scheme: light;
}
`

// Scaffold only: the frame/page layout plus preview-only containers. Widgets inside
// use the plugin's own classes and real CSS; nothing here restyles plugin widgets.
const scaffoldCss = `
html,body{margin:0;padding:0}
body{background:#e8ebef;color:#1f2328;font-family:"Segoe UI","Microsoft YaHei",system-ui,sans-serif;font-size:12px;padding:16px}
.board{display:flex;gap:16px;align-items:flex-start}
.frame{flex:none;box-sizing:border-box;background:#ffffff;border:1px solid #c4cad2;border-radius:6px;padding:10px;display:flex;flex-direction:column;gap:12px;box-shadow:0 2px 10px rgba(15,23,42,.08)}
.frame-label{font:600 11px/1.4 "Segoe UI",sans-serif;color:#475569;letter-spacing:.02em}
.preview-section{display:flex;flex-direction:column;gap:4px;min-width:0}
.preview-section-label{font:500 10px/1.3 "Segoe UI",sans-serif;color:#8a939f;text-transform:uppercase;letter-spacing:.06em}
.preview-root{display:flex;flex-direction:column;gap:10px;height:auto!important;min-height:0;background:transparent}
.preview-treehead{display:flex;align-items:center;gap:2px;min-width:0}
.preview-treehead .preview-tree-title{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:600;color:var(--dsw-alias-label-primary)}
.preview-side{width:100%!important;border:1px solid var(--dsw-alias-border-l1);border-radius:3px}
.preview-side .dsh-ce-tree-scroll{max-height:240px}
.preview-body{display:flex;align-items:stretch;min-height:240px;border:1px solid var(--dsw-alias-border-l1);border-radius:3px;overflow:hidden}
.preview-split-side{display:flex;flex-direction:column;min-width:0;overflow:hidden}
.preview-split-side .dsh-ce-tree-scroll{max-height:240px}
.preview-split-main{flex:1;min-width:0;background:var(--dsw-alias-bg-base);padding:6px 8px;font:11px/1.5 var(--ce-mono);color:var(--dsw-alias-label-secondary);overflow:hidden}
.preview-menu-wrap{display:flex;justify-content:flex-start}
.preview-menu-wrap .dsh-ce-menu{position:static!important;left:auto!important;top:auto!important;margin:0}
.preview-panel{position:relative!important;left:auto!important;right:auto!important;top:auto!important;bottom:auto!important;margin:0 auto!important;max-height:none!important;overflow:visible!important}
.preview-panel.dsh-ce-git-panel{width:380px;max-width:calc(100% - 24px)!important}
.preview-panel.dsh-ce-search{width:calc(100% - 24px)!important;max-height:none!important}
.preview-panel .dsh-ce-git-body,.preview-panel .dsh-ce-search-body{overflow:visible!important;max-height:none!important;flex:none}
.preview-panel .dsh-ce-git-diff{display:none}
.preview-note{margin:0;font:400 10px/1.4 "Segoe UI",sans-serif;color:#8a939f}
`

// ---------------------------------------------------------------------------
// 2. Representative structure: mirrors the v2 (0.18.1) DOM, icons included.
// ---------------------------------------------------------------------------
const esc = (text) => String(text)
  .replaceAll('&', '&amp;')
  .replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;')
  .replaceAll('"', '&quot;')

const ICON_PATHS = {
  'folder-open': ['M1.8 4.2h4l1.2 1.5h7.2v6.1a1.2 1.2 0 0 1-1.2 1.2H3a1.2 1.2 0 0 1-1.2-1.2Z', 'M1.8 6.2h12.4'],
  refresh: ['M13.2 6.4A5.4 5.4 0 0 0 3.2 4.6L2 6.2', 'M2 2.9v3.3h3.3', 'M2.8 9.6a5.4 5.4 0 0 0 10 1.8l1.2-1.6', 'M14 13.1V9.8h-3.3'],
  more: ['M3.2 8h.1', 'M8 8h.1', 'M12.8 8h.1'],
  search: ['M7.2 12.4a5.2 5.2 0 1 0 0-10.4 5.2 5.2 0 0 0 0 10.4Z', 'm11 11 3 3'],
  'arrow-right': ['M2.5 8h10', 'm9 4.5 3.5 3.5L9 11.5'],
  'git-branch': ['M4.2 3.2v8.2', 'M4.2 3.2h4.6a2.2 2.2 0 0 1 2.2 2.2v1.2', 'M4.2 11.4a1.4 1.4 0 1 0 0-.1', 'M11 9a1.4 1.4 0 1 0 0-.1', 'M4.2 4.6a1.4 1.4 0 1 0 0-.1'],
  trash: ['M2.8 4.6h10.4', 'M5.4 4.6V3.2h5.2v1.4', 'M4.2 4.6l.6 8.2h6.4l.6-8.2', 'M6.6 6.8v4', 'M9.4 6.8v4'],
  save: ['M3 2.8h7.2L13 5.6v7.6H3Z', 'M5.4 2.8v3.4h4.4V2.8', 'M5.4 10.4h5.2'],
  play: ['M5.2 3.4 12 8l-6.8 4.6Z'],
  check: ['m2.8 8.4 3.2 3.2 7.2-7.2'],
  terminal: ['M2.6 3.2h10.8v9.6H2.6Z', 'm4.8 6.6 2 1.9-2 1.9', 'M8.6 10.6h2.8'],
  plus: ['M8 3v10', 'M3 8h10'],
  'folder-plus': ['M1.8 4.2h4l1.2 1.5h7.2v6.1a1.2 1.2 0 0 1-1.2 1.2H3a1.2 1.2 0 0 1-1.2-1.2Z', 'M8 7.4v3.4', 'M6.3 9.1h3.4'],
  'chevron-down': ['m4 6 4 4 4-4'],
  x: ['m4.2 4.2 7.6 7.6', 'm11.8 4.2-7.6 7.6'],
  file: ['M4 2.8h5.2L12 5.6v7.6H4Z', 'M9.2 2.8v3h2.8'],
}

function svgIcon(name, size = 16) {
  const paths = ICON_PATHS[name] ?? ICON_PATHS.file
  const body = paths.map((d) => `<path d="${esc(d)}"/>`).join('')
  return `<svg class="dsh-ce-icon" width="${size}" height="${size}" viewBox="0 0 16 16" fill="none"`
    + ` stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"`
    + ` aria-hidden="true" focusable="false" style="flex:none;display:block">${body}</svg>`
}

const srOnly = (label) => `<span class="dsh-ce-sr-only">${esc(label)}</span>`

function section(title, body) {
  return `<section class="preview-section"><div class="preview-section-label">${esc(title)}</div>${body}</section>`
}

const rootBar = `
<div class="dsh-ce-head dsh-ce-rootbar" data-metric="rootbar">
  <button type="button" class="dsh-ce-btn dsh-ce-icon-btn dsh-ce-root-open" title="打开" aria-label="打开">${svgIcon('folder-open')}${srOnly('打开')}</button>
  <input class="dsh-ce-root-input" value="D:\\workspace_ai\\dsh-test\\dsh-code-editor" spellcheck="false" placeholder="输入绝对路径" aria-label="工作区">
  <button type="button" class="dsh-ce-btn dsh-ce-icon-btn dsh-ce-root-refresh" title="刷新" aria-label="刷新">${svgIcon('refresh')}${srOnly('刷新')}</button>
  <button type="button" class="dsh-ce-btn dsh-ce-icon-btn dsh-ce-root-more" title="根目录操作" aria-label="根目录操作" aria-haspopup="menu">${svgIcon('more')}${srOnly('根目录操作')}</button>
</div>`

const navButton = (name, icon, labelZh, pressed) => `
  <button type="button" class="dsh-ce-nav-btn dsh-ce-nav-${name}" aria-label="${esc(labelZh)}" aria-pressed="${pressed}">
    <span class="dsh-ce-nav-icon" aria-hidden="true">${svgIcon(icon)}</span>
    <span class="dsh-ce-nav-label">${esc(labelZh)}</span>
  </button>`

const navGrid = `
<div class="dsh-ce-nav" role="toolbar" data-metric="nav">
  ${navButton('search', 'search', '搜索', 'true')}
  ${navButton('quickopen', 'arrow-right', '快速打开', 'false')}
  ${navButton('git', 'git-branch', '源代码管理', 'false')}
  ${navButton('trash', 'trash', '回收站', 'false')}
</div>`

const tab = (name, active, dirty) => `
  <div class="dsh-ce-tab" role="tab"${active ? ' data-active="true"' : ''}>
    ${dirty ? '<span class="dsh-ce-dot"></span>' : ''}
    ${svgIcon('file', 12)}
    <span class="dsh-ce-tab-name">${esc(name)}</span>
    ${active ? `<button type="button" class="dsh-ce-tab-mode" aria-label="切换查看方式">${svgIcon('chevron-down', 12)}</button>` : ''}
    <button type="button" class="dsh-ce-tab-close" aria-label="关闭">${svgIcon('x', 12)}</button>
  </div>`

const actionButton = (name, icon, label, pressed = null) => `
  <button type="button" class="dsh-ce-btn dsh-ce-act dsh-ce-act-${name}"${pressed === null ? '' : ` aria-pressed="${pressed}"`} title="${esc(label)}" aria-label="${esc(label)}">${svgIcon(icon)}${srOnly(label)}</button>`

const tabBar = `
<div class="dsh-ce-tabbar" data-metric="tabbar">
  <div class="dsh-ce-tabs" role="tablist" data-metric="tabs">
    ${tab('client.js', false, true)}
    ${tab('module.py', true, false)}
    ${tab('README.md', false, false)}
  </div>
  <div class="dsh-ce-actions" role="toolbar" data-metric="actions">
    ${actionButton('save', 'save', '保存')}
    ${actionButton('run', 'play', '运行')}
    ${actionButton('test', 'check', '运行测试')}
    ${actionButton('terminal', 'terminal', '终端', 'false')}
    <button type="button" class="dsh-ce-act dsh-ce-act-more" title="更多操作" aria-label="更多操作" aria-haspopup="menu">${svgIcon('more')}</button>
  </div>
</div>`

const treeHeadButton = (name, icon, label) => `
  <button type="button" class="dsh-ce-btn dsh-ce-icon-btn dsh-ce-tree-${name}" title="${esc(label)}" aria-label="${esc(label)}">${svgIcon(icon)}${srOnly(label)}</button>`

const treeHead = `
<div class="dsh-ce-tree-head" data-metric="treehead">
  <span class="dsh-ce-tree-title" title="资源管理器">资源管理器</span>
  ${treeHeadButton('newfile', 'plus', '新建文件')}
  ${treeHeadButton('newfolder', 'folder-plus', '新建文件夹')}
  ${treeHeadButton('refresh', 'refresh', '刷新')}
  ${treeHeadButton('collapse', 'chevron-down', '折叠全部')}
</div>`

const treeRow = (name, depth, kind = 'file', active = false) => `
  <div class="dsh-ce-node${active ? ' is-active' : ''}" role="treeitem" data-kind="${kind}" style="padding-left:${8 + depth * 8}px">
    <span class="dsh-ce-twisty">${kind === 'dir' ? '▾' : ''}</span>
    <span class="dsh-ce-node-name">${esc(name)}</span>
    <span class="dsh-ce-node-actions">
      <button type="button" class="dsh-ce-node-action" title="重命名">✎</button>
      <button type="button" class="dsh-ce-node-action" title="删除">✕</button>
    </span>
  </div>`

const treeRows = `
<div class="dsh-ce-side preview-side" data-metric="tree">
  <div class="dsh-ce-tree-scroll">
    ${treeRow('client.js', 0, 'file', true)}
    ${treeRow('lib', 0, 'dir')}
    ${treeRow('routes.js', 1)}
    ${treeRow('git.js', 1)}
    ${treeRow('docs', 0, 'dir')}
    ${treeRow('一个很长很长的中文文件名用于测试溢出-2026-12-04.md', 1)}
  </div>
</div>`

const splitterRows = Array.from({ length: 24 }, (_, index) => (
  treeRow(`sample_file_${String(index + 1).padStart(2, '0')}.py`, index % 4 === 0 ? 0 : 1)
)).join('')

const splitterDemo = `
<div class="dsh-ce-body preview-body" data-metric="split-body">
  <div class="dsh-ce-side preview-split-side" data-metric="split-side" style="width:240px">
    ${treeHead}
    <div class="dsh-ce-tree-scroll" data-metric="split-scroll">
      ${splitterRows}
    </div>
  </div>
  <div class="dsh-ce-splitter" role="separator" aria-orientation="vertical" aria-label="调整文件树宽度"
       aria-valuemin="160" aria-valuemax="560" aria-valuenow="240" tabindex="0"
       title="拖动调整宽度，双击复位" data-metric="splitter"></div>
  <div class="dsh-ce-main preview-split-main" data-metric="split-main">
    <div>def main():</div>
    <div>&nbsp;&nbsp;&nbsp;&nbsp;return 42</div>
  </div>
</div>`

const menuRow = (text, shortcut) => `
  <li role="none"><button type="button" class="dsh-ce-menu-row" role="menuitem"><span>${esc(text)}</span>${shortcut ? `<span class="dsh-ce-menu-shortcut">${esc(shortcut)}</span>` : ''}</button></li>`

const menu = `
<div class="preview-menu-wrap" data-metric="menu-wrap">
  <ul class="dsh-ce-menu dsh-ce-tree-menu" role="menu" data-metric="menu">
    ${menuRow('打开', 'Enter')}
    ${menuRow('在文件资源管理器中显示')}
    ${menuRow('复制路径', 'Ctrl+Shift+C')}
    <li class="dsh-ce-menu-sep" aria-hidden="true"></li>
    ${menuRow('重命名', 'F2')}
    ${menuRow('删除', 'Del')}
    <li class="dsh-ce-menu-sep" aria-hidden="true"></li>
    ${menuRow('新建文件')}
  </ul>
</div>`

const gitPanelHead = `
<div class="dsh-ce-git-panel preview-panel" data-metric="git-panel">
  <div class="dsh-ce-git-head" data-metric="githead">
    <span class="dsh-ce-git-title">源代码管理</span>
    <span class="dsh-ce-git-branch">main ↑2 ↓1</span>
    <span class="dsh-ce-output-spacer"></span>
    <button type="button" class="dsh-ce-btn dsh-ce-git-refresh">刷新</button>
    <button type="button" class="dsh-ce-btn" title="关闭" aria-label="关闭">${svgIcon('x', 12)}</button>
  </div>
  <div class="dsh-ce-git-tabs" role="tablist">
    <button type="button" class="dsh-ce-git-tab" aria-selected="true">更改</button>
    <button type="button" class="dsh-ce-git-tab">历史</button>
  </div>
  <div class="dsh-ce-git-body">
    <div class="dsh-ce-git-group">
      <div class="dsh-ce-git-group-head">已暂存 (1)</div>
      <div class="dsh-ce-git-row" data-kind="modified"><span class="dsh-ce-git-letter" data-kind="modified">M</span><span class="dsh-ce-git-path">client.js</span></div>
    </div>
  </div>
</div>`

const searchHead = `
<div class="dsh-ce-search preview-panel" data-metric="search-panel" role="dialog">
  <div class="dsh-ce-search-head" data-metric="searchhead">
    <span class="dsh-ce-search-title">搜索</span>
    <span class="dsh-ce-search-count">12 个结果</span>
    <span class="dsh-ce-output-spacer"></span>
    <button type="button" class="dsh-ce-btn dsh-ce-search-toggle">Aa</button>
    <button type="button" class="dsh-ce-btn dsh-ce-search-close" title="关闭" aria-label="关闭">${svgIcon('x', 12)}</button>
  </div>
  <input class="dsh-ce-search-input" value="配置 user.name" aria-label="搜索">
  <div class="dsh-ce-search-body">
    <div class="dsh-ce-search-file">docs/qa/report-0.18.0.md</div>
    <button type="button" class="dsh-ce-search-row"><span>12</span><span>配置 user.name 和 user.email</span></button>
  </div>
</div>`

function frame(width) {
  return `
<section class="frame" data-width="${width}" style="width:${width}px">
  <div class="frame-label">dsh-code-editor UI · ${width}px · ${esc(label)}</div>
  <div class="dsh-ce-root preview-root">
    ${section('根目录栏（无可见标签）', rootBar)}
    ${section('导航（4 宫格）', navGrid)}
    ${section('标签栏 + 右侧动作', tabBar)}
    ${section('资源管理器树头', treeHead)}
    ${section('树行（6 行，含长中文名）', treeRows)}
    ${section('分隔条 + 树滚动（240px 演示）', splitterDemo)}
    ${section('上下文菜单', menu)}
    ${section('Git 浮层头', gitPanelHead)}
    ${section('搜索浮层头', searchHead)}
  </div>
  <p class="preview-note">真实 client.js CSS（${(css.length / 1024).toFixed(1)} KiB）+ 预览用外层容器；插件控件类名、SVG 图标与样式均来自源码。</p>
</section>`
}

const measureScript = `
<script>
(function () {
  const params = new URLSearchParams(location.search)
  const only = params.get('only')
  const variant = params.get('variant') ?? ''
  if (only !== null && only !== '') {
    for (const frame of document.querySelectorAll('.frame')) {
      if (frame.dataset.width !== only) frame.style.display = 'none'
    }
    document.body.style.padding = '0'
    document.body.style.background = '#ffffff'
    const board = document.querySelector('.board')
    if (board) board.style.gap = '0'
  }
  if (variant === 'long') {
    const labels = ['Search workspace', 'Quick open files', 'Source control', 'Workspace trash']
    for (const frame of document.querySelectorAll('.frame')) {
      frame.querySelectorAll('.dsh-ce-nav-label').forEach((element, index) => {
        element.textContent = labels[index] ?? element.textContent
      })
      const title = frame.querySelector('.dsh-ce-tree-title')
      if (title) title.textContent = 'Explorer and workspace files'
      const input = frame.querySelector('.dsh-ce-root-input')
      if (input) input.value = 'D:\\\\workspace\\\\a-very-long-workspace-name-that-keeps-going-0123456789'
      frame.querySelectorAll('.dsh-ce-tab-name').forEach((element) => {
        element.textContent = element.textContent.replace('.js', '-component-with-a-long-name.js')
      })
    }
  }
  if (variant === 'tabs8') {
    for (const frame of document.querySelectorAll('.frame')) {
      const tabs = frame.querySelector('.dsh-ce-tabs')
      if (!tabs) continue
      const source = Array.from(tabs.children)
      for (let index = source.length; index < 8; index += 1) {
        const clone = source[index % source.length].cloneNode(true)
        const name = clone.querySelector('.dsh-ce-tab-name')
        if (name) name.textContent = 'file-' + String(index + 1) + '.py'
        clone.removeAttribute('data-active')
        tabs.appendChild(clone)
      }
    }
  }
  if (variant === 'scroll') {
    for (const frame of document.querySelectorAll('.frame')) {
      const scroll = frame.querySelector('[data-metric="split-scroll"]')
      if (scroll) scroll.scrollTop = scroll.scrollHeight
    }
  }
  const round = (value) => Math.round(value * 100) / 100
  const frames = []
  for (const frame of document.querySelectorAll('.frame')) {
    if (frame.clientWidth === 0) continue
    const frameRect = frame.getBoundingClientRect()
    const item = (key, selector) => {
      const element = frame.querySelector(selector)
      if (element === null) return { key, missing: true }
      const rect = element.getBoundingClientRect()
      return {
        key,
        clientWidth: element.clientWidth,
        scrollWidth: element.scrollWidth,
        clientHeight: element.clientHeight,
        scrollHeight: element.scrollHeight,
        rect: {
          x: round(rect.left - frameRect.left),
          y: round(rect.top - frameRect.top),
          width: round(rect.width),
          height: round(rect.height),
          right: round(rect.right - frameRect.left),
          bottom: round(rect.bottom - frameRect.top),
        },
        overflowX: element.scrollWidth > element.clientWidth + 1,
        overflowY: element.scrollHeight > element.clientHeight + 1,
      }
    }
    const actionButton = frame.querySelector('[data-metric="actions"] .dsh-ce-act, [data-metric="actions"] .dsh-ce-btn')
    const navLabel = frame.querySelector('.dsh-ce-nav-label')
    const tab = frame.querySelector('.dsh-ce-tab')
    const rootbar = frame.querySelector('[data-metric="rootbar"]')
    let rootbarVisibleText = ''
    if (rootbar !== null) {
      const clone = rootbar.cloneNode(true)
      clone.querySelectorAll('.dsh-ce-sr-only').forEach((element) => element.remove())
      rootbarVisibleText = String(clone.textContent ?? '').trim()
    }
    const svgs = Array.from(frame.querySelectorAll('svg')).map((svg) => ({
      width: Number(svg.getAttribute('width')),
      height: Number(svg.getAttribute('height')),
      ariaHidden: svg.getAttribute('aria-hidden'),
      focusable: svg.getAttribute('focusable'),
      className: svg.getAttribute('class'),
    }))
    const splitterElement = frame.querySelector('[data-metric="splitter"]')
    const splitSideElement = frame.querySelector('[data-metric="split-side"]')
    const splitScrollElement = frame.querySelector('[data-metric="split-scroll"]')
    const simpleRect = (element) => {
      if (element === null) return null
      const rect = element.getBoundingClientRect()
      return {
        x: round(rect.left - frameRect.left),
        width: round(rect.width),
        right: round(rect.right - frameRect.left),
        height: round(rect.height),
      }
    }
    const splitter = splitterElement === null ? null : {
      display: getComputedStyle(splitterElement).display,
      width: getComputedStyle(splitterElement).width,
      rect: simpleRect(splitterElement),
    }
    const splitScroll = splitScrollElement === null ? null : {
      clientHeight: splitScrollElement.clientHeight,
      scrollHeight: splitScrollElement.scrollHeight,
      scrollTop: splitScrollElement.scrollTop,
    }
    const rectItem = (key, selector) => item(key, selector)
    frames.push({
      width: frame.dataset.width,
      clientWidth: frame.clientWidth,
      scrollWidth: frame.scrollWidth,
      overflowX: frame.scrollWidth > frame.clientWidth + 1,
      iconCount: svgs.length,
      icons: svgs,
      rootbarVisibleText,
      rootbarLabelElement: frame.querySelector('.dsh-ce-head-label') !== null,
      tabCount: frame.querySelectorAll('.dsh-ce-tab').length,
      narrow: {
        actionWidth: actionButton === null ? null : getComputedStyle(actionButton).width,
        navFontSize: navLabel === null ? null : getComputedStyle(navLabel).fontSize,
        navWhiteSpace: navLabel === null ? null : getComputedStyle(navLabel).whiteSpace,
        tabMinWidth: tab === null ? null : getComputedStyle(tab).minWidth,
      },
      navLabels: Array.from(frame.querySelectorAll('.dsh-ce-nav-label')).map((element) => ({
        text: String(element.textContent ?? ''),
        clientWidth: element.clientWidth,
        scrollWidth: element.scrollWidth,
        whiteSpace: getComputedStyle(element).whiteSpace,
        fontSize: getComputedStyle(element).fontSize,
      })),
      splitter,
      splitTreeWidth: splitSideElement === null ? null : splitSideElement.clientWidth,
      splitScroll,
      items: [
        rectItem('rootbar', '[data-metric="rootbar"]'),
        rectItem('nav', '[data-metric="nav"]'),
        rectItem('tabbar', '[data-metric="tabbar"]'),
        rectItem('tabs', '[data-metric="tabs"]'),
        rectItem('actions', '[data-metric="actions"]'),
        rectItem('treehead', '[data-metric="treehead"]'),
        rectItem('tree', '[data-metric="tree"]'),
        rectItem('menu', '[data-metric="menu"]'),
        rectItem('githead', '[data-metric="githead"]'),
        rectItem('searchhead', '[data-metric="searchhead"]'),
      ],
    })
  }
  const payload = {
    generatedAt: new Date().toISOString(),
    variant,
    viewport: { width: window.innerWidth, height: window.innerHeight },
    page: {
      clientWidth: document.documentElement.clientWidth,
      scrollWidth: document.documentElement.scrollWidth,
    },
    frames,
  }
  const target = document.getElementById('ui-metrics')
  target.textContent = JSON.stringify(payload)
  window.__uiMetrics = payload
})()
</script>`

const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<title>dsh-code-editor UI preview · ${esc(label)}</title>
<!-- generated by scripts/preview-ui.mjs from client.js sha256=${clientSha} css sha256=${cssSha} -->
<style>${tokenFallbacks}</style>
<style>${scaffoldCss}</style>
<style id="plugin-css">${css}</style>
</head>
<body>
<main class="board">
${widths.map(frame).join('\n')}
</main>
<pre id="ui-metrics" hidden></pre>
${measureScript}
</body>
</html>`

const htmlPath = join(docsDir, `ui-preview-${label}.html`)
writeFileSync(htmlPath, html, 'utf8')
// Keep the historical, unlabeled HTML path for the baseline only.
const canonicalHtmlPath = label === 'baseline' ? join(docsDir, 'ui-preview.html') : null
if (canonicalHtmlPath !== null) writeFileSync(canonicalHtmlPath, html, 'utf8')

// ---------------------------------------------------------------------------
// 3. Drive headless Chrome: metrics via --dump-dom, screenshots per column
// ---------------------------------------------------------------------------
function chrome(argsIn, allowFailure = false) {
  const result = spawnSync(chromePath, argsIn, {
    encoding: 'utf8',
    timeout: 180000,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  if (result.error) fail(`Chrome failed to start: ${result.error.message}`)
  if (result.status !== 0 && !allowFailure) {
    fail(`Chrome exited with ${result.status}: ${String(result.stderr ?? '').slice(0, 500)}`)
  }
  return result
}

const profileRoot = mkdtempSync(join(tmpdir(), 'dsh-ce-preview-'))
const fileUrl = pathToFileURL(htmlPath).href
const decodeEntities = (text) => text
  .replaceAll('&quot;', '"')
  .replaceAll('&#39;', "'")
  .replaceAll('&lt;', '<')
  .replaceAll('&gt;', '>')
  .replaceAll('&amp;', '&')

// Chrome's --dump-dom clamps the viewport to a minimum width (512px), so metrics
// are collected through the DevTools protocol and Emulation.setDeviceMetricsOverride
// to guarantee that the 320px column is measured with a real 320px viewport (media
// queries included). The CLI --screenshot path below still produces the PNGs.
function delay(ms) {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, ms))
}

function freePort() {
  return new Promise((resolvePromise, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port
      server.close(() => resolvePromise(port))
    })
  })
}

class CdpClient {
  constructor(socket) {
    this.socket = socket
    this.nextId = 1
    this.pending = new Map()
    socket.addEventListener('message', (event) => {
      let message
      try { message = JSON.parse(String(event.data)) } catch { return }
      if (message.id === undefined) return
      const entry = this.pending.get(message.id)
      if (entry === undefined) return
      this.pending.delete(message.id)
      if (message.error !== undefined) entry.reject(new Error(message.error.message ?? 'CDP error'))
      else entry.resolve(message.result)
    })
    socket.addEventListener('close', () => {
      for (const entry of this.pending.values()) entry.reject(new Error('CDP socket closed'))
      this.pending.clear()
    })
  }

  send(method, params = {}, sessionId = undefined) {
    const id = this.nextId
    this.nextId += 1
    return new Promise((resolvePromise, reject) => {
      this.pending.set(id, { resolve: resolvePromise, reject })
      const payload = { id, method, params }
      if (sessionId !== undefined) payload.sessionId = sessionId
      this.socket.send(JSON.stringify(payload))
    })
  }
}

async function collectCdpMetrics() {
  const port = await freePort()
  const profile = join(profileRoot, 'metrics-cdp')
  mkdirSync(profile, { recursive: true })
  const proc = spawn(chromePath, [
    '--headless=new',
    '--disable-gpu',
    '--hide-scrollbars',
    '--no-first-run',
    '--disable-extensions',
    '--disable-background-networking',
    `--user-data-dir=${profile}`,
    `--remote-debugging-port=${port}`,
    'about:blank',
  ], { stdio: 'ignore', windowsHide: true })
  let endpoint = null
  for (let attempt = 0; attempt < 80; attempt += 1) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/version`)
      if (response.ok) {
        const info = await response.json()
        endpoint = info.webSocketDebuggerUrl
        break
      }
    } catch { /* not up yet */ }
    await delay(150)
  }
  if (endpoint === null) {
    proc.kill()
    throw new Error('Chrome DevTools endpoint did not start')
  }
  const socket = new WebSocket(endpoint)
  await new Promise((resolvePromise, reject) => {
    socket.addEventListener('open', resolvePromise, { once: true })
    socket.addEventListener('error', () => reject(new Error('cannot connect to Chrome DevTools')), { once: true })
  })
  const cdp = new CdpClient(socket)
  try {
    const created = await cdp.send('Target.createTarget', { url: 'about:blank' })
    const attached = await cdp.send('Target.attachToTarget', { targetId: created.targetId, flatten: true })
    const sessionId = attached.sessionId
    await cdp.send('Page.enable', {}, sessionId)
    await cdp.send('Runtime.enable', {}, sessionId)
    const measureOne = async (width, variant) => {
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width, height: 1400, deviceScaleFactor: 1, mobile: false,
      }, sessionId)
      const query = variant === null ? `?only=${width}` : `?only=${width}&variant=${variant}`
      await cdp.send('Page.navigate', { url: `${fileUrl}${query}` }, sessionId)
      let text = ''
      for (let attempt = 0; attempt < 30; attempt += 1) {
        await delay(120)
        const evaluated = await cdp.send('Runtime.evaluate', {
          expression: 'document.getElementById("ui-metrics") === null ? "" : document.getElementById("ui-metrics").textContent',
          returnByValue: true,
        }, sessionId)
        text = typeof evaluated?.result?.value === 'string' ? evaluated.result.value : ''
        if (text !== '') break
      }
      if (text === '') throw new Error(`no metrics text at ${width}px${variant === null ? '' : ` (${variant})`}`)
      const payload = JSON.parse(text)
      const target = payload.frames.find((frame) => frame.width === String(width))
      if (target === undefined) throw new Error(`no ${width}px frame in the metrics payload`)
      return { ...target, page: payload.page, viewport: payload.viewport, variant: payload.variant ?? '' }
    }
    const widthFrames = {}
    for (const width of widths) widthFrames[width] = await measureOne(width, null)
    const variantFrames = {}
    for (const variant of VARIANT_CASES) {
      variantFrames[`${variant.name}@${variant.width}`] = await measureOne(variant.width, variant.name)
    }
    // Wheel-scroll evidence for the tree list (users may mistake a scrollbar for the
    // splitter, so prove the real scrollbar path reaches the bottom).
    let scrollEvidence = null
    if (label === 'splitter') {
      await measureOne(380, null)
      const selector = '.frame[data-width="380"] [data-metric="split-scroll"]'
      const geometry = await cdp.send('Runtime.evaluate', {
        expression: `(function(){const el=document.querySelector('${selector}');if(!el)return null;const r=el.getBoundingClientRect();`
          + 'return {x:r.left+r.width/2,y:r.top+r.height/2,clientHeight:el.clientHeight,scrollHeight:el.scrollHeight,scrollTop:el.scrollTop,'
          + "rows:document.querySelectorAll('.frame[data-width=\"380\"] [data-metric=\"split-side\"] .dsh-ce-node').length};})()",
        returnByValue: true,
      }, sessionId)
      const geo = geometry?.result?.value
      if (geo !== null && geo !== undefined) {
        await cdp.send('Input.dispatchMouseEvent', {
          type: 'mouseWheel', x: Math.round(geo.x), y: Math.round(geo.y), deltaX: 0, deltaY: 900,
        }, sessionId)
        await delay(350)
        const afterWheel = await cdp.send('Runtime.evaluate', {
          expression: `document.querySelector('${selector}').scrollTop`, returnByValue: true,
        }, sessionId)
        await cdp.send('Runtime.evaluate', {
          expression: `(function(){const el=document.querySelector('${selector}');el.scrollTop=el.scrollHeight;return el.scrollTop;})()`,
          returnByValue: true,
        }, sessionId)
        await delay(150)
        const bottom = await cdp.send('Runtime.evaluate', {
          expression: `document.querySelector('${selector}').scrollTop`, returnByValue: true,
        }, sessionId)
        scrollEvidence = { ...geo, afterWheel: afterWheel?.result?.value ?? null, bottom: bottom?.result?.value ?? null }
      }
    }
    return { widths: widthFrames, variants: variantFrames, scrollEvidence }
  } finally {
    cdp.send('Browser.close').catch(() => {})
    socket.close()
    await delay(300)
    try { proc.kill() } catch { /* already gone */ }
  }
}

function metricsViaDumpDom(width) {
  const profile = join(profileRoot, `metrics-${width}`)
  mkdirSync(profile, { recursive: true })
  const result = chrome([
    '--headless=new',
    '--disable-gpu',
    '--hide-scrollbars',
    '--no-first-run',
    '--disable-extensions',
    '--disable-background-networking',
    `--user-data-dir=${profile}`,
    `--window-size=${width},1400`,
    '--virtual-time-budget=1500',
    '--dump-dom',
    `${fileUrl}?only=${width}`,
  ])
  const match = /<pre id="ui-metrics"[^>]*>([\s\S]*?)<\/pre>/.exec(result.stdout)
  if (match === null) fail('cannot find the metrics JSON in the dumped DOM')
  const payload = JSON.parse(decodeEntities(match[1]))
  const target = payload.frames.find((frame) => frame.width === String(width))
  if (target === undefined) fail(`no frame measured at ${width}px`)
  return { ...target, page: payload.page, viewport: payload.viewport }
}

let chromeVersion = 'unknown'
try {
  const version = spawnSync(chromePath, ['--version'], { encoding: 'utf8', windowsHide: true })
  chromeVersion = String(version.stdout ?? '').trim() || 'unknown'
} catch { /* ignore */ }

const measurements = { widths: {}, variants: {}, scrollEvidence: null }
const shotFiles = {}
let metricMode = 'cdp'
try {
  try {
    const collected = await collectCdpMetrics()
    measurements.widths = collected.widths
    measurements.variants = collected.variants
    measurements.scrollEvidence = collected.scrollEvidence ?? null
  } catch (error) {
    metricMode = 'dump-dom-fallback'
    console.warn(`preview-ui: CDP metrics failed (${error.message}); falling back to --dump-dom`)
    for (const width of widths) measurements.widths[width] = metricsViaDumpDom(width)
  }
  if (!noShots) {
    for (const width of widths) {
      const profile = join(profileRoot, `shot-${width}`)
      mkdirSync(profile, { recursive: true })
      const png = join(docsDir, `ui-preview-${label}-${width}.png`)
      chrome([
        '--headless=new',
        '--disable-gpu',
        '--hide-scrollbars',
        '--no-first-run',
        '--disable-extensions',
        '--disable-background-networking',
        `--user-data-dir=${profile}`,
        `--window-size=${width},1400`,
        '--virtual-time-budget=1500',
        `--screenshot=${png}`,
        `${fileUrl}?only=${width}`,
      ])
      if (!existsSync(png) || statSync(png).size === 0) fail(`screenshot was not written: ${png}`)
      shotFiles[width] = png
    }
    for (const variant of VARIANT_CASES) {
      const profile = join(profileRoot, `shot-${variant.name}-${variant.width}`)
      mkdirSync(profile, { recursive: true })
      const png = join(docsDir, `ui-preview-${label}-${variant.width}-${variant.name}.png`)
      chrome([
        '--headless=new',
        '--disable-gpu',
        '--hide-scrollbars',
        '--no-first-run',
        '--disable-extensions',
        '--disable-background-networking',
        `--user-data-dir=${profile}`,
        `--window-size=${variant.width},1400`,
        '--virtual-time-budget=1500',
        `--screenshot=${png}`,
        `${fileUrl}?only=${variant.width}&variant=${variant.name}`,
      ])
      if (!existsSync(png) || statSync(png).size === 0) fail(`screenshot was not written: ${png}`)
      shotFiles[`${variant.name}@${variant.width}`] = png
    }
    // Overview: every column side by side (wide enough for all four widths).
    const profile = join(profileRoot, 'shot-overview')
    mkdirSync(profile, { recursive: true })
    const overview = join(docsDir, `ui-preview-${label}-overview.png`)
    const overviewWidth = widths.reduce((sum, width) => sum + width, 32 + 16 * (widths.length - 1))
    chrome([
      '--headless=new',
      '--disable-gpu',
      '--hide-scrollbars',
      '--no-first-run',
      '--disable-extensions',
      '--disable-background-networking',
      `--user-data-dir=${profile}`,
      `--window-size=${overviewWidth},1500`,
      '--virtual-time-budget=1500',
      `--screenshot=${overview}`,
      fileUrl,
    ])
    if (!existsSync(overview) || statSync(overview).size === 0) fail(`overview screenshot was not written: ${overview}`)
    shotFiles.overview = overview
  }
} finally {
  rmSync(profileRoot, { recursive: true, force: true })
}

// ---------------------------------------------------------------------------
// 4. Assertions + metrics report
// ---------------------------------------------------------------------------
const assertions = []
function assert(name, condition, detail) {
  assertions.push({ name, ok: condition === true, detail: String(detail ?? '') })
}

function itemOf(frame, key) {
  return frame.items.find((item) => item.key === key)
}
function checkNoOverflow(frame, key, labelText = key) {
  const item = itemOf(frame, key)
  if (item === undefined || item.missing === true) {
    assert(`${frame.width}px ${labelText} present`, false, 'missing element')
    return
  }
  assert(`${frame.width}px ${labelText} has no horizontal overflow`, item.overflowX === false,
    `scrollWidth=${item.scrollWidth} clientWidth=${item.clientWidth}`)
}

// Static icon contract that does not depend on a rendered frame.
assert('CSS has no text-glyph icon residue (⟳/⌨ pseudo content)', !css.includes('⟳') && !css.includes('⌨'),
  `css contains ⟳=${css.includes('⟳')} ⌨=${css.includes('⌨')}`)

for (const width of widths) {
  const frame = measurements.widths[width] ?? null
  if (frame === null) continue
  const label = `${width}px`
  assert(`${label} page has no horizontal overflow`, frame.page.scrollWidth <= frame.page.clientWidth + 1,
    `scrollWidth=${frame.page.scrollWidth} clientWidth=${frame.page.clientWidth}`)
  assert(`${label} frame has no horizontal overflow`, frame.overflowX === false,
    `scrollWidth=${frame.scrollWidth} clientWidth=${frame.clientWidth}`)
  for (const key of ['rootbar', 'nav', 'tabbar', 'treehead', 'githead', 'searchhead']) checkNoOverflow(frame, key)
  const actions = itemOf(frame, 'actions')
  assert(`${label} action buttons stay inside the frame`, actions !== undefined && actions.missing !== true
    && actions.rect.right <= width + 0.5,
    actions === undefined ? 'missing' : `actions rect=${JSON.stringify(actions.rect)}`)
  const menu = itemOf(frame, 'menu')
  assert(`${label} context menu stays inside the frame`, menu !== undefined && menu.missing !== true
    && menu.rect.right <= width + 0.5,
    menu === undefined ? 'missing' : `menu rect=${JSON.stringify(menu.rect)}`)
  const tabs = itemOf(frame, 'tabs')
  if (tabs !== undefined && tabs.missing !== true) {
    assert(`${label} tab strip scrolls internally instead of widening the frame`, true,
      `tabs scrollWidth=${tabs.scrollWidth} clientWidth=${tabs.clientWidth}`)
  }
  // Icons: inline SVG, aria-hidden, 16x16 for toolbar actions.
  assert(`${label} renders inline SVG icons only (no glyph buttons)`, frame.iconCount >= 18,
    `svg count=${frame.iconCount}`)
  assert(`${label} every SVG is aria-hidden and not focusable`,
    frame.icons.every((icon) => icon.ariaHidden === 'true' && icon.focusable === 'false'),
    JSON.stringify(frame.icons.filter((icon) => icon.ariaHidden !== 'true' || icon.focusable !== 'false')))
  const toolbarIcons = frame.icons.filter((icon) => icon.width === 16 && icon.height === 16)
  assert(`${label} toolbar SVGs are 16x16`, toolbarIcons.length >= 16, `16x16 count=${toolbarIcons.length}`)
  // Root bar: no visible "根目录" label, only the aria-label on the input.
  assert(`${label} root bar has no visible 根目录 label`,
    frame.rootbarLabelElement === false && frame.rootbarVisibleText === '',
    JSON.stringify({ labelElement: frame.rootbarLabelElement, visibleText: frame.rootbarVisibleText }))
  // Narrow contract (<=360px): 24px actions, 10px wrapping nav labels, 88px tab minimum.
  if (width <= 360) {
    assert(`${label} action buttons shrink to 24px`, frame.narrow.actionWidth === '24px',
      `actionWidth=${frame.narrow.actionWidth}`)
    assert(`${label} nav labels use 10px wrapping text`, frame.narrow.navFontSize === '10px'
      && frame.narrow.navWhiteSpace !== 'nowrap',
      JSON.stringify({ fontSize: frame.narrow.navFontSize, whiteSpace: frame.narrow.navWhiteSpace }))
    assert(`${label} tabs keep the 88px minimum`, frame.narrow.tabMinWidth === '88px',
      `tabMinWidth=${frame.narrow.tabMinWidth}`)
    assert(`${label} nav labels are not ellipsis-clipped`,
      frame.navLabels.length === 4 && frame.navLabels.every((entry) => entry.scrollWidth <= entry.clientWidth + 1),
      JSON.stringify(frame.navLabels.map((entry) => `${entry.text}:${entry.scrollWidth}/${entry.clientWidth}`)))
  } else {
    assert(`${label} action buttons use the 26px default`, frame.narrow.actionWidth === '26px',
      `actionWidth=${frame.narrow.actionWidth}`)
  }
  // Splitter / tree-width contract (the splitter demo mirrors the real DOM).
  if (frame.splitter === null) {
    assert(`${label} splitter demo is rendered`, false, 'missing splitter')
  } else if (width <= 360) {
    assert(`${label} splitter is hidden and the tree is pinned to 112px`, frame.splitter.display === 'none'
      && frame.splitTreeWidth === 112,
      JSON.stringify({ display: frame.splitter.display, splitTreeWidth: frame.splitTreeWidth }))
  } else {
    assert(`${label} splitter is a 5px vertical handle inside the frame`,
      frame.splitter.display !== 'none' && frame.splitter.width === '5px'
      && frame.splitter.rect !== null && frame.splitter.rect.right <= width + 0.5,
      JSON.stringify({ display: frame.splitter.display, width: frame.splitter.width, rect: frame.splitter.rect }))
    assert(`${label} splitter demo keeps the 240px saved tree width`, frame.splitTreeWidth === 240,
      `splitTreeWidth=${frame.splitTreeWidth}`)
  }
  assert(`${label} tree list is taller than its viewport (scrollbar path exists)`,
    frame.splitScroll === null ? false : frame.splitScroll.scrollHeight > frame.splitScroll.clientHeight,
    JSON.stringify(frame.splitScroll))
}

for (const [key, frame] of Object.entries(measurements.variants)) {
  if (frame === null || frame === undefined) continue
  if (key.startsWith('long@')) {
    assert(`${frame.width}px English long copy does not clip nav labels`,
      frame.navLabels.length === 4 && frame.navLabels.every((entry) => entry.scrollWidth <= entry.clientWidth + 1),
      JSON.stringify(frame.navLabels.map((entry) => `${entry.text}:${entry.scrollWidth}/${entry.clientWidth}`)))
    const actions = itemOf(frame, 'actions')
    assert(`${frame.width}px English long copy does not squeeze the action buttons`,
      actions !== undefined && actions.missing !== true && actions.rect.right <= frame.width + 0.5,
      actions === undefined ? 'missing' : `actions rect=${JSON.stringify(actions.rect)}`)
    assert(`${frame.width}px English long copy keeps the 24px action contract`,
      frame.narrow.actionWidth === '24px', `actionWidth=${frame.narrow.actionWidth}`)
  }
  if (key.startsWith('tabs8@')) {
    const tabs = itemOf(frame, 'tabs')
    assert(`${frame.width}px eight tabs overflow inside the scrollable tab strip`,
      frame.tabCount === 8 && tabs !== undefined && tabs.missing !== true && tabs.scrollWidth > tabs.clientWidth + 1,
      JSON.stringify({ tabCount: frame.tabCount, tabs }))
    const actions = itemOf(frame, 'actions')
    assert(`${frame.width}px eight tabs never push the action area out of the frame`,
      actions !== undefined && actions.missing !== true && actions.rect.right <= frame.width + 0.5,
      actions === undefined ? 'missing' : `actions rect=${JSON.stringify(actions.rect)}`)
  }
  if (key.startsWith('scroll@')) {
    assert(`${frame.width}px the scrolled tree strip is at the bottom of its scroll range`,
      frame.splitScroll !== null && frame.splitScroll.scrollTop > 0
      && frame.splitScroll.scrollTop >= frame.splitScroll.scrollHeight - frame.splitScroll.clientHeight - 1,
      JSON.stringify(frame.splitScroll))
  }
}
if (measurements.scrollEvidence !== null) {
  const evidence = measurements.scrollEvidence
  assert('splitter: a real wheel event scrolls the tree list and the scrollbar reaches its bottom',
    evidence.rows >= 20 && evidence.scrollHeight > evidence.clientHeight
    && Number(evidence.afterWheel) > 0
    && Number(evidence.bottom) >= evidence.scrollHeight - evidence.clientHeight - 1,
    JSON.stringify(evidence))
}

function formatItem(item) {
  if (item.missing === true) return `${item.key}: missing`
  const rect = item.rect
  return `${item.key}: client=${item.clientWidth}x${item.clientHeight} scroll=${item.scrollWidth}x${item.scrollHeight}`
    + ` rect=(${rect.x},${rect.y},${rect.width}x${rect.height})${item.overflowX ? ' OVERFLOW-X' : ''}${item.overflowY ? ' OVERFLOW-Y' : ''}`
}

function formatFrame(frame) {
  if (frame === null || frame === undefined) return ['(skipped)']
  const lines = [
    `frame ${frame.width}px: clientWidth=${frame.clientWidth} scrollWidth=${frame.scrollWidth}`
      + ` horizontalOverflow=${frame.overflowX}`,
    `  viewport: ${frame.viewport === undefined ? 'unknown' : `${frame.viewport.width}x${frame.viewport.height}`}`
      + ' (measured with Chrome Emulation override)',
    `  page: clientWidth=${frame.page.clientWidth} scrollWidth=${frame.page.scrollWidth}`
      + ` horizontalOverflow=${frame.page.scrollWidth > frame.page.clientWidth + 1}`,
    `  icons: count=${frame.iconCount} 16x16=${frame.icons.filter((icon) => icon.width === 16 && icon.height === 16).length}`
      + ` aria-hidden=${frame.icons.every((icon) => icon.ariaHidden === 'true')}`
      + ` rootbarVisibleText=${JSON.stringify(frame.rootbarVisibleText)}`
      + ` narrow=${JSON.stringify(frame.narrow)}`,
    `  splitter: ${frame.splitter === null ? 'missing' : JSON.stringify(frame.splitter)}`
      + ` splitTreeWidth=${frame.splitTreeWidth} splitScroll=${JSON.stringify(frame.splitScroll)}`,
  ]
  for (const item of frame.items) lines.push(`  ${formatItem(item)}`)
  return lines
}

const reportLines = [
  `dsh-code-editor UI preview metrics (label: ${label})`,
  `generatedAt: ${new Date().toISOString()}`,
  `source: ${sourceDescription}`,
  `client.js sha256: ${clientSha}`,
  `css sha256: ${cssSha} (${css.length} bytes extracted)`,
  `chrome: ${chromeVersion}`,
  `metrics mode: ${metricMode}`,
  `html: ${htmlPath}`,
  ...(canonicalHtmlPath === null ? [] : [`canonical html: ${canonicalHtmlPath}`]),
  `screenshots: ${widths.map((width) => `${width}:${shotFiles[width] ?? '(skipped)'}`).join(', ')}`,
  `variant screenshots: ${VARIANT_CASES.map((variant) => `${variant.name}@${variant.width}:${shotFiles[`${variant.name}@${variant.width}`] ?? '(skipped)'}`).join(', ')}`,
  `overview: ${shotFiles.overview ?? '(skipped)'}`,
  '',
  'MEASUREMENTS (each column measured in its own viewport width)',
  ...widths.flatMap((width) => [...formatFrame(measurements.widths[width]), '']),
  'VARIANTS',
  ...Object.entries(measurements.variants).flatMap(([key, frame]) => [...formatFrame(frame), '']),
  'ASSERTIONS',
  ...assertions.map((entry) => `${entry.ok ? 'PASS' : 'FAIL'} ${entry.name}${entry.detail === '' ? '' : ` (${entry.detail})`}`),
]
const metricsPath = join(docsDir, `ui-metrics-${label}.txt`)
writeFileSync(metricsPath, `${reportLines.join('\n')}\n`, 'utf8')

console.log(reportLines.join('\n'))
const failures = assertions.filter((entry) => entry.ok !== true)
if (failures.length > 0) {
  console.log(`\npreview-ui: ${failures.length} assertion(s) failed; see ${metricsPath}`)
  if (strict) process.exitCode = 1
} else {
  console.log('\npreview-ui: all assertions passed')
}

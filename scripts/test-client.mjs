// Headless test for the editor client without a browser: load the bundle with a
// stub React runtime, verify the right-sidebar type registration, then render the
// panel against a fake file API and check tree rows, file opening and highlighting.
import { readFileSync } from 'node:fs'

let failures = 0
const check = (label, condition, detail = '') => {
  if (!condition) failures += 1
  console.log(`${condition ? 'PASS' : 'FAIL'}  ${label}${detail ? `  ${detail}` : ''}`)
}

/* ---- environment ------------------------------------------------------------- */
let registry = null
const localStorage = new Map()
globalThis.window = globalThis
globalThis.document = { baseURI: 'http://127.0.0.1:57573/' }
globalThis.window.__ModuleLoader__ = { load: (entry) => { registry = entry } }
globalThis.window.localStorage = {
  getItem: (key) => (localStorage.has(key) ? localStorage.get(key) : null),
  setItem: (key, value) => { localStorage.set(key, String(value)) },
  removeItem: (key) => { localStorage.delete(key) },
}
globalThis.window.confirm = () => true
globalThis.window.prompt = () => null
const nativeSetTimeout = globalThis.setTimeout
const nativeClearTimeout = globalThis.clearTimeout
globalThis.window.setTimeout = (fn, ms) => nativeSetTimeout(fn, ms)
globalThis.window.clearTimeout = (id) => nativeClearTimeout(id)
globalThis.window.addEventListener = () => {}
globalThis.window.removeEventListener = () => {}

const calls = []
const TREE = {
  '': {
    entries: [
      { name: 'src', path: 'src', kind: 'dir' },
      { name: 'README.md', path: 'README.md', kind: 'file' },
      { name: 'script.py', path: 'script.py', kind: 'file' },
      { name: 'extra.py', path: 'extra.py', kind: 'file' },
      { name: 'broken.py', path: 'broken.py', kind: 'file' },
    ],
  },
  src: { entries: [{ name: 'app.js', path: 'src/app.js', kind: 'file' }] },
}
const FILES = {
  'src/app.js': 'const answer = 42\nconsole.log(answer)\n',
  'README.md': '# demo\n',
  'script.py': 'print("first")\n',
  'extra.py': 'print("extra")\n',
  'broken.py': 'def f(:\n    pass\n',
}
const MTIMES = {}
let selectedInterpreter = 'C:/py1/python.exe'
const ENVS = [
  { path: 'C:/py1/python.exe', version: '3.12.10', kind: 'global', scope: 'install', label: 'Python312', detail: 'C:/py1' },
  { path: 'C:/py2/python.exe', version: '3.11.9', kind: 'venv', scope: 'workspace', label: '.venv', detail: 'C:/work/.venv', recommended: true },
  { path: 'D:/software/anaconda3/envs/demo/python.exe', version: '3.10.14', kind: 'conda', scope: 'env', label: 'demo', detail: 'D:/software/anaconda3/envs/demo' },
  { path: 'C:/Users/x/AppData/Roaming/uv/python/cpython-3.13.4/python.exe', version: '3.13.4', kind: 'uv', scope: 'install', label: 'cpython-3.13.4', detail: 'C:/Users/x/AppData/Roaming/uv/python/cpython-3.13.4' },
]
globalThis.fetch = async (url, options = {}) => {
  const parsed = new URL(url, 'http://127.0.0.1:57573/')
  const path = parsed.pathname
  const params = parsed.searchParams
  const body = options.body ? JSON.parse(options.body) : null
  calls.push({ path, root: params.get('root'), file: params.get('path'), body })
  if (path.endsWith('/tree')) {
    const listing = TREE[params.get('path') ?? ''] ?? { entries: [] }
    return { ok: true, status: 200, json: async () => listing, text: async () => JSON.stringify(listing) }
  }
  if (path.endsWith('/file')) {
    const key = params.get('path') ?? ''
    const payload = FILES[key] !== undefined
      ? { path: key, text: FILES[key], eol: '\n', mtimeMs: MTIMES[key] ?? 1000, size: FILES[key].length }
      : { error: 'not-found', message: 'missing' }
    const ok = FILES[key] !== undefined
    return { ok, status: ok ? 200 : 404, json: async () => payload, text: async () => JSON.stringify(payload) }
  }
  if (path.endsWith('/run/stream')) {
    const lines = [
      JSON.stringify({ type: 'start', commandLine: 'python script.py' }),
      JSON.stringify({ type: 'stdout', text: 'hello run from script.py\n' }),
      JSON.stringify({ type: 'done', ok: true, passed: true, code: 0, durationMs: 12, commandLine: 'python script.py', interpreter: '/tmp/work/venv/python', interpreterVersion: '3.10.0' }),
    ].join('\n') + '\n'
    return new Response(lines, { status: 200, headers: { 'content-type': 'application/x-ndjson' } })
  }
  if (path.endsWith('/run')) {
    const payload = {
      code: 0,
      passed: true,
      stdout: body?.testId ? '1 passed\n' : `hello run from ${body?.path}\n`,
      stderr: '',
      durationMs: 12,
      commandLine: `python ${body?.path}${body?.testId ? `::${body.testId}` : ''}`,
      interpreter: 'python',
      testId: body?.testId ?? null,
    }
    return { ok: true, status: 200, json: async () => payload, text: async () => JSON.stringify(payload) }
  }
  if (path.endsWith('/envs')) {
    if (options.method === 'POST') {
      ENVS.push({ path: 'C:/work/.venv/Scripts/python.exe', version: '3.12.10', kind: 'venv', scope: 'workspace', label: '.venv' })
      selectedInterpreter = 'C:/work/.venv/Scripts/python.exe'
    }
    const payload = {
      interpreters: ENVS.map((item) => ({ ...item, selected: item.path === selectedInterpreter })),
      active: selectedInterpreter,
      workspaceEnvs: ENVS.filter((item) => item.scope === 'workspace').map((item) => item.path),
    }
    return { ok: true, status: 200, json: async () => payload, text: async () => JSON.stringify(payload) }
  }
  if (path.endsWith('/tests')) {
    const payload = { tests: [{ id: 'test_ok', name: 'test_ok', kind: 'function', line: 1 }], error: null }
    return { ok: true, status: 200, json: async () => payload, text: async () => JSON.stringify(payload) }
  }
  if (path.endsWith('/check')) {
    const broken = body?.path === 'broken.py'
    const payload = broken ? { ok: false, line: 2, column: null, message: 'invalid syntax' } : { ok: true, line: null, column: null, message: null }
    return { ok: true, status: 200, json: async () => payload, text: async () => JSON.stringify(payload) }
  }
  if (path.endsWith('/lint')) {
    const payload = {
      available: true,
      version: '0.17.6',
      diagnostics: body?.path === 'script.py'
        ? [{ code: 'F401', message: '`os` imported but unused', line: 1, column: 8, fixable: true }]
        : [],
      error: null,
    }
    return { ok: true, status: 200, json: async () => payload, text: async () => JSON.stringify(payload) }
  }
  if (path.endsWith('/format')) {
    const payload = { available: true, ok: true, text: 'print("first")\n', changed: true }
    return { ok: true, status: 200, json: async () => payload, text: async () => JSON.stringify(payload) }
  }
  if (path.endsWith('/quickfix')) {
    const payload = { available: true, ok: true, text: 'print("fixed")\n', changed: true, fixedCount: 1, diagnostics: [] }
    return { ok: true, status: 200, json: async () => payload, text: async () => JSON.stringify(payload) }
  }
  if (path.endsWith('/launch')) {
    const payload = {
      found: true,
      path: '.vscode/launch.json',
      error: null,
      configs: [{ name: 'Demo', program: '/tmp/work/demo.py', args: ['--flag'], env: { DEMO_ENV: '42' }, cwd: '/tmp/work', interpreter: '/tmp/work/venv/python' }],
    }
    return { ok: true, status: 200, json: async () => payload, text: async () => JSON.stringify(payload) }
  }
  if (path.endsWith('/config')) {
    if (options.method === 'POST' && body?.interpreter) selectedInterpreter = body.interpreter
    const payload = { interpreter: selectedInterpreter, followChanges: true, timeoutMs: 120000, interpreterDetected: { command: selectedInterpreter, version: '3.12.0' } }
    return { ok: true, status: 200, json: async () => payload, text: async () => JSON.stringify(payload) }
  }
  if (path.endsWith('/search')) {
    const payload = { files: Object.keys(FILES) }
    return { ok: true, status: 200, json: async () => payload, text: async () => JSON.stringify(payload) }
  }
  const payload = { error: 'not-found' }
  return { ok: false, status: 404, json: async () => payload, text: async () => JSON.stringify(payload) }
}

const eventSources = []
globalThis.EventSource = class {
  constructor(url) { this.url = url; this.closed = false; eventSources.push(this) }
  close() { this.closed = true }
}

/* ---- stub react -------------------------------------------------------------- */
const stateStore = new Map()
const cleanups = new Map()
let currentComponent = 'root'
let hookIndex = 0
let pendingEffects = []

function resetHooks(name) {
  currentComponent = name
  hookIndex = 0
}

function sameDeps(previous, deps) {
  return previous !== undefined && deps !== undefined && previous.deps !== undefined
    && deps.length === previous.deps.length
    && deps.every((item, index) => Object.is(item, previous.deps[index]))
}

const React = {
  Fragment: 'Fragment',
  createElement: (type, props, ...children) => ({ type, props: props ?? {}, children: children.flat(Infinity) }),
  useState: (initial) => {
    const key = `${currentComponent}#${hookIndex++}`
    if (!stateStore.has(key)) stateStore.set(key, typeof initial === 'function' ? initial() : initial)
    return [stateStore.get(key), (next) => {
      stateStore.set(key, typeof next === 'function' ? next(stateStore.get(key)) : next)
    }]
  },
  useMemo: (factory, deps) => {
    const key = `${currentComponent}#memo#${hookIndex++}`
    const previous = stateStore.get(key)
    if (sameDeps(previous, deps)) return previous.value
    const value = factory()
    stateStore.set(key, { deps, value })
    return value
  },
  useCallback: (fn, deps) => {
    const key = `${currentComponent}#cb#${hookIndex++}`
    const previous = stateStore.get(key)
    if (sameDeps(previous, deps)) return previous.value
    stateStore.set(key, { deps, value: fn })
    return fn
  },
  useRef: (value) => {
    const key = `${currentComponent}#ref#${hookIndex++}`
    if (!stateStore.has(key)) stateStore.set(key, { current: value })
    return stateStore.get(key)
  },
  useEffect: (fn, deps) => {
    const key = `${currentComponent}#effect#${hookIndex++}`
    const previous = stateStore.get(key)
    if (sameDeps(previous, deps)) return
    stateStore.set(key, { deps })
    pendingEffects.push({ key, fn })
  },
  Component: class {
    constructor(props) { this.props = props ?? {}; this.state = {} }
    setState(patch) { this.state = { ...this.state, ...patch } }
  },
}
React.Component.prototype.isReactComponent = true

function render(node) {
  if (node === null || node === undefined || node === false || node === true) return null
  if (Array.isArray(node)) return node.map(render)
  if (typeof node === 'string' || typeof node === 'number') return node
  const { type, props, children } = node
  const allProps = { ...props }
  if (children.length === 1) allProps.children = children[0]
  else if (children.length > 1) allProps.children = children
  if (typeof type === 'function') {
    if (type.prototype && type.prototype.isReactComponent) return render(new type(allProps).render())
    resetHooks(type.name || 'anon')
    return render(type(allProps))
  }
  if (type === 'Fragment') return render(children)
  return { type, props: allProps, children: children.map(render) }
}

function walk(node, visit) {
  if (node === null || node === undefined) return
  if (Array.isArray(node)) { for (const item of node) walk(item, visit); return }
  if (typeof node === 'string' || typeof node === 'number') return
  visit(node)
  for (const child of node.children ?? []) walk(child, visit)
}

function textOf(node) {
  let out = ''
  walk(node, (element) => {
    if (element.type === 'span' && typeof element.props.children === 'string') out += element.props.children
  })
  if (typeof node === 'string') out += node
  return out
}

/** Every string anywhere under a node, including direct text children of buttons and <pre>. */
function labelOf(node) {
  let out = ''
  const visit = (value) => {
    if (value === null || value === undefined || value === false) return
    if (Array.isArray(value)) { for (const item of value) visit(item); return }
    if (typeof value === 'string' || typeof value === 'number') { out += String(value); return }
    visit(value.children ?? [])
  }
  visit(node)
  return out
}

function find(node, predicate) {
  const found = []
  walk(node, (element) => { if (predicate(element)) found.push(element) })
  return found
}

async function settle() {
  for (let round = 0; round < 6; round += 1) {
    for (const { key, fn } of pendingEffects.splice(0)) {
      const previous = cleanups.get(key)
      if (typeof previous === 'function') previous()
      try {
        const cleanup = fn()
        cleanups.set(key, typeof cleanup === 'function' ? cleanup : undefined)
      } catch (error) {
        check('effect threw', false, error.message)
      }
    }
    await new Promise((resolve) => setImmediate(resolve))
  }
}

/* ---- load the bundle --------------------------------------------------------- */
const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
new Function('window', 'document', 'URL', 'fetch', source)(globalThis, globalThis.document, globalThis.URL, globalThis.fetch)
check('loader entry registered', registry !== null && registry.id === 'dsh-code-editor')

const clientModule = registry.factory((name) => {
  if (name === 'react') return React
  throw new Error(`unexpected require: ${name}`)
})

/* ---- registrations ----------------------------------------------------------- */
const types = []
const slots = []
const events = []
const dictionaries = {}
const ctx = {
  locale: {
    register: (ns, locale, dict) => {
      dictionaries[locale] = dict
      return () => {}
    },
    bind: () => (key) => dictionaries.zh?.[key] ?? dictionaries.en?.[key] ?? key,
  },
  slots: {
    inject: (name, callback) => { events.push(`inject:${name}`); callback(); return () => {} },
    register: (options, component) => { slots.push({ name: options.name, key: options.key, component }); return () => {} },
  },
  sidebarRightTabs: { register: (definition) => { types.push(definition); return () => {} } },
  effect: (fn) => fn(),
}
clientModule.apply(ctx)

const type = types[0]
check('one right-sidebar type registered', types.length === 1)
check('type id and kind', type?.id === 'dsh-code-editor' && type?.kind === 'code-editor', `${type?.id}/${type?.kind}`)
check('type keeps mounted', type?.keepMounted === true)
check('type has a guide entry', Array.isArray(type?.guide) && type.guide.length === 1 && type.guide[0].id === 'editor', JSON.stringify(type?.guide?.[0] ?? null))
check('guide title is localized text', typeof type?.guide?.[0]?.title === 'function' && type.guide[0].title().length > 0, type?.guide?.[0]?.title?.())
check('body registered on the keyed slot', slots.some((slot) => slot.name === 'sidebar.right.pane.tab' && slot.key === 'dsh-code-editor'))
check('title registered', slots.some((slot) => slot.name === 'sidebar.right.pane.tab.title' && slot.key === 'dsh-code-editor'))
check('type label resolves through the dictionary', type?.title?.() === '代码编辑器', type?.title?.())

/* ---- render the panel -------------------------------------------------------- */
const Panel = slots.find((slot) => slot.name === 'sidebar.right.pane.tab').component
const props = {
  sessionId: 's1',
  useSessions: (selector) => selector({ byId: { s1: { cwd: '/tmp/work' } } }),
  useTabInfo: () => ({ tab: { id: 't1' }, panel: { id: 'p1' } }),
  t: (key) => key,
}

const first = render(React.createElement(Panel, props))
await settle()
const second = render(React.createElement(Panel, props))
await settle()
let panel = second
// Each render queues the effects for the state it just saw; paint a few times so the
// load -> state -> render chain settles like a browser would.
for (let round = 0; round < 3; round += 1) {
  panel = render(React.createElement(Panel, props))
  await settle()
}

check('panel renders a root element', panel !== null && panel.props.className === 'dsh-ce-root', panel?.props?.className)

const styleElement = find(panel, (element) => element.type === 'style' && element.props?.['data-dsh-ce-style'] === 'panel')[0]
const css = String(styleElement?.props?.children ?? '')
check('VS Code-like monospace stack is present', css.includes('--ce-mono:Consolas'))
check('tabs use the VS Code tab height', css.includes('.dsh-ce-tab{height:35px'))
check('status bar uses the VS Code height', css.includes('.dsh-ce-status{height:22px'))
check('UI font stack prefers Segoe UI', css.includes('--ce-ui:"Segoe UI"'))

const nodes = find(panel, (element) => element.props?.className === 'dsh-ce-node')
const nodeNames = nodes.map((element) => element.props.title)
check('tree renders fetched entries', nodeNames.includes('src') && nodeNames.includes('README.md'), nodeNames.join(','))
check('tree requested the session folder', calls.some((call) => call.path.endsWith('/tree') && call.root === '/tmp/work'))

// Expand src, then open src/app.js.
const srcRow = nodes.find((element) => element.props.title === 'src')
srcRow?.props?.onClick?.()
await settle()
let third = render(React.createElement(Panel, props))
await settle()
for (let round = 0; round < 3; round += 1) {
  third = render(React.createElement(Panel, props))
  await settle()
}
const nodes3 = find(third, (element) => element.props?.className === 'dsh-ce-node')
const appRow = nodes3.find((element) => element.props.title === 'src/app.js')
check('expanding a folder lists its files', appRow !== undefined, nodes3.map((element) => element.props.title).join(','))

appRow?.props?.onClick?.()
await settle()
let fourth = render(React.createElement(Panel, props))
await settle()
for (let round = 0; round < 3; round += 1) {
  fourth = render(React.createElement(Panel, props))
  await settle()
}
const textareas = find(fourth, (element) => element.type === 'textarea')
check('opening a file shows an editor', textareas.length === 1 && textareas[0].props.value.includes('const answer = 42'), String(textareas[0]?.props?.value?.length ?? 0))
const keywords = find(fourth, (element) => element.props?.className === 'dsh-ce-kw')
check('syntax highlighting marks keywords', keywords.length >= 1, keywords.map((element) => element.props.children).join(','))
const gutters = find(fourth, (element) => element.props?.className === 'dsh-ce-gutter-inner')
check('line-number gutter rendered', gutters.length === 1 && String(gutters[0]?.props?.children ?? '').split('\n').length >= 2, String(gutters[0]?.props?.children ?? '').replace(/\n/g, '|'))
check('tab chip shows the file name', find(fourth, (element) => element.props?.className === 'dsh-ce-tab').length === 1)

/* ---- view-mode menu (opened with the tab chevron) ---------------------------- */
const paint = async () => {
  let tree = render(React.createElement(Panel, props))
  await settle()
  for (let round = 0; round < 3; round += 1) {
    tree = render(React.createElement(Panel, props))
    await settle()
  }
  return tree
}
const fakeEvent = () => ({ stopPropagation() {}, currentTarget: { getBoundingClientRect: () => ({ left: 24, bottom: 32 }) } })
const clickModeButton = (tree) => {
  const button = find(tree, (element) => element.props?.className === 'dsh-ce-tab-mode')[0]
  button?.props?.onClick?.(fakeEvent())
}
const menuRows = (tree) => find(tree, (element) => element.props?.className === 'dsh-ce-menu-row')

// Open README.md, then use the chevron menu.
const readmeRow = nodes3.find((element) => element.props.title === 'README.md')
readmeRow?.props?.onClick?.()
let tree = await paint()
check('markdown file opened in the editor', find(tree, (element) => element.type === 'textarea').length === 1)
check('tab shows a view-mode chevron', find(tree, (element) => element.props?.className === 'dsh-ce-tab-mode').length === 1)
clickModeButton(tree)
tree = await paint()
let rows = menuRows(tree)
check('mode menu lists three choices for Markdown', rows.length === 3, rows.map((row) => textOf(row)).join('|'))
check('mode menu marks the current mode', textOf(rows[0] ?? { props: {}, children: [] }).includes('✓') && textOf(rows[0] ?? { props: {}, children: [] }).includes('Markdown 编辑器'), textOf(rows[0] ?? { props: {}, children: [] }))

const previewRow = rows.find((row) => textOf(row).includes('Markdown 预览'))
previewRow?.props?.onClick?.()
tree = await paint()
check('preview mode renders markdown', find(tree, (element) => element.props?.className === 'dsh-ce-md').length === 1)
check('preview renders a heading element', find(tree, (element) => element.type === 'h1').length === 1, String(textOf(find(tree, (element) => element.type === 'h1')[0] ?? '')))
check('preview hides the textarea', find(tree, (element) => element.type === 'textarea').length === 0)
check('status bar shows the mode', textOf(tree).includes('Markdown 预览'))

// Switch back to plain text: no highlighting, editor returns.
clickModeButton(tree)
tree = await paint()
rows = menuRows(tree)
rows.find((row) => textOf(row).includes('文本编辑器'))?.props?.onClick?.()
tree = await paint()
check('plain-text mode returns the textarea', find(tree, (element) => element.type === 'textarea').length === 1)
check('plain-text mode disables highlighting', find(tree, (element) => element.props?.className === 'dsh-ce-kw').length === 0)

// A JavaScript tab offers only the two editor modes, never Markdown preview.
const jsTab = find(tree, (element) => element.props?.className === 'dsh-ce-tab' && element.props.title === 'src/app.js')[0]
jsTab?.props?.onClick?.()
tree = await paint()
clickModeButton(tree)
tree = await paint()
rows = menuRows(tree)
check('non-markdown tabs offer two modes', rows.length === 2, rows.map((row) => textOf(row)).join('|'))
check('non-markdown tabs never offer preview', !rows.some((row) => textOf(row).includes('Markdown 预览')))

/* ---- run a Python file ------------------------------------------------------- */
const scriptRow = nodes3.find((element) => element.props.title === 'script.py')
scriptRow?.props?.onClick?.()
let runTree = await paint()
const runButton = find(runTree, (element) => element.props?.className === 'dsh-ce-btn' && labelOf(element).includes('运行') && !labelOf(element).includes('测试'))[0]
check('python tab offers a run button', runButton !== undefined && runButton.props.disabled !== true, labelOf(runButton ?? {}))
runButton?.props?.onClick?.()
runTree = await paint()
const outputPanel = find(runTree, (element) => element.props?.className === 'dsh-ce-output')
check('run opens the output panel', outputPanel.length === 1)
check('output shows stdout and exit code', labelOf(runTree).includes('hello run from script.py') && labelOf(runTree).includes('退出码 0'), labelOf(runTree).slice(0, 200))

/* ---- follow-along: an external change opens a file ---------------------------- */
const watcher = eventSources[eventSources.length - 1]
check('change stream connected', watcher !== undefined && watcher.closed === false, watcher?.url ?? 'none')
watcher?.onmessage?.({ data: JSON.stringify({ path: 'extra.py', kind: 'change' }) })
let followTree = await paint()
followTree = await paint()
check('follow-along opens a changed file', find(followTree, (element) => element.props?.className === 'dsh-ce-tab' && element.props.title === 'extra.py').length === 1)

/* ---- a disk change while dirty shows a diff ---------------------------------- */
const scriptTab = find(followTree, (element) => element.props?.className === 'dsh-ce-tab' && element.props.title === 'script.py')[0]
scriptTab?.props?.onClick?.()
let dirtyTree = await paint()
const textarea = find(dirtyTree, (element) => element.type === 'textarea')[0]
textarea?.props?.onChange?.({ target: { value: 'print("mine")\n' } })
dirtyTree = await paint()
MTIMES['script.py'] = 2000
FILES['script.py'] = 'print("disk")\n'
watcher?.onmessage?.({ data: JSON.stringify({ path: 'script.py', kind: 'change' }) })
dirtyTree = await paint()
dirtyTree = await paint()
const diffButton = find(dirtyTree, (element) => element.props?.className === 'dsh-ce-btn' && labelOf(element).includes('查看差异'))[0]
check('dirty tab flags a disk change with a diff action', diffButton !== undefined)
diffButton?.props?.onClick?.()
dirtyTree = await paint()
const diffView = find(dirtyTree, (element) => element.props?.className === 'dsh-ce-diff')
check('diff view renders the new disk version', diffView.length === 1 && textOf(dirtyTree).includes('print(&quot;disk&quot;)') === false && textOf(dirtyTree).includes('disk'))
const diffRows = find(dirtyTree, (element) => element.props?.className === 'dsh-ce-diff-row')
check('diff marks added and removed lines', diffRows.some((row) => row.props['data-kind'] === 'add') && diffRows.some((row) => row.props['data-kind'] === 'del'), diffRows.map((row) => row.props['data-kind']).join(','))

/* ---- interpreter picker -------------------------------------------------------- */
let finalTree = await paint()
const envButton = find(finalTree, (element) => element.props?.className === 'dsh-ce-status-env')[0]
check('status bar shows the interpreter', envButton !== undefined && labelOf(envButton).includes('3.12'), labelOf(envButton ?? {}))
envButton?.props?.onClick?.()
finalTree = await paint()
const envRows = find(finalTree, (element) => element.props?.className === 'dsh-ce-env-row')
check('interpreter picker lists environments', envRows.length === 4, String(envRows.length))
const sectionTitles = find(finalTree, (element) => element.props?.className === 'dsh-ce-env-section').map((element) => labelOf(element))
check('picker groups workspace, conda and uv interpreters', sectionTitles.some((title) => title.includes('工作区')) && sectionTitles.some((title) => title.includes('Conda')) && sectionTitles.some((title) => title.includes('uv')), sectionTitles.join('|'))
const secondRow = envRows.find((row) => row.props.title === 'C:/py2/python.exe')
secondRow?.props?.onClick?.()
finalTree = await paint()
check('picking an environment saves it', calls.some((call) => call.path.endsWith('/config') && call.body?.interpreter === 'C:/py2/python.exe'))
check('picker closes after picking', find(finalTree, (element) => element.props?.className === 'dsh-ce-envpick').length === 0)
const statusEnv = find(finalTree, (element) => {
  const className = element.props?.className
  return typeof className === 'string' && className.includes('dsh-ce-status-env')
})[0]
check('status bar shows the selected environment label and version', labelOf(statusEnv).includes('.venv') && labelOf(statusEnv).includes('3.11.9'), labelOf(statusEnv))

/* ---- test list and single test run ---------------------------------------------- */
const testsButton = find(finalTree, (element) => element.props?.className === 'dsh-ce-btn' && labelOf(element).includes('运行测试'))[0]
testsButton?.props?.onClick?.()
finalTree = await paint()
const testRows = find(finalTree, (element) => element.props?.className === 'dsh-ce-test-row')
check('test list shows discovered tests', testRows.length === 1, testRows.map((row) => labelOf(row)).join('|'))
const runOneButton = find(testRows[0] ?? {}, (element) => element.props?.className === 'dsh-ce-btn' && labelOf(element).includes('运行'))[0]
runOneButton?.props?.onClick?.()
finalTree = await paint()
check('running one test posts its id', calls.some((call) => call.path.endsWith('/run') && call.body?.testId === 'test_ok'))
check('test row is marked as passed', find(finalTree, (element) => element.props?.className === 'dsh-ce-test-state' && element.props['data-state'] === 'pass').length === 1)

/* ---- syntax check banner -------------------------------------------------------- */
const brokenRow = nodes3.find((element) => element.props.title === 'broken.py')
brokenRow?.props?.onClick?.()
finalTree = await paint()
finalTree = await paint()
check('syntax errors surface as a banner', labelOf(finalTree).includes('语法错误') && labelOf(finalTree).includes('第 2 行'), labelOf(finalTree).slice(0, 120))

/* ---- ruff diagnostics and formatting -------------------------------------------- */
const scriptTab2 = find(finalTree, (element) => element.props?.className === 'dsh-ce-tab' && element.props.title === 'script.py')[0]
scriptTab2?.props?.onClick?.()
finalTree = await paint()
await new Promise((resolve) => nativeSetTimeout(resolve, 900))
finalTree = await paint()
const problemsButton = find(finalTree, (element) => element.props?.className === 'dsh-ce-btn' && labelOf(element).includes('问题'))[0]
check('lint badge shows on the toolbar', problemsButton !== undefined && labelOf(problemsButton).includes('1'), labelOf(problemsButton ?? {}))
problemsButton?.props?.onClick?.()
finalTree = await paint()
const problemRows = find(finalTree, (element) => element.props?.className === 'dsh-ce-problem-row')
check('problems tab lists ruff diagnostics', problemRows.length === 1 && labelOf(problemRows[0]).includes('F401'), problemRows.map((row) => labelOf(row)).join('|'))
problemRows[0]?.props?.onClick?.()
await new Promise((resolve) => nativeSetTimeout(resolve, 20))

const closeDiffButton = find(finalTree, (element) => element.props?.className === 'dsh-ce-btn' && labelOf(element).includes('关闭差异'))[0]
check('diff can be closed from the diff view', closeDiffButton !== undefined)
closeDiffButton?.props?.onClick?.()
finalTree = await paint()

const formatButton = find(finalTree, (element) => element.props?.className === 'dsh-ce-btn' && labelOf(element).includes('格式化'))[0]
formatButton?.props?.onClick?.()
finalTree = await paint()
check('format applies the formatted buffer', find(finalTree, (element) => element.type === 'textarea' && element.props.value === 'print("first")\n').length === 1, labelOf(finalTree).slice(0, 80))

/* ---- run configuration menu ---------------------------------------------------- */
const launchButton = find(finalTree, (element) => element.props?.className === 'dsh-ce-btn dsh-ce-launch')[0]
check('toolbar offers a run configuration menu', launchButton !== undefined)
launchButton?.props?.onClick?.({ currentTarget: { getBoundingClientRect: () => ({ left: 20, bottom: 40 }) } })
finalTree = await paint()
const launchRows = find(finalTree, (element) => element.props?.className === 'dsh-ce-menu-row')
check('launch menu lists configurations', launchRows.some((row) => labelOf(row).includes('Demo')), launchRows.map((row) => labelOf(row)).join('|'))
check('launch menu shows the run interpreter', launchRows.some((row) => labelOf(row).includes('运行解释器') && labelOf(row).includes('.venv') && labelOf(row).includes('3.11.9')), launchRows.map((row) => labelOf(row)).join('|'))
const demoRow = launchRows.find((row) => labelOf(row).includes('Demo'))
demoRow?.props?.onClick?.()
finalTree = await paint()
finalTree = await paint()
check('running a configuration passes its args and env', calls.some((call) => call.path.endsWith('/run/stream') && call.body?.program === '/tmp/work/demo.py' && call.body?.args?.[0] === '--flag' && call.body?.env?.DEMO_ENV === '42'))
check('running a configuration can pin its interpreter', calls.some((call) => call.path.endsWith('/run/stream') && call.body?.interpreter === '/tmp/work/venv/python'))
const runtimeChip = find(finalTree, (element) => element.props?.className === 'dsh-ce-runtime')[0]
check('output header shows the interpreter used by the run', runtimeChip !== undefined && labelOf(runtimeChip).includes('python'), labelOf(runtimeChip ?? {}))

/* ---- quick fix ----------------------------------------------------------------- */
const problemsButton2 = find(finalTree, (element) => element.props?.className === 'dsh-ce-btn' && labelOf(element).includes('问题'))[0]
problemsButton2?.props?.onClick?.()
finalTree = await paint()
const fixButton = find(finalTree, (element) => typeof element.props?.className === 'string' && element.props.className.includes('dsh-ce-problem-fixbutton'))[0]
check('fixable diagnostics offer a fix action', fixButton !== undefined && labelOf(fixButton).includes('修复'), labelOf(fixButton ?? {}))
fixButton?.props?.onClick?.()
finalTree = await paint()
check('quick fix rewrites the buffer', find(finalTree, (element) => element.type === 'textarea' && element.props.value === 'print("fixed")\n').length === 1, labelOf(finalTree).slice(0, 80))

console.log(`\n${failures === 0 ? 'all checks passed' : `${failures} check(s) failed`}`)
process.exitCode = failures === 0 ? 0 : 1

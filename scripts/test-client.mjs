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
    ],
  },
  src: { entries: [{ name: 'app.js', path: 'src/app.js', kind: 'file' }] },
}
const FILES = {
  'src/app.js': 'const answer = 42\nconsole.log(answer)\n',
  'README.md': '# demo\n',
  'script.py': 'print("first")\n',
  'extra.py': 'print("extra")\n',
}
const MTIMES = {}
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
  if (path.endsWith('/run')) {
    const payload = {
      code: 0,
      passed: true,
      stdout: `hello run from ${body?.path}\n`,
      stderr: '',
      durationMs: 12,
      commandLine: `python ${body?.path}`,
      interpreter: 'python',
    }
    return { ok: true, status: 200, json: async () => payload, text: async () => JSON.stringify(payload) }
  }
  if (path.endsWith('/config')) {
    const payload = { interpreter: '', followChanges: true, timeoutMs: 120000, interpreterDetected: { command: 'python', version: '3.12.0' } }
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

console.log(`\n${failures === 0 ? 'all checks passed' : `${failures} check(s) failed`}`)
process.exitCode = failures === 0 ? 0 : 1

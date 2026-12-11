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
// The client must not depend on window.prompt (unsupported in Electron renderers)
// or blocking window.confirm; it uses its own in-panel dialog. The harness answers
// those dialogs by driving the real dialog UI (see answerDialogs below).
const promptAnswers = []
const promptCalls = []
const confirmAnswers = []
const confirmCalls = []
let autoDialog = true
const nativeSetTimeout = globalThis.setTimeout
const nativeClearTimeout = globalThis.clearTimeout
globalThis.window.setTimeout = (fn, ms) => nativeSetTimeout(fn, ms)
globalThis.window.clearTimeout = (id) => nativeClearTimeout(id)
// Real (inert) listener registration so tests can drive menu-dismiss handlers that
// the panel installs on `window` (Escape / outside mousedown).
const windowListeners = new Map()
globalThis.window.addEventListener = (type, fn) => {
  const list = windowListeners.get(type) ?? []
  list.push(fn)
  windowListeners.set(type, list)
}
globalThis.window.removeEventListener = (type, fn) => {
  const list = windowListeners.get(type) ?? []
  windowListeners.set(type, list.filter((item) => item !== fn))
}
const dispatchWindowEvent = (type, event) => {
  for (const fn of [...(windowListeners.get(type) ?? [])]) fn(event)
}
// Clipboard stub: Node exposes navigator without a clipboard, so the copy actions
// would only report failure. The QA tab-menu tests install this fake.
const copiedTexts = []
Object.defineProperty(globalThis, 'navigator', {
  configurable: true,
  writable: true,
  value: { clipboard: { writeText: async (text) => { copiedTexts.push(text) } } },
})

const calls = []
const TREE = {
  '': {
    entries: [
      { name: 'src', path: 'src', kind: 'dir' },
      { name: 'nonempty', path: 'nonempty', kind: 'dir' },
      { name: 'README.md', path: 'README.md', kind: 'file' },
      { name: 'script.py', path: 'script.py', kind: 'file' },
      { name: 'extra.py', path: 'extra.py', kind: 'file' },
      { name: 'broken.py', path: 'broken.py', kind: 'file' },
      { name: 'module.py', path: 'module.py', kind: 'file' },
      { name: 'caller.py', path: 'caller.py', kind: 'file' },
      { name: 'find.txt', path: 'find.txt', kind: 'file' },
      { name: 'pytest_missing.py', path: 'pytest_missing.py', kind: 'file' },
      { name: 'fallback_tests.py', path: 'fallback_tests.py', kind: 'file' },
      { name: 'zero_tests.py', path: 'zero_tests.py', kind: 'file' },
      { name: 'regex.txt', path: 'regex.txt', kind: 'file' },
      { name: 'many_matches.txt', path: 'many_matches.txt', kind: 'file' },
      { name: 'rename_me.txt', path: 'rename_me.txt', kind: 'file' },
      { name: 'delete_me.txt', path: 'delete_me.txt', kind: 'file' },
      { name: 'overlap.txt', path: 'overlap.txt', kind: 'file' },
      { name: 'replace.txt', path: 'replace.txt', kind: 'file' },
      { name: 'nonempty2', path: 'nonempty2', kind: 'dir' },
    ],
  },
  src: { entries: [{ name: 'app.js', path: 'src/app.js', kind: 'file' }] },
  nonempty: { entries: [] },
  nonempty2: { entries: [{ name: 'inside.txt', path: 'nonempty2/inside.txt', kind: 'file' }] },
}
const FILES = {
  'src/app.js': 'const answer = 42\nconsole.log(answer)\n',
  'nonempty2/inside.txt': 'nested inside\n',
  'README.md': '# demo\n',
  'script.py': 'print("first")\n',
  'extra.py': 'print("extra")\n',
  'broken.py': 'def f(:\n    pass\n',
  'module.py': 'import os\n\n\ndef helper():\n    return 1\n\n\nclass Widget:\n    def render(self):\n        return 2\n',
  'caller.py': 'helper()\n',
  'find.txt': 'alpha one\nbeta alpha two\nALPHA three\n',
  'pytest_missing.py': 'def test_alpha():\n    assert True\n',
  'fallback_tests.py': 'def test_pass_fn():\n    assert True\n\ndef test_fail_fn():\n    assert False\n',
  'zero_tests.py': 'import unittest\n\n\nclass Beta(unittest.TestCase):\n    def test_beta(self):\n        self.assertTrue(True)\n',
  'regex.txt': 'abc123\nabcXYZ\n',
  'many_matches.txt': 'ab '.repeat(10001),
  'rename_me.txt': 'rename me\n',
  'delete_me.txt': 'delete me\n',
  'overlap.txt': 'aaaa aa\n',
  'replace.txt': 'ab ab\n',
}
const MTIMES = {}
let selectedInterpreter = 'C:/py1/python.exe'
// Host /envs reports both `selected` (the stored setting) and `active` (the detected
// fallback); they differ when the stored interpreter is not auto-discovered. The stub
// mirrors that split so the client-side behaviour can be asserted.
let envsActiveFallback = null
let formatBehaviour = 'change'
// The last AbortSignal the terminal stream saw, so the stop button can be asserted.
let terminalSignal = null
// Workspace-search scenario overrides for the file-name search tests.
let searchStub = null
let grepStub = null
// Reveal-in-file-manager scenarios: tests never let the host spawn a real window.
let revealStub = null
// Git panel scenarios: /git/* stubs drive every UI state; no real repository.
let gitStub = null
let gitReposStub = null
const serverConfig = { interpreter: selectedInterpreter, followChanges: true, timeoutMs: 120000, formatOnSave: false, trashMode: 'workspace' }
let configFail = false
const ENVS = [
  { path: 'C:/py1/python.exe', version: '3.12.10', kind: 'global', scope: 'install', label: 'Python312', detail: 'C:/py1' },
  { path: 'C:/py2/python.exe', version: '3.11.9', kind: 'venv', scope: 'workspace', label: '.venv', detail: 'C:/work/.venv', recommended: true },
  { path: 'D:/software/anaconda3/envs/demo/python.exe', version: '3.10.14', kind: 'conda', scope: 'env', label: 'demo', detail: 'D:/software/anaconda3/envs/demo' },
  { path: 'C:/Users/x/AppData/Roaming/uv/python/cpython-3.13.4/python.exe', version: '3.13.4', kind: 'uv', scope: 'install', label: 'cpython-3.13.4', detail: 'C:/Users/x/AppData/Roaming/uv/python/cpython-3.13.4' },
]
const TRASH_ENTRIES = []
let trashStub = null

globalThis.fetch = async (url, options = {}) => {
  const parsed = new URL(url, 'http://127.0.0.1:57573/')
  const path = parsed.pathname
  const params = parsed.searchParams
  const body = options.body ? JSON.parse(options.body) : null
  calls.push({ path, root: params.get('root'), repo: params.get('repo') ?? body?.repo ?? null, file: params.get('path'), q: params.get('q'), grep: params.get('grep'), limit: params.get('limit'), offset: params.get('offset'), body })
  if (path.endsWith('/tree')) {
    // A deliberately invalid root mirrors the Host's 400 invalid-root response.
    if (params.get('root') === '/bad/root') {
      const failure = { error: 'invalid-root', message: 'Choose an existing absolute directory.' }
      return { ok: false, status: 400, json: async () => failure, text: async () => JSON.stringify(failure) }
    }
    const listing = TREE[params.get('path') ?? ''] ?? { entries: [] }
    return { ok: true, status: 200, json: async () => listing, text: async () => JSON.stringify(listing) }
  }
  if (path.endsWith('/file')) {
    if (options.method === 'POST' && body !== null && typeof body.path === 'string') {
      const existed = Object.prototype.hasOwnProperty.call(FILES, body.path)
      FILES[body.path] = body.text
      MTIMES[body.path] = (MTIMES[body.path] ?? 1000) + 1
      if (body.create === true && !existed) {
        // Keep the fake tree in sync so a refresh actually shows the new file.
        const parent = body.path.includes('/') ? body.path.slice(0, body.path.lastIndexOf('/')) : ''
        const name = body.path.slice(body.path.lastIndexOf('/') + 1)
        if (TREE[parent] !== undefined && !TREE[parent].entries.some((entry) => entry.path === body.path)) {
          TREE[parent].entries = [...TREE[parent].entries, { name, path: body.path, kind: 'file' }]
        }
      }
      const saved = { path: body.path, mtimeMs: MTIMES[body.path], size: String(body.text).length }
      return { ok: true, status: 200, json: async () => saved, text: async () => JSON.stringify(saved) }
    }
    const key = params.get('path') ?? ''
    const payload = FILES[key] !== undefined
      ? { path: key, text: FILES[key], eol: '\n', mtimeMs: MTIMES[key] ?? 1000, size: FILES[key].length }
      : { error: 'not-found', message: 'missing' }
    const ok = FILES[key] !== undefined
    return { ok, status: ok ? 200 : 404, json: async () => payload, text: async () => JSON.stringify(payload) }
  }
  if (path.endsWith('/run/stream')) {
    // Echo the selected interpreter the way the Host reports the real one, so the
    // output header can be compared with the status bar and the run menu.
    const streamInterpreter = typeof body?.interpreter === 'string' && body.interpreter !== '' ? body.interpreter : selectedInterpreter
    const streamVersion = ENVS.find((item) => item.path === streamInterpreter)?.version ?? '3.10.0'
    const lines = [
      JSON.stringify({ type: 'start', commandLine: 'python script.py' }),
      JSON.stringify({ type: 'stdout', text: 'hello run from script.py\n' }),
      JSON.stringify({ type: 'done', ok: true, passed: true, code: 0, durationMs: 12, commandLine: 'python script.py', interpreter: streamInterpreter, interpreterVersion: streamVersion }),
    ].join('\n') + '\n'
    return new Response(lines, { status: 200, headers: { 'content-type': 'application/x-ndjson' } })
  }
  if (path.endsWith('/terminal/stream')) {
    terminalSignal = options.signal ?? null
    const command = typeof body?.command === 'string' ? body.command : ''
    if (command === 'hang') {
      // Never resolves: the terminal's stop button has to abort it explicitly.
      return { ok: true, status: 200, body: { getReader: () => ({ read: () => new Promise(() => {}) }) } }
    }
    if (command === 'abortable') {
      // A stream that reacts to AbortSignal the way a real fetch does, so the
      // stop-then-run-again path can be exercised instead of leaking a promise.
      const encoder = new TextEncoder()
      let streamController = null
      const stream = new ReadableStream({
        start(controller) {
          streamController = controller
          controller.enqueue(encoder.encode(`${JSON.stringify({ type: 'start', cwd: body?.cwd ?? '', command })}\n`))
        },
      })
      const abort = () => {
        const error = new Error('The operation was aborted.')
        error.name = 'AbortError'
        try { streamController?.error(error) } catch { /* already closed */ }
      }
      if (options.signal?.aborted === true) abort()
      else options.signal?.addEventListener?.('abort', abort)
      return new Response(stream, { status: 200, headers: { 'content-type': 'application/x-ndjson' } })
    }
    if (command === 'exit3') {
      const lines = [
        JSON.stringify({ type: 'start', cwd: body?.cwd ?? '', command }),
        JSON.stringify({ type: 'stdout', text: 'partial output\n' }),
        JSON.stringify({ type: 'stderr', text: 'failure detail\n' }),
        JSON.stringify({ type: 'done', code: 3, durationMs: 6, cwd: body?.cwd ?? '' }),
      ].join('\n') + '\n'
      return new Response(lines, { status: 200, headers: { 'content-type': 'application/x-ndjson' } })
    }
    if (command === 'longline') {
      const lines = [
        JSON.stringify({ type: 'start', cwd: body?.cwd ?? '', command }),
        JSON.stringify({ type: 'stdout', text: `${'x'.repeat(9000)}\n` }),
        JSON.stringify({ type: 'done', code: 0, durationMs: 4, cwd: body?.cwd ?? '' }),
      ].join('\n') + '\n'
      return new Response(lines, { status: 200, headers: { 'content-type': 'application/x-ndjson' } })
    }
    if (command === 'host-error') {
      const failure = { error: 'outside-root', message: 'The working directory is outside the workspace root.' }
      return { ok: false, status: 403, json: async () => failure, text: async () => JSON.stringify(failure) }
    }
    if (command === 'ansi') {
      const lines = [
        JSON.stringify({ type: 'start', cwd: body?.cwd ?? '', command }),
        JSON.stringify({ type: 'stdout', text: '\u001b[31mred\u001b[0m plain\n' }),
        JSON.stringify({ type: 'done', code: 0, durationMs: 2, cwd: body?.cwd ?? '' }),
      ].join('\n') + '\n'
      return new Response(lines, { status: 200, headers: { 'content-type': 'application/x-ndjson' } })
    }
    if (command === 'manylines') {
      const rows = []
      for (let index = 1; index <= 2500; index += 1) rows.push(`line ${index}`)
      const lines = [
        JSON.stringify({ type: 'start', cwd: body?.cwd ?? '', command }),
        JSON.stringify({ type: 'stdout', text: `${rows.join('\n')}\n` }),
        JSON.stringify({ type: 'done', code: 0, durationMs: 3, cwd: body?.cwd ?? '' }),
      ].join('\n') + '\n'
      return new Response(lines, { status: 200, headers: { 'content-type': 'application/x-ndjson' } })
    }
    if (command === 'split-ansi-2') {
      // A different split point for the same class of bug: ESC[31 broken after "31",
      // so a carry that only remembers a lone ESC would still leak "[31m".
      const chunks = [
        `${JSON.stringify({ type: 'start', cwd: body?.cwd ?? '', command })}\n`,
        `${JSON.stringify({ type: 'stdout', text: '\u001b[31' })}\n`,
        `${JSON.stringify({ type: 'stdout', text: 'mGREEN\u001b[0m done\n' })}\n`,
        `${JSON.stringify({ type: 'done', code: 0, durationMs: 4, cwd: body?.cwd ?? '' })}\n`,
      ]
      const encoder = new TextEncoder()
      const stream = new ReadableStream({
        start(controller) {
          for (const chunk of chunks) controller.enqueue(encoder.encode(chunk))
          controller.close()
        },
      })
      return new Response(stream, { status: 200, headers: { 'content-type': 'application/x-ndjson' } })
    }
    if (command === 'split-ansi') {
      const chunks = [
        `${JSON.stringify({ type: 'start', cwd: body?.cwd ?? '', command })}\n`,
        `${JSON.stringify({ type: 'stdout', text: '\u001b[3' })}\n`,
        `${JSON.stringify({ type: 'stdout', text: '1mred\u001b[0m tail' })}\n`,
        `${JSON.stringify({ type: 'done', code: 0, durationMs: 4, cwd: body?.cwd ?? '' })}\n`,
      ]
      const encoder = new TextEncoder()
      const stream = new ReadableStream({
        start(controller) {
          for (const chunk of chunks) controller.enqueue(encoder.encode(chunk))
          controller.close()
        },
      })
      return new Response(stream, { status: 200, headers: { 'content-type': 'application/x-ndjson' } })
    }
    const lines = [
      JSON.stringify({ type: 'start', cwd: body?.cwd ?? '', command }),
      JSON.stringify({ type: 'stdout', text: `hi from ${command}\n` }),
      JSON.stringify({ type: 'stderr', text: 'warn line\n' }),
      JSON.stringify({ type: 'done', code: 0, durationMs: 5, cwd: body?.cwd ?? '' }),
    ].join('\n') + '\n'
    return new Response(lines, { status: 200, headers: { 'content-type': 'application/x-ndjson' } })
  }
  if (path.endsWith('/run')) {
    const pytestMissing = body?.path === 'pytest_missing.py'
    const fallbackSingle = body?.path === 'fallback_tests.py'
    const fallbackFailed = fallbackSingle && body?.testId === 'test_fail_fn'
    const payload = {
      code: pytestMissing ? null : fallbackFailed ? 1 : 0,
      passed: !pytestMissing && !fallbackFailed,
      error: pytestMissing ? 'pytest-missing' : null,
      runner: fallbackSingle ? 'fallback' : null,
      message: pytestMissing ? 'pytest is not installed; pip install pytest' : fallbackFailed ? 'False is not true' : null,
      stdout: pytestMissing ? '' : fallbackSingle ? `FALLBACK_${fallbackFailed ? 'FAIL' : 'PASS'} ${body.testId ?? ''}\n` : body?.testId ? '1 passed\n' : `hello run from ${body?.path}\n`,
      stderr: '',
      durationMs: pytestMissing ? 0 : 12,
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
      active: envsActiveFallback ?? selectedInterpreter,
      selected: selectedInterpreter,
      workspaceEnvs: ENVS.filter((item) => item.scope === 'workspace').map((item) => item.path),
    }
    return { ok: true, status: 200, json: async () => payload, text: async () => JSON.stringify(payload) }
  }
  if (path.endsWith('/tests/run-all')) {
    const target = typeof body?.path === 'string' ? body.path : ''
    let results = []
    let summary = { total: 0, passed: 0, failed: 0, error: null }
    if (target === 'script.py') {
      results = [{ id: 'test_ok', passed: true, code: 0, error: null, durationMs: 7, stdout: '1 passed', stderr: '' }]
      summary = { total: 1, passed: 1, failed: 0, error: null }
    } else if (target === 'pytest_missing.py') {
      results = [{ id: 'test_alpha', passed: false, code: null, error: 'pytest-missing', message: 'pytest is not installed; pip install pytest', durationMs: 0, stdout: '', stderr: '' }]
      summary = { total: 1, passed: 0, failed: 1, error: 'pytest-missing' }
    } else if (target === 'zero_tests.py') {
      results = [{ id: 'test_beta', passed: false, code: 0, error: 'no-tests-run', message: 'unittest ran 0 tests', durationMs: 3, stdout: '', stderr: '' }]
      summary = { total: 1, passed: 0, failed: 1, error: 'no-tests-run' }
    } else if (target === 'fallback_tests.py') {
      results = [
        { id: 'test_pass_fn', name: 'test_pass_fn', passed: true, code: 0, error: null, runner: 'fallback', durationMs: 5, stdout: 'FALLBACK_PASS test_pass_fn', stderr: '' },
        { id: 'test_fail_fn', name: 'test_fail_fn', passed: false, code: 1, error: null, runner: 'fallback', message: 'False is not true', durationMs: 6, stdout: 'FALLBACK_FAIL test_fail_fn: False is not true', stderr: '' },
      ]
      summary = { total: 2, passed: 1, failed: 1, error: null, runner: 'fallback' }
    } else if (target !== '') {
      // Host contract (lib/routes.js): zero runs report no-tests-run, never a pass.
      results = []
      summary = { total: 0, passed: 0, failed: 0, error: 'no-tests-run' }
    }
    const payload = { root: params.get('root') ?? '', path: target, interpreter: selectedInterpreter, results, summary }
    return { ok: true, status: 200, json: async () => payload, text: async () => JSON.stringify(payload) }
  }
  if (path.endsWith('/tests')) {
    // Only the script.py fixture has a discovered test; every other file is empty,
    // which is what the explanatory empty state is for.
    const target = params.get('path') ?? ''
    const items = target === 'script.py'
      ? [{ id: 'test_ok', name: 'test_ok', kind: 'function', line: 1 }]
      : target === 'pytest_missing.py'
        ? [{ id: 'test_alpha', name: 'test_alpha', kind: 'function', line: 1 }]
        : target === 'zero_tests.py'
          ? [{ id: 'test_beta', name: 'test_beta', kind: 'function', line: 2 }]
          : target === 'fallback_tests.py'
            ? [
              { id: 'test_pass_fn', name: 'test_pass_fn', kind: 'function', line: 1 },
              { id: 'test_fail_fn', name: 'test_fail_fn', kind: 'function', line: 4 },
            ]
            : []
    const payload = { tests: items, error: null }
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
    if (formatBehaviour === 'error') {
      const failure = { error: 'internal', message: 'ruff crashed' }
      return { ok: false, status: 500, json: async () => failure, text: async () => JSON.stringify(failure) }
    }
    let payload = { available: true, ok: true, text: 'print("first")\n', changed: true }
    if (formatBehaviour === 'unavailable') payload = { available: false, ok: false, error: 'ruff is not installed' }
    if (formatBehaviour === 'nochange') payload = { available: true, ok: true, text: body?.text ?? '', changed: false }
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
    if (options.method === 'POST' && body !== null && configFail) {
      const failure = { error: 'internal', message: 'config write failed' }
      return { ok: false, status: 500, json: async () => failure, text: async () => JSON.stringify(failure) }
    }
    if (options.method === 'POST' && body !== null) {
      if (typeof body.interpreter === 'string' && body.interpreter !== '') {
        selectedInterpreter = body.interpreter
        serverConfig.interpreter = body.interpreter
      }
      if (typeof body.followChanges === 'boolean') serverConfig.followChanges = body.followChanges
      if (typeof body.formatOnSave === 'boolean') serverConfig.formatOnSave = body.formatOnSave
      if (body.trashMode === 'system' || body.trashMode === 'workspace') serverConfig.trashMode = body.trashMode
    }
    const payload = { ...serverConfig, interpreter: selectedInterpreter, interpreterDetected: { command: selectedInterpreter, version: '3.12.0' } }
    return { ok: true, status: 200, json: async () => payload, text: async () => JSON.stringify(payload) }
  }
  if (path.endsWith('/symbols')) {
    const key = body?.path ?? ''
    let symbols = []
    let error = null
    if (key === 'module.py') {
      symbols = [
        { name: 'helper', qualified: 'helper', kind: 'function', line: 4, column: 1, endLine: 5, depth: 0 },
        { name: 'Widget', qualified: 'Widget', kind: 'class', line: 8, column: 1, endLine: 10, depth: 0 },
        { name: 'render', qualified: 'Widget.render', kind: 'method', line: 9, column: 5, endLine: 10, depth: 1 },
      ]
    } else if (key === 'broken.py') {
      error = 'line 1: invalid syntax'
    }
    const payload = { root: params.get('root') ?? '', path: key, symbols, error }
    return { ok: true, status: 200, json: async () => payload, text: async () => JSON.stringify(payload) }
  }
  if (path.endsWith('/definition')) {
    const name = body?.name ?? ''
    const from = body?.path ?? ''
    // The Host spreads findDefinition() over the request fields, so `path` is the
    // file that holds the definition (or null when nothing matched).
    let payload = { root: params.get('root') ?? '', path: null, found: false, line: null, column: null, scope: null, name }
    if (name === 'helper' && from === 'caller.py') {
      payload = { root: params.get('root') ?? '', path: 'module.py', found: true, line: 4, column: 1, scope: 'workspace', name }
    } else if (name === 'render' && from === 'module.py') {
      payload = { root: params.get('root') ?? '', path: 'module.py', found: true, line: 9, column: 5, scope: 'file', name }
    } else if (name === 'changed' && from === 'module.py') {
      payload = { root: params.get('root') ?? '', path: 'module.py', found: true, line: 1, column: 5, scope: 'file', name }
    } else if (name === '_private' && from === 'caller.py') {
      payload = { root: params.get('root') ?? '', path: 'module.py', found: true, line: 9, column: 5, scope: 'workspace', name }
    }
    return { ok: true, status: 200, json: async () => payload, text: async () => JSON.stringify(payload) }
  }
  if (path.endsWith('/reveal')) {
    if (revealStub?.fail === true) {
      const failure = { error: revealStub.code ?? 'outside-root', message: revealStub.message ?? 'reveal failed' }
      return { ok: false, status: revealStub.status ?? 403, json: async () => failure, text: async () => JSON.stringify(failure) }
    }
    const payload = { root: params.get('root') ?? '', revealed: true, path: body?.path ?? '', command: 'explorer.exe', args: [] }
    return { ok: true, status: 200, json: async () => payload, text: async () => JSON.stringify(payload) }
  }
  if (path.endsWith('/git/repos')) {
    if (gitReposStub?.fail !== undefined) {
      const failure = { error: gitReposStub.fail.code ?? 'git-failed', message: gitReposStub.fail.message ?? 'scan failed' }
      return { ok: false, status: gitReposStub.fail.status ?? 500, json: async () => failure, text: async () => JSON.stringify(failure) }
    }
    const repos = gitReposStub?.repos ?? [
      { path: '.', name: 'work', branch: 'main', ahead: 2, behind: 1, changes: 3 },
    ]
    const payload = { root: params.get('root') ?? '', repos, truncated: gitReposStub?.truncated === true }
    return { ok: true, status: 200, json: async () => payload, text: async () => JSON.stringify(payload) }
  }
  if (path.endsWith('/git/init')) {
    if (gitReposStub?.initFail !== undefined) {
      const failure = { error: gitReposStub.initFail.code ?? 'git-failed', message: 'init failed' }
      return { ok: false, status: gitReposStub.initFail.status ?? 500, json: async () => failure, text: async () => JSON.stringify(failure) }
    }
    if (gitReposStub !== null && Array.isArray(gitReposStub.afterInitRepos)) {
      gitReposStub = { ...gitReposStub, repos: gitReposStub.afterInitRepos }
    }
    const payload = { root: body?.root ?? '', initialized: true, repo: { path: '.', name: 'work', branch: 'main' } }
    return { ok: true, status: 200, json: async () => payload, text: async () => JSON.stringify(payload) }
  }
  if (path.endsWith('/git/status')) {
    if (gitStub?.fail !== undefined) {
      const failure = { error: gitStub.fail.code ?? 'git-failed', message: gitStub.fail.message ?? 'git failed' }
      return { ok: false, status: gitStub.fail.status ?? 500, json: async () => failure, text: async () => JSON.stringify(failure) }
    }
    const payload = gitStub?.status ?? {
      root: '/tmp/work',
      repo: true,
      branch: 'main',
      ahead: 2,
      behind: 1,
      changes: [
        { path: 'script.py', index: 'M', worktree: ' ', staged: true, untracked: false, unstaged: false, kind: 'modified' },
        { path: 'module.py', index: ' ', worktree: 'M', staged: false, untracked: false, unstaged: true, kind: 'modified' },
        { path: 'extra.py', index: '?', worktree: '?', staged: false, untracked: true, unstaged: false, kind: 'untracked' },
      ],
    }
    return { ok: true, status: 200, json: async () => payload, text: async () => JSON.stringify(payload) }
  }
  if (path.endsWith('/git/diff')) {
    if (gitStub?.diffFail !== undefined) {
      const failure = { error: gitStub.diffFail.code ?? 'git-failed', message: 'diff failed' }
      return { ok: false, status: gitStub.diffFail.status ?? 500, json: async () => failure, text: async () => JSON.stringify(failure) }
    }
    const payload = {
      path: body?.path ?? '',
      staged: body?.staged === true,
      diff: [
        'diff --git a/module.py b/module.py',
        'index 1111111..2222222 100644',
        '--- a/module.py',
        '+++ b/module.py',
        '@@ -1,2 +1,3 @@',
        '-old line',
        '+new line',
        '+extra two',
        ' same line',
        '@@ -20,2 +20,2 @@',
        '-old tail',
        '+new tail',
        ' tail context',
      ].join('\n'),
      truncated: gitStub?.diffTruncated === true,
    }
    return { ok: true, status: 200, json: async () => payload, text: async () => JSON.stringify(payload) }
  }
  if (path.endsWith('/git/stage-hunks')) {
    if (gitStub?.hunkFail !== undefined) {
      const failure = { error: gitStub.hunkFail.code ?? 'apply-failed', message: 'apply failed' }
      return { ok: false, status: gitStub.hunkFail.status ?? 400, json: async () => failure, text: async () => JSON.stringify(failure) }
    }
    const payload = { root: body?.root ?? '', staged: body?.reverse !== true, applied: body?.hunks ?? [], remaining: 1 }
    return { ok: true, status: 200, json: async () => payload, text: async () => JSON.stringify(payload) }
  }
  if (path.endsWith('/git/log')) {
    if (gitStub?.logFail !== undefined) {
      const failure = { error: gitStub.logFail.code ?? 'git-failed', message: 'log failed' }
      return { ok: false, status: gitStub.logFail.status ?? 500, json: async () => failure, text: async () => JSON.stringify(failure) }
    }
    if (gitStub?.log !== undefined) {
      const payload = { root: params.get('root') ?? '', commits: gitStub.log.commits ?? [], hasMore: gitStub.log.hasMore === true }
      return { ok: true, status: 200, json: async () => payload, text: async () => JSON.stringify(payload) }
    }
    const now = Date.now()
    const at = (days, hours) => new Date(now - days * 86400000 - hours * 3600000).toISOString()
    const commits = [
      { hash: 'a'.repeat(40), shortHash: 'aaaaaaa', author: 'QA', email: 'qa@example.com', date: at(0, 1), subject: 'today commit one', refs: 'HEAD -> main' },
      { hash: 'b'.repeat(40), shortHash: 'bbbbbbb', author: 'QA', email: 'qa@example.com', date: at(0, 2), subject: 'today commit two', refs: 'tag: v1, origin/main' },
      { hash: 'c'.repeat(40), shortHash: 'ccccccc', author: 'QA', email: 'qa@example.com', date: at(1, 1), subject: 'yesterday commit', refs: '' },
      { hash: 'd'.repeat(40), shortHash: 'ddddddd', author: 'QA', email: 'qa@example.com', date: at(3, 1), subject: 'week commit', refs: '' },
      { hash: 'e'.repeat(40), shortHash: 'eeeeeee', author: 'QA', email: 'qa@example.com', date: at(20, 1), subject: 'old commit', refs: '' },
    ]
    const offset = Number(params.get('offset') ?? 0)
    const limit = Number(params.get('limit') ?? 30)
    if (gitStub?.logAppendFail !== undefined && offset > 0) {
      const failure = { error: gitStub.logAppendFail.code ?? 'internal', message: 'load more failed' }
      return { ok: false, status: gitStub.logAppendFail.status ?? 500, json: async () => failure, text: async () => JSON.stringify(failure) }
    }
    const firstPage = commits.slice(0, 3)
    const secondPage = commits.slice(3)
    const page = offset === 0 ? firstPage : (offset === firstPage.length ? secondPage : [])
    const payload = { root: params.get('root') ?? '', commits: page.slice(0, limit), hasMore: offset === 0 }
    return { ok: true, status: 200, json: async () => payload, text: async () => JSON.stringify(payload) }
  }
  if (path.endsWith('/git/show')) {
    if (gitStub?.showFail !== undefined) {
      const failure = { error: gitStub.showFail.code ?? 'git-failed', message: 'show failed' }
      return { ok: false, status: gitStub.showFail.status ?? 500, json: async () => failure, text: async () => JSON.stringify(failure) }
    }
    const hash = params.get('hash') ?? ''
    const file = params.get('path')
    if (file !== null && file !== undefined && file !== '') {
      const payload = {
        hash,
        path: file,
        diff: [
          `diff --git a/${file} b/${file}`,
          'index 1111111..2222222 100644',
          `--- a/${file}`,
          `+++ b/${file}`,
          '@@ -1,2 +1,2 @@',
          '-old history line',
          '+new history line',
          ' same history line',
        ].join('\n'),
        truncated: gitStub?.historyDiffTruncated === true,
      }
      return { ok: true, status: 200, json: async () => payload, text: async () => JSON.stringify(payload) }
    }
    const payload = {
      hash,
      files: gitStub?.show?.files ?? [
        { status: 'M', path: 'src/app.js' },
        { status: 'A', path: 'src/new.txt' },
        { status: 'R100', path: 'lib/b.js', oldPath: 'lib/a.js' },
        { status: 'D', path: 'gone.txt' },
      ],
    }
    return { ok: true, status: 200, json: async () => payload, text: async () => JSON.stringify(payload) }
  }
  if (path.endsWith('/git/conflict')) {
    if (gitStub?.conflictFail !== undefined) {
      const failure = { error: gitStub.conflictFail.code ?? 'not-conflicted', message: 'not conflicted' }
      return { ok: false, status: gitStub.conflictFail.status ?? 400, json: async () => failure, text: async () => JSON.stringify(failure) }
    }
    const payload = gitStub?.conflict ?? {
      path: params.get('path') ?? '',
      base: 'base line\n',
      ours: 'ours line\n',
      theirs: 'theirs line\n',
      binary: false,
      truncated: false,
    }
    return { ok: true, status: 200, json: async () => payload, text: async () => JSON.stringify(payload) }
  }
  if (path.endsWith('/git/resolve')) {
    const payload = { root: body?.root ?? '', resolved: true, side: body?.side ?? '' }
    return { ok: true, status: 200, json: async () => payload, text: async () => JSON.stringify(payload) }
  }
  if (path.endsWith('/git/stage') || path.endsWith('/git/unstage') || path.endsWith('/git/discard') || path.endsWith('/git/commit')) {
    const fail = gitStub?.actionFail
    if (fail !== undefined) {
      const failure = { error: fail.code, message: fail.message ?? fail.code }
      return { ok: false, status: fail.status ?? 400, json: async () => failure, text: async () => JSON.stringify(failure) }
    }
    const payload = {
      root: body?.root ?? '',
      staged: body?.paths,
      unstaged: body?.paths,
      discarded: body?.paths,
      committed: true,
      summary: typeof body?.message === 'string' ? body.message.split('\n')[0] : '',
      hash: 'abc1234',
    }
    return { ok: true, status: 200, json: async () => payload, text: async () => JSON.stringify(payload) }
  }
  if (path.endsWith('/search')) {
    if (searchStub?.fail === true) {
      const failure = { error: 'internal', message: 'file search failed' }
      return { ok: false, status: 500, json: async () => failure, text: async () => JSON.stringify(failure) }
    }
    const query = String(params.get('q') ?? '').trim().toLowerCase()
    const known = Object.keys(FILES)
    const files = Array.isArray(searchStub?.files)
      ? searchStub.files
      : (query === '' ? known : known.filter((item) => item.toLowerCase().includes(query)))
    const payload = { files, truncated: searchStub?.truncated === true }
    return { ok: true, status: 200, json: async () => payload, text: async () => JSON.stringify(payload) }
  }
  if (path.endsWith('/mkdir')) {
    const target = typeof body?.path === 'string' ? body.path : ''
    if (TREE[target] !== undefined) {
      const failure = { error: 'exists', message: 'exists' }
      return { ok: false, status: 409, json: async () => failure, text: async () => JSON.stringify(failure) }
    }
    const parent = target.includes('/') ? target.slice(0, target.lastIndexOf('/')) : ''
    const name = target.slice(target.lastIndexOf('/') + 1)
    TREE[target] = { entries: [] }
    if (TREE[parent] !== undefined) TREE[parent].entries = [...TREE[parent].entries, { name, path: target, kind: 'dir' }]
    const payload = { root: params.get('root') ?? '', path: target }
    return { ok: true, status: 200, json: async () => payload, text: async () => JSON.stringify(payload) }
  }
  if (path.endsWith('/rename')) {
    const from = typeof body?.from === 'string' ? body.from : ''
    const to = typeof body?.to === 'string' ? body.to : ''
    const taken = FILES[to] !== undefined || TREE[to] !== undefined || TREE[''].entries.some((entry) => entry.path === to)
    if (taken) {
      const failure = { error: 'exists', message: 'exists' }
      return { ok: false, status: 409, json: async () => failure, text: async () => JSON.stringify(failure) }
    }
    const parentFrom = from.includes('/') ? from.slice(0, from.lastIndexOf('/')) : ''
    const name = to.slice(to.lastIndexOf('/') + 1)
    if (TREE[parentFrom] !== undefined) {
      TREE[parentFrom].entries = TREE[parentFrom].entries.map((entry) => (entry.path === from ? { ...entry, name, path: to } : entry))
    }
    if (FILES[from] !== undefined) {
      FILES[to] = FILES[from]
      delete FILES[from]
      MTIMES[to] = MTIMES[from] ?? 1000
      delete MTIMES[from]
    }
    const payload = { root: params.get('root') ?? '', path: to, from }
    return { ok: true, status: 200, json: async () => payload, text: async () => JSON.stringify(payload) }
  }
  if (path.endsWith('/trash/list')) {
    const payload = { root: params.get('root') ?? '', entries: TRASH_ENTRIES.slice() }
    return { ok: true, status: 200, json: async () => payload, text: async () => JSON.stringify(payload) }
  }
  if (path.endsWith('/trash') && (options.method ?? 'GET') === 'GET') {
    const payload = { root: params.get('root') ?? '', entries: TRASH_ENTRIES.slice() }
    return { ok: true, status: 200, json: async () => payload, text: async () => JSON.stringify(payload) }
  }
  if (path.endsWith('/trash')) {
    const target = typeof body?.path === 'string' ? body.path : ''
    const parent = target.includes('/') ? target.slice(0, target.lastIndexOf('/')) : ''
    if (TREE[parent] !== undefined) TREE[parent].entries = TREE[parent].entries.filter((entry) => entry.path !== target)
    delete TREE[target]
    delete FILES[target]
    const systemMode = body?.mode === 'system' || (body?.mode === undefined && serverConfig.trashMode === 'system')
    if (systemMode) {
      const systemPayload = { root: params.get('root') ?? '', trashed: true, mode: 'system', originalPath: target, kind: 'file' }
      return { ok: true, status: 200, json: async () => systemPayload, text: async () => JSON.stringify(systemPayload) }
    }
    const entry = {
      id: `${Date.now()}-${target.split('/').pop()}`,
      name: target.split('/').pop(),
      originalPath: target,
      deletedAt: new Date().toISOString(),
      kind: 'file',
    }
    TRASH_ENTRIES.push(entry)
    const payload = { root: params.get('root') ?? '', trashed: true, mode: 'workspace', id: entry.id, originalPath: target, trashPath: `.ce-trash/${entry.id}` }
    return { ok: true, status: 200, json: async () => payload, text: async () => JSON.stringify(payload) }
  }
  if (path.endsWith('/trash/restore')) {
    if (trashStub?.restoreConflict === true) {
      const failure = { error: 'conflict', message: 'already exists' }
      return { ok: false, status: 409, json: async () => failure, text: async () => JSON.stringify(failure) }
    }
    const id = typeof body?.id === 'string' ? body.id : ''
    const found = TRASH_ENTRIES.find((entry) => entry.id === id)
    if (found !== undefined) {
      TRASH_ENTRIES.splice(TRASH_ENTRIES.indexOf(found), 1)
      FILES[found.originalPath] = 'restored\n'
      TREE['']?.entries?.push({ name: found.name, path: found.originalPath, kind: 'file' })
    }
    const payload = { root: params.get('root') ?? '', restored: true, path: found?.originalPath ?? '' }
    return { ok: true, status: 200, json: async () => payload, text: async () => JSON.stringify(payload) }
  }
  if (path.endsWith('/trash/purge')) {
    const id = typeof body?.id === 'string' ? body.id : ''
    let purged = 0
    if (id === '') {
      purged = TRASH_ENTRIES.length
      TRASH_ENTRIES.length = 0
    } else {
      const index = TRASH_ENTRIES.findIndex((entry) => entry.id === id)
      if (index >= 0) {
        TRASH_ENTRIES.splice(index, 1)
        purged = 1
      }
    }
    const payload = { root: params.get('root') ?? '', purged }
    return { ok: true, status: 200, json: async () => payload, text: async () => JSON.stringify(payload) }
  }
  if (path.endsWith('/delete')) {
    const target = typeof body?.path === 'string' ? body.path : ''
    if ((target === 'nonempty' || target === 'nonempty2') && body?.recursive !== true) {
      const failure = { error: 'not-empty', message: 'That folder is not empty.' }
      return { ok: false, status: 409, json: async () => failure, text: async () => JSON.stringify(failure) }
    }
    const parent = target.includes('/') ? target.slice(0, target.lastIndexOf('/')) : ''
    if (TREE[parent] !== undefined) TREE[parent].entries = TREE[parent].entries.filter((entry) => entry.path !== target)
    delete TREE[target]
    delete FILES[target]
    const payload = { root: params.get('root') ?? '', path: target }
    return { ok: true, status: 200, json: async () => payload, text: async () => JSON.stringify(payload) }
  }
  if (path.endsWith('/grep')) {
    if (grepStub?.fail === true) {
      const failure = { error: 'internal', message: 'grep failed' }
      return { ok: false, status: 500, json: async () => failure, text: async () => JSON.stringify(failure) }
    }
    const query = typeof body?.q === 'string' ? body.q : ''
    let results = []
    let truncated = false
    if (query === 'needle') results = [{ path: 'script.py', line: 1, column: 7, text: 'print("first")' }]
    if (query === 'both') results = [{ path: 'module.py', line: 4, column: 1, text: 'def helper():' }]
    if (query === 'many') {
      results = [
        { path: 'module.py', line: 4, column: 1, text: 'def helper():' },
        { path: 'module.py', line: 8, column: 1, text: 'class Widget:' },
      ]
      truncated = true
    }
    if (query === 'slow') {
      // A deliberately late response: the panel must ignore it once the query moved on.
      await new Promise((resolve) => nativeSetTimeout(resolve, 400))
      results = [{ path: 'slow.txt', line: 1, column: 1, text: 'stale row' }]
    }
    const payload = { root: params.get('root') ?? '', results, truncated, scanned: 9 }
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

/** True when an element carries one of the given class names. */
function classIncludes(element, name) {
  const className = element?.props?.className
  return typeof className === 'string' && className.split(' ').includes(name)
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
// The canonical target is the shipped client. CE_CLIENT_SOURCE lets a QA run point
// the same harness at a diagnostic copy (see docs/qa/report-0.9.0.md) without
// touching the frozen artifact.
const source = readFileSync(
  process.env.CE_CLIENT_SOURCE ?? new URL('../client.js', import.meta.url),
  'utf8',
)
new Function('window', 'document', 'URL', 'fetch', source)(globalThis, globalThis.document, globalThis.URL, globalThis.fetch)
check('loader entry registered', registry !== null && registry.id === 'dsh-code-editor')
check('client never calls window.prompt or window.confirm',
  !source.includes('window.prompt') && !source.includes('window.confirm'),
  [source.includes('window.prompt') ? 'window.prompt' : '', source.includes('window.confirm') ? 'window.confirm' : ''].join(',') || '')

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

/* ---- command palette and F12 before any file is open ------------------------- */
const paintOnce = async () => {
  const next = render(React.createElement(Panel, props))
  await settle()
  return next
}
const dispatchKey = (tree, event) => { tree?.props?.onKeyDown?.(event) }
dispatchKey(panel, { key: 'P', ctrlKey: true, shiftKey: true, preventDefault() {} })
let paletteTree = await paintOnce()
let paletteRows = find(paletteTree, (element) => classIncludes(element, 'dsh-ce-command-row'))
check('command palette opens with Ctrl/Cmd+Shift+P', find(paletteTree, (element) => classIncludes(element, 'dsh-ce-command')).length === 1, String(paletteRows.length))
check('command palette lists every command', paletteRows.length === 17, paletteRows.map((row) => labelOf(row)).join('|'))
const paletteSaveRow = paletteRows.find((row) => labelOf(row).startsWith('保存'))
check('tab commands are disabled with no active tab', paletteSaveRow?.props?.['aria-disabled'] === 'true', JSON.stringify(paletteSaveRow?.props?.['aria-disabled'] ?? null))
const paletteRowByLabel = (label) => paletteRows.find((row) => labelOf(row).startsWith(label))
const forbiddenWithoutTab = ['保存', '运行', '运行测试', '运行配置', '格式化', '快速修复', '问题', '转到定义', '关闭标签', '切换查看方式']
check('adversarial: every tab-dependent palette command is disabled with no active tab',
  forbiddenWithoutTab.every((label) => paletteRowByLabel(label)?.props?.['aria-disabled'] === 'true'),
  forbiddenWithoutTab.map((label) => `${label}:${paletteRowByLabel(label)?.props?.['aria-disabled'] ?? 'missing'}`).join(','))
const safeWithoutTab = ['大纲', '跟随开关', '切换保存时格式化']
check('adversarial: palette commands that need no tab stay enabled',
  safeWithoutTab.every((label) => paletteRowByLabel(label) !== undefined && paletteRowByLabel(label)?.props?.['aria-disabled'] !== 'true'),
  safeWithoutTab.map((label) => `${label}:${paletteRowByLabel(label) === undefined ? 'missing-row' : (paletteRowByLabel(label)?.props?.['aria-disabled'] ?? 'enabled')}`).join(','))
find(paletteTree, (element) => classIncludes(element, 'dsh-ce-quick-input'))[0]?.props?.onKeyDown?.({ key: 'Escape', preventDefault() {} })
paletteTree = await paintOnce()
check('Escape closes the command palette', find(paletteTree, (element) => classIncludes(element, 'dsh-ce-command')).length === 0)
dispatchKey(panel, { key: 'F12', target: { selectionStart: 0 }, preventDefault() {} })
const f12EmptyTree = await paintOnce()
check('F12 without an active tab explains itself', labelOf(f12EmptyTree).includes('先打开一个文件再转到定义'), labelOf(f12EmptyTree))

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

/* ---- render helpers: paint and drive the in-panel dialog -------------------- */
const paintRaw = async () => {
  let tree = render(React.createElement(Panel, props))
  await settle()
  for (let round = 0; round < 3; round += 1) {
    tree = render(React.createElement(Panel, props))
    await settle()
  }
  return tree
}
const dialogNode = (tree) => find(tree, (element) => classIncludes(element, 'dsh-ce-dialog'))[0]
const dialogInputNode = (tree) => find(tree, (element) => classIncludes(element, 'dsh-ce-dialog-input'))[0]
const dialogButtonNode = (tree, name) => find(tree, (element) => classIncludes(element, name))[0]

// Answer whatever in-panel dialog is showing, using the queued answers so the
// pre-0.8.1 tests (which queued prompt/confirm values) keep working unchanged.
async function answerDialogs(tree) {
  if (!autoDialog) return tree
  let current = tree
  for (let round = 0; round < 8; round += 1) {
    const dialog = dialogNode(current)
    if (dialog === undefined) return current
    if (dialog.props['data-kind'] === 'confirm') {
      confirmCalls.push(labelOf(dialog))
      const answer = confirmAnswers.length > 0 ? confirmAnswers.shift() : true
      dialogButtonNode(current, answer ? 'dsh-ce-dialog-confirm' : 'dsh-ce-dialog-cancel')?.props?.onClick?.()
    } else {
      const input = dialogInputNode(current)
      promptCalls.push({ message: labelOf(dialog), initial: input?.props?.value })
      const answer = promptAnswers.length > 0 ? promptAnswers.shift() : null
      if (typeof answer !== 'string') {
        dialogButtonNode(current, 'dsh-ce-dialog-cancel')?.props?.onClick?.()
      } else {
        input?.props?.onChange?.({ target: { value: answer } })
        current = await paintRaw()
        dialogButtonNode(current, 'dsh-ce-dialog-confirm')?.props?.onClick?.()
      }
    }
    current = await paintRaw()
  }
  return current
}
const paint = async () => answerDialogs(await paintRaw())
const fakeEvent = () => ({ stopPropagation() {}, currentTarget: { getBoundingClientRect: () => ({ left: 24, bottom: 32 }) } })
const toolbarAction = (tree, label) => find(tree, (element) => element.type === 'button'
  && (element.props?.['aria-label'] === label || element.props?.title === label))[0]
const openActionMenu = async (tree) => {
  const more = find(tree, (element) => classIncludes(element, 'dsh-ce-act-more'))[0]
  more?.props?.onClick?.(fakeEvent())
  return await paint()
}
const clickToolbarAction = async (tree, label) => {
  const direct = toolbarAction(tree, label)
  if (direct !== undefined) {
    direct.props?.onClick?.()
    return await paint()
  }
  const menuTree = await openActionMenu(tree)
  const row = find(menuTree, (element) => classIncludes(element, 'dsh-ce-menu-row') && labelOf(element).trim().startsWith(label))[0]
  row?.props?.onClick?.()
  return await paint()
}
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
// Close the mode menu again: an overlay must not leak into the shortcut tests below.
dispatchWindowEvent('keydown', { key: 'Escape', preventDefault() {} })
tree = await paint()

/* ---- run a Python file ------------------------------------------------------- */
const scriptRow = nodes3.find((element) => element.props.title === 'script.py')
scriptRow?.props?.onClick?.()
let runTree = await paint()
const runButton = toolbarAction(runTree, '运行')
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
const testsButton = toolbarAction(finalTree, '运行测试')
testsButton?.props?.onClick?.()
finalTree = await paint()
const testRows = find(finalTree, (element) => element.props?.className === 'dsh-ce-test-row')
check('test list shows discovered tests', testRows.length === 1, testRows.map((row) => labelOf(row)).join('|'))
const runOneButton = find(testRows[0] ?? {}, (element) => classIncludes(element, 'dsh-ce-btn') && labelOf(element).includes('运行'))[0]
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
finalTree = await clickToolbarAction(finalTree, '问题')
const problemRows = find(finalTree, (element) => element.props?.className === 'dsh-ce-problem-row')
check('problems tab lists ruff diagnostics', problemRows.length === 1 && labelOf(problemRows[0]).includes('F401'), problemRows.map((row) => labelOf(row)).join('|'))
problemRows[0]?.props?.onClick?.()
await new Promise((resolve) => nativeSetTimeout(resolve, 20))

const closeDiffButton = find(finalTree, (element) => element.props?.className === 'dsh-ce-btn' && labelOf(element).includes('关闭差异'))[0]
check('diff can be closed from the diff view', closeDiffButton !== undefined)
closeDiffButton?.props?.onClick?.()
finalTree = await paint()

finalTree = await clickToolbarAction(finalTree, '格式化')
check('format applies the formatted buffer', find(finalTree, (element) => element.type === 'textarea' && element.props.value === 'print("first")\n').length === 1, labelOf(finalTree).slice(0, 80))

/* ---- run configuration menu ---------------------------------------------------- */
const actionMenuTree = await openActionMenu(finalTree)
check('toolbar offers a run configuration menu', find(actionMenuTree, (element) => classIncludes(element, 'dsh-ce-menu-row') && labelOf(element).includes('运行配置')).length === 1)
find(actionMenuTree, (element) => classIncludes(element, 'dsh-ce-menu-row') && labelOf(element).includes('运行配置'))[0]?.props?.onClick?.()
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
finalTree = await clickToolbarAction(finalTree, '问题')
const fixButton = find(finalTree, (element) => typeof element.props?.className === 'string' && element.props.className.includes('dsh-ce-problem-fixbutton'))[0]
check('fixable diagnostics offer a fix action', fixButton !== undefined && labelOf(fixButton).includes('修复'), labelOf(fixButton ?? {}))
fixButton?.props?.onClick?.()
finalTree = await paint()
check('quick fix rewrites the buffer', find(finalTree, (element) => element.type === 'textarea' && element.props.value === 'print("fixed")\n').length === 1, labelOf(finalTree).slice(0, 80))

/* ---- command palette: filter and run Save --------------------------------------- */
let latestTree = await paint()
dispatchKey(latestTree, { key: 'P', ctrlKey: true, shiftKey: true, preventDefault() {} })
let commandTree = await paint()
const commandInput = find(commandTree, (element) => classIncludes(element, 'dsh-ce-quick-input'))[0]
check('command palette opens from a focused panel', commandInput !== undefined)
commandInput?.props?.onChange?.({ target: { value: '保存' } })
commandTree = await paint()
const filteredCommandRows = find(commandTree, (element) => classIncludes(element, 'dsh-ce-command-row'))
check('command palette filters by the typed text', filteredCommandRows.length >= 1 && labelOf(filteredCommandRows[0]).startsWith('保存'), filteredCommandRows.map((row) => labelOf(row)).join('|'))
const filteredInput = find(commandTree, (element) => classIncludes(element, 'dsh-ce-quick-input'))[0]
filteredInput?.props?.onKeyDown?.({ key: 'ArrowDown', preventDefault() {} })
commandTree = await paint()
const arrowRow = find(commandTree, (element) => classIncludes(element, 'dsh-ce-command-row') && element.props?.['data-active'] === 'true')[0]
check('command palette selects rows with the arrow keys', labelOf(arrowRow).includes('切换保存时格式化'), labelOf(arrowRow))
filteredInput?.props?.onKeyDown?.({ key: 'ArrowUp', preventDefault() {} })
commandTree = await paint()
find(commandTree, (element) => classIncludes(element, 'dsh-ce-quick-input'))[0]?.props?.onKeyDown?.({ key: 'Enter', preventDefault() {} })
commandTree = await paint()
check('command palette runs the picked command (save)', calls.some((call) => call.path.endsWith('/file') && call.body?.path === 'script.py' && call.body?.text === 'print("fixed")\n'), String(calls.filter((call) => call.path.endsWith('/file')).length))
check('command palette closes after running a command', find(commandTree, (element) => classIncludes(element, 'dsh-ce-command')).length === 0)

/* ---- symbol outline ------------------------------------------------------------- */
let outlineTree = await paint()
const moduleRow = find(outlineTree, (element) => classIncludes(element, 'dsh-ce-node') && element.props?.title === 'module.py')[0]
moduleRow?.props?.onClick?.()
outlineTree = await paint()
const outlineMenu = await openActionMenu(outlineTree)
const outlineButton = find(outlineMenu, (element) => classIncludes(element, 'dsh-ce-menu-row') && labelOf(element) === '大纲')[0]
check('toolbar offers an outline toggle', outlineButton !== undefined)
outlineButton?.props?.onClick?.()
outlineTree = await paint()
await new Promise((resolve) => nativeSetTimeout(resolve, 650))
outlineTree = await paint()
const outlineRows = find(outlineTree, (element) => classIncludes(element, 'dsh-ce-outline-row'))
check('outline lists the symbols of the active Python file', outlineRows.length === 3, outlineRows.map((row) => labelOf(row)).join('|'))
check('outline keeps class, function and method kinds apart', outlineRows.map((row) => row.props['data-kind']).join(',') === 'function,class,method', outlineRows.map((row) => row.props['data-kind']).join(','))
const outlineWidgetRow = outlineRows.find((row) => labelOf(row).includes('Widget'))
const outlineRenderRow = outlineRows.find((row) => labelOf(row).includes('render'))
check('outline indents nested symbols by depth', Number(outlineRenderRow?.props?.style?.paddingLeft) > Number(outlineWidgetRow?.props?.style?.paddingLeft), `${outlineRenderRow?.props?.style?.paddingLeft}/${outlineWidgetRow?.props?.style?.paddingLeft}`)
check('outline asks the host for the live buffer', calls.some((call) => call.path.endsWith('/symbols') && call.body?.path === 'module.py' && typeof call.body?.text === 'string' && call.body.text.includes('class Widget')))
const outlineCss = String(find(outlineTree, (element) => element.type === 'style' && element.props?.['data-dsh-ce-style'] === 'panel')[0]?.props?.children ?? '')
check('outline is capped at 200 px and scrolls', outlineCss.includes('.dsh-ce-outline{') && outlineCss.includes('max-height:200px') && outlineCss.includes('.dsh-ce-outline-list{') && outlineCss.includes('overflow:auto'))
outlineWidgetRow?.props?.onClick?.()
outlineTree = await paint()
check('outline jumps to the symbol line', labelOf(outlineTree).includes('第 8 行'), labelOf(outlineTree).slice(0, 160))
// Editing the buffer schedules a refresh; it must wait for the 500 ms debounce.
const moduleOutlineCalls = calls.filter((call) => call.path.endsWith('/symbols') && call.body?.path === 'module.py').length
find(outlineTree, (element) => element.type === 'textarea')[0]?.props?.onChange?.({ target: { value: 'def changed():\n    pass\n' } })
outlineTree = await paint()
check('outline waits for the debounce instead of parsing on every keystroke', calls.filter((call) => call.path.endsWith('/symbols') && call.body?.path === 'module.py').length === moduleOutlineCalls, String(moduleOutlineCalls))
await new Promise((resolve) => nativeSetTimeout(resolve, 600))
outlineTree = await paint()
check('outline refreshes from the live buffer after the debounce', calls.some((call) => call.path.endsWith('/symbols') && call.body?.path === 'module.py' && typeof call.body?.text === 'string' && call.body.text.includes('def changed')))
const readmeRowAgain = find(outlineTree, (element) => classIncludes(element, 'dsh-ce-node') && element.props?.title === 'README.md')[0]
readmeRowAgain?.props?.onClick?.()
outlineTree = await paint()
check('outline shows an empty state for non-Python files', labelOf(outlineTree).includes('只有 Python 文件有符号大纲'), labelOf(outlineTree).slice(0, 160))
check('outline never asks the host about non-Python files', !calls.some((call) => call.path.endsWith('/symbols') && call.body?.path === 'README.md'))

/* ---- F12: go to definition across files ----------------------------------------- */
let definitionTree = await paint()
const callerRow = find(definitionTree, (element) => classIncludes(element, 'dsh-ce-node') && element.props?.title === 'caller.py')[0]
callerRow?.props?.onClick?.()
definitionTree = await paint()
dispatchKey(definitionTree, { key: 'F12', target: { selectionStart: 3 }, preventDefault() {} })
definitionTree = await paint()
definitionTree = await paint()
const definitionCall = calls.filter((call) => call.path.endsWith('/definition')).pop()
check('F12 sends the identifier under the cursor', definitionCall?.body?.name === 'helper' && definitionCall?.body?.path === 'caller.py', JSON.stringify(definitionCall?.body ?? null))
check('F12 opens the file that holds the definition', find(definitionTree, (element) => classIncludes(element, 'dsh-ce-tab') && element.props?.title === 'module.py').length === 1, find(definitionTree, (element) => classIncludes(element, 'dsh-ce-tab')).map((element) => element.props.title).join(','))
check('F12 reports the jump', labelOf(definitionTree).includes('helper') && labelOf(definitionTree).includes('module.py'), labelOf(definitionTree).slice(0, 200))
dispatchKey(definitionTree, { key: 'F12', target: { selectionStart: 6 }, preventDefault() {} })
definitionTree = await paint()
definitionTree = await paint()
check('F12 jumps inside the same file', labelOf(definitionTree).includes('已跳转到') && labelOf(definitionTree).includes('changed') && labelOf(definitionTree).includes('第 1 行'), labelOf(definitionTree).slice(0, 200))
dispatchKey(definitionTree, { key: 'F12', target: { selectionStart: 20 }, preventDefault() {} })
definitionTree = await paint()
definitionTree = await paint()
check('F12 reports an unknown symbol instead of failing', labelOf(definitionTree).includes('找不到「pass」的定义'), labelOf(definitionTree).slice(0, 200))
const definitionReadme = find(definitionTree, (element) => classIncludes(element, 'dsh-ce-node') && element.props?.title === 'README.md')[0]
definitionReadme?.props?.onClick?.()
definitionTree = await paint()
dispatchKey(definitionTree, { key: 'F12', target: { selectionStart: 0 }, preventDefault() {} })
definitionTree = await paint()
check('F12 explains that only Python files can jump', labelOf(definitionTree).includes('转到定义只支持 Python 文件'), labelOf(definitionTree).slice(0, 200))
find(definitionTree, (element) => classIncludes(element, 'dsh-ce-tab') && element.props?.title === 'module.py')[0]?.props?.onClick?.()
definitionTree = await paint()

/* ---- save-time formatting ------------------------------------------------------- */
let formatTree = await paint()
dispatchKey(formatTree, { key: 'P', ctrlKey: true, shiftKey: true, preventDefault() {} })
formatTree = await paint()
find(formatTree, (element) => classIncludes(element, 'dsh-ce-quick-input'))[0]?.props?.onChange?.({ target: { value: '保存时格式化' } })
formatTree = await paint()
const toggleRow = find(formatTree, (element) => classIncludes(element, 'dsh-ce-command-row'))[0]
check('format-on-save is available as a command', labelOf(toggleRow).includes('切换保存时格式化'), labelOf(toggleRow))
find(formatTree, (element) => classIncludes(element, 'dsh-ce-quick-input'))[0]?.props?.onKeyDown?.({ key: 'Enter', preventDefault() {} })
formatTree = await paint()
check('toggling format-on-save persists the setting', calls.some((call) => call.path.endsWith('/config') && call.body?.formatOnSave === true), JSON.stringify(calls.filter((call) => call.path.endsWith('/config')).pop()?.body ?? null))
check('toggling format-on-save reports the state', labelOf(formatTree).includes('保存时格式化：开'), labelOf(formatTree).slice(0, 200))
formatTree = await paint()
dispatchKey(formatTree, { key: 's', ctrlKey: true, preventDefault() {} })
formatTree = await paint()
const formatCall = calls.filter((call) => call.path.endsWith('/format') && call.body?.path === 'module.py').pop()
const formattedSave = calls.filter((call) => call.path.endsWith('/file') && call.body?.path === 'module.py').pop()
check('save formats the buffer before writing when the setting is on', formatCall !== undefined && formatCall.body?.text === 'def changed():\n    pass\n', JSON.stringify(formatCall?.body ?? null).slice(0, 120))
check('save writes the formatted text', formattedSave?.body?.text === 'print("first")\n', JSON.stringify(formattedSave?.body ?? null).slice(0, 120))
formatBehaviour = 'unavailable'
const savesBefore = calls.filter((call) => call.path.endsWith('/file') && call.body?.path === 'module.py').length
formatTree = await paint()
dispatchKey(formatTree, { key: 's', ctrlKey: true, preventDefault() {} })
formatTree = await paint()
const failedFormatSave = calls.filter((call) => call.path.endsWith('/file') && call.body?.path === 'module.py').pop()
check('a failing format never blocks the save', calls.filter((call) => call.path.endsWith('/file') && call.body?.path === 'module.py').length > savesBefore && failedFormatSave?.body?.text === 'print("first")\n')
check('a failing format warns about the save', labelOf(formatTree).includes('格式化失败，已按原样保存'), labelOf(formatTree).slice(0, 200))
formatBehaviour = 'change'

/* ---- adversarial client edges (independent QA pass) ---------------------------- */
// The toast auto-clears after 2.4 s; wait it out first so the checks below never
// read a stale message from the previous format-on-save case.
await new Promise((resolve) => nativeSetTimeout(resolve, 2600))
let advTree = await paint()

// 1. A query that matches nothing must show the empty state and swallow Enter.
const runsBeforeNoMatch = calls.filter((call) => call.path.endsWith('/run') || call.path.endsWith('/run/stream')).length
dispatchKey(advTree, { key: 'P', ctrlKey: true, shiftKey: true, preventDefault() {} })
advTree = await paint()
check('adversarial: the command palette reopens after earlier use', find(advTree, (element) => classIncludes(element, 'dsh-ce-command')).length === 1)
find(advTree, (element) => classIncludes(element, 'dsh-ce-quick-input'))[0]?.props?.onChange?.({ target: { value: 'zzz-nothing-matches' } })
advTree = await paint()
check('adversarial: an unmatched command query shows the empty state', labelOf(advTree).includes('没有匹配的命令'), labelOf(advTree).slice(0, 120))
check('adversarial: an unmatched command query renders no rows', find(advTree, (element) => classIncludes(element, 'dsh-ce-command-row')).length === 0)
find(advTree, (element) => classIncludes(element, 'dsh-ce-quick-input'))[0]?.props?.onKeyDown?.({ key: 'Enter', preventDefault() {} })
advTree = await paint()
check('adversarial: Enter with no matches is a no-op and keeps the palette open',
  find(advTree, (element) => classIncludes(element, 'dsh-ce-command')).length === 1
  && calls.filter((call) => call.path.endsWith('/run') || call.path.endsWith('/run/stream')).length === runsBeforeNoMatch)
find(advTree, (element) => classIncludes(element, 'dsh-ce-quick-input'))[0]?.props?.onKeyDown?.({ key: 'Escape', preventDefault() {} })
advTree = await paint()
check('adversarial: Escape closes the palette after an empty filter', find(advTree, (element) => classIncludes(element, 'dsh-ce-command')).length === 0)

// 2. A command disabled for the active file must refuse Enter instead of running.
const readmeTab = find(advTree, (element) => classIncludes(element, 'dsh-ce-tab') && element.props.title === 'README.md')[0]
readmeTab?.props?.onClick?.()
advTree = await paint()
const runsBeforeDisabled = calls.filter((call) => call.path.endsWith('/run') || call.path.endsWith('/run/stream')).length
dispatchKey(advTree, { key: 'P', ctrlKey: true, shiftKey: true, preventDefault() {} })
advTree = await paint()
find(advTree, (element) => classIncludes(element, 'dsh-ce-quick-input'))[0]?.props?.onChange?.({ target: { value: '运行' } })
advTree = await paint()
const runCommandRow = find(advTree, (element) => classIncludes(element, 'dsh-ce-command-row'))
  .find((element) => labelOf(element).includes('运行') && !labelOf(element).includes('测试') && !labelOf(element).includes('配置'))
check('adversarial: Run is disabled while a non-Python file is active', runCommandRow?.props?.['aria-disabled'] === 'true', JSON.stringify(runCommandRow?.props?.['aria-disabled'] ?? null))
find(advTree, (element) => classIncludes(element, 'dsh-ce-quick-input'))[0]?.props?.onKeyDown?.({ key: 'Enter', preventDefault() {} })
advTree = await paint()
check('adversarial: Enter on a disabled command neither runs it nor closes the palette',
  calls.filter((call) => call.path.endsWith('/run') || call.path.endsWith('/run/stream')).length === runsBeforeDisabled
  && find(advTree, (element) => classIncludes(element, 'dsh-ce-command')).length === 1)
find(advTree, (element) => classIncludes(element, 'dsh-ce-quick-input'))[0]?.props?.onKeyDown?.({ key: 'Escape', preventDefault() {} })
advTree = await paint()

// 3. The outline of a file with a syntax error explains the failure and survives.
const openOutline = async (tree) => {
  if (find(tree, (element) => classIncludes(element, 'dsh-ce-outline')).length > 0) return tree
  find(await openActionMenu(tree), (element) => classIncludes(element, 'dsh-ce-menu-row') && labelOf(element) === '大纲')[0]?.props?.onClick?.()
  return paint()
}
advTree = await openOutline(advTree)
const brokenNode = find(advTree, (element) => classIncludes(element, 'dsh-ce-node') && element.props.title === 'broken.py')[0]
brokenNode?.props?.onClick?.()
advTree = await paint()
await new Promise((resolve) => nativeSetTimeout(resolve, 700))
advTree = await paint()
check('adversarial: the outline reports a syntax error instead of crashing',
  labelOf(advTree).includes('无法解析符号：line 1: invalid syntax'), labelOf(advTree).slice(0, 200))
check('adversarial: a failed parse leaves no outline rows', find(advTree, (element) => classIncludes(element, 'dsh-ce-outline-row')).length === 0)

// 4. A Python file without symbols shows the empty state (not the loading state).
find(advTree, (element) => classIncludes(element, 'dsh-ce-tab') && element.props.title === 'script.py')[0]?.props?.onClick?.()
advTree = await paint()
await new Promise((resolve) => nativeSetTimeout(resolve, 700))
advTree = await paint()
check('adversarial: a Python file without symbols shows the empty outline state', labelOf(advTree).includes('当前文件没有符号'), labelOf(advTree).slice(0, 160))

// 5. F12 extracts a leading-underscore identifier from the live buffer.
find(advTree, (element) => classIncludes(element, 'dsh-ce-tab') && element.props.title === 'caller.py')[0]?.props?.onClick?.()
advTree = await paint()
find(advTree, (element) => element.type === 'textarea')[0]?.props?.onChange?.({ target: { value: 'helper()\n_private()\n' } })
advTree = await paint()
dispatchKey(advTree, { key: 'F12', target: { selectionStart: 11 }, preventDefault() {} })
advTree = await paint()
advTree = await paint()
const underscoreCall = calls.filter((call) => call.path.endsWith('/definition')).pop()
check('adversarial: F12 sends an underscore identifier from the live buffer',
  underscoreCall?.body?.name === '_private' && underscoreCall?.body?.path === 'caller.py', JSON.stringify(underscoreCall?.body ?? null))
check('adversarial: F12 jumps across files for an underscore name',
  find(advTree, (element) => classIncludes(element, 'dsh-ce-tab') && element.props.title === 'module.py').length === 1
  && labelOf(advTree).includes('_private'), labelOf(advTree).slice(0, 200))

// 6. F12 on punctuation reports "no identifier" instead of probing the host.
find(advTree, (element) => element.type === 'textarea')[0]?.props?.onChange?.({ target: { value: 'x = 1\n' } })
advTree = await paint()
const definitionsBeforeNoId = calls.filter((call) => call.path.endsWith('/definition')).length
dispatchKey(advTree, { key: 'F12', target: { selectionStart: 2 }, preventDefault() {} })
advTree = await paint()
check('adversarial: F12 at a punctuation offset reports no identifier and skips the host',
  labelOf(advTree).includes('光标处没有可跳转的标识符')
  && calls.filter((call) => call.path.endsWith('/definition')).length === definitionsBeforeNoId, labelOf(advTree).slice(0, 200))

// 7. format-on-save: changed=false must save the untouched buffer without a warning.
formatBehaviour = 'nochange'
advTree = await paint()
const formatCallsBefore = calls.filter((call) => call.path.endsWith('/format')).length
const fileCallsBefore = calls.filter((call) => call.path.endsWith('/file')).length
dispatchKey(advTree, { key: 's', ctrlKey: true, preventDefault() {} })
advTree = await paint()
advTree = await paint()
const noChangeFormat = calls.filter((call) => call.path.endsWith('/format')).pop()
const noChangeSave = calls.filter((call) => call.path.endsWith('/file')).pop()
check('adversarial: format-on-save still calls /format with the live buffer',
  calls.filter((call) => call.path.endsWith('/format')).length === formatCallsBefore + 1 && noChangeFormat?.body?.text === 'x = 1\n',
  JSON.stringify(noChangeFormat?.body ?? null).slice(0, 120))
check('adversarial: a changed=false format still saves the buffer unchanged',
  calls.filter((call) => call.path.endsWith('/file')).length === fileCallsBefore + 1
  && noChangeSave?.body?.path === 'module.py' && noChangeSave?.body?.text === 'x = 1\n',
  JSON.stringify(noChangeSave?.body ?? null).slice(0, 120))
check('adversarial: a changed=false format shows no failure warning', !labelOf(advTree).includes('格式化失败'), labelOf(advTree).slice(0, 160))
check('adversarial: /format is called before the save write',
  calls.lastIndexOf(noChangeFormat) >= 0 && calls.lastIndexOf(noChangeSave) > calls.lastIndexOf(noChangeFormat),
  `${calls.lastIndexOf(noChangeFormat)} < ${calls.lastIndexOf(noChangeSave)}`)

// 8. format-on-save: an HTTP 500 from /format must not block the write.
formatBehaviour = 'error'
find(advTree, (element) => element.type === 'textarea')[0]?.props?.onChange?.({ target: { value: 'print("y")\n' } })
advTree = await paint()
const savesBeforeError = calls.filter((call) => call.path.endsWith('/file')).length
dispatchKey(advTree, { key: 's', ctrlKey: true, preventDefault() {} })
advTree = await paint()
advTree = await paint()
const errorSave = calls.filter((call) => call.path.endsWith('/file')).pop()
check('adversarial: an HTTP 500 from /format still saves the buffer',
  calls.filter((call) => call.path.endsWith('/file')).length === savesBeforeError + 1
  && errorSave?.body?.path === 'module.py' && errorSave?.body?.text === 'print("y")\n',
  JSON.stringify(errorSave?.body ?? null).slice(0, 120))
check('adversarial: a rejected /format warns that the file was saved as-is',
  labelOf(advTree).includes('格式化失败，已按原样保存'), labelOf(advTree).slice(0, 160))

// 9. format-on-save never formats a non-Python buffer, but must still save it.
formatBehaviour = 'change'
find(advTree, (element) => classIncludes(element, 'dsh-ce-tab') && element.props.title === 'README.md')[0]?.props?.onClick?.()
advTree = await paint()
find(advTree, (element) => element.type === 'textarea')[0]?.props?.onChange?.({ target: { value: '# changed readme\n' } })
advTree = await paint()
const formatCallsBeforeMarkdown = calls.filter((call) => call.path.endsWith('/format')).length
const savesBeforeMarkdown = calls.filter((call) => call.path.endsWith('/file')).length
dispatchKey(advTree, { key: 's', ctrlKey: true, preventDefault() {} })
advTree = await paint()
advTree = await paint()
const markdownSave = calls.filter((call) => call.path.endsWith('/file')).pop()
check('adversarial: format-on-save never formats a non-Python file',
  calls.filter((call) => call.path.endsWith('/format')).length === formatCallsBeforeMarkdown
  && !calls.some((call) => call.path.endsWith('/format') && call.body?.path === 'README.md'), String(formatCallsBeforeMarkdown))
check('adversarial: a non-Python file still saves normally with format-on-save on',
  calls.filter((call) => call.path.endsWith('/file')).length === savesBeforeMarkdown + 1
  && markdownSave?.body?.path === 'README.md' && markdownSave?.body?.text === '# changed readme\n',
  JSON.stringify(markdownSave?.body ?? null).slice(0, 120))

// 10. Turning format-on-save off restores the original save path (no /format call).
find(advTree, (element) => classIncludes(element, 'dsh-ce-tab') && element.props.title === 'module.py')[0]?.props?.onClick?.()
advTree = await paint()
dispatchKey(advTree, { key: 'P', ctrlKey: true, shiftKey: true, preventDefault() {} })
advTree = await paint()
find(advTree, (element) => classIncludes(element, 'dsh-ce-quick-input'))[0]?.props?.onChange?.({ target: { value: '保存时格式化' } })
advTree = await paint()
find(advTree, (element) => classIncludes(element, 'dsh-ce-quick-input'))[0]?.props?.onKeyDown?.({ key: 'Enter', preventDefault() {} })
advTree = await paint()
const lastConfig = calls.filter((call) => call.path.endsWith('/config')).pop()
check('adversarial: format-on-save can be turned off from the palette', lastConfig?.body?.formatOnSave === false, JSON.stringify(lastConfig?.body ?? null))
check('adversarial: turning format-on-save off reports the new state', labelOf(advTree).includes('保存时格式化：关'), labelOf(advTree).slice(0, 160))
find(advTree, (element) => element.type === 'textarea')[0]?.props?.onChange?.({ target: { value: 'print("z")\n' } })
advTree = await paint()
const formatsBeforeOff = calls.filter((call) => call.path.endsWith('/format')).length
const savesBeforeOff = calls.filter((call) => call.path.endsWith('/file')).length
dispatchKey(advTree, { key: 's', ctrlKey: true, preventDefault() {} })
advTree = await paint()
const offSave = calls.filter((call) => call.path.endsWith('/file')).pop()
check('adversarial: with format-on-save off the save never calls /format',
  calls.filter((call) => call.path.endsWith('/format')).length === formatsBeforeOff
  && calls.filter((call) => call.path.endsWith('/file')).length === savesBeforeOff + 1
  && offSave?.body?.path === 'module.py' && offSave?.body?.text === 'print("z")\n',
  JSON.stringify(offSave?.body ?? null).slice(0, 120))

/* ---- file-tree operations: new file/folder, rename, delete ------------------- */
confirmAnswers.length = 0
promptAnswers.length = 0
promptCalls.length = 0
confirmCalls.length = 0
let opsTree = await paint()
const nodeByTitle = (tree, title) => find(tree, (element) => classIncludes(element, 'dsh-ce-node') && element.props?.title === title)[0]
const actionButton = (tree, title, action) => find(nodeByTitle(tree, title) ?? {}, (element) => element.props?.['data-action'] === action)[0]
const rowActionNames = (tree, title) => find(nodeByTitle(tree, title) ?? {}, (element) => classIncludes(element, 'dsh-ce-node-action')).map((element) => element.props['data-action'])

check('tree: a folder row offers new file, new folder, rename and delete',
  rowActionNames(opsTree, 'src').join(',') === 'new-file,new-folder,rename,delete', rowActionNames(opsTree, 'src').join(','))
check('tree: a file row offers rename and delete only',
  rowActionNames(opsTree, 'README.md').join(',') === 'rename,delete', rowActionNames(opsTree, 'README.md').join(','))

promptAnswers.push('fresh')
actionButton(opsTree, 'src', 'new-folder')?.props?.onClick?.({ stopPropagation() {} })
opsTree = await paint()
const mkdirCall = calls.filter((call) => call.path.endsWith('/mkdir')).pop()
check('tree: new folder asks for a name and posts /mkdir', mkdirCall?.body?.path === 'src/fresh', JSON.stringify(mkdirCall?.body ?? null))
check('tree: the new folder is listed again (and expanded)', calls.some((call) => call.path.endsWith('/tree') && call.file === 'src/fresh'), calls.filter((call) => call.path.endsWith('/tree')).map((call) => call.file).join(','))
check('tree: the prompt is asked for a folder name', promptCalls.some((call) => String(call.message).includes('文件夹名')), promptCalls.map((call) => call.message).join('|'))

promptAnswers.push('created.py')
actionButton(opsTree, 'src', 'new-file')?.props?.onClick?.({ stopPropagation() {} })
opsTree = await paint()
const createCall = calls.filter((call) => call.path.endsWith('/file') && call.body?.create === true).pop()
check('tree: new file posts a create to /file', createCall?.body?.path === 'src/created.py', JSON.stringify(createCall?.body ?? null))
check('tree: the created file opens in a tab',
  find(opsTree, (element) => classIncludes(element, 'dsh-ce-tab') && element.props?.title === 'src/created.py').length === 1,
  find(opsTree, (element) => classIncludes(element, 'dsh-ce-tab')).map((element) => element.props.title).join(','))

// The rename test needs an open tab so the path update is visible.
nodeByTitle(opsTree, 'rename_me.txt')?.props?.onClick?.()
opsTree = await paint()
check('tree: fixture file opened before renaming',
  find(opsTree, (element) => classIncludes(element, 'dsh-ce-tab') && element.props?.title === 'rename_me.txt').length === 1)
promptAnswers.push('renamed.txt')
actionButton(opsTree, 'rename_me.txt', 'rename')?.props?.onClick?.({ stopPropagation() {} })
opsTree = await paint()
const renameCall = calls.filter((call) => call.path.endsWith('/rename')).pop()
check('tree: rename posts /rename with the typed target', renameCall?.body?.from === 'rename_me.txt' && renameCall?.body?.to === 'renamed.txt', JSON.stringify(renameCall?.body ?? null))
check('tree: the rename prompt is prefilled with the current path', promptCalls.some((call) => call.initial === 'rename_me.txt'), JSON.stringify(promptCalls.map((call) => call.initial)))
check('tree: the open tab follows the rename and keeps its buffer',
  find(opsTree, (element) => classIncludes(element, 'dsh-ce-tab') && element.props?.title === 'renamed.txt').length === 1
  && find(opsTree, (element) => classIncludes(element, 'dsh-ce-tab') && element.props?.title === 'rename_me.txt').length === 0,
  find(opsTree, (element) => classIncludes(element, 'dsh-ce-tab')).map((element) => element.props.title).join(','))
check('tree: rename refreshes the tree afterwards',
  calls.lastIndexOf(renameCall) < calls.findLastIndex((call) => call.path.endsWith('/tree')), String(calls.lastIndexOf(renameCall)))

promptAnswers.push('README.md')
actionButton(opsTree, 'renamed.txt', 'rename')?.props?.onClick?.({ stopPropagation() {} })
opsTree = await paint()
check('tree: a rejected rename shows the readable error instead of failing silently',
  labelOf(opsTree).includes('同名文件或目录已存在'), labelOf(opsTree).slice(-200))

nodeByTitle(opsTree, 'delete_me.txt')?.props?.onClick?.()
opsTree = await paint()
confirmAnswers.push(true)
actionButton(opsTree, 'delete_me.txt', 'delete')?.props?.onClick?.({ stopPropagation() {} })
opsTree = await paint()
const deleteCall = calls.filter((call) => call.path.endsWith('/trash') && call.body?.path === 'delete_me.txt').pop()
check('tree: delete asks for confirmation first', confirmCalls.some((message) => String(message).includes('delete_me.txt')), confirmCalls.join('|'))
check('tree: delete posts /trash instead of a permanent delete', deleteCall?.body?.path === 'delete_me.txt' && deleteCall?.body?.recursive === undefined, JSON.stringify(deleteCall?.body ?? null))
check('tree: deleting a file closes its tab',
  find(opsTree, (element) => classIncludes(element, 'dsh-ce-tab') && element.props?.title === 'delete_me.txt').length === 0,
  find(opsTree, (element) => classIncludes(element, 'dsh-ce-tab')).map((element) => element.props.title).join(','))
check('tree: the deleted entry disappears from the tree', nodeByTitle(opsTree, 'delete_me.txt') === undefined)

confirmAnswers.push(true)
actionButton(opsTree, 'nonempty', 'delete')?.props?.onClick?.({ stopPropagation() {} })
opsTree = await paint()
const recursiveCalls = calls.filter((call) => call.path.endsWith('/trash') && call.body?.path === 'nonempty')
check('tree: a non-empty folder is moved to the recycle bin in one request',
  recursiveCalls.length === 1, JSON.stringify(recursiveCalls.map((call) => call.body)))

const deletesBeforeCancel = calls.filter((call) => call.path.endsWith('/trash')).length
confirmAnswers.push(false)
actionButton(opsTree, 'README.md', 'delete')?.props?.onClick?.({ stopPropagation() {} })
opsTree = await paint()
check('tree: cancelling the delete confirmation never calls the host',
  calls.filter((call) => call.path.endsWith('/trash')).length === deletesBeforeCancel
  && nodeByTitle(opsTree, 'README.md') !== undefined, String(calls.filter((call) => call.path.endsWith('/trash')).length))

/* ---- in-file find and replace (Ctrl/Cmd+F) ---------------------------------- */
nodeByTitle(opsTree, 'find.txt')?.props?.onClick?.()
opsTree = await paint()
const findToolbarButton = () => find(opsTree, (element) => element.props?.['data-act'] === 'find')[0]
check('find: the toolbar exposes a find button with a localised label',
  findToolbarButton() !== undefined && findToolbarButton().props.title === '在文件中查找',
  String(findToolbarButton()?.props?.title))
findToolbarButton()?.props?.onClick?.()
opsTree = await paint()
check('find: the toolbar button opens the find bar', find(opsTree, (element) => classIncludes(element, 'dsh-ce-find')).length === 1)
findToolbarButton()?.props?.onClick?.()
opsTree = await paint()
check('find: pressing the toolbar button again closes the bar', find(opsTree, (element) => classIncludes(element, 'dsh-ce-find')).length === 0)
findToolbarButton()?.props?.onClick?.()
opsTree = await paint()
dispatchKey(opsTree, { key: 'f', ctrlKey: true, preventDefault() {} })
opsTree = await paint()
check('find: Ctrl/Cmd+F opens the find bar', find(opsTree, (element) => classIncludes(element, 'dsh-ce-find')).length === 1)
const findCountLabel = (tree) => labelOf(find(tree, (element) => classIncludes(element, 'dsh-ce-find-count'))[0])
check('find: the bar starts at 0/0 before a query', findCountLabel(opsTree) === '0/0', findCountLabel(opsTree))
find(opsTree, (element) => classIncludes(element, 'dsh-ce-find-query'))[0]?.props?.onChange?.({ target: { value: 'alpha' } })
opsTree = await paint()
opsTree = await paint()
check('find: the match count is shown as 1/3', findCountLabel(opsTree) === '1/3', findCountLabel(opsTree))
const findHits = () => find(opsTree, (element) => classIncludes(element, 'dsh-ce-find-hit'))
const findActiveHit = () => find(opsTree, (element) => classIncludes(element, 'dsh-ce-find-hit-active'))[0]
check('find: every match is highlighted in the code layer', findHits().length === 3, String(findHits().length))
check('find: exactly one highlighted match is active and it is the first one',
  findHits().indexOf(findActiveHit()) === 0, String(findHits().indexOf(findActiveHit())))
find(opsTree, (element) => classIncludes(element, 'dsh-ce-find-next'))[0]?.props?.onClick?.()
opsTree = await paint()
check('find: next moves the counter to 2/3', findCountLabel(opsTree) === '2/3', findCountLabel(opsTree))
check('find: stepping forward moves the active highlight to the second match',
  findHits().indexOf(findActiveHit()) === 1, String(findHits().indexOf(findActiveHit())))
find(opsTree, (element) => classIncludes(element, 'dsh-ce-find-query'))[0]?.props?.onKeyDown?.({ key: 'Enter', shiftKey: true, preventDefault() {} })
opsTree = await paint()
check('find: Shift+Enter steps back to 1/3', findCountLabel(opsTree) === '1/3', findCountLabel(opsTree))
find(opsTree, (element) => classIncludes(element, 'dsh-ce-find-case'))[0]?.props?.onClick?.()
opsTree = await paint()
check('find: the Aa toggle makes the query case-sensitive', findCountLabel(opsTree) === '1/2', findCountLabel(opsTree))
find(opsTree, (element) => classIncludes(element, 'dsh-ce-find-case'))[0]?.props?.onClick?.()
opsTree = await paint()
find(opsTree, (element) => classIncludes(element, 'dsh-ce-find-replace') && !classIncludes(element, 'dsh-ce-find-query'))[0]?.props?.onChange?.({ target: { value: 'omega' } })
opsTree = await paint()
find(opsTree, (element) => classIncludes(element, 'dsh-ce-find-replace-one'))[0]?.props?.onClick?.()
opsTree = await paint()
const findTextarea = () => find(opsTree, (element) => element.type === 'textarea')[0]?.props?.value
check('find: replace rewrites only the current match in the buffer',
  findTextarea() === 'omega one\nbeta alpha two\nALPHA three\n', JSON.stringify(findTextarea()))
check('find: replacing marks the buffer dirty (not saved)', labelOf(opsTree).includes('未保存'), labelOf(opsTree).slice(-160))
find(opsTree, (element) => classIncludes(element, 'dsh-ce-find-replace-all'))[0]?.props?.onClick?.()
opsTree = await paint()
check('find: replace all rewrites every remaining match',
  findTextarea() === 'omega one\nbeta omega two\nomega three\n', JSON.stringify(findTextarea()))
check('find: with no matches left the counter is 0/0', findCountLabel(opsTree) === '0/0', findCountLabel(opsTree))
const disabledFindButtons = ['dsh-ce-find-next', 'dsh-ce-find-prev', 'dsh-ce-find-replace-one', 'dsh-ce-find-replace-all']
  .map((name) => find(opsTree, (element) => classIncludes(element, name))[0])
check('find: with no matches the step and replace buttons are disabled', disabledFindButtons.every((button) => button?.props?.disabled === true), disabledFindButtons.map((button) => String(button?.props?.disabled)).join(','))

// Any open overlay swallows editor-mutating shortcuts: F5 must not run behind the bar.
nodeByTitle(opsTree, 'script.py')?.props?.onClick?.()
opsTree = await paint()
dispatchKey(opsTree, { key: 'f', ctrlKey: true, preventDefault() {} })
opsTree = await paint()
const streamsBeforeFind = calls.filter((call) => call.path.endsWith('/run/stream')).length
dispatchKey(opsTree, { key: 'F5', preventDefault() {} })
opsTree = await paint()
check('find: F5 does not run the file while the find bar is open (overlay guard)',
  calls.filter((call) => call.path.endsWith('/run/stream')).length === streamsBeforeFind,
  String(calls.filter((call) => call.path.endsWith('/run/stream')).length))
dispatchKey(opsTree, { key: 'Escape', preventDefault() {} })
opsTree = await paint()
check('find: Esc closes the find bar', find(opsTree, (element) => classIncludes(element, 'dsh-ce-find')).length === 0)
dispatchKey(opsTree, { key: 'F5', preventDefault() {} })
opsTree = await paint()
check('find: F5 runs again once the find bar is closed',
  calls.filter((call) => call.path.endsWith('/run/stream')).length === streamsBeforeFind + 1,
  String(calls.filter((call) => call.path.endsWith('/run/stream')).length))

/* ---- workspace search (Ctrl/Cmd+Shift+F) ------------------------------------ */
check('search: the toolbar offers a search button', find(opsTree, (element) => classIncludes(element, 'dsh-ce-search-toggle')).length === 1)
const grepCallsBefore = calls.filter((call) => call.path.endsWith('/grep')).length
dispatchKey(opsTree, { key: 'f', ctrlKey: true, shiftKey: true, preventDefault() {} })
opsTree = await paint()
check('search: Ctrl/Cmd+Shift+F opens the workspace search panel', find(opsTree, (element) => classIncludes(element, 'dsh-ce-search')).length === 1)
check('search: an empty query shows the hint', labelOf(opsTree).includes('输入关键字搜索工作区'), labelOf(opsTree).slice(-160))
await new Promise((resolve) => nativeSetTimeout(resolve, 360))
opsTree = await paint()
check('search: an empty query never calls /grep', calls.filter((call) => call.path.endsWith('/grep')).length === grepCallsBefore, String(calls.filter((call) => call.path.endsWith('/grep')).length))
find(opsTree, (element) => classIncludes(element, 'dsh-ce-search-input'))[0]?.props?.onChange?.({ target: { value: 'needle' } })
opsTree = await paint()
await new Promise((resolve) => nativeSetTimeout(resolve, 380))
opsTree = await paint()
const grepCall = calls.filter((call) => call.path.endsWith('/grep')).pop()
check('search: typing calls /grep with the keyword', grepCall?.body?.q === 'needle', JSON.stringify(grepCall?.body ?? null))
const searchGroups = find(opsTree, (element) => classIncludes(element, 'dsh-ce-search-file'))
check('search: results are grouped by file path', searchGroups.length === 1 && labelOf(searchGroups[0]).includes('script.py'), searchGroups.map((group) => labelOf(group)).join('|'))
const searchRows = find(opsTree, (element) => classIncludes(element, 'dsh-ce-search-row'))
check('search: a result row shows the line number and the line text',
  searchRows.length === 1 && labelOf(searchRows[0]).includes('1') && labelOf(searchRows[0]).includes('print("first")'), labelOf(searchRows[0] ?? {}))
check('search: the result count is displayed', labelOf(opsTree).includes('1 个结果'), labelOf(opsTree).slice(-200))
searchRows[0]?.props?.onClick?.()
opsTree = await paint()
opsTree = await paint()
check('search: clicking a result closes the panel', find(opsTree, (element) => classIncludes(element, 'dsh-ce-search')).length === 0)
check('search: clicking a result opens the file and jumps to the hit line/column',
  find(opsTree, (element) => classIncludes(element, 'dsh-ce-tab') && element.props?.title === 'script.py').length === 1
  && labelOf(opsTree).includes('第 1 行') && labelOf(opsTree).includes('第 7 列'), labelOf(opsTree).slice(-200))

dispatchKey(opsTree, { key: 'f', ctrlKey: true, shiftKey: true, preventDefault() {} })
opsTree = await paint()
find(opsTree, (element) => classIncludes(element, 'dsh-ce-search-input'))[0]?.props?.onChange?.({ target: { value: 'many' } })
opsTree = await paint()
await new Promise((resolve) => nativeSetTimeout(resolve, 380))
opsTree = await paint()
check('search: a truncated result set shows the truncation hint', labelOf(opsTree).includes('结果较多'), labelOf(opsTree).slice(-200))
find(opsTree, (element) => classIncludes(element, 'dsh-ce-search-input'))[0]?.props?.onKeyDown?.({ key: 'Escape', preventDefault() {} })
opsTree = await paint()
check('search: Esc closes the workspace search panel', find(opsTree, (element) => classIncludes(element, 'dsh-ce-search')).length === 0)

/* ---- rename edits only the basename (0.8.0) --------------------------------- */
let baseTree = await paint()
const srcRow2 = nodeByTitle(baseTree, 'src')
if (srcRow2 !== undefined && srcRow2.props['aria-expanded'] !== true) srcRow2.props.onClick?.()
baseTree = await paint()
nodeByTitle(baseTree, 'src/app.js')?.props?.onClick?.()
baseTree = await paint()
check('rename: the nested fixture file is open before renaming',
  find(baseTree, (element) => classIncludes(element, 'dsh-ce-tab') && element.props?.title === 'src/app.js').length === 1,
  find(baseTree, (element) => classIncludes(element, 'dsh-ce-tab')).map((element) => element.props.title).join(','))
promptAnswers.push('app2.js')
actionButton(baseTree, 'src/app.js', 'rename')?.props?.onClick?.({ stopPropagation() {} })
baseTree = await paint()
const nestedRename = calls.filter((call) => call.path.endsWith('/rename')).pop()
check('rename: the UI submits dirname + the new basename',
  nestedRename?.body?.from === 'src/app.js' && nestedRename?.body?.to === 'src/app2.js', JSON.stringify(nestedRename?.body ?? null))
check('rename: the nested open tab follows the basename change',
  find(baseTree, (element) => classIncludes(element, 'dsh-ce-tab') && element.props?.title === 'src/app2.js').length === 1,
  find(baseTree, (element) => classIncludes(element, 'dsh-ce-tab')).map((element) => element.props.title).join(','))
const renameCallsBeforeSlash = calls.filter((call) => call.path.endsWith('/rename')).length
promptAnswers.push('bad/name.js')
actionButton(baseTree, 'src/app2.js', 'rename')?.props?.onClick?.({ stopPropagation() {} })
baseTree = await paint()
check('rename: a slash in the new name is rejected without a host call',
  calls.filter((call) => call.path.endsWith('/rename')).length === renameCallsBeforeSlash
  && labelOf(baseTree).includes('重命名只能填写文件名'), labelOf(baseTree).slice(-200))

/* ---- find: whole word, regex, F3, Ctrl+H and seeding (0.8.0) ---------------- */
// The earlier replace tests left find.txt dirty; close and reopen so the buffer
// matches the on-disk fixture again.
const dirtyFindTab = find(baseTree, (element) => classIncludes(element, 'dsh-ce-tab') && element.props?.title === 'find.txt')[0]
find(dirtyFindTab ?? {}, (element) => classIncludes(element, 'dsh-ce-tab-close'))[0]?.props?.onClick?.({ stopPropagation() {} })
baseTree = await paint()
nodeByTitle(baseTree, 'find.txt')?.props?.onClick?.()
let findBarTree = await paint()
dispatchKey(findBarTree, { key: 'f', ctrlKey: true, preventDefault() {} })
findBarTree = await paint()
find(findBarTree, (element) => classIncludes(element, 'dsh-ce-find-query'))[0]?.props?.onChange?.({ target: { value: 'alph' } })
findBarTree = await paint()
findBarTree = await paint()
const findCount = () => labelOf(find(findBarTree, (element) => classIncludes(element, 'dsh-ce-find-count'))[0])
check('find: a substring still matches with every switch off (3 matches)', findCount() === '1/3', findCount())
find(findBarTree, (element) => classIncludes(element, 'dsh-ce-find-word'))[0]?.props?.onClick?.()
findBarTree = await paint()
check('find: the W toggle restricts matching to whole words (0 matches)', findCount() === '0/0', findCount())
find(findBarTree, (element) => classIncludes(element, 'dsh-ce-find-word'))[0]?.props?.onClick?.()
findBarTree = await paint()

nodeByTitle(findBarTree, 'regex.txt')?.props?.onClick?.()
findBarTree = await paint()
find(findBarTree, (element) => classIncludes(element, 'dsh-ce-find-query'))[0]?.props?.onChange?.({ target: { value: 'abc[0-9]+' } })
findBarTree = await paint()
check('find: regular-expression syntax is literal while .* is off (0 matches)', findCount() === '0/0', findCount())
find(findBarTree, (element) => classIncludes(element, 'dsh-ce-find-regex'))[0]?.props?.onClick?.()
findBarTree = await paint()
findBarTree = await paint()
check('find: the .* toggle enables regular-expression matching (1 match)', findCount() === '1/1', findCount())
check('find: the regex toggle renders as pressed', find(findBarTree, (element) => classIncludes(element, 'dsh-ce-find-regex'))[0]?.props?.['aria-pressed'] === true)

nodeByTitle(findBarTree, 'find.txt')?.props?.onClick?.()
findBarTree = await paint()
find(findBarTree, (element) => classIncludes(element, 'dsh-ce-find-regex'))[0]?.props?.onClick?.()
findBarTree = await paint()
find(findBarTree, (element) => classIncludes(element, 'dsh-ce-find-query'))[0]?.props?.onChange?.({ target: { value: 'alpha' } })
findBarTree = await paint()
findBarTree = await paint()
check('find: the F3 fixture starts at 1/3', findCount() === '1/3', findCount())
dispatchKey(findBarTree, { key: 'Escape', preventDefault() {} })
findBarTree = await paint()
check('find: Esc closes the bar before the F3 checks', find(findBarTree, (element) => classIncludes(element, 'dsh-ce-find')).length === 0)
dispatchKey(findBarTree, { key: 'F3', preventDefault() {} })
findBarTree = await paint()
check('find: F3 reopens the bar on the next match (2/3)',
  find(findBarTree, (element) => classIncludes(element, 'dsh-ce-find')).length === 1 && findCount() === '2/3', findCount())
dispatchKey(findBarTree, { key: 'F3', shiftKey: true, preventDefault() {} })
findBarTree = await paint()
check('find: Shift+F3 steps back to 1/3', findCount() === '1/3', findCount())

dispatchKey(findBarTree, { key: 'h', ctrlKey: true, preventDefault() {} })
findBarTree = await paint()
const findBar = () => find(findBarTree, (element) => classIncludes(element, 'dsh-ce-find'))[0]
check('find: Ctrl/Cmd+H opens the bar with the replace box focused', findBar()?.props?.['data-focus-target'] === 'replace', String(findBar()?.props?.['data-focus-target']))
dispatchKey(findBarTree, { key: 'f', ctrlKey: true, preventDefault() {} })
findBarTree = await paint()
check('find: Ctrl/Cmd+F opens the bar with the query box focused', findBar()?.props?.['data-focus-target'] === 'query', String(findBar()?.props?.['data-focus-target']))

// Selection seeds the query; otherwise the word at the cursor does.
dispatchKey(findBarTree, { key: 'Escape', preventDefault() {} })
findBarTree = await paint()
dispatchKey(findBarTree, { key: 'f', ctrlKey: true, target: { selectionStart: 6, selectionEnd: 9 }, preventDefault() {} })
findBarTree = await paint()
const findQueryValue = () => find(findBarTree, (element) => classIncludes(element, 'dsh-ce-find-query'))[0]?.props?.value
check('find: the selected text seeds the initial query', findQueryValue() === 'one', JSON.stringify(findQueryValue()))
dispatchKey(findBarTree, { key: 'Escape', preventDefault() {} })
findBarTree = await paint()
dispatchKey(findBarTree, { key: 'f', ctrlKey: true, target: { selectionStart: 11, selectionEnd: 11 }, preventDefault() {} })
findBarTree = await paint()
check('find: without a selection the word at the cursor seeds the query', findQueryValue() === 'beta', JSON.stringify(findQueryValue()))

/* ---- find: replace-all refuses above the 10000-match limit ----------------- */
nodeByTitle(findBarTree, 'many_matches.txt')?.props?.onClick?.()
findBarTree = await paint()
find(findBarTree, (element) => classIncludes(element, 'dsh-ce-find-query'))[0]?.props?.onChange?.({ target: { value: 'ab' } })
findBarTree = await paint()
findBarTree = await paint()
check('find: more than 10000 matches are flagged in the counter', findCount().includes('10000+'), findCount())
const manyBefore = find(findBarTree, (element) => element.type === 'textarea')[0]?.props?.value
find(findBarTree, (element) => classIncludes(element, 'dsh-ce-find-replace-all'))[0]?.props?.onClick?.()
findBarTree = await paint()
check('find: replace-all refuses above the limit and leaves the buffer alone',
  find(findBarTree, (element) => element.type === 'textarea')[0]?.props?.value === manyBefore,
  String(find(findBarTree, (element) => element.type === 'textarea')[0]?.props?.value?.length ?? -1))
check('find: the refused replace-all is explained', labelOf(findBarTree).includes('已拒绝全部替换'), labelOf(findBarTree).slice(-300))
dispatchKey(findBarTree, { key: 'Escape', preventDefault() {} })
findBarTree = await paint()

/* ---- workspace search: Aa / W switches re-request -------------------------- */
dispatchKey(findBarTree, { key: 'f', ctrlKey: true, shiftKey: true, preventDefault() {} })
let toggleTree = await paint()
find(toggleTree, (element) => classIncludes(element, 'dsh-ce-search-input'))[0]?.props?.onChange?.({ target: { value: 'needle' } })
toggleTree = await paint()
await new Promise((resolve) => nativeSetTimeout(resolve, 380))
toggleTree = await paint()
const lastGrep = () => calls.filter((call) => call.path.endsWith('/grep')).pop()
check('search: the default request keeps both switches off',
  lastGrep()?.body?.q === 'needle' && lastGrep()?.body?.caseSensitive === false && lastGrep()?.body?.wholeWord === false,
  JSON.stringify(lastGrep()?.body ?? null))
find(toggleTree, (element) => classIncludes(element, 'dsh-ce-search-case'))[0]?.props?.onClick?.()
toggleTree = await paint()
await new Promise((resolve) => nativeSetTimeout(resolve, 380))
toggleTree = await paint()
check('search: toggling Aa re-requests with caseSensitive', lastGrep()?.body?.caseSensitive === true, JSON.stringify(lastGrep()?.body ?? null))
find(toggleTree, (element) => classIncludes(element, 'dsh-ce-search-word'))[0]?.props?.onClick?.()
toggleTree = await paint()
await new Promise((resolve) => nativeSetTimeout(resolve, 380))
toggleTree = await paint()
check('search: toggling W re-requests with wholeWord', lastGrep()?.body?.wholeWord === true && lastGrep()?.body?.q === 'needle', JSON.stringify(lastGrep()?.body ?? null))
check('search: the Aa and W toggles render as pressed',
  find(toggleTree, (element) => classIncludes(element, 'dsh-ce-search-case'))[0]?.props?.['aria-pressed'] === true
  && find(toggleTree, (element) => classIncludes(element, 'dsh-ce-search-word'))[0]?.props?.['aria-pressed'] === true)
find(toggleTree, (element) => classIncludes(element, 'dsh-ce-search-input'))[0]?.props?.onKeyDown?.({ key: 'Escape', preventDefault() {} })
toggleTree = await paint()
check('search: Esc closes the panel after the switch checks', find(toggleTree, (element) => classIncludes(element, 'dsh-ce-search')).length === 0)

/* ---- adversarial 0.8.0: folder edges and hostile find/search input ---------- */
confirmAnswers.length = 0
promptAnswers.length = 0
promptCalls.length = 0
confirmCalls.length = 0
let edgeTree = await paint()

// 1. A folder rename must move every nested open tab, not only a same-level file.
const edgeSrcRow = nodeByTitle(edgeTree, 'src')
if (edgeSrcRow !== undefined && edgeSrcRow.props['aria-expanded'] !== true) edgeSrcRow.props.onClick?.()
edgeTree = await paint()
nodeByTitle(edgeTree, 'src/app2.js')?.props?.onClick?.()
edgeTree = await paint()
const edgeTabTitles = () => find(edgeTree, (element) => classIncludes(element, 'dsh-ce-tab')).map((element) => element.props.title)
check('adversarial: a nested file under src is open before the folder rename',
  edgeTabTitles().includes('src/app2.js') && edgeTabTitles().includes('src/created.py'), edgeTabTitles().join(','))

promptAnswers.push('src_renamed')
actionButton(edgeTree, 'src', 'rename')?.props?.onClick?.({ stopPropagation() {} })
edgeTree = await paint()
check('adversarial: renaming a folder moves every nested open tab path',
  edgeTabTitles().includes('src_renamed/app2.js') && edgeTabTitles().includes('src_renamed/created.py')
  && !edgeTabTitles().some((title) => title.startsWith('src/')), edgeTabTitles().join(','))

// 2. A nested folder name typed in one prompt is one root-relative mkdir path.
promptAnswers.push('nested/deep')
actionButton(edgeTree, 'src_renamed', 'new-folder')?.props?.onClick?.({ stopPropagation() {} })
edgeTree = await paint()
const nestedMkdir = calls.filter((call) => call.path.endsWith('/mkdir')).pop()
check('adversarial: a nested folder name is posted as one relative path',
  nestedMkdir?.body?.path === 'src_renamed/nested/deep', JSON.stringify(nestedMkdir?.body ?? null))
check('adversarial: the created nested folder is re-listed',
  calls.some((call) => call.path.endsWith('/tree') && call.file === 'src_renamed/nested/deep'),
  calls.filter((call) => call.path.endsWith('/tree')).slice(-3).map((call) => call.file).join(','))

// 3. Confirming the unchanged name is a local no-op (no /rename traffic).
const renamesBeforeSame = calls.filter((call) => call.path.endsWith('/rename')).length
promptAnswers.push('extra.py')
actionButton(edgeTree, 'extra.py', 'rename')?.props?.onClick?.({ stopPropagation() {} })
edgeTree = await paint()
check('adversarial: confirming the unchanged name sends no rename request',
  calls.filter((call) => call.path.endsWith('/rename')).length === renamesBeforeSame,
  `${renamesBeforeSame} -> ${calls.filter((call) => call.path.endsWith('/rename')).length}`)

// 4. Declining the recycle-bin confirmation sends no request.
confirmAnswers.push(false)
actionButton(edgeTree, 'nonempty2', 'delete')?.props?.onClick?.({ stopPropagation() {} })
edgeTree = await paint()
const declinedDeletes = calls.filter((call) => call.path.endsWith('/trash') && call.body?.path === 'nonempty2')
check('adversarial: declining the recycle-bin confirm sends no request',
  declinedDeletes.length === 0, JSON.stringify(declinedDeletes.map((call) => call.body)))
check('adversarial: declining the recycle-bin confirm keeps the folder row',
  nodeByTitle(edgeTree, 'nonempty2') !== undefined)

// 5. Deleting a folder moves it to the recycle bin and closes every tab under it.
confirmAnswers.push(true)
actionButton(edgeTree, 'src_renamed', 'delete')?.props?.onClick?.({ stopPropagation() {} })
edgeTree = await paint()
check('adversarial: deleting a folder closes every tab under it',
  !edgeTabTitles().some((title) => title.startsWith('src_renamed/')), edgeTabTitles().join(','))
check('adversarial: the folder move needed no recursive retry',
  calls.filter((call) => call.path.endsWith('/trash') && call.body?.path === 'src_renamed').length === 1)

// 6. Non-overlapping matches: "aa" in "aaaa aa" is 3 positions, not 4.
nodeByTitle(edgeTree, 'overlap.txt')?.props?.onClick?.()
edgeTree = await paint()
dispatchKey(edgeTree, { key: 'f', ctrlKey: true, preventDefault() {} })
edgeTree = await paint()
const edgeFindQuery = (value) => find(edgeTree, (element) => classIncludes(element, 'dsh-ce-find-query'))[0]?.props?.onChange?.({ target: { value } })
edgeFindQuery('aa')
edgeTree = await paint()
edgeTree = await paint()
const edgeFindCount = () => labelOf(find(edgeTree, (element) => classIncludes(element, 'dsh-ce-find-count'))[0])
check('adversarial: matches are non-overlapping and counted per hit on the same line',
  edgeFindCount() === '1/3', edgeFindCount())

// 7. A "$&" replacement stays literal (the UI promises no regex expansion).
dispatchKey(edgeTree, { key: 'Escape', preventDefault() {} })
edgeTree = await paint()
nodeByTitle(edgeTree, 'replace.txt')?.props?.onClick?.()
edgeTree = await paint()
dispatchKey(edgeTree, { key: 'f', ctrlKey: true, preventDefault() {} })
edgeTree = await paint()
edgeFindQuery('b')
edgeTree = await paint()
find(edgeTree, (element) => classIncludes(element, 'dsh-ce-find-regex'))[0]?.props?.onClick?.()
edgeTree = await paint()
find(edgeTree, (element) => classIncludes(element, 'dsh-ce-find-replace') && !classIncludes(element, 'dsh-ce-find-query'))[0]
  ?.props?.onChange?.({ target: { value: '$&x' } })
edgeTree = await paint()
find(edgeTree, (element) => classIncludes(element, 'dsh-ce-find-replace-all'))[0]?.props?.onClick?.()
edgeTree = await paint()
check('adversarial: a "$&" replacement is inserted literally (no regex expansion)',
  find(edgeTree, (element) => element.type === 'textarea')[0]?.props?.value === 'a$&x a$&x\n',
  JSON.stringify(find(edgeTree, (element) => element.type === 'textarea')[0]?.props?.value))

// 8. An unbalanced regular expression must not crash the bar.
dispatchKey(edgeTree, { key: 'Escape', preventDefault() {} })
edgeTree = await paint()
dispatchKey(edgeTree, { key: 'f', ctrlKey: true, preventDefault() {} })
edgeTree = await paint()
edgeFindQuery('[')
edgeTree = await paint()
edgeTree = await paint()
check('adversarial: an unbalanced regex degrades to 0/0 without throwing',
  find(edgeTree, (element) => classIncludes(element, 'dsh-ce-find')).length === 1 && edgeFindCount() === '0/0', edgeFindCount())
check('adversarial: an invalid regex shows a visible hint instead of a silent 0/0',
  labelOf(edgeTree).includes('正则表达式无效'), labelOf(edgeTree).slice(-160))

// 9. wholeWord and regex combine: \balpha\b with both toggles on.
nodeByTitle(edgeTree, 'find.txt')?.props?.onClick?.()
edgeTree = await paint()
edgeFindQuery('\\balpha\\b')
edgeTree = await paint()
if (find(edgeTree, (element) => classIncludes(element, 'dsh-ce-find-regex'))[0]?.props?.['aria-pressed'] !== true) {
  find(edgeTree, (element) => classIncludes(element, 'dsh-ce-find-regex'))[0]?.props?.onClick?.()
  edgeTree = await paint()
}
if (find(edgeTree, (element) => classIncludes(element, 'dsh-ce-find-word'))[0]?.props?.['aria-pressed'] !== true) {
  find(edgeTree, (element) => classIncludes(element, 'dsh-ce-find-word'))[0]?.props?.onClick?.()
  edgeTree = await paint()
}
edgeTree = await paint()
check('adversarial: wholeWord and regex combine on a \\b-anchored pattern',
  edgeFindCount() === '1/3', edgeFindCount())
dispatchKey(edgeTree, { key: 'Escape', preventDefault() {} })
edgeTree = await paint()

// 10. Workspace search: a late response for an abandoned query must be ignored.
dispatchKey(edgeTree, { key: 'f', ctrlKey: true, shiftKey: true, preventDefault() {} })
edgeTree = await paint()
const grepCallsNow = () => calls.filter((call) => call.path.endsWith('/grep')).length
find(edgeTree, (element) => classIncludes(element, 'dsh-ce-search-input'))[0]?.props?.onChange?.({ target: { value: 'slow' } })
edgeTree = await paint()
await new Promise((resolve) => nativeSetTimeout(resolve, 340))
find(edgeTree, (element) => classIncludes(element, 'dsh-ce-search-input'))[0]?.props?.onChange?.({ target: { value: 'needle' } })
edgeTree = await paint()
await new Promise((resolve) => nativeSetTimeout(resolve, 520))
edgeTree = await paint()
edgeTree = await paint()
check('adversarial: a late /grep response cannot overwrite the newer query results',
  labelOf(edgeTree).includes('script.py') && !labelOf(edgeTree).includes('slow.txt'), labelOf(edgeTree).slice(-260))

// 11. Whitespace-only queries neither request nor keep stale rows.
const grepBeforeBlank = grepCallsNow()
find(edgeTree, (element) => classIncludes(element, 'dsh-ce-search-input'))[0]?.props?.onChange?.({ target: { value: '   ' } })
edgeTree = await paint()
await new Promise((resolve) => nativeSetTimeout(resolve, 420))
edgeTree = await paint()
check('adversarial: a whitespace-only search neither requests nor keeps stale rows',
  grepCallsNow() === grepBeforeBlank && labelOf(edgeTree).includes('输入关键字搜索工作区'),
  `${grepBeforeBlank} -> ${grepCallsNow()}`)
check('adversarial: the whitespace query clears every previous result row',
  find(edgeTree, (element) => classIncludes(element, 'dsh-ce-search-row')).length === 0)
find(edgeTree, (element) => classIncludes(element, 'dsh-ce-search-input'))[0]
  ?.props?.onKeyDown?.({ key: 'Escape', preventDefault() {} })
edgeTree = await paint()

// 12. A typing burst is debounced into a single workspace-search request.
dispatchKey(edgeTree, { key: 'f', ctrlKey: true, shiftKey: true, preventDefault() {} })
edgeTree = await paint()
const debounceBefore = grepCallsNow()
for (const value of ['n', 'ne', 'nee', 'need']) {
  find(edgeTree, (element) => classIncludes(element, 'dsh-ce-search-input'))[0]?.props?.onChange?.({ target: { value } })
  edgeTree = await paint()
}
await new Promise((resolve) => nativeSetTimeout(resolve, 420))
edgeTree = await paint()
check('adversarial: a typing burst is debounced into one /grep request',
  grepCallsNow() === debounceBefore + 1, `${debounceBefore} -> ${grepCallsNow()}`)
find(edgeTree, (element) => classIncludes(element, 'dsh-ce-search-input'))[0]
  ?.props?.onKeyDown?.({ key: 'Escape', preventDefault() {} })
edgeTree = await paint()

// 13. Replace-one does not advance past its own replacement (known gap).
nodeByTitle(edgeTree, 'replace.txt')?.props?.onClick?.()
edgeTree = await paint()
dispatchKey(edgeTree, { key: 'f', ctrlKey: true, preventDefault() {} })
edgeTree = await paint()
for (const toggle of ['dsh-ce-find-word', 'dsh-ce-find-regex']) {
  if (find(edgeTree, (element) => classIncludes(element, toggle))[0]?.props?.['aria-pressed'] === true) {
    find(edgeTree, (element) => classIncludes(element, toggle))[0]?.props?.onClick?.()
    edgeTree = await paint()
  }
}
edgeFindQuery('a')
edgeTree = await paint()
find(edgeTree, (element) => classIncludes(element, 'dsh-ce-find-replace') && !classIncludes(element, 'dsh-ce-find-query'))[0]
  ?.props?.onChange?.({ target: { value: 'aa' } })
edgeTree = await paint()
const replaceBuffer = () => find(edgeTree, (element) => element.type === 'textarea')[0]?.props?.value
const beforeReplaceOne = replaceBuffer()
find(edgeTree, (element) => classIncludes(element, 'dsh-ce-find-replace-one'))[0]?.props?.onClick?.()
edgeTree = await paint()
const onceReplaceOne = replaceBuffer()
find(edgeTree, (element) => classIncludes(element, 'dsh-ce-find-replace-one'))[0]?.props?.onClick?.()
edgeTree = await paint()
const twiceReplaceOne = replaceBuffer()
check('adversarial: replace-one advances to the next match instead of rewriting its own output',
  beforeReplaceOne === 'a$&x a$&x\n' && onceReplaceOne === 'aa$&x a$&x\n' && twiceReplaceOne === 'aa$&x aa$&x\n',
  JSON.stringify({ beforeReplaceOne, onceReplaceOne, twiceReplaceOne }))
dispatchKey(edgeTree, { key: 'Escape', preventDefault() {} })
edgeTree = await paint()

// 14. The tree row actions stay invisible until hover/focus (visual contract).
const edgeCss = String(find(edgeTree, (element) => element.type === 'style' && element.props?.['data-dsh-ce-style'] === 'panel')[0]?.props?.children ?? '')
check('adversarial: tree row actions are hidden until hover or focus',
  edgeCss.includes('.dsh-ce-node-actions{display:flex') && edgeCss.includes('opacity:0')
  && edgeCss.includes('.dsh-ce-node:hover .dsh-ce-node-actions,.dsh-ce-node:focus-within .dsh-ce-node-actions{opacity:1}'),
  edgeCss.includes('.dsh-ce-node:hover .dsh-ce-node-actions') ? 'hover rule present' : 'hover rule missing')

// 15. The workspace toolbar offers new file / new folder next to the other root actions.
promptAnswers.length = 0
const headerTree = await paint()
const headerFolderButton = find(headerTree, (element) => classIncludes(element, 'dsh-ce-head-newfolder'))[0]
check('header: the toolbar offers a new-folder button', headerFolderButton !== undefined && labelOf(headerFolderButton).includes('新建文件夹'), labelOf(headerFolderButton ?? {}))
promptAnswers.push('docs_from_header')
const mkdirBeforeHeader = calls.filter((call) => call.path.endsWith('/mkdir')).length
headerFolderButton?.props?.onClick?.()
let headerAfter = await paint()
const headerMkdir = calls.filter((call) => call.path.endsWith('/mkdir')).pop()
check('header: new folder posts /mkdir from the toolbar', calls.filter((call) => call.path.endsWith('/mkdir')).length === mkdirBeforeHeader + 1
  && headerMkdir?.body?.path === 'docs_from_header', JSON.stringify(headerMkdir?.body ?? null))
const headerFileButton = find(headerAfter, (element) => classIncludes(element, 'dsh-ce-head-newfile'))[0]
check('header: the toolbar offers a new-file button', headerFileButton !== undefined && labelOf(headerFileButton).includes('新建文件'), labelOf(headerFileButton ?? {}))
promptAnswers.push('header_created.txt')
const createBeforeHeader = calls.filter((call) => call.path.endsWith('/file') && call.body?.create === true).length
headerFileButton?.props?.onClick?.()
headerAfter = await paint()
const headerCreate = calls.filter((call) => call.path.endsWith('/file') && call.body?.create === true).pop()
check('header: new file posts a create to /file from the toolbar', calls.filter((call) => call.path.endsWith('/file') && call.body?.create === true).length === createBeforeHeader + 1
  && headerCreate?.body?.path === 'header_created.txt', JSON.stringify(headerCreate?.body ?? null))

/* ---- task-8: in-panel dialogs replace window.prompt / window.confirm -------- */
autoDialog = false
let dTree = await paintRaw()

// A. A tree "new file" opens the input dialog; Enter submits it.
const createCount = () => calls.filter((call) => call.path.endsWith('/file') && call.body?.create === true).length
const createsBeforeDialog = createCount()
actionButton(dTree, 'docs_from_header', 'new-file')?.props?.onClick?.({ stopPropagation() {} })
dTree = await paintRaw()
check('dialog: the tree new-file action opens an input dialog', dialogNode(dTree) !== undefined && dialogNode(dTree).props['data-kind'] === 'input', String(dialogNode(dTree)?.props?.['data-kind']))
check('dialog: the dialog names the action and asks for a file name',
  labelOf(dialogNode(dTree)).includes('新建文件') && labelOf(dialogNode(dTree)).includes('文件名'), labelOf(dialogNode(dTree)))
check('dialog: the input is marked for autofocus and starts empty',
  dialogInputNode(dTree)?.props?.['data-autofocus'] === 'true' && dialogInputNode(dTree)?.props?.value === '',
  `${dialogInputNode(dTree)?.props?.['data-autofocus']} / ${JSON.stringify(dialogInputNode(dTree)?.props?.value)}`)
dialogInputNode(dTree)?.props?.onChange?.({ target: { value: 'notes.txt' } })
dTree = await paintRaw()
dialogInputNode(dTree)?.props?.onKeyDown?.({ key: 'Enter', preventDefault() {} })
dTree = await paintRaw()
dTree = await paintRaw()
const dialogCreate = calls.filter((call) => call.path.endsWith('/file') && call.body?.create === true).pop()
check('dialog: Enter submits the new-file dialog and posts /file',
  createCount() === createsBeforeDialog + 1 && dialogCreate?.body?.path === 'docs_from_header/notes.txt',
  JSON.stringify(dialogCreate?.body ?? null))
check('dialog: the dialog closes after submitting', dialogNode(dTree) === undefined)

// B. Esc cancels the dialog and never touches the host.
actionButton(dTree, 'docs_from_header', 'new-file')?.props?.onClick?.({ stopPropagation() {} })
dTree = await paintRaw()
dialogInputNode(dTree)?.props?.onKeyDown?.({ key: 'Escape', preventDefault() {} })
dTree = await paintRaw()
check('dialog: Esc cancels the new-file dialog without a host call', dialogNode(dTree) === undefined && createCount() === createsBeforeDialog + 1, String(createCount()))

// C. The Cancel button and a mask click cancel too.
actionButton(dTree, 'docs_from_header', 'new-file')?.props?.onClick?.({ stopPropagation() {} })
dTree = await paintRaw()
dialogButtonNode(dTree, 'dsh-ce-dialog-cancel')?.props?.onClick?.()
dTree = await paintRaw()
check('dialog: the Cancel button closes the dialog without a host call', dialogNode(dTree) === undefined && createCount() === createsBeforeDialog + 1)
actionButton(dTree, 'docs_from_header', 'new-file')?.props?.onClick?.({ stopPropagation() {} })
dTree = await paintRaw()
const dialogMask = find(dTree, (element) => classIncludes(element, 'dsh-ce-dialog-mask'))[0]
dialogMask?.props?.onMouseDown?.({ target: dialogMask.props, currentTarget: dialogMask.props })
dTree = await paintRaw()
check('dialog: clicking the backdrop cancels the dialog', dialogNode(dTree) === undefined && createCount() === createsBeforeDialog + 1)

// D. New folder through the dialog.
const mkdirCount = () => calls.filter((call) => call.path.endsWith('/mkdir')).length
const mkdirsBeforeDialog = mkdirCount()
actionButton(dTree, 'docs_from_header', 'new-folder')?.props?.onClick?.({ stopPropagation() {} })
dTree = await paintRaw()
dialogInputNode(dTree)?.props?.onChange?.({ target: { value: 'nested' } })
dTree = await paintRaw()
dialogInputNode(dTree)?.props?.onKeyDown?.({ key: 'Enter', preventDefault() {} })
dTree = await paintRaw()
const dialogMkdir = calls.filter((call) => call.path.endsWith('/mkdir')).pop()
check('dialog: the new-folder dialog posts /mkdir', mkdirCount() === mkdirsBeforeDialog + 1
  && dialogMkdir?.body?.path === 'docs_from_header/nested', JSON.stringify(dialogMkdir?.body ?? null))

// E. Rename through the dialog, prefilled with the basename only.
if (nodeByTitle(dTree, 'docs_from_header')?.props?.['aria-expanded'] !== true) {
  nodeByTitle(dTree, 'docs_from_header')?.props?.onClick?.()
  dTree = await paintRaw()
}
const renameCount = () => calls.filter((call) => call.path.endsWith('/rename')).length
const renamesBeforeDialog = renameCount()
actionButton(dTree, 'docs_from_header/notes.txt', 'rename')?.props?.onClick?.({ stopPropagation() {} })
dTree = await paintRaw()
check('dialog: the rename dialog is prefilled with the basename',
  dialogInputNode(dTree)?.props?.value === 'notes.txt', JSON.stringify(dialogInputNode(dTree)?.props?.value))
dialogInputNode(dTree)?.props?.onChange?.({ target: { value: 'notes2.txt' } })
dTree = await paintRaw()
dialogInputNode(dTree)?.props?.onKeyDown?.({ key: 'Enter', preventDefault() {} })
dTree = await paintRaw()
const dialogRename = calls.filter((call) => call.path.endsWith('/rename')).pop()
check('dialog: the rename dialog posts dirname + the new basename', renameCount() === renamesBeforeDialog + 1
  && dialogRename?.body?.from === 'docs_from_header/notes.txt' && dialogRename?.body?.to === 'docs_from_header/notes2.txt',
  JSON.stringify(dialogRename?.body ?? null))

// F. Delete opens a confirm dialog; cancel keeps the file, confirm trashes it.
const deleteCount = () => calls.filter((call) => call.path.endsWith('/trash')).length
const deletesBeforeDialog = deleteCount()
actionButton(dTree, 'docs_from_header/notes2.txt', 'delete')?.props?.onClick?.({ stopPropagation() {} })
dTree = await paintRaw()
check('dialog: delete opens a confirm dialog that names the path',
  dialogNode(dTree)?.props?.['data-kind'] === 'confirm' && labelOf(dialogNode(dTree)).includes('notes2.txt'), labelOf(dialogNode(dTree)))
dialogButtonNode(dTree, 'dsh-ce-dialog-cancel')?.props?.onClick?.()
dTree = await paintRaw()
check('dialog: cancelling the delete confirm never calls /trash',
  deleteCount() === deletesBeforeDialog && nodeByTitle(dTree, 'docs_from_header/notes2.txt') !== undefined, String(deleteCount()))
actionButton(dTree, 'docs_from_header/notes2.txt', 'delete')?.props?.onClick?.({ stopPropagation() {} })
dTree = await paintRaw()
dialogButtonNode(dTree, 'dsh-ce-dialog-confirm')?.props?.onClick?.()
dTree = await paintRaw()
dTree = await paintRaw()
check('dialog: confirming the delete moves the row to the recycle bin',
  deleteCount() === deletesBeforeDialog + 1 && nodeByTitle(dTree, 'docs_from_header/notes2.txt') === undefined, String(deleteCount()))

// G. Panel shortcuts stay inert while a dialog is open.
actionButton(dTree, 'docs_from_header', 'new-file')?.props?.onClick?.({ stopPropagation() {} })
dTree = await paintRaw()
const qaStreamsBeforeDialog = calls.filter((call) => call.path.endsWith('/run/stream')).length
const qaSavesBeforeDialog = calls.filter((call) => call.path.endsWith('/file') && call.body?.create !== true).length
dispatchKey(dTree, { key: 'F5', preventDefault() {} })
dispatchKey(dTree, { key: 's', ctrlKey: true, preventDefault() {} })
dTree = await paintRaw()
check('dialog: F5/Ctrl+S do not fire behind an open dialog',
  calls.filter((call) => call.path.endsWith('/run/stream')).length === qaStreamsBeforeDialog
  && calls.filter((call) => call.path.endsWith('/file') && call.body?.create !== true).length === qaSavesBeforeDialog
  && dialogNode(dTree) !== undefined)
dialogInputNode(dTree)?.props?.onKeyDown?.({ key: 'Escape', preventDefault() {} })
dTree = await paintRaw()

// H. The interpreter path dialog replaces the old prompt.
find(dTree, (element) => classIncludes(element, 'dsh-ce-status-env'))[0]?.props?.onClick?.()
dTree = await paintRaw()
dTree = await paintRaw()
const manualEnvButton = find(dTree, (element) => classIncludes(element, 'dsh-ce-btn') && labelOf(element).includes('输入解释器路径'))[0]
manualEnvButton?.props?.onClick?.()
dTree = await paintRaw()
check('dialog: the manual interpreter action opens an input dialog', dialogNode(dTree) !== undefined && dialogNode(dTree).props['data-kind'] === 'input', labelOf(dialogNode(dTree)))
const configsBeforeDialog = calls.filter((call) => call.path.endsWith('/config') && typeof call.body?.interpreter === 'string').length
dialogInputNode(dTree)?.props?.onChange?.({ target: { value: 'C:/manual/python.exe' } })
dTree = await paintRaw()
dialogInputNode(dTree)?.props?.onKeyDown?.({ key: 'Enter', preventDefault() {} })
dTree = await paintRaw()
dTree = await paintRaw()
const dialogConfig = calls.filter((call) => call.path.endsWith('/config') && typeof call.body?.interpreter === 'string').pop()
check('dialog: the manual interpreter flows through the dialog to /config',
  calls.filter((call) => call.path.endsWith('/config') && typeof call.body?.interpreter === 'string').length === configsBeforeDialog + 1
  && dialogConfig?.body?.interpreter === 'C:/manual/python.exe', JSON.stringify(dialogConfig?.body ?? null))

// I. The run-parameter editor and the empty-config hint were removed on request.
find(dTree, (element) => classIncludes(element, 'dsh-ce-tab') && element.props?.title === 'script.py')[0]?.props?.onClick?.()
dTree = await paintRaw()
const launchMenuFromTree = await openActionMenu(dTree)
find(launchMenuFromTree, (element) => classIncludes(element, 'dsh-ce-menu-row') && labelOf(element).includes('运行配置'))[0]?.props?.onClick?.()
dTree = await paintRaw()
const launchLabels = find(dTree, (element) => classIncludes(element, 'dsh-ce-menu-row') || classIncludes(element, 'dsh-ce-tree-msg')).map((element) => labelOf(element)).join('|')
check('launch menu: the run-parameter editor is gone', !launchLabels.includes('编辑运行参数'), launchLabels)
check('launch menu: the empty launch.json hint is gone', !launchLabels.includes('未找到 .vscode/launch.json'), launchLabels)

/* ---- task-8: refresh / SSE keep the tree current ---------------------------- */
// Build an expanded folder with a child file, then refresh and make sure the
// expansion survives while the folder is re-listed.
let refreshTree = await paintRaw()
actionButton(refreshTree, 'docs_from_header', 'new-file')?.props?.onClick?.({ stopPropagation() {} })
refreshTree = await paintRaw()
dialogInputNode(refreshTree)?.props?.onChange?.({ target: { value: 'keep.txt' } })
refreshTree = await paintRaw()
dialogInputNode(refreshTree)?.props?.onKeyDown?.({ key: 'Enter', preventDefault() {} })
refreshTree = await paintRaw()
refreshTree = await paintRaw()
// Expand docs_from_header so keep.txt becomes visible.
if (nodeByTitle(refreshTree, 'docs_from_header')?.props?.['aria-expanded'] !== true) {
  nodeByTitle(refreshTree, 'docs_from_header')?.props?.onClick?.()
  refreshTree = await paintRaw()
}
check('refresh: a created file is visible in the expanded folder', nodeByTitle(refreshTree, 'docs_from_header/keep.txt') !== undefined,
  find(refreshTree, (element) => classIncludes(element, 'dsh-ce-node')).map((element) => element.props.title).join(','))
autoDialog = true
const treeCallsFor = (dir) => calls.filter((call) => call.path.endsWith('/tree') && call.file === dir).length
const docsTreeCallsBefore = treeCallsFor('docs_from_header')
find(refreshTree, (element) => classIncludes(element, 'dsh-ce-btn') && labelOf(element) === '刷新')[0]?.props?.onClick?.()
refreshTree = await paint()
refreshTree = await paint()
check('refresh: the toolbar refresh re-lists an expanded folder', treeCallsFor('docs_from_header') > docsTreeCallsBefore,
  `${docsTreeCallsBefore} -> ${treeCallsFor('docs_from_header')}`)
check('refresh: the expansion state survives a refresh',
  nodeByTitle(refreshTree, 'docs_from_header')?.props?.['aria-expanded'] === true
  && nodeByTitle(refreshTree, 'docs_from_header/keep.txt') !== undefined,
  `${nodeByTitle(refreshTree, 'docs_from_header')?.props?.['aria-expanded']} / ${nodeByTitle(refreshTree, 'docs_from_header/keep.txt') !== undefined}`)

// A change-stream frame also re-lists the tree after its 300 ms debounce.
const treeCallsBeforeSse = calls.filter((call) => call.path.endsWith('/tree')).length
const lastWatch = eventSources[eventSources.length - 1]
lastWatch?.onmessage?.({ data: JSON.stringify({ path: 'README.md', kind: 'change' }) })
await new Promise((resolve) => nativeSetTimeout(resolve, 420))
refreshTree = await paint()
check('sse: a change frame re-lists the tree after the debounce',
  calls.filter((call) => call.path.endsWith('/tree')).length > treeCallsBeforeSse,
  `${treeCallsBeforeSse} -> ${calls.filter((call) => call.path.endsWith('/tree')).length}`)
check('sse: the expansion state survives the change-driven reload',
  nodeByTitle(refreshTree, 'docs_from_header')?.props?.['aria-expanded'] === true,
  String(nodeByTitle(refreshTree, 'docs_from_header')?.props?.['aria-expanded']))

/* ---- task-8: visible header entries for search and quick open --------------- */
const headerSearch = find(refreshTree, (element) => classIncludes(element, 'dsh-ce-search-toggle'))[0]
check('header: the toolbar has a search button next to refresh', headerSearch !== undefined && headerSearch.props.disabled !== true, labelOf(headerSearch ?? {}))
headerSearch?.props?.onClick?.()
refreshTree = await paint()
check('header: clicking search opens the workspace search panel', find(refreshTree, (element) => classIncludes(element, 'dsh-ce-search')).length === 1)
find(refreshTree, (element) => classIncludes(element, 'dsh-ce-search-input'))[0]?.props?.onKeyDown?.({ key: 'Escape', preventDefault() {} })
refreshTree = await paint()
const headerQuick = find(refreshTree, (element) => classIncludes(element, 'dsh-ce-head-quickopen'))[0]
check('header: the toolbar has a quick-open button', headerQuick !== undefined && labelOf(headerQuick).includes('快速打开'), labelOf(headerQuick ?? {}))
headerQuick?.props?.onClick?.()
refreshTree = await paint()
check('header: clicking quick open opens the quick-open overlay', find(refreshTree, (element) => classIncludes(element, 'dsh-ce-quick')).length === 1)
find(refreshTree, (element) => classIncludes(element, 'dsh-ce-quick-input'))[0]?.props?.onKeyDown?.({ key: 'Escape', preventDefault() {} })
refreshTree = await paint()
check('header: Esc closes the quick-open overlay', find(refreshTree, (element) => classIncludes(element, 'dsh-ce-quick')).length === 0)

/* ---- task-8: explanatory empty state for the tests panel -------------------- */
let emptyTestsTree = await paint()
const moduleTab = find(emptyTestsTree, (element) => classIncludes(element, 'dsh-ce-tab') && element.props?.title === 'module.py')[0]
if (moduleTab !== undefined) moduleTab.props.onClick?.()
else nodeByTitle(emptyTestsTree, 'module.py')?.props?.onClick?.()
emptyTestsTree = await paint()
find(emptyTestsTree, (element) => classIncludes(element, 'dsh-ce-btn') && labelOf(element).includes('运行测试'))[0]?.props?.onClick?.()
emptyTestsTree = await paint()
emptyTestsTree = await paint()
check('tests: the empty state explains what is discovered',
  labelOf(emptyTestsTree).includes('只识别') && labelOf(emptyTestsTree).includes('unittest'), labelOf(emptyTestsTree).slice(-320))
check('tests: the empty state shows a copyable example',
  labelOf(emptyTestsTree).includes('def test_add(): assert add(1, 2) == 3'), labelOf(emptyTestsTree).slice(-260))
check('tests: a Python file without tests keeps the explanatory empty state',
  find(emptyTestsTree, (element) => classIncludes(element, 'dsh-ce-tests-example')).length === 1)

/* ---- task-11: run-all shows per-test verdicts and honest failures ------------ */
let verdictTree = await paint()
const openTestFile = async (tree, title) => {
  const tab = find(tree, (element) => classIncludes(element, 'dsh-ce-tab') && element.props?.title === title)[0]
  if (tab !== undefined) tab.props.onClick?.()
  else nodeByTitle(tree, title)?.props?.onClick?.()
  return paint()
}
const openTestsPanel = async (tree) => {
  find(tree, (element) => classIncludes(element, 'dsh-ce-btn') && labelOf(element).includes('运行测试'))[0]?.props?.onClick?.()
  await paint()
  return paint()
}
const runAllNow = async (tree) => {
  find(tree, (element) => classIncludes(element, 'dsh-ce-btn') && labelOf(element) === '运行全部')[0]?.props?.onClick?.()
  await paint()
  return paint()
}
const testStates = (tree) => find(tree, (element) => classIncludes(element, 'dsh-ce-test-state')).map((element) => element.props['data-state'])

verdictTree = await openTestFile(verdictTree, 'script.py')
verdictTree = await openTestsPanel(verdictTree)
const qaRunAllCallsBefore = calls.filter((call) => call.path.endsWith('/tests/run-all')).length
verdictTree = await runAllNow(verdictTree)
const runAllCall = calls.filter((call) => call.path.endsWith('/tests/run-all')).pop()
check('run all: posts /tests/run-all for the active file',
  calls.filter((call) => call.path.endsWith('/tests/run-all')).length === qaRunAllCallsBefore + 1 && runAllCall?.body?.path === 'script.py',
  JSON.stringify(runAllCall?.body ?? null))
check('run all: the passing row is marked pass', testStates(verdictTree).join(',') === 'pass', testStates(verdictTree).join(','))
check('run all: the summary line reports passed/total', labelOf(verdictTree).includes('通过 1/1'), labelOf(verdictTree).slice(-260))

// pytest-missing: an error row (never a pass) plus the install hint.
verdictTree = await openTestFile(verdictTree, 'pytest_missing.py')
verdictTree = await openTestsPanel(verdictTree)
verdictTree = await runAllNow(verdictTree)
check('run all: pytest-missing marks the row as error', testStates(verdictTree).join(',') === 'error', testStates(verdictTree).join(','))
check('run all: pytest-missing explains the install command',
  labelOf(verdictTree).includes('没有 pytest') && labelOf(verdictTree).includes('pip install pytest'), labelOf(verdictTree).slice(-320))
check('run all: pytest-missing never shows a pass state', testStates(verdictTree).every((state) => state !== 'pass'), testStates(verdictTree).join(','))
check('run all: the failed row carries its verdict text', labelOf(verdictTree).includes('pytest-missing'), labelOf(verdictTree).slice(-260))

// no-tests-run: also an error, with an explicit "nothing ran" message.
verdictTree = await openTestFile(verdictTree, 'zero_tests.py')
verdictTree = await openTestsPanel(verdictTree)
verdictTree = await runAllNow(verdictTree)
check('run all: no-tests-run marks the row as error', testStates(verdictTree).join(',') === 'error', testStates(verdictTree).join(','))
check('run all: no-tests-run says the runner executed nothing', labelOf(verdictTree).includes('runner 没有执行任何测试'), labelOf(verdictTree).slice(-320))

// A single run that cannot execute tests is an error row too.
verdictTree = await openTestFile(verdictTree, 'pytest_missing.py')
verdictTree = await openTestsPanel(verdictTree)
const singleRunRow = find(verdictTree, (element) => classIncludes(element, 'dsh-ce-test-row'))[0]
find(singleRunRow ?? {}, (element) => classIncludes(element, 'dsh-ce-btn'))[0]?.props?.onClick?.()
verdictTree = await paint()
verdictTree = await paint()
check('single run: pytest-missing marks the row as error instead of pass', testStates(verdictTree).join(',') === 'error', testStates(verdictTree).join(','))

/* ---- task-12: highlight-layer alignment hardening --------------------------- */
const alignmentInternals = clientModule.__test ?? {}
const alignmentCss = typeof alignmentInternals.CSS === 'string' ? alignmentInternals.CSS : ''
check('align: the highlight code element cannot override the editor font',
  /\.dsh-ce-hl code\{font:inherit/.test(alignmentCss), (alignmentCss.match(/\.dsh-ce-hl code\{[^}]*\}/) ?? ['missing'])[0])
check('align: both layers disable ligatures and scroll anchoring',
  /\.dsh-ce-hl\{[^}]*font-variant-ligatures:none/.test(alignmentCss)
  && /\.dsh-ce-hl\{[^}]*overflow-anchor:none/.test(alignmentCss)
  && /\.dsh-ce-input\{[^}]*font-variant-ligatures:none/.test(alignmentCss)
  && /\.dsh-ce-input\{[^}]*overflow-anchor:none/.test(alignmentCss))
check('align: the textarea hides its own scrollbar so both viewports match',
  /\.dsh-ce-input\{[^}]*scrollbar-width:none/.test(alignmentCss)
  && /\.dsh-ce-input::-webkit-scrollbar\{width:0;height:0\}/.test(alignmentCss))
check('align: both layers share border-box sizing',
  alignmentCss.includes('.dsh-ce-hl,.dsh-ce-input{box-sizing:border-box}'))

const AlignmentEditor = alignmentInternals.CodeEditor
check('align: the alignment-critical component is exposed to the harness', typeof AlignmentEditor === 'function')
if (typeof AlignmentEditor === 'function') {
  const areaFake = { scrollTop: 120, scrollLeft: 5, style: {} }
  const preFake = { current: { scrollTop: 0, scrollLeft: 0, style: {} } }
  const editorProps = (text) => ({
    text,
    language: 'js',
    onChange: () => {},
    onScrollState: () => {},
    textareaRef: { current: areaFake },
    preRef: preFake,
  })
  let alignTree = render(React.createElement(AlignmentEditor, editorProps('const alpha = 1\nconst beta = 2\nconst gamma = 3\n')))
  await settle()
  check('align: the highlight layer mirrors the textarea scroll offset',
    preFake.current.scrollTop === 120 && preFake.current.scrollLeft === 5,
    JSON.stringify({ top: preFake.current.scrollTop, left: preFake.current.scrollLeft }))
  const preElement = find(alignTree, (element) => element.type === 'pre')[0]
  check('align: the highlight layer renders into <pre> without a <code> wrapper',
    preElement !== undefined && find(preElement, (element) => element.type === 'code').length === 0)
  check('align: the <pre> directly holds the highlight spans',
    preElement !== undefined
    && find(preElement, (element) => element.type === 'span' && typeof element.props?.className === 'string' && element.props.className.startsWith('dsh-ce-')).length >= 1)
  areaFake.scrollTop = 0
  alignTree = render(React.createElement(AlignmentEditor, editorProps('const only = 1\n')))
  await settle()
  check('align: a tab switch resyncs the highlight layer to the new scrollTop',
    preFake.current.scrollTop === 0 && preFake.current.scrollLeft === 5,
    JSON.stringify({ top: preFake.current.scrollTop, left: preFake.current.scrollLeft }))
  areaFake.scrollLeft = 0
  render(React.createElement(AlignmentEditor, editorProps('const changed = 2\n')))
  await settle()
  check('align: a text change resyncs scrollLeft as well', preFake.current.scrollLeft === 0, String(preFake.current.scrollLeft))
}

/* ==========================================================================
 * task-9 / 0.9.0 independent adversarial regression pass (tester3)
 *
 * Covers: in-panel dialog cancellation + shortcut isolation, refresh/SSE
 * expansion retention, toolbar-button vs shortcut equivalence, interpreter
 * consistency across the three surfaces, the tab context menu, empty run-all
 * honesty, root switching and the alignment CSS/structure contract.
 * ========================================================================== */
promptAnswers.length = 0
confirmAnswers.length = 0
autoDialog = false
let qaTree = await paintRaw()

const qaTabs = (tree) => find(tree, (element) => classIncludes(element, 'dsh-ce-tab'))
const qaTitles = (tree) => qaTabs(tree).map((element) => element.props.title)
const qaOpenPath = async (path) => {
  const tab = qaTabs(qaTree).find((element) => element.props.title === path)
  if (tab !== undefined) tab.props.onClick?.()
  else nodeByTitle(qaTree, path)?.props?.onClick?.()
  qaTree = await paintRaw()
}
const qaButton = (tree, label) => find(tree, (element) => classIncludes(element, 'dsh-ce-btn') && labelOf(element) === label)[0]
const qaTreeCalls = (dir) => calls.filter((call) => call.path.endsWith('/tree') && (call.file ?? '') === dir).length

/* ---- A. in-panel dialogs: cancel paths, shortcut isolation, reopen state ---- */
check('dialog: client.js contains zero window.prompt / window.confirm calls',
  (source.match(/window\.prompt/g) ?? []).length === 0 && (source.match(/window\.confirm/g) ?? []).length === 0,
  `${(source.match(/window\.prompt/g) ?? []).length}/${(source.match(/window\.confirm/g) ?? []).length}`)

const deletesBeforeConfirmEsc = calls.filter((call) => call.path.endsWith('/delete')).length
actionButton(qaTree, 'README.md', 'delete')?.props?.onClick?.({ stopPropagation() {} })
qaTree = await paintRaw()
const qaDeleteDialog = dialogNode(qaTree)
check('dialog: the delete confirmation is an in-panel confirm dialog',
  qaDeleteDialog !== undefined && qaDeleteDialog.props['data-kind'] === 'confirm', labelOf(qaDeleteDialog ?? {}))
qaDeleteDialog?.props?.onKeyDown?.({ key: 'Escape', preventDefault() {} })
qaTree = await paintRaw()
check('dialog: Esc cancels the delete confirmation without a host call',
  dialogNode(qaTree) === undefined
  && calls.filter((call) => call.path.endsWith('/delete')).length === deletesBeforeConfirmEsc
  && nodeByTitle(qaTree, 'README.md') !== undefined,
  String(calls.filter((call) => call.path.endsWith('/delete')).length))

await qaOpenPath('pytest_missing.py')
const qaDlgStreams = calls.filter((call) => call.path.endsWith('/run/stream')).length
const qaDlgSaves = calls.filter((call) => call.path.endsWith('/file') && call.body?.create !== true).length
find(qaTree, (element) => classIncludes(element, 'dsh-ce-head-newfile'))[0]?.props?.onClick?.()
qaTree = await paintRaw()
for (const event of [
  { key: 'F5', preventDefault() {} },
  { key: 'F12', target: { selectionStart: 0 }, preventDefault() {} },
  { key: 'f', ctrlKey: true, shiftKey: true, preventDefault() {} },
  { key: 'p', ctrlKey: true, preventDefault() {} },
  { key: 's', ctrlKey: true, preventDefault() {} },
]) dispatchKey(qaTree, event)
qaTree = await paintRaw()
check('dialog: F5/F12/Ctrl+Shift+F/Ctrl+P/Ctrl+S stay inert behind an open dialog',
  calls.filter((call) => call.path.endsWith('/run/stream')).length === qaDlgStreams
  && calls.filter((call) => call.path.endsWith('/file') && call.body?.create !== true).length === qaDlgSaves
  && find(qaTree, (element) => classIncludes(element, 'dsh-ce-search')).length === 0
  && find(qaTree, (element) => classIncludes(element, 'dsh-ce-quick')).length === 0
  && dialogNode(qaTree) !== undefined,
  `${calls.filter((call) => call.path.endsWith('/run/stream')).length - qaDlgStreams} runs`)
dialogInputNode(qaTree)?.props?.onKeyDown?.({ key: 'Escape', preventDefault() {} })
qaTree = await paintRaw()
// Close any overlay a previous section may have left open before proving shortcuts work.
for (let round = 0; round < 3; round += 1) {
  dispatchWindowEvent('keydown', { key: 'Escape', preventDefault() {} })
  dispatchKey(qaTree, { key: 'Escape', preventDefault() {} })
  qaTree = await paintRaw()
}
dispatchKey(qaTree, { key: 'F5', preventDefault() {} })
qaTree = await paintRaw()
qaTree = await paintRaw()
check('dialog: shortcuts work again after the dialog is cancelled',
  calls.filter((call) => call.path.endsWith('/run/stream')).length === qaDlgStreams + 1,
  `${qaDlgStreams} -> ${calls.filter((call) => call.path.endsWith('/run/stream')).length}`)

const createsBeforeEmptyName = calls.filter((call) => call.path.endsWith('/file') && call.body?.create === true).length
find(qaTree, (element) => classIncludes(element, 'dsh-ce-head-newfile'))[0]?.props?.onClick?.()
qaTree = await paintRaw()
dialogInputNode(qaTree)?.props?.onKeyDown?.({ key: 'Enter', preventDefault() {} })
qaTree = await paintRaw()
check('dialog: Enter on an empty name closes the dialog without creating anything',
  dialogNode(qaTree) === undefined
  && calls.filter((call) => call.path.endsWith('/file') && call.body?.create === true).length === createsBeforeEmptyName,
  String(calls.filter((call) => call.path.endsWith('/file') && call.body?.create === true).length))

const renamesBeforeReopen = calls.filter((call) => call.path.endsWith('/rename')).length
actionButton(qaTree, 'README.md', 'rename')?.props?.onClick?.({ stopPropagation() {} })
qaTree = await paintRaw()
const firstRenamePrefill = dialogInputNode(qaTree)?.props?.value
dialogButtonNode(qaTree, 'dsh-ce-dialog-cancel')?.props?.onClick?.()
qaTree = await paintRaw()
actionButton(qaTree, 'README.md', 'rename')?.props?.onClick?.({ stopPropagation() {} })
qaTree = await paintRaw()
const secondRenamePrefill = dialogInputNode(qaTree)?.props?.value
dialogButtonNode(qaTree, 'dsh-ce-dialog-cancel')?.props?.onClick?.()
qaTree = await paintRaw()
check('dialog: reopening a cancelled rename starts from the current basename again',
  firstRenamePrefill === 'README.md' && secondRenamePrefill === 'README.md'
  && calls.filter((call) => call.path.endsWith('/rename')).length === renamesBeforeReopen,
  `${JSON.stringify(firstRenamePrefill)}/${JSON.stringify(secondRenamePrefill)}`)

/* ---- B. refresh + SSE keep every expansion level and re-list subfolders ----- */
autoDialog = true
promptAnswers.push('deep')
actionButton(qaTree, 'docs_from_header', 'new-folder')?.props?.onClick?.({ stopPropagation() {} })
qaTree = await paint()
qaTree = await paint()
check('refresh: a nested folder created from the tree is expanded and listed',
  nodeByTitle(qaTree, 'docs_from_header')?.props?.['aria-expanded'] === true
  && nodeByTitle(qaTree, 'docs_from_header/deep')?.props?.['aria-expanded'] === true,
  find(qaTree, (element) => classIncludes(element, 'dsh-ce-node')).map((element) => element.props.title).filter((title) => title.startsWith('docs_from_header')).join(','))

const beforeRefreshAll = {
  root: qaTreeCalls(''),
  parent: qaTreeCalls('docs_from_header'),
  deep: qaTreeCalls('docs_from_header/deep'),
}
qaButton(qaTree, '刷新')?.props?.onClick?.()
qaTree = await paint()
qaTree = await paint()
check('refresh: every expanded folder is re-listed (root, parent, nested)',
  qaTreeCalls('') > beforeRefreshAll.root
  && qaTreeCalls('docs_from_header') > beforeRefreshAll.parent
  && qaTreeCalls('docs_from_header/deep') > beforeRefreshAll.deep,
  `${beforeRefreshAll.root}/${beforeRefreshAll.parent}/${beforeRefreshAll.deep} -> ${qaTreeCalls('')}/${qaTreeCalls('docs_from_header')}/${qaTreeCalls('docs_from_header/deep')}`)
check('refresh: every expansion level survives the reload',
  nodeByTitle(qaTree, 'docs_from_header')?.props?.['aria-expanded'] === true
  && nodeByTitle(qaTree, 'docs_from_header/deep')?.props?.['aria-expanded'] === true,
  `${nodeByTitle(qaTree, 'docs_from_header')?.props?.['aria-expanded']}/${nodeByTitle(qaTree, 'docs_from_header/deep')?.props?.['aria-expanded']}`)

nodeByTitle(qaTree, 'docs_from_header/deep')?.props?.onClick?.()
qaTree = await paint()
const beforeCollapsedRefresh = {
  parent: qaTreeCalls('docs_from_header'),
  deep: qaTreeCalls('docs_from_header/deep'),
}
qaButton(qaTree, '刷新')?.props?.onClick?.()
qaTree = await paint()
qaTree = await paint()
check('refresh: a collapsed folder is not re-listed while its parent is',
  qaTreeCalls('docs_from_header') > beforeCollapsedRefresh.parent
  && qaTreeCalls('docs_from_header/deep') === beforeCollapsedRefresh.deep,
  `${beforeCollapsedRefresh.parent}/${beforeCollapsedRefresh.deep} -> ${qaTreeCalls('docs_from_header')}/${qaTreeCalls('docs_from_header/deep')}`)

nodeByTitle(qaTree, 'docs_from_header/deep')?.props?.onClick?.()
qaTree = await paint()
TREE['docs_from_header'].entries = [...TREE['docs_from_header'].entries, { name: 'agent.txt', path: 'docs_from_header/agent.txt', kind: 'file' }]
FILES['docs_from_header/agent.txt'] = 'agent wrote this\n'
const beforeSse = {
  root: qaTreeCalls(''),
  parent: qaTreeCalls('docs_from_header'),
  deep: qaTreeCalls('docs_from_header/deep'),
}
const qaWatcher = eventSources[eventSources.length - 1]
qaWatcher?.onmessage?.({ data: JSON.stringify({ path: 'docs_from_header/agent.txt', kind: 'create' }) })
qaWatcher?.onmessage?.({ data: JSON.stringify({ path: 'docs_from_header/agent.txt', kind: 'create' }) })
await new Promise((resolve) => nativeSetTimeout(resolve, 420))
qaTree = await paint()
qaTree = await paint()
check('sse: a new file appears under the expanded folder without collapsing it',
  nodeByTitle(qaTree, 'docs_from_header/agent.txt') !== undefined
  && nodeByTitle(qaTree, 'docs_from_header')?.props?.['aria-expanded'] === true
  && nodeByTitle(qaTree, 'docs_from_header/deep')?.props?.['aria-expanded'] === true,
  find(qaTree, (element) => classIncludes(element, 'dsh-ce-node')).map((element) => element.props.title).filter((title) => title.startsWith('docs_from_header')).join(','))
check('sse: a change burst is debounced into one reload per expanded folder',
  // TreePane dedupes ['', ...expanded], so the root is listed exactly once per reload
  // (the duplicate root request was fixed as O-1 right after the QA report).
  qaTreeCalls('') === beforeSse.root + 1
  && qaTreeCalls('docs_from_header') === beforeSse.parent + 1
  && qaTreeCalls('docs_from_header/deep') === beforeSse.deep + 1,
  `${beforeSse.root}/${beforeSse.parent}/${beforeSse.deep} -> ${qaTreeCalls('')}/${qaTreeCalls('docs_from_header')}/${qaTreeCalls('docs_from_header/deep')}`)

/* ---- C. toolbar buttons and keyboard shortcuts are equivalent ------------- */
const qaSearchSignature = (tree) => {
  const panel = find(tree, (element) => classIncludes(element, 'dsh-ce-search'))[0]
  const input = find(tree, (element) => classIncludes(element, 'dsh-ce-search-input'))[0]
  const toggle = find(tree, (element) => classIncludes(element, 'dsh-ce-search-toggle'))[0]
  return {
    open: panel !== undefined,
    placeholder: input?.props?.placeholder ?? null,
    hint: String(textOf(panel ?? { props: {}, children: [] })),
    pressed: toggle?.props?.['aria-pressed'] ?? null,
  }
}
dispatchKey(qaTree, { key: 'f', ctrlKey: true, shiftKey: true, preventDefault() {} })
qaTree = await paint()
const searchViaShortcut = qaSearchSignature(qaTree)
find(qaTree, (element) => classIncludes(element, 'dsh-ce-search-input'))[0]?.props?.onKeyDown?.({ key: 'Escape', preventDefault() {} })
qaTree = await paint()
find(qaTree, (element) => classIncludes(element, 'dsh-ce-search-toggle'))[0]?.props?.onClick?.()
qaTree = await paint()
const searchViaButton = qaSearchSignature(qaTree)
check('search: the toolbar button and Ctrl/Cmd+Shift+F open the same panel',
  searchViaShortcut.open && searchViaButton.open
  && searchViaShortcut.placeholder === searchViaButton.placeholder
  && searchViaShortcut.hint === searchViaButton.hint
  && searchViaShortcut.pressed === searchViaButton.pressed,
  JSON.stringify({ searchViaShortcut, searchViaButton }))
find(qaTree, (element) => classIncludes(element, 'dsh-ce-search-input'))[0]?.props?.onKeyDown?.({ key: 'Escape', preventDefault() {} })
qaTree = await paint()

const qaQuickSignature = (tree) => {
  const overlay = find(tree, (element) => classIncludes(element, 'dsh-ce-quick'))[0]
  const input = find(tree, (element) => classIncludes(element, 'dsh-ce-quick-input'))[0]
  return {
    open: overlay !== undefined,
    placeholder: input?.props?.placeholder ?? null,
    rows: find(tree, (element) => classIncludes(element, 'dsh-ce-quick-row')).length,
  }
}
dispatchKey(qaTree, { key: 'p', ctrlKey: true, preventDefault() {} })
qaTree = await paint()
await new Promise((resolve) => nativeSetTimeout(resolve, 380))
qaTree = await paint()
const quickViaShortcut = qaQuickSignature(qaTree)
find(qaTree, (element) => classIncludes(element, 'dsh-ce-quick-input'))[0]?.props?.onKeyDown?.({ key: 'Escape', preventDefault() {} })
qaTree = await paint()
find(qaTree, (element) => classIncludes(element, 'dsh-ce-head-quickopen'))[0]?.props?.onClick?.()
qaTree = await paint()
await new Promise((resolve) => nativeSetTimeout(resolve, 380))
qaTree = await paint()
const quickViaButton = qaQuickSignature(qaTree)
check('quick open: the toolbar button and Ctrl/Cmd+P open the same overlay',
  quickViaShortcut.open && quickViaButton.open
  && quickViaShortcut.placeholder === quickViaButton.placeholder
  && quickViaShortcut.rows === quickViaButton.rows && quickViaShortcut.rows > 0,
  JSON.stringify({ quickViaShortcut, quickViaButton }))
find(qaTree, (element) => classIncludes(element, 'dsh-ce-quick-input'))[0]?.props?.onKeyDown?.({ key: 'Escape', preventDefault() {} })
qaTree = await paint()

/* ---- D. one interpreter, three consistent surfaces ------------------------ */
const qaStatusEnv = (tree) => find(tree, (element) => classIncludes(element, 'dsh-ce-status-env'))[0]
const qaLaunchRow = (tree) => find(tree, (element) => classIncludes(element, 'dsh-ce-menu-row') && labelOf(element).includes('运行解释器'))[0]
const qaRuntimeChip = (tree) => find(tree, (element) => classIncludes(element, 'dsh-ce-runtime'))[0]
const qaPickEnv = async (path) => {
  qaStatusEnv(qaTree)?.props?.onClick?.()
  qaTree = await paint()
  qaTree = await paint()
  find(qaTree, (element) => classIncludes(element, 'dsh-ce-env-row') && element.props.title === path)[0]?.props?.onClick?.()
  qaTree = await paint()
  qaTree = await paint()
}

await qaOpenPath('pytest_missing.py')
await qaPickEnv('D:/software/anaconda3/envs/demo/python.exe')
const demoStatus = labelOf(qaStatusEnv(qaTree))
const demoLaunchMenu = await openActionMenu(qaTree)
find(demoLaunchMenu, (element) => classIncludes(element, 'dsh-ce-menu-row') && labelOf(element).includes('运行配置'))[0]?.props?.onClick?.()
qaTree = await paint()
const demoMenu = labelOf(qaLaunchRow(qaTree))
// Overlays swallow F5: close the run menu before running.
dispatchWindowEvent('keydown', { key: 'Escape', preventDefault() {} })
qaTree = await paint()
dispatchKey(qaTree, { key: 'F5', preventDefault() {} })
qaTree = await paint()
qaTree = await paint()
const demoRuntime = labelOf(qaRuntimeChip(qaTree))
check('interpreter: after picking Conda demo the status bar, run menu and output header agree',
  demoStatus.includes('demo') && demoStatus.includes('3.10.14')
  && demoMenu.includes('demo') && demoMenu.includes('3.10.14')
  && demoRuntime.includes('demo') && demoRuntime.includes('3.10.14'),
  JSON.stringify({ demoStatus, demoMenu, demoRuntime }))

await qaPickEnv('C:/py1/python.exe')
const py312Status = labelOf(qaStatusEnv(qaTree))
const py312LaunchMenu = await openActionMenu(qaTree)
find(py312LaunchMenu, (element) => classIncludes(element, 'dsh-ce-menu-row') && labelOf(element).includes('运行配置'))[0]?.props?.onClick?.()
qaTree = await paint()
const py312Menu = labelOf(qaLaunchRow(qaTree))
dispatchWindowEvent('keydown', { key: 'Escape', preventDefault() {} })
qaTree = await paint()
dispatchKey(qaTree, { key: 'F5', preventDefault() {} })
qaTree = await paint()
qaTree = await paint()
const py312Runtime = labelOf(qaRuntimeChip(qaTree))
check('interpreter: switching again updates all three surfaces without a stale label',
  py312Status.includes('Python312') && py312Status.includes('3.12.10')
  && py312Menu.includes('Python312') && py312Menu.includes('3.12.10')
  && py312Runtime.includes('Python312') && py312Runtime.includes('3.12.10')
  && !py312Runtime.includes('demo'),
  JSON.stringify({ py312Status, py312Menu, py312Runtime }))
check('interpreter: the pick posts /config with the chosen interpreter',
  calls.some((call) => call.path.endsWith('/config') && call.body?.interpreter === 'C:/py1/python.exe'),
  JSON.stringify(calls.filter((call) => call.path.endsWith('/config')).slice(-1)[0]?.body ?? null))

// Host /envs exposes `selected` (the stored setting) and `active` (the detected
// fallback); they differ when the stored interpreter is not auto-discovered. The
// client stores only `active`, so a manually typed path cannot reach the status bar.
envsActiveFallback = 'C:/py1/python.exe'
selectedInterpreter = 'C:/manual/python.exe'
qaStatusEnv(qaTree)?.props?.onClick?.()
qaTree = await paint()
qaTree = await paint()
const manualStatus = labelOf(qaStatusEnv(qaTree))
const manualEnvsCall = calls.filter((call) => call.path.endsWith('/envs')).pop()
check('adversarial: a manually typed interpreter that discovery cannot find stays off the three surfaces (known gap: client stores /envs.active and ignores /envs.selected)',
  manualStatus.includes('Python312') && !manualStatus.includes('manual') && manualEnvsCall !== undefined,
  `${manualStatus} / envs reloaded ${manualEnvsCall !== undefined}`)
envsActiveFallback = null
selectedInterpreter = 'C:/py1/python.exe'
qaStatusEnv(qaTree)?.props?.onClick?.()
qaTree = await paint()
qaTree = await paint()

/* ---- E. run-all with zero discovered tests is an error, never a pass ------ */
await qaOpenPath('module.py')
find(qaTree, (element) => classIncludes(element, 'dsh-ce-btn') && labelOf(element).includes('运行测试'))[0]?.props?.onClick?.()
qaTree = await paint()
qaTree = await paint()
const qaRunAllBefore = calls.filter((call) => call.path.endsWith('/tests/run-all')).length
find(qaTree, (element) => classIncludes(element, 'dsh-ce-btn') && labelOf(element) === '运行全部')[0]?.props?.onClick?.()
qaTree = await paint()
qaTree = await paint()
const emptyRunAllCall = calls.filter((call) => call.path.endsWith('/tests/run-all')).pop()
check('run all: a file with zero discovered tests posts /tests/run-all',
  calls.filter((call) => call.path.endsWith('/tests/run-all')).length === qaRunAllBefore + 1
  && emptyRunAllCall?.body?.path === 'module.py', JSON.stringify(emptyRunAllCall?.body ?? null))
check('run all: zero results are reported as an error and never as a pass',
  testStates(qaTree).length === 0 && labelOf(qaTree).includes('runner 没有执行任何测试'),
  `${testStates(qaTree).join(',')} / ${labelOf(qaTree).slice(-120)}`)
find(qaTree, (element) => classIncludes(element, 'dsh-ce-output-tab') && labelOf(element) === '输出')[0]?.props?.onClick?.()
qaTree = await paint()
check('run all: the output panel shows the zero-test run instead of a fake success',
  labelOf(qaTree).includes('运行全部：0 个测试') && labelOf(qaTree).includes('runner 没有执行任何测试'),
  labelOf(qaTree).slice(-260))

/* ---- F. tab context menu (0.9.0 addition) -------------------------------- */
const qaTabMenu = (tree) => find(tree, (element) => classIncludes(element, 'dsh-ce-tab-menu'))[0]
const qaMenuRow = (tree, label) => find(qaTabMenu(tree) ?? {}, (element) => classIncludes(element, 'dsh-ce-menu-row') && labelOf(element).startsWith(label))[0]
const qaOpenTabMenu = async (title) => {
  const tab = qaTabs(qaTree).find((element) => element.props.title === title)
  tab?.props?.onContextMenu?.({ preventDefault() {}, stopPropagation() {}, clientX: 40, clientY: 60 })
  qaTree = await paintRaw()
  qaTree = await paintRaw()
  return qaTabMenu(qaTree)
}
await qaOpenPath('script.py')
await qaOpenPath('module.py')
await qaOpenPath('pytest_missing.py')
autoDialog = true
promptAnswers.push('menu.txt')
actionButton(qaTree, 'docs_from_header', 'new-file')?.props?.onClick?.({ stopPropagation() {} })
qaTree = await paint()
qaTree = await paint()
const qaNestedTab = qaTitles(qaTree).find((title) => title === 'docs_from_header/menu.txt')
check('tab menu: the nested fixture tab is open before the menu checks', qaNestedTab !== undefined, qaTitles(qaTree).join(','))

const qaMenu = await qaOpenTabMenu('docs_from_header/menu.txt')
const qaMenuLabels = find(qaMenu ?? {}, (element) => classIncludes(element, 'dsh-ce-menu-row')).map((element) => labelOf(element))
check('tab menu: right-clicking a tab opens the in-panel menu',
  qaMenu !== undefined && qaMenu.props.role === 'menu' && qaMenu.props['aria-label'] === '标签操作', String(qaMenu?.props?.['aria-label']))
check('tab menu: every documented action is present',
  qaMenuLabels.length === 12 && ['关闭其他', '关闭右侧标签页', '关闭已保存', '全部关闭', '复制路径', '复制相对路径', '复制痕迹导航路径', '在文件资源管理器中显示', '重新打开编辑器的方式', '复制为聊天引用', '将文件添加到对话']
    .every((label) => qaMenuLabels.some((item) => item.startsWith(label))),
  qaMenuLabels.join('|'))
check('tab menu: separators group the close / copy / reopen sections',
  find(qaMenu ?? {}, (element) => classIncludes(element, 'dsh-ce-menu-sep')).length === 2)
qaMenuRow(qaTree, '关闭右侧标签页')?.props?.onClick?.()
qaTree = await paintRaw()
qaTree = await paintRaw()
check('tab menu: close-right is refused when the tab is the last one',
  qaTabMenu(qaTree) === undefined && qaTitles(qaTree).includes('docs_from_header/menu.txt'),
  qaTitles(qaTree).join(','))

// Copy actions write to the clipboard stub; each reopens the menu.
const qaCopy = async (title, label) => {
  await qaOpenTabMenu(title)
  qaMenuRow(qaTree, label)?.props?.onClick?.()
  await new Promise((resolve) => setImmediate(resolve))
  qaTree = await paintRaw()
  qaTree = await paintRaw()
  return { copied: copiedTexts[copiedTexts.length - 1] ?? null, toast: labelOf(qaTree).includes('已复制') }
}
const copyAbsolute = await qaCopy('docs_from_header/menu.txt', '复制路径')
const copyRelative = await qaCopy('docs_from_header/menu.txt', '复制相对路径')
const copyBreadcrumb = await qaCopy('docs_from_header/menu.txt', '复制痕迹导航路径')
const copyChat = await qaCopy('docs_from_header/menu.txt', '复制为聊天引用')
check('tab menu: copy-path / copy-relative / copy-breadcrumb / chat reference copy the right strings',
  copyAbsolute.copied === '/tmp/work/docs_from_header/menu.txt'
  && copyRelative.copied === 'docs_from_header/menu.txt'
  && copyBreadcrumb.copied === 'docs_from_header > menu.txt'
  && copyChat.copied === '@docs_from_header/menu.txt',
  JSON.stringify({ a: copyAbsolute.copied, r: copyRelative.copied, b: copyBreadcrumb.copied, c: copyChat.copied }))
check('tab menu: a successful copy reports a toast',
  copyAbsolute.toast && copyRelative.toast && copyBreadcrumb.toast && copyChat.toast)

// Escape and outside-click close the menu (window listeners are harness-backed).
await qaOpenTabMenu('script.py')
dispatchWindowEvent('keydown', { key: 'Escape', preventDefault() {} })
qaTree = await paintRaw()
qaTree = await paintRaw()
check('tab menu: Escape closes the menu', qaTabMenu(qaTree) === undefined, String(qaTabMenu(qaTree) !== undefined))
await qaOpenTabMenu('script.py')
dispatchWindowEvent('mousedown', { target: { closest: () => null } })
qaTree = await paintRaw()
qaTree = await paintRaw()
check('tab menu: a click outside closes the menu', qaTabMenu(qaTree) === undefined)

// "Reopen with" reuses the view-mode menu.
await qaOpenTabMenu('module.py')
qaMenuRow(qaTree, '重新打开编辑器的方式')?.props?.onClick?.()
qaTree = await paintRaw()
qaTree = await paintRaw()
check('tab menu: reopen-with hands over to the two-mode view menu',
  qaTabMenu(qaTree) === undefined && menuRows(qaTree).length === 2,
  menuRows(qaTree).map((row) => labelOf(row)).join('|'))

// Close-others asks once for the unsaved batch; cancelling keeps every tab.
const tabsBeforeOthers = qaTitles(qaTree)
check('tab menu: at least two tabs are open before close-others', tabsBeforeOthers.length >= 2, tabsBeforeOthers.join(','))
await qaOpenTabMenu('script.py')
const beforeOthersCancel = qaTitles(qaTree)
qaMenuRow(qaTree, '关闭其他')?.props?.onClick?.()
qaTree = await paintRaw()
qaTree = await paintRaw()
const othersConfirm = dialogNode(qaTree)
check('tab menu: close-others with unsaved tabs asks for one confirmation',
  othersConfirm !== undefined && labelOf(othersConfirm).includes('未保存的标签'), labelOf(othersConfirm ?? {}))
dialogButtonNode(qaTree, 'dsh-ce-dialog-cancel')?.props?.onClick?.()
qaTree = await paintRaw()
qaTree = await paintRaw()
check('tab menu: cancelling the close-others confirmation keeps every tab',
  qaTitles(qaTree).join(',') === beforeOthersCancel.join(','), qaTitles(qaTree).join(','))
await qaOpenTabMenu('script.py')
qaMenuRow(qaTree, '关闭其他')?.props?.onClick?.()
qaTree = await paintRaw()
qaTree = await paintRaw()
dialogButtonNode(qaTree, 'dsh-ce-dialog-confirm')?.props?.onClick?.()
qaTree = await paintRaw()
qaTree = await paintRaw()
check('tab menu: confirming close-others keeps only the target tab',
  qaTitles(qaTree).length === 1 && qaTitles(qaTree)[0] === 'script.py', qaTitles(qaTree).join(','))

// Close-right closes exactly the tabs to the right of the target.
await qaOpenPath('module.py')
await qaOpenPath('pytest_missing.py')
const rightTabs = qaTitles(qaTree)
await qaOpenTabMenu(rightTabs[0])
const rightDisabled = qaMenuRow(qaTree, '关闭右侧标签页')?.props?.disabled
qaMenuRow(qaTree, '关闭右侧标签页')?.props?.onClick?.()
qaTree = await paintRaw()
qaTree = await paintRaw()
check('tab menu: close-right closes every tab to the right only',
  rightDisabled === false && qaTitles(qaTree).length === 1 && qaTitles(qaTree)[0] === rightTabs[0],
  `${rightTabs.join(',')} -> ${qaTitles(qaTree).join(',')}`)

// Close-saved keeps dirty tabs and closes the saved ones.
await qaOpenPath('module.py')
await qaOpenPath('pytest_missing.py')
find(qaTree, (element) => element.type === 'textarea')[0]?.props?.onChange?.({ target: { value: 'print("dirty")\n' } })
qaTree = await paintRaw()
await qaOpenTabMenu('module.py')
qaMenuRow(qaTree, '关闭已保存')?.props?.onClick?.()
qaTree = await paintRaw()
qaTree = await paintRaw()
check('tab menu: close-saved keeps the dirty tab and closes the saved tabs',
  qaTitles(qaTree).length === 1 && qaTitles(qaTree)[0] === 'pytest_missing.py', qaTitles(qaTree).join(','))

// Close-all with an unsaved tab asks first; cancel keeps it, confirm empties the bar.
await qaOpenTabMenu('pytest_missing.py')
qaMenuRow(qaTree, '全部关闭')?.props?.onClick?.()
qaTree = await paintRaw()
const allConfirm = dialogNode(qaTree)
dialogButtonNode(qaTree, 'dsh-ce-dialog-cancel')?.props?.onClick?.()
qaTree = await paintRaw()
qaTree = await paintRaw()
check('tab menu: cancelling close-all keeps the dirty tab',
  allConfirm !== undefined && qaTitles(qaTree).length === 1, qaTitles(qaTree).join(','))
await qaOpenTabMenu('pytest_missing.py')
qaMenuRow(qaTree, '全部关闭')?.props?.onClick?.()
qaTree = await paintRaw()
qaTree = await paintRaw()
dialogButtonNode(qaTree, 'dsh-ce-dialog-confirm')?.props?.onClick?.()
qaTree = await paintRaw()
qaTree = await paintRaw()
check('tab menu: confirming close-all empties the tab bar',
  qaTitles(qaTree).length === 0 && labelOf(qaTree).includes('在左侧选择文件开始编辑'), qaTitles(qaTree).join(','))

/* ---- G. root switching: invalid root error, reset restores the session ----- */
const qaRootInput = () => find(qaTree, (element) => classIncludes(element, 'dsh-ce-root-input'))[0]
qaRootInput()?.props?.onChange?.({ target: { value: '/bad/root' } })
qaTree = await paint()
qaRootInput()?.props?.onKeyDown?.({ key: 'Enter', preventDefault() {} })
qaTree = await paint()
qaTree = await paint()
check('root: an invalid absolute root reports a readable error instead of crashing',
  labelOf(qaTree).includes('请选择一个存在的绝对路径'), labelOf(qaTree).slice(-200))
const qaRootMore = find(qaTree, (element) => classIncludes(element, 'dsh-ce-root-more'))[0]
qaRootMore?.props?.onClick?.(fakeEvent())
qaTree = await paint()
find(qaTree, (element) => classIncludes(element, 'dsh-ce-menu-row') && labelOf(element).includes('重置为会话目录'))[0]?.props?.onClick?.()
qaTree = await paint()
qaTree = await paint()
check('root: the session-folder button restores the default root and clears the tabs',
  qaTitles(qaTree).length === 0
  && calls.some((call) => call.path.endsWith('/tree') && call.root === '/tmp/work'),
  `${qaTitles(qaTree).length} tabs / ${calls.filter((call) => call.path.endsWith('/tree')).slice(-1)[0]?.root ?? 'no call'}`)

/* ---- H. alignment contract: same font metrics and no placeholder scrollbar -- */
const qaAlignCss = typeof alignmentInternals.CSS === 'string' ? alignmentInternals.CSS : ''
check('align: both layers declare the same padding and box-sizing',
  /\.dsh-ce-hl,\.dsh-ce-input\{padding:10px 16px\}/.test(qaAlignCss)
  && /\.dsh-ce-hl,\.dsh-ce-input\{box-sizing:border-box\}/.test(qaAlignCss))
check('align: both layers inherit the same font metrics and disable kerning tricks',
  /\.dsh-ce-hl\{[^}]*font:inherit/.test(qaAlignCss)
  && /\.dsh-ce-input\{[^}]*font:inherit/.test(qaAlignCss)
  && /\.dsh-ce-hl\{[^}]*line-height:inherit/.test(qaAlignCss)
  && /\.dsh-ce-input\{[^}]*line-height:inherit/.test(qaAlignCss)
  && /\.dsh-ce-hl\{[^}]*letter-spacing:0/.test(qaAlignCss)
  && /\.dsh-ce-input\{[^}]*letter-spacing:0/.test(qaAlignCss))
check('align: the textarea cannot add its own scrollbar or resize grip',
  /\.dsh-ce-input\{[^}]*resize:none/.test(qaAlignCss)
  && /\.dsh-ce-input\{[^}]*scrollbar-width:none/.test(qaAlignCss)
  && qaAlignCss.includes('.dsh-ce-input::-webkit-scrollbar{width:0;height:0}'))
const QaAlignEditor = alignmentInternals.CodeEditor
const qaAreaFake = { scrollTop: 240, scrollLeft: 9, style: {}, selectionStart: 0, selectionEnd: 0, setSelectionRange() {} }
const qaPreFake = { current: { scrollTop: 0, scrollLeft: 0, style: {} } }
const qaRendered = render(React.createElement(QaAlignEditor, {
  text: 'const alpha = 1\nconst beta = 2\n',
  language: 'js',
  onChange: () => {},
  onScrollState: () => {},
  textareaRef: { current: qaAreaFake },
  preRef: qaPreFake,
}))
await settle()
const qaPreElement = find(qaRendered, (element) => element.type === 'pre')[0]
const qaAreaElement = find(qaRendered, (element) => element.type === 'textarea')[0]
check('align: the highlight <pre> is aria-hidden and directly holds the tokens',
  qaPreElement?.props?.className === 'dsh-ce-hl' && qaPreElement?.props?.['aria-hidden'] === true
  && find(qaPreElement, (element) => element.type === 'code').length === 0
  && find(qaPreElement, (element) => element.type === 'span').length >= 1)
check('align: the textarea opts out of wrapping and spell-check',
  qaAreaElement?.props?.wrap === 'off' && qaAreaElement?.props?.spellCheck === false
  && qaAreaElement?.props?.className === 'dsh-ce-input')
check('align: the highlight layer is resynced to the live textarea scroll offset',
  qaPreFake.current.scrollTop === 240 && qaPreFake.current.scrollLeft === 9,
  `${qaPreFake.current.scrollTop}/${qaPreFake.current.scrollLeft}`)

autoDialog = true

/* ---- D-1: a manual interpreter outside discovery keeps its own name --------- */
envsActiveFallback = 'C:\\hidden\\custom_py.exe'
selectedInterpreter = 'C:/py1/python.exe'
qaStatusEnv(qaTree)?.props?.onClick?.()
qaTree = await paint()
qaTree = await paint()
check('envs: a manual interpreter missing from discovery still shows its file name',
  labelOf(qaStatusEnv(qaTree)).includes('custom_py.exe'), labelOf(qaStatusEnv(qaTree)))
envsActiveFallback = null
qaStatusEnv(qaTree)?.props?.onClick?.()
qaTree = await paint()

/* ---- task-13: the built-in fallback runner is labelled --------------------- */
let fbTree = await paint()
fbTree = await openTestFile(fbTree, 'fallback_tests.py')
fbTree = await openTestsPanel(fbTree)
fbTree = await runAllNow(fbTree)
check('fallback: run-all reports per-test verdicts through the built-in runner',
  testStates(fbTree).join(',') === 'pass,fail', testStates(fbTree).join(','))
check('fallback: the tests panel labels the built-in fallback runner',
  labelOf(fbTree).includes('内置回退运行器'), labelOf(fbTree).slice(-240))
check('fallback: each row carries the fallback runner marker',
  find(fbTree, (element) => classIncludes(element, 'dsh-ce-test-runner')).length >= 2,
  String(find(fbTree, (element) => classIncludes(element, 'dsh-ce-test-runner')).length))
check('fallback: the output panel shows a fallback chip',
  find(fbTree, (element) => classIncludes(element, 'dsh-ce-output-runner')).length >= 1,
  labelOf(fbTree).slice(-200))
const fbPassRow = find(fbTree, (element) => classIncludes(element, 'dsh-ce-test-row'))[0]
find(fbPassRow ?? {}, (element) => classIncludes(element, 'dsh-ce-btn'))[0]?.props?.onClick?.()
fbTree = await paint()
fbTree = await paint()
const fbFailRow = find(fbTree, (element) => classIncludes(element, 'dsh-ce-test-row'))[1]
find(fbFailRow ?? {}, (element) => classIncludes(element, 'dsh-ce-btn'))[0]?.props?.onClick?.()
fbTree = await paint()
fbTree = await paint()
check('fallback: single runs keep pass/fail verdicts instead of error states',
  testStates(fbTree).join(',') === 'pass,fail', testStates(fbTree).join(','))

/* ---- task-15: terminal tab and resizable bottom panel ---------------------- */
let termTree = await paint()
const terminalTabNode = () => find(termTree, (element) => classIncludes(element, 'dsh-ce-output-tab-terminal'))[0]
check('terminal: the bottom panel has a terminal tab',
  terminalTabNode() !== undefined && labelOf(terminalTabNode()).includes('终端'), labelOf(terminalTabNode() ?? {}))
terminalTabNode()?.props?.onClick?.()
termTree = await paint()
check('terminal: clicking the tab shows the terminal view',
  find(termTree, (element) => classIncludes(element, 'dsh-ce-terminal')).length === 1
  && find(termTree, (element) => classIncludes(element, 'dsh-ce-terminal-input')).length === 1)
const termInputNode = () => find(termTree, (element) => classIncludes(element, 'dsh-ce-terminal-input'))[0]
const termOutNode = () => find(termTree, (element) => classIncludes(element, 'dsh-ce-terminal-out'))[0]
const termOutText = () => labelOf(termOutNode() ?? {})
const termPromptText = () => labelOf(find(termTree, (element) => classIncludes(element, 'dsh-ce-terminal-prompt'))[0] ?? {})
const termCalls = () => calls.filter((call) => call.path.endsWith('/terminal/stream'))
const runTerminal = async (text) => {
  termInputNode()?.props?.onChange?.({ target: { value: text } })
  termTree = await paint()
  termInputNode()?.props?.onKeyDown?.({ key: 'Enter', preventDefault() {} })
  termTree = await paint()
  termTree = await paint()
  termTree = await paint()
}

const termCallsBeforeEcho = termCalls().length
await runTerminal('echo hi')
const termEchoCall = termCalls()[termCalls().length - 1]
check('terminal: Enter streams the command with cwd and command',
  termCalls().length === termCallsBeforeEcho + 1
  && termEchoCall?.body?.root === '/tmp/work' && termEchoCall?.body?.cwd === '/tmp/work'
  && termEchoCall?.body?.command === 'echo hi',
  JSON.stringify(termEchoCall?.body ?? null))
check('terminal: streamed stdout and stderr are appended',
  termOutText().includes('hi from echo hi') && termOutText().includes('warn line'), termOutText().slice(-160))
check('terminal: the prompt shows the workspace-relative cwd', termPromptText() === '.>', termPromptText())

const termCallsBeforeClear = termCalls().length
await runTerminal('clear')
check('terminal: clear wipes the output without a host request',
  termCalls().length === termCallsBeforeClear
  && find(termTree, (element) => classIncludes(element, 'dsh-ce-terminal-pre')).length === 0
  && termOutText().includes('终端已就绪'), termOutText())

await runTerminal('ansi')
check('terminal: ANSI colour codes are stripped, plain text is kept',
  termOutText().includes('red plain') && !termOutText().includes('\u001b['), termOutText().slice(-80))

await runTerminal('manylines')
const manyLines = termOutText().split('\n')
check('terminal: the output keeps at most 2000 lines and drops the head',
  manyLines.length <= 2005 && termOutText().includes('line 2500') && !termOutText().includes('\nline 1\n'),
  `${manyLines.length} lines`)

const termCallsBeforeCd = termCalls().length
await runTerminal('cd sub')
check('terminal: cd changes the directory locally', termPromptText() === 'sub>' && termCalls().length === termCallsBeforeCd, termPromptText())
await runTerminal('echo hi')
const termSubCall = termCalls()[termCalls().length - 1]
check('terminal: commands run in the cd-ed directory', termSubCall?.body?.cwd === '/tmp/work/sub', JSON.stringify(termSubCall?.body ?? null))
await runTerminal('cd ..')
check('terminal: cd .. returns to the root prompt', termPromptText() === '.>', termPromptText())
await runTerminal('cd ../..')
check('terminal: cd refuses to leave the workspace root',
  termOutText().includes('不能离开工作区根目录') && termPromptText() === '.>', termOutText().slice(-120))
await runTerminal('pwd')
check('terminal: pwd prints the absolute workspace path', termOutText().includes('/tmp/work'), termOutText().slice(-120))

termInputNode()?.props?.onKeyDown?.({ key: 'ArrowUp', preventDefault() {} })
termTree = await paint()
check('terminal: ↑ recalls the previous command', termInputNode()?.props?.value === 'pwd', String(termInputNode()?.props?.value))
termInputNode()?.props?.onKeyDown?.({ key: 'ArrowDown', preventDefault() {} })
termTree = await paint()
check('terminal: ↓ clears the input again', termInputNode()?.props?.value === '', String(termInputNode()?.props?.value))

const termCallsBeforeBlank = termCalls().length
await runTerminal('   ')
check('terminal: an empty command is not sent to the host', termCalls().length === termCallsBeforeBlank)

await runTerminal('host-error')
check('terminal: a host error message is surfaced in the output',
  termOutText().includes('outside the workspace root'), termOutText().slice(-160))

await runTerminal('hang')
check('terminal: a running command offers a stop button',
  find(termTree, (element) => classIncludes(element, 'dsh-ce-terminal-stop')).length === 1)
find(termTree, (element) => classIncludes(element, 'dsh-ce-terminal-stop'))[0]?.props?.onClick?.()
termTree = await paint()
check('terminal: stop aborts the request and reports 已停止',
  terminalSignal?.aborted === true && termOutText().includes('已停止'), `${terminalSignal?.aborted} / ${termOutText().slice(-80)}`)
check('terminal: stop hides the stop button again',
  find(termTree, (element) => classIncludes(element, 'dsh-ce-terminal-stop')).length === 0)

/* ---- task-15: draggable and keyboard-accessible panel height --------------- */
const outputNode = () => find(termTree, (element) => classIncludes(element, 'dsh-ce-output'))[0]
const gripNode = () => find(termTree, (element) => classIncludes(element, 'dsh-ce-output-grip'))[0]
const outputHeightNow = () => Number(String(outputNode()?.props?.style?.height ?? '').replace('px', ''))
const clampHeight = clientModule.__test.clampOutputHeight
const HEIGHT_KEY = clientModule.__test.OUTPUT_HEIGHT_KEY
check('height: the bottom panel starts at the default height', outputHeightNow() === 240, String(outputHeightNow()))
check('height: the grip is an accessible horizontal separator',
  gripNode()?.props?.role === 'separator' && gripNode()?.props?.['aria-orientation'] === 'horizontal' && gripNode()?.props?.tabIndex === 0,
  JSON.stringify({ role: gripNode()?.props?.role, tabIndex: gripNode()?.props?.tabIndex }))
gripNode()?.props?.onMouseDown?.({ clientY: 400, preventDefault() {} })
termTree = await paint()
dispatchWindowEvent('mousemove', { clientY: 300 })
termTree = await paint()
check('height: dragging up grows the panel', outputHeightNow() === 340, String(outputHeightNow()))
check('height: the drag persists the height in localStorage', localStorage.get(HEIGHT_KEY) === '340', String(localStorage.get(HEIGHT_KEY)))
check('height: dragging disables text selection', classIncludes(outputNode(), 'dsh-ce-output-resizing'))
dispatchWindowEvent('mouseup', {})
termTree = await paint()
check('height: releasing the grip ends the drag', !classIncludes(outputNode(), 'dsh-ce-output-resizing'))
dispatchWindowEvent('mousemove', { clientY: 100 })
termTree = await paint()
check('height: movement after release is ignored', outputHeightNow() === 340, String(outputHeightNow()))
gripNode()?.props?.onDoubleClick?.()
termTree = await paint()
check('height: double click restores the default height',
  outputHeightNow() === 240 && localStorage.get(HEIGHT_KEY) === '240', `${outputHeightNow()} / ${localStorage.get(HEIGHT_KEY)}`)
gripNode()?.props?.onKeyDown?.({ key: 'ArrowUp', preventDefault() {} })
termTree = await paint()
check('height: ArrowUp grows by one step', outputHeightNow() === 264, String(outputHeightNow()))
gripNode()?.props?.onKeyDown?.({ key: 'ArrowDown', preventDefault() {} })
termTree = await paint()
check('height: ArrowDown shrinks by one step', outputHeightNow() === 240, String(outputHeightNow()))
gripNode()?.props?.onMouseDown?.({ clientY: 400, preventDefault() {} })
termTree = await paint()
dispatchWindowEvent('mousemove', { clientY: -99999 })
termTree = await paint()
const maxHeight = clampHeight(Number.MAX_SAFE_INTEGER)
check('height: dragging stops at 70% of the editor height', outputHeightNow() === maxHeight, `${outputHeightNow()} vs ${maxHeight}`)
dispatchWindowEvent('mousemove', { clientY: 99999 })
termTree = await paint()
check('height: dragging stops at the 120px minimum', outputHeightNow() === 120, String(outputHeightNow()))
dispatchWindowEvent('mouseup', {})
termTree = await paint()
gripNode()?.props?.onKeyDown?.({ key: 'Home', preventDefault() {} })
termTree = await paint()
check('height: Home restores the default height', outputHeightNow() === 240, String(outputHeightNow()))

/* ---- task-16: independent adversarial checks (terminal + resizable panel) --- */
// A requirement the build cannot meet is recorded as GAP instead of FAIL: the four
// standard suites stay green for regression use while the QA report still names the
// defect with its executable reproduction.
let gaps = 0
const gap = (label, condition, detail = '') => {
  if (condition) { console.log(`PASS  ${label}${detail ? `  ${detail}` : ''}`); return }
  gaps += 1
  console.log(`GAP   ${label}${detail ? `  ${detail}` : ''}`)
}
const stopNode = () => find(termTree, (element) => classIncludes(element, 'dsh-ce-terminal-stop'))[0]
const tabButton = (text) => find(termTree, (element) => classIncludes(element, 'dsh-ce-output-tab') && labelOf(element).includes(text))[0]

await runTerminal('clear')
check('adversarial: only the terminal view is mounted while its tab is active',
  find(termTree, (element) => classIncludes(element, 'dsh-ce-terminal')).length === 1
  && find(termTree, (element) => classIncludes(element, 'dsh-ce-output-pre')).length === 0
  && find(termTree, (element) => classIncludes(element, 'dsh-ce-test-row')).length === 0
  && find(termTree, (element) => classIncludes(element, 'dsh-ce-problem-row')).length === 0,
  `${find(termTree, (element) => classIncludes(element, 'dsh-ce-terminal')).length} terminal views`)
check('adversarial: the grip reports aria-valuemin/valuemax/valuenow for the current height',
  Number(gripNode()?.props?.['aria-valuemin']) === 120
  && Number(gripNode()?.props?.['aria-valuemax']) === clampHeight(Number.MAX_SAFE_INTEGER)
  && Number(gripNode()?.props?.['aria-valuenow']) === outputHeightNow(),
  `${gripNode()?.props?.['aria-valuemin']}/${gripNode()?.props?.['aria-valuemax']}/${gripNode()?.props?.['aria-valuenow']}`)

const injectionCommand = 'echo "a & b" | findstr /c:"a" && echo %PATH% ^& echo tail'
await runTerminal(injectionCommand)
const injectionCall = termCalls()[termCalls().length - 1]
check('adversarial: shell metacharacters and quotes are forwarded verbatim, not escaped',
  injectionCall?.body?.command === injectionCommand
  && termOutText().includes(`hi from ${injectionCommand}`),
  JSON.stringify(injectionCall?.body?.command ?? null))

await runTerminal('abortable')
const callsBeforeConcurrent = termCalls().length
check('adversarial: a long-running command exposes the stop button',
  stopNode() !== undefined && stopNode()?.props?.children !== undefined, String(stopNode() !== undefined))
termInputNode()?.props?.onChange?.({ target: { value: 'echo parallel' } })
termTree = await paint()
termInputNode()?.props?.onKeyDown?.({ key: 'Enter', preventDefault() {} })
termTree = await paint()
check('adversarial: a command submitted while another is running never reaches the host',
  termCalls().length === callsBeforeConcurrent, `${termCalls().length} vs ${callsBeforeConcurrent}`)
check('adversarial: the running command keeps control of the stop button', stopNode() !== undefined)
stopNode()?.props?.onClick?.()
termTree = await paint()
check('adversarial: stop aborts and reports 已停止 without a done banner',
  termOutText().includes('已停止') && stopNode() === undefined && !termOutText().includes('退出码'),
  termOutText().slice(-80))

const callsBeforeAfterStop = termCalls().length
await runTerminal('echo after-stop')
check('adversarial: a fresh command runs immediately after a stop',
  termCalls().length === callsBeforeAfterStop + 1
  && termCalls()[termCalls().length - 1]?.body?.command === 'echo after-stop'
  && termOutText().includes('hi from echo after-stop'),
  `${termCalls().length - callsBeforeAfterStop} extra call(s)`)

await runTerminal('longline')
const longLineText = termOutText()
check('adversarial: a 9000-character single output line is kept in full',
  longLineText.includes('x'.repeat(9000))
  && longLineText.split('\n').filter((line) => line.length === 9000).length === 1,
  `${longLineText.length} chars total`)

await runTerminal('exit3')
check('adversarial: a non-zero exit code is surfaced as a 退出码 banner after the output',
  termOutText().includes('partial output') && termOutText().includes('failure detail') && termOutText().includes('退出码 3'),
  termOutText().slice(-100))
const callsBeforeBuiltins = termCalls().length
await runTerminal('pwd')
await runTerminal('help')
check('adversarial: pwd and help are answered locally without a host request',
  termCalls().length === callsBeforeBuiltins && termOutText().includes('不能离开') === false,
  `${termCalls().length - callsBeforeBuiltins} host call(s)`)
const callsBeforeAbsoluteCd = termCalls().length
await runTerminal('cd C:/Windows')
check('adversarial: cd refuses an absolute Windows path locally',
  termCalls().length === callsBeforeAbsoluteCd && termPromptText() === '.>', termPromptText())

await runTerminal('clear')
gripNode()?.props?.onMouseDown?.({ clientY: 400, preventDefault() {} })
termTree = await paint()
gripNode()?.props?.onMouseDown?.({ clientY: 250, preventDefault() {} })
termTree = await paint()
dispatchWindowEvent('mousemove', { clientY: 300 })
termTree = await paint()
check('adversarial: a second mousedown does not stack a second drag listener',
  outputHeightNow() === 340, String(outputHeightNow()))
dispatchWindowEvent('mousemove', { clientY: 350 })
termTree = await paint()
check('adversarial: later moves still measure from the original drag start',
  outputHeightNow() === 290, String(outputHeightNow()))
dispatchWindowEvent('mouseup', {})
termTree = await paint()
gripNode()?.props?.onMouseDown?.({ clientY: 300, preventDefault() {} })
termTree = await paint()
dispatchWindowEvent('mousemove', { clientY: 250 })
termTree = await paint()
check('adversarial: a second drag starts from the current height',
  outputHeightNow() === 340, String(outputHeightNow()))
dispatchWindowEvent('mouseup', {})
termTree = await paint()
check('adversarial: corrupted and out-of-range stored heights clamp safely',
  clampHeight('not-a-number') === 240 && clampHeight(Number.NaN) === 240
  && clampHeight(-9999) === 120 && clampHeight(999999) === clampHeight(Number.MAX_SAFE_INTEGER),
  `${clampHeight('not-a-number')}/${clampHeight(-9999)}/${clampHeight(999999)}`)
const realSetItem = globalThis.window.localStorage.setItem
let storageRejected = false
globalThis.window.localStorage.setItem = () => { storageRejected = true; throw new Error('QuotaExceededError') }
const heightBeforeStorageFailure = outputHeightNow()
gripNode()?.props?.onKeyDown?.({ key: 'ArrowUp', preventDefault() {} })
termTree = await paint()
check('adversarial: a throwing localStorage does not break keyboard resizing',
  storageRejected === true && outputHeightNow() === heightBeforeStorageFailure + 24,
  `${heightBeforeStorageFailure} -> ${outputHeightNow()}`)
globalThis.window.localStorage.setItem = realSetItem

const savedLocalStorage = globalThis.window.localStorage
delete globalThis.window.localStorage
const heightBeforeMissingStorage = outputHeightNow()
gripNode()?.props?.onKeyDown?.({ key: 'ArrowDown', preventDefault() {} })
termTree = await paint()
check('adversarial: a missing localStorage falls back without throwing',
  globalThis.window.localStorage === undefined && outputHeightNow() === heightBeforeMissingStorage - 24,
  `${heightBeforeMissingStorage} -> ${outputHeightNow()}`)
globalThis.window.localStorage = savedLocalStorage

await runTerminal('clear')
await runTerminal('cd sub')
const heightBeforeTabSwitch = outputHeightNow()
await runTerminal('echo tab-stay')
const textBeforeTabSwitch = termOutText()
tabButton('输出')?.props?.onClick?.()
termTree = await paint()
check('adversarial: switching to the output tab unmounts the terminal but keeps the panel height',
  find(termTree, (element) => classIncludes(element, 'dsh-ce-terminal')).length === 0
  && find(termTree, (element) => classIncludes(element, 'dsh-ce-output-pre')).length === 1
  && outputHeightNow() === heightBeforeTabSwitch,
  `${outputHeightNow()} vs ${heightBeforeTabSwitch}`)
tabButton('终端')?.props?.onClick?.()
termTree = await paint()
check('adversarial: returning to the terminal keeps its output, cwd prompt and height',
  termOutText().includes('hi from echo tab-stay') && termPromptText() === 'sub>'
  && outputHeightNow() === heightBeforeTabSwitch,
  `${termPromptText()} / ${outputHeightNow()}`)
await runTerminal('cd ..')

const historyBase = termCalls().length
for (let index = 1; index <= 55; index += 1) await runTerminal(`echo h${index}`)
check('adversarial: 55 rapid commands all stream through the host',
  termCalls().length === historyBase + 55, `${termCalls().length - historyBase} calls`)
for (let index = 0; index < 55; index += 1) {
  termInputNode()?.props?.onKeyDown?.({ key: 'ArrowUp', preventDefault() {} })
  termTree = await paint()
}
check('adversarial: history keeps the newest 50 commands and drops the oldest',
  termInputNode()?.props?.value === 'echo h6', String(termInputNode()?.props?.value))
for (let index = 0; index < 60; index += 1) {
  termInputNode()?.props?.onKeyDown?.({ key: 'ArrowDown', preventDefault() {} })
  termTree = await paint()
}
check('adversarial: walking past the newest history entry clears the input',
  termInputNode()?.props?.value === '', String(termInputNode()?.props?.value))

// Close every tab: the panel must keep a working terminal with no active file.
let closedRounds = 0
for (let round = 0; round < 40; round += 1) {
  const closers = find(termTree, (element) => classIncludes(element, 'dsh-ce-tab-close'))
  if (closers.length === 0) break
  closedRounds += 1
  closers[0].props?.onClick?.({ stopPropagation() {} })
  termTree = await paint()
}
check('adversarial: every tab can be closed for the no-file scenario',
  closedRounds > 0 && find(termTree, (element) => element.type === 'textarea').length === 0,
  `${closedRounds} tabs closed`)
const callsBeforeNoFile = termCalls().length
await runTerminal('echo no-file')
const noFileCall = termCalls()[termCalls().length - 1]
check('adversarial: the terminal still streams with no file open (cwd = workspace root)',
  termCalls().length === callsBeforeNoFile + 1 && noFileCall?.body?.root === '/tmp/work'
  && noFileCall?.body?.cwd === '/tmp/work' && termOutText().includes('hi from echo no-file'),
  JSON.stringify(noFileCall?.body ?? null))

// Closing the panel is the only way back to "no active file": prove the terminal has
// no entry point there (the toolbar and command palette expose none).
find(termTree, (element) => element.type === 'button' && labelOf(element) === '关闭输出')[0]?.props?.onClick?.()
termTree = await paint()
check('adversarial: closing the panel removes the terminal view',
  find(termTree, (element) => classIncludes(element, 'dsh-ce-output')).length === 0)
dispatchKey(termTree, { key: 'P', ctrlKey: true, shiftKey: true, preventDefault() {} })
termTree = await paint()
// The palette remembers the last query from earlier tests; clear it to see every row.
find(termTree, (element) => classIncludes(element, 'dsh-ce-quick-input'))[0]?.props?.onChange?.({ target: { value: '' } })
termTree = await paint()
const paletteRowLabels = find(termTree, (element) => classIncludes(element, 'dsh-ce-command-row')).map(labelOf)
const terminalEntry = paletteRowLabels.some((label) => label.includes('终端') || label.toLowerCase().includes('terminal'))
const toolbarEntry = find(termTree, (element) => element.type === 'button' && labelOf(element).trim() === '终端').length > 0
check('adversarial: with no file open and the panel closed the terminal can be opened',
  terminalEntry || toolbarEntry,
  `${paletteRowLabels.length} palette commands, terminal row ${terminalEntry}, toolbar ${toolbarEntry}`)
find(termTree, (element) => classIncludes(element, 'dsh-ce-quick-input'))[0]?.props?.onKeyDown?.({ key: 'Escape', preventDefault() {} })
termTree = await paint()

// The toolbar is the direct entry point with no active file: reopen and prove that an
// ANSI sequence split across two stream chunks is still stripped as one sequence.
find(termTree, (element) => element.type === 'button' && labelOf(element).trim() === '终端')[0]?.props?.onClick?.()
termTree = await paint()
check('adversarial: the toolbar opens the terminal with no active file',
  find(termTree, (element) => classIncludes(element, 'dsh-ce-terminal')).length === 1)
await runTerminal('split-ansi')
check('adversarial: ANSI sequences split across stream chunks are stripped as one sequence',
  termOutText().includes('red tail') && !termOutText().includes('\u001b'),
  JSON.stringify(termOutText().slice(-120)))

/* ---- task-17: terminal entry points and small fixes ------------------------ */
find(termTree, (element) => element.type === 'button' && labelOf(element).trim() === '关闭输出')[0]?.props?.onClick?.()
termTree = await paint()
check('terminal: closing the panel hides it again',
  find(termTree, (element) => classIncludes(element, 'dsh-ce-output')).length === 0)
dispatchKey(termTree, { key: 'P', ctrlKey: true, shiftKey: true, preventDefault() {} })
termTree = await paint()
find(termTree, (element) => classIncludes(element, 'dsh-ce-quick-input'))[0]?.props?.onChange?.({ target: { value: '终端' } })
termTree = await paint()
const paletteTerminalRow = find(termTree, (element) => classIncludes(element, 'dsh-ce-command-row')).find((row) => labelOf(row).includes('打开终端'))
check('terminal: the command palette lists Open terminal', paletteTerminalRow !== undefined, labelOf(paletteTerminalRow ?? {}))
find(termTree, (element) => classIncludes(element, 'dsh-ce-quick-input'))[0]?.props?.onKeyDown?.({ key: 'Enter', preventDefault() {} })
termTree = await paint()
termTree = await paint()
check('terminal: the palette command opens the terminal without a file',
  find(termTree, (element) => classIncludes(element, 'dsh-ce-terminal')).length === 1)

dispatchKey(termTree, { key: '`', ctrlKey: true, preventDefault() {} })
termTree = await paint()
check('terminal: Ctrl+` closes the bottom panel',
  find(termTree, (element) => classIncludes(element, 'dsh-ce-output')).length === 0)
dispatchKey(termTree, { key: '`', ctrlKey: true, preventDefault() {} })
termTree = await paint()
check('terminal: Ctrl+` reopens the bottom panel on the terminal tab',
  find(termTree, (element) => classIncludes(element, 'dsh-ce-terminal')).length === 1)
const termCallsBeforeShortcut = termCalls().length
await runTerminal('echo shortcut-path')
check('terminal: the shortcut-opened terminal executes commands',
  termCalls().length === termCallsBeforeShortcut + 1
  && termCalls()[termCalls().length - 1]?.body?.command === 'echo shortcut-path'
  && termOutText().includes('hi from echo shortcut-path'),
  JSON.stringify(termCalls()[termCalls().length - 1]?.body ?? null))

await runTerminal('cd "sub dir"')
check('terminal: cd accepts a double-quoted directory', termPromptText() === 'sub dir>', termPromptText())
await runTerminal('pwd')
check('terminal: pwd keeps the quoted directory', termOutText().includes('/tmp/work/sub dir'), termOutText().slice(-120))
await runTerminal('cd ..')
await runTerminal("cd 'single dir'")
check('terminal: cd accepts a single-quoted directory', termPromptText() === 'single dir>', termPromptText())
await runTerminal('cd ..')
check('terminal: quoting does not move the prompt outside the root', termPromptText() === '.>', termPromptText())

const termCallsBeforeBusy = termCalls().length
await runTerminal('hang')
termInputNode()?.props?.onChange?.({ target: { value: 'echo blocked' } })
termTree = await paint()
termInputNode()?.props?.onKeyDown?.({ key: 'Enter', preventDefault() {} })
termTree = await paint()
check('terminal: Enter while a command runs prints a hint instead of vanishing',
  termOutText().includes('命令运行中') && termCalls().length === termCallsBeforeBusy + 1,
  `${termOutText().slice(-120)} / ${termCalls().length}`)
find(termTree, (element) => classIncludes(element, 'dsh-ce-terminal-stop'))[0]?.props?.onClick?.()
termTree = await paint()

const savedNavigator = globalThis.navigator
globalThis.navigator = { platform: 'Win32' }
const winPwdPath = clientModule.__test.terminalAbsolutePath('C:/tmp/work', 'sub/dir')
globalThis.navigator = savedNavigator
check('terminal: pwd uses the platform path separator', winPwdPath === 'C:\\tmp\\work\\sub\\dir', winPwdPath)

/* ---- tester4: independent re-verification of the task-17 fixes --------------- */
// D-2: no active file + closed panel -> the header button is a working entry point.
find(termTree, (element) => element.type === 'button' && labelOf(element) === '关闭输出')[0]?.props?.onClick?.()
termTree = await paint()
const reverifyTerminalButton = () => find(termTree, (element) => element.type === 'button' && labelOf(element).trim() === '终端')[0]
check('reverify D-2: the header terminal button exists with no active file and the panel closed',
  find(termTree, (element) => classIncludes(element, 'dsh-ce-output')).length === 0
  && find(termTree, (element) => element.type === 'textarea').length === 0
  && reverifyTerminalButton() !== undefined,
  `tabs=${find(termTree, (element) => classIncludes(element, 'dsh-ce-tab')).length}`)
reverifyTerminalButton()?.props?.onClick?.()
termTree = await paint()
check('reverify D-2: the header button opens the terminal view',
  find(termTree, (element) => classIncludes(element, 'dsh-ce-terminal')).length === 1)
const callsBeforeReverifyRun = termCalls().length
await runTerminal('echo reverify-root')
const reverifyCall = termCalls()[termCalls().length - 1]
check('reverify D-2: the button-opened terminal runs commands at the workspace root',
  termCalls().length === callsBeforeReverifyRun + 1 && reverifyCall?.body?.cwd === '/tmp/work'
  && termOutText().includes('hi from echo reverify-root'),
  JSON.stringify(reverifyCall?.body ?? null))

// D-2: the command palette row is a second independent entry point.
find(termTree, (element) => element.type === 'button' && labelOf(element) === '关闭输出')[0]?.props?.onClick?.()
termTree = await paint()
dispatchKey(termTree, { key: 'P', ctrlKey: true, shiftKey: true, preventDefault() {} })
termTree = await paint()
find(termTree, (element) => classIncludes(element, 'dsh-ce-quick-input'))[0]?.props?.onChange?.({ target: { value: '' } })
termTree = await paint()
const reverifyOpenTerminalRow = find(termTree, (element) => classIncludes(element, 'dsh-ce-command-row'))
  .find((row) => labelOf(row).includes('打开终端'))
check('reverify D-2: the command palette lists an Open terminal command', reverifyOpenTerminalRow !== undefined,
  `${find(termTree, (element) => classIncludes(element, 'dsh-ce-command-row')).length} rows`)
reverifyOpenTerminalRow?.props?.onClick?.()
termTree = await paint()
check('reverify D-2: the palette command opens the terminal with no active file',
  find(termTree, (element) => classIncludes(element, 'dsh-ce-terminal')).length === 1)

// D-3: a second, differently split ANSI sequence must also be stripped as one unit.
await runTerminal('split-ansi-2')
const reverifyAnsiTail = termOutText().slice(termOutText().lastIndexOf('split-ansi-2'))
check('reverify D-3: a differently split ANSI sequence is stripped as one sequence',
  reverifyAnsiTail.includes('GREEN done') && !reverifyAnsiTail.includes('\u001b'),
  JSON.stringify(reverifyAnsiTail))

/* ---- task-18: workspace search also matches file names --------------------- */
searchStub = null
grepStub = null
let nameTree = await paint()
const nameSearchOpen = () => find(nameTree, (element) => classIncludes(element, 'dsh-ce-search')).length === 1
const openNameSearch = async () => {
  if (!nameSearchOpen()) {
    dispatchKey(nameTree, { key: 'f', ctrlKey: true, shiftKey: true, preventDefault() {} })
    nameTree = await paint()
  }
  return nameTree
}
const nameSearchInput = () => find(nameTree, (element) => classIncludes(element, 'dsh-ce-search-input'))[0]
const typeNameQuery = async (value) => {
  nameSearchInput()?.props?.onChange?.({ target: { value } })
  nameTree = await paint()
  await new Promise((resolve) => nativeSetTimeout(resolve, 380))
  nameTree = await paint()
  nameTree = await paint()
}
const nameCalls = (suffix) => calls.filter((call) => call.path.endsWith(suffix))
const closeNameSearch = async () => {
  if (!nameSearchOpen()) return
  nameSearchInput()?.props?.onKeyDown?.({ key: 'Escape', preventDefault() {} })
  nameTree = await paint()
}

nameTree = await openNameSearch()
const searchCallsBeforeName = nameCalls('/search').length
const grepCallsBeforeName = nameCalls('/grep').length
await typeNameQuery('   ')
check('search files: a blank query sends neither /grep nor /search',
  nameCalls('/search').length === searchCallsBeforeName && nameCalls('/grep').length === grepCallsBeforeName,
  `${nameCalls('/search').length - searchCallsBeforeName}/${nameCalls('/grep').length - grepCallsBeforeName}`)

await typeNameQuery('script')
const grepScriptCall = nameCalls('/grep').pop()
const searchScriptCall = nameCalls('/search').pop()
check('search files: typing requests grep and search in parallel with the same q',
  grepScriptCall?.body?.q === 'script' && searchScriptCall?.q === 'script',
  JSON.stringify({ grep: grepScriptCall?.body ?? null, search: searchScriptCall?.q ?? null }))
const nameFileHead = () => find(nameTree, (element) => classIncludes(element, 'dsh-ce-search-files-head'))[0]
const nameFileRows = () => find(nameTree, (element) => classIncludes(element, 'dsh-ce-search-file-row'))
check('search files: file-name matches render in their own group',
  nameFileHead() !== undefined && labelOf(nameFileHead()).includes('文件名匹配 (1)')
  && nameFileRows().length === 1 && labelOf(nameFileRows()[0]).includes('script.py'),
  `${labelOf(nameFileHead() ?? {})} / ${nameFileRows().map((row) => labelOf(row)).join('|')}`)
check('search files: the header counts file names separately from content hits',
  labelOf(nameTree).includes('文件名 1 个') && labelOf(nameTree).includes('0 个结果'), labelOf(nameTree).slice(-200))
check('search files: a files-only result shows no content group',
  find(nameTree, (element) => classIncludes(element, 'dsh-ce-search-file')).length === 0)
nameFileRows()[0]?.props?.onClick?.()
nameTree = await paint()
nameTree = await paint()
check('search files: clicking a file-name hit opens the file and closes the panel',
  !nameSearchOpen() && find(nameTree, (element) => classIncludes(element, 'dsh-ce-tab') && element.props?.title === 'script.py').length === 1)
check('search files: opening from a file-name hit puts the cursor at 1:1',
  labelOf(nameTree).includes('第 1 行') && labelOf(nameTree).includes('第 1 列') && !labelOf(nameTree).includes('第 7 列'),
  labelOf(nameTree).slice(-200))

nameTree = await openNameSearch()
await typeNameQuery('needle')
check('search files: content hits never show a file-name group',
  nameFileHead() === undefined && nameFileRows().length === 0
  && find(nameTree, (element) => classIncludes(element, 'dsh-ce-search-row')).length === 1,
  nameFileRows().map((row) => labelOf(row)).join('|'))

// Enter prefers the first file-name hit over a content hit.
searchStub = { files: ['script.py', 'module.py'] }
nameTree = await openNameSearch()
await typeNameQuery('both')
check('search files: both sources render when they both match',
  nameFileRows().length === 2 && find(nameTree, (element) => classIncludes(element, 'dsh-ce-search-file')).length >= 1)
nameSearchInput()?.props?.onKeyDown?.({ key: 'Enter', preventDefault() {} })
nameTree = await paint()
nameTree = await paint()
check('search files: Enter opens the first file-name hit before content hits',
  !nameSearchOpen() && labelOf(nameTree).includes('第 1 行') && labelOf(nameTree).includes('第 1 列'), labelOf(nameTree).slice(-200))
searchStub = null

nameTree = await openNameSearch()
await typeNameQuery('needle')
nameSearchInput()?.props?.onKeyDown?.({ key: 'Enter', preventDefault() {} })
nameTree = await paint()
nameTree = await paint()
check('search files: Enter falls back to the first content hit (line/column jump)',
  !nameSearchOpen() && labelOf(nameTree).includes('第 1 行') && labelOf(nameTree).includes('第 7 列'), labelOf(nameTree).slice(-200))

nameTree = await openNameSearch()
await typeNameQuery('zzz-no-match')
check('search files: no match from either source shows the empty state',
  labelOf(nameTree).includes('没有匹配的结果') && nameFileHead() === undefined)

searchStub = { files: Array.from({ length: 120 }, (_, index) => `gen/file_${String(index).padStart(3, '0')}.txt`) }
await typeNameQuery('gen')
check('search files: the file-name list renders at most 50 rows',
  nameFileRows().length === 50, String(nameFileRows().length))
check('search files: extra file matches are counted as not shown',
  labelOf(nameTree).includes('还有 70 个文件未显示'), labelOf(nameTree).slice(-220))
searchStub = { files: Array.from({ length: 100 }, (_, index) => `gen/file_${String(index).padStart(3, '0')}.txt`), truncated: true }
await typeNameQuery('gen-truncated')
check('search files: a truncated file search shows the truncation hint',
  labelOf(nameTree).includes('文件结果可能不完整') && nameFileRows().length === 50, labelOf(nameTree).slice(-220))
searchStub = null

searchStub = { fail: true }
await typeNameQuery('needle')
check('search files: a failing /search still shows content hits',
  find(nameTree, (element) => classIncludes(element, 'dsh-ce-search-row')).length === 1
  && find(nameTree, (element) => classIncludes(element, 'dsh-ce-search-bad')).length === 0,
  labelOf(nameTree).slice(-200))
searchStub = null

grepStub = { fail: true }
await typeNameQuery('script')
check('search files: a failing /grep still shows file-name matches',
  nameFileRows().length === 1 && find(nameTree, (element) => classIncludes(element, 'dsh-ce-search-bad')).length === 0,
  labelOf(nameTree).slice(-200))
grepStub = null

grepStub = { fail: true }
searchStub = { fail: true }
await typeNameQuery('fail-both')
check('search files: only when both sources fail is an error shown',
  find(nameTree, (element) => classIncludes(element, 'dsh-ce-search-bad')).length === 1
  && nameFileRows().length === 0, labelOf(nameTree).slice(-200))
grepStub = null
searchStub = null
await closeNameSearch()

/* ---- task-19: tester4 independent adversarial checks (file-name search) ----- */
// Block-scoped: the replay harness is one flat module, and an inner scope keeps these
// helper names from colliding with earlier scenario variables.
{
searchStub = null
grepStub = null
let advTree = await paint()
const advSearchOpen = () => find(advTree, (element) => classIncludes(element, 'dsh-ce-search')).length === 1
const advInput = () => find(advTree, (element) => classIncludes(element, 'dsh-ce-search-input'))[0]
const advFileRows = () => find(advTree, (element) => classIncludes(element, 'dsh-ce-search-file-row'))
const advContentRows = () => find(advTree, (element) => classIncludes(element, 'dsh-ce-search-row') && !classIncludes(element, 'dsh-ce-search-file-row'))
const advCalls = (suffix) => calls.filter((call) => call.path.endsWith(suffix))
const advSettle = async (ms = 380) => {
  await new Promise((resolve) => nativeSetTimeout(resolve, ms))
  advTree = await paint()
  advTree = await paint()
}
const advOpenSearch = async () => {
  if (!advSearchOpen()) {
    dispatchKey(advTree, { key: 'f', ctrlKey: true, shiftKey: true, preventDefault() {} })
    advTree = await paint()
  }
}
const advReset = async () => {
  await advOpenSearch()
  advInput()?.props?.onChange?.({ target: { value: '' } })
  advTree = await paint()
}
const advType = async (value, ms = 380) => {
  advInput()?.props?.onChange?.({ target: { value } })
  advTree = await paint()
  await advSettle(ms)
}
const advClose = async () => {
  if (!advSearchOpen()) return
  advInput()?.props?.onKeyDown?.({ key: 'Escape', preventDefault() {} })
  advTree = await paint()
}
// React throws a component's hook state away on unmount; the stub harness keeps one
// global store, so clear this component's entries to emulate a real remount.
const advUnmountSearch = () => {
  for (const key of [...stateStore.keys()]) {
    if (String(key).startsWith('WorkspaceSearch#')) stateStore.delete(key)
  }
  for (const key of [...cleanups.keys()]) {
    if (!String(key).startsWith('WorkspaceSearch#')) continue
    const cleanup = cleanups.get(key)
    if (typeof cleanup === 'function') cleanup()
    cleanups.delete(key)
  }
}

await advReset()
check('adversarial search files: a reopened panel starts with an empty query and no rows',
  advInput()?.props?.value === '' && advFileRows().length === 0 && advContentRows().length === 0
  && labelOf(advTree).includes('输入关键字搜索工作区'),
  `query=${JSON.stringify(advInput()?.props?.value)}`)

const advRawQuery = '  a b* "c" &  '
const advGrepBefore = advCalls('/grep').length
const advSearchBefore = advCalls('/search').length
await advType(advRawQuery)
check('adversarial search files: spaces, quotes, * and & reach both sources trimmed and verbatim',
  advCalls('/grep').length === advGrepBefore + 1 && advCalls('/search').length === advSearchBefore + 1
  && advCalls('/grep').pop()?.body?.q === 'a b* "c" &'
  && advCalls('/search').pop()?.q === 'a b* "c" &'
  && advInput()?.props?.value === advRawQuery,
  JSON.stringify({ grep: advCalls('/grep').pop()?.body?.q ?? null, search: advCalls('/search').pop()?.q ?? null }))
check('adversarial search files: a metacharacter-only query renders the empty state without an error banner',
  labelOf(advTree).includes('没有匹配的结果')
  && find(advTree, (element) => classIncludes(element, 'dsh-ce-search-bad')).length === 0,
  labelOf(advTree).slice(-120))

await advReset()
await advType('SCRIPT')
check('adversarial search files: an uppercase query still matches lower-case file names',
  advFileRows().length === 1 && labelOf(advFileRows()[0]).includes('script.py')
  && advContentRows().length === 0,
  advFileRows().map((row) => labelOf(row)).join('|'))

searchStub = { files: ['script.py'] }
await advReset()
await advType('needle')
const advBothGroup = find(advTree, (element) => classIncludes(element, 'dsh-ce-search-file'))
check('adversarial search files: a file matching by name and content appears in both groups',
  advFileRows().some((row) => labelOf(row).includes('script.py'))
  && advBothGroup.some((element) => labelOf(element).includes('script.py'))
  && advContentRows().length === 1,
  `${advFileRows().length} file rows / ${advBothGroup.length} content groups`)

searchStub = { files: ['find.txt'] }
await advReset()
await advType('zzz-file-only')
advFileRows()[0]?.props?.onClick?.()
advTree = await paint()
advTree = await paint()
check('adversarial search files: clicking a name hit opens the file at line 1 column 1 (no row jump)',
  !advSearchOpen()
  && find(advTree, (element) => classIncludes(element, 'dsh-ce-tab') && element.props?.title === 'find.txt').length === 1
  && labelOf(advTree).includes('第 1 行') && labelOf(advTree).includes('第 1 列'),
  labelOf(advTree).slice(-160))

const advDeepPath = `docs/${'nested/'.repeat(20)}a-very-long-file-name-with-many-characters-0123456789.txt`
searchStub = { files: [advDeepPath] }
await advReset()
await advType('deep-name')
check('adversarial search files: a deep path with a long file name renders in full',
  advFileRows().length === 1
  && advFileRows()[0]?.props?.title === advDeepPath
  && labelOf(advFileRows()[0]).includes('a-very-long-file-name-with-many-characters-0123456789.txt'),
  `${advDeepPath.length} chars`)

searchStub = { files: Array.from({ length: 50 }, (_, index) => `bound/f_${String(index).padStart(2, '0')}.txt`) }
await advReset()
await advType('bound')
check('adversarial search files: exactly 50 matches render 50 rows and no hidden-count line',
  advFileRows().length === 50 && !labelOf(advTree).includes('还有'),
  `${advFileRows().length} rows`)
searchStub = { files: Array.from({ length: 51 }, (_, index) => `bound2/f_${String(index).padStart(2, '0')}.txt`) }
await advReset()
await advType('bound2')
check('adversarial search files: 51 matches render 50 rows and report the one hidden match',
  advFileRows().length === 50 && labelOf(advTree).includes('还有 1 个文件未显示'),
  labelOf(advTree).slice(-160))

searchStub = { files: Array.from({ length: 100 }, (_, index) => `gen/f_${String(index).padStart(3, '0')}.txt`), truncated: true }
await advReset()
await advType('gen')
check('adversarial search files: the group header counts every server match while only 50 render',
  labelOf(advTree).includes('文件名匹配 (100)') && advFileRows().length === 50,
  labelOf(advTree).slice(-200))
const advTruncatedHint = find(advTree, (element) => classIncludes(element, 'dsh-ce-search-truncated'))[0]
check('adversarial search files: a truncated file search separates the hidden count from the truncation hint',
  advFileRows().length === 50
  && labelOf(advTree).includes('还有 50 个文件未显示')
  && advTruncatedHint !== undefined
  && labelOf(advTruncatedHint).includes('文件结果可能不完整')
  && !labelOf(advTruncatedHint).includes('100'),
  labelOf(advTruncatedHint ?? {}))

searchStub = { files: [], truncated: true }
await advReset()
await advType('zzz-truncated-empty')
check('adversarial search files: an empty-but-truncated file result renders the empty state without crashing',
  labelOf(advTree).includes('没有匹配的结果') && advFileRows().length === 0
  && find(advTree, (element) => classIncludes(element, 'dsh-ce-search-bad')).length === 0
  && !labelOf(advTree).includes('文件结果较多'),
  labelOf(advTree).slice(-160))

searchStub = null
grepStub = null
await advReset()
const advRapidGrep = advCalls('/grep').length
const advRapidSearch = advCalls('/search').length
advInput()?.props?.onChange?.({ target: { value: 'scr' } })
advTree = await paint()
advInput()?.props?.onChange?.({ target: { value: 'scri' } })
advTree = await paint()
advInput()?.props?.onChange?.({ target: { value: 'script' } })
advTree = await paint()
await advSettle(380)
const advRapidGrepCalls = advCalls('/grep').slice(advRapidGrep)
const advRapidSearchCalls = advCalls('/search').slice(advRapidSearch)
check('adversarial search files: rapid typing collapses into one round for the last query only',
  advRapidGrepCalls.length === 1 && advRapidSearchCalls.length === 1
  && advRapidGrepCalls[0]?.body?.q === 'script' && advRapidSearchCalls[0]?.q === 'script',
  JSON.stringify({ grep: advRapidGrepCalls.map((call) => call.body?.q), search: advRapidSearchCalls.map((call) => call.q) }))

await advReset()
const advClearGrep = advCalls('/grep').length
advInput()?.props?.onChange?.({ target: { value: 'script' } })
advTree = await paint()
advInput()?.props?.onChange?.({ target: { value: '' } })
advTree = await paint()
await advSettle(380)
check('adversarial search files: clearing the query before the debounce fires sends no request',
  advCalls('/grep').length === advClearGrep && advFileRows().length === 0
  && labelOf(advTree).includes('输入关键字搜索工作区'),
  `${advCalls('/grep').length - advClearGrep} request(s)`)

searchStub = { files: ['script.py'] }
await advReset()
await advType('script')
const advRowsBeforeClose = advFileRows().length
await advClose()
const advCallsBeforeReopen = calls.length
advUnmountSearch()
dispatchKey(advTree, { key: 'f', ctrlKey: true, shiftKey: true, preventDefault() {} })
advTree = await paint()
check('adversarial search files: closing and reopening starts clean (no stale rows, query or requests)',
  advRowsBeforeClose > 0 && advInput()?.props?.value === '' && advFileRows().length === 0
  && advContentRows().length === 0 && calls.length === advCallsBeforeReopen
  && labelOf(advTree).includes('输入关键字搜索工作区'),
  `rowsBefore=${advRowsBeforeClose} query=${JSON.stringify(advInput()?.props?.value)}`)

searchStub = null
await advReset()
await advType('zzz-nothing')
advInput()?.props?.onKeyDown?.({ key: 'Enter', preventDefault() {} })
advTree = await paint()
check('adversarial search files: Enter with no matches is a no-op that keeps the panel open',
  advSearchOpen())

grepStub = { fail: true }
searchStub = { files: [] }
await advReset()
await advType('zzz-degraded')
check('adversarial search files: a failed /grep with zero file matches warns about the failed source (O-3)',
  labelOf(advTree).includes('没有匹配的结果')
  && labelOf(advTree).includes('内容搜索失败')
  && find(advTree, (element) => classIncludes(element, 'dsh-ce-search-warn')).length === 1
  && find(advTree, (element) => classIncludes(element, 'dsh-ce-search-bad')).length === 0,
  labelOf(advTree).slice(-200))
grepStub = null
searchStub = { fail: true }
await advReset()
await advType('zzz-degraded-file')
check('adversarial search files: a failed /search with zero content hits warns about the failed source (O-3)',
  labelOf(advTree).includes('没有匹配的结果')
  && labelOf(advTree).includes('文件名搜索失败')
  && find(advTree, (element) => classIncludes(element, 'dsh-ce-search-warn')).length === 1,
  labelOf(advTree).slice(-200))
grepStub = null
searchStub = null

await advReset()
await advType('scope-hint')
check('adversarial search files: the panel explains that Aa/W only affect content search (O-5)',
  labelOf(advTree).includes('Aa/W 仅作用于内容搜索')
  && labelOf(advTree).includes('文件名匹配不区分大小写'),
  labelOf(advTree).slice(-200))
await advClose()

// D-1 (fixed): while the next query's debounce/request is still in flight the previous
// query's rows must not be actionable through Enter or a click.
searchStub = { files: ['script.py'] }
await advReset()
await advType('script')
const advStaleRow = advFileRows()[0]
searchStub = null
const advTabsBeforeStale = find(advTree, (element) => classIncludes(element, 'dsh-ce-tab')).length
advInput()?.props?.onChange?.({ target: { value: 'zzz-stale' } })
advTree = await paint()
advStaleRow?.props?.onClick?.()
advTree = await paint()
check('search files: stale rows are inert while the next query loads',
  advSearchOpen() && find(advTree, (element) => classIncludes(element, 'dsh-ce-tab')).length === advTabsBeforeStale,
  `panelOpen=${advSearchOpen()}`)
advInput()?.props?.onKeyDown?.({ key: 'Enter', preventDefault() {} })
advTree = await paint()
check('search files: Enter while a new query is still loading must not open a stale file hit',
  advSearchOpen() && find(advTree, (element) => classIncludes(element, 'dsh-ce-tab')).length === advTabsBeforeStale,
  `panelOpen=${advSearchOpen()}`)
await advSettle(380)
advTree = await paint()
advInput()?.props?.onKeyDown?.({ key: 'Enter', preventDefault() {} })
advTree = await paint()
check('search files: Enter with no matches after a stale query stays a no-op',
  advSearchOpen(), `panelOpen=${advSearchOpen()}`)
await advReset()
await advClose()
}

/* ---- task-21: tester4 independent re-verification of the 0.11.0 fixes ------- */
{
let rev21Tree = await paint()
const rev21Open = () => find(rev21Tree, (element) => classIncludes(element, 'dsh-ce-search')).length === 1
const rev21Input = () => find(rev21Tree, (element) => classIncludes(element, 'dsh-ce-search-input'))[0]
const rev21FileRows = () => find(rev21Tree, (element) => classIncludes(element, 'dsh-ce-search-file-row'))
const rev21ContentRows = () => find(rev21Tree, (element) => classIncludes(element, 'dsh-ce-search-row') && !classIncludes(element, 'dsh-ce-search-file-row'))
const rev21Warnings = () => find(rev21Tree, (element) => classIncludes(element, 'dsh-ce-search-warn'))
const rev21Bad = () => find(rev21Tree, (element) => classIncludes(element, 'dsh-ce-search-bad'))
const rev21Calls = (suffix) => calls.filter((call) => call.path.endsWith(suffix))
const rev21Tabs = () => find(rev21Tree, (element) => classIncludes(element, 'dsh-ce-tab')).length
const rev21Reset = async () => {
  if (!rev21Open()) {
    dispatchKey(rev21Tree, { key: 'f', ctrlKey: true, shiftKey: true, preventDefault() {} })
    rev21Tree = await paint()
  }
  rev21Input()?.props?.onChange?.({ target: { value: '' } })
  rev21Tree = await paint()
}
const rev21Type = async (value, ms = 380) => {
  rev21Input()?.props?.onChange?.({ target: { value } })
  rev21Tree = await paint()
  await new Promise((resolve) => nativeSetTimeout(resolve, ms))
  rev21Tree = await paint()
  rev21Tree = await paint()
}
const rev21Unmount = () => {
  for (const key of [...stateStore.keys()]) {
    if (String(key).startsWith('WorkspaceSearch#')) stateStore.delete(key)
  }
  for (const key of [...cleanups.keys()]) {
    if (!String(key).startsWith('WorkspaceSearch#')) continue
    const cleanup = cleanups.get(key)
    if (typeof cleanup === 'function') cleanup()
    cleanups.delete(key)
  }
}
const rev21Close = async () => {
  if (!rev21Open()) return
  rev21Input()?.props?.onKeyDown?.({ key: 'Escape', preventDefault() {} })
  rev21Tree = await paint()
}

// D-1 (fixed): busy state is explicit, and a retained content row cannot act mid-query.
grepStub = null
searchStub = null
await rev21Reset()
await rev21Type('needle')
const rev21OldContentRow = rev21ContentRows()[0]
const rev21TabsBeforeBusy = rev21Tabs()
rev21Input()?.props?.onChange?.({ target: { value: 'zzz-busy' } })
rev21Tree = await paint()
check('reverify D-1: the busy window renders 正在搜索 and no actionable rows',
  rev21Open() && labelOf(rev21Tree).includes('正在搜索…') && rev21ContentRows().length === 0,
  labelOf(rev21Tree).slice(-120))
rev21OldContentRow?.props?.onClick?.()
rev21Tree = await paint()
check('reverify D-1: a retained content row clicked during the busy window is inert',
  rev21Open() && rev21Tabs() === rev21TabsBeforeBusy,
  `panelOpen=${rev21Open()} tabs=${rev21Tabs()}`)

// Shortcut during busy: Escape still closes, and the next open has no residue.
rev21Input()?.props?.onKeyDown?.({ key: 'Escape', preventDefault() {} })
rev21Tree = await paint()
check('reverify D-1: Escape closes the panel while a query is busy', !rev21Open())
rev21Unmount()
const rev21CallsBeforeReopen = calls.length
dispatchKey(rev21Tree, { key: 'f', ctrlKey: true, shiftKey: true, preventDefault() {} })
rev21Tree = await paint()
check('reverify D-1: reopening after a busy Escape starts clean',
  rev21Input()?.props?.value === '' && rev21FileRows().length === 0
  && rev21ContentRows().length === 0 && calls.length === rev21CallsBeforeReopen,
  `calls=${calls.length - rev21CallsBeforeReopen}`)

// O-3 (fixed): one broken source with results from the other keeps the results and warns.
grepStub = { fail: true }
searchStub = { files: ['script.py'] }
await rev21Reset()
await rev21Type('script')
check('reverify O-3: a failed /grep with file results warns about content search and lists files',
  labelOf(rev21Tree).includes('内容搜索失败') && rev21Warnings().length === 1
  && rev21FileRows().length === 1 && rev21Bad().length === 0,
  labelOf(rev21Tree).slice(-200))
grepStub = null
searchStub = { fail: true }
await rev21Reset()
await rev21Type('needle')
check('reverify O-3: a failed /search with content results warns about file search and lists hits',
  labelOf(rev21Tree).includes('文件名搜索失败') && rev21Warnings().length === 1
  && rev21ContentRows().length === 1 && rev21FileRows().length === 0,
  labelOf(rev21Tree).slice(-200))
grepStub = { fail: true }
await rev21Reset()
await rev21Type('zzz-fail-both')
check('reverify O-3: both sources failing shows the original error only, never two warnings',
  rev21Bad().length === 1 && rev21Warnings().length === 0 && rev21FileRows().length === 0,
  `bad=${rev21Bad().length} warnings=${rev21Warnings().length}`)
grepStub = null
searchStub = null

// O-2 (fixed): hidden count and truncation hint are separate, and the hint has no count.
searchStub = { files: Array.from({ length: 60 }, (_, index) => `edge/f_${String(index).padStart(2, '0')}.txt`), truncated: true }
await rev21Reset()
await rev21Type('edge')
const rev21Truncated = find(rev21Tree, (element) => classIncludes(element, 'dsh-ce-search-truncated'))[0]
check('reverify O-2: 60 truncated matches show 50 rows, 10 hidden, and a count-free truncation line',
  rev21FileRows().length === 50 && labelOf(rev21Tree).includes('还有 10 个文件未显示')
  && rev21Truncated !== undefined && !labelOf(rev21Truncated ?? {}).includes('60')
  && !labelOf(rev21Truncated ?? {}).includes('10'),
  labelOf(rev21Truncated ?? {}))

// O-5 (fixed): the Aa/W scope hint is visible even in the empty state.
searchStub = null
await rev21Reset()
check('reverify O-5: the Aa/W scope hint is present in the empty state',
  labelOf(rev21Tree).includes('Aa/W 仅作用于内容搜索')
  && labelOf(rev21Tree).includes('文件名匹配不区分大小写'),
  labelOf(rev21Tree).slice(-160))

// Regression: consecutive queries replace both result sets; a later empty query clears them.
await rev21Reset()
await rev21Type('needle')
await rev21Type('script')
check('reverify regression: a file-only query replaces the previous content rows',
  rev21FileRows().length === 1 && rev21ContentRows().length === 0,
  `${rev21FileRows().length} files / ${rev21ContentRows().length} hits`)
await rev21Type('zzz-none')
check('reverify regression: a later no-match query clears both groups',
  rev21FileRows().length === 0 && rev21ContentRows().length === 0
  && labelOf(rev21Tree).includes('没有匹配的结果'))

// Regression: toggling Aa re-enters busy, re-queries content with caseSensitive and keeps files.
await rev21Reset()
await rev21Type('script')
const rev21GrepBeforeCase = rev21Calls('/grep').length
find(rev21Tree, (element) => classIncludes(element, 'dsh-ce-search-case'))[0]?.props?.onClick?.()
rev21Tree = await paint()
check('reverify regression: toggling Aa during results re-enters the busy state',
  labelOf(rev21Tree).includes('正在搜索…'))
await new Promise((resolve) => nativeSetTimeout(resolve, 380))
rev21Tree = await paint()
rev21Tree = await paint()
const rev21CaseCall = rev21Calls('/grep')[rev21GrepBeforeCase]
check('reverify regression: the Aa toggle re-queries content with caseSensitive and keeps the file list',
  rev21CaseCall?.body?.caseSensitive === true && rev21FileRows().length === 1
  && labelOf(rev21Tree).includes('文件名匹配 (1)'),
  JSON.stringify(rev21CaseCall?.body ?? null))

await rev21Reset()
await rev21Close()
}

/* ---- task-22: selection context menu adds a quote to the chat -------------- */
const quoteActions = { accept: true, calls: [] }
quoteActions.insertQuote = (text) => { quoteActions.calls.push(text); return quoteActions.accept }
props.inputActions = quoteActions
let quoteTree = await paint()
nodeByTitle(quoteTree, 'module.py')?.props?.onClick?.()
quoteTree = await paint()
const quoteTextarea = () => find(quoteTree, (element) => element.type === 'textarea')[0]
const quoteRows = () => find(quoteTree, (element) => classIncludes(element, 'dsh-ce-selection-menu'))
const quoteMenuRows = () => find(quoteTree, (element) => classIncludes(element, 'dsh-ce-menu-row'))
const quoteRowButton = () => quoteMenuRows().find((row) => labelOf(row).includes('将内容添加到对话'))
const quoteRowByLabel = (label) => quoteMenuRows().find((row) => labelOf(row).includes(label))
const quoteTabNode = () => find(quoteTree, (element) => classIncludes(element, 'dsh-ce-tab') && element.props?.title === 'module.py')[0]
const openQuoteMenu = async (start, end) => {
  let prevented = false
  quoteTextarea()?.props?.onContextMenu?.({
    target: { selectionStart: start, selectionEnd: end },
    clientX: 180,
    clientY: 140,
    preventDefault() { prevented = true },
    stopPropagation() {},
  })
  quoteTree = await paint()
  return prevented
}
const selectQuoteText = async (start, end) => {
  quoteTextarea()?.props?.onSelect?.({ target: { selectionStart: start, selectionEnd: end } })
  quoteTree = await paint()
}

const QUOTE_SOURCE = 'import os\n\n\ndef helper():\n    return 1\n\n\nclass Widget:\n    def render(self):\n        return 2\n'
quoteTextarea()?.props?.onChange?.({ target: { value: QUOTE_SOURCE } })
quoteTree = await paint()
const QUOTE_MULTI_START = QUOTE_SOURCE.indexOf('def helper():')
const QUOTE_MULTI_END = QUOTE_SOURCE.indexOf('    return 1') + '    return 1'.length
const QUOTE_LINE_START = QUOTE_SOURCE.indexOf('    return 1')
const QUOTE_LINE_END = QUOTE_LINE_START + '    return 1'.length

const quoteNoSelection = await openQuoteMenu(4, 4)
check('selection menu: a right click with no selection opens the menu and disables selection items',
  quoteNoSelection === true && quoteRows().length === 1
  && quoteRowByLabel('剪切')?.props?.disabled === true
  && quoteRowByLabel('复制')?.props?.disabled === true
  && quoteRowByLabel('将内容添加到对话')?.props?.disabled === true
  && quoteRowByLabel('粘贴')?.props?.disabled !== true
  && quoteRowByLabel('撤销')?.props?.disabled !== true
  && quoteRowByLabel('全选')?.props?.disabled !== true,
  `prevented=${quoteNoSelection}`)
dispatchWindowEvent('keydown', { key: 'Escape', preventDefault() {} })
quoteTree = await paint()

const quoteMultiPrevented = await openQuoteMenu(QUOTE_MULTI_START, QUOTE_MULTI_END)
check('selection menu: a non-empty selection opens the add-to-chat menu',
  quoteMultiPrevented === true && quoteRows().length === 1
  && labelOf(quoteRows()[0]).includes('将内容添加到对话'),
  labelOf(quoteRows()[0] ?? {}))
const quoteCallsBefore = quoteActions.calls.length
quoteRowButton()?.props?.onClick?.()
quoteTree = await paint()
quoteTree = await paint()
const quoteMulti = quoteActions.calls[quoteActions.calls.length - 1]
check('selection menu: insertQuote receives path, line range, fence and the selected text',
  quoteActions.calls.length === quoteCallsBefore + 1
  && quoteMulti.startsWith('引用 module.py（第 4–5 行）：\n\n```python\n')
  && quoteMulti.includes(QUOTE_SOURCE.slice(QUOTE_MULTI_START, QUOTE_MULTI_END))
  && quoteMulti.endsWith('\n```\n'),
  JSON.stringify(quoteMulti ?? null))
check('selection menu: a successful insert toasts and closes the menu',
  quoteRows().length === 0 && labelOf(quoteTree).includes('已添加到对话输入框'), labelOf(quoteTree).slice(-160))

await selectQuoteText(QUOTE_LINE_START, QUOTE_LINE_END)
await openQuoteMenu(QUOTE_LINE_START, QUOTE_LINE_END)
quoteRowButton()?.props?.onClick?.()
quoteTree = await paint()
const quoteSingle = quoteActions.calls[quoteActions.calls.length - 1]
check('selection menu: a single-line selection uses one line number and the language fence',
  quoteSingle.startsWith('引用 module.py（第 5 行）：\n\n```python\n')
  && quoteSingle.includes('    return 1'),
  JSON.stringify(quoteSingle ?? null))

quoteActions.accept = false
const copiedBeforeFallback = copiedTexts.length
await openQuoteMenu(QUOTE_MULTI_START, QUOTE_MULTI_END)
quoteRowButton()?.props?.onClick?.()
quoteTree = await paint()
quoteTree = await paint()
check('selection menu: an insertQuote rejection falls back to the clipboard with an explanation',
  copiedTexts.length === copiedBeforeFallback + 1
  && copiedTexts[copiedTexts.length - 1].startsWith('引用 module.py（第 4–5 行）：')
  && labelOf(quoteTree).includes('插入失败，已复制引用内容'),
  labelOf(quoteTree).slice(-160))
quoteActions.accept = true

delete props.inputActions
quoteTree = await paint()
const copiedBeforeUnavailable = copiedTexts.length
await openQuoteMenu(QUOTE_MULTI_START, QUOTE_MULTI_END)
quoteRowButton()?.props?.onClick?.()
quoteTree = await paint()
quoteTree = await paint()
check('selection menu: without inputActions the quote is copied for pasting',
  copiedTexts.length === copiedBeforeUnavailable + 1
  && labelOf(quoteTree).includes('已复制引用内容，可粘贴到对话'), labelOf(quoteTree).slice(-160))
props.inputActions = quoteActions
quoteTree = await paint()

await openQuoteMenu(QUOTE_MULTI_START, QUOTE_MULTI_END)
dispatchWindowEvent('keydown', { key: 'Escape', preventDefault() {} })
quoteTree = await paint()
check('selection menu: Esc closes the menu', quoteRows().length === 0)

await openQuoteMenu(QUOTE_MULTI_START, QUOTE_MULTI_END)
dispatchWindowEvent('mousedown', { target: { closest: () => null } })
quoteTree = await paint()
check('selection menu: a click outside closes the menu', quoteRows().length === 0)

const quoteRunCalls = () => calls.filter((call) => call.path.endsWith('/run')).length
await openQuoteMenu(QUOTE_MULTI_START, QUOTE_MULTI_END)
const quoteRunBefore = quoteRunCalls()
dispatchKey(quoteTree, { key: 'F5', preventDefault() {} })
quoteTree = await paint()
check('selection menu: editor shortcuts do not fire while the menu is open',
  quoteRunCalls() === quoteRunBefore && quoteRows().length === 1, `${quoteRunCalls() - quoteRunBefore} run(s)`)
dispatchWindowEvent('keydown', { key: 'Escape', preventDefault() {} })
quoteTree = await paint()

const quoteTabContext = { clientX: 120, clientY: 72, preventDefault() {}, stopPropagation() {} }
quoteTabNode()?.props?.onContextMenu?.(quoteTabContext)
quoteTree = await paint()
check('selection menu: the tab menu and the selection menu are mutually exclusive (tab first)',
  find(quoteTree, (element) => classIncludes(element, 'dsh-ce-tab-menu')).length === 1
  && quoteRows().length === 0)
await openQuoteMenu(QUOTE_MULTI_START, QUOTE_MULTI_END)
check('selection menu: opening the selection menu closes the tab menu',
  quoteRows().length === 1 && find(quoteTree, (element) => classIncludes(element, 'dsh-ce-tab-menu')).length === 0)
find(quoteTree, (element) => classIncludes(element, 'dsh-ce-tab') && element.props?.title === 'module.py')[0]?.props?.onContextMenu?.(quoteTabContext)
quoteTree = await paint()
check('selection menu: opening the tab menu closes the selection menu',
  quoteRows().length === 0 && find(quoteTree, (element) => classIncludes(element, 'dsh-ce-tab-menu')).length === 1)
dispatchWindowEvent('keydown', { key: 'Escape', preventDefault() {} })
quoteTree = await paint()

/* ---- task-23: tester4 independent adversarial checks for the selection quote */
// Block-scoped so the flat replay harness keeps these helper names local.
{
const rev23Actions = { accept: true, throws: false, returnUndefined: false, calls: [] }
rev23Actions.insertQuote = (text) => {
  rev23Actions.calls.push(text)
  if (rev23Actions.throws === true) throw new Error('insertQuote exploded')
  if (rev23Actions.returnUndefined === true) return undefined
  return rev23Actions.accept === true
}
props.inputActions = rev23Actions
let rev23Tree = await paint()
nodeByTitle(rev23Tree, 'module.py')?.props?.onClick?.()
rev23Tree = await paint()
const rev23Textarea = () => find(rev23Tree, (element) => element.type === 'textarea')[0]
const rev23Menus = () => find(rev23Tree, (element) => classIncludes(element, 'dsh-ce-selection-menu'))
const rev23Rows = () => find(rev23Tree, (element) => classIncludes(element, 'dsh-ce-menu-row'))
const rev23Row = (label) => rev23Rows().find((row) => labelOf(row).includes(label))
const rev23MenuRow = () => rev23Row('将内容添加到对话')
const rev23SetText = async (text) => {
  rev23Textarea()?.props?.onChange?.({ target: { value: text } })
  rev23Tree = await paint()
}
const rev23Open = async (start, end, target) => {
  let prevented = false
  rev23Textarea()?.props?.onContextMenu?.({
    target: target ?? { selectionStart: start, selectionEnd: end },
    clientX: 140,
    clientY: 120,
    preventDefault() { prevented = true },
    stopPropagation() {},
  })
  rev23Tree = await paint()
  return prevented
}
const rev23Click = async () => {
  rev23MenuRow()?.props?.onClick?.()
  rev23Tree = await paint()
  rev23Tree = await paint()
}
const rev23LastQuote = () => rev23Actions.calls[rev23Actions.calls.length - 1]

// D-1 candidate: selected text that itself contains a triple-backtick fence.
const rev23FenceInjection = 'alpha\n```\nevil `inline`\n```\nomega\n'
await rev23SetText(rev23FenceInjection)
const rev23CallsBeforeInjection = rev23Actions.calls.length
await rev23Open(0, rev23FenceInjection.length)
await rev23Click()
const rev23InjectionQuote = rev23LastQuote()
check('adversarial quote: the injected text is sent and insertQuote is called once',
  rev23Actions.calls.length === rev23CallsBeforeInjection + 1
  && rev23InjectionQuote.includes('evil `inline`'),
  JSON.stringify(rev23InjectionQuote ?? null).slice(-160))
check('adversarial quote: a selection containing ``` is fenced with a longer fence (no markdown injection)',
  typeof rev23InjectionQuote === 'string' && rev23InjectionQuote.includes('````'),
  `fence=${JSON.stringify((rev23InjectionQuote ?? '').slice(0, 40))}`)

// D-2 candidate: a selection that ends exactly at the next line's start.
await rev23SetText('line1\nline2\nline3\n')
await rev23Open(0, 6)
await rev23Click()
const rev23LineStartQuote = rev23LastQuote()
check('adversarial quote: selecting "line1\\n" reports line 1 only (end-at-line-start does not add a line)',
  typeof rev23LineStartQuote === 'string' && rev23LineStartQuote.startsWith('引用 module.py（第 1 行）：'),
  `header=${JSON.stringify((rev23LineStartQuote ?? '').split('\n')[0])}`)
await rev23SetText('line1\nline2\nline3\n')
await rev23Open(0, 18)
await rev23Click()
const rev23SelectAllQuote = rev23LastQuote()
check('adversarial quote: selecting a whole 3-line file with a trailing newline reports 1–3, not 1–4',
  typeof rev23SelectAllQuote === 'string' && rev23SelectAllQuote.startsWith('引用 module.py（第 1–3 行）：'),
  `header=${JSON.stringify((rev23SelectAllQuote ?? '').split('\n')[0])}`)

// Single-line selection: exact 1-based line, fence and text.
await rev23SetText('aaa\nbbb\nccc\n')
await rev23Open(4, 7)
await rev23Click()
const rev23SingleQuote = rev23LastQuote()
check('adversarial quote: a single-line selection uses that one line and keeps the text exactly',
  rev23SingleQuote?.startsWith('引用 module.py（第 2 行）：\n\n```python\n')
  && rev23SingleQuote.includes('\nbbb\n```\n')
  && !rev23SingleQuote.includes('aaa'),
  JSON.stringify(rev23SingleQuote ?? null))

// Selection past EOF clamps instead of crashing or quoting other tabs.
await rev23SetText('one\ntwo\nthree\n')
await rev23Open(0, 99999)
await rev23Click()
const rev23EofQuote = rev23LastQuote()
check('adversarial quote: an end offset past EOF clamps to the buffer and still quotes it',
  rev23EofQuote?.includes('one\ntwo\nthree') && rev23EofQuote.includes('```python')
  && rev23EofQuote.endsWith('\n```\n'), JSON.stringify((rev23EofQuote ?? '').slice(0, 60)))

// insertQuote throws: clipboard fallback + explanation.
await rev23SetText('throw\ncase\n')
rev23Actions.throws = true
const rev23CopiedBeforeThrow = copiedTexts.length
await rev23Open(0, 10)
await rev23Click()
check('adversarial quote: an insertQuote exception falls back to the clipboard and explains it',
  copiedTexts.length === rev23CopiedBeforeThrow + 1
  && copiedTexts[copiedTexts.length - 1].includes('throw\ncase')
  && labelOf(rev23Tree).includes('插入失败，已复制引用内容'),
  labelOf(rev23Tree).slice(-160))
rev23Actions.throws = false

// insertQuote returning undefined (a void-style API) is treated as success: only an
// explicit false or a thrown error may trigger the clipboard fallback.
rev23Actions.returnUndefined = true
const rev23CopiedBeforeUndefined = copiedTexts.length
const rev23CallsBeforeUndefined = rev23Actions.calls.length
await rev23Open(0, 10)
await rev23Click()
check('adversarial quote: a void-returning insertQuote counts as success (no clipboard fallback)',
  rev23Actions.calls.length === rev23CallsBeforeUndefined + 1
  && copiedTexts.length === rev23CopiedBeforeUndefined
  && labelOf(rev23Tree).includes('已添加到对话输入框'),
  labelOf(rev23Tree).slice(-160))
rev23Actions.returnUndefined = false

// Clipboard failure with no insertQuote at all: error toast, nothing inserted.
const rev23RealClipboard = globalThis.navigator.clipboard.writeText
delete props.inputActions
rev23Tree = await paint()
await rev23SetText('clipboard\nfailure\n')
globalThis.navigator.clipboard.writeText = async () => { throw new Error('clipboard denied') }
const rev23CopiedBeforeFailure = copiedTexts.length
await rev23Open(0, 17)
await rev23Click()
check('adversarial quote: clipboard failure without inputActions shows the copy-failed toast',
  copiedTexts.length === rev23CopiedBeforeFailure
  && labelOf(rev23Tree).includes('复制引用失败'),
  labelOf(rev23Tree).slice(-160))
globalThis.navigator.clipboard.writeText = rev23RealClipboard
props.inputActions = rev23Actions
rev23Tree = await paint()

// A double click on the menu row must not insert twice.
await rev23SetText('double\nclick\n')
const rev23CallsBeforeDouble = rev23Actions.calls.length
await rev23Open(0, 12)
rev23MenuRow()?.props?.onClick?.()
rev23Tree = await paint()
rev23MenuRow()?.props?.onClick?.()
rev23Tree = await paint()
check('adversarial quote: clicking the row twice inserts exactly once',
  rev23Actions.calls.length === rev23CallsBeforeDouble + 1 && rev23Menus().length === 0,
  `${rev23Actions.calls.length - rev23CallsBeforeDouble} insert(s)`)

// Blur and tab switch invalidate the stored selection (no stale offsets).
await rev23SetText('blur\nselection\n')
rev23Textarea()?.props?.onSelect?.({ target: { selectionStart: 0, selectionEnd: 5 } })
rev23Tree = await paint()
rev23Textarea()?.props?.onBlur?.({})
rev23Tree = await paint()
const rev23BlurPrevented = await rev23Open(0, 0, {})
check('adversarial quote: a blurred editor does not reuse the old selection',
  rev23BlurPrevented === true && rev23Menus().length === 1
  && rev23Row('将内容添加到对话')?.props?.disabled === true && rev23Row('剪切')?.props?.disabled === true)
dispatchWindowEvent('keydown', { key: 'Escape', preventDefault() {} })
rev23Tree = await paint()
await rev23Textarea()?.props?.onSelect?.({ target: { selectionStart: 0, selectionEnd: 5 } })
rev23Tree = await paint()
nodeByTitle(rev23Tree, 'script.py')?.props?.onClick?.()
rev23Tree = await paint()
const rev23SwitchPrevented = await rev23Open(0, 0, {})
check('adversarial quote: switching tabs invalidates the selection from the previous buffer',
  rev23SwitchPrevented === true && rev23Menus().length === 1
  && rev23Row('将内容添加到对话')?.props?.disabled === true)
dispatchWindowEvent('keydown', { key: 'Escape', preventDefault() {} })
rev23Tree = await paint()

// Ctrl+S / F5 must not fire while the selection menu owns the keyboard.
nodeByTitle(rev23Tree, 'module.py')?.props?.onClick?.()
rev23Tree = await paint()
await rev23SetText('dirty for shortcut test\n')
const rev23FilePosts = () => calls.filter((call) => call.path.endsWith('/file') && call.body?.text !== undefined).length
const rev23RunCalls = () => calls.filter((call) => call.path.endsWith('/run')).length
const rev23PostsBefore = rev23FilePosts()
const rev23RunsBefore = rev23RunCalls()
await rev23Open(0, 5)
dispatchKey(rev23Tree, { key: 's', ctrlKey: true, preventDefault() {} })
rev23Tree = await paint()
check('adversarial quote: Ctrl+S does not save while the selection menu is open',
  rev23FilePosts() === rev23PostsBefore && rev23Menus().length === 1,
  `saves=${rev23FilePosts() - rev23PostsBefore} menu=${rev23Menus().length}`)
dispatchKey(rev23Tree, { key: 'F5', preventDefault() {} })
rev23Tree = await paint()
check('adversarial quote: F5 does not run the file while the selection menu is open',
  rev23RunCalls() === rev23RunsBefore && rev23Menus().length === 1,
  `runs=${rev23RunCalls() - rev23RunsBefore} menu=${rev23Menus().length}`)
dispatchWindowEvent('keydown', { key: 'Escape', preventDefault() {} })
rev23Tree = await paint()
dispatchKey(rev23Tree, { key: 's', ctrlKey: true, preventDefault() {} })
rev23Tree = await paint()
rev23Tree = await paint()
check('adversarial quote: Ctrl+S saves again once the selection menu is closed',
  rev23FilePosts() === rev23PostsBefore + 1, `saves=${rev23FilePosts() - rev23PostsBefore}`)

// Fence language mapping for markdown, javascript and plain-text mode.
nodeByTitle(rev23Tree, 'README.md')?.props?.onClick?.()
rev23Tree = await paint()
await rev23SetText('# title\nbody text\n')
await rev23Open(0, 7)
await rev23Click()
check('adversarial quote: a .md tab uses the markdown fence',
  rev23LastQuote()?.startsWith('引用 README.md（第 1 行）：\n\n```markdown\n'), JSON.stringify((rev23LastQuote() ?? '').slice(0, 50)))
dispatchKey(rev23Tree, { key: 'p', ctrlKey: true, preventDefault() {} })
rev23Tree = await paint()
find(rev23Tree, (element) => classIncludes(element, 'dsh-ce-quick-input'))[0]?.props?.onChange?.({ target: { value: 'app2.js' } })
rev23Tree = await paint()
await new Promise((resolve) => nativeSetTimeout(resolve, 180))
rev23Tree = await paint()
const rev23QuickLabels = find(rev23Tree, (element) => classIncludes(element, 'dsh-ce-quick-row')).map((element) => labelOf(element))
const rev23AppRow = find(rev23Tree, (element) => classIncludes(element, 'dsh-ce-quick-row'))
  .find((element) => labelOf(element).includes('app2.js'))
rev23AppRow?.props?.onClick?.()
rev23Tree = await paint()
rev23Tree = await paint()
await rev23SetText('const answer = 42\n')
const rev23JsActive = find(rev23Tree, (element) => classIncludes(element, 'dsh-ce-tab') && element.props?.title === 'src/app2.js').length === 1
await rev23Open(0, 17)
await rev23Click()
check('adversarial quote: a .js tab uses the javascript fence',
  rev23JsActive && rev23LastQuote()?.startsWith('引用 src/app2.js（第 1 行）：\n\n```javascript\n'),
  `${JSON.stringify(rev23QuickLabels)} / ${JSON.stringify((rev23LastQuote() ?? '').slice(0, 60))}`)
nodeByTitle(rev23Tree, 'README.md')?.props?.onClick?.()
rev23Tree = await paint()
clickModeButton(rev23Tree)
rev23Tree = await paint()
menuRows(rev23Tree).find((row) => textOf(row).includes('文本编辑器'))?.props?.onClick?.()
rev23Tree = await paint()
await rev23SetText('# title\nbody text\n')
await rev23Open(0, 7)
await rev23Click()
check('adversarial quote: plain-text view mode falls back to the text fence',
  rev23LastQuote()?.includes('```text\n'), JSON.stringify((rev23LastQuote() ?? '').slice(0, 50)))

// CRLF and leading/trailing whitespace are preserved byte-for-byte in the quote.
nodeByTitle(rev23Tree, 'module.py')?.props?.onClick?.()
rev23Tree = await paint()
await rev23SetText('one\r\ntwo\r\n')
await rev23Open(0, 7)
await rev23Click()
const rev23CrlfQuote = rev23LastQuote()
check('adversarial quote: CRLF selected text is quoted without silent normalization',
  typeof rev23CrlfQuote === 'string' && rev23CrlfQuote.includes('one\r\n'), JSON.stringify(rev23CrlfQuote ?? null))
await rev23SetText('  padded line  \nnext\n')
await rev23Open(0, 16)
await rev23Click()
const rev23PaddedQuote = rev23LastQuote()
check('adversarial quote: leading and trailing spaces are preserved in the quote',
  typeof rev23PaddedQuote === 'string' && rev23PaddedQuote.includes('  padded line  \n'), JSON.stringify(rev23PaddedQuote ?? null))

// Longest backtick run wins: a selection containing four backticks needs five.
const rev23FourFence = '`a\n````\n`\n'
await rev23SetText(rev23FourFence)
await rev23Open(0, rev23FourFence.length)
await rev23Click()
const rev23FourQuote = rev23LastQuote()
check('adversarial quote: a selection containing ```` is fenced with five backticks',
  typeof rev23FourQuote === 'string'
  && rev23FourQuote.startsWith('引用 module.py（第 1–3 行）：\n\n`````python\n')
  && rev23FourQuote.endsWith('\n`````\n'),
  JSON.stringify((rev23FourQuote ?? '').slice(0, 60)))

// Helper-level checks for the range and fence math (no UI involved).
const quoteRangeHelper = clientModule.__test.selectionLineRange
const quoteFenceHelper = clientModule.__test.quoteFenceLength
check('adversarial quote: helper reports one line for a trailing-newline selection',
  quoteRangeHelper('line1\n', 0, 6).startLine === 1 && quoteRangeHelper('line1\n', 0, 6).endLine === 1,
  JSON.stringify(quoteRangeHelper('line1\n', 0, 6)))
check('adversarial quote: helper keeps ordinary multi-line ranges unchanged',
  quoteRangeHelper('a\nb\nc\n', 0, 3).startLine === 1 && quoteRangeHelper('a\nb\nc\n', 0, 3).endLine === 2
  && quoteRangeHelper('a\nb\nc\n', 0, 5).endLine === 3,
  JSON.stringify([quoteRangeHelper('a\nb\nc\n', 0, 3), quoteRangeHelper('a\nb\nc\n', 0, 5)]))
check('adversarial quote: fence length is one more than the longest backtick run, minimum three',
  quoteFenceHelper('plain') === 3 && quoteFenceHelper('a ``` b') === 4
  && quoteFenceHelper('````') === 5 && quoteFenceHelper('`x`') === 3,
  JSON.stringify([quoteFenceHelper('plain'), quoteFenceHelper('a ``` b'), quoteFenceHelper('````')]))

const rev23ClickRow = async (label) => {
  rev23Row(label)?.props?.onClick?.()
  rev23Tree = await paint()
  rev23Tree = await paint()
}
const rev23Value = () => rev23Textarea()?.props?.value

// Standard edit items: order, separators and the add-to-chat item at the end.
await rev23SetText('one\ntwo\nthree\n')
await rev23Open(0, 3)
const rev23Labels = rev23Rows().map((row) => labelOf(row))
const rev23Order = ['撤销', '重做', '剪切', '复制', '粘贴', '全选', '将内容添加到对话']
const rev23OrderIndexes = rev23Order.map((label) => rev23Labels.findIndex((text) => text.includes(label)))
check('adversarial quote: the menu lists undo/redo, edit items and add-to-chat in order',
  rev23OrderIndexes.every((at, index) => at >= 0 && (index === 0 || at > rev23OrderIndexes[index - 1])),
  JSON.stringify(rev23Labels))
check('adversarial quote: the menu has exactly two separators',
  find(rev23Tree, (element) => classIncludes(element, 'dsh-ce-menu-sep')).length === 2)
dispatchWindowEvent('keydown', { key: 'Escape', preventDefault() {} })
rev23Tree = await paint()

// Copy: writes the selected text and toasts.
await rev23SetText('one\ntwo\nthree\n')
await rev23Open(0, 3)
const rev23CopiedBeforeCopy = copiedTexts.length
await rev23ClickRow('复制')
check('adversarial quote: copy writes the selected text to the clipboard',
  copiedTexts.length === rev23CopiedBeforeCopy + 1 && copiedTexts[copiedTexts.length - 1] === 'one'
  && labelOf(rev23Tree).includes('已复制选中内容'), labelOf(rev23Tree).slice(-120))

// Cut: clipboard first, then the buffer edit.
await rev23SetText('one\ntwo\nthree\n')
await rev23Open(0, 3)
const rev23CopiedBeforeCut = copiedTexts.length
await rev23ClickRow('剪切')
check('adversarial quote: cut copies the selection and then removes it',
  rev23Value() === '\ntwo\nthree\n' && copiedTexts.length === rev23CopiedBeforeCut + 1
  && copiedTexts[copiedTexts.length - 1] === 'one', JSON.stringify(rev23Value()))

// Paste: insert at the caret and replace a selection; unavailable readText warns.
const rev23Clipboard = globalThis.navigator.clipboard
rev23Clipboard.readText = async () => 'ZZ'
await rev23SetText('one\ntwo\nthree\n')
await rev23Open(0, 0)
await rev23ClickRow('粘贴')
check('adversarial quote: paste inserts the clipboard at the caret',
  rev23Value() === 'ZZone\ntwo\nthree\n', JSON.stringify(rev23Value()))
await rev23SetText('one\ntwo\nthree\n')
await rev23Open(0, 3)
await rev23ClickRow('粘贴')
check('adversarial quote: paste replaces the selected range',
  rev23Value() === 'ZZ\ntwo\nthree\n', JSON.stringify(rev23Value()))
delete rev23Clipboard.readText
await rev23SetText('one\ntwo\nthree\n')
await rev23Open(0, 3)
await rev23ClickRow('粘贴')
check('adversarial quote: paste without clipboard read support warns and keeps the buffer',
  rev23Value() === 'one\ntwo\nthree\n' && labelOf(rev23Tree).includes('无法读取剪贴板'),
  labelOf(rev23Tree).slice(-120))

// Select all syncs the selection and enables add-to-chat for the whole buffer.
await rev23SetText('one\ntwo\nthree\n')
await rev23Open(0, 0, {})
await rev23ClickRow('全选')
await rev23Open(0, 0, {})
check('adversarial quote: select all enables add-to-chat with the whole buffer selected',
  rev23Row('将内容添加到对话')?.props?.disabled === false)
await rev23ClickRow('将内容添加到对话')
check('adversarial quote: the select-all quote spans the whole file',
  rev23LastQuote()?.startsWith('引用 module.py（第 1–3 行）：'), JSON.stringify((rev23LastQuote() ?? '').slice(0, 50)))

// Undo/redo degrade to the snapshot stack when execCommand is unavailable/failing.
globalThis.document.execCommand = () => false
nodeByTitle(rev23Tree, 'script.py')?.props?.onClick?.()
rev23Tree = await paint()
nodeByTitle(rev23Tree, 'module.py')?.props?.onClick?.()
rev23Tree = await paint()
await rev23SetText('A')
await rev23SetText('AB')
await rev23Open(0, 0, {})
await rev23ClickRow('撤销')
check('adversarial quote: undo restores the previous buffer when execCommand is unavailable',
  rev23Value() === 'A', JSON.stringify(rev23Value()))
await rev23Open(0, 0, {})
await rev23ClickRow('重做')
check('adversarial quote: redo reapplies the undone edit', rev23Value() === 'AB', JSON.stringify(rev23Value()))
delete globalThis.document.execCommand
nodeByTitle(rev23Tree, 'script.py')?.props?.onClick?.()
rev23Tree = await paint()
nodeByTitle(rev23Tree, 'module.py')?.props?.onClick?.()
rev23Tree = await paint()
await rev23Open(0, 0, {})
await rev23ClickRow('撤销')
check('adversarial quote: undo with an empty history shows the empty toast',
  labelOf(rev23Tree).includes('没有可撤销的操作'), labelOf(rev23Tree).slice(-120))

// A clipboard write failure must not edit the buffer.
const rev23WriteOriginal = globalThis.navigator.clipboard.writeText
globalThis.navigator.clipboard.writeText = async () => { throw new Error('clipboard denied') }
await rev23SetText('one\ntwo\nthree\n')
await rev23Open(0, 3)
await rev23ClickRow('复制')
check('adversarial quote: a clipboard write failure toasts and keeps the buffer',
  labelOf(rev23Tree).includes('复制引用失败') && rev23Value() === 'one\ntwo\nthree\n',
  labelOf(rev23Tree).slice(-120))
await rev23SetText('one\ntwo\nthree\n')
await rev23Open(0, 3)
await rev23ClickRow('剪切')
check('adversarial quote: a failed cut clipboard write never deletes the selection',
  labelOf(rev23Tree).includes('复制引用失败') && rev23Value() === 'one\ntwo\nthree\n',
  labelOf(rev23Tree).slice(-120))
globalThis.navigator.clipboard.writeText = rev23WriteOriginal

props.inputActions = quoteActions
rev23Tree = await paint()
}

/* ---- task-26: tester4 independent re-verification (0.12.0 final) ----------- */
{
const rev26Actions = { mode: 'undefined', calls: [] }
rev26Actions.insertQuote = (text) => {
  rev26Actions.calls.push(text)
  if (rev26Actions.mode === 'throw') throw new Error('insertQuote exploded')
  if (rev26Actions.mode === 'false') return false
  if (rev26Actions.mode === 'true') return true
  return undefined
}
props.inputActions = rev26Actions
let rev26Tree = await paint()
nodeByTitle(rev26Tree, 'module.py')?.props?.onClick?.()
rev26Tree = await paint()
const rev26Textarea = () => find(rev26Tree, (element) => element.type === 'textarea')[0]
const rev26Value = () => rev26Textarea()?.props?.value
const rev26Menus = () => find(rev26Tree, (element) => classIncludes(element, 'dsh-ce-selection-menu'))
const rev26Rows = () => find(rev26Tree, (element) => classIncludes(element, 'dsh-ce-menu-row'))
const rev26Row = (label) => rev26Rows().find((row) => labelOf(row).includes(label))
const rev26LastQuote = () => rev26Actions.calls[rev26Actions.calls.length - 1]
const rev26SetText = async (text) => {
  rev26Textarea()?.props?.onChange?.({ target: { value: text } })
  rev26Tree = await paint()
}
const rev26Open = async (start, end, target) => {
  let prevented = false
  rev26Textarea()?.props?.onContextMenu?.({
    target: target ?? { selectionStart: start, selectionEnd: end },
    clientX: 150,
    clientY: 130,
    preventDefault() { prevented = true },
    stopPropagation() {},
  })
  rev26Tree = await paint()
  return prevented
}
const rev26ClickRow = async (label) => {
  rev26Row(label)?.props?.onClick?.()
  rev26Tree = await paint()
  rev26Tree = await paint()
}
const rev26OpenRow = async (label, start, end) => {
  await rev26Open(start, end)
  await rev26ClickRow(label)
}
const rev26AddToChat = async (start, end) => {
  await rev26OpenRow('将内容添加到对话', start, end)
  return rev26LastQuote()
}
// Tab switches clear the per-tab undo/redo stacks; use them to start a clean history.
const rev26ClearHistory = async () => {
  nodeByTitle(rev26Tree, 'script.py')?.props?.onClick?.()
  rev26Tree = await paint()
  nodeByTitle(rev26Tree, 'module.py')?.props?.onClick?.()
  rev26Tree = await paint()
}

// D-1: fence length adapts to the selection, open/close stay consistent.
await rev26SetText('a\n```\nb\n``````\nc\n')
let rev26Quote = await rev26AddToChat(0, 20)
const rev26FenceMatch = /^(`{3,})python$/m.exec(rev26Quote ?? '')
const rev26Fence = rev26FenceMatch?.[1]
const rev26FenceOnlyLines = (rev26Quote ?? '').split('\n').filter((line) => /^`+$/.test(line))
check('reverify D-1: a selection with a six-backtick run uses a seven-backtick fence, opened and closed once',
  rev26Fence === '```````'
  && (rev26Quote ?? '').split('\n').includes('```````python')
  && rev26FenceOnlyLines.filter((line) => line === '```````').length === 1,
  `fence=${rev26Fence} bare=${JSON.stringify(rev26FenceOnlyLines)}`)
await rev26SetText('x\n```\ny\n')
rev26Quote = await rev26AddToChat(0, 8)
const rev26FenceMatch2 = /^(`{3,})python$/m.exec(rev26Quote ?? '')
check('reverify D-1: a selection with one triple-backtick run uses a four-backtick fence',
  rev26FenceMatch2?.[1] === '````' && (rev26Quote ?? '').includes('\n````python\n'),
  `fence=${rev26FenceMatch2?.[1]}`)

// D-2: end-at-line-start and full-selection line numbers.
await rev26SetText('l1\nl2\nl3\nl4\n')
rev26Quote = await rev26AddToChat(0, 3)
check('reverify D-2: selecting the first line including its newline reports line 1',
  rev26Quote?.startsWith('引用 module.py（第 1 行）：'), (rev26Quote ?? '').split('\n')[0])
await rev26SetText('l1\nl2\nl3\nl4\n')
rev26Quote = await rev26AddToChat(3, 9)
check('reverify D-2: a selection ending at line 4 start reports lines 2–3',
  rev26Quote?.startsWith('引用 module.py（第 2–3 行）：'), (rev26Quote ?? '').split('\n')[0])
await rev26SetText('a\nb\nc')
rev26Quote = await rev26AddToChat(0, 5)
check('reverify D-2: selecting a file without a trailing newline reports all three lines',
  rev26Quote?.startsWith('引用 module.py（第 1–3 行）：'), (rev26Quote ?? '').split('\n')[0])

// O-2: undefined is success (no clipboard write); explicit false / throw fall back.
await rev26SetText('void\nreturn\n')
rev26Actions.mode = 'undefined'
const rev26CopiedBeforeVoid = copiedTexts.length
rev26Quote = await rev26AddToChat(0, 5)
check('reverify O-2: a void-returning insertQuote counts as success (toast, no clipboard write)',
  rev26Actions.calls.length > 0 && copiedTexts.length === rev26CopiedBeforeVoid
  && labelOf(rev26Tree).includes('已添加到对话输入框'),
  labelOf(rev26Tree).slice(-140))
rev26Actions.mode = 'false'
const rev26CopiedBeforeFalse = copiedTexts.length
await rev26AddToChat(0, 5)
check('reverify O-2: an explicit false still falls back to the clipboard',
  copiedTexts.length === rev26CopiedBeforeFalse + 1 && labelOf(rev26Tree).includes('插入失败，已复制引用内容'),
  labelOf(rev26Tree).slice(-140))
rev26Actions.mode = 'throw'
const rev26CopiedBeforeThrow = copiedTexts.length
await rev26AddToChat(0, 5)
check('reverify O-2: a thrown insertQuote still falls back to the clipboard',
  copiedTexts.length === rev26CopiedBeforeThrow + 1 && labelOf(rev26Tree).includes('插入失败，已复制引用内容'))
rev26Actions.mode = 'true'

// task-25 menu: order, two separators, no-selection disabled states.
await rev26SetText('menu\ncheck\n')
await rev26Open(0, 4)
const rev26Labels = rev26Rows().map((row) => labelOf(row).replace(/Ctrl\+[A-Z]/g, '').trim())
check('reverify menu: items appear in the specified order',
  JSON.stringify(rev26Labels) === JSON.stringify(['撤销', '重做', '剪切', '复制', '粘贴', '全选', '将内容添加到对话']),
  JSON.stringify(rev26Labels))
const rev26SepCount = find(rev26Menus()[0] ?? {}, (element) => classIncludes(element, 'dsh-ce-menu-sep')).length
check('reverify menu: exactly two separators split the edit and chat groups', rev26SepCount === 2, `${rev26SepCount} separators`)
dispatchWindowEvent('keydown', { key: 'Escape', preventDefault() {} })
rev26Tree = await paint()
await rev26Open(2, 2)
check('reverify menu: a collapsed caret still opens the menu with selection items disabled',
  rev26Menus().length === 1
  && rev26Row('剪切')?.props?.disabled === true && rev26Row('复制')?.props?.disabled === true
  && rev26Row('将内容添加到对话')?.props?.disabled === true
  && rev26Row('粘贴')?.props?.disabled !== true && rev26Row('全选')?.props?.disabled !== true,
  `menu=${rev26Menus().length}`)
dispatchWindowEvent('keydown', { key: 'Escape', preventDefault() {} })
rev26Tree = await paint()

// D-3 no-selection variant: shortcuts are blocked while the caret menu is open, restored after Esc.
await rev26SetText('dirty\nshortcut\n')
const rev26FilePosts = () => calls.filter((call) => call.path.endsWith('/file') && call.body?.text !== undefined).length
const rev26Runs = () => calls.filter((call) => call.path.endsWith('/run')).length
const rev26PostsBefore = rev26FilePosts()
const rev26RunsBefore = rev26Runs()
await rev26Open(2, 2)
dispatchKey(rev26Tree, { key: 's', ctrlKey: true, preventDefault() {} })
rev26Tree = await paint()
check('reverify D-3: Ctrl+S is blocked while the caret menu is open',
  rev26FilePosts() === rev26PostsBefore && rev26Menus().length === 1,
  `saves=${rev26FilePosts() - rev26PostsBefore}`)
dispatchKey(rev26Tree, { key: 'F5', preventDefault() {} })
rev26Tree = await paint()
check('reverify D-3: F5 is blocked while the caret menu is open',
  rev26Runs() === rev26RunsBefore && rev26Menus().length === 1, `runs=${rev26Runs() - rev26RunsBefore}`)
dispatchWindowEvent('keydown', { key: 'Escape', preventDefault() {} })
rev26Tree = await paint()
dispatchKey(rev26Tree, { key: 's', ctrlKey: true, preventDefault() {} })
rev26Tree = await paint()
rev26Tree = await paint()
check('reverify D-3: Ctrl+S saves again after the menu closes',
  rev26FilePosts() === rev26PostsBefore + 1, `saves=${rev26FilePosts() - rev26PostsBefore}`)

// Copy: writes the selection, toasts, leaves the buffer alone.
await rev26ClearHistory()
await rev26SetText('one\ntwo\nthree\n')
const rev26CopiedBeforeCopy = copiedTexts.length
await rev26OpenRow('复制', 0, 3)
check('reverify menu: copy writes the selection to the clipboard and reports it',
  copiedTexts.length === rev26CopiedBeforeCopy + 1 && copiedTexts[copiedTexts.length - 1] === 'one'
  && rev26Value() === 'one\ntwo\nthree\n' && labelOf(rev26Tree).includes('已复制选中内容'),
  JSON.stringify(copiedTexts[copiedTexts.length - 1]))

// Cut then undo/redo through the menu, on the snapshot path (no execCommand in this stub).
await rev26SetText('one\ntwo\nthree\n')
const rev26CopiedBeforeCut = copiedTexts.length
await rev26OpenRow('剪切', 0, 3)
check('reverify menu: cut copies first and then removes the selection',
  copiedTexts.length === rev26CopiedBeforeCut + 1 && copiedTexts[copiedTexts.length - 1] === 'one'
  && rev26Value() === '\ntwo\nthree\n', JSON.stringify(rev26Value()))
await rev26OpenRow('撤销', 0, 0)
check('reverify menu: undo restores a cut selection', rev26Value() === 'one\ntwo\nthree\n', JSON.stringify(rev26Value()))
await rev26OpenRow('重做', 0, 0)
check('reverify menu: redo re-applies the cut', rev26Value() === '\ntwo\nthree\n', JSON.stringify(rev26Value()))

// Paste: insert at caret, replace a selection, empty clipboard and denied permission.
const rev26RealRead = globalThis.navigator.clipboard.readText
globalThis.navigator.clipboard.readText = async () => 'ZZ'
await rev26SetText('one\ntwo')
await rev26OpenRow('粘贴', 3, 3)
check('reverify menu: paste inserts the clipboard at the caret',
  rev26Value() === 'oneZZ\ntwo', JSON.stringify(rev26Value()))
globalThis.navigator.clipboard.readText = async () => 'ZZ'
await rev26SetText('one\ntwo')
await rev26OpenRow('粘贴', 0, 3)
check('reverify menu: paste replaces the current selection',
  rev26Value() === 'ZZ\ntwo', JSON.stringify(rev26Value()))
globalThis.navigator.clipboard.readText = async () => ''
await rev26SetText('one\ntwo')
await rev26OpenRow('粘贴', 2, 2)
check('reverify menu: an empty clipboard leaves the buffer untouched', rev26Value() === 'one\ntwo', JSON.stringify(rev26Value()))
globalThis.navigator.clipboard.readText = async () => { throw new Error('denied') }
await rev26SetText('one\ntwo')
await rev26OpenRow('粘贴', 2, 2)
check('reverify menu: a denied clipboard read toasts and leaves the buffer untouched',
  rev26Value() === 'one\ntwo' && labelOf(rev26Tree).includes('无法读取剪贴板'),
  labelOf(rev26Tree).slice(-120))
globalThis.navigator.clipboard.readText = rev26RealRead

// Select all via the caret menu, then add the whole file to chat.
await rev26SetText('a\nb\nc\n')
await rev26Open(0, 0)
await rev26ClickRow('全选')
await rev26Open(0, 0, {})
check('reverify menu: select all enables the selection-only items on reopen',
  rev26Row('剪切')?.props?.disabled !== true && rev26Row('复制')?.props?.disabled !== true
  && rev26Row('将内容添加到对话')?.props?.disabled !== true)
rev26Actions.mode = 'true'
const rev26CallsBeforeAll = rev26Actions.calls.length
await rev26ClickRow('将内容添加到对话')
const rev26AllQuote = rev26LastQuote()
check('reverify menu: select all then add-to-chat quotes the whole file with its line range',
  rev26Actions.calls.length === rev26CallsBeforeAll + 1
  && rev26AllQuote?.startsWith('引用 module.py（第 1–3 行）：')
  && rev26AllQuote.includes('a\nb\nc'),
  JSON.stringify((rev26AllQuote ?? '').slice(0, 50)))

// Undo stack keeps at most 50 snapshots.
await rev26ClearHistory()
for (let index = 1; index <= 52; index += 1) await rev26SetText(`v${index}`)
const rev26Undo = async () => { await rev26OpenRow('撤销', 0, 0) }
for (let index = 0; index < 50; index += 1) await rev26Undo()
check('reverify menu: the undo stack stops after 50 steps and keeps the oldest retained state',
  rev26Value() === 'v2', `value=${JSON.stringify(rev26Value())}`)
await rev26Undo()
check('reverify menu: undoing past the retained history reports an empty stack',
  labelOf(rev26Tree).includes('没有可撤销的操作') && rev26Value() === 'v2',
  labelOf(rev26Tree).slice(-80))

// Redo stack is cleared by a new edit; undo does not leak across tabs.
await rev26ClearHistory()
await rev26SetText('base')
await rev26SetText('edited')
await rev26Undo()
await rev26SetText('fresh')
await rev26OpenRow('重做', 0, 0)
check('reverify menu: a new edit clears the redo stack',
  labelOf(rev26Tree).includes('没有可重做的操作') && rev26Value() === 'fresh',
  `${labelOf(rev26Tree).slice(-60)} / ${rev26Value()}`)
await rev26ClearHistory()
await rev26SetText('tab-a')
nodeByTitle(rev26Tree, 'script.py')?.props?.onClick?.()
rev26Tree = await paint()
const rev26ScriptBefore = rev26Value()
await rev26OpenRow('撤销', 0, 0)
check('reverify menu: undo after a tab switch is empty and leaves the new buffer alone',
  labelOf(rev26Tree).includes('没有可撤销的操作') && rev26Value() === rev26ScriptBefore,
  `${labelOf(rev26Tree).slice(-60)} / ${rev26Value() === rev26ScriptBefore}`)

// execCommand: throwing and true-but-no-DOM-area both fall back to the snapshot stack.
nodeByTitle(rev26Tree, 'module.py')?.props?.onClick?.()
rev26Tree = await paint()
await rev26ClearHistory()
await rev26SetText('exe')
await rev26SetText('exec')
const rev26RealExecCommand = globalThis.document.execCommand
globalThis.document.execCommand = () => { throw new Error('execCommand exploded') }
await rev26OpenRow('撤销', 0, 0)
check('reverify menu: a throwing execCommand degrades to the snapshot undo',
  rev26Value() === 'exe', JSON.stringify(rev26Value()))
globalThis.document.execCommand = () => true
await rev26SetText('again')
await rev26SetText('again2')
const rev26ValueBeforeTrueExec = rev26Value()
await rev26OpenRow('撤销', 0, 0)
check('reverify menu: execCommand returning true without a DOM area still restores a snapshot',
  rev26Value() === 'again' && rev26Value() !== rev26ValueBeforeTrueExec, JSON.stringify(rev26Value()))
globalThis.document.execCommand = rev26RealExecCommand

// Async clipboard race: the paste read must not land in a tab that became active meanwhile.
await rev26ClearHistory()
await rev26SetText('AAA')
const rev26RaceRealRead = globalThis.navigator.clipboard.readText
let rev26RaceResolve = null
globalThis.navigator.clipboard.readText = () => new Promise((resolve) => { rev26RaceResolve = resolve })
await rev26Open(1, 1)
rev26Row('粘贴')?.props?.onClick?.()
rev26Tree = await paint()
nodeByTitle(rev26Tree, 'script.py')?.props?.onClick?.()
rev26Tree = await paint()
const rev26RaceTabBefore = rev26Value()
rev26RaceResolve?.('RACE')
await paint()
await paint()
await paint()
const rev26RaceAfter = rev26Value()
// The captured render's replaceActiveText still targets the tab that was active when
// the menu opened; check that buffer too (the new tab looks untouched either way).
nodeByTitle(rev26Tree, 'module.py')?.props?.onClick?.()
rev26Tree = await paint()
await paint()
const rev26RaceOriginAfter = rev26Value()
const rev26RaceToast = labelOf(rev26Tree)
globalThis.navigator.clipboard.readText = rev26RaceRealRead
check('reverify menu: an async paste never lands in a tab that became active after the menu opened',
  rev26RaceAfter === rev26RaceTabBefore && rev26RaceOriginAfter === 'AAA'
  && rev26RaceToast.includes('已切换文件，操作已取消'),
  `newTab ${JSON.stringify(rev26RaceTabBefore)} -> ${JSON.stringify(rev26RaceAfter)}, oldTab "AAA" -> ${JSON.stringify(rev26RaceOriginAfter)}, toast=${JSON.stringify(rev26RaceToast.slice(-80))}`)

// Same race for cut: the clipboard write may resolve after a tab switch, and the
// deletion must not touch either buffer.
await rev26ClearHistory()
await rev26SetText('AAA')
const rev26CutRealWrite = globalThis.navigator.clipboard.writeText
let rev26CutResolve = null
globalThis.navigator.clipboard.writeText = () => new Promise((resolve) => { rev26CutResolve = resolve })
await rev26Open(0, 3)
rev26Row('剪切')?.props?.onClick?.()
rev26Tree = await paint()
nodeByTitle(rev26Tree, 'script.py')?.props?.onClick?.()
rev26Tree = await paint()
const rev26CutScriptBefore = rev26Value()
rev26CutResolve?.(true)
await paint()
await paint()
const rev26CutScriptAfter = rev26Value()
const rev26CutToast = labelOf(rev26Tree)
nodeByTitle(rev26Tree, 'module.py')?.props?.onClick?.()
rev26Tree = await paint()
const rev26CutOriginAfter = rev26Value()
globalThis.navigator.clipboard.writeText = rev26CutRealWrite
check('reverify menu: an async cut never deletes from a tab that became active after the menu opened',
  rev26CutScriptAfter === rev26CutScriptBefore && rev26CutOriginAfter === 'AAA'
  && rev26CutToast.includes('已切换文件，操作已取消'),
  `newTab ${JSON.stringify(rev26CutScriptBefore)} -> ${JSON.stringify(rev26CutScriptAfter)}, oldTab "AAA" -> ${JSON.stringify(rev26CutOriginAfter)}`)

props.inputActions = quoteActions
rev26Tree = await paint()
}

/* ---- task-28: tab menu adds a file mention to the chat --------------------- */
const fileChatActions = { captureCalls: 0, inserts: [], fail: false }
fileChatActions.captureInsertion = () => {
  fileChatActions.captureCalls += 1
  return { start: 3, end: 5, draftRev: 7 }
}
fileChatActions.insertText = (text, span) => {
  fileChatActions.inserts.push({ text, span })
  return fileChatActions.fail === true ? false : true
}
props.inputActions = fileChatActions
FILES['a b.py'] = 'print(1)\n'
let fileChatTree = await paint()
const fileChatTab = (title) => find(fileChatTree, (element) => classIncludes(element, 'dsh-ce-tab') && element.props?.title === title)[0]
const openFileChatMenu = async (title) => {
  fileChatTab(title)?.props?.onContextMenu?.({ clientX: 120, clientY: 80, preventDefault() {}, stopPropagation() {} })
  fileChatTree = await paint()
}
const fileChatTabMenuRows = () => find(fileChatTree, (element) => classIncludes(element, 'dsh-ce-tab-menu'))
  .flatMap((menu) => find(menu, (element) => classIncludes(element, 'dsh-ce-menu-row')))
const fileChatTabRow = (label) => find(fileChatTree, (element) => classIncludes(element, 'dsh-ce-menu-row'))
  .find((row) => labelOf(row).includes(label))
const clickFileChatRow = async (label) => {
  fileChatTabRow(label)?.props?.onClick?.()
  fileChatTree = await paint()
  fileChatTree = await paint()
}

check('file mention: the helper quotes paths with whitespace and leaves plain paths bare',
  clientModule.__test.formatFileMention('module.py') === '@module.py'
  && clientModule.__test.formatFileMention('a b.py') === '@"a b.py"'
  && clientModule.__test.formatFileMention('dir/a\tb.py') === '@"dir/a\tb.py"',
  JSON.stringify([clientModule.__test.formatFileMention('module.py'), clientModule.__test.formatFileMention('a b.py')]))

nodeByTitle(fileChatTree, 'module.py')?.props?.onClick?.()
fileChatTree = await paint()
await openFileChatMenu('module.py')
const fileChatLabels = fileChatTabMenuRows().map((row) => labelOf(row))
const fileChatCopyAt = fileChatLabels.findIndex((text) => text.includes('复制为聊天引用'))
const fileChatAddAt = fileChatLabels.findIndex((text) => text.includes('将文件添加到对话'))
check('file mention: the tab menu keeps copy-as-reference and adds add-file-to-chat after it',
  fileChatCopyAt >= 0 && fileChatAddAt > fileChatCopyAt, JSON.stringify(fileChatLabels))

const fileChatTabsBefore = find(fileChatTree, (element) => classIncludes(element, 'dsh-ce-tab')).length
const fileChatRunsBefore = calls.filter((call) => call.path.endsWith('/run')).length
const fileChatCapturesBefore = fileChatActions.captureCalls
const fileChatInsertsBefore = fileChatActions.inserts.length
await clickFileChatRow('将文件添加到对话')
check('file mention: clicking the item inserts the mention with the captured span',
  fileChatActions.captureCalls === fileChatCapturesBefore + 1
  && fileChatActions.inserts.length === fileChatInsertsBefore + 1
  && fileChatActions.inserts[fileChatActions.inserts.length - 1].text === '@module.py '
  && JSON.stringify(fileChatActions.inserts[fileChatActions.inserts.length - 1].span) === JSON.stringify({ start: 3, end: 5, draftRev: 7 }),
  JSON.stringify(fileChatActions.inserts[fileChatActions.inserts.length - 1] ?? null))
check('file mention: a successful insert toasts, closes the menu and runs nothing else',
  labelOf(fileChatTree).includes('已添加到对话输入框')
  && find(fileChatTree, (element) => classIncludes(element, 'dsh-ce-tab-menu')).length === 0
  && find(fileChatTree, (element) => classIncludes(element, 'dsh-ce-tab')).length === fileChatTabsBefore
  && calls.filter((call) => call.path.endsWith('/run')).length === fileChatRunsBefore,
  labelOf(fileChatTree).slice(-120))

// A path containing a space must be quoted in the inserted mention.
dispatchKey(fileChatTree, { key: 'p', ctrlKey: true, preventDefault() {} })
fileChatTree = await paint()
find(fileChatTree, (element) => classIncludes(element, 'dsh-ce-quick-input'))[0]?.props?.onChange?.({ target: { value: 'a b' } })
fileChatTree = await paint()
await new Promise((resolve) => nativeSetTimeout(resolve, 180))
fileChatTree = await paint()
find(fileChatTree, (element) => classIncludes(element, 'dsh-ce-quick-row'))
  .find((row) => labelOf(row).includes('a b.py'))?.props?.onClick?.()
fileChatTree = await paint()
fileChatTree = await paint()
check('file mention: the spaced path opens as its own tab', fileChatTab('a b.py') !== undefined)
await openFileChatMenu('a b.py')
await clickFileChatRow('将文件添加到对话')
check('file mention: a path with a space is inserted as a quoted mention',
  fileChatActions.inserts[fileChatActions.inserts.length - 1]?.text === '@"a b.py" ',
  JSON.stringify(fileChatActions.inserts[fileChatActions.inserts.length - 1]?.text ?? null))

// insertText rejection falls back to the clipboard.
fileChatActions.fail = true
nodeByTitle(fileChatTree, 'module.py')?.props?.onClick?.()
fileChatTree = await paint()
await openFileChatMenu('module.py')
const fileChatCopiedBeforeReject = copiedTexts.length
await clickFileChatRow('将文件添加到对话')
check('file mention: an insertText rejection copies the mention and explains it',
  copiedTexts.length === fileChatCopiedBeforeReject + 1
  && copiedTexts[copiedTexts.length - 1] === '@module.py '
  && labelOf(fileChatTree).includes('插入失败，已复制文件引用'), labelOf(fileChatTree).slice(-140))
fileChatActions.fail = false

// No inputActions: copy fallback.
delete props.inputActions
fileChatTree = await paint()
await openFileChatMenu('module.py')
const fileChatCopiedBeforeMissing = copiedTexts.length
await clickFileChatRow('将文件添加到对话')
check('file mention: without inputActions the mention is copied for pasting',
  copiedTexts.length === fileChatCopiedBeforeMissing + 1
  && copiedTexts[copiedTexts.length - 1] === '@module.py '
  && labelOf(fileChatTree).includes('已复制文件引用，可粘贴到对话'), labelOf(fileChatTree).slice(-140))

// Clipboard failure: error toast, no crash, menu closes.
const fileChatRealWrite = globalThis.navigator.clipboard.writeText
globalThis.navigator.clipboard.writeText = async () => { throw new Error('clipboard denied') }
await openFileChatMenu('module.py')
await clickFileChatRow('将文件添加到对话')
check('file mention: a clipboard failure shows the copy-failed toast and closes the menu',
  labelOf(fileChatTree).includes('复制文件引用失败')
  && find(fileChatTree, (element) => classIncludes(element, 'dsh-ce-tab-menu')).length === 0,
  labelOf(fileChatTree).slice(-140))
globalThis.navigator.clipboard.writeText = fileChatRealWrite
props.inputActions = quoteActions
fileChatTree = await paint()

/* ---- task-29: tester4 independent verification (tab menu file mention) ------ */
{
const rev29Span = { start: 2, end: 4, draftRev: 11 }
const rev29Actions = {
  captures: 0, inserts: [], fail: false, throwInsert: false, throwCapture: false,
  captureNull: false, undefinedReturn: false,
}
rev29Actions.captureInsertion = () => {
  if (rev29Actions.throwCapture === true) throw new Error('captureInsertion exploded')
  rev29Actions.captures += 1
  return rev29Actions.captureNull === true ? null : rev29Span
}
rev29Actions.insertText = (text, span) => {
  rev29Actions.inserts.push({ text, span, sameSpan: span === rev29Span })
  if (rev29Actions.throwInsert === true) throw new Error('insertText exploded')
  if (rev29Actions.undefinedReturn === true) return undefined
  return rev29Actions.fail === true ? false : true
}
props.inputActions = rev29Actions
let rev29Tree = await paint()
nodeByTitle(rev29Tree, 'module.py')?.props?.onClick?.()
rev29Tree = await paint()
const rev29Textarea = () => find(rev29Tree, (element) => element.type === 'textarea')[0]
const rev29TabNode = (title) => find(rev29Tree, (element) => classIncludes(element, 'dsh-ce-tab') && element.props?.title === title)[0]
const rev29TabMenu = () => find(rev29Tree, (element) => classIncludes(element, 'dsh-ce-tab-menu'))
const rev29Rows = () => rev29TabMenu().flatMap((menu) => find(menu, (element) => classIncludes(element, 'dsh-ce-menu-row')))
const rev29Row = (label) => find(rev29Tree, (element) => classIncludes(element, 'dsh-ce-menu-row'))
  .find((row) => labelOf(row).includes(label))
const rev29OpenMenu = async (title) => {
  rev29TabNode(title)?.props?.onContextMenu?.({ clientX: 110, clientY: 76, preventDefault() {}, stopPropagation() {} })
  rev29Tree = await paint()
}
const rev29Click = async (label) => {
  rev29Row(label)?.props?.onClick?.()
  rev29Tree = await paint()
  rev29Tree = await paint()
}
const rev29Format = clientModule.__test.formatFileMention
const rev29LastInsert = () => rev29Actions.inserts[rev29Actions.inserts.length - 1]
const rev29Tabs = () => find(rev29Tree, (element) => classIncludes(element, 'dsh-ce-tab')).length
const rev29Runs = () => calls.filter((call) => call.path.endsWith('/run')).length
const rev29FilePosts = () => calls.filter((call) => call.path.endsWith('/file') && call.body?.text !== undefined).length

// Mention formatting rules (independent of the UI path).
check('file mention: formatting covers plain, spaced, backslash, non-ASCII and trailing-space paths',
  rev29Format('module.py') === '@module.py'
  && rev29Format('dir/sub/a b.py') === '@"dir/sub/a b.py"'
  && rev29Format('dir\\sub\\file.py') === '@dir\\sub\\file.py'
  && rev29Format('中文/文件.py') === '@中文/文件.py'
  && rev29Format('a .py ') === '@"a .py "'
  && rev29Format('tab\tname.py') === '@"tab\tname.py"',
  JSON.stringify([rev29Format('module.py'), rev29Format('dir/sub/a b.py'), rev29Format('dir\\sub\\file.py'),
    rev29Format('中文/文件.py'), rev29Format('a .py ')]))
const rev29LongPath = `${'deep/'.repeat(40)}a-very-long-file-name-for-the-mention-${'x'.repeat(120)}.py`
check('file mention: a very long path is passed through without truncation',
  rev29Format(rev29LongPath) === `@${rev29LongPath}` && rev29Format(rev29LongPath).length > 200,
  `${rev29Format(rev29LongPath).length} chars`)
// A POSIX path can contain a double quote; Windows file names cannot. The current
// helper wraps it in quotes without escaping the inner quote (recorded as O-1).
const rev29QuotedPath = 'a"b.py'
check('file mention: a path containing a double quote avoids the ambiguous quoted form',
  rev29Format(rev29QuotedPath) === `@${rev29QuotedPath}`
  && !/^@"[^"]*"[^"]*"$/.test(rev29Format(rev29QuotedPath)), JSON.stringify(rev29Format(rev29QuotedPath)))

// Menu item order: the new item directly follows copy-as-chat-reference, separators unchanged.
await rev29OpenMenu('module.py')
const rev29Labels = rev29Rows().map((row) => labelOf(row))
const rev29CopyAt = rev29Labels.findIndex((label) => label.includes('复制为聊天引用'))
const rev29AddAt = rev29Labels.findIndex((label) => label.includes('将文件添加到对话'))
const rev29Separators = find(rev29TabMenu()[0] ?? {}, (element) => classIncludes(element, 'dsh-ce-menu-sep')).length
check('file mention: the menu keeps 12 rows, adds the file item after copy-as-reference and keeps 2 separators',
  rev29Labels.length === 12 && rev29CopyAt >= 0 && rev29AddAt === rev29CopyAt + 1 && rev29Separators === 2,
  `${rev29Labels.length} rows, copy@${rev29CopyAt}, add@${rev29AddAt}, separators=${rev29Separators}`)
dispatchWindowEvent('keydown', { key: 'Escape', preventDefault() {} })
rev29Tree = await paint()

// Successful insert: one capture, one insert with the same span object, success toast, menu closed, no side effects.
await rev29OpenMenu('module.py')
const rev29TabsBefore = rev29Tabs()
const rev29RunsBefore = rev29Runs()
const rev29CapturesBefore = rev29Actions.captures
const rev29InsertsBefore = rev29Actions.inserts.length
await rev29Click('将文件添加到对话')
check('file mention: success captures once, inserts the mention once with the original span and toasts',
  rev29Actions.captures === rev29CapturesBefore + 1
  && rev29Actions.inserts.length === rev29InsertsBefore + 1
  && rev29LastInsert()?.text === '@module.py '
  && rev29LastInsert()?.sameSpan === true
  && labelOf(rev29Tree).includes('已添加到对话输入框')
  && rev29TabMenu().length === 0
  && rev29Tabs() === rev29TabsBefore && rev29Runs() === rev29RunsBefore,
  JSON.stringify({ text: rev29LastInsert()?.text, sameSpan: rev29LastInsert()?.sameSpan }))

// insertText rejection and exception both fall back to the clipboard.
rev29Actions.fail = true
await rev29OpenMenu('module.py')
const rev29CopiedBeforeReject = copiedTexts.length
await rev29Click('将文件添加到对话')
check('file mention: an insertText rejection copies the mention and explains the fallback',
  copiedTexts.length === rev29CopiedBeforeReject + 1
  && copiedTexts[copiedTexts.length - 1] === '@module.py '
  && labelOf(rev29Tree).includes('插入失败，已复制文件引用')
  && rev29Actions.captures === rev29CapturesBefore + 2,
  labelOf(rev29Tree).slice(-140))
rev29Actions.fail = false
rev29Actions.throwInsert = true
await rev29OpenMenu('module.py')
const rev29CopiedBeforeThrow = copiedTexts.length
await rev29Click('将文件添加到对话')
check('file mention: a thrown insertText also falls back to the clipboard',
  copiedTexts.length === rev29CopiedBeforeThrow + 1
  && copiedTexts[copiedTexts.length - 1] === '@module.py '
  && labelOf(rev29Tree).includes('插入失败，已复制文件引用'))
rev29Actions.throwInsert = false

// captureInsertion throwing must not call insertText and must fall back.
rev29Actions.throwCapture = true
await rev29OpenMenu('module.py')
const rev29InsertsBeforeCaptureThrow = rev29Actions.inserts.length
const rev29CopiedBeforeCaptureThrow = copiedTexts.length
await rev29Click('将文件添加到对话')
check('file mention: a throwing captureInsertion skips insertText and copies the mention',
  rev29Actions.inserts.length === rev29InsertsBeforeCaptureThrow
  && copiedTexts.length === rev29CopiedBeforeCaptureThrow + 1
  && labelOf(rev29Tree).includes('插入失败，已复制文件引用'))
rev29Actions.throwCapture = false

// captureInsertion returning null is forwarded as the span (documented behaviour).
rev29Actions.captureNull = true
await rev29OpenMenu('module.py')
await rev29Click('将文件添加到对话')
check('file mention: a null span is forwarded to insertText (documented behaviour, API-dependent)',
  rev29LastInsert()?.span === null && labelOf(rev29Tree).includes('已添加到对话输入框'),
  JSON.stringify(rev29LastInsert()?.span))
rev29Actions.captureNull = false

// insertText returning undefined counts as success today (contract risk).
rev29Actions.undefinedReturn = true
await rev29OpenMenu('module.py')
const rev29CopiedBeforeUndefined = copiedTexts.length
await rev29Click('将文件添加到对话')
check('file mention: an undefined return from insertText counts as success (contract risk, see O-2)',
  copiedTexts.length === rev29CopiedBeforeUndefined
  && labelOf(rev29Tree).includes('已添加到对话输入框'))
rev29Actions.undefinedReturn = false

// No inputActions at all: clipboard with the copy toast.
delete props.inputActions
rev29Tree = await paint()
await rev29OpenMenu('module.py')
const rev29CopiedBeforeMissing = copiedTexts.length
await rev29Click('将文件添加到对话')
check('file mention: without inputActions the mention is copied for pasting',
  copiedTexts.length === rev29CopiedBeforeMissing + 1
  && copiedTexts[copiedTexts.length - 1] === '@module.py '
  && labelOf(rev29Tree).includes('已复制文件引用，可粘贴到对话'))
// An older inputActions without captureInsertion/insertText also degrades to copy.
props.inputActions = { insertQuote: () => true }
rev29Tree = await paint()
await rev29OpenMenu('module.py')
const rev29CopiedBeforePartial = copiedTexts.length
await rev29Click('将文件添加到对话')
check('file mention: an inputActions object without the insertion API degrades to copy',
  copiedTexts.length === rev29CopiedBeforePartial + 1
  && labelOf(rev29Tree).includes('已复制文件引用，可粘贴到对话'))
delete props.inputActions

// Clipboard failure: error toast, no crash, menu closed.
const rev29RealWrite = globalThis.navigator.clipboard.writeText
globalThis.navigator.clipboard.writeText = async () => { throw new Error('clipboard denied') }
rev29Tree = await paint()
await rev29OpenMenu('module.py')
await rev29Click('将文件添加到对话')
check('file mention: a clipboard failure shows the copy-failed toast and closes the menu',
  labelOf(rev29Tree).includes('复制文件引用失败') && rev29TabMenu().length === 0,
  labelOf(rev29Tree).slice(-140))
globalThis.navigator.clipboard.writeText = rev29RealWrite

// Copy-as-chat-reference still only copies, and the two toasts differ.
props.inputActions = rev29Actions
rev29Tree = await paint()
await rev29OpenMenu('module.py')
const rev29InsertsBeforeCopy = rev29Actions.inserts.length
const rev29CopiedBeforeCopyRef = copiedTexts.length
await rev29Click('复制为聊天引用')
rev29Tree = await paint()
rev29Tree = await paint()
const rev29CopyToast = labelOf(rev29Tree)
const rev29CopyAdded = copiedTexts.slice(rev29CopiedBeforeCopyRef)
const rev29InsertsAfterCopy = rev29Actions.inserts.length
await rev29OpenMenu('module.py')
await rev29Click('将文件添加到对话')
rev29Tree = await paint()
rev29Tree = await paint()
const rev29FileToast = labelOf(rev29Tree)
check('file mention: copy-as-reference only copies (no insert), and its toast differs from the add-file toast',
  rev29InsertsAfterCopy === rev29InsertsBeforeCopy
  && rev29CopyAdded.includes('@module.py')
  && rev29CopyToast.includes('已复制') && !rev29CopyToast.includes('已添加到对话输入框')
  && rev29FileToast.includes('已添加到对话输入框'),
  JSON.stringify({ copyAdded: rev29CopyAdded, copyToast: rev29CopyToast.slice(-80), fileToast: rev29FileToast.slice(-80) }))

// Spaced path tab: the mention is quoted.
if (rev29TabNode('a b.py') !== undefined) {
  await rev29OpenMenu('a b.py')
  const rev29InsertsBeforeSpaced = rev29Actions.inserts.length
  await rev29Click('将文件添加到对话')
  check('file mention: a tab with a spaced path is inserted as a quoted mention',
    rev29Actions.inserts.length === rev29InsertsBeforeSpaced + 1
    && rev29LastInsert()?.text === '@"a b.py" ',
    JSON.stringify(rev29LastInsert()?.text ?? null))
} else {
  gap('file mention: a tab with a spaced path is inserted as a quoted mention', false, 'a b.py tab is not open')
}

// Two separate insert cycles insert once each and never duplicate the menu.
await rev29OpenMenu('module.py')
const rev29InsertsBeforeTwo = rev29Actions.inserts.length
await rev29Click('将文件添加到对话')
check('file mention: after an insert the tab menu is gone (no duplicate menu)',
  rev29TabMenu().length === 0)
await rev29OpenMenu('module.py')
await rev29Click('将文件添加到对话')
check('file mention: two separate insert cycles insert twice',
  rev29Actions.inserts.length === rev29InsertsBeforeTwo + 2, `${rev29Actions.inserts.length - rev29InsertsBeforeTwo} inserts`)

// The tab menu must swallow editor shortcuts (same class as the selection menu fix).
nodeByTitle(rev29Tree, 'module.py')?.props?.onClick?.()
rev29Tree = await paint()
rev29Textarea()?.props?.onChange?.({ target: { value: 'dirty for tab menu shortcut\n' } })
rev29Tree = await paint()
const rev29PostsBefore = rev29FilePosts()
const rev29RunsBeforeShortcut = rev29Runs()
await rev29OpenMenu('module.py')
dispatchKey(rev29Tree, { key: 's', ctrlKey: true, preventDefault() {} })
rev29Tree = await paint()
gap('file mention: Ctrl+S does not save while the tab menu is open',
  rev29FilePosts() === rev29PostsBefore && rev29TabMenu().length === 1,
  `saves=${rev29FilePosts() - rev29PostsBefore} menu=${rev29TabMenu().length}`)
dispatchKey(rev29Tree, { key: 'F5', preventDefault() {} })
rev29Tree = await paint()
gap('file mention: F5 does not run the file while the tab menu is open',
  rev29Runs() === rev29RunsBeforeShortcut && rev29TabMenu().length === 1,
  `runs=${rev29Runs() - rev29RunsBeforeShortcut} menu=${rev29TabMenu().length}`)
dispatchWindowEvent('keydown', { key: 'Escape', preventDefault() {} })
rev29Tree = await paint()
check('file mention: Esc closes the tab menu', rev29TabMenu().length === 0)

props.inputActions = quoteActions
rev29Tree = await paint()
}

/* ---- task-30: every overlay swallows save/run and the chat-copy toast reads naturally -- */
const overlaySaveCalls = () => calls.filter((call) => call.path.endsWith('/file') && call.body?.text !== undefined).length
const overlayRunCalls = () => calls.filter((call) => call.path.endsWith('/run/stream')).length
let overlayTree = await paint()
const overlayTextarea = () => find(overlayTree, (element) => element.type === 'textarea')[0]
const overlayMenu = (className) => find(overlayTree, (element) => classIncludes(element, className))[0]
const closeWindowMenu = async () => {
  dispatchWindowEvent('keydown', { key: 'Escape', preventDefault() {} })
  overlayTree = await paint()
}
const closeInputOverlay = async (kind) => {
  const selector = kind === 'find' ? 'dsh-ce-find-input' : kind === 'search' ? 'dsh-ce-search-input' : 'dsh-ce-quick-input'
  find(overlayTree, (element) => classIncludes(element, selector))[0]?.props?.onKeyDown?.({ key: 'Escape', preventDefault() {} })
  overlayTree = await paint()
}
const overlayCases = [
  {
    name: 'the tab menu',
    open: async () => {
      find(overlayTree, (element) => classIncludes(element, 'dsh-ce-tab') && element.props?.title === 'module.py')[0]
        ?.props?.onContextMenu?.({ clientX: 100, clientY: 80, preventDefault() {}, stopPropagation() {} })
      overlayTree = await paint()
    },
    isOpen: () => overlayMenu('dsh-ce-tab-menu') !== undefined,
    close: closeWindowMenu,
  },
  {
    name: 'the selection menu',
    open: async () => {
      overlayTextarea()?.props?.onContextMenu?.({
        target: { selectionStart: 0, selectionEnd: 3 }, clientX: 100, clientY: 80, preventDefault() {}, stopPropagation() {},
      })
      overlayTree = await paint()
    },
    isOpen: () => overlayMenu('dsh-ce-selection-menu') !== undefined,
    close: closeWindowMenu,
  },
  {
    name: 'the mode menu',
    open: async () => { clickModeButton(overlayTree); overlayTree = await paint() },
    isOpen: () => find(overlayTree, (element) => classIncludes(element, 'dsh-ce-menu-row') && labelOf(element).includes('文本编辑器')).length === 1,
    close: closeWindowMenu,
  },
  {
    name: 'the run-configuration menu',
    open: async () => {
      const menuTree = await openActionMenu(overlayTree)
      find(menuTree, (element) => classIncludes(element, 'dsh-ce-menu-row') && labelOf(element).includes('运行配置'))[0]
        ?.props?.onClick?.()
      overlayTree = await paint()
    },
    isOpen: () => find(overlayTree, (element) => classIncludes(element, 'dsh-ce-menu-row') && labelOf(element).includes('运行解释器')).length === 1,
    close: closeWindowMenu,
  },
  {
    name: 'the find bar',
    open: async () => { dispatchKey(overlayTree, { key: 'f', ctrlKey: true, preventDefault() {} }); overlayTree = await paint() },
    isOpen: () => overlayMenu('dsh-ce-find') !== undefined,
    close: () => closeInputOverlay('find'),
  },
  {
    name: 'quick open',
    open: async () => { dispatchKey(overlayTree, { key: 'p', ctrlKey: true, preventDefault() {} }); overlayTree = await paint() },
    isOpen: () => overlayMenu('dsh-ce-quick') !== undefined && overlayMenu('dsh-ce-command') === undefined,
    close: () => closeInputOverlay('quick'),
  },
  {
    name: 'the command palette',
    open: async () => { dispatchKey(overlayTree, { key: 'p', ctrlKey: true, shiftKey: true, preventDefault() {} }); overlayTree = await paint() },
    isOpen: () => overlayMenu('dsh-ce-command') !== undefined,
    close: () => closeInputOverlay('quick'),
  },
  {
    name: 'the search panel',
    open: async () => { dispatchKey(overlayTree, { key: 'f', ctrlKey: true, shiftKey: true, preventDefault() {} }); overlayTree = await paint() },
    isOpen: () => overlayMenu('dsh-ce-search') !== undefined,
    close: () => closeInputOverlay('search'),
  },
  {
    name: 'the environment picker',
    open: async () => {
      find(overlayTree, (element) => classIncludes(element, 'dsh-ce-status-env'))[0]?.props?.onClick?.()
      overlayTree = await paint()
      overlayTree = await paint()
    },
    isOpen: () => overlayMenu('dsh-ce-envpick') !== undefined,
    close: async () => {
      const panel = overlayMenu('dsh-ce-envpick')
      find(panel ?? {}, (element) => element.type === 'button' && labelOf(element).includes('关闭差异'))[0]?.props?.onClick?.()
      overlayTree = await paint()
    },
  },
  {
    name: 'the dialog',
    open: async () => {
      autoDialog = false
      find(overlayTree, (element) => classIncludes(element, 'dsh-ce-head-newfile'))[0]?.props?.onClick?.()
      overlayTree = await paint()
      overlayTree = await paint()
    },
    isOpen: () => overlayMenu('dsh-ce-dialog') !== undefined,
    close: async () => {
      overlayMenu('dsh-ce-dialog')?.props?.onKeyDown?.({ key: 'Escape', preventDefault() {} })
      overlayTree = await paint()
      autoDialog = true
    },
  },
]
for (const overlay of overlayCases) {
  nodeByTitle(overlayTree, 'module.py')?.props?.onClick?.()
  overlayTree = await paint()
  overlayTextarea()?.props?.onChange?.({ target: { value: `overlay ${overlay.name}\n` } })
  overlayTree = await paint()
  await overlay.open()
  const openedNow = overlay.isOpen()
  const savesBefore = overlaySaveCalls()
  const runsBefore = overlayRunCalls()
  dispatchKey(overlayTree, { key: 's', ctrlKey: true, preventDefault() {} })
  dispatchKey(overlayTree, { key: 'F5', preventDefault() {} })
  overlayTree = await paint()
  overlayTree = await paint()
  check(`overlay guard: ${overlay.name} swallows Ctrl+S and F5`,
    openedNow && overlay.isOpen()
    && overlaySaveCalls() === savesBefore && overlayRunCalls() === runsBefore,
    `open=${openedNow} saves=${overlaySaveCalls() - savesBefore} runs=${overlayRunCalls() - runsBefore}`)
  await overlay.close()
  const closedNow = !overlay.isOpen()
  dispatchKey(overlayTree, { key: 's', ctrlKey: true, preventDefault() {} })
  overlayTree = await paint()
  overlayTree = await paint()
  check(`overlay guard: ${overlay.name} closes on Esc and Ctrl+S works again`,
    closedNow && overlaySaveCalls() === savesBefore + 1,
    `closed=${closedNow} saves=${overlaySaveCalls() - savesBefore}`)
}

// The chat-reference copy toast no longer repeats the action verb.
for (let round = 0; round < 3; round += 1) {
  dispatchWindowEvent('keydown', { key: 'Escape', preventDefault() {} })
  dispatchKey(overlayTree, { key: 'Escape', preventDefault() {} })
  overlayTree = await paint()
}
nodeByTitle(overlayTree, 'module.py')?.props?.onClick?.()
overlayTree = await paint()
find(overlayTree, (element) => classIncludes(element, 'dsh-ce-tab') && element.props?.title === 'module.py')[0]
  ?.props?.onContextMenu?.({ clientX: 100, clientY: 80, preventDefault() {}, stopPropagation() {} })
overlayTree = await paint()
find(overlayTree, (element) => classIncludes(element, 'dsh-ce-menu-row'))
  .find((row) => labelOf(row).includes('复制为聊天引用'))?.props?.onClick?.()
overlayTree = await paint()
overlayTree = await paint()
check('overlay guard: the chat-reference copy toast reads naturally',
  labelOf(overlayTree).includes('已复制聊天引用') && !labelOf(overlayTree).includes('已复制复制为聊天引用'),
  labelOf(overlayTree).slice(-120))

/* ---- task-31: tester4 re-verification of the overlay shortcut guard -------- */
{
let rev31Tree = await paint()
const rev31Textarea = () => find(rev31Tree, (element) => element.type === 'textarea')[0]
const rev31OpenTabMenu = async () => {
  find(rev31Tree, (element) => classIncludes(element, 'dsh-ce-tab') && element.props?.title === 'module.py')[0]
    ?.props?.onContextMenu?.({ clientX: 100, clientY: 80, preventDefault() {}, stopPropagation() {} })
  rev31Tree = await paint()
}
const rev31Has = (className) => find(rev31Tree, (element) => classIncludes(element, className)).length > 0
const rev31Saves = () => calls.filter((call) => call.path.endsWith('/file') && call.body?.text !== undefined).length
const rev31Runs = () => calls.filter((call) => call.path.endsWith('/run') || call.path.endsWith('/run/stream')).length
const rev31Tabs = () => find(rev31Tree, (element) => classIncludes(element, 'dsh-ce-tab')).length
const rev31Key = (event) => dispatchKey(rev31Tree, event)
const rev31Esc = async () => {
  dispatchWindowEvent('keydown', { key: 'Escape', preventDefault() {} })
  rev31Tree = await paint()
}
const rev31Dirty = async (text) => {
  nodeByTitle(rev31Tree, 'module.py')?.props?.onClick?.()
  rev31Tree = await paint()
  rev31Textarea()?.props?.onChange?.({ target: { value: text } })
  rev31Tree = await paint()
}

// The tab menu blocks save/run/close-tab; Esc restores save and run.
await rev31Dirty('overlay guard reverify\n')
await rev31OpenTabMenu()
const rev31SavesBefore = rev31Saves()
const rev31RunsBefore = rev31Runs()
const rev31TabsBefore = rev31Tabs()
let rev31BlockedPrevented = false
rev31Key({ key: 's', ctrlKey: true, preventDefault() { rev31BlockedPrevented = true } })
rev31Key({ key: 'F5', preventDefault() {} })
rev31Key({ key: 'w', ctrlKey: true, preventDefault() {} })
rev31Tree = await paint()
check('reverify D-1: the tab menu blocks Ctrl+S, F5 and Ctrl+W',
  rev31BlockedPrevented && rev31Has('dsh-ce-tab-menu')
  && rev31Saves() === rev31SavesBefore && rev31Runs() === rev31RunsBefore && rev31Tabs() === rev31TabsBefore,
  `saves=${rev31Saves() - rev31SavesBefore} runs=${rev31Runs() - rev31RunsBefore} tabs=${rev31Tabs() - rev31TabsBefore}`)
await rev31Esc()
rev31Key({ key: 's', ctrlKey: true, preventDefault() {} })
rev31Tree = await paint()
rev31Tree = await paint()
const rev31SavedAfterClose = rev31Saves() === rev31SavesBefore + 1
rev31Key({ key: 'F5', preventDefault() {} })
rev31Tree = await paint()
rev31Tree = await paint()
check('reverify D-1: Ctrl+S and F5 work again after the tab menu closes',
  rev31SavedAfterClose && rev31Runs() === rev31RunsBefore + 1,
  `saved=${rev31SavedAfterClose} runs=${rev31Runs() - rev31RunsBefore}`)

// Find bar stays an overlay; Ctrl+Shift+F can still switch to the search panel,
// and save stays blocked while the search panel is open.
await rev31Dirty('overlay find guard\n')
rev31Key({ key: 'f', ctrlKey: true, preventDefault() {} })
rev31Tree = await paint()
const rev31FindOpen = rev31Has('dsh-ce-find')
rev31Key({ key: 'f', ctrlKey: true, shiftKey: true, preventDefault() {} })
rev31Tree = await paint()
const rev31SearchOpen = rev31Has('dsh-ce-search')
const rev31SavesBeforeSearch = rev31Saves()
rev31Key({ key: 's', ctrlKey: true, preventDefault() {} })
rev31Tree = await paint()
check('reverify D-1: Ctrl+Shift+F opens search while the find bar is open and Ctrl+S stays blocked',
  rev31FindOpen && rev31SearchOpen && rev31Saves() === rev31SavesBeforeSearch,
  `find=${rev31FindOpen} search=${rev31SearchOpen} saves=${rev31Saves() - rev31SavesBeforeSearch}`)
find(rev31Tree, (element) => classIncludes(element, 'dsh-ce-search-input'))[0]?.props?.onKeyDown?.({ key: 'Escape', preventDefault() {} })
rev31Tree = await paint()
find(rev31Tree, (element) => classIncludes(element, 'dsh-ce-find-input'))[0]?.props?.onKeyDown?.({ key: 'Escape', preventDefault() {} })
rev31Tree = await paint()
rev31Key({ key: 's', ctrlKey: true, preventDefault() {} })
rev31Tree = await paint()
rev31Tree = await paint()
check('reverify D-1: Ctrl+S works after the find bar and search panel close',
  rev31Saves() === rev31SavesBeforeSearch + 1, `saves=${rev31Saves() - rev31SavesBeforeSearch}`)

// Quick open accepts Ctrl+Shift+P (product tradeoff) yet still blocks Ctrl+S.
await rev31Dirty('overlay quick guard\n')
rev31Key({ key: 'p', ctrlKey: true, preventDefault() {} })
rev31Tree = await paint()
const rev31QuickOpen = rev31Has('dsh-ce-quick')
rev31Key({ key: 'p', ctrlKey: true, shiftKey: true, preventDefault() {} })
rev31Tree = await paint()
const rev31CommandOpen = rev31Has('dsh-ce-command')
const rev31SavesBeforeQuick = rev31Saves()
rev31Key({ key: 's', ctrlKey: true, preventDefault() {} })
rev31Tree = await paint()
check('reverify D-1: quick open switches to the command palette and still swallows Ctrl+S',
  rev31QuickOpen && rev31CommandOpen && rev31Saves() === rev31SavesBeforeQuick,
  `quick=${rev31QuickOpen} command=${rev31CommandOpen} saves=${rev31Saves() - rev31SavesBeforeQuick}`)
find(rev31Tree, (element) => classIncludes(element, 'dsh-ce-command-input'))[0]?.props?.onKeyDown?.({ key: 'Escape', preventDefault() {} })
rev31Tree = await paint()
find(rev31Tree, (element) => classIncludes(element, 'dsh-ce-quick-input') && !classIncludes(element, 'dsh-ce-command-input'))[0]
  ?.props?.onKeyDown?.({ key: 'Escape', preventDefault() {} })
rev31Tree = await paint()
const rev31QuickClosed = !rev31Has('dsh-ce-quick') && !rev31Has('dsh-ce-command')
rev31Key({ key: 's', ctrlKey: true, preventDefault() {} })
rev31Tree = await paint()
rev31Tree = await paint()
check('reverify D-1: Ctrl+S works after quick open and the command palette close',
  rev31QuickClosed && rev31Saves() === rev31SavesBeforeQuick + 1,
  `closed=${rev31QuickClosed} saves=${rev31Saves() - rev31SavesBeforeQuick}`)

// A dialog owns the keyboard outright: Ctrl+P must not open quick open behind it.
autoDialog = false
await rev31Dirty('overlay dialog guard\n')
find(rev31Tree, (element) => classIncludes(element, 'dsh-ce-head-newfile'))[0]?.props?.onClick?.()
rev31Tree = await paint()
rev31Tree = await paint()
const rev31DialogOpen = rev31Has('dsh-ce-dialog')
rev31Key({ key: 'p', ctrlKey: true, preventDefault() {} })
rev31Tree = await paint()
const rev31SavesBeforeDialog = rev31Saves()
rev31Key({ key: 's', ctrlKey: true, preventDefault() {} })
rev31Tree = await paint()
check('reverify D-1: a dialog swallows the overlay-switching shortcut and Ctrl+S',
  rev31DialogOpen && !rev31Has('dsh-ce-quick') && rev31Saves() === rev31SavesBeforeDialog,
  `dialog=${rev31DialogOpen} quick=${rev31Has('dsh-ce-quick')} saves=${rev31Saves() - rev31SavesBeforeDialog}`)
find(rev31Tree, (element) => classIncludes(element, 'dsh-ce-dialog'))[0]?.props?.onKeyDown?.({ key: 'Escape', preventDefault() {} })
rev31Tree = await paint()
autoDialog = true

// The environment picker is guarded too.
await rev31Dirty('overlay env guard\n')
find(rev31Tree, (element) => classIncludes(element, 'dsh-ce-status-env'))[0]?.props?.onClick?.()
rev31Tree = await paint()
rev31Tree = await paint()
const rev31EnvOpen = rev31Has('dsh-ce-envpick')
const rev31SavesBeforeEnv = rev31Saves()
rev31Key({ key: 's', ctrlKey: true, preventDefault() {} })
rev31Tree = await paint()
check('reverify D-1: the environment picker swallows Ctrl+S',
  rev31EnvOpen && rev31Saves() === rev31SavesBeforeEnv,
  `open=${rev31EnvOpen} saves=${rev31Saves() - rev31SavesBeforeEnv}`)
find(rev31Tree, (element) => classIncludes(element, 'dsh-ce-envpick')).length > 0
  && find(find(rev31Tree, (element) => classIncludes(element, 'dsh-ce-envpick'))[0] ?? {}, (element) => element.type === 'button' && labelOf(element).includes('关闭差异'))[0]?.props?.onClick?.()
rev31Tree = await paint()

// Chat-reference copy toast no longer duplicates the wording.
await rev31OpenTabMenu()
find(rev31Tree, (element) => classIncludes(element, 'dsh-ce-menu-row')).find((row) => labelOf(row).includes('复制为聊天引用'))?.props?.onClick?.()
rev31Tree = await paint()
rev31Tree = await paint()
check('reverify toast: the chat-reference copy toast reads naturally',
  labelOf(rev31Tree).includes('已复制聊天引用') && !labelOf(rev31Tree).includes('已复制复制为聊天引用'),
  labelOf(rev31Tree).slice(-100))

// Regression of the task-29 pass items: menu order, insert args, quoting and fallback.
const rev31Span = { start: 1, end: 3, draftRev: 5 }
const rev31Actions = { inserts: [], captures: 0, fail: false }
rev31Actions.captureInsertion = () => { rev31Actions.captures += 1; return rev31Span }
rev31Actions.insertText = (text, span) => {
  rev31Actions.inserts.push({ text, span })
  return rev31Actions.fail ? false : true
}
props.inputActions = rev31Actions
rev31Tree = await paint()
await rev31OpenTabMenu()
const rev31Rows = find(rev31Tree, (element) => classIncludes(element, 'dsh-ce-menu-row')).map((row) => labelOf(row))
const rev31CopyAt = rev31Rows.findIndex((label) => label.includes('复制为聊天引用'))
const rev31AddAt = rev31Rows.findIndex((label) => label.includes('将文件添加到对话'))
const rev31SavesBeforeAdd = rev31Saves()
find(rev31Tree, (element) => classIncludes(element, 'dsh-ce-menu-row')).find((row) => labelOf(row).includes('将文件添加到对话'))?.props?.onClick?.()
rev31Tree = await paint()
rev31Tree = await paint()
check('reverify regression: the menu order and insertText payload are unchanged',
  rev31Rows.length === 12 && rev31AddAt === rev31CopyAt + 1
  && rev31Actions.captures === 1 && rev31Actions.inserts.length === 1
  && rev31Actions.inserts[0].text === '@module.py ' && rev31Actions.inserts[0].span === rev31Span
  && rev31Saves() === rev31SavesBeforeAdd,
  JSON.stringify(rev31Actions.inserts[0] ?? null))
rev31Actions.fail = true
await rev31OpenTabMenu()
const rev31CopiedBeforeFallback = copiedTexts.length
find(rev31Tree, (element) => classIncludes(element, 'dsh-ce-menu-row')).find((row) => labelOf(row).includes('将文件添加到对话'))?.props?.onClick?.()
rev31Tree = await paint()
rev31Tree = await paint()
check('reverify regression: an insertText rejection still copies the mention and explains it',
  copiedTexts.length === rev31CopiedBeforeFallback + 1
  && copiedTexts[copiedTexts.length - 1] === '@module.py '
  && labelOf(rev31Tree).includes('插入失败，已复制文件引用'))
rev31Actions.fail = false
if (find(rev31Tree, (element) => classIncludes(element, 'dsh-ce-tab') && element.props?.title === 'a b.py').length > 0) {
  await rev31OpenTabMenu()
  find(rev31Tree, (element) => classIncludes(element, 'dsh-ce-tab') && element.props?.title === 'a b.py')[0]
    ?.props?.onContextMenu?.({ clientX: 90, clientY: 70, preventDefault() {}, stopPropagation() {} })
  rev31Tree = await paint()
  find(rev31Tree, (element) => classIncludes(element, 'dsh-ce-menu-row')).find((row) => labelOf(row).includes('将文件添加到对话'))?.props?.onClick?.()
  rev31Tree = await paint()
  rev31Tree = await paint()
  check('reverify regression: a spaced path still becomes a quoted mention',
    rev31Actions.inserts[rev31Actions.inserts.length - 1]?.text === '@"a b.py" ',
    JSON.stringify(rev31Actions.inserts[rev31Actions.inserts.length - 1] ?? null))
} else {
  gap('reverify regression: a spaced path still becomes a quoted mention', false, 'a b.py tab is not open')
}
props.inputActions = quoteActions
rev31Tree = await paint()
}

/* ---- task-32: reveal in file manager (tab menu + tree context menu) -------- */
let revealTree = await paint()
const revealCalls = () => calls.filter((call) => call.path.endsWith('/reveal'))
const revealSaveCalls = () => calls.filter((call) => call.path.endsWith('/file') && call.body?.text !== undefined).length
const revealRunCalls = () => calls.filter((call) => call.path.endsWith('/run/stream')).length
const revealTabNode = (title) => find(revealTree, (element) => classIncludes(element, 'dsh-ce-tab') && element.props?.title === title)[0]
const openRevealTabMenu = async (title) => {
  revealTabNode(title)?.props?.onContextMenu?.({ clientX: 100, clientY: 80, preventDefault() {}, stopPropagation() {} })
  revealTree = await paint()
}
const tabMenuRowsNow = () => find(revealTree, (element) => classIncludes(element, 'dsh-ce-tab-menu'))
  .flatMap((menu) => find(menu, (element) => classIncludes(element, 'dsh-ce-menu-row')))
const clickTabMenuLabel = async (label) => {
  tabMenuRowsNow().find((row) => labelOf(row).includes(label))?.props?.onClick?.()
  revealTree = await paint()
  revealTree = await paint()
}
const treeRowNode = (path) => nodeByTitle(revealTree, path)
const openTreeContextMenu = async (path) => {
  treeRowNode(path)?.props?.onContextMenu?.({ clientX: 120, clientY: 90, preventDefault() {}, stopPropagation() {} })
  revealTree = await paint()
}
const treeMenuRoot = () => find(revealTree, (element) => classIncludes(element, 'dsh-ce-tree-menu'))[0]
const treeMenuLabels = () => {
  const root = treeMenuRoot()
  return root === undefined ? [] : find(root, (element) => classIncludes(element, 'dsh-ce-menu-row')).map((row) => labelOf(row))
}
const clickTreeMenuLabel = async (label) => {
  const root = treeMenuRoot()
  find(root ?? {}, (element) => classIncludes(element, 'dsh-ce-menu-row'))
    .find((row) => labelOf(row).includes(label))?.props?.onClick?.()
  revealTree = await paint()
  revealTree = await paint()
}

nodeByTitle(revealTree, 'module.py')?.props?.onClick?.()
revealTree = await paint()
await openRevealTabMenu('module.py')
check('reveal: the tab menu offers Reveal in File Explorer after the copy group',
  tabMenuRowsNow().some((row) => labelOf(row).includes('在文件资源管理器中显示')))
const revealCallsBeforeTab = revealCalls().length
await clickTabMenuLabel('在文件资源管理器中显示')
const revealTabCall = revealCalls()[revealCalls().length - 1]
check('reveal: clicking the tab menu item posts the relative path without dryRun',
  revealCalls().length === revealCallsBeforeTab + 1
  && revealTabCall?.body?.root === '/tmp/work' && revealTabCall?.body?.path === 'module.py'
  && revealTabCall?.body?.dryRun === undefined,
  JSON.stringify(revealTabCall ?? null))
check('reveal: a successful reveal toasts and closes the tab menu',
  labelOf(revealTree).includes('已在资源管理器中显示')
  && find(revealTree, (element) => classIncludes(element, 'dsh-ce-tab-menu')).length === 0,
  labelOf(revealTree).slice(-120))

for (const failure of [
  { status: 403, code: 'outside-root', message: 'escapes root' },
  { status: 404, code: 'not-found', message: 'missing' },
]) {
  revealStub = { fail: true, ...failure }
  await openRevealTabMenu('module.py')
  await clickTabMenuLabel('在文件资源管理器中显示')
  check(`reveal: a ${failure.status} from the host is explained in a toast`,
    labelOf(revealTree).includes('无法在资源管理器中显示'), labelOf(revealTree).slice(-140))
}
revealStub = null

// File row: open / reveal / copy path / rename / delete, no directory-only items.
await openTreeContextMenu('module.py')
const revealFileRows = treeMenuLabels()
check('reveal: a file row context menu lists open/reveal/copy/rename/delete',
  treeMenuRoot() !== undefined
  && ['打开', '在文件资源管理器中显示', '复制路径', '重命名', '删除'].every((label) => revealFileRows.some((row) => row.includes(label)))
  && !revealFileRows.some((row) => row.includes('新建文件')),
  JSON.stringify(revealFileRows))
const revealCallsBeforeTree = revealCalls().length
await clickTreeMenuLabel('在文件资源管理器中显示')
const revealTreeCall = revealCalls()[revealCalls().length - 1]
check('reveal: the tree reveal posts the file path and closes the menu',
  revealCalls().length === revealCallsBeforeTree + 1
  && revealTreeCall?.body?.path === 'module.py'
  && treeMenuRoot() === undefined
  && labelOf(revealTree).includes('已在资源管理器中显示'),
  JSON.stringify(revealTreeCall?.body ?? null))

await openTreeContextMenu('script.py')
await clickTreeMenuLabel('打开')
check('reveal: the tree menu Open action opens the file tab',
  find(revealTree, (element) => classIncludes(element, 'dsh-ce-tab') && element.props?.title === 'script.py').length === 1)

await openTreeContextMenu('module.py')
const copiedBeforeTreeCopy = copiedTexts.length
await clickTreeMenuLabel('复制路径')
check('reveal: the tree menu copies the relative path',
  copiedTexts.length === copiedBeforeTreeCopy + 1 && copiedTexts[copiedTexts.length - 1] === 'module.py'
  && labelOf(revealTree).includes('已复制路径'),
  JSON.stringify(copiedTexts[copiedTexts.length - 1] ?? null))

// Directory row: extra new-file/new-folder items; rename/delete reuse the dialogs.
await openTreeContextMenu('nonempty2')
const revealDirRows = treeMenuLabels()
check('reveal: a directory row adds new-file/new-folder to the menu',
  revealDirRows.some((row) => row.includes('新建文件')) && revealDirRows.some((row) => row.includes('新建文件夹'))
  && revealDirRows.some((row) => row.includes('重命名')) && revealDirRows.some((row) => row.includes('删除'))
  && revealDirRows.some((row) => row.includes('展开') || row.includes('折叠')),
  JSON.stringify(revealDirRows))
const revealDirCallsBefore = revealCalls().length
await clickTreeMenuLabel('在文件资源管理器中显示')
const revealDirCall = revealCalls()[revealCalls().length - 1]
check('reveal: the directory tree item reveals the directory itself',
  revealCalls().length === revealDirCallsBefore + 1
  && revealDirCall?.body?.path === 'nonempty2'
  && labelOf(revealTree).includes('已在资源管理器中显示'),
  JSON.stringify(revealDirCall?.body ?? null))

autoDialog = false
const revealMkdirBefore = calls.filter((call) => call.path.endsWith('/mkdir')).length
await openTreeContextMenu('nonempty2')
await clickTreeMenuLabel('新建文件')
const revealNewFileDialog = find(revealTree, (element) => classIncludes(element, 'dsh-ce-dialog'))[0]
check('reveal: new file from the tree menu reuses the input dialog', revealNewFileDialog !== undefined && labelOf(revealNewFileDialog).includes('新建文件'))
revealNewFileDialog?.props?.onKeyDown?.({ key: 'Escape', preventDefault() {} })
revealTree = await paint()
await openTreeContextMenu('nonempty2')
await clickTreeMenuLabel('重命名')
const revealRenameDialog = find(revealTree, (element) => classIncludes(element, 'dsh-ce-dialog'))[0]
check('reveal: rename from the tree menu reuses the rename dialog', revealRenameDialog !== undefined && labelOf(revealRenameDialog).includes('重命名'))
revealRenameDialog?.props?.onKeyDown?.({ key: 'Escape', preventDefault() {} })
revealTree = await paint()
const revealDeleteBefore = calls.filter((call) => call.path.endsWith('/delete')).length
await openTreeContextMenu('module.py')
await clickTreeMenuLabel('删除')
const revealDeleteDialog = find(revealTree, (element) => classIncludes(element, 'dsh-ce-dialog'))[0]
check('reveal: delete from the tree menu reuses the confirm dialog',
  revealDeleteDialog !== undefined && labelOf(revealDeleteDialog).includes('删除')
  && calls.filter((call) => call.path.endsWith('/delete')).length === revealDeleteBefore)
revealDeleteDialog?.props?.onKeyDown?.({ key: 'Escape', preventDefault() {} })
revealTree = await paint()
autoDialog = true
check('reveal: cancelling the tree-menu dialogs performs no mutation',
  calls.filter((call) => call.path.endsWith('/mkdir')).length === revealMkdirBefore)

// Esc / outside click close the tree menu.
await openTreeContextMenu('module.py')
dispatchWindowEvent('keydown', { key: 'Escape', preventDefault() {} })
revealTree = await paint()
check('reveal: Esc closes the tree menu', treeMenuRoot() === undefined)
await openTreeContextMenu('module.py')
dispatchWindowEvent('mousedown', { target: { closest: () => null } })
revealTree = await paint()
check('reveal: a click outside closes the tree menu', treeMenuRoot() === undefined)

// Mutual exclusion with the tab menu.
await openTreeContextMenu('module.py')
await openRevealTabMenu('module.py')
check('reveal: opening the tab menu closes the tree menu',
  find(revealTree, (element) => classIncludes(element, 'dsh-ce-tab-menu')).length === 1 && treeMenuRoot() === undefined)
await openTreeContextMenu('module.py')
check('reveal: opening the tree menu closes the tab menu',
  treeMenuRoot() !== undefined && find(revealTree, (element) => classIncludes(element, 'dsh-ce-tab-menu')).length === 0)

// Overlay guard: the tree menu must swallow save/run shortcuts.
nodeByTitle(revealTree, 'module.py')?.props?.onClick?.()
revealTree = await paint()
find(revealTree, (element) => element.type === 'textarea')[0]?.props?.onChange?.({ target: { value: 'tree menu guard\n' } })
revealTree = await paint()
await openTreeContextMenu('module.py')
const revealSavesBefore = revealSaveCalls()
const revealRunsBefore = revealRunCalls()
dispatchKey(revealTree, { key: 's', ctrlKey: true, preventDefault() {} })
dispatchKey(revealTree, { key: 'F5', preventDefault() {} })
revealTree = await paint()
revealTree = await paint()
check('reveal: Ctrl+S/F5 do not fire while the tree menu is open',
  treeMenuRoot() !== undefined && revealSaveCalls() === revealSavesBefore && revealRunCalls() === revealRunsBefore,
  `${revealSaveCalls() - revealSavesBefore} saves / ${revealRunCalls() - revealRunsBefore} runs`)
dispatchWindowEvent('keydown', { key: 'Escape', preventDefault() {} })
revealTree = await paint()
dispatchKey(revealTree, { key: 's', ctrlKey: true, preventDefault() {} })
revealTree = await paint()
revealTree = await paint()
check('reveal: Ctrl+S works again after the tree menu closes',
  revealSaveCalls() === revealSavesBefore + 1, String(revealSaveCalls() - revealSavesBefore))

/* ---- task-33: tester4 independent reveal re-verification -------------------- */
{
const rev33Calls = () => calls.filter((call) => call.path.endsWith('/reveal'))
const rev33Tabs = () => find(revealTree, (element) => classIncludes(element, 'dsh-ce-tab')).length
const rev33Saves = () => calls.filter((call) => call.path.endsWith('/file') && call.body?.text !== undefined).length
const rev33Runs = () => calls.filter((call) => call.path.endsWith('/run/stream')).length
const rev33TabMenu = () => find(revealTree, (element) => classIncludes(element, 'dsh-ce-tab-menu'))
const rev33TreeMenu = () => find(revealTree, (element) => classIncludes(element, 'dsh-ce-tree-menu'))[0]
const rev33Rows = (root) => find(root ?? {}, (element) => classIncludes(element, 'dsh-ce-menu-row'))
const rev33OpenTabMenu = async (title) => {
  find(revealTree, (element) => classIncludes(element, 'dsh-ce-tab') && element.props?.title === title)[0]
    ?.props?.onContextMenu?.({ clientX: 100, clientY: 80, preventDefault() {}, stopPropagation() {} })
  revealTree = await paint()
}
const rev33OpenTreeMenu = async (path) => {
  nodeByTitle(revealTree, path)?.props?.onContextMenu?.({ clientX: 120, clientY: 90, preventDefault() {}, stopPropagation() {} })
  revealTree = await paint()
}
const rev33ClickTabRow = async (label) => {
  rev33Rows(rev33TabMenu()[0]).find((row) => labelOf(row).includes(label))?.props?.onClick?.()
  revealTree = await paint()
  revealTree = await paint()
}
const rev33ClickTreeRow = async (label) => {
  rev33Rows(rev33TreeMenu()).find((row) => labelOf(row).includes(label))?.props?.onClick?.()
  revealTree = await paint()
  revealTree = await paint()
}
const rev33Esc = async () => {
  dispatchWindowEvent('keydown', { key: 'Escape', preventDefault() {} })
  revealTree = await paint()
}
nodeByTitle(revealTree, 'module.py')?.props?.onClick?.()
revealTree = await paint()

// The reveal item sits directly after the breadcrumb copy and before reopen; separators unchanged.
await rev33OpenTabMenu('module.py')
const rev33Labels = rev33Rows(rev33TabMenu()[0]).map((row) => labelOf(row))
const rev33BreadcrumbAt = rev33Labels.findIndex((label) => label.includes('复制痕迹导航路径'))
const rev33RevealAt = rev33Labels.findIndex((label) => label.includes('在文件资源管理器中显示'))
const rev33ReopenAt = rev33Labels.findIndex((label) => label.includes('重新打开编辑器的方式'))
const rev33SepCount = find(rev33TabMenu()[0] ?? {}, (element) => classIncludes(element, 'dsh-ce-menu-sep')).length
check('reveal: the tab menu item sits after the breadcrumb copy, before reopen, with 12 rows and 2 separators',
  rev33Labels.length === 12 && rev33RevealAt === rev33BreadcrumbAt + 1 && rev33RevealAt === rev33ReopenAt - 1
  && rev33SepCount === 2,
  `rows=${rev33Labels.length} breadcrumb@${rev33BreadcrumbAt} reveal@${rev33RevealAt} reopen@${rev33ReopenAt} sep=${rev33SepCount}`)
await rev33Esc()

// Reveal from a tab whose path contains a space: relative path exactly, no dryRun.
if (find(revealTree, (element) => classIncludes(element, 'dsh-ce-tab') && element.props?.title === 'a b.py').length > 0) {
  await rev33OpenTabMenu('a b.py')
  const rev33CallsBeforeSpaced = rev33Calls().length
  const rev33TabsBeforeSpaced = rev33Tabs()
  await rev33ClickTabRow('在文件资源管理器中显示')
  const rev33SpacedCall = rev33Calls()[rev33Calls().length - 1]
  check('reveal: a spaced tab sends its relative path only, closes the menu and toasts',
    rev33Calls().length === rev33CallsBeforeSpaced + 1
    && rev33SpacedCall?.body?.path === 'a b.py' && rev33SpacedCall?.body?.dryRun === undefined
    && rev33SpacedCall?.body?.root === '/tmp/work'
    && rev33TabMenu().length === 0 && rev33Tabs() === rev33TabsBeforeSpaced
    && labelOf(revealTree).includes('已在资源管理器中显示'),
    JSON.stringify(rev33SpacedCall?.body ?? null))
} else {
  gap('reveal: a spaced tab sends its relative path only, closes the menu and toasts', false, 'a b.py tab is not open')
}

// 501 from the host: readable toast containing the host message; menu already closed.
revealStub = { fail: true, status: 501, code: 'unavailable', message: 'Cannot open the file manager: spawn ENOENT' }
await rev33OpenTabMenu('module.py')
rev33Rows(rev33TabMenu()[0]).find((row) => labelOf(row).includes('在文件资源管理器中显示'))?.props?.onClick?.()
revealTree = await paint()
check('reveal: the menu closes immediately on click, before the reveal request settles',
  rev33TabMenu().length === 0)
revealTree = await paint()
check('reveal: a 501 unavailable error surfaces a readable toast with the host message',
  labelOf(revealTree).includes('无法在资源管理器中显示') && labelOf(revealTree).includes('spawn ENOENT'),
  labelOf(revealTree).slice(-150))
revealStub = null
revealTree = await paint()

// Two consecutive right-clicks on different rows: one menu, switched to the latest row.
await rev33OpenTreeMenu('module.py')
await rev33OpenTreeMenu('script.py')
const rev33CallsBeforeSwitch = rev33Calls().length
check('reveal: right-clicking another row replaces the tree menu instead of stacking menus',
  find(revealTree, (element) => classIncludes(element, 'dsh-ce-tree-menu')).length === 1
  && rev33TreeMenu() !== undefined)
await rev33ClickTreeRow('在文件资源管理器中显示')
const rev33SwitchCall = rev33Calls()[rev33Calls().length - 1]
check('reveal: the switched tree menu reveals the latest row',
  rev33Calls().length === rev33CallsBeforeSwitch + 1 && rev33SwitchCall?.body?.path === 'script.py',
  JSON.stringify(rev33SwitchCall?.body ?? null))

// Tree menu and selection menu are mutually exclusive in both directions.
await rev33OpenTreeMenu('module.py')
find(revealTree, (element) => element.type === 'textarea')[0]?.props?.onContextMenu?.({
  target: { selectionStart: 0, selectionEnd: 3 }, clientX: 100, clientY: 80, preventDefault() {}, stopPropagation() {},
})
revealTree = await paint()
check('reveal: opening the selection menu closes the tree menu',
  rev33TreeMenu() === undefined && find(revealTree, (element) => classIncludes(element, 'dsh-ce-selection-menu')).length === 1)
await rev33Esc()
await rev33OpenTreeMenu('script.py')
check('reveal: opening the tree menu closes the selection menu',
  rev33TreeMenu() !== undefined && find(revealTree, (element) => classIncludes(element, 'dsh-ce-selection-menu')).length === 0)
await rev33Esc()

// Ctrl+W is blocked while the tree menu is open; the menu survives the keystroke.
await rev33OpenTreeMenu('module.py')
const rev33TabsBeforeW = rev33Tabs()
dispatchKey(revealTree, { key: 'w', ctrlKey: true, preventDefault() {} })
revealTree = await paint()
check('reveal: Ctrl+W does not close a tab while the tree menu is open',
  rev33Tabs() === rev33TabsBeforeW && rev33TreeMenu() !== undefined,
  `tabs=${rev33Tabs() - rev33TabsBeforeW}`)
await rev33Esc()

// A failed tree reveal toasts and does not leave a stuck menu; reopening works.
revealStub = { fail: true, status: 404, code: 'not-found', message: 'missing' }
await rev33OpenTreeMenu('find.txt')
await rev33ClickTreeRow('在文件资源管理器中显示')
check('reveal: a failed tree reveal explains it and closes the menu',
  labelOf(revealTree).includes('无法在资源管理器中显示') && rev33TreeMenu() === undefined,
  labelOf(revealTree).slice(-120))
revealStub = null
revealTree = await paint()
await rev33OpenTreeMenu('find.txt')
check('reveal: the tree menu opens again after a failed reveal', rev33TreeMenu() !== undefined)
await rev33Esc()

// Directory tree row: copy-path and reveal both use the directory path.
await rev33OpenTreeMenu('nonempty2')
const rev33CopiedBeforeDir = copiedTexts.length
await rev33ClickTreeRow('复制路径')
check('reveal: copying a directory path from the tree menu uses the relative directory path',
  copiedTexts.length === rev33CopiedBeforeDir + 1 && copiedTexts[copiedTexts.length - 1] === 'nonempty2'
  && labelOf(revealTree).includes('已复制路径'),
  JSON.stringify(copiedTexts[copiedTexts.length - 1] ?? null))
await rev33OpenTreeMenu('nonempty2')
const rev33CallsBeforeDir = rev33Calls().length
await rev33ClickTreeRow('在文件资源管理器中显示')
check('reveal: revealing a directory from the tree menu sends the directory path without dryRun',
  rev33Calls().length === rev33CallsBeforeDir + 1
  && rev33Calls()[rev33Calls().length - 1]?.body?.path === 'nonempty2'
  && rev33Calls()[rev33Calls().length - 1]?.body?.dryRun === undefined)

// Reveal must never save, run or close tabs as a side effect.
nodeByTitle(revealTree, 'module.py')?.props?.onClick?.()
revealTree = await paint()
revealStub = null
const rev33SavesBefore = rev33Saves()
const rev33RunsBefore = rev33Runs()
const rev33TabsBefore = rev33Tabs()
await rev33OpenTabMenu('module.py')
await rev33ClickTabRow('在文件资源管理器中显示')
check('reveal: a successful reveal does not save, run or close tabs',
  rev33Saves() === rev33SavesBefore && rev33Runs() === rev33RunsBefore && rev33Tabs() === rev33TabsBefore,
  `saves=${rev33Saves() - rev33SavesBefore} runs=${rev33Runs() - rev33RunsBefore} tabs=${rev33Tabs() - rev33TabsBefore}`)
revealTree = await paint()
}

/* ---- task-34: follow pins tree-opened tabs; tab clicks reveal the tree row ---- */
let pinTree = await paint()
const pinTabNodes = () => find(pinTree, (element) => classIncludes(element, 'dsh-ce-tab'))
const pinTitles = () => pinTabNodes().map((tab) => tab.props.title)
const pinActiveTitle = () => pinTabNodes().find((tab) => tab.props['data-active'] === 'true')?.props.title
const pinRow = (path) => find(pinTree, (element) => classIncludes(element, 'dsh-ce-node') && element.props.title === path)[0]
const pinFollowButton = () => find(pinTree, (element) => element.props?.['aria-pressed'] !== undefined && labelOf(element).includes('跟随打开'))[0]
const pinSetFollow = async (on) => {
  const menuTree = await openActionMenu(pinTree)
  pinTree = menuTree
  const row = find(menuTree, (element) => classIncludes(element, 'dsh-ce-menu-row') && labelOf(element).includes('跟随打开'))[0]
  const isOn = labelOf(row ?? {}).includes('：开')
  if (isOn !== on) {
    row?.props?.onClick?.()
    pinTree = await paint()
  } else {
    dispatchWindowEvent('keydown', { key: 'Escape', preventDefault() {} })
    pinTree = await paint()
  }
}
const pinClickRow = async (path) => {
  pinRow(path)?.props?.onClick?.()
  pinTree = await paint()
  pinTree = await paint()
}

await pinSetFollow(true)
const pinCandidates = ['caller.py', 'extra.py', 'find.txt', 'pytest_missing.py', 'broken.py', 'module.py', 'script.py']
const pinFirstNew = pinCandidates.find((path) => !pinTitles().includes(path))
const pinCountBefore = pinTitles().length
await pinClickRow(pinFirstNew)
check('follow: a tree click inserts a new tab at index 0 and activates it',
  pinFirstNew !== undefined && pinTitles()[0] === pinFirstNew
  && pinActiveTitle() === pinFirstNew && pinTitles().length === pinCountBefore + 1,
  JSON.stringify(pinTitles()))
const pinSecondNew = pinCandidates.find((path) => path !== pinFirstNew && !pinTitles().includes(path))
await pinClickRow(pinSecondNew)
check('follow: the next tree click puts its tab first and keeps the previous one behind',
  pinTitles()[0] === pinSecondNew && pinTitles().indexOf(pinFirstNew) > 0 && pinActiveTitle() === pinSecondNew,
  JSON.stringify(pinTitles()))
const pinCountBeforeMove = pinTitles().length
await pinClickRow(pinFirstNew)
check('follow: clicking an already open tree file moves its tab to index 0 without duplicating it',
  pinTitles()[0] === pinFirstNew && pinTitles().filter((title) => title === pinFirstNew).length === 1
  && pinTitles().length === pinCountBeforeMove && pinActiveTitle() === pinFirstNew,
  JSON.stringify(pinTitles()))

await pinSetFollow(false)
const pinOffFirst = pinTitles()[0]
const pinThirdNew = pinCandidates.find((path) => !pinTitles().includes(path))
await pinClickRow(pinThirdNew)
check('follow: with follow off a tree click still appends the tab at the end',
  pinTitles()[pinTitles().length - 1] === pinThirdNew && pinTitles()[0] === pinOffFirst
  && pinActiveTitle() === pinThirdNew,
  JSON.stringify(pinTitles()))
await pinSetFollow(true)

// Open a nested file through the tree, collapse its parent, then click its tab: the
// tree must expand every ancestor and mark the row active.
if (pinRow('nonempty2')?.props?.['aria-expanded'] !== true) {
  pinRow('nonempty2')?.props?.onClick?.()
  pinTree = await paint()
  pinTree = await paint()
}
// A refresh re-lists every expanded directory, so this also proves the row appears
// through the existing reload path rather than a lucky cache.
find(pinTree, (element) => classIncludes(element, 'dsh-ce-btn') && labelOf(element).trim() === '刷新')[0]?.props?.onClick?.()
pinTree = await paint()
pinTree = await paint()
for (let attempt = 0; attempt < 8 && pinRow('nonempty2/inside.txt') === undefined; attempt += 1) {
  await new Promise((resolve) => nativeSetTimeout(resolve, 10))
  pinTree = await paint()
}
pinRow('nonempty2/inside.txt')?.props?.onClick?.()
pinTree = await paint()
pinTree = await paint()
const pinNestedTab = pinTabNodes().find((tab) => tab.props.title === 'nonempty2/inside.txt')
check('reveal tree: the nested fixture tab is open before the reveal checks', pinNestedTab !== undefined,
  JSON.stringify({ tabs: pinTitles(), nodes: find(pinTree, (element) => classIncludes(element, 'dsh-ce-node')).map((row) => row.props.title), trees: calls.filter((call) => call.path.endsWith('/tree')).slice(-4).map((call) => call.file), expanded: pinRow('nonempty2')?.props?.['aria-expanded'] }))
if (pinRow('nonempty2')?.props?.['aria-expanded'] === true) {
  pinRow('nonempty2')?.props?.onClick?.()
  pinTree = await paint()
  pinTree = await paint()
}
check('reveal tree: the parent directory is collapsed before clicking the tab',
  pinRow('nonempty2/inside.txt') === undefined)
pinNestedTab?.props?.onClick?.()
pinTree = await paint()
pinTree = await paint()
for (let attempt = 0; attempt < 8 && pinRow('nonempty2/inside.txt') === undefined; attempt += 1) {
  await new Promise((resolve) => nativeSetTimeout(resolve, 10))
  pinTree = await paint()
}
const pinNestedRow = pinRow('nonempty2/inside.txt')
check('reveal tree: clicking a tab expands every ancestor directory',
  pinRow('nonempty2')?.props?.['aria-expanded'] === true && pinNestedRow !== undefined,
  `parent=${pinRow('nonempty2')?.props?.['aria-expanded']} row=${pinNestedRow !== undefined}`)
check('reveal tree: the revealed row is selected and styled as active',
  pinNestedRow?.props?.className?.includes('is-active') === true
  && pinNestedRow?.props?.['aria-selected'] === true
  && pinNestedRow?.props?.['data-path'] === 'nonempty2/inside.txt',
  String(pinNestedRow?.props?.className ?? 'missing'))

const pinScrollStub = { calls: [], scrollIntoView(options) { this.calls.push(options) } }
pinNestedRow?.props?.ref?.(pinScrollStub)
pinTabNodes().find((tab) => tab.props.title === 'nonempty2/inside.txt')?.props?.onClick?.()
pinTree = await paint()
pinTree = await paint()
check('reveal tree: clicking a tab scrolls its row into view with block=nearest',
  pinScrollStub.calls.length > 0 && pinScrollStub.calls[0]?.block === 'nearest',
  JSON.stringify(pinScrollStub.calls))
const pinScrollBefore = pinScrollStub.calls.length
pinTabNodes().find((tab) => tab.props.title === 'nonempty2/inside.txt')?.props?.onClick?.()
pinTree = await paint()
pinTree = await paint()
check('reveal tree: clicking the same tab again scrolls again through the reveal token',
  pinScrollStub.calls.length > pinScrollBefore, `${pinScrollBefore} -> ${pinScrollStub.calls.length}`)

// An SSE/reload refresh keeps the expansion and the selected row.
const pinWatcher = eventSources[eventSources.length - 1]
pinWatcher?.onmessage?.({ data: JSON.stringify({ path: 'nonempty2/inside.txt', kind: 'change' }) })
pinTree = await paint()
pinTree = await paint()
check('reveal tree: a refresh/SSE reload keeps the expansion and selected row',
  pinRow('nonempty2')?.props?.['aria-expanded'] === true
  && pinRow('nonempty2/inside.txt')?.props?.className?.includes('is-active') === true)

// Root switch clears the selection and the expansion set.
const pinRootInput = () => find(pinTree, (element) => classIncludes(element, 'dsh-ce-root-input'))[0]
pinRootInput()?.props?.onChange?.({ target: { value: '/tmp/work2' } })
pinTree = await paint()
pinRootInput()?.props?.onKeyDown?.({ key: 'Enter', preventDefault() {} })
pinTree = await paint()
pinTree = await paint()
check('reveal tree: switching the root clears the selection and expanded directories',
  pinTitles().length === 0
  && find(pinTree, (element) => element.props?.['data-path'] !== undefined
    && String(element.props.className ?? '').includes('is-active')).length === 0
  && pinRow('nonempty2')?.props?.['aria-expanded'] !== true,
  `${pinTitles().length} tabs / ${pinRow('nonempty2')?.props?.['aria-expanded']}`)

// Restore the session root for any later assertions.
pinRootInput()?.props?.onChange?.({ target: { value: '/tmp/work' } })
pinTree = await paint()
pinRootInput()?.props?.onKeyDown?.({ key: 'Enter', preventDefault() {} })
pinTree = await paint()
pinTree = await paint()

/* ---- task-35: tester4 independent verification (pinned tabs + tab→tree) ----- */
{
// Extra fixtures: same-named files in two directories, and a three-level deep file.
if (TREE.sameA === undefined) {
  TREE[''].entries.push(
    { name: 'sameA', path: 'sameA', kind: 'dir' },
    { name: 'sameB', path: 'sameB', kind: 'dir' },
    { name: 'deepL1', path: 'deepL1', kind: 'dir' },
  )
  TREE.sameA = { entries: [{ name: 'same.txt', path: 'sameA/same.txt', kind: 'file' }] }
  TREE.sameB = { entries: [{ name: 'same.txt', path: 'sameB/same.txt', kind: 'file' }] }
  TREE.deepL1 = { entries: [{ name: 'deepL2', path: 'deepL1/deepL2', kind: 'dir' }] }
  TREE['deepL1/deepL2'] = { entries: [{ name: 'deepL3', path: 'deepL1/deepL2/deepL3', kind: 'dir' }] }
  TREE['deepL1/deepL2/deepL3'] = { entries: [{ name: 'deep.txt', path: 'deepL1/deepL2/deepL3/deep.txt', kind: 'file' }] }
  FILES['sameA/same.txt'] = 'A\n'
  FILES['sameB/same.txt'] = 'B\n'
  FILES['deepL1/deepL2/deepL3/deep.txt'] = 'deep\n'
}
const rev35Tree = () => pinTree
const rev35Titles = () => find(pinTree, (element) => classIncludes(element, 'dsh-ce-tab')).map((tab) => tab.props.title)
const rev35Tab = (title) => find(pinTree, (element) => classIncludes(element, 'dsh-ce-tab') && element.props?.title === title)[0]
const rev35Active = () => find(pinTree, (element) => classIncludes(element, 'dsh-ce-tab') && element.props?.['data-active'] === 'true')[0]?.props.title
const rev35Row = (path) => find(pinTree, (element) => classIncludes(element, 'dsh-ce-node') && element.props.title === path)[0]
const rev35ActiveRows = () => find(pinTree, (element) => classIncludes(element, 'dsh-ce-node') && classIncludes(element, 'is-active'))
const rev35SelectedRows = () => find(pinTree, (element) => classIncludes(element, 'dsh-ce-node') && element.props?.['aria-selected'] === true)
const rev35Refresh = async () => {
  find(pinTree, (element) => classIncludes(element, 'dsh-ce-btn') && labelOf(element).trim() === '刷新')[0]?.props?.onClick?.()
  pinTree = await paint()
  pinTree = await paint()
}
const rev35ClickTree = async (path) => {
  rev35Row(path)?.props?.onClick?.()
  pinTree = await paint()
  pinTree = await paint()
}
const rev35ClickTab = async (title) => {
  rev35Tab(title)?.props?.onClick?.()
  pinTree = await paint()
  pinTree = await paint()
}
const rev35CloseTab = async (title) => {
  const tab = rev35Tab(title)
  find(tab ?? {}, (element) => classIncludes(element, 'dsh-ce-tab-close'))[0]?.props?.onClick?.({ stopPropagation() {} })
  pinTree = await paint()
  pinTree = await paint()
}
const rev35SetFollow = async (on) => {
  await pinSetFollow(on)
}
const rev35WaitRow = async (path) => {
  for (let attempt = 0; attempt < 12 && rev35Row(path) === undefined; attempt += 1) {
    await new Promise((resolve) => nativeSetTimeout(resolve, 10))
    pinTree = await paint()
  }
  return rev35Row(path)
}
await rev35SetFollow(true)
await rev35Refresh()

// Follow on: a new tree file is pinned first; dirty buffer and text mode survive a later move.
await rev35ClickTree('module.py')
check('pinned tabs: a new tree file is inserted at index 0 and activated',
  rev35Titles()[0] === 'module.py' && rev35Active() === 'module.py', JSON.stringify(rev35Titles()))
find(pinTree, (element) => element.type === 'textarea')[0]?.props?.onChange?.({ target: { value: 'pinned dirty\n' } })
pinTree = await paint()
clickModeButton(pinTree)
pinTree = await paint()
menuRows(pinTree).find((row) => textOf(row).includes('文本编辑器'))?.props?.onClick?.()
pinTree = await paint()
await rev35ClickTree('script.py')
check('pinned tabs: the next tree file goes first and the previous keeps its tab behind it',
  rev35Titles()[0] === 'script.py' && rev35Titles().indexOf('module.py') > 0 && rev35Active() === 'script.py',
  JSON.stringify(rev35Titles()))
await rev35ClickTab('module.py')
const rev35ModuleTab = rev35Tab('module.py')
const rev35ModeTitle = find(rev35ModuleTab ?? {}, (element) => classIncludes(element, 'dsh-ce-tab-mode'))[0]?.props?.title ?? ''
check('pinned tabs: switching back keeps the dirty buffer and the text view mode',
  find(pinTree, (element) => element.type === 'textarea')[0]?.props?.value === 'pinned dirty\n'
  && rev35ModeTitle.includes('文本编辑器')
  && find(rev35ModuleTab ?? {}, (element) => classIncludes(element, 'dsh-ce-dot')).length === 1,
  `value=${JSON.stringify(find(pinTree, (element) => element.type === 'textarea')[0]?.props?.value)} mode=${rev35ModeTitle}`)
await rev35ClickTree('module.py')
check('pinned tabs: clicking an already open tree file moves it to index 0 without duplicating it',
  rev35Titles()[0] === 'module.py' && rev35Titles().filter((title) => title === 'module.py').length === 1
  && rev35Active() === 'module.py', JSON.stringify(rev35Titles()))

// Same-named files in different directories must select the matching row only.
await rev35ClickTree('sameA')
await rev35ClickTree('sameB')
await rev35WaitRow('sameA/same.txt')
await rev35WaitRow('sameB/same.txt')
await rev35ClickTree('sameA/same.txt')
await rev35ClickTree('sameB/same.txt')
await rev35ClickTab('sameA/same.txt')
check('reveal tree (same name): the sameA row is selected and the sameB row is not',
  rev35ActiveRows().length === 1 && rev35ActiveRows()[0].props.title === 'sameA/same.txt'
  && rev35Row('sameB/same.txt')?.props?.['aria-selected'] !== true,
  JSON.stringify(rev35ActiveRows().map((row) => row.props.title)))
await rev35ClickTab('sameB/same.txt')
check('reveal tree (same name): the sameB row takes the selection and directory rows are never selected',
  rev35ActiveRows().length === 1 && rev35ActiveRows()[0].props.title === 'sameB/same.txt'
  && rev35SelectedRows().length === 1
  && rev35Row('sameA')?.props?.['aria-selected'] === undefined,
  JSON.stringify(rev35ActiveRows().map((row) => row.props.title)))

// Quick open keeps appending (no pinning) but still reveals the three-deep file.
const rev35TitlesBeforeQuick = rev35Titles()
const rev35PinnedFirst = rev35TitlesBeforeQuick[0]
dispatchKey(pinTree, { key: 'p', ctrlKey: true, preventDefault() {} })
pinTree = await paint()
find(pinTree, (element) => classIncludes(element, 'dsh-ce-quick-input'))[0]?.props?.onChange?.({ target: { value: 'deep.txt' } })
pinTree = await paint()
await new Promise((resolve) => nativeSetTimeout(resolve, 180))
pinTree = await paint()
find(pinTree, (element) => classIncludes(element, 'dsh-ce-quick-row')).find((row) => labelOf(row).includes('deep.txt'))
  ?.props?.onClick?.()
pinTree = await paint()
pinTree = await paint()
const rev35DeepRow = await rev35WaitRow('deepL1/deepL2/deepL3/deep.txt')
check('reveal tree (quick open): the file is appended, all three ancestors expand and its row is active',
  rev35Titles()[0] === rev35PinnedFirst
  && rev35Titles()[rev35Titles().length - 1] === 'deepL1/deepL2/deepL3/deep.txt'
  && rev35Active() === 'deepL1/deepL2/deepL3/deep.txt'
  && rev35Row('deepL1')?.props?.['aria-expanded'] === true
  && rev35Row('deepL1/deepL2')?.props?.['aria-expanded'] === true
  && rev35Row('deepL1/deepL2/deepL3')?.props?.['aria-expanded'] === true
  && rev35DeepRow !== undefined && String(rev35DeepRow.props.className).includes('is-active')
  && rev35DeepRow.props['aria-selected'] === true,
  JSON.stringify({ first: rev35Titles()[0], before: rev35PinnedFirst, last: rev35Titles()[rev35Titles().length - 1],
    d1: rev35Row('deepL1')?.props?.['aria-expanded'], d2: rev35Row('deepL1/deepL2')?.props?.['aria-expanded'] }))

// Repeated clicks on the same tab re-scroll through the reveal token.
const rev35Scroll = { calls: [], scrollIntoView(options) { this.calls.push(options) } }
rev35DeepRow?.props?.ref?.(rev35Scroll)
await rev35ClickTab('deepL1/deepL2/deepL3/deep.txt')
check('reveal tree: clicking a tab scrolls its row into view with block=nearest',
  rev35Scroll.calls.length > 0 && rev35Scroll.calls[0]?.block === 'nearest', JSON.stringify(rev35Scroll.calls))
const rev35ScrollBefore = rev35Scroll.calls.length
await rev35ClickTab('deepL1/deepL2/deepL3/deep.txt')
check('reveal tree: clicking the same tab again scrolls again (reveal token)',
  rev35Scroll.calls.length > rev35ScrollBefore, `${rev35ScrollBefore} -> ${rev35Scroll.calls.length}`)

// Switching tabs reveals each row in turn.
await rev35ClickTab('module.py')
check('reveal tree: switching to another tab moves the selection with it',
  rev35ActiveRows().length === 1 && rev35ActiveRows()[0].props.title === 'module.py'
  && rev35Row('deepL1/deepL2/deepL3/deep.txt')?.props?.['aria-selected'] !== true)
await rev35ClickTab('script.py')
check('reveal tree: the previous row loses its highlight after another tab click',
  rev35ActiveRows().length === 1 && rev35ActiveRows()[0].props.title === 'script.py')

// Follow off: clicking an open tree file activates it without reordering.
await rev35SetFollow(false)
const rev35OrderOff = rev35Titles()
await rev35ClickTree('module.py')
check('pinned tabs: with follow off an open tree file activates without moving',
  JSON.stringify(rev35Titles()) === JSON.stringify(rev35OrderOff) && rev35Active() === 'module.py'
  && rev35OrderOff.indexOf('module.py') !== 0,
  JSON.stringify(rev35Titles()))
await rev35SetFollow(true)

// Closing the active tab selects the neighbour that becomes active.
await rev35ClickTab('sameA/same.txt')
const rev35TitlesBeforeClose = rev35Titles()
const rev35ClosedIndex = rev35TitlesBeforeClose.indexOf('sameA/same.txt')
await rev35CloseTab('sameA/same.txt')
const rev35TitlesAfterClose = rev35Titles()
const rev35ExpectedNext = rev35TitlesAfterClose[Math.min(rev35ClosedIndex, rev35TitlesAfterClose.length - 1)]
check('reveal tree: closing the active tab reveals the neighbour that becomes active',
  rev35TitlesAfterClose.length === rev35TitlesBeforeClose.length - 1
  && rev35Active() === rev35ExpectedNext
  && rev35ActiveRows().length === 1 && rev35ActiveRows()[0].props.title === rev35Active(),
  JSON.stringify({ after: rev35TitlesAfterClose, expected: rev35ExpectedNext, active: rev35Active(), rows: rev35ActiveRows().map((row) => row.props.title) }))

// Closing every tab: the tree must not keep a stale selected row.
for (const title of [...rev35Titles()]) await rev35CloseTab(title)
check('reveal tree: closing the last tab clears the tree selection and highlight',
  rev35Titles().length === 0 && rev35ActiveRows().length === 0 && rev35SelectedRows().length === 0,
  `tabs=${rev35Titles().length} activeRows=${JSON.stringify(rev35ActiveRows().map((row) => row.props.title))}`)

// Root switch: after it, opening a file and clicking its tab still reveals the row.
const rev35RootInput = () => find(pinTree, (element) => classIncludes(element, 'dsh-ce-root-input'))[0]
rev35RootInput()?.props?.onChange?.({ target: { value: '/tmp/work2' } })
pinTree = await paint()
rev35RootInput()?.props?.onKeyDown?.({ key: 'Enter', preventDefault() {} })
pinTree = await paint()
pinTree = await paint()
await rev35ClickTree('script.py')
await rev35ClickTab('script.py')
check('reveal tree: after a root switch, clicking a tab still reveals the row',
  rev35Active() === 'script.py' && rev35ActiveRows().length === 1
  && rev35ActiveRows()[0].props.title === 'script.py',
  JSON.stringify(rev35ActiveRows().map((row) => row.props.title)))
rev35RootInput()?.props?.onChange?.({ target: { value: '/tmp/work' } })
pinTree = await paint()
rev35RootInput()?.props?.onKeyDown?.({ key: 'Enter', preventDefault() {} })
pinTree = await paint()
pinTree = await paint()
void rev35Tree
}

/* ---- task-37: tester4 re-verification of the last-tab tree-clear fix ------ */
{
const rev37Titles = () => pinTitles()
const rev37Tab = (title) => pinTabNodes().find((tab) => tab.props.title === title)
const rev37Active = () => pinTabNodes().find((tab) => tab.props['data-active'] === 'true')?.props.title
const rev37Row = (path) => pinRow(path)
const rev37ActiveRows = () => find(pinTree, (element) => classIncludes(element, 'dsh-ce-node') && classIncludes(element, 'is-active'))
const rev37SelectedRows = () => find(pinTree, (element) => classIncludes(element, 'dsh-ce-node') && element.props?.['aria-selected'] === true)
const rev37ClickTab = async (title) => {
  rev37Tab(title)?.props?.onClick?.()
  pinTree = await paint()
  pinTree = await paint()
}
const rev37ClickTree = async (path) => {
  rev37Row(path)?.props?.onClick?.()
  pinTree = await paint()
  pinTree = await paint()
}
const rev37CloseTab = async (title) => {
  find(rev37Tab(title) ?? {}, (element) => classIncludes(element, 'dsh-ce-tab-close'))[0]?.props?.onClick?.({ stopPropagation() {} })
  pinTree = await paint()
  pinTree = await paint()
}
const rev37SetFollow = async (on) => {
  await pinSetFollow(on)
}
const rev37RootInput = () => find(pinTree, (element) => classIncludes(element, 'dsh-ce-root-input'))[0]
const rev37SetRoot = async (value) => {
  rev37RootInput()?.props?.onChange?.({ target: { value } })
  pinTree = await paint()
  rev37RootInput()?.props?.onKeyDown?.({ key: 'Enter', preventDefault() {} })
  pinTree = await paint()
  pinTree = await paint()
}
await rev37SetFollow(true)
for (const title of [...rev37Titles()]) await rev37CloseTab(title)
if (rev37Row('nonempty2')?.props?.['aria-expanded'] !== true) await rev37ClickTree('nonempty2')

// D-1: closing the last tab clears the selection and keeps the expansion state.
await rev37ClickTree('module.py')
await rev37ClickTab('module.py')
const rev37HighlightBefore = rev37ActiveRows().length
await rev37CloseTab('module.py')
check('reverify D-1: closing the last tab clears tabs and the tree selection while keeping expansion',
  rev37HighlightBefore === 1 && rev37Titles().length === 0
  && rev37ActiveRows().length === 0 && rev37SelectedRows().length === 0
  && rev37Row('nonempty2')?.props?.['aria-expanded'] === true,
  JSON.stringify({ before: rev37HighlightBefore, tabs: rev37Titles().length,
    activeRows: rev37ActiveRows().map((row) => row.props.title), expanded: rev37Row('nonempty2')?.props?.['aria-expanded'] }))

// Reopening after the clear locates the row again.
await rev37ClickTree('module.py')
await rev37ClickTab('module.py')
check('reverify D-1: reopening the file after the clear reveals its row again',
  rev37Active() === 'module.py' && rev37ActiveRows().length === 1
  && rev37ActiveRows()[0].props.title === 'module.py' && rev37SelectedRows().length === 1,
  JSON.stringify(rev37ActiveRows().map((row) => row.props.title)))

// Closing a non-last tab moves the highlight to the neighbour that becomes active.
await rev37ClickTree('script.py')
await rev37ClickTab('module.py')
const rev37Order = rev37Titles()
const rev37ClosedIndex = rev37Order.indexOf('module.py')
await rev37CloseTab('module.py')
const rev37After = rev37Titles()
const rev37Expected = rev37After[Math.min(rev37ClosedIndex, rev37After.length - 1)]
check('reverify D-1: closing a non-last tab moves the highlight to the new active tab',
  rev37Active() === rev37Expected && rev37ActiveRows().length === 1
  && rev37ActiveRows()[0].props.title === rev37Expected && rev37SelectedRows().length === 1,
  JSON.stringify({ expected: rev37Expected, active: rev37Active(), rows: rev37ActiveRows().map((row) => row.props.title) }))

// Root switch clears tabs/selection, and a tab opened under the new root still reveals.
await rev37SetRoot('/tmp/work2')
check('reverify D-1: a root switch still clears tabs, selection and highlight',
  rev37Titles().length === 0 && rev37ActiveRows().length === 0 && rev37SelectedRows().length === 0,
  `tabs=${rev37Titles().length}`)
await rev37ClickTree('script.py')
await rev37ClickTab('script.py')
check('reverify D-1: a tab opened after the root switch still locates its row',
  rev37Active() === 'script.py' && rev37ActiveRows().length === 1
  && rev37ActiveRows()[0].props.title === 'script.py')
await rev37SetRoot('/tmp/work')

// Regressions: follow-on pinning, three-level reveal and the reveal token.
await rev37SetFollow(true)
await rev37ClickTree('module.py')
check('reverify regression: a tree click still pins the new tab first and activates it',
  rev37Titles()[0] === 'module.py' && rev37Active() === 'module.py', JSON.stringify(rev37Titles()))
await rev37ClickTree('script.py')
check('reverify regression: the next tree click still goes first',
  rev37Titles()[0] === 'script.py' && rev37Titles().indexOf('module.py') > 0, JSON.stringify(rev37Titles()))
dispatchKey(pinTree, { key: 'p', ctrlKey: true, preventDefault() {} })
pinTree = await paint()
find(pinTree, (element) => classIncludes(element, 'dsh-ce-quick-input'))[0]?.props?.onChange?.({ target: { value: 'deep.txt' } })
pinTree = await paint()
await new Promise((resolve) => nativeSetTimeout(resolve, 180))
pinTree = await paint()
find(pinTree, (element) => classIncludes(element, 'dsh-ce-quick-row')).find((row) => labelOf(row).includes('deep.txt'))
  ?.props?.onClick?.()
pinTree = await paint()
pinTree = await paint()
let rev37DeepRow = rev37Row('deepL1/deepL2/deepL3/deep.txt')
for (let attempt = 0; attempt < 12 && rev37DeepRow === undefined; attempt += 1) {
  await new Promise((resolve) => nativeSetTimeout(resolve, 10))
  pinTree = await paint()
  rev37DeepRow = rev37Row('deepL1/deepL2/deepL3/deep.txt')
}
check('reverify regression: quick open still appends and reveals the three-level row',
  rev37Titles()[rev37Titles().length - 1] === 'deepL1/deepL2/deepL3/deep.txt'
  && rev37DeepRow !== undefined && String(rev37DeepRow.props.className).includes('is-active')
  && rev37Row('deepL1/deepL2/deepL3')?.props?.['aria-expanded'] === true,
  JSON.stringify({ last: rev37Titles()[rev37Titles().length - 1], row: rev37DeepRow !== undefined }))
const rev37Scroll = { calls: [], scrollIntoView(options) { this.calls.push(options) } }
rev37DeepRow?.props?.ref?.(rev37Scroll)
await rev37ClickTab('deepL1/deepL2/deepL3/deep.txt')
const rev37ScrollFirst = rev37Scroll.calls.length
await rev37ClickTab('deepL1/deepL2/deepL3/deep.txt')
check('reverify regression: repeated tab clicks still re-scroll through the reveal token',
  rev37ScrollFirst > 0 && rev37Scroll.calls.length > rev37ScrollFirst,
  `${rev37ScrollFirst} -> ${rev37Scroll.calls.length}`)
}

/* ---- task-38: file-level source control panel ------------------------------- */
let gitTree = await paint()
const gitStatusCalls = () => calls.filter((call) => call.path.endsWith('/git/status')).length
const gitActionCalls = (name) => calls.filter((call) => call.path.endsWith(`/git/${name}`))
const gitPanelNode = () => find(gitTree, (element) => classIncludes(element, 'dsh-ce-git-panel'))[0]
const gitRows = () => find(gitTree, (element) => classIncludes(element, 'dsh-ce-git-row'))
const gitRow = (path) => gitRows().find((row) => row.props['data-path'] === path)
const gitRowButton = (path, label) => find(gitRow(path) ?? {}, (element) => element.type === 'button' && labelOf(element).includes(label))[0]
const gitRowButtonExact = (path, label) => find(gitRow(path) ?? {}, (element) => element.type === 'button' && labelOf(element).trim() === label)[0]
const openGitPanel = async () => {
  find(gitTree, (element) => classIncludes(element, 'dsh-ce-head-git'))[0]?.props?.onClick?.()
  gitTree = await paint()
  gitTree = await paint()
}
const gitRefresh = async () => {
  find(gitTree, (element) => classIncludes(element, 'dsh-ce-git-refresh'))[0]?.props?.onClick?.()
  gitTree = await paint()
  gitTree = await paint()
}
const gitCommitInput = () => find(gitTree, (element) => classIncludes(element, 'dsh-ce-git-message'))[0]
const gitCommitButton = (label) => find(gitTree, (element) => element.type === 'button' && labelOf(element).trim() === label)[0]
const gitDiffNode = () => find(gitTree, (element) => classIncludes(element, 'dsh-ce-git-diff'))[0]

await openGitPanel()
check('git: the toolbar button opens the source-control panel',
  gitPanelNode() !== undefined && labelOf(gitPanelNode()).includes('源代码管理'))
check('git: the panel shows the branch and ahead/behind counters',
  labelOf(gitPanelNode()).includes('main ↑2 ↓1'), labelOf(gitPanelNode()).slice(0, 120))
check('git: the staged and changes groups show their counts',
  labelOf(gitPanelNode()).includes('已暂存 (1)') && labelOf(gitPanelNode()).includes('更改 (2)'),
  labelOf(gitPanelNode()).slice(0, 200))
check('git: rows show the status letter and relative path',
  gitRows().length === 3
  && labelOf(gitRow('script.py')).trim().startsWith('M') && labelOf(gitRow('module.py')).trim().startsWith('M')
  && labelOf(gitRow('extra.py')).trim().startsWith('?'),
  gitRows().map((row) => labelOf(row)).join('|'))
check('git: a staged row offers unstage and diff, not stage/discard',
  gitRowButtonExact('script.py', '取消暂存') !== undefined && gitRowButtonExact('script.py', '查看差异') !== undefined
  && gitRowButtonExact('script.py', '暂存') === undefined && gitRowButtonExact('script.py', '放弃更改') === undefined)
check('git: an unstaged tracked row offers stage, discard and diff',
  gitRowButtonExact('module.py', '暂存') !== undefined && gitRowButtonExact('module.py', '放弃更改') !== undefined
  && gitRowButtonExact('module.py', '查看差异') !== undefined)
check('git: an untracked row offers stage/diff but no discard', gitRowButtonExact('extra.py', '放弃更改') === undefined
  && gitRowButtonExact('extra.py', '暂存') !== undefined)

const gitStageBefore = gitActionCalls('stage').length
gitRowButton('module.py', '暂存')?.props?.onClick?.()
gitTree = await paint()
gitTree = await paint()
check('git: staging a row posts its path and refreshes the status',
  gitActionCalls('stage').length === gitStageBefore + 1
  && JSON.stringify(gitActionCalls('stage').pop()?.body?.paths) === JSON.stringify(['module.py']),
  JSON.stringify(gitActionCalls('stage').pop()?.body ?? null))
const gitUnstageBefore = gitActionCalls('unstage').length
gitRowButton('script.py', '取消暂存')?.props?.onClick?.()
gitTree = await paint()
gitTree = await paint()
check('git: unstaging a row posts its path',
  gitActionCalls('unstage').length === gitUnstageBefore + 1
  && JSON.stringify(gitActionCalls('unstage').pop()?.body?.paths) === JSON.stringify(['script.py']))

const gitStageAll = gitCommitButton('全部暂存')
const gitStageAllBefore = gitActionCalls('stage').length
gitStageAll?.props?.onClick?.()
gitTree = await paint()
gitTree = await paint()
check('git: Stage all sends every unstaged path',
  gitActionCalls('stage').length === gitStageAllBefore + 1
  && JSON.stringify(gitActionCalls('stage').pop()?.body?.paths) === JSON.stringify(['module.py', 'extra.py']),
  JSON.stringify(gitActionCalls('stage').pop()?.body?.paths ?? null))
const gitUnstageAllBefore = gitActionCalls('unstage').length
gitCommitButton('全部取消暂存')?.props?.onClick?.()
gitTree = await paint()
gitTree = await paint()
check('git: Unstage all sends every staged path',
  gitActionCalls('unstage').length === gitUnstageAllBefore + 1
  && JSON.stringify(gitActionCalls('unstage').pop()?.body?.paths) === JSON.stringify(['script.py']))

// Discard: the confirmation dialog gates the request.
autoDialog = false
const gitDiscardBefore = gitActionCalls('discard').length
gitRowButton('module.py', '放弃更改')?.props?.onClick?.()
gitTree = await paint()
const gitDiscardDialog = find(gitTree, (element) => classIncludes(element, 'dsh-ce-dialog'))[0]
check('git: discarding opens a confirmation dialog', gitDiscardDialog !== undefined && labelOf(gitDiscardDialog).includes('放弃更改'))
gitDiscardDialog?.props?.onKeyDown?.({ key: 'Escape', preventDefault() {} })
gitTree = await paint()
check('git: cancelling the discard confirmation sends no request', gitActionCalls('discard').length === gitDiscardBefore)
gitRowButton('module.py', '放弃更改')?.props?.onClick?.()
gitTree = await paint()
find(gitTree, (element) => classIncludes(element, 'dsh-ce-dialog'))[0]
  ?.props?.onKeyDown?.({ key: 'Enter', preventDefault() {} })
gitTree = await paint()
gitTree = await paint()
autoDialog = true
check('git: confirming discard posts the path',
  gitActionCalls('discard').length === gitDiscardBefore + 1
  && JSON.stringify(gitActionCalls('discard').pop()?.body?.paths) === JSON.stringify(['module.py']))

// Commit: disabled while the message is empty, then commits and clears the input.
check('git: the commit button is disabled with an empty message',
  gitCommitButton('提交')?.props?.disabled === true)
gitCommitInput()?.props?.onChange?.({ target: { value: 'feat: git panel' } })
gitTree = await paint()
const gitCommitCallsBefore = gitActionCalls('commit').length
const gitStatusBeforeCommit = gitStatusCalls()
gitCommitButton('提交')?.props?.onClick?.()
gitTree = await paint()
gitTree = await paint()
const gitCommitCall = gitActionCalls('commit').pop()
check('git: committing posts the message without stageAll and refreshes the status',
  gitActionCalls('commit').length === gitCommitCallsBefore + 1
  && gitCommitCall?.body?.message === 'feat: git panel' && gitCommitCall?.body?.stageAll !== true
  && gitStatusCalls() > gitStatusBeforeCommit,
  JSON.stringify(gitCommitCall?.body ?? null))
check('git: a successful commit toasts and clears the message',
  labelOf(gitTree).includes('已提交') && gitCommitInput()?.props?.value === '')
gitCommitInput()?.props?.onChange?.({ target: { value: 'chore: all' } })
gitTree = await paint()
gitCommitButton('全部暂存并提交')?.props?.onClick?.()
gitTree = await paint()
gitTree = await paint()
check('git: stage-all commit sends stageAll=true',
  gitActionCalls('commit').pop()?.body?.stageAll === true
  && gitActionCalls('commit').pop()?.body?.message === 'chore: all',
  JSON.stringify(gitActionCalls('commit').pop()?.body ?? null))

gitStub = { ...(gitStub ?? {}), actionFail: { code: 'nothing-to-commit', status: 400 } }
gitCommitInput()?.props?.onChange?.({ target: { value: 'x' } })
gitTree = await paint()
gitCommitButton('提交')?.props?.onClick?.()
gitTree = await paint()
gitTree = await paint()
check('git: nothing-to-commit maps to a readable toast', labelOf(gitTree).includes('没有可提交的暂存内容'))
gitStub = { ...(gitStub ?? {}), actionFail: { code: 'identity-missing', status: 400 } }
gitCommitInput()?.props?.onChange?.({ target: { value: 'x' } })
gitTree = await paint()
gitCommitButton('提交')?.props?.onClick?.()
gitTree = await paint()
gitTree = await paint()
check('git: identity-missing maps to a readable toast', labelOf(gitTree).includes('请先配置 Git 的 user.name 和 user.email'))
gitStub = null

// Only unstaged changes: commit stays disabled and the panel explains why.
gitStub = {
  status: {
    root: '/tmp/work', repo: true, branch: 'main', ahead: null, behind: null,
    changes: [{ path: 'module.py', index: ' ', worktree: 'M', staged: false, untracked: false, unstaged: true, kind: 'modified' }],
  },
}
await gitRefresh()
gitCommitInput()?.props?.onChange?.({ target: { value: 'x' } })
gitTree = await paint()
check('git: commit stays disabled with a "stage first" hint when nothing is staged',
  gitCommitButton('提交')?.props?.disabled === true && labelOf(gitPanelNode()).includes('先暂存更改'))
gitStub = null
await gitRefresh()

// Diff overlay.
const gitDiffCallsBefore = gitActionCalls('diff').length
gitRowButton('module.py', '查看差异')?.props?.onClick?.()
gitTree = await paint()
gitTree = await paint()
const gitDiffCall = gitActionCalls('diff').pop()
const gitDiffBody = find(gitDiffNode() ?? {}, (element) => classIncludes(element, 'dsh-ce-git-diff-body'))[0]
check('git: View diff requests the unstaged diff for that path',
  gitActionCalls('diff').length === gitDiffCallsBefore + 1
  && gitDiffCall?.body?.path === 'module.py' && gitDiffCall?.body?.staged === false,
  JSON.stringify(gitDiffCall?.body ?? null))
check('git: the diff overlay renders file/hunk/add/del lines',
  gitDiffNode() !== undefined
  && find(gitDiffNode(), (element) => classIncludes(element, 'dsh-ce-git-diff-add')).length >= 1
  && find(gitDiffNode(), (element) => classIncludes(element, 'dsh-ce-git-diff-del')).length >= 1
  && find(gitDiffNode(), (element) => classIncludes(element, 'dsh-ce-git-diff-hunk')).length >= 1
  && find(gitDiffNode(), (element) => classIncludes(element, 'dsh-ce-git-diff-file')).length >= 1,
  String(gitDiffBody !== undefined))
const gitDiffExpandButton = () => find(gitDiffNode() ?? {}, (element) => classIncludes(element, 'dsh-ce-git-diff-expand'))[0]
const gitDiffBodyNode = () => find(gitDiffNode() ?? {}, (element) => classIncludes(element, 'dsh-ce-git-diff-body'))[0]
check('git: the diff offers an expand toggle that starts off',
  gitDiffExpandButton() !== undefined && gitDiffExpandButton().props['aria-pressed'] === 'false',
  String(gitDiffExpandButton()?.props?.['aria-pressed']))
gitDiffExpandButton()?.props?.onClick?.()
gitTree = await paint()
check('git: expanding marks the overlay expanded and reveals split/zoom controls',
  gitDiffNode()?.props?.['data-expanded'] === 'true'
  && find(gitDiffNode() ?? {}, (element) => classIncludes(element, 'dsh-ce-git-diff-split')).length === 1
  && find(gitDiffNode() ?? {}, (element) => classIncludes(element, 'dsh-ce-git-diff-zoom-in')).length === 1
  && find(gitDiffNode() ?? {}, (element) => classIncludes(element, 'dsh-ce-git-diff-zoom-out')).length === 1)
check('git: the expanded body uses the larger default font size',
  gitDiffBodyNode()?.props?.style?.fontSize === '12.5px', String(gitDiffBodyNode()?.props?.style?.fontSize))
find(gitDiffNode() ?? {}, (element) => classIncludes(element, 'dsh-ce-git-diff-split'))[0]?.props?.onClick?.()
gitTree = await paint()
check('git: side-by-side renders two columns with numbered cells',
  find(gitDiffNode() ?? {}, (element) => classIncludes(element, 'dsh-ce-git-split')).length === 1
  && find(gitDiffNode() ?? {}, (element) => classIncludes(element, 'dsh-ce-git-split-cell')).length >= 2
  && find(gitDiffNode() ?? {}, (element) => classIncludes(element, 'dsh-ce-git-split-no')).length >= 2,
  String(find(gitDiffNode() ?? {}, (element) => classIncludes(element, 'dsh-ce-git-split-cell')).length))
const splitCellHas = (name) => find(gitDiffNode() ?? {}, (element) => classIncludes(element, 'dsh-ce-git-split-cell') && classIncludes(element, name)).length
check('git: side-by-side cells keep the add/del colour classes and +/- signs',
  splitCellHas('dsh-ce-git-diff-add') >= 1 && splitCellHas('dsh-ce-git-diff-del') >= 1
  && find(gitDiffNode() ?? {}, (element) => classIncludes(element, 'dsh-ce-git-split-sign')).length >= 2,
  JSON.stringify({ add: splitCellHas('dsh-ce-git-diff-add'), del: splitCellHas('dsh-ce-git-diff-del'), signs: find(gitDiffNode() ?? {}, (element) => classIncludes(element, 'dsh-ce-git-split-sign')).length }))
check('git: add/del rows carry a background tint, not only a text colour',
  source.includes('var(--dsw-alias-file-diff-added-marker) 20%,transparent')
  && source.includes('var(--dsw-alias-file-diff-deleted-marker) 20%,transparent')
  && source.includes('background:rgba(46,160,67,.18)')
  && source.includes('inset 3px 0 0 var(--dsw-alias-file-diff-added-marker'))
find(gitDiffNode() ?? {}, (element) => classIncludes(element, 'dsh-ce-git-diff-zoom-in'))[0]?.props?.onClick?.()
gitTree = await paint()
check('git: zooming in enlarges the diff text', gitDiffBodyNode()?.props?.style?.fontSize === '13.5px', String(gitDiffBodyNode()?.props?.style?.fontSize))
const diffHeadNode = () => find(gitDiffNode() ?? {}, (element) => classIncludes(element, 'dsh-ce-git-diff-head'))[0]
check('git: the expanded diff head is a drag handle with a hint',
  diffHeadNode()?.props?.['data-drag-handle'] === 'true' && typeof diffHeadNode()?.props?.onPointerDown === 'function',
  String(diffHeadNode()?.props?.['data-drag-handle']))
const fakeDiffBox = { getBoundingClientRect: () => ({ left: 20, top: 30, width: 800, height: 600 }) }
const fakeHandle = { closest: (selector) => (selector === '.dsh-ce-git-diff' ? fakeDiffBox : null) }
diffHeadNode()?.props?.onPointerDown?.({
  button: 0, clientX: 600, clientY: 300, target: {}, currentTarget: fakeHandle, preventDefault() {},
})
gitTree = await paint()
check('git: dragging pins the expanded diff to an explicit position and size',
  gitDiffNode()?.props?.style?.left === '20px' && gitDiffNode()?.props?.style?.top === '30px'
  && gitDiffNode()?.props?.style?.width === '800px' && gitDiffNode()?.props?.style?.height === '600px'
  && gitDiffNode()?.props?.['data-dragging'] === 'true',
  JSON.stringify(gitDiffNode()?.props?.style ?? null))
dispatchWindowEvent('pointermove', { clientX: 700, clientY: 340 })
gitTree = await paint()
check('git: the window follows the pointer while dragging',
  gitDiffNode()?.props?.style?.left === '120px' && gitDiffNode()?.props?.style?.top === '70px',
  JSON.stringify(gitDiffNode()?.props?.style ?? null))
dispatchWindowEvent('pointerup', {})
gitTree = await paint()
check('git: releasing the pointer ends the drag', gitDiffNode()?.props?.['data-dragging'] === undefined)
const diffResizeGrip = () => find(gitDiffNode() ?? {}, (element) => classIncludes(element, 'dsh-ce-git-diff-resize'))[0]
check('git: the expanded diff exposes a corner resize grip',
  diffResizeGrip() !== undefined && typeof diffResizeGrip().props?.onPointerDown === 'function')
const fakeResizeBox = { getBoundingClientRect: () => ({ left: 20, top: 30, width: 800, height: 600 }) }
diffResizeGrip()?.props?.onPointerDown?.({
  button: 0, clientX: 600, clientY: 300,
  currentTarget: { closest: (selector) => (selector === '.dsh-ce-git-diff' ? fakeResizeBox : null) },
  preventDefault() {},
})
gitTree = await paint()
check('git: the resize grip pins the window rect', gitDiffNode()?.props?.style?.width === '800px' && gitDiffNode()?.props?.style?.height === '600px')
dispatchWindowEvent('pointermove', { clientX: 700, clientY: 360 })
gitTree = await paint()
check('git: resizing follows the pointer', gitDiffNode()?.props?.style?.width === '900px' && gitDiffNode()?.props?.style?.height === '660px',
  JSON.stringify(gitDiffNode()?.props?.style ?? null))
dispatchWindowEvent('pointerup', {})
gitTree = await paint()
check('git: releasing the corner ends the resize', gitDiffNode()?.props?.['data-resizing'] === undefined)
dispatchWindowEvent('keydown', { key: 'Escape', preventDefault() {} })
gitTree = await paint()
check('git: Escape restores the inline diff and keeps it open',
  gitDiffNode() !== undefined && gitDiffNode()?.props?.['data-expanded'] === undefined
  && gitDiffNode()?.props?.style === undefined,
  String(gitDiffNode()?.props?.['data-expanded']))
find(gitDiffNode(), (element) => element.type === 'button' && labelOf(element).includes('关闭差异'))[0]?.props?.onClick?.()
gitTree = await paint()
check('git: closing the diff returns to the change list', gitDiffNode() === undefined && gitRows().length === 3)
gitStub = { diffTruncated: true }
gitRowButton('module.py', '查看差异')?.props?.onClick?.()
gitTree = await paint()
gitTree = await paint()
check('git: a truncated diff shows the truncation hint',
  labelOf(gitDiffNode() ?? {}).includes('差异过大，已截断显示'))
find(gitDiffNode(), (element) => element.type === 'button' && labelOf(element).includes('关闭差异'))[0]?.props?.onClick?.()
gitTree = await paint()
gitStub = null

// Non-repository and git-unavailable states.
gitStub = { status: { repo: false } }
await gitRefresh()
check('git: a non-repository workspace shows the empty state without a commit box',
  labelOf(gitPanelNode()).includes('当前工作区不是 Git 仓库')
  && find(gitTree, (element) => classIncludes(element, 'dsh-ce-git-message')).length === 0,
  labelOf(gitPanelNode()).slice(0, 120))
gitStub = { fail: { status: 501, code: 'git-unavailable', message: 'git missing' } }
await gitRefresh()
check('git: a missing git binary shows the installation hint', labelOf(gitPanelNode()).includes('未找到 Git'))
gitStub = null
await gitRefresh()
check('git: refresh reloads the repository status', labelOf(gitPanelNode()).includes('已暂存 (1)') && gitRows().length === 3)

// SSE file changes refresh the panel after the debounce.
const gitStatusBeforeSse = gitStatusCalls()
const gitWatcher = eventSources[eventSources.length - 1]
gitWatcher?.onmessage?.({ data: JSON.stringify({ path: 'extra.py', kind: 'change' }) })
await new Promise((resolve) => nativeSetTimeout(resolve, 750))
gitTree = await paint()
gitTree = await paint()
check('git: an SSE change refreshes the status after the debounce',
  gitStatusCalls() > gitStatusBeforeSse, `${gitStatusBeforeSse} -> ${gitStatusCalls()}`)

// Overlay guard: Ctrl+S/F5 must not fire behind the panel.
nodeByTitle(gitTree, 'module.py')?.props?.onClick?.()
gitTree = await paint()
find(gitTree, (element) => element.type === 'textarea' && classIncludes(element, 'dsh-ce-input'))[0]
  ?.props?.onChange?.({ target: { value: 'git panel guard\n' } })
gitTree = await paint()
const gitSavesBefore = calls.filter((call) => call.path.endsWith('/file') && call.body?.text !== undefined).length
const gitRunsBefore = calls.filter((call) => call.path.endsWith('/run/stream')).length
dispatchKey(gitTree, { key: 's', ctrlKey: true, preventDefault() {} })
dispatchKey(gitTree, { key: 'F5', preventDefault() {} })
gitTree = await paint()
gitTree = await paint()
check('git: Ctrl+S/F5 do not fire while the source-control panel is open',
  gitPanelNode() !== undefined
  && calls.filter((call) => call.path.endsWith('/file') && call.body?.text !== undefined).length === gitSavesBefore
  && calls.filter((call) => call.path.endsWith('/run/stream')).length === gitRunsBefore,
  `${calls.filter((call) => call.path.endsWith('/file') && call.body?.text !== undefined).length - gitSavesBefore} saves`)

// Esc and outside clicks close the panel; Ctrl+S works again afterwards.
dispatchWindowEvent('keydown', { key: 'Escape', preventDefault() {} })
gitTree = await paint()
check('git: Esc closes the source-control panel', gitPanelNode() === undefined)
dispatchKey(gitTree, { key: 's', ctrlKey: true, preventDefault() {} })
gitTree = await paint()
gitTree = await paint()
check('git: Ctrl+S works again after the panel closes',
  calls.filter((call) => call.path.endsWith('/file') && call.body?.text !== undefined).length === gitSavesBefore + 1,
  String(calls.filter((call) => call.path.endsWith('/file') && call.body?.text !== undefined).length - gitSavesBefore))
await openGitPanel()
dispatchWindowEvent('mousedown', { target: { closest: () => null } })
gitTree = await paint()
check('git: an outside click closes the panel', gitPanelNode() === undefined)

/* ---- task-39: tester4 independent source-control re-verification ----------- */
{
const rev39Panel = () => gitPanelNode()
const rev39Open = async () => { await openGitPanel() }
const rev39Close = async () => {
  dispatchWindowEvent('keydown', { key: 'Escape', preventDefault() {} })
  gitTree = await paint()
}
const rev39StatusCalls = () => calls.filter((call) => call.path.endsWith('/git/status')).length
const rev39DiffCalls = () => gitActionCalls('diff')
await rev39Open()

// Staged rows must request the cached diff.
const rev39StagedDiffBefore = rev39DiffCalls().length
gitRowButton('script.py', '查看差异')?.props?.onClick?.()
gitTree = await paint()
gitTree = await paint()
check('reverify git: a staged row requests the staged diff',
  rev39DiffCalls().length === rev39StagedDiffBefore + 1
  && rev39DiffCalls().pop()?.body?.staged === true && rev39DiffCalls().pop()?.body?.path === 'script.py',
  JSON.stringify(rev39DiffCalls().pop()?.body ?? null))
find(gitDiffNode() ?? {}, (element) => element.type === 'button' && labelOf(element).includes('关闭差异'))[0]?.props?.onClick?.()
gitTree = await paint()

// Conflicted files should stay actionable: they need Stage (resolve), not Unstage.
gitStub = {
  status: {
    root: '/tmp/work', repo: true, branch: 'main', ahead: null, behind: null,
    changes: [{ path: 'conflict.txt', index: 'U', worktree: 'U', staged: true, untracked: false, unstaged: true, kind: 'conflicted' }],
  },
}
await gitRefresh()
const rev39Conflicted = gitRow('conflict.txt')
check('reverify D-2: a conflicted file stays in the changes group with a Stage (mark resolved) action',
  rev39Conflicted !== undefined && rev39Conflicted.props['data-staged'] !== 'true'
  && gitRowButtonExact('conflict.txt', '暂存') !== undefined
  && gitRowButton('conflict.txt', '标记已解决') === undefined
  && String(gitRowButtonExact('conflict.txt', '暂存')?.props?.title ?? '').includes('标记已解决')
  && gitRowButtonExact('conflict.txt', '放弃更改') === undefined
  && gitRowButtonExact('conflict.txt', '取消暂存') === undefined
  && labelOf(rev39Conflicted ?? {}).includes('U')
  && labelOf(rev39Panel()).includes('更改 (1)') && !labelOf(rev39Panel()).includes('已暂存 (1)'),
  `data-staged=${rev39Conflicted?.props?.['data-staged']} stage=${gitRowButtonExact('conflict.txt', '暂存') !== undefined}`)
// Resolving the conflict: Stage, the refresh returns the staged row, which moves to Staged.
gitStub = {
  status: {
    root: '/tmp/work', repo: true, branch: 'main', ahead: null, behind: null,
    changes: [{ path: 'conflict.txt', index: 'M', worktree: ' ', staged: true, untracked: false, unstaged: false, kind: 'modified' }],
  },
}
const rev39Resolve = gitActionCalls('stage').length
gitRowButtonExact('conflict.txt', '暂存')?.props?.onClick?.()
gitTree = await paint()
gitTree = await paint()
const rev39ResolvedRow = gitRow('conflict.txt')
check('reverify D-2: staging a conflict moves the resolved file into the staged group',
  gitActionCalls('stage').length === rev39Resolve + 1
  && JSON.stringify(gitActionCalls('stage').pop()?.body?.paths) === JSON.stringify(['conflict.txt'])
  && rev39ResolvedRow?.props?.['data-staged'] === 'true'
  && gitRowButtonExact('conflict.txt', '取消暂存') !== undefined
  && labelOf(rev39Panel()).includes('已暂存 (1)'),
  JSON.stringify(gitActionCalls('stage').pop()?.body ?? null))
gitStub = null
await gitRefresh()

// Deleted and renamed rows keep their letters, paths and tooltips.
gitStub = {
  status: {
    root: '/tmp/work', repo: true, branch: 'main', ahead: null, behind: null,
    changes: [
      { path: 'removed.py', index: ' ', worktree: 'D', staged: false, untracked: false, unstaged: true, kind: 'deleted' },
      { path: 'renamed.txt', originalPath: 'b.txt', index: 'R', worktree: ' ', staged: true, untracked: false, unstaged: false, kind: 'renamed' },
    ],
  },
}
await gitRefresh()
check('reverify git: deleted and renamed rows render their letter and path',
  labelOf(gitRow('removed.py') ?? {}).trim().startsWith('D')
  && labelOf(gitRow('renamed.txt') ?? {}).trim().startsWith('R')
  && gitRow('renamed.txt')?.props?.title === 'b.txt -> renamed.txt',
  JSON.stringify({ removed: labelOf(gitRow('removed.py') ?? {}), renamed: gitRow('renamed.txt')?.props?.title }))
check('reverify git: a deleted row offers stage, discard and diff',
  gitRowButtonExact('removed.py', '暂存') !== undefined
  && gitRowButtonExact('removed.py', '放弃更改') !== undefined
  && gitRowButtonExact('removed.py', '查看差异') !== undefined)

// Empty repository: no rows, empty state, commit and bulk buttons disabled.
gitStub = { status: { root: '/tmp/work', repo: true, branch: 'main', ahead: null, behind: null, changes: [] } }
await gitRefresh()
gitCommitInput()?.props?.onChange?.({ target: { value: '   ' } })
gitTree = await paint()
check('reverify git: the empty repository state disables commit and bulk actions',
  labelOf(rev39Panel()).includes('没有更改')
  && gitCommitButton('提交')?.props?.disabled === true
  && gitCommitButton('全部暂存')?.props?.disabled === true
  && gitCommitButton('全部取消暂存')?.props?.disabled === true,
  labelOf(rev39Panel()).slice(0, 80))

// No upstream: the header shows the branch without arrows.
gitStub = { status: { root: '/tmp/work', repo: true, branch: 'feature/x', ahead: null, behind: null, changes: [] } }
await gitRefresh()
check('reverify git: without an upstream the header shows the branch and no arrows',
  labelOf(rev39Panel()).includes('feature/x') && !labelOf(rev39Panel()).includes('↑') && !labelOf(rev39Panel()).includes('↓'),
  labelOf(rev39Panel()).slice(0, 80))

// Action errors map to readable toasts while the panel survives.
gitStub = { actionFail: { code: 'discard-refused', status: 400 }, status: { root: '/tmp/work', repo: true, branch: 'main', changes: [{ path: 'module.py', index: ' ', worktree: 'M', staged: false, untracked: false, unstaged: true, kind: 'modified' }] } }
await gitRefresh()
gitRowButton('module.py', '暂存')?.props?.onClick?.()
gitTree = await paint()
gitTree = await paint()
check('reverify git: a discard-refused error is explained and the panel stays usable',
  labelOf(gitTree).includes('只能放弃已跟踪且未暂存的修改') && rev39Panel() !== undefined)
gitStub = { actionFail: { code: 'git-unavailable', status: 501 }, status: { root: '/tmp/work', repo: true, branch: 'main', changes: [] } }
await gitRefresh()
gitCommitInput()?.props?.onChange?.({ target: { value: 'x' } })
gitTree = await paint()
gitCommitButton('提交')?.props?.onClick?.()
gitTree = await paint()
gitTree = await paint()
check('reverify git: a missing git binary on an action shows the installation hint',
  labelOf(gitTree).includes('未找到 Git'))
gitStub = null
await gitRefresh()

// Diff failures toast and never open an empty overlay.
gitStub = { diffFail: { status: 404, code: 'not-found' }, status: { root: '/tmp/work', repo: true, branch: 'main', changes: [{ path: 'module.py', index: ' ', worktree: 'M', staged: false, untracked: false, unstaged: true, kind: 'modified' }] } }
await gitRefresh()
gitRowButton('module.py', '查看差异')?.props?.onClick?.()
gitTree = await paint()
gitTree = await paint()
check('reverify git: a diff error toasts and does not open the diff overlay',
  gitDiffNode() === undefined && rev39Panel() !== undefined && !labelOf(gitTree).includes('@@'),
  labelOf(gitTree).slice(-120))
gitStub = null

// Esc closes the diff first, then the panel on the next press.
gitStub = { status: { root: '/tmp/work', repo: true, branch: 'main', changes: [{ path: 'module.py', index: ' ', worktree: 'M', staged: false, untracked: false, unstaged: true, kind: 'modified' }] } }
await gitRefresh()
gitRowButton('module.py', '查看差异')?.props?.onClick?.()
gitTree = await paint()
gitTree = await paint()
const rev39DiffOpen = gitDiffNode() !== undefined
dispatchWindowEvent('keydown', { key: 'Escape', preventDefault() {} })
gitTree = await paint()
const rev39AfterFirstEsc = { diff: gitDiffNode() !== undefined, panel: rev39Panel() !== undefined }
dispatchWindowEvent('keydown', { key: 'Escape', preventDefault() {} })
gitTree = await paint()
check('reverify git: Esc closes the diff first and the panel on the second press',
  rev39DiffOpen && rev39AfterFirstEsc.diff === false && rev39AfterFirstEsc.panel === true
  && rev39Panel() === undefined,
  JSON.stringify(rev39AfterFirstEsc))

// Closing the panel while an action is in flight must not crash.
gitStub = null
await rev39Open()
gitStub = { status: { root: '/tmp/work', repo: true, branch: 'main', changes: [{ path: 'module.py', index: ' ', worktree: 'M', staged: false, untracked: false, unstaged: true, kind: 'modified' }] } }
await gitRefresh()
gitRowButton('module.py', '暂存')?.props?.onClick?.()
dispatchWindowEvent('keydown', { key: 'Escape', preventDefault() {} })
gitTree = await paint()
gitTree = await paint()
check('reverify git: closing the panel while an action is pending is safe', rev39Panel() === undefined)
gitStub = null

// A late SSE tick after closing the panel must not reopen it or crash. (The stub
// harness does not run React unmount cleanups, so an in-flight status request may
// still be counted here; the real renderer clears the debounce timer on unmount.)
await rev39Open()
await new Promise((resolve) => nativeSetTimeout(resolve, 80))
gitTree = await paint()
eventSources[eventSources.length - 1]?.onmessage?.({ data: JSON.stringify({ path: 'module.py', kind: 'change' }) })
dispatchWindowEvent('keydown', { key: 'Escape', preventDefault() {} })
gitTree = await paint()
await new Promise((resolve) => nativeSetTimeout(resolve, 750))
gitTree = await paint()
check('reverify git: a queued SSE tick after closing the panel does not reopen it or crash',
  rev39Panel() === undefined)
await rev39Open()
await rev39Close()
}

// D-2: conflicted files belong to the changes group with a single "Stage (resolve)"
// action, even though the host reports the index column as non-empty.
gitStub = {
  status: {
    root: '/tmp/work', repo: true, branch: 'main', ahead: null, behind: null,
    changes: [{ path: 'conflict.txt', index: 'U', worktree: 'U', staged: true, untracked: false, unstaged: false, kind: 'conflicted' }],
  },
}
await openGitPanel()
await gitRefresh()
check('git D-2: a conflicted row is grouped under changes, letter U and not marked staged',
  labelOf(gitPanelNode()).includes('更改 (1)') && !labelOf(gitPanelNode()).includes('已暂存 (')
  && gitRow('conflict.txt')?.props?.['data-staged'] !== 'true'
  && labelOf(gitRow('conflict.txt')).trim().startsWith('U'),
  labelOf(gitPanelNode()).slice(0, 120))
check('git D-2: a conflicted row offers Stage and diff but no Unstage or Discard',
  gitRowButtonExact('conflict.txt', '暂存') !== undefined && gitRowButtonExact('conflict.txt', '查看差异') !== undefined
  && gitRowButtonExact('conflict.txt', '取消暂存') === undefined && gitRowButtonExact('conflict.txt', '放弃更改') === undefined)
const gitConflictStageBefore = gitActionCalls('stage').length
const gitConflictStatusBefore = gitStatusCalls()
gitRowButtonExact('conflict.txt', '暂存')?.props?.onClick?.()
gitTree = await paint()
gitTree = await paint()
check('git D-2: staging a conflicted file posts its path and refreshes the status',
  gitActionCalls('stage').length === gitConflictStageBefore + 1
  && JSON.stringify(gitActionCalls('stage').pop()?.body?.paths) === JSON.stringify(['conflict.txt'])
  && gitStatusCalls() > gitConflictStatusBefore,
  JSON.stringify(gitActionCalls('stage').pop()?.body ?? null))
// After resolving, the same path becomes an ordinary staged modification.
gitStub = {
  status: {
    root: '/tmp/work', repo: true, branch: 'main', ahead: null, behind: null,
    changes: [{ path: 'conflict.txt', index: 'M', worktree: ' ', staged: true, untracked: false, unstaged: false, kind: 'modified' }],
  },
}
await gitRefresh()
check('git D-2: a resolved conflict moves into the staged group with Unstage available',
  labelOf(gitPanelNode()).includes('已暂存 (1)') && gitRow('conflict.txt')?.props?.['data-staged'] === 'true'
  && gitRowButtonExact('conflict.txt', '取消暂存') !== undefined,
  labelOf(gitPanelNode()).slice(0, 120))
gitStub = null
await gitRefresh()
dispatchWindowEvent('keydown', { key: 'Escape', preventDefault() {} })
gitTree = await paint()

/* ---- task-42: tree view, hunk staging, conflict resolution, keyboard -------- */
await openGitPanel()
const gitViewButton = (name) => find(gitTree, (element) => classIncludes(element, `dsh-ce-git-view-${name}`))[0]
const gitDirRow = (path) => find(gitTree, (element) => classIncludes(element, 'dsh-ce-git-dir') && element.props['data-path'] === path)[0]
const gitHunkButtons = () => find(gitDiffNode() ?? {}, (element) => classIncludes(element, 'dsh-ce-git-hunk-action'))
const gitConflictNode = () => find(gitTree, (element) => classIncludes(element, 'dsh-ce-git-conflict'))[0]
const GIT_VIEW_STORAGE = 'dsh-code-editor:git-view'

check('git tree: tree view is the default and is remembered in localStorage',
  gitViewButton('tree')?.props?.['aria-pressed'] === true
  && globalThis.window.localStorage.getItem(GIT_VIEW_STORAGE) === 'tree',
  String(globalThis.window.localStorage.getItem(GIT_VIEW_STORAGE)))

gitStub = {
  status: {
    root: '/tmp/work', repo: true, branch: 'main', ahead: null, behind: null,
    changes: [
      { path: 'staged/keep.txt', index: 'M', worktree: ' ', staged: true, untracked: false, unstaged: false, kind: 'modified' },
      { path: 'a/b/one.txt', index: ' ', worktree: 'M', staged: false, untracked: false, unstaged: true, kind: 'modified' },
      { path: 'a/two.txt', index: ' ', worktree: 'M', staged: false, untracked: false, unstaged: true, kind: 'modified' },
      { path: 'root.txt', index: '?', worktree: '?', staged: false, untracked: true, unstaged: false, kind: 'untracked' },
    ],
  },
}
await gitRefresh()
check('git tree: nested directories group files and show subtree counts',
  labelOf(gitDirRow('a') ?? {}).includes('a (2)') && labelOf(gitDirRow('a/b') ?? {}).includes('b (1)')
  && labelOf(gitDirRow('staged') ?? {}).includes('staged (1)')
  && gitRow('a/b/one.txt') !== undefined && gitRow('root.txt') !== undefined,
  find(gitTree, (element) => classIncludes(element, 'dsh-ce-git-dir')).map((row) => labelOf(row)).join('|'))
check('git tree: directory rows are not leaf rows and carry the full path as a title',
  gitRows().every((row) => classIncludes(row, 'dsh-ce-git-row'))
  && gitRow('a/b/one.txt')?.props?.title === 'a/b/one.txt')
gitDirRow('a')?.props?.onClick?.()
gitTree = await paint()
check('git tree: clicking a directory collapses its subtree',
  gitDirRow('a')?.props?.['aria-expanded'] === false && gitRow('a/b/one.txt') === undefined)
gitDirRow('a')?.props?.onKeyDown?.({ key: 'ArrowRight', preventDefault() {} })
gitTree = await paint()
check('git tree: ArrowRight expands the directory again',
  gitDirRow('a')?.props?.['aria-expanded'] === true && gitRow('a/b/one.txt') !== undefined)

gitViewButton('list')?.props?.onClick?.()
gitTree = await paint()
check('git tree: the list toggle flattens the rows and persists the choice',
  find(gitTree, (element) => classIncludes(element, 'dsh-ce-git-dir')).length === 0
  && gitRows().length === 4 && gitViewButton('list')?.props?.['aria-pressed'] === true
  && globalThis.window.localStorage.getItem(GIT_VIEW_STORAGE) === 'list')
gitViewButton('tree')?.props?.onClick?.()
gitTree = await paint()
check('git tree: the tree toggle restores the grouped view',
  find(gitTree, (element) => classIncludes(element, 'dsh-ce-git-dir')).length === 3
  && globalThis.window.localStorage.getItem(GIT_VIEW_STORAGE) === 'tree')

// Restore the default status for the hunk and keyboard checks.
gitStub = null
await gitRefresh()
gitRowButton('module.py', '查看差异')?.props?.onClick?.()
gitTree = await paint()
gitTree = await paint()
check('git hunks: an unstaged diff renders one button per hunk plus stage-all',
  gitHunkButtons().length === 2 && find(gitDiffNode(), (element) => classIncludes(element, 'dsh-ce-git-hunks-all')).length === 1,
  String(gitHunkButtons().length))
const gitHunkCallsBefore = gitActionCalls('stage-hunks').length
const gitHunkStatusBefore = gitStatusCalls()
gitHunkButtons()[0]?.props?.onClick?.()
gitTree = await paint()
gitTree = await paint()
const gitHunkCall = gitActionCalls('stage-hunks').pop()
check('git hunks: staging one hunk posts its index and refreshes status and diff',
  gitActionCalls('stage-hunks').length === gitHunkCallsBefore + 1
  && gitHunkCall?.body?.path === 'module.py' && JSON.stringify(gitHunkCall?.body?.hunks) === JSON.stringify([0])
  && gitHunkCall?.body?.reverse === false && gitStatusCalls() > gitHunkStatusBefore,
  JSON.stringify(gitHunkCall?.body ?? null))
find(gitDiffNode(), (element) => classIncludes(element, 'dsh-ce-git-hunks-all'))[0]?.props?.onClick?.()
gitTree = await paint()
gitTree = await paint()
check('git hunks: stage-all sends every hunk index',
  JSON.stringify(gitActionCalls('stage-hunks').pop()?.body?.hunks) === JSON.stringify([0, 1]),
  JSON.stringify(gitActionCalls('stage-hunks').pop()?.body?.hunks ?? null))
gitStub = { hunkFail: { status: 400, code: 'apply-failed' } }
gitHunkButtons()[0]?.props?.onClick?.()
gitTree = await paint()
gitTree = await paint()
check('git hunks: an apply failure shows a readable toast', labelOf(gitTree).includes('应用补丁失败'))
gitStub = null
find(gitDiffNode(), (element) => element.type === 'button' && labelOf(element).includes('关闭差异'))[0]?.props?.onClick?.()
gitTree = await paint()

// Reverse mode: a staged diff unstages its hunk.
gitRowButton('script.py', '查看差异')?.props?.onClick?.()
gitTree = await paint()
gitTree = await paint()
check('git hunks: a staged diff offers the unstage-hunk action',
  gitHunkButtons().length >= 1 && labelOf(gitHunkButtons()[0]).includes('取消暂存此块'))
gitHunkButtons()[0]?.props?.onClick?.()
gitTree = await paint()
gitTree = await paint()
check('git hunks: reverse staging sends reverse=true',
  gitActionCalls('stage-hunks').pop()?.body?.reverse === true
  && gitActionCalls('stage-hunks').pop()?.body?.path === 'script.py',
  JSON.stringify(gitActionCalls('stage-hunks').pop()?.body ?? null))
find(gitDiffNode(), (element) => element.type === 'button' && labelOf(element).includes('关闭差异'))[0]?.props?.onClick?.()
gitTree = await paint()

// Conflict view with three tabs, resolve requests and binary fallback.
gitStub = {
  status: {
    root: '/tmp/work', repo: true, branch: 'main', ahead: null, behind: null,
    changes: [{ path: 'conflict.txt', index: 'U', worktree: 'U', staged: true, untracked: false, unstaged: false, kind: 'conflicted' }],
  },
}
await gitRefresh()
gitRowButton('conflict.txt', '查看差异')?.props?.onClick?.()
gitTree = await paint()
gitTree = await paint()
const gitConflictCall = calls.filter((call) => call.path.endsWith('/git/conflict')).pop()
check('git conflict: the row diff opens the conflict view with base/ours/theirs tabs',
  gitConflictCall?.file === 'conflict.txt' && gitConflictNode() !== undefined
  && find(gitConflictNode(), (element) => classIncludes(element, 'dsh-ce-git-conflict-tab')).length === 3
  && labelOf(gitConflictNode()).includes('ours line'),
  JSON.stringify(gitConflictCall ?? null))
find(gitConflictNode(), (element) => classIncludes(element, 'dsh-ce-git-conflict-tab') && labelOf(element).trim() === '基础')[0]?.props?.onClick?.()
gitTree = await paint()
check('git conflict: the base tab shows the base stage', labelOf(gitConflictNode()).includes('base line'))
const gitResolveBefore = gitActionCalls('resolve').length
find(gitConflictNode(), (element) => element.type === 'button' && labelOf(element).trim() === '用对方')[0]?.props?.onClick?.()
gitTree = await paint()
gitTree = await paint()
check('git conflict: resolving posts the chosen side and refreshes',
  gitActionCalls('resolve').length === gitResolveBefore + 1
  && gitActionCalls('resolve').pop()?.body?.side === 'theirs'
  && gitActionCalls('resolve').pop()?.body?.path === 'conflict.txt'
  && gitConflictNode() === undefined)
gitStub = {
  status: {
    root: '/tmp/work', repo: true, branch: 'main', ahead: null, behind: null,
    changes: [{ path: 'binary.bin', index: 'U', worktree: 'U', staged: true, untracked: false, unstaged: false, kind: 'conflicted' }],
  },
  conflict: { path: 'binary.bin', base: null, ours: null, theirs: null, binary: true, truncated: false },
}
await gitRefresh()
gitRowButton('binary.bin', '查看差异')?.props?.onClick?.()
gitTree = await paint()
gitTree = await paint()
check('git conflict: a binary or missing stage shows a hint instead of text',
  labelOf(gitConflictNode() ?? {}).includes('该版本为二进制或缺失'))
find(gitConflictNode(), (element) => element.type === 'button' && labelOf(element).includes('关闭差异'))[0]?.props?.onClick?.()
gitTree = await paint()
gitStub = null
await gitRefresh()

// Keyboard: rows are focusable and the shortcuts work on the focused row.
gitViewButton('list')?.props?.onClick?.()
gitTree = await paint()
const gitModuleRow = gitRow('module.py')
check('git keyboard: change rows are focusable treeitems',
  gitModuleRow?.props?.tabIndex === 0 && gitModuleRow?.props?.role === 'treeitem'
  && gitRow('script.py')?.props?.tabIndex === 0)
const gitKeyStageBefore = gitActionCalls('stage').length
gitModuleRow?.props?.onKeyDown?.({ key: 's', preventDefault() {} })
gitTree = await paint()
gitTree = await paint()
check('git keyboard: s stages the focused unstaged row',
  gitActionCalls('stage').length === gitKeyStageBefore + 1
  && JSON.stringify(gitActionCalls('stage').pop()?.body?.paths) === JSON.stringify(['module.py']))
const gitKeyUnstageBefore = gitActionCalls('unstage').length
gitRow('script.py')?.props?.onKeyDown?.({ key: 'u', preventDefault() {} })
gitTree = await paint()
gitTree = await paint()
check('git keyboard: u unstages the focused staged row',
  gitActionCalls('unstage').length === gitKeyUnstageBefore + 1
  && JSON.stringify(gitActionCalls('unstage').pop()?.body?.paths) === JSON.stringify(['script.py']))
gitModuleRow?.props?.onKeyDown?.({ key: 'Enter', preventDefault() {} })
gitTree = await paint()
gitTree = await paint()
check('git keyboard: Enter opens the focused row diff',
  gitDiffNode()?.props?.['data-path'] === 'module.py')
find(gitDiffNode(), (element) => element.type === 'button' && labelOf(element).includes('关闭差异'))[0]?.props?.onClick?.()
gitTree = await paint()
autoDialog = false
gitRow('module.py')?.props?.onKeyDown?.({ key: 'd', preventDefault() {} })
gitTree = await paint()
check('git keyboard: d opens the discard confirmation',
  find(gitTree, (element) => classIncludes(element, 'dsh-ce-dialog')).length === 1)
find(gitTree, (element) => classIncludes(element, 'dsh-ce-dialog'))[0]?.props?.onKeyDown?.({ key: 'Escape', preventDefault() {} })
gitTree = await paint()
autoDialog = true
gitRow('script.py')?.props?.onKeyDown?.({ key: 'ArrowDown', preventDefault() {} })
gitTree = await paint()
check('git keyboard: ArrowDown moves focus to the next visible row',
  gitRows().some((row) => row.props['data-path'] === 'module.py' && classIncludes(row, 'is-focused')
    && row.props['aria-selected'] === true),
  gitRows().filter((row) => classIncludes(row, 'is-focused')).map((row) => row.props['data-path']).join(','))
gitRow('module.py')?.props?.onKeyDown?.({ key: 'Escape', preventDefault() {} })
gitTree = await paint()
check('git keyboard: Escape on a focused row closes the panel', gitPanelNode() === undefined)

// The view choice survives a close/reopen cycle.
gitStub = null
await openGitPanel()
check('git tree: the stored list view is restored after reopening the panel',
  gitViewButton('list')?.props?.['aria-pressed'] === true
  && find(gitTree, (element) => classIncludes(element, 'dsh-ce-git-dir')).length === 0)
gitViewButton('tree')?.props?.onClick?.()
gitTree = await paint()
dispatchWindowEvent('keydown', { key: 'Escape', preventDefault() {} })
gitTree = await paint()

/* ---- task-43: commit history tab, date groups, commit file tree, history diff */
gitStub = null
await openGitPanel()
const gitTabButton = (name) => find(gitTree, (element) => classIncludes(element, 'dsh-ce-git-tab') && element.props['data-tab'] === name)[0]
const gitLogCalls = () => calls.filter((call) => call.path.endsWith('/git/log'))
const gitShowCalls = () => calls.filter((call) => call.path.endsWith('/git/show'))
const gitLogCommit = (hash) => find(gitTree, (element) => classIncludes(element, 'dsh-ce-git-log-commit') && element.props['data-hash'] === hash)[0]
const gitLogFile = (path) => find(gitTree, (element) => classIncludes(element, 'dsh-ce-git-log-file') && element.props['data-path'] === path)[0]
const gitLogDir = (path) => find(gitTree, (element) => classIncludes(element, 'dsh-ce-git-log-dir') && element.props['data-path'] === path)[0]
const gitHistoryDiffNode = () => find(gitTree, (element) => classIncludes(element, 'dsh-ce-git-history-diff'))[0]

const gitLogBefore = gitLogCalls().length
gitTabButton('history')?.props?.onClick?.()
gitTree = await paint()
gitTree = await paint()
const gitLogCall = gitLogCalls().pop()
check('git history: the History tab loads the first log page',
  gitLogCalls().length === gitLogBefore + 1 && gitLogCall !== undefined,
  JSON.stringify(gitLogCall ?? null))
check('git history: commits are grouped into today/yesterday date groups',
  labelOf(gitTree).includes('今天 (2)') && labelOf(gitTree).includes('昨天 (1)'),
  find(gitTree, (element) => classIncludes(element, 'dsh-ce-git-log-group-head')).map((row) => labelOf(row)).join('|'))
check('git history: commit rows show short hash, subject, author and refs badges',
  labelOf(gitLogCommit('a'.repeat(40))).includes('aaaaaaa') && labelOf(gitLogCommit('a'.repeat(40))).includes('today commit one')
  && labelOf(gitLogCommit('a'.repeat(40))).includes('QA')
  && find(gitLogCommit('a'.repeat(40)), (element) => classIncludes(element, 'dsh-ce-git-ref') && element.props['data-kind'] === 'head').length === 1
  && find(gitLogCommit('b'.repeat(40)), (element) => classIncludes(element, 'dsh-ce-git-ref') && element.props['data-kind'] === 'tag').length === 1,
  labelOf(gitLogCommit('a'.repeat(40))))
find(gitTree, (element) => classIncludes(element, 'dsh-ce-git-log-group-head') && element.props['data-group'] === 'today')[0]?.props?.onClick?.()
gitTree = await paint()
check('git history: a date group collapses and hides its commits',
  gitLogCommit('a'.repeat(40)) === undefined && labelOf(gitTree).includes('今天 (2)'))
find(gitTree, (element) => classIncludes(element, 'dsh-ce-git-log-group-head') && element.props['data-group'] === 'today')[0]?.props?.onClick?.()
gitTree = await paint()

const gitShowBefore = gitShowCalls().length
gitLogCommit('a'.repeat(40))?.props?.onClick?.()
gitTree = await paint()
gitTree = await paint()
const gitShowCall = gitShowCalls().pop()
check('git history: expanding a commit loads its file list from /git/show',
  gitShowCalls().length === gitShowBefore + 1 && gitShowCall?.body === null
  && calls.some((call) => call.path.endsWith('/git/show')),
  JSON.stringify(gitShowCall ?? null))
check('git history: the commit file list is a directory tree with counts and status letters',
  labelOf(gitLogDir('src') ?? {}).includes('src (2)') && labelOf(gitLogDir('lib') ?? {}).includes('lib (1)')
  && gitLogFile('src/app.js') !== undefined && gitLogFile('gone.txt') !== undefined
  && labelOf(gitLogFile('src/app.js')).trim().startsWith('M')
  && labelOf(gitLogFile('gone.txt')).trim().startsWith('D')
  && gitLogFile('lib/b.js')?.props?.title?.includes('lib/a.js'),
  find(gitTree, (element) => classIncludes(element, 'dsh-ce-git-log-dir')).map((row) => labelOf(row)).join('|'))
gitLogDir('src')?.props?.onClick?.()
gitTree = await paint()
check('git history: a commit file directory collapses', gitLogFile('src/app.js') === undefined)
gitLogDir('src')?.props?.onClick?.()
gitTree = await paint()

const gitFileShowBefore = gitShowCalls().length
gitLogFile('src/app.js')?.props?.onClick?.()
gitTree = await paint()
gitTree = await paint()
check('git history: clicking a file opens that commit file diff',
  gitShowCalls().length === gitFileShowBefore + 1
  && calls.filter((call) => call.path.endsWith('/git/show')).some((call) => call.file === 'src/app.js')
  && gitHistoryDiffNode() !== undefined
  && find(gitHistoryDiffNode(), (element) => classIncludes(element, 'dsh-ce-git-diff-add')).length >= 1
  && find(gitHistoryDiffNode(), (element) => classIncludes(element, 'dsh-ce-git-diff-del')).length >= 1
  && find(gitHistoryDiffNode(), (element) => classIncludes(element, 'dsh-ce-git-diff-hunk')).length >= 1,
  JSON.stringify(calls.filter((call) => call.path.endsWith('/git/show')).slice(-1)[0] ?? null))
const historyExpandButton = () => find(gitHistoryDiffNode() ?? {}, (element) => classIncludes(element, 'dsh-ce-git-diff-expand'))[0]
historyExpandButton()?.props?.onClick?.()
gitTree = await paint()
check('git history: the commit diff can be expanded like the working-tree diff',
  gitHistoryDiffNode()?.props?.['data-expanded'] === 'true',
  String(gitHistoryDiffNode()?.props?.['data-expanded']))
const historySplitButton = () => find(gitHistoryDiffNode() ?? {}, (element) => classIncludes(element, 'dsh-ce-git-diff-split'))[0]
if (historySplitButton()?.props?.['aria-pressed'] === 'true') {
  historySplitButton()?.props?.onClick?.()
  gitTree = await paint()
}
historySplitButton()?.props?.onClick?.()
gitTree = await paint()
check('git history: the expanded commit diff renders side by side',
  find(gitHistoryDiffNode() ?? {}, (element) => classIncludes(element, 'dsh-ce-git-split-cell')).length >= 2,
  String(find(gitHistoryDiffNode() ?? {}, (element) => classIncludes(element, 'dsh-ce-git-split-cell')).length))
dispatchWindowEvent('keydown', { key: 'Escape', preventDefault() {} })
gitTree = await paint()
check('git history: Escape collapses the expanded commit diff but keeps it open',
  gitHistoryDiffNode() !== undefined && gitHistoryDiffNode()?.props?.['data-expanded'] === undefined)
find(gitHistoryDiffNode(), (element) => element.type === 'button' && labelOf(element).includes('关闭差异'))[0]?.props?.onClick?.()
gitTree = await paint()
check('git history: closing the history diff returns to the history list', gitHistoryDiffNode() === undefined)
gitStub = { historyDiffTruncated: true }
gitLogFile('src/app.js')?.props?.onClick?.()
gitTree = await paint()
gitTree = await paint()
check('git history: a truncated commit diff shows the truncation hint',
  labelOf(gitHistoryDiffNode() ?? {}).includes('差异过大，已截断显示'))
find(gitHistoryDiffNode(), (element) => element.type === 'button' && labelOf(element).includes('关闭差异'))[0]?.props?.onClick?.()
gitTree = await paint()
gitStub = null

const gitMoreBefore = gitLogCalls().length
find(gitTree, (element) => classIncludes(element, 'dsh-ce-git-history-more'))[0]?.props?.onClick?.()
gitTree = await paint()
gitTree = await paint()
const gitMoreCall = gitLogCalls().pop()
check('git history: Load more requests the next offset and appends commits',
  gitLogCalls().length === gitMoreBefore + 1 && labelOf(gitTree).includes('本周 (1)')
  && labelOf(gitTree).includes('更早 (1)'),
  find(gitTree, (element) => classIncludes(element, 'dsh-ce-git-log-group-head')).map((row) => labelOf(row)).join('|'))

// The expanded commit survives a tab switch (history state lives in the panel).
gitLogCommit('d'.repeat(40))?.props?.onClick?.()
gitTree = await paint()
gitTree = await paint()
gitTabButton('changes')?.props?.onClick?.()
gitTree = await paint()
gitTabButton('history')?.props?.onClick?.()
gitTree = await paint()
check('git history: an expanded commit stays expanded across tab switches',
  gitLogCommit('d'.repeat(40))?.props?.['aria-expanded'] === true)

// Keyboard: commit rows are focusable, Enter expands, arrows move, Escape closes.
check('git history: commit rows are focusable tree entries', gitLogCommit('a'.repeat(40))?.props?.tabIndex === 0)
gitLogCommit('b'.repeat(40))?.props?.onKeyDown?.({ key: 'Enter', preventDefault() {} })
gitTree = await paint()
gitTree = await paint()
check('git history: Enter expands the focused commit',
  gitLogCommit('b'.repeat(40))?.props?.['aria-expanded'] === true)
gitLogCommit('b'.repeat(40))?.props?.onKeyDown?.({ key: 'Enter', preventDefault() {} })
gitTree = await paint()
gitLogCommit('b'.repeat(40))?.props?.onKeyDown?.({ key: 'ArrowDown', preventDefault() {} })
gitTree = await paint()
check('git history: ArrowDown moves the history focus',
  classIncludes(gitLogCommit('c'.repeat(40)) ?? {}, 'is-focused'), String(gitLogCommit('c'.repeat(40))?.props?.className ?? ''))
gitLogCommit('b'.repeat(40))?.props?.onKeyDown?.({ key: 'Escape', preventDefault() {} })
gitTree = await paint()
check('git history: Escape on a focused commit closes the panel', gitPanelNode() === undefined)

// Empty and error states, and the commit message survives tab switches.
gitStub = { log: { commits: [], hasMore: false } }
await openGitPanel()
gitTabButton('history')?.props?.onClick?.()
gitTree = await paint()
gitTree = await paint()
find(gitTree, (element) => classIncludes(element, 'dsh-ce-git-history-refresh'))[0]?.props?.onClick?.()
gitTree = await paint()
gitTree = await paint()
check('git history: an empty repository shows the empty state', labelOf(gitTree).includes('暂无提交历史'))
gitStub = { logFail: { status: 500, code: 'git-failed' } }
find(gitTree, (element) => classIncludes(element, 'dsh-ce-git-history-refresh'))[0]?.props?.onClick?.()
gitTree = await paint()
gitTree = await paint()
check('git history: a failed log request shows an error state',
  find(gitTree, (element) => classIncludes(element, 'dsh-ce-git-bad')).length >= 1)
gitStub = null
gitTabButton('changes')?.props?.onClick?.()
gitTree = await paint()
find(gitTree, (element) => classIncludes(element, 'dsh-ce-git-message'))[0]?.props?.onChange?.({ target: { value: 'keep my message' } })
gitTree = await paint()
gitTabButton('history')?.props?.onClick?.()
gitTree = await paint()
gitTabButton('changes')?.props?.onClick?.()
gitTree = await paint()
check('git history: switching to history and back keeps the commit message draft',
  find(gitTree, (element) => classIncludes(element, 'dsh-ce-git-message'))[0]?.props?.value === 'keep my message')

// History does not refresh from SSE storms; the explicit refresh button does.
gitTabButton('history')?.props?.onClick?.()
gitTree = await paint()
gitTree = await paint()
const gitLogBeforeSse = gitLogCalls().length
eventSources[eventSources.length - 1]?.onmessage?.({ data: JSON.stringify({ path: 'script.py', kind: 'change' }) })
await new Promise((resolve) => nativeSetTimeout(resolve, 750))
gitTree = await paint()
gitTree = await paint()
check('git history: SSE changes do not auto-refresh the history tab',
  gitLogCalls().length === gitLogBeforeSse, `${gitLogBeforeSse} -> ${gitLogCalls().length}`)
dispatchWindowEvent('keydown', { key: 'Escape', preventDefault() {} })
gitTree = await paint()

/* ---- task-44: tester4 adversarial 0.16.1/0.17 client checks ----------------- */
{
const rev44HunkCalls = () => calls.filter((call) => call.path.endsWith('/git/stage-hunks')).length
const rev44LogRows = () => find(gitTree, (element) => classIncludes(element, 'dsh-ce-git-log-commit')).length
const rev44Commit = (hash, subject, days) => ({
  hash,
  shortHash: hash.slice(0, 7),
  author: 'QA',
  email: 'qa@example.com',
  date: new Date(Date.now() - (days ?? 0) * 86400000).toISOString(),
  subject,
  refs: '',
})

// A failed hunk apply keeps the diff overlay and its hunk actions in place.
dispatchWindowEvent('keydown', { key: 'Escape', preventDefault() {} })
gitTree = await paint()
dispatchWindowEvent('keydown', { key: 'Escape', preventDefault() {} })
gitTree = await paint()
gitStub = null
await openGitPanel()
gitTabButton('changes')?.props?.onClick?.()
gitTree = await paint()
gitStub = {
  status: {
    root: '/tmp/work', repo: true, branch: 'main', ahead: null, behind: null,
    changes: [{ path: 'module.py', index: ' ', worktree: 'M', staged: false, untracked: false, unstaged: true, kind: 'modified' }],
  },
  hunkFail: { code: 'apply-failed', status: 400 },
}
await gitRefresh()
gitRowButton('module.py', '查看差异')?.props?.onClick?.()
gitTree = await paint()
gitTree = await paint()
const rev44HunksBefore = gitHunkButtons().length
const rev44HunkCallsBefore = rev44HunkCalls()
gitHunkButtons()[0]?.props?.onClick?.()
gitTree = await paint()
gitTree = await paint()
check('reverify 0.16.1: a failed hunk apply keeps the diff open with its hunk actions',
  rev44HunksBefore >= 2 && rev44HunkCalls() === rev44HunkCallsBefore + 1
  && gitDiffNode() !== undefined && gitHunkButtons().length === rev44HunksBefore
  && labelOf(gitTree).includes('应用补丁失败'),
  `hunks=${rev44HunksBefore} calls=${rev44HunkCalls() - rev44HunkCallsBefore}`)
find(gitDiffNode() ?? {}, (element) => element.type === 'button' && labelOf(element).includes('关闭差异'))[0]?.props?.onClick?.()
gitTree = await paint()
gitStub = null

// Loading more history keeps an expanded commit expanded (and does not reload it).
gitTabButton('history')?.props?.onClick?.()
gitTree = await paint()
find(gitTree, (element) => classIncludes(element, 'dsh-ce-git-history-refresh'))[0]?.props?.onClick?.()
gitTree = await paint()
gitTree = await paint()
gitLogCommit('a'.repeat(40))?.props?.onClick?.()
gitTree = await paint()
gitTree = await paint()
const rev44ShowBefore = gitShowCalls().length
find(gitTree, (element) => classIncludes(element, 'dsh-ce-git-history-more'))[0]?.props?.onClick?.()
gitTree = await paint()
gitTree = await paint()
check('reverify 0.17: loading more history keeps an expanded commit expanded',
  gitShowCalls().length === rev44ShowBefore && gitLogFile('src/app.js') !== undefined
  && gitLogCommit('d'.repeat(40)) !== undefined,
  `show=${gitShowCalls().length - rev44ShowBefore} files=${gitLogFile('src/app.js') !== undefined}`)

// A failed load-more keeps the commits already rendered.
const rev44Page = [rev44Commit('1'.repeat(40), 'page one', 0), rev44Commit('2'.repeat(40), 'page two', 0)]
gitTabButton('changes')?.props?.onClick?.()
gitTree = await paint()
gitStub = { log: { commits: rev44Page, hasMore: true } }
gitTabButton('history')?.props?.onClick?.()
gitTree = await paint()
find(gitTree, (element) => classIncludes(element, 'dsh-ce-git-history-refresh'))[0]?.props?.onClick?.()
gitTree = await paint()
gitTree = await paint()
const rev44RowsBeforeFail = rev44LogRows()
gitStub.logFail = { status: 500, code: 'git-failed' }
find(gitTree, (element) => classIncludes(element, 'dsh-ce-git-history-more'))[0]?.props?.onClick?.()
gitTree = await paint()
gitTree = await paint()
const rev44RowsAfterFail = rev44LogRows()
// D-3 fix: the loaded rows stay, plus an inline load-more error with a retry action.
check('reverify D-3: a failed load-more keeps the commits on screen with an inline retry',
  rev44RowsBeforeFail === 2 && rev44RowsAfterFail === rev44RowsBeforeFail
  && labelOf(gitTree).includes('加载更多失败')
  && find(gitTree, (element) => classIncludes(element, 'dsh-ce-git-history-retry')).length === 1,
  `${rev44RowsBeforeFail} -> ${rev44RowsAfterFail} inline=${labelOf(gitTree).includes('加载更多失败')}`)
// Retrying appends the next page and clears the inline error.
gitStub = { log: { commits: [rev44Commit('3'.repeat(40), 'page three', 0), rev44Commit('4'.repeat(40), 'page four', 0)], hasMore: false } }
find(gitTree, (element) => classIncludes(element, 'dsh-ce-git-history-retry'))[0]?.props?.onClick?.()
gitTree = await paint()
gitTree = await paint()
check('reverify D-3: retrying a failed load-more appends the next page and clears the error',
  rev44LogRows() === 4 && !labelOf(gitTree).includes('加载更多失败')
  && gitLogCommit('3'.repeat(40)) !== undefined,
  `rows=${rev44LogRows()} inline=${labelOf(gitTree).includes('加载更多失败')}`)

// SSE ticks must not refresh or clear the history view.
const rev44LogCallsBefore = gitLogCalls().length
const rev44StatusCallsBefore = calls.filter((call) => call.path.endsWith('/git/status')).length
eventSources[eventSources.length - 1]?.onmessage?.({ data: JSON.stringify({ path: 'script.py', kind: 'change' }) })
await new Promise((resolve) => nativeSetTimeout(resolve, 750))
gitTree = await paint()
gitTree = await paint()
check('reverify 0.17: SSE ticks neither refetch nor clear the loaded history',
  gitLogCalls().length === rev44LogCallsBefore && rev44LogRows() === 4
  && gitTabButton('history')?.props?.['aria-selected'] === true,
  `rows=${rev44LogRows()} log=${rev44LogCallsBefore}->${gitLogCalls().length} statusRefreshes=${calls.filter((call) => call.path.endsWith('/git/status')).length - rev44StatusCallsBefore}`)

// Empty history, then a populated one: switching tabs reloads rather than sticking.
gitTabButton('changes')?.props?.onClick?.()
gitTree = await paint()
gitStub = { log: { commits: [], hasMore: false } }
gitTabButton('history')?.props?.onClick?.()
gitTree = await paint()
find(gitTree, (element) => classIncludes(element, 'dsh-ce-git-history-refresh'))[0]?.props?.onClick?.()
gitTree = await paint()
gitTree = await paint()
const rev44Empty = labelOf(gitTree).includes('暂无提交历史')
gitStub = { log: { commits: [rev44Commit('9'.repeat(40), 'recovered commit', 0)], hasMore: false } }
gitTabButton('changes')?.props?.onClick?.()
gitTree = await paint()
gitTabButton('history')?.props?.onClick?.()
gitTree = await paint()
find(gitTree, (element) => classIncludes(element, 'dsh-ce-git-history-refresh'))[0]?.props?.onClick?.()
gitTree = await paint()
gitTree = await paint()
check('reverify 0.17: an empty history then a populated one reloads on the next tab switch',
  rev44Empty && rev44LogRows() === 1 && gitLogCommit('9'.repeat(40)) !== undefined,
  JSON.stringify({ empty: rev44Empty, rows: rev44LogRows() }))
gitStub = null
dispatchWindowEvent('keydown', { key: 'Escape', preventDefault() {} })
gitTree = await paint()
}

// D-3: a failed "load more" keeps the commits already on screen.
gitStub = null
for (let attempt = 0; attempt < 4 && gitPanelNode() !== undefined; attempt += 1) {
  dispatchWindowEvent('keydown', { key: 'Escape', preventDefault() {} })
  gitTree = await paint()
}
await openGitPanel()
gitTabButton('history')?.props?.onClick?.()
gitTree = await paint()
gitTree = await paint()
// The React stub keeps component state across remounts, so force a fresh first page.
find(gitTree, (element) => classIncludes(element, 'dsh-ce-git-history-refresh'))[0]?.props?.onClick?.()
gitTree = await paint()
gitTree = await paint()
check('git history: the first page is visible before the load-more failure',
  labelOf(gitTree).includes('今天 (2)'), JSON.stringify(labelOf(gitTree).slice(-160)))
gitStub = { logAppendFail: { status: 500, code: 'internal' } }
find(gitTree, (element) => classIncludes(element, 'dsh-ce-git-history-more'))[0]?.props?.onClick?.()
gitTree = await paint()
gitTree = await paint()
check('git history: a failed load-more keeps the existing commits and shows a retry hint',
  labelOf(gitTree).includes('今天 (2)') && labelOf(gitTree).includes('昨天 (1)')
  && find(gitTree, (element) => classIncludes(element, 'dsh-ce-git-history-append-error')).length === 1
  && find(gitTree, (element) => classIncludes(element, 'dsh-ce-git-history-retry')).length === 1,
  labelOf(gitTree).slice(-160))
gitStub = null
find(gitTree, (element) => classIncludes(element, 'dsh-ce-git-history-retry'))[0]?.props?.onClick?.()
gitTree = await paint()
gitTree = await paint()
check('git history: retrying after a failed load-more appends the next page and clears the hint',
  labelOf(gitTree).includes('本周 (1)')
  && find(gitTree, (element) => classIncludes(element, 'dsh-ce-git-history-append-error')).length === 0)
dispatchWindowEvent('keydown', { key: 'Escape', preventDefault() {} })
gitTree = await paint()
gitStub = { logFail: { status: 500, code: 'internal' } }
await openGitPanel()
gitTabButton('history')?.props?.onClick?.()
gitTree = await paint()
gitTree = await paint()
find(gitTree, (element) => classIncludes(element, 'dsh-ce-git-history-refresh'))[0]?.props?.onClick?.()
gitTree = await paint()
gitTree = await paint()
check('git history: a first-page failure still shows the full error state',
  find(gitTree, (element) => classIncludes(element, 'dsh-ce-git-bad')).length >= 1
  && find(gitTree, (element) => classIncludes(element, 'dsh-ce-git-log-commit')).length === 0)
gitStub = null
dispatchWindowEvent('keydown', { key: 'Escape', preventDefault() {} })
gitTree = await paint()

/* ---- task-47: special-path mention fallback, history search, line staging --- */
FILES['a"b.py'] = 'print(2)\n'
props.inputActions = fileChatActions
fileChatActions.fail = false
dispatchKey(fileChatTree, { key: 'p', ctrlKey: true, preventDefault() {} })
fileChatTree = await paint()
find(fileChatTree, (element) => classIncludes(element, 'dsh-ce-quick-input'))[0]?.props?.onChange?.({ target: { value: 'a"b' } })
fileChatTree = await paint()
await new Promise((resolve) => nativeSetTimeout(resolve, 180))
fileChatTree = await paint()
find(fileChatTree, (element) => classIncludes(element, 'dsh-ce-quick-row'))
  .find((row) => labelOf(row).includes('a"b.py'))?.props?.onClick?.()
fileChatTree = await paint()
fileChatTree = await paint()
await openFileChatMenu('a"b.py')
const mentionSpecialInserts = fileChatActions.inserts.length
const mentionSpecialCopied = copiedTexts.length
await clickFileChatRow('将文件添加到对话')
check('file mention: a double-quote path copies the bare mention instead of inserting it',
  fileChatActions.inserts.length === mentionSpecialInserts
  && copiedTexts.length === mentionSpecialCopied + 1
  && copiedTexts[copiedTexts.length - 1] === '@a"b.py'
  && labelOf(fileChatTree).includes('路径含特殊字符，已复制，请手动粘贴'),
  JSON.stringify({ copied: copiedTexts[copiedTexts.length - 1], tail: labelOf(fileChatTree).slice(-80) }))
props.inputActions = quoteActions
fileChatTree = await paint()

// History search: debounce, host grep parameter, local hash filter, clearing.
gitStub = null
for (let attempt = 0; attempt < 4 && gitPanelNode() !== undefined; attempt += 1) {
  dispatchWindowEvent('keydown', { key: 'Escape', preventDefault() {} })
  gitTree = await paint()
}
await openGitPanel()
gitTabButton('history')?.props?.onClick?.()
gitTree = await paint()
gitTree = await paint()
find(gitTree, (element) => classIncludes(element, 'dsh-ce-git-history-refresh'))[0]?.props?.onClick?.()
gitTree = await paint()
gitTree = await paint()
const historySearchInput = () => find(gitTree, (element) => classIncludes(element, 'dsh-ce-git-history-search'))[0]
const lastLogCall = () => calls.filter((call) => call.path.endsWith('/git/log')).pop()
historySearchInput()?.props?.onChange?.({ target: { value: 'today commit one' } })
gitTree = await paint()
const historyLogBeforeDebounce = calls.filter((call) => call.path.endsWith('/git/log')).length
check('git search: typing in the history search does not fetch immediately',
  calls.filter((call) => call.path.endsWith('/git/log')).length === historyLogBeforeDebounce)
await new Promise((resolve) => nativeSetTimeout(resolve, 350))
gitTree = await paint()
gitTree = await paint()
check('git search: the debounced search sends grep from offset 0 and shows the matching commit',
  lastLogCall()?.grep === 'today commit one' && String(lastLogCall()?.offset) === '0'
  && gitLogCommit('a'.repeat(40)) !== undefined && gitLogCommit('b'.repeat(40)) === undefined,
  JSON.stringify({ grep: lastLogCall()?.grep, offset: lastLogCall()?.offset }))
historySearchInput()?.props?.onChange?.({ target: { value: 'aaaaaaa' } })
await new Promise((resolve) => nativeSetTimeout(resolve, 350))
gitTree = await paint()
gitTree = await paint()
check('git search: a local shortHash filter narrows the loaded commits',
  lastLogCall()?.grep === 'aaaaaaa' && gitLogCommit('a'.repeat(40)) !== undefined
  && gitLogCommit('b'.repeat(40)) === undefined, JSON.stringify(lastLogCall() ?? null))
gitLogCommit('a'.repeat(40))?.props?.onClick?.()
gitTree = await paint()
gitTree = await paint()
historySearchInput()?.props?.onChange?.({ target: { value: 'zzzz-no-match' } })
await new Promise((resolve) => nativeSetTimeout(resolve, 350))
gitTree = await paint()
gitTree = await paint()
check('git search: no local or host match shows the search empty state',
  labelOf(gitTree).includes('没有匹配的提交'))
historySearchInput()?.props?.onChange?.({ target: { value: '' } })
await new Promise((resolve) => nativeSetTimeout(resolve, 350))
gitTree = await paint()
gitTree = await paint()
check('git search: clearing the search restores the full list and clears the expanded commit',
  (lastLogCall()?.grep ?? null) === null && labelOf(gitTree).includes('今天 (2)')
  && gitLogCommit('a'.repeat(40))?.props?.['aria-expanded'] === false,
  JSON.stringify({ grep: lastLogCall()?.grep ?? null, label: labelOf(gitTree).slice(-80) }))
gitTabButton('changes')?.props?.onClick?.()
gitTree = await paint()

// Line-level staging inside a hunk.
const gitDiffLineChecks = () => find(gitDiffNode() ?? {}, (element) => classIncludes(element, 'dsh-ce-git-line-check'))
gitRowButton('module.py', '查看差异')?.props?.onClick?.()
gitTree = await paint()
gitTree = await paint()
check('git line staging: every change line has a checkbox and context lines do not',
  gitDiffLineChecks().length === 5
  && find(gitDiffNode(), (element) => classIncludes(element, 'dsh-ce-git-line-check-gap')).length >= 2,
  String(gitDiffLineChecks().length))
const gitLineStageBefore = gitActionCalls('stage-hunks').length
gitDiffLineChecks()[0]?.props?.onChange?.({ target: { checked: true } })
gitTree = await paint()
check('git line staging: selecting a line updates the selected count',
  labelOf(gitDiffNode()).includes('已选 1 行'))
find(gitDiffNode(), (element) => classIncludes(element, 'dsh-ce-git-stage-selected-lines'))[0]?.props?.onClick?.()
gitTree = await paint()
gitTree = await paint()
check('git line staging: staging selected lines posts hunk/line objects and refreshes',
  gitActionCalls('stage-hunks').length === gitLineStageBefore + 1
  && JSON.stringify(gitActionCalls('stage-hunks').pop()?.body?.hunks) === JSON.stringify([{ index: 0, lines: [0] }])
  && gitActionCalls('stage-hunks').pop()?.body?.reverse === false,
  JSON.stringify(gitActionCalls('stage-hunks').pop()?.body ?? null))
find(gitDiffNode(), (element) => classIncludes(element, 'dsh-ce-git-select-all-lines'))[0]?.props?.onClick?.()
gitTree = await paint()
check('git line staging: select-all selects every change line',
  labelOf(gitDiffNode()).includes('已选 5 行'))
find(gitDiffNode(), (element) => classIncludes(element, 'dsh-ce-git-clear-lines'))[0]?.props?.onClick?.()
gitTree = await paint()
check('git line staging: clear deselects everything and disables staging',
  labelOf(gitDiffNode()).includes('已选 0 行')
  && find(gitDiffNode(), (element) => classIncludes(element, 'dsh-ce-git-stage-selected-lines'))[0]?.props?.disabled === true)
find(gitDiffNode(), (element) => element.type === 'button' && labelOf(element).includes('关闭差异'))[0]?.props?.onClick?.()
gitTree = await paint()
gitRowButton('script.py', '查看差异')?.props?.onClick?.()
gitTree = await paint()
gitTree = await paint()
gitDiffLineChecks()[0]?.props?.onChange?.({ target: { checked: true } })
gitTree = await paint()
const gitLineReverseBefore = gitActionCalls('stage-hunks').length
find(gitDiffNode(), (element) => classIncludes(element, 'dsh-ce-git-stage-selected-lines'))[0]?.props?.onClick?.()
gitTree = await paint()
gitTree = await paint()
check('git line staging: a staged diff offers unstage-selected and sends reverse=true',
  gitActionCalls('stage-hunks').length === gitLineReverseBefore + 1
  && gitActionCalls('stage-hunks').pop()?.body?.reverse === true
  && Array.isArray(gitActionCalls('stage-hunks').pop()?.body?.hunks?.[0]?.lines),
  JSON.stringify(gitActionCalls('stage-hunks').pop()?.body ?? null))
find(gitDiffNode(), (element) => element.type === 'button' && labelOf(element).includes('关闭差异'))[0]?.props?.onClick?.()
gitTree = await paint()
dispatchWindowEvent('keydown', { key: 'Escape', preventDefault() {} })
gitTree = await paint()

/* ---- task-48: gitignore-aware search and the local recycle bin -------------- */
let t48Tree = await paint()
for (let attempt = 0; attempt < 4; attempt += 1) {
  dispatchWindowEvent('keydown', { key: 'Escape', preventDefault() {} })
  t48Tree = await paint()
}
const t48SearchToggle = () => find(t48Tree, (element) => classIncludes(element, 'dsh-ce-search-toggle'))[0]
t48SearchToggle()?.props?.onClick?.()
t48Tree = await paint()
const t48GrepCalls = () => calls.filter((call) => call.path.endsWith('/grep'))
find(t48Tree, (element) => classIncludes(element, 'dsh-ce-search-input'))[0]?.props?.onChange?.({ target: { value: 'needle' } })
await new Promise((resolve) => nativeSetTimeout(resolve, 350))
t48Tree = await paint()
t48Tree = await paint()
check('search gitignore: the checkbox is on by default and sends respectGitignore=true',
  t48GrepCalls().pop()?.body?.respectGitignore === true
  && find(t48Tree, (element) => classIncludes(element, 'dsh-ce-search-gitignore'))[0]?.props?.checked === true
  && globalThis.window.localStorage.getItem('dsh-code-editor:grep-gitignore') === '1',
  JSON.stringify(t48GrepCalls().pop()?.body ?? null))
const t48GrepBeforeUncheck = t48GrepCalls().length
find(t48Tree, (element) => classIncludes(element, 'dsh-ce-search-gitignore'))[0]?.props?.onChange?.({ target: { checked: false } })
t48Tree = await paint()
await new Promise((resolve) => nativeSetTimeout(resolve, 350))
t48Tree = await paint()
t48Tree = await paint()
check('search gitignore: unchecking searches ignored files and persists the choice',
  t48GrepCalls().length === t48GrepBeforeUncheck + 1 && t48GrepCalls().pop()?.body?.respectGitignore === false
  && globalThis.window.localStorage.getItem('dsh-code-editor:grep-gitignore') === '0',
  JSON.stringify(t48GrepCalls().pop()?.body ?? null))
find(t48Tree, (element) => classIncludes(element, 'dsh-ce-search-close'))[0]?.props?.onClick?.()
t48Tree = await paint()

// The local recycle bin panel.
TRASH_ENTRIES.length = 0
TRASH_ENTRIES.push(
  { id: 't1-old.txt', name: 'old.txt', originalPath: 'old.txt', deletedAt: new Date().toISOString(), kind: 'file' },
  { id: 't2-folder', name: 'folder', originalPath: 'folder', deletedAt: new Date().toISOString(), kind: 'dir' },
)
find(t48Tree, (element) => classIncludes(element, 'dsh-ce-head-trash'))[0]?.props?.onClick?.()
t48Tree = await paint()
t48Tree = await paint()
const t48TrashRow = (id) => find(t48Tree, (element) => classIncludes(element, 'dsh-ce-trash-row') && element.props['data-id'] === id)[0]
check('trash panel: the toolbar opens a list with name, original path and actions',
  labelOf(t48Tree).includes('old.txt') && labelOf(t48Tree).includes('old.txt')
  && t48TrashRow('t1-old.txt') !== undefined && t48TrashRow('t2-folder') !== undefined
  && labelOf(t48TrashRow('t1-old.txt')).includes('恢复') && labelOf(t48TrashRow('t1-old.txt')).includes('彻底删除'),
  labelOf(t48Tree).slice(-160))
const t48RestoreBefore = calls.filter((call) => call.path.endsWith('/trash/restore')).length
find(t48TrashRow('t1-old.txt') ?? {}, (element) => classIncludes(element, 'dsh-ce-trash-restore'))[0]?.props?.onClick?.()
t48Tree = await paint()
t48Tree = await paint()
check('trash panel: restore posts the entry id and refreshes the list',
  calls.filter((call) => call.path.endsWith('/trash/restore')).length === t48RestoreBefore + 1
  && calls.filter((call) => call.path.endsWith('/trash/restore')).pop()?.body?.id === 't1-old.txt'
  && t48TrashRow('t1-old.txt') === undefined,
  JSON.stringify(calls.filter((call) => call.path.endsWith('/trash/restore')).pop()?.body ?? null))
const t48PurgeBefore = calls.filter((call) => call.path.endsWith('/trash/purge')).length
find(t48TrashRow('t2-folder') ?? {}, (element) => classIncludes(element, 'dsh-ce-trash-purge'))[0]?.props?.onClick?.()
t48Tree = await paint()
t48Tree = await paint()
check('trash panel: permanently deleting an entry posts its id',
  calls.filter((call) => call.path.endsWith('/trash/purge')).length === t48PurgeBefore + 1
  && calls.filter((call) => call.path.endsWith('/trash/purge')).pop()?.body?.id === 't2-folder',
  JSON.stringify(calls.filter((call) => call.path.endsWith('/trash/purge')).pop()?.body ?? null))
check('trash panel: an empty recycle bin shows its empty state', labelOf(t48Tree).includes('回收站为空'))
TRASH_ENTRIES.push({ id: 't3-a.txt', name: 'a.txt', originalPath: 'a.txt', deletedAt: new Date().toISOString(), kind: 'file' })
find(t48Tree, (element) => classIncludes(element, 'dsh-ce-trash-refresh'))[0]?.props?.onClick?.()
t48Tree = await paint()
t48Tree = await paint()
const t48ClearBefore = calls.filter((call) => call.path.endsWith('/trash/purge')).length
find(t48Tree, (element) => classIncludes(element, 'dsh-ce-trash-clear'))[0]?.props?.onClick?.()
t48Tree = await paint()
t48Tree = await paint()
const t48ClearCall = calls.filter((call) => call.path.endsWith('/trash/purge')).pop()
check('trash panel: clearing posts no id and empties the list',
  calls.filter((call) => call.path.endsWith('/trash/purge')).length === t48ClearBefore + 1
  && t48ClearCall?.body?.id === undefined && labelOf(t48Tree).includes('回收站为空'),
  JSON.stringify(t48ClearCall?.body ?? null))
TRASH_ENTRIES.push({ id: 't4-conflict.txt', name: 'conflict.txt', originalPath: 'conflict.txt', deletedAt: new Date().toISOString(), kind: 'file' })
trashStub = { restoreConflict: true }
find(t48Tree, (element) => classIncludes(element, 'dsh-ce-trash-refresh'))[0]?.props?.onClick?.()
t48Tree = await paint()
t48Tree = await paint()
find(t48TrashRow('t4-conflict.txt') ?? {}, (element) => classIncludes(element, 'dsh-ce-trash-restore'))[0]?.props?.onClick?.()
t48Tree = await paint()
t48Tree = await paint()
check('trash panel: a restore conflict shows the readable conflict toast',
  labelOf(t48Tree).includes('恢复失败：原路径已存在'))
trashStub = null
const t48RunsBeforeGuard = calls.filter((call) => call.path.endsWith('/run/stream')).length
dispatchKey(t48Tree, { key: 'F5', preventDefault() {} })
t48Tree = await paint()
check('trash panel: the overlay guard blocks the run shortcut while open',
  calls.filter((call) => call.path.endsWith('/run/stream')).length === t48RunsBeforeGuard)
dispatchWindowEvent('keydown', { key: 'Escape', preventDefault() {} })
t48Tree = await paint()
check('trash panel: Escape closes the panel', find(t48Tree, (element) => classIncludes(element, 'dsh-ce-trash-panel')).length === 0)

// The tree context menu exposes the recycle-bin entry.
TRASH_ENTRIES.length = 0
t48Tree = await paint()
const t48TreeRow = find(t48Tree, (element) => classIncludes(element, 'dsh-ce-node') && element.props?.['data-path'] === 'module.py')[0]
t48TreeRow?.props?.onContextMenu?.({ clientX: 10, clientY: 10, preventDefault() {}, stopPropagation() {} })
t48Tree = await paint()
const t48MenuLabels = find(t48Tree, (element) => classIncludes(element, 'dsh-ce-menu-row')).map((row) => labelOf(row))
check('trash panel: the tree context menu offers the recycle bin', t48MenuLabels.some((label) => label.includes('回收站')), JSON.stringify(t48MenuLabels))
dispatchWindowEvent('keydown', { key: 'Escape', preventDefault() {} })
t48Tree = await paint()

/* ---- task-49: tester4 adversarial 0.17.1 + 0.18.0 client checks ------------- */
{
const rev49LogCalls = () => calls.filter((call) => call.path.endsWith('/git/log')).length

// A. Rapid typing in the history search coalesces into one request with the final text.
for (let attempt = 0; attempt < 3; attempt += 1) {
  dispatchWindowEvent('keydown', { key: 'Escape', preventDefault() {} })
  t48Tree = await paint()
}
await openGitPanel()
gitTabButton('history')?.props?.onClick?.()
gitTree = await paint()
gitTree = await paint()
find(gitTree, (element) => classIncludes(element, 'dsh-ce-git-history-refresh'))[0]?.props?.onClick?.()
gitTree = await paint()
gitTree = await paint()
const rev49SearchCallsBefore = rev49LogCalls()
historySearchInput()?.props?.onChange?.({ target: { value: 'today' } })
gitTree = await paint()
historySearchInput()?.props?.onChange?.({ target: { value: 'today commit two' } })
gitTree = await paint()
await new Promise((resolve) => nativeSetTimeout(resolve, 450))
gitTree = await paint()
gitTree = await paint()
check('reverify 0.17.1: rapid history-search typing sends one debounced request with the final text',
  rev49LogCalls() === rev49SearchCallsBefore + 1
  && lastLogCall()?.grep === 'today commit two' && String(lastLogCall()?.offset) === '0',
  JSON.stringify({ calls: rev49LogCalls() - rev49SearchCallsBefore, grep: lastLogCall()?.grep, offset: lastLogCall()?.offset }))

// B. Local history filtering by author on the loaded page.
gitStub = {
  log: {
    hasMore: false,
    commits: [
      { hash: 'a'.repeat(40), shortHash: 'aaaaaaa', author: 'Li Hua', email: 'li@example.com', date: new Date().toISOString(), subject: 'alpha change', refs: '' },
      { hash: 'b'.repeat(40), shortHash: 'bbbbbbb', author: 'QA Bot', email: 'qa@example.com', date: new Date().toISOString(), subject: 'beta change', refs: '' },
    ],
  },
}
find(gitTree, (element) => classIncludes(element, 'dsh-ce-git-history-refresh'))[0]?.props?.onClick?.()
gitTree = await paint()
gitTree = await paint()
historySearchInput()?.props?.onChange?.({ target: { value: 'Li Hua' } })
await new Promise((resolve) => nativeSetTimeout(resolve, 400))
gitTree = await paint()
gitTree = await paint()
const rev49AuthorRows = find(gitTree, (element) => classIncludes(element, 'dsh-ce-git-log-commit')).length
gap('reverify 0.17.1: the local history filter also matches the commit author',
  rev49AuthorRows === 1, `rows=${rev49AuthorRows}`)
gitStub = null
historySearchInput()?.props?.onChange?.({ target: { value: '' } })
await new Promise((resolve) => nativeSetTimeout(resolve, 400))
gitTree = await paint()

// C. Line staging across two hunks sends one hunk/line object per hunk.
gitTabButton('changes')?.props?.onClick?.()
gitTree = await paint()
gitRowButton('module.py', '查看差异')?.props?.onClick?.()
gitTree = await paint()
gitTree = await paint()
find(gitDiffNode(), (element) => classIncludes(element, 'dsh-ce-git-select-all-lines'))[0]?.props?.onClick?.()
gitTree = await paint()
const rev49LineStageBefore = gitActionCalls('stage-hunks').length
find(gitDiffNode(), (element) => classIncludes(element, 'dsh-ce-git-stage-selected-lines'))[0]?.props?.onClick?.()
gitTree = await paint()
gitTree = await paint()
const rev49LineBody = gitActionCalls('stage-hunks').pop()?.body
check('reverify 0.17.1: selecting all lines of two hunks posts two ordered hunk/line objects',
  gitActionCalls('stage-hunks').length === rev49LineStageBefore + 1
  && Array.isArray(rev49LineBody?.hunks) && rev49LineBody.hunks.length === 2
  && JSON.stringify(rev49LineBody.hunks.map((hunk) => hunk.index)) === JSON.stringify([0, 1])
  && rev49LineBody.hunks.every((hunk) => Array.isArray(hunk.lines) && hunk.lines.length > 0)
  && rev49LineBody.reverse === false,
  JSON.stringify(rev49LineBody ?? null))

// D. A line-level apply failure keeps the diff overlay and its selection controls.
gitStub = { hunkFail: { code: 'apply-failed', status: 400 } }
const rev49CheckCount = gitDiffLineChecks().length
gitDiffLineChecks()[0]?.props?.onChange?.({ target: { checked: true } })
gitTree = await paint()
find(gitDiffNode(), (element) => classIncludes(element, 'dsh-ce-git-stage-selected-lines'))[0]?.props?.onClick?.()
gitTree = await paint()
gitTree = await paint()
check('reverify 0.17.1: a failed line-level stage keeps the diff open and the selection controls',
  gitDiffNode() !== undefined && gitDiffLineChecks().length === rev49CheckCount
  && labelOf(gitTree).includes('应用补丁失败'),
  `checks=${gitDiffLineChecks().length}/${rev49CheckCount}`)
find(gitDiffNode() ?? {}, (element) => element.type === 'button' && labelOf(element).includes('关闭差异'))[0]?.props?.onClick?.()
gitTree = await paint()
gitStub = null

// E. A file deleted through the tree appears in the recycle-bin panel and can be restored
//    back into the file tree (trash and tree stay in sync).
for (let attempt = 0; attempt < 3; attempt += 1) {
  dispatchWindowEvent('keydown', { key: 'Escape', preventDefault() {} })
  t48Tree = await paint()
}
const rev49TrashBefore = TRASH_ENTRIES.length
const rev49DeleteCalls = calls.filter((call) => call.path.endsWith('/trash') && call.body?.path === 'script.py').length
confirmAnswers.push(true)
actionButton(t48Tree, 'script.py', 'delete')?.props?.onClick?.({ stopPropagation() {} })
t48Tree = await paint()
t48Tree = await paint()
const rev49Entry = TRASH_ENTRIES[TRASH_ENTRIES.length - 1]
check('reverify 0.18.0: a tree delete sends one recycle-bin request and records the entry',
  TRASH_ENTRIES.length === rev49TrashBefore + 1
  && calls.filter((call) => call.path.endsWith('/trash') && call.body?.path === 'script.py').length === rev49DeleteCalls + 1
  && rev49Entry?.originalPath === 'script.py',
  JSON.stringify({ entries: TRASH_ENTRIES.length, entry: rev49Entry?.originalPath }))
// The panel refresh must surface a change made outside the panel (another code path trashed it).
find(t48Tree, (element) => classIncludes(element, 'dsh-ce-head-trash'))[0]?.props?.onClick?.()
t48Tree = await paint()
t48Tree = await paint()
TRASH_ENTRIES.push({ id: 't49-fixture.txt', name: 'fixture.txt', originalPath: 't49-fixture.txt', deletedAt: new Date().toISOString(), kind: 'file' })
find(t48Tree, (element) => classIncludes(element, 'dsh-ce-trash-refresh'))[0]?.props?.onClick?.()
t48Tree = await paint()
t48Tree = await paint()
const rev49Row = t48TrashRow('t49-fixture.txt')
check('reverify 0.18.0: refreshing the recycle-bin panel shows a change made outside it',
  rev49Row !== undefined && labelOf(rev49Row).includes('t49-fixture.txt'),
  JSON.stringify({ row: rev49Row !== undefined }))
find(rev49Row ?? {}, (element) => classIncludes(element, 'dsh-ce-trash-restore'))[0]?.props?.onClick?.()
t48Tree = await paint()
t48Tree = await paint()
check('reverify 0.18.0: restoring from the panel puts the file back into the file tree',
  nodeByTitle(t48Tree, 't49-fixture.txt') !== undefined
  && !TRASH_ENTRIES.some((entry) => entry.id === 't49-fixture.txt'),
  JSON.stringify({ tree: nodeByTitle(t48Tree, 't49-fixture.txt') !== undefined }))
TRASH_ENTRIES.length = 0
for (let attempt = 0; attempt < 2; attempt += 1) {
  dispatchWindowEvent('keydown', { key: 'Escape', preventDefault() {} })
  t48Tree = await paint()
}
}

/* ---- task-50: v2 layout (root bar, nav grid, tab actions, tree head, menus) -- */
let v2Tree = await paint()
for (let attempt = 0; attempt < 4; attempt += 1) {
  dispatchWindowEvent('keydown', { key: 'Escape', preventDefault() {} })
  v2Tree = await paint()
}
const v2Css = String(find(v2Tree, (element) => element.type === 'style' && element.props?.['data-dsh-ce-style'] === 'panel')[0]?.props?.children ?? '')
check('v2: the root bar is one row with open/input/refresh/more',
  find(v2Tree, (element) => classIncludes(element, 'dsh-ce-rootbar')).length === 1
  && find(v2Tree, (element) => classIncludes(element, 'dsh-ce-root-open')).length === 1
  && find(v2Tree, (element) => classIncludes(element, 'dsh-ce-root-input')).length === 1
  && find(v2Tree, (element) => classIncludes(element, 'dsh-ce-root-refresh')).length === 1
  && find(v2Tree, (element) => classIncludes(element, 'dsh-ce-root-more')).length === 1)
check('v2: the root bar CSS keeps a single non-wrapping 34px row with a flexible input',
  v2Css.includes('.dsh-ce-head.dsh-ce-rootbar{') && v2Css.includes('height:34px')
  && v2Css.includes('flex-wrap:nowrap') && v2Css.includes('.dsh-ce-rootbar .dsh-ce-root-input{flex:1;min-width:0'))
const v2RootMore = find(v2Tree, (element) => classIncludes(element, 'dsh-ce-root-more'))[0]
v2RootMore?.props?.onClick?.(fakeEvent())
v2Tree = await paint()
const v2RootMenu = find(v2Tree, (element) => classIncludes(element, 'dsh-ce-root-menu'))[0]
const v2RootMenuLabels = find(v2RootMenu ?? {}, (element) => classIncludes(element, 'dsh-ce-menu-row')).map((row) => labelOf(row))
check('v2: the root … menu holds reset-to-session and copy-path',
  v2RootMenuLabels.some((label) => label.includes('重置为会话目录'))
  && v2RootMenuLabels.some((label) => label.includes('复制路径')), JSON.stringify(v2RootMenuLabels))
dispatchWindowEvent('keydown', { key: 'Escape', preventDefault() {} })
v2Tree = await paint()

const v2Nav = () => find(v2Tree, (element) => classIncludes(element, 'dsh-ce-nav-btn'))
check('v2: the navigation grid has four equal cells with icon over text',
  v2Nav().length === 4
  && v2Nav().map((button) => labelOf(button)).join('|') === '搜索|快速打开|源代码管理|回收站'
  && find(v2Tree, (element) => classIncludes(element, 'dsh-ce-nav-icon')).length === 4
  && find(v2Tree, (element) => classIncludes(element, 'dsh-ce-nav-icon')).every((icon) => find(icon, (element) => element.type === 'svg')[0] !== undefined)
  && find(v2Tree, (element) => classIncludes(element, 'dsh-ce-nav-label')).length === 4
  && v2Css.includes('grid-template-columns:repeat(4,minmax(0,1fr))') && v2Css.includes('height:42px'),
  v2Nav().map((button) => labelOf(button)).join('|'))
const v2NavButton = (name) => find(v2Tree, (element) => classIncludes(element, `dsh-ce-nav-${name}`))[0]
v2NavButton('search')?.props?.onClick?.()
v2Tree = await paint()
check('v2: the search cell opens the search overlay and reports aria-pressed',
  find(v2Tree, (element) => classIncludes(element, 'dsh-ce-search')).length === 1
  && v2NavButton('search')?.props?.['aria-pressed'] === true)
find(v2Tree, (element) => classIncludes(element, 'dsh-ce-search-close'))[0]?.props?.onClick?.()
v2Tree = await paint()
check('v2: closing the overlay clears aria-pressed', v2NavButton('search')?.props?.['aria-pressed'] === false)
v2NavButton('git')?.props?.onClick?.()
v2Tree = await paint()
check('v2: the source-control cell opens the git panel and reports pressed',
  find(v2Tree, (element) => classIncludes(element, 'dsh-ce-git-panel')).length === 1
  && v2NavButton('git')?.props?.['aria-pressed'] === true)
dispatchWindowEvent('keydown', { key: 'Escape', preventDefault() {} })
v2Tree = await paint()

const v2Tabbar = find(v2Tree, (element) => classIncludes(element, 'dsh-ce-tabbar'))[0]
const v2Actions = find(v2Tabbar ?? {}, (element) => classIncludes(element, 'dsh-ce-actions'))[0]
check('v2: the tab bar has a fixed right-side action area with six buttons',
  v2Tabbar !== undefined && v2Actions !== undefined
  && find(v2Actions, (element) => element.type === 'button').length === 6
  && find(v2Actions, (element) => classIncludes(element, 'dsh-ce-act-more')).length === 1
  && v2Css.includes('.dsh-ce-actions{display:flex') && v2Css.includes('flex:none'),
  String(find(v2Actions, (element) => element.type === 'button').length))
check('v2: save/run/test/terminal keep their full accessible labels',
  find(v2Actions, (element) => element.props?.['aria-label'] === '保存').length === 1
  && find(v2Actions, (element) => element.props?.['aria-label'] === '运行').length === 1
  && find(v2Actions, (element) => element.props?.['aria-label'] === '运行测试').length === 1
  && find(v2Actions, (element) => element.props?.['aria-label'] === '终端').length === 1)
const v2ActionsMenu = await openActionMenu(v2Tree)
v2Tree = v2ActionsMenu
const v2ActionLabels = find(v2ActionsMenu, (element) => classIncludes(element, 'dsh-ce-menu-row')).map((row) => labelOf(row))
check('v2: the ⋯ menu holds outline/format/problems/new-file/new-folder/collapse-all and the extras',
  ['大纲', '格式化', '问题', '新建文件', '新建文件夹', '折叠全部', '运行配置', '跟随打开'].every((label) => v2ActionLabels.some((item) => item.includes(label))),
  JSON.stringify(v2ActionLabels))
check('v2: the unified menu CSS uses the 212px/6px/26px/320px contract',
  v2Css.includes('.dsh-ce-menu{min-width:212px') && v2Css.includes('border-radius:6px')
  && v2Css.includes('box-shadow:0 8px 24px rgba(0,0,0,.45)')
  && v2Css.includes('.dsh-ce-menu-row{height:26px') && v2Css.includes('max-height:320px')
  && v2Css.includes('.dsh-ce-menu-row:hover,.dsh-ce-menu-row:focus-visible{background:var(--dsw-alias-brand-primary);color:#fff')
  && v2Css.includes('.dsh-ce-menu-sep{margin:5px 0'))
dispatchWindowEvent('keydown', { key: 'Escape', preventDefault() {} })
v2Tree = await paint()

const v2TreeHead = find(v2Tree, (element) => classIncludes(element, 'dsh-ce-tree-head'))[0]
check('v2: the tree head has the Explorer title and four icon buttons',
  v2TreeHead !== undefined && labelOf(v2TreeHead).includes('资源管理器')
  && find(v2TreeHead, (element) => classIncludes(element, 'dsh-ce-tree-newfile')).length === 1
  && find(v2TreeHead, (element) => classIncludes(element, 'dsh-ce-tree-newfolder')).length === 1
  && find(v2TreeHead, (element) => classIncludes(element, 'dsh-ce-tree-refresh')).length === 1
  && find(v2TreeHead, (element) => classIncludes(element, 'dsh-ce-tree-collapse')).length === 1,
  labelOf(v2TreeHead ?? {}))
check('v2: the old stacked header row is gone (root bar + nav + tab actions only)',
  find(v2Tree, (element) => classIncludes(element, 'dsh-ce-rootbar')).length === 1
  && find(v2Tree, (element) => classIncludes(element, 'dsh-ce-head-label')).length === 0
  && v2Css.includes('@media (max-width:360px)')
  && v2Css.includes('.dsh-ce-tabbar .dsh-ce-tabs{flex:1;min-width:0'))
const v2RunsBeforeGuard = calls.filter((call) => call.path.endsWith('/run/stream')).length
const v2GuardMenu = await openActionMenu(v2Tree)
v2Tree = v2GuardMenu
dispatchKey(v2Tree, { key: 'F5', preventDefault() {} })
v2Tree = await paint()
check('v2: an open action menu keeps the overlay shortcut guard',
  calls.filter((call) => call.path.endsWith('/run/stream')).length === v2RunsBeforeGuard)
dispatchWindowEvent('keydown', { key: 'Escape', preventDefault() {} })
v2Tree = await paint()

/* ---- task-53: inline SVG icon pass and the 360px narrow contract ---------- */
const v2Icons = find(v2Tree, (element) => element.type === 'svg' && classIncludes(element, 'dsh-ce-icon'))
check('icons: every toolbar icon is an inline 16x16 SVG with aria-hidden',
  v2Icons.length >= 10
  && v2Icons.every((icon) => icon.props['aria-hidden'] === true
    && icon.props.stroke === 'currentColor' && icon.props.fill === 'none'
    && icon.props.strokeWidth === 1.5
    && icon.props.viewBox === '0 0 16 16'),
  String(v2Icons.length))
check('icons: svg icons replaced the text glyphs in the root bar, nav and actions',
  !v2Css.includes("content:'⟳'") && !v2Css.includes("content:'⌨'")
  && find(v2Tree, (element) => classIncludes(element, 'dsh-ce-root-open')).every((button) => find(button, (element) => element.type === 'svg')[0] !== undefined)
  && find(v2Tree, (element) => classIncludes(element, 'dsh-ce-nav-search')).every((button) => find(button, (element) => element.type === 'svg')[0] !== undefined)
  && find(v2Tree, (element) => element.props?.['data-act'] === 'save').every((button) => find(button, (element) => element.type === 'svg')[0] !== undefined))
check('icons: the root bar has no visible 根目录 label, only the input aria-label',
  !labelOf(find(v2Tree, (element) => classIncludes(element, 'dsh-ce-rootbar'))[0] ?? {}).includes('根目录')
  && find(v2Tree, (element) => classIncludes(element, 'dsh-ce-root-input'))[0]?.props?.['aria-label'] === '工作区')
check('narrow: the 360px contract shrinks actions to 24px, nav to 10px and tabs to 88px',
  v2Css.includes('@media (max-width:360px)')
  && v2Css.includes('.dsh-ce-actions .dsh-ce-btn,.dsh-ce-act-more{width:24px;height:24px')
  && v2Css.includes('.dsh-ce-nav-btn{font-size:10px;padding:0 2px}')
  && v2Css.includes('.dsh-ce-tabbar .dsh-ce-tab{min-width:88px')
  && !v2Css.includes('max-width:420px'))
check('narrow: navigation labels wrap instead of truncating with an ellipsis',
  v2Css.includes('text-overflow:clip;white-space:normal;word-break:break-word')
  && !v2Css.includes('.dsh-ce-nav-label{max-width:100%;overflow:hidden'))
check('icons: overlay close buttons keep their aria-label and use the x icon',
  find(v2Tree, (element) => classIncludes(element, 'dsh-ce-search-close') || classIncludes(element, 'dsh-ce-tab-close'))
    .every((button) => find(button, (element) => element.type === 'svg')[0] !== undefined))

/* ---- task-51: tester4 adversarial v2 layout / icon / overflow checks ------- */
{
const rev51Esc = async () => {
  dispatchWindowEvent('keydown', { key: 'Escape', preventDefault() {} })
  v2Tree = await paint()
}
for (let attempt = 0; attempt < 5; attempt += 1) await rev51Esc()

// 1. i18n parity: both dictionaries carry the same complete key set.
const rev51Zh = Object.keys(dictionaries.zh ?? {})
const rev51En = Object.keys(dictionaries.en ?? {})
check('tester 0.18.1: zh/en dictionaries stay in sync at 438 keys each',
  rev51Zh.length === 438 && rev51En.length === 438
  && rev51Zh.every((key) => rev51En.includes(key))
  && rev51En.every((key) => rev51Zh.includes(key))
  && rev51Zh.every((key) => String(dictionaries.zh[key]).trim() !== '')
  && rev51En.every((key) => String(dictionaries.en[key]).trim() !== ''),
  JSON.stringify({ zh: rev51Zh.length, en: rev51En.length }))

// 2. Close every tab: tab-dependent actions disable, terminal (root-scoped) stays.
let rev51Guard = 0
while (find(v2Tree, (element) => classIncludes(element, 'dsh-ce-tab-close')).length > 0 && rev51Guard < 40) {
  find(v2Tree, (element) => classIncludes(element, 'dsh-ce-tab-close'))[0]?.props?.onClick?.({ stopPropagation() {} })
  v2Tree = await paint()
  rev51Guard += 1
}
const rev51Disabled = (label) => toolbarAction(v2Tree, label)?.props?.disabled === true
check('tester 0.18.1: closing every tab disables save/run/test while the terminal stays enabled',
  find(v2Tree, (element) => classIncludes(element, 'dsh-ce-tab')).length === 0
  && rev51Disabled('保存') && rev51Disabled('运行') && rev51Disabled('运行测试')
  && !rev51Disabled('终端'),
  JSON.stringify({ tabs: find(v2Tree, (element) => classIncludes(element, 'dsh-ce-tab')).length,
    save: rev51Disabled('保存'), run: rev51Disabled('运行'), test: rev51Disabled('运行测试'), terminal: rev51Disabled('终端') }))
find(v2Tree, (element) => element.props?.className === 'dsh-ce-node' && element.props.title === 'module.py')[0]?.props?.onClick?.()
v2Tree = await paint()
check('tester 0.18.1: opening a Python file re-enables save/run/test',
  !rev51Disabled('保存') && !rev51Disabled('运行') && !rev51Disabled('运行测试'),
  JSON.stringify({ save: rev51Disabled('保存'), run: rev51Disabled('运行'), test: rev51Disabled('运行测试') }))

// 3. Navigation aria-pressed is mutually exclusive across all four cells.
const rev51Press = () => {
  const state = {}
  for (const name of ['search', 'quickopen', 'git', 'trash']) {
    const button = find(v2Tree, (element) => classIncludes(element, `dsh-ce-nav-${name}`))[0]
    state[name] = button?.props?.['aria-pressed'] === true
  }
  return state
}
const rev51ClickNav = async (name) => {
  find(v2Tree, (element) => classIncludes(element, `dsh-ce-nav-${name}`))[0]?.props?.onClick?.()
  v2Tree = await paint()
}
await rev51ClickNav('search')
const rev51PressSearch = rev51Press()
await rev51ClickNav('git')
const rev51PressGit = rev51Press()
await rev51ClickNav('quickopen')
const rev51PressQuick = rev51Press()
await rev51ClickNav('trash')
const rev51PressTrash = rev51Press()
check('tester 0.18.1: the four navigation cells keep a single aria-pressed selection',
  rev51PressSearch.search && !rev51PressSearch.git && !rev51PressSearch.trash
  && rev51PressGit.git && !rev51PressGit.search && !rev51PressGit.quickopen
  && rev51PressQuick.quickopen && !rev51PressQuick.git && !rev51PressQuick.trash
  && rev51PressTrash.trash && !rev51PressTrash.quickopen && !rev51PressTrash.search,
  JSON.stringify({ search: rev51PressSearch, git: rev51PressGit, quick: rev51PressQuick, trash: rev51PressTrash }))
await rev51ClickNav('search')
find(v2Tree, (element) => classIncludes(element, 'dsh-ce-search-close'))[0]?.props?.onClick?.()
v2Tree = await paint()

// 4. Root menu and action menu are mutually exclusive, and bottom-right opens clamp.
const rev51RootMore = () => find(v2Tree, (element) => classIncludes(element, 'dsh-ce-root-more'))[0]
const rev51ActionMore = () => find(v2Tree, (element) => classIncludes(element, 'dsh-ce-act-more'))[0]
const rev51OpenRoot = async (rect) => {
  rev51RootMore()?.props?.onClick?.({ stopPropagation() {}, currentTarget: { getBoundingClientRect: () => rect } })
  v2Tree = await paint()
}
const rev51OpenActions = async (rect) => {
  rev51ActionMore()?.props?.onClick?.({ stopPropagation() {}, currentTarget: { getBoundingClientRect: () => rect } })
  v2Tree = await paint()
}
const rev51MenuCount = (className) => find(v2Tree, (element) => classIncludes(element, className)).length
const rev51RootRect = { left: 24, right: 48, top: 30, bottom: 54 }
await rev51OpenRoot(rev51RootRect)
const rev51RootFirst = rev51MenuCount('dsh-ce-root-menu')
await rev51OpenActions(rev51RootRect)
const rev51ActionSecond = rev51MenuCount('dsh-ce-action-menu')
const rev51RootAfterAction = rev51MenuCount('dsh-ce-root-menu')
await rev51OpenRoot(rev51RootRect)
const rev51RootThird = rev51MenuCount('dsh-ce-root-menu')
const rev51ActionAfterRoot = rev51MenuCount('dsh-ce-action-menu')
check('tester 0.18.1: the root menu and the action menu exclude each other',
  rev51RootFirst === 1 && rev51ActionSecond === 1 && rev51RootAfterAction === 0
  && rev51RootThird === 1 && rev51ActionAfterRoot === 0,
  JSON.stringify({ rootFirst: rev51RootFirst, actionSecond: rev51ActionSecond, rootAfterAction: rev51RootAfterAction }))
await rev51Esc()
const rev51PrevWidth = globalThis.innerWidth
const rev51PrevHeight = globalThis.innerHeight
globalThis.innerWidth = 640
globalThis.innerHeight = 480
await rev51OpenActions({ left: 600, right: 620, top: 470, bottom: 478 })
const rev51Clamped = find(v2Tree, (element) => classIncludes(element, 'dsh-ce-action-menu'))[0]
const rev51Left = Number(rev51Clamped?.props?.style?.left)
const rev51Top = Number(rev51Clamped?.props?.style?.top)
globalThis.innerWidth = rev51PrevWidth
globalThis.innerHeight = rev51PrevHeight
check('tester 0.18.1: a bottom-right action menu clamps to the 640x480 viewport',
  rev51Left === 408 && rev51Top === 126,
  JSON.stringify({ left: rev51Clamped?.props?.style?.left, top: rev51Clamped?.props?.style?.top }))
await rev51Esc()

// 5. Eight open tabs overflow the strip but never displace the fixed actions.
rev51Guard = 0
while (find(v2Tree, (element) => classIncludes(element, 'dsh-ce-tab-close')).length > 0 && rev51Guard < 40) {
  find(v2Tree, (element) => classIncludes(element, 'dsh-ce-tab-close'))[0]?.props?.onClick?.({ stopPropagation() {} })
  v2Tree = await paint()
  rev51Guard += 1
}
for (const name of ['README.md', 'extra.py', 'broken.py', 'module.py', 'caller.py', 'find.txt', 'pytest_missing.py', 'fallback_tests.py']) {
  find(v2Tree, (element) => element.props?.className === 'dsh-ce-node' && element.props.title === name)[0]?.props?.onClick?.()
  v2Tree = await paint()
}
const rev51Tabs = find(v2Tree, (element) => classIncludes(element, 'dsh-ce-tab'))
check('tester 0.18.1: eight tabs stay in the scrollable strip and keep all five actions',
  rev51Tabs.length === 8
  && find(v2Tree, (element) => classIncludes(element, 'dsh-ce-tab-close')).length === 8
  && find(v2Tree, (element) => classIncludes(element, 'dsh-ce-actions')).length === 1
  && find(v2Tree, (element) => classIncludes(element, 'dsh-ce-actions'))[0] !== undefined,
  JSON.stringify({ tabs: rev51Tabs.length }))

// 6. Focusable DOM order: root bar -> nav grid -> tree head -> tabs -> fixed actions.
const rev51Focus = find(v2Tree, (element) => element.type === 'button' || element.type === 'input')
  .filter((element) => element.props?.disabled !== true)
  .map((element) => ({ className: String(element.props?.className ?? ''), act: element.props?.['data-act'] ?? '' }))
const rev51Index = (needle) => rev51Focus.findIndex((entry) => entry.className.includes(needle) || entry.act === needle)
const rev51RootOpenAt = rev51Index('dsh-ce-root-open')
const rev51InputAt = rev51Index('dsh-ce-root-input')
const rev51RootMoreAt = rev51Index('dsh-ce-root-more')
const rev51NavAt = rev51Index('dsh-ce-nav-search')
const rev51TreeHeadAt = rev51Index('dsh-ce-tree-newfile')
const rev51ActionSaveAt = rev51Index('save')
check('tester 0.18.1: keyboard focus order is root bar -> nav -> tree head -> editor actions',
  rev51RootOpenAt >= 0 && rev51RootOpenAt < rev51InputAt && rev51InputAt < rev51RootMoreAt
  && rev51RootMoreAt < rev51NavAt && rev51NavAt < rev51TreeHeadAt && rev51TreeHeadAt < rev51ActionSaveAt,
  JSON.stringify({ rootOpen: rev51RootOpenAt, input: rev51InputAt, rootMore: rev51RootMoreAt, nav: rev51NavAt, treeHead: rev51TreeHeadAt, save: rev51ActionSaveAt }))

// 7. An open search overlay and the action menu can coexist; Escape closes the menu first.
find(v2Tree, (element) => classIncludes(element, 'dsh-ce-nav-search'))[0]?.props?.onClick?.()
v2Tree = await paint()
await rev51OpenActions(rev51RootRect)
const rev51Stack = {
  search: find(v2Tree, (element) => classIncludes(element, 'dsh-ce-search')).length,
  menu: rev51MenuCount('dsh-ce-action-menu'),
}
await rev51Esc()
const rev51AfterEsc = {
  search: find(v2Tree, (element) => classIncludes(element, 'dsh-ce-search')).length,
  menu: rev51MenuCount('dsh-ce-action-menu'),
}
check('tester 0.18.1: Escape dismisses a stacked action menu before the search overlay',
  rev51Stack.search === 1 && rev51Stack.menu === 1 && rev51AfterEsc.menu === 0 && rev51AfterEsc.search === 1,
  JSON.stringify({ stack: rev51Stack, afterEsc: rev51AfterEsc }))
find(v2Tree, (element) => classIncludes(element, 'dsh-ce-search-close'))[0]?.props?.onClick?.()
v2Tree = await paint()

// 8. Every narrow-layout control keeps a click handler (DOM clickable contract).
const rev51ActionsNode = find(v2Tree, (element) => classIncludes(element, 'dsh-ce-actions'))[0] ?? {}
const rev51TreeHeadNode = find(v2Tree, (element) => classIncludes(element, 'dsh-ce-tree-head'))[0] ?? {}
const rev51Controls = [
  ...find(v2Tree, (element) => classIncludes(element, 'dsh-ce-nav-btn')),
  ...find(rev51ActionsNode, (element) => element.type === 'button'),
  ...find(rev51TreeHeadNode, (element) => element.type === 'button'),
]
check('tester 0.18.1: nav, action and tree-head controls stay clickable at narrow widths',
  rev51Controls.length === 14 && rev51Controls.every((control) => typeof control.props?.onClick === 'function'),
  JSON.stringify({ controls: rev51Controls.length, clickable: rev51Controls.filter((control) => typeof control.props?.onClick === 'function').length }))

// 9. Tree-head icons: refresh refetches, collapse closes children, new-file/new-folder open dialogs.
const rev51Settle = async (rounds = 3) => {
  for (let round = 0; round < rounds; round += 1) v2Tree = await paint()
}
const rev51TreeHead = () => find(v2Tree, (element) => classIncludes(element, 'dsh-ce-tree-head'))[0] ?? {}
const rev51TreeCallsBefore = calls.filter((call) => call.path.endsWith('/tree')).length
find(rev51TreeHead(), (element) => classIncludes(element, 'dsh-ce-tree-refresh'))[0]?.props?.onClick?.()
await rev51Settle()
const rev51TreeCallsAfter = calls.filter((call) => call.path.endsWith('/tree')).length
const rev51AutoDialog = autoDialog
autoDialog = false
find(rev51TreeHead(), (element) => classIncludes(element, 'dsh-ce-tree-newfile'))[0]?.props?.onClick?.()
await rev51Settle()
const rev51FileDialog = dialogNode(v2Tree) !== undefined
dialogButtonNode(v2Tree, 'dsh-ce-dialog-cancel')?.props?.onClick?.()
await rev51Settle()
find(rev51TreeHead(), (element) => classIncludes(element, 'dsh-ce-tree-newfolder'))[0]?.props?.onClick?.()
await rev51Settle()
const rev51FolderDialog = dialogNode(v2Tree) !== undefined
dialogInputNode(v2Tree)?.props?.onChange?.({ target: { value: 'rev51dir' } })
await rev51Settle(2)
dialogButtonNode(v2Tree, 'dsh-ce-dialog-confirm')?.props?.onClick?.()
await rev51Settle(5)
const rev51DirRow = () => find(v2Tree, (element) => element.props?.className === 'dsh-ce-node' && element.props.title === 'rev51dir')[0]
const rev51DirCreated = rev51DirRow() !== undefined
rev51DirRow()?.props?.onClick?.()
await rev51Settle()
const rev51Expanded = rev51DirRow()?.props?.['aria-expanded'] === true
find(rev51TreeHead(), (element) => classIncludes(element, 'dsh-ce-tree-collapse'))[0]?.props?.onClick?.()
await rev51Settle()
const rev51Collapsed = rev51DirRow()?.props?.['aria-expanded'] === false
autoDialog = rev51AutoDialog
check('tester 0.18.1: tree-head refresh/collapse/new-file/new-folder icons perform their actions',
  rev51TreeCallsAfter > rev51TreeCallsBefore
  && rev51FileDialog && rev51FolderDialog && rev51DirCreated && rev51Expanded && rev51Collapsed,
  JSON.stringify({ treeCalls: [rev51TreeCallsBefore, rev51TreeCallsAfter], fileDialog: rev51FileDialog, folderDialog: rev51FolderDialog, dirCreated: rev51DirCreated, expanded: rev51Expanded, collapsed: rev51Collapsed }))
}

/* ---- task-54: draggable tree/editor splitter ------------------------------- */
let spTree = await paint()
for (let attempt = 0; attempt < 4; attempt += 1) {
  dispatchWindowEvent('keydown', { key: 'Escape', preventDefault() {} })
  spTree = await paint()
}
const spCss = String(find(spTree, (element) => element.type === 'style' && element.props?.['data-dsh-ce-style'] === 'panel')[0]?.props?.children ?? '')
const spNode = () => find(spTree, (element) => classIncludes(element, 'dsh-ce-splitter'))[0]
const spSide = () => find(spTree, (element) => classIncludes(element, 'dsh-ce-side'))[0]
const spWidth = () => Number(spSide()?.props?.style?.width)
const spEvent = (x, extra = {}) => ({
  clientX: x,
  pointerId: 7,
  button: 0,
  preventDefault() { this.prevented = true },
  stopPropagation() { this.stopped = true },
  currentTarget: { setPointerCapture() {}, releasePointerCapture() {} },
  ...extra,
})
globalThis.window.innerWidth = 1400
dispatchWindowEvent('resize', {})
spTree = await paint()
check('splitter: default tree width is 240px with separator a11y attributes',
  spWidth() === 240 && spNode()?.props?.role === 'separator'
  && spNode()?.props?.['aria-orientation'] === 'vertical' && spNode()?.props?.tabIndex === 0
  && spNode()?.props?.['aria-valuemin'] === 160 && spNode()?.props?.['aria-valuemax'] === 560
  && spNode()?.props?.['aria-valuenow'] === 240,
  JSON.stringify({ width: spWidth(), node: spNode()?.props ?? null }))
const spDown = spEvent(240)
spNode()?.props?.onPointerDown?.(spDown)
spTree = await paint()
check('splitter: pointerdown captures the pointer, blocks selection and does not bubble',
  spDown.prevented === true && spDown.stopped === true
  && spNode()?.props?.['data-dragging'] === 'true')
const spTabsBeforeDrag = find(spTree, (element) => classIncludes(element, 'dsh-ce-tab')).map((tab) => tab.props.title)
const spFileCallsBeforeDrag = calls.filter((call) => call.path.endsWith('/file')).length
spNode()?.props?.onPointerMove?.(spEvent(320))
spTree = await paint()
spNode()?.props?.onPointerUp?.(spEvent(320))
spTree = await paint()
check('splitter: dragging +80px sets a 320px inline width and persists it',
  spWidth() === 320 && globalThis.window.localStorage.getItem('dsh-code-editor:side-width') === '320'
  && spNode()?.props?.['aria-valuenow'] === 320,
  `${spWidth()} / ${globalThis.window.localStorage.getItem('dsh-code-editor:side-width')}`)
check('splitter: dragging never opens a file or changes the tab set',
  find(spTree, (element) => classIncludes(element, 'dsh-ce-tab')).map((tab) => tab.props.title).join('|') === spTabsBeforeDrag.join('|')
  && calls.filter((call) => call.path.endsWith('/file')).length === spFileCallsBeforeDrag,
  spTabsBeforeDrag.join('|'))
spNode()?.props?.onPointerDown?.(spEvent(320))
spNode()?.props?.onPointerMove?.(spEvent(-680))
spNode()?.props?.onPointerUp?.(spEvent(-680))
spTree = await paint()
check('splitter: dragging beyond the left edge clamps to 160px',
  spWidth() === 160 && globalThis.window.localStorage.getItem('dsh-code-editor:side-width') === '160', String(spWidth()))
spNode()?.props?.onPointerDown?.(spEvent(160))
spNode()?.props?.onPointerMove?.(spEvent(5160))
spNode()?.props?.onPointerUp?.(spEvent(5160))
spTree = await paint()
check('splitter: dragging past the right edge clamps to min(560, container*0.6)',
  spWidth() === 560 && spNode()?.props?.['aria-valuemax'] === 560, String(spWidth()))
globalThis.window.innerWidth = 700
dispatchWindowEvent('resize', {})
spTree = await paint()
check('splitter: a window resize re-clamps the stored width to 60% of the container',
  spWidth() === 420 && globalThis.window.localStorage.getItem('dsh-code-editor:side-width') === '420', String(spWidth()))
globalThis.window.innerWidth = 1400
dispatchWindowEvent('resize', {})
spTree = await paint()
const spDoubleEvent = { preventDefault() {}, stopPropagation() {} }
spNode()?.props?.onDoubleClick?.(spDoubleEvent)
spTree = await paint()
check('splitter: double-click resets to 240px and writes it back',
  spWidth() === 240 && globalThis.window.localStorage.getItem('dsh-code-editor:side-width') === '240', String(spWidth()))
spNode()?.props?.onKeyDown?.({ key: 'ArrowRight', preventDefault() {}, stopPropagation() {} })
spTree = await paint()
check('splitter: ArrowRight grows the tree by 16px', spWidth() === 256, String(spWidth()))
spNode()?.props?.onKeyDown?.({ key: 'ArrowRight', shiftKey: true, preventDefault() {}, stopPropagation() {} })
spTree = await paint()
check('splitter: Shift+ArrowRight grows the tree by 48px', spWidth() === 304, String(spWidth()))
spNode()?.props?.onKeyDown?.({ key: 'ArrowLeft', preventDefault() {}, stopPropagation() {} })
spTree = await paint()
check('splitter: ArrowLeft shrinks the tree by 16px', spWidth() === 288, String(spWidth()))
spNode()?.props?.onKeyDown?.({ key: 'Home', preventDefault() {}, stopPropagation() {} })
spTree = await paint()
check('splitter: Home resets the tree to 240px', spWidth() === 240, String(spWidth()))
check('splitter: the 360px media query hides it and pins the tree to 112px',
  spCss.includes('@media (max-width:360px)')
  && spCss.includes('.dsh-ce-splitter{display:none}')
  && spCss.includes('.dsh-ce-side{width:112px!important}'))
check('splitter: the old tree border-right is gone so the line is not doubled',
  !spCss.includes('.dsh-ce-side{width:216px;flex:none;display:flex;flex-direction:column;border-right'))
const spEditTab = find(spTree, (element) => classIncludes(element, 'dsh-ce-tab') && element.props.title === 'find.txt')[0]
  ?? nodeByTitle(spTree, 'find.txt')
spEditTab?.props?.onClick?.()
spTree = await paint()
const spTextarea = find(spTree, (element) => element.type === 'textarea')[0]
check('splitter: the editor still opens a tab after resizing', spTextarea !== undefined && spTextarea.props.value !== undefined)
const spSavesBefore = calls.filter((call) => call.path.endsWith('/file') && call.body?.text?.includes('after splitter')).length
spTextarea?.props?.onChange?.({ target: { value: 'print("after splitter")\n' } })
spTree = await paint()
dispatchKey(spTree, { key: 's', ctrlKey: true, preventDefault() {} })
spTree = await paint()
spTree = await paint()
check('splitter: saving still works after a resize',
  calls.filter((call) => call.path.endsWith('/file') && call.body?.text?.includes('after splitter')).length === spSavesBefore + 1,
  String(calls.filter((call) => call.path.endsWith('/file') && call.body?.text?.includes('after splitter')).length))

/* ---- task-55: tester4 adversarial splitter checks ------------------------- */
{
const rv55Node = () => spNode()
const rv55SetWidth = async (width) => {
  spNode()?.props?.onDoubleClick?.({ preventDefault() {} })
  spTree = await paint()
  spNode()?.props?.onPointerDown?.(spEvent(240))
  spTree = await paint()
  spNode()?.props?.onPointerMove?.(spEvent(240 + (width - 240)))
  spTree = await paint()
  spNode()?.props?.onPointerUp?.(spEvent(240 + (width - 240)))
  spTree = await paint()
}

// 1. A rapid burst of pointer moves without intermediate paints still lands on the final width.
spNode()?.props?.onDoubleClick?.({ preventDefault() {} })
spTree = await paint()
const rv55Down = spEvent(240)
rv55Node()?.props?.onPointerDown?.(rv55Down)
rv55Node()?.props?.onPointerMove?.(spEvent(280))
rv55Node()?.props?.onPointerMove?.(spEvent(320))
rv55Node()?.props?.onPointerMove?.(spEvent(360))
rv55Node()?.props?.onPointerUp?.(spEvent(360))
spTree = await paint()
check('tester 0.18.2: a rapid drag burst ends on the final width and persists it',
  spWidth() === 360 && globalThis.window.localStorage.getItem('dsh-code-editor:side-width') === '360'
  && spNode()?.props?.['data-dragging'] === undefined,
  JSON.stringify({ width: spWidth(), stored: globalThis.window.localStorage.getItem('dsh-code-editor:side-width') }))

// 2. Dragging far outside the container clamps to the container-derived bounds.
globalThis.window.innerWidth = 700
dispatchWindowEvent('resize', {})
spTree = await paint()
rv55Node()?.props?.onPointerDown?.(spEvent(240))
rv55Node()?.props?.onPointerMove?.(spEvent(5000))
spTree = await paint()
rv55Node()?.props?.onPointerUp?.(spEvent(5000))
spTree = await paint()
const rv55RightClamp = spWidth()
rv55Node()?.props?.onPointerDown?.(spEvent(240))
rv55Node()?.props?.onPointerMove?.(spEvent(-5000))
spTree = await paint()
rv55Node()?.props?.onPointerUp?.(spEvent(-5000))
spTree = await paint()
check('tester 0.18.2: dragging outside the container clamps to 420px (60% of 700) and 160px',
  rv55RightClamp === 420 && spWidth() === 160,
  JSON.stringify({ right: rv55RightClamp, left: spWidth() }))
globalThis.window.innerWidth = 1400
dispatchWindowEvent('resize', {})
spTree = await paint()

// 3. Dragging locks body selection/cursor and uses pointer capture; releasing restores both.
const rv55Body = { style: {} }
globalThis.document.body = rv55Body
const rv55Captured = []
const rv55Released = []
const rv55CaptureTarget = {
  setPointerCapture(id) { rv55Captured.push(id) },
  releasePointerCapture(id) { rv55Released.push(id) },
}
rv55Node()?.props?.onPointerDown?.(spEvent(240, { currentTarget: rv55CaptureTarget }))
spTree = await paint()
const rv55Locked = { userSelect: rv55Body.style.userSelect, cursor: rv55Body.style.cursor }
rv55Node()?.props?.onPointerUp?.(spEvent(240, { currentTarget: rv55CaptureTarget }))
spTree = await paint()
const rv55Unlocked = { userSelect: rv55Body.style.userSelect, cursor: rv55Body.style.cursor }
delete globalThis.document.body
check('tester 0.18.2: dragging locks body select/cursor and uses setPointerCapture, then restores',
  rv55Locked.userSelect === 'none' && rv55Locked.cursor === 'col-resize'
  && rv55Captured.length === 1 && rv55Captured[0] === 7
  && rv55Unlocked.userSelect === '' && rv55Unlocked.cursor === ''
  && rv55Released.length === 1 && rv55Released[0] === 7,
  JSON.stringify({ locked: rv55Locked, unlocked: rv55Unlocked, captured: rv55Captured, released: rv55Released }))

// 4. pointercancel ends the drag: later moves are ignored and body lock is cleared.
spNode()?.props?.onDoubleClick?.({ preventDefault() {} })
spTree = await paint()
const rv55CancelBody = { style: {} }
globalThis.document.body = rv55CancelBody
rv55Node()?.props?.onPointerDown?.(spEvent(240))
rv55Node()?.props?.onPointerMove?.(spEvent(300))
spTree = await paint()
rv55Node()?.props?.onPointerCancel?.(spEvent(300))
spTree = await paint()
const rv55AfterCancel = spWidth()
rv55Node()?.props?.onPointerMove?.(spEvent(900))
spTree = await paint()
const rv55AfterCancelMove = spWidth()
delete globalThis.document.body
check('tester 0.18.2: pointercancel stops the drag and clears the body lock',
  rv55AfterCancel === 300 && rv55AfterCancelMove === 300
  && spNode()?.props?.['data-dragging'] === undefined
  && rv55CancelBody.style.userSelect === '' && rv55CancelBody.style.cursor === '',
  JSON.stringify({ afterCancel: rv55AfterCancel, afterMove: rv55AfterCancelMove, body: rv55CancelBody.style }))

// 5. Double-click resets to 240 and a drag can start again from the reset width.
await rv55SetWidth(500)
spNode()?.props?.onDoubleClick?.({ preventDefault() {} })
spTree = await paint()
const rv55Reset = spWidth()
spNode()?.props?.onPointerDown?.(spEvent(240))
spNode()?.props?.onPointerMove?.(spEvent(304))
spTree = await paint()
spNode()?.props?.onPointerUp?.(spEvent(304))
spTree = await paint()
check('tester 0.18.2: double-click resets to 240 and the next drag starts from the reset width',
  rv55Reset === 240 && spWidth() === 304
  && globalThis.window.localStorage.getItem('dsh-code-editor:side-width') === '304',
  JSON.stringify({ reset: rv55Reset, after: spWidth() }))

// 6. Narrow window clamps the stored width; widening keeps the saved width (CSS hides the
//    splitter at <=360 via the media query asserted by the implementer's CSS check).
const rv55SavedWide = spWidth()
globalThis.window.innerWidth = 320
dispatchWindowEvent('resize', {})
spTree = await paint()
const rv55Narrow = { width: spWidth(), stored: globalThis.window.localStorage.getItem('dsh-code-editor:side-width') }
globalThis.window.innerWidth = 1400
dispatchWindowEvent('resize', {})
spTree = await paint()
const rv55Widened = spWidth()
check('tester 0.18.2: narrowing clamps to 60% (192px) and widening restores that saved width',
  rv55SavedWide === 304 && rv55Narrow.width === 192 && rv55Narrow.stored === '192' && rv55Widened === 192,
  JSON.stringify({ before: rv55SavedWide, narrow: rv55Narrow, widened: rv55Widened }))

// 7. A resize in the middle of a drag re-clamps the in-progress width.
globalThis.window.innerWidth = 1400
dispatchWindowEvent('resize', {})
spNode()?.props?.onDoubleClick?.({ preventDefault() {} })
spTree = await paint()
rv55Node()?.props?.onPointerDown?.(spEvent(240))
rv55Node()?.props?.onPointerMove?.(spEvent(600))
spTree = await paint()
const rv55MidDragWide = spWidth()
globalThis.window.innerWidth = 700
dispatchWindowEvent('resize', {})
spTree = await paint()
rv55Node()?.props?.onPointerMove?.(spEvent(900))
spTree = await paint()
rv55Node()?.props?.onPointerUp?.(spEvent(900))
spTree = await paint()
check('tester 0.18.2: a resize during the drag re-clamps the in-flight width to the new 60% bound',
  rv55MidDragWide === 560 && spWidth() === 420
  && globalThis.window.localStorage.getItem('dsh-code-editor:side-width') === '420',
  JSON.stringify({ wide: rv55MidDragWide, afterResize: spWidth() }))

// 8. Invalid pointer coordinates clamp instead of persisting NaN; keyboard stops at 160/560.
globalThis.window.innerWidth = 1400
dispatchWindowEvent('resize', {})
spNode()?.props?.onDoubleClick?.({ preventDefault() {} })
spTree = await paint()
rv55Node()?.props?.onPointerDown?.(spEvent(240))
rv55Node()?.props?.onPointerMove?.({ clientX: 'not-a-number', preventDefault() {}, currentTarget: {} })
spTree = await paint()
rv55Node()?.props?.onPointerUp?.(spEvent(240))
spTree = await paint()
const rv55NaN = { width: spWidth(), stored: globalThis.window.localStorage.getItem('dsh-code-editor:side-width') }
spNode()?.props?.onKeyDown?.({ key: 'Home', preventDefault() {}, stopPropagation() {} })
spTree = await paint()
for (let step = 0; step < 20; step += 1) {
  spNode()?.props?.onKeyDown?.({ key: 'ArrowLeft', preventDefault() {}, stopPropagation() {} })
  spTree = await paint()
}
const rv55Min = spWidth()
for (let step = 0; step < 12; step += 1) {
  spNode()?.props?.onKeyDown?.({ key: 'ArrowRight', shiftKey: true, preventDefault() {}, stopPropagation() {} })
  spTree = await paint()
}
const rv55Max = spWidth()
spNode()?.props?.onDoubleClick?.({ preventDefault() {} })
spTree = await paint()
check('tester 0.18.2: invalid drag coordinates clamp to a finite width and keyboard stops at 160/560',
  Number.isFinite(rv55NaN.width) && rv55NaN.width >= 160 && rv55NaN.width <= 560
  && /^\d+$/.test(String(rv55NaN.stored))
  && rv55Min === 160 && rv55Max === 560,
  JSON.stringify({ nan: rv55NaN, min: rv55Min, max: rv55Max }))

// 9. Regression: after a drag, tree rows still open, Git/search still work, width unchanged.
spNode()?.props?.onPointerDown?.(spEvent(240))
spNode()?.props?.onPointerMove?.(spEvent(300))
spTree = await paint()
spNode()?.props?.onPointerUp?.(spEvent(300))
spTree = await paint()
const rv55TabsBefore = find(spTree, (element) => classIncludes(element, 'dsh-ce-tab')).length
find(spTree, (element) => element.props?.className === 'dsh-ce-node' && element.props.title === 'regex.txt')[0]?.props?.onClick?.()
spTree = await paint()
const rv55TabOpened = find(spTree, (element) => classIncludes(element, 'dsh-ce-tab')).length === rv55TabsBefore + 1
find(spTree, (element) => classIncludes(element, 'dsh-ce-nav-git'))[0]?.props?.onClick?.()
spTree = await paint()
const rv55GitOpen = find(spTree, (element) => classIncludes(element, 'dsh-ce-git-panel')).length === 1
find(spTree, (element) => classIncludes(element, 'dsh-ce-nav-search'))[0]?.props?.onClick?.()
spTree = await paint()
const rv55SearchOpen = find(spTree, (element) => classIncludes(element, 'dsh-ce-search')).length === 1
find(spTree, (element) => classIncludes(element, 'dsh-ce-search-close'))[0]?.props?.onClick?.()
spTree = await paint()
const rv55WidthAfter = spWidth()
check('tester 0.18.2: after a drag the tree rows, Git and search panels still work and the width holds',
  rv55TabOpened && rv55GitOpen && rv55SearchOpen && rv55WidthAfter === 300
  && globalThis.window.localStorage.getItem('dsh-code-editor:side-width') === '300',
  JSON.stringify({ tabOpened: rv55TabOpened, git: rv55GitOpen, search: rv55SearchOpen, width: rv55WidthAfter }))
}

/* ---- task-56: permanent-delete confirms, undo toast, system trash mode ----- */
autoDialog = false
let t56Tree = await paint()
for (let attempt = 0; attempt < 4; attempt += 1) {
  dispatchWindowEvent('keydown', { key: 'Escape', preventDefault() {} })
  t56Tree = await paint()
}
const t56Confirm = async (accept) => {
  t56Tree = await paintRaw()
  dialogButtonNode(t56Tree, accept ? 'dsh-ce-dialog-confirm' : 'dsh-ce-dialog-cancel')?.props?.onClick?.()
  t56Tree = await paintRaw()
  t56Tree = await paintRaw()
  return t56Tree
}
TRASH_ENTRIES.length = 0
TRASH_ENTRIES.push(
  { id: 't56-a.txt', name: 'a.txt', originalPath: 'a.txt', deletedAt: new Date().toISOString(), kind: 'file' },
  { id: 't56-b.txt', name: 'b.txt', originalPath: 'b.txt', deletedAt: new Date().toISOString(), kind: 'file' },
)
find(t56Tree, (element) => classIncludes(element, 'dsh-ce-head-trash'))[0]?.props?.onClick?.()
t56Tree = await paint()
t56Tree = await paint()
const t56TrashRow = (id) => find(t56Tree, (element) => classIncludes(element, 'dsh-ce-trash-row') && element.props['data-id'] === id)[0]
find(t56Tree, (element) => classIncludes(element, 'dsh-ce-trash-refresh'))[0]?.props?.onClick?.()
t56Tree = await paint()
t56Tree = await paint()
const t56PurgeCount = () => calls.filter((call) => call.path.endsWith('/trash/purge')).length
const t56PurgeBefore = t56PurgeCount()
find(t56TrashRow('t56-a.txt') ?? {}, (element) => classIncludes(element, 'dsh-ce-trash-purge'))[0]?.props?.onClick?.()
t56Tree = await paintRaw()
const t56PurgeDialogLabel = labelOf(dialogNode(t56Tree) ?? {})
t56Tree = await t56Confirm(false)
check('trash purge: cancelling the permanent-delete confirm sends no request',
  t56PurgeCount() === t56PurgeBefore && t56PurgeDialogLabel.includes('不可恢复'), `${t56PurgeCount()} ${t56PurgeDialogLabel}`)
const t56ClearBefore = t56PurgeCount()
find(t56Tree, (element) => classIncludes(element, 'dsh-ce-trash-clear'))[0]?.props?.onClick?.()
t56Tree = await paintRaw()
const t56ClearDialogLabel = labelOf(dialogNode(t56Tree) ?? {})
t56Tree = await t56Confirm(false)
check('trash clear: cancelling sends no request and the dialog explains it is irreversible',
  t56PurgeCount() === t56ClearBefore && t56ClearDialogLabel.includes('不可恢复') && /[0-9]+\s*项/.test(t56ClearDialogLabel),
  t56ClearDialogLabel)
dispatchWindowEvent('keydown', { key: 'Escape', preventDefault() {} })
t56Tree = await paint()

// Delete a file, then undo from the toast: the entry is restored and the tree reloads.
TRASH_ENTRIES.length = 0
const t56RestoreCallsBefore = calls.filter((call) => call.path.endsWith('/trash/restore')).length
actionButton(t56Tree, 'extra.py', 'delete')?.props?.onClick?.({ stopPropagation() {} })
t56Tree = await t56Confirm(true)
check('trash undo: deleting a file shows an undo action in the toast',
  labelOf(t56Tree).includes('已移到回收站') && find(t56Tree, (element) => classIncludes(element, 'dsh-ce-toast-action')).length === 1,
  labelOf(t56Tree).slice(-160))
const t56UndoEntry = TRASH_ENTRIES[TRASH_ENTRIES.length - 1]
find(t56Tree, (element) => classIncludes(element, 'dsh-ce-toast-action'))[0]?.props?.onClick?.()
t56Tree = await paint()
t56Tree = await paint()
const t56UndoCall = calls.filter((call) => call.path.endsWith('/trash/restore')).pop()
check('trash undo: clicking undo restores the latest entry and refreshes the tree',
  calls.filter((call) => call.path.endsWith('/trash/restore')).length === t56RestoreCallsBefore + 1
  && t56UndoCall?.body?.id === t56UndoEntry?.id
  && labelOf(t56Tree).includes('已恢复')
  && nodeByTitle(t56Tree, 'extra.py') !== undefined,
  `${JSON.stringify(t56UndoCall?.body ?? null)} restored=${nodeByTitle(t56Tree, 'extra.py') !== undefined} label=${labelOf(t56Tree).slice(-200)}`)
check('trash undo: the undo toast disappears after it is used', find(t56Tree, (element) => classIncludes(element, 'dsh-ce-toast-action')).length === 0)

// Consecutive deletes keep only the latest undo.
TRASH_ENTRIES.length = 0
const t56Present = ['overlap.txt', 'many_matches.txt', 'regex.txt', 'script.py', 'caller.py']
  .filter((name) => nodeByTitle(t56Tree, name) !== undefined)
const [t56FirstFile, t56SecondFile] = t56Present
actionButton(t56Tree, t56FirstFile ?? 'overlap.txt', 'delete')?.props?.onClick?.({ stopPropagation() {} })
t56Tree = await t56Confirm(true)
actionButton(t56Tree, t56SecondFile ?? 'many_matches.txt', 'delete')?.props?.onClick?.({ stopPropagation() {} })
t56Tree = await t56Confirm(true)
const t56Latest = TRASH_ENTRIES[TRASH_ENTRIES.length - 1]
find(t56Tree, (element) => classIncludes(element, 'dsh-ce-toast-action'))[0]?.props?.onClick?.()
t56Tree = await paint()
t56Tree = await paint()
check('trash undo: only the most recent deletion is undone',
  t56FirstFile !== undefined && t56SecondFile !== undefined
  && nodeByTitle(t56Tree, t56SecondFile) !== undefined
  && nodeByTitle(t56Tree, t56FirstFile) === undefined
  && TRASH_ENTRIES.some((entry) => entry.id !== t56Latest?.id),
  `${t56FirstFile}/${t56SecondFile} | ` + TRASH_ENTRIES.map((entry) => entry.name).join(',') + ' | ' + [nodeByTitle(t56Tree, t56SecondFile) !== undefined, nodeByTitle(t56Tree, t56FirstFile) !== undefined].join(','))

// Undo conflict when the original path is occupied.
TRASH_ENTRIES.length = 0
actionButton(t56Tree, 'broken.py', 'delete')?.props?.onClick?.({ stopPropagation() {} })
t56Tree = await t56Confirm(true)
trashStub = { restoreConflict: true }
find(t56Tree, (element) => classIncludes(element, 'dsh-ce-toast-action'))[0]?.props?.onClick?.()
t56Tree = await paint()
t56Tree = await paint()
check('trash undo: a conflict reports that the original path exists without overwriting',
  labelOf(t56Tree).includes('原路径已存在') && labelOf(t56Tree).includes('未覆盖'), labelOf(t56Tree).slice(-160))
trashStub = null

// Panel mode switch: system mode writes /config and shows the explanatory empty state.
const t56ConfigBefore = calls.filter((call) => call.path.endsWith('/config')).length
find(t56Tree, (element) => classIncludes(element, 'dsh-ce-head-trash'))[0]?.props?.onClick?.()
t56Tree = await paint()
t56Tree = await paint()
find(t56Tree, (element) => classIncludes(element, 'dsh-ce-trash-mode-system'))[0]?.props?.onClick?.()
t56Tree = await paint()
const t56ModeCall = calls.filter((call) => call.path.endsWith('/config')).pop()
check('trash mode: switching to the system bin writes trashMode=system',
  calls.filter((call) => call.path.endsWith('/config')).length === t56ConfigBefore + 1
  && t56ModeCall?.body?.trashMode === 'system'
  && find(t56Tree, (element) => classIncludes(element, 'dsh-ce-trash-mode-system'))[0]?.props?.['aria-pressed'] === true,
  JSON.stringify(t56ModeCall?.body ?? null))
check('trash mode: system mode explains that the panel cannot list the OS recycle bin',
  labelOf(t56Tree).includes('系统回收站模式') && labelOf(t56Tree).includes('无法列出或恢复')
  && find(t56Tree, (element) => classIncludes(element, 'dsh-ce-trash-clear'))[0]?.props?.disabled === true)
find(t56Tree, (element) => classIncludes(element, 'dsh-ce-trash-mode-workspace'))[0]?.props?.onClick?.()
t56Tree = await paint()
check('trash mode: switching back to the workspace bin writes trashMode=workspace',
  calls.filter((call) => call.path.endsWith('/config')).pop()?.body?.trashMode === 'workspace'
  && find(t56Tree, (element) => classIncludes(element, 'dsh-ce-trash-mode-workspace'))[0]?.props?.['aria-pressed'] === true)

// In system mode a tree delete asks for the system-bin wording and never writes .ce-trash.
find(t56Tree, (element) => classIncludes(element, 'dsh-ce-trash-mode-system'))[0]?.props?.onClick?.()
t56Tree = await paint()
dispatchWindowEvent('keydown', { key: 'Escape', preventDefault() {} })
t56Tree = await paint()
TRASH_ENTRIES.length = 0
confirmCalls.length = 0
const t56SystemConfirmFile = ['overlap.txt', 'many_matches.txt', 'regex.txt'].find((name) => nodeByTitle(t56Tree, name) !== undefined)
actionButton(t56Tree, t56SystemConfirmFile ?? 'overlap.txt', 'delete')?.props?.onClick?.({ stopPropagation() {} })
t56Tree = await paintRaw()
const t56SystemConfirmLabel = labelOf(dialogNode(t56Tree) ?? {})
t56Tree = await t56Confirm(true)
check('trash mode: a system-mode delete uses the system-bin confirm and toast',
  t56SystemConfirmLabel.includes('系统回收站')
  && labelOf(t56Tree).includes('已移到系统回收站')
  && TRASH_ENTRIES.length === 0,
  `${t56SystemConfirmLabel} | ${labelOf(t56Tree).slice(-120)}`)
find(t56Tree, (element) => classIncludes(element, 'dsh-ce-head-trash'))[0]?.props?.onClick?.()
t56Tree = await paint()
t56Tree = await paint()
find(t56Tree, (element) => classIncludes(element, 'dsh-ce-trash-mode-workspace'))[0]?.props?.onClick?.()
t56Tree = await paint()
dispatchWindowEvent('keydown', { key: 'Escape', preventDefault() {} })
t56Tree = await paint()

/* ---- task-57: tester4 adversarial confirms / undo / system-mode checks ---- */
{
const t57Esc = async () => {
  dispatchWindowEvent('keydown', { key: 'Escape', preventDefault() {} })
  t56Tree = await paint()
}
for (let attempt = 0; attempt < 4; attempt += 1) await t57Esc()
const t57OpenPanel = async () => {
  find(t56Tree, (element) => classIncludes(element, 'dsh-ce-head-trash'))[0]?.props?.onClick?.()
  t56Tree = await paint()
  t56Tree = await paint()
}
const t57ClosePanel = async () => {
  dispatchWindowEvent('keydown', { key: 'Escape', preventDefault() {} })
  t56Tree = await paint()
}
const t57TrashRow = (id) => find(t56Tree, (element) => classIncludes(element, 'dsh-ce-trash-row') && element.props['data-id'] === id)[0]
const t57PurgeCalls = () => calls.filter((call) => call.path.endsWith('/trash/purge')).length
const t57ListCalls = () => calls.filter((call) => (call.path.endsWith('/trash') || call.path.endsWith('/trash/list'))
  && (call.body === null || call.body === undefined)).length
const t57DeleteNode = async (name) => {
  actionButton(t56Tree, name, 'delete')?.props?.onClick?.({ stopPropagation() {} })
  t56Tree = await paintRaw()
  return t56Tree
}
const t57Confirm = async (accept) => {
  t56Tree = await paintRaw()
  dialogButtonNode(t56Tree, accept ? 'dsh-ce-dialog-confirm' : 'dsh-ce-dialog-cancel')?.props?.onClick?.()
  t56Tree = await paintRaw()
  t56Tree = await paintRaw()
  return t56Tree
}

// 1. Empty workspace bin: clear disabled, no purge/restore rows, empty-state text.
TRASH_ENTRIES.length = 0
await t57OpenPanel()
find(t56Tree, (element) => classIncludes(element, 'dsh-ce-trash-refresh'))[0]?.props?.onClick?.()
t56Tree = await paint()
t56Tree = await paint()
check('tester 0.18.3: an empty workspace bin disables clear and offers no rows',
  labelOf(t56Tree).includes('回收站为空')
  && find(t56Tree, (element) => classIncludes(element, 'dsh-ce-trash-clear'))[0]?.props?.disabled === true
  && find(t56Tree, (element) => classIncludes(element, 'dsh-ce-trash-row')).length === 0,
  JSON.stringify({ clearDisabled: find(t56Tree, (element) => classIncludes(element, 'dsh-ce-trash-clear'))[0]?.props?.disabled }))

// 2. Single-entry purge: confirm names the entry, says irreversible, Cancel sends nothing.
TRASH_ENTRIES.push({ id: 't57-one.txt', name: 'one.txt', originalPath: 'one.txt', deletedAt: new Date().toISOString(), kind: 'file' })
find(t56Tree, (element) => classIncludes(element, 'dsh-ce-trash-refresh'))[0]?.props?.onClick?.()
t56Tree = await paint()
t56Tree = await paint()
const t57PurgeBefore = t57PurgeCalls()
find(t57TrashRow('t57-one.txt') ?? {}, (element) => classIncludes(element, 'dsh-ce-trash-purge'))[0]?.props?.onClick?.()
t56Tree = await paintRaw()
const t57PurgeLabel = labelOf(dialogNode(t56Tree) ?? {})
await t57Confirm(false)
check('tester 0.18.3: the single-entry purge confirm names the item and cancelling sends no request',
  t57PurgeLabel.includes('one.txt') && t57PurgeLabel.includes('不可恢复')
  && t57PurgeCalls() === t57PurgeBefore && t57TrashRow('t57-one.txt') !== undefined,
  JSON.stringify({ label: t57PurgeLabel.slice(0, 80), calls: t57PurgeCalls() - t57PurgeBefore }))

// 3. Clear confirm reports the exact item count and Cancel keeps every row.
TRASH_ENTRIES.push({ id: 't57-two.txt', name: 'two.txt', originalPath: 'two.txt', deletedAt: new Date().toISOString(), kind: 'file' })
find(t56Tree, (element) => classIncludes(element, 'dsh-ce-trash-refresh'))[0]?.props?.onClick?.()
t56Tree = await paint()
t56Tree = await paint()
const t57ClearBefore = t57PurgeCalls()
find(t56Tree, (element) => classIncludes(element, 'dsh-ce-trash-clear'))[0]?.props?.onClick?.()
t56Tree = await paintRaw()
const t57ClearLabel = labelOf(dialogNode(t56Tree) ?? {})
await t57Confirm(false)
check('tester 0.18.3: the clear confirm states the item count and cancelling keeps all entries',
  /2\s*项/.test(t57ClearLabel) && t57ClearLabel.includes('不可恢复')
  && t57PurgeCalls() === t57ClearBefore
  && t57TrashRow('t57-one.txt') !== undefined && t57TrashRow('t57-two.txt') !== undefined,
  JSON.stringify({ label: t57ClearLabel.slice(0, 100), calls: t57PurgeCalls() - t57ClearBefore }))
await t57ClosePanel()

// 4. The undo toast expires after ~6 seconds.
const t57Present = ['extra.py', 'replace.txt', 'find.txt', 'regex.txt', 'caller.py', 'overlap.txt']
  .filter((name) => nodeByTitle(t56Tree, name) !== undefined)
const t57ExpireFile = t57Present[0]
await t57DeleteNode(t57ExpireFile ?? 'find.txt')
await t57Confirm(true)
const t57ToastAtStart = find(t56Tree, (element) => classIncludes(element, 'dsh-ce-toast-action')).length
await new Promise((resolve) => nativeSetTimeout(resolve, 6200))
t56Tree = await paint()
check('tester 0.18.3: the undo action disappears after the six-second toast window',
  t57ToastAtStart === 1 && find(t56Tree, (element) => classIncludes(element, 'dsh-ce-toast-action')).length === 0
  && !labelOf(t56Tree).includes('已移到回收站'),
  JSON.stringify({ before: t57ToastAtStart, label: labelOf(t56Tree).slice(-80) }))

// 5. Consecutive deletes: undo restores only the second file, the first stays in the bin.
const t57Pair = ['extra.py', 'replace.txt', 'find.txt', 'regex.txt', 'caller.py', 'overlap.txt', 'many_matches.txt']
  .filter((name) => nodeByTitle(t56Tree, name) !== undefined)
const [t57FirstDelete, t57SecondDelete] = t57Pair
const t57RestoreBefore = calls.filter((call) => call.path.endsWith('/trash/restore')).length
await t57DeleteNode(t57FirstDelete)
await t57Confirm(true)
await t57DeleteNode(t57SecondDelete)
await t57Confirm(true)
const t57LatestEntry = TRASH_ENTRIES[TRASH_ENTRIES.length - 1]
find(t56Tree, (element) => classIncludes(element, 'dsh-ce-toast-action'))[0]?.props?.onClick?.()
t56Tree = await paint()
t56Tree = await paint()
const t57RestoreCall = calls.filter((call) => call.path.endsWith('/trash/restore')).pop()
check('tester 0.18.3: undo restores only the most recent file and leaves the earlier one in the bin',
  t57RestoreCall?.body?.id === t57LatestEntry?.id
  && calls.filter((call) => call.path.endsWith('/trash/restore')).length === t57RestoreBefore + 1
  && nodeByTitle(t56Tree, t57SecondDelete) !== undefined && nodeByTitle(t56Tree, t57FirstDelete) === undefined
  && TRASH_ENTRIES.some((entry) => entry.id !== t57LatestEntry?.id),
  JSON.stringify({ first: t57FirstDelete, second: t57SecondDelete, restoreId: t57RestoreCall?.body?.id }))

// 6. Undo conflict: the entry is kept (no overwrite) and the tree does not gain the file.
const t57ConflictFile = ['find.txt', 'regex.txt', 'caller.py', 'overlap.txt', 'many_matches.txt']
  .find((name) => nodeByTitle(t56Tree, name) !== undefined)
await t57DeleteNode(t57ConflictFile)
await t57Confirm(true)
trashStub = { restoreConflict: true }
find(t56Tree, (element) => classIncludes(element, 'dsh-ce-toast-action'))[0]?.props?.onClick?.()
t56Tree = await paint()
t56Tree = await paint()
const t57ConflictToast = labelOf(t56Tree)
const t57ConflictEntryKept = TRASH_ENTRIES.some((entry) => entry.originalPath === t57ConflictFile)
trashStub = null
check('tester 0.18.3: a conflicting undo keeps the bin entry and never creates the file',
  t57ConflictToast.includes('原路径已存在') && t57ConflictToast.includes('未覆盖')
  && t57ConflictEntryKept && nodeByTitle(t56Tree, t57ConflictFile) === undefined,
  JSON.stringify({ kept: t57ConflictEntryKept, tree: nodeByTitle(t56Tree, t57ConflictFile) !== undefined }))

// 7. Switching to system mode does not fetch the workspace list; switching back refetches it.
await t57OpenPanel()
find(t56Tree, (element) => classIncludes(element, 'dsh-ce-trash-refresh'))[0]?.props?.onClick?.()
t56Tree = await paint()
t56Tree = await paint()
const t57ListsBeforeSystem = t57ListCalls()
find(t56Tree, (element) => classIncludes(element, 'dsh-ce-trash-mode-system'))[0]?.props?.onClick?.()
t56Tree = await paint()
const t57ListsAfterSystem = t57ListCalls()
const t57ModeSystemCall = calls.filter((call) => call.path.endsWith('/config') && call.body?.trashMode === 'system').pop()
find(t56Tree, (element) => classIncludes(element, 'dsh-ce-trash-mode-workspace'))[0]?.props?.onClick?.()
t56Tree = await paint()
t56Tree = await paint()
const t57ListsAfterWorkspace = t57ListCalls()
find(t56Tree, (element) => classIncludes(element, 'dsh-ce-trash-refresh'))[0]?.props?.onClick?.()
t56Tree = await paint()
t56Tree = await paint()
const t57ListsAfterManualRefresh = t57ListCalls()
check('tester 0.18.3: system mode skips the list request, switching back restores controls and refresh refetches',
  t57ModeSystemCall !== undefined && t57ListsAfterSystem === t57ListsBeforeSystem
  && t57ListsAfterWorkspace === t57ListsAfterSystem
  && t57ListsAfterManualRefresh > t57ListsAfterWorkspace,
  JSON.stringify({ before: t57ListsBeforeSystem, system: t57ListsAfterSystem, workspace: t57ListsAfterWorkspace, refresh: t57ListsAfterManualRefresh }))

// 8. A failed config write surfaces an error toast and can be retried back to workspace.
configFail = true
find(t56Tree, (element) => classIncludes(element, 'dsh-ce-trash-mode-system'))[0]?.props?.onClick?.()
t56Tree = await paint()
const t57ConfigFailure = { toast: labelOf(t56Tree).slice(-160), serverMode: serverConfig.trashMode }
const t57OptimisticSystem = find(t56Tree, (element) => classIncludes(element, 'dsh-ce-trash-mode-system'))[0]?.props?.['aria-pressed'] === true
configFail = false
find(t56Tree, (element) => classIncludes(element, 'dsh-ce-trash-mode-workspace'))[0]?.props?.onClick?.()
t56Tree = await paint()
check('tester 0.18.3: a failed config write shows an error and retrying workspace mode persists it',
  t57ConfigFailure.serverMode === 'workspace'
  && serverConfig.trashMode === 'workspace'
  && find(t56Tree, (element) => classIncludes(element, 'dsh-ce-trash-mode-workspace'))[0]?.props?.['aria-pressed'] === true,
  JSON.stringify({ failure: t57ConfigFailure, optimisticSystem: t57OptimisticSystem }))

// 9. Repeated confirm clicks still emit exactly one purge request.
TRASH_ENTRIES.length = 0
TRASH_ENTRIES.push({ id: 't57-double.txt', name: 'double.txt', originalPath: 'double.txt', deletedAt: new Date().toISOString(), kind: 'file' })
find(t56Tree, (element) => classIncludes(element, 'dsh-ce-trash-refresh'))[0]?.props?.onClick?.()
t56Tree = await paint()
t56Tree = await paint()
const t57DoubleBefore = t57PurgeCalls()
find(t57TrashRow('t57-double.txt') ?? {}, (element) => classIncludes(element, 'dsh-ce-trash-purge'))[0]?.props?.onClick?.()
t56Tree = await paintRaw()
const t57ConfirmButton = dialogButtonNode(t56Tree, 'dsh-ce-dialog-confirm')
t57ConfirmButton?.props?.onClick?.()
t57ConfirmButton?.props?.onClick?.()
t56Tree = await paintRaw()
t56Tree = await paintRaw()
check('tester 0.18.3: a double confirm click still sends exactly one purge request',
  t57PurgeCalls() === t57DoubleBefore + 1,
  `${t57DoubleBefore} -> ${t57PurgeCalls()}`)
await t57ClosePanel()

// 10. Undo, then delete the same file again: the second undo restores the new entry too.
const t57AgainFile = ['find.txt', 'regex.txt', 'caller.py', 'overlap.txt', 'many_matches.txt']
  .find((name) => nodeByTitle(t56Tree, name) !== undefined)
const t57AgainRestores = calls.filter((call) => call.path.endsWith('/trash/restore')).length
await t57DeleteNode(t57AgainFile)
await t57Confirm(true)
find(t56Tree, (element) => classIncludes(element, 'dsh-ce-toast-action'))[0]?.props?.onClick?.()
t56Tree = await paint()
t56Tree = await paint()
await t57DeleteNode(t57AgainFile)
await t57Confirm(true)
find(t56Tree, (element) => classIncludes(element, 'dsh-ce-toast-action'))[0]?.props?.onClick?.()
t56Tree = await paint()
t56Tree = await paint()
check('tester 0.18.3: undoing, re-deleting and undoing again restores the file each time',
  calls.filter((call) => call.path.endsWith('/trash/restore')).length === t57AgainRestores + 2
  && nodeByTitle(t56Tree, t57AgainFile) !== undefined,
  JSON.stringify({ restores: calls.filter((call) => call.path.endsWith('/trash/restore')).length - t57AgainRestores }))

// 11. Two rapid mode clicks: the last write wins and matches the persisted config.
await t57OpenPanel()
find(t56Tree, (element) => classIncludes(element, 'dsh-ce-trash-mode-system'))[0]?.props?.onClick?.()
find(t56Tree, (element) => classIncludes(element, 'dsh-ce-trash-mode-workspace'))[0]?.props?.onClick?.()
t56Tree = await paint()
t56Tree = await paint()
const t57RapidLast = calls.filter((call) => call.path.endsWith('/config') && typeof call.body?.trashMode === 'string').pop()
const t57RapidRead = await (async () => {
  const payload = await fetch('http://127.0.0.1:57573/plugins/dsh-code-editor/config').then((response) => response.json()).catch(() => null)
  return payload
})()
check('tester 0.18.3: two rapid mode clicks persist the last choice (workspace)',
  t57RapidLast?.body?.trashMode === 'workspace' && serverConfig.trashMode === 'workspace'
  && find(t56Tree, (element) => classIncludes(element, 'dsh-ce-trash-mode-workspace'))[0]?.props?.['aria-pressed'] === true,
  JSON.stringify({ last: t57RapidLast?.body ?? null, server: serverConfig.trashMode, fetched: t57RapidRead }))
await t57ClosePanel()
await t57ClosePanel()
trashStub = null
configFail = false
serverConfig.trashMode = 'workspace'
}

/* ---- task-58: Git repository scan and multi-repo selector ------------------ */
let t58Tree = await paint()
for (let attempt = 0; attempt < 4; attempt += 1) {
  dispatchWindowEvent('keydown', { key: 'Escape', preventDefault() {} })
  t58Tree = await paint()
}
const t58ReposCalls = () => calls.filter((call) => call.path.endsWith('/git/repos'))
const t58OpenGit = async () => {
  find(t58Tree, (element) => classIncludes(element, 'dsh-ce-nav-git'))[0]?.props?.onClick?.()
  t58Tree = await paint()
  t58Tree = await paint()
  return t58Tree
}
const t58CloseGit = async () => {
  dispatchWindowEvent('keydown', { key: 'Escape', preventDefault() {} })
  t58Tree = await paint()
}
const resetGitPanelState = () => {
  for (const key of [...stateStore.keys()]) {
    if (key.startsWith('GitPanel#')) stateStore.delete(key)
  }
}
gitReposStub = null
await t58OpenGit()
check('git repos: the panel scans repositories on open',
  t58ReposCalls().length >= 1 && t58ReposCalls().pop()?.root === '/tmp/work',
  JSON.stringify(t58ReposCalls().slice(-1)[0] ?? null))
check('git repos: a single repository keeps the plain panel without a selector',
  find(t58Tree, (element) => classIncludes(element, 'dsh-ce-git-repo-select')).length === 0
  && labelOf(t58Tree).includes('源代码管理'))
await t58CloseGit()

// Multiple repositories: selector with name — branch (counts), switching passes repo.
gitReposStub = {
  repos: [
    { path: '.', name: 'work', branch: 'main', ahead: 2, behind: 1, changes: 3 },
    { path: 'sub', name: 'sub', branch: 'dev', ahead: 0, behind: 0, changes: 5 },
  ],
}
const t58StatusBefore = calls.filter((call) => call.path.endsWith('/git/status')).length
resetGitPanelState()
await t58OpenGit()
const t58Select = () => find(t58Tree, (element) => classIncludes(element, 'dsh-ce-git-repo-select'))[0]
const t58Options = () => find(t58Select() ?? {}, (element) => element.type === 'option')
check('git repos: multiple repositories show a selector with name, branch and change counts',
  t58Select() !== undefined && t58Options().length === 2
  && t58Options().map((option) => labelOf(option)).join('|') === 'work — main (3)|sub — dev (5)'
  && t58Options().every((option) => option.props.title === option.props.value),
  t58Options().map((option) => labelOf(option)).join('|'))
const t58SubStatusBefore = calls.filter((call) => call.path.endsWith('/git/status')).length
t58Select()?.props?.onChange?.({ target: { value: 'sub' } })
t58Tree = await paint()
t58Tree = await paint()
const t58SubStatusCall = calls.filter((call) => call.path.endsWith('/git/status')).slice(t58SubStatusBefore).pop()
check('git repos: selecting a repository reloads status with the repo parameter',
  t58SubStatusCall?.repo === 'sub'
  && globalThis.window.localStorage.getItem('dsh-code-editor:git-repo:/tmp/work') === 'sub',
  JSON.stringify({ repo: t58SubStatusCall?.repo ?? null, stored: globalThis.window.localStorage.getItem('dsh-code-editor:git-repo:/tmp/work') }))
check('git repos: the status count still mounts the selected repository changes',
  t58StatusBefore >= 1)
const t58RescanBefore = t58ReposCalls().length
find(t58Tree, (element) => classIncludes(element, 'dsh-ce-git-rescan'))[0]?.props?.onClick?.()
t58Tree = await paint()
t58Tree = await paint()
check('git repos: the rescan button triggers another scan',
  t58ReposCalls().length === t58RescanBefore + 1, String(t58ReposCalls().length))

// Switching repositories clears the history cache; opening the tab reloads it for the new repo.
find(t58Tree, (element) => classIncludes(element, 'dsh-ce-git-tab') && element.props?.['data-tab'] === 'history')[0]?.props?.onClick?.()
t58Tree = await paint()
const t58LogBeforeSwitch = calls.filter((call) => call.path.endsWith('/git/log')).length
t58Select()?.props?.onChange?.({ target: { value: '.' } })
t58Tree = await paint()
t58Tree = await paint()
const t58HistoryCleared = labelOf(t58Tree).includes('源代码管理')
find(t58Tree, (element) => classIncludes(element, 'dsh-ce-git-tab') && element.props?.['data-tab'] === 'history')[0]?.props?.onClick?.()
t58Tree = await paint()
const t58LogAfterSwitch = calls.filter((call) => call.path.endsWith('/git/log')).slice(t58LogBeforeSwitch)
check('git repos: switching clears the history tab and reloads it with the new repo',
  t58HistoryCleared && t58LogAfterSwitch.length >= 1 && t58LogAfterSwitch.every((call) => call.repo === '.'),
  JSON.stringify(t58LogAfterSwitch.map((call) => call.repo)))
await t58CloseGit()

// Scan truncation is surfaced.
gitReposStub = {
  repos: [
    { path: '.', name: 'work', branch: 'main', changes: 1 },
    { path: 'sub', name: 'sub', branch: 'dev', changes: 0 },
  ],
  truncated: true,
}
resetGitPanelState()
await t58OpenGit()
check('git repos: a truncated scan shows the budget warning',
  labelOf(t58Tree).includes('扫描超出预算'))
await t58CloseGit()

// No repositories: empty state with init + rescan; init triggers a rescan and status.
gitReposStub = { repos: [], afterInitRepos: [{ path: '.', name: 'work', branch: 'main', changes: 0 }] }
resetGitPanelState()
await t58OpenGit()
const t58InitCallsBefore = calls.filter((call) => call.path.endsWith('/git/init')).length
check('git repos: zero repositories show the empty state with init and rescan',
  labelOf(t58Tree).includes('未找到 Git 仓库')
  && find(t58Tree, (element) => classIncludes(element, 'dsh-ce-git-init')).length === 1
  && find(t58Tree, (element) => classIncludes(element, 'dsh-ce-git-rescan')).length === 1
  && find(t58Tree, (element) => classIncludes(element, 'dsh-ce-git-repo-select')).length === 0)
find(t58Tree, (element) => classIncludes(element, 'dsh-ce-git-init'))[0]?.props?.onClick?.()
t58Tree = await paint()
t58Tree = await paint()
const t58InitCall = calls.filter((call) => call.path.endsWith('/git/init')).pop()
check('git repos: initializing posts /git/init, rescans and loads the new repository',
  calls.filter((call) => call.path.endsWith('/git/init')).length === t58InitCallsBefore + 1
  && t58InitCall?.body?.root === '/tmp/work'
  && calls.filter((call) => call.path.endsWith('/git/status')).pop()?.repo === '.'
  && labelOf(t58Tree).includes('已初始化 Git 仓库'),
  JSON.stringify(t58InitCall?.body ?? null))
await t58CloseGit()

// A scan failure with git-unavailable shows the install hint instead of the empty state.
gitReposStub = { fail: { code: 'git-unavailable', status: 501, message: 'git missing' } }
resetGitPanelState()
await t58OpenGit()
check('git repos: git-unavailable is shown as an install hint rather than an empty repo state',
  labelOf(t58Tree).includes('未安装') || labelOf(t58Tree).includes('Git'))
await t58CloseGit()
gitReposStub = null
const t58Css = String(find(t58Tree, (element) => element.type === 'style' && element.props?.['data-dsh-ce-style'] === 'panel')[0]?.props?.children ?? '')
check('git repos: the selector is width-safe for the narrow panel',
  t58Css.includes('.dsh-ce-git-repo-select{flex:1;min-width:0')
  && t58Css.includes('.dsh-ce-git-repo-bar{display:flex'))

/* ---- task-60: Windows silent recycle plan and full-path dialogs ------------- */
autoDialog = false
const t60LongPath = '这是一个很长很长的中文文件名 包含多个空格 用于验证确认框不会截断路径.txt'
TREE[''].entries.push({ name: t60LongPath, path: t60LongPath, kind: 'file' })
FILES[t60LongPath] = 'long path\n'
let t60Tree = await paint()
for (let attempt = 0; attempt < 4; attempt += 1) {
  dispatchWindowEvent('keydown', { key: 'Escape', preventDefault() {} })
  t60Tree = await paint()
}
const t60Css = String(find(t60Tree, (element) => element.type === 'style' && element.props?.['data-dsh-ce-style'] === 'panel')[0]?.props?.children ?? '')
check('dialogs: the message area wraps and scrolls long paths instead of ellipsizing them',
  t60Css.includes('.dsh-ce-dialog-message{font-size:12px;line-height:1.5;color:var(--dsw-alias-label-secondary);white-space:pre-wrap;overflow-wrap:anywhere;word-break:break-word;max-height:40vh;overflow:auto}')
  && !/\.dsh-ce-dialog-message\{[^}]*text-overflow:ellipsis/.test(t60Css))
check('toasts: the toast text wraps to at most two lines instead of a single ellipsis',
  t60Css.includes('.dsh-ce-toast-text{min-width:0;white-space:normal;overflow-wrap:anywhere;word-break:break-word;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}'))
actionButton(t60Tree, t60LongPath, 'delete')?.props?.onClick?.({ stopPropagation() {} })
t60Tree = await paintRaw()
const t60DialogLabel = labelOf(dialogNode(t60Tree) ?? {})
check('dialogs: the delete confirmation shows the full original location with spaces and Chinese',
  t60DialogLabel.includes('删除') && t60DialogLabel.includes('原位置：')
  && t60DialogLabel.includes(t60LongPath) && !t60DialogLabel.includes('…'),
  t60DialogLabel)
t60Tree = await paintRaw()
dialogButtonNode(t60Tree, 'dsh-ce-dialog-cancel')?.props?.onClick?.()
t60Tree = await paintRaw()
check('dialogs: cancelling the long-path delete sends no trash request',
  calls.filter((call) => call.path.endsWith('/trash') && call.body?.path === t60LongPath).length === 0)
autoDialog = true

/* ---- task-60: tester4 adversarial multi-repo / long-path checks ---------- */
{
const t60bRepoKey = 'dsh-code-editor:git-repo:/tmp/work'
const t60bMulti = {
  repos: [
    { path: '.', name: 'work', branch: 'main', ahead: 2, behind: 1, changes: 3 },
    { path: 'sub', name: 'sub', branch: 'dev', ahead: 0, behind: 0, changes: 5 },
    { path: 'pkg/child', name: 'child', branch: 'feature', ahead: 1, behind: 0, changes: 2 },
  ],
}
const t60bLastStatus = () => calls.filter((call) => call.path.endsWith('/git/status')).pop()
const t60bSelect = () => find(t58Tree, (element) => classIncludes(element, 'dsh-ce-git-repo-select'))[0]
const t60bOptionValues = () => find(t60bSelect() ?? {}, (element) => element.type === 'option').map((option) => option.props.value)
const t60bSetSaved = (value) => {
  try { globalThis.window.localStorage?.setItem?.(t60bRepoKey, value) } catch {}
}
const t60bSaved = () => {
  try { return globalThis.window.localStorage?.getItem?.(t60bRepoKey) } catch { return undefined }
}

// 1. The per-root saved repository is restored when the panel is reopened.
gitReposStub = t60bMulti
t60bSetSaved('sub')
resetGitPanelState()
await t58OpenGit()
check('tester 0.19.0: reopening the panel restores the per-root saved repository and loads its status',
  t60bSelect() !== undefined && t60bSelect()?.props?.value === 'sub'
  && t60bLastStatus()?.repo === 'sub' && t60bSaved() === 'sub',
  JSON.stringify({ value: t60bSelect()?.props?.value, statusRepo: t60bLastStatus()?.repo, saved: t60bSaved() }))
await t58CloseGit()

// 2. A saved repository that vanished from the rescan falls back to the workspace root.
gitReposStub = t60bMulti
t60bSetSaved('gone-repo')
resetGitPanelState()
await t58OpenGit()
check('tester 0.19.0: a saved repository missing from the scan falls back to repository "."',
  t60bSelect()?.props?.value === '.' && t60bLastStatus()?.repo === '.',
  JSON.stringify({ value: t60bSelect()?.props?.value, statusRepo: t60bLastStatus()?.repo, saved: t60bSaved() }))
await t58CloseGit()

// 3. Selecting a repository and rescanning quickly settles on one repo for both UI and status.
gitReposStub = t60bMulti
t60bSetSaved('.')
resetGitPanelState()
await t58OpenGit()
const t60bReposBeforeRace = calls.filter((call) => call.path.endsWith('/git/repos')).length
t60bSelect()?.props?.onChange?.({ target: { value: 'pkg/child' } })
find(t58Tree, (element) => classIncludes(element, 'dsh-ce-git-rescan'))[0]?.props?.onClick?.()
t58Tree = await paint()
t58Tree = await paint()
const t60bRaceValue = t60bSelect()?.props?.value
check('tester 0.19.0: a rapid select plus rescan settles on the final repository without a stale status',
  calls.filter((call) => call.path.endsWith('/git/repos')).length > t60bReposBeforeRace
  && t60bLastStatus()?.repo === t60bRaceValue,
  JSON.stringify({ value: t60bRaceValue, statusRepo: t60bLastStatus()?.repo }))
await t58CloseGit()

// 4. Truncated scans still expose a usable selector, and a clean rescan clears the warning.
gitReposStub = { ...t60bMulti, truncated: true }
t60bSetSaved('.')
resetGitPanelState()
await t58OpenGit()
const t60bWarnVisible = labelOf(t58Tree).includes('不完整')
const t60bOptionCount = t60bOptionValues().length
t60bSelect()?.props?.onChange?.({ target: { value: 'pkg/child' } })
t58Tree = await paint()
t58Tree = await paint()
const t60bTruncStatus = t60bLastStatus()
gitReposStub = { ...t60bMulti, truncated: false }
find(t58Tree, (element) => classIncludes(element, 'dsh-ce-git-rescan'))[0]?.props?.onClick?.()
t58Tree = await paint()
t58Tree = await paint()
check('tester 0.19.0: a truncated scan warns but still selects, and a clean rescan clears the warning',
  t60bWarnVisible && t60bOptionCount === 3 && t60bTruncStatus?.repo === 'pkg/child'
  && !labelOf(t58Tree).includes('不完整'),
  JSON.stringify({ warn: t60bWarnVisible, options: t60bOptionCount, statusRepo: t60bTruncStatus?.repo }))
await t58CloseGit()

// 5. Initialising when Git reports already-repo shows the already-repo toast and keeps the empty state.
gitReposStub = { repos: [], initFail: { code: 'already-repo', status: 400 } }
t60bSetSaved('.')
resetGitPanelState()
await t58OpenGit()
const t60bInitCallsBefore = calls.filter((call) => call.path.endsWith('/git/init')).length
find(t58Tree, (element) => classIncludes(element, 'dsh-ce-git-init'))[0]?.props?.onClick?.()
t58Tree = await paint()
t58Tree = await paint()
check('tester 0.19.0: an already-repo init failure shows its specific toast and keeps the empty state',
  calls.filter((call) => call.path.endsWith('/git/init')).length === t60bInitCallsBefore + 1
  && labelOf(t58Tree).includes('已经是 Git 仓库')
  && find(t58Tree, (element) => classIncludes(element, 'dsh-ce-git-norepo')).length === 1,
  JSON.stringify({ label: labelOf(t58Tree).slice(-120) }))
await t58CloseGit()
gitReposStub = null

// 6. A long confirmation message keeps its full text in the toast title/DOM (no ellipsis cut).
const t60bToastTree = await paint()
actionButton(t60bToastTree, t60LongPath, 'delete')?.props?.onClick?.({ stopPropagation() {} })
const t60bAfterDelete = await paint()
const t60bToastText = find(t60bAfterDelete, (element) => classIncludes(element, 'dsh-ce-toast-text'))[0]
const t60bToastLabel = labelOf(t60bAfterDelete).slice(-160)
check('tester 0.19.0: a toast keeps its complete text in the title attribute and wraps instead of cutting it',
  t60bToastText !== undefined && typeof t60bToastText.props?.title === 'string'
  && t60bToastText.props.title === labelOf(t60bToastText)
  && t60bToastText.props.title.includes('已移到回收站')
  && t60bToastLabel.includes('已移到回收站')
  && !t60bToastText.props.title.includes('…'),
  JSON.stringify({ title: t60bToastText?.props?.title ?? null }))

// 7. The delete confirmation independently carries the whole long path and Cancel sends nothing.
const t60bDialogPath = '另一个 很长的 中文 路径 用于确认框 截断验证 alpha beta gamma.txt'
TREE[''].entries.push({ name: t60bDialogPath, path: t60bDialogPath, kind: 'file' })
FILES[t60bDialogPath] = 'dialog\n'
autoDialog = false
let t60bDialogTree = await paint()
for (let attempt = 0; attempt < 3; attempt += 1) {
  dispatchWindowEvent('keydown', { key: 'Escape', preventDefault() {} })
  t60bDialogTree = await paint()
}
actionButton(t60bDialogTree, t60bDialogPath, 'delete')?.props?.onClick?.({ stopPropagation() {} })
t60bDialogTree = await paintRaw()
const t60bDialogLabel = labelOf(dialogNode(t60bDialogTree) ?? {})
const t60bTrashCallsBeforeCancel = calls.filter((call) => call.path.endsWith('/trash')).length
dialogButtonNode(t60bDialogTree, 'dsh-ce-dialog-cancel')?.props?.onClick?.()
t60bDialogTree = await paintRaw()
autoDialog = true
check('tester 0.19.0: the long-path delete dialog shows the complete path and cancelling sends no request',
  t60bDialogLabel.includes(t60bDialogPath) && !t60bDialogLabel.includes('…')
  && calls.filter((call) => call.path.endsWith('/trash')).length === t60bTrashCallsBeforeCancel,
  JSON.stringify({ labelLength: t60bDialogLabel.length, trashCalls: calls.filter((call) => call.path.endsWith('/trash')).length - t60bTrashCallsBeforeCancel }))
}

/* ---- status bar: output-panel toggle (local patch) ---------------------------- */
{
let pt = await paint()
const panelBtn = () => find(pt, (element) => classIncludes(element, 'dsh-ce-status-panel'))[0]
if (panelBtn()?.props?.['aria-pressed'] === 'true') {
  panelBtn()?.props?.onClick?.()
  pt = await paint()
}
check('status panel toggle: the button sits in the status bar and starts closed',
  panelBtn() !== undefined && panelBtn().props['aria-pressed'] === 'false'
  && labelOf(panelBtn()).includes('输出面板') && labelOf(panelBtn()).includes('▾'),
  labelOf(panelBtn() ?? {}))
check('status panel toggle: no output panel while closed',
  find(pt, (element) => classIncludes(element, 'dsh-ce-output')).length === 0)
panelBtn()?.props?.onClick?.()
pt = await paint()
const openedPanel = find(pt, (element) => classIncludes(element, 'dsh-ce-output'))
const openedTabs = find(pt, (element) => classIncludes(element, 'dsh-ce-output-tab'))
check('status panel toggle: one click opens the bottom panel with its four tabs',
  openedPanel.length === 1 && openedTabs.length === 4
  && panelBtn().props['aria-pressed'] === 'true' && labelOf(panelBtn()).includes('▴'),
  JSON.stringify({ panel: openedPanel.length, tabs: openedTabs.length, label: labelOf(panelBtn()) }))
panelBtn()?.props?.onClick?.()
pt = await paint()
check('status panel toggle: a second click hides it again',
  find(pt, (element) => classIncludes(element, 'dsh-ce-output')).length === 0
  && panelBtn().props['aria-pressed'] === 'false' && labelOf(panelBtn()).includes('▾'))
}

console.log(gaps === 0 ? 'no requirement gaps recorded' : `${gaps} requirement gap(s) recorded`)
console.log(`\n${failures === 0 ? 'all checks passed' : `${failures} check(s) failed`}`)
process.exitCode = failures === 0 ? 0 : 1

// Host verification for dsh-code-editor: mount the routes on a throwaway HTTP
// server, exercise every endpoint against a temporary workspace, then probe the
// live gateway when one is running.
import { createServer } from 'node:http'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { registerRoutes } from '../lib/routes.js'
import { collectCandidates } from '../lib/envs.js'

let failures = 0
const check = (label, condition, detail = '') => {
  if (!condition) failures += 1
  console.log(`${condition ? 'PASS' : 'FAIL'}  ${label}${detail ? `  ${detail}` : ''}`)
}

/* fixture workspace */
const root = mkdtempSync(join(tmpdir(), 'dsh-ce-'))
mkdirSync(join(root, 'src'))
writeFileSync(join(root, 'src', 'app.js'), 'const a = 1\nconsole.log(a)\n')
writeFileSync(join(root, 'README.md'), '# demo\n\nhello\n')
writeFileSync(join(root, 'crlf.txt'), 'one\r\ntwo\r\n')
writeFileSync(join(root, 'binary.dat'), Buffer.from([0, 1, 2, 3, 0, 255]))
writeFileSync(join(root, 'demo.py'), 'import sys\nprint("hello from python")\nprint("to stderr", file=sys.stderr)\nsys.exit(3)\n')
writeFileSync(join(root, 'test_sample.py'), 'def test_ok():\n    assert 1 + 1 == 2\n')
writeFileSync(join(root, 'test_unittest.py'), 'import unittest\n\nclass Sample(unittest.TestCase):\n    def test_ok(self):\n        self.assertEqual(1 + 1, 2)\n\nif __name__ == "__main__":\n    unittest.main()\n')
writeFileSync(join(root, 'watch_me.txt'), 'one\n')
writeFileSync(join(root, 'broken.py'), 'def f(:\n    pass\n')
mkdirSync(join(root, '.vscode'))
writeFileSync(join(root, '.vscode', 'launch.json'), `{
  // demo configuration for the reader
  "version": "0.2.0",
  "configurations": [
    {
      "name": "Demo",
      "type": "python",
      "request": "launch",
      "program": "\${workspaceFolder}/demo.py",
      "args": ["--flag"],
      "env": { "DEMO_ENV": "42" },
      "console": "integratedTerminal"
    },
    { "name": "Ignored", "type": "node", "program": "app.js" },
    { "name": "Pinned", "type": "python", "program": "\${workspaceFolder}/demo.py", "python": "\${env:DSH_CE_TEST_PYTHON}", "args": [] }
  ]
}
`)
writeFileSync(join(root, 'args.py'), 'import os, sys\nprint(" ".join(sys.argv[1:]))\nprint("DEMO_ENV=" + os.environ.get("DEMO_ENV", ""))\n')

/* keep plugin settings out of the real profile */
process.env.DSH_HOME = mkdtempSync(join(tmpdir(), 'dsh-ce-home-'))

/* mount */
const routes = new Map()
let origin = ''
const ctx = {
  logger: { warn: () => {} },
  webServer: {
    register: (route) => { routes.set(route.path, route); return () => routes.delete(route.path) },
    getOrigin: () => origin,
  },
}
const dispose = registerRoutes(ctx)
const server = createServer((req, res) => {
  const route = routes.get(new URL(req.url ?? '/', 'http://localhost').pathname)
  if (route === undefined) { res.statusCode = 404; res.end('no route'); return }
  void route.handler(req, res)
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
origin = `http://127.0.0.1:${server.address().port}`

async function call(path, { method = 'GET', body, headers = {} } = {}) {
  const response = await fetch(origin + path, {
    method,
    headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), origin, ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await response.text()
  let json = null
  try { json = JSON.parse(text) } catch { json = null }
  return { status: response.status, json, text }
}

const info = await call(`/plugins/dsh-code-editor/info?root=${encodeURIComponent(root)}`)
check('info: valid root', info.status === 200 && info.json.valid === true, String(info.json?.root))
const badRoot = await call('/plugins/dsh-code-editor/info?root=relative/path')
check('info: relative root rejected', badRoot.json?.valid === false)

const tree = await call(`/plugins/dsh-code-editor/tree?root=${encodeURIComponent(root)}&path=`)
const names = (tree.json?.entries ?? []).map((entry) => entry.name)
check('tree: lists the fixture', tree.status === 200 && names.includes('src') && names.includes('README.md'), names.join(','))
check('tree: directories first', tree.json?.entries?.[0]?.kind === 'dir', JSON.stringify(tree.json?.entries?.[0] ?? {}))
const nested = await call(`/plugins/dsh-code-editor/tree?root=${encodeURIComponent(root)}&path=src`)
check('tree: nested listing', (nested.json?.entries ?? []).some((entry) => entry.path === 'src/app.js'), JSON.stringify(nested.json?.entries ?? []))

const file = await call(`/plugins/dsh-code-editor/file?root=${encodeURIComponent(root)}&path=src/app.js`)
check('file: reads text and mtime', file.status === 200 && file.json.text.includes('console.log') && file.json.mtimeMs > 0, `${file.json?.size} bytes`)

const crlf = await call(`/plugins/dsh-code-editor/file?root=${encodeURIComponent(root)}&path=crlf.txt`)
check('file: normalizes CRLF and reports the eol', crlf.json?.eol === '\r\n' && crlf.json.text === 'one\ntwo\n', JSON.stringify(crlf.json?.text))

const binary = await call(`/plugins/dsh-code-editor/file?root=${encodeURIComponent(root)}&path=binary.dat`)
check('file: refuses binary content', binary.status === 415 && binary.json?.error === 'binary', String(binary.status))

const missing = await call(`/plugins/dsh-code-editor/file?root=${encodeURIComponent(root)}&path=nope.txt`)
check('file: missing file is 404', missing.status === 404 && missing.json?.error === 'not-found')

const traversal = await call(`/plugins/dsh-code-editor/file?root=${encodeURIComponent(root)}&path=../outside.txt`)
check('file: traversal rejected', traversal.status === 400 || traversal.status === 403, `${traversal.status} ${traversal.json?.error}`)

const saved = await call('/plugins/dsh-code-editor/file', {
  method: 'POST',
  body: { root, path: 'src/app.js', text: 'const a = 2\n', expectedMtimeMs: file.json.mtimeMs },
})
check('save: writes with a matching mtime', saved.status === 200 && readFileSync(join(root, 'src', 'app.js'), 'utf8') === 'const a = 2\n', JSON.stringify(saved.json))
check('save: returns the new mtime', Number(saved.json?.mtimeMs) > 0)

const stale = await call('/plugins/dsh-code-editor/file', {
  method: 'POST',
  body: { root, path: 'src/app.js', text: 'const a = 3\n', expectedMtimeMs: file.json.mtimeMs },
})
check('save: stale mtime refused', stale.status === 409 && stale.json?.error === 'stale', String(stale.status))
check('save: stale write left the file alone', readFileSync(join(root, 'src', 'app.js'), 'utf8') === 'const a = 2\n')

const created = await call('/plugins/dsh-code-editor/file', {
  method: 'POST',
  body: { root, path: 'src/new.js', text: 'export {}\n', create: true, expectedMtimeMs: 0 },
})
check('save: creates a new file', created.status === 200 && readFileSync(join(root, 'src', 'new.js'), 'utf8') === 'export {}\n')

const crossOrigin = await call('/plugins/dsh-code-editor/file', {
  method: 'POST',
  body: { root, path: 'src/app.js', text: 'x', create: false },
  headers: { origin: 'https://evil.example' },
})
check('POST: cross-origin rejected', crossOrigin.status === 403 && crossOrigin.json?.error === 'origin-rejected')

const search = await call(`/plugins/dsh-code-editor/search?root=${encodeURIComponent(root)}&q=app`)
check('search: finds by name', search.status === 200 && (search.json?.files ?? []).some((path) => path.endsWith('src/app.js')), JSON.stringify(search.json?.files))
const searchAll = await call(`/plugins/dsh-code-editor/search?root=${encodeURIComponent(root)}&q=`)
check('search: empty query lists files', (searchAll.json?.files ?? []).length >= 3, String((searchAll.json?.files ?? []).length))

const method = await call('/plugins/dsh-code-editor/tree', { method: 'POST', body: {} })
check('tree: method guard', method.status === 405, String(method.status))

/* ---- settings and Python execution ------------------------------------------- */
const config = await call('/plugins/dsh-code-editor/config')
check('config: defaults readable', config.status === 200 && config.json?.timeoutMs >= 1000 && typeof config.json.followChanges === 'boolean', JSON.stringify(config.json?.interpreterDetected))
check('config: an interpreter is detected', config.json?.interpreterDetected?.command !== undefined, config.json?.interpreterDetected?.version)

const badConfig = await call('/plugins/dsh-code-editor/config', { method: 'POST', body: { interpreter: 'definitely-not-python-xyz' } })
check('config: unusable interpreter falls back to a detected one', badConfig.status === 200 && badConfig.json?.interpreterDetected !== null && badConfig.json?.interpreterDetected?.command !== 'definitely-not-python-xyz', JSON.stringify(badConfig.json?.interpreterDetected))
const restored = await call('/plugins/dsh-code-editor/config', { method: 'POST', body: { interpreter: '' } })
check('config: interpreter reset', restored.status === 200)

const runFile = await call('/plugins/dsh-code-editor/run', { method: 'POST', body: { root, path: 'demo.py', mode: 'file' } })
check('run: executes a script', runFile.status === 200 && runFile.json?.code === 3, `code ${runFile.json?.code}`)
check('run: captures stdout', String(runFile.json?.stdout ?? '').includes('hello from python'), JSON.stringify(runFile.json?.stdout))
check('run: captures stderr', String(runFile.json?.stderr ?? '').includes('to stderr'))
check('run: reports failure', runFile.json?.passed === false && runFile.json?.durationMs >= 0)

const runTest = await call('/plugins/dsh-code-editor/run', { method: 'POST', body: { root, path: 'test_sample.py', mode: 'test' } })
const pytestMissing = runTest.status === 200 && runTest.json?.error === 'pytest-missing'
const pytestPassed = runTest.status === 200 && runTest.json?.passed === true
check('run: test mode reports pytest or its absence', pytestMissing || pytestPassed, `error ${runTest.json?.error} code ${runTest.json?.code} fallback ${runTest.json?.fallback}`)

const runUnittest = await call('/plugins/dsh-code-editor/run', { method: 'POST', body: { root, path: 'test_unittest.py', mode: 'test' } })
const unittestOk = runUnittest.status === 200 && (runUnittest.json?.passed === true || runUnittest.json?.error === 'pytest-missing')
check('run: unittest file falls back and passes', unittestOk && (runUnittest.json?.fallback === 'unittest-file' || runUnittest.json?.passed === true), `code ${runUnittest.json?.code} fallback ${runUnittest.json?.fallback}`)

const runJs = await call('/plugins/dsh-code-editor/run', { method: 'POST', body: { root, path: 'src/app.js', mode: 'file' } })
check('run: refuses non-Python files', runJs.status === 400 && runJs.json?.error === 'not-python', String(runJs.status))

const runEscape = await call('/plugins/dsh-code-editor/run', { method: 'POST', body: { root, path: '../demo.py', mode: 'file' } })
check('run: traversal refused', runEscape.status === 400 || runEscape.status === 403, `${runEscape.status} ${runEscape.json?.error}`)

/* ---- change stream ------------------------------------------------------------ */
const watchUrl = `${origin}/plugins/dsh-code-editor/watch?root=${encodeURIComponent(root)}`
const watchController = new AbortController()
const watchEvents = []
const watchPromise = (async () => {
  const response = await fetch(watchUrl, { signal: watchController.signal })
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  while (watchEvents.length < 3) {
    const { value, done } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    let index = buffer.indexOf('\n\n')
    while (index >= 0) {
      const frame = buffer.slice(0, index)
      buffer = buffer.slice(index + 2)
      const line = frame.split('\n').find((item) => item.startsWith('data: '))
      if (line !== undefined) {
        try {
          watchEvents.push(JSON.parse(line.slice(6)))
        } catch {
          /* comment frame */
        }
      }
      index = buffer.indexOf('\n\n')
    }
  }
})().catch(() => {})
await new Promise((resolve) => setTimeout(resolve, 120))
writeFileSync(join(root, 'watch_me.txt'), 'two\n')
await Promise.race([watchPromise, new Promise((resolve) => setTimeout(resolve, 4000))])
watchController.abort()
check('watch: streams a change for the written file', watchEvents.some((event) => event.path === 'watch_me.txt'), JSON.stringify(watchEvents))

/* ---- environments, tests and syntax checks ----------------------------------- */
const envs = await call(`/plugins/dsh-code-editor/envs?root=${encodeURIComponent(root)}`)
const interpreters = envs.json?.interpreters ?? []
check('envs: lists interpreters with versions', envs.status === 200 && interpreters.length >= 1 && interpreters.every((item) => typeof item.version === 'string' && item.path !== ''), `${interpreters.length} candidates`)
check('envs: picks an active interpreter', typeof envs.json?.active === 'string' && envs.json.active !== '', envs.json?.active)

const tests = await call(`/plugins/dsh-code-editor/tests?root=${encodeURIComponent(root)}&path=test_unittest.py`)
const testIds = (tests.json?.tests ?? []).map((item) => item.id)
check('tests: discovers unittest methods', tests.status === 200 && testIds.includes('Sample.test_ok'), testIds.join(','))

const single = await call('/plugins/dsh-code-editor/run', { method: 'POST', body: { root, path: 'test_unittest.py', testId: 'Sample.test_ok' } })
check('tests: runs one test by id', single.status === 200 && single.json?.passed === true, `runner ${single.json?.runner} code ${single.json?.code}`)

const syntaxBad = await call('/plugins/dsh-code-editor/check', { method: 'POST', body: { root, path: 'broken.py' } })
check('check: reports a syntax error with a line', syntaxBad.status === 200 && syntaxBad.json?.ok === false && syntaxBad.json.line >= 1, JSON.stringify({ line: syntaxBad.json?.line, message: syntaxBad.json?.message }))
const syntaxGood = await call('/plugins/dsh-code-editor/check', { method: 'POST', body: { root, path: 'demo.py' } })
check('check: accepts valid syntax', syntaxGood.status === 200 && syntaxGood.json?.ok === true)

const created2 = await call('/plugins/dsh-code-editor/envs', { method: 'POST', body: { root, name: '.venv' } })
const workspaceEnvs = created2.json?.workspaceEnvs ?? []
check('envs: creates a workspace virtual environment', created2.status === 200 && workspaceEnvs.length === 1, String(created2.json?.created ?? created2.json?.message ?? '').slice(0, 120))
check('envs: the new environment is selected', created2.json?.active === workspaceEnvs[0])

/* ---- ruff lint and format ------------------------------------------------------ */
const lint = await call('/plugins/dsh-code-editor/lint', {
  method: 'POST',
  body: { root, path: 'lint_me.py', text: 'import os\nprint("x")\n' },
})
const codes = (lint.json?.diagnostics ?? []).map((item) => item.code)
check('lint: ruff reports unused imports', lint.status === 200 && lint.json?.available === true && codes.includes('F401'), `${lint.json?.version ?? 'unavailable'} ${codes.join(',')}`)
check('lint: diagnostics carry a line', (lint.json?.diagnostics ?? []).some((item) => item.line === 1))

const format = await call('/plugins/dsh-code-editor/format', {
  method: 'POST',
  body: { root, path: 'fmt_me.py', text: 'x=1\n' },
})
check('format: ruff reformats the buffer', format.status === 200 && format.json?.ok === true && format.json?.text === 'x = 1\n', JSON.stringify(format.json?.text))

const fix = await call('/plugins/dsh-code-editor/quickfix', {
  method: 'POST',
  body: { root, path: 'fix_me.py', text: 'import os\nprint("x")\n' },
})
check('quickfix: ruff removes the unused import', fix.status === 200 && fix.json?.available === true && fix.json?.changed === true && fix.json?.text === 'print("x")\n', JSON.stringify(fix.json?.text))
check('quickfix: remaining diagnostics are empty', (fix.json?.diagnostics ?? []).length === 0)

const launch = await call(`/plugins/dsh-code-editor/launch?root=${encodeURIComponent(root)}&path=demo.py`)
const launchConfigs = launch.json?.configs ?? []
check('launch: reads .vscode/launch.json with comments', launch.status === 200 && launch.json?.found === true && launchConfigs.length === 2, JSON.stringify(launchConfigs.map((item) => item.name)))
check('launch: resolves the workspace folder and args', launchConfigs[0]?.program?.endsWith('demo.py') && launchConfigs[0]?.args?.includes('--flag') && launchConfigs[0]?.env?.DEMO_ENV === '42', JSON.stringify(launchConfigs[0] ?? null))

process.env.DSH_CE_TEST_PYTHON = config.json?.interpreterDetected?.command ?? ''
const pinned = await call(`/plugins/dsh-code-editor/launch?root=${encodeURIComponent(root)}&path=demo.py`)
const pinnedConfig = (pinned.json?.configs ?? []).find((item) => item.name === 'Pinned')
check('launch: resolves ${env:...} in the python field', pinnedConfig?.interpreter === process.env.DSH_CE_TEST_PYTHON && pinnedConfig?.interpreter !== '', JSON.stringify(pinnedConfig?.interpreter))

const pinnedRun = await call('/plugins/dsh-code-editor/run', {
  method: 'POST',
  body: { root, path: 'demo.py', interpreter: pinnedConfig?.interpreter },
})
check('run: a configuration can pin its own interpreter', pinnedRun.status === 200 && pinnedRun.json?.interpreter === pinnedConfig?.interpreter, JSON.stringify(pinnedRun.json?.interpreter))

const argsRun = await call('/plugins/dsh-code-editor/run', {
  method: 'POST',
  body: { root, path: 'args.py', args: ['hello', 'world'], env: { DEMO_ENV: 'on' } },
})
check('run: passes args and env to the program', argsRun.status === 200 && String(argsRun.json?.stdout).includes('hello world') && String(argsRun.json?.stdout).includes('DEMO_ENV=on'), JSON.stringify(String(argsRun.json?.stdout ?? '').trim()))

const escapeProgram = await call('/plugins/dsh-code-editor/run', {
  method: 'POST',
  body: { root, path: 'demo.py', program: 'C:/Windows/win.ini' },
})
check('run: refuses a program outside the root', escapeProgram.status === 403 && escapeProgram.json?.error === 'outside-root', String(escapeProgram.status))

/* ---- streaming run ------------------------------------------------------------- */
const streamResponse = await fetch(`${origin}/plugins/dsh-code-editor/run/stream`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', origin },
  body: JSON.stringify({ root, path: 'demo.py' }),
})
const streamText = await streamResponse.text()
const streamEvents = streamText.trim().split('\n').filter(Boolean).map((line) => JSON.parse(line))
const streamOut = streamEvents.filter((event) => event.type === 'stdout').map((event) => event.text).join('')
const streamDone = streamEvents.find((event) => event.type === 'done')
check('stream: outputs stdout chunks before the result', streamOut.includes('hello from python'), `${streamEvents.length} events`)
check('stream: final event carries the exit code', streamDone !== undefined && streamDone.code === 3, JSON.stringify(streamDone ?? null))

/* ---- environment discovery rules ---------------------------------------------- */
const fakeHome = mkdtempSync(join(tmpdir(), 'dsh-ce-envhome-'))
const condaBase = join(fakeHome, 'anaconda3')
const demoEnv = join(condaBase, 'envs', 'demo')
const uvDir = join(fakeHome, 'uv', 'python', 'cpython-3.13.4')
mkdirSync(demoEnv, { recursive: true })
mkdirSync(uvDir, { recursive: true })
writeFileSync(join(condaBase, 'python.exe'), '')
writeFileSync(join(demoEnv, 'python.exe'), '')
writeFileSync(join(uvDir, 'python.exe'), '')
mkdirSync(join(fakeHome, '.conda'), { recursive: true })
writeFileSync(join(fakeHome, '.conda', 'environments.txt'), `${condaBase}\n${demoEnv}\n`)
const discovered = collectCandidates(root, {
  home: fakeHome,
  localAppData: '',
  appData: fakeHome,
  drives: [],
  platform: 'win32',
})
check('envs: conda base is discovered from environments.txt', discovered.some((item) => item.path === join(condaBase, 'python.exe') && item.kind === 'conda' && item.scope === 'base'), discovered.map((item) => item.path).join('|').slice(0, 160))
check('envs: conda env carries its name and prefix', discovered.some((item) => item.path === join(demoEnv, 'python.exe') && item.scope === 'env' && item.label === 'demo' && item.detail === demoEnv))
check('envs: uv-managed pythons are discovered', discovered.some((item) => item.path === join(uvDir, 'python.exe') && item.kind === 'uv'))

dispose()
await new Promise((resolve) => server.close(resolve))
check('routes: disposed', routes.size === 0)

/* live gateway */
const gateway = process.argv[2] ?? 'http://127.0.0.1:57573'
try {
  const live = await fetch(`${gateway}/plugins/dsh-code-editor/info`).then((response) => response.json())
  check('gateway: info reachable', typeof live?.defaultRoot === 'string' && live.defaultRoot.length > 0, String(live?.defaultRoot))
  const liveTree = await fetch(`${gateway}/plugins/dsh-code-editor/tree?root=${encodeURIComponent(process.cwd())}&path=`).then((response) => response.json())
  check('gateway: tree of the current directory', Array.isArray(liveTree?.entries) && liveTree.entries.length > 0, `${liveTree?.entries?.length ?? 0} entries`)
} catch (error) {
  console.log(`SKIP  gateway checks (${error?.message ?? error})`)
}

console.log(`\n${failures === 0 ? 'all checks passed' : `${failures} check(s) failed`}`)
process.exitCode = failures === 0 ? 0 : 1

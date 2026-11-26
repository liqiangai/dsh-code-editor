// Host verification for dsh-code-editor: mount the routes on a throwaway HTTP
// server, exercise every endpoint against a temporary workspace, then probe the
// live gateway when one is running.
import { createServer } from 'node:http'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { registerRoutes } from '../lib/routes.js'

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

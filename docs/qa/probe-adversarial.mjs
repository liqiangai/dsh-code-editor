// Independent QA probe for the 0.7.0 symbol/definition routes (task-3).
//
// This script is deliberately NOT part of the plugin's own test suite: it builds
// its own fixture workspace in the OS temp directory, mounts lib/routes.js on a
// throwaway HTTP server, and talks to `/symbols` and `/definition` over real
// HTTP. Run with:  node docs/qa/probe-adversarial.mjs
import { createServer } from 'node:http'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { registerRoutes } from '../../lib/routes.js'

let failures = 0
let checks = 0
const check = (label, condition, detail = '') => {
  checks += 1
  if (!condition) failures += 1
  console.log(`${condition ? 'PASS' : 'FAIL'}  ${label}${detail ? `  ${detail}` : ''}`)
}

/* ---- fixture workspace ------------------------------------------------------- */
const root = mkdtempSync(join(tmpdir(), 'dsh-ce-qa-'))
process.env.DSH_HOME = mkdtempSync(join(tmpdir(), 'dsh-ce-qa-home-'))

const write = (rel, text) => {
  const absolute = join(root, rel)
  mkdirSync(join(absolute, '..'), { recursive: true })
  writeFileSync(absolute, text)
}

write('empty.py', '')
write('comment_only.py', '# only a comment\n\n')
write('broken.py', 'def f(:\n    pass\n')
write('symbols_demo.py', 'import os\n\n\ndef helper():\n    return 1\n\n\nclass Widget:\n    def render(self):\n        return 2\n\n    class Inner:\n        def deep(self):\n            pass\n')
write('caller.py', 'helper()\n_private()\nrender_prefix()\n')
write('defs.py', 'def helper():\n    return 1\n\n\ndef _private():\n    return 2\n\n\nasync def render_prefix():\n    pass\n')
write('same.py', 'def helper():\n    return "local"\n')
write('docstring.py', 'def outer():\n    """\n    def ghost():\n        pass\n    """\n    return 1\n')
write('commented.py', '# def commented():\n#     pass\nx = 1\n')
write('case.py', 'def Widget():\n    pass\n\n\nclass Render:\n    pass\n')
write('upper.PY', 'def upper_only():\n    pass\n')
write('readme.md', '# demo\n\n```\ndef markdown_def():\n    pass\n```\n')
write('proj/src/real.py', 'def visible_only():\n    pass\n')
write('conditional.py', 'if True:\n    def conditional_fn():\n        pass\n\n\nfor _ in range(1):\n    class LoopedClass:\n        pass\n')
write('crlf.py', 'def crlf_only():\r\n    pass\r\n')
write('bom.py', '\uFEFFdef bom_only():\r\n    pass\r\n')
write('proj/.venv/lib/hidden.py', 'def venv_only():\n    pass\n')
write('node_modules/pkg/mod.py', 'def node_only():\n    pass\n')

/* ---- mount the plugin routes on a throwaway server --------------------------- */
const routes = new Map()
let origin = ''
const ctx = {
  logger: { warn: () => {} },
  webServer: {
    register: (route) => { routes.set(route.path, route); return () => routes.delete(route.path) },
    getOrigin: () => origin,
  },
}
registerRoutes(ctx)
const server = createServer((req, res) => {
  const route = routes.get(new URL(req.url ?? '/', 'http://localhost').pathname)
  if (route === undefined) { res.statusCode = 404; res.end('no route'); return }
  void route.handler(req, res)
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
origin = `http://127.0.0.1:${server.address().port}`

async function call(path, { method = 'GET', body } = {}) {
  const response = await fetch(origin + path, {
    method,
    headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), origin },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await response.text()
  let json = null
  try { json = JSON.parse(text) } catch { json = null }
  return { status: response.status, json, text }
}

const SYMBOLS = '/plugins/dsh-code-editor/symbols'
const DEFINITION = '/plugins/dsh-code-editor/definition'
const symbols = (body) => call(SYMBOLS, { method: 'POST', body: { root, ...body } })
const definition = (body) => call(DEFINITION, { method: 'POST', body: { root, ...body } })

/* ---- /symbols ---------------------------------------------------------------- */
const valid = await symbols({ path: 'symbols_demo.py' })
const rows = valid.json?.symbols ?? []
const at = (name) => rows.find((row) => row.name === name) ?? {}
check('symbols: valid .py lists class/function/method with lines',
  valid.status === 200 && rows.length === 5
  && at('helper').kind === 'function' && at('Widget').kind === 'class' && at('render').kind === 'method'
  && at('helper').line === 4 && at('Widget').line === 8 && at('render').line === 9,
  rows.map((row) => `${row.name}:${row.kind}:${row.line}`).join(','))

check('symbols: nested symbols carry depth 0/1/2 and 1-based columns',
  at('helper').depth === 0 && at('Inner').depth === 1 && at('deep').depth === 2
  && at('helper').column === 1 && at('render').column === 5 && at('deep').column === 9,
  JSON.stringify(rows.map((row) => `${row.name}:d${row.depth}:c${row.column}`)))

const empty = await symbols({ path: 'empty.py' })
check('symbols: an empty Python file is an empty list, not an error',
  empty.status === 200 && (empty.json?.symbols ?? []).length === 0 && empty.json?.error === null,
  JSON.stringify(empty.json?.error))

const commentOnly = await symbols({ path: 'comment_only.py' })
check('symbols: a comment-only file is an empty list',
  commentOnly.status === 200 && (commentOnly.json?.symbols ?? []).length === 0 && commentOnly.json?.error === null)

const broken = await symbols({ path: 'broken.py' })
check('symbols: a syntax error is a 200 with a readable error (never 500)',
  broken.status === 200 && Array.isArray(broken.json?.symbols)
  && (broken.json.symbols ?? []).length === 0
  && typeof broken.json?.error === 'string' && /line/i.test(broken.json.error),
  JSON.stringify(broken.json?.error))

const notPython = await symbols({ path: 'readme.md' })
check('symbols: non-.py is 400 not-python', notPython.status === 400 && notPython.json?.error === 'not-python', String(notPython.status))

const escapePy = await symbols({ path: '../outside.py' })
check('symbols: ../outside.py is 403 outside-root', escapePy.status === 403 && escapePy.json?.error === 'outside-root', `${escapePy.status} ${escapePy.json?.error}`)

const escapeTxt = await symbols({ path: '../outside.txt' })
check('symbols: ../outside.txt reports 403 outside-root (containment runs before the extension check)',
  escapeTxt.status === 403 && escapeTxt.json?.error === 'outside-root', `${escapeTxt.status} ${escapeTxt.json?.error}`)

const missing = await symbols({ path: 'ghost.py' })
check('symbols: a missing file with no buffer is 404 not-found', missing.status === 404 && missing.json?.error === 'not-found', String(missing.status))

const missingWithText = await symbols({ path: 'ghost.py', text: 'class Unsaved:\n    pass\n' })
check('symbols: a missing file with an explicit buffer still parses',
  missingWithText.status === 200 && (missingWithText.json?.symbols ?? [])[0]?.name === 'Unsaved',
  JSON.stringify(missingWithText.json?.symbols ?? []))

const override = await symbols({ path: 'symbols_demo.py', text: 'def only_in_buffer():\n    pass\n' })
check('symbols: explicit buffer text wins over the disk file',
  (override.json?.symbols ?? []).map((row) => row.name).join(',') === 'only_in_buffer',
  JSON.stringify(override.json?.symbols ?? []))

const upper = await symbols({ path: 'upper.PY' })
check('symbols: .PY uppercase extension is accepted (case-insensitive contract)',
  upper.status === 200 && (upper.json?.symbols ?? [])[0]?.name === 'upper_only', `${upper.status} ${JSON.stringify(upper.json?.symbols ?? [])}`)

const getSymbols = await call(SYMBOLS + `?root=${encodeURIComponent(root)}`)
check('symbols: GET is 405 method-not-allowed', getSymbols.status === 405, String(getSymbols.status))

const badRoot = await call(SYMBOLS, { method: 'POST', body: { root: 'relative/path', path: 'empty.py' } })
check('symbols: a relative root is 400 invalid-root', badRoot.status === 400 && badRoot.json?.error === 'invalid-root', `${badRoot.status} ${badRoot.json?.error}`)

const noPath = await symbols({})
check('symbols: a missing path field is 400 not-python', noPath.status === 400 && noPath.json?.error === 'not-python', `${noPath.status} ${noPath.json?.error}`)

/* ---- /definition ------------------------------------------------------------- */
const sameFile = await definition({ path: 'symbols_demo.py', name: 'render' })
check('definition: same-file hit reports scope=file with line/column',
  sameFile.status === 200 && sameFile.json?.found === true && sameFile.json?.scope === 'file'
  && sameFile.json?.path === 'symbols_demo.py' && sameFile.json?.line === 9 && sameFile.json?.column === 5,
  JSON.stringify(sameFile.json))

const crossFile = await definition({ path: 'caller.py', name: 'helper' })
check('definition: cross-file hit reports scope=workspace',
  crossFile.status === 200 && crossFile.json?.found === true && crossFile.json?.scope === 'workspace'
  && crossFile.json?.path === 'defs.py' && crossFile.json?.line === 1 && crossFile.json?.column === 1,
  JSON.stringify(crossFile.json))

const underscore = await definition({ path: 'caller.py', name: '_private' })
check('definition: a leading-underscore name resolves',
  underscore.json?.found === true && underscore.json?.path === 'defs.py' && underscore.json?.line === 5,
  JSON.stringify(underscore.json))

const asyncDef = await definition({ path: 'caller.py', name: 'render_prefix' })
check('definition: an async def is a definition',
  asyncDef.json?.found === true && asyncDef.json?.line === 9, JSON.stringify(asyncDef.json))

const caseLower = await definition({ path: 'caller.py', name: 'widget' })
check('definition: name lookup is case-sensitive (widget !== Widget)',
  caseLower.status === 200 && caseLower.json?.found === false, JSON.stringify(caseLower.json))

const prefix = await definition({ path: 'caller.py', name: 'rend' })
check('definition: a prefix of a symbol is not a definition', prefix.json?.found === false, JSON.stringify(prefix.json))

const samePreference = await definition({ path: 'same.py', name: 'helper' })
check('definition: the open file wins over another file with the same name',
  samePreference.json?.found === true && samePreference.json?.scope === 'file' && samePreference.json?.path === 'same.py',
  JSON.stringify(samePreference.json))

const venvOnly = await definition({ path: 'caller.py', name: 'venv_only' })
check('definition: the workspace scan skips .venv', venvOnly.json?.found === false, JSON.stringify(venvOnly.json))
const nodeOnly = await definition({ path: 'caller.py', name: 'node_only' })
check('definition: the workspace scan skips node_modules', nodeOnly.json?.found === false, JSON.stringify(nodeOnly.json))
const visible = await definition({ path: 'caller.py', name: 'visible_only' })
check('definition: the scan still reaches a real nested file',
  visible.json?.found === true && visible.json?.path === 'proj/src/real.py', JSON.stringify(visible.json))

const commented = await definition({ path: 'caller.py', name: 'commented' })
check('definition: a name only in a comment is not a definition', commented.json?.found === false, JSON.stringify(commented.json))

const ghost = await definition({ path: 'caller.py', name: 'ghost' })
check('definition: a name only inside a docstring is not a definition',
  ghost.json?.found === false, `found=${ghost.json?.found} path=${ghost.json?.path} line=${ghost.json?.line}`)

const unknown = await definition({ path: 'caller.py', name: 'nowhere_at_all' })
check('definition: an unknown name is found:false with null coordinates',
  unknown.status === 200 && unknown.json?.found === false && unknown.json?.path === null
  && unknown.json?.line === null && unknown.json?.column === null,
  JSON.stringify(unknown.json))

const badName = async (name) => {
  const result = await definition({ path: 'caller.py', name })
  return `${result.status}:${result.json?.error}`
}
const nameResults = {
  '1bad': await badName('1bad'),
  'a.b': await badName('a.b'),
  '': await badName(''),
  '名字': await badName('名字'),
  'a-b': await badName('a-b'),
  'x y': await badName('x y'),
}
check('definition: illegal names are all 400 invalid-request',
  Object.values(nameResults).every((value) => value === '400:invalid-request'), JSON.stringify(nameResults))

const defEscape = await definition({ path: '../outside.py', name: 'helper' })
check('definition: path outside the root is 403 outside-root', defEscape.status === 403 && defEscape.json?.error === 'outside-root', `${defEscape.status} ${defEscape.json?.error}`)

const noFilePath = await definition({ name: 'visible_only' })
check('definition: no open-file path still falls back to the workspace scan',
  noFilePath.status === 200 && noFilePath.json?.found === true && noFilePath.json?.scope === 'workspace',
  JSON.stringify(noFilePath.json))

const getDefinition = await call(DEFINITION + `?root=${encodeURIComponent(root)}`)
check('definition: GET is 405 method-not-allowed', getDefinition.status === 405, String(getDefinition.status))

const defBadRoot = await call(DEFINITION, { method: 'POST', body: { root: '', path: 'caller.py', name: 'helper' } })
check('definition: an empty root is 400 invalid-root', defBadRoot.status === 400 && defBadRoot.json?.error === 'invalid-root', `${defBadRoot.status} ${defBadRoot.json?.error}`)

// Determinism: two files define `duplicate`; the same answer must come back twice.
write('zz_dup.py', 'def duplicate():\n    pass\n')
write('aa_dup.py', 'def duplicate():\n    pass\n')
const firstDup = await definition({ path: 'caller.py', name: 'duplicate' })
const secondDup = await definition({ path: 'caller.py', name: 'duplicate' })
check('definition: the workspace scan is deterministic',
  firstDup.json?.path === 'aa_dup.py' && secondDup.json?.path === firstDup.json?.path,
  `${firstDup.json?.path} / ${secondDup.json?.path}`)

// A markdown buffer is scanned too when it is the open file; document the behaviour.
const mdScan = await definition({ path: 'readme.md', name: 'markdown_def' })
check('definition: open-file scan is text-based even for a Markdown buffer (documented behaviour)',
  mdScan.status === 200 && mdScan.json?.found === true && mdScan.json?.scope === 'file',
  JSON.stringify(mdScan.json))

// Known outline limitation: only Module/Class/Function bodies are walked, so a
// class or def nested in a module-level `if`/`for`/`try` never reaches the list.
const conditional = await symbols({ path: 'conditional.py' })
const conditionalNames = (conditional.json?.symbols ?? []).map((row) => row.name)
check('symbols: module-level if/for bodies are not walked (known limitation, VS Code shows them)',
  conditional.status === 200 && conditionalNames.length === 0, JSON.stringify(conditionalNames))

const crlf = await symbols({ path: 'crlf.py' })
check('symbols: a CRLF file parses like an LF file',
  crlf.status === 200 && (crlf.json?.symbols ?? [])[0]?.name === 'crlf_only' && crlf.json?.error === null,
  JSON.stringify({ names: (crlf.json?.symbols ?? []).map((row) => row.name), error: crlf.json?.error }))

const bom = await symbols({ path: 'bom.py' })
check('symbols: a UTF-8 BOM file still parses',
  bom.status === 200 && (bom.json?.symbols ?? [])[0]?.name === 'bom_only' && bom.json?.error === null,
  JSON.stringify({ names: (bom.json?.symbols ?? []).map((row) => row.name), error: bom.json?.error }))

const bomDefinition = await definition({ path: 'caller.py', name: 'bom_only' })
check('definition: a definition inside a BOM file is still found', bomDefinition.json?.found === true, JSON.stringify(bomDefinition.json))

server.close()
console.log(`\n${failures === 0 ? 'all probes passed' : `${failures} of ${checks} probes failed`}  (${checks} checks)`)
process.exitCode = failures === 0 ? 0 : 1

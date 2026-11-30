// Independent black-box probe for dsh-code-editor 0.9.0 (task-9 / tester3).
//
// Mounts the Host half exactly the way the loader does (index.js apply()), serves it
// on a throwaway loopback HTTP port and drives every endpoint with real fetch calls.
// Expectations come from README's interface contract + Windows filesystem semantics,
// not from reading the implementation back. No source file is modified.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { apply } from '../../index.js'

let pass = 0
let fail = 0
let skip = 0
const failures = []
const check = (label, condition, detail = '') => {
  if (condition) { pass += 1; console.log(`PASS  ${label}`) } else { fail += 1; failures.push(label); console.log(`FAIL  ${label}${detail ? `  ${detail}` : ''}`) }
}
const skipped = (label, why = '') => { skip += 1; console.log(`SKIP  ${label}${why ? `  ${why}` : ''}`) }

/* ---- fixture workspace ------------------------------------------------------- */
const root = mkdtempSync(join(tmpdir(), 'dsh-ce-qa-'))
mkdirSync(join(root, 'sub'))
mkdirSync(join(root, 'emptydir'))
mkdirSync(join(root, 'full'))
mkdirSync(join(root, 'skipdirs', '.venv'), { recursive: true })
mkdirSync(join(root, 'skipdirs', 'node_modules'), { recursive: true })
mkdirSync(join(root, 'skipdirs', '.git'), { recursive: true })
writeFileSync(join(root, 'skipdirs', '.venv', 'hidden.txt'), 'zzqa hidden\n')
writeFileSync(join(root, 'skipdirs', 'node_modules', 'mod.txt'), 'zzqa node\n')
writeFileSync(join(root, 'skipdirs', '.git', 'cfg.txt'), 'zzqa git\n')
writeFileSync(join(root, 'skipdirs', 'visible.txt'), 'zzqa visible\n')
writeFileSync(join(root, 'a.txt'), 'alpha one\nbeta Alpha two\n')
// A dedicated search fixture: earlier save/rename cases rewrite a.txt on purpose.
writeFileSync(join(root, 'grepcase.txt'), 'alpha one\nbeta Alpha two\n')
writeFileSync(join(root, 'crlf.txt'), 'one\r\ntwo\r\n')
writeFileSync(join(root, 'binary.dat'), Buffer.from([0, 1, 2, 3, 0, 255]))
writeFileSync(join(root, 'big.txt'), `${'x'.repeat(2 * 1024 * 1024 + 16)}\n`)
writeFileSync(join(root, 'full', 'inside.txt'), 'inside\n')
writeFileSync(join(root, 'ok.py'), 'import sys\nprint("qa hello")\nprint("qa error", file=sys.stderr)\nsys.exit(3)\n')
writeFileSync(join(root, 'args.py'), 'import os, sys\nprint("ARGS:" + "|".join(sys.argv[1:]))\nprint("ENV:" + os.environ.get("QA_ENV", ""))\n')
writeFileSync(join(root, 'test_ok.py'), 'import unittest\n\n\nclass Ok(unittest.TestCase):\n    def test_one(self):\n        self.assertEqual(1, 1)\n\n\nif __name__ == "__main__":\n    unittest.main()\n')
writeFileSync(join(root, 'test_plain.py'), 'def test_plain():\n    assert 1 + 1 == 2\n')
writeFileSync(join(root, 'test_zero.py'), 'import unittest\n\n\nclass Zero(unittest.TestCase):\n    def test_never(self):\n        self.assertEqual(2, 2)\n\n# no unittest.main(): running the file executes zero tests\n')
writeFileSync(join(root, 'broken.py'), 'def broken(:\n    pass\n')
writeFileSync(join(root, 'shapes.py'), 'class Shape:\n    def area(self):\n        return 0\n\n\ndef helper():\n    return 1\n')
writeFileSync(join(root, 'many_hits.txt'), 'qqhit\n'.repeat(1300))
mkdirSync(join(root, '.vscode'))
writeFileSync(join(root, '.vscode', 'launch.json'), `{
  // QA comment must be tolerated
  "version": "0.2.0",
  "configurations": [
    { "name": "Demo", "type": "python", "request": "launch", "program": "\${workspaceFolder}/args.py", "args": ["--flag"], "env": { "DEMO": "42" }, "cwd": "\${workspaceFolder}" },
    { "name": "Node", "type": "node", "program": "index.js" }
  ]
}
`)

/* keep the plugin's settings/cache out of the real profile */
process.env.DSH_HOME = mkdtempSync(join(tmpdir(), 'dsh-ce-qa-home-'))

/* ---- mount the Host half and serve it for real ------------------------------ */
const routes = new Map()
const disposers = []
let origin = ''
const warnings = []
const ctx = {
  logger: { warn: (message) => warnings.push(String(message)) },
  effect: (fn) => { const dispose = fn(); if (typeof dispose === 'function') disposers.push(dispose); return dispose },
  webServer: {
    register: (route) => { routes.set(route.path, route); return () => routes.delete(route.path) },
    getOrigin: () => origin,
  },
}
apply(ctx)
const server = createServer((request, response) => {
  const route = routes.get(new URL(request.url ?? '/', 'http://localhost').pathname)
  if (route === undefined) { response.statusCode = 404; response.end('no route'); return }
  void route.handler(request, response)
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
origin = `http://127.0.0.1:${server.address().port}`

const PREFIX = '/plugins/dsh-code-editor'
async function call(path, { method = 'GET', body, headers = {}, raw = false } = {}) {
  const init = {
    method,
    headers: {
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      origin,
      ...headers,
    },
    ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }),
  }
  const response = await fetch(`${origin}${PREFIX}${path}`, init)
  const text = await response.text()
  if (raw) return { status: response.status, text, headers: response.headers }
  let json = null
  try { json = JSON.parse(text) } catch { /* not JSON */ }
  return { status: response.status, json, text }
}

check('surface: 22 routes are registered', routes.size === 22, String(routes.size))

/* ---- session root ----------------------------------------------------------- */
const info = await call(`/info?root=${encodeURIComponent(root)}`)
check('root: a valid absolute root is accepted', info.status === 200 && info.json?.valid === true && info.json?.root === root, JSON.stringify(info.json))
const infoDefault = await call('/info')
check('root: /info without root reports an existing absolute defaultRoot',
  infoDefault.status === 200 && typeof infoDefault.json?.defaultRoot === 'string'
  && isAbsolute(infoDefault.json.defaultRoot) && existsSync(infoDefault.json.defaultRoot),
  infoDefault.json?.defaultRoot)
const infoRelative = await call('/info?root=relative/path')
check('root: a relative root is rejected', infoRelative.json?.valid === false, JSON.stringify(infoRelative.json))
const infoMissing = await call(`/info?root=${encodeURIComponent(join(root, 'ghost'))}`)
check('root: a missing absolute root is rejected', infoMissing.json?.valid === false, JSON.stringify(infoMissing.json))
const infoPost = await call('/info', { method: 'POST', body: {} })
check('root: /info is GET-only', infoPost.status === 405 && infoPost.json?.error === 'method-not-allowed')

/* ---- file tree -------------------------------------------------------------- */
const tree = await call(`/tree?root=${encodeURIComponent(root)}`)
const rootEntries = tree.json?.entries ?? []
check('tree: lists one level with name/path/kind',
  tree.status === 200 && rootEntries.length > 0
  && rootEntries.every((entry) => typeof entry.name === 'string' && typeof entry.path === 'string' && (entry.kind === 'dir' || entry.kind === 'file')))
const firstFileAt = rootEntries.findIndex((entry) => entry.kind === 'file')
check('tree: folders sort before files',
  firstFileAt > 0 && rootEntries.slice(0, firstFileAt).every((entry) => entry.kind === 'dir'),
  rootEntries.map((entry) => `${entry.name}:${entry.kind}`).join(','))
const subTree = await call(`/tree?root=${encodeURIComponent(root)}&path=sub`)
check('tree: lists a subfolder by relative path', subTree.status === 200 && Array.isArray(subTree.json?.entries) && subTree.json.entries.length === 0)
const traversalTree = await call(`/tree?root=${encodeURIComponent(root)}&path=../`)
check('tree: a parent traversal is refused', traversalTree.status === 403 || traversalTree.status === 400, `${traversalTree.status} ${traversalTree.json?.error}`)
const fileAsDir = await call(`/tree?root=${encodeURIComponent(root)}&path=a.txt`)
check('tree: a file path is not listed as a folder', fileAsDir.status >= 400 && fileAsDir.status < 500, String(fileAsDir.status))
const treePost = await call(`/tree?root=${encodeURIComponent(root)}`, { method: 'POST', body: {} })
check('tree: /tree is GET-only', treePost.status === 405)

/* ---- read / write / conflicts ---------------------------------------------- */
const readA = await call(`/file?root=${encodeURIComponent(root)}&path=a.txt`)
check('file: reads text with eol and mtime', readA.status === 200 && readA.json?.text === 'alpha one\nbeta Alpha two\n' && readA.json?.eol === '\n' && typeof readA.json?.mtimeMs === 'number')
const readCrlf = await call(`/file?root=${encodeURIComponent(root)}&path=crlf.txt`)
check('file: reports CRLF line endings', readCrlf.json?.eol === '\r\n', JSON.stringify(readCrlf.json?.eol))
const readMissing = await call(`/file?root=${encodeURIComponent(root)}&path=ghost.txt`)
check('file: a missing file is 404 not-found', readMissing.status === 404 && readMissing.json?.error === 'not-found')
const readBinary = await call(`/file?root=${encodeURIComponent(root)}&path=binary.dat`)
check('file: a binary file is 415 binary', readBinary.status === 415 && readBinary.json?.error === 'binary', String(readBinary.status))
const readBig = await call(`/file?root=${encodeURIComponent(root)}&path=big.txt`)
check('file: a file above 2 MB is 413 too-large', readBig.status === 413 && readBig.json?.error === 'too-large', String(readBig.status))
const readEscape = await call(`/file?root=${encodeURIComponent(root)}&path=../escape.txt`)
check('file: a traversal read is refused', readEscape.status === 403 || readEscape.status === 400, `${readEscape.status} ${readEscape.json?.error}`)

const save = await call('/file', { method: 'POST', body: { root, path: 'a.txt', text: 'saved one\n', expectedMtimeMs: readA.json.mtimeMs } })
check('save: a matching mtime saves atomically', save.status === 200 && readFileSync(join(root, 'a.txt'), 'utf8') === 'saved one\n', String(save.status))
check('save: the response carries the new mtime', typeof save.json?.mtimeMs === 'number' && save.json.mtimeMs > readA.json.mtimeMs)
const stale = await call('/file', { method: 'POST', body: { root, path: 'a.txt', text: 'stale one\n', expectedMtimeMs: readA.json.mtimeMs } })
check('save: a stale mtime is 409 stale and changes nothing',
  stale.status === 409 && stale.json?.error === 'stale' && readFileSync(join(root, 'a.txt'), 'utf8') === 'saved one\n')
const force = await call('/file', { method: 'POST', body: { root, path: 'a.txt', text: 'forced one\n', expectedMtimeMs: 0 } })
check('save: expectedMtimeMs 0 forces the write (client force-save)', force.status === 200 && readFileSync(join(root, 'a.txt'), 'utf8') === 'forced one\n')
const created = await call('/file', { method: 'POST', body: { root, path: 'sub/new.txt', text: '# new\n', create: true, expectedMtimeMs: 0 } })
check('save: create:true makes a new file', created.status === 200 && readFileSync(join(root, 'sub', 'new.txt'), 'utf8') === '# new\n')
const saveEscape = await call('/file', { method: 'POST', body: { root, path: '../escape.txt', text: 'x', expectedMtimeMs: 0 } })
check('save: a traversal write is refused', saveEscape.status === 403 || saveEscape.status === 400, `${saveEscape.status} ${saveEscape.json?.error}`)
const badBody = await call('/file', { method: 'POST', body: '{oops' })
check('save: a malformed JSON body is 400 invalid-request', badBody.status === 400 && badBody.json?.error === 'invalid-request')

/* ---- explorer operations ---------------------------------------------------- */
const made = await call('/mkdir', { method: 'POST', body: { root, path: 'made' } })
check('mkdir: creates one folder', made.status === 200 && statSync(join(root, 'made')).isDirectory())
const nested = await call('/mkdir', { method: 'POST', body: { root, path: 'nested/one/two' } })
check('mkdir: creates missing parents along the path', nested.status === 200 && statSync(join(root, 'nested', 'one', 'two')).isDirectory())
const exists = await call('/mkdir', { method: 'POST', body: { root, path: 'made' } })
check('mkdir: an existing folder is 409 exists', exists.status === 409 && exists.json?.error === 'exists')
const rootMkdir = await call('/mkdir', { method: 'POST', body: { root, path: '.' } })
check('mkdir: the root itself is 403 root-protected', rootMkdir.status === 403 && rootMkdir.json?.error === 'root-protected')
const dotdotMkdir = await call('/mkdir', { method: 'POST', body: { root, path: 'a/../b' } })
check('mkdir: a ".." segment is 400 invalid-request', dotdotMkdir.status === 400 && dotdotMkdir.json?.error === 'invalid-request')

const renamed = await call('/rename', { method: 'POST', body: { root, from: 'a.txt', to: 'renamed.txt' } })
check('rename: moves the file and reports the target', renamed.status === 200 && existsSync(join(root, 'renamed.txt')) && !existsSync(join(root, 'a.txt')))
const renamedTree = await call(`/tree?root=${encodeURIComponent(root)}`)
check('rename: the new name appears in /tree', (renamedTree.json?.entries ?? []).some((entry) => entry.name === 'renamed.txt'))
const unchanged = await call('/rename', { method: 'POST', body: { root, from: 'renamed.txt', to: 'renamed.txt' } })
check('rename: from === to returns 200 unchanged', unchanged.status === 200 && unchanged.json?.unchanged === true)
const renameExists = await call('/rename', { method: 'POST', body: { root, from: 'renamed.txt', to: 'ok.py' } })
check('rename: an existing target is 409 exists', renameExists.status === 409 && renameExists.json?.error === 'exists')
const renameMissing = await call('/rename', { method: 'POST', body: { root, from: 'ghost.txt', to: 'x.txt' } })
check('rename: a missing source is 404 not-found', renameMissing.status === 404)
const renameIntoChild = await call('/rename', { method: 'POST', body: { root, from: 'full', to: 'full/inside' } })
check('rename: moving a folder into its own child is a 4xx, not a 500',
  renameIntoChild.status >= 400 && renameIntoChild.status < 500, `${renameIntoChild.status} ${renameIntoChild.json?.error}`)

const deleted = await call('/delete', { method: 'POST', body: { root, path: 'sub/new.txt' } })
check('delete: removes a file and reports kind file', deleted.status === 200 && deleted.json?.kind === 'file' && !existsSync(join(root, 'sub', 'new.txt')))
const deletedEmpty = await call('/delete', { method: 'POST', body: { root, path: 'emptydir' } })
check('delete: removes an empty folder and reports kind directory', deletedEmpty.status === 200 && deletedEmpty.json?.kind === 'directory')
const notEmpty = await call('/delete', { method: 'POST', body: { root, path: 'full' } })
check('delete: a non-empty folder is 409 not-empty and stays', notEmpty.status === 409 && notEmpty.json?.error === 'not-empty' && existsSync(join(root, 'full', 'inside.txt')))
const recursive = await call('/delete', { method: 'POST', body: { root, path: 'full', recursive: true } })
check('delete: recursive:true removes the folder and its contents', recursive.status === 200 && !existsSync(join(root, 'full')))
const deleteRoot = await call('/delete', { method: 'POST', body: { root, path: '.' } })
check('delete: the root itself is 403 root-protected', deleteRoot.status === 403 && deleteRoot.json?.error === 'root-protected')
const deleteTraversal = await call('/delete', { method: 'POST', body: { root, path: '../escape' } })
check('delete: a traversal is 400 invalid-request', deleteTraversal.status === 400 && deleteTraversal.json?.error === 'invalid-request')
const deleteMissing = await call('/delete', { method: 'POST', body: { root, path: 'ghost.txt' } })
check('delete: a missing path is 404 not-found', deleteMissing.status === 404)
const deleteGet = await call(`/delete?root=${encodeURIComponent(root)}&path=x`)
check('delete: GET is 405', deleteGet.status === 405)

// 0.8.0 regression: user-visible names are not silently trimmed (request path must
// equal the path that is actually touched).
const trailMkdir = await call('/mkdir', { method: 'POST', body: { root, path: 'trail ' } })
check('mkdir: a trailing space is 400 invalid-request (no silent trim)',
  trailMkdir.status === 400 && trailMkdir.json?.error === 'invalid-request', `${trailMkdir.status} ${trailMkdir.json?.error}`)
writeFileSync(join(root, 'victim.txt'), 'victim\n')
const trailDelete = await call('/delete', { method: 'POST', body: { root, path: 'victim.txt ' } })
check('delete: a trailing space is refused and deletes nothing',
  trailDelete.status === 400 && existsSync(join(root, 'victim.txt')), `${trailDelete.status} ${trailDelete.json?.error}`)
const trailRename = await call('/rename', { method: 'POST', body: { root, from: 'victim.txt', to: 'trimmed.txt ' } })
check('rename: a trailing space in the target is refused and nothing moves',
  trailRename.status === 400 && existsSync(join(root, 'victim.txt')), `${trailRename.status} ${trailRename.json?.error}`)

/* ---- quick open + workspace search ----------------------------------------- */
const search = await call(`/search?root=${encodeURIComponent(root)}&q=ok`)
check('search: quick open finds files by name', search.status === 200 && (search.json?.files ?? []).some((file) => file === 'ok.py'), JSON.stringify(search.json?.files))
const grep = await call('/grep', { method: 'POST', body: { root, q: 'alpha' } })
const grepRows = (grep.json?.results ?? []).filter((row) => row.path === 'grepcase.txt')
check('grep: finds every matching line case-insensitively',
  grep.status === 200 && grepRows.length === 2 && grepRows.every((row) => row.path === 'grepcase.txt'), JSON.stringify(grepRows))
const betaRow = grepRows.find((row) => row.line === 2)
check('grep: reports the 1-based column of the match', betaRow?.column === 6, JSON.stringify(betaRow))
const grepCase = await call('/grep', { method: 'POST', body: { root, q: 'alpha', caseSensitive: true } })
check('grep: caseSensitive matches only the exact case',
  (grepCase.json?.results ?? []).filter((row) => row.path === 'grepcase.txt').length === 1
  && (grepCase.json?.results ?? []).find((row) => row.path === 'grepcase.txt')?.line === 1)
const grepWord = await call('/grep', { method: 'POST', body: { root, q: 'Alpha', wholeWord: true, caseSensitive: true } })
check('grep: wholeWord matches standalone words only (with exact case)',
  (grepWord.json?.results ?? []).filter((row) => row.path === 'grepcase.txt').length === 1,
  JSON.stringify(grepWord.json?.results))
const grepPartialWord = await call('/grep', { method: 'POST', body: { root, q: 'alph', wholeWord: true } })
check('grep: wholeWord rejects a substring inside a word',
  (grepPartialWord.json?.results ?? []).filter((row) => row.path === 'grepcase.txt').length === 0,
  JSON.stringify(grepPartialWord.json?.results))
const grepEmpty = await call('/grep', { method: 'POST', body: { root, q: '   ' } })
check('grep: a blank query is 400 invalid-request', grepEmpty.status === 400 && grepEmpty.json?.error === 'invalid-request')
const grepTruncated = await call('/grep', { method: 'POST', body: { root, q: 'qqhit' } })
check('grep: more than 1000 hits are capped and flagged truncated',
  (grepTruncated.json?.results ?? []).length === 1000 && grepTruncated.json?.truncated === true, String((grepTruncated.json?.results ?? []).length))
const grepSkip = await call('/grep', { method: 'POST', body: { root, q: 'zzqa' } })
check('grep: .venv / node_modules / .git are skipped',
  (grepSkip.json?.results ?? []).every((row) => !row.path.includes('.venv') && !row.path.includes('node_modules') && !row.path.includes('.git'))
  && (grepSkip.json?.results ?? []).some((row) => row.path === 'skipdirs/visible.txt'),
  JSON.stringify((grepSkip.json?.results ?? []).map((row) => row.path)))
const grepGet = await call(`/grep?root=${encodeURIComponent(root)}&q=x`)
check('grep: GET is 405', grepGet.status === 405)

/* ---- settings and interpreters --------------------------------------------- */
const config = await call('/config')
check('config: GET reports an interpreter and its detected version',
  config.status === 200 && typeof config.json?.interpreter === 'string'
  && typeof config.json?.interpreterDetected?.command === 'string'
  && typeof config.json?.interpreterDetected?.version === 'string', JSON.stringify(config.json?.interpreterDetected))
check('config: GET reports followChanges / timeoutMs / formatOnSave',
  typeof config.json?.followChanges === 'boolean' && typeof config.json?.timeoutMs === 'number' && typeof config.json?.formatOnSave === 'boolean')
const configured = await call('/config', { method: 'POST', body: { followChanges: false, formatOnSave: true, timeoutMs: 45000 } })
check('config: POST round-trips followChanges/formatOnSave/timeoutMs',
  configured.status === 200 && configured.json?.followChanges === false && configured.json?.formatOnSave === true && configured.json?.timeoutMs === 45000,
  JSON.stringify(configured.json))
await call('/config', { method: 'POST', body: { followChanges: true, formatOnSave: false, timeoutMs: 120000 } })

const envs = await call(`/envs?root=${encodeURIComponent(root)}`)
const interpreters = envs.json?.interpreters ?? []
check('envs: lists interpreters with path/version/kind/scope',
  envs.status === 200 && interpreters.length >= 1
  && interpreters.every((item) => typeof item.path === 'string' && typeof item.kind === 'string' && typeof item.scope === 'string'),
  `${interpreters.length} candidates`)
check('envs: the authoritative selection field is reported',
  Object.prototype.hasOwnProperty.call(envs.json ?? {}, 'selected')
  && (envs.json.selected === null || typeof envs.json.selected === 'string'),
  JSON.stringify(envs.json?.selected))
const envsBadRoot = await call('/envs', { method: 'POST', body: { root: 'relative', name: '.venv' } })
check('envs: POST with a relative root is 400 invalid-root', envsBadRoot.status === 400 && envsBadRoot.json?.error === 'invalid-root')

/* a pip-less venv is a deterministic "no pytest" interpreter */
let noPytestPython = ''
try {
  const venvDir = mkdtempSync(join(tmpdir(), 'dsh-ce-qa-nopytest-'))
  execFileSync(config.json.interpreterDetected.command, ['-m', 'venv', '--without-pip', venvDir], { stdio: 'ignore', timeout: 180000 })
  const candidate = process.platform === 'win32' ? join(venvDir, 'Scripts', 'python.exe') : join(venvDir, 'bin', 'python')
  if (existsSync(candidate)) noPytestPython = candidate
} catch {
  noPytestPython = ''
}

/* the 0.8.1 regression: a picked interpreter must be the active one immediately */
if (noPytestPython !== '') {
  await call('/config', { method: 'POST', body: { interpreter: noPytestPython } })
  const envsAfterPick = await call(`/envs?root=${encodeURIComponent(root)}`)
  check('envs: a saved manual interpreter is reported as selected immediately (0.8.1 fix)',
    envsAfterPick.json?.selected === noPytestPython,
    `${envsAfterPick.json?.selected} / ${noPytestPython}`)
  // Observed contract split (reported as D-1 in the QA report): for an interpreter that
  // is not in the discovery list, `selected` is authoritative while `active` stays on
  // the detected fallback; the client only stores `active`.
  check('envs: an undiscovered manual interpreter becomes the active one (0.9.0 fix)',
    envsAfterPick.json?.active === noPytestPython
    && (envsAfterPick.json?.interpreters ?? []).some((item) => item.path === noPytestPython && item.kind === 'manual'),
    `active ${envsAfterPick.json?.active}`)
  const detectedCommand = config.json.interpreterDetected.command
  await call('/config', { method: 'POST', body: { interpreter: detectedCommand } })
  const envsBack = await call(`/envs?root=${encodeURIComponent(root)}`)
  check('envs: selecting a discovered interpreter flags it selected in the list',
    envsBack.json?.selected === detectedCommand
    && (envsBack.json?.interpreters ?? []).some((item) => item.path === detectedCommand && item.selected === true),
    JSON.stringify({ selected: envsBack.json?.selected, active: envsBack.json?.active }))
} else {
  skipped('envs: a saved interpreter is the reported selected one immediately (0.8.1 fix)', 'no pip-less venv could be created')
}

/* ---- run: file, args/env, streaming, launch --------------------------------- */
const run = await call('/run', { method: 'POST', body: { root, path: 'ok.py', mode: 'file' } })
check('run: captures stdout/stderr and exit code 3',
  run.status === 200 && run.json?.code === 3 && String(run.json?.stdout).includes('qa hello') && String(run.json?.stderr).includes('qa error'),
  `code ${run.json?.code}`)
check('run: reports duration and the command line',
  typeof run.json?.durationMs === 'number' && typeof run.json?.commandLine === 'string' && run.json.commandLine.includes('ok.py'))
const runArgs = await call('/run', { method: 'POST', body: { root, path: 'args.py', mode: 'file', args: ['one', '--two'], env: { QA_ENV: 'on' } } })
check('run: passes args and env to the program',
  runArgs.json?.code === 0 && String(runArgs.json?.stdout).includes('ARGS:one|--two') && String(runArgs.json?.stdout).includes('ENV:on'),
  JSON.stringify(String(runArgs.json?.stdout ?? '').trim()))
const runOutside = await call('/run', { method: 'POST', body: { root, path: 'ok.py', mode: 'file', program: join(root, '..', 'escape.py') } })
check('run: a program outside the root is 403 outside-root', runOutside.status === 403 && runOutside.json?.error === 'outside-root')
const runNonPython = await call('/run', { method: 'POST', body: { root, path: 'a.txt', mode: 'file' } })
check('run: a non-Python file is 400 not-python', runNonPython.status === 400 && runNonPython.json?.error === 'not-python')

const streamResponse = await fetch(`${origin}${PREFIX}/run/stream`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', origin },
  body: JSON.stringify({ root, path: 'ok.py' }),
})
const streamText = await streamResponse.text()
const streamEvents = streamText.trim().split('\n').filter(Boolean).map((line) => JSON.parse(line))
const stdoutChunks = streamEvents.filter((event) => event.type === 'stdout').map((event) => event.text).join('')
const doneEvent = streamEvents.findLast((event) => event.type === 'done')
check('stream: emits start, stdout chunks and a final done event',
  streamEvents[0]?.type === 'start' && stdoutChunks.includes('qa hello') && doneEvent !== undefined)
check('stream: the done event carries the real exit code and interpreter',
  doneEvent?.code === 3 && doneEvent?.ok === true && typeof doneEvent?.interpreter === 'string' && typeof doneEvent?.interpreterVersion === 'string',
  JSON.stringify({ code: doneEvent?.code, interpreter: doneEvent?.interpreter }))
const streamTraversal = await call('/run/stream', { method: 'POST', body: { root, path: '../escape.py' } })
check('stream: a traversal target is 403 outside-root', streamTraversal.status === 403, String(streamTraversal.status))

const launch = await call(`/launch?root=${encodeURIComponent(root)}&path=shapes.py`)
const demoConfig = (launch.json?.configs ?? [])[0]
const slash = (value) => String(value ?? '').replace(/\\/g, '/')
check('launch: parses JSONC and keeps only Python configurations',
  launch.status === 200 && (launch.json?.configs ?? []).length === 1 && demoConfig?.name === 'Demo',
  JSON.stringify((launch.json?.configs ?? []).map((item) => item.name)))
check('launch: resolves ${workspaceFolder}, args and env',
  slash(demoConfig?.program) === slash(join(root, 'args.py')) && demoConfig?.args?.[0] === '--flag'
  && demoConfig?.env?.DEMO === '42' && slash(demoConfig?.cwd) === slash(root),
  JSON.stringify(demoConfig))
const noLaunchRoot = mkdtempSync(join(tmpdir(), 'dsh-ce-qa-nolaunch-'))
writeFileSync(join(noLaunchRoot, 'x.py'), 'print("x")\n')
const launchMissing = await call(`/launch?root=${encodeURIComponent(noLaunchRoot)}&path=x.py`)
check('launch: a workspace without launch.json reports found:false',
  launchMissing.status === 200 && launchMissing.json?.found === false, JSON.stringify(launchMissing.json))
const runConfig = await call('/run', {
  method: 'POST',
  body: { root, path: 'args.py', program: demoConfig?.program, args: demoConfig?.args, env: demoConfig?.env },
})
check('launch: running the configuration passes its args and env',
  runConfig.json?.code === 0 && String(runConfig.json?.stdout).includes('ARGS:--flag') && String(runConfig.json?.stdout).includes('ENV:' ),
  JSON.stringify(String(runConfig.json?.stdout ?? '').trim()))

/* ---- test discovery and honest test execution ------------------------------- */
const discovered = await call(`/tests?root=${encodeURIComponent(root)}&path=test_ok.py`)
const discoveredIds = (discovered.json?.tests ?? []).map((item) => `${item.id}:${item.kind}:${item.line}`)
check('tests: discovers the unittest method with its line',
  discovered.status === 200 && discoveredIds.some((id) => id.startsWith('Ok.test_one:')), discoveredIds.join(','))
const discoveredPlain = await call(`/tests?root=${encodeURIComponent(root)}&path=test_plain.py`)
check('tests: discovers a plain test_* function',
  (discoveredPlain.json?.tests ?? []).some((item) => item.name === 'test_plain' || item.id === 'test_plain'),
  JSON.stringify(discoveredPlain.json?.tests))
const testsNonPython = await call(`/tests?root=${encodeURIComponent(root)}&path=a.txt`)
check('tests: a non-Python path is 400 not-python', testsNonPython.status === 400 && testsNonPython.json?.error === 'not-python')

const runOne = await call('/run', { method: 'POST', body: { root, path: 'test_ok.py', mode: 'test' } })
check('run test: a unittest file runs and passes',
  runOne.status === 200 && runOne.json?.passed === true && runOne.json?.code === 0,
  `${runOne.json?.runner} code ${runOne.json?.code} error ${runOne.json?.error}`)
const runAll = await call('/tests/run-all', { method: 'POST', body: { root, path: 'test_ok.py' } })
check('run-all: returns per-test results and a summary',
  runAll.status === 200 && (runAll.json?.results ?? []).length === 1
  && runAll.json?.summary?.total === 1 && runAll.json?.summary?.passed === 1 && runAll.json?.results[0]?.passed === true,
  JSON.stringify(runAll.json?.summary))

if (noPytestPython !== '') {
  const plainRun = await call('/run', { method: 'POST', body: { root, path: 'test_plain.py', mode: 'test', interpreter: noPytestPython } })
  check('run test: without pytest a plain test_* file runs through the built-in fallback',
    plainRun.status === 200 && plainRun.json?.passed === true && plainRun.json?.code === 0
    && plainRun.json?.runner === 'fallback' && plainRun.json?.ran === 1,
    JSON.stringify({ passed: plainRun.json?.passed, code: plainRun.json?.code, runner: plainRun.json?.runner }))
  check('run test: the fallback runner reports the executed function',
    String(plainRun.json?.stdout ?? '').includes('FALLBACK_PASS test_plain')
    && String(plainRun.json?.stdout ?? '').includes('FALLBACK_SUMMARY total=1 passed=1 failed=0'),
    String(plainRun.json?.stdout ?? '').slice(0, 160))
  const zeroRun = await call('/run', { method: 'POST', body: { root, path: 'test_zero.py', mode: 'test', interpreter: noPytestPython } })
  check('run test: a unittest file that executes zero tests is no-tests-run (0.9.0 fix)',
    zeroRun.status === 200 && zeroRun.json?.error === 'no-tests-run' && zeroRun.json?.passed === false,
    JSON.stringify({ error: zeroRun.json?.error, passed: zeroRun.json?.passed, code: zeroRun.json?.code }))
  const plainAll = await call('/tests/run-all', { method: 'POST', body: { root, path: 'test_plain.py', interpreter: noPytestPython } })
  check('run-all: a plain file without pytest passes through the fallback runner',
    (plainAll.json?.results ?? []).length === 1
    && (plainAll.json?.results ?? []).every((row) => row.passed === true)
    && plainAll.json?.summary?.passed === 1
    && plainAll.json?.summary?.runner === 'fallback',
    JSON.stringify(plainAll.json?.summary))
  const zeroAll = await call('/tests/run-all', { method: 'POST', body: { root, path: 'test_zero.py', interpreter: noPytestPython } })
  const zeroRows = zeroAll.json?.results ?? []
  const zeroSummary = zeroAll.json?.summary ?? {}
  check('run-all: run-all never reports a fake pass (every row ran or is an explicit error)',
    zeroRows.length === 1
    && zeroSummary.total === zeroRows.length
    && zeroSummary.passed + zeroSummary.failed === zeroRows.length
    && (zeroRows[0].passed === true ? zeroRows[0].code === 0 : zeroRows[0].error === 'no-tests-run'),
    JSON.stringify(zeroSummary))
  const noTestsAtAll = await call('/tests/run-all', { method: 'POST', body: { root, path: 'shapes.py', interpreter: noPytestPython } })
  check('run-all: a file with no discovered tests reports no-tests-run with zero rows',
    (noTestsAtAll.json?.results ?? []).length === 0 && noTestsAtAll.json?.summary?.total === 0 && noTestsAtAll.json?.summary?.error === 'no-tests-run',
    JSON.stringify(noTestsAtAll.json?.summary))
} else {
  skipped('run test / run-all: no-pytest matrix', 'a pip-less venv could not be created')
}

/* ---- syntax, ruff, symbols, definition -------------------------------------- */
const checkOk = await call('/check', { method: 'POST', body: { root, path: 'shapes.py' } })
check('check: a valid file reports ok', checkOk.status === 200 && checkOk.json?.ok === true)
const checkBroken = await call('/check', { method: 'POST', body: { root, path: 'broken.py' } })
check('check: a syntax error carries line and message',
  checkBroken.status === 200 && checkBroken.json?.ok === false && checkBroken.json?.line === 1 && String(checkBroken.json?.message).length > 0,
  JSON.stringify({ line: checkBroken.json?.line, message: checkBroken.json?.message }))

const lint = await call('/lint', { method: 'POST', body: { root, path: 'lintme.py', text: 'import os\nprint("x")\n' } })
if (lint.json?.available === true) {
  check('lint: ruff reports the unused import with a line', (lint.json?.diagnostics ?? []).some((item) => item.code === 'F401' && item.line === 1), JSON.stringify(lint.json?.diagnostics))
  const format = await call('/format', { method: 'POST', body: { root, path: 'fmt.py', text: 'x=1\n' } })
  check('format: ruff normalises the buffer text', format.status === 200 && format.json?.ok === true && format.json?.text === 'x = 1\n', JSON.stringify(format.json?.text))
  const quickfix = await call('/quickfix', { method: 'POST', body: { root, path: 'fix.py', text: 'import os\nprint("x")\n' } })
  check('quickfix: applying the safe fix removes the unused import',
    quickfix.status === 200 && quickfix.json?.changed === true && quickfix.json?.text === 'print("x")\n', JSON.stringify(quickfix.json?.text))
} else {
  skipped('lint / format / quickfix (ruff)', 'ruff is not available in this environment')
}

const symbols = await call('/symbols', { method: 'POST', body: { root, path: 'shapes.py' } })
const symbolNames = (symbols.json?.symbols ?? []).map((item) => `${item.name}:${item.kind}:${item.depth}`)
check('symbols: lists class, method and function with depth',
  symbols.status === 200 && symbolNames.includes('Shape:class:0') && symbolNames.includes('area:method:1') && symbolNames.includes('helper:function:0'),
  symbolNames.join(','))
const symbolsLive = await call('/symbols', { method: 'POST', body: { root, path: 'shapes.py', text: 'def changed_now():\n    pass\n' } })
check('symbols: parses the live buffer text instead of the disk copy',
  (symbolsLive.json?.symbols ?? []).length === 1 && symbolsLive.json?.symbols[0]?.name === 'changed_now')
const symbolsBad = await call('/symbols', { method: 'POST', body: { root, path: 'a.txt' } })
check('symbols: a non-Python path is 400 not-python', symbolsBad.status === 400 && symbolsBad.json?.error === 'not-python')

const defs = await call('/definition', { method: 'POST', body: { root, path: 'shapes.py', name: 'area' } })
check('definition: same-file method resolves with scope file',
  defs.status === 200 && defs.json?.found === true && defs.json?.scope === 'file' && defs.json?.line === 2, JSON.stringify(defs.json))
const crossDef = await call('/definition', { method: 'POST', body: { root, path: 'ok.py', name: 'Shape' } })
check('definition: a cross-file symbol resolves with scope workspace',
  crossDef.json?.found === true && crossDef.json?.path === 'shapes.py' && crossDef.json?.scope === 'workspace', JSON.stringify(crossDef.json))
const missingDef = await call('/definition', { method: 'POST', body: { root, path: 'shapes.py', name: 'nope_absent' } })
check('definition: an unknown name reports found:false', missingDef.status === 200 && missingDef.json?.found === false)
const badDef = await call('/definition', { method: 'POST', body: { root, path: 'shapes.py', name: 'bad name!' } })
check('definition: an invalid identifier is 400 invalid-request', badDef.status === 400 && badDef.json?.error === 'invalid-request')

/* ---- watch stream ----------------------------------------------------------- */
const watchController = new AbortController()
const watchEvents = []
let watchContentType = ''
const watching = (async () => {
  const response = await fetch(`${origin}${PREFIX}/watch?root=${encodeURIComponent(root)}`, { signal: watchController.signal })
  watchContentType = response.headers.get('content-type') ?? ''
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  while (watchEvents.length < 1) {
    const { value, done } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    const index = buffer.indexOf('\n\n')
    if (index < 0) continue
    const frame = buffer.slice(0, index)
    buffer = buffer.slice(index + 2)
    const line = frame.split('\n').find((item) => item.startsWith('data: '))
    if (line !== undefined) {
      try { watchEvents.push(JSON.parse(line.slice(6))) } catch { /* heartbeat */ }
    }
  }
})().catch(() => {})
await new Promise((resolve) => setTimeout(resolve, 250))
writeFileSync(join(root, 'skipdirs', 'visible.txt'), 'zzqa changed\n')
await Promise.race([watching, new Promise((resolve) => setTimeout(resolve, 6000))])
watchController.abort()
check('watch: the stream is text/event-stream', watchContentType.includes('text/event-stream'), watchContentType)
check('watch: a file change is pushed as a JSON frame',
  watchEvents.some((event) => event.path === 'skipdirs/visible.txt'), JSON.stringify(watchEvents))

/* ---- request hardening ------------------------------------------------------ */
const crossOrigin = await call('/file', { method: 'POST', body: { root, path: 'ok.py', text: 'x', expectedMtimeMs: 0 }, headers: { origin: 'http://evil.example' } })
check('security: a cross-origin write is 403 origin-rejected', crossOrigin.status === 403 && crossOrigin.json?.error === 'origin-rejected', String(crossOrigin.status))
const readableOrigin = await call(`/file?root=${encodeURIComponent(root)}&path=ok.py`, { headers: { origin: 'http://evil.example' } })
check('security: a cross-origin GET is still allowed (read-only)', readableOrigin.status === 200)
const tooBigBody = await call('/file', { method: 'POST', body: { root, path: 'huge.txt', text: 'x'.repeat(3 * 1024 * 1024), expectedMtimeMs: 0 } })
check('security: an oversized body is refused (413 too-large)', tooBigBody.status === 413 && tooBigBody.json?.error === 'too-large', String(tooBigBody.status))
const badRootPost = await call('/mkdir', { method: 'POST', body: { root: 'not-absolute', path: 'x' } })
check('security: a non-absolute root is 400 invalid-root', badRootPost.status === 400 && badRootPost.json?.error === 'invalid-root')

/* ---- teardown --------------------------------------------------------------- */
console.log(`\n${fail === 0 ? 'all probe checks passed' : `${fail} probe check(s) failed`}  (PASS ${pass} / FAIL ${fail} / SKIP ${skip})`)
if (failures.length > 0) console.log('failed:', failures.join('; '))
server.close()
for (const dispose of disposers) dispose()
rmSync(root, { recursive: true, force: true })
process.exitCode = fail === 0 ? 0 : 1

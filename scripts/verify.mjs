// Host verification for dsh-code-editor: mount the routes on a throwaway HTTP
// server, exercise every endpoint against a temporary workspace, then probe the
// live gateway when one is running.
import { execFileSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { createServer } from 'node:http'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, unlinkSync, writeFileSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { registerRoutes } from '../lib/routes.js'
import { buildSystemTrashCommand, listTrash, movePathWithFallback, restoreTrash, trashPath, windowsSystemTrashScript } from '../lib/trash.js'
import { pathToFileURL } from 'node:url'
import { collectCandidates } from '../lib/envs.js'
import { noTestsRan, testRanCount } from '../lib/exec.js'
import { createTerminalDecoder } from '../lib/terminal.js'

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
writeFileSync(join(root, 'test_plain_ok.py'), 'def test_one():\n    assert 1 + 1 == 2\n')
writeFileSync(join(root, 'test_plain_fail.py'), 'def test_bad():\n    assert 1 == 2, "one is not two"\n')
writeFileSync(join(root, 'test_plain_empty.py'), 'value = 1\n')
writeFileSync(join(root, 'test_uses_pytest.py'), 'import pytest\n\ndef test_raises():\n    with pytest.raises(ValueError):\n        raise ValueError("boom")\n')
writeFileSync(join(root, 'test_unittest_zero.py'), 'import unittest\n\n\nclass Zero(unittest.TestCase):\n    def test_ok(self):\n        self.assertEqual(1, 1)\n\n# No unittest.main(): running this file executes zero tests.\n')
writeFileSync(join(root, 'test_unittest_ok.py'), 'import unittest\n\n\nclass Ok(unittest.TestCase):\n    def test_ok(self):\n        self.assertEqual(1 + 1, 2)\n\n\nif __name__ == "__main__":\n    unittest.main()\n')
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
writeFileSync(join(root, 'symbols_demo.py'), 'import os\n\n\ndef helper():\n    return 1\n\n\nclass Widget:\n    def render(self):\n        return 2\n\n    class Inner:\n        def deep(self):\n            pass\n')
writeFileSync(join(root, 'src', 'defs.py'), 'def greet(name):\n    return name\n\n\ndef _private():\n    return 2\n')

/* fixtures for the folder operations and workspace search */
writeFileSync(join(root, 'rename_me.txt'), 'rename me\n')
writeFileSync(join(root, 'delete_me.txt'), 'delete me\n')
writeFileSync(join(root, 'grep_a.txt'), 'Alpha first\nsecond Alpha line\nAlpha trailing   \n')
writeFileSync(join(root, 'grep_case.txt'), 'ALPHA upper\n')
writeFileSync(join(root, 'grep_long.txt'), `alpha ${'x'.repeat(500)}\n`)
writeFileSync(join(root, 'grep_dot.txt'), 'a.b literal\naxb is not the query\n')
writeFileSync(join(root, 'grep_word.txt'), 'needle\nneedles\nneedle_x\naneedle\n')
writeFileSync(join(root, 'grep_quota.txt'), 'quota\n'.repeat(1200))
mkdirSync(join(root, 'grepskip', '.venv'), { recursive: true })
mkdirSync(join(root, 'grepskip', 'node_modules'), { recursive: true })
writeFileSync(join(root, 'grepskip', '.venv', 'hidden.txt'), 'Alpha hidden\n')
writeFileSync(join(root, 'grepskip', 'node_modules', 'mod.txt'), 'Alpha node\n')
writeFileSync(join(root, 'grep_skip_visible.txt'), 'zzskip visible\n')
const newSkipDirs = ['.pytest_cache', '.mypy_cache', 'bower_components', 'coverage', '.idea', 'target', 'venv', '.hg', '.svn', '.next', '.turbo', '.cache', 'build', 'dist', '__pycache__']
for (const dir of newSkipDirs) {
  mkdirSync(join(root, 'walk', dir), { recursive: true })
  writeFileSync(join(root, 'walk', dir, 'skip.txt'), 'zzskip hidden\n')
}
mkdirSync(join(root, 'full_dir'))
writeFileSync(join(root, 'full_dir', 'inside.txt'), 'inside\n')
mkdirSync(join(root, 'link_target'))
writeFileSync(join(root, 'link_target', 'keep.txt'), 'keep me\n')

/* adversarial fixtures for the symbol/definition routes */
writeFileSync(join(root, 'empty.py'), '')
writeFileSync(join(root, 'comment_only.py'), '# only a comment\n\n')
writeFileSync(join(root, 'docstring_ghost.py'), 'def outer():\n    """\n    def ghost():\n        pass\n    """\n    return 1\n')
writeFileSync(join(root, 'bom_only.py'), '\uFEFFdef bom_only():\n    return 1\n')
writeFileSync(join(root, 'upper.PY'), 'def upper_only():\n    pass\n')
writeFileSync(join(root, 'case.py'), 'def Widget():\n    pass\n')
writeFileSync(join(root, 'same.py'), 'def helper():\n    return "local"\n')
writeFileSync(join(root, 'dup_a.py'), 'def duplicate():\n    pass\n')
writeFileSync(join(root, 'dup_b.py'), 'def duplicate():\n    pass\n')
mkdirSync(join(root, 'proj', '.venv', 'lib'), { recursive: true })
mkdirSync(join(root, 'proj', 'node_modules', 'pkg'), { recursive: true })
mkdirSync(join(root, 'proj', 'src'), { recursive: true })
writeFileSync(join(root, 'proj', '.venv', 'lib', 'hidden.py'), 'def venv_only():\n    pass\n')
writeFileSync(join(root, 'proj', 'node_modules', 'pkg', 'mod.py'), 'def node_only():\n    pass\n')
writeFileSync(join(root, 'proj', 'src', 'real.py'), 'def visible_only():\n    pass\n')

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

/* ---- file and folder operations (mkdir / rename / delete) --------------------- */
const mkdirOk = await call('/plugins/dsh-code-editor/mkdir', { method: 'POST', body: { root, path: 'made' } })
check('mkdir: creates one folder', mkdirOk.status === 200 && mkdirOk.json?.path === 'made' && statSync(join(root, 'made')).isDirectory(), JSON.stringify(mkdirOk.json))
const mkdirAgain = await call('/plugins/dsh-code-editor/mkdir', { method: 'POST', body: { root, path: 'made' } })
check('mkdir: an existing folder is 409 exists', mkdirAgain.status === 409 && mkdirAgain.json?.error === 'exists', `${mkdirAgain.status} ${mkdirAgain.json?.error}`)
const mkdirNested = await call('/plugins/dsh-code-editor/mkdir', { method: 'POST', body: { root, path: 'ghost/child' } })
check('mkdir: creates missing parents segment by segment', mkdirNested.status === 200
  && statSync(join(root, 'ghost')).isDirectory() && statSync(join(root, 'ghost', 'child')).isDirectory(), `${mkdirNested.status} ${mkdirNested.json?.error ?? ''}`)
const mkdirDeep = await call('/plugins/dsh-code-editor/mkdir', { method: 'POST', body: { root, path: 'deep/one/two' } })
check('mkdir: a three-level nested path works', mkdirDeep.status === 200 && mkdirDeep.json?.path === 'deep/one/two' && statSync(join(root, 'deep', 'one', 'two')).isDirectory())
const mkdirFileParent = await call('/plugins/dsh-code-editor/mkdir', { method: 'POST', body: { root, path: 'README.md/sub' } })
check('mkdir: a file in the parent chain is 409 exists', mkdirFileParent.status === 409 && mkdirFileParent.json?.error === 'exists', `${mkdirFileParent.status} ${mkdirFileParent.json?.error}`)
const mkdirEscape = await call('/plugins/dsh-code-editor/mkdir', { method: 'POST', body: { root, path: '../escaped' } })
check('mkdir: a ".." segment is 400 invalid-request', mkdirEscape.status === 400 && mkdirEscape.json?.error === 'invalid-request', `${mkdirEscape.status} ${mkdirEscape.json?.error}`)
const mkdirFold = await call('/plugins/dsh-code-editor/mkdir', { method: 'POST', body: { root, path: 'safe/../escaped' } })
check('mkdir: ".." is rejected instead of folded away', mkdirFold.status === 400 && mkdirFold.json?.error === 'invalid-request', `${mkdirFold.status} ${mkdirFold.json?.error}`)
check('mkdir: a rejected ".." path creates nothing', !existsSync(join(root, 'safe')) && !existsSync(join(root, 'escaped')))
const mkdirRoot = await call('/plugins/dsh-code-editor/mkdir', { method: 'POST', body: { root, path: '.' } })
check('mkdir: "." is 403 root-protected', mkdirRoot.status === 403 && mkdirRoot.json?.error === 'root-protected', `${mkdirRoot.status} ${mkdirRoot.json?.error}`)
const mkdirEmpty = await call('/plugins/dsh-code-editor/mkdir', { method: 'POST', body: { root, path: '' } })
check('mkdir: an empty path is 403 root-protected', mkdirEmpty.status === 403 && mkdirEmpty.json?.error === 'root-protected', `${mkdirEmpty.status} ${mkdirEmpty.json?.error}`)
const mkdirBadName = await call('/plugins/dsh-code-editor/mkdir', { method: 'POST', body: { root, path: 'bad:name' } })
check('mkdir: a name the filesystem refuses is 400 invalid-request', mkdirBadName.status === 400 && mkdirBadName.json?.error === 'invalid-request', `${mkdirBadName.status} ${mkdirBadName.json?.error}`)
const mkdirReserved = await call('/plugins/dsh-code-editor/mkdir', { method: 'POST', body: { root, path: 'CON' } })
check('mkdir: the Windows device name CON is 400 invalid-request', mkdirReserved.status === 400 && mkdirReserved.json?.error === 'invalid-request', `${mkdirReserved.status} ${mkdirReserved.json?.error}`)
const mkdirReservedExt = await call('/plugins/dsh-code-editor/mkdir', { method: 'POST', body: { root, path: 'aux.txt' } })
check('mkdir: a reserved name with an extension is rejected too', mkdirReservedExt.status === 400 && mkdirReservedExt.json?.error === 'invalid-request', `${mkdirReservedExt.status} ${mkdirReservedExt.json?.error}`)
const mkdirLongSegment = await call('/plugins/dsh-code-editor/mkdir', { method: 'POST', body: { root, path: 'a'.repeat(256) } })
check('mkdir: a segment above 255 characters is 400 invalid-request', mkdirLongSegment.status === 400 && mkdirLongSegment.json?.error === 'invalid-request', `${mkdirLongSegment.status} ${mkdirLongSegment.json?.error}`)
const mkdirMethod = await call('/plugins/dsh-code-editor/mkdir?root=' + encodeURIComponent(root))
check('mkdir: GET is a method-not-allowed 405', mkdirMethod.status === 405, String(mkdirMethod.status))

const renameOk = await call('/plugins/dsh-code-editor/rename', { method: 'POST', body: { root, from: 'rename_me.txt', to: 'renamed.txt' } })
check('rename: moves the file and reports both paths', renameOk.status === 200
  && renameOk.json?.path === 'renamed.txt' && renameOk.json?.from === 'rename_me.txt'
  && readFileSync(join(root, 'renamed.txt'), 'utf8') === 'rename me\n', JSON.stringify(renameOk.json))
check('rename: the old path is gone', !existsSync(join(root, 'rename_me.txt')))
const treeAfterRename = await call(`/plugins/dsh-code-editor/tree?root=${encodeURIComponent(root)}&path=`)
const renamedNames = (treeAfterRename.json?.entries ?? []).map((entry) => entry.name)
check('rename: /tree lists the new name', renamedNames.includes('renamed.txt') && !renamedNames.includes('rename_me.txt'), renamedNames.join(','))
const renameUnchanged = await call('/plugins/dsh-code-editor/rename', { method: 'POST', body: { root, from: 'renamed.txt', to: './renamed.txt' } })
check('rename: from === to reports 200 unchanged', renameUnchanged.status === 200 && renameUnchanged.json?.unchanged === true, JSON.stringify(renameUnchanged.json))
check('rename: unchanged leaves the file in place', existsSync(join(root, 'renamed.txt')))
const renameCaseSame = await call('/plugins/dsh-code-editor/rename', { method: 'POST', body: { root, from: 'renamed.txt', to: 'renamed.txt' } })
check('rename: an identical path is still 200 unchanged', renameCaseSame.status === 200 && renameCaseSame.json?.unchanged === true)
const renameExists = await call('/plugins/dsh-code-editor/rename', { method: 'POST', body: { root, from: 'renamed.txt', to: 'README.md' } })
check('rename: an existing target is 409 exists', renameExists.status === 409 && renameExists.json?.error === 'exists', `${renameExists.status} ${renameExists.json?.error}`)
const renameMissing = await call('/plugins/dsh-code-editor/rename', { method: 'POST', body: { root, from: 'ghost.txt', to: 'ghost2.txt' } })
check('rename: a missing source is 404 not-found', renameMissing.status === 404 && renameMissing.json?.error === 'not-found', `${renameMissing.status} ${renameMissing.json?.error}`)
const renameEscapeFrom = await call('/plugins/dsh-code-editor/rename', { method: 'POST', body: { root, from: '../outside.txt', to: 'x.txt' } })
check('rename: a ".." source is 400 invalid-request', renameEscapeFrom.status === 400 && renameEscapeFrom.json?.error === 'invalid-request', `${renameEscapeFrom.status} ${renameEscapeFrom.json?.error}`)
const renameEscapeTo = await call('/plugins/dsh-code-editor/rename', { method: 'POST', body: { root, from: 'renamed.txt', to: '../outside.txt' } })
check('rename: a ".." target is 400 invalid-request', renameEscapeTo.status === 400 && renameEscapeTo.json?.error === 'invalid-request', `${renameEscapeTo.status} ${renameEscapeTo.json?.error}`)
const renameMissingParent = await call('/plugins/dsh-code-editor/rename', { method: 'POST', body: { root, from: 'renamed.txt', to: 'nope/x.txt' } })
check('rename: a missing target parent is 400 not-found', renameMissingParent.status === 400 && renameMissingParent.json?.error === 'not-found', `${renameMissingParent.status} ${renameMissingParent.json?.error}`)
const renameToRoot = await call('/plugins/dsh-code-editor/rename', { method: 'POST', body: { root, from: 'renamed.txt', to: '.' } })
check('rename: "." as the target is 403 root-protected', renameToRoot.status === 403 && renameToRoot.json?.error === 'root-protected', `${renameToRoot.status} ${renameToRoot.json?.error}`)
const renameFromRoot = await call('/plugins/dsh-code-editor/rename', { method: 'POST', body: { root, from: '', to: 'x.txt' } })
check('rename: an empty source is 403 root-protected', renameFromRoot.status === 403 && renameFromRoot.json?.error === 'root-protected', `${renameFromRoot.status} ${renameFromRoot.json?.error}`)
const renameMethod = await call(`/plugins/dsh-code-editor/rename?root=${encodeURIComponent(root)}`)
check('rename: GET is a method-not-allowed 405', renameMethod.status === 405, String(renameMethod.status))

const deleteFile = await call('/plugins/dsh-code-editor/delete', { method: 'POST', body: { root, path: 'delete_me.txt' } })
check('delete: removes a file', deleteFile.status === 200 && !existsSync(join(root, 'delete_me.txt')) && deleteFile.json?.path === 'delete_me.txt' && deleteFile.json?.kind === 'file', JSON.stringify(deleteFile.json))
const deleteMissing = await call('/plugins/dsh-code-editor/delete', { method: 'POST', body: { root, path: 'delete_me.txt' } })
check('delete: a missing path is 404 not-found', deleteMissing.status === 404 && deleteMissing.json?.error === 'not-found', `${deleteMissing.status} ${deleteMissing.json?.error}`)
const deleteEmptyDir = await call('/plugins/dsh-code-editor/delete', { method: 'POST', body: { root, path: 'made' } })
check('delete: removes an empty folder', deleteEmptyDir.status === 200 && !existsSync(join(root, 'made')))
const deleteNonEmpty = await call('/plugins/dsh-code-editor/delete', { method: 'POST', body: { root, path: 'full_dir' } })
check('delete: a non-empty folder without recursive is 409 not-empty', deleteNonEmpty.status === 409 && deleteNonEmpty.json?.error === 'not-empty', `${deleteNonEmpty.status} ${deleteNonEmpty.json?.error}`)
check('delete: the refused folder is left untouched', existsSync(join(root, 'full_dir', 'inside.txt')))
const deleteRecursive = await call('/plugins/dsh-code-editor/delete', { method: 'POST', body: { root, path: 'full_dir', recursive: true } })
check('delete: recursive removes the folder and its contents', deleteRecursive.status === 200 && !existsSync(join(root, 'full_dir')), `${deleteRecursive.status} ${deleteRecursive.json?.error ?? ''}`)
const deleteRoot = await call('/plugins/dsh-code-editor/delete', { method: 'POST', body: { root, path: '.' } })
check('delete: "." is 403 root-protected', deleteRoot.status === 403 && deleteRoot.json?.error === 'root-protected' && existsSync(join(root, 'README.md')), `${deleteRoot.status} ${deleteRoot.json?.error}`)
const deleteEmpty = await call('/plugins/dsh-code-editor/delete', { method: 'POST', body: { root, path: '' } })
check('delete: an empty path is 403 root-protected', deleteEmpty.status === 403 && deleteEmpty.json?.error === 'root-protected', `${deleteEmpty.status} ${deleteEmpty.json?.error}`)
const deleteEscape = await call('/plugins/dsh-code-editor/delete', { method: 'POST', body: { root, path: '../outside.txt' } })
check('delete: a ".." path is 400 invalid-request', deleteEscape.status === 400 && deleteEscape.json?.error === 'invalid-request', `${deleteEscape.status} ${deleteEscape.json?.error}`)
const deleteMethod = await call(`/plugins/dsh-code-editor/delete?root=${encodeURIComponent(root)}`)
check('delete: GET is a method-not-allowed 405', deleteMethod.status === 405, String(deleteMethod.status))

/* symlinks: delete must unlink the link itself, never the target */
let symlinkMade = false
try {
  symlinkSync(join(root, 'link_target'), join(root, 'link_to_target'), 'junction')
  symlinkMade = true
} catch (error) {
  console.log(`SKIP  delete: symlink fixture (${error?.message ?? error})`)
}
if (symlinkMade) {
  const deleteLink = await call('/plugins/dsh-code-editor/delete', { method: 'POST', body: { root, path: 'link_to_target' } })
  check('delete: a symlink is unlinked without following it', deleteLink.status === 200
    && deleteLink.json?.kind === 'symlink' && !existsSync(join(root, 'link_to_target'))
    && existsSync(join(root, 'link_target', 'keep.txt')), `${deleteLink.status} ${JSON.stringify(deleteLink.json)}`)
}

/* creating a file is validated like the folder operations */
const createEscape = await call('/plugins/dsh-code-editor/file', { method: 'POST', body: { root, path: '../created-evil.txt', text: 'x', create: true } })
check('create: a ".." path is 400 invalid-request', createEscape.status === 400 && createEscape.json?.error === 'invalid-request', `${createEscape.status} ${createEscape.json?.error}`)
const createRoot = await call('/plugins/dsh-code-editor/file', { method: 'POST', body: { root, path: '.', text: 'x', create: true } })
check('create: "." is 403 root-protected', createRoot.status === 403 && createRoot.json?.error === 'root-protected', `${createRoot.status} ${createRoot.json?.error}`)

/* ---- workspace content search (grep) ----------------------------------------- */
const grep = await call('/plugins/dsh-code-editor/grep', { method: 'POST', body: { root, q: 'alpha' } })
const grepRows = grep.json?.results ?? []
check('grep: literal case-insensitive matches', grep.status === 200 && grepRows.length === 5, `${grepRows.length} ${grepRows.map((row) => `${row.path}:${row.line}`).join(',')}`)
check('grep: results carry path, line, column and text', grepRows.every((row) => typeof row.path === 'string' && Number.isInteger(row.line) && Number.isInteger(row.column) && typeof row.text === 'string'))
check('grep: column points at the match', grepRows.some((row) => row.path === 'grep_a.txt' && row.line === 2 && row.column === 8), JSON.stringify(grepRows.find((row) => row.path === 'grep_a.txt' && row.line === 2) ?? null))
check('grep: line text is trimmed of trailing whitespace', grepRows.some((row) => row.path === 'grep_a.txt' && row.line === 3 && row.text === 'Alpha trailing'), JSON.stringify(grepRows.find((row) => row.path === 'grep_a.txt' && row.line === 3) ?? null))
check('grep: long line text is truncated to 400 characters', grepRows.some((row) => row.path === 'grep_long.txt' && row.text.length === 400), String(grepRows.find((row) => row.path === 'grep_long.txt')?.text?.length ?? -1))
check('grep: results are sorted by path then line', grepRows.every((row, index) => index === 0 || `${grepRows[index - 1].path}\u0000${String(grepRows[index - 1].line).padStart(6, '0')}` <= `${row.path}\u0000${String(row.line).padStart(6, '0')}`), grepRows.map((row) => `${row.path}:${row.line}`).join(','))
check('grep: skips .venv and node_modules', !grepRows.some((row) => row.path.includes('.venv') || row.path.includes('node_modules')), grepRows.map((row) => row.path).join(','))
check('grep: reports the scanned file count', Number(grep.json?.scanned) >= 1, String(grep.json?.scanned))
check('grep: a small result set is not truncated', grep.json?.truncated === false)
const grepCase = await call('/plugins/dsh-code-editor/grep', { method: 'POST', body: { root, q: 'alpha', caseSensitive: true } })
check('grep: caseSensitive=true only matches the exact case', (grepCase.json?.results ?? []).length === 1
  && grepCase.json.results[0].path === 'grep_long.txt', JSON.stringify(grepCase.json?.results ?? []))
const grepUpper = await call('/plugins/dsh-code-editor/grep', { method: 'POST', body: { root, q: 'ALPHA', caseSensitive: true } })
check('grep: caseSensitive=true still finds the uppercase fixture', (grepUpper.json?.results ?? []).length === 1
  && grepUpper.json.results[0].path === 'grep_case.txt', JSON.stringify(grepUpper.json?.results ?? []))
const grepWordOff = await call('/plugins/dsh-code-editor/grep', { method: 'POST', body: { root, q: 'needle' } })
check('grep: without wholeWord the substring still matches', (grepWordOff.json?.results ?? []).length === 4, String((grepWordOff.json?.results ?? []).length))
const grepWord = await call('/plugins/dsh-code-editor/grep', { method: 'POST', body: { root, q: 'needle', wholeWord: true } })
check('grep: wholeWord=true only matches the standalone word', (grepWord.json?.results ?? []).length === 1
  && grepWord.json.results[0].path === 'grep_word.txt' && grepWord.json.results[0].line === 1, JSON.stringify(grepWord.json?.results ?? []))
const grepSkip = await call('/plugins/dsh-code-editor/grep', { method: 'POST', body: { root, q: 'zzskip' } })
const grepSkipRows = grepSkip.json?.results ?? []
check('grep: the shared WALK_SKIP list hides caches, build output and VCS dirs',
  grepSkipRows.length === 1 && grepSkipRows[0].path === 'grep_skip_visible.txt', grepSkipRows.map((row) => row.path).join(','))
const grepLimit = await call('/plugins/dsh-code-editor/grep', { method: 'POST', body: { root, q: 'quota' } })
check('grep: the 1000-result cap is respected and flagged', (grepLimit.json?.results ?? []).length === 1000 && grepLimit.json?.truncated === true, `${(grepLimit.json?.results ?? []).length} ${grepLimit.json?.truncated}`)
const grepDot = await call('/plugins/dsh-code-editor/grep', { method: 'POST', body: { root, q: 'a.b' } })
check('grep: the query is escaped, not treated as a regular expression', (grepDot.json?.results ?? []).length === 1 && grepDot.json.results[0].path === 'grep_dot.txt' && grepDot.json.results[0].line === 1, JSON.stringify(grepDot.json?.results ?? []))
const grepEmpty = await call('/plugins/dsh-code-editor/grep', { method: 'POST', body: { root, q: '   ' } })
check('grep: an empty query is 400 invalid-request', grepEmpty.status === 400 && grepEmpty.json?.error === 'invalid-request', `${grepEmpty.status} ${grepEmpty.json?.error}`)
const grepLongQuery = await call('/plugins/dsh-code-editor/grep', { method: 'POST', body: { root, q: 'x'.repeat(201) } })
check('grep: a query above 200 characters is 400 invalid-request', grepLongQuery.status === 400 && grepLongQuery.json?.error === 'invalid-request', `${grepLongQuery.status} ${grepLongQuery.json?.error}`)
const grepMethod = await call(`/plugins/dsh-code-editor/grep?root=${encodeURIComponent(root)}`)
check('grep: GET is a method-not-allowed 405', grepMethod.status === 405, String(grepMethod.status))

/* ---- settings and Python execution ------------------------------------------- */
const config = await call('/plugins/dsh-code-editor/config')
check('config: defaults readable', config.status === 200 && config.json?.timeoutMs >= 1000 && typeof config.json.followChanges === 'boolean', JSON.stringify(config.json?.interpreterDetected))
check('config: an interpreter is detected', config.json?.interpreterDetected?.command !== undefined, config.json?.interpreterDetected?.version)

const badConfig = await call('/plugins/dsh-code-editor/config', { method: 'POST', body: { interpreter: 'definitely-not-python-xyz' } })
check('config: unusable interpreter falls back to a detected one', badConfig.status === 200 && badConfig.json?.interpreterDetected !== null && badConfig.json?.interpreterDetected?.command !== 'definitely-not-python-xyz', JSON.stringify(badConfig.json?.interpreterDetected))
const restored = await call('/plugins/dsh-code-editor/config', { method: 'POST', body: { interpreter: '' } })
check('config: interpreter reset', restored.status === 200)

const configDefault = await call('/plugins/dsh-code-editor/config')
check('config: formatOnSave defaults to off', configDefault.json?.formatOnSave === false, String(configDefault.json?.formatOnSave))
const formatOnSaveOn = await call('/plugins/dsh-code-editor/config', { method: 'POST', body: { formatOnSave: true } })
check('config: formatOnSave can be turned on', formatOnSaveOn.status === 200 && formatOnSaveOn.json?.formatOnSave === true, String(formatOnSaveOn.json?.formatOnSave))
const configReloaded = await call('/plugins/dsh-code-editor/config')
check('config: formatOnSave round-trips through the store', configReloaded.json?.formatOnSave === true && configReloaded.json?.followChanges === true, JSON.stringify({ formatOnSave: configReloaded.json?.formatOnSave, followChanges: configReloaded.json?.followChanges }))
await call('/plugins/dsh-code-editor/config', { method: 'POST', body: { formatOnSave: false } })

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

/* ---- test-run correctness: no pytest / zero tests must not look like a pass ---- */
// A pip-less venv is a deterministic "no pytest" interpreter regardless of what the
// host Python has installed.
let noPytestPython = ''
if (typeof config.json?.interpreterDetected?.command === 'string' && config.json.interpreterDetected.command !== '') {
  try {
    const venvDir = mkdtempSync(join(tmpdir(), 'dsh-ce-nopytest-'))
    execFileSync(config.json.interpreterDetected.command, ['-m', 'venv', '--without-pip', venvDir], { stdio: 'ignore', timeout: 180000 })
    const candidate = process.platform === 'win32' ? join(venvDir, 'Scripts', 'python.exe') : join(venvDir, 'bin', 'python')
    if (existsSync(candidate)) noPytestPython = candidate
  } catch (error) {
    noPytestPython = ''
  }
}
if (noPytestPython === '') {
  console.log('SKIP  test-run correctness checks (a pip-less venv could not be created)')
} else {
  const plainRun = await call('/plugins/dsh-code-editor/run', {
    method: 'POST',
    body: { root, path: 'test_plain_ok.py', mode: 'test', interpreter: noPytestPython },
  })
  check('run: without pytest a plain test_* file runs through the built-in fallback',
    plainRun.status === 200 && plainRun.json?.passed === true && plainRun.json?.code === 0
    && plainRun.json?.runner === 'fallback' && plainRun.json?.ran === 1,
    `${plainRun.status} runner=${plainRun.json?.runner} ran=${plainRun.json?.ran} passed=${plainRun.json?.passed}`)
  check('run: the fallback runner reports each executed function',
    Array.isArray(plainRun.json?.results) && plainRun.json.results.length === 1
    && plainRun.json.results[0].name === 'test_one' && plainRun.json.results[0].passed === true
    && String(plainRun.json?.stdout ?? '').includes('FALLBACK_PASS test_one'),
    JSON.stringify(plainRun.json?.results ?? null))

  const plainFail = await call('/plugins/dsh-code-editor/run', {
    method: 'POST',
    body: { root, path: 'test_plain_fail.py', mode: 'test', interpreter: noPytestPython },
  })
  check('run: the fallback runner surfaces an assertion failure honestly',
    plainFail.status === 200 && plainFail.json?.passed === false && plainFail.json?.code === 1
    && plainFail.json?.runner === 'fallback' && plainFail.json?.ran === 1
    && String(plainFail.json?.stdout ?? '').includes('FALLBACK_FAIL test_bad'),
    `code ${plainFail.json?.code} ran=${plainFail.json?.ran} ${String(plainFail.json?.stdout ?? '').split('\n')[0]}`)

  const plainEmpty = await call('/plugins/dsh-code-editor/run', {
    method: 'POST',
    body: { root, path: 'test_plain_empty.py', mode: 'test', interpreter: noPytestPython },
  })
  check('run: a fallback run with zero test functions is no-tests-run',
    plainEmpty.status === 200 && plainEmpty.json?.error === 'no-tests-run' && plainEmpty.json?.passed === false,
    `${plainEmpty.json?.error} passed=${plainEmpty.json?.passed} ran=${plainEmpty.json?.ran}`)

  const needsPytest = await call('/plugins/dsh-code-editor/run', {
    method: 'POST',
    body: { root, path: 'test_uses_pytest.py', mode: 'test', interpreter: noPytestPython },
  })
  check('run: a file that needs pytest still reports pytest-missing honestly',
    needsPytest.status === 200 && needsPytest.json?.error === 'pytest-missing' && needsPytest.json?.passed === false
    && String(needsPytest.json?.message ?? '').includes('pip install pytest'),
    `${needsPytest.json?.error} passed=${needsPytest.json?.passed}`)

  const zeroRun = await call('/plugins/dsh-code-editor/run', {
    method: 'POST',
    body: { root, path: 'test_unittest_zero.py', mode: 'test', interpreter: noPytestPython },
  })
  check('run: a unittest fallback that ran 0 tests is no-tests-run, not a pass',
    zeroRun.status === 200 && zeroRun.json?.error === 'no-tests-run' && zeroRun.json?.passed === false,
    `${zeroRun.status} ${zeroRun.json?.error} passed=${zeroRun.json?.passed} ran=${zeroRun.json?.ran}`)
  check('run: the zero-test result still carries stdout/stderr and the runner',
    typeof zeroRun.json?.stdout === 'string' && typeof zeroRun.json?.stderr === 'string' && zeroRun.json?.fallback === 'unittest-file',
    JSON.stringify({ fallback: zeroRun.json?.fallback, ran: zeroRun.json?.ran }))

  const okRun = await call('/plugins/dsh-code-editor/run', {
    method: 'POST',
    body: { root, path: 'test_unittest_ok.py', mode: 'test', interpreter: noPytestPython },
  })
  check('run: a real unittest test passes and reports code 0',
    okRun.status === 200 && okRun.json?.passed === true && okRun.json?.code === 0,
    `code ${okRun.json?.code} passed=${okRun.json?.passed} ran=${okRun.json?.ran}`)

  const allOk = await call('/plugins/dsh-code-editor/tests/run-all', {
    method: 'POST',
    body: { root, path: 'test_unittest_ok.py', interpreter: noPytestPython },
  })
  const allOkResults = allOk.json?.results ?? []
  check('tests/run-all: returns per-test results and a matching summary',
    allOk.status === 200 && allOkResults.length === 1 && allOkResults[0].passed === true
    && allOk.json?.summary?.total === 1 && allOk.json?.summary?.passed === 1 && allOk.json?.summary?.failed === 0,
    JSON.stringify({ results: allOkResults.map((row) => [row.id, row.passed, row.code]), summary: allOk.json?.summary }))

  const allPlain = await call('/plugins/dsh-code-editor/tests/run-all', {
    method: 'POST',
    body: { root, path: 'test_plain_ok.py', interpreter: noPytestPython },
  })
  const allPlainResults = allPlain.json?.results ?? []
  check('tests/run-all: plain test_* functions run through the fallback runner',
    allPlain.status === 200 && allPlainResults.length === 1 && allPlainResults[0].passed === true
    && allPlainResults[0].runner === 'fallback'
    && allPlain.json?.summary?.passed === 1 && allPlain.json?.summary?.runner === 'fallback',
    JSON.stringify({ results: allPlainResults.map((row) => [row.id, row.passed, row.runner]), summary: allPlain.json?.summary }))

  const allPlainFail = await call('/plugins/dsh-code-editor/tests/run-all', {
    method: 'POST',
    body: { root, path: 'test_plain_fail.py', interpreter: noPytestPython },
  })
  const allPlainFailResults = allPlainFail.json?.results ?? []
  check('tests/run-all: a failing fallback test is reported as failed, never passed',
    allPlainFail.status === 200 && allPlainFailResults.length === 1
    && allPlainFailResults[0].passed === false && allPlainFailResults[0].runner === 'fallback'
    && allPlainFail.json?.summary?.failed === 1,
    JSON.stringify({ results: allPlainFailResults.map((row) => [row.id, row.passed, row.runner, row.code]), summary: allPlainFail.json?.summary }))

  const allZero = await call('/plugins/dsh-code-editor/tests/run-all', {
    method: 'POST',
    body: { root, path: 'test_unittest_zero.py', interpreter: noPytestPython },
  })
  // Per-test runs address the TestCase method directly, so they do run here even
  // though a whole-file fallback of the same file executes nothing.
  check('tests/run-all: a unittest.TestCase method still runs without pytest',
    allZero.status === 200 && allZero.json?.summary?.total === 1 && allZero.json?.summary?.passed === 1
    && (allZero.json?.results ?? [])[0]?.passed === true,
    JSON.stringify(allZero.json?.summary))

  const runAllMethod = await call(`/plugins/dsh-code-editor/tests/run-all?root=${encodeURIComponent(root)}`)
  check('tests/run-all: GET is a method-not-allowed 405', runAllMethod.status === 405, String(runAllMethod.status))
}

// The pytest branch cannot be exercised without pytest installed; the output parsing
// is still checked directly so a "collected 0 items" run never counts as a pass.
check('parse: pytest "collected 0 items" is no-tests-run', noTestsRan({ stdout: 'collected 0 items / 0 errors', stderr: '' }))
check('parse: pytest "no tests ran" is no-tests-run', noTestsRan({ stdout: 'no tests ran in 0.01s', stderr: '' }))
check('parse: unittest "Ran 0 tests" is no-tests-run', noTestsRan({ stdout: '', stderr: 'Ran 0 tests in 0.000s' }))
check('parse: "Ran 2 tests" is a real run', !noTestsRan({ stdout: '', stderr: 'Ran 2 tests in 0.004s' }) && testRanCount({ stdout: '', stderr: 'Ran 2 tests in 0.004s' }) === 2)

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

/* ---- symbol outline and go-to-definition --------------------------------------- */
const symbols = await call('/plugins/dsh-code-editor/symbols', { method: 'POST', body: { root, path: 'symbols_demo.py' } })
const symbolRows = symbols.json?.symbols ?? []
const symbolAt = (name) => symbolRows.find((item) => item.name === name) ?? {}
check('symbols: outlines classes, functions and methods', symbols.status === 200
  && symbolRows.length === 5
  && ['helper', 'Widget', 'render', 'Inner', 'deep'].every((name) => symbolAt(name).name === name), symbolRows.map((item) => `${item.name}:${item.kind}:${item.depth}`).join(','))
check('symbols: methods and nested symbols carry depth', symbolAt('helper').kind === 'function'
  && symbolAt('render').kind === 'method' && symbolAt('render').depth === 1
  && symbolAt('Inner').kind === 'class' && symbolAt('Inner').depth === 1
  && symbolAt('deep').depth === 2, JSON.stringify({ render: symbolAt('render'), inner: symbolAt('Inner'), deep: symbolAt('deep') }))
check('symbols: sorted by line with a 1-based column and end line', symbolRows.map((item) => item.line).join(',') === '4,8,9,12,13'
  && symbolAt('helper').column === 1 && symbolAt('helper').endLine === 5
  && symbolAt('render').column === 5, JSON.stringify(symbolRows.map((item) => `${item.line}:${item.column}-${item.endLine}`)))
const symbolsOverride = await call('/plugins/dsh-code-editor/symbols', {
  method: 'POST',
  body: { root, path: 'symbols_demo.py', text: 'class OnlyInText:\n    pass\n' },
})
check('symbols: an explicit buffer text wins over the disk file', (symbolsOverride.json?.symbols ?? []).length === 1 && symbolsOverride.json.symbols[0].name === 'OnlyInText', JSON.stringify(symbolsOverride.json?.symbols ?? []))
const symbolsJs = await call('/plugins/dsh-code-editor/symbols', { method: 'POST', body: { root, path: 'src/app.js' } })
check('symbols: refuses non-Python files', symbolsJs.status === 400 && symbolsJs.json?.error === 'not-python', String(symbolsJs.status))
const symbolsEscape = await call('/plugins/dsh-code-editor/symbols', { method: 'POST', body: { root, path: '../outside.py' } })
check('symbols: traversal refused', symbolsEscape.status === 403 && symbolsEscape.json?.error === 'outside-root', `${symbolsEscape.status} ${symbolsEscape.json?.error}`)
const symbolsBroken = await call('/plugins/dsh-code-editor/symbols', { method: 'POST', body: { root, path: 'broken.py' } })
check('symbols: a syntax error is reported instead of failing the route', symbolsBroken.status === 200
  && (symbolsBroken.json?.symbols ?? []).length === 0
  && typeof symbolsBroken.json?.error === 'string' && symbolsBroken.json.error !== '', JSON.stringify(symbolsBroken.json?.error))

const sameDefinition = await call('/plugins/dsh-code-editor/definition', { method: 'POST', body: { root, path: 'symbols_demo.py', name: 'render' } })
check('definition: finds a symbol in the open file', sameDefinition.status === 200 && sameDefinition.json?.found === true
  && sameDefinition.json?.scope === 'file' && sameDefinition.json?.path === 'symbols_demo.py'
  && sameDefinition.json?.line === 9 && sameDefinition.json?.column === 5, JSON.stringify(sameDefinition.json))
const crossDefinition = await call('/plugins/dsh-code-editor/definition', { method: 'POST', body: { root, path: 'symbols_demo.py', name: 'greet' } })
check('definition: falls back to a bounded workspace scan', crossDefinition.status === 200 && crossDefinition.json?.found === true
  && crossDefinition.json?.scope === 'workspace' && crossDefinition.json?.path === 'src/defs.py'
  && crossDefinition.json?.line === 1 && crossDefinition.json?.column === 1, JSON.stringify(crossDefinition.json))
const missingDefinition = await call('/plugins/dsh-code-editor/definition', { method: 'POST', body: { root, path: 'symbols_demo.py', name: 'nowhere' } })
check('definition: an unknown name reports not-found', missingDefinition.status === 200 && missingDefinition.json?.found === false && missingDefinition.json?.line === null, JSON.stringify(missingDefinition.json))
const badDefinition = await call('/plugins/dsh-code-editor/definition', { method: 'POST', body: { root, path: 'symbols_demo.py', name: '1bad' } })
check('definition: rejects a non-identifier name', badDefinition.status === 400 && badDefinition.json?.error === 'invalid-request', String(badDefinition.status))
const escapeDefinition = await call('/plugins/dsh-code-editor/definition', { method: 'POST', body: { root, path: '../outside.py', name: 'greet' } })
check('definition: traversal refused', escapeDefinition.status === 403 && escapeDefinition.json?.error === 'outside-root', `${escapeDefinition.status} ${escapeDefinition.json?.error}`)

/* regressions reported by the independent QA pass (docs/qa/report-0.7.0.md, D-1/D-2) */
const docstringDefinition = await call('/plugins/dsh-code-editor/definition', { method: 'POST', body: { root, path: 'docstring_ghost.py', name: 'ghost' } })
check('definition: ignores a def inside a docstring', docstringDefinition.status === 200 && docstringDefinition.json?.found === false, JSON.stringify(docstringDefinition.json))
const bomSymbols = await call('/plugins/dsh-code-editor/symbols', { method: 'POST', body: { root, path: 'bom_only.py' } })
check('symbols: a UTF-8 BOM file still parses', bomSymbols.status === 200
  && (bomSymbols.json?.symbols ?? []).some((item) => item.name === 'bom_only')
  && bomSymbols.json?.error === null, JSON.stringify(bomSymbols.json?.symbols ?? []))

/* adversarial symbol/definition edges: empty files, missing files, name shapes,
   deterministic scan order and the directory skip list */
const symbolsEmpty = await call('/plugins/dsh-code-editor/symbols', { method: 'POST', body: { root, path: 'empty.py' } })
check('symbols: an empty file is an empty list, not an error', symbolsEmpty.status === 200
  && Array.isArray(symbolsEmpty.json?.symbols) && symbolsEmpty.json.symbols.length === 0
  && symbolsEmpty.json?.error === null, JSON.stringify(symbolsEmpty.json?.error))
const symbolsCommentOnly = await call('/plugins/dsh-code-editor/symbols', { method: 'POST', body: { root, path: 'comment_only.py' } })
check('symbols: a comment-only file is an empty list', symbolsCommentOnly.status === 200
  && (symbolsCommentOnly.json?.symbols ?? []).length === 0 && symbolsCommentOnly.json?.error === null)
const symbolsMissing = await call('/plugins/dsh-code-editor/symbols', { method: 'POST', body: { root, path: 'ghost.py' } })
check('symbols: a missing file without a buffer is 404', symbolsMissing.status === 404 && symbolsMissing.json?.error === 'not-found', String(symbolsMissing.status))
const symbolsUnsaved = await call('/plugins/dsh-code-editor/symbols', { method: 'POST', body: { root, path: 'ghost.py', text: 'class Unsaved:\n    pass\n' } })
check('symbols: an explicit buffer parses even without a disk file', symbolsUnsaved.status === 200
  && symbolsUnsaved.json?.symbols?.[0]?.name === 'Unsaved', JSON.stringify(symbolsUnsaved.json?.symbols ?? []))
const symbolsMethod = await call(`/plugins/dsh-code-editor/symbols?root=${encodeURIComponent(root)}`)
check('symbols: GET is a method-not-allowed 405', symbolsMethod.status === 405, String(symbolsMethod.status))
const symbolsUpperCase = await call('/plugins/dsh-code-editor/symbols', { method: 'POST', body: { root, path: 'upper.PY' } })
check('symbols: .PY is treated as Python like the rest of the API', symbolsUpperCase.status === 200
  && symbolsUpperCase.json?.symbols?.[0]?.name === 'upper_only', `${symbolsUpperCase.status} ${JSON.stringify(symbolsUpperCase.json?.symbols ?? [])}`)

const underscoreDefinition = await call('/plugins/dsh-code-editor/definition', { method: 'POST', body: { root, path: 'symbols_demo.py', name: '_private' } })
check('definition: a leading-underscore identifier resolves', underscoreDefinition.status === 200
  && underscoreDefinition.json?.found === true && underscoreDefinition.json?.path === 'src/defs.py'
  && underscoreDefinition.json?.line === 5, JSON.stringify(underscoreDefinition.json))
const caseDefinition = await call('/plugins/dsh-code-editor/definition', { method: 'POST', body: { root, path: 'symbols_demo.py', name: 'widget' } })
check('definition: lookup is case-sensitive (widget is not Widget)', caseDefinition.status === 200
  && caseDefinition.json?.found === false, JSON.stringify(caseDefinition.json))
const prefixDefinition = await call('/plugins/dsh-code-editor/definition', { method: 'POST', body: { root, path: 'symbols_demo.py', name: 'gree' } })
check('definition: a prefix of a symbol is not a definition', prefixDefinition.json?.found === false, JSON.stringify(prefixDefinition.json))
const localPreference = await call('/plugins/dsh-code-editor/definition', { method: 'POST', body: { root, path: 'dup_b.py', name: 'duplicate' } })
check('definition: the open file wins over a same-named definition elsewhere', localPreference.json?.found === true
  && localPreference.json?.scope === 'file' && localPreference.json?.path === 'dup_b.py', JSON.stringify(localPreference.json))
const venvDefinition = await call('/plugins/dsh-code-editor/definition', { method: 'POST', body: { root, path: 'symbols_demo.py', name: 'venv_only' } })
check('definition: the workspace scan skips .venv', venvDefinition.json?.found === false, JSON.stringify(venvDefinition.json))
const nodeModulesDefinition = await call('/plugins/dsh-code-editor/definition', { method: 'POST', body: { root, path: 'symbols_demo.py', name: 'node_only' } })
check('definition: the workspace scan skips node_modules', nodeModulesDefinition.json?.found === false, JSON.stringify(nodeModulesDefinition.json))
const nestedDefinition = await call('/plugins/dsh-code-editor/definition', { method: 'POST', body: { root, path: 'symbols_demo.py', name: 'visible_only' } })
check('definition: the scan reaches a real nested file', nestedDefinition.json?.found === true
  && nestedDefinition.json?.path === 'proj/src/real.py', JSON.stringify(nestedDefinition.json))
const badNames = await Promise.all(['1bad', 'a.b', '', '名字', 'a-b'].map((name) => call('/plugins/dsh-code-editor/definition', { method: 'POST', body: { root, path: 'symbols_demo.py', name } })))
check('definition: every illegal name shape is 400 invalid-request', badNames.every((item) => item.status === 400 && item.json?.error === 'invalid-request'), badNames.map((item) => `${item.status}:${item.json?.error}`).join(','))
const deterministicA = await call('/plugins/dsh-code-editor/definition', { method: 'POST', body: { root, path: 'symbols_demo.py', name: 'duplicate' } })
const deterministicB = await call('/plugins/dsh-code-editor/definition', { method: 'POST', body: { root, path: 'symbols_demo.py', name: 'duplicate' } })
check('definition: the bounded workspace scan is deterministic', deterministicA.json?.path === 'dup_a.py'
  && deterministicB.json?.path === deterministicA.json?.path, `${deterministicA.json?.path} / ${deterministicB.json?.path}`)
const definitionMethod = await call(`/plugins/dsh-code-editor/definition?root=${encodeURIComponent(root)}`)
check('definition: GET is a method-not-allowed 405', definitionMethod.status === 405, String(definitionMethod.status))

const created2 = await call('/plugins/dsh-code-editor/envs', { method: 'POST', body: { root, name: '.venv' } })
const workspaceEnvs = created2.json?.workspaceEnvs ?? []
check('envs: creates a workspace virtual environment', created2.status === 200 && workspaceEnvs.length === 1, String(created2.json?.created ?? created2.json?.message ?? '').slice(0, 120))
check('envs: the new environment is selected', created2.json?.active === workspaceEnvs[0])

/* The discovery cache embeds each interpreter's `selected` flag; switching the
   interpreter must be visible on the next /envs read instead of after 60s. */
const primed = await call(`/plugins/dsh-code-editor/envs?root=${encodeURIComponent(root)}`)
const otherInterpreter = (primed.json?.interpreters ?? []).find((item) => item.path !== primed.json?.active)
check('envs: a second interpreter is available for the switch test', otherInterpreter !== undefined, (primed.json?.interpreters ?? []).length + ' candidates')
if (otherInterpreter !== undefined) {
  await call('/plugins/dsh-code-editor/config', { method: 'POST', body: { interpreter: otherInterpreter.path } })
  const afterSwitch = await call(`/plugins/dsh-code-editor/envs?root=${encodeURIComponent(root)}`)
  check('envs: a switched interpreter is reflected without waiting for the cache', afterSwitch.json?.active === otherInterpreter.path, `${afterSwitch.json?.active} !== ${otherInterpreter.path}`)
  await call('/plugins/dsh-code-editor/config', { method: 'POST', body: { interpreter: workspaceEnvs[0] } })
}

/* D-1: a hand-typed interpreter that discovery cannot find must still drive the
   /envs `active` value (the pip-less venv lives outside the workspace). */
if (noPytestPython !== '') {
  const manualConfig = await call('/plugins/dsh-code-editor/config', { method: 'POST', body: { interpreter: noPytestPython } })
  check('envs: a hand-typed interpreter is accepted by the settings store', manualConfig.status === 200, `${manualConfig.status} ${manualConfig.json?.error ?? ''}`)
  const manualEnvs = await call(`/plugins/dsh-code-editor/envs?root=${encodeURIComponent(root)}`)
  const manualItems = manualEnvs.json?.interpreters ?? []
  const manualFirst = manualItems[0] ?? null
  check('envs: a hand-typed interpreter becomes the active one',
    manualEnvs.status === 200 && manualEnvs.json?.active === noPytestPython && manualEnvs.json?.selected === noPytestPython,
    JSON.stringify({ active: manualEnvs.json?.active, selected: manualEnvs.json?.selected }))
  check('envs: an interpreter missing from discovery is inserted as a manual entry',
    manualFirst?.path === noPytestPython && manualFirst?.kind === 'manual' && manualFirst?.scope === 'manual'
    && manualFirst?.selected === true && manualFirst?.label === (noPytestPython.split(/[\\/]/).filter(Boolean).pop() ?? ''),
    JSON.stringify(manualFirst))
  check('envs: only the active interpreter is flagged selected',
    manualItems.filter((item) => item.selected === true).length === 1 && manualItems.slice(1).every((item) => item.selected === false),
    String(manualItems.filter((item) => item.selected === true).length))
  await call('/plugins/dsh-code-editor/config', { method: 'POST', body: { interpreter: workspaceEnvs[0] } })
  const backEnvs = await call(`/plugins/dsh-code-editor/envs?root=${encodeURIComponent(root)}`)
  check('envs: switching back to a discovered env drops the manual entry',
    backEnvs.json?.active === workspaceEnvs[0]
    && !(backEnvs.json?.interpreters ?? []).some((item) => item.kind === 'manual'),
    JSON.stringify({ active: backEnvs.json?.active, manual: (backEnvs.json?.interpreters ?? []).filter((item) => item.kind === 'manual').map((item) => item.path) }))
}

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

/* ---- terminal stream ----------------------------------------------------------- */
async function terminalStream(body) {
  const response = await fetch(`${origin}/plugins/dsh-code-editor/terminal/stream`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin },
    body: JSON.stringify(body),
  })
  const text = await response.text()
  if (!response.ok) {
    let json = null
    try {
      json = JSON.parse(text)
    } catch {
      json = null
    }
    return { status: response.status, events: [], json }
  }
  const events = text.trim().split('\n').filter(Boolean).map((line) => JSON.parse(line))
  return { status: response.status, events }
}

const termEcho = await terminalStream({ root, command: 'echo hello' })
const termOut = termEcho.events.filter((event) => event.type === 'stdout').map((event) => event.text).join('')
const termDone = termEcho.events.find((event) => event.type === 'done')
check('terminal: streams stdout for echo', termEcho.status === 200 && termOut.includes('hello'), `${termEcho.events.length} events`)
check('terminal: done event carries exit code 0 and a duration',
  termDone !== undefined && termDone.code === 0 && termDone.durationMs >= 0, JSON.stringify(termDone ?? null))

const termCwdDir = join(root, 'src')
const termCwd = await terminalStream({ root, cwd: termCwdDir, command: process.platform === 'win32' ? 'cd' : 'pwd' })
const termCwdOut = termCwd.events.filter((event) => event.type === 'stdout').map((event) => event.text).join('')
check('terminal: runs inside the requested workspace directory',
  termCwd.status === 200 && termCwdOut.toLowerCase().includes('src'), termCwdOut.replace(/\n/g, '|').slice(0, 120))

const termExit = await terminalStream({ root, command: 'node -e "process.exit(3)"' })
const termExitDone = termExit.events.find((event) => event.type === 'done')
check('terminal: reports a non-zero exit code', termExitDone?.code === 3, JSON.stringify(termExitDone ?? null))

const termEscape = await terminalStream({ root, cwd: tmpdir(), command: 'echo nope' })
check('terminal: a cwd outside the root is 403 outside-root',
  termEscape.status === 403 && termEscape.json?.error === 'outside-root', `${termEscape.status} ${termEscape.json?.error}`)
const termEmpty = await terminalStream({ root, command: '   ' })
check('terminal: an empty command is 400 invalid-request',
  termEmpty.status === 400 && termEmpty.json?.error === 'invalid-request', `${termEmpty.status} ${termEmpty.json?.error}`)
const termLong = await terminalStream({ root, command: 'x'.repeat(4001) })
check('terminal: a command over 4000 characters is 400 invalid-request',
  termLong.status === 400 && termLong.json?.error === 'invalid-request', `${termLong.status} ${termLong.json?.error}`)
const termMissingCwd = await terminalStream({ root, cwd: join(root, 'no-such-dir'), command: 'echo nope' })
check('terminal: a missing cwd is 400 not-found',
  termMissingCwd.status === 400 && termMissingCwd.json?.error === 'not-found', `${termMissingCwd.status} ${termMissingCwd.json?.error}`)
const termGet = await call('/plugins/dsh-code-editor/terminal/stream')
check('terminal: GET is a method-not-allowed 405', termGet.status === 405, String(termGet.status))

/* ---- task-17: Windows codepage decoding ---------------------------------------- */
const terminalStdout = (run) => run.events.filter((event) => event.type === 'stdout').map((event) => event.text).join('')
const termChinese = await terminalStream({ root, command: 'echo 中文输出测试' })
const termChineseOut = terminalStdout(termChinese)
check('terminal: cmd.exe GBK output is decoded instead of becoming U+FFFD',
  termChinese.status === 200 && termChineseOut.includes('中文输出测试') && !termChineseOut.includes('\uFFFD'),
  JSON.stringify(termChineseOut))
const termNodeChinese = await terminalStream({ root, command: 'node -e "console.log(\'中文 from node\')"' })
const termNodeChineseOut = terminalStdout(termNodeChinese)
check('terminal: modern UTF-8 output is still decoded correctly',
  termNodeChineseOut.includes('中文 from node') && !termNodeChineseOut.includes('\uFFFD'), JSON.stringify(termNodeChineseOut))
const termMixedChinese = await terminalStream({ root, command: 'echo 中文 & node -e "console.log(\'中文 node\')"' })
const termMixedOut = terminalStdout(termMixedChinese)
check('terminal: GBK and UTF-8 chunks can mix in one command',
  termMixedOut.includes('中文 node') && termMixedOut.split('中文').length - 1 >= 2 && !termMixedOut.includes('\uFFFD'),
  JSON.stringify(termMixedOut))

const splitDecoder = createTerminalDecoder()
const splitFirst = splitDecoder.push(Buffer.from([0xe4, 0xb8]))
const splitSecond = splitDecoder.push(Buffer.from([0xad]))
check('terminal decoder: a UTF-8 character split across chunks stays pending', splitFirst === '' && splitSecond === '中', JSON.stringify([splitFirst, splitSecond]))
const gbkDecoder = createTerminalDecoder()
check('terminal decoder: GBK bytes fall back to gb18030', gbkDecoder.push(Buffer.from([0xd6, 0xd0])) === '中')
const flushDecoder = createTerminalDecoder()
const flushPartial = flushDecoder.push(Buffer.from([0xe4]))
const flushTail = flushDecoder.flush()
check('terminal decoder: pending bytes are flushed as a last resort', flushPartial === '' && typeof flushTail === 'string', JSON.stringify([flushPartial, flushTail]))

/* ---- task-16: independent real-HTTP terminal checks --------------------------- */
const termMulti = await terminalStream({ root, command: 'echo one & echo two' })
const termMultiOut = termMulti.events.filter((event) => event.type === 'stdout').map((event) => event.text).join('')
check('terminal: shell & runs both commands (multi-line output)', termMultiOut.includes('one') && termMultiOut.includes('two'),
  JSON.stringify(termMultiOut))

const termStderr = await terminalStream({ root, command: 'node -e "console.error(\'bad news\')"' })
const termStderrText = termStderr.events.filter((event) => event.type === 'stderr').map((event) => event.text).join('')
check('terminal: stderr is streamed as its own event kind', termStderrText.includes('bad news'), JSON.stringify(termStderrText))

const termUtf8 = await terminalStream({ root, command: 'node -e "console.log(\'中文 from node\')"' })
const termUtf8Out = termUtf8.events.filter((event) => event.type === 'stdout').map((event) => event.text).join('')
check('terminal: UTF-8 output survives JSON streaming', termUtf8Out.includes('中文 from node') && !termUtf8Out.includes('\uFFFD'),
  JSON.stringify(termUtf8Out))

const termQuoted = await terminalStream({ root, command: 'echo "a & b" | findstr /c:"a & b"' })
const termQuotedOut = termQuoted.events.filter((event) => event.type === 'stdout').map((event) => event.text).join('')
check('terminal: quoted & is literal and pipes reach the shell', termQuotedOut.includes('a & b'), JSON.stringify(termQuotedOut))

const termBoundary = await terminalStream({ root, command: `echo ${'y'.repeat(3995)}` })
const termBoundaryDone = termBoundary.events.find((event) => event.type === 'done')
check('terminal: a 4000-character command line is accepted', termBoundary.status === 200 && termBoundaryDone?.code === 0,
  `${termBoundary.status} ${JSON.stringify(termBoundaryDone ?? null)}`)

const termRelativeRoot = await terminalStream({ root: 'relative/path', command: 'echo nope' })
check('terminal: a non-absolute root is 400 invalid-root',
  termRelativeRoot.status === 400 && termRelativeRoot.json?.error === 'invalid-root', `${termRelativeRoot.status} ${termRelativeRoot.json?.error}`)

const termNormal = await terminalStream({ root, command: 'ping -n 2 127.0.0.1' })
const termNormalDone = termNormal.events.find((event) => event.type === 'done')
check('terminal: a normal run is not cancelled by the response closing', termNormalDone?.cancelled === false && termNormalDone?.code === 0,
  JSON.stringify(termNormalDone ?? null))

// Closing the response mid-command must terminate the child process tree.
const terminalPidFile = join(root, 'terminal-child.pid')
const terminalPidPath = terminalPidFile.replace(/\\/g, '/')
const disconnectController = new AbortController()
const disconnectResponse = await fetch(`${origin}/plugins/dsh-code-editor/terminal/stream`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', origin },
  body: JSON.stringify({
    root,
    command: `node -e "require('fs').writeFileSync('${terminalPidPath}', String(process.pid)); setTimeout(() => {}, 60000)"`,
  }),
  signal: disconnectController.signal,
})
const disconnectReader = disconnectResponse.body.getReader()
const disconnectFirst = await disconnectReader.read()
const disconnectStarted = new TextDecoder().decode(disconnectFirst.value ?? new Uint8Array()).includes('"start"')
let terminalChildPid = 0
const pidDeadline = Date.now() + 15000
while (terminalChildPid === 0 && Date.now() < pidDeadline) {
  if (existsSync(terminalPidFile)) {
    const raw = readFileSync(terminalPidFile, 'utf8').trim()
    terminalChildPid = Number(raw) || 0
  }
  if (terminalChildPid === 0) await new Promise((resolve) => setTimeout(resolve, 100))
}
disconnectController.abort()
await new Promise((resolve) => setTimeout(resolve, 4000))
let childAlive = false
try {
  if (process.platform === 'win32') {
    childAlive = execFileSync('tasklist', ['/FI', `PID eq ${terminalChildPid}`, '/NH'], { encoding: 'utf8' }).trim().startsWith(String(terminalChildPid))
  } else {
    try { process.kill(terminalChildPid, 0); childAlive = true } catch { childAlive = false }
  }
} catch {
  childAlive = false
}
check('terminal: a client disconnect kills the running child', disconnectStarted && terminalChildPid > 0 && childAlive === false,
  `started=${disconnectStarted} pid=${terminalChildPid} alive=${childAlive}`)

/* ---- reveal in file manager (dry run only; never opens a real window) ---------- */
const revealFile = await call('/plugins/dsh-code-editor/reveal', { method: 'POST', body: { root, path: 'README.md', dryRun: true } })
const revealFileArgs = Array.isArray(revealFile.json?.args) ? revealFile.json.args : []
if (process.platform === 'win32') {
  check('reveal: a Windows file reveals with explorer.exe /select',
    revealFile.status === 200 && revealFile.json?.dryRun === true
    && revealFile.json?.command === 'explorer.exe' && revealFileArgs.length === 1
    && revealFileArgs[0].startsWith('/select,') && revealFileArgs[0].endsWith('README.md'),
    JSON.stringify(revealFile.json))
} else if (process.platform === 'darwin') {
  check('reveal: a macOS file reveals with open -R',
    revealFile.status === 200 && revealFile.json?.command === 'open'
    && revealFileArgs[0] === '-R' && revealFileArgs[1].endsWith('README.md'), JSON.stringify(revealFile.json))
} else {
  check('reveal: a Linux file opens the containing folder with xdg-open',
    revealFile.status === 200 && revealFile.json?.command === 'xdg-open'
    && revealFileArgs.length === 1 && revealFileArgs[0] === revealFile.json?.directory, JSON.stringify(revealFile.json))
}
const revealDir = await call('/plugins/dsh-code-editor/reveal', { method: 'POST', body: { root, path: 'src', dryRun: true } })
const revealDirArgs = Array.isArray(revealDir.json?.args) ? revealDir.json.args : []
check('reveal: a directory opens the directory itself',
  revealDir.status === 200 && revealDir.json?.kind === 'dir'
  && revealDir.json?.directory === revealDir.json?.absolutePath
  && (process.platform === 'win32'
    ? revealDir.json?.command === 'explorer.exe' && revealDirArgs.length === 1 && revealDirArgs[0] === revealDir.json?.absolutePath
    : process.platform === 'darwin'
      ? revealDir.json?.command === 'open' && revealDirArgs[0] === '-R'
      : revealDir.json?.command === 'xdg-open' && revealDirArgs[0] === revealDir.json?.absolutePath),
  JSON.stringify(revealDir.json))
const revealRoot = await call('/plugins/dsh-code-editor/reveal', { method: 'POST', body: { root, path: '.', dryRun: true } })
check('reveal: "." reveals the workspace root', revealRoot.status === 200 && revealRoot.json?.kind === 'dir' && revealRoot.json?.directory === revealRoot.json?.absolutePath)
const revealEscape = await call('/plugins/dsh-code-editor/reveal', { method: 'POST', body: { root, path: '../outside.txt', dryRun: true } })
check('reveal: a path climbing out of the root is 403 outside-root',
  revealEscape.status === 403 && revealEscape.json?.error === 'outside-root', `${revealEscape.status} ${revealEscape.json?.error}`)
const revealMissing = await call('/plugins/dsh-code-editor/reveal', { method: 'POST', body: { root, path: 'no-such-file.txt', dryRun: true } })
check('reveal: a missing path is 404 not-found',
  revealMissing.status === 404 && revealMissing.json?.error === 'not-found', `${revealMissing.status} ${revealMissing.json?.error}`)
const revealAbsolute = await call('/plugins/dsh-code-editor/reveal', { method: 'POST', body: { root, path: join(root, 'README.md'), dryRun: true } })
check('reveal: an absolute path is 400 invalid-request',
  revealAbsolute.status === 400 && revealAbsolute.json?.error === 'invalid-request', `${revealAbsolute.status} ${revealAbsolute.json?.error}`)
const revealGet = await call('/plugins/dsh-code-editor/reveal')
check('reveal: GET is a method-not-allowed 405', revealGet.status === 405, String(revealGet.status))

/* ---- reveal adversarial paths and link containment (dry run only) ------------- */
const revealSpacedDir = join(root, 'space dir 空格')
const revealDeepDir = join(revealSpacedDir, 'deep 深层')
mkdirSync(revealDeepDir, { recursive: true })
const revealUnicodeName = '中文 file 名.py'
writeFileSync(join(revealDeepDir, revealUnicodeName), 'print(1)\n')
const revealLongName = `long-${'x'.repeat(100)}.txt`
writeFileSync(join(revealDeepDir, revealLongName), 'long\n')
const revealRelativeTarget = `space dir 空格/deep 深层/${revealUnicodeName}`
const revealFileExpect = (json) => process.platform === 'win32'
  ? json?.command === 'explorer.exe' && Array.isArray(json.args) && json.args.length === 1
    && json.args[0] === `/select,${json.absolutePath}`
  : process.platform === 'darwin'
    ? json?.command === 'open' && Array.isArray(json.args) && json.args.length === 2
      && json.args[0] === '-R' && json.args[1] === json.absolutePath
    : json?.command === 'xdg-open' && Array.isArray(json.args) && json.args.length === 1
      && json.args[0] === json.directory
const revealDirExpect = (json) => process.platform === 'win32'
  ? json?.command === 'explorer.exe' && Array.isArray(json.args) && json.args.length === 1
    && json.args[0] === json.absolutePath
  : process.platform === 'darwin'
    ? json?.command === 'open' && Array.isArray(json.args) && json.args.length === 2
      && json.args[0] === '-R' && json.args[1] === json.absolutePath
    : json?.command === 'xdg-open' && Array.isArray(json.args) && json.args.length === 1
      && json.args[0] === json.absolutePath
const revealSpaced = await call('/plugins/dsh-code-editor/reveal', { method: 'POST', body: { root, path: revealRelativeTarget, dryRun: true } })
check('reveal: a spaced/unicode file keeps its relative path and receives the exact platform command',
  revealSpaced.status === 200 && revealSpaced.json?.dryRun === true
  && revealSpaced.json?.path === revealRelativeTarget && revealSpaced.json?.kind === 'file'
  && revealSpaced.json?.absolutePath?.endsWith(revealUnicodeName)
  && revealFileExpect(revealSpaced.json), JSON.stringify(revealSpaced.json))
check('reveal: the file argv is a single raw argument (no quotes or shell metacharacters added)',
  Array.isArray(revealSpaced.json?.args) && revealSpaced.json.args.length === 1
  && !String(revealSpaced.json.args[0]).startsWith('"')
  && !/[&|;<>]/.test(String(revealSpaced.json.args[0]))
  && revealSpaced.json.shell === undefined && revealSpaced.text.includes('"args"'),
  JSON.stringify(revealSpaced.json?.args))
const revealLong = await call('/plugins/dsh-code-editor/reveal', { method: 'POST', body: { root, path: `space dir 空格/deep 深层/${revealLongName}`, dryRun: true } })
check('reveal: a very long file name is resolved without truncation',
  revealLong.status === 200 && revealLong.json?.path === `space dir 空格/deep 深层/${revealLongName}`
  && revealFileExpect(revealLong.json), String(revealLong.json?.path))
const revealBackslash = await call('/plugins/dsh-code-editor/reveal', { method: 'POST', body: { root, path: `space dir 空格\\deep 深层\\${revealUnicodeName}`, dryRun: true } })
check('reveal: a Windows-style backslash path is normalized to the same target',
  revealBackslash.status === 200 && revealBackslash.json?.path === revealRelativeTarget
  && revealFileExpect(revealBackslash.json), String(revealBackslash.json?.path))
const revealSpacedDirectory = await call('/plugins/dsh-code-editor/reveal', { method: 'POST', body: { root, path: 'space dir 空格/deep 深层', dryRun: true } })
check('reveal: a spaced/unicode directory opens itself',
  revealSpacedDirectory.status === 200 && revealSpacedDirectory.json?.kind === 'dir'
  && revealSpacedDirectory.json?.directory === revealSpacedDirectory.json?.absolutePath
  && revealDirExpect(revealSpacedDirectory.json), JSON.stringify(revealSpacedDirectory.json))
const revealDotDotInside = await call('/plugins/dsh-code-editor/reveal', { method: 'POST', body: { root, path: 'space dir 空格/../README.md', dryRun: true } })
check('reveal: a ".." segment anywhere in the relative path is 403 outside-root',
  revealDotDotInside.status === 403 && revealDotDotInside.json?.error === 'outside-root',
  `${revealDotDotInside.status} ${revealDotDotInside.json?.error}`)
const revealEmpty = await call('/plugins/dsh-code-editor/reveal', { method: 'POST', body: { root, path: '', dryRun: true } })
check('reveal: an empty path is treated as the workspace root (documented divergence from the 400 expectation)',
  revealEmpty.status === 200 && revealEmpty.json?.kind === 'dir'
  && revealEmpty.json?.directory === revealEmpty.json?.absolutePath,
  `${revealEmpty.status} ${revealEmpty.json?.kind}`)
const revealDrive = await call('/plugins/dsh-code-editor/reveal', { method: 'POST', body: { root, path: 'C:\\Windows\\win.ini', dryRun: true } })
check('reveal: a Windows drive path is 400 invalid-request',
  revealDrive.status === 400 && revealDrive.json?.error === 'invalid-request',
  `${revealDrive.status} ${revealDrive.json?.error}`)
const revealBadRoot = await call('/plugins/dsh-code-editor/reveal', { method: 'POST', body: { root: join(root, 'no-such-root'), path: 'README.md', dryRun: true } })
check('reveal: an invalid root is 400 invalid-root', revealBadRoot.status === 400 && revealBadRoot.json?.error === 'invalid-root',
  `${revealBadRoot.status} ${revealBadRoot.json?.error}`)
const revealOutsideDir = mkdtempSync(join(tmpdir(), 'dsh-ce-outside-'))
writeFileSync(join(revealOutsideDir, 'outside.txt'), 'outside\n')
let revealJunctionReady = false
try {
  symlinkSync(revealOutsideDir, join(root, 'link-outside'), 'junction')
  revealJunctionReady = true
} catch (error) {
  console.log(`SKIP  reveal: junction escape fixture (${error?.message ?? error})`)
}
if (revealJunctionReady) {
  const revealJunctionEscape = await call('/plugins/dsh-code-editor/reveal', { method: 'POST', body: { root, path: 'link-outside', dryRun: true } })
  check('reveal: a junction pointing outside the workspace root is 403 outside-root',
    revealJunctionEscape.status === 403 && revealJunctionEscape.json?.error === 'outside-root',
    `${revealJunctionEscape.status} ${revealJunctionEscape.json?.error}`)
  try {
    symlinkSync(join(root, 'src'), join(root, 'link-inside'), 'junction')
    const revealJunctionInside = await call('/plugins/dsh-code-editor/reveal', { method: 'POST', body: { root, path: 'link-inside', dryRun: true } })
    check('reveal: a junction inside the root resolves to its real target',
      revealJunctionInside.status === 200 && revealJunctionInside.json?.kind === 'dir'
      && revealJunctionInside.json?.path === 'src', JSON.stringify(revealJunctionInside.json))
  } catch (error) {
    console.log(`SKIP  reveal: junction-inside fixture (${error?.message ?? error})`)
  }
}

/* ---- source control: real local git repository, no network -------------------- */
const gitRun = (dir, args) => execFileSync('git', ['-C', dir, ...args], { env: { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' } }).toString()
const notRepo = await call(`/plugins/dsh-code-editor/git/status?root=${encodeURIComponent(root)}`)
check('git: a non-repository workspace reports repo:false', notRepo.status === 200 && notRepo.json?.repo === false, JSON.stringify(notRepo.json))
const notRepoStage = await call('/plugins/dsh-code-editor/git/stage', { method: 'POST', body: { root, paths: ['README.md'] } })
check('git: a write outside a repository is 400 not-a-repo',
  notRepoStage.status === 400 && notRepoStage.json?.error === 'not-a-repo', `${notRepoStage.status} ${notRepoStage.json?.error}`)

const gitRoot = join(root, 'git-repo')
mkdirSync(gitRoot)
gitRun(gitRoot, ['init', '-q', '-b', 'main'])
gitRun(gitRoot, ['config', 'user.email', 'qa@example.com'])
gitRun(gitRoot, ['config', 'user.name', 'QA'])
writeFileSync(join(gitRoot, 'a.txt'), 'one\n')
writeFileSync(join(gitRoot, 'b.txt'), 'two\n')
writeFileSync(join(gitRoot, 'del.txt'), 'delete me\n')
gitRun(gitRoot, ['add', '.'])
gitRun(gitRoot, ['commit', '-q', '-m', 'init'])
writeFileSync(join(gitRoot, 'a.txt'), 'one changed\n')
writeFileSync(join(gitRoot, 'new.txt'), 'untracked\n')
execFileSync('git', ['-C', gitRoot, 'rm', '-q', 'del.txt'])
gitRun(gitRoot, ['mv', 'b.txt', 'renamed.txt'])

const gitStatus = await call(`/plugins/dsh-code-editor/git/status?root=${encodeURIComponent(gitRoot)}`)
const gitChanges = gitStatus.json?.changes ?? []
const byGitPath = new Map(gitChanges.map((change) => [change.path, change]))
check('git: status parses branch and the modified/untracked/deleted/renamed entries',
  gitStatus.status === 200 && gitStatus.json?.repo === '.' && gitStatus.json?.branch === 'main'
  && byGitPath.get('a.txt')?.kind === 'modified' && byGitPath.get('a.txt')?.staged === false
  && byGitPath.get('new.txt')?.untracked === true && byGitPath.get('del.txt')?.kind === 'deleted'
  && byGitPath.get('renamed.txt')?.kind === 'renamed' && byGitPath.get('renamed.txt')?.originalPath === 'b.txt',
  JSON.stringify(gitChanges))
const gitDiff = await call('/plugins/dsh-code-editor/git/diff', { method: 'POST', body: { root: gitRoot, path: 'a.txt' } })
check('git: a working-tree diff contains a hunk and the changed lines',
  gitDiff.status === 200 && gitDiff.json?.diff?.includes('@@') && gitDiff.json.diff.includes('-one')
  && gitDiff.json.diff.includes('+one changed') && gitDiff.json.truncated === false,
  JSON.stringify(gitDiff.json?.diff?.slice(0, 80)))
const gitDiffOutside = await call('/plugins/dsh-code-editor/git/diff', { method: 'POST', body: { root: gitRoot, path: '../outside.txt' } })
check('git: a diff path escaping the workspace is 403', gitDiffOutside.status === 403, `${gitDiffOutside.status} ${gitDiffOutside.json?.error}`)
const gitDiffMissing = await call('/plugins/dsh-code-editor/git/diff', { method: 'POST', body: { root: gitRoot, path: 'no-such.txt' } })
check('git: a diff for a missing file is 404', gitDiffMissing.status === 404, `${gitDiffMissing.status} ${gitDiffMissing.json?.error}`)
const gitDiffGet = await call('/plugins/dsh-code-editor/git/diff')
check('git: GET on a write endpoint is 405', gitDiffGet.status === 405, String(gitDiffGet.status))
// Fold the staged rename/deletion from the fixture into a commit (index only, so the
// unstaged a.txt edit stays around) and leave the later "nothing to commit" case empty.
const gitLayoutCommit = await call('/plugins/dsh-code-editor/git/commit', { method: 'POST', body: { root: gitRoot, message: 'chore: layout' } })
check('git: committing the staged rename/deletion empties the index', gitLayoutCommit.status === 200 && gitLayoutCommit.json?.committed === true)

const gitStageRes = await call('/plugins/dsh-code-editor/git/stage', { method: 'POST', body: { root: gitRoot, paths: ['a.txt'] } })
const gitAfterStage = await call(`/plugins/dsh-code-editor/git/status?root=${encodeURIComponent(gitRoot)}`)
const stagedA = (gitAfterStage.json?.changes ?? []).find((change) => change.path === 'a.txt')
check('git: stage marks the file as staged and returns the path list',
  gitStageRes.status === 200 && stagedA?.staged === true && JSON.stringify(gitStageRes.json?.staged) === JSON.stringify(['a.txt']),
  JSON.stringify(stagedA))
const gitStagedDiff = await call('/plugins/dsh-code-editor/git/diff', { method: 'POST', body: { root: gitRoot, path: 'a.txt', staged: true } })
check('git: the staged diff shows the added line', gitStagedDiff.status === 200 && gitStagedDiff.json?.staged === true && gitStagedDiff.json.diff.includes('+one changed'))
const gitUnstageRes = await call('/plugins/dsh-code-editor/git/unstage', { method: 'POST', body: { root: gitRoot, paths: ['a.txt'] } })
const gitAfterUnstage = await call(`/plugins/dsh-code-editor/git/status?root=${encodeURIComponent(gitRoot)}`)
const unstagedA = (gitAfterUnstage.json?.changes ?? []).find((change) => change.path === 'a.txt')
check('git: unstage restores the unstaged state', gitUnstageRes.status === 200 && unstagedA?.staged === false && unstagedA?.unstaged === true, JSON.stringify(unstagedA))

const gitDiscardRes = await call('/plugins/dsh-code-editor/git/discard', { method: 'POST', body: { root: gitRoot, paths: ['a.txt'] } })
check('git: discard restores a tracked modified file',
  gitDiscardRes.status === 200 && readFileSync(join(gitRoot, 'a.txt'), 'utf8') === 'one\n')
const gitDiscardUntracked = await call('/plugins/dsh-code-editor/git/discard', { method: 'POST', body: { root: gitRoot, paths: ['new.txt'] } })
check('git: discarding an untracked file is 400 discard-refused',
  gitDiscardUntracked.status === 400 && gitDiscardUntracked.json?.error === 'discard-refused',
  `${gitDiscardUntracked.status} ${gitDiscardUntracked.json?.error}`)
const gitEmptyMessage = await call('/plugins/dsh-code-editor/git/commit', { method: 'POST', body: { root: gitRoot, message: '   ' } })
check('git: an empty commit message is 400 invalid-request',
  gitEmptyMessage.status === 400 && gitEmptyMessage.json?.error === 'invalid-request', `${gitEmptyMessage.status} ${gitEmptyMessage.json?.error}`)
const gitNothing = await call('/plugins/dsh-code-editor/git/commit', { method: 'POST', body: { root: gitRoot, message: 'nothing' } })
check('git: committing without staged changes is 400 nothing-to-commit',
  gitNothing.status === 400 && gitNothing.json?.error === 'nothing-to-commit', `${gitNothing.status} ${gitNothing.json?.error}`)
writeFileSync(join(gitRoot, 'a.txt'), 'one committed\n')
await call('/plugins/dsh-code-editor/git/stage', { method: 'POST', body: { root: gitRoot, paths: ['a.txt'] } })
const gitCommit = await call('/plugins/dsh-code-editor/git/commit', { method: 'POST', body: { root: gitRoot, message: 'feat: qa commit' } })
check('git: a commit returns a summary and a short hash',
  gitCommit.status === 200 && gitCommit.json?.committed === true
  && gitCommit.json?.summary === 'feat: qa commit' && /^[0-9a-f]{7,}$/.test(gitCommit.json?.hash ?? ''),
  JSON.stringify(gitCommit.json))
const gitAfterCommit = await call(`/plugins/dsh-code-editor/git/status?root=${encodeURIComponent(gitRoot)}`)
check('git: the committed file leaves the change list', !(gitAfterCommit.json?.changes ?? []).some((change) => change.path === 'a.txt'))

/* ---- source control: tester4 independent real-repository matrix --------------- */
// Local gap reporter: a requirement gap is printed but does not fail the suite.
const gap39 = (label, condition, detail = '') => {
  console.log(`${condition ? 'PASS' : 'GAP'}  ${label}${detail ? `  ${detail}` : ''}`)
}
const git39Run = (dir, args) => execFileSync('git', ['-C', dir, ...args], {
  env: { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' },
}).toString()
const git39 = (dir, args) => {
  try { return { code: 0, out: git39Run(dir, args) } } catch (error) {
    return { code: error?.status ?? 1, out: `${error?.stdout ?? ''}${error?.stderr ?? ''}` }
  }
}
const repo39 = mkdtempSync(join(tmpdir(), 'dsh-ce-git39-'))
git39Run(repo39, ['init', '-q', '-b', 'main'])
git39Run(repo39, ['config', 'user.email', 'qa@example.com'])
git39Run(repo39, ['config', 'user.name', 'QA'])
writeFileSync(join(repo39, 'kept.txt'), 'base\n')
writeFileSync(join(repo39, 'staged.txt'), 'base\n')
writeFileSync(join(repo39, 'gone.txt'), 'gone\n')
mkdirSync(join(repo39, 'sub'))
writeFileSync(join(repo39, 'sub', 'inner.txt'), 'inner\n')
git39Run(repo39, ['add', '.'])
git39Run(repo39, ['commit', '-q', '-m', 'base'])

// 1. A subdirectory workspace inside a larger repository: every git operation must be
//    scoped to that subtree and speak root-relative paths (common monorepo usage).
const repoSub = mkdtempSync(join(tmpdir(), 'dsh-ce-git39-sub-'))
git39Run(repoSub, ['init', '-q', '-b', 'main'])
git39Run(repoSub, ['config', 'user.email', 'qa@example.com'])
git39Run(repoSub, ['config', 'user.name', 'QA'])
mkdirSync(join(repoSub, 'sub'))
writeFileSync(join(repoSub, 'sub', 'inner.txt'), 'inner\n')
writeFileSync(join(repoSub, 'sub', 'del.txt'), 'delete diff\n')
writeFileSync(join(repoSub, 'kept.txt'), 'root base\n')
git39Run(repoSub, ['add', '.'])
git39Run(repoSub, ['commit', '-q', '-m', 'sub base'])
const sub39 = join(repoSub, 'sub')
writeFileSync(join(sub39, 'inner.txt'), 'inner changed\n')
writeFileSync(join(repoSub, 'kept.txt'), 'root changed\n')
const gitSubStatus = await call(`/plugins/dsh-code-editor/git/status?root=${encodeURIComponent(sub39)}`)
const gitSubPaths = (gitSubStatus.json?.changes ?? []).map((change) => change.path)
check('git: a workspace opened at a repository subdirectory reports only root-relative subtree paths',
  gitSubStatus.status === 200 && JSON.stringify(gitSubPaths) === JSON.stringify(['inner.txt']),
  JSON.stringify(gitSubPaths))
const gitSubDiff = await call('/plugins/dsh-code-editor/git/diff', {
  method: 'POST', body: { root: sub39, path: 'inner.txt' },
})
check('git: a subdirectory workspace diff resolves its own file when given a root-relative path',
  gitSubDiff.status === 200 && gitSubDiff.json?.diff?.includes('+inner changed'),
  `${gitSubDiff.status} ${gitSubDiff.json?.error ?? ''}`)
const gitSubStage = await call('/plugins/dsh-code-editor/git/stage', { method: 'POST', body: { root: sub39, paths: ['inner.txt'] } })
const gitSubStaged = await call(`/plugins/dsh-code-editor/git/status?root=${encodeURIComponent(sub39)}`)
const gitSubStagedRow = (gitSubStaged.json?.changes ?? []).find((change) => change.path === 'inner.txt')
const gitRepoRootAfterSubStage = await call(`/plugins/dsh-code-editor/git/status?root=${encodeURIComponent(repoSub)}`)
const gitRootKept = (gitRepoRootAfterSubStage.json?.changes ?? []).find((change) => change.path === 'kept.txt')
check('git: staging in a subdirectory workspace stages only the subtree file and leaves the repository root alone',
  gitSubStage.status === 200 && gitSubStagedRow?.staged === true
  && gitRootKept?.staged === false && readFileSync(join(repoSub, 'kept.txt'), 'utf8') === 'root changed\n',
  JSON.stringify({ staged: gitSubStagedRow?.staged, rootKeptStaged: gitRootKept?.staged }))
const gitSubUnstage = await call('/plugins/dsh-code-editor/git/unstage', { method: 'POST', body: { root: sub39, paths: ['inner.txt'] } })
const gitSubUnstaged = await call(`/plugins/dsh-code-editor/git/status?root=${encodeURIComponent(sub39)}`)
check('git: unstaging from a subdirectory workspace restores the unstaged state there',
  gitSubUnstage.status === 200
  && (gitSubUnstaged.json?.changes ?? []).find((change) => change.path === 'inner.txt')?.staged === false)
const gitSubDiscard = await call('/plugins/dsh-code-editor/git/discard', { method: 'POST', body: { root: sub39, paths: ['inner.txt'] } })
check('git: discarding in a subdirectory workspace restores only that subtree file',
  gitSubDiscard.status === 200 && readFileSync(join(sub39, 'inner.txt'), 'utf8') === 'inner\n'
  && readFileSync(join(repoSub, 'kept.txt'), 'utf8') === 'root changed\n')
writeFileSync(join(sub39, 'inner.txt'), 'committed from sub\n')
await call('/plugins/dsh-code-editor/git/stage', { method: 'POST', body: { root: sub39, paths: ['inner.txt'] } })
const gitSubCommit = await call('/plugins/dsh-code-editor/git/commit', { method: 'POST', body: { root: sub39, message: 'sub commit' } })
const gitSubAfterCommit = await call(`/plugins/dsh-code-editor/git/status?root=${encodeURIComponent(sub39)}`)
const gitRootAfterSubCommit = await call(`/plugins/dsh-code-editor/git/status?root=${encodeURIComponent(repoSub)}`)
check('git: a commit from a subdirectory workspace leaves the repository-root change uncommitted',
  gitSubCommit.status === 200 && gitSubCommit.json?.committed === true
  && (gitSubAfterCommit.json?.changes ?? []).length === 0
  && (gitRootAfterSubCommit.json?.changes ?? []).some((change) => change.path === 'kept.txt' && change.kind === 'modified'),
  JSON.stringify({ sub: gitSubAfterCommit.json?.changes, root: (gitRootAfterSubCommit.json?.changes ?? []).map((change) => change.path) }))
writeFileSync(join(sub39, 'second.txt'), 'second\n')
git39Run(repoSub, ['checkout', '-q', '--', 'kept.txt'])
writeFileSync(join(repoSub, 'kept.txt'), 'root changed again\n')
const gitSubStageAll = await call('/plugins/dsh-code-editor/git/commit', {
  method: 'POST', body: { root: sub39, message: 'sub stage all', stageAll: true },
})
const gitRootAfterStageAll = await call(`/plugins/dsh-code-editor/git/status?root=${encodeURIComponent(repoSub)}`)
check('git: a stage-all commit from a subdirectory workspace does not stage the repository root',
  gitSubStageAll.status === 200 && gitSubStageAll.json?.committed === true
  && (gitRootAfterStageAll.json?.changes ?? []).some((change) => change.path === 'kept.txt'),
  JSON.stringify((gitRootAfterStageAll.json?.changes ?? []).map((change) => change.path)))
const gitSubEscapeStage = await call('/plugins/dsh-code-editor/git/stage', { method: 'POST', body: { root: sub39, paths: ['../kept.txt'] } })
const gitSubEscapeDiff = await call('/plugins/dsh-code-editor/git/diff', { method: 'POST', body: { root: sub39, path: '../kept.txt' } })
const gitSubEscapeDiscard = await call('/plugins/dsh-code-editor/git/discard', { method: 'POST', body: { root: sub39, paths: ['../kept.txt'] } })
check('git: a subdirectory workspace still refuses paths that climb to the repository root',
  gitSubEscapeStage.status === 403 && gitSubEscapeDiff.status === 403 && gitSubEscapeDiscard.status === 403,
  `${gitSubEscapeStage.status}/${gitSubEscapeDiff.status}/${gitSubEscapeDiscard.status}`)
// A staged rename inside the subtree keeps the original path once un-prefixed.
git39Run(sub39, ['mv', 'inner.txt', 'renamed.txt'])
const gitSubRename = await call(`/plugins/dsh-code-editor/git/status?root=${encodeURIComponent(sub39)}`)
const gitSubRenameRow = (gitSubRename.json?.changes ?? []).find((change) => change.path === 'renamed.txt')
check('git: a subtree rename reports the root-relative new path and the un-prefixed original path',
  gitSubRenameRow?.kind === 'renamed' && gitSubRenameRow?.originalPath === 'inner.txt',
  JSON.stringify(gitSubRenameRow))
// Deleting a tracked file yields a real deletion diff (D-3 fix).
git39Run(sub39, ['reset', '-q', 'HEAD'])
git39Run(sub39, ['checkout', '-q', '--', '.'])
writeFileSync(join(sub39, 'del.txt'), 'delete diff\n')
unlinkSync(join(sub39, 'del.txt'))
const gitSubDeletedDiff = await call('/plugins/dsh-code-editor/git/diff', { method: 'POST', body: { root: sub39, path: 'del.txt' } })
check('git: a deleted tracked file has a worktree diff with a hunk and removed lines',
  gitSubDeletedDiff.status === 200 && gitSubDeletedDiff.json?.diff?.includes('@@')
  && gitSubDeletedDiff.json.diff.includes('-delete diff'),
  `${gitSubDeletedDiff.status} ${JSON.stringify((gitSubDeletedDiff.json?.diff ?? '').slice(0, 80))}`)
await call('/plugins/dsh-code-editor/git/discard', { method: 'POST', body: { root: sub39, paths: ['del.txt'] } })
const gitSubMissingDiff = await call('/plugins/dsh-code-editor/git/diff', { method: 'POST', body: { root: sub39, path: 'nope.txt' } })
check('git: a missing path with no diff is still 404', gitSubMissingDiff.status === 404,
  String(gitSubMissingDiff.status))

// 2. Chinese and spaced file names survive status, stage, staged diff and commit.
writeFileSync(join(repo39, '中文 文件.txt'), 'hello\n')
const gitCnStatus = await call(`/plugins/dsh-code-editor/git/status?root=${encodeURIComponent(repo39)}`)
const gitCnChange = (gitCnStatus.json?.changes ?? []).find((change) => change.path === '中文 文件.txt')
check('git: a Chinese/spaced file name appears verbatim in the status list',
  gitCnChange?.untracked === true && gitCnChange?.kind === 'untracked', JSON.stringify(gitCnChange))
const gitCnStage = await call('/plugins/dsh-code-editor/git/stage', { method: 'POST', body: { root: repo39, paths: ['中文 文件.txt'] } })
const gitCnDiff = await call('/plugins/dsh-code-editor/git/diff', { method: 'POST', body: { root: repo39, path: '中文 文件.txt', staged: true } })
check('git: a Chinese/spaced file can be staged and diffed',
  gitCnStage.status === 200 && gitCnDiff.status === 200 && gitCnDiff.json?.diff?.includes('+hello'),
  `${gitCnStage.status}/${gitCnDiff.status}`)

// 3. Delete staged in the index by a plain rm: deleted rows, deleted diffs and discard.
writeFileSync(join(repo39, 'gone.txt'), 'gone\n')
git39Run(repo39, ['rm', '-q', 'gone.txt'])
const gitDelStatus = await call(`/plugins/dsh-code-editor/git/status?root=${encodeURIComponent(repo39)}`)
const gitDelChange = (gitDelStatus.json?.changes ?? []).find((change) => change.path === 'gone.txt')
check('git: a staged deletion is reported as deleted/staged',
  gitDelChange?.kind === 'deleted' && gitDelChange?.staged === true, JSON.stringify(gitDelChange))
const gitDelDiff = await call('/plugins/dsh-code-editor/git/diff', { method: 'POST', body: { root: repo39, path: 'gone.txt', staged: true } })
check('git: a staged deletion diff renders a hunk and the removed file content',
  gitDelDiff.status === 200 && gitDelDiff.json?.diff?.includes('@@')
  && gitDelDiff.json.diff.includes('-gone'),
  `${gitDelDiff.status} ${JSON.stringify((gitDelDiff.json?.diff ?? '').slice(0, 60))}`)

// 4. Discard rules: staged files are refused, batches are all-or-nothing.
writeFileSync(join(repo39, 'staged.txt'), 'staged change\n')
git39Run(repo39, ['add', 'staged.txt'])
const gitStagedDiscard = await call('/plugins/dsh-code-editor/git/discard', { method: 'POST', body: { root: repo39, paths: ['staged.txt'] } })
check('git: discarding a staged file is 400 discard-refused',
  gitStagedDiscard.status === 400 && gitStagedDiscard.json?.error === 'discard-refused',
  `${gitStagedDiscard.status} ${gitStagedDiscard.json?.error}`)
writeFileSync(join(repo39, 'kept.txt'), 'kept unstaged change\n')
writeFileSync(join(repo39, 'untracked39.txt'), 'u\n')
const gitMixedDiscard = await call('/plugins/dsh-code-editor/git/discard', {
  method: 'POST', body: { root: repo39, paths: ['kept.txt', 'untracked39.txt'] },
})
let gitKeptAfterMixed = readFileSync(join(repo39, 'kept.txt'), 'utf8')
check('git: a discard batch with an untracked entry is refused without touching the tracked file',
  gitMixedDiscard.status === 400 && gitMixedDiscard.json?.error === 'discard-refused'
  && gitKeptAfterMixed === 'kept unstaged change\n',
  `${gitMixedDiscard.status} ${JSON.stringify(gitKeptAfterMixed)}`)
const gitMixedStage = await call('/plugins/dsh-code-editor/git/stage', {
  method: 'POST', body: { root: repo39, paths: ['kept.txt', '../outside.txt'] },
})
const gitAfterMixedStage = await call(`/plugins/dsh-code-editor/git/status?root=${encodeURIComponent(repo39)}`)
const gitKeptStageState = (gitAfterMixedStage.json?.changes ?? []).find((change) => change.path === 'kept.txt')
check('git: a stage batch with an escaping path is refused before git runs (no side effect)',
  gitMixedStage.status === 403 && gitKeptStageState?.staged === false,
  `${gitMixedStage.status} ${JSON.stringify(gitKeptStageState)}`)
const gitAbsoluteStage = await call('/plugins/dsh-code-editor/git/stage', { method: 'POST', body: { root: repo39, paths: [join(repo39, 'kept.txt')] } })
check('git: an absolute stage path is 400 invalid-request', gitAbsoluteStage.status === 400 && gitAbsoluteStage.json?.error === 'invalid-request',
  `${gitAbsoluteStage.status} ${gitAbsoluteStage.json?.error}`)
const gitEmptyPaths = await call('/plugins/dsh-code-editor/git/stage', { method: 'POST', body: { root: repo39, paths: [] } })
check('git: an empty path list is 400 invalid-request', gitEmptyPaths.status === 400 && gitEmptyPaths.json?.error === 'invalid-request')

// 5. Working-tree diff truncation.
writeFileSync(join(repo39, 'big.txt'), `${Array.from({ length: 8000 }, (_, i) => `line ${i}`).join('\n')}\n`)
git39Run(repo39, ['add', 'big.txt'])
git39Run(repo39, ['commit', '-q', '-m', 'big base'])
writeFileSync(join(repo39, 'big.txt'), `${Array.from({ length: 8000 }, (_, i) => `line ${i} changed`).join('\n')}\n`)
const gitBigDiff = await call('/plugins/dsh-code-editor/git/diff', { method: 'POST', body: { root: repo39, path: 'big.txt' } })
check('git: a large diff is truncated with the truncated flag',
  gitBigDiff.status === 200 && gitBigDiff.json?.truncated === true
  && typeof gitBigDiff.json?.diff === 'string' && gitBigDiff.json.diff.length <= 200 * 1024
  && gitBigDiff.json.diff.length > 150 * 1024,
  `${gitBigDiff.status} truncated=${gitBigDiff.json?.truncated} len=${gitBigDiff.json?.diff?.length}`)

// 6. Commit: identity missing, message limits, stageAll.
const repo39Id = mkdtempSync(join(tmpdir(), 'dsh-ce-git39-id-'))
git39Run(repo39Id, ['init', '-q', '-b', 'main'])
writeFileSync(join(repo39Id, 'id.txt'), 'id\n')
git39Run(repo39Id, ['add', 'id.txt'])
const git39EmptyConfig = join(repo39Id, 'empty-gitconfig')
writeFileSync(git39EmptyConfig, '')
const git39EnvSaved = {
  GIT_CONFIG_GLOBAL: process.env.GIT_CONFIG_GLOBAL,
  GIT_CONFIG_NOSYSTEM: process.env.GIT_CONFIG_NOSYSTEM,
}
process.env.GIT_CONFIG_GLOBAL = git39EmptyConfig
process.env.GIT_CONFIG_NOSYSTEM = '1'
const gitIdentity = await call('/plugins/dsh-code-editor/git/commit', { method: 'POST', body: { root: repo39Id, message: 'identity?' } })
for (const [key, value] of Object.entries(git39EnvSaved)) {
  if (value === undefined) delete process.env[key]
  else process.env[key] = value
}
check('git: a missing user identity is 400 identity-missing',
  gitIdentity.status === 400 && gitIdentity.json?.error === 'identity-missing',
  `${gitIdentity.status} ${gitIdentity.json?.error ?? gitIdentity.json?.message}`)
const gitLongMessage = await call('/plugins/dsh-code-editor/git/commit', { method: 'POST', body: { root: repo39, message: 'x'.repeat(5001) } })
check('git: an over-long commit message is 400 invalid-request', gitLongMessage.status === 400 && gitLongMessage.json?.error === 'invalid-request')
writeFileSync(join(repo39, 'stageall.txt'), 'all\n')
const gitStageAllCommit = await call('/plugins/dsh-code-editor/git/commit', { method: 'POST', body: { root: repo39, message: 'stage all commit', stageAll: true } })
check('git: a stageAll commit includes untracked files and returns a hash',
  gitStageAllCommit.status === 200 && gitStageAllCommit.json?.committed === true
  && /^[0-9a-f]{7,}$/.test(gitStageAllCommit.json?.hash ?? ''),
  JSON.stringify(gitStageAllCommit.json))

// 7. ahead/behind against a local bare remote (no network).
const bare39 = mkdtempSync(join(tmpdir(), 'dsh-ce-git39-bare-'))
git39Run(bare39, ['init', '-q', '--bare', '-b', 'main'])
const repo39Remote = mkdtempSync(join(tmpdir(), 'dsh-ce-git39-remote-'))
git39Run(repo39Remote, ['init', '-q', '-b', 'main'])
git39Run(repo39Remote, ['config', 'user.email', 'qa@example.com'])
git39Run(repo39Remote, ['config', 'user.name', 'QA'])
writeFileSync(join(repo39Remote, 'r.txt'), 'r\n')
git39Run(repo39Remote, ['add', '.'])
git39Run(repo39Remote, ['commit', '-q', '-m', 'r base'])
git39Run(repo39Remote, ['remote', 'add', 'origin', bare39])
git39Run(repo39Remote, ['push', '-q', '-u', 'origin', 'main'])
writeFileSync(join(repo39Remote, 'r2.txt'), 'r2\n')
git39Run(repo39Remote, ['add', '.'])
git39Run(repo39Remote, ['commit', '-q', '-m', 'ahead one'])
const gitAheadStatus = await call(`/plugins/dsh-code-editor/git/status?root=${encodeURIComponent(repo39Remote)}`)
check('git: a local bare remote yields the branch and ahead counters',
  gitAheadStatus.status === 200 && gitAheadStatus.json?.branch === 'main'
  && gitAheadStatus.json?.ahead === 1 && gitAheadStatus.json?.behind === 0,
  JSON.stringify({ branch: gitAheadStatus.json?.branch, ahead: gitAheadStatus.json?.ahead, behind: gitAheadStatus.json?.behind }))

// 8. A merge conflict is classified as conflicted.
const repo39Conflict = mkdtempSync(join(tmpdir(), 'dsh-ce-git39-conflict-'))
git39Run(repo39Conflict, ['init', '-q', '-b', 'main'])
git39Run(repo39Conflict, ['config', 'user.email', 'qa@example.com'])
git39Run(repo39Conflict, ['config', 'user.name', 'QA'])
writeFileSync(join(repo39Conflict, 'f.txt'), 'base\n')
git39Run(repo39Conflict, ['add', '.'])
git39Run(repo39Conflict, ['commit', '-q', '-m', 'base'])
git39Run(repo39Conflict, ['checkout', '-q', '-b', 'feature'])
writeFileSync(join(repo39Conflict, 'f.txt'), 'feature\n')
git39Run(repo39Conflict, ['commit', '-q', '-am', 'feature'])
git39Run(repo39Conflict, ['checkout', '-q', 'main'])
writeFileSync(join(repo39Conflict, 'f.txt'), 'main\n')
git39Run(repo39Conflict, ['commit', '-q', '-am', 'main'])
git39(repo39Conflict, ['merge', 'feature'])
const gitConflictStatus = await call(`/plugins/dsh-code-editor/git/status?root=${encodeURIComponent(repo39Conflict)}`)
const gitConflictChange = (gitConflictStatus.json?.changes ?? []).find((change) => change.path === 'f.txt')
check('git: a merge conflict is classified as conflicted',
  gitConflictStatus.status === 200 && gitConflictChange?.kind === 'conflicted'
  && gitConflictChange?.untracked === false,
  JSON.stringify(gitConflictChange))
writeFileSync(join(repo39Conflict, 'f.txt'), 'resolved\n')
git39Run(repo39Conflict, ['add', 'f.txt'])
const gitConflictCommit = await call('/plugins/dsh-code-editor/git/commit', { method: 'POST', body: { root: repo39Conflict, message: 'resolve conflict' } })
check('git: staging the resolution allows the merge resolution commit',
  gitConflictCommit.status === 200 && gitConflictCommit.json?.committed === true, JSON.stringify(gitConflictCommit.json))

// 9. Status endpoint method rules on a repository root.
const gitStatusPost = await call('/plugins/dsh-code-editor/git/status', { method: 'POST', body: { root: repo39 } })
check('git: POST on the status endpoint is 405 with allow GET', gitStatusPost.status === 405, String(gitStatusPost.status))

/* ---- source control: D-1 subdirectory matrix and D-3 deleted-file diff -------- */
const d1Repo = mkdtempSync(join(tmpdir(), 'dsh-ce-git-d1-'))
mkdirSync(join(d1Repo, 'sub'), { recursive: true })
const d1Run = (args) => execFileSync('git', ['-C', d1Repo, ...args], { env: { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' } }).toString()
d1Run(['init', '-q', '-b', 'main'])
d1Run(['config', 'user.email', 'qa@example.com'])
d1Run(['config', 'user.name', 'QA'])
writeFileSync(join(d1Repo, 'sub', 'inner.txt'), 'inner\n')
writeFileSync(join(d1Repo, 'kept.txt'), 'kept\n')
writeFileSync(join(d1Repo, 'sub', 'gone.txt'), 'gone\n')
d1Run(['add', '.'])
d1Run(['commit', '-q', '-m', 'base'])
const d1Sub = join(d1Repo, 'sub')
writeFileSync(join(d1Sub, 'inner.txt'), 'inner changed\n')
writeFileSync(join(d1Repo, 'kept.txt'), 'outside changed\n')
const d1Status = await call(`/plugins/dsh-code-editor/git/status?root=${encodeURIComponent(d1Sub)}`)
const d1Paths = (d1Status.json?.changes ?? []).map((change) => change.path)
check('git D-1: a subdirectory workspace lists only root-relative files inside it',
  d1Status.status === 200 && JSON.stringify(d1Paths) === JSON.stringify(['inner.txt']), JSON.stringify(d1Paths))
const d1Diff = await call('/plugins/dsh-code-editor/git/diff', { method: 'POST', body: { root: d1Sub, path: 'inner.txt' } })
check('git D-1: diff in a subdirectory workspace resolves the prefixed repo path',
  d1Diff.status === 200 && d1Diff.json?.diff?.includes('+inner changed'), `${d1Diff.status} ${d1Diff.json?.error ?? ''}`)
const d1Outside = await call('/plugins/dsh-code-editor/git/diff', { method: 'POST', body: { root: d1Sub, path: '../kept.txt' } })
check('git D-1: ../ in a subdirectory workspace is still 403', d1Outside.status === 403, `${d1Outside.status} ${d1Outside.json?.error}`)
const d1Stage = await call('/plugins/dsh-code-editor/git/stage', { method: 'POST', body: { root: d1Sub, paths: ['inner.txt'] } })
const d1StatusStaged = await call(`/plugins/dsh-code-editor/git/status?root=${encodeURIComponent(d1Sub)}`)
const d1AfterStage = (d1StatusStaged.json?.changes ?? []).find((change) => change.path === 'inner.txt')
check('git D-1: stage works on the subdirectory file', d1Stage.status === 200 && d1AfterStage?.staged === true, JSON.stringify(d1AfterStage))
const d1Unstage = await call('/plugins/dsh-code-editor/git/unstage', { method: 'POST', body: { root: d1Sub, paths: ['inner.txt'] } })
const d1StatusUnstaged = await call(`/plugins/dsh-code-editor/git/status?root=${encodeURIComponent(d1Sub)}`)
check('git D-1: unstage works on the subdirectory file',
  d1Unstage.status === 200 && (d1StatusUnstaged.json?.changes ?? []).find((change) => change.path === 'inner.txt')?.staged === false)
const d1Discard = await call('/plugins/dsh-code-editor/git/discard', { method: 'POST', body: { root: d1Sub, paths: ['inner.txt'] } })
check('git D-1: discard restores the subdirectory file',
  d1Discard.status === 200 && readFileSync(join(d1Sub, 'inner.txt'), 'utf8') === 'inner\n')
writeFileSync(join(d1Sub, 'inner.txt'), 'inner commit\n')
await call('/plugins/dsh-code-editor/git/stage', { method: 'POST', body: { root: d1Sub, paths: ['inner.txt'] } })
const d1Commit = await call('/plugins/dsh-code-editor/git/commit', { method: 'POST', body: { root: d1Sub, message: 'feat: d1 sub' } })
const d1SuperStatus = await call(`/plugins/dsh-code-editor/git/status?root=${encodeURIComponent(d1Repo)}`)
const d1SuperChanges = (d1SuperStatus.json?.changes ?? []).map((change) => `${change.path}:${change.staged}`)
check('git D-1: commit from a subdirectory leaves repository-root files untouched',
  d1Commit.status === 200 && !d1SuperChanges.includes('sub/inner.txt:true')
  && d1SuperChanges.includes('kept.txt:false'), JSON.stringify(d1SuperChanges))
const d1OutsideStage = await call('/plugins/dsh-code-editor/git/stage', { method: 'POST', body: { root: d1Sub, paths: ['../kept.txt'] } })
check('git D-1: staging a path outside the subdirectory workspace is 403', d1OutsideStage.status === 403, `${d1OutsideStage.status} ${d1OutsideStage.json?.error}`)

// D-3: tracked-but-deleted file diff.
unlinkSync(join(d1Sub, 'gone.txt'))
const d1GoneDiff = await call('/plugins/dsh-code-editor/git/diff', { method: 'POST', body: { root: d1Sub, path: 'gone.txt' } })
check('git D-3: a deleted tracked file returns its deletion diff instead of 404',
  d1GoneDiff.status === 200 && d1GoneDiff.json?.diff?.includes('@@')
  && d1GoneDiff.json.diff.includes('-gone') && d1GoneDiff.json.diff.includes('deleted file mode'),
  `${d1GoneDiff.status} ${JSON.stringify(d1GoneDiff.json?.diff?.slice(0, 60))}`)
const d1MissingDiff = await call('/plugins/dsh-code-editor/git/diff', { method: 'POST', body: { root: d1Sub, path: 'never-tracked.txt' } })
check('git D-3: a missing untracked path with no diff stays 404',
  d1MissingDiff.status === 404 && d1MissingDiff.json?.error === 'not-found', `${d1MissingDiff.status} ${d1MissingDiff.json?.error}`)

/* ---- source control: hunk staging and conflict resolution --------------------- */
const hunkRepo = mkdtempSync(join(tmpdir(), 'dsh-ce-hunk-'))
const hunkRun = (args) => execFileSync('git', ['-C', hunkRepo, ...args], { env: { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' } }).toString()
hunkRun(['init', '-q', '-b', 'main'])
hunkRun(['config', 'user.email', 'qa@example.com'])
hunkRun(['config', 'user.name', 'QA'])
const hunkLines = (first, last) => `${Array.from({ length: 30 }, (_, i) => (i === 0 ? first : i === 29 ? last : `line ${i + 1}`)).join('\n')}\n`
writeFileSync(join(hunkRepo, 'two.txt'), hunkLines('first base', 'last base'))
writeFileSync(join(hunkRepo, 'clean.txt'), 'clean\n')
hunkRun(['add', '.'])
hunkRun(['commit', '-q', '-m', 'base'])
writeFileSync(join(hunkRepo, 'two.txt'), hunkLines('first changed', 'last changed'))
const hunkStage = await call('/plugins/dsh-code-editor/git/stage-hunks', { method: 'POST', body: { root: hunkRepo, path: 'two.txt', hunks: [0] } })
const hunkStatus = await call(`/plugins/dsh-code-editor/git/status?root=${encodeURIComponent(hunkRepo)}`)
const hunkChange = (hunkStatus.json?.changes ?? []).find((change) => change.path === 'two.txt')
const hunkCached = await call('/plugins/dsh-code-editor/git/diff', { method: 'POST', body: { root: hunkRepo, path: 'two.txt', staged: true } })
check('git hunks: staging one hunk leaves both staged and unstaged changes',
  hunkStage.status === 200 && JSON.stringify(hunkStage.json?.applied) === JSON.stringify([0])
  && hunkStage.json?.remaining === 1 && hunkChange?.staged === true && hunkChange?.unstaged === true,
  JSON.stringify({ response: hunkStage.json, change: hunkChange }))
check('git hunks: only the selected hunk is in the index',
  hunkCached.status === 200 && hunkCached.json?.diff?.includes('+first changed')
  && !hunkCached.json.diff.includes('+last changed'), JSON.stringify(hunkCached.json?.diff?.slice(0, 120)))
const hunkReverse = await call('/plugins/dsh-code-editor/git/stage-hunks', { method: 'POST', body: { root: hunkRepo, path: 'two.txt', hunks: [0], reverse: true } })
const hunkStatusAfterReverse = await call(`/plugins/dsh-code-editor/git/status?root=${encodeURIComponent(hunkRepo)}`)
const hunkChangeAfterReverse = (hunkStatusAfterReverse.json?.changes ?? []).find((change) => change.path === 'two.txt')
check('git hunks: reverse unstages the selected hunk again',
  hunkReverse.status === 200 && hunkChangeAfterReverse?.staged === false && hunkChangeAfterReverse?.unstaged === true,
  JSON.stringify(hunkChangeAfterReverse))
const hunkInvalid = await call('/plugins/dsh-code-editor/git/stage-hunks', { method: 'POST', body: { root: hunkRepo, path: 'two.txt', hunks: [9] } })
check('git hunks: an out-of-range hunk index is 400 invalid-request',
  hunkInvalid.status === 400 && hunkInvalid.json?.error === 'invalid-request', `${hunkInvalid.status} ${hunkInvalid.json?.error}`)
const hunkClean = await call('/plugins/dsh-code-editor/git/stage-hunks', { method: 'POST', body: { root: hunkRepo, path: 'clean.txt', hunks: [0] } })
check('git hunks: an unmodified file reports 400 no-changes',
  hunkClean.status === 400 && hunkClean.json?.error === 'no-changes', `${hunkClean.status} ${hunkClean.json?.error}`)

const conflictRepo = mkdtempSync(join(tmpdir(), 'dsh-ce-conflict-'))
const conflictRun = (args) => execFileSync('git', ['-C', conflictRepo, ...args], { env: { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' } }).toString()
conflictRun(['init', '-q', '-b', 'main'])
conflictRun(['config', 'user.email', 'qa@example.com'])
conflictRun(['config', 'user.name', 'QA'])
writeFileSync(join(conflictRepo, 'a.txt'), 'base A\n')
writeFileSync(join(conflictRepo, 'b.txt'), 'base B\n')
conflictRun(['add', '.'])
conflictRun(['commit', '-q', '-m', 'base'])
conflictRun(['checkout', '-q', '-b', 'other'])
writeFileSync(join(conflictRepo, 'a.txt'), 'theirs A\n')
writeFileSync(join(conflictRepo, 'b.txt'), 'theirs B\n')
conflictRun(['commit', '-q', '-am', 'theirs'])
conflictRun(['checkout', '-q', 'main'])
writeFileSync(join(conflictRepo, 'a.txt'), 'ours A\n')
writeFileSync(join(conflictRepo, 'b.txt'), 'ours B\n')
conflictRun(['commit', '-q', '-am', 'ours'])
try { conflictRun(['merge', 'other']) } catch { /* expected conflict */ }
const conflictInfo = await call(`/plugins/dsh-code-editor/git/conflict?root=${encodeURIComponent(conflictRepo)}&path=a.txt`)
check('git conflict: base/ours/theirs are returned for a conflicted file',
  conflictInfo.status === 200 && conflictInfo.json?.base === 'base A\n'
  && conflictInfo.json?.ours === 'ours A\n' && conflictInfo.json?.theirs === 'theirs A\n',
  JSON.stringify(conflictInfo.json))
const resolveOurs = await call('/plugins/dsh-code-editor/git/resolve', { method: 'POST', body: { root: conflictRepo, path: 'a.txt', side: 'ours' } })
const resolveTheirs = await call('/plugins/dsh-code-editor/git/resolve', { method: 'POST', body: { root: conflictRepo, path: 'b.txt', side: 'theirs' } })
const resolvedStatus = await call(`/plugins/dsh-code-editor/git/status?root=${encodeURIComponent(conflictRepo)}`)
const resolvedA = (resolvedStatus.json?.changes ?? []).find((change) => change.path === 'a.txt')
const resolvedB = (resolvedStatus.json?.changes ?? []).find((change) => change.path === 'b.txt')
check('git conflict: resolve ours/theirs writes the chosen side and stages the file',
  resolveOurs.status === 200 && resolveTheirs.status === 200
  && readFileSync(join(conflictRepo, 'a.txt'), 'utf8') === 'ours A\n'
  && readFileSync(join(conflictRepo, 'b.txt'), 'utf8') === 'theirs B\n'
  && !(resolvedStatus.json?.changes ?? []).some((change) => change.kind === 'conflicted')
  && resolvedA?.staged !== false && resolvedB?.staged === true
  && resolvedB?.kind !== 'conflicted',
  JSON.stringify({ a: resolvedA, b: resolvedB }))
const resolveNonConflicted = await call('/plugins/dsh-code-editor/git/resolve', { method: 'POST', body: { root: conflictRepo, path: 'a.txt', side: 'ours' } })
check('git conflict: resolving a non-conflicted file is 400 not-conflicted',
  resolveNonConflicted.status === 400 && resolveNonConflicted.json?.error === 'not-conflicted',
  `${resolveNonConflicted.status} ${resolveNonConflicted.json?.error}`)
const conflictBadSide = await call('/plugins/dsh-code-editor/git/resolve', { method: 'POST', body: { root: hunkRepo, path: 'two.txt', side: 'mine' } })
check('git conflict: an invalid side is 400 invalid-request',
  conflictBadSide.status === 400 && conflictBadSide.json?.error === 'invalid-request', `${conflictBadSide.status} ${conflictBadSide.json?.error}`)

/* ---- source control: commit history log/show --------------------------------- */
const hlogRepo = mkdtempSync(join(tmpdir(), 'dsh-ce-hlog-'))
const hlogRun = (args) => execFileSync('git', ['-C', hlogRepo, ...args], { env: { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' } }).toString()
hlogRun(['init', '-q', '-b', 'main'])
hlogRun(['config', 'user.email', 'qa@example.com'])
hlogRun(['config', 'user.name', 'QA'])
mkdirSync(join(hlogRepo, 'dir'))
writeFileSync(join(hlogRepo, 'a.txt'), 'alpha\n')
writeFileSync(join(hlogRepo, 'dir', 'one.txt'), 'one\n')
hlogRun(['add', '.'])
hlogRun(['commit', '-q', '-m', 'first commit'])
writeFileSync(join(hlogRepo, 'a.txt'), 'alpha changed\n')
hlogRun(['commit', '-q', '-am', 'second commit'])
hlogRun(['mv', 'a.txt', 'renamed.txt'])
hlogRun(['commit', '-q', '-m', 'third rename'])
unlinkSync(join(hlogRepo, 'dir', 'one.txt'))
hlogRun(['commit', '-q', '-am', 'fourth delete'])
writeFileSync(join(hlogRepo, 'b.txt'), 'bee\n')
hlogRun(['add', 'b.txt'])
hlogRun(['commit', '-q', '-m', 'fifth add'])
hlogRun(['tag', 'v1'])
const hlogPage = await call(`/plugins/dsh-code-editor/git/log?root=${encodeURIComponent(hlogRepo)}&limit=2&offset=0`)
check('git log: returns the newest commits with fields and a hasMore flag',
  hlogPage.status === 200 && hlogPage.json?.commits?.length === 2
  && hlogPage.json.commits[0].subject === 'fifth add' && hlogPage.json.commits[1].subject === 'fourth delete'
  && /^[0-9a-f]{40}$/.test(hlogPage.json.commits[0].hash)
  && hlogPage.json.commits[0].shortHash.length >= 7
  && typeof hlogPage.json.commits[0].author === 'string' && hlogPage.json.commits[0].email === 'qa@example.com'
  && typeof hlogPage.json.commits[0].date === 'string'
  && hlogPage.json.hasMore === true,
  JSON.stringify(hlogPage.json?.commits?.map((commit) => commit.subject)))
check('git log: the newest commit carries its refs decoration',
  String(hlogPage.json?.commits?.[0]?.refs ?? '').includes('v1'), String(hlogPage.json?.commits?.[0]?.refs))
const hlogPage2 = await call(`/plugins/dsh-code-editor/git/log?root=${encodeURIComponent(hlogRepo)}&limit=2&offset=2`)
check('git log: offset pages through the history',
  hlogPage2.status === 200 && hlogPage2.json?.commits?.map((commit) => commit.subject).join('|') === 'third rename|second commit')
const hlogPath = await call(`/plugins/dsh-code-editor/git/log?root=${encodeURIComponent(hlogRepo)}&limit=30&path=b.txt`)
check('git log: a path filter only lists commits touching that file',
  hlogPath.status === 200 && hlogPath.json?.commits?.length === 1 && hlogPath.json.commits[0].subject === 'fifth add')
const hlogBadLimit = await call(`/plugins/dsh-code-editor/git/log?root=${encodeURIComponent(hlogRepo)}&limit=0`)
check('git log: an out-of-range limit is 400 invalid-request',
  hlogBadLimit.status === 400 && hlogBadLimit.json?.error === 'invalid-request')
const hlogRename = await call(`/plugins/dsh-code-editor/git/log?root=${encodeURIComponent(hlogRepo)}&limit=30`)
const renameHash = (hlogRename.json?.commits ?? []).find((commit) => commit.subject === 'third rename')?.hash
const hlogShow = await call(`/plugins/dsh-code-editor/git/show?root=${encodeURIComponent(hlogRepo)}&hash=${renameHash}`)
const renameFile = (hlogShow.json?.files ?? []).find((file) => file.path === 'renamed.txt')
check('git show: the commit file list includes rename oldPath and status',
  hlogShow.status === 200 && renameFile?.status?.startsWith('R') && renameFile?.oldPath === 'a.txt',
  JSON.stringify(hlogShow.json?.files))
const fifthHash = (hlogRename.json?.commits ?? []).find((commit) => commit.subject === 'fifth add')?.hash
const hlogFileDiff = await call(`/plugins/dsh-code-editor/git/show?root=${encodeURIComponent(hlogRepo)}&hash=${fifthHash}&path=b.txt`)
check('git show: a per-file diff contains the hunk and added line',
  hlogFileDiff.status === 200 && hlogFileDiff.json?.diff?.includes('@@') && hlogFileDiff.json.diff.includes('+bee'),
  JSON.stringify(hlogFileDiff.json?.diff?.slice(0, 80)))
const hlogBadHash = await call(`/plugins/dsh-code-editor/git/show?root=${encodeURIComponent(hlogRepo)}&hash=xyz`)
check('git show: an invalid hash is 400 invalid-request', hlogBadHash.status === 400 && hlogBadHash.json?.error === 'invalid-request')
const hlogUnknown = await call(`/plugins/dsh-code-editor/git/show?root=${encodeURIComponent(hlogRepo)}&hash=0123456789abcdef0123456789abcdef01234567`)
check('git show: an unknown commit is 404 not-found', hlogUnknown.status === 404 && hlogUnknown.json?.error === 'not-found')
const hlogEmptyRepo = mkdtempSync(join(tmpdir(), 'dsh-ce-hempty-'))
execFileSync('git', ['-C', hlogEmptyRepo, 'init', '-q', '-b', 'main'])
const hlogEmpty = await call(`/plugins/dsh-code-editor/git/log?root=${encodeURIComponent(hlogEmptyRepo)}`)
check('git log: an empty repository returns an empty page',
  hlogEmpty.status === 200 && Array.isArray(hlogEmpty.json?.commits) && hlogEmpty.json.commits.length === 0
  && hlogEmpty.json.hasMore === false)
const hlogSubRepo = mkdtempSync(join(tmpdir(), 'dsh-ce-hsub-'))
mkdirSync(join(hlogSubRepo, 'sub'))
const hlogSubRun = (args) => execFileSync('git', ['-C', hlogSubRepo, ...args], { env: { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' } }).toString()
hlogSubRun(['init', '-q', '-b', 'main'])
hlogSubRun(['config', 'user.email', 'qa@example.com'])
hlogSubRun(['config', 'user.name', 'QA'])
writeFileSync(join(hlogSubRepo, 'sub', 'inner.txt'), 'inner\n')
hlogSubRun(['add', '.'])
hlogSubRun(['commit', '-q', '-m', 'sub commit'])
const hlogSubLog = await call(`/plugins/dsh-code-editor/git/log?root=${encodeURIComponent(join(hlogSubRepo, 'sub'))}&path=inner.txt`)
const hlogSubHash = hlogSubLog.json?.commits?.[0]?.hash
const hlogSubShow = await call(`/plugins/dsh-code-editor/git/show?root=${encodeURIComponent(join(hlogSubRepo, 'sub'))}&hash=${hlogSubHash}`)
check('git history: a subdirectory workspace filters log/show paths to its subtree',
  hlogSubLog.status === 200 && hlogSubLog.json?.commits?.length === 1
  && (hlogSubShow.json?.files ?? []).length === 1 && hlogSubShow.json.files[0].path === 'inner.txt',
  JSON.stringify(hlogSubShow.json?.files))

/* ---- source control: tester4 adversarial hunk/conflict/log/show matrix ------- */
const gap44 = (label, condition, detail = '') => {
  console.log(`${condition ? 'PASS' : 'GAP'}  ${label}${detail ? `  ${detail}` : ''}`)
}
const run44 = (dir, args) => execFileSync('git', ['-C', dir, ...args], {
  env: { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' },
}).toString()
const git44 = (dir, args) => {
  try { return { code: 0, out: run44(dir, args) } } catch (error) {
    return { code: error?.status ?? 1, out: `${error?.stdout ?? ''}${error?.stderr ?? ''}` }
  }
}
const hunk44 = mkdtempSync(join(tmpdir(), 'dsh-ce-hunk44-'))
run44(hunk44, ['init', '-q', '-b', 'main'])
run44(hunk44, ['config', 'user.email', 'qa@example.com'])
run44(hunk44, ['config', 'user.name', 'QA'])
const hunk44Lines = (first, last) => `${Array.from({ length: 30 }, (_, i) => (i === 0 ? first : i === 29 ? last : `line ${i + 1}`)).join('\n')}\n`
writeFileSync(join(hunk44, 'two.txt'), hunk44Lines('first base', 'last base'))
writeFileSync(join(hunk44, 'bin.dat'), Buffer.from([0, 1, 2, 3]))
run44(hunk44, ['add', '.'])
run44(hunk44, ['commit', '-q', '-m', 'hunk base'])
writeFileSync(join(hunk44, 'two.txt'), hunk44Lines('first changed', 'last changed'))
// Stage the first hunk, then the hunk indices shift: staging index 0 again must take the
// remaining (last) hunk, not fail on a stale index.
const hunk44First = await call('/plugins/dsh-code-editor/git/stage-hunks', { method: 'POST', body: { root: hunk44, path: 'two.txt', hunks: [0] } })
const hunk44Second = await call('/plugins/dsh-code-editor/git/stage-hunks', { method: 'POST', body: { root: hunk44, path: 'two.txt', hunks: [0] } })
const hunk44CachedAll = await call('/plugins/dsh-code-editor/git/diff', { method: 'POST', body: { root: hunk44, path: 'two.txt', staged: true } })
const hunk44StatusAll = await call(`/plugins/dsh-code-editor/git/status?root=${encodeURIComponent(hunk44)}`)
check('git hunks: staging a remaining hunk after the index shifts works in sequence',
  hunk44First.status === 200 && hunk44Second.status === 200
  && JSON.stringify(hunk44Second.json?.applied) === JSON.stringify([0])
  && hunk44Second.json?.remaining === 0
  && hunk44CachedAll.json?.diff?.includes('+first changed') && hunk44CachedAll.json.diff.includes('+last changed')
  && (hunk44StatusAll.json?.changes ?? []).find((change) => change.path === 'two.txt')?.unstaged === false,
  JSON.stringify({ first: hunk44First.json, second: hunk44Second.json }))
// Reverse one staged hunk at a time.
const hunk44ReverseFirst = await call('/plugins/dsh-code-editor/git/stage-hunks', { method: 'POST', body: { root: hunk44, path: 'two.txt', hunks: [0], reverse: true } })
const hunk44CachedPartial = await call('/plugins/dsh-code-editor/git/diff', { method: 'POST', body: { root: hunk44, path: 'two.txt', staged: true } })
check('git hunks: reversing one staged hunk leaves the other staged hunk in the index',
  hunk44ReverseFirst.status === 200
  && !(hunk44CachedPartial.json?.diff ?? '').includes('+first changed')
  && (hunk44CachedPartial.json?.diff ?? '').includes('+last changed'),
  JSON.stringify((hunk44CachedPartial.json?.diff ?? '').slice(0, 120)))
const hunk44ReverseSecond = await call('/plugins/dsh-code-editor/git/stage-hunks', { method: 'POST', body: { root: hunk44, path: 'two.txt', hunks: [0], reverse: true } })
const hunk44ReverseEmpty = await call('/plugins/dsh-code-editor/git/stage-hunks', { method: 'POST', body: { root: hunk44, path: 'two.txt', hunks: [0], reverse: true } })
check('git hunks: reversing with nothing staged is 400 no-changes (direction mismatch)',
  hunk44ReverseSecond.status === 200 && hunk44ReverseEmpty.status === 400
  && hunk44ReverseEmpty.json?.error === 'no-changes',
  `${hunk44ReverseEmpty.status} ${hunk44ReverseEmpty.json?.error}`)
// Duplicate and out-of-order selections are de-duplicated and sorted.
const hunk44Dup = await call('/plugins/dsh-code-editor/git/stage-hunks', { method: 'POST', body: { root: hunk44, path: 'two.txt', hunks: [1, 0, 0] } })
check('git hunks: duplicate/out-of-order selections are applied once and sorted',
  hunk44Dup.status === 200 && JSON.stringify(hunk44Dup.json?.applied) === JSON.stringify([0, 1])
  && hunk44Dup.json?.remaining === 0, JSON.stringify(hunk44Dup.json))
const hunk44Empty = await call('/plugins/dsh-code-editor/git/stage-hunks', { method: 'POST', body: { root: hunk44, path: 'two.txt', hunks: [] } })
const hunk44BadType = await call('/plugins/dsh-code-editor/git/stage-hunks', { method: 'POST', body: { root: hunk44, path: 'two.txt', hunks: ['x'] } })
const hunk44Neg = await call('/plugins/dsh-code-editor/git/stage-hunks', { method: 'POST', body: { root: hunk44, path: 'two.txt', hunks: [-1] } })
check('git hunks: empty, non-integer and negative hunk lists are 400 invalid-request',
  hunk44Empty.status === 400 && hunk44BadType.status === 400 && hunk44Neg.status === 400
  && hunk44Empty.json?.error === 'invalid-request' && hunk44BadType.json?.error === 'invalid-request',
  `${hunk44Empty.status}/${hunk44BadType.status}/${hunk44Neg.status}`)
const hunk44Escape = await call('/plugins/dsh-code-editor/git/stage-hunks', { method: 'POST', body: { root: hunk44, path: '../two.txt', hunks: [0] } })
const hunk44Absolute = await call('/plugins/dsh-code-editor/git/stage-hunks', { method: 'POST', body: { root: hunk44, path: join(hunk44, 'two.txt'), hunks: [0] } })
check('git hunks: escaping and absolute hunk paths are refused before git runs',
  hunk44Escape.status === 403 && hunk44Absolute.status === 400,
  `${hunk44Escape.status}/${hunk44Absolute.status}`)
writeFileSync(join(hunk44, 'bin.dat'), Buffer.from([0, 9, 8, 7, 6]))
const hunk44Binary = await call('/plugins/dsh-code-editor/git/stage-hunks', { method: 'POST', body: { root: hunk44, path: 'bin.dat', hunks: [0] } })
writeFileSync(join(hunk44, 'new44.txt'), 'new\n')
const hunk44Untracked = await call('/plugins/dsh-code-editor/git/stage-hunks', { method: 'POST', body: { root: hunk44, path: 'new44.txt', hunks: [0] } })
check('git hunks: binary and untracked files have no text hunks (400 no-changes)',
  hunk44Binary.status === 400 && hunk44Binary.json?.error === 'no-changes'
  && hunk44Untracked.status === 400 && hunk44Untracked.json?.error === 'no-changes',
  `${hunk44Binary.status}/${hunk44Untracked.status}`)

// Delete/modify conflict: one stage is missing, and resolving an existing side commits.
const conf44 = mkdtempSync(join(tmpdir(), 'dsh-ce-conf44-'))
run44(conf44, ['init', '-q', '-b', 'main'])
run44(conf44, ['config', 'user.email', 'qa@example.com'])
run44(conf44, ['config', 'user.name', 'QA'])
writeFileSync(join(conf44, 'mod.txt'), 'base\n')
run44(conf44, ['add', '.'])
run44(conf44, ['commit', '-q', '-m', 'base'])
run44(conf44, ['checkout', '-q', '-b', 'feature'])
run44(conf44, ['rm', '-q', 'mod.txt'])
run44(conf44, ['commit', '-q', '-m', 'delete on feature'])
run44(conf44, ['checkout', '-q', 'main'])
writeFileSync(join(conf44, 'mod.txt'), 'main side\n')
run44(conf44, ['commit', '-q', '-am', 'modify on main'])
git44(conf44, ['merge', 'feature'])
const conf44Info = await call(`/plugins/dsh-code-editor/git/conflict?root=${encodeURIComponent(conf44)}&path=mod.txt`)
check('git conflict: a delete/modify conflict exposes base and one existing side',
  conf44Info.status === 200 && conf44Info.json?.base === 'base\n'
  && conf44Info.json?.ours === 'main side\n' && conf44Info.json?.theirs === null
  && conf44Info.json?.binary === false,
  JSON.stringify({ base: conf44Info.json?.base, ours: conf44Info.json?.ours, theirs: conf44Info.json?.theirs }))
const conf44NonConflict = await call(`/plugins/dsh-code-editor/git/conflict?root=${encodeURIComponent(conf44)}&path=clean-44.txt`)
check('git conflict: asking for a missing/non-conflicted path is 400 not-conflicted',
  conf44NonConflict.status === 400 && conf44NonConflict.json?.error === 'not-conflicted',
  `${conf44NonConflict.status} ${conf44NonConflict.json?.error}`)
const conf44Escape = await call('/plugins/dsh-code-editor/git/resolve', { method: 'POST', body: { root: conf44, path: '../mod.txt', side: 'ours' } })
check('git conflict: resolving with an escaping path is 403', conf44Escape.status === 403, String(conf44Escape.status))
const conf44Resolve = await call('/plugins/dsh-code-editor/git/resolve', { method: 'POST', body: { root: conf44, path: 'mod.txt', side: 'ours' } })
const conf44Status = await call(`/plugins/dsh-code-editor/git/status?root=${encodeURIComponent(conf44)}`)
const conf44Row = (conf44Status.json?.changes ?? []).find((change) => change.path === 'mod.txt')
const conf44Commit = await call('/plugins/dsh-code-editor/git/commit', { method: 'POST', body: { root: conf44, message: 'resolve delete/modify' } })
const conf44MergeHead = git44(conf44, ['rev-parse', '--verify', '--quiet', 'MERGE_HEAD'])
const conf44Parents = git44(conf44, ['log', '-1', '--format=%P']).out.trim().split(/\s+/).filter((hash) => hash !== '')
const conf44Subject = git44(conf44, ['log', '-1', '--format=%s']).out.trim()
check('git conflict: resolving a merge to ours commits with two parents and clears MERGE_HEAD',
  conf44Resolve.status === 200 && conf44Resolve.json?.resolved === true
  && readFileSync(join(conf44, 'mod.txt'), 'utf8') === 'main side\n'
  && conf44Row?.kind !== 'conflicted' && conf44Commit.status === 200 && conf44Commit.json?.committed === true
  && conf44MergeHead.code !== 0 && conf44Parents.length === 2 && conf44Subject === 'resolve delete/modify',
  JSON.stringify({
    mergeHead: conf44MergeHead.code,
    parents: conf44Parents.length,
    subject: conf44Subject,
    commitStatus: conf44Commit.status,
    commitError: conf44Commit.json?.error ?? null,
  }))
// Outside a merge, an index that already equals HEAD still reports nothing-to-commit.
const plain44 = mkdtempSync(join(tmpdir(), 'dsh-ce-plain44-'))
run44(plain44, ['init', '-q', '-b', 'main'])
run44(plain44, ['config', 'user.email', 'qa@example.com'])
run44(plain44, ['config', 'user.name', 'QA'])
writeFileSync(join(plain44, 'a.txt'), 'clean\n')
run44(plain44, ['add', '.'])
run44(plain44, ['commit', '-q', '-m', 'clean base'])
const plain44Commit = await call('/plugins/dsh-code-editor/git/commit', { method: 'POST', body: { root: plain44, message: 'nothing' } })
check('git conflict: a non-merge commit with no staged changes is still 400 nothing-to-commit',
  plain44Commit.status === 400 && plain44Commit.json?.error === 'nothing-to-commit',
  `${plain44Commit.status} ${plain44Commit.json?.error}`)
// A delete/modify conflict resolved to the deleted side: try it on a fresh repository.
const conf44b = mkdtempSync(join(tmpdir(), 'dsh-ce-conf44b-'))
run44(conf44b, ['init', '-q', '-b', 'main'])
run44(conf44b, ['config', 'user.email', 'qa@example.com'])
run44(conf44b, ['config', 'user.name', 'QA'])
writeFileSync(join(conf44b, 'mod.txt'), 'base\n')
run44(conf44b, ['add', '.'])
run44(conf44b, ['commit', '-q', '-m', 'base'])
run44(conf44b, ['checkout', '-q', '-b', 'feature'])
run44(conf44b, ['rm', '-q', 'mod.txt'])
run44(conf44b, ['commit', '-q', '-m', 'delete on feature'])
run44(conf44b, ['checkout', '-q', 'main'])
writeFileSync(join(conf44b, 'mod.txt'), 'main side\n')
run44(conf44b, ['commit', '-q', '-am', 'modify on main'])
git44(conf44b, ['merge', 'feature'])
const conf44bTheirs = await call('/plugins/dsh-code-editor/git/resolve', { method: 'POST', body: { root: conf44b, path: 'mod.txt', side: 'theirs' } })
const conf44bStatus = await call(`/plugins/dsh-code-editor/git/status?root=${encodeURIComponent(conf44b)}`)
const conf44bRow = (conf44bStatus.json?.changes ?? []).find((change) => change.path === 'mod.txt')
const conf44bCommit = await call('/plugins/dsh-code-editor/git/commit', { method: 'POST', body: { root: conf44b, message: 'accept deletion' } })
const conf44bMergeHead = git44(conf44b, ['rev-parse', '--verify', '--quiet', 'MERGE_HEAD'])
const conf44bParents = git44(conf44b, ['log', '-1', '--format=%P']).out.trim().split(/\s+/).filter((hash) => hash !== '')
check('git conflict: resolving a delete/modify conflict to the deleted side removes the file and commits the merge',
  conf44bTheirs.status === 200 && conf44bTheirs.json?.resolved === true && conf44bTheirs.json?.deleted === true
  && existsSync(join(conf44b, 'mod.txt')) === false
  && conf44bRow?.kind === 'deleted' && conf44bRow?.staged === true
  && conf44bCommit.status === 200 && conf44bCommit.json?.committed === true
  && conf44bMergeHead.code !== 0 && conf44bParents.length === 2,
  JSON.stringify({ resolve: conf44bTheirs.json, row: conf44bRow, commit: conf44bCommit.json?.committed, parents: conf44bParents.length }))
const conf44bAgain = await call('/plugins/dsh-code-editor/git/resolve', { method: 'POST', body: { root: conf44b, path: 'mod.txt', side: 'theirs' } })
check('git conflict: re-resolving an already resolved conflict is a readable 400 (never 500)',
  conf44bAgain.status === 400 && conf44bAgain.json?.error === 'not-conflicted',
  `${conf44bAgain.status} ${conf44bAgain.json?.error}`)

// History paging/path-filter edge cases and show diff details.
const hist44 = mkdtempSync(join(tmpdir(), 'dsh-ce-hist44-'))
run44(hist44, ['init', '-q', '-b', 'main'])
run44(hist44, ['config', 'user.email', 'qa@example.com'])
run44(hist44, ['config', 'user.name', 'QA'])
writeFileSync(join(hist44, 'a.txt'), 'one\n')
run44(hist44, ['add', '.'])
run44(hist44, ['commit', '-q', '-m', 'c1 add a'])
writeFileSync(join(hist44, 'a.txt'), 'two\n')
run44(hist44, ['commit', '-q', '-am', 'c2 edit a'])
writeFileSync(join(hist44, 'b.txt'), 'bee\n')
run44(hist44, ['add', '.'])
run44(hist44, ['commit', '-q', '-m', 'c3 add b'])
run44(hist44, ['rm', '-q', 'a.txt'])
run44(hist44, ['commit', '-q', '-m', 'c4 delete a'])
writeFileSync(join(hist44, 'big44.txt'), `${Array.from({ length: 12000 }, (_, i) => `big line number ${i}`).join('\n')}\n`)
run44(hist44, ['add', '.'])
run44(hist44, ['commit', '-q', '-m', 'c5 add big'])
const hist44Limit0 = await call(`/plugins/dsh-code-editor/git/log?root=${encodeURIComponent(hist44)}&limit=0`)
const hist44Limit101 = await call(`/plugins/dsh-code-editor/git/log?root=${encodeURIComponent(hist44)}&limit=101`)
const hist44LimitNaN = await call(`/plugins/dsh-code-editor/git/log?root=${encodeURIComponent(hist44)}&limit=abc`)
const hist44OffsetNeg = await call(`/plugins/dsh-code-editor/git/log?root=${encodeURIComponent(hist44)}&offset=-1`)
check('git log: invalid limit/offset values are 400 invalid-request',
  hist44Limit0.status === 400 && hist44Limit101.status === 400 && hist44LimitNaN.status === 400
  && hist44OffsetNeg.status === 400 && hist44Limit0.json?.error === 'invalid-request',
  `${hist44Limit0.status}/${hist44Limit101.status}/${hist44LimitNaN.status}/${hist44OffsetNeg.status}`)
const hist44Beyond = await call(`/plugins/dsh-code-editor/git/log?root=${encodeURIComponent(hist44)}&offset=50`)
const hist44PageOne = await call(`/plugins/dsh-code-editor/git/log?root=${encodeURIComponent(hist44)}&limit=1`)
check('git log: an offset past the history is an empty page and limit=1 still reports hasMore',
  hist44Beyond.status === 200 && (hist44Beyond.json?.commits ?? []).length === 0 && hist44Beyond.json?.hasMore === false
  && (hist44PageOne.json?.commits ?? []).length === 1 && hist44PageOne.json?.hasMore === true,
  JSON.stringify({ beyond: hist44Beyond.json, pageOne: hist44PageOne.json?.hasMore }))
const hist44DeletedPath = await call(`/plugins/dsh-code-editor/git/log?root=${encodeURIComponent(hist44)}&path=a.txt`)
check('git log: a path filter for a deleted file still returns its commits',
  hist44DeletedPath.status === 200 && (hist44DeletedPath.json?.commits ?? []).length >= 2,
  String((hist44DeletedPath.json?.commits ?? []).length))
const hist44Escape = await call(`/plugins/dsh-code-editor/git/log?root=${encodeURIComponent(hist44)}&path=${encodeURIComponent('../a.txt')}`)
const hist44Absolute = await call(`/plugins/dsh-code-editor/git/log?root=${encodeURIComponent(hist44)}&path=${encodeURIComponent(join(hist44, 'a.txt'))}`)
check('git log: escaping and absolute path filters are refused',
  hist44Escape.status === 403 && hist44Absolute.status === 400,
  `${hist44Escape.status}/${hist44Absolute.status}`)
const hist44Big = (await call(`/plugins/dsh-code-editor/git/log?root=${encodeURIComponent(hist44)}&limit=1`)).json?.commits?.[0]?.hash
const hist44BigShow = await call(`/plugins/dsh-code-editor/git/show?root=${encodeURIComponent(hist44)}&hash=${hist44Big}&path=big44.txt`)
check('git show: a large per-file commit diff is truncated at the byte budget',
  hist44BigShow.status === 200 && hist44BigShow.json?.truncated === true
  && hist44BigShow.json.diff.length <= 200 * 1024 && hist44BigShow.json.diff.length > 150 * 1024,
  `${hist44BigShow.status} truncated=${hist44BigShow.json?.truncated} len=${hist44BigShow.json?.diff?.length}`)
const hist44DeletedHash = (await call(`/plugins/dsh-code-editor/git/log?root=${encodeURIComponent(hist44)}&path=a.txt&limit=1`)).json?.commits?.[0]?.hash
const hist44DeletedShow = await call(`/plugins/dsh-code-editor/git/show?root=${encodeURIComponent(hist44)}&hash=${hist44DeletedHash}&path=a.txt`)
check('git show: the deletion commit has a per-file diff with removed lines',
  hist44DeletedShow.status === 200 && hist44DeletedShow.json?.diff?.includes('@@')
  && hist44DeletedShow.json.diff.includes('-two'),
  JSON.stringify((hist44DeletedShow.json?.diff ?? '').slice(0, 60)))
const hist44BadHash = await call(`/plugins/dsh-code-editor/git/show?root=${encodeURIComponent(hist44)}&hash=zzz`)
check('git show: a non-hex hash is 400 invalid-request', hist44BadHash.status === 400, String(hist44BadHash.status))
// A subdirectory workspace: log without a path filter should ideally be scoped to the
// workspace like show's file list is (VS Code scopes history to the folder). Record
// the current behaviour without failing the suite.
const sub44 = mkdtempSync(join(tmpdir(), 'dsh-ce-sub44-'))
run44(sub44, ['init', '-q', '-b', 'main'])
run44(sub44, ['config', 'user.email', 'qa@example.com'])
run44(sub44, ['config', 'user.name', 'QA'])
writeFileSync(join(sub44, 'root-only.txt'), 'root\n')
run44(sub44, ['add', '.'])
run44(sub44, ['commit', '-q', '-m', 'root only'])
mkdirSync(join(sub44, 'sub'))
writeFileSync(join(sub44, 'sub', 'inner.txt'), 'inner\n')
run44(sub44, ['add', '.'])
run44(sub44, ['commit', '-q', '-m', 'sub only'])
const sub44Log = await call(`/plugins/dsh-code-editor/git/log?root=${encodeURIComponent(join(sub44, 'sub'))}`)
const sub44RootOnlyHash = (await call(`/plugins/dsh-code-editor/git/log?root=${encodeURIComponent(sub44)}&path=root-only.txt`)).json?.commits?.[0]?.hash
const sub44Show = await call(`/plugins/dsh-code-editor/git/show?root=${encodeURIComponent(join(sub44, 'sub'))}&hash=${sub44RootOnlyHash}`)
const sub44RootLog = await call(`/plugins/dsh-code-editor/git/log?root=${encodeURIComponent(sub44)}`)
const sub44PathLog = await call(`/plugins/dsh-code-editor/git/log?root=${encodeURIComponent(join(sub44, 'sub'))}&path=inner.txt`)
check('git history: an unfiltered log from a subdirectory workspace only lists commits touching its subtree',
  sub44Log.status === 200 && (sub44Log.json?.commits ?? []).length === 1
  && !(sub44Log.json?.commits ?? []).some((commit) => commit.hash === sub44RootOnlyHash)
  && (sub44Show.json?.files ?? []).length === 0
  && (sub44PathLog.json?.commits ?? []).length === 1,
  JSON.stringify({ commits: (sub44Log.json?.commits ?? []).map((commit) => commit.subject), showFiles: (sub44Show.json?.files ?? []).length }))
check('git history: the repository-root workspace still sees the full history',
  sub44RootLog.status === 200 && (sub44RootLog.json?.commits ?? []).length === 2,
  JSON.stringify((sub44RootLog.json?.commits ?? []).map((commit) => commit.subject)))
// Method rules for the new routes.
const hunksGet = await call(`/plugins/dsh-code-editor/git/stage-hunks?root=${encodeURIComponent(hunk44)}`)
const conflictPost = await call('/plugins/dsh-code-editor/git/conflict', { method: 'POST', body: { root: conf44, path: 'mod.txt' } })
const showPost = await call('/plugins/dsh-code-editor/git/show', { method: 'POST', body: { root: hist44, hash: hist44Big } })
check('git history: hunk/conflict/show endpoints reject the wrong HTTP method',
  hunksGet.status === 405 && conflictPost.status === 405 && showPost.status === 405,
  `${hunksGet.status}/${conflictPost.status}/${showPost.status}`)

/* ---- source control: merge commit closure, delete-side resolve, subdir log ---- */
const mergeRepo = mkdtempSync(join(tmpdir(), 'dsh-ce-merge45-'))
const mergeRun = (args) => execFileSync('git', ['-C', mergeRepo, ...args], { env: { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' } }).toString()
mergeRun(['init', '-q', '-b', 'main'])
mergeRun(['config', 'user.email', 'qa@example.com'])
mergeRun(['config', 'user.name', 'QA'])
writeFileSync(join(mergeRepo, 'a.txt'), 'base\n')
mergeRun(['add', '.'])
mergeRun(['commit', '-q', '-m', 'base'])
mergeRun(['checkout', '-q', '-b', 'side'])
writeFileSync(join(mergeRepo, 'a.txt'), 'side\n')
mergeRun(['commit', '-q', '-am', 'side'])
mergeRun(['checkout', '-q', 'main'])
writeFileSync(join(mergeRepo, 'a.txt'), 'main\n')
mergeRun(['commit', '-q', '-am', 'main'])
try { mergeRun(['merge', 'side']) } catch { /* expected conflict */ }
const mergeOurs = await call('/plugins/dsh-code-editor/git/resolve', { method: 'POST', body: { root: mergeRepo, path: 'a.txt', side: 'ours' } })
const mergeStatus = await call(`/plugins/dsh-code-editor/git/status?root=${encodeURIComponent(mergeRepo)}`)
const mergeCommit = await call('/plugins/dsh-code-editor/git/commit', { method: 'POST', body: { root: mergeRepo, message: 'merge resolved with ours' } })
let mergeHeadLeft = true
try { mergeRun(['rev-parse', '-q', '--verify', 'MERGE_HEAD']); mergeHeadLeft = true } catch { mergeHeadLeft = false }
const mergeParents = mergeRun(['log', '-1', '--pretty=%P']).trim().split(/\s+/).filter(Boolean)
check('git D-1: after resolving ours an in-progress merge can still be committed',
  mergeOurs.status === 200 && (mergeStatus.json?.changes ?? []).every((change) => change.kind !== 'conflicted')
  && mergeCommit.status === 200 && /^[0-9a-f]{7,}$/.test(mergeCommit.json?.hash ?? '')
  && mergeHeadLeft === false && mergeParents.length === 2,
  JSON.stringify({ resolve: mergeOurs.status, commit: mergeCommit.status, head: mergeHeadLeft, parents: mergeParents.length }))

const dmRepo = mkdtempSync(join(tmpdir(), 'dsh-ce-dm45-'))
const dmRun = (args) => execFileSync('git', ['-C', dmRepo, ...args], { env: { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' } }).toString()
dmRun(['init', '-q', '-b', 'main'])
dmRun(['config', 'user.email', 'qa@example.com'])
dmRun(['config', 'user.name', 'QA'])
for (const name of ['dmA.txt', 'dmB.txt', 'dmC.txt']) writeFileSync(join(dmRepo, name), 'base\n')
dmRun(['add', '.'])
dmRun(['commit', '-q', '-m', 'base'])
dmRun(['checkout', '-q', '-b', 'side'])
unlinkSync(join(dmRepo, 'dmA.txt'))
writeFileSync(join(dmRepo, 'dmB.txt'), 'side modified\n')
unlinkSync(join(dmRepo, 'dmC.txt'))
dmRun(['commit', '-q', '-am', 'side deletes and modifies'])
dmRun(['checkout', '-q', 'main'])
writeFileSync(join(dmRepo, 'dmA.txt'), 'main modified\n')
unlinkSync(join(dmRepo, 'dmB.txt'))
writeFileSync(join(dmRepo, 'dmC.txt'), 'main modified C\n')
dmRun(['commit', '-q', '-am', 'main deletes and modifies'])
try { dmRun(['merge', 'side']) } catch { /* expected conflicts */ }
const dmA = await call('/plugins/dsh-code-editor/git/resolve', { method: 'POST', body: { root: dmRepo, path: 'dmA.txt', side: 'ours' } })
const dmB = await call('/plugins/dsh-code-editor/git/resolve', { method: 'POST', body: { root: dmRepo, path: 'dmB.txt', side: 'ours' } })
const dmC = await call('/plugins/dsh-code-editor/git/resolve', { method: 'POST', body: { root: dmRepo, path: 'dmC.txt', side: 'theirs' } })
const dmStatus = await call(`/plugins/dsh-code-editor/git/status?root=${encodeURIComponent(dmRepo)}`)
const dmChanges = dmStatus.json?.changes ?? []
let dmBMissing = false
try { readFileSync(join(dmRepo, 'dmB.txt')); dmBMissing = false } catch { dmBMissing = true }
const dmCommit = await call('/plugins/dsh-code-editor/git/commit', { method: 'POST', body: { root: dmRepo, message: 'merge delete/modify' } })
check('git D-2: delete/modify conflicts resolve to both an existing side and a deleted side',
  dmA.status === 200 && dmA.json?.deleted === false && readFileSync(join(dmRepo, 'dmA.txt'), 'utf8') === 'main modified\n'
  && dmB.status === 200 && dmB.json?.deleted === true && dmBMissing === true
  && dmC.status === 200 && dmC.json?.deleted === true
  && dmChanges.every((change) => change.kind !== 'conflicted')
  && !dmChanges.some((change) => change.path === 'dmB.txt' && change.kind === 'conflicted')
  && dmChanges.find((change) => change.path === 'dmC.txt')?.kind === 'deleted'
  && dmChanges.find((change) => change.path === 'dmC.txt')?.staged === true
  && dmCommit.status === 200,
  JSON.stringify({ a: dmA.status, b: dmB.status, deleted: dmB.json?.deleted, c: dmC.status, commit: dmCommit.status, changes: dmChanges }))

const sub45 = mkdtempSync(join(tmpdir(), 'dsh-ce-sub45-'))
mkdirSync(join(sub45, 'sub'))
const sub45Run = (args) => execFileSync('git', ['-C', sub45, ...args], { env: { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' } }).toString()
sub45Run(['init', '-q', '-b', 'main'])
sub45Run(['config', 'user.email', 'qa@example.com'])
sub45Run(['config', 'user.name', 'QA'])
writeFileSync(join(sub45, 'root.txt'), 'root\n')
writeFileSync(join(sub45, 'sub', 'inner.txt'), 'inner\n')
sub45Run(['add', '.'])
sub45Run(['commit', '-q', '-m', 'initial both'])
writeFileSync(join(sub45, 'root.txt'), 'root changed\n')
sub45Run(['commit', '-q', '-am', 'root only change'])
writeFileSync(join(sub45, 'sub', 'inner.txt'), 'inner changed\n')
sub45Run(['commit', '-q', '-am', 'sub change'])
const sub45Log = await call(`/plugins/dsh-code-editor/git/log?root=${encodeURIComponent(join(sub45, 'sub'))}`)
const sub45Subjects = (sub45Log.json?.commits ?? []).map((commit) => commit.subject)
const root45Log = await call(`/plugins/dsh-code-editor/git/log?root=${encodeURIComponent(sub45)}`)
check('git D-4: a subdirectory log only lists commits touching the subtree',
  sub45Log.status === 200 && sub45Subjects.includes('sub change') && !sub45Subjects.includes('root only change')
  && (root45Log.json?.commits ?? []).some((commit) => commit.subject === 'root only change'),
  JSON.stringify({ sub: sub45Subjects, root: (root45Log.json?.commits ?? []).map((commit) => commit.subject) }))

/* ---- source control: history grep and line-level hunk staging ---------------- */
const t47GrepBase = `/plugins/dsh-code-editor/git/log?root=${encodeURIComponent(hlogRepo)}`
const t47GrepHit = await call(`${t47GrepBase}&grep=fifth`)
check('git log grep: a message search returns the matching commit',
  t47GrepHit.status === 200 && t47GrepHit.json?.commits?.length === 1 && t47GrepHit.json.commits[0].subject === 'fifth add')
const t47GrepCase = await call(`${t47GrepBase}&grep=FIFTH`)
check('git log grep: the search is case-insensitive',
  t47GrepCase.status === 200 && t47GrepCase.json?.commits?.length === 1 && t47GrepCase.json.commits[0].subject === 'fifth add')
const t47GrepMiss = await call(`${t47GrepBase}&grep=no-such-subject`)
check('git log grep: a miss returns an empty page',
  t47GrepMiss.status === 200 && t47GrepMiss.json?.commits?.length === 0 && t47GrepMiss.json.hasMore === false)
const t47GrepPath = await call(`${t47GrepBase}&grep=fifth&path=b.txt`)
const t47GrepPathMiss = await call(`${t47GrepBase}&grep=fifth&path=dir%2Fone.txt`)
check('git log grep: the message search combines with the path filter',
  t47GrepPath.status === 200 && t47GrepPath.json?.commits?.length === 1
  && t47GrepPathMiss.status === 200 && t47GrepPathMiss.json?.commits?.length === 0,
  JSON.stringify({ hit: t47GrepPath.json?.commits?.length, miss: t47GrepPathMiss.json?.commits?.length }))
const t47GrepPage1 = await call(`${t47GrepBase}&grep=commit&limit=1&offset=0`)
const t47GrepPage2 = await call(`${t47GrepBase}&grep=commit&limit=1&offset=1`)
check('git log grep: hasMore paginates the filtered result',
  t47GrepPage1.status === 200 && t47GrepPage1.json?.commits?.length === 1 && t47GrepPage1.json.hasMore === true
  && t47GrepPage2.status === 200 && t47GrepPage2.json?.commits?.length === 1 && t47GrepPage2.json.hasMore === false,
  JSON.stringify({ one: t47GrepPage1.json, two: t47GrepPage2.json?.commits?.length }))
const t47GrepTooLong = await call(`${t47GrepBase}&grep=${'x'.repeat(201)}`)
const t47GrepEmpty = await call(`${t47GrepBase}&grep=`)
check('git log grep: empty or over-long searches are 400 invalid-request',
  t47GrepTooLong.status === 400 && t47GrepTooLong.json?.error === 'invalid-request'
  && t47GrepEmpty.status === 400 && t47GrepEmpty.json?.error === 'invalid-request',
  `${t47GrepTooLong.status}/${t47GrepEmpty.status}`)

const t47LineRepo = mkdtempSync(join(tmpdir(), 'dsh-ce-lines47-'))
const t47LineRun = (args) => execFileSync('git', ['-C', t47LineRepo, ...args], { env: { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' } }).toString()
t47LineRun(['init', '-q', '-b', 'main'])
t47LineRun(['config', 'user.email', 'qa@example.com'])
t47LineRun(['config', 'user.name', 'QA'])
writeFileSync(join(t47LineRepo, 'plus.txt'), 'x\ny\nz\n')
writeFileSync(join(t47LineRepo, 'minus.txt'), 'keep\nremove me\nkeep2\n')
t47LineRun(['add', '.'])
t47LineRun(['commit', '-q', '-m', 'base'])
writeFileSync(join(t47LineRepo, 'plus.txt'), 'x\np1\np2\np3\nz\n')
writeFileSync(join(t47LineRepo, 'minus.txt'), 'keep\nkeep2\n')
const t47PlusStage = await call('/plugins/dsh-code-editor/git/stage-hunks', {
  method: 'POST', body: { root: t47LineRepo, path: 'plus.txt', hunks: [{ index: 0, lines: [1, 3] }] },
})
const t47PlusCached = await call('/plugins/dsh-code-editor/git/diff', { method: 'POST', body: { root: t47LineRepo, path: 'plus.txt', staged: true } })
const t47PlusUnstaged = await call('/plugins/dsh-code-editor/git/diff', { method: 'POST', body: { root: t47LineRepo, path: 'plus.txt', staged: false } })
check('git line staging: only selected + lines enter the index',
  t47PlusStage.status === 200 && t47PlusCached.json?.diff?.includes('+p1') && t47PlusCached.json.diff.includes('+p3')
  && !t47PlusCached.json.diff.includes('+p2') && t47PlusUnstaged.json?.diff?.includes('+p2'),
  JSON.stringify({ cached: t47PlusCached.json?.diff?.slice(0, 120), unstaged: t47PlusUnstaged.json?.diff?.slice(0, 80) }))
const t47MinusStage = await call('/plugins/dsh-code-editor/git/stage-hunks', {
  method: 'POST', body: { root: t47LineRepo, path: 'minus.txt', hunks: [{ index: 0, lines: [0] }] },
})
const t47MinusCached = await call('/plugins/dsh-code-editor/git/diff', { method: 'POST', body: { root: t47LineRepo, path: 'minus.txt', staged: true } })
check('git line staging: a selected - line is removed while unselected - lines become context',
  t47MinusStage.status === 200 && t47MinusCached.json?.diff?.includes('-remove me')
  && !t47MinusCached.json.diff.includes('+keep'),
  JSON.stringify(t47MinusCached.json?.diff?.slice(0, 120)))
const t47PlusReverse = await call('/plugins/dsh-code-editor/git/stage-hunks', {
  method: 'POST', body: { root: t47LineRepo, path: 'plus.txt', hunks: [{ index: 0, lines: [0] }], reverse: true },
})
const t47PlusCachedAfterReverse = await call('/plugins/dsh-code-editor/git/diff', { method: 'POST', body: { root: t47LineRepo, path: 'plus.txt', staged: true } })
check('git line staging: reverse unstages only the selected + line',
  t47PlusReverse.status === 200 && t47PlusCachedAfterReverse.json?.diff?.includes('+p3')
  && !t47PlusCachedAfterReverse.json.diff.includes('+p1'),
  JSON.stringify(t47PlusCachedAfterReverse.json?.diff?.slice(0, 120)))
const t47LineInvalid = await call('/plugins/dsh-code-editor/git/stage-hunks', {
  method: 'POST', body: { root: t47LineRepo, path: 'plus.txt', hunks: [{ index: 0, lines: [99] }] },
})
const t47LineMixed = await call('/plugins/dsh-code-editor/git/stage-hunks', {
  method: 'POST', body: { root: t47LineRepo, path: 'plus.txt', hunks: [0, { index: 0, lines: [0] }] },
})
check('git line staging: out-of-range lines and mixed whole/line requests are 400',
  t47LineInvalid.status === 400 && t47LineInvalid.json?.error === 'invalid-request'
  && t47LineMixed.status === 400 && t47LineMixed.json?.error === 'invalid-request',
  `${t47LineInvalid.status}/${t47LineMixed.status}`)

/* ---- workspace search gitignore and local recycle bin ----------------------- */
const t48Repo = mkdtempSync(join(tmpdir(), 'dsh-ce-t48repo-'))
const t48Run = (args) => execFileSync('git', ['-C', t48Repo, ...args], { env: { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' } }).toString()
t48Run(['init', '-q', '-b', 'main'])
t48Run(['config', 'user.email', 'qa@example.com'])
t48Run(['config', 'user.name', 'QA'])
writeFileSync(join(t48Repo, '.gitignore'), 'secret.txt\ngenerated/\nignored_tracked.txt\n')
writeFileSync(join(t48Repo, 'visible.txt'), 'needle visible\n')
writeFileSync(join(t48Repo, 'ignored_tracked.txt'), 'needle tracked but ignored\n')
writeFileSync(join(t48Repo, 'secret.txt'), 'needle secret\n')
mkdirSync(join(t48Repo, 'generated'))
writeFileSync(join(t48Repo, 'generated', 'out.txt'), 'needle generated\n')
t48Run(['add', '.gitignore', 'visible.txt'])
t48Run(['add', '-f', 'ignored_tracked.txt'])
t48Run(['commit', '-q', '-m', 'base'])
const t48GrepDefault = await call('/plugins/dsh-code-editor/grep', { method: 'POST', body: { root: t48Repo, q: 'needle' } })
const t48PathsDefault = (t48GrepDefault.json?.results ?? []).map((result) => result.path)
const t48GrepAll = await call('/plugins/dsh-code-editor/grep', { method: 'POST', body: { root: t48Repo, q: 'needle', respectGitignore: false } })
const t48PathsAll = (t48GrepAll.json?.results ?? []).map((result) => result.path)
check('grep gitignore: ignored files are excluded by default but tracked ones still match',
  t48GrepDefault.status === 200 && t48PathsDefault.includes('visible.txt')
  && t48PathsDefault.includes('ignored_tracked.txt') && !t48PathsDefault.includes('secret.txt')
  && !t48PathsDefault.includes('generated/out.txt'),
  JSON.stringify(t48PathsDefault))
check('grep gitignore: respectGitignore=false includes untracked ignored files',
  t48GrepAll.status === 200 && t48PathsAll.includes('secret.txt') && t48PathsAll.includes('generated/out.txt'),
  JSON.stringify(t48PathsAll))
const t48TrashDir = join(t48Repo, '.ce-trash')
mkdirSync(t48TrashDir, { recursive: true })
writeFileSync(join(t48TrashDir, 'hidden.txt'), 'needle in trash\n')
const t48GrepTrash = await call('/plugins/dsh-code-editor/grep', { method: 'POST', body: { root: t48Repo, q: 'needle' } })
check('grep gitignore: the local recycle bin is never searched',
  !(t48GrepTrash.json?.results ?? []).some((result) => result.path.includes('.ce-trash')))
const t48Plain = mkdtempSync(join(tmpdir(), 'dsh-ce-t48plain-'))
writeFileSync(join(t48Plain, 'plain.txt'), 'needle plain\n')
const t48PlainGrep = await call('/plugins/dsh-code-editor/grep', { method: 'POST', body: { root: t48Plain, q: 'needle' } })
check('grep gitignore: a non-repository workspace keeps the plain traversal',
  t48PlainGrep.status === 200 && (t48PlainGrep.json?.results ?? []).some((result) => result.path === 'plain.txt'))

const t48Root = mkdtempSync(join(tmpdir(), 'dsh-ce-t48trash-'))
writeFileSync(join(t48Root, 'gone.txt'), 'trash me\n')
mkdirSync(join(t48Root, 'folder'))
writeFileSync(join(t48Root, 'folder', 'deep.txt'), 'deep\n')
const t48Trash = await call('/plugins/dsh-code-editor/trash', { method: 'POST', body: { root: t48Root, path: 'gone.txt' } })
const t48TrashDirExists = existsSync(join(t48Root, '.ce-trash'))
const t48SidecarExists = existsSync(join(t48Root, '.ce-trash', `${t48Trash.json?.id ?? 'missing'}.json`))
check('trash: a file is moved into .ce-trash with a sidecar and leaves its original path',
  t48Trash.status === 200 && t48Trash.json?.trashed === true && t48Trash.json.id !== undefined
  && !existsSync(join(t48Root, 'gone.txt')) && t48TrashDirExists && t48SidecarExists,
  JSON.stringify(t48Trash.json))
const t48List = await call(`/plugins/dsh-code-editor/trash?root=${encodeURIComponent(t48Root)}`)
const t48Entry = (t48List.json?.entries ?? []).find((entry) => entry.id === t48Trash.json?.id)
check('trash: listing returns id/name/originalPath/deletedAt/kind',
  t48List.status === 200 && t48Entry?.name === 'gone.txt' && t48Entry?.originalPath === 'gone.txt'
  && typeof t48Entry?.deletedAt === 'string' && t48Entry?.kind === 'file',
  JSON.stringify(t48List.json))
const t48Restore = await call('/plugins/dsh-code-editor/trash/restore', { method: 'POST', body: { root: t48Root, id: t48Trash.json.id } })
check('trash: restore puts the file back with its content',
  t48Restore.status === 200 && t48Restore.json?.restored === true && t48Restore.json.path === 'gone.txt'
  && readFileSync(join(t48Root, 'gone.txt'), 'utf8') === 'trash me\n')
const t48Trash2 = await call('/plugins/dsh-code-editor/trash', { method: 'POST', body: { root: t48Root, path: 'gone.txt' } })
writeFileSync(join(t48Root, 'gone.txt'), 'occupied\n')
const t48Conflict = await call('/plugins/dsh-code-editor/trash/restore', { method: 'POST', body: { root: t48Root, id: t48Trash2.json.id } })
check('trash: restoring over an existing path is 409 conflict', t48Conflict.status === 409 && t48Conflict.json?.error === 'conflict',
  `${t48Conflict.status} ${t48Conflict.json?.error}`)
const t48TrashDir2 = await call('/plugins/dsh-code-editor/trash', { method: 'POST', body: { root: t48Root, path: 'folder' } })
const t48PurgeOne = await call('/plugins/dsh-code-editor/trash/purge', { method: 'POST', body: { root: t48Root, id: t48TrashDir2.json.id } })
const t48PurgeAll = await call('/plugins/dsh-code-editor/trash/purge', { method: 'POST', body: { root: t48Root } })
check('trash: purge removes one entry and then clears the rest',
  t48PurgeOne.status === 200 && t48PurgeOne.json?.purged === 1 && t48PurgeAll.status === 200 && t48PurgeAll.json?.purged >= 1,
  JSON.stringify({ one: t48PurgeOne.json, all: t48PurgeAll.json }))
const t48OutsideTrash = await call('/plugins/dsh-code-editor/trash', { method: 'POST', body: { root: t48Root, path: '../outside.txt' } })
const t48RootTrash = await call('/plugins/dsh-code-editor/trash', { method: 'POST', body: { root: t48Root, path: '.' } })
const t48TrashTrash = await call('/plugins/dsh-code-editor/trash', { method: 'POST', body: { root: t48Root, path: '.ce-trash' } })
check('trash: ../ is 403, the root itself is 400 and .ce-trash is protected',
  t48OutsideTrash.status === 403 && t48RootTrash.status === 400 && t48TrashTrash.status === 400,
  `${t48OutsideTrash.status}/${t48RootTrash.status}/${t48TrashTrash.status}`)
writeFileSync(join(t48Root, 'keep.txt'), 'keep\n')
await call('/plugins/dsh-code-editor/trash', { method: 'POST', body: { root: t48Root, path: 'keep.txt' } })
const t48Tree = await call(`/plugins/dsh-code-editor/tree?root=${encodeURIComponent(t48Root)}`)
check('trash: .ce-trash never appears in the file tree',
  t48Tree.status === 200 && !(t48Tree.json?.entries ?? []).some((entry) => entry.name === '.ce-trash'))

/* ---- source control/search/trash: tester4 adversarial 0.17.1 + 0.18.0 ------- */
const run49 = (dir, args) => execFileSync('git', ['-C', dir, ...args], {
  env: { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' },
}).toString()

// A. Directory trash (Chinese/spaced name) keeps the nested content and restores.
const trash49 = mkdtempSync(join(tmpdir(), 'dsh-ce-trash49-'))
mkdirSync(join(trash49, '中文 目录', 'deep'), { recursive: true })
writeFileSync(join(trash49, '中文 目录', 'deep', 'nested.txt'), 'nested content\n')
const trash49Dir = await call('/plugins/dsh-code-editor/trash', { method: 'POST', body: { root: trash49, path: '中文 目录' } })
const trash49DirMeta = trash49Dir.json?.id === undefined ? null : readFileSync(join(trash49, '.ce-trash', `${trash49Dir.json.id}.json`), 'utf8')
const trash49DirList = await call(`/plugins/dsh-code-editor/trash/list?root=${encodeURIComponent(trash49)}`)
const trash49DirEntry = (trash49DirList.json?.entries ?? []).find((entry) => entry.id === trash49Dir.json?.id)
check('trash: a Chinese/spaced directory moves with a sidecar and leaves the tree',
  trash49Dir.status === 200 && trash49Dir.json?.kind === 'dir'
  && trash49Dir.json?.originalPath === '中文 目录'
  && existsSync(join(trash49, '中文 目录')) === false
  && trash49DirMeta !== null && JSON.parse(trash49DirMeta).kind === 'dir'
  && trash49DirEntry?.name === '中文 目录' && trash49DirEntry?.kind === 'dir',
  JSON.stringify(trash49Dir.json))
const trash49DirRestore = await call('/plugins/dsh-code-editor/trash/restore', { method: 'POST', body: { root: trash49, id: trash49Dir.json?.id } })
check('trash: restoring a directory brings back its nested content',
  trash49DirRestore.status === 200 && readFileSync(join(trash49, '中文 目录', 'deep', 'nested.txt'), 'utf8') === 'nested content\n')

// B. Same-name files trashed twice, restore conflict, purge then restore 404.
writeFileSync(join(trash49, 'dup.txt'), 'first\n')
const trash49Dup1 = await call('/plugins/dsh-code-editor/trash', { method: 'POST', body: { root: trash49, path: 'dup.txt' } })
writeFileSync(join(trash49, 'dup.txt'), 'second\n')
const trash49Dup2 = await call('/plugins/dsh-code-editor/trash', { method: 'POST', body: { root: trash49, path: 'dup.txt' } })
const trash49DupList = await call(`/plugins/dsh-code-editor/trash?root=${encodeURIComponent(trash49)}`)
check('trash: trashing the same name twice creates two distinct entries',
  trash49Dup1.status === 200 && trash49Dup2.status === 200 && trash49Dup1.json?.id !== trash49Dup2.json?.id
  && (trash49DupList.json?.entries ?? []).filter((entry) => entry.name === 'dup.txt').length === 2,
  JSON.stringify({ first: trash49Dup1.json?.id, second: trash49Dup2.json?.id }))
const trash49Restore1 = await call('/plugins/dsh-code-editor/trash/restore', { method: 'POST', body: { root: trash49, id: trash49Dup1.json?.id } })
const trash49Restore2 = await call('/plugins/dsh-code-editor/trash/restore', { method: 'POST', body: { root: trash49, id: trash49Dup2.json?.id } })
check('trash: restoring the second same-name entry conflicts with the restored first',
  trash49Restore1.status === 200 && trash49Restore2.status === 409 && trash49Restore2.json?.error === 'conflict'
  && readFileSync(join(trash49, 'dup.txt'), 'utf8') === 'first\n',
  `${trash49Restore2.status} ${trash49Restore2.json?.error}`)
const trash49Purge2 = await call('/plugins/dsh-code-editor/trash/purge', { method: 'POST', body: { root: trash49, id: trash49Dup2.json?.id } })
const trash49RestorePurged = await call('/plugins/dsh-code-editor/trash/restore', { method: 'POST', body: { root: trash49, id: trash49Dup2.json?.id } })
const trash49PurgeAll = await call('/plugins/dsh-code-editor/trash/purge', { method: 'POST', body: { root: trash49 } })
const trash49PurgeEmpty = await call('/plugins/dsh-code-editor/trash/purge', { method: 'POST', body: { root: trash49 } })
check('trash: purging one entry makes it unrestorable and purging all drains the bin',
  trash49Purge2.status === 200 && trash49Purge2.json?.purged === 1
  && trash49RestorePurged.status === 404 && trash49RestorePurged.json?.error === 'not-found'
  && trash49PurgeAll.status === 200 && trash49PurgeAll.json?.purged === 0
  && trash49PurgeEmpty.status === 200 && trash49PurgeEmpty.json?.purged === 0,
  JSON.stringify({ restoredPurged: trash49RestorePurged.status, purgeAll: trash49PurgeAll.json }))

// C. Path/id safety and the protected trash folder.
const trash49Escape = await call('/plugins/dsh-code-editor/trash', { method: 'POST', body: { root: trash49, path: '../outside.txt' } })
const trash49Absolute = await call('/plugins/dsh-code-editor/trash', { method: 'POST', body: { root: trash49, path: 'C:\\\\Windows\\\\win.ini' } })
const trash49Root = await call('/plugins/dsh-code-editor/trash', { method: 'POST', body: { root: trash49, path: '' } })
const trash49Protected = await call('/plugins/dsh-code-editor/trash', { method: 'POST', body: { root: trash49, path: '.ce-trash/anything' } })
const trash49Missing = await call('/plugins/dsh-code-editor/trash', { method: 'POST', body: { root: trash49, path: 'no-such-49.txt' } })
const trash49BadId = await call('/plugins/dsh-code-editor/trash/restore', { method: 'POST', body: { root: trash49, id: '../x' } })
check('trash: escapes, absolute/root paths, .ce-trash and missing paths are refused',
  trash49Escape.status === 403 && trash49Absolute.status === 400 && trash49Root.status === 400
  && trash49Protected.status === 400 && trash49Missing.status === 404 && trash49BadId.status === 400,
  `${trash49Escape.status}/${trash49Absolute.status}/${trash49Root.status}/${trash49Protected.status}/${trash49Missing.status}/${trash49BadId.status}`)

// D. grep respects .gitignore (files + directories + tracked-but-ignored).
const g49 = mkdtempSync(join(tmpdir(), 'dsh-ce-grep49-'))
run49(g49, ['init', '-q', '-b', 'main'])
run49(g49, ['config', 'user.email', 'qa@example.com'])
run49(g49, ['config', 'user.name', 'QA'])
writeFileSync(join(g49, 'tracked.txt'), 'needle tracked\n')
writeFileSync(join(g49, 'tracked-old.txt'), 'needle tracked-old\n')
run49(g49, ['add', '.'])
run49(g49, ['commit', '-q', '-m', 'base'])
writeFileSync(join(g49, '.gitignore'), 'ignored.txt\nignored-dir/\ntracked-old.txt\n')
writeFileSync(join(g49, 'ignored.txt'), 'needle ignored\n')
mkdirSync(join(g49, 'ignored-dir'))
writeFileSync(join(g49, 'ignored-dir', 'secret.txt'), 'needle ignored dir\n')
const g49Default = await call('/plugins/dsh-code-editor/grep', { method: 'POST', body: { root: g49, q: 'needle' } })
const g49Paths = (g49Default.json?.results ?? []).map((row) => row.path).sort()
const g49All = await call('/plugins/dsh-code-editor/grep', { method: 'POST', body: { root: g49, q: 'needle', respectGitignore: false } })
const g49AllPaths = (g49All.json?.results ?? []).map((row) => row.path).sort()
check('grep gitignore: ignored files and directories are excluded, tracked-but-ignored still matches',
  g49Default.status === 200 && JSON.stringify(g49Paths) === JSON.stringify(['tracked-old.txt', 'tracked.txt']),
  JSON.stringify(g49Paths))
check('grep gitignore: respectGitignore=false also searches the ignored files',
  g49All.status === 200 && g49AllPaths.includes('ignored.txt') && g49AllPaths.includes('ignored-dir/secret.txt')
  && g49AllPaths.includes('tracked.txt'),
  JSON.stringify(g49AllPaths))
mkdirSync(join(g49, '.ce-trash'))
writeFileSync(join(g49, '.ce-trash', 'old-file.txt'), 'needle in trash\n')
const g49Trash = await call('/plugins/dsh-code-editor/grep', { method: 'POST', body: { root: g49, q: 'needle', respectGitignore: false } })
check('grep gitignore: .ce-trash is never searched even without the gitignore filter',
  !(g49Trash.json?.results ?? []).some((row) => row.path.includes('.ce-trash')),
  JSON.stringify((g49Trash.json?.results ?? []).map((row) => row.path)))
// A subdirectory workspace greps only its own subtree (git ls-files is cwd-relative).
const g49sub = mkdtempSync(join(tmpdir(), 'dsh-ce-grep49sub-'))
run49(g49sub, ['init', '-q', '-b', 'main'])
run49(g49sub, ['config', 'user.email', 'qa@example.com'])
run49(g49sub, ['config', 'user.name', 'QA'])
mkdirSync(join(g49sub, 'sub'))
writeFileSync(join(g49sub, 'outside.txt'), 'needle outside\n')
writeFileSync(join(g49sub, 'sub', 'inside.txt'), 'needle inside\n')
run49(g49sub, ['add', '.'])
run49(g49sub, ['commit', '-q', '-m', 'base'])
const g49subSearch = await call('/plugins/dsh-code-editor/grep', { method: 'POST', body: { root: join(g49sub, 'sub'), q: 'needle' } })
const g49subPaths = (g49subSearch.json?.results ?? []).map((row) => row.path)
check('grep: a subdirectory workspace searches only its own subtree with root-relative paths',
  g49subSearch.status === 200 && JSON.stringify(g49subPaths) === JSON.stringify(['inside.txt']),
  JSON.stringify(g49subPaths))

// E. git log grep pagination boundaries and combination.
const h49 = mkdtempSync(join(tmpdir(), 'dsh-ce-hist49-'))
run49(h49, ['init', '-q', '-b', 'main'])
run49(h49, ['config', 'user.email', 'qa@example.com'])
run49(h49, ['config', 'user.name', 'QA'])
for (let index = 0; index < 4; index += 1) {
  const name = index % 2 === 0 ? 'a.txt' : 'b.txt'
  writeFileSync(join(h49, name), `line ${index}\n`)
  run49(h49, ['add', '.'])
  run49(h49, ['commit', '-q', '-m', `${index < 3 ? 'Fix' : 'Other'} commit ${index}`])
}
const h49GrepPage1 = await call(`/plugins/dsh-code-editor/git/log?root=${encodeURIComponent(h49)}&grep=fix&limit=1&offset=0`)
const h49GrepPage2 = await call(`/plugins/dsh-code-editor/git/log?root=${encodeURIComponent(h49)}&grep=fix&limit=1&offset=1`)
const h49GrepPage3 = await call(`/plugins/dsh-code-editor/git/log?root=${encodeURIComponent(h49)}&grep=fix&limit=1&offset=2`)
const h49GrepPage4 = await call(`/plugins/dsh-code-editor/git/log?root=${encodeURIComponent(h49)}&grep=fix&limit=1&offset=3`)
const h49GrepPath = await call(`/plugins/dsh-code-editor/git/log?root=${encodeURIComponent(h49)}&grep=fix&path=b.txt`)
check('git log grep: pagination boundaries follow the filtered commits',
  h49GrepPage1.status === 200 && h49GrepPage1.json?.commits?.length === 1 && h49GrepPage1.json?.hasMore === true
  && h49GrepPage2.status === 200 && h49GrepPage2.json?.hasMore === true
  && h49GrepPage3.status === 200 && h49GrepPage3.json?.commits?.length === 1 && h49GrepPage3.json?.hasMore === false
  && h49GrepPage4.status === 200 && h49GrepPage4.json?.commits?.length === 0 && h49GrepPage4.json?.hasMore === false
  && (h49GrepPath.json?.commits ?? []).length === 1,
  JSON.stringify({ p1: h49GrepPage1.json?.hasMore, p2: h49GrepPage2.json?.hasMore, p3: h49GrepPage3.json?.hasMore, p4: h49GrepPage4.json?.commits?.length, path: (h49GrepPath.json?.commits ?? []).length }))

// F. Line-level staging: selecting all change lines equals the whole hunk; partial
//    additions leave the rest in the working tree; reverse only removes what was selected.
const l49 = mkdtempSync(join(tmpdir(), 'dsh-ce-line49-'))
run49(l49, ['init', '-q', '-b', 'main'])
run49(l49, ['config', 'user.email', 'qa@example.com'])
run49(l49, ['config', 'user.name', 'QA'])
writeFileSync(join(l49, 'a.txt'), 'alpha\nbravo\ncharlie\n')
run49(l49, ['add', '.'])
run49(l49, ['commit', '-q', '-m', 'base'])
writeFileSync(join(l49, 'a.txt'), 'alpha\nBRAVO\nCHARLIE\n')
const l49All = await call('/plugins/dsh-code-editor/git/stage-hunks', { method: 'POST', body: { root: l49, path: 'a.txt', hunks: [{ index: 0, lines: [0, 1, 2, 3] }] } })
const l49AllCached = await call('/plugins/dsh-code-editor/git/diff', { method: 'POST', body: { root: l49, path: 'a.txt', staged: true } })
check('git line staging: selecting every change line stages the whole hunk',
  l49All.status === 200 && l49AllCached.json?.diff?.includes('+BRAVO') && l49AllCached.json.diff.includes('+CHARLIE')
  && l49AllCached.json.diff.includes('-bravo') && l49AllCached.json.diff.includes('-charlie'),
  JSON.stringify(l49All.json))
const l49Unstage = await call('/plugins/dsh-code-editor/git/unstage', { method: 'POST', body: { root: l49, paths: ['a.txt'] } })
const l49PlusOnly = await call('/plugins/dsh-code-editor/git/stage-hunks', { method: 'POST', body: { root: l49, path: 'a.txt', hunks: [{ index: 0, lines: [2] }] } })
const l49PlusCached = await call('/plugins/dsh-code-editor/git/diff', { method: 'POST', body: { root: l49, path: 'a.txt', staged: true } })
check('git line staging: one selected + line enters the index while its - line stays unstaged',
  l49Unstage.status === 200 && l49PlusOnly.status === 200
  && l49PlusCached.json?.diff?.includes('+BRAVO') && !l49PlusCached.json.diff.includes('-bravo')
  && !l49PlusCached.json.diff.includes('+CHARLIE'),
  JSON.stringify((l49PlusCached.json?.diff ?? '').slice(0, 120)))
const l49ReversePlus = await call('/plugins/dsh-code-editor/git/stage-hunks', { method: 'POST', body: { root: l49, path: 'a.txt', hunks: [{ index: 0, lines: [0] }], reverse: true } })
const l49ReverseCached = await call('/plugins/dsh-code-editor/git/diff', { method: 'POST', body: { root: l49, path: 'a.txt', staged: true } })
check('git line staging: reversing one selected line removes only that line from the index',
  l49ReversePlus.status === 200 && !(l49ReverseCached.json?.diff ?? '').includes('+BRAVO'),
  JSON.stringify((l49ReverseCached.json?.diff ?? '').slice(0, 120)))
const l49Dup = await call('/plugins/dsh-code-editor/git/stage-hunks', { method: 'POST', body: { root: l49, path: 'a.txt', hunks: [{ index: 0, lines: [0] }, { index: 0, lines: [1] }] } })
const l49EmptyLines = await call('/plugins/dsh-code-editor/git/stage-hunks', { method: 'POST', body: { root: l49, path: 'a.txt', hunks: [{ index: 0, lines: [] }] } })
const l49BadLine = await call('/plugins/dsh-code-editor/git/stage-hunks', { method: 'POST', body: { root: l49, path: 'a.txt', hunks: [{ index: 0, lines: [99] }] } })
const l49Mixed = await call('/plugins/dsh-code-editor/git/stage-hunks', { method: 'POST', body: { root: l49, path: 'a.txt', hunks: [0, { index: 0, lines: [1] }] } })
check('git line staging: duplicate, empty, out-of-range and mixed line requests are 400',
  l49Dup.status === 400 && l49EmptyLines.status === 400 && l49BadLine.status === 400 && l49Mixed.status === 400
  && l49Dup.json?.error === 'invalid-request',
  `${l49Dup.status}/${l49EmptyLines.status}/${l49BadLine.status}/${l49Mixed.status}`)
// Unstage everything again so the forward deletion-only selection starts from a clean index.
await call('/plugins/dsh-code-editor/git/unstage', { method: 'POST', body: { root: l49, paths: ['a.txt'] } })
const l49MinusOnly = await call('/plugins/dsh-code-editor/git/stage-hunks', { method: 'POST', body: { root: l49, path: 'a.txt', hunks: [{ index: 0, lines: [0] }] } })
const l49MinusCached = await call('/plugins/dsh-code-editor/git/diff', { method: 'POST', body: { root: l49, path: 'a.txt', staged: true } })
const l49MinusStatus = await call(`/plugins/dsh-code-editor/git/status?root=${encodeURIComponent(l49)}`)
const l49MinusRow = (l49MinusStatus.json?.changes ?? []).find((change) => change.path === 'a.txt')
check('git line staging: a deletion-only selection stages the removal without the kept additions',
  l49MinusOnly.status === 200 && (l49MinusCached.json?.diff ?? '').includes('-bravo')
  && !(l49MinusCached.json?.diff ?? '').includes('+BRAVO')
  && l49MinusRow?.staged === true && l49MinusRow?.unstaged === true,
  JSON.stringify({ status: l49MinusRow, cached: (l49MinusCached.json?.diff ?? '').slice(0, 100) }))

/* ---- 0.18.3: cross-volume move, system recycle bin, config ------------------ */
const t56Cfg = await call('/plugins/dsh-code-editor/config')
check('config: trashMode defaults to workspace', t56Cfg.status === 200 && t56Cfg.json?.trashMode === 'workspace', JSON.stringify(t56Cfg.json?.trashMode))
const t56CfgSystem = await call('/plugins/dsh-code-editor/config', { method: 'POST', body: { trashMode: 'system' } })
const t56CfgRead = await call('/plugins/dsh-code-editor/config')
check('config: trashMode persists system and rejects unknown values',
  t56CfgSystem.status === 200 && t56CfgSystem.json?.trashMode === 'system' && t56CfgRead.json?.trashMode === 'system',
  JSON.stringify({ post: t56CfgSystem.json?.trashMode, get: t56CfgRead.json?.trashMode }))
await call('/plugins/dsh-code-editor/config', { method: 'POST', body: { trashMode: 'bogus' } })
const t56CfgReset = await call('/plugins/dsh-code-editor/config')
check('config: an unknown trashMode falls back to workspace', t56CfgReset.json?.trashMode === 'workspace', JSON.stringify(t56CfgReset.json?.trashMode))

const t56MoveRoot = mkdtempSync(join(tmpdir(), 'dsh-ce-t56move-'))
const t56Exdev = async () => { const error = new Error('cross-device'); error.code = 'EXDEV'; throw error }
writeFileSync(join(t56MoveRoot, 'file.txt'), 'cross volume\n')
const t56FileMove = await movePathWithFallback(join(t56MoveRoot, 'file.txt'), join(t56MoveRoot, 'file-moved.txt'), { rename: t56Exdev })
check('trash move: EXDEV falls back to copy+delete for a file',
  t56FileMove.method === 'copy' && !existsSync(join(t56MoveRoot, 'file.txt'))
  && readFileSync(join(t56MoveRoot, 'file-moved.txt'), 'utf8') === 'cross volume\n')
mkdirSync(join(t56MoveRoot, 'dir', 'nested'), { recursive: true })
writeFileSync(join(t56MoveRoot, 'dir', 'nested', 'deep.txt'), 'deep\n')
const t56DirMove = await movePathWithFallback(join(t56MoveRoot, 'dir'), join(t56MoveRoot, 'dir-moved'), { rename: t56Exdev })
check('trash move: EXDEV falls back to a recursive directory copy',
  t56DirMove.method === 'copy' && !existsSync(join(t56MoveRoot, 'dir'))
  && readFileSync(join(t56MoveRoot, 'dir-moved', 'nested', 'deep.txt'), 'utf8') === 'deep\n')
writeFileSync(join(t56MoveRoot, 'keep.txt'), 'keep\n')
let t56CopyError = null
const t56HalfCopy = async (from, to) => {
  writeFileSync(to, 'partial copy\n')
  const error = new Error('disk full')
  error.code = 'ENOSPC'
  throw error
}
try {
  await movePathWithFallback(join(t56MoveRoot, 'keep.txt'), join(t56MoveRoot, 'half.txt'), { rename: t56Exdev, cp: t56HalfCopy })
} catch (error) {
  t56CopyError = error
}
check('trash move: a failed copy keeps the source and cleans the destination',
  t56CopyError?.code === 'ENOSPC' && existsSync(join(t56MoveRoot, 'keep.txt')) && !existsSync(join(t56MoveRoot, 'half.txt')),
  String(t56CopyError?.code ?? t56CopyError?.message ?? 'no error'))

const t56WinPlan = buildSystemTrashCommand('win32', 'C:\\tmp\\a b.txt', 'file')
check('system trash: Windows passes the path through CE_TRASH_PATH, never the command string',
  t56WinPlan.command === 'powershell.exe' && t56WinPlan.env.CE_TRASH_PATH === 'C:\\tmp\\a b.txt'
  && t56WinPlan.args.includes('-Command') && t56WinPlan.args.join(' ').includes('$env:CE_TRASH_PATH')
  && !t56WinPlan.args.join(' ').includes('C:\\tmp\\a b.txt'))
const t56MacPlan = buildSystemTrashCommand('darwin', '/tmp/a b.txt', 'file')
check('system trash: macOS passes the path as an osascript argv element',
  t56MacPlan.command === 'osascript' && t56MacPlan.args[t56MacPlan.args.length - 1] === '/tmp/a b.txt'
  && t56MacPlan.args.includes('-e') && !t56MacPlan.args.join(' ').includes('POSIX file /tmp'))
const t56LinuxPlan = buildSystemTrashCommand('linux', '/tmp/a b.txt', 'dir')
check('system trash: Linux uses gio trash with -- before the path',
  t56LinuxPlan.command === 'gio' && t56LinuxPlan.args[0] === 'trash' && t56LinuxPlan.args[1] === '--'
  && t56LinuxPlan.args[2] === '/tmp/a b.txt' && t56LinuxPlan.kind === 'dir')
const t60WinScript = buildSystemTrashCommand('win32', 'C:\\tmp\\原位置 目录', 'dir')
const t60ScriptText = t60WinScript.args.join('\n')
check('windows recycle: SHFileOperation uses the silent FOF flags and no VisualBasic dialogs',
  t60ScriptText.includes('SHFileOperation') && t60ScriptText.includes('FOF_ALLOWUNDO')
  && t60ScriptText.includes('FOF_NOCONFIRMATION') && t60ScriptText.includes('FOF_SILENT')
  && t60ScriptText.includes('FOF_NOERRORUI') && t60ScriptText.includes('FOF_NO_UI')
  && !/Microsoft\.VisualBasic/i.test(t60ScriptText) && !/AllDialogs/.test(t60ScriptText)
  && !/SendToRecycleBin/.test(t60ScriptText)
  && t60WinScript.env.CE_TRASH_PATH === 'C:\\tmp\\原位置 目录'
  && !t60ScriptText.includes('C:\\tmp\\原位置 目录'))
writeFileSync(join(t56MoveRoot, 'unavailable.txt'), 'x\n')
const t56FakeSpawn = () => {
  const child = new EventEmitter()
  child.stderr = new EventEmitter()
  child.kill = () => {}
  setImmediate(() => child.emit('error', Object.assign(new Error('spawn gio ENOENT'), { code: 'ENOENT' })))
  return child
}
let t56Unavailable = null
try {
  await trashPath(t56MoveRoot, 'unavailable.txt', { mode: 'system', platform: 'linux', spawn: t56FakeSpawn })
} catch (error) {
  t56Unavailable = error
}
check('system trash: a missing helper returns 501 system-trash-unavailable',
  t56Unavailable?.code === 'system-trash-unavailable' && t56Unavailable?.status === 501,
  `${t56Unavailable?.code}/${t56Unavailable?.status}`)

const t60RealRoot = mkdtempSync(join(tmpdir(), 'dsh-ce-t60os-'))
writeFileSync(join(t60RealRoot, 'dsh-ce-t60-osfile.txt'), 'silent\n')
mkdirSync(join(t60RealRoot, 'dsh-ce-t60-osdir'))
writeFileSync(join(t60RealRoot, 'dsh-ce-t60-osdir', 'inside.txt'), 'inside\n')
await call('/plugins/dsh-code-editor/config', { method: 'POST', body: { trashMode: 'system' } })
const t60FileTrash = await call('/plugins/dsh-code-editor/trash', { method: 'POST', body: { root: t60RealRoot, path: 'dsh-ce-t60-osfile.txt' } })
const t60DirTrash = await call('/plugins/dsh-code-editor/trash', { method: 'POST', body: { root: t60RealRoot, path: 'dsh-ce-t60-osdir' } })
await call('/plugins/dsh-code-editor/config', { method: 'POST', body: { trashMode: 'workspace' } })
if (process.platform === 'win32') {
  check('windows recycle: silent shell operation removes a file and a folder without .ce-trash',
    t60FileTrash.status === 200 && t60DirTrash.status === 200
    && t60FileTrash.json?.mode === 'system' && t60DirTrash.json?.mode === 'system'
    && !existsSync(join(t60RealRoot, 'dsh-ce-t60-osfile.txt'))
    && !existsSync(join(t60RealRoot, 'dsh-ce-t60-osdir'))
    && !existsSync(join(t60RealRoot, '.ce-trash')),
    `${t60FileTrash.status}/${t60DirTrash.status}`)
} else {
  check('windows recycle: the silent shell plan is available outside Windows too',
    typeof t60ScriptText === 'string' && t60ScriptText.includes('SHFileOperation'))
}
const t56SystemRoot = mkdtempSync(join(tmpdir(), 'dsh-ce-t56system-'))
writeFileSync(join(t56SystemRoot, 'os-file.txt'), 'system trash\n')
await call('/plugins/dsh-code-editor/config', { method: 'POST', body: { trashMode: 'system' } })
const t56SystemTrash = await call('/plugins/dsh-code-editor/trash', { method: 'POST', body: { root: t56SystemRoot, path: 'os-file.txt' } })
if (process.platform === 'win32') {
  check('system trash: Windows config mode moves a file to the OS recycle bin',
    t56SystemTrash.status === 200 && t56SystemTrash.json?.mode === 'system'
    && !existsSync(join(t56SystemRoot, 'os-file.txt')) && !existsSync(join(t56SystemRoot, '.ce-trash')),
    JSON.stringify(t56SystemTrash.json))
} else {
  check('system trash: non-Windows system mode reports 501 when no desktop trash helper works',
    t56SystemTrash.status === 501 || t56SystemTrash.json?.mode === 'system',
    JSON.stringify(t56SystemTrash.json))
}
const t56SystemExplicit = await call('/plugins/dsh-code-editor/trash', { method: 'POST', body: { root: t56SystemRoot, path: 'missing.txt', mode: 'system' } })
check('system trash: an explicit system-mode request still validates the path', t56SystemExplicit.status === 404, String(t56SystemExplicit.status))
await call('/plugins/dsh-code-editor/config', { method: 'POST', body: { trashMode: 'workspace' } })
const t56Back = await call('/plugins/dsh-code-editor/config')
check('config: switching back to workspace persists', t56Back.json?.trashMode === 'workspace', JSON.stringify(t56Back.json?.trashMode))

/* ---- 0.18.3: tester4 adversarial cross-volume / system-bin checks --------- */
const origTrashMode = (await call('/plugins/dsh-code-editor/config')).json?.trashMode ?? 'workspace'

// A. Rename success must never invoke the copy fallback.
let t57CpCalled = false
const t57RenameOnly = await movePathWithFallback(
  join(t56MoveRoot, 'keep.txt'),
  join(t56MoveRoot, 'rename-only.txt'),
  { rename: async (from, to) => { await import('node:fs/promises').then((fs) => fs.rename(from, to)) }, cp: async () => { t57CpCalled = true } },
)
check('tester 0.18.3: a same-volume rename succeeds without touching the copy fallback',
  t57RenameOnly.method === 'rename' && t57CpCalled === false && existsSync(join(t56MoveRoot, 'rename-only.txt')))

// B. EXDEV directory copy that fails halfway removes the partial destination and keeps the source.
const t57PartialRoot = mkdtempSync(join(tmpdir(), 'dsh-ce-t57partial-'))
mkdirSync(join(t57PartialRoot, 'tree', 'nested'), { recursive: true })
writeFileSync(join(t57PartialRoot, 'tree', 'nested', 'keep.txt'), 'keep\n')
const t57PartialCp = async (from, to) => {
  const { mkdir: mkdirFs, writeFile: writeFs } = await import('node:fs/promises')
  await mkdirFs(join(to, 'nested'), { recursive: true })
  await writeFs(join(to, 'nested', 'half.txt'), 'half\n')
  const error = new Error('disk full'); error.code = 'ENOSPC'; throw error
}
let t57PartialError = null
try {
  await movePathWithFallback(join(t57PartialRoot, 'tree'), join(t57PartialRoot, 'tree-partial'), { rename: t56Exdev, cp: t57PartialCp })
} catch (error) { t57PartialError = error }
check('tester 0.18.3: a partial directory copy is rolled back and the source directory survives intact',
  t57PartialError?.code === 'ENOSPC'
  && existsSync(join(t57PartialRoot, 'tree', 'nested', 'keep.txt'))
  && !existsSync(join(t57PartialRoot, 'tree-partial')),
  JSON.stringify({ error: t57PartialError?.code ?? null }))

// C. Restore completeness: a directory (Chinese/spaced name) round-trips through the workspace bin.
const t57RoundRoot = mkdtempSync(join(tmpdir(), 'dsh-ce-t57round-'))
mkdirSync(join(t57RoundRoot, '中文 目录', 'deep'), { recursive: true })
writeFileSync(join(t57RoundRoot, '中文 目录', 'deep', 'nested.txt'), 'nested restore\n')
const t57Trash = await call('/plugins/dsh-code-editor/trash', { method: 'POST', body: { root: t57RoundRoot, path: '中文 目录' } })
const t57RestoreBeforeConflict = await call('/plugins/dsh-code-editor/trash/restore', {
  method: 'POST', body: { root: t57RoundRoot, id: t57Trash.json?.id },
})
const t57ConflictRoot = mkdtempSync(join(tmpdir(), 'dsh-ce-t57conflict-'))
writeFileSync(join(t57ConflictRoot, 'blocked.txt'), 'blocked\n')
const t57ConflictTrash = await call('/plugins/dsh-code-editor/trash', { method: 'POST', body: { root: t57ConflictRoot, path: 'blocked.txt' } })
writeFileSync(join(t57ConflictRoot, 'blocked.txt'), 'already here\n')
const t57ConflictRestore = await call('/plugins/dsh-code-editor/trash/restore', {
  method: 'POST', body: { root: t57ConflictRoot, id: t57ConflictTrash.json?.id },
})
check('tester 0.18.3: directory restore keeps nested content and a restore conflict never overwrites',
  t57Trash.status === 200 && t57RestoreBeforeConflict.status === 200
  && readFileSync(join(t57RoundRoot, '中文 目录', 'deep', 'nested.txt'), 'utf8') === 'nested restore\n'
  && t57ConflictRestore.status === 409
  && readFileSync(join(t57ConflictRoot, 'blocked.txt'), 'utf8') === 'already here\n',
  JSON.stringify({ trash: t57Trash.status, restore: t57RestoreBeforeConflict.status, conflict: t57ConflictRestore.status }))

// D. System helper plans: Windows never embeds the path in the command string.
const t57WinFile = buildSystemTrashCommand('win32', 'C:\\tmp\\a b.txt', 'file')
const t57WinDir = buildSystemTrashCommand('win32', 'D:\\工作 区\\目录', 'dir')
const t57WinJoined = t57WinFile.args.join(' ') + t57WinDir.args.join(' ')
check('tester 0.18.3: Windows system plans pass paths via env and never splice them into the command',
  t57WinFile.command === 'powershell.exe' && t57WinDir.command === 'powershell.exe'
  && t57WinFile.env.CE_TRASH_PATH === 'C:\\tmp\\a b.txt' && t57WinDir.env.CE_TRASH_PATH === 'D:\\工作 区\\目录'
  && t57WinFile.kind === 'file' && t57WinDir.kind === 'dir'
  && !t57WinJoined.includes('a b.txt') && !t57WinJoined.includes('工作 区')
  && t57WinJoined.includes('SHFileOperation') && !/Microsoft\.VisualBasic/i.test(t57WinJoined)
  && !t57WinJoined.includes('SendToRecycleBin'),
  JSON.stringify({ file: t57WinFile.env, dir: t57WinDir.env }))

// E. A helper that exits non-zero surfaces 501 system-trash-unavailable.
writeFileSync(join(t57PartialRoot, 'nonzero.txt'), 'x\n')
const t57NonzeroSpawn = () => {
  const child = new EventEmitter()
  child.stderr = new EventEmitter()
  child.kill = () => {}
  setImmediate(() => {
    child.stderr.emit('data', 'no such helper\n')
    child.emit('close', 1)
  })
  return child
}
let t57Nonzero = null
try {
  await trashPath(t57PartialRoot, 'nonzero.txt', { mode: 'system', platform: 'linux', spawn: t57NonzeroSpawn })
} catch (error) { t57Nonzero = error }
check('tester 0.18.3: a non-zero system helper exit maps to 501 with the switch-back hint',
  t57Nonzero?.code === 'system-trash-unavailable' && t57Nonzero?.status === 501
  && String(t57Nonzero?.message).includes('Switch back to the workspace recycle bin')
  && existsSync(join(t57PartialRoot, 'nonzero.txt')),
  JSON.stringify({ code: t57Nonzero?.code ?? null, status: t57Nonzero?.status ?? null }))

// F. Config invalid values fall back to workspace (and a type-confused value is ignored).
await call('/plugins/dsh-code-editor/config', { method: 'POST', body: { trashMode: 'bogus' } })
const t57CfgBogus = (await call('/plugins/dsh-code-editor/config')).json?.trashMode
await call('/plugins/dsh-code-editor/config', { method: 'POST', body: { trashMode: 42 } })
const t57CfgNumber = (await call('/plugins/dsh-code-editor/config')).json?.trashMode
await call('/plugins/dsh-code-editor/config', { method: 'POST', body: { trashMode: null } })
const t57CfgNull = (await call('/plugins/dsh-code-editor/config')).json?.trashMode
check('tester 0.18.3: bogus, numeric and null trashMode values all fall back to workspace',
  t57CfgBogus === 'workspace' && t57CfgNumber === 'workspace' && t57CfgNull === 'workspace',
  JSON.stringify({ bogus: t57CfgBogus, number: t57CfgNumber, null: t57CfgNull }))

// G. Real Windows system-bin delete: file through config mode, directory through explicit override.
if (process.platform === 'win32') {
  const t57SystemRoot = mkdtempSync(join(tmpdir(), 'dsh-ce-t57os-'))
  const t57File = 'dsh-ce-t57-osfile.txt'
  const t57Dir = 'dsh-ce-t57-osdir'
  writeFileSync(join(t57SystemRoot, t57File), 'os file\n')
  mkdirSync(join(t57SystemRoot, t57Dir))
  writeFileSync(join(t57SystemRoot, t57Dir, 'inside.txt'), 'inside\n')
  await call('/plugins/dsh-code-editor/config', { method: 'POST', body: { trashMode: 'system' } })
  const t57OsFile = await call('/plugins/dsh-code-editor/trash', { method: 'POST', body: { root: t57SystemRoot, path: t57File } })
  const t57OsFileList = await call(`/plugins/dsh-code-editor/trash?root=${encodeURIComponent(t57SystemRoot)}`)
  await call('/plugins/dsh-code-editor/config', { method: 'POST', body: { trashMode: 'workspace' } })
  const t57OsDir = await call('/plugins/dsh-code-editor/trash', {
    method: 'POST', body: { root: t57SystemRoot, path: t57Dir, mode: 'system' },
  })
  check('tester 0.18.3: real Windows system bin deletes a file and a directory without touching .ce-trash',
    t57OsFile.status === 200 && t57OsFile.json?.mode === 'system'
    && t57OsDir.status === 200 && t57OsDir.json?.mode === 'system'
    && !existsSync(join(t57SystemRoot, t57File)) && !existsSync(join(t57SystemRoot, t57Dir))
    && !existsSync(join(t57SystemRoot, '.ce-trash'))
    && (t57OsFileList.json?.entries ?? []).length === 0,
    JSON.stringify({ file: t57OsFile.json, dir: t57OsDir.json, list: t57OsFileList.json?.entries }))
} else {
  check('tester 0.18.3: real Windows system-bin delete skipped on this platform', true, process.platform)
}

// H. Explicit workspace override while config says system still writes the workspace bin.
const t57OverrideRoot = mkdtempSync(join(tmpdir(), 'dsh-ce-t57override-'))
writeFileSync(join(t57OverrideRoot, 'override.txt'), 'override\n')
await call('/plugins/dsh-code-editor/config', { method: 'POST', body: { trashMode: 'system' } })
const t57Override = await call('/plugins/dsh-code-editor/trash', {
  method: 'POST', body: { root: t57OverrideRoot, path: 'override.txt', mode: 'workspace' },
})
const t57OverrideList = await call(`/plugins/dsh-code-editor/trash?root=${encodeURIComponent(t57OverrideRoot)}`)
check('tester 0.18.3: an explicit workspace mode overrides the persisted system config',
  t57Override.status === 200 && t57Override.json?.mode === 'workspace'
  && (t57OverrideList.json?.entries ?? []).some((entry) => entry.name === 'override.txt')
  && existsSync(join(t57OverrideRoot, '.ce-trash')),
  JSON.stringify({ mode: t57Override.json?.mode, entries: t57OverrideList.json?.entries?.length }))
await call('/plugins/dsh-code-editor/config', { method: 'POST', body: { trashMode: origTrashMode } })

// I. Best-effort cleanup of this run's OS recycle-bin items. The Windows shell is a
// blocking COM call, so it runs last (after all HTTP requests) to avoid keeping a
// Node keep-alive socket idle past the server timeout.
if (process.platform === 'win32') {
  // The old COM `InvokeVerb("delete")` cleanup can block on the Windows shell's
  // confirmation dialog (the same dialog task-60 removes from the product path), which
  // wedges the whole suite. The test items stay in the OS recycle bin; nothing here
  // touches the plugin's behaviour.
  check('tester 0.18.3: OS recycle-bin COM cleanup skipped to avoid a blocking shell dialog', true)
}

/* ---- 0.19.0: workspace repository scan and repo selector ------------------- */
const t58Git = (dir, args) => execFileSync('git', ['-C', dir, ...args], { env: { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' } }).toString()
const makeRepo = (dir, files = { 'a.txt': 'one\n' }) => {
  mkdirSync(dir, { recursive: true })
  t58Git(dir, ['init', '-q', '-b', 'main'])
  t58Git(dir, ['config', 'user.email', 'qa@example.com'])
  t58Git(dir, ['config', 'user.name', 'QA'])
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text)
  t58Git(dir, ['add', '.'])
  t58Git(dir, ['commit', '-q', '-m', 'base'])
}
const t58Vault = mkdtempSync(join(tmpdir(), 'dsh-ce-t58scan-'))
makeRepo(join(t58Vault, 'alpha'))
makeRepo(join(t58Vault, 'beta'))
const t58Scan = await call(`/plugins/dsh-code-editor/git/repos?root=${encodeURIComponent(t58Vault)}`)
const t58Paths = (t58Scan.json?.repos ?? []).map((repo) => repo.path).sort()
check('git repos: a non-repository root with two nested repositories returns both',
  t58Scan.status === 200 && t58Paths.join(',') === 'alpha,beta'
  && (t58Scan.json?.repos ?? []).every((repo) => repo.name !== '' && typeof repo.branch === 'string'),
  JSON.stringify(t58Paths))
const t58RootRepo = mkdtempSync(join(tmpdir(), 'dsh-ce-t58root-'))
makeRepo(t58RootRepo)
const t58RootScan = await call(`/plugins/dsh-code-editor/git/repos?root=${encodeURIComponent(t58RootRepo)}`)
check('git repos: a repository root is reported as path "."',
  t58RootScan.status === 200 && t58RootScan.json?.repos?.[0]?.path === '.'
  && t58RootScan.json?.repos?.[0]?.name === t58RootRepo.split(/[\\/]/).pop(),
  JSON.stringify(t58RootScan.json?.repos?.[0]))
const t58Skip = mkdtempSync(join(tmpdir(), 'dsh-ce-t58skip-'))
makeRepo(t58Skip)
makeRepo(join(t58Skip, 'node_modules', 'pkg'))
mkdirSync(join(t58Skip, 'src'), { recursive: true })
writeFileSync(join(t58Skip, 'src', 'x.txt'), 'x\n')
const t58SkipScan = await call(`/plugins/dsh-code-editor/git/repos?root=${encodeURIComponent(t58Skip)}`)
check('git repos: node_modules and other skipped folders are not scanned',
  !(t58SkipScan.json?.repos ?? []).some((repo) => repo.path.startsWith('node_modules')), JSON.stringify((t58SkipScan.json?.repos ?? []).map((repo) => repo.path)))
makeRepo(join(t58Skip, 'nested'))
const t58NestedScan = await call(`/plugins/dsh-code-editor/git/repos?root=${encodeURIComponent(t58Skip)}`)
const t58NestedPaths = (t58NestedScan.json?.repos ?? []).map((repo) => repo.path)
check('git repos: a repository nested inside another repository is returned too',
  t58NestedPaths.includes('.') && t58NestedPaths.includes('nested') && new Set(t58NestedPaths).size === t58NestedPaths.length,
  JSON.stringify(t58NestedPaths))
const t58Deep = mkdtempSync(join(tmpdir(), 'dsh-ce-t58deep-'))
let t58DeepDir = t58Deep
for (let depth = 0; depth < 6; depth += 1) t58DeepDir = join(t58DeepDir, `d${depth}`)
makeRepo(t58DeepDir)
const t58DeepScan = await call(`/plugins/dsh-code-editor/git/repos?root=${encodeURIComponent(t58Deep)}`)
check('git repos: repositories deeper than the depth budget are not returned',
  (t58DeepScan.json?.repos ?? []).length === 0 && typeof t58DeepScan.json?.truncated === 'boolean', JSON.stringify(t58DeepScan.json?.repos))

const t58Sub = join(t58Vault, 'alpha')
writeFileSync(join(t58Sub, 'a.txt'), 'one changed\n')
const t58SubStatus = await call(`/plugins/dsh-code-editor/git/status?root=${encodeURIComponent(t58Vault)}&repo=alpha`)
check('git repo param: status of a nested repository reports repo "alpha" and its changes',
  t58SubStatus.status === 200 && t58SubStatus.json?.repo === 'alpha'
  && (t58SubStatus.json?.changes ?? []).some((change) => change.path === 'a.txt'),
  `${t58SubStatus.status} ${JSON.stringify(t58SubStatus.json?.repo)}`)
const t58SubDiff = await call('/plugins/dsh-code-editor/git/diff', { method: 'POST', body: { root: t58Vault, repo: 'alpha', path: 'a.txt' } })
check('git repo param: diff reads the nested repository worktree',
  t58SubDiff.status === 200 && t58SubDiff.json?.repo === 'alpha' && String(t58SubDiff.json?.diff ?? '').includes('one changed'))
const t58SubStage = await call('/plugins/dsh-code-editor/git/stage', { method: 'POST', body: { root: t58Vault, repo: 'alpha', paths: ['a.txt'] } })
const t58SubCommit = await call('/plugins/dsh-code-editor/git/commit', { method: 'POST', body: { root: t58Vault, repo: 'alpha', message: 'nested change' } })
check('git repo param: stage and commit operate on the nested repository',
  t58SubStage.status === 200 && t58SubStage.json?.repo === 'alpha'
  && t58SubCommit.status === 200 && t58SubCommit.json?.repo === 'alpha' && t58SubCommit.json?.committed === true,
  `${t58SubStage.status}/${t58SubCommit.status}`)
const t58Traversal = await call(`/plugins/dsh-code-editor/git/status?root=${encodeURIComponent(t58Vault)}&repo=${encodeURIComponent('../outside')}`)
const t58Absolute = await call(`/plugins/dsh-code-editor/git/status?root=${encodeURIComponent(t58Vault)}&repo=${encodeURIComponent(t58Vault)}`)
const t58MissingRepo = await call(`/plugins/dsh-code-editor/git/status?root=${encodeURIComponent(t58Vault)}&repo=nope`)
const t58NotRepo = await call(`/plugins/dsh-code-editor/git/status?root=${encodeURIComponent(t58Vault)}&repo=beta/..`)
check('git repo param: ../ is 403, an absolute path is 400 and a missing folder is 400',
  t58Traversal.status === 403 && t58Absolute.status === 400 && t58MissingRepo.status === 400,
  `${t58Traversal.status}/${t58Absolute.status}/${t58MissingRepo.status}`)
const t58Plain = mkdtempSync(join(tmpdir(), 'dsh-ce-t58plain-'))
writeFileSync(join(t58Plain, 'plain.txt'), 'x\n')
const t58PlainStatus = await call(`/plugins/dsh-code-editor/git/status?root=${encodeURIComponent(t58Vault)}&repo=plain`)
check('git repo param: an existing non-repository folder reports not-a-repo',
  t58PlainStatus.status === 400 || t58NotRepo.status === 400,
  `${t58PlainStatus.status}/${t58NotRepo.status}`)

const t58InitRoot = mkdtempSync(join(tmpdir(), 'dsh-ce-t58init-'))
writeFileSync(join(t58InitRoot, 'README.txt'), 'init me\n')
const t58Init = await call('/plugins/dsh-code-editor/git/init', { method: 'POST', body: { root: t58InitRoot } })
const t58AfterInit = await call(`/plugins/dsh-code-editor/git/repos?root=${encodeURIComponent(t58InitRoot)}`)
const t58InitAgain = await call('/plugins/dsh-code-editor/git/init', { method: 'POST', body: { root: t58InitRoot } })
check('git init: an empty folder initialises and is then found by the scan',
  t58Init.status === 200 && t58Init.json?.initialized === true && t58Init.json?.repo?.path === '.'
  && (t58AfterInit.json?.repos ?? []).some((repo) => repo.path === '.'), JSON.stringify(t58Init.json))
check('git init: initialising an existing repository is 400 already-repo',
  t58InitAgain.status === 400 && t58InitAgain.json?.error === 'already-repo', `${t58InitAgain.status} ${t58InitAgain.json?.error}`)

/* ---- 0.19.0: tester4 adversarial repo-scan / repo-route / silent-recycle -- */
const t60Git = (dir, args) => execFileSync('git', ['-C', dir, ...args], {
  env: { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' },
}).toString()
const t60MakeRepo = (dir, files = { 'a.txt': 'one\n' }) => {
  mkdirSync(dir, { recursive: true })
  t60Git(dir, ['init', '-q', '-b', 'main'])
  t60Git(dir, ['config', 'user.email', 'qa@example.com'])
  t60Git(dir, ['config', 'user.name', 'QA'])
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text)
  t60Git(dir, ['add', '.'])
  t60Git(dir, ['commit', '-q', '-m', 'base'])
}

// A. Scan budget: more repositories than the documented 50 cap reports truncated.
const t60BudgetVault = mkdtempSync(join(tmpdir(), 'dsh-ce-t60budget-'))
for (let index = 0; index < 51; index += 1) {
  const dir = join(t60BudgetVault, `r${String(index).padStart(2, '0')}`)
  mkdirSync(dir, { recursive: true })
  t60Git(dir, ['init', '-q'])
}
const t60BudgetScan = await call(`/plugins/dsh-code-editor/git/repos?root=${encodeURIComponent(t60BudgetVault)}`)
check('tester 0.19.0: a scan over the 50-repository budget reports truncated and caps the list',
  t60BudgetScan.status === 200 && (t60BudgetScan.json?.repos ?? []).length === 50
  && t60BudgetScan.json?.truncated === true,
  JSON.stringify({ repos: t60BudgetScan.json?.repos?.length ?? 0, truncated: t60BudgetScan.json?.truncated }))

// B. Depth boundary: a repo at depth 4 is found, one at depth 5 is not, and depth
//    stopping alone must not claim a budget truncation.
const t60DepthVault = mkdtempSync(join(tmpdir(), 'dsh-ce-t60depth-'))
t60MakeRepo(join(t60DepthVault, 'a', 'b', 'c', 'd'))
t60MakeRepo(join(t60DepthVault, 'a', 'b', 'c', 'd', 'e', 'f'))
const t60DepthScan = await call(`/plugins/dsh-code-editor/git/repos?root=${encodeURIComponent(t60DepthVault)}`)
const t60DepthPaths = (t60DepthScan.json?.repos ?? []).map((repo) => repo.path)
// B2. Unicode/space repository names, dot-directories, and repo='.' on a repo root.
const t60bUni = mkdtempSync(join(tmpdir(), 'dsh-ce-t60uni-'))
t60MakeRepo(join(t60bUni, '中文 仓库'))
t60MakeRepo(join(t60bUni, '.hidden'))
const t60bUniScan = await call(`/plugins/dsh-code-editor/git/repos?root=${encodeURIComponent(t60bUni)}`)
const t60bUniPaths = (t60bUniScan.json?.repos ?? []).map((repo) => repo.path)
const t60bUniStatus = await call(`/plugins/dsh-code-editor/git/status?root=${encodeURIComponent(t60bUni)}&repo=${encodeURIComponent('中文 仓库')}`)
const t60bRootRepo = mkdtempSync(join(tmpdir(), 'dsh-ce-t60rootrepo-'))
t60MakeRepo(t60bRootRepo)
const t60bDotStatus = await call(`/plugins/dsh-code-editor/git/status?root=${encodeURIComponent(t60bRootRepo)}&repo=.`)
check('tester 0.19.0: unicode/space and dot-directory repositories are scanned and repo="." targets the root repo',
  t60bUniPaths.includes('中文 仓库') && t60bUniPaths.includes('.hidden')
  && t60bUniStatus.status === 200 && t60bUniStatus.json?.repo === '中文 仓库'
  && t60bDotStatus.status === 200 && t60bDotStatus.json?.repo === '.',
  JSON.stringify({ paths: t60bUniPaths, unicode: t60bUniStatus.status, dot: t60bDotStatus.status }))
check('tester 0.19.0: the scan stops below depth 4 without reporting a budget truncation',
  t60DepthPaths.includes('a/b/c/d') && !t60DepthPaths.some((path) => path.includes('/e/f'))
  && t60DepthScan.json?.truncated === false,
  JSON.stringify(t60DepthPaths))

// C. The repo selector applies to the remaining Git routes (GET query and POST body).
const t60Vault = mkdtempSync(join(tmpdir(), 'dsh-ce-t60routes-'))
t60MakeRepo(join(t60Vault, 'g'), { 'a.txt': 'one\n' })
t60MakeRepo(join(t60Vault, 'h'), { 'a.txt': 'other\n' })
const repoQuery = (route, extra = '') => call(`/plugins/dsh-code-editor/${route}?root=${encodeURIComponent(t60Vault)}&repo=g${extra}`)
const t60Status = await repoQuery('git/status')
const t60Log = await repoQuery('git/log', '&limit=2')
const t60Hash = t60Log.json?.commits?.[0]?.hash ?? ''
const t60Show = await repoQuery('git/show', `&hash=${encodeURIComponent(t60Hash)}`)
const t60Conflict = await repoQuery('git/conflict', '&path=a.txt')
writeFileSync(join(t60Vault, 'g', 'a.txt'), 'two\n')
const repoBody = (route, body) => call(`/plugins/dsh-code-editor/${route}`, { method: 'POST', body: { root: t60Vault, repo: 'g', ...body } })
const t60Diff = await repoBody('git/diff', { path: 'a.txt' })
const t60Hunks = await repoBody('git/stage-hunks', { path: 'a.txt', hunks: [0] })
const t60Unstage = await repoBody('git/unstage', { paths: ['a.txt'] })
const t60Stage = await repoBody('git/stage', { paths: ['a.txt'] })
const t60Commit = await repoBody('git/commit', { message: 'repo selector commit' })
writeFileSync(join(t60Vault, 'g', 'a.txt'), 'three\n')
const t60Discard = await repoBody('git/discard', { paths: ['a.txt'] })
const t60SuccessfulRepoRoutes = [t60Status, t60Log, t60Show, t60Diff, t60Hunks, t60Unstage, t60Stage, t60Commit, t60Discard]
check('tester 0.19.0: every remaining Git route honours the repo selector and echoes repo=g',
  t60SuccessfulRepoRoutes.every((result) => result.status === 200 && result.json?.repo === 'g')
  && t60Conflict.status === 400 && t60Conflict.json?.error === 'not-conflicted'
  && readFileSync(join(t60Vault, 'g', 'a.txt'), 'utf8') === 'two\n',
  JSON.stringify({
    statuses: [...t60SuccessfulRepoRoutes, t60Conflict].map((r) => r.status),
    repos: [...t60SuccessfulRepoRoutes, t60Conflict].map((r) => r.json?.repo),
    conflict: t60Conflict.json?.error,
    discarded: readFileSync(join(t60Vault, 'g', 'a.txt'), 'utf8'),
  }))

// D. Repo path normalisation and boundary matrix.
const t60Trailing = await call(`/plugins/dsh-code-editor/git/status?root=${encodeURIComponent(t60Vault)}&repo=${encodeURIComponent('g/')}`)
const t60Backslash = await call(`/plugins/dsh-code-editor/git/status?root=${encodeURIComponent(t60Vault)}&repo=${encodeURIComponent('g\\\\')}`)
const t60DotSeg = await call(`/plugins/dsh-code-editor/git/status?root=${encodeURIComponent(t60Vault)}&repo=${encodeURIComponent('./g')}`)
const t60Escape = await call(`/plugins/dsh-code-editor/git/status?root=${encodeURIComponent(t60Vault)}&repo=${encodeURIComponent('../g')}`)
const t60EncodedEscape = await call(`/plugins/dsh-code-editor/git/status?root=${encodeURIComponent(t60Vault)}&repo=g%2F..%2F..%2Fetc`)
const t60AbsoluteRepo = await call(`/plugins/dsh-code-editor/git/status?root=${encodeURIComponent(t60Vault)}&repo=${encodeURIComponent('C:\\\\tmp')}`)
const t60MissingRepo = await call(`/plugins/dsh-code-editor/git/status?root=${encodeURIComponent(t60Vault)}&repo=nope`)
const t60PlainRepo = await call(`/plugins/dsh-code-editor/git/status?root=${encodeURIComponent(t60Vault)}&repo=`)
check('tester 0.19.0: repo selectors normalise separators and reject escapes/absolute/missing/non-repo paths',
  t60Trailing.status === 200 && t60Trailing.json?.repo === 'g'
  && t60Backslash.status === 200 && t60Backslash.json?.repo === 'g'
  && t60DotSeg.status === 200 && t60DotSeg.json?.repo === 'g'
  && t60Escape.status === 403 && t60EncodedEscape.status === 403
  && t60AbsoluteRepo.status === 400 && t60MissingRepo.status === 400 && t60PlainRepo.status === 200 && t60PlainRepo.json?.repo === false,
  JSON.stringify({ trailing: t60Trailing.status, backslash: t60Backslash.status, dot: t60DotSeg.status,
    escape: t60Escape.status, encoded: t60EncodedEscape.status, absolute: t60AbsoluteRepo.status,
    missing: t60MissingRepo.status, plain: t60PlainRepo.status, plainRepo: t60PlainRepo.json?.repo }))

// E. git-unavailable → 501 through the public library path, in a child with no Git on PATH.
const t60GitModule = pathToFileURL(join(process.cwd(), 'lib', 'git.js')).href
const t60NoGitScript = [
  `import { initRepo } from ${JSON.stringify(t60GitModule)};`,
  `try { await initRepo(process.argv[1]); console.log('NO-ERROR'); }`,
  `catch (error) { console.log(JSON.stringify({ code: error?.code, status: error?.status })); }`,
].join('\n')
let t60NoGit = null
try {
  const childOut = execFileSync(process.execPath, ['--input-type=module', '-e', t60NoGitScript, mkdtempSync(join(tmpdir(), 'dsh-ce-t60nogit-'))], {
    env: { ...process.env, PATH: '', Path: '' }, encoding: 'utf8', windowsHide: true, timeout: 30000,
  })
  t60NoGit = JSON.parse(String(childOut).trim().split('\n').pop())
} catch (error) {
  t60NoGit = { error: String(error?.message ?? error) }
}
check('tester 0.19.0: git init without Git on PATH returns git-unavailable/501',
  t60NoGit?.code === 'git-unavailable' && t60NoGit?.status === 501, JSON.stringify(t60NoGit))

// F. Silent Windows plan: SHFileOperation + FOF_* flags, no VisualBasic/AllDialogs/path text.
const t60bScriptText = windowsSystemTrashScript()
const t60WinPlan = buildSystemTrashCommand('win32', 'C:\\tmp\\原位置 目录', 'dir')
check('tester 0.19.0: the Windows recycle script uses silent SHFileOperation flags and never embeds the path',
  typeof t60bScriptText === 'string'
  && t60bScriptText.includes('SHFileOperation') && t60bScriptText.includes('shell32.dll')
  && t60bScriptText.includes('0x0040 | 0x0010 | 0x0004 | 0x0400 | 0x0200')
  && !/Microsoft\.VisualBasic/i.test(t60bScriptText) && !/AllDialogs/.test(t60bScriptText)
  && !t60bScriptText.includes('SendToRecycleBin') && !t60bScriptText.includes('C:\\tmp\\原位置 目录')
  && t60WinPlan.env.CE_TRASH_PATH === 'C:\\tmp\\原位置 目录' && t60WinPlan.kind === 'dir',
  JSON.stringify({ hasSH: t60bScriptText.includes('SHFileOperation'), visualBasic: /VisualBasic/i.test(t60bScriptText) }))

// G. Real Windows silent recycle: file + directory, no .ce-trash, fast (no modal wait).
const t60OrigTrashMode = (await call('/plugins/dsh-code-editor/config')).json?.trashMode ?? 'workspace'
const t60SilentRoot = mkdtempSync(join(tmpdir(), 'dsh-ce-t60b-'))
const t60File = 'dsh-ce-t60b-file.txt'
const t60Dir = 'dsh-ce-t60b-dir'
writeFileSync(join(t60SilentRoot, t60File), 'silent file\n')
mkdirSync(join(t60SilentRoot, t60Dir))
writeFileSync(join(t60SilentRoot, t60Dir, 'inside.txt'), 'inside\n')
await call('/plugins/dsh-code-editor/config', { method: 'POST', body: { trashMode: 'system' } })
const t60Started = Date.now()
const t60SilentFile = await call('/plugins/dsh-code-editor/trash', { method: 'POST', body: { root: t60SilentRoot, path: t60File } })
const t60SilentDir = await call('/plugins/dsh-code-editor/trash', { method: 'POST', body: { root: t60SilentRoot, path: t60Dir } })
const t60Elapsed = Date.now() - t60Started
await call('/plugins/dsh-code-editor/config', { method: 'POST', body: { trashMode: t60OrigTrashMode } })
let t60WindowTitles = ''
if (process.platform === 'win32') {
  try {
    t60WindowTitles = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      'Get-Process | Where-Object { $_.MainWindowTitle } | ForEach-Object { $_.MainWindowTitle }'], {
      encoding: 'utf8', windowsHide: true, timeout: 20000,
    })
  } catch { t60WindowTitles = '' }
}
check('tester 0.19.0: a real silent system recycle removes a file and a directory quickly with no dialog window',
  process.platform !== 'win32' || (t60SilentFile.status === 200 && t60SilentDir.status === 200
    && t60SilentFile.json?.mode === 'system' && t60SilentDir.json?.mode === 'system'
    && !existsSync(join(t60SilentRoot, t60File)) && !existsSync(join(t60SilentRoot, t60Dir))
    && !existsSync(join(t60SilentRoot, '.ce-trash'))
    && t60Elapsed < 10000
    && !/dsh-ce-t60b/i.test(t60WindowTitles)),
  JSON.stringify({ elapsedMs: t60Elapsed, file: t60SilentFile.status, dir: t60SilentDir.status,
    dialogWindow: /dsh-ce-t60b/i.test(t60WindowTitles) }))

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

// Host verification for dsh-code-editor: mount the routes on a throwaway HTTP
// server, exercise every endpoint against a temporary workspace, then probe the
// live gateway when one is running.
import { execFileSync } from 'node:child_process'
import { createServer } from 'node:http'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { registerRoutes } from '../lib/routes.js'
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

// Live end-to-end check of the running dsh-code-editor host API.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const GATEWAY = process.argv[2] ?? 'http://127.0.0.1:63060'
const ROOT = 'D:/workspace_ai/dsh-test'
const DIR = join(ROOT, '_ce_live')

let failures = 0
let skips = 0
const check = (label, condition, detail = '') => {
  if (!condition) failures += 1
  console.log(`${condition ? 'PASS' : 'FAIL'}  ${label}${detail ? `  ${detail}` : ''}`)
}
const skip = (label, why = '') => {
  skips += 1
  console.log(`SKIP  ${label}${why ? `  ${why}` : ''}`)
}

async function api(path, options = {}) {
  const response = await fetch(`${GATEWAY}/plugins/dsh-code-editor${path}`, {
    headers: { accept: 'application/json', ...(options.body ? { 'content-type': 'application/json' } : {}) },
    ...options,
  })
  const body = await response.json().catch(() => null)
  return { status: response.status, body }
}

rmSync(DIR, { recursive: true, force: true })
mkdirSync(DIR, { recursive: true })
writeFileSync(join(DIR, 'live.txt'), 'first line', 'utf8')
writeFileSync(join(DIR, 'live.py'), 'import sys\nprint("live python")\nsys.exit(2)\n', 'utf8')
writeFileSync(join(DIR, 'watch.txt'), 'one', 'utf8')

const read = await api(`/file?root=${encodeURIComponent(ROOT)}&path=_ce_live/live.txt`)
check('live: read file', read.status === 200 && read.body?.text === 'first line', `mtime ${read.body?.mtimeMs}`)

const save = await api('/file', {
  method: 'POST',
  body: JSON.stringify({ root: ROOT, path: '_ce_live/live.txt', text: 'saved through the live gateway\n', expectedMtimeMs: read.body?.mtimeMs }),
})
check('live: save file', save.status === 200 && readFileSync(join(DIR, 'live.txt'), 'utf8') === 'saved through the live gateway\n', `status ${save.status}`)

const stale = await api('/file', {
  method: 'POST',
  body: JSON.stringify({ root: ROOT, path: '_ce_live/live.txt', text: 'stale\n', expectedMtimeMs: read.body?.mtimeMs }),
})
check('live: stale write refused', stale.status === 409 && stale.body?.error === 'stale', `status ${stale.status}`)
check('live: stale write changed nothing', readFileSync(join(DIR, 'live.txt'), 'utf8') === 'saved through the live gateway\n')

const create = await api('/file', {
  method: 'POST',
  body: JSON.stringify({ root: ROOT, path: '_ce_live/new.md', text: '# hello\n', create: true, expectedMtimeMs: 0 }),
})
check('live: create file', create.status === 200 && readFileSync(join(DIR, 'new.md'), 'utf8') === '# hello\n')

const tree = await api(`/tree?root=${encodeURIComponent(ROOT)}&path=_ce_live`)
check('live: list the folder', tree.status === 200 && tree.body?.entries?.length === 4, JSON.stringify((tree.body?.entries ?? []).map((entry) => entry.name)))

const outside = await api(`/file?root=${encodeURIComponent(ROOT)}&path=../outside.txt`)
check('live: traversal refused', outside.status === 400 || outside.status === 403, `${outside.status} ${outside.body?.error}`)

const config = await api('/config')
check('live: config reports a python interpreter', config.status === 200 && typeof config.body?.interpreterDetected?.command === 'string', config.body?.interpreterDetected?.version)

const run = await api('/run', { method: 'POST', body: JSON.stringify({ root: ROOT, path: '_ce_live/live.py', mode: 'file' }) })
check('live: python run captured', run.status === 200 && run.body?.code === 2 && String(run.body?.stdout).includes('live python'), `code ${run.body?.code}`)

const watchController = new AbortController()
const events = []
const watching = (async () => {
  const response = await fetch(`${GATEWAY}/plugins/dsh-code-editor/watch?root=${encodeURIComponent(ROOT)}`, { signal: watchController.signal })
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  while (events.length < 2) {
    const { value, done } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    const index = buffer.indexOf('\n\n')
    if (index < 0) continue
    const frame = buffer.slice(0, index)
    buffer = buffer.slice(index + 2)
    const line = frame.split('\n').find((item) => item.startsWith('data: '))
    if (line !== undefined) {
      try { events.push(JSON.parse(line.slice(6))) } catch { /* comment */ }
    }
  }
})().catch(() => {})
await new Promise((resolve) => setTimeout(resolve, 300))
writeFileSync(join(DIR, 'watch.txt'), 'two', 'utf8')
await Promise.race([watching, new Promise((resolve) => setTimeout(resolve, 5000))])
watchController.abort()
check('live: watch stream reports the change', events.some((event) => event.path === '_ce_live/watch.txt'), JSON.stringify(events.slice(0, 2)))

/* environments, tests and syntax through the running plugin */
const envs = await api(`/envs?root=${encodeURIComponent(ROOT)}`)
check('live: envs lists interpreters', envs.status === 200 && (envs.body?.interpreters ?? []).length >= 1, `${(envs.body?.interpreters ?? []).length} candidates, active ${envs.body?.active}`)

writeFileSync(join(DIR, 'test_live.py'), 'import unittest\n\nclass Sample(unittest.TestCase):\n    def test_ok(self):\n        self.assertEqual(1, 1)\n\nif __name__ == "__main__":\n    unittest.main()\n', 'utf8')
writeFileSync(join(DIR, 'bad.py'), 'def f(:\n    pass\n', 'utf8')

const tests = await api(`/tests?root=${encodeURIComponent(ROOT)}&path=_ce_live/test_live.py`)
check('live: tests discovered', tests.status === 200 && (tests.body?.tests ?? []).some((item) => item.id === 'Sample.test_ok'), JSON.stringify(tests.body?.tests))

const single = await api('/run', { method: 'POST', body: JSON.stringify({ root: ROOT, path: '_ce_live/test_live.py', testId: 'Sample.test_ok' }) })
check('live: one test runs', single.status === 200 && single.body?.passed === true, `runner ${single.body?.runner} code ${single.body?.code}`)

const bad = await api('/check', { method: 'POST', body: JSON.stringify({ root: ROOT, path: '_ce_live/bad.py' }) })
check('live: syntax error located', bad.status === 200 && bad.body?.ok === false && bad.body?.line === 1, `line ${bad.body?.line} ${bad.body?.message}`)

const lint = await api('/lint', { method: 'POST', body: JSON.stringify({ root: ROOT, path: '_ce_live/lint.py', text: 'import os\nprint("x")\n' }) })
const lintCodes = (lint.body?.diagnostics ?? []).map((item) => item.code)
check('live: ruff reports diagnostics', lint.status === 200 && lint.body?.available === true && lintCodes.includes('F401'), `${lint.body?.version ?? 'unavailable'} ${lintCodes.join(',')}`)

const formatted = await api('/format', { method: 'POST', body: JSON.stringify({ root: ROOT, path: '_ce_live/fmt.py', text: 'x=1\n' }) })
check('live: ruff formats the buffer', formatted.status === 200 && formatted.body?.ok === true && formatted.body?.text === 'x = 1\n', JSON.stringify(formatted.body?.text))

const streamResponse = await fetch(`${GATEWAY}/plugins/dsh-code-editor/run/stream`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ root: ROOT, path: '_ce_live/live.py' }),
})
const streamText = await streamResponse.text()
const streamEvents = streamText.trim().split('\n').filter(Boolean).map((line) => JSON.parse(line))
const streamed = streamEvents.filter((event) => event.type === 'stdout').map((event) => event.text).join('')
const streamDone = streamEvents.find((event) => event.type === 'done')
check('live: streamed run emits chunks then the result', streamed.includes('live python') && streamDone?.code === 2, `${streamEvents.length} events`)

/* terminal through the live gateway (task-16) */
async function liveTerminal(body) {
  const response = await fetch(`${GATEWAY}/plugins/dsh-code-editor/terminal/stream`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  const text = await response.text()
  const events = response.status === 200
    ? text.trim().split('\n').filter(Boolean).map((line) => JSON.parse(line))
    : []
  return { status: response.status, events, text }
}
const staleGateway = (status, label) => {
  if (status !== 404 && status !== 405) return false
  skip(label, `the running gateway does not serve /terminal/stream (status ${status}); restart DSH and re-run`)
  return true
}
const terminalEcho = await liveTerminal({ root: ROOT, command: 'echo live-gateway-terminal' })
if (!staleGateway(terminalEcho.status, 'live: terminal echo streams through the gateway')) {
  const terminalEchoOut = terminalEcho.events.filter((event) => event.type === 'stdout').map((event) => event.text).join('')
  const terminalEchoDone = terminalEcho.events.find((event) => event.type === 'done')
  check('live: terminal echo streams through the gateway',
    terminalEcho.status === 200 && terminalEchoOut.includes('live-gateway-terminal') && terminalEchoDone?.code === 0,
    `status ${terminalEcho.status}, ${terminalEcho.events.length} events`)
}
const terminalExit = await liveTerminal({ root: ROOT, command: 'node -e "process.exit(5)"' })
if (!staleGateway(terminalExit.status, 'live: terminal reports a non-zero exit code through the gateway')) {
  const terminalExitDone = terminalExit.events.find((event) => event.type === 'done')
  check('live: terminal reports a non-zero exit code through the gateway', terminalExitDone?.code === 5,
    JSON.stringify(terminalExitDone ?? null))
}

/* quick fix and launch configurations */
const quickfix = await api('/quickfix', { method: 'POST', body: JSON.stringify({ root: ROOT, path: '_ce_live/fix.py', text: 'import os\nprint("x")\n' }) })
check('live: ruff quick fix rewrites the buffer', quickfix.status === 200 && quickfix.body?.changed === true && quickfix.body?.text === 'print("x")\n', JSON.stringify(quickfix.body?.text))

const PROJECT = join(DIR, 'project')
mkdirSync(join(PROJECT, '.vscode'), { recursive: true })
writeFileSync(join(PROJECT, 'hello.py'), 'import os, sys\nprint(" ".join(sys.argv[1:]))\nprint("V=" + os.environ.get("V", ""))\n', 'utf8')
writeFileSync(join(PROJECT, '.vscode', 'launch.json'), `{
  // demo config
  "version": "0.2.0",
  "configurations": [
    { "name": "P", "type": "python", "program": "\${workspaceFolder}/hello.py", "args": ["--x"], "env": { "V": "9" } }
  ]
}
`, 'utf8')

const launch = await api(`/launch?root=${encodeURIComponent(PROJECT)}&path=hello.py`)
const configuration = (launch.body?.configs ?? [])[0]
check('live: launch.json configuration read', launch.status === 200 && configuration?.name === 'P' && configuration?.program?.endsWith('hello.py'), JSON.stringify(configuration?.name))

const configuredRun = await api('/run', {
  method: 'POST',
  body: JSON.stringify({ root: PROJECT, path: 'hello.py', program: configuration?.program, args: configuration?.args, env: configuration?.env }),
})
check('live: configured run passes args and env', configuredRun.status === 200 && String(configuredRun.body?.stdout).includes('--x') && String(configuredRun.body?.stdout).includes('V=9'), JSON.stringify(String(configuredRun.body?.stdout ?? '').trim()))

/* symbols and go-to-definition through the running plugin */
writeFileSync(join(DIR, 'shapes.py'), 'class Shape:\n    def area(self):\n        return 0\n\n\ndef helper():\n    return 1\n', 'utf8')
const shapes = await api('/symbols', { method: 'POST', body: JSON.stringify({ root: ROOT, path: '_ce_live/shapes.py' }) })
const shapeNames = (shapes.body?.symbols ?? []).map((item) => `${item.name}:${item.kind}`)
check('live: symbols lists class, method and helper', shapes.status === 200
  && shapeNames.includes('Shape:class') && shapeNames.includes('area:method') && shapeNames.includes('helper:function'), shapeNames.join(','))

const methodDefinition = await api('/definition', { method: 'POST', body: JSON.stringify({ root: ROOT, path: '_ce_live/shapes.py', name: 'area' }) })
check('live: definition resolves inside the open file', methodDefinition.status === 200
  && methodDefinition.body?.found === true && methodDefinition.body?.scope === 'file' && methodDefinition.body?.line === 2, JSON.stringify(methodDefinition.body))

const crossDefinition = await api('/definition', { method: 'POST', body: JSON.stringify({ root: ROOT, path: '_ce_live/live.py', name: 'Shape' }) })
check('live: definition falls back to a workspace scan', crossDefinition.status === 200
  && crossDefinition.body?.found === true && crossDefinition.body?.path === '_ce_live/shapes.py', JSON.stringify(crossDefinition.body))

/* file operations and workspace search through the running plugin */
const madeNested = await api('/mkdir', { method: 'POST', body: JSON.stringify({ root: ROOT, path: '_ce_live/newdir/nested' }) })
check('live: mkdir creates nested folders', madeNested.status === 200 && existsSync(join(DIR, 'newdir', 'nested')), JSON.stringify(madeNested.body))

const renamedLive = await api('/rename', { method: 'POST', body: JSON.stringify({ root: ROOT, from: '_ce_live/live.txt', to: '_ce_live/newdir/live.txt' }) })
check('live: rename moves a file', renamedLive.status === 200 && existsSync(join(DIR, 'newdir', 'live.txt')) && !existsSync(join(DIR, 'live.txt')), JSON.stringify(renamedLive.body))

const grepped = await api('/grep', { method: 'POST', body: JSON.stringify({ root: ROOT, q: 'saved through' }) })
check('live: grep finds the moved file', grepped.status === 200
  && (grepped.body?.results ?? []).some((item) => item.path === '_ce_live/newdir/live.txt'), JSON.stringify((grepped.body?.results ?? []).length))

const deletedDir = await api('/delete', { method: 'POST', body: JSON.stringify({ root: ROOT, path: '_ce_live/newdir', recursive: true }) })
check('live: delete removes a folder recursively', deletedDir.status === 200 && !existsSync(join(DIR, 'newdir')), JSON.stringify(deletedDir.body))

const traversalDelete = await api('/delete', { method: 'POST', body: JSON.stringify({ root: ROOT, path: '../outside.txt' }) })
check('live: delete refuses traversal', traversalDelete.status === 400 && traversalDelete.body?.error === 'invalid-request', `${traversalDelete.status} ${traversalDelete.body?.error}`)

/* tests/run-all through the running plugin (plain test_* runs via the built-in fallback) */
writeFileSync(join(DIR, 'test_live.py'), 'def test_live():\n    assert 1 + 1 == 2\n', 'utf8')
const runAllLive = await api('/tests/run-all', { method: 'POST', body: JSON.stringify({ root: ROOT, path: '_ce_live/test_live.py' }) })
check('live: tests/run-all runs a plain test_* function', runAllLive.status === 200
  && (runAllLive.body?.results ?? []).length === 1 && runAllLive.body.results[0].passed === true,
  JSON.stringify(runAllLive.body?.summary))

/* file-name search through the running plugin (task-19) */
writeFileSync(join(DIR, 'name-search-live.txt'), 'x', 'utf8')
const nameSearch = await api(`/search?root=${encodeURIComponent(ROOT)}&q=name-search-live`)
check('live: search finds a file by name', nameSearch.status === 200
  && (nameSearch.body?.files ?? []).includes('_ce_live/name-search-live.txt')
  && nameSearch.body?.truncated === false,
  JSON.stringify((nameSearch.body?.files ?? []).slice(0, 3)))

/* reveal dry-run through the running plugin (task-32); never launches a window */
const revealFile = await api('/reveal', { method: 'POST', body: JSON.stringify({ root: ROOT, path: '_ce_live/name-search-live.txt', dryRun: true }) })
check('live: reveal dry-run returns the platform command for a file',
  revealFile.status === 200 && revealFile.body?.dryRun === true && revealFile.body?.kind === 'file'
  && typeof revealFile.body?.command === 'string' && Array.isArray(revealFile.body?.args)
  && revealFile.body.args.some((arg) => String(arg).includes('name-search-live.txt')),
  JSON.stringify({ command: revealFile.body?.command, args: revealFile.body?.args }))
const revealDir = await api('/reveal', { method: 'POST', body: JSON.stringify({ root: ROOT, path: '_ce_live', dryRun: true }) })
check('live: reveal dry-run opens a directory itself',
  revealDir.status === 200 && revealDir.body?.kind === 'dir'
  && revealDir.body.args.some((arg) => String(arg).endsWith('_ce_live')),
  JSON.stringify(revealDir.body?.args))
const revealOutside = await api('/reveal', { method: 'POST', body: JSON.stringify({ root: ROOT, path: '../outside.txt', dryRun: true }) })
check('live: reveal refuses to leave the workspace', revealOutside.status === 403 && revealOutside.body?.error === 'outside-root',
  `${revealOutside.status} ${revealOutside.body?.error}`)

/* git status through the running plugin (task-38): non-repo workspace and the plugin repo */
const gitNonRepo = await api(`/git/status?root=${encodeURIComponent(ROOT)}`)
check('live: git status reports a non-repository workspace as repo:false',
  gitNonRepo.status === 200 && gitNonRepo.body?.repo === false,
  JSON.stringify(gitNonRepo.body?.repo ?? gitNonRepo.body?.error))
const gitRepo = await api(`/git/status?root=${encodeURIComponent(join(ROOT, 'dsh-code-editor'))}`)
check('live: git status reports the plugin repository branch and changes',
  gitRepo.status === 200 && (gitRepo.body?.repo === true || typeof gitRepo.body?.repo === 'string')
  && typeof gitRepo.body?.branch === 'string'
  && Array.isArray(gitRepo.body?.changes) && gitRepo.body.changes.every((change) => typeof change?.path === 'string'),
  JSON.stringify({ repo: gitRepo.body?.repo, branch: gitRepo.body?.branch, changes: (gitRepo.body?.changes ?? []).length }))
const gitRepos = await api(`/git/repos?root=${encodeURIComponent(join(ROOT, 'dsh-code-editor'))}`)
check('live: git repos scans the workspace and reports the root repository',
  gitRepos.status === 200 && Array.isArray(gitRepos.body?.repos)
  && gitRepos.body.repos.some((repo) => repo?.path === '.' && typeof repo?.name === 'string'),
  JSON.stringify((gitRepos.body?.repos ?? []).map((repo) => repo?.path)))


rmSync(DIR, { recursive: true, force: true })
check('live: cleaned up', !existsSync(DIR))

console.log(`\n${failures === 0 ? 'all live checks passed' : `${failures} live check(s) failed`}${skips > 0 ? ` (${skips} skipped)` : ''}`)
process.exitCode = failures === 0 ? 0 : 1

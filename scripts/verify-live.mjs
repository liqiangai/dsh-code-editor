// Live end-to-end check of the running dsh-code-editor host API.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const GATEWAY = process.argv[2] ?? 'http://127.0.0.1:63060'
const ROOT = 'D:/workspace_ai/dsh-test'
const DIR = join(ROOT, '_ce_live')

let failures = 0
const check = (label, condition, detail = '') => {
  if (!condition) failures += 1
  console.log(`${condition ? 'PASS' : 'FAIL'}  ${label}${detail ? `  ${detail}` : ''}`)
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

rmSync(DIR, { recursive: true, force: true })
check('live: cleaned up', !existsSync(DIR))

console.log(`\n${failures === 0 ? 'all live checks passed' : `${failures} live check(s) failed`}`)
process.exitCode = failures === 0 ? 0 : 1

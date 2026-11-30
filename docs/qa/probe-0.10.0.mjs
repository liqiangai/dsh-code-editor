// Independent black-box probe for dsh-code-editor 0.10.0 (task-16 / tester4).
//
// Mounts the Host half exactly the way the loader does (index.js apply()), serves it on
// a throwaway loopback HTTP port and drives /terminal/stream with real fetch calls,
// including a real client disconnect. Expectations come from the task-15 acceptance
// contract ("echo, multiline, Chinese UTF-8, non-zero exit, stderr, 405/400/403, a
// disconnect kills the child"), not from reading the implementation back.
// No source file is modified.
import { createServer } from 'node:http'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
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
process.env.DSH_HOME = mkdtempSync(join(tmpdir(), 'dsh-ce-qa-home-'))
const root = mkdtempSync(join(tmpdir(), 'dsh-ce-qa-'))
mkdirSync(join(root, 'sub'))
mkdirSync(join(root, 'other'))
writeFileSync(join(root, 'sub', 'inside.txt'), 'inside\n')
const outside = mkdtempSync(join(tmpdir(), 'dsh-ce-qa-outside-'))
writeFileSync(join(root, 'file.txt'), 'not a directory\n')

let junctionMade = false
try {
  symlinkSync(outside, join(root, 'escape-link'), 'junction')
  junctionMade = true
} catch { /* junctions may be unavailable; the check below is skipped */ }

/* ---- mount through the loader entry ----------------------------------------- */
const routes = new Map()
let origin = ''
const ctx = {
  logger: { warn: (...args) => console.log('WARN', ...args) },
  effect: (fn) => {
    const dispose = fn()
    return typeof dispose === 'function' ? dispose : () => {}
  },
  webServer: {
    register: (route) => { routes.set(route.path, route); return () => routes.delete(route.path) },
    getOrigin: () => origin,
  },
}
apply(ctx)
const server = createServer((req, res) => {
  const route = routes.get(new URL(req.url ?? '/', 'http://localhost').pathname)
  if (route === undefined) { res.statusCode = 404; res.end('no route'); return }
  void route.handler(req, res)
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
origin = `http://127.0.0.1:${server.address().port}`
const TERMINAL_URL = `${origin}/plugins/dsh-code-editor/terminal/stream`

async function terminal(body, extra = {}) {
  const response = await fetch(TERMINAL_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin },
    body: JSON.stringify(body),
    ...extra,
  })
  const text = await response.text()
  if (!response.ok) {
    let json = null
    try { json = JSON.parse(text) } catch { json = null }
    return { status: response.status, json, events: [], text }
  }
  const events = text.trim().split('\n').filter(Boolean).map((line) => JSON.parse(line))
  return { status: response.status, json: null, events, text }
}
const stdoutOf = (result) => result.events.filter((event) => event.type === 'stdout').map((event) => event.text).join('')
const stderrOf = (result) => result.events.filter((event) => event.type === 'stderr').map((event) => event.text).join('')
const doneOf = (result) => result.events.find((event) => event.type === 'done')

/* ---- happy path -------------------------------------------------------------- */
let result = await terminal({ root, command: 'echo plain-echo' })
check('terminal: echo streams a start event, stdout and done',
  result.status === 200 && result.events[0]?.type === 'start' && stdoutOf(result).includes('plain-echo')
  && doneOf(result)?.code === 0,
  `${result.events.length} events`)
check('terminal: the start event reports the resolved cwd and shell',
  result.events[0]?.cwd !== undefined && typeof result.events[0]?.shell === 'string',
  JSON.stringify(result.events[0] ?? null))

result = await terminal({ root, command: 'echo first & echo second' })
const multi = stdoutOf(result)
check('terminal: shell operators produce multi-line output', multi.includes('first') && multi.includes('second'),
  JSON.stringify(multi))

result = await terminal({ root, cwd: join(root, 'sub'), command: process.platform === 'win32' ? 'cd' : 'pwd' })
check('terminal: the validated cwd is the one the command runs in',
  stdoutOf(result).toLowerCase().includes('sub'), JSON.stringify(stdoutOf(result).trim()))

result = await terminal({ root, command: 'node -e "console.log(\'中文 from node\')"' })
check('terminal: UTF-8 written by a child process is decoded correctly',
  stdoutOf(result).includes('中文 from node'), JSON.stringify(stdoutOf(result)))

// D-1 (re-verified after task-17): the acceptance point is "Chinese output (UTF-8,
// no mojibake)". cmd.exe builtins write through the OEM code page on a non-UTF-8
// Windows host; the terminal decoder must map accepted GBK bytes to characters.
result = await terminal({ root, command: 'echo 中文输出测试' })
const chineseEcho = stdoutOf(result)
check('terminal: Chinese output via the shell builtin is UTF-8 (D-1 re-verified)',
  chineseEcho.includes('中文输出测试') && !chineseEcho.includes('\uFFFD'),
  `${JSON.stringify(chineseEcho)} bytes=${Buffer.from(chineseEcho, 'utf8').toString('hex').slice(0, 48)}`)

// Independent D-1 evidence through the legacy code page: a GBK-encoded text file
// printed by `type` must round-trip (not only echo of an ASCII command line).
writeFileSync(join(root, 'gbk.txt'), Buffer.from([0xd6, 0xd0, 0xce, 0xc4, 0x0d, 0x0a]))
result = await terminal({ root, command: 'type gbk.txt' })
check('terminal: GBK text from a legacy tool (type) is decoded, not U+FFFD (D-1 re-verified)',
  stdoutOf(result).includes('中文') && !stdoutOf(result).includes('\uFFFD'),
  `${JSON.stringify(stdoutOf(result))} bytes=${Buffer.from(stdoutOf(result), 'utf8').toString('hex').slice(0, 48)}`)

// Mixed output in one command: shell-builtin GBK bytes and a UTF-8 child process.
result = await terminal({ root, command: 'echo 中文-gbk & node -e "console.log(\'中文-utf8\')"' })
const mixedEncoding = stdoutOf(result)
check('terminal: GBK and UTF-8 output mix in one command (D-1 re-verified)',
  mixedEncoding.includes('中文-gbk') && mixedEncoding.includes('中文-utf8') && !mixedEncoding.includes('\uFFFD'),
  JSON.stringify(mixedEncoding))

result = await terminal({ root, command: 'node -e "process.exit(7)"' })
check('terminal: a non-zero exit code is reported in done.code', doneOf(result)?.code === 7,
  JSON.stringify(doneOf(result) ?? null))

result = await terminal({ root, command: 'node -e "console.error(\'bad news\')"' })
check('terminal: stderr is streamed as its own event kind', stderrOf(result).includes('bad news'),
  JSON.stringify(stderrOf(result)))

result = await terminal({ root, command: 'echo "a & b" | findstr /c:"a & b"' })
check('terminal: quoted metacharacters stay literal and pipes reach cmd', stdoutOf(result).includes('a & b'),
  JSON.stringify(stdoutOf(result)))

result = await terminal({ root, command: 'echo adjacent&&echo pair' })
check('terminal: an unquoted && is shell syntax, not escaped', stdoutOf(result).includes('adjacent') && stdoutOf(result).includes('pair'),
  JSON.stringify(stdoutOf(result)))

/* ---- request validation ------------------------------------------------------ */
const getResponse = await fetch(TERMINAL_URL)
check('terminal: GET is 405 with allow: POST', getResponse.status === 405 && getResponse.headers.get('allow') === 'POST',
  `${getResponse.status} ${getResponse.headers.get('allow')}`)
let invalid = await terminal({ root, command: '   ' })
check('terminal: a blank command is 400 invalid-request', invalid.status === 400 && invalid.json?.error === 'invalid-request',
  `${invalid.status} ${invalid.json?.error}`)
invalid = await terminal({ root, command: 'x'.repeat(4001) })
check('terminal: 4001 characters is 400 invalid-request', invalid.status === 400, `${invalid.status} ${invalid.json?.error}`)
invalid = await terminal({ root, command: `echo ${'x'.repeat(3995)}` })
check('terminal: a 4000-character command is accepted', invalid.status === 200, String(invalid.status))
invalid = await terminal({ root: 'relative/root', command: 'echo x' })
check('terminal: a non-absolute root is 400 invalid-root', invalid.status === 400 && invalid.json?.error === 'invalid-root',
  `${invalid.status} ${invalid.json?.error}`)
invalid = await terminal({ root, cwd: outside, command: 'echo x' })
check('terminal: a cwd outside the root is 403 outside-root', invalid.status === 403 && invalid.json?.error === 'outside-root',
  `${invalid.status} ${invalid.json?.error}`)
invalid = await terminal({ root, cwd: join(root, 'no-such'), command: 'echo x' })
check('terminal: a missing cwd is 400 not-found', invalid.status === 400 && invalid.json?.error === 'not-found',
  `${invalid.status} ${invalid.json?.error}`)
invalid = await terminal({ root, cwd: join(root, 'file.txt'), command: 'echo x' })
check('terminal: a cwd that is a file is 400 not-found', invalid.status === 400 && invalid.json?.error === 'not-found',
  `${invalid.status} ${invalid.json?.error}`)
invalid = await terminal({ root, cwd: 'sub', command: 'echo x' })
check('terminal: a relative cwd is 400 invalid-request', invalid.status === 400 && invalid.json?.error === 'invalid-request',
  `${invalid.status} ${invalid.json?.error}`)

// A rejected request must not run anything: the side effect file stays absent.
const marker = join(root, 'ran.txt')
const sideEffect = `node -e "require('fs').writeFileSync('${marker.replace(/\\/g, '/')}', 'ran')"`
invalid = await terminal({ root, cwd: join(root, 'no-such'), command: sideEffect })
check('terminal: a rejected cwd never executes the command', invalid.status === 400 && !existsSync(marker),
  `${invalid.status} ran=${existsSync(marker)}`)

if (junctionMade) {
  invalid = await terminal({ root, cwd: join(root, 'escape-link'), command: 'echo x' })
  check('terminal: a cwd behind a junction leaving the root is 403', invalid.status === 403 && invalid.json?.error === 'outside-root',
    `${invalid.status} ${invalid.json?.error}`)
} else {
  skipped('terminal: a cwd behind a junction leaving the root is 403', 'junction creation unavailable')
}

/* ---- output volume ----------------------------------------------------------- */
result = await terminal({ root, command: 'node -e "for(let i=0;i<60000;i++)console.log(\'0123456789\'+i)"' })
const bigDone = doneOf(result)
check('terminal: stdout beyond 512 KiB sets done.truncated', bigDone?.truncated === true && bigDone?.code === 0,
  JSON.stringify(bigDone ?? null))

/* ---- concurrency ------------------------------------------------------------- */
const [parallelA, parallelB] = await Promise.all([
  terminal({ root, command: 'node -e "setTimeout(()=>console.log(\'parallel-A\'),300)"' }),
  terminal({ root, command: 'node -e "setTimeout(()=>console.log(\'parallel-B\'),300)"' }),
])
check('terminal: two concurrent streams stay independent',
  stdoutOf(parallelA).includes('parallel-A') && stdoutOf(parallelB).includes('parallel-B')
  && !stdoutOf(parallelA).includes('parallel-B') && !stdoutOf(parallelB).includes('parallel-A'),
  `${JSON.stringify(stdoutOf(parallelA))} / ${JSON.stringify(stdoutOf(parallelB))}`)

/* ---- client disconnect ------------------------------------------------------- */
const pidFile = join(root, 'child.pid')
const controller = new AbortController()
const longCommand = `node -e "require('fs').writeFileSync('${pidFile.replace(/\\/g, '/')}', String(process.pid)); setTimeout(()=>{}, 60000)"`
const longResponse = await fetch(TERMINAL_URL, {
  method: 'POST',
  headers: { 'content-type': 'application/json', origin },
  body: JSON.stringify({ root, command: longCommand }),
  signal: controller.signal,
})
const reader = longResponse.body.getReader()
const firstChunk = await reader.read()
const started = new TextDecoder().decode(firstChunk.value ?? new Uint8Array()).includes('"start"')
let childPid = 0
const deadline = Date.now() + 15000
while (childPid === 0 && Date.now() < deadline) {
  if (existsSync(pidFile)) childPid = Number(readFileSync(pidFile, 'utf8').trim()) || 0
  if (childPid === 0) await new Promise((resolve) => setTimeout(resolve, 100))
}
controller.abort()
const abortAt = Date.now()
await new Promise((resolve) => setTimeout(resolve, 4000))
const childGone = (() => {
  if (childPid <= 0) return false
  try {
    if (process.platform === 'win32') {
      return !execFileSync('tasklist', ['/FI', `PID eq ${childPid}`, '/NH'], { encoding: 'utf8' }).trim().startsWith(String(childPid))
    }
    try { process.kill(childPid, 0); return false } catch { return true }
  } catch { return true }
})()
check('terminal: a client disconnect terminates the child process', started && childPid > 0 && childGone,
  `started=${started} pid=${childPid} gone=${childGone} after=${Date.now() - abortAt}ms`)
const leftover = process.platform === 'win32' && childPid > 0
  ? execFileSync('tasklist', ['/FI', 'IMAGENAME eq node.exe', '/NH'], { encoding: 'utf8' })
  : ''
if (leftover.includes('node.exe')) console.log(`INFO  host node.exe processes still present: ${leftover.trim().split('\n').length}`)

/* ---- privilege boundary (documented behaviour) -------------------------------- */
result = await terminal({ root, command: process.platform === 'win32' ? 'cd .. & cd' : 'cd .. && pwd' })
const parent = stdoutOf(result)
check('terminal: the command itself may leave the workspace root (documented privilege, not a sandbox)', parent.trim().length > 0,
  JSON.stringify(parent))
result = await terminal({ root, command: 'node -e "console.log(process.env.USERPROFILE ?? process.env.HOME ?? \'none\')"' })
check('terminal: the command inherits the Host user environment', stdoutOf(result).trim() !== 'none',
  JSON.stringify(stdoutOf(result).trim()))
check('terminal: terminal.js documents the Host-privilege contract in source comments',
  readFileSync(new URL('../../lib/terminal.js', import.meta.url), 'utf8').includes('with the Host user'),
  'lib/terminal.js comment')

await new Promise((resolve) => server.close(resolve))
const ctxRoutes = routes.size
check('terminal: the mounted loader exposes 23 routes including terminal/stream',
  ctxRoutes === 23 && routes.has('/plugins/dsh-code-editor/terminal/stream'), String(ctxRoutes))

console.log(`\n${pass} PASS / ${fail} FAIL / ${skip} SKIP  (${pass + fail + skip} checks)`)
if (failures.length > 0) console.log(`failing: ${failures.join(' | ')}`)
process.exitCode = fail === 0 ? 0 : 1

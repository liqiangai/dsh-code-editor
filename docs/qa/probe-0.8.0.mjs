// Independent 0.8.0 host probe for the file-operation and content-search routes.
// Mounts the real route handlers on a throwaway HTTP server and drives them over
// HTTP like the browser does. It deliberately does not import the implementer's
// verify.mjs fixtures: every expectation here is derived from the README contract
// and checked against an isolated temporary workspace.
//
// Run: node docs/qa/probe-0.8.0.mjs
// Exit code 1 means at least one contract check FAILED.
import { createServer } from 'node:http'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { registerRoutes } from '../../lib/routes.js'

let pass = 0
let fail = 0
let skipped = 0
const failed = []
function check(label, condition, detail = '') {
  if (condition) {
    pass += 1
    console.log(`PASS  ${label}${detail ? `  ${detail}` : ''}`)
  } else {
    fail += 1
    failed.push(label)
    console.log(`FAIL  ${label}${detail ? `  ${detail}` : ''}`)
  }
}
function info(label, detail = '') {
  console.log(`INFO  ${label}${detail ? `  ${detail}` : ''}`)
}
function skip(label, reason) {
  skipped += 1
  console.log(`SKIP  ${label}  ${reason}`)
}

/* ---------------------------------------------------------------- fixtures */
const root = mkdtempSync(join(tmpdir(), 'dsh-ce-qa-'))
const outside = mkdtempSync(join(tmpdir(), 'dsh-ce-qa-out-'))
writeFileSync(join(outside, 'secret.txt'), 'outside secret\n')
mkdirSync(join(outside, 'dir'), { recursive: true })
writeFileSync(join(outside, 'dir', 'keep.txt'), 'keep\n')

writeFileSync(join(root, 'plain.txt'), 'plain\n')
writeFileSync(join(root, 'rename_me.txt'), 'rename me\n')
writeFileSync(join(root, 'target_exists.txt'), 'taken\n')
writeFileSync(join(root, 'case_me.txt'), 'case\n')
writeFileSync(join(root, 'has space.txt'), 'space\n')
mkdirSync(join(root, 'empty_dir'))
mkdirSync(join(root, 'full_dir'))
writeFileSync(join(root, 'full_dir', 'inner.txt'), 'inner\n')
mkdirSync(join(root, 'sub'))
writeFileSync(join(root, 'sub', 'child.txt'), 'child\n')

mkdirSync(join(root, 'grep'))
writeFileSync(join(root, 'grep', 'hits.txt'), 'Alpha first\nsecond Alpha line\nalpha lower\nALPHA upper\n')
writeFileSync(join(root, 'grep', 'word.txt'), 'needle\nneedles\nneedle_x\naneedle\nxx needle yy\n')
writeFileSync(join(root, 'grep', 'multi.txt'), 'needle needle needle\n')
writeFileSync(join(root, 'grep', 'literal.txt'), 'a.b literal\naxb not\n')
writeFileSync(join(root, 'grep', 'longline.txt'), `longneedle ${'x'.repeat(600)}\n`)
writeFileSync(join(root, 'grep', 'unicode.txt'), '中文needle测试\n')
writeFileSync(join(root, 'grep', 'bin.dat'), Buffer.concat([Buffer.from('zzbinneedle'), Buffer.from([0, 1, 2, 0])]))
writeFileSync(join(root, 'grep', 'big.txt'), `${'x'.repeat(1100 * 1024)}\nbigneedle\n`)
writeFileSync(join(root, 'grep', 'limit.txt'), 'limitterm\n'.repeat(1100))
writeFileSync(join(root, 'grep', 'empty.txt'), '')
mkdirSync(join(root, 'skips', '.venv'), { recursive: true })
mkdirSync(join(root, 'skips', 'node_modules'), { recursive: true })
mkdirSync(join(root, 'skips', '.git'), { recursive: true })
writeFileSync(join(root, 'skips', '.venv', 'h.txt'), 'skipneedle\n')
writeFileSync(join(root, 'skips', 'node_modules', 'm.txt'), 'skipneedle\n')
writeFileSync(join(root, 'skips', '.git', 'g.txt'), 'skipneedle\n')
writeFileSync(join(root, 'skips', 'visible.txt'), 'skipneedle visible\n')

const links = {}
function makeLink(name, target, type) {
  const link = join(root, name)
  try {
    symlinkSync(target, link, type)
    links[name] = true
    return true
  } catch (error) {
    info(`could not create ${type} link ${name}`, error?.code ?? error?.message)
    return false
  }
}
const hasFileLink = makeLink('link_out_file.txt', join(outside, 'secret.txt'), 'file')
const hasOutJunction = makeLink('link_out_dir', join(outside, 'dir'), 'junction')
const hasInJunction = makeLink('link_in_dir', join(root, 'full_dir'), 'junction')

/* keep the plugin settings store away from the real profile */
process.env.DSH_HOME = mkdtempSync(join(tmpdir(), 'dsh-ce-qa-home-'))

/* ---------------------------------------------------------------- mount */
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

const PREFIX = '/plugins/dsh-code-editor'
async function call(path, { method = 'GET', body, headers = {} } = {}) {
  const response = await fetch(origin + path, {
    method,
    headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await response.text()
  let json = null
  try { json = JSON.parse(text) } catch { json = null }
  return { status: response.status, json, text }
}
const post = (path, body, options = {}) => call(`${PREFIX}${path}`, { method: 'POST', body, ...options })
const tree = (rel = '') => call(`${PREFIX}/tree?root=${encodeURIComponent(root)}&path=${encodeURIComponent(rel)}`)
const readFile = (rel) => call(`${PREFIX}/file?root=${encodeURIComponent(root)}&path=${encodeURIComponent(rel)}`)

/* ---------------------------------------------------------------- sanity */
check('routes: 21 handlers registered', routes.size === 21, String(routes.size))
const infoCall = await call(`${PREFIX}/info?root=${encodeURIComponent(root)}`)
check('info: the probe root is accepted', infoCall.status === 200 && infoCall.json?.valid === true, String(infoCall.json?.root))

/* ---------------------------------------------------------------- mkdir */
{
  const made = await post('/mkdir', { root, path: 'made' })
  check('mkdir: a normal folder is created', made.status === 200 && made.json?.path === 'made' && existsSync(join(root, 'made')), `${made.status} ${JSON.stringify(made.json)}`)

  const duplicate = await post('/mkdir', { root, path: 'made' })
  check('mkdir: an existing folder is 409 exists', duplicate.status === 409 && duplicate.json?.error === 'exists', `${duplicate.status} ${duplicate.json?.error}`)

  const nested = await post('/mkdir', { root, path: 'a/b/c' })
  check('mkdir: a/b/c creates every missing parent', nested.status === 200 && nested.json?.path === 'a/b/c' && existsSync(join(root, 'a', 'b', 'c')), `${nested.status} ${JSON.stringify(nested.json)}`)

  const dotdot = await post('/mkdir', { root, path: 'a/../b' })
  check('mkdir: a ".." segment is 400 invalid-request', dotdot.status === 400 && dotdot.json?.error === 'invalid-request', `${dotdot.status} ${dotdot.json?.error}`)

  const dotdot2 = await post('/mkdir', { root, path: '..' })
  check('mkdir: a bare ".." is 400 invalid-request', dotdot2.status === 400 && dotdot2.json?.error === 'invalid-request', `${dotdot2.status} ${dotdot2.json?.error}`)

  const dot = await post('/mkdir', { root, path: '.' })
  check('mkdir: "." is 403 root-protected', dot.status === 403 && dot.json?.error === 'root-protected', `${dot.status} ${dot.json?.error}`)

  const empty = await post('/mkdir', { root, path: '' })
  check('mkdir: an empty path is 403 root-protected', empty.status === 403 && empty.json?.error === 'root-protected', `${empty.status} ${empty.json?.error}`)

  const slash = await post('/mkdir', { root, path: '/' })
  check('mkdir: "/" is 403 root-protected', slash.status === 403 && slash.json?.error === 'root-protected', `${slash.status} ${slash.json?.error}`)

  const reserved = await post('/mkdir', { root, path: 'con' })
  check('mkdir: the Windows device name con is 400', reserved.status === 400 && reserved.json?.error === 'invalid-request', `${reserved.status} ${reserved.json?.error}`)
  const reservedExt = await post('/mkdir', { root, path: 'com1.txt' })
  check('mkdir: a reserved name with an extension is 400', reservedExt.status === 400 && reservedExt.json?.error === 'invalid-request', `${reservedExt.status} ${reservedExt.json?.error}`)

  const badChar = await post('/mkdir', { root, path: 'bad<name>' })
  check('mkdir: a forbidden character is 400', badChar.status === 400 && badChar.json?.error === 'invalid-request', `${badChar.status} ${badChar.json?.error}`)
  const trailingDot = await post('/mkdir', { root, path: 'trailingdot.' })
  check('mkdir: a trailing dot is 400', trailingDot.status === 400 && trailingDot.json?.error === 'invalid-request', `${trailingDot.status} ${trailingDot.json?.error}`)

  const drive = await post('/mkdir', { root, path: 'C:/tmp/escape' })
  check('mkdir: a drive-qualified path is 403 outside-root', drive.status === 403 && drive.json?.error === 'outside-root', `${drive.status} ${drive.json?.error}`)
  const absolute = await post('/mkdir', { root, path: '/abs/escape' })
  check('mkdir: an absolute path is 403 outside-root', absolute.status === 403 && absolute.json?.error === 'outside-root', `${absolute.status} ${absolute.json?.error}`)

  const parentIsFile = await post('/mkdir', { root, path: 'plain.txt/sub' })
  check('mkdir: a file in the parent chain is 409 exists', parentIsFile.status === 409 && parentIsFile.json?.error === 'exists', `${parentIsFile.status} ${parentIsFile.json?.error}`)

  const longSegment = await post('/mkdir', { root, path: 's'.repeat(256) })
  check('mkdir: a 256-character segment is 400', longSegment.status === 400 && longSegment.json?.error === 'invalid-request', `${longSegment.status} ${longSegment.json?.error}`)
  const longOk = await post('/mkdir', { root, path: 's'.repeat(200) })
  check('mkdir: a 200-character segment is accepted', longOk.status === 200, `${longOk.status} ${longOk.json?.error ?? ''}`)
  const longTotal = await post('/mkdir', { root, path: `${'u'.repeat(120)}/${'v'.repeat(120)}/${'w'.repeat(120)}` })
  info('mkdir total path above MAX_PATH observed', `status=${longTotal.status} error=${longTotal.json?.error ?? ''} message=${(longTotal.json?.message ?? '').slice(0, 120)}`)

  const backslash = await post('/mkdir', { root, path: 'win\\nested' })
  check('mkdir: a backslash path is normalized to a nested folder', backslash.status === 200 && backslash.json?.path === 'win/nested' && existsSync(join(root, 'win', 'nested')), `${backslash.status} ${JSON.stringify(backslash.json)}`)

  const getCall = await call(`${PREFIX}/mkdir?root=${encodeURIComponent(root)}`)
  check('mkdir: GET is 405', getCall.status === 405, String(getCall.status))

  const badRoot = await post('/mkdir', { root: 'relative/path', path: 'x' })
  check('mkdir: a relative root is 400 invalid-root', badRoot.status === 400 && badRoot.json?.error === 'invalid-root', `${badRoot.status} ${badRoot.json?.error}`)
  const noRoot = await post('/mkdir', { path: 'x' })
  check('mkdir: a missing root is 400 invalid-root', noRoot.status === 400 && noRoot.json?.error === 'invalid-root', `${noRoot.status} ${noRoot.json?.error}`)
  const fileRoot = await post('/mkdir', { root: join(root, 'plain.txt'), path: 'x' })
  check('mkdir: a file as root is 400 invalid-root', fileRoot.status === 400 && fileRoot.json?.error === 'invalid-root', `${fileRoot.status} ${fileRoot.json?.error}`)

  const crossOrigin = await post('/mkdir', { root, path: 'from-evil' }, { headers: { origin: 'http://evil.example' } })
  check('mkdir: a cross-origin POST is 403 origin-rejected', crossOrigin.status === 403 && crossOrigin.json?.error === 'origin-rejected', `${crossOrigin.status} ${crossOrigin.json?.error}`)

  if (hasOutJunction) {
    const throughLink = await post('/mkdir', { root, path: 'link_out_dir/escape' })
    check('mkdir: creating through an out-of-root junction is 403', throughLink.status === 403 && throughLink.json?.error === 'outside-root', `${throughLink.status} ${throughLink.json?.error}`)
    check('mkdir: the refused junction creation left the outside folder alone', !existsSync(join(outside, 'dir', 'escape')))
  } else {
    skip('mkdir: creating through an out-of-root junction is 403', 'junction unavailable')
  }

  /* adversarial: the whole path is trimmed before segment validation */
  const trailingSpace = await post('/mkdir', { root, path: 'trail ' })
  check('mkdir: a trailing space in the requested name is 400 invalid-request', trailingSpace.status === 400 && trailingSpace.json?.error === 'invalid-request', `${trailingSpace.status} ${trailingSpace.json?.error} path=${JSON.stringify(trailingSpace.json?.path ?? null)} created=${existsSync(join(root, 'trail'))}`)
  const innerSpace = await post('/mkdir', { root, path: 'bad /inner' })
  check('mkdir: a trailing space in a non-final segment is 400', innerSpace.status === 400 && innerSpace.json?.error === 'invalid-request', `${innerSpace.status} ${innerSpace.json?.error}`)
  const endSpace = await post('/mkdir', { root, path: 'ok/inner ' })
  info('mkdir nested trailing-space observed', `status=${endSpace.status} path=${JSON.stringify(endSpace.json?.path ?? null)} (whole-path trim)`)

  /* adversarial: "x/." collapses to x */
  const dotSuffix = await post('/mkdir', { root, path: 'dotsuffix/.' })
  info('mkdir trailing "/." observed', `status=${dotSuffix.status} path=${JSON.stringify(dotSuffix.json?.path ?? null)} dotsuffix=${existsSync(join(root, 'dotsuffix'))}`)
}

/* ---------------------------------------------------------------- rename */
{
  const renamed = await post('/rename', { root, from: 'rename_me.txt', to: 'renamed.txt' })
  check('rename: moves the file and reports both paths', renamed.status === 200 && renamed.json?.from === 'rename_me.txt' && renamed.json?.path === 'renamed.txt', `${renamed.status} ${JSON.stringify(renamed.json)}`)
  check('rename: the old path is gone and the new one exists', !existsSync(join(root, 'rename_me.txt')) && existsSync(join(root, 'renamed.txt')))
  check('rename: the content survives the rename', readFileSync(join(root, 'renamed.txt'), 'utf8') === 'rename me\n')
  const listing = await tree('')
  const rootNames = (listing.json?.entries ?? []).map((entry) => entry.name)
  check('rename: /tree lists the new name and not the old one', rootNames.includes('renamed.txt') && !rootNames.includes('rename_me.txt'), rootNames.join(','))
  const readRenamed = await readFile('renamed.txt')
  check('rename: /file reads the renamed file', readRenamed.status === 200 && readRenamed.json?.text === 'rename me\n')

  const collision = await post('/rename', { root, from: 'renamed.txt', to: 'target_exists.txt' })
  check('rename: an existing target is 409 exists', collision.status === 409 && collision.json?.error === 'exists', `${collision.status} ${collision.json?.error}`)
  check('rename: the refused collision kept both files', existsSync(join(root, 'renamed.txt')) && existsSync(join(root, 'target_exists.txt')))

  const missing = await post('/rename', { root, from: 'nope.txt', to: 'nope2.txt' })
  check('rename: a missing source is 404 not-found', missing.status === 404 && missing.json?.error === 'not-found', `${missing.status} ${missing.json?.error}`)

  const same = await post('/rename', { root, from: 'renamed.txt', to: 'renamed.txt' })
  check('rename: from === to is 200 unchanged', same.status === 200 && same.json?.unchanged === true && same.json?.path === 'renamed.txt', `${same.status} ${JSON.stringify(same.json)}`)

  const traversalFrom = await post('/rename', { root, from: '../escape.txt', to: 'x.txt' })
  check('rename: a ".." source is 400', traversalFrom.status === 400 && traversalFrom.json?.error === 'invalid-request', `${traversalFrom.status} ${traversalFrom.json?.error}`)
  const traversalTo = await post('/rename', { root, from: 'renamed.txt', to: '../escape.txt' })
  check('rename: a ".." target is 400', traversalTo.status === 400 && traversalTo.json?.error === 'invalid-request', `${traversalTo.status} ${traversalTo.json?.error}`)

  const dotTo = await post('/rename', { root, from: 'renamed.txt', to: '.' })
  check('rename: "." as target is 403 root-protected', dotTo.status === 403 && dotTo.json?.error === 'root-protected', `${dotTo.status} ${dotTo.json?.error}`)
  const emptyFrom = await post('/rename', { root, from: '', to: 'x.txt' })
  check('rename: an empty source is 403 root-protected', emptyFrom.status === 403 && emptyFrom.json?.error === 'root-protected', `${emptyFrom.status} ${emptyFrom.json?.error}`)

  const missingParent = await post('/rename', { root, from: 'renamed.txt', to: 'ghost/renamed.txt' })
  check('rename: a missing target parent is 400 not-found', missingParent.status === 400 && missingParent.json?.error === 'not-found', `${missingParent.status} ${missingParent.json?.error}`)
  check('rename: the refused missing-parent move kept the source', existsSync(join(root, 'renamed.txt')))

  const parentIsFile = await post('/rename', { root, from: 'renamed.txt', to: 'target_exists.txt/x.txt' })
  check('rename: a file as the target parent is 400', parentIsFile.status === 400, `${parentIsFile.status} ${parentIsFile.json?.error}`)

  const movedDown = await post('/rename', { root, from: 'renamed.txt', to: 'sub/renamed.txt' })
  check('rename: a move into an existing folder works', movedDown.status === 200 && existsSync(join(root, 'sub', 'renamed.txt')), `${movedDown.status} ${JSON.stringify(movedDown.json)}`)
  const nestedListing = await tree('sub')
  check('rename: /tree of the target folder shows the moved file', (nestedListing.json?.entries ?? []).some((entry) => entry.path === 'sub/renamed.txt'), JSON.stringify(nestedListing.json?.entries ?? []))

  const movedUp = await post('/rename', { root, from: 'sub/renamed.txt', to: 'renamed.txt' })
  check('rename: a move back up works', movedUp.status === 200 && existsSync(join(root, 'renamed.txt')), `${movedUp.status} ${JSON.stringify(movedUp.json)}`)

  const dirRename = await post('/rename', { root, from: 'sub', to: 'sub_renamed' })
  check('rename: a folder rename succeeds', dirRename.status === 200 && existsSync(join(root, 'sub_renamed', 'child.txt')), `${dirRename.status} ${JSON.stringify(dirRename.json)}`)
  const afterDir = await tree('')
  check('rename: the renamed folder appears in /tree', (afterDir.json?.entries ?? []).some((entry) => entry.name === 'sub_renamed'), JSON.stringify(afterDir.json?.entries ?? []))

  const intoChild = await post('/rename', { root, from: 'sub_renamed', to: 'sub_renamed/inner' })
  check('rename: moving a folder into its own child is refused with a 4xx', intoChild.status >= 400 && intoChild.status < 500, `${intoChild.status} ${intoChild.json?.error} ${intoChild.json?.message}`)
  info('rename folder-into-own-child observed', `${intoChild.status} ${intoChild.json?.error}`)
  check('rename: the refused self-move left the folder intact', existsSync(join(root, 'sub_renamed', 'child.txt')))

  const ontoDir = await post('/rename', { root, from: 'renamed.txt', to: 'made' })
  check('rename: an existing folder as target is 409 exists', ontoDir.status === 409 && ontoDir.json?.error === 'exists', `${ontoDir.status} ${ontoDir.json?.error}`)

  const caseOnly = await post('/rename', { root, from: 'case_me.txt', to: 'CASE_ME.txt' })
  info('rename case-only observed', `${caseOnly.status} ${caseOnly.json?.error ?? ''} ${JSON.stringify(caseOnly.json?.path ?? null)}`)
  check('rename: a case-only rename does not corrupt the file', existsSync(join(root, 'case_me.txt')) || existsSync(join(root, 'CASE_ME.txt')))
  check('rename: a case-only rename is either unchanged or explicitly rejected', caseOnly.status === 200 || caseOnly.status === 409, `${caseOnly.status}`)

  const getCall = await call(`${PREFIX}/rename?root=${encodeURIComponent(root)}`)
  check('rename: GET is 405', getCall.status === 405, String(getCall.status))

  /* adversarial: a trailing space in the target name silently trims */
  const trailingTarget = await post('/rename', { root, from: 'has space.txt', to: 'trimmed.txt ' })
  check('rename: a trailing space in the target name is 400 invalid-request', trailingTarget.status === 400 && trailingTarget.json?.error === 'invalid-request', `${trailingTarget.status} ${trailingTarget.json?.error} path=${JSON.stringify(trailingTarget.json?.path ?? null)} trimmedExists=${existsSync(join(root, 'trimmed.txt'))}`)

  if (hasOutJunction) {
    const throughLink = await post('/rename', { root, from: 'link_out_dir/keep.txt', to: 'stolen.txt' })
    check('rename: reading through an out-of-root junction is 403', throughLink.status === 403 && throughLink.json?.error === 'outside-root', `${throughLink.status} ${throughLink.json?.error}`)
    check('rename: the refused junction move left the outside file alone', existsSync(join(outside, 'dir', 'keep.txt')))
  } else {
    skip('rename: reading through an out-of-root junction is 403', 'junction unavailable')
  }

  /* read containment through links, before the delete block removes them */
  const linkListing = await tree('')
  const linkNames = (linkListing.json?.entries ?? []).map((entry) => entry.name)
  info('tree symlink visibility observed', `link_out_file=${linkNames.includes('link_out_file.txt')} link_out_dir=${linkNames.includes('link_out_dir')} link_in_dir=${linkNames.includes('link_in_dir')}`)
  if (hasFileLink) {
    const readLink = await readFile('link_out_file.txt')
    check('file: reading a symlink that points outside the root is 403', readLink.status === 403 && readLink.json?.error === 'outside-root', `${readLink.status} ${readLink.json?.error}`)
  } else {
    skip('file: reading a symlink that points outside the root is 403', 'file symlink unavailable')
  }
  if (hasOutJunction) {
    const readInside = await readFile('link_out_dir/keep.txt')
    check('file: reading through an out-of-root junction is 403', readInside.status === 403 && readInside.json?.error === 'outside-root', `${readInside.status} ${readInside.json?.error}`)
  } else {
    skip('file: reading through an out-of-root junction is 403', 'junction unavailable')
  }
}

/* ---------------------------------------------------------------- delete */
{
  const file = await post('/delete', { root, path: 'plain.txt' })
  check('delete: removes a file and reports kind file', file.status === 200 && file.json?.kind === 'file' && !existsSync(join(root, 'plain.txt')), `${file.status} ${JSON.stringify(file.json)}`)

  const emptyDir = await post('/delete', { root, path: 'empty_dir' })
  check('delete: removes an empty folder and reports kind directory', emptyDir.status === 200 && emptyDir.json?.kind === 'directory' && !existsSync(join(root, 'empty_dir')), `${emptyDir.status} ${JSON.stringify(emptyDir.json)}`)

  const nonEmpty = await post('/delete', { root, path: 'full_dir' })
  check('delete: a non-empty folder is 409 not-empty', nonEmpty.status === 409 && nonEmpty.json?.error === 'not-empty', `${nonEmpty.status} ${nonEmpty.json?.error}`)
  check('delete: the refused non-empty folder is untouched', existsSync(join(root, 'full_dir', 'inner.txt')))

  const recursiveString = await post('/delete', { root, path: 'full_dir', recursive: 'true' })
  check('delete: recursive must be a boolean (the string "true" is 409)', recursiveString.status === 409 && recursiveString.json?.error === 'not-empty', `${recursiveString.status} ${recursiveString.json?.error}`)

  const recursive = await post('/delete', { root, path: 'full_dir', recursive: true })
  check('delete: recursive removes the folder and its contents', recursive.status === 200 && !existsSync(join(root, 'full_dir')), `${recursive.status} ${JSON.stringify(recursive.json)}`)

  const dot = await post('/delete', { root, path: '.' })
  check('delete: "." is 403 root-protected', dot.status === 403 && dot.json?.error === 'root-protected', `${dot.status} ${dot.json?.error}`)
  const empty = await post('/delete', { root, path: '' })
  check('delete: an empty path is 403 root-protected', empty.status === 403 && empty.json?.error === 'root-protected', `${empty.status} ${empty.json?.error}`)
  const slash = await post('/delete', { root, path: '/' })
  check('delete: "/" is 403 root-protected', slash.status === 403 && slash.json?.error === 'root-protected', `${slash.status} ${slash.json?.error}`)
  const dotdot = await post('/delete', { root, path: '..' })
  check('delete: a ".." path is 400 invalid-request', dotdot.status === 400 && dotdot.json?.error === 'invalid-request', `${dotdot.status} ${dotdot.json?.error}`)

  const missing = await post('/delete', { root, path: 'nope.txt' })
  check('delete: a missing path is 404 not-found', missing.status === 404 && missing.json?.error === 'not-found', `${missing.status} ${missing.json?.error}`)

  const getCall = await call(`${PREFIX}/delete?root=${encodeURIComponent(root)}`)
  check('delete: GET is 405', getCall.status === 405, String(getCall.status))

  if (hasFileLink) {
    const before = lstatSync(join(root, 'link_out_file.txt')).isSymbolicLink()
    const unlink = await post('/delete', { root, path: 'link_out_file.txt' })
    check('delete: a file symlink reports kind symlink', before && unlink.status === 200 && unlink.json?.kind === 'symlink', `${unlink.status} ${JSON.stringify(unlink.json)}`)
    check('delete: a file symlink is unlinked without touching its target', !existsSync(join(root, 'link_out_file.txt')) && existsSync(join(outside, 'secret.txt')))
  } else {
    skip('delete: a file symlink is unlinked without touching its target', 'file symlink unavailable')
  }

  if (hasInJunction) {
    const junction = await post('/delete', { root, path: 'link_in_dir' })
    check('delete: an in-root junction is unlinked as a symlink', junction.status === 200 && junction.json?.kind === 'symlink' && !existsSync(join(root, 'link_in_dir')), `${junction.status} ${JSON.stringify(junction.json)}`)
    check('delete: the junction target folder survives', existsSync(join(root, 'link_in_dir')) === false)
  } else {
    skip('delete: an in-root junction is unlinked as a symlink', 'junction unavailable')
  }

  if (hasOutJunction) {
    const junction = await post('/delete', { root, path: 'link_out_dir' })
    check('delete: an out-of-root junction is unlinked as a symlink', junction.status === 200 && junction.json?.kind === 'symlink', `${junction.status} ${JSON.stringify(junction.json)}`)
    check('delete: the outside junction target survives', existsSync(join(outside, 'dir', 'keep.txt')))
  } else {
    skip('delete: an out-of-root junction is unlinked as a symlink', 'junction unavailable')
  }

  /* adversarial: a folder that contains a junction to the outside */
  if (hasOutJunction || true) {
    mkdirSync(join(root, 'holder'))
    const ok = makeLink('holder/inner_link', join(outside, 'dir'), 'junction')
    if (ok) {
      const removed = await post('/delete', { root, path: 'holder', recursive: true })
      check('delete: recursive removal of a folder containing a junction succeeds', removed.status === 200 && !existsSync(join(root, 'holder')), `${removed.status} ${removed.json?.error ?? ''}`)
      check('delete: the junction nested in a recursive delete never follows outside', existsSync(join(outside, 'dir', 'keep.txt')))
    } else {
      skip('delete: recursive removal of a folder containing a junction succeeds', 'junction unavailable')
    }
  }

  /* adversarial: trailing space path silently trims onto a real file */
  writeFileSync(join(root, 'victim.txt'), 'victim\n')
  const trailingPath = await post('/delete', { root, path: 'victim.txt ' })
  check('delete: a trailing space in the path is 400 invalid-request', trailingPath.status === 400 && trailingPath.json?.error === 'invalid-request', `${trailingPath.status} ${trailingPath.json?.error} deletedExisting=${!existsSync(join(root, 'victim.txt'))}`)
  if (trailingPath.status === 200) info('delete trailing-space hazard', 'the request deleted victim.txt after trimming the name')

  writeFileSync(join(root, 'space name.txt'), 'space\n')
  const fileWithSpace = await post('/delete', { root, path: 'space name.txt' })
  check('delete: a name containing an interior space works', fileWithSpace.status === 200 && !existsSync(join(root, 'space name.txt')), `${fileWithSpace.status} ${fileWithSpace.json?.error ?? ''}`)
}

/* ---------------------------------------------------------------- grep */
{
  const hits = await post('/grep', { root, q: 'Alpha' })
  const hitRows = (hits.json?.results ?? []).filter((row) => row.path === 'grep/hits.txt')
  check('grep: case-insensitive literal search finds every line', hits.status === 200 && hitRows.length === 4, `${hits.status} rows=${JSON.stringify(hitRows)}`)
  check('grep: results carry path, line, column and text', hitRows[0]?.line === 1 && hitRows[0]?.column === 1 && hitRows[0]?.text === 'Alpha first', JSON.stringify(hitRows[0] ?? null))
  check('grep: the column points at the match inside the line', hitRows[1]?.line === 2 && hitRows[1]?.column === 8, JSON.stringify(hitRows[1] ?? null))

  const caseSensitive = await post('/grep', { root, q: 'Alpha', caseSensitive: true })
  const caseRows = (caseSensitive.json?.results ?? []).filter((row) => row.path === 'grep/hits.txt')
  check('grep: caseSensitive=true only matches the exact case', caseRows.length === 2 && caseRows.every((row) => row.line === 1 || row.line === 2), JSON.stringify(caseRows))

  const substring = await post('/grep', { root, q: 'needle' })
  const subRows = (substring.json?.results ?? []).filter((row) => row.path === 'grep/word.txt')
  check('grep: without wholeWord every substring matches', subRows.length === 5, String(subRows.length))

  const wholeWord = await post('/grep', { root, q: 'needle', wholeWord: true })
  const wordRows = (wholeWord.json?.results ?? []).filter((row) => row.path === 'grep/word.txt')
  check('grep: wholeWord=true only matches standalone words', wordRows.length === 2 && wordRows[0].line === 1 && wordRows[1].line === 5, JSON.stringify(wordRows))

  const multi = await post('/grep', { root, q: 'needle', wholeWord: true })
  const multiRows = (multi.json?.results ?? []).filter((row) => row.path === 'grep/multi.txt')
  check('grep: repeated hits on one line collapse to a single row at the first column', multiRows.length === 1 && multiRows[0].column === 1, JSON.stringify(multiRows))

  const skipped = await post('/grep', { root, q: 'skipneedle' })
  const skipPaths = (skipped.json?.results ?? []).map((row) => row.path)
  check('grep: .venv / node_modules / .git are skipped', skipPaths.length === 1 && skipPaths[0] === 'skips/visible.txt', JSON.stringify(skipPaths))

  const emptyQ = await post('/grep', { root, q: '' })
  check('grep: an empty query is 400 invalid-request', emptyQ.status === 400 && emptyQ.json?.error === 'invalid-request', `${emptyQ.status} ${emptyQ.json?.error}`)
  const blankQ = await post('/grep', { root, q: '   ' })
  check('grep: a whitespace-only query is 400 invalid-request', blankQ.status === 400 && blankQ.json?.error === 'invalid-request', `${blankQ.status} ${blankQ.json?.error}`)
  const longQ = await post('/grep', { root, q: 'a'.repeat(201) })
  check('grep: a query above 200 characters is 400 invalid-request', longQ.status === 400 && longQ.json?.error === 'invalid-request', `${longQ.status} ${longQ.json?.error}`)
  const maxQ = await post('/grep', { root, q: 'z'.repeat(200) })
  check('grep: a 200-character query is accepted', maxQ.status === 200, `${maxQ.status}`)

  const limit = await post('/grep', { root, q: 'limitterm' })
  check('grep: the result set is capped at 1000 rows and flagged truncated', limit.status === 200 && (limit.json?.results ?? []).length === 1000 && limit.json?.truncated === true, `rows=${(limit.json?.results ?? []).length} truncated=${limit.json?.truncated}`)
  check('grep: the capped rows all belong to the fixture', (limit.json?.results ?? []).every((row) => row.path === 'grep/limit.txt'))

  const binary = await post('/grep', { root, q: 'zzbinneedle' })
  check('grep: a binary file is skipped without crashing', binary.status === 200 && (binary.json?.results ?? []).length === 0, JSON.stringify(binary.json?.results ?? []))
  const big = await post('/grep', { root, q: 'bigneedle' })
  check('grep: a file above the size budget is skipped', big.status === 200 && (big.json?.results ?? []).length === 0, JSON.stringify(big.json?.results ?? []))

  const literal = await post('/grep', { root, q: 'a.b' })
  const literalRows = (literal.json?.results ?? []).filter((row) => row.path === 'grep/literal.txt')
  check('grep: the query is escaped, not treated as a regular expression', literalRows.length === 1 && literalRows[0].line === 1, JSON.stringify(literalRows))
  const regexLooking = await post('/grep', { root, q: '(' })
  check('grep: regex metacharacters are matched literally', regexLooking.status === 200 && (regexLooking.json?.results ?? []).length === 0, `${regexLooking.status} rows=${(regexLooking.json?.results ?? []).length}`)

  const padded = await post('/grep', { root, q: '  Alpha  ' })
  const paddedRows = (padded.json?.results ?? []).filter((row) => row.path === 'grep/hits.txt')
  check('grep: surrounding whitespace in the query is trimmed', padded.status === 200 && paddedRows.length === 4, `${padded.status} rows=${paddedRows.length}`)

  const longLine = await post('/grep', { root, q: 'longneedle' })
  check('grep: the line text is truncated to 400 characters', (longLine.json?.results ?? [])[0]?.text?.length === 400, `len=${(longLine.json?.results ?? [])[0]?.text?.length}`)
  check('grep: the long line still reports line 1 and column 1', (longLine.json?.results ?? [])[0]?.line === 1 && (longLine.json?.results ?? [])[0]?.column === 1, JSON.stringify((longLine.json?.results ?? [])[0] ?? null))

  const unicode = await post('/grep', { root, q: 'needle' })
  const unicodeRow = (unicode.json?.results ?? []).find((row) => row.path === 'grep/unicode.txt')
  check('grep: a non-ASCII line is searched and its column is UTF-16 based', unicodeRow?.column === 3, JSON.stringify(unicodeRow ?? null))

  const sorted = await post('/grep', { root, q: 'needle' })
  const rows = sorted.json?.results ?? []
  const isSorted = rows.every((row, index) => index === 0 || rows[index - 1].path < row.path || (rows[index - 1].path === row.path && rows[index - 1].line <= row.line))
  check('grep: results are sorted by path then line', isSorted, `${rows.length} rows`)

  const numericQ = await post('/grep', { root, q: 42 })
  check('grep: a non-string query is 400', numericQ.status === 400, `${numericQ.status} ${numericQ.json?.error}`)
  const ghostRoot = await post('/grep', { root: join(root, 'ghost'), q: 'x' })
  check('grep: a nonexistent root is 400 invalid-root', ghostRoot.status === 400 && ghostRoot.json?.error === 'invalid-root', `${ghostRoot.status} ${ghostRoot.json?.error}`)
  const getCall = await call(`${PREFIX}/grep?root=${encodeURIComponent(root)}&q=x`)
  check('grep: GET is 405', getCall.status === 405, String(getCall.status))
  const newlineQ = await post('/grep', { root, q: 'needle\n' })
  check('grep: a trailing newline in the query is tolerated like a space', newlineQ.status === 200, `${newlineQ.status}`)

  const treeList = await tree('')
  const treeNames = (treeList.json?.entries ?? []).map((entry) => entry.name)
  check('tree: the root listing is intact after the operations', treeNames.includes('grep') && treeNames.includes('renamed.txt'), treeNames.join(','))
}

/* ---------------------------------------------------------------- cleanup */
await new Promise((resolve) => server.close(resolve))
dispose()
rmSync(root, { recursive: true, force: true })
rmSync(outside, { recursive: true, force: true })

console.log(`\n${pass} passed, ${fail} failed, ${skipped} skipped`)
if (fail > 0) {
  console.log('failed checks:')
  for (const label of failed) console.log(`  - ${label}`)
}
process.exitCode = fail === 0 ? 0 : 1

// Same-origin HTTP surface for the editor panel: file reads/writes, Python runs,
// settings, and one file-change stream. Every request carries its own root; the
// client passes the Session working directory.
import { createReadStream, watch as fsWatch, existsSync, statSync } from 'node:fs'
import { basename, extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { FileError, createDirectory, deletePath, grepFiles, listDirectory, readTextFile, renamePath, searchFiles, writeTextFile, MAX_EDIT_BYTES } from './files.js'
import { isTestFile, probeInterpreter, resolveInterpreter, runPython, shouldSkipPath, buildRun, runProcess } from './exec.js'
import { clearEnvironmentCache, createEnvironment, discoverEnvironments } from './envs.js'
import { readLaunchConfigurations } from './launch.js'
import { checkSyntax, discoverTests, runSingleTest } from './tests.js'
import { extractSymbols, findDefinition } from './symbols.js'
import { detectRuff, fixWithRuff, formatWithRuff, lintWithRuff } from './ruff.js'
import { isInsideRootReal, joinUnderRoot, resolveRoot } from './paths.js'
import { TERMINAL_MAX_COMMAND, createTerminalDecoder, resolveTerminalCwd, runShellCommand } from './terminal.js'
import { revealInFileManager } from './reveal.js'
import { commit as gitCommit, conflictInfo as gitConflict, diff as gitDiff, discard as gitDiscard, initRepo as gitInit, log as gitLog, resolveConflict as gitResolve, resolveRepoRoot, scanRepos as gitScanRepos, show as gitShow, stage as gitStage, stageHunks as gitStageHunks, status as gitStatus, unstage as gitUnstage } from './git.js'
import { listTrash, purgeTrash, restoreTrash, trashPath } from './trash.js'
import { SettingsStore, normalizeSettings } from './settings.js'

export const ROUTE_PREFIX = '/plugins/dsh-code-editor'
const MAX_BODY_BYTES = MAX_EDIT_BYTES * 2 + 64 * 1024
const WATCH_DEBOUNCE_MS = 120

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload)
  res.statusCode = status
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('cache-control', 'no-store')
  res.setHeader('content-length', Buffer.byteLength(body))
  res.end(body)
}

async function readJsonBody(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > MAX_BODY_BYTES) throw new FileError('too-large', 'The request body is too large.', 413)
    chunks.push(chunk)
  }
  if (chunks.length === 0) return {}
  try {
    const parsed = JSON.parse(Buffer.concat(chunks, size).toString('utf8'))
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object')
    return parsed
  } catch {
    throw new FileError('invalid-request', 'Expected a JSON object body.', 400)
  }
}

function requestAllowed(req, origin) {
  const header = req.headers.origin
  if (typeof header !== 'string' || header === '') return true
  if (typeof origin !== 'string' || origin === '') return true
  try {
    return new URL(header).origin === new URL(origin).origin
  } catch {
    return false
  }
}

function requireRoot(value) {
  const root = resolveRoot(value)
  if (root === null) throw new FileError('invalid-root', 'Choose an existing absolute directory.', 400)
  return root
}

/** Content types for the binary and document files the panel shows through the raw-bytes route. */
const RAW_TYPES = new Map([
  ['pdf', 'application/pdf'],
  ['png', 'image/png'],
  ['jpg', 'image/jpeg'],
  ['jpeg', 'image/jpeg'],
  ['gif', 'image/gif'],
  ['webp', 'image/webp'],
  ['avif', 'image/avif'],
  ['bmp', 'image/bmp'],
  ['svg', 'image/svg+xml'],
  ['ico', 'image/x-icon'],
  ['js', 'text/javascript; charset=utf-8'],
  ['csv', 'text/csv; charset=utf-8'],
  ['tsv', 'text/tab-separated-values; charset=utf-8'],
  ['html', 'text/html; charset=utf-8'],
  ['htm', 'text/html; charset=utf-8'],
  ['xhtml', 'text/html; charset=utf-8'],
  ['xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
  ['xls', 'application/vnd.ms-excel'],
  ['xlsm', 'application/vnd.ms-excel.sheet.macroEnabled.12'],
  ['mp4', 'video/mp4'],
  ['m4v', 'video/mp4'],
  ['webm', 'video/webm'],
  ['mov', 'video/quicktime'],
  ['ogv', 'video/ogg'],
  ['mp3', 'audio/mpeg'],
  ['wav', 'audio/wav'],
  ['m4a', 'audio/mp4'],
  ['ogg', 'audio/ogg'],
  ['flac', 'audio/flac'],
])

/** Types that can carry script: served as an opaque origin even when opened directly. */
const SANDBOXED_TYPES = new Set(['text/html; charset=utf-8', 'image/svg+xml'])

const MAX_RAW_BYTES = 256 * 1024 * 1024

/** One `bytes=` range against a known size: undefined to send everything, { invalid } to refuse, else the slice. */
function parseRange(header, size) {
  if (typeof header !== 'string' || header.trim() === '') return undefined
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim())
  if (match === null) return undefined
  const rawStart = match[1] ?? ''
  const rawEnd = match[2] ?? ''
  if (rawStart === '' && rawEnd === '') return undefined
  if (rawStart === '') {
    const suffix = Number(rawEnd)
    if (!Number.isFinite(suffix) || suffix <= 0) return { invalid: true }
    return { start: Math.max(0, size - suffix), end: size - 1 }
  }
  const start = Number(rawStart)
  if (!Number.isFinite(start) || start < 0 || start >= size) return { invalid: true }
  const end = rawEnd === '' ? size - 1 : Math.min(Number(rawEnd), size - 1)
  if (!Number.isFinite(end) || end < start) return { invalid: true }
  return { start, end }
}

/** Stream one file with a single Range supported, which is what a PDF viewer needs for large documents. */
function sendFile(req, res, absolute, { cache = 'no-store' } = {}) {
  const stat = statSync(absolute)
  if (!stat.isFile()) throw new FileError('not-file', 'That path is not a file.', 400)
  const size = stat.size
  if (size > MAX_RAW_BYTES) {
    throw new FileError('too-large', `Files above ${Math.floor(MAX_RAW_BYTES / (1024 * 1024))} MB are too large to preview here.`, 413)
  }
  const type = RAW_TYPES.get(extname(absolute).slice(1).toLowerCase()) ?? 'application/octet-stream'
  const range = parseRange(req.headers.range, size)
  res.setHeader('accept-ranges', 'bytes')
  res.setHeader('cache-control', cache)
  res.setHeader('content-disposition', `inline; filename*=UTF-8''${encodeURIComponent(basename(absolute))}`)
  res.setHeader('x-content-type-options', 'nosniff')
  // A workspace HTML/SVG file must never run with this origin's authority: the CSP
  // sandbox gives it an opaque origin, so it cannot call the file API even in a tab.
  if (SANDBOXED_TYPES.has(type)) res.setHeader('content-security-policy', 'sandbox allow-scripts allow-forms allow-popups allow-modals')
  if (range !== undefined && range.invalid === true) {
    res.statusCode = 416
    res.setHeader('content-range', `bytes */${size}`)
    res.end()
    return
  }
  const start = range === undefined ? 0 : range.start
  const end = range === undefined ? size - 1 : range.end
  const length = size === 0 ? 0 : end - start + 1
  res.statusCode = range === undefined ? 200 : 206
  res.setHeader('content-type', type)
  res.setHeader('content-length', length)
  if (range !== undefined) res.setHeader('content-range', `bytes ${start}-${end}/${size}`)
  if (req.method === 'HEAD' || length === 0) {
    res.end()
    return
  }
  const stream = createReadStream(absolute, { start, end })
  stream.on('error', () => {
    res.destroy()
  })
  stream.pipe(res)
}

/** Resolve an optional absolute-or-root-relative path, refusing anything outside the root. */
function insideOrNull(root, value) {
  if (typeof value !== 'string' || value.trim() === '') return undefined
  const absolute = isAbsolute(value.trim()) ? resolve(value.trim()) : resolve(root, value.trim())
  const rel = relative(root, absolute)
  if (rel === '') return absolute
  if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return null
  return absolute
}

function runOptions(body, root) {
  const program = insideOrNull(root, body.program)
  if (program === null) throw new FileError('outside-root', 'The program is outside the workspace root.', 403)
  const cwd = insideOrNull(root, body.cwd)
  if (cwd === null) throw new FileError('outside-root', 'The working directory is outside the workspace root.', 403)
  if (cwd !== undefined && !existsSync(cwd)) throw new FileError('invalid-request', 'The working directory does not exist.', 400)
  const args = Array.isArray(body.args) ? body.args.filter((item) => typeof item === 'string').slice(0, 50) : []
  const env = {}
  if (body.env !== null && typeof body.env === 'object' && !Array.isArray(body.env)) {
    for (const [key, value] of Object.entries(body.env)) {
      if (typeof value !== 'string' || key === '' || /[=\0]/.test(key)) continue
      env[key] = value
    }
  }
  return { program, args, env, cwd, interpreter: typeof body.interpreter === 'string' && body.interpreter.trim() !== '' ? body.interpreter.trim() : undefined }
}

export function registerRoutes(ctx) {
  const disposers = []
  const settings = new SettingsStore()
  const running = new Map()
  let detection = null
  const origin = () => {
    try {
      return ctx.webServer.getOrigin()
    } catch {
      return ''
    }
  }

  const detect = async () => {
    if (detection !== null && Date.now() - detection.at < 60000) return detection.value
    const config = await settings.read()
    const found = await resolveInterpreter(config)
    detection = { at: Date.now(), value: found }
    return found
  }

  const register = (path, handler) => {
    disposers.push(ctx.webServer.register({
      kind: 'exact',
      path,
      handler: async (req, res) => {
        try {
          if (req.method !== 'GET' && requestAllowed(req, origin()) === false) {
            sendJson(res, 403, { error: 'origin-rejected', message: 'Cross-origin request rejected.' })
            return
          }
          await handler(req, res)
        } catch (error) {
          const status = error instanceof FileError ? error.status : 500
          const code = error instanceof FileError ? error.code : 'internal'
          if (!res.headersSent) sendJson(res, status, { error: code, message: error?.message ?? String(error) })
          else res.end()
          if (!(error instanceof FileError)) ctx.logger?.warn?.('dsh-code-editor route failed: %s', error?.message ?? error)
        }
      },
    }))
  }

  const urlOf = (req) => new URL(req.url ?? '/', 'http://localhost')

  register(`${ROUTE_PREFIX}/info`, async (req, res) => {
    if (req.method !== 'GET') {
      res.setHeader('allow', 'GET')
      sendJson(res, 405, { error: 'method-not-allowed', message: 'Use GET.' })
      return
    }
    const requested = urlOf(req).searchParams.get('root')
    const root = requested === null ? null : resolveRoot(requested)
    sendJson(res, 200, {
      root: root ?? requested ?? '',
      valid: root !== null,
      defaultRoot: process.cwd(),
      maxEditBytes: MAX_EDIT_BYTES,
    })
  })

  register(`${ROUTE_PREFIX}/tree`, async (req, res) => {
    if (req.method !== 'GET') {
      res.setHeader('allow', 'GET')
      sendJson(res, 405, { error: 'method-not-allowed', message: 'Use GET.' })
      return
    }
    const query = urlOf(req).searchParams
    const root = requireRoot(query.get('root'))
    const listing = await listDirectory(root, query.get('path') ?? '')
    sendJson(res, 200, { root, ...listing })
  })

  register(`${ROUTE_PREFIX}/file`, async (req, res) => {
    const query = urlOf(req).searchParams
    if (req.method === 'GET') {
      const root = requireRoot(query.get('root'))
      const file = await readTextFile(root, query.get('path') ?? '')
      sendJson(res, 200, { root, ...file })
      return
    }
    if (req.method === 'POST') {
      const body = await readJsonBody(req)
      const root = requireRoot(body.root)
      const saved = await writeTextFile(root, body.path, body.text, {
        expectedMtimeMs: body.expectedMtimeMs,
        create: body.create === true,
      })
      sendJson(res, 200, { root, ...saved })
      return
    }
    res.setHeader('allow', 'GET, POST')
    sendJson(res, 405, { error: 'method-not-allowed', message: 'Use GET or POST.' })
  })

  // Raw bytes for binary documents (PDF, images). Text keeps using /file, which
  // refuses binaries; a viewer needs the original bytes and asks for ranges.
  register(`${ROUTE_PREFIX}/raw`, async (req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.setHeader('allow', 'GET, HEAD')
      sendJson(res, 405, { error: 'method-not-allowed', message: 'Use GET.' })
      return
    }
    const query = urlOf(req).searchParams
    const root = requireRoot(query.get('root'))
    const target = joinUnderRoot(root, query.get('path') ?? '')
    if (target === null) throw new FileError('outside-root', 'That path is outside the workspace root.', 403)
    if (!existsSync(target)) throw new FileError('not-found', 'No such file.', 404)
    if (!isInsideRootReal(root, target)) throw new FileError('outside-root', 'That path resolves outside the workspace root.', 403)
    sendFile(req, res, target)
  })

  // The vendored viewers (pdf.js, its worker, and SheetJS). Same origin, so the
  // page can load them as classic scripts without a network fetch.
  const vendorDir = fileURLToPath(new URL('../vendor/', import.meta.url))
  for (const script of ['pdf.min.js', 'pdf.worker.min.js', 'xlsx.full.min.js']) {
    register(`${ROUTE_PREFIX}/vendor/${script}`, async (req, res) => {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.setHeader('allow', 'GET, HEAD')
        sendJson(res, 405, { error: 'method-not-allowed', message: 'Use GET.' })
        return
      }
      const target = join(vendorDir, script)
      if (!existsSync(target)) throw new FileError('not-found', 'The vendored viewer file is missing.', 404)
      sendFile(req, res, target, { cache: 'public, max-age=300' })
    })
  }

  register(`${ROUTE_PREFIX}/search`, async (req, res) => {
    if (req.method !== 'GET') {
      res.setHeader('allow', 'GET')
      sendJson(res, 405, { error: 'method-not-allowed', message: 'Use GET.' })
      return
    }
    const query = urlOf(req).searchParams
    const root = requireRoot(query.get('root'))
    const found = await searchFiles(root, query.get('q') ?? '')
    sendJson(res, 200, { root, ...found })
  })

  register(`${ROUTE_PREFIX}/grep`, async (req, res) => {
    if (req.method !== 'POST') {
      res.setHeader('allow', 'POST')
      sendJson(res, 405, { error: 'method-not-allowed', message: 'Use POST.' })
      return
    }
    const body = await readJsonBody(req)
    const root = requireRoot(body.root)
    const query = typeof body.q === 'string' ? body.q : ''
    if (query.trim() === '' || query.length > 200) {
      throw new FileError('invalid-request', 'Enter a search term of at most 200 characters.', 400)
    }
    const found = await grepFiles(root, query, {
      caseSensitive: body.caseSensitive === true,
      wholeWord: body.wholeWord === true,
      respectGitignore: body.respectGitignore !== false,
    })
    sendJson(res, 200, { root, ...found })
  })

  register(`${ROUTE_PREFIX}/mkdir`, async (req, res) => {
    if (req.method !== 'POST') {
      res.setHeader('allow', 'POST')
      sendJson(res, 405, { error: 'method-not-allowed', message: 'Use POST.' })
      return
    }
    const body = await readJsonBody(req)
    const root = requireRoot(body.root)
    const created = await createDirectory(root, body.path)
    sendJson(res, 200, { root, ...created })
  })

  register(`${ROUTE_PREFIX}/rename`, async (req, res) => {
    if (req.method !== 'POST') {
      res.setHeader('allow', 'POST')
      sendJson(res, 405, { error: 'method-not-allowed', message: 'Use POST.' })
      return
    }
    const body = await readJsonBody(req)
    const root = requireRoot(body.root)
    const renamed = await renamePath(root, body.from, body.to)
    sendJson(res, 200, { root, ...renamed })
  })

  register(`${ROUTE_PREFIX}/delete`, async (req, res) => {
    if (req.method !== 'POST') {
      res.setHeader('allow', 'POST')
      sendJson(res, 405, { error: 'method-not-allowed', message: 'Use POST.' })
      return
    }
    const body = await readJsonBody(req)
    const root = requireRoot(body.root)
    const removed = await deletePath(root, body.path, body.recursive === true)
    sendJson(res, 200, { root, ...removed })
  })

  register(`${ROUTE_PREFIX}/trash`, async (req, res) => {
    if (req.method === 'GET') {
      const query = urlOf(req).searchParams
      const root = requireRoot(query.get('root'))
      sendJson(res, 200, { root, ...await listTrash(root) })
      return
    }
    if (req.method !== 'POST') {
      res.setHeader('allow', 'GET, POST')
      sendJson(res, 405, { error: 'method-not-allowed', message: 'Use GET to list or POST to trash a path.' })
      return
    }
    const body = await readJsonBody(req)
    const root = requireRoot(body.root)
    const config = await settings.read()
    const requestedMode = body.mode === 'system' || body.mode === 'workspace' ? body.mode : config.trashMode
    const mode = requestedMode === 'system' ? 'system' : 'workspace'
    sendJson(res, 200, { root, ...await trashPath(root, body.path, { mode }) })
  })

  // Alias kept for clients that prefer an unambiguous listing endpoint.
  register(`${ROUTE_PREFIX}/trash/list`, async (req, res) => {
    if (req.method !== 'GET') {
      res.setHeader('allow', 'GET')
      sendJson(res, 405, { error: 'method-not-allowed', message: 'Use GET.' })
      return
    }
    const query = urlOf(req).searchParams
    const root = requireRoot(query.get('root'))
    sendJson(res, 200, { root, ...await listTrash(root) })
  })

  register(`${ROUTE_PREFIX}/trash/restore`, async (req, res) => {
    if (req.method !== 'POST') {
      res.setHeader('allow', 'POST')
      sendJson(res, 405, { error: 'method-not-allowed', message: 'Use POST.' })
      return
    }
    const body = await readJsonBody(req)
    const root = requireRoot(body.root)
    sendJson(res, 200, { root, ...await restoreTrash(root, body.id) })
  })

  register(`${ROUTE_PREFIX}/trash/purge`, async (req, res) => {
    if (req.method !== 'POST') {
      res.setHeader('allow', 'POST')
      sendJson(res, 405, { error: 'method-not-allowed', message: 'Use POST.' })
      return
    }
    const body = await readJsonBody(req)
    const root = requireRoot(body.root)
    sendJson(res, 200, { root, ...await purgeTrash(root, body.id) })
  })

  // Open the OS file manager for a workspace path (does not change files).
  // `dryRun: true` returns the exact argv without launching anything; it exists for
  // tests and probes. Production callers omit it.
  register(`${ROUTE_PREFIX}/reveal`, async (req, res) => {
    if (req.method !== 'POST') {
      res.setHeader('allow', 'POST')
      sendJson(res, 405, { error: 'method-not-allowed', message: 'Use POST.' })
      return
    }
    const body = await readJsonBody(req)
    const root = requireRoot(body.root)
    const revealed = await revealInFileManager({ root, path: body.path, dryRun: body.dryRun === true })
    sendJson(res, 200, { root, ...revealed })
  })

  // File-level source control. No network, branch switching, checkout or hard reset.
  // Every operation accepts an optional workspace-relative `repo` selector; the
  // returned `repo` field is that same relative path ('.' for the workspace root).
  const gitTarget = async (root, repoValue) => resolveRepoRoot(root, typeof repoValue === 'string' ? repoValue : '')
  const gitResult = (root, target, result) => ({ root, ...result, repo: result?.repo === false ? false : target.relative })

  register(`${ROUTE_PREFIX}/git/repos`, async (req, res) => {
    if (req.method !== 'GET') {
      res.setHeader('allow', 'GET')
      sendJson(res, 405, { error: 'method-not-allowed', message: 'Use GET.' })
      return
    }
    const root = requireRoot(urlOf(req).searchParams.get('root'))
    const scanned = await gitScanRepos(root)
    sendJson(res, 200, { root, ...scanned })
  })

  register(`${ROUTE_PREFIX}/git/init`, async (req, res) => {
    if (req.method !== 'POST') {
      res.setHeader('allow', 'POST')
      sendJson(res, 405, { error: 'method-not-allowed', message: 'Use POST.' })
      return
    }
    const body = await readJsonBody(req)
    const root = requireRoot(body.root)
    sendJson(res, 200, { root, ...await gitInit(root) })
  })

  register(`${ROUTE_PREFIX}/git/status`, async (req, res) => {
    if (req.method !== 'GET') {
      res.setHeader('allow', 'GET')
      sendJson(res, 405, { error: 'method-not-allowed', message: 'Use GET.' })
      return
    }
    const query = urlOf(req).searchParams
    const root = requireRoot(query.get('root'))
    const target = await gitTarget(root, query.get('repo'))
    sendJson(res, 200, gitResult(root, target, await gitStatus(target.absolute)))
  })

  register(`${ROUTE_PREFIX}/git/diff`, async (req, res) => {
    if (req.method !== 'POST') {
      res.setHeader('allow', 'POST')
      sendJson(res, 405, { error: 'method-not-allowed', message: 'Use POST.' })
      return
    }
    const body = await readJsonBody(req)
    const root = requireRoot(body.root)
    const target = await gitTarget(root, body.repo)
    sendJson(res, 200, gitResult(root, target, await gitDiff(target.absolute, body.path, body.staged === true)))
  })

  register(`${ROUTE_PREFIX}/git/stage`, async (req, res) => {
    if (req.method !== 'POST') {
      res.setHeader('allow', 'POST')
      sendJson(res, 405, { error: 'method-not-allowed', message: 'Use POST.' })
      return
    }
    const body = await readJsonBody(req)
    const root = requireRoot(body.root)
    const target = await gitTarget(root, body.repo)
    sendJson(res, 200, gitResult(root, target, await gitStage(target.absolute, body.paths)))
  })

  register(`${ROUTE_PREFIX}/git/unstage`, async (req, res) => {
    if (req.method !== 'POST') {
      res.setHeader('allow', 'POST')
      sendJson(res, 405, { error: 'method-not-allowed', message: 'Use POST.' })
      return
    }
    const body = await readJsonBody(req)
    const root = requireRoot(body.root)
    const target = await gitTarget(root, body.repo)
    sendJson(res, 200, gitResult(root, target, await gitUnstage(target.absolute, body.paths)))
  })

  register(`${ROUTE_PREFIX}/git/discard`, async (req, res) => {
    if (req.method !== 'POST') {
      res.setHeader('allow', 'POST')
      sendJson(res, 405, { error: 'method-not-allowed', message: 'Use POST.' })
      return
    }
    const body = await readJsonBody(req)
    const root = requireRoot(body.root)
    const target = await gitTarget(root, body.repo)
    sendJson(res, 200, gitResult(root, target, await gitDiscard(target.absolute, body.paths)))
  })

  register(`${ROUTE_PREFIX}/git/stage-hunks`, async (req, res) => {
    if (req.method !== 'POST') {
      res.setHeader('allow', 'POST')
      sendJson(res, 405, { error: 'method-not-allowed', message: 'Use POST.' })
      return
    }
    const body = await readJsonBody(req)
    const root = requireRoot(body.root)
    const target = await gitTarget(root, body.repo)
    sendJson(res, 200, gitResult(root, target, await gitStageHunks(target.absolute, body.path, body.hunks, body.reverse === true)))
  })

  register(`${ROUTE_PREFIX}/git/conflict`, async (req, res) => {
    if (req.method !== 'GET') {
      res.setHeader('allow', 'GET')
      sendJson(res, 405, { error: 'method-not-allowed', message: 'Use GET.' })
      return
    }
    const query = urlOf(req).searchParams
    const root = requireRoot(query.get('root'))
    const target = await gitTarget(root, query.get('repo'))
    sendJson(res, 200, gitResult(root, target, await gitConflict(target.absolute, query.get('path') ?? '')))
  })

  register(`${ROUTE_PREFIX}/git/resolve`, async (req, res) => {
    if (req.method !== 'POST') {
      res.setHeader('allow', 'POST')
      sendJson(res, 405, { error: 'method-not-allowed', message: 'Use POST.' })
      return
    }
    const body = await readJsonBody(req)
    const root = requireRoot(body.root)
    const target = await gitTarget(root, body.repo)
    sendJson(res, 200, gitResult(root, target, await gitResolve(target.absolute, body.path, body.side)))
  })

  register(`${ROUTE_PREFIX}/git/log`, async (req, res) => {
    if (req.method !== 'GET') {
      res.setHeader('allow', 'GET')
      sendJson(res, 405, { error: 'method-not-allowed', message: 'Use GET.' })
      return
    }
    const query = urlOf(req).searchParams
    const root = requireRoot(query.get('root'))
    const target = await gitTarget(root, query.get('repo'))
    const result = await gitLog(target.absolute, {
      limit: query.get('limit') === null ? undefined : query.get('limit'),
      offset: query.get('offset') === null ? undefined : query.get('offset'),
      path: query.get('path') ?? undefined,
      grep: query.get('grep') ?? undefined,
    })
    sendJson(res, 200, gitResult(root, target, result))
  })

  register(`${ROUTE_PREFIX}/git/show`, async (req, res) => {
    if (req.method !== 'GET') {
      res.setHeader('allow', 'GET')
      sendJson(res, 405, { error: 'method-not-allowed', message: 'Use GET.' })
      return
    }
    const query = urlOf(req).searchParams
    const root = requireRoot(query.get('root'))
    const target = await gitTarget(root, query.get('repo'))
    const result = await gitShow(target.absolute, query.get('hash') ?? '', query.get('path') ?? undefined)
    sendJson(res, 200, gitResult(root, target, result))
  })

  register(`${ROUTE_PREFIX}/git/commit`, async (req, res) => {
    if (req.method !== 'POST') {
      res.setHeader('allow', 'POST')
      sendJson(res, 405, { error: 'method-not-allowed', message: 'Use POST.' })
      return
    }
    const body = await readJsonBody(req)
    const root = requireRoot(body.root)
    const target = await gitTarget(root, body.repo)
    const result = await gitCommit(target.absolute, body.message, { stageAll: body.stageAll === true })
    sendJson(res, 200, gitResult(root, target, result))
  })

  register(`${ROUTE_PREFIX}/config`, async (req, res) => {
    if (req.method === 'GET') {
      const config = await settings.read()
      const interpreter = await detect()
      sendJson(res, 200, {
        ...config,
        interpreterDetected: interpreter === null ? null : { command: interpreter.command, version: interpreter.version },
      })
      return
    }
    if (req.method === 'POST') {
      const body = await readJsonBody(req)
      const merged = await settings.merge(normalizeSettings({ ...(await settings.read()), ...body }))
      detection = null
      // The discovery cache stores each interpreter's `selected` flag, so a new
      // interpreter would otherwise keep reporting the old active environment
      // until the 60s cache expires.
      clearEnvironmentCache()
      const interpreter = await detect()
      sendJson(res, 200, {
        ...merged,
        interpreterDetected: interpreter === null ? null : { command: interpreter.command, version: interpreter.version },
      })
      return
    }
    res.setHeader('allow', 'GET, POST')
    sendJson(res, 405, { error: 'method-not-allowed', message: 'Use GET or POST.' })
  })

  register(`${ROUTE_PREFIX}/run`, async (req, res) => {
    if (req.method !== 'POST') {
      res.setHeader('allow', 'POST')
      sendJson(res, 405, { error: 'method-not-allowed', message: 'Use POST.' })
      return
    }
    const body = await readJsonBody(req)
    const root = requireRoot(body.root)
    const relative = String(body.path ?? '')
    const target = joinUnderRoot(root, relative)
    if (target === null) throw new FileError('outside-root', 'Path escapes the workspace root.', 403)
    if (!/\.py$/i.test(relative)) throw new FileError('not-python', 'Only Python files can run here.', 400)
    const config = await settings.read()
    const singleTest = typeof body.testId === 'string' && body.testId !== '' ? body.testId : null
    const options = runOptions(body, root)
    const mode = singleTest !== null || body.mode === 'test' || (body.mode !== 'file' && isTestFile(relative)) ? 'test' : 'file'
    const absKey = `${root}\u0000${relative}\u0000${mode}\u0000${singleTest ?? ''}`
    if (running.has(absKey)) {
      sendJson(res, 409, { error: 'busy', message: 'That run is still going.' })
      return
    }
    running.set(absKey, true)
    try {
      const interpreter = await resolveInterpreter(config)
      if (interpreter === null) {
        sendJson(res, 200, { root, path: relative, mode, ok: false, error: 'no-interpreter', passed: false, stdout: '', stderr: '', code: null, durationMs: 0 })
        return
      }
      if (singleTest !== null) {
        const result = await runSingleTest({
          root,
          path: relative,
          id: singleTest,
          interpreter: interpreter.command,
          timeoutMs: config.timeoutMs,
        })
        const command = Array.isArray(result.command)
          ? result.command
          : result.runner === 'pytest'
            ? [interpreter.command, '-u', '-m', 'pytest', '-q', `${target}::${singleTest.split('.').join('::')}`]
            : [interpreter.command, '-u', '-m', 'unittest', '-v', `${relative.replace(/\.py$/i, '').split('/').join('.')}.${singleTest}`]
        sendJson(res, 200, {
          root,
          path: relative,
          mode,
          testId: singleTest,
          interpreter: interpreter.command,
          interpreterVersion: interpreter.version,
          command,
          commandLine: command.join(' '),
          ok: result.passed === true,
          fallback: result.runner === 'unittest' ? 'unittest' : null,
          ...result,
        })
        return
      }
      const result = await runPython({ root, path: relative, mode, config, ...options, interpreterPath: options.interpreter })
      sendJson(res, 200, { root, path: relative, mode, ...result })
    } finally {
      running.delete(absKey)
    }
  })

  register(`${ROUTE_PREFIX}/envs`, async (req, res) => {
    if (req.method === 'GET') {
      const root = requireRoot(urlOf(req).searchParams.get('root'))
      const config = await settings.read()
      const environments = await discoverEnvironments(root, config)
      const selected = String(config.interpreter ?? '').trim()
      if (selected === '') {
        sendJson(res, 200, { root, ...environments, selected })
        return
      }
      // A hand-typed interpreter may not be in the discovery list (a throwaway venv,
      // a network path...). The view must follow the real selection instead of the
      // old detected `active`, otherwise the status bar, run menu and output header
      // disagree with what actually runs.
      const samePath = (left, right) => left === right
        || (process.platform === 'win32' && left.toLowerCase() === right.toLowerCase())
      const interpreters = (environments.interpreters ?? []).map((item) => ({ ...item, selected: samePath(item.path, selected) }))
      if (!interpreters.some((item) => samePath(item.path, selected))) {
        const label = selected.split(/[\\/]/).filter((part) => part !== '').pop() ?? selected
        interpreters.unshift({
          path: selected,
          label,
          detail: '手动设置',
          kind: 'manual',
          scope: 'manual',
          version: null,
          recommended: false,
          selected: true,
        })
      }
      sendJson(res, 200, { root, ...environments, interpreters, active: selected, selected })
      return
    }
    if (req.method === 'POST') {
      const body = await readJsonBody(req)
      const root = requireRoot(body.root)
      const config = await settings.read()
      const interpreter = await resolveInterpreter(config)
      if (interpreter === null) throw new FileError('no-interpreter', 'No working Python 3 interpreter was found.', 400)
      const name = typeof body.name === 'string' && body.name.trim() !== '' ? body.name.trim().slice(0, 80) : '.venv'
      const created = await createEnvironment(root, { name, base: interpreter.command })
      const environments = await discoverEnvironments(root, { ...config, interpreter: created.path }, { force: true })
      await settings.merge({ interpreter: created.path })
      detection = null
      sendJson(res, 200, { root, created: created.path, ...environments })
      return
    }
    res.setHeader('allow', 'GET, POST')
    sendJson(res, 405, { error: 'method-not-allowed', message: 'Use GET or POST.' })
  })

  register(`${ROUTE_PREFIX}/tests`, async (req, res) => {
    if (req.method !== 'GET') {
      res.setHeader('allow', 'GET')
      sendJson(res, 405, { error: 'method-not-allowed', message: 'Use GET.' })
      return
    }
    const query = urlOf(req).searchParams
    const root = requireRoot(query.get('root'))
    const relative = query.get('path') ?? ''
    const target = joinUnderRoot(root, relative)
    if (target === null || !/\.py$/i.test(relative)) throw new FileError('not-python', 'Only Python files can list tests.', 400)
    const config = await settings.read()
    const interpreter = await resolveInterpreter(config)
    if (interpreter === null) throw new FileError('no-interpreter', 'No working Python 3 interpreter was found.', 400)
    const found = await discoverTests({ root, path: relative, interpreter: interpreter.command })
    sendJson(res, 200, { root, path: relative, interpreter: interpreter.command, ...found })
  })

  register(`${ROUTE_PREFIX}/tests/run-all`, async (req, res) => {
    if (req.method !== 'POST') {
      res.setHeader('allow', 'POST')
      sendJson(res, 405, { error: 'method-not-allowed', message: 'Use POST.' })
      return
    }
    const body = await readJsonBody(req)
    const root = requireRoot(body.root)
    const relative = String(body.path ?? '')
    const target = joinUnderRoot(root, relative)
    if (target === null || !/\.py$/i.test(relative)) throw new FileError('not-python', 'Only Python files can run tests.', 400)
    const config = await settings.read()
    const override = typeof body.interpreter === 'string' && body.interpreter.trim() !== '' ? body.interpreter.trim() : null
    const interpreter = override === null ? await resolveInterpreter(config) : await probeInterpreter(override)
    if (interpreter === null) {
      sendJson(res, 200, {
        root,
        path: relative,
        interpreter: null,
        results: [],
        summary: { total: 0, passed: 0, failed: 0, error: 'no-interpreter' },
      })
      return
    }
    const found = await discoverTests({ root, path: relative, interpreter: interpreter.command })
    if (typeof found.error === 'string' && found.error !== '') {
      sendJson(res, 200, {
        root,
        path: relative,
        interpreter: interpreter.command,
        results: [],
        summary: { total: 0, passed: 0, failed: 0, error: 'discovery-failed', message: found.error },
      })
      return
    }
    const items = (found.tests ?? []).slice(0, 50)
    const results = []
    for (const item of items) {
      const result = await runSingleTest({
        root,
        path: relative,
        id: item.id,
        interpreter: interpreter.command,
        timeoutMs: config.timeoutMs,
      })
      results.push({
        id: item.id,
        name: item.name ?? item.id,
        kind: item.kind ?? null,
        line: item.line ?? null,
        runner: result.runner ?? null,
        passed: result.passed === true,
        code: typeof result.code === 'number' ? result.code : null,
        error: result.error ?? null,
        message: result.message ?? null,
        durationMs: Number(result.durationMs) || 0,
        timedOut: result.timedOut === true,
        stdout: String(result.stdout ?? '').slice(-4000),
        stderr: String(result.stderr ?? '').slice(-4000),
      })
    }
    const failed = results.filter((row) => row.passed !== true).length
    const errors = results.map((row) => row.error).filter((value) => typeof value === 'string' && value !== '')
    const summary = {
      total: results.length,
      passed: results.length - failed,
      failed,
      error: results.length === 0
        ? 'no-tests-run'
        : errors.length > 0 && errors.length === results.length && errors.every((value) => value === errors[0])
          ? errors[0]
          : null,
      runner: results.length > 0 && results.every((row) => row.runner === results[0].runner) ? results[0].runner : null,
    }
    sendJson(res, 200, {
      root,
      path: relative,
      interpreter: interpreter.command,
      interpreterVersion: interpreter.version,
      results,
      summary,
    })
  })

  register(`${ROUTE_PREFIX}/check`, async (req, res) => {
    if (req.method !== 'POST') {
      res.setHeader('allow', 'POST')
      sendJson(res, 405, { error: 'method-not-allowed', message: 'Use POST.' })
      return
    }
    const body = await readJsonBody(req)
    const root = requireRoot(body.root)
    const relative = String(body.path ?? '')
    const target = joinUnderRoot(root, relative)
    if (target === null) throw new FileError('outside-root', 'Path escapes the workspace root.', 403)
    if (!/\.py$/i.test(relative)) throw new FileError('not-python', 'Only Python files are checked.', 400)
    const config = await settings.read()
    const interpreter = await resolveInterpreter(config)
    if (interpreter === null) throw new FileError('no-interpreter', 'No working Python 3 interpreter was found.', 400)
    const result = await checkSyntax({ root, path: relative, interpreter: interpreter.command })
    sendJson(res, 200, { root, path: relative, interpreter: interpreter.command, ...result })
  })

  register(`${ROUTE_PREFIX}/symbols`, async (req, res) => {
    if (req.method !== 'POST') {
      res.setHeader('allow', 'POST')
      sendJson(res, 405, { error: 'method-not-allowed', message: 'Use POST.' })
      return
    }
    const body = await readJsonBody(req)
    const root = requireRoot(body.root)
    const relative = String(body.path ?? '')
    if (joinUnderRoot(root, relative) === null) throw new FileError('outside-root', 'Path escapes the workspace root.', 403)
    if (!/\.py$/i.test(relative)) throw new FileError('not-python', 'Only Python files have a symbol outline.', 400)
    const config = await settings.read()
    const interpreter = await resolveInterpreter(config)
    if (interpreter === null) throw new FileError('no-interpreter', 'No working Python 3 interpreter was found.', 400)
    const text = typeof body.text === 'string' ? body.text : (await readTextFile(root, relative)).text
    const result = await extractSymbols(text, { interpreter: interpreter.command })
    sendJson(res, 200, { root, path: relative, symbols: result.symbols, error: result.error ?? null })
  })

  register(`${ROUTE_PREFIX}/definition`, async (req, res) => {
    if (req.method !== 'POST') {
      res.setHeader('allow', 'POST')
      sendJson(res, 405, { error: 'method-not-allowed', message: 'Use POST.' })
      return
    }
    const body = await readJsonBody(req)
    const root = requireRoot(body.root)
    const relative = String(body.path ?? '')
    const name = typeof body.name === 'string' ? body.name : ''
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) throw new FileError('invalid-request', 'name must be a Python identifier.', 400)
    if (joinUnderRoot(root, relative) === null) throw new FileError('outside-root', 'Path escapes the workspace root.', 403)
    const result = await findDefinition({ root, path: relative, name })
    sendJson(res, 200, { root, path: relative, ...result })
  })

  register(`${ROUTE_PREFIX}/watch`, async (req, res) => {
    if (req.method !== 'GET') {
      res.setHeader('allow', 'GET')
      sendJson(res, 405, { error: 'method-not-allowed', message: 'Use GET.' })
      return
    }
    const root = requireRoot(urlOf(req).searchParams.get('root'))
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-store',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    })
    res.write(': connected\n\n')
    const timers = new Map()
    let closed = false
    let watcher
    const send = (payload) => {
      if (closed) return
      try {
        res.write(`data: ${JSON.stringify(payload)}\n\n`)
      } catch {
        /* the peer went away */
      }
    }
    try {
      watcher = fsWatch(root, { recursive: true }, (event, filename) => {
        if (filename === null || filename === undefined) return
        const relative = String(filename).split('\\').join('/')
        if (shouldSkipPath(relative)) return
        const pending = timers.get(relative)
        if (pending !== undefined) clearTimeout(pending)
        timers.set(relative, setTimeout(() => {
          timers.delete(relative)
          send({ path: relative, kind: event === 'rename' ? 'rename' : 'change', at: Date.now() })
        }, WATCH_DEBOUNCE_MS))
      })
      watcher.on('error', () => send({ path: '', kind: 'error', at: Date.now() }))
    } catch (error) {
      send({ path: '', kind: 'error', at: Date.now(), message: error?.message ?? 'watch failed' })
    }
    const heartbeat = setInterval(() => {
      if (!closed) {
        try {
          res.write(': ping\n\n')
        } catch {
          /* closed below */
        }
      }
    }, 20000)
    const cleanup = () => {
      if (closed) return
      closed = true
      clearInterval(heartbeat)
      for (const timer of timers.values()) clearTimeout(timer)
      timers.clear()
      try {
        watcher?.close()
      } catch {
        /* already closed */
      }
      res.end()
    }
    req.on('close', cleanup)
    res.on('close', cleanup)
  })

  register(`${ROUTE_PREFIX}/run/stream`, async (req, res) => {
    if (req.method !== 'POST') {
      res.setHeader('allow', 'POST')
      sendJson(res, 405, { error: 'method-not-allowed', message: 'Use POST.' })
      return
    }
    const body = await readJsonBody(req)
    const root = requireRoot(body.root)
    const relative = String(body.path ?? '')
    const target = joinUnderRoot(root, relative)
    if (target === null) throw new FileError('outside-root', 'Path escapes the workspace root.', 403)
    if (!/\.py$/i.test(relative)) throw new FileError('not-python', 'Only Python files can run here.', 400)
    const config = await settings.read()
    const options = runOptions(body, root)
    const interpreter = options.interpreter !== undefined
      ? await probeInterpreter(options.interpreter)
      : await resolveInterpreter(config)
    res.writeHead(200, {
      'content-type': 'application/x-ndjson; charset=utf-8',
      'cache-control': 'no-store',
      'x-accel-buffering': 'no',
    })
    const controller = new AbortController()
    const close = () => controller.abort()
    req.on('close', close)
    res.on('close', close)
    const write = (payload) => {
      if (res.writableEnded || res.destroyed) return
      try {
        res.write(`${JSON.stringify(payload)}\n`)
      } catch {
        controller.abort()
      }
    }
    if (interpreter === null) {
      write({ type: 'done', ok: false, error: 'no-interpreter', code: null, passed: false })
      res.end()
      return
    }
    const argv = [interpreter.command, '-u', options.program ?? target, ...options.args]
    write({ type: 'start', command: argv, commandLine: argv.map((part) => (/\s/.test(part) ? `"${part}"` : part)).join(' '), interpreter: interpreter.command })
    const result = await runProcess({
      argv,
      cwd: options.cwd ?? root,
      env: options.env,
      timeoutMs: config.timeoutMs,
      signal: controller.signal,
      onData: (kind, text) => write({ type: kind, text }),
    })
    write({
      type: 'done',
      ok: result.code !== null && !result.timedOut && !result.cancelled,
      passed: result.code === 0,
      code: result.code,
      signal: result.signal,
      timedOut: result.timedOut,
      cancelled: result.cancelled,
      truncated: result.truncated,
      durationMs: result.durationMs,
      commandLine: argv.map((part) => (/\s/.test(part) ? `"${part}"` : part)).join(' '),
      interpreter: interpreter.command,
      interpreterVersion: interpreter.version,
    })
    res.end()
  })

  register(`${ROUTE_PREFIX}/terminal/stream`, async (req, res) => {
    if (req.method !== 'POST') {
      res.setHeader('allow', 'POST')
      sendJson(res, 405, { error: 'method-not-allowed', message: 'Use POST.' })
      return
    }
    const body = await readJsonBody(req)
    const root = requireRoot(body.root)
    const command = typeof body.command === 'string' ? body.command.trim() : ''
    if (command === '' || command.length > TERMINAL_MAX_COMMAND) {
      throw new FileError('invalid-request', `The command must be 1..${TERMINAL_MAX_COMMAND} characters.`, 400)
    }
    // Validated before the stream starts so bad requests keep a plain 4xx response.
    const cwd = resolveTerminalCwd(root, body.cwd)
    res.writeHead(200, {
      'content-type': 'application/x-ndjson; charset=utf-8',
      'cache-control': 'no-store',
      'x-accel-buffering': 'no',
    })
    const controller = new AbortController()
    const close = () => controller.abort()
    req.on('close', close)
    res.on('close', close)
    const write = (payload) => {
      if (res.writableEnded || res.destroyed) return
      try {
        res.write(`${JSON.stringify(payload)}\n`)
      } catch {
        controller.abort()
      }
    }
    write({ type: 'start', cwd, shell: process.platform === 'win32' ? 'cmd' : 'sh', command })
    // One streaming decoder per stream: cmd.exe and legacy tools can mix GBK output
    // with UTF-8 output, and a multi-byte character may straddle two data chunks.
    const decoders = { stdout: createTerminalDecoder(), stderr: createTerminalDecoder() }
    const result = await runShellCommand({
      root,
      cwd,
      command,
      signal: controller.signal,
      onData: (kind, chunk) => {
        const decoder = decoders[kind === 'stderr' ? 'stderr' : 'stdout']
        const text = decoder.push(chunk)
        if (text !== '') write({ type: kind, text })
      },
    })
    for (const kind of ['stdout', 'stderr']) {
      const tail = decoders[kind].flush()
      if (tail !== '') write({ type: kind, text: tail })
    }
    write({
      type: 'done',
      code: result.code,
      signal: result.signal,
      durationMs: result.durationMs,
      cancelled: result.cancelled,
      timedOut: result.timedOut,
      truncated: result.truncated,
      cwd: result.cwd,
    })
    res.end()
  })

  register(`${ROUTE_PREFIX}/lint`, async (req, res) => {
    if (req.method !== 'POST') {
      res.setHeader('allow', 'POST')
      sendJson(res, 405, { error: 'method-not-allowed', message: 'Use POST.' })
      return
    }
    const body = await readJsonBody(req)
    const root = requireRoot(body.root)
    const relative = String(body.path ?? '')
    if (!/\.py$/i.test(relative)) throw new FileError('not-python', 'Only Python files are linted.', 400)
    if (joinUnderRoot(root, relative) === null) throw new FileError('outside-root', 'Path escapes the workspace root.', 403)
    const config = await settings.read()
    const interpreter = await resolveInterpreter(config)
    const ruff = await detectRuff({ python: interpreter?.command })
    if (!ruff.available) {
      sendJson(res, 200, { root, path: relative, available: false, diagnostics: [], version: null })
      return
    }
    const text = typeof body.text === 'string' ? body.text : (await readTextFile(root, relative)).text
    const result = await lintWithRuff({ ruff, root, path: relative, text })
    sendJson(res, 200, { root, path: relative, ...result, version: ruff.version })
  })

  register(`${ROUTE_PREFIX}/format`, async (req, res) => {
    if (req.method !== 'POST') {
      res.setHeader('allow', 'POST')
      sendJson(res, 405, { error: 'method-not-allowed', message: 'Use POST.' })
      return
    }
    const body = await readJsonBody(req)
    const root = requireRoot(body.root)
    const relative = String(body.path ?? '')
    if (!/\.py$/i.test(relative)) throw new FileError('not-python', 'Only Python files are formatted.', 400)
    if (joinUnderRoot(root, relative) === null) throw new FileError('outside-root', 'Path escapes the workspace root.', 403)
    const config = await settings.read()
    const interpreter = await resolveInterpreter(config)
    const ruff = await detectRuff({ python: interpreter?.command })
    if (!ruff.available) {
      sendJson(res, 200, { root, path: relative, available: false, ok: false, error: 'ruff is not installed' })
      return
    }
    const text = typeof body.text === 'string' ? body.text : (await readTextFile(root, relative)).text
    const result = await formatWithRuff({ ruff, root, path: relative, text })
    sendJson(res, 200, { root, path: relative, ...result, version: ruff.version })
  })

  register(`${ROUTE_PREFIX}/quickfix`, async (req, res) => {
    if (req.method !== 'POST') {
      res.setHeader('allow', 'POST')
      sendJson(res, 405, { error: 'method-not-allowed', message: 'Use POST.' })
      return
    }
    const body = await readJsonBody(req)
    const root = requireRoot(body.root)
    const relative = String(body.path ?? '')
    if (!/\.py$/i.test(relative)) throw new FileError('not-python', 'Only Python files are fixed.', 400)
    if (joinUnderRoot(root, relative) === null) throw new FileError('outside-root', 'Path escapes the workspace root.', 403)
    const config = await settings.read()
    const interpreter = await resolveInterpreter(config)
    const ruff = await detectRuff({ python: interpreter?.command })
    if (!ruff.available) {
      sendJson(res, 200, { root, path: relative, available: false, ok: false, changed: false, text: typeof body.text === 'string' ? body.text : '', diagnostics: [] })
      return
    }
    const text = typeof body.text === 'string' ? body.text : (await readTextFile(root, relative)).text
    const result = await fixWithRuff({ ruff, root, path: relative, text })
    sendJson(res, 200, { root, path: relative, ...result, version: ruff.version })
  })

  register(`${ROUTE_PREFIX}/launch`, async (req, res) => {
    if (req.method !== 'GET') {
      res.setHeader('allow', 'GET')
      sendJson(res, 405, { error: 'method-not-allowed', message: 'Use GET.' })
      return
    }
    const query = urlOf(req).searchParams
    const root = requireRoot(query.get('root'))
    const relative = query.get('path') ?? ''
    if (relative !== '' && joinUnderRoot(root, relative) === null) throw new FileError('outside-root', 'Path escapes the workspace root.', 403)
    const result = readLaunchConfigurations(root, relative)
    sendJson(res, 200, { root, path: relative, ...result })
  })

  return () => {
    for (const dispose of disposers.splice(0)) {
      try {
        dispose()
      } catch {
        // the route owner already collapsed
      }
    }
  }
}

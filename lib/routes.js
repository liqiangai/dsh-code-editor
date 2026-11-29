// Same-origin HTTP surface for the editor panel: file reads/writes, Python runs,
// settings, and one file-change stream. Every request carries its own root; the
// client passes the Session working directory.
import { watch as fsWatch } from 'node:fs'
import { FileError, listDirectory, readTextFile, searchFiles, writeTextFile, MAX_EDIT_BYTES } from './files.js'
import { isTestFile, resolveInterpreter, runPython, shouldSkipPath } from './exec.js'
import { joinUnderRoot, resolveRoot } from './paths.js'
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
    const mode = body.mode === 'test' || (body.mode !== 'file' && isTestFile(relative)) ? 'test' : 'file'
    const absKey = `${root}\u0000${relative}\u0000${mode}`
    if (running.has(absKey)) {
      sendJson(res, 409, { error: 'busy', message: 'That run is still going.' })
      return
    }
    running.set(absKey, true)
    try {
      const config = await settings.read()
      const result = await runPython({ root, path: relative, mode, config })
      sendJson(res, 200, { root, path: relative, mode, ...result })
    } finally {
      running.delete(absKey)
    }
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

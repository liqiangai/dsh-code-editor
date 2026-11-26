// Same-origin HTTP surface for the editor panel. Every request carries its own
// root; the client passes the Session working directory.
import { FileError, listDirectory, readTextFile, searchFiles, writeTextFile, MAX_EDIT_BYTES } from './files.js'
import { resolveRoot } from './paths.js'

export const ROUTE_PREFIX = '/plugins/dsh-code-editor'
const MAX_BODY_BYTES = MAX_EDIT_BYTES * 2 + 64 * 1024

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
  const origin = () => {
    try {
      return ctx.webServer.getOrigin()
    } catch {
      return ''
    }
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

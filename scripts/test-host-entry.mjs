// Load the Host half the way the loader does: import index.js and run apply()
// against a stub context, then check that all twenty-three routes were registered.
import { createServer } from 'node:http'

const module_ = await import('../index.js')
let failures = 0
const check = (label, condition, detail = '') => {
  if (!condition) failures += 1
  console.log(`${condition ? 'PASS' : 'FAIL'}  ${label}${detail ? `  ${detail}` : ''}`)
}

check('exports apply()', typeof module_.apply === 'function')
check('injects webServer', Array.isArray(module_.inject) && module_.inject.includes('webServer'))

const routes = new Map()
let origin = ''
const effects = []
const disposers = []
const ctx = {
  logger: { warn: (message, detail) => console.log('[warn]', message, detail ?? '') },
  effect: (fn, label) => {
    effects.push(label ?? 'effect')
    const dispose = fn()
    if (typeof dispose === 'function') disposers.push(dispose)
    return dispose
  },
  webServer: {
    register: (route) => { routes.set(route.path, route); return () => routes.delete(route.path) },
    getOrigin: () => origin,
  },
}

try {
  module_.apply(ctx)
  check('apply() ran without throwing', true)
  check('routes registered', routes.size === 24, `${routes.size}: ${[...routes.keys()].join(',')}`)
  check('effect labelled', effects.length >= 1, effects.join(','))

  const server = createServer((req, res) => {
    const route = routes.get(new URL(req.url ?? '/', 'http://localhost').pathname)
    if (route === undefined) { res.statusCode = 404; res.end('no route'); return }
    void route.handler(req, res)
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  origin = `http://127.0.0.1:${server.address().port}`
  const info = await fetch(`${origin}/plugins/dsh-code-editor/info`).then((response) => response.json())
  check('served info through apply()', typeof info?.defaultRoot === 'string' && info.defaultRoot.length > 0, info?.defaultRoot)
  await new Promise((resolve) => server.close(resolve))
  for (const dispose of disposers) dispose()
  check('disposer removes routes', routes.size === 0)
} catch (error) {
  check('apply() threw', false, error?.stack ?? error?.message)
}

console.log(`\n${failures === 0 ? 'all checks passed' : `${failures} check(s) failed`}`)
process.exitCode = failures === 0 ? 0 : 1



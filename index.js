// dsh-code-editor — Host half.
// Serves the same-origin file API the right-sidebar editor uses. The client sends
// the root it wants (the Session working directory); every path is contained to it.
import { registerRoutes } from './lib/routes.js'

export const name = 'dsh-code-editor'

/** The browser carrier must exist for the file API. */
export const inject = ['webServer']

export function apply(ctx) {
  ctx.effect(() => registerRoutes(ctx), 'dsh-code-editor: file routes')
}

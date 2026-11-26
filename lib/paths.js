// Path containment for the code-editor file API: every request names a root
// directory and a root-relative path, and nothing may escape the root.
import { realpathSync, statSync } from 'node:fs'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'

const CASE_INSENSITIVE = process.platform === 'win32' || process.platform === 'darwin'

function fold(path) {
  return CASE_INSENSITIVE ? path.toLowerCase() : path
}

/** Resolve a client-supplied root, or null when it is not an absolute existing directory. */
export function resolveRoot(input) {
  if (typeof input !== 'string' || input.trim() === '') return null
  if (!isAbsolute(input.trim())) return null
  const resolved = resolve(input.trim())
  try {
    if (!statSync(resolved).isDirectory()) return null
  } catch {
    return null
  }
  return resolved
}

/** Join a root-relative path under the root, refusing traversal and absolute input. */
export function joinUnderRoot(root, relPath) {
  const rootResolved = resolve(root)
  const rel = typeof relPath === 'string' ? relPath.replace(/\\/g, '/').trim() : ''
  if (rel.startsWith('/') || /^[a-zA-Z]:/.test(rel)) return null
  const segments = rel.split('/')
  if (segments.some((segment) => segment === '..')) return null
  const target = resolve(join(rootResolved, ...segments.filter((segment) => segment !== '' && segment !== '.')))
  const relCheck = relative(rootResolved, target)
  if (relCheck === '..' || relCheck.startsWith(`..${sep}`) || isAbsolute(relCheck)) return null
  return target
}

/** True when `target` (which must exist) really lives inside `root` after symlink resolution. */
export function isInsideRootReal(root, target) {
  try {
    const realRoot = fold(realpathSync(root))
    const realTarget = fold(realpathSync(target))
    return realTarget === realRoot || realTarget.startsWith(realRoot + sep)
  } catch {
    return false
  }
}

/** Relative path with forward slashes, as the browser sees it. */
export function toRelative(root, target) {
  const rel = relative(resolve(root), target)
  return rel.split(sep).join('/')
}

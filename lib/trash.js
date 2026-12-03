// Workspace-local recycle bin: deleted paths are moved into `<root>/.ce-trash`
// with a JSON sidecar so they can be listed and restored from the plugin.
// This is not the operating system recycle bin.
import { cp, lstat, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path'
import { FileError } from './files.js'

export const TRASH_DIR = '.ce-trash'
const META_SUFFIX = '.json'

function resolveInside(root, relPath) {
  if (typeof relPath !== 'string' || relPath.trim() === '') {
    throw new FileError('invalid-request', 'A workspace path is required.', 400)
  }
  if (isAbsolute(relPath) || /^[A-Za-z]:[\\/]/.test(relPath)) {
    throw new FileError('invalid-request', 'Use a path relative to the workspace root.', 400)
  }
  const segments = relPath.replace(/\\/g, '/').split('/').filter((segment) => segment !== '' && segment !== '.')
  if (segments.length === 0) throw new FileError('invalid-request', 'The workspace root itself cannot be trashed.', 400)
  if (segments.some((segment) => segment === '..')) {
    throw new FileError('outside-root', 'Path escapes the workspace root.', 403)
  }
  if (segments[0] === TRASH_DIR) throw new FileError('invalid-request', 'The trash folder itself is protected.', 400)
  const absolute = join(resolve(root), ...segments)
  const rootAbs = resolve(root)
  if (absolute !== rootAbs && !absolute.startsWith(`${rootAbs}${sep}`)) {
    throw new FileError('outside-root', 'Path escapes the workspace root.', 403)
  }
  return { relative: segments.join('/'), absolute }
}

function trashRoot(root) {
  return join(resolve(root), TRASH_DIR)
}

function safeId(id) {
  if (typeof id !== 'string' || id.trim() === '' || /[\\/]/.test(id) || id === '.' || id === '..') {
    throw new FileError('invalid-request', 'A valid trash entry id is required.', 400)
  }
  return id
}

async function pathExists(target) {
  try {
    await lstat(target)
    return true
  } catch {
    return false
  }
}

function kindOf(info) {
  if (info.isDirectory()) return 'dir'
  if (info.isSymbolicLink()) return 'symlink'
  return 'file'
}

async function readMeta(trashDir, id) {
  try {
    const raw = await readFile(join(trashDir, `${id}${META_SUFFIX}`), 'utf8')
    return JSON.parse(raw)
  } catch {
    return null
  }
}

async function movePath(from, to) {
  try {
    await rename(from, to)
  } catch (error) {
    if (error?.code !== 'EXDEV') throw error
    await cp(from, to, { recursive: true, force: false, errorOnExist: true })
    await rm(from, { recursive: true, force: true })
  }
}

export async function trashPath(root, relPath) {
  const { relative, absolute } = resolveInside(root, relPath)
  let info
  try {
    info = await lstat(absolute)
  } catch {
    throw new FileError('not-found', 'That file or folder no longer exists.', 404)
  }
  const trashDir = trashRoot(root)
  await mkdir(trashDir, { recursive: true })
  const stamp = Date.now()
  let id = `${stamp}-${basename(relative)}`
  let destination = join(trashDir, id)
  let suffix = 1
  while (await pathExists(destination)) {
    suffix += 1
    id = `${stamp}-${suffix}-${basename(relative)}`
    destination = join(trashDir, id)
  }
  await movePath(absolute, destination)
  const meta = {
    id,
    name: basename(relative),
    originalPath: relative,
    deletedAt: new Date(stamp).toISOString(),
    kind: kindOf(info),
  }
  await writeFile(join(trashDir, `${id}${META_SUFFIX}`), `${JSON.stringify(meta, null, 2)}\n`, 'utf8')
  return {
    trashed: true,
    id,
    originalPath: relative,
    trashPath: `${TRASH_DIR}/${id}`,
    kind: meta.kind,
  }
}

export async function listTrash(root) {
  const trashDir = trashRoot(root)
  let names
  try {
    names = await readdir(trashDir)
  } catch {
    return { entries: [] }
  }
  const entries = []
  for (const name of names.sort()) {
    if (name.endsWith(META_SUFFIX)) continue
    const absolute = join(trashDir, name)
    let info
    try {
      info = await lstat(absolute)
    } catch {
      continue
    }
    const meta = await readMeta(trashDir, name)
    const fallbackName = name.replace(/^\d+-(?:\d+-)?/, '')
    entries.push({
      id: name,
      name: meta?.name ?? fallbackName,
      originalPath: meta?.originalPath ?? null,
      deletedAt: meta?.deletedAt ?? new Date(Number(name.split('-')[0]) || 0).toISOString(),
      kind: meta?.kind ?? kindOf(info),
      size: info.isFile() ? info.size : undefined,
    })
  }
  entries.sort((left, right) => String(right.deletedAt).localeCompare(String(left.deletedAt)))
  return { entries }
}

export async function restoreTrash(root, id) {
  const safe = safeId(id)
  const trashDir = trashRoot(root)
  const entry = join(trashDir, safe)
  if (!(await pathExists(entry))) throw new FileError('not-found', 'That trash entry no longer exists.', 404)
  const meta = await readMeta(trashDir, safe)
  const originalPath = typeof meta?.originalPath === 'string' && meta.originalPath !== ''
    ? meta.originalPath
    : safe.replace(/^\d+-(?:\d+-)?/, '')
  const target = resolveInside(root, originalPath)
  if (await pathExists(target.absolute)) {
    throw new FileError('conflict', 'A file or folder already exists at the original path.', 409)
  }
  await mkdir(dirname(target.absolute), { recursive: true })
  await movePath(entry, target.absolute)
  await rm(join(trashDir, `${safe}${META_SUFFIX}`), { force: true })
  return { restored: true, path: target.relative }
}

export async function purgeTrash(root, id) {
  const trashDir = trashRoot(root)
  if (id !== undefined && id !== null && String(id) !== '') {
    const safe = safeId(id)
    const entry = join(trashDir, safe)
    if (!(await pathExists(entry))) throw new FileError('not-found', 'That trash entry no longer exists.', 404)
    await rm(entry, { recursive: true, force: true })
    await rm(join(trashDir, `${safe}${META_SUFFIX}`), { force: true })
    return { purged: 1 }
  }
  let names
  try {
    names = await readdir(trashDir)
  } catch {
    return { purged: 0 }
  }
  let purged = 0
  for (const name of names) {
    if (name.endsWith(META_SUFFIX)) continue
    await rm(join(trashDir, name), { recursive: true, force: true })
    purged += 1
  }
  for (const name of names) {
    if (!name.endsWith(META_SUFFIX)) continue
    await rm(join(trashDir, name), { force: true })
  }
  return { purged }
}

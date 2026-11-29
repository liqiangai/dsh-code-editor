// Filesystem operations for the code editor: list one directory level, read a
// text file, save it atomically, and walk the tree for quick open.
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { isInsideRootReal, joinUnderRoot, toRelative } from './paths.js'

export const MAX_EDIT_BYTES = 2 * 1024 * 1024
const MAX_ENTRIES = 2000
const WALK_SKIP = new Set(['.git', '.hg', '.svn', 'node_modules', 'dist', 'build', 'coverage', '.next', '.turbo', '.cache', 'target', '__pycache__', '.venv', 'venv', '.idea', '.gradle'])
const MAX_WALK_FILES = 8000

export class FileError extends Error {
  constructor(code, message, status = 400) {
    super(message || code)
    this.code = code
    this.status = status
  }
}

function toEntry(root, dirPath, dirent) {
  const absolute = join(dirPath, dirent.name)
  return {
    name: dirent.name,
    path: toRelative(root, absolute),
    kind: dirent.isDirectory() ? 'dir' : dirent.isFile() ? 'file' : 'other',
  }
}

/** One directory level; hidden entries are included, directories first. */
export async function listDirectory(root, relPath) {
  const target = joinUnderRoot(root, relPath)
  if (target === null) throw new FileError('outside-root', 'Path escapes the workspace root.', 403)
  let entries
  try {
    entries = await readdir(target, { withFileTypes: true })
  } catch (error) {
    if (error?.code === 'ENOENT') throw new FileError('not-found', 'That directory no longer exists.', 404)
    if (error?.code === 'ENOTDIR') throw new FileError('not-directory', 'That path is not a directory.', 400)
    throw new FileError('read-failed', error?.message ?? 'Cannot read the directory.', 500)
  }
  const rows = entries
    .filter((dirent) => dirent.isDirectory() || dirent.isFile())
    .slice(0, MAX_ENTRIES)
    .map((dirent) => toEntry(root, target, dirent))
  rows.sort((left, right) => {
    if (left.kind !== right.kind) return left.kind === 'dir' ? -1 : 1
    return left.name.localeCompare(right.name, undefined, { numeric: true, sensitivity: 'base' })
  })
  return {
    path: toRelative(root, target),
    entries: rows,
    truncated: entries.length > MAX_ENTRIES,
  }
}

function decodeText(buffer) {
  if (buffer.includes(0)) return null
  const text = buffer.toString('utf8')
  // A lossy decode reintroduces replacement characters; treat that as binary.
  if (text.includes('\uFFFD') && !buffer.includes(Buffer.from('\uFFFD'))) return null
  // Editors should not see the byte-order mark as a character: CPython accepts a
  // BOM in a .py file, and a stray U+FEFF breaks ast.parse and off-by-one columns.
  return text.charCodeAt(0) === 0xFEFF ? text.slice(1) : text
}

/** Read a text file for editing. Binary and oversized files report a readable reason. */
export async function readTextFile(root, relPath) {
  const target = joinUnderRoot(root, relPath)
  if (target === null) throw new FileError('outside-root', 'Path escapes the workspace root.', 403)
  let info
  try {
    info = await stat(target)
  } catch {
    throw new FileError('not-found', 'That file no longer exists.', 404)
  }
  if (!info.isFile()) throw new FileError('not-file', 'That path is not a file.', 400)
  if (info.size > MAX_EDIT_BYTES) throw new FileError('too-large', `Files above ${Math.floor(MAX_EDIT_BYTES / 1024)} KB cannot be edited here.`, 413)
  if (!isInsideRootReal(root, target)) throw new FileError('outside-root', 'Path resolves outside the workspace root.', 403)
  const buffer = await readFile(target)
  const text = decodeText(buffer)
  if (text === null) throw new FileError('binary', 'This looks like a binary file.', 415)
  const crlf = text.includes('\r\n')
  return {
    path: toRelative(root, target),
    text: crlf ? text.replace(/\r\n/g, '\n') : text,
    eol: crlf ? '\r\n' : '\n',
    mtimeMs: info.mtimeMs,
    size: info.size,
    digest: createHash('sha256').update(buffer).digest('hex'),
  }
}

/** Save text atomically. A changed mtime fails the save so the editor never overwrites silently. */
export async function writeTextFile(root, relPath, text, { expectedMtimeMs = 0, create = false } = {}) {
  const target = joinUnderRoot(root, relPath)
  if (target === null) throw new FileError('outside-root', 'Path escapes the workspace root.', 403)
  if (typeof text !== 'string') throw new FileError('invalid-request', 'Expected a text body.', 400)
  if (Buffer.byteLength(text, 'utf8') > MAX_EDIT_BYTES) throw new FileError('too-large', 'That content is too large to save here.', 413)
  let info = null
  try {
    info = await stat(target)
  } catch {
    info = null
  }
  if (info === null) {
    if (!create) throw new FileError('not-found', 'That file no longer exists.', 404)
    if (!isInsideRootReal(root, dirname(target))) throw new FileError('outside-root', 'Path resolves outside the workspace root.', 403)
    await mkdir(dirname(target), { recursive: true })
  } else {
    if (!info.isFile()) throw new FileError('not-file', 'That path is not a file.', 400)
    if (!isInsideRootReal(root, target)) throw new FileError('outside-root', 'Path resolves outside the workspace root.', 403)
    const expected = Number(expectedMtimeMs)
    if (Number.isFinite(expected) && expected > 0 && Math.abs(info.mtimeMs - expected) > 1) {
      throw new FileError('stale', 'The file changed on disk since it was opened.', 409)
    }
  }
  const temporary = join(dirname(target), `.${basename(target)}.dsh-code-editor-${process.pid}.tmp`)
  try {
    await writeFile(temporary, text, { encoding: 'utf8' })
    await rename(temporary, target)
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => {})
    throw new FileError('write-failed', error?.message ?? 'Cannot write the file.', 500)
  }
  const after = await stat(target)
  return { path: toRelative(root, target), mtimeMs: after.mtimeMs, size: after.size }
}

function scoreMatch(path, query) {
  const haystack = path.toLowerCase()
  const needle = query.toLowerCase()
  if (needle === '') return 1
  const direct = haystack.lastIndexOf(needle)
  if (direct < 0) return 0
  // Prefer matches in the file name, then earlier in the path.
  const base = path.slice(path.lastIndexOf('/') + 1).toLowerCase()
  const inBase = base.includes(needle) ? 100 : 0
  return inBase + Math.max(0, 40 - haystack.length / 20 - direct / 100)
}

/** Bounded recursive walk used by quick open (Ctrl+P). */
export async function searchFiles(root, query = '') {
  const needle = typeof query === 'string' ? query.trim() : ''
  const found = []
  let scanned = 0
  const queue = [root]
  while (queue.length > 0 && scanned < MAX_WALK_FILES && found.length < 400) {
    const directory = queue.shift()
    let entries
    try {
      entries = await readdir(directory, { withFileTypes: true })
    } catch {
      continue
    }
    for (const dirent of entries) {
      if (scanned >= MAX_WALK_FILES) break
      if (dirent.isDirectory()) {
        if (WALK_SKIP.has(dirent.name)) continue
        queue.push(join(directory, dirent.name))
        continue
      }
      if (!dirent.isFile()) continue
      scanned += 1
      const absolute = join(directory, dirent.name)
      const rel = toRelative(root, absolute)
      const score = scoreMatch(rel, needle)
      if (score > 0) found.push({ path: rel, score })
    }
  }
  found.sort((left, right) => right.score - left.score || left.path.length - right.path.length || left.path.localeCompare(right.path))
  return { files: found.slice(0, 100).map((item) => item.path), scanned, truncated: scanned >= MAX_WALK_FILES }
}

export function exists(path) {
  return existsSync(path)
}

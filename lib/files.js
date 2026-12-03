// Filesystem operations for the code editor: list one directory level, read a
// text file, save it atomically, and walk the tree for quick open.
import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { lstat, mkdir, readdir, readFile, rename, rm, stat, unlink, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { isInsideRootReal, joinUnderRoot, toRelative } from './paths.js'

export const MAX_EDIT_BYTES = 2 * 1024 * 1024
const MAX_ENTRIES = 2000
// One skip list for quick open, content search and definition scans: virtual
// environments, build output, caches and VCS metadata never contain user source.
const WALK_SKIP = new Set([
  'node_modules', '.git', '.hg', '.svn', '.venv', 'venv', '__pycache__',
  '.pytest_cache', '.mypy_cache', 'dist', 'build', 'coverage', '.next', '.turbo',
  '.cache', 'target', '.idea', '.gradle', 'bower_components', '.ce-trash',
])
const MAX_WALK_FILES = 8000

const hasSkippedSegment = (relativePath) => String(relativePath).split('/').some((segment) => WALK_SKIP.has(segment))

/** Tracked plus unignored-untracked files, or null when `root` is not a git repo. */
function gitListFiles(root) {
  return new Promise((resolvePromise) => {
    try {
      execFile('git', ['-C', root, 'ls-files', '-z', '-co', '--exclude-standard'], {
        windowsHide: true,
        maxBuffer: 16 * 1024 * 1024,
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' },
      }, (error, stdout) => {
        if (error) { resolvePromise(null); return }
        resolvePromise(String(stdout).split('\u0000').filter((item) => item !== ''))
      })
    } catch {
      resolvePromise(null)
    }
  })
}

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
    .filter((dirent) => (dirent.isDirectory() || dirent.isFile()) && dirent.name !== '.ce-trash')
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
  // New files go through the same strict name/path validation as mkdir/rename/delete.
  const relative = create === true ? normalizeRelative(relPath) : relPath
  const target = joinUnderRoot(root, relative)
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

/** Characters Windows refuses in a file name; POSIX hosts accept them but the API stays portable. */
const INVALID_NAME = /[<>:"|?*\u0000-\u001f]/
// Device names Windows keeps reserved, with or without an extension (CON.txt).
const RESERVED_NAME = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i
const MAX_SEGMENT_LENGTH = 255

/**
 * Normalize a client-supplied root-relative path for the mutation API.
 * - empty / "." / "/" mean the workspace root itself -> 403 root-protected
 * - absolute paths, drive letters and UNC prefixes -> 403 outside-root
 * - any ".." segment -> 400 invalid-request (never silently folded away)
 * - names the filesystem cannot hold (chars, trailing dot/space, Windows device
 *   names, segments above 255 chars) -> 400 invalid-request
 */
function normalizeRelative(relPath) {
  // Never trim: a trailing space would make the request path differ from the path
  // actually touched (and Windows silently drops it), so it must be rejected below.
  const raw = typeof relPath === 'string' ? relPath.replace(/\\/g, '/') : ''
  if (raw === '' || raw === '/' || raw === '.') {
    throw new FileError('root-protected', 'The workspace root itself cannot be created, renamed or deleted.', 403)
  }
  if (raw.trim() === '') {
    throw new FileError('invalid-request', 'That path contains no file or folder name.', 400)
  }
  if (raw.startsWith('/') || /^[a-zA-Z]:/.test(raw)) {
    throw new FileError('outside-root', 'Path escapes the workspace root.', 403)
  }
  const segments = raw.split('/').filter((segment) => segment !== '' && segment !== '.')
  if (segments.length === 0) {
    throw new FileError('root-protected', 'The workspace root itself cannot be created, renamed or deleted.', 403)
  }
  for (const segment of segments) {
    if (segment === '..') {
      throw new FileError('invalid-request', 'Paths inside the workspace cannot contain ".." segments.', 400)
    }
  }
  for (const segment of segments) {
    if (INVALID_NAME.test(segment) || /[. ]$/.test(segment)) {
      throw new FileError('invalid-request', 'That name contains characters the filesystem does not allow.', 400)
    }
    if (segment.length > MAX_SEGMENT_LENGTH) {
      throw new FileError('invalid-request', `Each path segment must be at most ${MAX_SEGMENT_LENGTH} characters.`, 400)
    }
    if (RESERVED_NAME.test(segment.split('.')[0])) {
      throw new FileError('invalid-request', 'That name is reserved on Windows.', 400)
    }
  }
  return segments.join('/')
}

/** True when `target` can be used as a real directory inside the root. */
function insideDirectory(root, target) {
  return isInsideRootReal(root, target)
}

/**
 * Create a folder, including any missing parents (`a/b/c`), one verified segment
 * at a time so a symlinked parent can never write outside the root.
 */
export async function createDirectory(root, relPath) {
  const normalized = normalizeRelative(relPath)
  const target = joinUnderRoot(root, normalized)
  if (target === null) throw new FileError('outside-root', 'Path escapes the workspace root.', 403)
  if (existsSync(target)) throw new FileError('exists', 'A file or folder with that name already exists.', 409)
  const segments = normalized.split('/')
  let current = resolve(root)
  for (let index = 0; index < segments.length; index += 1) {
    const next = join(current, segments[index])
    const last = index === segments.length - 1
    let info = null
    try {
      info = await lstat(next)
    } catch {
      info = null
    }
    if (info !== null) {
      let isDirectory = info.isDirectory()
      if (info.isSymbolicLink()) {
        if (!insideDirectory(root, dirname(next))) throw new FileError('outside-root', 'Path resolves outside the workspace root.', 403)
        let real = null
        try {
          real = await stat(next)
        } catch {
          real = null
        }
        if (real === null || !real.isDirectory()) {
          throw new FileError('exists', 'A file with that name already exists.', 409)
        }
        if (!insideDirectory(root, next)) throw new FileError('outside-root', 'Path resolves outside the workspace root.', 403)
        isDirectory = true
      } else if (!isDirectory) {
        throw new FileError('exists', 'A file with that name already exists.', 409)
      } else if (!insideDirectory(root, next)) {
        throw new FileError('outside-root', 'Path resolves outside the workspace root.', 403)
      }
      if (!isDirectory) throw new FileError('exists', 'A file with that name already exists.', 409)
      current = next
      continue
    }
    try {
      await mkdir(next)
    } catch (error) {
      if (error?.code === 'EEXIST') {
        if (last) throw new FileError('exists', 'A file or folder with that name already exists.', 409)
      } else if (error?.code === 'ENOENT') {
        throw new FileError('not-found', 'The parent folder does not exist.', 400)
      } else {
        throw new FileError('write-failed', error?.message ?? 'Cannot create the folder.', 500)
      }
    }
    if (!insideDirectory(root, next)) throw new FileError('outside-root', 'Path resolves outside the workspace root.', 403)
    current = next
  }
  return { path: toRelative(root, target) }
}

/** Rename or move a file or folder inside the root. The destination must not exist. */
export async function renamePath(root, from, to) {
  const fromRel = normalizeRelative(from)
  const toRel = normalizeRelative(to)
  const fromTarget = joinUnderRoot(root, fromRel)
  const toTarget = joinUnderRoot(root, toRel)
  if (fromTarget === null || toTarget === null) throw new FileError('outside-root', 'Path escapes the workspace root.', 403)
  const fromInfo = await lstat(fromTarget).catch(() => null)
  if (fromInfo === null) throw new FileError('not-found', 'That file or folder no longer exists.', 404)
  if (fromInfo.isSymbolicLink()) {
    if (!insideDirectory(root, dirname(fromTarget))) throw new FileError('outside-root', 'Path resolves outside the workspace root.', 403)
  } else if (!insideDirectory(root, fromTarget)) {
    throw new FileError('outside-root', 'Path resolves outside the workspace root.', 403)
  }
  if (fromRel === toRel) return { from: toRelative(root, fromTarget), path: toRelative(root, toTarget), unchanged: true }
  if (existsSync(toTarget)) throw new FileError('exists', 'A file or folder with that name already exists.', 409)
  const parent = dirname(toTarget)
  let parentInfo = null
  try {
    parentInfo = await stat(parent)
  } catch {
    parentInfo = null
  }
  if (parentInfo === null || !parentInfo.isDirectory()) {
    throw new FileError('not-found', 'The target folder does not exist.', 400)
  }
  if (!isInsideRootReal(root, parent)) throw new FileError('outside-root', 'Path resolves outside the workspace root.', 403)
  try {
    await rename(fromTarget, toTarget)
  } catch (error) {
    if (error?.code === 'ENOENT') throw new FileError('not-found', 'That file or folder no longer exists.', 404)
    if (error?.code === 'EINVAL') throw new FileError('invalid-request', 'A folder cannot be moved inside itself.', 400)
    if (error?.code === 'EEXIST' || error?.code === 'EPERM') throw new FileError('exists', 'A file or folder with that name already exists.', 409)
    throw new FileError('write-failed', error?.message ?? 'Cannot rename that path.', 500)
  }
  return { from: toRelative(root, fromTarget), path: toRelative(root, toTarget) }
}

/**
 * Delete one path. `lstat` decides the type first: a symlink is unlinked without
 * touching its target, a real directory needs explicit `recursive` when non-empty,
 * and a plain file is unlinked.
 */
export async function deletePath(root, relPath, recursive = false) {
  const normalized = normalizeRelative(relPath)
  const target = joinUnderRoot(root, normalized)
  if (target === null) throw new FileError('outside-root', 'Path escapes the workspace root.', 403)
  const info = await lstat(target).catch(() => null)
  if (info === null) throw new FileError('not-found', 'That file or folder no longer exists.', 404)
  const parent = dirname(target)
  if (info.isSymbolicLink()) {
    // Unlink the link itself; never follow it, even when it points outside the root.
    if (!insideDirectory(root, parent)) throw new FileError('outside-root', 'Path resolves outside the workspace root.', 403)
    try {
      await unlink(target)
    } catch (error) {
      if (error?.code === 'ENOENT') throw new FileError('not-found', 'That file or folder no longer exists.', 404)
      throw new FileError('write-failed', error?.message ?? 'Cannot delete that path.', 500)
    }
    return { path: toRelative(root, target), kind: 'symlink' }
  }
  if (!insideDirectory(root, target)) throw new FileError('outside-root', 'Path resolves outside the workspace root.', 403)
  if (info.isDirectory()) {
    let entries = []
    try {
      entries = await readdir(target)
    } catch (error) {
      throw new FileError('read-failed', error?.message ?? 'Cannot read that folder.', 500)
    }
    if (entries.length > 0 && recursive !== true) {
      throw new FileError('not-empty', 'That folder is not empty.', 409)
    }
    try {
      await rm(target, { recursive: true, force: false })
    } catch (error) {
      if (error?.code === 'ENOENT') throw new FileError('not-found', 'That file or folder no longer exists.', 404)
      throw new FileError('write-failed', error?.message ?? 'Cannot delete that path.', 500)
    }
    return { path: toRelative(root, target), kind: 'directory' }
  }
  try {
    await unlink(target)
  } catch (error) {
    if (error?.code === 'ENOENT') throw new FileError('not-found', 'That file or folder no longer exists.', 404)
    throw new FileError('write-failed', error?.message ?? 'Cannot delete that path.', 500)
  }
  return { path: toRelative(root, target), kind: 'file' }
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

const GREP_MAX_TEXT = 400
const GREP_SORT = (left, right) => (left < right ? -1 : left > right ? 1 : 0)

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * Bounded, literal content search for the workspace search panel. Case-insensitive
 * by default; `caseSensitive` and `wholeWord` are opt-in switches. One result per
 * matching line, sorted by path then line; unreadable and oversized files are
 * skipped, the walk uses the shared WALK_SKIP list, and the scan stops once the
 * file or result budget is spent.
 */
export async function grepFiles(root, query, {
  caseSensitive = false,
  wholeWord = false,
  maxResults = 1000,
  maxFiles = 3000,
  maxBytes = 1024 * 1024,
  respectGitignore = true,
} = {}) {
  const needle = typeof query === 'string' ? query.trim() : ''
  if (needle === '') return { results: [], truncated: false, scanned: 0 }
  const escaped = escapeRegExp(needle)
  const body = wholeWord === true ? `(?<![A-Za-z0-9_])(?:${escaped})(?![A-Za-z0-9_])` : escaped
  let pattern
  try {
    pattern = new RegExp(body, caseSensitive === true ? '' : 'i')
  } catch {
    return { results: [], truncated: false, scanned: 0 }
  }
  const results = []
  let scanned = 0
  let truncated = false
  // In a git repository the candidate set is tracked plus unignored files, so
  // `.gitignore`, `.git/`, node_modules and `.ce-trash` are excluded by git itself.
  const candidates = respectGitignore === false ? null : await gitListFiles(root)
  if (candidates !== null) {
    const files = [...new Set(candidates)]
      .map((item) => String(item).replace(/\\/g, '/'))
      .filter((item) => item !== '' && !hasSkippedSegment(item))
      .sort(GREP_SORT)
    for (const relative of files) {
      if (scanned >= maxFiles || results.length >= maxResults) {
        truncated = true
        break
      }
      const absolute = joinUnderRoot(root, relative)
      if (absolute === null) continue
      let info
      try {
        info = await stat(absolute)
      } catch {
        continue
      }
      if (!info.isFile()) continue
      scanned += 1
      if (info.size > maxBytes) continue
      let buffer
      try {
        buffer = await readFile(absolute)
      } catch {
        continue
      }
      const text = decodeText(buffer)
      if (text === null) continue
      const lines = text.split('\n')
      for (let index = 0; index < lines.length; index += 1) {
        const found = pattern.exec(lines[index])
        if (found === null) continue
        results.push({
          path: relative,
          line: index + 1,
          column: found.index + 1,
          text: lines[index].replace(/\s+$/, '').slice(0, GREP_MAX_TEXT),
        })
        if (results.length >= maxResults) {
          truncated = true
          break
        }
      }
    }
    results.sort((left, right) => GREP_SORT(left.path, right.path) || left.line - right.line || left.column - right.column)
    return { results, truncated, scanned }
  }
  const queue = [root]
  while (queue.length > 0) {
    if (scanned >= maxFiles || results.length >= maxResults) {
      truncated = true
      break
    }
    const directory = queue.shift()
    let entries
    try {
      entries = await readdir(directory, { withFileTypes: true })
    } catch {
      continue
    }
    entries.sort((left, right) => GREP_SORT(left.name, right.name))
    for (const dirent of entries) {
      if (scanned >= maxFiles || results.length >= maxResults) {
        truncated = true
        break
      }
      if (dirent.isDirectory()) {
        if (WALK_SKIP.has(dirent.name)) continue
        queue.push(join(directory, dirent.name))
        continue
      }
      if (!dirent.isFile()) continue
      const absolute = join(directory, dirent.name)
      let info
      try {
        info = await stat(absolute)
      } catch {
        continue
      }
      scanned += 1
      if (info.size > maxBytes) continue
      let buffer
      try {
        buffer = await readFile(absolute)
      } catch {
        continue
      }
      const text = decodeText(buffer)
      if (text === null) continue
      const relative = toRelative(root, absolute)
      const lines = text.split('\n')
      for (let index = 0; index < lines.length; index += 1) {
        const found = pattern.exec(lines[index])
        if (found === null) continue
        results.push({
          path: relative,
          line: index + 1,
          column: found.index + 1,
          text: lines[index].replace(/\s+$/, '').slice(0, GREP_MAX_TEXT),
        })
        if (results.length >= maxResults) {
          truncated = true
          break
        }
      }
    }
  }
  results.sort((left, right) => GREP_SORT(left.path, right.path) || left.line - right.line || left.column - right.column)
  return { results, truncated, scanned }
}

export function exists(path) {
  return existsSync(path)
}

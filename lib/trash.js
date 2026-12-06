// Workspace-local recycle bin: deleted paths are moved into `<root>/.ce-trash`
// with a JSON sidecar so they can be listed and restored from the plugin.
// This is not the operating system recycle bin.
import { cp, lstat, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { spawn } from 'node:child_process'
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path'
import { FileError } from './files.js'

export const TRASH_DIR = '.ce-trash'
const META_SUFFIX = '.json'
const SYSTEM_TRASH_TIMEOUT_MS = 15000
const WINDOWS_SYSTEM_SCRIPT = [
  'Add-Type -TypeDefinition @\'',
  'using System;',
  'using System.Runtime.InteropServices;',
  'public static class CeShellRecycle {',
  '  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]',
  '  public struct SHFILEOPSTRUCT {',
  '    public IntPtr hwnd;',
  '    public uint wFunc;',
  '    public string pFrom;',
  '    public string pTo;',
  '    public ushort fFlags;',
  '    public bool fAnyOperationsAborted;',
  '    public IntPtr hNameMappings;',
  '    public string lpszProgressTitle;',
  '  }',
  '  [DllImport("shell32.dll", CharSet = CharSet.Unicode)]',
  '  public static extern int SHFileOperation(ref SHFILEOPSTRUCT op);',
  '  public static int Recycle(string path) {',
  '    SHFILEOPSTRUCT op = new SHFILEOPSTRUCT();',
  '    op.wFunc = 3; /* FO_DELETE */',
  '    op.pFrom = path + "\\0\\0";',
  '    /* FOF_ALLOWUNDO | FOF_NOCONFIRMATION | FOF_SILENT | FOF_NOERRORUI | FOF_NO_UI */',
  '    op.fFlags = 0x0040 | 0x0010 | 0x0004 | 0x0400 | 0x0200;',
  '    return SHFileOperation(ref op);',
  '  }',
  '}',
  '\'@',
  'exit [CeShellRecycle]::Recycle($env:CE_TRASH_PATH)',
].join('\n')
const MACOS_SYSTEM_SCRIPT = [
  'on run argv',
  '  tell application "Finder" to delete POSIX file (item 1 of argv)',
  'end run',
].join('\n')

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

export async function movePathWithFallback(from, to, options = {}) {
  const renameImpl = typeof options.rename === 'function' ? options.rename : rename
  const cpImpl = typeof options.cp === 'function' ? options.cp : cp
  try {
    await renameImpl(from, to)
    return { moved: true, method: 'rename' }
  } catch (error) {
    if (error?.code !== 'EXDEV') throw error
    try {
      await cpImpl(from, to, { recursive: true, force: false, errorOnExist: true })
      await rm(from, { recursive: true, force: true })
      return { moved: true, method: 'copy' }
    } catch (copyError) {
      // Never leave a half-copied entry behind; the original source stays intact.
      await rm(to, { recursive: true, force: true }).catch(() => {})
      throw copyError
    }
  }
}

async function movePath(from, to) {
  await movePathWithFallback(from, to)
}

export function windowsSystemTrashScript() {
  return WINDOWS_SYSTEM_SCRIPT
}

// Build an argv array (never a shell string) for the platform's system recycle
// bin. The path is passed via env (Windows) or argv (macOS/Linux), never spliced
// into a command string.
export function buildSystemTrashCommand(platform, target, kind = 'file') {
  if (platform === 'win32') {
    return {
      command: 'powershell.exe',
      args: ['-NoProfile', '-NonInteractive', '-Command', windowsSystemTrashScript()],
      env: { CE_TRASH_PATH: target },
      usesEnvPath: true,
      kind,
    }
  }
  if (platform === 'darwin') {
    return { command: 'osascript', args: ['-e', MACOS_SYSTEM_SCRIPT, target], env: {}, usesEnvPath: false, kind }
  }
  return { command: 'gio', args: ['trash', '--', target], env: {}, usesEnvPath: false, kind }
}

function runSystemCommand(plan, spawnFn) {
  return new Promise((resolvePromise, rejectPromise) => {
    let settled = false
    const fail = (message) => {
      if (settled) return
      settled = true
      rejectPromise(new FileError('system-trash-unavailable', message, 501))
    }
    let child
    try {
      child = spawnFn(plan.command, plan.args, {
        env: { ...process.env, ...plan.env },
        windowsHide: true,
        stdio: ['ignore', 'ignore', 'pipe'],
      })
    } catch (error) {
      fail(`The system recycle bin is unavailable: ${error?.message ?? 'could not start the helper'}. Switch back to the workspace recycle bin.`)
      return
    }
    let stderr = ''
    const timer = setTimeout(() => {
      try { child.kill?.() } catch {}
      fail('The system recycle bin helper timed out. Switch back to the workspace recycle bin.')
    }, SYSTEM_TRASH_TIMEOUT_MS)
    child.stderr?.on?.('data', (chunk) => {
      if (stderr.length < 4000) stderr += String(chunk)
    })
    child.on?.('error', (error) => {
      clearTimeout(timer)
      fail(`The system recycle bin is unavailable: ${error?.message ?? 'helper not found'}. Switch back to the workspace recycle bin.`)
    })
    child.on?.('close', (code) => {
      clearTimeout(timer)
      if (settled) return
      if (code !== 0) {
        fail(`The system recycle bin is unavailable${stderr.trim() !== '' ? `: ${stderr.trim().slice(0, 300)}` : ''}. Switch back to the workspace recycle bin.`)
        return
      }
      settled = true
      resolvePromise()
    })
  })
}

export async function trashPathSystem(root, relPath, options = {}) {
  const { relative, absolute } = resolveInside(root, relPath)
  let info
  try {
    info = await lstat(absolute)
  } catch {
    throw new FileError('not-found', 'That file or folder no longer exists.', 404)
  }
  const kind = kindOf(info)
  const platform = options.platform ?? process.platform
  const plan = buildSystemTrashCommand(platform, absolute, kind)
  const spawnFn = typeof options.spawn === 'function' ? options.spawn : spawn
  await runSystemCommand(plan, spawnFn)
  return { trashed: true, mode: 'system', originalPath: relative, kind }
}

export async function trashPath(root, relPath, options = {}) {
  if (options.mode === 'system') return trashPathSystem(root, relPath, options)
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
    mode: 'workspace',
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

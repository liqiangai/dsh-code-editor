// "Reveal in file manager": open the OS file browser for a workspace file or
// directory. This never changes files on disk; it only launches the platform
// browser (Explorer / Finder / xdg-open) with the path inside the workspace.
import { spawn } from 'node:child_process'
import { realpath, stat } from 'node:fs/promises'
import { dirname, isAbsolute } from 'node:path'
import { FileError } from './files.js'
import { isInsideRootReal, joinUnderRoot, toRelative } from './paths.js'

/**
 * Pure command builder (no spawn) so the dry-run and the unit tests can assert the
 * exact argv. `kind` is 'file' or 'dir'.
 */
export function buildRevealCommand(absolutePath, kind, platform = process.platform) {
  const asDirectory = kind === 'dir'
  if (platform === 'win32') {
    return {
      command: 'explorer.exe',
      args: asDirectory ? [absolutePath] : [`/select,${absolutePath}`],
    }
  }
  if (platform === 'darwin') {
    return { command: 'open', args: ['-R', absolutePath] }
  }
  // Linux has no "select this file" API for xdg-open: open the containing folder,
  // or the directory itself when a directory was requested.
  return {
    command: 'xdg-open',
    args: [asDirectory ? absolutePath : dirname(absolutePath)],
  }
}

/** Resolve a root-relative path to an existing target inside the real root. */
async function resolveRevealTarget(root, relPath) {
  const input = typeof relPath === 'string' ? relPath.trim().replace(/\\/g, '/') : ''
  if (input !== '' && (isAbsolute(input) || /^[a-zA-Z]:/.test(input))) {
    throw new FileError('invalid-request', 'The path must be relative to the workspace root.', 400)
  }
  if (input.split('/').some((segment) => segment === '..')) {
    throw new FileError('outside-root', 'The path must not climb out of the workspace root.', 403)
  }
  const target = joinUnderRoot(root, input === '' ? '.' : input)
  if (target === null) {
    throw new FileError('outside-root', 'Path escapes the workspace root.', 403)
  }
  let info
  try {
    info = await stat(target)
  } catch (error) {
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') {
      throw new FileError('not-found', 'That path no longer exists.', 404)
    }
    throw new FileError('reveal-failed', error?.message ?? 'Cannot inspect the path.', 500)
  }
  let realTarget
  try {
    realTarget = await realpath(target)
  } catch (error) {
    throw new FileError('not-found', error?.message ?? 'That path no longer exists.', 404)
  }
  if (!isInsideRootReal(root, target)) {
    throw new FileError('outside-root', 'Path escapes the workspace root.', 403)
  }
  const kind = info.isDirectory() ? 'dir' : 'file'
  return {
    absolutePath: realTarget,
    directory: kind === 'dir' ? realTarget : dirname(realTarget),
    kind,
  }
}

/**
 * Reveal a workspace path in the platform file manager.
 *
 * Security: only workspace-relative paths are accepted, the real path must stay
 * inside the workspace root, and argv is passed as an argument array (never a shell
 * string). `dryRun` returns the command without launching anything and exists for
 * tests/probes; it does not change files either way.
 */
export async function revealInFileManager({ root, path: relPath, dryRun = false }) {
  const target = await resolveRevealTarget(root, relPath)
  const built = buildRevealCommand(target.absolutePath, target.kind)
  const payload = {
    revealed: true,
    dryRun: dryRun === true,
    path: toRelative(root, target.absolutePath),
    absolutePath: target.absolutePath,
    directory: target.directory,
    kind: target.kind,
    command: built.command,
    args: built.args,
  }
  if (dryRun === true) return payload
  await new Promise((resolve, reject) => {
    let child
    try {
      child = spawn(built.command, built.args, { detached: true, stdio: 'ignore' })
    } catch (error) {
      reject(error)
      return
    }
    child.once('error', reject)
    child.once('spawn', () => {
      // Detach so the editor request finishes immediately. explorer.exe commonly
      // exits with code 1 after handing the request to the shell; that is not a
      // failure because we only wait for the spawn event.
      child.unref()
      resolve()
    })
  }).catch((error) => {
    throw new FileError('unavailable', `Cannot open the file manager: ${error?.message ?? error}`, 501)
  })
  return {
    revealed: true,
    path: payload.path,
    directory: payload.directory,
    kind: target.kind,
  }
}

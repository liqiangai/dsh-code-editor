// Terminal command execution for the code editor.
//
// SECURITY: this runs whatever the user types with the Host user's full privileges.
// It is intentionally a real shell, not a sandbox: only expose it behind an explicit
// user action, never let workspace files or agents drive it, and keep the working
// directory inside the workspace root so `cd /` cannot silently leave the project.
import { realpathSync, statSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import { FileError } from './files.js'
import { runProcess } from './exec.js'
import { isInsideRootReal } from './paths.js'

export const TERMINAL_MAX_COMMAND = 4000
export const TERMINAL_TIMEOUT_MS = 10 * 60 * 1000
const TERMINAL_KILL_GRACE_MS = 2000

/**
 * Streaming decoder for terminal output. Windows console programs can emit GBK bytes
 * even after `chcp 65001` (cmd builtins and legacy tools write to the pipe in the OEM
 * code page), while modern tools emit UTF-8. Try UTF-8 strictly first, keep a trailing
 * incomplete sequence pending until the next chunk, and only then fall back to gb18030.
 */
export function createTerminalDecoder() {
  let pending = Buffer.alloc(0)
  const utf8 = new TextDecoder('utf-8', { fatal: true })
  let gb18030Decoder = null
  const gb18030 = () => {
    if (gb18030Decoder === null) gb18030Decoder = new TextDecoder('gb18030')
    return gb18030Decoder
  }
  const tryUtf8 = (bytes) => {
    try {
      return utf8.decode(bytes)
    } catch {
      return null
    }
  }
  // Length (1..3) of a trailing incomplete UTF-8 sequence whose prefix decodes cleanly.
  const incompleteTailLength = (bytes) => {
    for (let length = Math.min(3, bytes.length); length >= 1; length -= 1) {
      const tail = bytes.subarray(bytes.length - length)
      const lead = tail[0]
      const expected = lead >= 0xc2 && lead <= 0xdf
        ? 2
        : lead >= 0xe0 && lead <= 0xef
          ? 3
          : lead >= 0xf0 && lead <= 0xf4
            ? 4
            : 0
      if (expected === 0 || tail.length >= expected) continue
      let continuation = true
      for (let index = 1; index < tail.length; index += 1) {
        if ((tail[index] & 0xc0) !== 0x80) {
          continuation = false
          break
        }
      }
      if (!continuation) continue
      if (tryUtf8(bytes.subarray(0, bytes.length - length)) !== null) return length
    }
    return 0
  }
  const take = (chunk) => {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk ?? ''), 'utf8')
    return pending.length === 0 ? bytes : Buffer.concat([pending, bytes])
  }
  return {
    push(chunk) {
      const buffer = take(chunk)
      pending = Buffer.alloc(0)
      if (buffer.length === 0) return ''
      const whole = tryUtf8(buffer)
      if (whole !== null) return whole
      const tailLength = incompleteTailLength(buffer)
      if (tailLength > 0) {
        pending = Buffer.from(buffer.subarray(buffer.length - tailLength))
        const prefix = buffer.subarray(0, buffer.length - tailLength)
        return tryUtf8(prefix) ?? gb18030().decode(prefix)
      }
      return gb18030().decode(buffer)
    },
    flush() {
      if (pending.length === 0) return ''
      const text = gb18030().decode(pending)
      pending = Buffer.alloc(0)
      return text
    },
  }
}

/**
 * Build the argv for one shell command. Windows goes through cmd.exe with UTF-8 code
 * page switching; POSIX gets a login shell so `PATH` from the user's profile applies.
 */
export function terminalArgv(command) {
  const text = String(command ?? '')
  if (process.platform === 'win32') {
    return { argv: ['cmd.exe', '/d', '/s', '/c', `chcp 65001>nul & ${text}`], shell: 'cmd' }
  }
  return { argv: ['/bin/sh', '-lc', text], shell: 'sh' }
}

/** Resolve `cwd` (absolute) under a validated workspace root, or throw FileError. */
export function resolveTerminalCwd(root, cwd) {
  const raw = typeof cwd === 'string' ? cwd.trim() : ''
  if (raw === '') return root
  if (!isAbsolute(raw)) throw new FileError('invalid-request', 'The working directory must be absolute.', 400)
  let resolved
  try {
    resolved = realpathSync(raw)
  } catch {
    throw new FileError('not-found', 'The working directory does not exist.', 400)
  }
  let directory = false
  try {
    directory = statSync(resolved).isDirectory()
  } catch {
    directory = false
  }
  if (!directory) throw new FileError('not-found', 'The working directory does not exist.', 400)
  if (!isInsideRootReal(root, resolved)) {
    throw new FileError('outside-root', 'The working directory is outside the workspace root.', 403)
  }
  return resolved
}

/**
 * Run one shell command, streaming stdout/stderr through `onData(kind, text)` and
 * resolving with the exit facts. `signal` aborts the process tree (graceful stop for
 * 2 s, then force), which is what the terminal's stop button relies on.
 */
export async function runShellCommand({ root, cwd, command, env, signal, onData, timeoutMs = TERMINAL_TIMEOUT_MS }) {
  const text = typeof command === 'string' ? command.trim() : ''
  if (text === '') throw new FileError('invalid-request', 'The command is empty.', 400)
  if (text.length > TERMINAL_MAX_COMMAND) {
    throw new FileError('invalid-request', `The command is longer than ${TERMINAL_MAX_COMMAND} characters.`, 400)
  }
  const directory = resolveTerminalCwd(root, cwd)
  const shell = terminalArgv(text)
  const result = await runProcess({
    argv: shell.argv,
    cwd: directory,
    timeoutMs,
    env: env !== null && typeof env === 'object' && !Array.isArray(env) ? env : undefined,
    signal,
    onData,
    rawData: true,
    killGraceMs: TERMINAL_KILL_GRACE_MS,
    // cmd.exe's /c payload already contains its own quotes; letting Node re-quote it
    // breaks `node -e "..."` style commands, so the command line is passed verbatim.
    windowsVerbatimArguments: process.platform === 'win32',
  })
  return {
    ...result,
    cwd: directory,
    shell: shell.shell,
    command: text,
    commandLine: text,
  }
}

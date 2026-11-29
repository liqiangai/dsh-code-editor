// Python execution for the editor: interpreter discovery, command building and a
// bounded child-process run that never leaves a stray process behind.
import { spawn } from 'node:child_process'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

export const DEFAULT_TIMEOUT_MS = 120000
const MAX_OUTPUT_BYTES = 512 * 1024
const PROBE_TIMEOUT_MS = 8000
const SKIP_DIR = /(^|[\\/])(node_modules|\.git|\.hg|\.svn|\.venv|venv|__pycache__|\.pytest_cache|dist|build|coverage|\.next|target)([\\/]|$)/

export function isTestFile(path) {
  const name = String(path).split('/').pop() ?? ''
  return /^(?:test_.+|.+_test|tests)\.py$/i.test(name)
}

function listDir(dir) {
  try {
    return readdirSync(dir)
  } catch {
    return []
  }
}

/** Interpreters to try, in order: explicit config, PATH names, known install roots. */
export function candidateInterpreters(config) {
  const candidates = []
  const configured = typeof config?.interpreter === 'string' ? config.interpreter.trim() : ''
  if (configured !== '') candidates.push(configured)
  candidates.push('python3', 'python')
  const local = join(process.env.LOCALAPPDATA ?? '', 'Programs', 'Python')
  for (const dir of listDir(local)) {
    if (/^Python3\d+$/i.test(dir)) candidates.push(join(local, dir, 'python.exe'))
  }
  for (const dir of listDir('C:\\')) {
    if (/^Python3\d+$/i.test(dir)) candidates.push(join('C:\\', dir, 'python.exe'))
  }
  // The Microsoft Store alias starts the Store instead of running Python.
  return [...new Set(candidates)].filter((candidate) => !/WindowsApps/i.test(candidate))
}

/** Run `python --version` and report the version, or null when it is not a Python 3. */
export function probeInterpreter(command, { spawnImpl = spawn } = {}) {
  return probe(spawnImpl, command)
}

function probe(spawnImpl, command) {
  return new Promise((resolve) => {
    let settled = false
    let output = ''
    const finish = (value) => {
      if (settled) return
      settled = true
      resolve(value)
    }
    let child
    try {
      child = spawnImpl(command, ['--version'], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    } catch {
      finish(null)
      return
    }
    const timer = setTimeout(() => {
      try {
        child.kill()
      } catch {
        /* already gone */
      }
      finish(null)
    }, PROBE_TIMEOUT_MS)
    const onData = (chunk) => {
      if (output.length < 4096) output += String(chunk)
    }
    child.stdout?.on('data', onData)
    child.stderr?.on('data', onData)
    child.on('error', () => {
      clearTimeout(timer)
      finish(null)
    })
    child.on('close', () => {
      clearTimeout(timer)
      const match = /Python\s+(\d+\.\d+\.\d+)/i.exec(output)
      finish(match === null ? null : { command, version: match[1] })
    })
  })
}

/**
 * Resolve one working interpreter. `config.interpreter` wins when it runs; otherwise
 * the first candidate that reports a Python 3 version is used.
 */
export async function resolveInterpreter(config, { spawnImpl = spawn } = {}) {
  for (const command of candidateInterpreters(config)) {
    if (command.includes('\\') || command.includes('/')) {
      if (!existsSync(command)) continue
    }
    const found = await probe(spawnImpl, command)
    if (found !== null) return { ...found, source: config?.interpreter === command ? 'settings' : 'detected' }
  }
  return null
}

/** True when a resolved path may be executed directly (used by tests). */
export function looksExecutable(path) {
  return existsSync(path)
}

/**
 * Build the argv for a run. Test files use pytest when it is importable; the caller
 * retries with `file` when that module is missing.
 */
export function buildRun({ path, mode, interpreter }) {
  if (mode === 'test') {
    return {
      argv: [interpreter, '-u', '-m', 'pytest', '-q', '--no-header', path],
      kind: 'pytest',
    }
  }
  return { argv: [interpreter, '-u', path], kind: 'file' }
}

export function buildUnittestFallback({ path, interpreter }) {
  return { argv: [interpreter, '-u', path], kind: 'unittest-file' }
}

function killTree(child) {
  try {
    if (process.platform === 'win32' && typeof child.pid === 'number') {
      spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true, stdio: 'ignore' })
      return
    }
    child.kill('SIGKILL')
  } catch {
    /* the process already exited */
  }
}

export function shouldSkipPath(relative) {
  return SKIP_DIR.test(`/${String(relative).replace(/\\/g, '/')}`)
}

/**
 * Run one command with captured output. Resolves with exit facts even for a
 * timeout, a missing executable or an oversized stream. `input` is written to
 * stdin and closed; `onData` sees every chunk as it arrives; an abort signal
 * terminates the child and settles with `cancelled: true`.
 */
export function runProcess({ argv, cwd, timeoutMs = DEFAULT_TIMEOUT_MS, env, spawnImpl = spawn, input, onData, signal }) {
  const started = Date.now()
  return new Promise((resolve) => {
    let stdout = ''
    let stderr = ''
    let truncated = false
    let timedOut = false
    let cancelled = false
    let settled = false
    const finish = (value) => {
      if (settled) return
      settled = true
      resolve({ ...value, stdout, stderr, truncated, timedOut, cancelled, durationMs: Date.now() - started })
    }
    let child
    const useStdin = typeof input === 'string'
    try {
      child = spawnImpl(argv[0], argv.slice(1), {
        cwd,
        windowsHide: true,
        stdio: [useStdin ? 'pipe' : 'ignore', 'pipe', 'pipe'],
        env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUNBUFFERED: '1', ...env },
      })
    } catch (error) {
      finish({ code: null, signal: null, error: error?.message ?? 'spawn failed' })
      return
    }
    if (useStdin && child.stdin !== undefined && child.stdin !== null) {
      child.stdin.on('error', () => {})
      child.stdin.end(input)
    }
    const append = (target, chunk) => {
      const text = Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk)
      if (typeof onData === 'function') {
        try {
          onData(target, text)
        } catch {
          /* a broken consumer must not break the run */
        }
      }
      if (target === 'stdout') {
        if (stdout.length + text.length > MAX_OUTPUT_BYTES) {
          truncated = true
          stdout += text.slice(0, Math.max(0, MAX_OUTPUT_BYTES - stdout.length))
          return
        }
        stdout += text
      } else {
        if (stderr.length + text.length > MAX_OUTPUT_BYTES) {
          truncated = true
          stderr += text.slice(0, Math.max(0, MAX_OUTPUT_BYTES - stderr.length))
          return
        }
        stderr += text
      }
    }
    child.stdout?.on('data', (chunk) => append('stdout', chunk))
    child.stderr?.on('data', (chunk) => append('stderr', chunk))
    const onAbort = () => {
      cancelled = true
      killTree(child)
    }
    if (signal !== undefined && signal !== null) {
      if (signal.aborted === true) onAbort()
      else signal.addEventListener('abort', onAbort, { once: true })
    }
    const timer = setTimeout(() => {
      timedOut = true
      killTree(child)
    }, Math.max(1000, Number(timeoutMs) || DEFAULT_TIMEOUT_MS))
    child.on('error', (error) => {
      clearTimeout(timer)
      signal?.removeEventListener?.('abort', onAbort)
      finish({ code: null, signal: null, error: error?.message ?? 'spawn failed' })
    })
    child.on('close', (code, signalName) => {
      clearTimeout(timer)
      signal?.removeEventListener?.('abort', onAbort)
      finish({ code: typeof code === 'number' ? code : null, signal: signalName ?? null })
    })
  })
}

/** One run: resolve interpreter, run, and fall back when pytest is unavailable. */
export async function runPython({ root, path, mode, config, spawnImpl = spawn, program, args = [], env = {}, cwd, interpreterPath }) {
  const override = typeof interpreterPath === 'string' && interpreterPath.trim() !== '' ? interpreterPath.trim() : null
  const interpreter = override === null
    ? await resolveInterpreter(config, { spawnImpl })
    : await probeInterpreter(override, { spawnImpl })
  if (interpreter === null) {
    return {
      ok: false,
      error: 'no-interpreter',
      message: override === null
        ? 'No working Python 3 interpreter was found.'
        : `The interpreter in the run configuration does not run: ${override}`,
      interpreter: null,
    }
  }
  const absolute = join(root, ...String(path).split('/'))
  const base = {
    interpreter: interpreter.command,
    interpreterVersion: interpreter.version,
    timedOut: false,
    truncated: false,
    durationMs: 0,
    stdout: '',
    stderr: '',
    code: null,
  }

  if (mode === 'test' && !(await pytestAvailable(interpreter.command, spawnImpl))) {
    let source = ''
    try {
      source = readFileSync(absolute, 'utf8')
    } catch {
      source = ''
    }
    if (!/\bunittest\b/.test(source)) {
      return {
        ...base,
        ok: false,
        passed: false,
        error: 'pytest-missing',
        fallback: null,
        command: [interpreter.command, '-u', '-m', 'pytest', '-q', absolute],
        commandLine: `"${interpreter.command}" -u -m pytest -q "${absolute}"`,
        message: `pytest is not installed for ${interpreter.command}. Install it with:\n  "${interpreter.command}" -m pip install pytest`,
      }
    }
    const fallbackRun = buildUnittestFallback({ path: absolute, interpreter: interpreter.command })
    const result = await runProcess({ argv: fallbackRun.argv, cwd: root, timeoutMs: config?.timeoutMs, spawnImpl })
    return {
      ...result,
      interpreter: interpreter.command,
      interpreterVersion: interpreter.version,
      ok: result.code !== null && !result.timedOut,
      passed: result.code === 0,
      command: fallbackRun.argv,
      commandLine: fallbackRun.argv.join(' '),
      fallback: 'unittest-file',
      note: 'pytest is not installed; ran the file directly with unittest.',
    }
  }

  const target = typeof program === 'string' && program !== '' ? program : absolute
  const runArgs = Array.isArray(args) ? args.filter((item) => typeof item === 'string').slice(0, 50) : []
  const argv = [interpreter.command, '-u', target, ...runArgs]
  const runCwd = typeof cwd === 'string' && cwd !== '' ? cwd : root
  const result = await runProcess({ argv, cwd: runCwd, timeoutMs: config?.timeoutMs, env, spawnImpl })
  return {
    ...result,
    interpreter: interpreter.command,
    interpreterVersion: interpreter.version,
    ok: result.code !== null && !result.timedOut,
    passed: result.code === 0,
    command: argv,
    commandLine: argv.map((part) => (/\s/.test(part) ? `"${part}"` : part)).join(' '),
    fallback: null,
  }
}

const pytestCache = new Map()

/** pytest is importable for this interpreter (cached for a minute). */
export async function pytestAvailable(command, spawnImpl = spawn) {
  const cached = pytestCache.get(command)
  if (cached !== undefined && Date.now() - cached.at < 60000) return cached.available
  const result = await runProcess({ argv: [command, '-c', 'import pytest'], cwd: process.cwd(), timeoutMs: 15000, spawnImpl })
  const available = result.code === 0
  pytestCache.set(command, { at: Date.now(), available })
  return available
}

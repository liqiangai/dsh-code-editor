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

/**
 * End a child process tree. With `graceMs > 0` it asks nicely first (SIGTERM, or
 * `taskkill` without /f on Windows) and only then forces it, which lets shell
 * commands clean up before the terminal's stop button says "stopped".
 */
function terminateTree(child, graceMs = 0) {
  const pid = child?.pid
  const force = () => killTree(child)
  if (!(Number(graceMs) > 0)) {
    force()
    return
  }
  try {
    if (process.platform === 'win32' && typeof pid === 'number') {
      spawn('taskkill', ['/pid', String(pid), '/t'], { windowsHide: true, stdio: 'ignore' })
    } else {
      child.kill('SIGTERM')
    }
  } catch {
    /* fall through to the forced kill */
  }
  const timer = setTimeout(force, Number(graceMs))
  if (typeof timer.unref === 'function') timer.unref()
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
export function runProcess({ argv, cwd, timeoutMs = DEFAULT_TIMEOUT_MS, env, spawnImpl = spawn, input, onData, signal, killGraceMs = 0, windowsVerbatimArguments = false, rawData = false }) {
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
        windowsVerbatimArguments,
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
          // Terminal callers need the original bytes: Windows tools can emit GBK even
          // after `chcp 65001`, so they decode with their own streaming decoder.
          onData(target, rawData ? (Buffer.isBuffer(chunk) ? chunk : Buffer.from(text, 'utf8')) : text)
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
      terminateTree(child, killGraceMs)
    }
    if (signal !== undefined && signal !== null) {
      if (signal.aborted === true) onAbort()
      else signal.addEventListener('abort', onAbort, { once: true })
    }
    const timer = setTimeout(() => {
      timedOut = true
      terminateTree(child, killGraceMs)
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

  if (mode === 'test') {
    const hasPytest = await pytestAvailable(interpreter.command, spawnImpl)
    const target = typeof program === 'string' && program !== '' ? program : absolute
    const runArgs = Array.isArray(args) ? args.filter((item) => typeof item === 'string').slice(0, 50) : []
    const runCwd = typeof cwd === 'string' && cwd !== '' ? cwd : root
    if (!hasPytest) {
      let source = ''
      try {
        source = readFileSync(absolute, 'utf8')
      } catch {
        source = ''
      }
      // pytest fixtures/parametrize/marks cannot be emulated; be honest instead of
      // pretending a plain runner covered them.
      if (usesPytestFeatures(source)) {
        return {
          ...base,
          ok: false,
          passed: false,
          error: 'pytest-missing',
          fallback: null,
          runner: null,
          command: [interpreter.command, '-u', '-m', 'pytest', '-q', absolute],
          commandLine: `"${interpreter.command}" -u -m pytest -q "${absolute}"`,
          message: `pytest is not installed for ${interpreter.command} and this file needs pytest features. Install it with:\n  "${interpreter.command}" -m pip install pytest`,
        }
      }
      // Only a real unittest.TestCase can run through `python -m unittest`; plain
      // test_* functions use the built-in fallback runner instead of silently running
      // the file as a script (which executed 0 tests and looked like a pass).
      const hasTestCase = /\bunittest\s*\.\s*TestCase\b/.test(source) || /\bclass\s+\w+\s*\([^)]*\bTestCase\b[^)]*\)/.test(source)
      if (!hasTestCase) {
        const argv = [interpreter.command, '-u', '-c', FALLBACK_SCRIPT, absolute]
        const result = await runProcess({ argv, cwd: runCwd, timeoutMs: config?.timeoutMs, spawnImpl })
        const parsed = parseFallbackResults(result.stdout)
        const ran = parsed.length
        const failed = parsed.filter((row) => row.passed !== true).length
        const importFailed = /^FALLBACK_FAIL <import>/m.test(String(result.stdout ?? ''))
        const noTests = ran === 0 && !importFailed
        return {
          ...result,
          interpreter: interpreter.command,
          interpreterVersion: interpreter.version,
          ok: !noTests && result.code !== null && !result.timedOut,
          passed: !noTests && failed === 0 && result.code === 0,
          error: noTests ? 'no-tests-run' : undefined,
          message: noTests ? 'The built-in fallback runner found no test_* functions to run.' : undefined,
          runner: 'fallback',
          fallback: 'builtin',
          ran,
          results: parsed,
          command: [interpreter.command, '-u', '-c', '<built-in fallback runner>', absolute],
          commandLine: `"${interpreter.command}" -u -c "<built-in fallback runner>" "${absolute}"`,
          note: noTests
            ? 'The built-in fallback runner executed 0 tests.'
            : 'pytest is not installed; ran plain test_* functions with the built-in runner.',
        }
      }
      const fallbackRun = buildUnittestFallback({ path: target, interpreter: interpreter.command })
      const result = await runProcess({ argv: fallbackRun.argv, cwd: runCwd, timeoutMs: config?.timeoutMs, spawnImpl })
      // A file without a unittest.main() call can exit 0 without printing any
      // "Ran N tests" line; that must be no-tests-run, never a pass.
      const ran = testRanCount(result)
      const noTests = noTestsRan(result) || ran === 0
      return {
        ...result,
        interpreter: interpreter.command,
        interpreterVersion: interpreter.version,
        ok: !noTests && result.code !== null && !result.timedOut,
        passed: !noTests && result.code === 0,
        error: noTests ? 'no-tests-run' : undefined,
        message: noTests
          ? 'The unittest fallback ran 0 tests. Add `if __name__ == "__main__": unittest.main()` or install pytest.'
          : undefined,
        command: fallbackRun.argv,
        commandLine: fallbackRun.argv.join(' '),
        fallback: 'unittest-file',
        note: noTests ? 'unittest executed 0 tests.' : 'pytest is not installed; ran the file directly with unittest.',
        ran: testRanCount(result),
      }
    }
    const argv = [interpreter.command, '-u', '-m', 'pytest', '-q', '--no-header', target, ...runArgs]
    const result = await runProcess({ argv, cwd: runCwd, timeoutMs: config?.timeoutMs, env, spawnImpl })
    const noTests = noTestsRan(result)
    return {
      ...result,
      interpreter: interpreter.command,
      interpreterVersion: interpreter.version,
      ok: !noTests && result.code !== null && !result.timedOut,
      passed: !noTests && result.code === 0,
      error: noTests ? 'no-tests-run' : undefined,
      message: noTests ? 'pytest collected no tests; nothing was executed.' : undefined,
      command: argv,
      commandLine: argv.map((part) => (/\s/.test(part) ? `"${part}"` : part)).join(' '),
      fallback: null,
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

/** Number of tests a unittest fallback actually executed (`Ran N test(s)`). */
export function testRanCount(result) {
  const text = `${result?.stdout ?? ''}\n${result?.stderr ?? ''}`
  const match = /Ran (\d+) tests?/i.exec(text)
  return match === null ? 0 : Number(match[1])
}

/**
 * True when a runner finished without executing a single test: pytest's
 * "collected 0 items" / "no tests ran", or unittest's "Ran 0 tests". Reporting
 * these as a pass was the Test Explorer false-positive bug.
 */
export function noTestsRan(result) {
  const text = `${result?.stdout ?? ''}\n${result?.stderr ?? ''}`
  return /collected 0 items/i.test(text) || /no tests ran/i.test(text) || /Ran 0 tests?/i.test(text)
}

/** pytest is importable for this interpreter (cached for a minute). */
export async function pytestAvailable(command, spawnImpl = spawn) {
  const cached = pytestCache.get(command)
  if (cached !== undefined && Date.now() - cached.at < 60000) return cached.available
  const result = await runProcess({ argv: [command, '-c', 'import pytest'], cwd: process.cwd(), timeoutMs: 15000, spawnImpl })
  const available = result.code === 0
  pytestCache.set(command, { at: Date.now(), available })
  return available
}

/**
 * True when a file relies on pytest-only behaviour (fixtures, marks, parametrize).
 * Those files still report `pytest-missing`; plain test_* functions do not.
 */
export function usesPytestFeatures(source) {
  const text = String(source ?? '')
  if (/(^|\n)\s*import\s+pytest\b/.test(text)) return true
  if (/(^|\n)\s*from\s+pytest(?:\.|\s+import)/.test(text)) return true
  return /@pytest\./.test(text)
}

/**
 * The built-in runner used when pytest is absent. It loads the file by path, calls
 * every zero-argument top-level test* function, and prints one machine-readable line
 * per test plus a summary. A single dotted id can be selected with argv[2].
 */
export const FALLBACK_SCRIPT = [
  'import importlib.util, inspect, sys',
  'path = sys.argv[1]',
  'only = sys.argv[2] if len(sys.argv) > 2 else ""',
  'spec = importlib.util.spec_from_file_location("dsh_test_target", path)',
  'module = importlib.util.module_from_spec(spec)',
  'sys.modules["dsh_test_target"] = module',
  'try:',
  '    spec.loader.exec_module(module)',
  'except BaseException as exc:',
  '    print("FALLBACK_FAIL <import>: " + type(exc).__name__ + ": " + str(exc))',
  '    print("FALLBACK_SUMMARY total=0 passed=0 failed=1")',
  '    sys.exit(1)',
  'def run_one(name, fn):',
  '    try:',
  '        outcome = fn()',
  '        if inspect.iscoroutine(outcome):',
  '            import asyncio',
  '            asyncio.run(outcome)',
  '    except AssertionError as exc:',
  '        print("FALLBACK_FAIL " + name + ": " + (str(exc) or "assertion failed"))',
  '        return False',
  '    except BaseException as exc:',
  '        print("FALLBACK_FAIL " + name + ": " + type(exc).__name__ + ": " + str(exc))',
  '        return False',
  '    print("FALLBACK_PASS " + name)',
  '    return True',
  'targets = []',
  'if only:',
  '    value = module',
  '    resolved = True',
  '    try:',
  '        for part in only.split("."):',
  '            value = getattr(value, part)',
  '    except BaseException as exc:',
  '        resolved = False',
  '        print("FALLBACK_FAIL " + only + ": " + type(exc).__name__ + ": " + str(exc))',
  '        print("FALLBACK_SUMMARY total=0 passed=0 failed=1")',
  '        sys.exit(1)',
  '    targets.append((only, value))',
  'else:',
  '    for name, value in inspect.getmembers(module, inspect.isfunction):',
  '        if not name.startswith("test"):',
  '            continue',
  '        if getattr(value, "__module__", None) != module.__name__:',
  '            continue',
  '        try:',
  '            params = inspect.signature(value).parameters',
  '        except (TypeError, ValueError):',
  '            continue',
  '        required = [p for p in params.values() if p.default is inspect.Parameter.empty and p.kind in (p.POSITIONAL_ONLY, p.POSITIONAL_OR_KEYWORD)]',
  '        if required:',
  '            continue',
  '        targets.append((name, value))',
  'passed = 0',
  'failed = 0',
  'for name, fn in targets:',
  '    if callable(fn) and run_one(name, fn):',
  '        passed += 1',
  '    else:',
  '        failed += 1',
  'print("FALLBACK_SUMMARY total=" + str(len(targets)) + " passed=" + str(passed) + " failed=" + str(failed))',
  'sys.exit(0 if failed == 0 and len(targets) > 0 else 1)',
].join('\n')

/** Parse FALLBACK_PASS/FALLBACK_FAIL lines into per-test verdicts. */
export function parseFallbackResults(stdout) {
  const results = []
  for (const line of String(stdout ?? '').split(/\r?\n/)) {
    const passed = /^FALLBACK_PASS (.+)$/.exec(line)
    if (passed !== null) {
      results.push({ name: passed[1].trim(), passed: true, message: '' })
      continue
    }
    const failed = /^FALLBACK_FAIL ([^:]+): ?(.*)$/.exec(line)
    if (failed !== null) results.push({ name: failed[1].trim(), passed: false, message: failed[2] })
  }
  return results
}

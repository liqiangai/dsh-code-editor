// Test discovery and single-test execution for Python files.
import { join } from 'node:path'
import { readFileSync } from 'node:fs'
import { noTestsRan, parseFallbackResults, pytestAvailable, runProcess, testRanCount, usesPytestFeatures, FALLBACK_SCRIPT } from './exec.js'

const AST_SCRIPT = [
  'import ast, json, sys',
  'src = open(sys.argv[1], "r", encoding="utf-8").read()',
  'tree = ast.parse(src)',
  'out = []',
  'for node in tree.body:',
  '    if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)) and node.name.startswith("test"):',
  '        out.append({"id": node.name, "name": node.name, "kind": "function", "line": node.lineno})',
  '    elif isinstance(node, ast.ClassDef):',
  '        for sub in node.body:',
  '            if isinstance(sub, (ast.FunctionDef, ast.AsyncFunctionDef)) and sub.name.startswith("test"):',
  '                out.append({"id": node.name + "." + sub.name, "name": sub.name, "className": node.name, "kind": "method", "line": sub.lineno})',
  'print(json.dumps(out))',
].join('\n')

function moduleName(root, path) {
  const relative = String(path).replace(/\.py$/i, '').split('/')
  return relative.join('.')
}

/** List test functions and methods declared in one file. */
export async function discoverTests({ root, path, interpreter, spawnImpl }) {
  const absolute = join(root, ...String(path).split('/'))
  const result = await runProcess({ argv: [interpreter, '-c', AST_SCRIPT, absolute], cwd: root, timeoutMs: 20000, spawnImpl })
  if (result.code !== 0) {
    return { tests: [], error: (result.stderr || result.stdout || 'cannot parse the file').split('\n').slice(-3).join('\n') }
  }
  try {
    const tests = JSON.parse(result.stdout.trim() || '[]')
    return { tests: Array.isArray(tests) ? tests : [], error: null }
  } catch (error) {
    return { tests: [], error: 'cannot read the test list' }
  }
}

function readSource(absolute) {
  try {
    return readFileSync(absolute, 'utf8')
  } catch {
    return ''
  }
}

/** True when the discovered id belongs to a unittest.TestCase class in this file. */
function isTestCaseMethod(source, id) {
  const parts = String(id).split('.')
  if (parts.length < 2) return false
  const className = parts[0]
  const escaped = className.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = new RegExp(`class\\s+${escaped}\\s*\\(([^)]*)\\)`).exec(source)
  if (match === null) return false
  return /\bTestCase\b/.test(match[1])
}

/**
 * Run one test by its dotted id. pytest is used when it exists; without pytest only
 * a genuine unittest.TestCase method can fall back to `python -m unittest`. A plain
 * test_foo() cannot be addressed that way, so it reports pytest-missing instead of
 * building an invalid unittest name (which used to error out confusingly).
 */
export async function runSingleTest({ root, path, id, interpreter, timeoutMs, spawnImpl }) {
  const absolute = join(root, ...String(path).split('/'))
  const hasPytest = await pytestAvailable(interpreter, spawnImpl)
  if (hasPytest) {
    const node = `${absolute}::${String(id).split('.').join('::')}`
    const result = await runProcess({ argv: [interpreter, '-u', '-m', 'pytest', '-q', node], cwd: root, timeoutMs, spawnImpl })
    const noTests = noTestsRan(result)
    return {
      ...result,
      id,
      runner: 'pytest',
      passed: !noTests && result.code === 0,
      error: noTests ? 'no-tests-run' : null,
      message: noTests ? 'pytest collected no tests for that id; nothing was executed.' : null,
    }
  }
  if (!isTestCaseMethod(readSource(absolute), id)) {
    const source = readSource(absolute)
    if (usesPytestFeatures(source)) {
      return {
        id,
        runner: null,
        code: null,
        stdout: '',
        stderr: '',
        durationMs: 0,
        timedOut: false,
        truncated: false,
        passed: false,
        error: 'pytest-missing',
        message: `pytest is not installed for ${interpreter} and this test needs pytest features. Install it with:\n  "${interpreter}" -m pip install pytest`,
      }
    }
    // Plain test_* functions and plain class methods run through the built-in
    // fallback runner; no invalid unittest dotted name is constructed.
    const argv = [interpreter, '-u', '-c', FALLBACK_SCRIPT, absolute, String(id)]
    const result = await runProcess({ argv, cwd: root, timeoutMs, spawnImpl })
    const parsed = parseFallbackResults(result.stdout)
    const target = parsed.find((row) => row.name === String(id)) ?? null
    const importFailed = /^FALLBACK_FAIL <import>/m.test(String(result.stdout ?? ''))
    if (target === null) {
      const failedRow = parsed[0] ?? null
      return {
        ...result,
        id,
        runner: 'fallback',
        passed: false,
        error: importFailed || failedRow !== null ? null : 'no-tests-run',
        message: failedRow?.message ?? 'The built-in fallback runner did not execute that test.',
        ran: parsed.length,
      }
    }
    return {
      ...result,
      id,
      runner: 'fallback',
      passed: target.passed === true,
      error: null,
      message: target.passed === true ? null : target.message,
      ran: parsed.length,
    }
  }
  const module = moduleName(root, path)
  const result = await runProcess({ argv: [interpreter, '-u', '-m', 'unittest', '-v', `${module}.${id}`], cwd: root, timeoutMs, spawnImpl })
  const noTests = noTestsRan(result) || testRanCount(result) === 0
  return {
    ...result,
    id,
    runner: 'unittest',
    passed: !noTests && result.code === 0,
    error: noTests ? 'no-tests-run' : null,
    message: noTests ? 'unittest ran 0 tests for that id; nothing was executed.' : null,
  }
}

/** Syntax-only check (compile) so the editor can show Python syntax errors. */
export async function checkSyntax({ root, path, interpreter, spawnImpl }) {
  const absolute = join(root, ...String(path).split('/'))
  const result = await runProcess({
    argv: [
      interpreter,
      '-c',
      'import sys; compile(open(sys.argv[1], encoding="utf-8").read(), sys.argv[1], "exec")',
      absolute,
    ],
    cwd: root,
    timeoutMs: 15000,
    spawnImpl,
    env: { PYTHONIOENCODING: 'utf-8' },
  })
  if (result.code === 0) return { ok: true, line: null, column: null, message: null }
  const text = `${result.stderr}\n${result.stdout}`
  const lineMatch = /line (\d+)/.exec(text)
  const message = /(?:SyntaxError|IndentationError|TabError):\s*(.+)/.exec(text)
  return {
    ok: false,
    line: lineMatch === null ? null : Number(lineMatch[1]),
    column: null,
    message: message === null ? text.split('\n').filter(Boolean).slice(-1)[0] ?? 'syntax error' : message[1],
  }
}

export { AST_SCRIPT }

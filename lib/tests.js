// Test discovery and single-test execution for Python files.
import { join } from 'node:path'
import { readFileSync } from 'node:fs'
import { pytestAvailable, runProcess } from './exec.js'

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

/** Run one test by its dotted id, using pytest when it exists and unittest otherwise. */
export async function runSingleTest({ root, path, id, interpreter, timeoutMs, spawnImpl }) {
  const absolute = join(root, ...String(path).split('/'))
  const hasPytest = await pytestAvailable(interpreter, spawnImpl)
  if (hasPytest) {
    const node = `${absolute}::${String(id).split('.').join('::')}`
    return {
      ...(await runProcess({ argv: [interpreter, '-u', '-m', 'pytest', '-q', node], cwd: root, timeoutMs, spawnImpl })),
      runner: 'pytest',
      id,
    }
  }
  const module = moduleName(root, path)
  return {
    ...(await runProcess({ argv: [interpreter, '-u', '-m', 'unittest', '-v', `${module}.${id}`], cwd: root, timeoutMs, spawnImpl })),
    runner: 'unittest',
    id,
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

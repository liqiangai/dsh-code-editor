// Python symbol outline and "go to definition" lookup for the editor.
//
// The outline is parsed with the Python `ast` module (the same idea as the test
// discovery in tests.js) so it understands nested classes/functions; a definition
// lookup first checks the open file, then walks the workspace with a bounded,
// deterministic scan.
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { runProcess } from './exec.js'
import { joinUnderRoot, toRelative } from './paths.js'

const AST_SYMBOLS_SCRIPT = [
  'import ast, json, sys',
  'src = sys.stdin.buffer.read().decode("utf-8", "replace")',
  'try:',
  '    tree = ast.parse(src)',
  'except SyntaxError as exc:',
  '    print(json.dumps({"symbols": [], "error": "line %s: %s" % (getattr(exc, "lineno", None), exc.msg)}))',
  '    raise SystemExit(0)',
  'out = []',
  'def walk(node, prefix, depth):',
  '    for child in getattr(node, "body", []):',
  '        if isinstance(child, ast.ClassDef):',
  '            qualified = prefix + child.name',
  '            out.append({"name": child.name, "qualified": qualified, "kind": "class", "line": child.lineno, "column": child.col_offset + 1, "endLine": getattr(child, "end_lineno", child.lineno), "depth": depth})',
  '            walk(child, qualified + ".", depth + 1)',
  '        elif isinstance(child, (ast.FunctionDef, ast.AsyncFunctionDef)):',
  '            kind = "method" if isinstance(node, ast.ClassDef) else "function"',
  '            qualified = prefix + child.name',
  '            out.append({"name": child.name, "qualified": qualified, "kind": kind, "line": child.lineno, "column": child.col_offset + 1, "endLine": getattr(child, "end_lineno", child.lineno), "depth": depth})',
  '            walk(child, qualified + ".", depth + 1)',
  'walk(tree, "", 0)',
  'out.sort(key=lambda item: (item["line"], item["column"]))',
  'print(json.dumps({"symbols": out, "error": None}))',
].join('\n')

const MAX_SCAN_FILES = 2000
const MAX_SCAN_DEPTH = 6
const SCAN_SKIP = new Set(['node_modules', '.git', '.hg', '.svn', '.venv', 'venv', '__pycache__', '.mypy_cache', 'dist', 'build'])

function definitionPattern(name) {
  return new RegExp(`^\\s*(?:async\\s+)?(?:class|def)\\s+${name}\\b`)
}

/** The 1-based line/column of the first class/def named `name`, or null. */
function scanText(text, pattern) {
  if (typeof text !== 'string' || text === '') return null
  const lines = sanitizeDeclarations(text).split('\n')
  for (let index = 0; index < lines.length; index += 1) {
    const match = pattern.exec(lines[index])
    if (match === null) continue
    const matched = match[0]
    const leading = matched.length - matched.replace(/^\s+/, '').length
    return { line: index + 1, column: leading + 1 }
  }
  return null
}

/**
 * Blank out comments and string literals (keeping newlines and offsets) so a
 * `def` inside a docstring or comment is never mistaken for a declaration.
 */
export function sanitizeDeclarations(text) {
  let out = ''
  let quote = null
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]
    const triple = text.slice(index, index + 3)
    if (quote !== null) {
      if (triple === quote) {
        out += '   '
        index += 2
        quote = null
        continue
      }
      out += char === '\n' ? '\n' : ' '
      continue
    }
    if (triple === '"""' || triple === "'''") {
      quote = triple
      out += '   '
      index += 2
      continue
    }
    if (char === '#') {
      while (index < text.length && text[index] !== '\n') {
        out += ' '
        index += 1
      }
      if (index < text.length) out += '\n'
      continue
    }
    out += char
  }
  return out
}

async function readText(path) {
  try {
    const raw = await readFile(path, 'utf8')
    return raw.charCodeAt(0) === 0xFEFF ? raw.slice(1) : raw
  } catch {
    return ''
  }
}

/**
 * Parse Python source into a flat outline. Symbol kinds come from the AST:
 * a def inside a class is a method, everything else is a function; `depth`
 * counts class/function nesting (top level is 0).
 */
export async function extractSymbols(text, { interpreter, spawnImpl } = {}) {
  const source = typeof text === 'string' ? text : ''
  const python = typeof interpreter === 'string' && interpreter !== '' ? interpreter : 'python3'
  const result = await runProcess({
    argv: [python, '-c', AST_SYMBOLS_SCRIPT],
    cwd: process.cwd(),
    timeoutMs: 20000,
    spawnImpl,
    input: source,
  })
  if (result.code !== 0) {
    return {
      symbols: [],
      error: (result.stderr || result.stdout || 'cannot parse the file').split('\n').slice(-3).join('\n'),
    }
  }
  try {
    const parsed = JSON.parse(result.stdout.trim() || '{}')
    return {
      symbols: Array.isArray(parsed?.symbols) ? parsed.symbols : [],
      error: typeof parsed?.error === 'string' ? parsed.error : null,
    }
  } catch {
    return { symbols: [], error: 'cannot read the symbol list' }
  }
}

/**
 * Find the declaration of `name`: the open file first, then a bounded workspace
 * scan. Always resolves; a missing symbol is `{ found: false }` rather than an error.
 */
export async function findDefinition({ root, path, name } = {}) {
  const symbol = typeof name === 'string' ? name : ''
  const missing = { found: false, path: null, line: null, column: null, scope: null, name: symbol }
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(symbol)) return missing
  const pattern = definitionPattern(symbol)
  const relativePath = typeof path === 'string' ? path : ''
  const local = joinUnderRoot(root, relativePath)
  if (local !== null) {
    const hit = scanText(await readText(local), pattern)
    if (hit !== null) {
      return { found: true, path: toRelative(root, local), line: hit.line, column: hit.column, scope: 'file', name: symbol }
    }
  }
  const queue = [{ directory: root, depth: 0 }]
  let scanned = 0
  while (queue.length > 0 && scanned < MAX_SCAN_FILES) {
    const { directory, depth } = queue.shift()
    let entries
    try {
      entries = await readdir(directory, { withFileTypes: true })
    } catch {
      continue
    }
    entries.sort((left, right) => left.name.localeCompare(right.name))
    for (const entry of entries) {
      if (scanned >= MAX_SCAN_FILES) break
      if (entry.isDirectory()) {
        if (depth >= MAX_SCAN_DEPTH || SCAN_SKIP.has(entry.name)) continue
        queue.push({ directory: join(directory, entry.name), depth: depth + 1 })
        continue
      }
      if (!entry.isFile() || !/\.py$/i.test(entry.name)) continue
      scanned += 1
      const absolute = join(directory, entry.name)
      if (local !== null && absolute === local) continue
      const hit = scanText(await readText(absolute), pattern)
      if (hit !== null) {
        return { found: true, path: toRelative(root, absolute), line: hit.line, column: hit.column, scope: 'workspace', name: symbol }
      }
    }
  }
  return missing
}

export { AST_SYMBOLS_SCRIPT }

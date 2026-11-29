// ruff integration: lint diagnostics and formatting for Python buffers.
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { runProcess } from './exec.js'

let cache = null

export function clearRuffCache() {
  cache = null
}

/** A ruff installed into the plugin's own tool venv (no system changes). */
export function bundledRuff() {
  const roots = []
  if (typeof process.env.DSH_HOME === 'string' && process.env.DSH_HOME !== '') roots.push(process.env.DSH_HOME)
  roots.push(join(homedir(), '.dsh'))
  for (const root of roots) {
    const base = join(root, 'plugin-data', 'dsh-code-editor', 'tools', 'ruff-venv', process.platform === 'win32' ? 'Scripts' : 'bin')
    const executable = join(base, process.platform === 'win32' ? 'ruff.exe' : 'ruff')
    if (existsSync(executable)) return executable
  }
  return null
}

/** Find a working ruff: the plugin tool venv, then PATH, then `<python> -m ruff`. */
export async function detectRuff({ python, spawnImpl = spawn } = {}) {
  if (cache !== null && Date.now() - cache.at < 60000) return cache.value
  const candidates = []
  const bundled = bundledRuff()
  if (bundled !== null) candidates.push({ kind: 'exe', argv: [bundled, '--version'] })
  candidates.push({ kind: 'exe', argv: ['ruff', '--version'] })
  if (typeof python === 'string' && python !== '') candidates.push({ kind: 'module', argv: [python, '-m', 'ruff', '--version'] })
  for (const candidate of candidates) {
    const result = await runProcess({ argv: candidate.argv, cwd: process.cwd(), timeoutMs: 15000, spawnImpl })
    if (result.code === 0) {
      const text = `${result.stdout}\n${result.stderr}`
      const version = /ruff\s+([\d.]+)/i.exec(text)?.[1] ?? null
      const prefix = candidate.kind === 'exe'
        ? [candidate.argv[0]]
        : [python, '-m', 'ruff']
      const value = {
        available: true,
        version,
        argvPrefix: prefix,
        source: candidate.kind === 'exe' && candidate.argv[0] === bundled ? 'bundled' : candidate.kind,
      }
      cache = { at: Date.now(), value }
      return value
    }
  }
  const value = { available: false, version: null, argvPrefix: null }
  cache = { at: Date.now(), value }
  return value
}

function parseDiagnostics(text) {
  let parsed
  try {
    parsed = JSON.parse(text || '[]')
  } catch {
    return null
  }
  if (!Array.isArray(parsed)) return null
  return parsed.map((item) => ({
    code: item.code ?? null,
    message: item.message ?? '',
    line: item.location?.row ?? null,
    column: item.location?.column ?? null,
    endLine: item.end_location?.row ?? null,
    endColumn: item.end_location?.column ?? null,
    fixable: item.fix !== null && item.fix !== undefined,
  }))
}

/** Lint one buffer (stdin) so unsaved text is checked too. */
export async function lintWithRuff({ ruff, root, path, text, spawnImpl = spawn }) {
  const absolute = join(root, ...String(path).split('/'))
  const argv = [...ruff.argvPrefix, 'check', '--output-format=json', '--stdin-filename', absolute, '-']
  const result = await runProcess({ argv, cwd: root, timeoutMs: 30000, input: typeof text === 'string' ? text : '', spawnImpl })
  const diagnostics = parseDiagnostics(result.stdout)
  return {
    available: true,
    diagnostics: diagnostics ?? [],
    error: diagnostics === null ? `${result.stderr || result.stdout}`.slice(-600) : null,
  }
}

/** Format one buffer; returns the formatted text without touching the file. */
export async function formatWithRuff({ ruff, root, path, text, spawnImpl = spawn }) {
  const absolute = join(root, ...String(path).split('/'))
  const argv = [...ruff.argvPrefix, 'format', '--stdin-filename', absolute, '-']
  const result = await runProcess({ argv, cwd: root, timeoutMs: 30000, input: typeof text === 'string' ? text : '', spawnImpl })
  if (result.code !== 0) {
    return { available: true, ok: false, error: (result.stderr || result.stdout || 'ruff format failed').slice(-600) }
  }
  return { available: true, ok: true, text: result.stdout, changed: result.stdout !== text }
}

/** Apply ruff's safe fixes to one buffer and report what is left. */
export async function fixWithRuff({ ruff, root, path, text, spawnImpl = spawn }) {
  const absolute = join(root, ...String(path).split('/'))
  const source = typeof text === 'string' ? text : ''
  const fixed = await runProcess({
    argv: [...ruff.argvPrefix, 'check', '--fix', '--stdin-filename', absolute, '-'],
    cwd: root,
    timeoutMs: 30000,
    input: source,
    spawnImpl,
  })
  const next = typeof fixed.stdout === 'string' && fixed.stdout !== '' ? fixed.stdout : source
  const remaining = await lintWithRuff({ ruff, root, path, text: next, spawnImpl })
  return {
    available: true,
    ok: fixed.code === 0 || fixed.code === 1,
    text: next,
    changed: next !== source,
    fixedCount: countFixed(fixed.stderr),
    diagnostics: remaining.diagnostics ?? [],
    error: fixed.code !== null && fixed.code !== 0 && fixed.code !== 1
      ? (fixed.stderr || fixed.stdout || 'ruff --fix failed').slice(-600)
      : null,
  }
}

function countFixed(stderr) {
  const match = /\((\d+) fixed/i.exec(String(stderr ?? ''))
  if (match !== null) return Number(match[1])
  const simple = /Fixed (\d+) error/i.exec(String(stderr ?? ''))
  return simple === null ? 0 : Number(simple[1])
}

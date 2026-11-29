// Python environment discovery and creation: the editor's "Select Interpreter".
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { FileError } from './files.js'
import { probeInterpreter, runProcess } from './exec.js'

const CACHE_MS = 60000
let cache = null

const CONDA_NAMES = ['anaconda3', 'miniconda3', 'miniforge3', 'mambaforge']
const CONDA_DIRS = ['', 'software', 'tools', 'ProgramData', 'Program Files', 'apps', 'dev']

function listDir(dir) {
  try {
    return readdirSync(dir)
  } catch {
    return []
  }
}

function canonical(path) {
  try {
    return realpathSync(path)
  } catch {
    return path
  }
}

function pythonIn(prefix, platform) {
  return platform === 'win32' ? join(prefix, 'python.exe') : join(prefix, 'bin', 'python')
}

function baseName(path) {
  const parts = String(path).split(/[\\/]/).filter(Boolean)
  return parts.length === 0 ? path : parts[parts.length - 1]
}

function condaBaseOf(prefix) {
  const at = prefix.replace(/[\\/]+/g, '\\').toLowerCase().indexOf('\\envs\\')
  return at < 0 ? null : prefix.slice(0, at)
}

/**
 * Collect interpreter candidates without probing them. Exported so tests can
 * exercise the discovery rules against a synthetic home directory.
 */
export function collectCandidates(root, options = {}) {
  const platform = options.platform ?? process.platform
  const home = options.home ?? process.env.USERPROFILE ?? ''
  const localAppData = options.localAppData ?? process.env.LOCALAPPDATA ?? ''
  const appData = options.appData ?? process.env.APPDATA ?? ''
  const drives = options.drives ?? (platform === 'win32' ? ['C:', 'D:', 'E:', 'F:'] : [])
  const list = []
  const add = (path, kind, scope, label, detail) => list.push({ path, kind, scope, label, detail })

  for (const dir of ['.venv', 'venv', 'env', '.env']) {
    const base = join(root, dir)
    if (!existsSync(base)) continue
    const candidate = venvPython(root, dir)
    if (existsSync(candidate)) add(candidate, 'venv', 'workspace', dir, base)
  }

  add('python3', 'global', 'path', 'PATH', 'python3')
  add('python', 'global', 'path', 'PATH', 'python')

  const installs = join(localAppData, 'Programs', 'Python')
  for (const dir of listDir(installs)) {
    if (!/^Python3\d+$/i.test(dir)) continue
    const candidate = join(installs, dir, 'python.exe')
    if (existsSync(candidate)) add(candidate, 'global', 'install', dir, join(installs, dir))
  }
  for (const dir of listDir('C:\\')) {
    if (!/^Python3\d+$/i.test(dir)) continue
    const candidate = join('C:\\', dir, 'python.exe')
    if (existsSync(candidate)) add(candidate, 'global', 'install', dir, join('C:\\', dir))
  }

  // uv keeps its managed interpreters under %APPDATA%\uv\python\<build>\python.exe.
  const uvRoot = join(appData, 'uv', 'python')
  for (const dir of listDir(uvRoot)) {
    const candidate = pythonIn(join(uvRoot, dir), platform)
    if (existsSync(candidate)) add(candidate, 'uv', 'install', dir, join(uvRoot, dir))
  }
  if (existsSync(join(home, '.local', 'share', 'uv', 'python'))) {
    const root2 = join(home, '.local', 'share', 'uv', 'python')
    for (const dir of listDir(root2)) {
      const candidate = pythonIn(join(root2, dir), platform)
      if (existsSync(candidate)) add(candidate, 'uv', 'install', dir, join(root2, dir))
    }
  }

  // Conda: environments.txt lists every created environment, whatever the drive.
  const bases = new Set()
  const envPrefixes = new Set()
  const envFile = join(home, '.conda', 'environments.txt')
  if (existsSync(envFile)) {
    for (const raw of readFileSync(envFile, 'utf8').split(/\r?\n/)) {
      const prefix = raw.trim()
      if (prefix === '' || prefix.startsWith('#')) continue
      envPrefixes.add(prefix)
      const base = condaBaseOf(prefix)
      if (base !== null) bases.add(base)
    }
  }
  if (typeof process.env.CONDA_PREFIX === 'string' && process.env.CONDA_PREFIX !== '') {
    envPrefixes.add(process.env.CONDA_PREFIX)
    const base = condaBaseOf(process.env.CONDA_PREFIX)
    if (base !== null) bases.add(base)
  }
  for (const dir of CONDA_NAMES) {
    if (existsSync(join(home, dir))) bases.add(join(home, dir))
  }
  for (const drive of drives) {
    if (!existsSync(`${drive}\\`)) continue
    for (const extra of CONDA_DIRS) {
      for (const name of CONDA_NAMES) {
        const base = extra === '' ? join(`${drive}\\`, name) : join(`${drive}\\`, extra, name)
        if (existsSync(pythonIn(base, platform))) bases.add(base)
      }
    }
  }
  for (const base of bases) {
    const candidate = pythonIn(base, platform)
    if (existsSync(candidate)) add(candidate, 'conda', 'base', 'base', base)
    for (const name of listDir(join(base, 'envs'))) {
      const envPython = pythonIn(join(base, 'envs', name), platform)
      if (existsSync(envPython)) add(envPython, 'conda', 'env', name, join(base, 'envs', name))
    }
  }
  for (const prefix of envPrefixes) {
    const candidate = pythonIn(prefix, platform)
    if (!existsSync(candidate)) continue
    const base = condaBaseOf(prefix)
    const isBase = base === null || base.toLowerCase() === prefix.replace(/[\\/]+/g, '\\').toLowerCase()
    add(candidate, 'conda', isBase ? 'base' : 'env', isBase ? 'base' : baseName(prefix), prefix)
  }

  const store = join(localAppData, 'Microsoft', 'WindowsApps', 'python.exe')
  if (existsSync(store)) add(store, 'store', 'alias', 'Windows Store', store)

  return list
}

export function venvPython(root, name = '.venv') {
  return process.platform === 'win32'
    ? join(root, name, 'Scripts', 'python.exe')
    : join(root, name, 'bin', 'python')
}

/** Discover interpreters, probing each one and caching the result briefly. */
export async function discoverEnvironments(root, config, { spawnImpl, force = false } = {}) {
  if (!force && cache !== null && cache.root === root && Date.now() - cache.at < CACHE_MS) return cache.value
  const seen = new Set()
  const interpreters = []
  for (const candidate of collectCandidates(root)) {
    const key = canonical(candidate.path).toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    const probed = await probeInterpreter(candidate.path, { spawnImpl })
    if (probed === null) continue
    interpreters.push({
      path: canonical(candidate.path),
      label: candidate.label,
      detail: candidate.detail ?? '',
      kind: candidate.kind,
      scope: candidate.scope,
      version: probed.version,
      recommended: candidate.scope === 'workspace',
      selected: config?.interpreter !== undefined && config.interpreter !== ''
        ? canonical(config.interpreter).toLowerCase() === key
        : false,
    })
  }
  const workspace = interpreters.find((item) => item.scope === 'workspace')
  const active = interpreters.find((item) => item.selected) ?? workspace ?? interpreters[0] ?? null
  const value = {
    root,
    interpreters,
    active: active === null ? null : active.path,
    workspaceEnvs: interpreters.filter((item) => item.scope === 'workspace').map((item) => item.path),
  }
  cache = { at: Date.now(), root, value }
  return value
}

/** Create a virtual environment in the workspace with one base interpreter. */
export async function createEnvironment(root, { name = '.venv', base, timeoutMs = 180000, spawnImpl } = {}) {
  const target = join(root, name)
  const python = venvPython(root, name)
  if (existsSync(python)) throw new FileError('env-exists', 'That environment already exists.', 409)
  if (typeof base !== 'string' || base === '') throw new FileError('no-interpreter', 'Pick an interpreter that works first.', 400)
  const result = await runProcess({ argv: [base, '-m', 'venv', target], cwd: root, timeoutMs, spawnImpl })
  if (result.code !== 0) {
    throw new FileError('env-create-failed', (result.stderr || result.stdout || 'venv creation failed').slice(0, 2000), 500)
  }
  cache = null
  return { path: python, target }
}

export function clearEnvironmentCache() {
  cache = null
}

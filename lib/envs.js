// Python environment discovery and creation: the editor's "Select Interpreter".
import { existsSync, readdirSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { FileError } from './files.js'
import { probeInterpreter, runProcess } from './exec.js'

const CACHE_MS = 60000
let cache = null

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

function candidatesFor(root) {
  const list = []
  const add = (path, kind, scope, label) => list.push({ path, kind, scope, label })

  for (const dir of ['.venv', 'venv', 'env', '.env']) {
    const base = join(root, dir)
    if (!existsSync(base)) continue
    for (const sub of ['Scripts/python.exe', 'bin/python', 'bin/python3']) {
      const candidate = join(base, sub)
      if (existsSync(candidate)) add(candidate, 'venv', 'workspace', dir)
    }
  }

  add('python3', 'global', 'path', 'PATH')
  add('python', 'global', 'path', 'PATH')

  const local = join(process.env.LOCALAPPDATA ?? '', 'Programs', 'Python')
  for (const dir of listDir(local)) {
    if (!/^Python3\d+$/i.test(dir)) continue
    const candidate = join(local, dir, 'python.exe')
    if (existsSync(candidate)) add(candidate, 'global', 'install', dir)
  }
  for (const dir of listDir('C:\\')) {
    if (!/^Python3\d+$/i.test(dir)) continue
    const candidate = join('C:\\', dir, 'python.exe')
    if (existsSync(candidate)) add(candidate, 'global', 'install', dir)
  }

  const home = process.env.USERPROFILE ?? ''
  for (const root2 of ['miniconda3', 'anaconda3', 'miniforge3', 'mambaforge']) {
    const base = join(home, root2)
    if (!existsSync(base)) continue
    const basePython = join(base, 'python.exe')
    if (existsSync(basePython)) add(basePython, 'conda', 'base', root2)
    for (const env of listDir(join(base, 'envs'))) {
      const candidate = join(base, 'envs', env, 'python.exe')
      if (existsSync(candidate)) add(candidate, 'conda', 'env', `${root2}/${env}`)
    }
  }

  const store = join(process.env.LOCALAPPDATA ?? '', 'Microsoft', 'WindowsApps', 'python.exe')
  if (existsSync(store)) add(store, 'store', 'alias', 'Windows Store')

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
  for (const candidate of candidatesFor(root)) {
    const key = canonical(candidate.path).toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    const probed = await probeInterpreter(candidate.path, { spawnImpl })
    if (probed === null) continue
    interpreters.push({
      path: canonical(candidate.path),
      label: candidate.label,
      kind: candidate.kind,
      scope: candidate.scope,
      version: probed.version,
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

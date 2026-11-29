// A small `.vscode/launch.json` reader: python/ debugpy configurations only.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/** JSON with comments and trailing commas, the way VS Code writes launch.json. */
export function parseJsonc(text) {
  let out = ''
  let inString = false
  let inLine = false
  let inBlock = false
  let escape = false
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]
    const next = text[index + 1]
    if (inLine) {
      if (char === '\n') {
        inLine = false
        out += char
      }
      continue
    }
    if (inBlock) {
      if (char === '*' && next === '/') {
        inBlock = false
        index += 1
      }
      continue
    }
    if (inString) {
      out += char
      if (escape) escape = false
      else if (char === '\\') escape = true
      else if (char === '"') inString = false
      continue
    }
    if (char === '"') {
      inString = true
      out += char
      continue
    }
    if (char === '/' && next === '/') {
      inLine = true
      index += 1
      continue
    }
    if (char === '/' && next === '*') {
      inBlock = true
      index += 1
      continue
    }
    out += char
  }
  const cleaned = out.replace(/,(\s*[}\]])/g, '$1')
  return JSON.parse(cleaned)
}

function substitute(value, context) {
  if (typeof value !== 'string') return value
  return value
    .replace(/\$\{workspaceFolder\}|\$\{workspaceRoot\}/g, context.root.split('\\').join('/'))
    .replace(/\$\{file\}/g, context.file)
    .replace(/\$\{fileDirname\}/g, context.file.slice(0, Math.max(0, context.file.lastIndexOf('/'))))
    .replace(/\$\{env:([A-Za-z_][A-Za-z0-9_]*)\}/g, (_, name) => process.env[name] ?? '')
}

function asStringList(value) {
  if (!Array.isArray(value)) return []
  return value.filter((item) => typeof item === 'string').slice(0, 50)
}

function asEnv(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return {}
  const env = {}
  for (const [key, item] of Object.entries(value)) {
    if (typeof key !== 'string' || key === '' || /[=\0]/.test(key)) continue
    if (item === null || item === undefined) continue
    env[key] = substitute(String(item), { root: '', file: '' })
  }
  return env
}

/** Read and normalize the launch configurations for one workspace file. */
export function readLaunchConfigurations(root, file) {
  const path = join(root, '.vscode', 'launch.json')
  let text
  try {
    text = readFileSync(path, 'utf8')
  } catch {
    return { found: false, path: '.vscode/launch.json', configs: [], error: null }
  }
  let parsed
  try {
    parsed = parseJsonc(text)
  } catch (error) {
    return { found: true, path: '.vscode/launch.json', configs: [], error: `launch.json is not valid JSON with comments: ${error?.message ?? error}` }
  }
  const raw = Array.isArray(parsed?.configurations) ? parsed.configurations : []
  const context = { root, file }
  const configs = []
  for (const item of raw) {
    if (item === null || typeof item !== 'object') continue
    if (item.type !== 'python' && item.type !== 'debugpy') continue
    const name = typeof item.name === 'string' && item.name !== '' ? item.name : `python ${configs.length + 1}`
    const program = typeof item.program === 'string' && item.program !== ''
      ? substitute(item.program, context)
      : file
    configs.push({
      name,
      program,
      args: asStringList(item.args).map((arg) => substitute(arg, context)),
      env: asEnv(item.env),
      cwd: typeof item.cwd === 'string' && item.cwd !== '' ? substitute(item.cwd, context) : root,
      interpreter: typeof item.python === 'string' && item.python !== '' ? substitute(item.python, context) : null,
      console: typeof item.console === 'string' ? item.console : 'internalConsole',
    })
  }
  return { found: true, path: '.vscode/launch.json', configs, error: null }
}

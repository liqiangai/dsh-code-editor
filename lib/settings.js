// Plugin-owned settings for the code editor, stored outside the workspace.
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

export const DEFAULTS = {
  interpreter: '',
  followChanges: true,
  timeoutMs: 120000,
  formatOnSave: false,
  trashMode: 'workspace',
}

export function settingsPath() {
  const home = process.env.DSH_HOME ?? join(homedir(), '.dsh')
  return join(home, 'plugin-data', 'dsh-code-editor', 'settings.json')
}

export function normalizeSettings(input) {
  const value = input !== null && typeof input === 'object' ? input : {}
  const interpreter = typeof value.interpreter === 'string' ? value.interpreter.trim().slice(0, 1024) : DEFAULTS.interpreter
  const followChanges = typeof value.followChanges === 'boolean' ? value.followChanges : DEFAULTS.followChanges
  const formatOnSave = typeof value.formatOnSave === 'boolean' ? value.formatOnSave : DEFAULTS.formatOnSave
  const trashMode = value.trashMode === 'system' ? 'system' : DEFAULTS.trashMode
  const timeoutNumber = Number(value.timeoutMs)
  const timeoutMs = Number.isFinite(timeoutNumber) && timeoutNumber >= 1000 && timeoutNumber <= 600000 ? Math.round(timeoutNumber) : DEFAULTS.timeoutMs
  return { interpreter, followChanges, timeoutMs, formatOnSave, trashMode }
}

export function publicSettings(settings, extra = {}) {
  return { ...normalizeSettings(settings), ...extra }
}

export class SettingsStore {
  constructor(path = settingsPath()) {
    this.path = path
    this.loaded = null
    this.pending = Promise.resolve()
  }

  async read() {
    if (this.loaded !== null) return this.loaded
    try {
      const text = await readFile(this.path, 'utf8')
      this.loaded = normalizeSettings(JSON.parse(text))
    } catch {
      this.loaded = { ...DEFAULTS }
    }
    return this.loaded
  }

  async write(next) {
    const value = normalizeSettings(next)
    this.loaded = value
    const body = JSON.stringify(value, null, 2)
    this.pending = this.pending.then(async () => {
      await mkdir(dirname(this.path), { recursive: true })
      const temporary = `${this.path}.${process.pid}.tmp`
      await writeFile(temporary, body, 'utf8')
      await rename(temporary, this.path)
    })
    await this.pending
    return value
  }

  async merge(patch) {
    const current = await this.read()
    return this.write({ ...current, ...patch })
  }
}

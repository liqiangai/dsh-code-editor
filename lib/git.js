// File-level Git operations for the source-control panel: status, diff and the
// three write actions (stage / unstage / discard) plus commit. Everything runs the
// local `git` binary with an argument array; there are no network, checkout, reset
// --hard or branch operations here.
import { spawn } from 'node:child_process'
import { readdir, realpath, stat } from 'node:fs/promises'
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { FileError } from './files.js'
import { joinUnderRoot } from './paths.js'

const GIT_TIMEOUT_MS = 30000
const MAX_DIFF_BYTES = 200 * 1024
const MAX_MESSAGE = 5000
const SCAN_MAX_DEPTH = 4
const SCAN_MAX_DIRS = 3000
const SCAN_MAX_REPOS = 50
const SCAN_SKIP = new Set(['.git', 'node_modules', 'dist', 'build', '.next', 'venv', '.venv', '__pycache__', '.ce-trash', 'vendor'])
let cachedVersion = null

function gitError(code, message, status) {
  return new FileError(code, message, status)
}

function runGit(root, args) {
  return new Promise((resolvePromise, reject) => {
    let child
    try {
      child = spawn('git', ['-C', root, ...args], {
        windowsHide: true,
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' },
      })
    } catch (error) {
      reject(gitError('git-unavailable', `Git is not installed or not on PATH: ${error?.message ?? error}`, 501))
      return
    }
    const stdout = []
    const stderr = []
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      child.kill('SIGKILL')
      reject(gitError('git-failed', 'The git command timed out.', 500))
    }, GIT_TIMEOUT_MS)
    child.stdout.on('data', (chunk) => stdout.push(chunk))
    child.stderr.on('data', (chunk) => stderr.push(chunk))
    child.on('error', (error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (error?.code === 'ENOENT') {
        reject(gitError('git-unavailable', 'Git is not installed or not on PATH. Install Git and try again.', 501))
      } else {
        reject(gitError('git-failed', error?.message ?? 'Git failed to start.', 500))
      }
    })
    child.on('close', (code) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolvePromise({
        code,
        stdout: Buffer.concat(stdout).toString('utf8'),
        stderr: Buffer.concat(stderr).toString('utf8'),
      })
    })
  })
}

function runGitChecked(root, args) {
  return runGit(root, args).then((result) => {
    if (result.code !== 0) {
      throw gitError('git-failed', (result.stderr || result.stdout || 'git failed').trim(), 500)
    }
    return result
  })
}

/** Run git and feed `input` to stdin (used by `git apply -`). */
function runGitInput(root, args, input) {
  return new Promise((resolvePromise, reject) => {
    let child
    try {
      child = spawn('git', ['-C', root, ...args], {
        windowsHide: true,
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' },
      })
    } catch (error) {
      reject(gitError('git-unavailable', `Git is not installed or not on PATH: ${error?.message ?? error}`, 501))
      return
    }
    const stdout = []
    const stderr = []
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      child.kill('SIGKILL')
      reject(gitError('git-failed', 'The git command timed out.', 500))
    }, GIT_TIMEOUT_MS)
    child.stdout.on('data', (chunk) => stdout.push(chunk))
    child.stderr.on('data', (chunk) => stderr.push(chunk))
    child.on('error', (error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (error?.code === 'ENOENT') reject(gitError('git-unavailable', 'Git is not installed or not on PATH.', 501))
      else reject(gitError('git-failed', error?.message ?? 'Git failed to start.', 500))
    })
    child.on('close', (code) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolvePromise({ code, stdout: Buffer.concat(stdout).toString('utf8'), stderr: Buffer.concat(stderr).toString('utf8') })
    })
    child.stdin.end(input)
  })
}

/** Split a unified diff into its file header and individual hunks. */
export function splitDiff(diffText) {
  const lines = String(diffText ?? '').replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n')
  const header = []
  let index = 0
  while (index < lines.length && !lines[index].startsWith('@@')) {
    header.push(lines[index])
    index += 1
  }
  const hunks = []
  while (index < lines.length) {
    if (!lines[index].startsWith('@@')) {
      index += 1
      continue
    }
    const hunk = [lines[index]]
    index += 1
    while (index < lines.length && !lines[index].startsWith('@@') && !lines[index].startsWith('diff --git ')) {
      hunk.push(lines[index])
      index += 1
    }
    hunks.push(hunk.join('\n'))
  }
  return { header: header.join('\n'), hunks }
}

function hunkChangeLineCount(hunkText) {
  return hunkText.split('\n').slice(1).filter((line) => line.startsWith('+') || line.startsWith('-')).length
}

function rebuildHunk(hunkText, selectedOrdinals, reverse = false) {
  const lines = hunkText.split('\n')
  const ordinals = new Map()
  let ordinal = 0
  for (let index = 1; index < lines.length; index += 1) {
    if (lines[index].startsWith('+') || lines[index].startsWith('-')) {
      ordinals.set(index, ordinal)
      ordinal += 1
    }
  }
  const selected = new Set(selectedOrdinals)
  const body = []
  let previousKept = true
  for (let index = 1; index < lines.length; index += 1) {
    const line = lines[index]
    if (line.startsWith('\\')) {
      if (previousKept) body.push(line)
      continue
    }
    if (line.startsWith('+')) {
      if (selected.has(ordinals.get(index))) {
        body.push(line)
        previousKept = true
      } else if (reverse) {
        // The index still has this addition, so it is context when reversing.
        body.push(` ${line.slice(1)}`)
        previousKept = true
      } else {
        previousKept = false
      }
    } else if (line.startsWith('-')) {
      if (selected.has(ordinals.get(index))) {
        body.push(line)
        previousKept = true
      } else if (!reverse) {
        // Forward: an unselected removal stays in the index, so it is context.
        body.push(` ${line.slice(1)}`)
        previousKept = true
      } else {
        // Reverse: the index no longer has that line, so it must be dropped.
        previousKept = false
      }
    } else {
      body.push(line)
      previousKept = true
    }
  }
  return [lines[0], ...body].join('\n')
}

export async function stageHunks(root, relPath, hunks, reverse = false) {
  await requireRepo(root)
  const prefix = await repoPrefix(root)
  const path = await resolveExistingPath(root, relPath)
  if (!Array.isArray(hunks) || hunks.length === 0) {
    throw gitError('invalid-request', 'A non-empty list of hunk indices is required.', 400)
  }
  const specs = []
  let sawWhole = false
  let sawLines = false
  for (const entry of hunks) {
    if (typeof entry === 'number') {
      if (!Number.isInteger(entry) || entry < 0) {
        throw gitError('invalid-request', 'Hunk indices must be non-negative integers.', 400)
      }
      specs.push({ index: entry, lines: null })
      sawWhole = true
    } else if (entry !== null && typeof entry === 'object' && Number.isInteger(entry.index) && entry.index >= 0) {
      if (entry.lines === undefined) {
        specs.push({ index: entry.index, lines: null })
        sawWhole = true
      } else if (Array.isArray(entry.lines) && entry.lines.length > 0 && entry.lines.every((line) => Number.isInteger(line) && line >= 0)) {
        specs.push({ index: entry.index, lines: [...new Set(entry.lines)] })
        sawLines = true
      } else {
        throw gitError('invalid-request', 'lines must be a non-empty list of non-negative integers.', 400)
      }
    } else {
      throw gitError('invalid-request', 'Each hunk must be an index or { index, lines }.', 400)
    }
  }
  if (sawWhole && sawLines) {
    throw gitError('invalid-request', 'Do not mix whole hunks and line-level hunks in one request.', 400)
  }
  const seen = new Set()
  const duplicates = specs.filter((spec) => {
    if (seen.has(spec.index)) return true
    seen.add(spec.index)
    return false
  })
  if (duplicates.length > 0) {
    // Whole-hunk duplicates are harmless and deduped (historical behaviour); a
    // duplicated line-level hunk is ambiguous.
    if (duplicates.some((spec) => spec.lines !== null)) {
      throw gitError('invalid-request', 'A line-level hunk is listed more than once.', 400)
    }
  }
  const uniqueSpecs = []
  const byIndexUnique = new Map()
  for (const spec of specs) {
    if (byIndexUnique.has(spec.index)) continue
    byIndexUnique.set(spec.index, spec)
    uniqueSpecs.push(spec)
  }
  specs.length = 0
  specs.push(...uniqueSpecs)
  const args = ['diff', '--no-color', '--no-ext-diff', '--unified=3']
  if (reverse === true) args.push('--cached')
  args.push('--', gitPathSpec(prefix, path))
  const diffResult = await runGitChecked(root, args)
  const parsed = splitDiff(diffResult.stdout)
  if (parsed.hunks.length === 0) {
    throw gitError('no-changes', 'There are no hunks to apply for this file.', 400)
  }
  const selected = specs.map((spec) => spec.index).sort((left, right) => left - right)
  if (selected.some((index) => index >= parsed.hunks.length)) {
    throw gitError('invalid-request', `Hunk index out of range (0-${parsed.hunks.length - 1}).`, 400)
  }
  const byIndex = new Map(specs.map((spec) => [spec.index, spec]))
  const patches = selected.map((index) => {
    const spec = byIndex.get(index)
    const hunkText = parsed.hunks[index]
    if (spec.lines === null) return hunkText
    const changeCount = hunkChangeLineCount(hunkText)
    if (spec.lines.length === 0 || spec.lines.some((line) => line >= changeCount)) {
      throw gitError('invalid-request', `Line index out of range for hunk ${index} (0-${changeCount - 1}).`, 400)
    }
    return rebuildHunk(hunkText, spec.lines, reverse === true)
  })
  const patch = `${parsed.header}\n${patches.join('\n')}\n`
  const applyArgs = ['apply', '--cached', '--recount']
  if (reverse === true) applyArgs.push('-R')
  applyArgs.push('-')
  const applied = await runGitInput(root, applyArgs, patch)
  if (applied.code !== 0) {
    throw gitError('apply-failed', (applied.stderr || applied.stdout || 'git apply failed.').trim(), 400)
  }
  return {
    staged: reverse !== true,
    applied: selected,
    remaining: parsed.hunks.length - selected.length,
  }
}

async function gitShowStage(root, stage, relPath) {
  const prefix = await repoPrefix(root)
  const result = await runGit(root, ['show', `:${stage}:${prefix}${relPath}`])
  if (result.code !== 0) return null
  const text = result.stdout
  if (text.includes('\u0000') || text.includes('\ufffd')) return { binary: true, text: null }
  if (Buffer.byteLength(text) > MAX_DIFF_BYTES) {
    return { binary: false, text: Buffer.from(text, 'utf8').subarray(0, MAX_DIFF_BYTES).toString('utf8'), truncated: true }
  }
  return { binary: false, text }
}

export async function conflictInfo(root, relPath) {
  await requireRepo(root)
  const path = await resolveExistingPath(root, relPath)
  const current = await status(root)
  const change = (current.changes ?? []).find((item) => item.path === path)
  if (change === undefined || change.kind !== 'conflicted') {
    throw gitError('not-conflicted', 'That file is not in a conflicted state.', 400)
  }
  const stages = {}
  let binary = false
  let truncated = false
  for (const [name, stage] of [['base', 1], ['ours', 2], ['theirs', 3]]) {
    const read = await gitShowStage(root, stage, path)
    if (read === null) {
      stages[name] = null
    } else if (read.binary === true) {
      binary = true
      stages[name] = null
    } else {
      stages[name] = read.text
      if (read.truncated === true) truncated = true
    }
  }
  return { path, base: stages.base, ours: stages.ours, theirs: stages.theirs, binary, truncated }
}

export async function resolveConflict(root, relPath, side) {
  await requireRepo(root)
  if (side !== 'ours' && side !== 'theirs') {
    throw gitError('invalid-request', 'side must be "ours" or "theirs".', 400)
  }
  const prefix = await repoPrefix(root)
  const path = await resolveExistingPath(root, relPath)
  const current = await status(root)
  const change = (current.changes ?? []).find((item) => item.path === path)
  if (change === undefined || change.kind !== 'conflicted') {
    throw gitError('not-conflicted', 'That file is not in a conflicted state.', 400)
  }
  const spec = gitPathSpec(prefix, path)
  const chosenStage = side === 'ours' ? 2 : 3
  const otherStage = side === 'ours' ? 3 : 2
  const hasChosen = await runGit(root, ['cat-file', '-e', `:${chosenStage}:${prefix}${path}`])
  if (hasChosen.code !== 0) {
    // The chosen side deleted the file: mark the deletion instead of checking it out.
    const hasOther = await runGit(root, ['cat-file', '-e', `:${otherStage}:${prefix}${path}`])
    if (hasOther.code !== 0) {
      throw gitError('not-conflicted', 'Neither side of this conflict still has the file.', 400)
    }
    await runGitChecked(root, ['rm', '-f', '--', spec])
    return { resolved: true, side, deleted: true }
  }
  await runGitChecked(root, ['checkout', side === 'ours' ? '--ours' : '--theirs', '--', spec])
  await runGitChecked(root, ['add', '--', spec])
  return { resolved: true, side, deleted: false }
}

const LOG_RECORD = '\u001e'

function parseLog(output) {
  return String(output ?? '')
    .split(LOG_RECORD)
    .map((record) => record.replace(/^\n+/, ''))
    .filter((record) => record !== '')
    .map((record) => {
      const fields = record.split('\u0000')
      return {
        hash: fields[0] ?? '',
        shortHash: fields[1] ?? '',
        author: fields[2] ?? '',
        email: fields[3] ?? '',
        date: fields[4] ?? '',
        subject: fields[5] ?? '',
        refs: fields[6] ?? '',
      }
    })
}

export async function log(root, options = {}) {
  await requireRepo(root)
  const limit = options.limit === undefined ? 30 : Number(options.limit)
  const offset = options.offset === undefined ? 0 : Number(options.offset)
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
    throw gitError('invalid-request', 'limit must be an integer between 1 and 100.', 400)
  }
  if (!Number.isInteger(offset) || offset < 0) {
    throw gitError('invalid-request', 'offset must be a non-negative integer.', 400)
  }
  const prefix = await repoPrefix(root)
  const grep = typeof options.grep === 'string' ? options.grep.trim() : ''
  if (typeof options.grep === 'string' && (grep === '' || grep.length > 200)) {
    throw gitError('invalid-request', 'grep must be between 1 and 200 characters.', 400)
  }
  const args = ['log', '--date=iso-strict', '--pretty=format:%H%x00%h%x00%an%x00%ae%x00%aI%x00%s%x00%D%x1e', '-n', String(limit + 1), '--skip', String(offset)]
  if (grep !== '') args.push(`--grep=${grep}`, '-i', '--fixed-strings')
  const relPath = typeof options.path === 'string' ? options.path.trim() : ''
  if (relPath !== '') {
    const clean = await resolveExistingPath(root, relPath)
    args.push('--', gitPathSpec(prefix, clean))
  } else if (prefix !== '') {
    // A subdirectory workspace sees only history touching its own subtree.
    args.push('--', gitPathSpec(prefix, ''))
  }
  const result = await runGit(root, args)
  if (result.code !== 0) {
    if (/does not have any commits yet|unknown revision|bad revision/i.test(result.stderr)) {
      return { repo: true, commits: [], hasMore: false }
    }
    throw gitError('git-failed', (result.stderr || 'git log failed.').trim(), 500)
  }
  const commits = parseLog(result.stdout)
  const hasMore = commits.length > limit
  return { repo: true, commits: commits.slice(0, limit), hasMore }
}

async function commitExists(root, hash) {
  const result = await runGit(root, ['cat-file', '-e', `${hash}^{commit}`])
  return result.code === 0
}

export async function show(root, hash, relPath) {
  await requireRepo(root)
  if (typeof hash !== 'string' || !/^[0-9a-f]{7,40}$/i.test(hash)) {
    throw gitError('invalid-request', 'hash must be a hexadecimal commit id (7-40 characters).', 400)
  }
  if (!(await commitExists(root, hash))) {
    throw gitError('not-found', 'That commit does not exist.', 404)
  }
  const prefix = await repoPrefix(root)
  if (typeof relPath === 'string' && relPath.trim() !== '') {
    const clean = await resolveExistingPath(root, relPath)
    const result = await runGitChecked(root, ['show', '--format=', '--no-color', '--no-ext-diff', '--unified=3', hash, '--', gitPathSpec(prefix, clean)])
    const buffer = Buffer.from(result.stdout, 'utf8')
    const truncated = buffer.length > MAX_DIFF_BYTES
    return {
      hash,
      path: clean,
      diff: truncated ? buffer.subarray(0, MAX_DIFF_BYTES).toString('utf8') : result.stdout,
      truncated,
    }
  }
  const result = await runGitChecked(root, ['show', '--name-status', '--format=', '-M', hash])
  const files = []
  for (const line of result.stdout.split('\n')) {
    if (line.trim() === '') continue
    const fields = line.split('\t')
    const status = fields[0] ?? ''
    if (status.startsWith('R') || status.startsWith('C')) {
      const oldPath = fields[1] ?? ''
      const newPath = fields[2] ?? oldPath
      if (prefix !== '' && !newPath.startsWith(prefix)) continue
      files.push({
        status,
        path: prefix === '' ? newPath : newPath.slice(prefix.length),
        oldPath: prefix === '' ? oldPath : (oldPath.startsWith(prefix) ? oldPath.slice(prefix.length) : undefined),
      })
    } else {
      const filePath = fields[1] ?? ''
      if (prefix !== '' && !filePath.startsWith(prefix)) continue
      files.push({ status, path: prefix === '' ? filePath : filePath.slice(prefix.length) })
    }
  }
  return { hash, files }
}

/** Resolve an optional workspace-relative `repo` selector to a real directory. */
export async function resolveRepoRoot(root, repoPath = '') {
  const raw = typeof repoPath === 'string' ? repoPath.trim() : ''
  if (isAbsolute(raw) || /^[A-Za-z]:[\\/]/.test(raw)) {
    throw gitError('invalid-repo-path', 'The repository path must be relative to the workspace root.', 400)
  }
  const segments = raw.replace(/\\/g, '/').split('/').filter((segment) => segment !== '' && segment !== '.')
  if (segments.some((segment) => segment === '..')) {
    throw gitError('outside-root', 'The repository path escapes the workspace root.', 403)
  }
  let rootReal
  try {
    rootReal = await realpath(resolve(root))
  } catch {
    throw gitError('invalid-root', 'The workspace root does not exist.', 400)
  }
  const candidate = resolve(rootReal, ...segments)
  let repoAbs
  try {
    repoAbs = await realpath(candidate)
  } catch {
    throw gitError('invalid-repo', 'That repository folder does not exist.', 400)
  }
  const rel = relative(rootReal, repoAbs).split(sep).join('/')
  if (rel === '..' || rel.startsWith('../') || isAbsolute(rel)) {
    throw gitError('outside-root', 'The repository path escapes the workspace root.', 403)
  }
  return { absolute: repoAbs, relative: rel === '' ? '.' : rel }
}

async function gitTopLevel(dir) {
  const result = await runGit(dir, ['rev-parse', '--show-toplevel'])
  if (result.code !== 0) return null
  const top = result.stdout.trim()
  if (top === '') return null
  try {
    return await realpath(top)
  } catch {
    return null
  }
}

/** Scan the workspace (and nested directories up to 4 levels) for Git work trees. */
export async function scanRepos(root) {
  await gitVersion()
  let rootReal
  try {
    rootReal = await realpath(resolve(root))
  } catch {
    throw gitError('invalid-root', 'The workspace root does not exist.', 400)
  }
  const repos = []
  const seen = new Set()
  let dirsSeen = 0
  let truncated = false

  const consider = async (dir) => {
    if (repos.length >= SCAN_MAX_REPOS) {
      truncated = true
      return
    }
    const top = await gitTopLevel(dir)
    if (top === null || seen.has(top)) return
    const rel = relative(rootReal, top).split(sep).join('/')
    if (rel === '..' || rel.startsWith('../') || isAbsolute(rel)) return
    seen.add(top)
    const entry = { path: rel === '' ? '.' : rel, name: basename(top), branch: '', ahead: null, behind: null, changes: 0 }
    try {
      const current = await status(top)
      if (current?.repo === true) {
        entry.branch = current.branch ?? ''
        entry.ahead = current.ahead ?? null
        entry.behind = current.behind ?? null
        entry.changes = Array.isArray(current.changes) ? current.changes.length : 0
      }
    } catch (error) {
      entry.error = error?.message ?? String(error)
    }
    repos.push(entry)
  }

  const walk = async (dir, depth) => {
    if (truncated) return
    if (dirsSeen >= SCAN_MAX_DIRS) {
      truncated = true
      return
    }
    dirsSeen += 1
    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    if (entries.some((entry) => entry.name === '.git')) await consider(dir)
    if (depth >= SCAN_MAX_DEPTH) return
    for (const entry of entries) {
      if (!entry.isDirectory()) continue
      if (entry.name === '.git' || SCAN_SKIP.has(entry.name)) continue
      await walk(join(dir, entry.name), depth + 1)
      if (truncated) return
    }
  }

  await walk(rootReal, 0)
  repos.sort((left, right) => {
    if (left.path === '.') return -1
    if (right.path === '.') return 1
    return left.path.localeCompare(right.path)
  })
  return { repos, truncated }
}

/** Initialise a Git repository at the workspace root. */
export async function initRepo(root) {
  await gitVersion()
  if (await isRepo(root)) throw gitError('already-repo', 'This workspace is already a Git repository.', 400)
  const result = await runGit(root, ['init'])
  if (result.code !== 0) throw gitError('git-failed', (result.stderr || result.stdout || 'git init failed.').trim(), 500)
  let branch = ''
  try {
    const current = await status(root)
    branch = current?.branch ?? ''
  } catch {}
  return { initialized: true, repo: { path: '.', name: basename(resolve(root)), branch } }
}

/** Cached `git --version`; 501 when git is missing. */
export async function gitVersion() {
  if (cachedVersion !== null) return cachedVersion
  const result = await runGit(process.cwd(), ['--version'])
  if (result.code !== 0) throw gitError('git-unavailable', 'Git is not installed or not on PATH.', 501)
  cachedVersion = result.stdout.trim()
  return cachedVersion
}

/** True when root is inside a Git work tree; throws 501 when git is unavailable. */
export async function isRepo(root) {
  const result = await runGit(root, ['rev-parse', '--is-inside-work-tree'])
  if (result.code === 0) return result.stdout.trim() === 'true'
  if (/not a git repository/i.test(result.stderr)) return false
  return false
}

async function requireRepo(root) {
  await gitVersion()
  if (!(await isRepo(root))) {
    throw gitError('not-a-repo', 'The workspace is not a Git repository.', 400)
  }
}

async function repoPrefix(root) {
  const result = await runGit(root, ['rev-parse', '--show-prefix'])
  if (result.code !== 0) return ''
  return result.stdout.trim()
}

const CONFLICT_CODES = new Set(['DD', 'AU', 'UD', 'UA', 'DU', 'AA', 'UU'])

// Pathspecs must point inside the repository even when the workspace root is a
// subdirectory. `:(top,literal)` anchors them at the repository root, so the same
// argv works for both a root workspace and a nested one.
function gitPathSpec(prefix, relPath) {
  return `:(top,literal)${prefix}${relPath}`
}


function kindOf(index, worktree, untracked) {
  if (untracked) return 'untracked'
  const pair = `${index}${worktree}`
  if (CONFLICT_CODES.has(pair)) return 'conflicted'
  if (index === 'R' || worktree === 'R') return 'renamed'
  if (index === 'A' || worktree === 'A') return 'added'
  if (index === 'D' || worktree === 'D') return 'deleted'
  return 'modified'
}

/** Parse the `-z -b` porcelain output. Exported for the host tests. */
export function parseStatus(output) {
  const tokens = output.split('\u0000')
  let branch = ''
  let ahead = null
  let behind = null
  let upstream = null
  const changes = []
  let index = 0
  if (tokens[0] !== undefined && tokens[0].startsWith('## ')) {
    const header = tokens[0].slice(3)
    index = 1
    const sync = /^([^.[\s]+)(?:\.\.\.(\S+))?(?: \[([^\]]*)\])?$/.exec(header)
    if (sync !== null) {
      branch = sync[1].trim()
      if (branch === 'HEAD' || branch === 'HEAD(no branch)') branch = 'HEAD (detached)'
      upstream = sync[2] ?? null
      if (upstream !== null) {
        ahead = 0
        behind = 0
        const aheadMatch = /ahead (\d+)/.exec(sync[3] ?? '')
        const behindMatch = /behind (\d+)/.exec(sync[3] ?? '')
        if (aheadMatch !== null) ahead = Number(aheadMatch[1])
        if (behindMatch !== null) behind = Number(behindMatch[1])
      }
    } else {
      branch = header.split('...')[0].trim()
    }
  }
  while (index < tokens.length) {
    const token = tokens[index]
    index += 1
    if (token === '') continue
    if (token.startsWith('## ')) continue
    if (token.length < 4) continue
    const indexCode = token[0]
    const worktreeCode = token[1]
    const path = token.slice(3)
    const untracked = indexCode === '?' && worktreeCode === '?'
    const staged = indexCode !== ' ' && indexCode !== '?'
    const unstaged = worktreeCode !== ' ' && worktreeCode !== '?'
    let originalPath
    if (indexCode === 'R' || indexCode === 'C' || worktreeCode === 'R' || worktreeCode === 'C') {
      originalPath = tokens[index]
      index += 1
    }
    changes.push({
      path,
      originalPath: originalPath === undefined ? undefined : originalPath,
      index: indexCode,
      worktree: worktreeCode,
      staged,
      untracked,
      unstaged,
      kind: kindOf(indexCode, worktreeCode, untracked),
    })
  }
  return { branch, ahead, behind, upstream, changes }
}

export async function status(root) {
  await gitVersion()
  if (!(await isRepo(root))) return { repo: false }
  const prefix = await repoPrefix(root)
  const result = await runGitChecked(root, ['status', '--porcelain=v1', '-b', '-z', '--untracked-files=all'])
  const parsed = parseStatus(result.stdout)
  let changes = parsed.changes
  if (prefix !== '') {
    // git reports repository-root-relative paths; only the workspace subtree belongs
    // to this panel, and the client speaks root-relative paths.
    changes = changes
      .filter((change) => change.path.startsWith(prefix))
      .map((change) => {
        const originalPath = change.originalPath !== undefined && change.originalPath.startsWith(prefix)
          ? change.originalPath.slice(prefix.length)
          : undefined
        return { ...change, path: change.path.slice(prefix.length), originalPath }
      })
  }
  return {
    repo: true,
    root,
    branch: parsed.branch,
    ahead: parsed.ahead,
    behind: parsed.behind,
    changes,
    gitVersion: cachedVersion,
  }
}

async function resolveExistingPath(root, relPath) {
  if (typeof relPath !== 'string' || relPath.trim() === '') {
    throw gitError('invalid-request', 'A workspace-relative path is required.', 400)
  }
  if (isAbsolute(relPath) || /^[a-zA-Z]:/.test(relPath)) {
    throw gitError('invalid-request', 'The path must be relative to the workspace root.', 400)
  }
  if (relPath.split('/').some((segment) => segment === '..')) {
    throw gitError('outside-root', 'The path must not climb out of the workspace root.', 403)
  }
  const target = joinUnderRoot(root, relPath)
  if (target === null) throw gitError('outside-root', 'Path escapes the workspace root.', 403)
  const rel = relative(resolve(root), target).split('\\').join('/')
  if (rel === '' || rel.startsWith('../')) throw gitError('outside-root', 'Path escapes the workspace root.', 403)
  return rel
}

export async function diff(root, relPath, staged = false) {
  await requireRepo(root)
  const prefix = await repoPrefix(root)
  const path = await resolveExistingPath(root, relPath)
  const args = ['diff', '--no-color', '--no-ext-diff', '--unified=3']
  if (staged === true) args.push('--cached')
  args.push('--', gitPathSpec(prefix, path))
  const result = await runGitChecked(root, args)
  const buffer = Buffer.from(result.stdout, 'utf8')
  const truncated = buffer.length > MAX_DIFF_BYTES
  const text = truncated ? buffer.subarray(0, MAX_DIFF_BYTES).toString('utf8') : result.stdout
  if (text === '') {
    // No diff: a never-tracked/missing path is 404, but an existing unchanged file is
    // still a valid empty diff.
    let exists = true
    try {
      await stat(joinUnderRoot(root, path))
    } catch {
      exists = false
    }
    if (!exists) throw gitError('not-found', 'That file no longer exists.', 404)
  }
  return { path, staged: staged === true, diff: text, truncated }
}

function validatePaths(paths) {
  if (!Array.isArray(paths) || paths.length === 0) {
    throw gitError('invalid-request', 'A non-empty list of paths is required.', 400)
  }
  return paths.map((item) => {
    if (typeof item !== 'string') throw gitError('invalid-request', 'Every path must be a string.', 400)
    return item
  })
}

export async function stage(root, paths) {
  await requireRepo(root)
  const prefix = await repoPrefix(root)
  const list = validatePaths(paths)
  const checked = []
  for (const item of list) checked.push(await resolveExistingPath(root, item))
  await runGitChecked(root, ['add', '--', ...checked.map((path) => gitPathSpec(prefix, path))])
  return { staged: checked }
}

export async function unstage(root, paths) {
  await requireRepo(root)
  const prefix = await repoPrefix(root)
  const list = validatePaths(paths)
  const checked = []
  for (const item of list) checked.push(await resolveExistingPath(root, item))
  const specs = checked.map((path) => gitPathSpec(prefix, path))
  let result = await runGit(root, ['restore', '--staged', '--', ...specs])
  if (result.code !== 0) {
    result = await runGit(root, ['reset', '-q', 'HEAD', '--', ...specs])
  }
  if (result.code !== 0) {
    throw gitError('git-failed', (result.stderr || 'Cannot unstage the paths.').trim(), 500)
  }
  return { unstaged: checked }
}

export async function discard(root, paths) {
  await requireRepo(root)
  const prefix = await repoPrefix(root)
  const list = validatePaths(paths)
  const checked = []
  for (const item of list) checked.push(await resolveExistingPath(root, item))
  const current = await status(root)
  const byPath = new Map((current.changes ?? []).map((change) => [change.path, change]))
  const refused = []
  for (const path of checked) {
    const change = byPath.get(path)
    if (change === undefined || change.untracked === true || change.kind === 'conflicted'
      || change.staged === true || change.unstaged !== true) {
      refused.push(path)
    }
  }
  if (refused.length > 0) {
    throw gitError(
      'discard-refused',
      `Only tracked files with unstaged changes can be discarded: ${refused.join(', ')}. Delete untracked files from the file tree instead.`,
      400,
    )
  }
  await runGitChecked(root, ['restore', '--worktree', '--', ...checked.map((path) => gitPathSpec(prefix, path))])
  return { discarded: checked }
}

export async function commit(root, message, options = {}) {
  await requireRepo(root)
  const prefix = await repoPrefix(root)
  const text = typeof message === 'string' ? message.trim() : ''
  if (text === '' || text.length > MAX_MESSAGE) {
    throw gitError('invalid-request', `The commit message must be non-empty and at most ${MAX_MESSAGE} characters.`, 400)
  }
  if (options?.stageAll === true) {
    // Only stage the workspace subtree when the workspace is a repository subdirectory.
    if (prefix === '') await runGitChecked(root, ['add', '-A'])
    else await runGitChecked(root, ['add', '-A', '--', gitPathSpec(prefix, '')])
  }
  // During a merge the index may legitimately equal HEAD (e.g. every conflict was
  // resolved with "ours"); git commit still creates the merge commit, so the
  // nothing-to-commit precheck must be skipped while MERGE_HEAD exists.
  const mergeHead = await runGit(root, ['rev-parse', '-q', '--verify', 'MERGE_HEAD'])
  const inMerge = mergeHead.code === 0 && mergeHead.stdout.trim() !== ''
  if (!inMerge) {
    const stagedCheck = await runGit(root, ['diff', '--cached', '--quiet'])
    if (stagedCheck.code === 0) {
      throw gitError('nothing-to-commit', 'There are no staged changes to commit.', 400)
    }
  }
  const result = await runGit(root, ['commit', '-m', text])
  if (result.code !== 0) {
    const raw = `${result.stderr}${result.stdout}`
    if (/user\.(name|email)|Please tell me who you are|Author identity unknown|unable to auto-detect email|no identity/i.test(raw)) {
      throw gitError('identity-missing', `Git needs user.name and user.email configured first. ${raw.trim()}`, 400)
    }
    if (/nothing to commit|no changes added to commit/i.test(raw)) {
      throw gitError('nothing-to-commit', 'There are no staged changes to commit.', 400)
    }
    throw gitError('commit-failed', raw.trim() || 'git commit failed.', 500)
  }
  const hashResult = await runGit(root, ['rev-parse', '--short', 'HEAD'])
  return {
    committed: true,
    summary: text.split('\n')[0],
    hash: hashResult.code === 0 ? hashResult.stdout.trim() : '',
  }
}

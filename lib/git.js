// File-level Git operations for the source-control panel: status, diff and the
// three write actions (stage / unstage / discard) plus commit. Everything runs the
// local `git` binary with an argument array; there are no network, checkout, reset
// --hard or branch operations here.
import { spawn } from 'node:child_process'
import { stat } from 'node:fs/promises'
import { isAbsolute, relative, resolve } from 'node:path'
import { FileError } from './files.js'
import { joinUnderRoot } from './paths.js'

const GIT_TIMEOUT_MS = 30000
const MAX_DIFF_BYTES = 200 * 1024
const MAX_MESSAGE = 5000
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
  const stagedCheck = await runGit(root, ['diff', '--cached', '--quiet'])
  if (stagedCheck.code === 0) {
    throw gitError('nothing-to-commit', 'There are no staged changes to commit.', 400)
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

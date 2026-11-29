// Repository hygiene: no UTF-8 BOMs, valid JSON, and a loadable client entry name.
// A BOM in package.json makes the DSH loader fail with "Unexpected token '﻿'".
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

const ROOT = process.argv[2] ?? process.cwd()
const SKIP = new Set(['node_modules', '.git'])
const TEXT = /\.(json|js|mjs|yml|yaml|md|svg|txt)$/i
let failures = 0
const check = (label, condition, detail = '') => {
  if (!condition) failures += 1
  console.log(`${condition ? 'PASS' : 'FAIL'}  ${label}${detail ? `  ${detail}` : ''}`)
}

const files = []
function walk(directory) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (SKIP.has(entry.name)) continue
    const path = join(directory, entry.name)
    if (entry.isDirectory()) walk(path)
    else if (TEXT.test(entry.name)) files.push(path)
  }
}
walk(ROOT)

const withBom = files.filter((path) => {
  const buffer = readFileSync(path)
  return buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf
})
check('no UTF-8 BOM in text files', withBom.length === 0, withBom.map((path) => relative(ROOT, path)).join(', '))

const jsonFiles = files.filter((path) => path.endsWith('.json'))
let badJson = []
for (const path of jsonFiles) {
  try {
    JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''))
  } catch (error) {
    badJson.push(`${relative(ROOT, path)}: ${error.message}`)
  }
}
check('every JSON file parses', badJson.length === 0, badJson.join('; '))

const manifest = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8').replace(/^\uFEFF/, ''))
check('manifest declares the bundle patch', typeof manifest?.dsh?.bundle?.patch === 'string', String(manifest?.dsh?.bundle?.patch))
check('manifest declares the web client half', manifest?.dsh?.client?.platform === 'web', String(manifest?.dsh?.client?.platform))
check('manifest version is semver', /^\d+\.\d+\.\d+$/.test(manifest.version), manifest.version)

const client = readFileSync(join(ROOT, 'client.js'), 'utf8')
check('client registers a module loader entry', client.includes('__ModuleLoader__') && client.includes("id: 'dsh-code-editor'"))
check('client does not import @deepseek-ai packages', !/require\(['"]@deepseek-ai\//.test(client))

console.log(`\n${failures === 0 ? 'all checks passed' : `${failures} check(s) failed`}`)
process.exitCode = failures === 0 ? 0 : 1

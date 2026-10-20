#!/usr/bin/env node
// The no-silent-deletion guard.
//
// WHAT IT IS FOR
// ==============
// Deleting a file is a one-line act with a large blast radius, and in this
// repository the blast radius has actually been realised: the merge-all
// revert removed 209 files and 37,193 lines, and the server that survived it
// was 163 lines long. Nothing failed. The build was green. The server ran.
//
// This guard makes that act VISIBLE. It diffs the working tree against the
// previous commit on `main` and fails on the DELETION of any tracked source
// file, unless the file is listed in `scripts/deletion-allowlist.json` with
// a one-line reason.
//
// The allowlist is the point. A deletion that is intended is a deletion with a
// sentence attached to it, and the sentence lives in the repository, so the
// next person to read the history can see WHY the file is gone rather than
// discovering it by wondering. An unexplained deletion is indistinguishable
// from an accident, and the merge-all revert is what that looks like.
//
// WHAT COUNTS AS A SOURCE FILE
// ============================
// Anything tracked, under `client/src`, `server/src`, `packages/`, `scripts/`
// or `test/`, that is not a build artifact. Generated output (`dist/`,
// `node_modules/`, `coverage/`) is excluded because it is not tracked in the
// first place.
//
// WHAT IT DOES NOT DO
// ===================
// It does not decide whether a deletion is a good idea. It makes the deletion
// a DECISION with a recorded reason, which is the part that was missing.
//
// Usage:
//   node scripts/validate-no-silent-deletion.mjs
//   node scripts/validate-no-silent-deletion.mjs --base <ref>   (default: main)

import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const scriptFile = fileURLToPath(import.meta.url)
const repoRoot = path.resolve(path.dirname(scriptFile), '..')

/** The source roots a deletion is checked in. */
const SOURCE_ROOTS = ['client/src/', 'server/src/', 'packages/', 'scripts/', 'test/']

/** Paths that are build output and are never tracked. */
const IGNORED = ['node_modules/', 'dist/', 'coverage/', '.webpack_cache/']

function normalize(p) {
  return p.split(path.sep).join('/')
}

function git(args) {
  return execFileSync('git', args, { cwd: repoRoot, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
}

function parseArgs(argv) {
  const args = { base: 'main' }
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--base' && argv[i + 1]) {
      args.base = argv[i + 1]
      i += 1
    }
  }
  return args
}

function loadAllowlist() {
  const file = path.join(repoRoot, 'scripts', 'deletion-allowlist.json')
  if (!fs.existsSync(file)) return { allowed: {} }
  const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
  return { allowed: parsed.allowed ?? {} }
}

function isSourcePath(p) {
  if (IGNORED.some((prefix) => p.startsWith(prefix))) return false
  return SOURCE_ROOTS.some((prefix) => p.startsWith(prefix))
}

/**
 * The base commit to diff against.
 *
 * `main` is the right default: the guard is about changes LANDING on main, and
 * the wave's integration branches are merged into main. When the guard runs on
 * a branch that is not main, the diff is against the merge base of main and
 * the branch, so a worker's deletions are measured against what they started
 * from.
 */
function resolveBase(base) {
  try {
    git(['rev-parse', '--verify', `${base}^{commit}`])
  } catch {
    console.error(`[deletions] base ref '${base}' does not resolve — nothing to check.`)
    process.exit(1)
  }
  let baseCommit
  try {
    baseCommit = git(['merge-base', base, 'HEAD']).trim()
  } catch {
    baseCommit = git(['rev-parse', `${base}^{commit}`]).trim()
  }
  return baseCommit
}

function main() {
  const args = parseArgs(process.argv.slice(2))
  const { allowed } = loadAllowlist()

  const baseCommit = resolveBase(args.base)

  let diff
  try {
    diff = git(['diff', '--name-status', '--find-renames', baseCommit, 'HEAD'])
  } catch (error) {
    console.error('[deletions] could not diff against the base commit.')
    console.error(String(error.stdout || error.stderr || error.message))
    process.exit(1)
  }

  const deleted = []
  for (const line of diff.split('\n')) {
    if (!line.trim()) continue
    const parts = line.split('\t')
    const status = parts[0]
    if (!status.startsWith('D')) continue
    const filePath = normalize(parts[parts.length - 1])
    if (!isSourcePath(filePath)) continue
    deleted.push(filePath)
  }

  // Also catch deletions that exist only in the WORKING TREE (not yet
  // committed) - a deletion staged but not committed is still a deletion.
  let worktreeDeleted = []
  try {
    const status = git(['status', '--porcelain'])
    for (const line of status.split('\n')) {
      if (!line.trim()) continue
      const code = line.slice(0, 2)
      if (code.includes('D')) {
        const filePath = normalize(line.slice(3).trim())
        if (isSourcePath(filePath)) worktreeDeleted.push(filePath)
      }
    }
  } catch {
    /* a dirty tree is not required for the guard to work */
  }

  const all = [...new Set([...deleted, ...worktreeDeleted])].sort()
  const unexplained = all.filter((f) => !(f in allowed))
  const explained = all.filter((f) => f in allowed)

  if (explained.length > 0) {
    console.log(`[deletions] ${explained.length} deletion(s) with a recorded reason:`)
    for (const f of explained) console.log(`  ${f}\n      reason: ${allowed[f]}`)
    console.log('')
  }

  if (unexplained.length === 0) {
    console.log(`[deletions] OK — no unexplained source deletions against ${baseCommit.slice(0, 10)} (${all.length} checked).`)
    return
  }

  console.error(`[deletions] ${unexplained.length} source file(s) deleted with NO recorded reason:`)
  for (const f of unexplained) console.error(`  ${f}`)
  console.error('')
  console.error('Deleting a source file is a decision, not a side effect. Either:')
  console.error('  - restore the file, or')
  console.error('  - add it to scripts/deletion-allowlist.json with a one-line reason:')
  console.error('      { "allowed": { "path/to/file.ts": "why it is gone" } }')
  console.error('')
  console.error('An unexplained deletion is indistinguishable from an accident, and the')
  console.error('merge-all revert is what that looks like: 209 files and 37,193 lines')
  console.error('gone, with a green build and a server that still ran.')
  process.exit(1)
}

main()

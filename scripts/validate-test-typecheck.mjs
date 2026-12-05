#!/usr/bin/env node
// The test-tree type-check RATCHET.
//
// WHAT IT IS FOR
// ==============
// The test tree was in NO tsconfig at all. `npm run type-check` covers the
// server and the client; the 670 test files were in neither, so a type error
// in a test was invisible until vitest failed to PARSE the file at runtime -
// a much later and much worse signal, and the kind of thing that gets worked
// around instead of fixed.
//
// Putting `type-check:test` into CI as a BLOCKING step does not work today,
// and pretending otherwise is how a gate becomes decoration: the tree carries a
// large amount of pre-existing test type debt, and a step that is red on
// arrival is a step people learn to ignore. The bundle budget was exactly
// that failure, and it was re-armed at the measured size rather than left to
// fail forever.
//
// So this is a RATCHET, and it is the same shape as the domain-leakage
// baseline that already exists in this repository:
//
//   - the baseline is the TRUE measured error count, with its provenance
//     recorded next to it;
//   - the count may FALL, and the gate says so;
//   - the count may not RISE.
//
// Every error that is fixed is a permanent win: the floor goes down and stays
// down. Every error that is added takes the budget with it, and the diff of
// the baseline file is where that gets reviewed.
//
// Usage:
//   node scripts/validate-test-typecheck.mjs
//   node scripts/validate-test-typecheck.mjs --update   (record the current count)

import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const scriptFile = fileURLToPath(import.meta.url)
const repoRoot = path.resolve(path.dirname(scriptFile), '..')
const baselineFile = path.join(repoRoot, 'scripts', 'test-typecheck-baseline.json')

const TSC = path.join(repoRoot, 'node_modules', 'typescript', 'bin', 'tsc')
const PROJECT = path.join(repoRoot, 'test', 'tsconfig.json')

function loadBaseline() {
  if (!fs.existsSync(baselineFile)) return { maxErrors: 0 }
  return JSON.parse(fs.readFileSync(baselineFile, 'utf8'))
}

function countErrors() {
  let output = ''
  let ok = false
  try {
    output = execFileSync(process.execPath, [TSC, '--noEmit', '-p', PROJECT], {
      cwd: repoRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: 128 * 1024 * 1024,
    })
    ok = true
  } catch (error) {
    // tsc exits non-zero when there are errors, and that is the normal case
    // here. Its diagnostics come on stdout.
    output = `${error.stdout || ''}\n${error.stderr || ''}`
    ok = error.status === 0
  }
  const lines = output.split('\n')
  const errors = lines.filter((l) => /error TS\d+:/.test(l))
  return { count: errors.length, errors, raw: output, ok }
}

function main() {
  const update = process.argv.includes('--update')
  const baseline = loadBaseline()
  const { count, errors, raw, ok } = countErrors()

  if (raw.trim() === '' && !ok) {
    console.error('[test-typecheck] the type-check produced NO output. That is a crash, not a pass:')
    console.error('  tsc --noEmit -p test/tsconfig.json said nothing at all.')
    process.exit(1)
  }

  if (update) {
    const next = {
      maxErrors: count,
      _comment: [
        'The TRUE measured number of type errors in the test tree.',
        '',
        'The test tree was in no tsconfig at all until 2026-10-20, so these were',
        'invisible: a type error in a test surfaced only when vitest failed to',
        'PARSE the file at runtime.',
        '',
        'This is a RATCHET. The count may FALL, and the gate says so when it does.',
        'It may not RISE. Fixing an error is a permanent win; adding one spends',
        'the budget, and the diff of this file is where that gets reviewed.',
        '',
        'Lower it with: node scripts/validate-test-typecheck.mjs --update',
      ],
      measuredAt: new Date().toISOString().slice(0, 10),
    }
    fs.writeFileSync(baselineFile, JSON.stringify(next, null, 2) + '\n', 'utf8')
    console.log(`[test-typecheck] baseline recorded: ${count} error(s) allowed.`)
    return
  }

  const max = baseline.maxErrors
  if (typeof max !== 'number') {
    console.error('[test-typecheck] the baseline has no numeric maxErrors. Fix scripts/test-typecheck-baseline.json.')
    process.exit(1)
  }

  if (count > max) {
    console.error(`[test-typecheck] ${count} type error(s) in the test tree; the ratchet allows ${max}.`)
    console.error(`[test-typecheck] ${count - max} more than the baseline. Fix them, or - if the tree`)
    console.error('[test-typecheck] is genuinely better and the baseline is stale - record it with:')
    console.error('[test-typecheck]   node scripts/validate-test-typecheck.mjs --update')
    console.error('')
    for (const line of errors.slice(0, 20)) console.error('  ' + line.trim())
    if (errors.length > 20) console.error(`  ... and ${errors.length - 20} more`)
    process.exit(1)
  }

  if (count < max) {
    console.log(`[test-typecheck] ${count} type error(s); the ratchet allows ${max}.`)
    console.log(`[test-typecheck] ${max - count} BELOW the baseline. Record the new number with:`)
    console.log('[test-typecheck]   node scripts/validate-test-typecheck.mjs --update')
    return
  }

  console.log(`[test-typecheck] OK - ${count} type error(s), at the ratchet baseline of ${max}.`)
}

main()

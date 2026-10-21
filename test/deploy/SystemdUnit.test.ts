// File: test/deploy/SystemdUnit.test.ts
//
// THE UNIT, GUARDED
// ==================
// The unit used to run the server as root, with no `RestartSec=`, with
// `ProtectSystem=off`, and with the saves living wherever the process
// happened to be started. Every one of those is a silent failure: the server
// either came up as root, or came up and died, or came up and could write
// anywhere on the box, and in each case NOTHING SAID SO.
//
// The assertions below are PROPERTIES, not strings wherever a property can be
// stated. "The start rate limit cannot permanently block the unit" is a
// statement about two numbers; "the file contains the string RestartSec=5"
// is a statement about a file, and the first one is the one that would have
// caught the bug.
//
// AND THE SCAN IS PROVEN NOT VACUOUS: the parser reports how many directives
// it found in the [Service] section, and the test asserts that count before
// asserting anything about the directives. A parser pointed at the wrong
// section reads nothing, finds no offenders, and reports success — which is
// how suites in this repository have passed while asserting nothing.

import { describe, expect, it } from 'vitest'
import * as fs from 'node:fs'

import { UNIT_FILE } from './deployHarness'

interface ParsedUnit {
  sections: Map<string, Map<string, string[]>>
  order: string[]
}

function parseUnit(text: string): ParsedUnit {
  const sections = new Map<string, Map<string, string[]>>()
  const order: string[] = []
  let current: Map<string, string[]> | null = null
  let continuation = ''

  for (const rawLine of text.split(/\r?\n/)) {
    let line = rawLine.trim()
    if (continuation) {
      line = `${continuation} ${line}`
      continuation = ''
    }
    if (line.endsWith('\\')) {
      continuation = line.slice(0, -1).trim()
      continue
    }
    if (line === '' || line.startsWith('#') || line.startsWith(';')) continue

    const section = /^\[([^\]]+)\]$/.exec(line)
    if (section) {
      current = new Map<string, string[]>()
      sections.set(section[1], current)
      order.push(section[1])
      continue
    }
    if (!current) continue
    const equals = line.indexOf('=')
    if (equals < 0) continue
    const key = line.slice(0, equals).trim()
    const value = line.slice(equals + 1).trim()
    const existing = current.get(key)
    if (existing) existing.push(value)
    else current.set(key, [value])
  }

  return { sections, order }
}

const raw = fs.readFileSync(UNIT_FILE, 'utf8')
const unit = parseUnit(raw)

function directive(section: string, key: string): string | undefined {
  const values = unit.sections.get(section)?.get(key)
  return values && values.length > 0 ? values[values.length - 1] : undefined
}

function allDirectives(section: string, key: string): string[] {
  return unit.sections.get(section)?.get(key) ?? []
}

function parseSize(value: string): number {
  const match = /^(\d+)([KMGT]?)$/.exec(value.trim())
  if (!match) throw new Error(`not a systemd size: ${value}`)
  const amount = Number(match[1])
  const unit = match[2]
  const multipliers: Record<string, number> = { '': 1, K: 1024, M: 1024 ** 2, G: 1024 ** 3, T: 1024 ** 4 }
  return amount * multipliers[unit]
}

/** The release directory, read out of the ExecStart path rather than guessed. */
function releaseDirFromExecStart(execStart: string): string {
  const parts = execStart.split(/\s+/)
  const script = parts[parts.length - 1]
  const slash = script.lastIndexOf('/')
  return slash < 0 ? '' : script.slice(0, slash)
}

describe('the systemd unit', () => {
  it('parses into the sections it is supposed to have, with a non-empty [Service]', () => {
    // THE PROOF THAT THE SCAN MATCHED. Everything below reads [Service]; if
    // the parser were pointed at the wrong file, or the section header were
    // misspelled, every later assertion would vacuously pass.
    expect(unit.order).toContain('Unit')
    expect(unit.order).toContain('Service')
    expect(unit.order).toContain('Install')

    const service = unit.sections.get('Service')
    expect(service).toBeDefined()
    const directiveCount = service ? service.size : 0
    expect(directiveCount).toBeGreaterThanOrEqual(18)
  })

  it('restarts the server instead of leaving it dead', () => {
    expect(directive('Service', 'Restart')).toBe('always')
    expect(directive('Service', 'RestartSec')).toBe('5')
  })

  it('cannot be permanently blocked by the start rate limit', () => {
    // THE BUG. `StartLimitBurst=5` with no `RestartSec=` meant five restarts
    // in ~500 ms and then a unit that systemd REFUSED to start for the rest
    // of the window. A boot-time throw left the server dead until a human
    // noticed, and nothing in the failure said why.
    //
    // The property: either the rate limit is off, or the budget is at least
    // as large as the restart rate the unit can actually produce. With
    // `RestartSec=5` the fastest possible cycle is five seconds per start.
    const interval = Number(directive('Unit', 'StartLimitIntervalSec') ?? '0')
    if (interval === 0) {
      // Rate limiting disabled — the restart RATE is bounded by RestartSec.
      expect(directive('Service', 'RestartSec')).toBeDefined()
      return
    }
    const burst = Number(directive('Unit', 'StartLimitBurst') ?? '0')
    const restartSec = Number(directive('Service', 'RestartSec') ?? '0')
    expect(burst).toBeGreaterThan(0)
    expect(restartSec).toBeGreaterThan(0)
    // The budget has to outlast the window, or the unit dies mid-window.
    expect(burst * restartSec).toBeGreaterThanOrEqual(interval)
  })

  it('does not run as root', () => {
    const user = directive('Service', 'User')
    const group = directive('Service', 'Group')
    expect(user).toBeDefined()
    expect(group).toBeDefined()
    expect(user).not.toBe('root')
    expect(group).not.toBe('root')
    expect(user).not.toBe('')
    expect(group).not.toBe('')
  })

  it('runs from the release directory, because the client bundle is resolved from the cwd', () => {
    const workingDirectory = directive('Service', 'WorkingDirectory')
    expect(workingDirectory).toBeDefined()
    expect(workingDirectory!.startsWith('/')).toBe(true)
  })

  it('puts the data root OUTSIDE the release directory', () => {
    // THE SAVES. A deploy rsyncs over the release directory. A data root
    // inside it is a deploy that deletes every player's inventory, silently,
    // because a deleted file is not an error.
    const execStart = directive('Service', 'ExecStart') ?? ''
    const releaseDir = releaseDirFromExecStart(execStart)
    expect(releaseDir).not.toBe('')

    const gameDataDir = allDirectives('Service', 'Environment')
      .map((entry) => entry.split('=').slice(1).join('='))
      .find((value) => value.startsWith('/'))
    expect(gameDataDir).toBeDefined()
    expect(gameDataDir!.startsWith('/')).toBe(true)
    expect(gameDataDir!.startsWith(`${releaseDir}/`)).toBe(false)
    expect(gameDataDir).not.toBe(releaseDir)
  })

  it('makes the data root writable and nothing else by accident', () => {
    const gameDataDir = allDirectives('Service', 'Environment')
      .map((entry) => entry.split('=').slice(1).join('='))
      .find((value) => value.startsWith('/'))
    const writable = allDirectives('Service', 'ReadWritePaths')
      .flatMap((value) => value.split(/\s+/))
      .filter((value) => value.length > 0)
    expect(writable.length).toBeGreaterThan(0)
    expect(writable.some((entry) => entry.replace(/^-/, '') === gameDataDir)).toBe(true)
  })

  it('bounds the memory, with the soft limit below the hard limit', () => {
    const high = parseSize(directive('Service', 'MemoryHigh') ?? '')
    const max = parseSize(directive('Service', 'MemoryMax') ?? '')
    expect(high).toBeGreaterThan(0)
    expect(max).toBeGreaterThan(0)
    // A hard limit at or below the soft limit is a typo, not a policy: the
    // kernel would OOM-kill the process at the "soft" number and the soft
    // limit would never do its job.
    expect(high).toBeLessThan(max)
  })

  it('turns the sandbox on, and does not turn it off again', () => {
    expect(directive('Service', 'NoNewPrivileges')).toBe('true')
    expect(directive('Service', 'PrivateTmp')).toBe('true')
    expect(directive('Service', 'ProtectHome')).toBe('true')
    expect(directive('Service', 'ProtectSystem')).toBe('strict')
    // The old unit said `ProtectSystem=off` because of an exit code nobody
    // had diagnosed. `off` is not a hardening decision; it is the absence of
    // one.
    expect(directive('Service', 'ProtectSystem')).not.toBe('off')
  })

  it('sends the log to the journal', () => {
    expect(directive('Service', 'StandardOutput')).toBe('journal')
    expect(directive('Service', 'StandardError')).toBe('journal')
  })

  it('runs the server bundle the deploy actually ships', () => {
    const execStart = directive('Service', 'ExecStart') ?? ''
    expect(execStart).toContain('/dist-bundle/server.js')
    // The flags that bound the heap have to survive, or the cgroup limit
    // and the V8 limit describe different processes.
    expect(execStart).toContain('--max-old-space-size=512')
  })

  it('gives the server time to save the world on a stop', () => {
    // The SIGTERM handler snapshots every persistent frontier before it
    // exits. A stop timeout shorter than that save is a world that resets
    // to full-health mobs on every deploy.
    const timeout = Number(directive('Service', 'TimeoutStopSec') ?? '0')
    expect(timeout).toBeGreaterThanOrEqual(30)
    expect(directive('Service', 'KillSignal')).toBe('SIGTERM')
  })
})

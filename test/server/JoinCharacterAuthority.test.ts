// @vitest-environment happy-dom
//
// This file touches the DOM, so it needs a browser environment even though
// the suite default is `node`. The default is `node` because 441 of the 638
// test files never touch the DOM, and paying ~1.5 s of happy-dom setup per
// file for a browser nothing uses was the suite's single biggest cost:
// 995 of its 2,486 CPU-seconds were `environment`.
//
// The list of files that carry this marker is EMPIRICAL - it is the set that
// fails under `--environment node` - not a scan for the word "document": a
// file can reach the DOM through a helper (the frontier world builders make
// a canvas), and a scan for the word would get that wrong in both
// directions.

// File: test/server/JoinCharacterAuthority.test.ts
//
// THE SHEET CANNOT REACH THE SERVER ANY MORE
// ============================================
// `HOST_GAME` and `PLAYER_JOIN` used to carry `frontierArchetypeId` + `allocation`, forwarded
// from the browser with a comment saying that was deliberate because `playerSessionRuntime`
// sanitises them. It did sanitise them, so it was never a cheat — but the SERVER STORED NO
// CHARACTER, which is the property that actually mattered for a permanent world.
//
// Removing the fields from the command types is not proof that they are gone: `ClientToServerMessage`
// is a union of loosely-typed records, `msg` is `any` at the handler, and a client is free to
// put whatever it likes on the wire. A leftover `msg.frontierArchetypeId` in the handler would
// type-check perfectly and fail silently, which is the shape this repo keeps paying for.
//
// So the assertion is made where it holds regardless of types: read the connection handler's
// source. That is unusual, and it is here because the alternative — a runtime test that mounts
// the whole express app and drives a real WebSocket — would test the framework more than the
// rule, and would have passed just as happily against the old code.

import { describe, expect, it } from 'vitest'
import * as fs from 'fs'
import * as path from 'path'

const SERVER_ROOT = path.resolve(__dirname, '../../server/src')
const INDEX_SOURCE = fs.readFileSync(path.join(SERVER_ROOT, 'index.ts'), 'utf8')
const COMMANDS_SOURCE = fs.readFileSync(
  path.resolve(__dirname, '../../packages/shared-contracts/src/network/commands.ts'),
  'utf8',
)

/**
 * The EXECUTABLE body of one join handler, with comments removed.
 *
 * Three things this has to get right, each learned by getting it wrong:
 *
 *  · BOUNDED. The first version looked for the next `"\n    case '"` and fell back to
 *    end-of-file when it did not match — so `HOST_GAME` "scanned" 30 000 characters, the rest of
 *    the file. The assertion passed, and it would have kept passing for the wrong reason: a
 *    `msg.allocation` read anywhere below would have failed a test named "HOST_GAME does not
 *    read it". `/\n\s*case '/` matches the real terminator at any indentation.
 *  · COMMENTS STRIPPED. These handlers carry a long comment explaining that the sheet is no
 *    longer read from the message, and that prose necessarily NAMES `msg.frontierArchetypeId`.
 *    Without stripping it, a correct implementation would fail its own test.
 *  · NON-EMPTY. A vacuous scan is the failure mode this file exists to avoid — one more on top
 *    of the one in `PlayerIdAuthority.test.ts`, where a removed function parameter left a green
 *    security test asserting nothing. The length floor makes an empty extraction fail loudly.
 */
function handlerBody(source: string, type: 'HOST_GAME' | 'PLAYER_JOIN'): string {
  const start = source.indexOf(`case '${type}'`)
  expect(start, `${type} handler not found`).toBeGreaterThan(-1)
  // Sliced from `start`, not `start + 1`, so the region still begins with `case '…'`. The
  // terminator search is unaffected either way: it requires a leading newline, which the first
  // character of the region cannot supply.
  const rest = source.slice(start)
  const next = rest.search(/\n\s*case '/)
  const body = next === -1 ? rest : rest.slice(0, next)

  const withoutComments = body
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/^\s*\/\/.*$/gm, ' ')

  expect(withoutComments.length, `${type} handler body is suspiciously short — extraction is broken`).toBeGreaterThan(200)
  return withoutComments
}

describe('the join payload carries a pointer, not a sheet', () => {
  it('scans a bounded handler body, not the rest of the file', () => {
    // The guard against the first version of `handlerBody`, which scanned 30 000 characters
    // because its terminator never matched. Without this, a `msg.allocation` read in some
    // unrelated handler would fail a test named "HOST_GAME does not read the sheet", and the
    // real signal — this handler — would be buried in a confusing message.
    for (const type of ['HOST_GAME', 'PLAYER_JOIN'] as const) {
      const body = handlerBody(INDEX_SOURCE, type)
      // Scale-free, so it cannot be tuned to a guess and cannot rot as the file grows: the
      // broken version scanned ~30 000 of ~60 000 characters, i.e. half the file.
      expect(body.length, `${type} body length`).toBeLessThan(INDEX_SOURCE.length / 10)
      // Sanity, direction matters: each body must START with its own case and must not run on
      // into another one. Checked per type because `PLAYER_JOIN`'s own body legitimately starts
      // with `case 'PLAYER_JOIN'` — the earlier version of this loop asserted the opposite for
      // both and failed for the right reason at the wrong place.
      expect(body, `${type} must start with its own case`).toMatch(new RegExp(`\\bcase '${type}'`))
      expect(body, `${type} must not contain another case`).not.toMatch(/\n\s*case '/)
    }
  })

  it('reads no archetype or allocation out of a HOST_GAME message', () => {
    const body = handlerBody(INDEX_SOURCE, 'HOST_GAME')
    // The old lines were `const frontierArchetypeId = sanitizeFrontierArchetypeId(msg.frontierArchetypeId)`
    // and `const allocation = msg.allocation ?? null`. Anything reading `msg.frontierArchetypeId`
    // or `msg.allocation` in executable code is the passthrough, however it is spelled.
    expect(body).not.toMatch(/msg\s*\.\s*frontierArchetypeId/)
    expect(body).not.toMatch(/msg\s*\.\s*allocation/)
  })

  it('reads no archetype or allocation out of a PLAYER_JOIN message', () => {
    const body = handlerBody(INDEX_SOURCE, 'PLAYER_JOIN')
    expect(body).not.toMatch(/msg\s*\.\s*frontierArchetypeId/)
    expect(body).not.toMatch(/msg\s*\.\s*allocation/)
  })

  it('takes the sheet from the identity, on both paths', () => {
    // Both, not one: the two handlers are separate code and a fix applied to only the one that
    // was easiest to find is the ordinary outcome.
    for (const type of ['HOST_GAME', 'PLAYER_JOIN'] as const) {
      const body = handlerBody(INDEX_SOURCE, type)
      expect(body, `${type} must resolve through the character store`).toContain('characterStore.characterForJoin(')
    }
  })

  it('checks initial cosmetic ownership against the account id on both join paths', () => {
    for (const type of ['HOST_GAME', 'PLAYER_JOIN'] as const) {
      const body = handlerBody(INDEX_SOURCE, type)
      expect(body, `${type} must resolve the session identity to its account`)
        .toMatch(/sanitizeOwnedPlayerAppearance\(\s*msg\.appearance,\s*accountIdOfSessionPlayerId\(playerId\),?\s*\)/)
    }
  })

  it('freezes the character on BOTH paths, or the lock has a hole in it', () => {
    // The lock is `playedAt`, and the join is what sets it. If only one handler called
    // `markPlayed`, a player could join as a locked character, disconnect, and then edit their
    // sheet freely — because the one path that plays a character failed to say so. Both are
    // asserted because "the other one too" is the usual way this rule ships half-applied.
    for (const type of ['HOST_GAME', 'PLAYER_JOIN'] as const) {
      const body = handlerBody(INDEX_SOURCE, type)
      expect(body, `${type} must freeze the character`).toContain('characterStore.markPlayed(')
    }
  })

  it('freezes AFTER resolving the character, not before', () => {
    // Order matters in the direction that bites: marking played before resolving would create a
    // lock for a character id the player does not own, and `markPlayed` on a missing id is a
    // silent no-op, so the failure would be a lock that never happens rather than an error.
    for (const type of ['HOST_GAME', 'PLAYER_JOIN'] as const) {
      const body = handlerBody(INDEX_SOURCE, type)
      expect(body.indexOf('characterStore.markPlayed('))
        .toBeGreaterThan(body.indexOf('characterStore.characterForJoin('))
    }
  })

  it('keeps the claimed id powerless rather than merely unused', () => {
    // `.characterForJoin(playerId, msg.characterId)` — the claimed id is PASSED, so a future
    // edit to make it authoritative is a one-word change. Asserting it is passed at all is
    // deliberate: dropping the argument would hide the mismatch diagnostics, and the argument
    // order is the thing that keeps `playerId` first.
    for (const type of ['HOST_GAME', 'PLAYER_JOIN'] as const) {
      const body = handlerBody(INDEX_SOURCE, type)
      expect(body).toMatch(/characterForJoin\(\s*playerId,\s*msg\.characterId\s*\)/)
    }
  })
})

describe('the wire contract no longer has the sheet fields', () => {
  it('declares characterId on both join commands', () => {
    const occurrences = COMMANDS_SOURCE.match(/characterId\?: string \| null;/g) ?? []
    expect(occurrences.length).toBe(2)
  })

  it('declares no frontierArchetypeId or allocation on either', () => {
    expect(COMMANDS_SOURCE).not.toMatch(/^\s*frontierArchetypeId\?:/m)
    expect(COMMANDS_SOURCE).not.toMatch(/^\s*allocation\?:/m)
  })

  it('has no client-side setter that stages a sheet for the join payload', () => {
    // `setPendingFrontierCharacter(archetypeId, allocation)` was the client's half of the
    // passthrough. If it comes back, the sheet is on the wire again.
    const clientSource = fs.readFileSync(
      path.resolve(__dirname, '../../client/src/3-network/network/MultiplayerClient.ts'),
      'utf8',
    )
    expect(clientSource).not.toContain('setPendingFrontierCharacter')
    expect(clientSource).not.toMatch(/frontierArchetypeId:\s*this\._pending/)
    expect(clientSource).not.toMatch(/allocation:\s*this\._pending/)
  })
})

describe('the client registers its character before joining', () => {
  const COORDINATOR_SOURCE = fs.readFileSync(
    path.resolve(__dirname, '../../client/src/4-runtime/runtime/coordinators/MultiplayerRuntimeCoordinator.ts'),
    'utf8',
  )

  it('posts the sheet, including the three fields that never used to travel', () => {
    // `hardcore`, `jobId` and `gender` are the rider from the handoff. They had no field in the
    // join payload, so there was nothing for the server to store and nothing was failing about
    // it. If they are dropped from this body they go back to being unreachable.
    const body = COORDINATOR_SOURCE.slice(
      COORDINATOR_SOURCE.indexOf('private async stageOwnedCharacter'),
      COORDINATOR_SOURCE.indexOf('private resolveDamageDirectionFromSource'),
    )
    for (const field of ['name', 'archetypeId', 'allocation', 'hardcore', 'jobId', 'gender']) {
      expect(body, `${field} must reach POST /auth/characters`).toContain(`${field}:`)
    }
    expect(body).toContain('/auth/characters')
  })

  it('adopts the server\'s sheet when the character is already locked', () => {
    // The silent-failure half. A refused re-entry with nothing done about it leaves the local
    // sheet showing an edit the server will never honour, and the two disagree forever with no
    // error anywhere. Writing the server's copy back makes localStorage a cache again, and it
    // needs no change to the creation screen — which reads the same loader — so the UI inherits
    // the correction rather than needing to be told.
    const body = COORDINATOR_SOURCE.slice(
      COORDINATOR_SOURCE.indexOf('private async stageOwnedCharacter'),
      COORDINATOR_SOURCE.indexOf('private resolveDamageDirectionFromSource'),
    )
    expect(body).toContain('adoptServerCharacter')
    expect(body).toMatch(/body\.locked === true/)
    expect(body).toContain('saveFrontierCharacterProfile')
  })

  it('never lets a failed registration stop the join', () => {
    // The failure mode this must not have: a character fetch that can prevent somebody from
    // joining is worse than the bug it fixes, and the null staging is what makes the server
    // fall back to the archetype's base sheet — which is exactly what an unreadable sheet
    // produced before.
    const body = COORDINATOR_SOURCE.slice(
      COORDINATOR_SOURCE.indexOf('private async stageOwnedCharacter'),
      COORDINATOR_SOURCE.indexOf('private resolveDamageDirectionFromSource'),
    )
    expect(body).toContain('setPendingCharacterId(null)')
    expect(body).toMatch(/catch\s*\(/)
  })

  it('awaits the registration before opening the socket', () => {
    // A join that raced ahead of the fetch would carry a null `characterId` on the FIRST join
    // after this change — which is the join every existing player makes — and they would
    // silently spawn as the base sheet and lose the points they spent.
    expect(COORDINATOR_SOURCE).toMatch(/await this\.stageOwnedCharacter\(/)
    expect(COORDINATOR_SOURCE).toMatch(/await callback\(\)/)
  })
})

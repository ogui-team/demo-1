// File: test/server/HostLobbyPipeline.test.ts
//
// THE SILENT DROP, GUARDED AT EVERY LINK.
//
// A hosted frontier came out of the play-online pipeline as an FFA arena with a round
// timer. Two independent causes, and NEITHER produced a type error or a warning:
//
//   1. `UICompositionCoordinator`'s character-host path hardcoded `mode: 'ffa'` while
//      hosting `aurelia_frontier`. Covered behaviorally in
//      `test/client/engine/runtime/UICompositionCoordinator.pointerCapture.test.ts`,
//      which drives the real coordinator and inspects the payload it hands to
//      `onHostLobby`.
//
//   2. `persistent` — the flag that says "world, not match" — was dropped TWICE on the
//      way from that payload to the socket. `hostLobby` did not declare the field, and
//      the wiring did not forward it. Both are plain-object forwards, so the compiler
//      had nothing to say: the field was simply absent from the object that reached
//      `HOST_GAME`, and the server built a 180-second round out of a frontier.
//
// This file guards the chain for cause 2, at each link, plus the server-side call site
// that the whole thing exists to reach.
//
// WHY SOURCE SCANNING HERE, WHEN BEHAVIORAL IS PREFERABLE
// -------------------------------------------------------
// The links above are plain-object forwards inside functions whose callers are async
// auth staging and a live socket. Mounting all of that to observe one field would test
// the harness far more than the field. And the failure mode is precisely "the field is
// absent from the object literal" — a fact about the source that a type cannot see,
// because widening the config type is what made the drop legal in the first place.
//
// This is the repo's own answer to that shape: `JoinCharacterAuthority.test.ts` scans
// the connection handler for exactly this reason, and `RemoteEquipmentMesh.test.ts`
// scans the coordinator for a forwarded option. A parameter removed from the signature
// is invisible to every behavioral test that passes it, so the test that guards it has
// to read what the code actually does rather than what the type says it does.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const read = (relativePath: string): string => readFileSync(resolve(__dirname, relativePath), 'utf8')

/**
 * The source from `startMarker` up to `endMarker` (or end of file).
 *
 * BOTH MARKERS ARE REQUIRED, and a missing start marker throws rather than returning an
 * empty slice. A scan that extracts zero characters passes every `not.toContain` ever
 * written against it — the `PlayerIdAuthority` trap, where a source-scanning test whose
 * region extraction silently matched nothing spent its life asserting nothing. So the
 * extraction is allowed to fail loudly, and the assertions that follow can only be read
 * as meaningful if this returned real code.
 */
function sliceBetween(source: string, startMarker: string, endMarker: string): string {
  const start = source.indexOf(startMarker)
  if (start === -1) {
    throw new Error(`expected to find start marker: ${startMarker}`)
  }
  const end = source.indexOf(endMarker, start + startMarker.length)
  return end === -1 ? source.slice(start) : source.slice(start, end)
}

describe('host lobby pipeline — the persistent flag reaches the server', () => {
  const coordinatorSource = read('../../client/src/4-runtime/runtime/coordinators/MultiplayerRuntimeCoordinator.ts')
  const wiringSource = read('../../client/src/4-runtime/runtime/bootstrap/createRuntimeUiCompositionCoordinator.ts')
  const serverSource = read('../../server/src/index.ts')

  it('MultiplayerRuntimeCoordinator declares and forwards `persistent`', () => {
    // LINK 2. `hostLobby` builds the object handed to `hostRoom`, and at HEAD it
    // neither declared the field nor put it on that object. Widening the config type
    // to accept a partial is what made the omission legal, so the assertion is on the
    // object literal — not on the type, which is the thing that lied.
    const signature = sliceBetween(coordinatorSource, 'hostLobby(config: {', '})')
    expect(signature).toContain('persistent?: boolean')

    // The forward itself. `config.persistent` with no default: the caller's answer is
    // the server's answer, and `?? true` here would mean every host got a persistent
    // room whether they asked for one or not.
    const body = sliceBetween(coordinatorSource, 'this.mpClient.hostRoom(', '});')
    expect(body).toContain('persistent: config.persistent')
  })

  it('the onHostLobby wiring forwards `persistent` instead of dropping it', () => {
    // LINK 3. This is where the drop actually happened, and it is the most expensive
    // kind: two call sites, one config object, one field that only one of them carried.
    // The character-host path sent `persistent: true` and it vanished here.
    const body = sliceBetween(
      wiringSource,
      'options.multiplayerRuntime.hostLobby({',
      '});',
    )
    expect(body).toContain('persistent: config.persistent')
  })

  it('HOST_GAME creates the room for its owner and stops any stale session', () => {
    // LINK 4. The reuse that stops the dead-lobby accumulation has to be the call the
    // host path actually makes. Asserting `LobbyManager.createRoomForOwner` in
    // isolation would leave this file free to keep calling `createRoom` and the bug
    // would return with every test still green — the interaction, not the unit, is the
    // thing under test.
    //
    // Terminated by the next `case '` at any indent rather than by a hardcoded one:
    // the labels here are `case 'HOST_GAME': {` and their nesting depth is a detail of
    // this switch, not of the invariant. A terminator that matches nothing would
    // silently return the whole file, and the ordering assertions below would then be
    // passing against unrelated code — so the extraction is allowed to fail loudly.
    const start = serverSource.indexOf("case 'HOST_GAME':")
    expect(start, 'expected to find the HOST_GAME case').toBeGreaterThan(-1)
    const rest = serverSource.slice(start)
    const nextCase = rest.search(/\n\s+case '/)
    const hostGame = nextCase === -1 ? rest : rest.slice(0, nextCase)

    expect(hostGame).toContain('lobbyManager.createRoomForOwner(')
    expect(hostGame).toContain('}, playerId)')
    // A round host must still get a brand-new room, so `createRoom` must not be the
    // unconditional fallback for this path. `createRoomForOwner` calls it internally
    // when reuse does not apply; what must not exist is a second, unguarded call.
    expect(hostGame).not.toContain('lobbyManager.createRoom({')

    // THE ORDERING IS THE LOAD-BEARING PART. A handshake that fails must not be able
    // to tear down a running world, so the stale session is stopped only after the
    // protocol check has already passed — and before the join that needs it gone.
    // Asserted as an ordering rather than as three independent presences, because
    // three presences is what the code had when the order was wrong.
    const protocolCheck = hostGame.indexOf('if (!validateClientProtocol(')
    const stopStale = hostGame.indexOf('staleSession.stop();')
    const joinRoom = hostGame.indexOf('lobbyManager.joinRoom(')
    expect(protocolCheck, 'protocol check must be present').toBeGreaterThan(-1)
    expect(stopStale, 'stale session stop must be present').toBeGreaterThan(-1)
    expect(joinRoom, 'joinRoom must be present').toBeGreaterThan(-1)
    expect(protocolCheck).toBeLessThan(stopStale)
    expect(stopStale).toBeLessThan(joinRoom)
  })
})

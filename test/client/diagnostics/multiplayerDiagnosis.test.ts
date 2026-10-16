/**
 * A single page that answers "why can't the two of us see each other?".
 *
 * Every symptom in the multiplayer sprint so far presented as "the screen is
 * wrong": grey viewport, empty server list, old lobby, invisible partner. The
 * cost of each was a round trip of guesswork across two terminals, a browser
 * and a server log, because none of the failing subsystems left a trace.
 *
 * This does not fix anything. It makes the current state legible in one table
 * so the next round is diagnosis, not archaeology.
 *
 * Open BOTH tabs on this URL, host in one, join in the other, and read the two
 * tables. Anything red is named with the file and call that owns the fix.
 */

import { describe, expect, it } from 'vitest'
import { collectMultiplayerDiagnosis } from '../../../client/src/4-runtime/diagnostics/debug/multiplayerDiagnosis'

describe('collectMultiplayerDiagnosis', () => {
  it('names a dead socket rather than reporting a healthy client', () => {
    // The single most expensive misread in this subsystem: `1006` looks like
    // the network, so the reader goes hunting in client code. A diagnosis that
    // said "connected" here would be worse than no diagnosis.
    const report = collectMultiplayerDiagnosis({
      connected: false,
      socketState: 'closed',
      playerId: null,
      roomId: null,
      remotePlayerIds: [],
      visibleRemoteAvatars: 0,
      registrySize: 0,
      localAvatarVisible: false,
      localEntityId: null,
      appState: 'lobby',
      levelGroupChildren: 0,
      packMobCount: 0,
      bufferedSnapshots: 0,
    })

    expect(report.connected).toBe(false)
    const socket = report.checks.find((c) => c.id === 'socket');
    expect(socket?.ok).toBe(false);
    expect(socket?.fix).toContain('8080');
  })

  it('reports a connected pair with an invisible partner as an avatar fault', () => {
    // Both clients healthy, socket open, partner known — but zero visible
    // avatars. The fault is downstream of the lobby, and the table must say so
    // rather than blaming the connection.
    const report = collectMultiplayerDiagnosis({
      connected: true,
      socketState: 'open',
      playerId: 'player-a',
      roomId: 'lobby_1',
      remotePlayerIds: ['player-b'],
      visibleRemoteAvatars: 0,
      registrySize: 1,
      localAvatarVisible: true,
      localEntityId: 'entity-a',
      appState: 'in_game',
      levelGroupChildren: 214,
      packMobCount: 12,
      bufferedSnapshots: 3,
    })

    expect(report.connected).toBe(true)
    const socket = report.checks.find((c) => c.id === 'socket');
    expect(socket?.ok).toBe(true);
    const avatars = report.checks.find((c) => c.id === 'remote-avatars');
    expect(avatars?.ok).toBe(false);
  })

  it('treats a zero-child level group as a build fault, not a lobby fault', () => {
    // The grey screen, reduced to one number. `children: 0` is unambiguous and
    // must never be reported as "waiting for players".
    const report = collectMultiplayerDiagnosis({
      connected: true,
      socketState: 'open',
      playerId: 'player-a',
      roomId: 'lobby_1',
      remotePlayerIds: [],
      visibleRemoteAvatars: 0,
      registrySize: 0,
      localAvatarVisible: true,
      localEntityId: 'entity-a',
      appState: 'in_game',
      levelGroupChildren: 0,
      packMobCount: 0,
      bufferedSnapshots: 0,
    })

    const world = report.checks.find((c) => c.id === 'world');
    expect(world?.ok).toBe(false);
    expect(world?.detail).toContain('0');
  })

  it('passes for a healthy pair: one known partner, one avatar drawn', () => {
    // The regression this guards: the coordinator used to pass
    // `activeModels - 1` as "visible remote avatars", subtracting a local
    // avatar that is not in that count at all. A perfect two-player session
    // therefore reported `0 of 1` and sent the reader into the renderer.
    const report = collectMultiplayerDiagnosis({
      connected: true,
      socketState: 'open',
      playerId: 'player-a',
      roomId: 'lobby_1',
      remotePlayerIds: ['player-b'],
      visibleRemoteAvatars: 1,
      registrySize: 1,
      localAvatarVisible: true,
      localEntityId: 'entity-a',
      appState: 'in_game',
      levelGroupChildren: 214,
      packMobCount: 12,
      bufferedSnapshots: 3,
    })

    const avatars = report.checks.find((c) => c.id === 'remote-avatars');
    expect(avatars?.ok).toBe(true);
    expect(avatars?.fix).toBeNull();
  })

  it('separates "never arrived" from "arrived but not drawn" via the registry', () => {
    // Same symptom in both, different owners. registrySize is written by the
    // snapshot reader before the avatar group exists, so an empty registry with
    // a known partner points at the server snapshot, while a populated
    // registry with nothing drawn points at the group build.
    const neverArrived = collectMultiplayerDiagnosis({
      connected: true,
      socketState: 'open',
      playerId: 'player-a',
      roomId: 'lobby_1',
      remotePlayerIds: ['player-b'],
      visibleRemoteAvatars: 0,
      registrySize: 0,
      localAvatarVisible: true,
      localEntityId: 'entity-a',
      appState: 'in_game',
      levelGroupChildren: 214,
      packMobCount: 0,
      bufferedSnapshots: 0,
    })
    expect(neverArrived.checks.find((c) => c.id === 'remote-avatars')?.fix)
      .toContain('entity registry is empty')

    const notDrawn = collectMultiplayerDiagnosis({
      connected: true,
      socketState: 'open',
      playerId: 'player-a',
      roomId: 'lobby_1',
      remotePlayerIds: ['player-b'],
      visibleRemoteAvatars: 0,
      registrySize: 1,
      localAvatarVisible: true,
      localEntityId: 'entity-a',
      appState: 'in_game',
      levelGroupChildren: 214,
      packMobCount: 0,
      bufferedSnapshots: 0,
    })
    expect(notDrawn.checks.find((c) => c.id === 'remote-avatars')?.fix)
      .toContain('no group is visible')
  })

  it('reports how far the partner is, in metres or kilometres', () => {
    // "Nothing is drawn" and "he is 3km away" are different problems, and the
    // second one costs nothing to answer once the position is in the table.
    const report = collectMultiplayerDiagnosis({
      connected: true,
      socketState: 'open',
      playerId: 'player-a',
      roomId: 'lobby_1',
      remotePlayerIds: ['player-b', 'player-c'],
      visibleRemoteAvatars: 0,
      registrySize: 2,
      remoteDistances: { 'player-b': 4.25, 'player-c': 3200 },
      localAvatarVisible: true,
      localEntityId: 'entity-a',
      appState: 'in_game',
      levelGroupChildren: 214,
      packMobCount: 0,
      bufferedSnapshots: 0,
    })

    const avatars = report.checks.find((c) => c.id === 'remote-avatars');
    expect(avatars?.detail).toContain('player-b at 4.3m');
    expect(avatars?.detail).toContain('player-c at 3.20km');
  })
})

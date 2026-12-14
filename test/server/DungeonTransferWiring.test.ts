import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * Wiring guard for the server-initiated dungeon transfers.
 *
 * WHY A SOURCE TEST AND NOT A BEHAVIOURAL ONE
 * -------------------------------------------
 * The real transfer needs a listening WebSocket server, a room, a session and a
 * client that can adopt a GAME_START — none of which a unit test can drive yet.
 * The failure this guard exists for is a ONE-WORD regression: changing
 * `joinRoomForTransfer` back to `joinRoom` compiles cleanly, type-checks
 * cleanly, and makes every portal answer `instance_full` again.
 *
 * This is the same category as `InteractionWiring.guard.test.ts`: call sites and
 * their arguments are facts a scan can check, unlike reachability.
 *
 * M2 replaces this with a behavioural test once the transfer moves into
 * `DungeonTransferService`; when that happens, delete this file rather than
 * leaving a scan that silently matches nothing.
 */
describe('dungeon transfer wiring', () => {
  const source = readFileSync(
    join(process.cwd(), 'server/src/index.ts'),
    'utf8',
  )

  it('uses the transfer entry point at every dungeon/overworld room join', () => {
    const transferCalls = source.match(/joinRoomForTransfer\s*\(/g) ?? []
    // 1 shared nested helper, 1 return path, 1 reuse branch, 1 creation branch.
    expect(transferCalls.length).toBeGreaterThanOrEqual(4)
  })

  it('never sends a socket into a dungeon/overworld room through the client join', () => {
    // The client join refuses an in-game room, and every transfer target is
    // already in_game. A reverted call site is exactly this pattern.
    const reverted = /lobbyManager\.joinRoom\s*\(\s*(?:request\.)?ws\s*,\s*(?:dungeonRoom|nestedDungeonRoom|targetRoom)\.id\b/
    expect(reverted.test(source)).toBe(false)
  })

  it('routes dungeon entry through the instance allocator instead of always creating a room', () => {
    // A service with no call site is dead code; a transfer path that never
    // asks it is the "created a second world per click" bug.
    expect(source).toMatch(/dungeonInstanceService\.findReusable\s*\(/)
    expect(source).toMatch(/dungeonInstanceService\.register\s*\(/)
    expect(source).toMatch(/dungeonInstanceService\.releaseEmpty\s*\(/)
  })

it('routes every nested transfer through the one provisioning function', () => {
    // Three callbacks used to carry three copies of the same ~90-line block,
    // and they had already drifted: the nested copies sent DUNGEON_PORTAL_RESULT but no
    // GAME_START, so a nested transfer provisioned a room the client never
    // loaded. One function, one behaviour.
    const callbacks = source.match(/\(request\) => provisionDungeonTransfer\(/g) ?? []
    // Three original entry callbacks + the party-wipe exit's overworld
    // session construction (G2), which provisions nested entries the same way.
    expect(callbacks.length).toBe(4)
    expect(source).toMatch(/function provisionDungeonTransfer\(/)
    // The helper is the only place the nested path sends GAME_START.
    expect(source).toMatch(/provisionDungeonTransfer[\s\S]*?type: 'GAME_START'/)
  })

  it('keys dungeon instances per player, not per party, and does not move the party', () => {
    // Individual dungeons: the allocator is asked with a player id. The old
    // group-move helper must be gone, or one player's portal press would
    // teleport everyone else out of the hub.
    expect(source).toMatch(/findReusable\s*\(\{[\s\S]{0,200}?playerId:/)
    expect(source).not.toMatch(/moveRemainingPartyMembers/)
  })
})
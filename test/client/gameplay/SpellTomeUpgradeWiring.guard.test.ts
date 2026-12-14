/**
 * Guard for the tome-upgrade purchase chain (panel -> bus -> transport ->
 * server command -> validating service).
 *
 * Every link existed separately before this wiring landed: SkillPanel could
 * render tome state but had no way to spend a point, the server validated
 * purchases nothing called (`ServerTomeService.upgradeTome` had zero
 * call sites), and no client code sent `upgrade_tome`. A green unit test on
 * any one link says nothing about the chain, so the chain is asserted by
 * walking it source-to-source, leaf included.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const ROOT = resolve(__dirname, '../../..')
const read = (relative: string) => readFileSync(resolve(ROOT, relative), 'utf8')

const SKILL_PANEL = 'client/src/4-runtime/ui/SkillPanel.ts'
const PLAY_CONTROLLER = 'client/src/4-runtime/runtime/foundation/PlayController.ts'
const GAMEPLAY_COMMANDS = 'server/src/gameplay/GameplayCommands.ts'
const SERVER_TOME_SERVICE = 'server/src/gameplay/ServerTomeService.ts'
const GAME_SESSION = 'server/src/core/GameSession.ts'

function extract(source: string, re: RegExp, label: string): string {
  const match = source.match(re)
  expect(match, `${label} must match a real region`).not.toBeNull()
  const region = match![0]
  expect(region.length, `${label} must not be an empty match`).toBeGreaterThan(8)
  return region
}

describe('tome upgrade purchase chain — panel to validating server', () => {
  it('SkillPanel buy buttons emit the upgrade request with the held instance id', () => {
    const region = extract(
      read(SKILL_PANEL),
      /gameBus\.emit\('SPELL_TOME_UPGRADE_REQUESTED', \{[\s\S]{0,220}?instanceId: tomeView\.instanceId,[\s\S]{0,80}?axis: node\.id/,
      'panel upgrade emit',
    )
    expect(region).toContain('instanceId: tomeView.instanceId')
  })

  it('PlayController forwards the request as an upgrade_tome gameplay command', () => {
    const region = extract(
      read(PLAY_CONTROLLER),
      /gameBus\.on\('SPELL_TOME_UPGRADE_REQUESTED'[\s\S]{0,600}?sendGameplayCommand\?\.\('upgrade_tome'/,
      'playcontroller upgrade forwarder',
    )
    expect(region).toContain('instanceId')
    expect(region).toContain('axis')
  })

  it('the server command case reaches the upgradeTome port with actor-named fields only', () => {
    const region = extract(
      read(GAMEPLAY_COMMANDS),
      /case 'upgrade_tome': \{[\s\S]{0,900}?options\.upgradeTome\?\.\(actor\.id, instanceId, axis\)/,
      'server upgrade_tome case',
    )
    expect(region).toContain("data.instanceId")
    expect(region).toContain("data.axis")
  })

  it('GameSession wires the port to ServerTomeService (not a stub)', () => {
    extract(
      read(GAME_SESSION),
      /upgradeTome: \(playerId, instanceId, axis\) => \{[\s\S]{0,300}?_tomeService\.upgradeTome\(playerId, instanceId, axis\)/,
      'gamesession upgrade port',
    )
  })

  it('the leaf validates from stored state (points are re-derived, never trusted)', () => {
    const service = read(SERVER_TOME_SERVICE)
    extract(service, /upgradeTome\(playerId: string, instanceId: string, axisRaw: string\)/, 'service upgrade entry')
    expect(service).toContain('No unspent tome points.')
    expect(service).toContain('node.maxRanks')
    expect(service).toContain('node.requiredRank')
  })
})

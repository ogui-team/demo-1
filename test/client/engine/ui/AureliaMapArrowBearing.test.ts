import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  yawToCompassBearing,
  readCompassBearing,
} from '@engine/4-runtime/runtime/coordinators/AureliaMapProjection'

/**
 * THE PLAYER ARROW'S HEADING, AS A CONVENTION.
 *
 * The map arrow was reported "upside down": look one way, the needle points
 * the other. The data feeding it was correct and the drawing code was correct —
 * they spoke two different rotation languages and nobody converted between them:
 *
 *   - `entity.rotation.y` / `camera.rotation.y` are the THREE.js body yaw:
 *     forward = (-sin(yaw), -cos(yaw)). North (-Z) is 0, east (+X) is -PI/2.
 *     `NetworkMovementPrediction` moves on this frame and the pack presenter
 *     aims with `atan2(-dx, -dz)`; `FrontierPackPresenter.test.ts` names it
 *     ("Due east … server yaw 0, true bearing -PI/2").
 *   - every frontier HUD uses the compass frame `atan2(dx, -dz)`: north at 0,
 *     EAST at +PI/2. `AureliaCompassHUD` derives `cameraBearing` that way and
 *     is correct by construction — which is exactly why the needle could be a
 *     mirror of the truth and the compass strip above it still tell the truth.
 *
 * `drawPlayerMarker` does `ctx.rotate(bearing)` with north drawn up, i.e. it
 * expects the COMPASS frame. The maps fed it the raw yaw, so the needle was
 * mirrored about the north-south axis: it swept opposite to the player's turn
 * and sat on the wrong side of the map at every diagonal, which reads as
 * "upside down".
 *
 * The tests below pin the conversion (`yawToCompassBearing`), pin that both
 * map feeds actually call it (`readCompassBearing`), and pin that the drawn
 * tip ends up pointing along the entity's forward vector.
 */

const TWO_PI = Math.PI * 2

function normalized(a: number): number {
  let value = a % TWO_PI
  while (value <= -Math.PI) value += TWO_PI
  while (value > Math.PI) value -= TWO_PI
  return value
}

/** Angle-equal up to precision digits, treating PI and -PI as the same bearing. */
function expectAngleClose(actual: number, expected: number, precision = 9): void {
  expect(normalized(actual - expected)).toBeCloseTo(0, precision)
}

describe('yawToCompassBearing — the entity yaw and the compass frame are mirrors', () => {
  it('keeps north at 0 in both frames', () => {
    expectAngleClose(yawToCompassBearing(0), 0)
  })

  it('turns the three.js east (-PI/2 yaw) into compass east (+PI/2)', () => {
    // The minimap header and the world baker agree that +X is east ("the
    // impassable thicket on the east"); `FrontierPackPresenter` aims at a due
    // east target with `atan2(-dx, -dz)` = -PI/2. Facing east must therefore
    // draw the needle at +PI/2, not -PI/2 (which would point west).
    expectAngleClose(yawToCompassBearing(-Math.PI / 2), Math.PI / 2)
  })

  it('turns the three.js west (+PI/2 yaw) into compass west (-PI/2)', () => {
    expectAngleClose(yawToCompassBearing(Math.PI / 2), -Math.PI / 2)
  })

  it('south is PI in both frames', () => {
    expectAngleClose(yawToCompassBearing(Math.PI), Math.PI)
    expectAngleClose(yawToCompassBearing(-Math.PI), Math.PI)
  })

  it('survives long-session yaw accumulation beyond a single turn', () => {
    // The look yaw is decremented by mouse-X with no wrap, so after a long
    // session it can be any multiple of a turn away from [-PI, PI].
    expectAngleClose(yawToCompassBearing((7 * Math.PI) / 2), Math.PI / 2) // ≡ -PI/2: east
    expectAngleClose(yawToCompassBearing((-9 * Math.PI) / 2), Math.PI / 2) // ≡ -PI/2: east
    expectAngleClose(yawToCompassBearing(100 * Math.PI + 0.3), -0.3) // ≡ +0.3: west of north
  })
})

describe('the drawn arrow points where the entity faces', () => {
  /**
   * The exact kinematics of `drawPlayerMarker`: the tip is at local (0, -size),
   * i.e. canvas-up = map-north = -Z at rotation 0, and `ctx.rotate(bearing)` is
   * clockwise-positive (canvas +y is down = +Z). Rotating the up vector (0, -1)
   * by `bearing` therefore yields world direction (sin bearing, -cos bearing).
   * The entity forward for the same yaw is (-sin yaw, -cos yaw) — the THREE.js
   * frame `NetworkMovementPrediction` moves on (`wishVelocity -=
   * sin(yaw), cos(yaw)`). The two must be the same vector: that is the whole
   * contract of the arrow.
   */
  function tipWorldIfBearingIs(bearing: number): { x: number; z: number } {
    return { x: Math.sin(bearing), z: -Math.cos(bearing) }
  }
  function entityForwardAt(yaw: number): { x: number; z: number } {
    return { x: -Math.sin(yaw), z: -Math.cos(yaw) }
  }

  it('agrees at the cardinals', () => {
    const cases = [
      { yaw: 0, name: 'north' },
      { yaw: -Math.PI / 2, name: 'east' },
      { yaw: Math.PI / 2, name: 'west' },
      { yaw: Math.PI, name: 'south' },
    ]
    for (const { yaw } of cases) {
      const tip = tipWorldIfBearingIs(yawToCompassBearing(yaw))
      const forward = entityForwardAt(yaw)
      expect(tip.x).toBeCloseTo(forward.x, 9)
      expect(tip.z).toBeCloseTo(forward.z, 9)
    }
  })

  it('agrees at every sampled heading, including beyond a full turn', () => {
    // The sweep is the regression: with the mirror reintroduced (bearing = raw
    // yaw), tip east-west is swapped and every off-axis sample fails.
    const samples: number[] = []
    for (let i = -16; i <= 24; i += 1) samples.push((i * Math.PI) / 8)
    for (const yaw of samples) {
      const tip = tipWorldIfBearingIs(yawToCompassBearing(yaw))
      const forward = entityForwardAt(yaw)
      expect(tip.x).toBeCloseTo(forward.x, 9)
      expect(tip.z).toBeCloseTo(forward.z, 9)
    }
  })
})

describe('readCompassBearing — the single reader both maps must use', () => {
  it('returns north when there is no rotation yet', () => {
    expect(readCompassBearing(null)).toBe(0)
    expect(readCompassBearing(undefined)).toBe(0)
    // `{}` is the shape `Engine.getEntityManager` hands back before the
    // network has written a transform; `y: NaN` is the degraded one.
    expect(readCompassBearing({})).toBe(0)
    expect(readCompassBearing({ y: Number.NaN })).toBe(0)
  })

  it('returns the compass frame of a real yaw', () => {
    expectAngleClose(readCompassBearing({ y: -Math.PI / 2 }), Math.PI / 2)
    expectAngleClose(readCompassBearing({ y: 0.7 }), -0.7)
  })
})

describe('both map feeds call the compass reader (wiring guard)', () => {
  /**
   * The two feeds — the minimap's own reader and the director's port shared by
   * both maps — are the only places a raw `rotation.y` can reach
   * `drawPlayerMarker`. A unit test of `yawToCompassBearing` cannot see them:
   * the bug was precisely that the conversion existed nowhere and ran nowhere.
   * Region-guarded source scan, following `InteractionWiring.guard.test.ts`:
   * every extraction asserts it matched something, so a scan that silently
   * matched nothing fails rather than passing on any input.
   */
  const ROOT = resolve(__dirname, '../../../..')
  const read = (relative: string): string => readFileSync(resolve(ROOT, relative), 'utf8')

  const MINIMAP = 'client/src/4-runtime/ui/AureliaMinimapHUD.ts'
  const DIRECTOR = 'client/src/4-runtime/ui/AureliaFrontierRuntimeDirector.ts'
  // The exact expression that shipped the raw yaw into the compass frame. If a
  // future change reintroduces it, the two feeds are mirrored again.
  const RAW_YAW_EXPRESSION = 'Number.isFinite(rotation?.y) ? rotation.y : 0'

  it('the minimap reader converts through readCompassBearing', () => {
    const source = read(MINIMAP)
    expect(source.length).toBeGreaterThan(1000)
    // Anchor on the METHOD definition, not the `update()` call site that
    // appears earlier in the file and contains no reader logic.
    const region = source.indexOf('private readLocalPlayerPosition')
    expect(region).toBeGreaterThan(-1)
    expect(source.slice(region, region + 1200)).toContain('readCompassBearing(rotation)')
    expect(source).not.toContain(RAW_YAW_EXPRESSION)
  })

  it('the director port (shared by both maps) converts through readCompassBearing', () => {
    const source = read(DIRECTOR)
    expect(source.length).toBeGreaterThan(1000)
    const region = source.indexOf('const readLocalFigure = ():')
    expect(region).toBeGreaterThan(-1)
    expect(source.slice(region, region + 1200)).toContain('readCompassBearing(rotation)')
    expect(source).not.toContain(RAW_YAW_EXPRESSION)
  })

  it('drawPlayerMarker is called from exactly the two HUDs, both fed player.bearing', () => {
    // A raw `rotation.y` can only reach the arrow through these two call sites.
    // If a third appears, the conversion must be applied there too — fail loud
    // rather than silently widen the unguarded surface.
    const minimap = read(MINIMAP)
    const director = read(DIRECTOR)
    const overlay = read('client/src/4-runtime/ui/AureliaWorldMapOverlay.ts')
    for (const source of [minimap, director, overlay]) {
      expect(source.length).toBeGreaterThan(1000)
    }
    // Exactly one DRAW call per HUD (the import does not include '('), none in
    // the director, and each call is fed the reader's `player.bearing` — never
    // a raw rotation.
    expect(minimap.split('drawPlayerMarker(').length - 1).toBe(1)
    expect(overlay.split('drawPlayerMarker(').length - 1).toBe(1)
    expect(director).not.toContain('drawPlayerMarker(')
    expect(minimap).toContain('drawPlayerMarker(ctx, view, player.x, player.z, player.bearing, 11)')
    expect(overlay).toContain('drawPlayerMarker(markerCtx, view, player.x, player.z, player.bearing, 15)')
    // The renderer owns the drawing; the HUDs own the feeding. Keep this guard
    // honest about where the marker is drawn from.
    const renderer = read('client/src/4-runtime/runtime/coordinators/AureliaMapRenderer.ts')
    expect(renderer.length).toBeGreaterThan(1000)
    expect(renderer).toContain('export function drawPlayerMarker(')
    expect(renderer).not.toContain('readCompassBearing')
  })
})
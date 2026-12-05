import { describe, expect, it } from 'vitest'
import {
  advanceCrosshairSpread,
  createCrosshairSpreadState,
  dynamicSpreadRadiansForGap,
  spreadRadiansForGap,
} from '@engine/2-systems/gameplay/systems/feel/CrosshairSpread'

/**
 * The reticle gap and the bullet cone are ONE number.
 *
 * The HUD draws the gap; `WeaponSystem` adds `spreadRadians` to the weapon's
 * authored spread. These cases pin the link: at rest the dynamic cone is zero
 * (so a weapon's definition still means what it says), and every pixel the
 * reticle opens adds cone.
 */

function frame(over: Partial<Parameters<typeof advanceCrosshairSpread>[1]> = {}) {
  const state = createCrosshairSpreadState()
  return advanceCrosshairSpread(state, {
    planarSpeed01: 0,
    firing: 0,
    ads: false,
    airborne: false,
    dt: 1 / 60,
    ...over,
  })
}

describe('CrosshairSpread -> weapon cone', () => {
  it('is zero at rest, so authored accuracy is untouched', () => {
    const result = frame()

    expect(result.gapPx).toBe(4)
    expect(result.spreadRadians).toBe(0)
    expect(dynamicSpreadRadiansForGap(4)).toBe(0)
  })

  it('adds cone as the reticle opens with speed', () => {
    const standing = frame()
    const sprinting = frame({ planarSpeed01: 1 })

    expect(sprinting.gapPx).toBeGreaterThan(standing.gapPx)
    expect(sprinting.spreadRadians).toBeGreaterThan(standing.spreadRadians)
  })

  it('pulls both the gap and the cone in while aiming', () => {
    const moving = frame({ planarSpeed01: 1 })
    const aiming = frame({ planarSpeed01: 1, ads: true })

    expect(aiming.gapPx).toBeLessThan(moving.gapPx)
    expect(aiming.spreadRadians).toBeLessThan(moving.spreadRadians)
  })

  it('fires a cone kick that decays', () => {
    const state = createCrosshairSpreadState()
    const kicked = advanceCrosshairSpread(state, { planarSpeed01: 0, firing: 1, ads: false, airborne: false, dt: 1 / 60 })
    expect(kicked.spreadRadians).toBeGreaterThan(0)

    let settled = kicked
    for (let i = 0; i < 60; i++) {
      settled = advanceCrosshairSpread(state, { planarSpeed01: 0, firing: 0, ads: false, airborne: false, dt: 1 / 60 })
    }
    expect(settled.spreadRadians).toBeLessThan(kicked.spreadRadians)
  })

  it('is linear in pixels and never negative', () => {
    expect(spreadRadiansForGap(8)).toBeCloseTo(spreadRadiansForGap(4) * 2, 10)
    expect(spreadRadiansForGap(-3)).toBe(0)
    expect(dynamicSpreadRadiansForGap(0)).toBe(0)
  })
})
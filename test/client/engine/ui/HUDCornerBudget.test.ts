import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { HUDSystem } from '@engine/2-systems/gameplay/systems/HUDSystem'
import { StateManager } from '@engine/4-runtime/runtime/foundation/state/StateManager'
import { AdminPanelUI } from '@engine/4-runtime/ui/admin/AdminPanelUI'
import type { AdminPanelController } from '@engine/2-systems/editor/admin/AdminPanelController'
import { AureliaMinimapHUD } from '@engine/4-runtime/ui/AureliaMinimapHUD'
import { FrontierJobHUD } from '@engine/4-runtime/ui/FrontierJobHUD'
import { gameBus } from '@engine/1-kernel/core/public-api'

/**
 * The two screen corners this engine keeps re-litigating, pinned as arithmetic
 * instead of as comments.
 *
 * WHY A BUDGET AND NOT A COLLISION TEST
 * -------------------------------------
 * Nothing here is "two boxes overlap" — every widget in both corners is
 * fixed-position and z-ordered, so an overlap is *legal* and renders as one
 * widget quietly eating the other's first rows. The ADMIN button did exactly
 * that to the player roster (z 9220 over the HUD's 1000), and the minimap did
 * it to `FrontierJobHUD` when it moved to the top-left. Both were reported as
 * "the button overlays other information", not as an exception.
 *
 * So the invariant is a FOOTPRINT: measured from the right edge, the roster's
 * worst case must end before the button begins, and the map's band must end
 * above the job panel's top. Both numbers are read off the real elements, so
 * a comment that still claims the old layout cannot keep this green — the
 * comments in `HUDSystem`, `AdminPanelUI`, `AureliaMinimapHUD` and
 * `FrontierJobHUD` are the prose; this is the check.
 */

/** Distance the ADMIN button keeps from the roster's left edge. */
const MIN_GAP_PX = 12

/** The HUD gutter `HUDSystem.anchorPanel` writes as `right` for `topRight`. */
const EXPECTED_GUTTER_PX = 14

function px(value: string): number {
  return Number.parseFloat(value)
}

function mustBeFinite(name: string, value: string): number {
  const n = px(value)
  if (!Number.isFinite(n)) {
    throw new Error(`${name}: expected a px value, got ${JSON.stringify(value)}`)
  }
  return n
}

/**
 * A controller whose only job is to let `AdminPanelUI.buildDom()` finish.
 *
 * The UI reads a handful of plain state objects while *building* (never in a
 * callback), so the stub supplies those and a no-op for the two subscriptions.
 * Everything else is behind a click handler that this suite never fires.
 */
function stubController(): AdminPanelController {
  const unsubscribe = () => {}
  return {
    activeTab: 'player',
    quickActions: [],
    simulation: {
      sunAzimuth: 0,
      sunElevation: 45,
      sunIntensity: 1,
      ambientIntensity: 0.6,
      fogDensity: 0.01,
    },
    spawn: {
      variantId: 'decay-husk',
      count: 1,
      radius: 8,
      level: 1,
      stressCount: 10,
      stressSpacing: 2,
      stressHeadless: false,
      stressPendingVisuals: [],
    },
    alchemy: { level: 1 },
    onStateChange: () => unsubscribe,
    onLogChange: () => unsubscribe,
    getTeleportTargets: () => [],
    getVendors: () => [],
    getWorldVisibilityMeters: () => 500,
    getWorldDarkness: () => 0,
    getAlchemyState: () => ({ level: 1, corrupted: false }),
  } as unknown as AdminPanelController
}

describe('HUD corner budgets', () => {
  let hud: HUDSystem | null = null
  let admin: AdminPanelUI | null = null
  let minimap: AureliaMinimapHUD | null = null
  let jobHud: FrontierJobHUD | null = null

  beforeEach(() => {
    document.body.innerHTML = ''
  })

  afterEach(() => {
    jobHud?.dispose()
    minimap?.dispose()
    admin?.dispose()
    hud?.unmount()
    jobHud = null
    minimap = null
    admin = null
    hud = null
    gameBus.emit('gameModeEnded', { modeName: 'aurelia_frontier' })
    document.body.innerHTML = ''
  })

  it('keeps the top-right corner: the ADMIN button clears the player roster', () => {
    const stateManager = new StateManager()
    hud = new HUDSystem({ stateManager })
    hud.mount()
    admin = new AdminPanelUI({ controller: stubController() })

    const roster = document.querySelector<HTMLElement>('#_hud_playerlist')
    const button = document.querySelector<HTMLButtonElement>('#admin-panel-toggle')
    expect(roster, 'HUDSystem must expose the roster by id').not.toBeNull()
    expect(button, 'AdminPanelUI must mount the ADMIN button').not.toBeNull()

    // `border-box`, or the 150px below is content only and the real footprint
    // is 150 + padding + border — the gap would be spent without anyone
    // changing a number this test reads.
    expect(roster!.style.boxSizing).toBe('border-box')

    const rosterGutter = mustBeFinite('roster right', roster!.style.right)
    // A deleted `maxWidth` reads as '' and lands here as a throw, which is the
    // point: an unbounded roster slides back under the button.
    const rosterMaxWidth = mustBeFinite('roster maxWidth', roster!.style.maxWidth)
    const buttonRight = mustBeFinite('button right', button!.style.right)

    expect(rosterGutter).toBe(EXPECTED_GUTTER_PX)
    expect(rosterMaxWidth).toBeGreaterThan(0)
    expect(buttonRight).toBeGreaterThanOrEqual(rosterGutter + rosterMaxWidth + MIN_GAP_PX)
  })

  it('keeps the top-left corner: the minimap ends above the job panel', () => {
    minimap = new AureliaMinimapHUD()
    jobHud = new FrontierJobHUD({
      getJobState: null,
      getCombatSeconds: null,
      getDesertionSeconds: null,
      getPlayerId: null,
    })
    // Both widgets mount from this event in production; emitting it here means
    // the test also fails if one of them stops listening for it.
    gameBus.emit('gameModeStarted', { modeName: 'aurelia_frontier' })

    const mapEl = document.querySelector<HTMLElement>('#aurelia-minimap-hud')
    const jobEl = document.querySelector<HTMLElement>('#aurelia-job-hud')
    expect(mapEl, 'the minimap must mount on gameModeStarted').not.toBeNull()
    expect(jobEl, 'the job panel must mount on gameModeStarted').not.toBeNull()

    // Top-left, and top-anchored. `bottom` set would mean the map is pinned to
    // the bottom edge again, which is where it used to cover the quest tracker
    // button (`left:18px; bottom:96px`, inside the map's band).
    expect(mapEl!.style.left).toBe('18px')
    expect(mapEl!.style.top).toBe('18px')
    expect(mapEl!.style.bottom).toBe('')

    const mapTop = mustBeFinite('map top', mapEl!.style.top)
    const mapHeight = mustBeFinite('map height', mapEl!.style.height)
    const jobTop = mustBeFinite('job top', jobEl!.style.top)

    expect(jobEl!.style.left).toBe(mapEl!.style.left)
    expect(jobTop).toBeGreaterThanOrEqual(mapTop + mapHeight)
  })
})

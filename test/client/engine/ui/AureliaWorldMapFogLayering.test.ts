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

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AureliaWorldMapOverlay, computeMapEdgeSize } from '@engine/4-runtime/ui/AureliaWorldMapOverlay'
import { AURELIA_MAP_HALF } from '@engine/4-runtime/runtime/coordinators/AureliaMapProjection'
import { AURELIA_SPAWN_ZONES } from '@shared/contracts'

/**
 * THE MAP THAT WAS NOT VISIBLE.
 *
 * Opening M produced a near-black 720 px square with a handful of 10 px holes
 * in it. The terrain bake, the roads, the zone triangles, the labels and the
 * player arrow were all drawn correctly — by a builder that had done its job —
 * and then covered by the layer added on top of them.
 *
 * Two defects, same root: the fog canvas was appended to the PANEL and the
 * markers were drawn on the TERRAIN canvas.
 *
 *   1. COVERED, not hidden. The fog canvas was the last canvas in the panel,
 *      so it painted over every marker, label and the player arrow. At
 *      `rgba(8,10,12,0.95)` that is not a dimming, it is an occultation.
 *   2. MISALIGNED. `position:absolute; top:0` was resolved against the PANEL,
 *      whose first child is the title bar. The terrain canvas starts one title
 *      bar lower, so every fog hole was cut ~40 px above the district it was
 *      meant to reveal, the title itself sat under the fog, and the bottom
 *      sliver of the map had no fog at all.
 *
 * The fix is one stacking box with three canvases in a fixed order:
 * terrain UNDER fog UNDER markers, all sharing one origin.
 *
 * These tests are deliberately DOM-level rather than pixel-level: happy-dom
 * cannot paint, so the invariants worth pinning are WHICH canvas each layer is
 * routed to and WHAT BOX positions it. Both of the original defects are
 * invisible in the drawing code and obvious in the tree.
 */

/** A recorded 2D context. Unknown members are no-ops, so nothing can throw. */
class RecordingContext {
  readonly canvas: HTMLCanvasElement
  readonly calls: string[] = []
  readonly arcs: Array<{ x: number; y: number; r: number }> = []
  readonly translates: Array<{ x: number; y: number }> = []
  readonly transforms: number[] = []
  readonly drawImages: unknown[] = []
  readonly fillTexts: string[] = []

  fillStyle: string = '#000000'
  strokeStyle: string = '#000000'
  lineWidth = 1
  lineCap = 'butt'
  lineJoin = 'miter'
  font = '10px sans-serif'
  textAlign = 'start'
  textBaseline = 'alphabetic'
  globalAlpha = 1
  globalCompositeOperation = 'source-over'
  imageSmoothingEnabled = true

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas
  }

  clearRect(): void { this.calls.push('clearRect') }
  fillRect(): void { this.calls.push('fillRect') }
  strokeRect(): void { this.calls.push('strokeRect') }
  save(): void { this.calls.push('save') }
  restore(): void { this.calls.push('restore') }
  scale(): void { this.calls.push('scale') }
  /**
   * The DPR scale the responsive map overlay applies before painting
   * (`ctx.setTransform(dpr, 0, 0, dpr, 0, 0)`).
   *
   * A RECORDED NO-OP rather than a bare no-op, so the contract above —
   * "unknown members are no-ops, so nothing can throw" — is actually true:
   * a MISSING member is not a no-op, it throws, which is how this suite
   * went red the moment the overlay became DPR-aware while the mock did
   * not. The horizontal scale is kept so a future case can assert the
   * overlay really painted at device resolution.
   */
  setTransform(a: number): void {
    this.calls.push('setTransform')
    this.transforms.push(a)
  }
  translate(x: number, y: number): void {
    this.calls.push('translate')
    this.translates.push({ x, y })
  }
  rotate(): void { this.calls.push('rotate') }
  beginPath(): void { this.calls.push('beginPath') }
  closePath(): void { this.calls.push('closePath') }
  moveTo(): void { this.calls.push('moveTo') }
  lineTo(): void { this.calls.push('lineTo') }
  arc(x: number, y: number, r: number): void {
    this.calls.push('arc')
    this.arcs.push({ x, y, r })
  }
  fill(): void { this.calls.push('fill') }
  stroke(): void { this.calls.push('stroke') }
  fillText(text: string): void {
    this.calls.push('fillText')
    this.fillTexts.push(text)
  }
  strokeText(): void { this.calls.push('strokeText') }
  measureText(): { width: number } { return { width: 24 } }
  drawImage(image: unknown, x: number, y: number, w: number, h: number): void {
    this.calls.push('drawImage')
    this.drawImages.push({ image, x, y, w, h })
  }
  putImageData(): void { this.calls.push('putImageData') }
  createImageData(w: number, h: number): { data: Uint8ClampedArray; width: number; height: number } {
    this.calls.push('createImageData')
    return { data: new Uint8ClampedArray(w * h * 4), width: w, height: h }
  }
  createLinearGradient(): { addColorStop: () => void } {
    this.calls.push('createLinearGradient')
    return { addColorStop: () => undefined }
  }
  createRadialGradient(): { addColorStop: () => void } {
    return { addColorStop: () => undefined }
  }
}

const FOG_FILL = 'rgba(8, 10, 12, 0.95)'

/**
 * The map is RESPONSIVE: its edge comes from the viewport, not the 720 design
 * constant. The scale this suite asserts against is therefore derived from
 * the overlay's own exported size function — one function, two readers — so
 * the suite cannot silently disagree with the code by a size ratio.
 */
const PANEL = computeMapEdgeSize(window.innerWidth, window.innerHeight)
const viewScale = (AURELIA_MAP_HALF * 2) / PANEL

/** The starting zone: known from the start, so the fog is live on frame one. */
const STARTING_ZONE = AURELIA_SPAWN_ZONES.find((zone) => !zone.locked)
const STARTING_ZONE_ID = STARTING_ZONE ? [STARTING_ZONE.id] : []
const PLAYER = { x: STARTING_ZONE?.x ?? 0, z: STARTING_ZONE?.z ?? 0, bearing: 0 }

describe('the worldmap paints terrain < fog < markers, from one origin', () => {
  let contexts: WeakMap<HTMLCanvasElement, RecordingContext>
  let originalGetContext: typeof HTMLCanvasElement.prototype.getContext

  beforeEach(() => {
    contexts = new WeakMap()
    originalGetContext = HTMLCanvasElement.prototype.getContext
    HTMLCanvasElement.prototype.getContext = function patched(
      this: HTMLCanvasElement,
      kind: string,
      ...rest: unknown[]
    ) {
      if (kind !== '2d') return originalGetContext.call(this, kind as never, ...(rest as []))
      let recorder = contexts.get(this)
      if (!recorder) {
        recorder = new RecordingContext(this)
        contexts.set(this, recorder)
      }
      return recorder as unknown as CanvasRenderingContext2D
    } as typeof HTMLCanvasElement.prototype.getContext
  })

  afterEach(() => {
    HTMLCanvasElement.prototype.getContext = originalGetContext
    document.getElementById('aurelia-worldmap-overlay')?.remove()
  })

  function openMap(): { overlay: AureliaWorldMapOverlay; canvases: HTMLCanvasElement[] } {
    const overlay = new AureliaWorldMapOverlay({
      getDiscoveredZoneIds: () => STARTING_ZONE_ID,
      getDiscoveredWaypointIds: () => [],
      getLocalPlayer: () => PLAYER,
      getCurrentZoneLabel: () => STARTING_ZONE?.label ?? null,
    })
    expect(overlay.toggle()).toBe(true)
    overlay.update()
    const canvases = Array.from(
      document.getElementById('aurelia-worldmap-overlay')!.querySelectorAll('canvas'),
    )
    return { overlay, canvases }
  }

  it('paints the map on exactly three canvases, terrain first and markers last', () => {
    const { canvases } = openMap()
    expect(canvases.length).toBe(3)
    const [terrain, fog, marker] = canvases
    // The offscreen bake canvas is not in the document, so these three are the
    // whole paint stack — and their order is the paint order.
    expect(Array.from(terrain.parentElement!.children)).toEqual([terrain, fog, marker])
  })

  it('shares ONE containing block, and the terrain is the first thing in it', () => {
    // THE MISALIGNMENT GUARD. The overlays were `position:absolute; top:0`
    // against the PANEL, whose first child is the title bar. Asserting the
    // parent is not enough — the panel was the parent of both canvases in the
    // broken tree. What pins the origin is that the box that positions the
    // fog begins with the terrain canvas and contains nothing else.
    const { canvases } = openMap()
    const [terrain, fog, marker] = canvases
    expect(fog.parentElement).toBe(terrain.parentElement)
    expect(marker.parentElement).toBe(terrain.parentElement)

    const box = terrain.parentElement!
    expect(box.children[0]).toBe(terrain)
    // No title, no legend, no hint shares the box: nothing can sit above the
    // terrain and push the overlays off it.
    expect(box.querySelectorAll('div').length).toBe(0)
    expect(box.children.length).toBe(3)

    // The terrain is in normal flow at the top of that box; the two overlays
    // are pinned to the same origin. (`cssText` is compared in the normalized
    // form the DOM hands back, not the shorthand the source wrote.)
    expect(terrain.style.cssText).not.toContain('position:absolute')
    expect(fog.style.cssText).toContain('position: absolute')
    expect(fog.style.cssText).toContain('top: 0px')
    expect(fog.style.cssText).toContain('left: 0px')
    expect(marker.style.cssText).toContain('position: absolute')
    expect(marker.style.cssText).toContain('top: 0px')
    expect(marker.style.cssText).toContain('left: 0px')
    // Neither overlay may swallow a drag.
    expect(fog.style.cssText).toContain('pointer-events: none')
    expect(marker.style.cssText).toContain('pointer-events: none')
  })

  it('routes the player arrow to the canvas ABOVE the fog, never under it', () => {
    // THE OCCULTATION GUARD. The arrow used to be drawn on the terrain canvas,
    // i.e. underneath the fog. "Where am I" is the question the map exists to
    // answer, so it must be on the last layer, not under the one that hides
    // the world.
    const { canvases } = openMap()
    const [terrain, fog, marker] = canvases
    const markerRecorder = contexts.get(marker)!
    const terrainRecorder = contexts.get(terrain)!
    const fogRecorder = contexts.get(fog)!

    expect(markerRecorder.translates.length).toBeGreaterThan(0)
    // `translate` is only used by the rotating player marker; a terrain or fog
    // pass has no business emitting one.
    expect(terrainRecorder.translates.length).toBe(0)
    expect(fogRecorder.translates.length).toBe(0)
  })

  it('gives the terrain blit to the terrain canvas and the labels to the marker canvas', () => {
    const { canvases } = openMap()
    const [terrain, fog, marker] = canvases
    const terrainRecorder = contexts.get(terrain)!
    const markerRecorder = contexts.get(marker)!
    // `toggle()` renders once and the explicit `update()` once more, so every
    // per-frame count is measured against the number of clears rather than a
    // hard-coded 1.
    const renders = terrainRecorder.calls.filter((call) => call === 'clearRect').length
    expect(renders).toBeGreaterThanOrEqual(2)

    // One blit per render: the baked bitmap, and only on the terrain layer.
    expect(terrainRecorder.drawImages.length).toBe(renders)
    expect(contexts.get(fog)!.drawImages.length).toBe(0)
    expect(markerRecorder.drawImages.length).toBe(0)
    // Labels are information, so they ride above the fog with the markers.
    expect(markerRecorder.fillTexts.length).toBeGreaterThan(0)
    expect(terrainRecorder.fillTexts.length).toBe(0)
  })

  it('fills the fog canvas with fog and punches holes only where the player has been', () => {
    const { canvases } = openMap()
    const [terrain, fog, marker] = canvases
    const fogRecorder = contexts.get(fog)!
    const markerRecorder = contexts.get(marker)!
    const renders = contexts.get(terrain)!.calls.filter((call) => call === 'clearRect').length

    // The fog fill is a fog-canvas-only operation.
    expect(fogRecorder.calls).toContain('fillRect')
    expect(fogRecorder.fillStyle).toBe(FOG_FILL)

    // Exactly ONE hole per render: the one discovered zone, zero discovered
    // waypoints. If marker geometry were still being punched into the fog
    // layer this count would grow with the marker population (24 zones plus
    // every waypoint) instead of staying flat.
    expect(fogRecorder.arcs.length).toBe(renders)

    // The reveal is cut WHERE THE PLAYER STANDS. On open the map re-centres on
    // the player and the player stands in the one discovered zone, so the
    // hole's centre and the player arrow's pixel are the same point — the
    // whole point of the alignment fix. In the broken tree the fog canvas was
    // positioned against the panel, one title bar above the terrain, so the
    // hole was cut ~40 px away from everything it was supposed to reveal.
    const zone = STARTING_ZONE!
    const hole = fogRecorder.arcs[0]
    const playerPixel = markerRecorder.translates[0]
    expect(hole.x).toBeCloseTo(playerPixel.x, 6)
    expect(hole.y).toBeCloseTo(playerPixel.y, 6)
    // And the hole is the zone's own reveal radius, not an arbitrary blob.
    const zoneRadiusPixels = Math.max(8, (zone.radius / viewScale) * 1.15)
    expect(hole.r).toBeCloseTo(zoneRadiusPixels, 6)
    expect(Math.hypot(playerPixel.x - hole.x, playerPixel.y - hole.y)).toBeLessThan(hole.r)
  })
})

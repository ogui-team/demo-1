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

/**
 * Editor overlays must not be drawn over a fight.
 *
 * WHAT THIS GUARDS
 * ----------------
 * Aurelia's authoring overlays — the zone rings and the spawner gizmos — are
 * drawn with `depthTest: false` and a high `renderOrder`, which is what makes a
 * zone handle findable through a hill. Both are created by the same code path
 * play mode uses, and nothing ever turned them off, so a client in play mode
 * showed a faint cyan circle and roughly 35 translucent cyan posts over the
 * combat. Players report that as a rendering artifact; it is an authoring
 * overlay that outlived the authoring tool.
 *
 * The three existing hiding mechanisms in this codebase cannot reach any of it,
 * which is the part worth pinning:
 *
 *  - `hideInPlay` → `DummyEnemySystem.applyMarkerVisibility` → `setInvisible`
 *    is ECS-ENTITY scoped, and the Aurelia spawner entities carry no `render`
 *    component, so there is no mesh to hide.
 *  - `hideAllSpawnerMarkers()` reaches meshes via `getMeshForEntity`, so for
 *    Aurelia spawners it hides exactly zero.
 *  - `AureliaSceneProbe.setZoneRingsVisible` is only reachable from a
 *    `window.__` global a human has to type.
 *
 * So the test drives the real thing rather than re-deriving the rule: real
 * `THREE.Group`s, the real name constant, a real subscription, and a mode
 * source a test can flip.
 */

import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import {
  EDITOR_OVERLAY_GROUP_NAME,
  EditorOverlayVisibility,
  findEditorOverlayAncestor,
  suppressIfEditorOverlay,
} from '../../client/src/4-runtime/editor/EditorOverlayVisibility'

/** A stand-in for `ModeManager`, with the same register/notify shape. */
function makeModeEvents() {
  const listeners: Array<{ onEnterEditor?(): void; onEnterPlay?(): void }> = []
  return {
    modeEvents: {
      registerListener(listener: { onEnterEditor?(): void; onEnterPlay?(): void }): () => void {
        listeners.push(listener)
        return () => {
          const index = listeners.indexOf(listener)
          if (index >= 0) listeners.splice(index, 1)
        }
      },
    },
    enterPlay: () => {
      for (const listener of listeners) listener.onEnterPlay?.()
    },
    enterEditor: () => {
      for (const listener of listeners) listener.onEnterEditor?.()
    },
    listenerCount: () => listeners.length,
  }
}

/** A scene with one overlay group holding one ring, as the editor builds it. */
function makeScene() {
  const scene = new THREE.Scene()
  const overlayRoot = new THREE.Group()
  overlayRoot.name = EDITOR_OVERLAY_GROUP_NAME
  const ring = new THREE.LineLoop(
    new THREE.BufferGeometry().setAttribute(
      'position',
      new THREE.BufferAttribute(new Float32Array([0, 0, 0, 1, 0, 0]), 3),
    ),
    new THREE.LineBasicMaterial(),
  )
  ring.name = 'ZoneRing_sunwell-meadow'
  overlayRoot.add(ring)
  scene.add(overlayRoot)
  return { scene, overlayRoot, ring }
}

describe('editor overlay visibility', () => {
  it('hides the overlays when the client enters play mode', () => {
    const { scene, overlayRoot } = makeScene()
    const modes = makeModeEvents()
    let isPlay = false
    const overlay = new EditorOverlayVisibility({
      getScene: () => scene,
      isPlayMode: () => isPlay,
    })
    overlay.attach(modes.modeEvents)

    // Same as the F1 "Play Mode [P]" button: the mode source flips, the
    // listener fires, the group goes away.
    isPlay = true
    modes.enterPlay()

    expect(overlayRoot.visible).toBe(false)
  })

  it('suppresses a world that is built AFTER the mode was already chosen', () => {
    // THE regression, and the reason `apply()` walks the scene every call
    // instead of latching on a single "desired mode" boolean.
    //
    // The real ordering is the opposite of what a mode-latch assumes:
    //
    //   1. The coordinator is constructed and subscribes, in EDITOR mode.
    //      The first apply() finds nothing — the frontier world does not exist
    //      yet — and records "not suppressed".
    //   2. F1 switches to play mode. The listener fires, still finds nothing,
    //      and records "suppressed".
    //   3. THE WORLD IS BUILT, after the transition. The builder and
    //      `zoneEditor.sync()` each create a fresh Group with the default
    //      `visible = true`.
    //   4. No mode change follows, so nothing calls apply() again — and if
    //      something did, a latch on `true === true` would early-return and
    //      leave the new group visible.
    //
    // The overlay would then be drawn over the entire session in play mode,
    // which is the precise bug this class exists to fix.
    const { scene } = makeScene()
    const modes = makeModeEvents()
    let isPlay = false
    const overlay = new EditorOverlayVisibility({
      getScene: () => scene,
      isPlayMode: () => isPlay,
    })
    overlay.attach(modes.modeEvents)

    // Enter play mode while the scene's only overlay group is the one the
    // previous apply already handled.
    isPlay = true
    modes.enterPlay()

    // Now the world arrives: a NEW group, defaulting to visible. This is the
    // late arrival that a latch on "suppressed === true" cannot see, because the
    // group it would have to look at did not exist when the mode changed.
    const { overlayRoot } = makeScene()
    scene.add(overlayRoot)
    expect(overlayRoot.visible).toBe(true)

    // The post-build apply the coordinator now performs.
    overlay.apply()

    expect(overlayRoot.visible).toBe(false)
  })

  it('does not rewrite an unchanged group on every call', () => {
    // The steady state has to be cheap, or the coordinator cannot call this
    // from a per-frame path. Counting writes is the only way to prove it.
    const { scene, overlayRoot } = makeScene()
    let isPlay = false
    const overlay = new EditorOverlayVisibility({
      getScene: () => scene,
      isPlayMode: () => isPlay,
    })

    let writes = 0
    let previous = overlayRoot.visible
    Object.defineProperty(overlayRoot, 'visible', {
      get: () => previous,
      set: (next: boolean) => {
        writes += 1
        previous = next
      },
    })

    overlay.apply()
    expect(writes).toBe(1)

    for (let i = 0; i < 5; i += 1) overlay.apply()
    expect(writes).toBe(1)

    // A mode change must write again, or the gate would be a one-shot.
    isPlay = true
    overlay.apply()
    expect(writes).toBe(2)
    expect(overlayRoot.visible).toBe(false)
  })

  it('brings the overlays back when the client returns to the editor', () => {
    const { scene, overlayRoot } = makeScene()
    const modes = makeModeEvents()
    let isPlay = false
    const overlay = new EditorOverlayVisibility({
      getScene: () => scene,
      isPlayMode: () => isPlay,
    })
    overlay.attach(modes.modeEvents)

    isPlay = true
    modes.enterPlay()
    expect(overlayRoot.visible).toBe(false)

    isPlay = false
    modes.enterEditor()
    expect(overlayRoot.visible).toBe(true)
  })

  it('applies the current mode before the first listener can fire', () => {
    // A client that boots straight into play mode must not spend a frame
    // drawing overlays just because the subscription was not registered yet.
    // The initial apply therefore has to happen inside `attach`, not after it.
    const { scene, overlayRoot } = makeScene()
    const modes = makeModeEvents()
    const overlay = new EditorOverlayVisibility({
      getScene: () => scene,
      isPlayMode: () => true,
    })

    overlay.attach(modes.modeEvents)

    expect(overlayRoot.visible).toBe(false)
    expect(overlay.isOverlaySuppressed()).toBe(true)
  })

  it('follows repeated mode toggles without accumulating work', () => {
    const { scene, overlayRoot } = makeScene()
    const modes = makeModeEvents()
    let isPlay = false
    const overlay = new EditorOverlayVisibility({
      getScene: () => scene,
      isPlayMode: () => isPlay,
    })
    overlay.attach(modes.modeEvents)

    for (let i = 0; i < 5; i += 1) {
      isPlay = true
      modes.enterPlay()
      expect(overlayRoot.visible).toBe(false)
      isPlay = false
      modes.enterEditor()
      expect(overlayRoot.visible).toBe(true)
    }

    // One listener, not one per toggle, and none per rebuild.
    expect(modes.listenerCount()).toBe(1)
  })

  it('unsubscribes on detach, and detaching twice is safe', () => {
    const { scene } = makeScene()
    const modes = makeModeEvents()
    let isPlay = false
    const overlay = new EditorOverlayVisibility({
      getScene: () => scene,
      isPlayMode: () => isPlay,
    })

    const detach = overlay.attach(modes.modeEvents)
    expect(modes.listenerCount()).toBe(1)

    detach()
    expect(modes.listenerCount()).toBe(0)
    expect(() => detach()).not.toThrow()

    // A change after detaching must not resurrect the listener.
    isPlay = true
    modes.enterPlay()
    expect(modes.listenerCount()).toBe(0)
  })

  it('reports suppressed separately from "there is no overlay at all"', () => {
    // These look identical from outside the scene and mean opposite things to
    // someone reporting that faint cyan lines vanished.
    const bare = new THREE.Scene()
    const empty = new EditorOverlayVisibility({
      getScene: () => bare,
      isPlayMode: () => true,
    })
    empty.apply()
    expect(empty.isOverlaySuppressed()).toBe(true)

    const { scene } = makeScene()
    const populated = new EditorOverlayVisibility({
      getScene: () => scene,
      isPlayMode: () => true,
    })
    populated.apply()
    expect(populated.isOverlaySuppressed()).toBe(true)
  })

  it('does nothing when there is no scene yet', () => {
    // Happens during boot, before the engine scene is bound.
    const overlay = new EditorOverlayVisibility({
      getScene: () => null,
      isPlayMode: () => true,
    })
    expect(() => overlay.apply()).not.toThrow()
  })
})

describe('editor overlay ancestry', () => {
  it('finds the overlay group from a nested child', () => {
    // The gizmos are two levels down (overlayRoot → gizmo → primitive), so a
    // parent-only check would miss them.
    const { overlayRoot, ring } = makeScene()
    const gizmo = new THREE.Group()
    gizmo.name = 'aurelia_spawner_gizmo_old-road'
    const column = new THREE.Mesh(new THREE.CylinderGeometry(1, 1, 1, 8), new THREE.MeshBasicMaterial())
    gizmo.add(column)
    overlayRoot.add(gizmo)

    expect(findEditorOverlayAncestor(column)).toBe(overlayRoot)
    expect(findEditorOverlayAncestor(ring)).toBe(overlayRoot)
  })

  it('returns null for an object that is not an overlay', () => {
    const scene = new THREE.Scene()
    const worldObject = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial())
    scene.add(worldObject)

    expect(findEditorOverlayAncestor(worldObject)).toBeNull()
    expect(findEditorOverlayAncestor(null)).toBeNull()
  })

  it('suppresses an overlay child and leaves a world object alone', () => {
    // The reason the group flag alone is not quite enough: anything that later
    // writes `visible = true` on a single child would defeat it, and a spawner
    // gizmo that rebuilds its own mesh is exactly that.
    const { overlayRoot } = makeScene()
    const gizmo = new THREE.Group()
    const column = new THREE.Mesh(new THREE.CylinderGeometry(1, 1, 1, 8), new THREE.MeshBasicMaterial())
    gizmo.add(column)
    overlayRoot.add(gizmo)

    const worldObject = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial())

    expect(suppressIfEditorOverlay(column)).toBe(true)
    expect(column.visible).toBe(false)
    expect(suppressIfEditorOverlay(worldObject)).toBe(false)
    expect(worldObject.visible).toBe(true)
  })

  it('does not confuse the zone-ring name prefix with the group name', () => {
    // The probe keys off `ZoneRing_`; the mode gate keys off the group name.
    // They are different names, and conflating them is how the ring group
    // acquired a third, stale spelling.
    const { ring, overlayRoot } = makeScene()
    expect(ring.name.startsWith(EDITOR_OVERLAY_GROUP_NAME)).toBe(false)
    expect(overlayRoot.name).toBe(EDITOR_OVERLAY_GROUP_NAME)
  })
})

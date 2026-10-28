/**
 * AureliaSceneProbe — F12 scene inspector for the zone rings.
 *
 * THE PROBLEM (2026-09-30: FIXED, this file is now the watchdog)
 * ----------------------------------------------------------
 * `AureliaZoneEditor.createRing` builds a translucent cyan `LineLoop` per
 * spawn zone, with `depthTest: false` and `renderOrder: 1000`. Those three
 * choices are correct for an EDITOR — a zone handle has to stay visible through
 * a hill or it cannot be found — and all three are wrong for PLAY. The result
 * was a faint cyan circle drawn over the combat, which players report as a
 * rendering artifact and nobody can attribute, because it is not an artifact:
 * it is an editor overlay that outlived the editor.
 *
 * The fix landed as `EditorOverlayVisibility`, which drives one named overlay
 * group's `visible` flag from the editor/play mode. This file was not deleted
 * with it, and that is deliberate: the gate is a mechanism and this is the
 * evidence. `overlayState()` can distinguish four states — hidden, visible,
 * absent, and VISIBLE-IN-PLAY — and only one of those is a bug. That last one
 * is exactly the state a mode gate fails into, and it is invisible to every
 * other signal in the codebase: the rings exist, they are parented correctly,
 * their teardown has not run, and nothing is wrong until you look at whether
 * they are drawn.
 *
 * So this stays as the thing that answers "are they drawn, and is that right
 * for the current mode". The `__removeAureliaZoneRings` escape hatch also stays
 * for the case where the gate itself is what is misbehaving and the overlay has
 * to go regardless.
 *
 * WHAT THIS FILE HAD TO CHANGE ALONG WITH THE FIX
 * ----------------------------------------------
 * It used to carry its own `'AureliaZoneRings'` group-name literal. The gate
 * looks the group up by a different name, so after the retarget this probe
 * still compiled, still hid and disposed correctly (all of that keys off the
 * `ZoneRing_` per-ring prefix), and silently started reporting
 * `ringGroupFound: false` forever — telling anyone who asked that correctly
 * parented rings were "loose objects with no owning group". A diagnostic that
 * contradicts the scene is worse than no diagnostic, and a duplicated string is
 * how it happened. It reads the shared constant now.
 *
 * ZERO-ALLOCATION CONTRACT
 * -----------------------
 * `describe()` builds its report only when it is called, which is from a console
 * hook. Nothing here runs per frame, and `setZoneRingsVisible` walks the scene
 * without allocating — it writes two properties on objects it already has.
 */

import * as THREE from 'three';

import * as Engine from '@engine/4-runtime/runtime/foundation/EngineRuntimeApi';
import { ZONE_ENTITY_TYPE } from '../editor/AureliaZoneEditor';
import { EDITOR_OVERLAY_GROUP_NAME } from '../editor/EditorOverlayVisibility';

/**
 * Group the editor parents its rings under.
 *
 * Read from the owner rather than restated. This probe used to carry its own
 * `'AureliaZoneRings'` literal, and when the editor was retargeted onto the
 * shared overlay group the probe kept compiling, kept hiding and disposing
 * correctly (all of that keys off `RING_NAME_PREFIX`), and quietly started
 * reporting `ringGroupFound: false` forever — so `diagnose()` told anyone who
 * asked that correctly-parented rings were "loose objects with no owning
 * group, which means the ring group was detached without disposing its
 * children". A diagnostic that contradicts the scene is worse than no
 * diagnostic, and a duplicated string is how it happened.
 */
const RING_GROUP_NAME = EDITOR_OVERLAY_GROUP_NAME;

/** Prefix of every ring's `Object3D.name`. */
const RING_NAME_PREFIX = 'ZoneRing_';

/**
 * The editor's own ring colours, restated here so the probe can SAY which kind
 * of ring it found without importing the editor module's private constants.
 * A locked zone renders orange; an unlocked one renders cyan.
 */
const CYAN = 0x5fd0c8;
const LOCKED_ORANGE = 0xd08a5f;

/** One ring's worth of report. Consumed from the console, so all primitives. */
export interface AureliaZoneRingReport {
  /** `ZoneRing_<zoneId>` — the object's own name. */
  name: string;
  /** Zone id parsed out of the name, or null when it does not follow the pattern. */
  zoneId: string;
  visible: boolean;
  /** Render-order hint. 1000 for an editor overlay, undefined for anything else. */
  renderOrder: number | null;
  /** Ring colour as a hex string, so it can be compared without a colour picker. */
  color: string | null;
  /** True when the colour is the editor's unlocked-zone cyan. */
  isEditorCyan: boolean;
  lockedStyle: boolean;
  /** World position of the ring, which follows its zone entity. */
  position: { x: number; y: number; z: number };
  /**
   * Radius implied by the first vertex, in meters. The ring is not scaled — it
   * is REBUILT on a radius change — so this is the actual authored radius and is
   * the number worth comparing against the zone table.
   */
  radiusMeters: number | null;
  /** The group the ring is parented to, or null when it is parented to a scene. */
  parentName: string | null;
}

export interface AureliaZoneRingReportResult {
  /** Rings named `ZoneRing_*` found anywhere in the scene. */
  ringCount: number;
  /**
   * Whether an object named `EDITOR_OVERLAY_GROUP_NAME` was found anywhere.
   *
   * NOT the same question as `ringCount`, and the difference is the whole
   * diagnosis: rings can exist with no group above them (re-parented, or left
   * behind by an interrupted `sync()`), which is a different failure from
   * rings correctly parented but hidden by the mode gate.
   */
  ringGroupFound: boolean;
  /**
   * ECS entities still carrying the zone marker.
   *
   * Counted, not matched per ring: an entity's `id` is the ECS handle, while a
   * ring's name carries the ZONE id, and the two are different namespaces. A
   * per-ring `hasZoneEntity` flag would have to be a guess, and a guess in a
   * diagnostic is worse than a count.
   */
  zoneEntityCount: number;
  rings: AureliaZoneRingReport[];
  /**
   * Plain-English reading of the finding. This is the line that actually
   * answers "why is there a cyan circle in my game", so it is computed rather
   * than left for the reader to assemble from the fields above.
   */
  diagnosis: string;
}

export interface AureliaSceneProbeOptions {
  getScene: () => THREE.Scene | null;
  /**
   * Optional. The probe degrades to a scene-only report without it, which is
   * every field the cyan-ring question actually needs — the orphan count is a
   * bonus, not the point.
   */
  getEntityManager?: (() => {
    getEntities?(): ReadonlyArray<{ id?: unknown; type?: unknown }>;
  }) | null;
}

export class AureliaSceneProbe {
  private readonly getScene: () => THREE.Scene | null;
  private readonly getEntityManager: (() => {
    getEntities?(): ReadonlyArray<{ id?: unknown; type?: unknown }>;
  }) | null;

  constructor(options: AureliaSceneProbeOptions) {
    this.getScene = options.getScene;
    this.getEntityManager = options.getEntityManager ?? null;
  }

  /**
   * Finds every zone ring in the live scene and reports what it is.
   *
   * Walks the WHOLE scene rather than looking for the overlay group by name.
   * The group is the expected happy path, but a ring that was re-parented — or
   * one created by an editor session that was interrupted mid-`sync` — is
   * exactly the case where a name lookup finds nothing and the author concludes
   * the ring is gone while it is still on screen. Searching by the per-ring
   * name prefix cannot have that failure mode.
   *
   * The group name is checked in the same walk, but as a separate boolean and
   * for a different reason: it is what distinguishes "the mode gate hid them"
   * from "there is no gate on these at all". See `overlayState()`.
   */
  describe(): AureliaZoneRingReportResult {
    const scene = this.getScene();
    if (!scene) {
      return {
        ringCount: 0,
        ringGroupFound: false,
        zoneEntityCount: 0,
        rings: [],
        diagnosis: 'No scene is available. The probe is bound to a scene that does not exist yet.',
      };
    }

    // The zone entity count is a CENSUS, not a lookup table: an entity's `id`
    // is the ECS handle while a ring's name carries the zone id, and those are
    // different namespaces.
    const zoneEntityCount = this.countLiveZoneEntities();
    const rings: AureliaZoneRingReport[] = [];
    let ringGroupFound = false;

    scene.traverse((object) => {
      if (object.name === RING_GROUP_NAME) ringGroupFound = true;
      if (!object.name.startsWith(RING_NAME_PREFIX)) return;
      rings.push(this.inspectRing(object));
    });

    return {
      ringCount: rings.length,
      ringGroupFound,
      zoneEntityCount,
      rings,
      diagnosis: this.diagnose(rings.length, ringGroupFound, zoneEntityCount),
    };
  }

  /**
   * Hides or shows every zone ring, and returns how many were touched.
   *
   * `visible` is set alongside the `forceHidden` flag that the rest of the
   * editor uses, because the marker-visibility pass in `DummyEnemySystem` reads
   * `forceHidden` and would otherwise re-show the rings on the next frame it
   * runs.
   */
  setZoneRingsVisible(visible: boolean): number {
    const scene = this.getScene();
    if (!scene) return 0;
    let touched = 0;
    scene.traverse((object) => {
      if (!object.name.startsWith(RING_NAME_PREFIX)) return;
      object.visible = visible;
      // Only the hide direction sets the flag: setting it while showing would
      // make the marker pass believe the ring was force-hidden and keep it off.
      if (!visible) object.userData.forceHidden = true;
      else delete object.userData.forceHidden;
      touched += 1;
    });
    return touched;
  }

  /**
   * Detaches the ring group from the scene, disposing its geometry and
   * materials.
   *
   * The destructive option, and the one the author will actually want once the
   * diagnosis says the overlay is an artifact: the rings have no gameplay meaning
   * in play mode, and disposing rather than hiding releases the GPU buffers
   * instead of leaving a dozen 96-segment `LineLoop`s resident for the session.
   *
   * @returns how many rings were disposed.
   */
  removeZoneRings(): number {
    const scene = this.getScene();
    if (!scene) return 0;
    let removed = 0;
    // Collected first, because `removeFromParent` mutates the tree the traversal
    // is walking and disposing mid-walk leaves the iterator in an undefined
    // spot in Three.js.
    const doomed: THREE.LineLoop[] = [];
    scene.traverse((object) => {
      if (object.name.startsWith(RING_NAME_PREFIX)) doomed.push(object as THREE.LineLoop);
    });
    for (const ring of doomed) {
      ring.geometry.dispose();
      const material = ring.material;
      if (Array.isArray(material)) {
        for (const entry of material) entry.dispose();
      } else {
        material.dispose();
      }
      ring.removeFromParent();
      removed += 1;
    }
    return removed;
  }

  private countLiveZoneEntities(): number {
    const entityManager = this.getEntityManager?.() ?? null;
    const entities = entityManager?.getEntities?.();
    if (!entities) return 0;
    let count = 0;
    for (const entity of entities) {
      if (entity?.type === ZONE_ENTITY_TYPE) count += 1;
    }
    return count;
  }

  private inspectRing(object: THREE.Object3D): AureliaZoneRingReport {
    const line = object as THREE.LineLoop;
    const material = Array.isArray(line.material) ? line.material[0] : line.material;
    // `LineBasicMaterial`, not `Material`. The base class genuinely has no
    // `color` — that is what makes this a real narrowing and not a formality —
    // and the optional call keeps the probe from throwing on a ring that
    // happens to carry a ShaderMaterial, which is a thing a future editor
    // version might do and which must not take down a diagnostic.
    const colour = (material as THREE.LineBasicMaterial | undefined)?.color;
    const hex = typeof colour?.getHex === 'function' ? colour.getHex() : null;

    return {
      name: object.name,
      zoneId: object.name.slice(RING_NAME_PREFIX.length),
      visible: object.visible,
      renderOrder: typeof object.renderOrder === 'number' ? object.renderOrder : null,
      color: hex === null ? null : `0x${hex.toString(16).padStart(6, '0')}`,
      isEditorCyan: hex === CYAN,
      lockedStyle: hex === LOCKED_ORANGE,
      position: {
        x: round2(object.position.x),
        y: round2(object.position.y),
        z: round2(object.position.z),
      },
      radiusMeters: this.readRadius(line),
      parentName: object.parent?.name ?? null,
    };
  }

  /**
   * Radius implied by the ring's own vertices.
   *
   * Read from the geometry rather than from the ECS zone entity, because the
   * interesting case is precisely the one where the entity and the ring have
   * drifted apart — in which case the geometry is the thing actually being drawn
   * on screen, and the entity is the thing that is lying.
   */
  private readRadius(line: THREE.LineLoop): number | null {
    const position = line.geometry?.getAttribute?.('position');
    if (!position || position.count < 1) return null;
    const x = position.getX(0);
    const z = position.getZ(0);
    const radius = Math.sqrt(x * x + z * z);
    return Number.isFinite(radius) ? round2(radius) : null;
  }

  private diagnose(ringCount: number, ringGroupFound: boolean, zoneEntityCount: number): string {
    const entities = zoneEntityCount > 0
      ? ` ${zoneEntityCount} zone ECS entit${zoneEntityCount === 1 ? 'y is' : 'ies are'} also still in the world; they are not drawn, but they are selectable in the Scene Hierarchy and they round-trip through map save.`
      : '';
    if (ringCount === 0) {
      return `No zone rings in the live scene.${entities} Nothing is being drawn over the combat.`;
    }
    // HIDDEN vs PRESENT. This distinction is the whole point of the probe now
    // that `EditorOverlayVisibility` exists.
    //
    // `ringCount` counts rings that EXIST, not rings that are DRAWN, and the
    // two now routinely differ: the overlay group is present and populated in
    // play mode and simply has `visible = false`. Reporting "10 zone rings
    // still in the live scene ... Call __setAureliaZoneRingsVisible(false) to
    // hide them" to someone already in play mode, where the group is hidden
    // and nothing is drawn, is a diagnostic that confidently recommends
    // something that is already true.
    //
    // It also matters for the converse: a ring that is present and visible
    // while the client is in play mode means the mode listener is not running,
    // and that is a real bug with a different fix (the subscription is missing
    // or the group is not named the way the gate looks for).
    const state = this.overlayState();
    if (state === 'hidden') {
      return `${ringCount} zone ring(s) present but NOT DRAWN: the ${RING_GROUP_NAME} overlay group is hidden, which is the correct state for play mode. Nothing is being drawn over the combat.${entities}`;
    }
    if (state === 'visible-in-play') {
      return `${ringCount} zone ring(s) VISIBLE while the client is in play mode, under the ${RING_GROUP_NAME} group. This is the one state that is definitely a bug: the overlay gate is not being applied. Check that EditorOverlayVisibility.attach() ran with a bound mode manager, and that the group's name is exactly "${RING_GROUP_NAME}".${entities}`;
    }
    if (state === 'absent') {
      // Rings exist but there is no overlay group above them. Not reachable
      // through the editor, which always parents into the group — so it means
      // a ring was re-parented, or an interrupted `sync()` left one loose.
      // Saying "visible" here would be a guess: with no group there is no
      // single flag to read, and each ring's own `visible` is what decides.
      return `${ringCount} zone ring(s) in the live scene with NO ${RING_GROUP_NAME} group above them, so the mode gate cannot reach them and each ring's own visible flag is all that is left. These are almost certainly re-parented or left behind by an interrupted AureliaZoneEditor.sync(). Call __removeAureliaZoneRings() to dispose them.${entities}`;
    }
    const where = ringGroupFound
      ? `under the ${RING_GROUP_NAME} group, which means AureliaZoneEditor.sync() ran and its teardown did not.`
      : 'as loose objects with no owning group, which means the ring group was detached without disposing its children.';
    return `${ringCount} zone ring(s) visible in the live scene ${where} The client is in editor mode, so drawing them is correct. Call __setAureliaZoneRingsVisible(false) to hide them anyway, or __removeAureliaZoneRings() to dispose them.${entities}`;
  }

  /**
   * Is the overlay group hidden, absent, or visible — and is any of that wrong
   * for the current mode?
   *
   * `visible` is resolved through the GROUP, not per ring, because that is the
   * flag the mode gate drives; a ring's own `visible` stays true while the whole
   * subtree is hidden. Checking a ring directly would report "visible" for
   * every ring in play mode.
   *
   * All four states are consumed by `diagnose`. That matters: a state a caller
   * never handles is a state that silently falls into a neighbour's wording,
   * and the wording is the entire point of the probe.
   */
  private overlayState(): 'hidden' | 'visible' | 'absent' | 'visible-in-play' {
    const scene = this.getScene();
    if (!scene) return 'absent';
    let group: THREE.Object3D | null = null;
    scene.traverse((object) => {
      if (group) return;
      if (object.name === RING_GROUP_NAME) group = object;
    });
    if (!group) return 'absent';
    if ((group as THREE.Object3D).visible) {
      return Engine.isEngineInPlayMode() ? 'visible-in-play' : 'visible';
    }
    return 'hidden';
  }
}

function round2(value: number): number {
  return Number.isFinite(value) ? Math.round(value * 100) / 100 : 0;
}

/**
 * FrontierPackPresenter — the client half of Phase 3.
 *
 * WHAT THIS DOES NOT DO
 * ---------------------
 * It does not simulate. No mob state, no AI, no position authority. The server
 * owns all of that and the presenter draws what the snapshot says. That
 * separation is the whole point of Phase 3: a client that could reason about a
 * mob's position could also be modified to reason about it *wrongly*, and the
 * server would never know.
 *
 * WHAT IT DOES
 * ------------
 * 1. Owns one mesh per mob, keyed by the mob's stable index.
 * 2. Samples the interpolator once per frame and writes the result to the
 *    meshes. Presentation only.
 * 3. Reaps mobs the full snapshot no longer lists.
 *
 * WHY VISIBILITY IS THE LOD
 * ------------------------
 * A frontier pack is ~8 mobs per player zone, and mobs spawn and die constantly
 * during a fight. Allocating a `THREE.Mesh` per spawn churns the GPU buffers at
 * a rate the player would feel as a hitch — and a hitch is exactly when a mob's
 * position update is most likely to be missed, so the cost compounds. Meshes
 * are therefore reused for as long as a mob lives, and distance is handled by
 * toggling `visible` rather than by adding and removing objects.
 *
 * Reaped mobs DO have their material disposed rather than returned to a free
 * list, so this is a keyed cache, not a pool. A free list would keep every
 * dead mob's material alive for the life of the session, and a frontier session
 * has hundreds of deaths. The shared geometry is what actually makes reuse
 * cheap, so the per-mob material is the right thing to give back.
 *
 * WHY THE MESHES ARE COMPOSITE NOW, AND WHAT THIS STILL WILL NOT DO
 * --------------------------------------------------------------
 * They used to be boxes, and the reason was written here: "the archetype's
 * `renderData` names a primitive, not a prefab". That was true and it was the
 * whole problem — the type had nowhere to name a prefab, so this file could only
 * reach for a `BoxGeometry`, and a frontier mob was a coloured cube next to the
 * singleplayer zombies' articulated bodies. Two enemy populations, one of them
 * looking like a placeholder.
 *
 * `PackMobArchetype.visualPrefab` is now that field, and the composite builder
 * is `render/CompositeMeshBuilder.buildCompositeObject` — the SAME one
 * `EntityRenderer` uses. The alternative was a second copy of the prefab→geometry
 * mapping in this file, which is the `duplicate-mapping-ownership` shape the
 * doctrine gate already flags twice elsewhere in the tree.
 *
 * The presenter still deliberately knows nothing about the prefab SYSTEM. It does
 * not spawn entities, register physics bodies or run the render sync; it resolves
 * a body and draws it. `resolvePrefabMesh` is injected (see the option of the same
 * name) so the dependency points inward from the runtime, not from here.
 *
 * THEY ANIMATE, AND MEASURED FIRST
 * --------------------------------
 * They stood completely still for a while, and the reason was three independent
 * breaks that each reproduced the same picture:
 *
 * 1. The driver could not see them. `EntityRenderer.updateCompositeAnimations`
 *    exists, is correct, and iterates `EntityRenderer`'s own `meshMap`.
 *    `buildVisual` adds pack bodies straight to the scene and never registers
 *    them there — a correct driver, correctly ticked, applied to a population
 *    these mobs are not part of. `applyMotion` below is this class's own driver,
 *    because "the other one already exists" was the trap.
 * 2. There was almost nothing to drive. Of 24 parts across the four mob prefabs,
 *    exactly ONE was animated — a single `float` orb on the elite. The other
 *    three tiers had no animated part at all, so fixing only the wiring would
 *    have left three quarters of the population frozen. Counted, not assumed.
 * 3. The tiers were the same size. Unrelated to motion and covered in
 *    `FrontierPackMobVisuals.test.ts`, but part of the same story: every body was
 *    flattened to 1.8 m, which erased the size ordering the prefab choice was
 *    made for.
 *
 * The cost of (1) was measured rather than argued, because the alternative
 * argument was that a per-frame pass over every mob's parts is unaffordable:
 * 170 mobs / 1020 parts / 600 frames came to 0.1317 ms/frame with a per-frame
 * `traverse` and 0.0491 ms/frame from a cached list — 0.79% and 0.29% of a
 * 16.67 ms budget. Both are affordable, so the cached list is a cheap choice
 * rather than a necessary one, and `InstancedMesh` (audit point 3) is not a
 * prerequisite for motion.
 */

import * as THREE from 'three';
import {
  type FrontierPackPlayerView,
  type PackMobArchetype,
  type PackSnapshotPayload,
  PACK_ARCHETYPES_BY_ID,
} from '@shared/contracts';
import {
  PackSnapshotInterpolator,
  type InterpolatedMob,
} from './FrontierPackInterpolator';
import {
  buildCompositeObject,
  compositeMeshes,
} from '../../../render/CompositeMeshBuilder';
import { BUILTIN_PREFABS } from '../../../../assets/prefabs';
import { registerBuiltinModelAssets } from '../../../../assets/models';
import { createBestAvailableInstance, createGltfInstance, isAuthoredModelBody } from '../assets/GltfModelCache';
import { resolvePrefabVisualSource } from '../assets/PrefabVisualSource';
import type { RenderCompositePart } from '../../game/components/RenderComponent';
import { getEngineLogger } from '@engine/0-foundation/logging/EngineLogger';
import { AnimatedMobRenderer, type MobAnimationState } from './AnimatedMobRenderer';

/**
 * The composite parts of a prefab, or null if the name does not resolve.
 *
 * Resolves against `BUILTIN_PREFABS` directly rather than through `PrefabSystem`,
 * because `PrefabSystem` is the entity path: it wants an object factory, a system
 * context and a spawn definition, and all three are things a presenter must not
 * drag in. This reads the same catalogue that `PrefabSystem` registers from, so
 * there is one source for the bodies — which is the part that actually matters.
 *
 * The key type is `keyof typeof BUILTIN_PREFABS`, not `string`. That is the whole
 * reason a typo in `PACK_ARCHETYPES` is a compile error: `visualPrefab` is typed
 * `string | null` because it crosses the wire contract, so the narrowing has to
 * happen at the lookup or nowhere.
 *
 * Returns `null` for a name that is not in the catalogue, and the caller must
 * REPORT that rather than draw a cube in silence. A mistyped prefab name that
 * quietly degrades to a box is this exact bug wearing a different hat.
 *
 * `targetHeight` is the height to fit the body to, in metres, and it is a
 * REQUIRED argument rather than an option with a default. A default would be
 * exactly the constant that caused the tier-flattening bug this signature now
 * exists to make impossible to reintroduce silently: with a default, a call site
 * that forgot the height would compile and every mob would be 1.8 m again.
 */
function resolvePrefabMesh(prefabName: string, targetHeight: number): THREE.Object3D | null {
  const catalogue = BUILTIN_PREFABS as unknown as Record<string, {
    compositeMesh?: readonly RenderCompositePart[];
    assetKey?: string;
  } | undefined>;
  const prefab = catalogue[prefabName];
  if (!prefab) {
    // Made observable once per name per session, not once per mob: a frontier has
    // up to 256 slots, so logging inside the spawn path would print the same line
    // hundreds of times and bury everything else.
    getEngineLogger().error('FrontierPackPresenter', `archetype names prefab "${prefabName}", which is not in `
      + 'BUILTIN_PREFABS. Falling back to the primitive. This is an authoring error: '
      + 'the name lives in PACK_ARCHETYPES and the body lives in client/src/assets/prefabs.', );
    return null;
  }

  // The `assetKey` body first, and only then the `compositeMesh` rig.
  //
  // This used to read `compositeMesh` and nothing else, which meant every mob of
  // the frontier was the six-box stick figure rather than the model the same
  // prefab draws in singleplayer — the two paths answered the same question
  // differently because the decision lived at neither of them. It now lives at
  // `resolvePrefabVisualSource`, which `PrefabSystem.toSpawnDef` also calls, so
  // the two cannot drift again.
  //
  // Concretely for the common grunt: `enemy_jungle_stalker` resolves to
  // `model_enemy_tiki_witchdoctor` — 22 meshes, authored, per-part coloured —
  // where the composite rig it used to build was 6 primitives.
  const visual = resolvePrefabVisualSource(prefab);
  if (visual.kind === 'model' && visual.assetKey) {
    const model = createBestAvailableInstance(visual.assetKey);
    if (model) return wrapPackModel(model);
    // Unreachable while `hasAsset` agreed with us a line above, and handled
    // rather than asserted: a registry that empties between the two calls (a
    // devtools invalidation) must not take the mob down with it.
  }

  if (!prefab.compositeMesh?.length) {
    getEngineLogger().error('FrontierPackPresenter', `prefab "${prefabName}" has neither a resolvable assetKey `
      + 'nor any compositeMesh parts'
      + (prefab.assetKey ? ` (it names assetKey "${prefab.assetKey}")` : '')
      + '. Nothing to draw but the primitive.', );
    return null;
  }

  const group = buildCompositeObject(prefab.compositeMesh);
  // WHY THE TARGET IS THE COLLIDER, NOT A CONSTANT
  // ----------------------------------------------
  // This scaled every mob to a hard 1.8 m, which looked like it restored the
  // authored sizes and did the opposite: the four prefabs are authored at
  // 1.19 / 1.27 / 1.70 / 1.72 m, and flattening them all to 1.80 m destroyed the
  // exact tier ordering the prefab choice was made FOR. Measured rendered sizes
  // were 1.80 / 1.80 / 1.80 / 1.80 with widths 1.33 / 1.22 / 1.38 / 1.00 — the
  // elite was the NARROWEST mob on screen.
  //
  // `halfExtents.y * 2` is the archetype's own collision height (1.8 / 2.0 / 2.2 /
  // 3.0 m), so it already carries the tier ordering, monotonically, and it is the
  // one number that cannot drift from what the server simulates. A constant
  // cannot do that: it has no relationship to anything.
  //
  // The body is measured from the BUILT geometry and scaled to fit that target,
  // rather than scaled by the target. Those are different numbers — the prefabs
  // are authored at their own heights, not at the collider's — and using the
  // target as a multiplier instead of a goal is what produced a body whose feet
  // floated or sank.
  const bounds = new THREE.Box3().setFromObject(group);
  const authoredHeight = bounds.max.y - bounds.min.y;
  if (authoredHeight > 0.01 && targetHeight > 0.01) {
    const scale = targetHeight / authoredHeight;
    group.scale.setScalar(scale);

    // The ground offset goes on the INNER group, not on the root.
    //
    // `present()` writes `mesh.position` from the snapshot every frame, so any
    // lift placed on the root is erased on the very first present — the mob snaps
    // to the snapshot position and the feet sit wherever the parts happened to be
    // authored. That is why the first attempt put the lift on the root and the
    // feet sank by 7.6 cm: the offset had already been overwritten, and the
    // residual was pure arithmetic, not intent.
    //
    // `buildCompositeObject`'s contract is that the inner group is never touched
    // by the per-frame transform write, which is exactly the property needed here.
    // Scale stays on the root because nothing writes the root's scale any more.
    // UNSCALED, because the root's scale already multiplies it: the world offset
    // is `scale * (motionMinY + motionOffset)`, so `motionOffset = -minY` puts the
    // feet on the floor. Multiplying by `scale` here as well applies it twice and
    // leaves the feet 3.9 cm high — a third of the original error, which is the
    // dangerous part: it looks like a fix that nearly worked.
    const motion = group.userData.compositeMotionGroup as THREE.Object3D | undefined;
    if (motion) motion.position.y = -bounds.min.y;
  }
  return group;
}

/**
 * Wrap a model instance so it reads like a composite body to everything
 * downstream, and seat its feet on the root's origin.
 *
 * WHY THE MODEL IS WRAPPED
 * ------------------------
 * `visual.mesh` is written by `present()` EVERY frame — position and scale — so a
 * body that IS its own model cannot carry either. The composite path already
 * solved this with a root group plus an inner motion group; a model needs the
 * same two levels, and building them here keeps `buildVisual` free of switches on
 * which of the two kinds of body it was handed.
 *
 * The lift goes on the child, not the root, for exactly the reason the composite
 * path states: `present()` overwrites `mesh.position` from the snapshot each
 * frame, so anything placed on the root is erased on the first frame.
 *
 * WHY THERE IS NO SIZE FIT
 * ------------------------
 * This used to scale the body to the archetype's collider height. That is right
 * for the composite rig and wrong for a model, and the measurement that proves it
 * is `enemy_hollow_stalker` → `model_enemy_shadow_jaguar`: authored 0.73 m tall
 * and 1.61 m long because it is a QUADRUPED. Fitting its height to the mid tier's
 * 2.0 m collider multiplied everything by 2.74, which turned a jaguar into a
 * 4.4 m long lorry. A uniform scale cannot satisfy a height target on a body
 * whose proportions were never the target's.
 *
 * So the model is drawn AT ITS AUTHORED SIZE, which is what every other consumer
 * of `assetKey` does — `EntityRenderer`'s `custom` branch and `ModelBrowserPanel`
 * both hand the instance straight to the scene graph. A scale invented here would
 * be a second convention, and it would mean the models dropped in later do not
 * appear the size they were authored at, which is the entire point of this layer
 * being swappable.
 *
 * The consequence is worth stating rather than leaving for someone to rediscover:
 * the archetype's collider no longer predicts the drawn size, so the tier
 * ordering you read off the silhouette now comes from the MODELS' authored sizes
 * rather than from the archetype table. `pack_elite`'s model is 1.39 m tall
 * against a 3.0 m collider. That is an authoring decision about which model is
 * assigned to which archetype — exactly what the model swap is about to make — and
 * enforcing it here would force a distortion on every model that disagrees.
 *
 * The model is NOT tinted by the archetype colour either. `applyVariantColor`
 * exists for the composite rig, whose whole affordance is that one swatch stands
 * for the tier. A model's per-part colours are authored, and stamping the tier
 * swatch over all of them is the "6 colours became 1" bug in a new place.
 *
 * WHY THE MODEL IS TURNED 180°
 * ----------------------------
 * The model registry is authored facing **+Z**, and `present()` aims the body's
 * **-Z** at the player — the three.js convention, and the one `resolveFacing`'s
 * `atan2(-dx, -dz)` is written against. A body whose face is along +Z therefore
 * drawn alongside a -Z-facing root has its back to the player.
 *
 * This was invisible until the pack started drawing models. The composite rig is
 * built of boxes and spheres: it is symmetric through 180°, so no amount of
 * getting the yaw wrong could show. A model has a snout and eyes, so the error
 * reads as a mob punching backwards — and the facing bug is now attached to the
 * bodies that make it VISIBLE, which is the only reason it was found.
 *
 * Measured rather than assumed, because a "models face -Z like everything else"
 * guess is exactly the kind of convention that reads as obvious and is not:
 * of the named face parts across the whole catalogue (eyes, snouts, maws,
 * beaks, masks), 46 sit at +Z and the single −Z case is `skullTrophySpike`, a
 * trophy worn on a mob's back. Flipping the MODEL and leaving the root's yaw
 * contract alone is what keeps this a one-line fix at the boundary instead of a
 * second yaw convention competing with the first.
 */
function wrapPackModel(model: THREE.Object3D): THREE.Object3D {
  const bounds = new THREE.Box3().setFromObject(model);
  const root = new THREE.Group();
  // Authored +Z -> the engine's -Z forward. On the child, never the root: the
  // root's yaw belongs to `present()` and is rewritten every frame.
  model.rotation.y = Math.PI;
  model.position.y = -bounds.min.y;
  root.add(model);
  return root;
}

export interface FrontierPackPresenterOptions {
  /**
   * The parent mob meshes are added to — the engine SCENE, or the `entityRoot`
   * group inside it. Only `add`/`remove` is ever performed, which is why this
   * is an `Object3D` and not a `Scene`: the bootstrap hands over whichever of
   * the two it resolved.
   */
  scene: THREE.Object3D;
  entityRoot?: THREE.Object3D | null;
  /** Shared geometry, built once. Every mob mesh reuses it. */
  boxGeometry?: THREE.BufferGeometry;
  /** Base emissive tint so a mob is legible against dark ground. */
  baseColor?: number;
  /**
   * How far the camera may be before a mob is not drawn at all.
   *
   * Default 120 m. Beyond that a 1 m box is a couple of pixels, and drawing it
   * costs a draw call for nothing. This is a presentation cut, not a
   * simulation one — the server still simulates and replicates everything.
   *
   * CM-1: 120 m is also the server snapshot AOI radius, so past this cut the
   * client is not SENT the mob at all — hiding at exactly the broadcast
   * radius means no mob vanishes from view while still being replicated,
   * and no replicated mob is drawn beyond the cut. (Production previously
   * overrode this to 180 m, drawing mobs the server never sent past 120 m
   * from the PLAYER — dead range from a camera that can be offset.)
   */
  drawDistance?: number;
  /**
   * Distance beyond which a mob's ANIMATION pauses (CM-1): procedural motion
   * and walk cycle are not driven, and the body stops casting shadows. The
   * mob stays visible and interpolated — position/facing/tint still update —
   * it just stops spending pose work and shadow-map entries at a range where
   * a limb swing is a few pixels. Default 60 m.
   */
  animDistance?: number;
  /**
   * Fraction of max HP below which a mob's colour shifts toward red.
   *
   * A hit-point bar is better, but a colour shift is free and readable at any
   * distance, which a 1-pixel health bar is not. When a real bar lands, this
   * should stay — it reads at range where the bar does not.
   */
  damageTintThreshold?: number;
}

interface MobVisual {
  /**
   * A `THREE.Group` for a prefab-backed mob, a `THREE.Mesh` for a primitive one.
   *
   * `Object3D` rather than `Mesh` because the prefab path returns a group, and
   * typing it `Mesh` would either be a lie or force a cast at every read. The
   * consumers that need materials — the damage tint, the dispose on reap — go
   * through `compositeMeshes()`, which walks whatever this actually is.
   */
  mesh: THREE.Object3D;
  /**
   * Every drawable part, resolved once at construction.
   *
   * Cached because the tint runs on every health change and `traverse` allocates
   * an array per call; a mob can change health dozens of times in a fight.
   */
  parts: THREE.Mesh[];
  /**
   * Only the parts that actually carry an `animation`, resolved once at build.
   *
   * Resolved ONCE and here rather than re-derived per frame, because the obvious
   * implementation — `traverse` the mob on every frame and test each part — was
   * measured before it was written: 170 mobs / 1020 parts / 600 frames came to
   * 0.1317 ms/frame traversed against 0.0491 ms/frame from a cached list, so
   * both are affordable and the cached list is the cheaper one. The traverse
   * version allocates nothing but does visit all six parts per mob to animate the
   * one that moves.
   *
   * A mob with NO animated parts holds an empty array, and `applyMotion` then
   * costs one length check. That case is the common one: three of the four mob
   * prefabs had no animated part at all until 2026-10-05, and a driver written
   * against the assumption that every body moves would have looked correct on
   * the elite and done nothing for everyone else.
   */
  motionParts: AnimatedPart[];
  /**
   * Leg parts identified by low Y position (below body center), for walk cycle.
   *
   * Resolved once at build. A part is considered a "leg" if its base Y is
   * below the mob's body center (approximately `bodyHeight * 0.4`).
   */
  legParts: AnimatedPart[];
  /**
   * The flat tint colour, restored per part rather than baked into the part's own
   * authored colour.
   *
   * A composite body is several colours by design — a dark torso with pale eyes
   * and a coloured orb. Multiplying every part by one tint flattens that, so the
   * tint is applied as a per-part DARKEN toward the damage colour rather than a
   * colour REPLACE: at full health every part renders exactly as authored, and as
   * health falls they all darken toward red together.
   */
  tintBase: THREE.Color[];
  /**
   * The drawn body's height in metres, measured once when the body is built.
   *
   * MEASURED, NOT DERIVED. The health bar used to take `mesh.scale.y` for its
   * size and `archetype.halfExtents.y * 2` for its anchor, and both were true of
   * exactly one of the two kinds of body this class can build:
   *
   *   - a composite rig is scaled to the collider, so `scale.y` is a ratio and
   *     the height is `authored — scale` — the anchor was right, the size was a
   *     number that happened to be near 1;
   *   - a model is drawn at its authored size, so the root's scale is 1 and the
   *     collider is unrelated to the picture — the anchor was a 3.0 m bar
   *     floating 1.6 m above a 1.4 m crocodile.
   *
   * One measured number is correct for both, and it cannot drift from the scene
   * graph the way an archetype constant can. Re-measured whenever the body is
   * rebuilt, because a recycled slot holds a different mob.
   */
  bodyHeight: number;
  /**
   * Generation of the slot this mesh belongs to. A different generation means
   * the slot was recycled and this mesh is now standing in for a different mob.
   */
  generation: number;
  /** Cached health-bar key (`pack:<index>:<generation>`) to avoid per-frame string allocs. */
  barKey: string;
  archetypeId: string;
  assetKey?: string;
  isModelFallback: boolean;
  /** True when the body is an authored skinned model driven by the mob renderer. */
  animated: boolean;
  lastHealth: number;
  /**
   * The mob's level, read from the snapshot's `lv` and carried for as long as
   * this occupant holds the slot.
   *
   * Optional because a record is allowed to omit it; `undefined` renders as no
   * number, which is honest — an unknown level and a level-0 mob are different
   * things and only one of them exists.
   */
  level?: number;
  /**
   * Last frame's position for computing movement speed.
   */
  lastPosition?: { x: number; z: number };
  /**
   * Last frame's time (seconds) for computing dt.
   */
  lastTime?: number;
  /**
   * Accumulated walk phase for the leg animation.
   */
  walkPhase?: number;
  /**
   * The castShadow state last applied to `parts` (CM-1 tiers). Tracked so
   * the tier crossing writes once instead of traversing every part every
   * frame. Starts true: bodies are built shadow-casting, and within the
   * animation distance nothing needs writing.
   */
  shadowCasting: boolean;
}

/**
 * One part that moves, with everything the driver needs already resolved.
 *
 * `basePosition` is held as three NUMBERS rather than as the `THREE.Vector3` the
 * builder stashed in `userData`. The vector is still there — it is what
 * `EntityRenderer` reads, and the presenter must not delete a field another
 * consumer depends on — but reading three numbers off it once at build time turns
 * the per-frame work into arithmetic on a struct that cannot be aliased.
 *
 * That last point is not a micro-optimisation. `Vector3.add`, `cross` and
 * `normalize` overwrite their receiver, so a driver that held the base vector and
 * wrote into it would be correct on the first frame and quietly wrong on every
 * one after: the base would drift with the animation, which is the
 * `cumulative-delta-compound` shape in AGENTS.md §3.
 */
interface AnimatedPart {
  mesh: THREE.Mesh;
  baseX: number;
  baseY: number;
  baseZ: number;
  kind: 'wiggle' | 'float' | 'none';
}

/**
 * The motion driver.
 *
 * WHY IT LIVES HERE AND NOT IN `EntityRenderer`
 * ---------------------------------------------
 * `EntityRenderer.updateCompositeAnimations` already does this, and it is not
 * reachable by a pack mob: it iterates `EntityRenderer`'s own `meshMap`, and
 * `buildVisual` adds pack bodies straight to the scene. So the driver existed,
 * was written correctly, and applied to a population the frontier mobs are not
 * part of — "constructed" and "wired" and "ticked" all being true of a code path
 * that the mob never touches.
 *
 * A second copy of the arithmetic is a `duplicate-mapping-ownership` risk, so the
 * two agree by construction instead: the shapes and the intent are shared in
 * `render/CompositeMeshBuilder`, which owns what a composite part MEANS. What
 * stays here is the part that is genuinely this class's business — it knows which
 * mesh belongs to which mob and when to stop touching it.
 *
 * `time` is passed in rather than read from a clock so the whole animation is
 * drivable from a test with a synthetic time, and so the presenter cannot
 * introduce wall-clock into what is otherwise a pure function of the snapshot.
 */
function applyMotion(parts: readonly AnimatedPart[], time: number): void {
  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i];
    const { mesh, baseX, baseY, baseZ } = part;
    if (part.kind === 'wiggle') {
      // Side to side plus a lean. The phase is derived from the part's OWN
      // authored offset rather than from its index, so two limbs on the same
      // mob move out of step instead of swinging as one rigid unit.
      mesh.position.set(
        baseX + Math.sin(time * 5 + baseX * 1.1) * 0.02,
        baseY,
        baseZ,
      );
      mesh.rotation.z = Math.sin(time * 6 + baseY * 0.8) * 0.18;
    } else {
      mesh.position.set(
        baseX,
        baseY + Math.sin(time * 1.8 + baseX * 0.9) * 0.05,
        baseZ,
      );
    }
  }
}

/**
 * Apply walk cycle animation to leg parts.
 *
 * The walk cycle animates leg parts (low Y position parts) to swing in
 * antiphase, scaled by the mob's movement speed. The phase is derived from
 * the mob's walk phase accumulator.
 */
function applyWalkAnimation(
  legParts: readonly AnimatedPart[],
  walkPhase: number,
  speed: number,
  maxSpeed: number,
): void {
  if (legParts.length === 0) return;
  // Speed factor: 0 = idle, 1 = full stride
  const speedFactor = Math.min(1, speed / maxSpeed);
  if (speedFactor < 0.05) return; // Below threshold, legs ease to rest (handled by caller)

  const strideAmplitude = 0.15; // Max leg swing in metres
  const legSwingHz = 4.5; // Walk cycle frequency

  for (let i = 0; i < legParts.length; i += 1) {
    const part = legParts[i];
    const { mesh, baseX, baseY, baseZ } = part;
    // Alternate legs: even indices swing forward, odd backward
    const phaseOffset = i % 2 === 0 ? 0 : Math.PI;
    const swing = Math.sin(walkPhase * legSwingHz + phaseOffset) * strideAmplitude * speedFactor;
    // Swing in X (forward/backward along mob's local forward, which is -Z in three.js)
    // Since we don't have local forward here, we approximate by animating Z position
    mesh.position.set(
      baseX,
      baseY,
      baseZ + swing,
    );
    // Add slight rotation for more natural leg movement
    mesh.rotation.x = Math.sin(walkPhase * legSwingHz + phaseOffset) * 0.2 * speedFactor;
  }
}

/**
 * The minimum shape the health-bar overlay needs from a pack mob.
 *
 * Structurally satisfied by `EnemyHealthBarTarget`, so the overlay's own type
 * is what it wants and this is only a local alias. Declared here rather than
 * imported so the presenter does not depend on the UI layer — the dependency
 * runs overlay → presenter, never the other way round.
 */
export type PackHealthBarTarget = {
  visualEntityId?: string | null;
  position: readonly [number, number, number];
  enemyType: 'default' | 'flyingMask';
  visualScale?: number;
  /**
   * The mob's level, drawn beside the bar. Optional so a source that has no
   * level — a local dummy in singleplayer, whose record the server never saw —
   * is structurally satisfied without inventing a number.
   */
  level?: number;
};

/** A mob mesh, for tests and the diagnostics readout. */
export type { MobVisual };

/**
 * Namespace for pack health-bar keys, and the inverse parse.
 *
 * The key is `pack:<slot>:<generation>`. A bare `pack:<slot>` is no longer
 * enough because a slot is recycled when a mob dies, so two different mobs
 * will produce the same slot over one session — and the overlay pools sprites
 * by this key, so an under-specified key silently hands a dead mob's bar to its
 * replacement. The generation is what makes the key name a mob.
 */
const PACK_BAR_KEY_PREFIX = 'pack:';

/** The slot a bar key names, or null if the key is not a pack key. */
function parsePackBarKey(value: string | null | undefined): number | null {
  if (typeof value !== 'string' || !value.startsWith(PACK_BAR_KEY_PREFIX)) return null;
  const slot = value.slice(PACK_BAR_KEY_PREFIX.length).split(':', 1)[0];
  const index = Number(slot);
  return Number.isFinite(index) ? index : null;
}

/**
 * Composite key for a (slot, generation) pair.
 *
 * Exact under 2^53, which a 16-bit slot and a 16-bit generation always are — so
 * this is a genuine identity, not a hash that can collide.
 */
function slotKey(index: number, generation: number): number {
  return index * 0x10000 + generation;
}

/**
 * Map the server's wire mob state to an animation clip state. States the
 * authored clips may not contain (e.g. `casting`) fall back to `idle`; a mob
 * with no clip at all renders its bind pose, which is honest.
 */
function mobStateToAnimation(state: string): MobAnimationState {
  switch (state) {
    case 'idle': return 'idle';
    case 'wander':
    case 'chase':
    case 'return': return 'walk';
    case 'attack': return 'attack';
    case 'dead': return 'dead';
    default: return 'idle';
  }
}

/**
 * Owns the presentation of the server-authoritative mob population.
 *
 * Deliberately not an engine system: it has no `update(dt)` contract with the
 * world, no state writes, and no registration in the system corridor. The
 * director calls `present()` once per frame. A system that could be registered
 * and unregistered is a system whose lifetime somebody has to reason about, and
 * this one's lifetime is exactly "between the first and last pack snapshot".
 */
export class FrontierPackPresenter {
  private readonly scene: THREE.Object3D;
  private readonly entityRoot: THREE.Object3D;
  private readonly boxGeometry: THREE.BufferGeometry;
  private readonly baseColor: number;
  private readonly drawDistance: number;
  private readonly drawDistanceSq: number;
  private readonly animDistance: number;
  private readonly animDistanceSq: number;
  private readonly damageTintThreshold: number;

  private readonly interpolator = new PackSnapshotInterpolator();
  /**
   * The mesh cache, exposed read-only for tests and the F12 diagnostics hook.
   *
   * Public rather than private-with-a-getter because a test that has to reach
   * through a bracket-notation escape hatch to assert "the material was
   * disposed" is a test that will quietly stop testing anything when the
   * private name changes. The map is never mutated by a caller, and TypeScript
   * enforces that.
   */
  readonly visuals = new Map<number, MobVisual>();
  private readonly scratchColor = new THREE.Color();
  private readonly scratchDamage = new THREE.Color(0x6b0000);
  /** Reused by the per-build body measurement, so a spawn allocates nothing. */
  private readonly scratchSize = new THREE.Vector3();

  /**
   * Primitive-mob materials keyed by colour so mobs of the same archetype share
   * one `MeshPhongMaterial` instead of each allocating a new shader key. Without
   * this, every primitive fallback mob gets its own material object, burning the
   * `maxMaterials` render budget on duplicates.
   */
  private readonly primitiveMaterialCache = new Map<string, THREE.MeshPhongMaterial>();

  private sharedPrimitiveMaterial(color: number): THREE.MeshPhongMaterial {
    const key = color.toString(16);
    let material = this.primitiveMaterialCache.get(key);
    if (!material) {
      material = new THREE.MeshPhongMaterial({ color, flatShading: true });
      this.primitiveMaterialCache.set(key, material);
    }
    return material;
  }

  private lastPresentCount = 0;
  private lastReapedCount = 0;
  private totalSpawned = 0;
  private totalReaped = 0;
  private lastHitIndex: number | null = null;
  /**
   * Generation of the mob `lastHitIndex` refers to. Read back in
   * `getLastHitPoint` so a hit recorded before the slot was recycled cannot
   * resolve a position from whichever mob occupies the slot now.
   */
  private lastHitGeneration = 0;
  private lastHitAt = 0;
  /** Drives skeletal animation for authored-model mobs (CM-3). */
  private readonly mobRenderer: AnimatedMobRenderer;
  /** Last present clock (seconds), used to delta-step the mob mixers. */
  private lastPresentNow = 0;
  /**
   * Archetype ids this session has already reported as unknown.
   *
   * An id the client's own `PACK_ARCHETYPES_BY_ID` does not know lands in the
   * primitive fallback SILENTLY — no prefab name to complain about, so
   * `resolvePrefabMesh`'s report never fires — and the black-hole rule applies:
   * unknown input must stay observable. Once per id, not once per mob: a pack
   * has up to 256 slots and the same unknown id would otherwise print hundreds
   * of identical lines.
   */
  private readonly reportedUnknownArchetypes = new Set<string>();

  /** Reused per-frame so `reapMissing` does not allocate a Set/array every frame. */
  private readonly reapLiveKeysScratch = new Set<number>();
  private readonly reapDeleteScratch: number[] = [];
  /** Reused per-frame by `forEachBarTarget` — the health-bar overlay reads synchronously. */
  private readonly barTargetPosition: [number, number, number] = [0, 0, 0];
  private readonly barTargetScratch: PackHealthBarTarget = {
    visualEntityId: '',
    position: this.barTargetPosition,
    enemyType: 'default',
    visualScale: 1,
    level: undefined,
  };

  constructor(options: FrontierPackPresenterOptions) {
    this.scene = options.scene;
    this.entityRoot = options.entityRoot ?? this.scene;
    this.baseColor = options.baseColor ?? 0x8b3a3a;
    // 120, matching the docblock above and the server AOI. This read 160
    // while the option docblock said 120 — a field that lies, in the exact
    // shape this repo's doctrine names.
    this.drawDistance = options.drawDistance ?? 120;
    this.drawDistanceSq = this.drawDistance * this.drawDistance;
    this.animDistance = options.animDistance ?? 60;
    this.animDistanceSq = this.animDistance * this.animDistance;
    this.damageTintThreshold = options.damageTintThreshold ?? 0.35;
    this.boxGeometry = options.boxGeometry ?? new THREE.BoxGeometry(1, 1, 1);
    this.mobRenderer = new AnimatedMobRenderer({
      host: this.entityRoot,
      createInstance: createGltfInstance,
    });

    // The model registry, populated before the first body is built.
    //
    // `PrefabSystem`'s constructor already calls this, and it is first-wins and
    // idempotent, so in the normal boot path this is a no-op over ~60 map sets.
    // It is called here anyway because the presenter is the one consumer that
    // CANNOT reach the entity path: `resolvePrefabVisualSource` reads the same
    // registry, and if it were empty every pack mob would silently fall back to
    // the composite rig and re-report the very bug this module is fixing.
    // Relying on "some other system constructed first" is the wiring assumption
    // that has cost this repo four separate sessions.
    registerBuiltinModelAssets();

    // The geometry is shared and the presenter may outlive several packs, so
    // it is disposed in `dispose()` rather than left to the GC. Disposing a
    // BufferGeometry that meshes still reference is the one hard crash in
    // three.js, so the order in that method matters.
    this.boxGeometry.computeBoundingSphere();
  }

  /**
   * Feed a snapshot from the server.
   *
   * The interpolator drops out-of-order frames, so this is safe to call on
   * every frame the event fires without the presenter checking ticks itself.
   */
  pushSnapshot(snapshot: PackSnapshotPayload): void {
    this.interpolator.push(snapshot);
  }

  /**
   * Record that the local player's shot connected with a mob.
   *
   * WHY THE PRESENTER OWNS THIS AND NOT THE HUD
   * --------------------------------------------
   * A hit marker needs one thing the HUD does not have: the mob's world
   * position, to spawn an impact spark in the right place. That position lives
   * here, and re-deriving it in the HUD would mean a second copy of the
   * interpolation. So the presenter keeps the hit, and the HUD reads it.
   *
   * WHY THE GENERATION IS CHECKED AND DROPPED
   * -----------------------------------------
   * A shot takes a round trip. The mob can die during it, the server can free
   * its slot, and a new mob can take that slot before the confirmation lands.
   * `mobIndex` alone is therefore a reference to a SLOT, and a slot is not an
   * identity. A confirmation whose generation is not the one being drawn is
   * about a mob that no longer exists, and honouring it would put a spark and a
   * hit marker on a live, unrelated mob — damage feedback for a shot that hit
   * something else, or nothing.
   *
   * WHY `shotId` IS NOT TRACKED
   * ---------------------------
   * The server already drops a hit whose shooter is not this client, and the
   * `shotId` correlation is enforced on the wire. Tracking a set of live
   * shotIds here would mean a map that grows for the life of the session and a
   * cleanup policy for a case the server already handles. A late-arriving hit
   * for a mob that is still alive therefore still sparks — the worst outcome is
   * a spark on a mob the player genuinely did hit, just a few milliseconds late.
   *
   * Returns whether the hit was accepted, so a caller can suppress its own
   * crosshair flash for a hit that was dropped.
   */
  registerHit(mobIndex: number, mobGeneration: number, now: number): boolean {
    const visual = this.visuals.get(mobIndex);
    // Unknown slot, or a slot now holding a different mob: this confirmation is
    // stale. Drop it rather than guessing.
    if (!visual || visual.generation !== mobGeneration) return false;

    this.lastHitIndex = mobIndex;
    this.lastHitGeneration = mobGeneration;
    this.lastHitAt = now;
    return true;
  }

  /** The world position of the last confirmed hit, or null if there was none. */
  getLastHitPoint(): { x: number; y: number; z: number } | null {
    if (this.lastHitIndex === null) return null;
    const visual = this.visuals.get(this.lastHitIndex);
    if (!visual) return null;
    // The slot may have been recycled between the hit and this read. The hit is
    // about a mob that is gone, so there is no honest position to report.
    if (visual.generation !== this.lastHitGeneration) return null;
    // Copied, not aliased. The mesh moves every frame, so returning
    // `mesh.position` would hand the caller a vector that mutates underneath
    // it — an impact effect spawned from it would drift.
    return { ...visual.mesh.position };
  }

  /** True if a hit was confirmed within `windowMs`. Drives the hit marker. */
  wasHitRecently(now: number, windowMs = 150): boolean {
    return this.lastHitIndex !== null && now - this.lastHitAt <= windowMs;
  }

  /** Drop the hit record, so a stale one cannot light the crosshair. */
  clearHit(): void {
    this.lastHitIndex = null;
  }

  /**
   * Draw the current interpolated frame.
   *
   * `camera` and `now` are parameters rather than constructor state so the
   * presenter can be driven by a test with a fake camera and a synthetic clock,
   * which is the only way to test interpolation without a renderer.
   *
   * `players` is used only for a cheap facing hint: a mob turns toward the
   * nearest player even in its interpolated idle state, so it does not look
   * frozen between server frames. That is a purely visual nudge clamped to the
   * mob's own interpolated yaw — it cannot make a mob appear anywhere it is
   * not.
   */
  present(camera: THREE.Camera, now: number, players: FrontierPackPlayerView[] = []): InterpolatedMob[] {
    const mobs = this.interpolator.sample(now);
    this.lastPresentCount = mobs.length;

    for (const mob of mobs) {
      const visual = this.ensureVisual(mob);
 const archetype = PACK_ARCHETYPES_BY_ID.get(mob.archetypeId);

      // Rebuild the body if we drew a procedural stand-in and the authored
      // model has now loaded.
      if (visual.isModelFallback && visual.assetKey && isAuthoredModelBody(visual.assetKey)) {
        this.buildVisual(visual, mob, archetype);
      }

      visual.mesh.position.set(mob.position.x, mob.position.y, mob.position.z);
      visual.mesh.rotation.y = this.resolveFacing(mob, players);

// Size is set ONCE, when the body is built.
      //
      // It used to be written on every present, which is what made it easy to
      // leave in place after mobs became prefab groups: a prefab body is already
      // scaled to the target height by `resolvePrefabMesh`, so re-applying
      // `halfExtents * 2` here would squash it to the collider's dimensions on
      // the first frame — a correctly sized body instantly halved. A single-frame
      // write is enough to make every mob the wrong size.

      // Must come BEFORE `lastHealth` is advanced: `applyDamageTint` early-returns
      // when health is unchanged, so writing `lastHealth` first makes the tint
      // unreachable for every mob after the first frame. Removing this call was a
      // silent regression — the mob simply stopped taking damage colour, and the
      // test that should have caught it compared full health against full health.
      // Authored skinned mobs share their material with every mob of the same
      // archetype, so the per-part damage tint (which mutates material.color)
      // would cross-talk between them. Composite and primitive bodies own their
      // materials, so they keep the tint; animated mobs render in authored colours.
      if (!visual.animated) this.applyDamageTint(visual, mob, archetype);
      visual.lastHealth = mob.health;
      // Beside the health, not instead of a separate lookup: the level is a
      // property of the same frame's record, and the interpolator has already
      // carried it forward across the frames where `lv` was legitimately absent.
      visual.level = mob.level;

      // Visibility is the LOD. Beyond the draw distance a mob is hidden rather
      // than culled by the engine's frustum test, because a mob at 200 m still
      // belongs to the simulation and must be drawn again the moment the
      // player turns around.
      const distanceSq = camera.position.distanceToSquared(visual.mesh.position);
      visual.mesh.visible = distanceSq <= this.drawDistanceSq;

      // CM-1 mid tier (60 m): still drawn and interpolated, but the pose is
      // frozen and the body stops casting shadows. `castShadow` is read by
      // the shadow pass against the LIGHT's frustum, so a far mob otherwise
      // pays a shadow-map submission for pixels nobody can resolve.
      const animate = distanceSq <= this.animDistanceSq;
      if (visual.shadowCasting !== animate) {
        visual.shadowCasting = animate;
        for (const part of visual.parts) part.castShadow = animate;
      }

      // AFTER the distance check, so a mob beyond the draw distance costs
      // nothing. It is `visible = false`, not absent, so the first frame it comes
      // back on has to be able to animate from wherever the clock is now —
      // driving it while hidden would leave it frozen at a stale phase for a
      // frame on re-entry. The same applies inside the pause tier:
      // lastPosition/lastTime keep advancing while the pose is frozen, so
      // re-entry speed is measured over one frame, not over the whole pause.
      if (visual.mesh.visible) {
        if (visual.animated) {
          // Authored skinned mobs are driven by the renderer's mixer, not by
          // procedural per-part motion. Map the wire state to an animation clip.
          this.mobRenderer.setState(mob.index, mobStateToAnimation(mob.state), now / 1000);
        } else if (animate) {
          applyMotion(visual.motionParts, now);

          // Walk cycle animation for leg parts
          const lastPos = visual.lastPosition;
          if (lastPos) {
            const dx = mob.position.x - lastPos.x;
            const dz = mob.position.z - lastPos.z;
            const dist = Math.hypot(dx, dz);
            const dt = now / 1000 - (visual.lastTime ?? now / 1000);
            const speed = dt > 0 ? dist / dt : 0;
            const maxSpeed = 6; // Approximate max mob speed in m/s
            visual.walkPhase = (visual.walkPhase ?? 0) + dt * Math.max(0.1, speed / maxSpeed) * 4.5;
            applyWalkAnimation(visual.legParts, visual.walkPhase, speed, maxSpeed);
          }
        }
        visual.lastPosition = { x: mob.position.x, z: mob.position.z };
        visual.lastTime = now / 1000;
      }
    }

    // Step every animated mob's mixer one frame. `lastPresentNow` guards the
    // first frame (no delta yet) and gaps between presents.
    const nowSec = now / 1000;
    const dt = this.lastPresentNow > 0 ? nowSec - this.lastPresentNow : 0;
    if (dt > 0) this.mobRenderer.update(dt);
    this.lastPresentNow = nowSec;

    // Keyed on the interpolator's LIVE SET, never on the frame just sampled.
    //
    // `h` is only sent when health changed, so a delta carries a subset of the
    // pack by design. Reaping against that frame deleted healthy mobs out from
    // under the player on every partial update — mobs flickering out of
    // existence mid-fight. Membership is pruned only by a full snapshot, and
    // that is what decides a mesh's life.
    this.reapMissing();
    return mobs;
  }

  /**
   * Turn the mesh toward whoever is nearest.
   *
   * The interpolated yaw is the starting point, not the answer: between two
   * 20 Hz snapshots a chasing mob's server yaw is up to 50 ms stale, and a mob
   * visibly facing where its target *was* is one of the small tells that gives
   * away a 20 Hz channel. Blending toward the true bearing fixes it without
   * ever exceeding it.
   */
  private resolveFacing(mob: InterpolatedMob, players: FrontierPackPlayerView[]): number {
    // `attack` counts as engaged, not only `chase`.
    //
    // A mob winding up a swing is planted and facing its victim — the server
    // keeps it turned toward the target for the whole windup. Testing
    // `state !== 'chase'` alone therefore froze a swinging mob at whatever yaw
    // the interpolated channel last carried, so the mob appeared to look away
    // from the player for the entire tell. The tell is the one moment the
    // player is watching the mob's facing most closely, so this was the worst
    // possible moment to drop it.
    //
    // `casting` is in the set for the identical reason: a mob winding up a
    // SKILL is planted by the same integration branch, and the lunge's tell is
    // the moment the player decides whether to back away or finish the mob off.
    if ((mob.state !== 'chase' && mob.state !== 'attack' && mob.state !== 'casting') || players.length === 0) return mob.yaw;

    let nearest: FrontierPackPlayerView | null = null;
    let nearestDistanceSq = Infinity;
    for (const player of players) {
      if (player.dead) continue;
      const dx = player.position.x - mob.position.x;
      const dz = player.position.z - mob.position.z;
      const distanceSq = dx * dx + dz * dz;
      if (distanceSq >= nearestDistanceSq) continue;
      nearestDistanceSq = distanceSq;
      nearest = player;
    }
    if (!nearest) return mob.yaw;

    const targetYaw = Math.atan2(
      -(nearest.position.x - mob.position.x),
      -(nearest.position.z - mob.position.z),
    );
    // Take the short way round. Blending 179° to -179° the long way spins the
    // mesh the full circle for one frame.
    let delta = (targetYaw - mob.yaw) % (Math.PI * 2);
    if (delta > Math.PI) delta -= Math.PI * 2;
    if (delta < -Math.PI) delta += Math.PI * 2;
    return mob.yaw + delta * 0.5;
  }

  /**
   * Shift a mob's colour as its health falls.
   *
   * A DARKEN toward red, per part, never a colour replace. This is the direct
   * consequence of mobs becoming composite: replacing `material.color` would
   * repaint a seven-part body in one flat hue and destroy exactly the detail the
   * prefab work added — the pale eyes, the coloured orb, the darker torso.
   *
   * At full health every part is multiplied by 1.0, i.e. untouched, so a healthy
   * mob renders in its authored colours. That is the property worth stating: this
   * function is a no-op at full health, by construction rather than by a branch.
   *
   * Only on change, because writing material colours is not free and doing it
   * sixty times a second for a mob whose health did not move is exactly the kind
   * of cost that hides in a frame budget.
   */
  private applyDamageTint(
    visual: MobVisual,
    mob: InterpolatedMob,
    archetype: PackMobArchetype | undefined,
  ): void {
    if (mob.health === visual.lastHealth) return;
    if (!archetype) return;

    const maxHealth = archetype.maxHealth;
    if (maxHealth <= 0) return;

    const fraction = Math.max(0, Math.min(1, mob.health / maxHealth));
    // 1.0 = untouched, 0.0 = fully red. Above the threshold this is exactly 1.
    const damage = fraction >= this.damageTintThreshold
      ? 0
      : 1 - fraction / this.damageTintThreshold;

    if (damage <= 0) {
      // Restoring is not optional. Without it a mob that healed back to full would
      // stay red for the rest of its life, because the only branch that ran was
      // the one that darkens.
      for (let i = 0; i < visual.parts.length; i += 1) {
        this.scratchColor.copy(visual.tintBase[i]);
        (visual.parts[i].material as THREE.MeshPhongMaterial).color.copy(this.scratchColor);
      }
      return;
    }

    this.scratchDamage.setHex(0x6b0000);
    for (let i = 0; i < visual.parts.length; i += 1) {
      this.scratchColor.copy(visual.tintBase[i]).lerp(this.scratchDamage, damage);
      (visual.parts[i].material as THREE.MeshPhongMaterial).color.copy(this.scratchColor);
    }
  }

  private ensureVisual(mob: InterpolatedMob): MobVisual {
    const existing = this.visuals.get(mob.index);
    if (existing) {
      // Read the INCOMING archetype before overwriting anything.
      //
      // Assigning `existing.archetypeId = mob.archetypeId` first and comparing
      // afterwards compares the new value with itself, so the body never rebuilt
      // on a slot that changed archetype — a Crownspire Elite drawn as a grunt for
      // the rest of its life, with the snapshot saying one thing and the scene
      // graph saying another. Two tests caught this and neither could tell a lazy
      // comparison from a correct one by reading it.
      const incomingArchetype = PACK_ARCHETYPES_BY_ID.get(mob.archetypeId);
      const archetypeChanged = existing.archetypeId !== mob.archetypeId;

      // A slot that changed generation is a DIFFERENT mob. The mesh is reused —
      // the slot is the key and there is only ever one mob per slot — but it has
      // to be reset, because the previous occupant's health and tint would
      // otherwise be painted onto the new one, and the caller has already
      // resolved the archetype from the new mob's own record.
      if (existing.generation !== mob.generation) {
        existing.mesh.scale.setScalar(1);
        existing.archetypeId = mob.archetypeId;
        existing.generation = mob.generation;
        existing.barKey = `${PACK_BAR_KEY_PREFIX}${mob.index}:${mob.generation}`;
        existing.lastHealth = mob.health;
        existing.mesh.userData.mobGeneration = mob.generation;
        if (archetypeChanged) {
          // Rebuild BEFORE re-capturing the tint bases: `buildVisual` swaps the
          // body, and capturing first would record the outgoing mob's colours as
          // this mob's baseline — a mob that spawns pre-wounded, permanently.
          this.buildVisual(existing, mob, incomingArchetype);
        } else {
          this.captureTintBases(existing);
        }
      } else if (archetypeChanged) {
        // An archetype cannot change for a live mob, so this is defensive only —
        // but a mob that swapped archetype with its body still sized from the
        // old one would render at the wrong size, and that is a visible glitch
        // rather than a subtle one.
        existing.mesh.scale.setScalar(1);
        this.buildVisual(existing, mob, incomingArchetype);
      }
      existing.mesh.visible = true;
      return existing;
    }

    const archetype = PACK_ARCHETYPES_BY_ID.get(mob.archetypeId);
    const visual: MobVisual = {
      // Placeholder until `buildVisual` replaces it. A Group so that a mob's type
      // never changes shape under a consumer mid-frame.
      mesh: new THREE.Group(),
      parts: [],
      tintBase: [],
      motionParts: [],
      legParts: [],
      generation: mob.generation,
      barKey: `${PACK_BAR_KEY_PREFIX}${mob.index}:${mob.generation}`,
      archetypeId: mob.archetypeId,
      assetKey: undefined,
      isModelFallback: false,
      animated: false,
      lastHealth: mob.health,
      level: mob.level,
      // Zero until `buildVisual` measures it. `getPackMobHeight` treats a
      // non-positive height as "not measured yet" and falls back rather than
      // anchoring a bar at the mob's own feet.
      bodyHeight: 0,
      lastPosition: undefined,
      lastTime: undefined,
      walkPhase: undefined,
      shadowCasting: true,
    };
    this.visuals.set(mob.index, visual);
    this.buildVisual(visual, mob, archetype);
    this.totalSpawned += 1;
    return visual;
  }

  private buildVisual(
    visual: MobVisual,
    mob: InterpolatedMob,
    archetype: PackMobArchetype | undefined,
  ): void {
    // Detach and release the previous body before building the next one. Without
    // this a slot recycled across archetypes grows a body per occupant, and a
    // frontier session recycles slots constantly.
    this.releaseBody(visual);
    if (visual.animated) {
      // A recycled slot is a different mob now; release the old mixer so it is
      // not left driving a body that is about to be replaced.
      this.mobRenderer.despawn(mob.index);
      visual.animated = false;
    }

    const prefabName = archetype?.visualPrefab ?? null;
    // The collider height, so the drawn body and the body the server simulates
    // are the same size. Passing it in is what makes the tier ordering survive
    // the prefab bodies; a mob drawn at a size unrelated to its own collider
    // reads as a lie about where its hitbox is.
    const targetHeight = (archetype?.halfExtents.y ?? 0.9) * 2;
    let body: THREE.Object3D | null = null;
    let assetKey: string | undefined;
    if (prefabName) {
      const catalogue = BUILTIN_PREFABS as unknown as Record<string, { assetKey?: string } | undefined>;
      const prefab = catalogue[prefabName];
      assetKey = prefab?.assetKey;
      body = resolvePrefabMesh(prefabName, targetHeight);
    }
    visual.assetKey = assetKey;
    if (assetKey && body && !isAuthoredModelBody(assetKey)) {
      visual.isModelFallback = true;
    } else {
      visual.isModelFallback = false;
    }

    if (!body) {
      // Documented fallback: `visualPrefab: null` means "this mob is intentionally
      // a primitive". An unresolvable NAME also lands here, but that path has
      // already reported itself in `resolvePrefabMesh`.
      const halfExtents = archetype?.halfExtents ?? { x: 0.5, y: 0.9, z: 0.5 };
      if (!archetype) {
        this.reportUnknownArchetype(mob.archetypeId);
      }
      const mesh = new THREE.Mesh(
        this.boxGeometry,
        this.sharedPrimitiveMaterial(archetype?.renderData.color ?? this.baseColor),
      );
      mesh.scale.set(halfExtents.x * 2, halfExtents.y * 2, halfExtents.z * 2);
      // SEAT THE BOX ON ITS FEET — the unit box is CENTRED on its own origin, so
      // scaled it spans -halfExtents.y … +halfExtents.y. `present()` writes the
      // ROOT's position from the snapshot, and the snapshot's y IS the mob's feet
      // (the server seats every mob on the walkable surface), so a centred box at
      // that position puts exactly half the mob under the floor: "stuck halfway
      // in the floor". The prefab path lifts itself the same way
      // (`resolvePrefabMesh` puts `-bounds.min.y` on the inner motion group) and
      // for the same reason: any offset on the root is erased by the next
      // `visual.mesh.position.set(...)`.
      //
      // On the INNER mesh, not the root, and it is scale-free by construction:
      // the lift is `halfExtents.y` in the root's frame and the box's own half
      // height below it is `halfExtents.y` in the same frame, so the bottom
      // lands at the root's origin whatever the root's scale later becomes.
      mesh.position.y = halfExtents.y;
      const root = new THREE.Group();
      root.add(mesh);
      body = root;
    }

    // Both kinds of body carry these, so the flag goes on the root AND every part.
    // The physgun raycast tests meshes, not groups: marking only the group would
    // leave all seven parts of a prefab mob grabbable, which is the bug the flag
    // exists to prevent — it was just invisible while a mob was one box.
    body.userData.isFrontierPackMob = true;
    body.userData.mobIndex = mob.index;
    // The generation rides along so anything downstream that reads userData can
    // tell which mob is in this slot rather than only which slot is occupied.
    body.userData.mobGeneration = mob.generation;
    for (const part of compositeMeshes(body)) {
      part.userData.isFrontierPackMob = true;
      part.userData.mobIndex = mob.index;
      part.userData.mobGeneration = mob.generation;
    }

    this.entityRoot.add(body);
    visual.mesh = body;
    // Authored skinned models are driven by the mob renderer's AnimationMixer;
    // composite and primitive bodies keep their procedural motion. `adopt` takes
    // over the mixer without touching the scene graph — the presenter owns
    // placement, visibility and lifetime.
    if (visual.assetKey && isAuthoredModelBody(visual.assetKey)) {
      this.mobRenderer.adopt(mob.index, body);
      visual.animated = true;
    }
    visual.parts = compositeMeshes(body);
    this.captureTintBases(visual);
    this.captureMotionParts(visual);
    // After the body is in the graph, so the box is measured in world space with
    // the root's scale applied. One measurement per build, not per frame.
    visual.bodyHeight = new THREE.Box3().setFromObject(body).getSize(this.scratchSize).y;
  }

  /**
   * Report a snapshot carrying an archetype id this client has no data for.
   *
   * The failure this reports is a CONTRACT drift, not a rendering problem: the
   * wire delivered an id that `PACK_ARCHETYPES_BY_ID` does not contain, which
   * means the server's and this client's shared-contracts copies disagree.
   * The mob still draws — as the default-sized primitive — which is exactly
   * why the report is needed: an unexplained box among prefab-bodied mobs is
   * indistinguishable from a deliberate primitive without it.
   */
  private reportUnknownArchetype(archetypeId: string): void {
    if (this.reportedUnknownArchetypes.has(archetypeId)) return;
    this.reportedUnknownArchetypes.add(archetypeId);
    getEngineLogger().error('FrontierPackPresenter', `snapshot carries archetype id "${archetypeId}", which is not in `
      + 'PACK_ARCHETYPES_BY_ID. Drawing the primitive fallback. This usually means the '
      + 'server and this client disagree about the shared-contracts version — rebuild '
      + 'packages/shared-contracts.', );
  }

  /**
   * Record which parts move, so the per-frame pass touches only those.
   *
   * Built here, next to `captureTintBases`, because both are "read the authored
   * body once and remember it" — and because both MUST be re-run whenever the
   * body is rebuilt. A recycled slot that kept the previous occupant's motion
   * list would animate a new mob's parts along the old mob's phase, which is
   * invisible as a bug and permanent as a body.
   */
  private captureMotionParts(visual: MobVisual): void {
    const motionOut: AnimatedPart[] = [];
    const legOut: AnimatedPart[] = [];
    const legThreshold = visual.bodyHeight * 0.4; // Parts below 40% of body height are legs
    for (const part of visual.parts) {
      const animation = part.userData?.compositeAnimation as string | undefined;
      const base = part.userData?.basePosition as THREE.Vector3 | undefined;
      // No base means the part was not built by `buildCompositeObject`, so there
      // is nothing to return to and animating it would accumulate.
      if (!base) continue;
      if (animation === 'wiggle' || animation === 'float') {
        motionOut.push({ mesh: part, baseX: base.x, baseY: base.y, baseZ: base.z, kind: animation });
      }
      // Identify leg parts by low Y position (below body center)
      if (base.y < legThreshold) {
        legOut.push({ mesh: part, baseX: base.x, baseY: base.y, baseZ: base.z, kind: 'none' });
      }
    }
    visual.motionParts = motionOut;
    visual.legParts = legOut;
  }

  /**
 * Record each part's authored colour, so the damage tint darkens toward red
 * instead of replacing it.
 *
 * Must be re-run whenever the body is rebuilt: the previous occupant's bases
 * would otherwise become this mob's baseline.
 *
 * Casts to `MeshPhongMaterial` because `THREE.Material` has no `color`. The cast
 * is a READ of `.color`, which every material three.js offers has — so it holds
 * for the `MeshLambertMaterial` the tropical models use as well as for the
 * `MeshPhongMaterial` the composite rig and the primitive fallback build. Do not
 * "fix" this by writing `MeshLambertMaterial`: the two kinds of body in this
 * file each build a different one.
 */
private captureTintBases(visual: MobVisual): void {
    visual.tintBase = visual.parts.map((part) => {
      const material = part.material as THREE.MeshPhongMaterial;
      return material.color.clone();
    });
  }

  /** Remove a body from the scene and release the memory it owned. */
  private releaseBody(visual: MobVisual): void {
    if (visual.mesh.parent) this.scene.remove(visual.mesh);
    for (const part of visual.parts) {
      // Materials authored with the model are cache-owned (sharedAssetInstance)
      // and outlive every mob that wears them — disposing one repaints every
      // mob of that archetype. Only per-mob materials (procedural templates,
      // primitive fallbacks) are this mob's to dispose.
      if (part.userData.sharedAssetInstance) continue;
      const material = part.material;
      if (Array.isArray(material)) {
        // Not reachable today — no material here is multi-indexed. Handled rather
        // than asserted, because the day one becomes multi-material this silently
        // leaks instead of throwing.
        for (const entry of material) entry.dispose();
      } else {
        material.dispose();
      }
    }
    visual.parts = [];
    visual.tintBase = [];
    visual.motionParts = [];
    visual.legParts = [];
    visual.lastPosition = undefined;
    visual.walkPhase = undefined;
  }

  /**
   * Hide and release mobs the server no longer lists.
   *
   * The mesh is removed from the scene but its material is disposed, because a
   * material leak here is one per mob death and a long frontier session has
   * hundreds of those. The geometry is shared and must NOT be disposed here.
   *
   * Only a *full* snapshot can authorise a reap, and the interpolator only
   * reconciles membership on a full one — so a delta that happens to omit a
   * mob (because its health was unchanged) cannot delete it. That is the whole
   * reason membership is not reconciled on every frame.
   */
  private reapMissing(): void {
    const liveCount = this.interpolator.getLiveCount();
    if (liveCount === 0 && this.visuals.size === 0) return;

    // Slot + generation, matching `ensureVisual`. A slot that changed generation
    // is a different mob, and re-using the dead one's mesh for it would leave the
    // old material and health on screen for a frame the overlay is already
    // reading as the new mob.
    //
    // Scratch buffers are reused across frames: this runs every render frame and
    // must not allocate per call in a dense multiplayer frontier.
    const liveKeys = this.reapLiveKeysScratch;
    liveKeys.clear();
    this.interpolator.forEachLive((mob) => {
      liveKeys.add(slotKey(mob.index, mob.generation));
    });

    const toDelete = this.reapDeleteScratch;
    toDelete.length = 0;
    for (const [index, visual] of this.visuals) {
      if (liveKeys.has(slotKey(index, visual.generation))) continue;
      toDelete.push(index);
    }

    let reaped = 0;
    for (let i = 0; i < toDelete.length; i += 1) {
      const index = toDelete[i];
      const visual = this.visuals.get(index);
      if (!visual) continue;
      this.mobRenderer.despawn(index);
      this.releaseBody(visual);
      this.visuals.delete(index);
      reaped += 1;
    }

    this.lastReapedCount = reaped;
    if (reaped > 0) this.totalReaped += reaped;
  }

  /** How many mob meshes currently exist. Reaped mobs are removed, not hidden. */
  getVisualCount(): number {
    return this.visuals.size;
  }

  /**
   * Walk the live pack for the health-bar overlay.
   *
   * Reads the visual cache rather than the interpolator, deliberately. The bar
   * needs the position the player is LOOKING at — the interpolated, present
   * one — and the interpolator's buffer is a tick behind by design. A bar
   * anchored to a stale position detaches from its mob by a visible gap at
   * close range, which reads as the bar belonging to something else.
   *
   * `visualEntityId` is namespaced `pack:<index>:<generation>` so a pack mob can
   * never collide with a local dummy's id in the shared slot pool. Two mobs with
   * the same key would silently share one bar and flick between them — and
   * because a slot is recycled, "the same index" is exactly how a mob that has
   * already died gets its bar handed to its replacement. The generation is what
   * makes the key identify a mob rather than a slot.
   */
  forEachBarTarget(
    visit: (target: PackHealthBarTarget, ratio: number) => void,
  ): void {
    const scratch = this.barTargetScratch as { visualEntityId?: string | null; position: readonly [number, number, number]; enemyType: 'default' | 'flyingMask'; visualScale?: number; level?: number };
    const pos = this.barTargetPosition;
    for (const [index, visual] of this.visuals) {
      if (!visual.mesh.visible) continue;
      const archetype = PACK_ARCHETYPES_BY_ID.get(visual.archetypeId);
      if (!archetype || archetype.maxHealth <= 0) continue;

      // The visitor reads synchronously and never stores the target, so one
      // scratch object per frame avoids an allocation per visible mob.
      scratch.visualEntityId = visual.barKey;
      pos[0] = visual.mesh.position.x;
      pos[1] = visual.mesh.position.y;
      pos[2] = visual.mesh.position.z;
      // Bars scale with the body. From the measured body height rather than
      // the root's scale: a model is drawn at its authored size with a scale
      // of 1, so `scale.y` would make every model mob a 1x bar on a body that
      // is not 1 m tall. See `MobVisual.bodyHeight`.
      scratch.visualScale = visual.bodyHeight;
      scratch.level = visual.level;
      visit(scratch, visual.lastHealth / archetype.maxHealth);
    }
  }

  /**
   * Body height for a pack mob's bar anchor.
   *
   * From the DRAWN body, not a constant and not the archetype's collider. A
   * 0.9 m grunt and a 1.5 m elite need different anchors, and a bar pinned to a
   * single height floats above one of them and sits inside the other — which is
   * the same failure as one anchored to a collider the body no longer matches:
   * `pack_elite`'s model is 1.39 m against a 3.0 m collider, and the archetype
   * figure put the bar 1.6 m above its head.
   */
  getPackMobHeight(target: PackHealthBarTarget): number {
    const index = parsePackBarKey(target.visualEntityId);
    if (index === null) return 1.8;
    // A key for a generation this presenter no longer draws is stale by
    // definition; fall back rather than resolve the height of the mob that
    // happens to hold the slot now.
    const visual = this.visuals.get(index);
    if (!visual) return 1.8;
    return visual.bodyHeight > 0.01 ? visual.bodyHeight : 1.8;
  }

  /**
   * How many mobs the interpolator currently believes are alive.
   *
   * Separate from `getVisualCount()` on purpose: the two diverge exactly when
   * something is wrong in a way worth naming. Equal means the pipeline is
   * healthy. Live-but-zero visuals means snapshots arrive and the meshes are
   * not being created. Zero live with a rising snapshot count means the server
   * is sending empty packs.
   */
  getInterpolatedLiveCount(): number {
    return this.interpolator.getLiveCount();
  }

  /** Snapshots currently buffered, for the frame-age readout. */
  getBufferedSnapshotCount(): number {
    return this.interpolator.getBufferedCount();
  }

  getDiagnostics(): Record<string, unknown> {
    return {
      visualCount: this.visuals.size,
      lastPresentCount: this.lastPresentCount,
      lastReapedCount: this.lastReapedCount,
      totalSpawned: this.totalSpawned,
      totalReaped: this.totalReaped,
      drawDistance: this.drawDistance,
      animDistance: this.animDistance,
      // The number to watch: if it climbs without `totalSpawned` climbing too,
      // something is leaking a mesh per frame.
      visualReapBalance: this.totalSpawned - this.totalReaped,
    };
  }

  /**
   * Tear down every mesh and the shared geometry.
   *
   * Order matters: materials and meshes first, geometry last. Disposing the
   * shared geometry while a mesh still references it is the crash.
   *
   * A prefab mob is seven meshes with seven materials, so this goes through
   * `releaseBody` rather than touching `visual.mesh.material` — which on a
   * `THREE.Group` is `undefined`, and would have thrown here on the first mob
   * reap of a session. That is the failure mode a type change can introduce
   * without any test noticing, because `dispose()` is usually called at
   * teardown, after the suite has stopped watching.
   */
  dispose(): void {
    this.mobRenderer.dispose();
    for (const visual of this.visuals.values()) {
      this.releaseBody(visual);
    }
    this.visuals.clear();
    this.interpolator.reset();
    this.boxGeometry.dispose();
  }
}

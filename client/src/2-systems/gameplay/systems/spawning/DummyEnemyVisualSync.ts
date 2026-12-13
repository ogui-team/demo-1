/**
 * Per-frame visual synchronisation for dummy enemies.
 *
 * Extracted from DummyEnemySystem.update(), which had grown a ~90-line tail of
 * pure presentation work inline with the simulation. Nothing here decides
 * gameplay: it reads the authoritative kernel buffer and pushes the result to
 * the ECS transform, the Three.js mesh, the physics body, and the procedural
 * arm pivots.
 *
 * WHY THE DIRECT MESH WRITE IS STILL MANDATORY
 * --------------------------------------------
 * The `onEntityUpdated` -> `updateMeshForEntity` bridge IS live now: the tick
 * driver was restored, `EntityManager` is registered with the
 * `EngineController`, and the bridge fires for every entity every frame. The
 * version of this comment that said the bridge "never fires" described a
 * dormancy that no longer exists, and a docblock describing a dormancy that has
 * been fixed is the "field that lies" shape — it stops being read and starts
 * being believed.
 *
 * So the question is no longer "is the bridge alive" but "who owns the mob's
 * rendered transform", and the answer is BOTH, for different fields:
 *
 *   THE BRIDGE owns the ECS-level transform. It reads `entity.getTransform()`
 *   and writes the mesh's position, rotation and scale. That is the right
 *   owner for a mob that is moved through the entity, and it is what keeps a
 *   mob's ECS state and its body in agreement.
 *
 *   THIS SYNCHRONISER owns the PRESENTATION of the body, and it cannot be
 *   expressed as an Euler. It writes the mesh's QUATERNION, because the
 *   rendered orientation is a composition: the authoritative yaw, the
 *   cornering lean, and the terrain alignment, in that order. The bridge
 *   writes `mesh.rotation.set(x, y, z)` — a plain Euler with no lean and no
 *   slope alignment — and three.js keeps `rotation` and `quaternion` in sync,
 *   so a bridge write after this one would flatten the lean and tilt the mob
 *   back to the world's axes.
 *
 * The ORDER is what makes the two owners safe, and it is structural rather
 * than incidental: `EngineController.update()` ticks its always-active systems
 * (`entityManager` among them) BEFORE its auxiliary systems, and
 * `dummyEnemySystem` is an auxiliary system. So within one frame the bridge
 * writes first and this synchroniser writes second, and the composition is the
 * last word. Reverse that order and every mob's lean and terrain alignment
 * would be silently discarded — a correct implementation of each half, in the
 * wrong order, producing a mob that walks without leaning.
 *
 * The two writes AGREE on position: both read the same kernel row, and this
 * synchroniser pushes it into the ECS transform with `setTransform()` before
 * the bridge's next frame reads it. The redundancy is deliberate: the direct
 * write is what makes the mob's body correct THIS frame, rather than one
 * frame later.
 *
 * `EntityRenderer.update()` cannot cover this either: it only syncs meshes
 * flagged `isFallbackMesh`, and enemy bodies are real prefab meshes. That is
 * why `visualMesh` is resolved once at spawn and reused here.
 */

import * as THREE from 'three';
import { time as engineTime } from '@engine/0-foundation/foundation/EngineGlobals';
import type { SimulationKernel } from '@engine/1-kernel/core/public-api';
import { composeAlignedOrientation } from '@engine/2-systems/graphics/TerrainAlignment';
import { LeanBank } from '../feel/LeanBank';
import { poiseProfileFor } from '../feel/PoiseTaxonomy';
// Type-only imports of the shapes this synchroniser drives; the pose constants
// come from their own module, so the synchroniser no longer imports the system
// it mirrors.
import type { DummyEnemy, DummyPhysicsSystemAdapter } from './DummyEnemyTypes';
import {
  ATTACK_IDLE,
  ATTACK_WIND_UP,
  ATTACK_IMPACT,
  ATTACK_RECOVERY,
  ATTACK_WIND_UP_SECONDS,
  ATTACK_IMPACT_SECONDS,
  ATTACK_RECOVERY_SECONDS,
  CAST_IDLE,
  CAST_WIND_UP,
  CAST_IMPACT,
  CAST_RECOVERY,
  CAST_WIND_UP_SECONDS,
  CAST_RECOVERY_SECONDS,
} from './DummyEnemyConstants';

/** Arm-pivot pose constants for the procedural "reaching toward the player" walk cycle. */
const ARM_REACH_POSE = -Math.PI * 0.75;
const ARM_SWING_AMPLITUDE = 0.18;
const ARM_SWING_HZ = 3.5;

/**
 * Arms at rest: hanging down the sides.
 *
 * A rotation of zero is the pose the prefab would have if it were built standing
 * at attention, and it is what separates a sleeping pack from a hunting one at
 * the distance where detail stops reading — which is the only distance at which
 * this distinction is worth anything.
 */
const ARM_REST_POSE = 0;

/**
 * Seconds to raise or lower the arms.
 *
 * Deliberately slow. The tell only works if the player can see it happen: a mob
 * whose arms snap up reads as having been in that pose all along, which is
 * exactly the state this feature exists to eliminate. A third of a second is
 * long enough to catch peripherally, short enough that a mob that has already
 * closed to melee range is not visibly late.
 */
const ARM_POSE_LERP_SECONDS = 0.33;

// ── Walk cycle ───────────────────────────────────────────────────────────────

/**
 * Stride frequency in Hz.
 *
 * Below the player's 8, deliberately. These mobs SHAMBLE, and the frequency is most
 * of what says so: the same amplitude at 8 Hz reads as a jog, and at 8 Hz the feet
 * would also be leaving the ground. A zombie that hurries stops being a zombie.
 */
const LEG_SWING_HZ = 4.4;

/**
 * Peak hip rotation, radians. Under half of the player's 0.7.
 *
 * These are BOX legs on a BOX body, so a hip angle is very visible: at the
 * player's amplitude the knee clips through the waist and the stride reads as a
 * broken rig rather than a long one.
 */
const LEG_SWING_AMPLITUDE = 0.34;

/** Speed at which the stride is at full amplitude, m/s. A shambling walk. */
const LEG_SPEED_NORMALIZER = 2.6;

/**
 * Ceiling on the measured planar speed, m/s.
 *
 * The speed is a finite difference of the authoritative buffer divided by the FRAME
 * delta — and the authoritative position only changes on frames the mob is actually
 * integrated on. A `reduced` spatial tier integrates once every
 * `REDUCED_TICK_INTERVAL` (0.2 s), so on that one frame a 0.2 s step is divided by
 * one 16 ms frame and reports roughly 12× the real speed. The stride cannot show
 * that (it clamps), but the reset path cannot un-show it: an inflated value takes
 * proportionally longer to decay, so a distant mob's legs would keep walking long
 * after its tier went active.
 *
 * Six m/s is faster than any mob in the roster, so clamping costs nothing that was
 * real and removes a whole class of measurement artefact.
 */
const LEG_SPEED_MAX = 6;

/**
 * Window over which planar speed is averaged, seconds.
 *
 * WHY A WINDOW AND NOT A SMOOTHED PER-FRAME READING
 * -------------------------------------------------
 * The horde's positions arrive by NETWORK SNAPSHOT, which steps rather than glides.
 * Per-frame differencing of a staircase gives two artefacts at once:
 *
 *   THE LANDING FRAME OVER-ESTIMATES. One snapshot carries the whole interval's
 *   movement, but dividing it by a single frame's delta multiplies the true speed by
 *   the number of frames per snapshot. Measured across five mobs this read 0.471,
 *   1.098, 1.255, 2.196 and 2.306 m/s for mobs walking at a constant shamble.
 *
 *   THE FRAMES BETWEEN SEE NOTHING. Eleven of every twelve frames report zero
 *   movement, so any per-frame decay large enough to be responsive empties the value
 *   between snapshots. At 10 m/s² that is 1.76 m/s lost per interval against roughly
 *   1.0 regained on the landing frame, so the envelope never levels: `poseLegs` scales
 *   the stride by this number, and the legs pumped between a fifth and a full stride
 *   several times a second. That was the flicker.
 *
 * Averaging the DISTANCE over a window and dividing once by the window's own duration
 * fixes both, because the staircase stops being a spike and becomes part of the sum:
 * one 0.20 m jump inside a 0.15 s window reads as 1.33 m/s, which is the mob's real
 * speed, and the eleven quiet frames contribute their zero honestly instead of
 * triggering a decay that fights the next spike.
 *
 * A window this long also replaces the decay entirely. A mob that stops publishes a
 * window of pure zero ~0.15 s later, which is faster than a viewer reads as "stopped",
 * so `LEG_SPEED_DECAY` is gone rather than retuned — one mechanism instead of a
 * measurement plus a correction fighting it.
 *
 * NOT TUNED AGAINST THE AMPLITUDE. `LEG_SPEED_NORMALIZER` below was calibrated
 * against instantaneous readings, which were inflated by the over-estimate above, so
 * the stride may now read as softer than before. It is left alone deliberately: that
 * is a judgement about how a zombie should look, and it is one in-game look, not
 * something to change blind.
 *
 * THE LENGTH IS THE WHOLE BALANCE, and the first attempt at it was wrong in a way worth
 * recording. At 0.15 s the window is SHORTER than a plausible snapshot interval, so a
 * window can close between two snapshots, average pure zero, and publish zero — which
 * is a worse staircase than the one it replaced, because the amplitude would drop out
 * entirely for a frame instead of merely dipping. A window has to span at least one
 * snapshot interval to see one.
 *
 * 0.35 s spans snapshot rates down to about 3 Hz, which covers ordinary netcode, and it
 * is the cost side of that: a mob that starts walking takes up to 0.35 s to reach full
 * stride. That is a real trade, chosen for a stable amplitude over a responsive one
 * because an amplitude that pumps reads as broken and a stride that eases in reads as
 * weight. It is the dial if the walk ever feels like it starts late.
 */
const LEG_SPEED_WINDOW = 0.35;

/**
 * Below this the mob is standing still. **In m/s, compared against the measured
 * speed, not against the normalised factor.**
 *
 * Not zero, because a mob that has nearly stopped should still finish its step
 * rather than drop its leg — but small enough that a mob which is only being buffeted
 * by knockback does not appear to walk.
 *
 * WAS COMPARED AGAINST THE NORMALISED FACTOR, which made the effective threshold
 * `0.12 × 2.6 = 0.312` m/s — two and a half times the documented value, and more
 * than a seventh of a shambling walk. Every mob in the contact/separation limit
 * cycle spends real time below it, so the legs stopped for a moment on every cycle.
 */
const LEG_SPEED_THRESHOLD = 0.12;

/**
 * Rate at which the remaining leg angle bleeds away while standing, in e-folds per
 * second.
 *
 * WAS "fraction per frame", hardcoded to a 1/60 step. That made the ease-back
 * framerate-dependent: at 144 Hz the legs settled twice as fast as at 72 Hz, and at
 * a long frame they visibly popped. Expressed as a rate and evaluated against the
 * real delta it is the same decay at every frame rate.
 */
const LEG_RESET_RATE = 9;

// ── Eye pulse ────────────────────────────────────────────────────────────────

/** Pulse frequency in Hz. Slow: a heartbeat, not a strobe. */
const EYE_PULSE_HZ = 1.15;

/**
 * How much of the pulse an un-alerted mob gets.
 *
 * Not zero — a mob with completely dark eyes between pulses reads as switched off,
 * and the pulse is most of what makes it look alive at all. It is the RANGE that
 * shrinks when the mob is dormant, which is the part the player reads as "asleep".
 */
const EYE_CALM_SCALE = 0.45;

/** The dull end of the pulse: an ember, not an absence of light. */
const EYE_DIM_R = 0.42;
const EYE_DIM_G = 0.20;
const EYE_DIM_B = 0.07;

/**
 * The hot end. Stopping short of 1.0 on purpose: white is where a colour stops
 * changing, so a peak at pure white would be the one frame per cycle where the eyes
 * do not move.
 */
const EYE_BRIGHT_R = 1.0;
const EYE_BRIGHT_G = 0.95;
const EYE_BRIGHT_B = 0.72;

/**
 * Distance at which an unbound mob is assumed to have noticed the player.
 *
 * The fallback for a session with no pack AI: "is this mob aware of the
 * player" cannot be answered without an authority that owns the state, and
 * inventing one here would put two answers to the same question in the codebase.
 * So the fallback is the cruder question — is it close enough to have noticed —
 * which needs no state at all, is correct for a dormant mob standing off in the
 * distance, and preserves the previous behaviour (arms always up) for the
 * close-range case the old code covered.
 */
const DEFAULT_WAKE_DISTANCE_SQ = 18 * 18;

/**
 * Phase offset spread across a pack.
 *
 * The swing used to be `sin(t * HZ)` with a single global `t`, which is why a
 * dormant pack looked like one organism twitching in unison rather than fifty
 * sleepers. Multiplied by the golden ratio so consecutive handles land far
 * apart: the golden-ratio trick gives the flattest possible distribution from a
 * single multiply, with no table and no allocation on the hot path.
 */
const PHASE_SPREAD = 0.6180339887;

/** Physics body sits slightly above the feet so projectiles overlap the torso. */
const PHYSICS_BODY_Y_OFFSET = 0.38;

/**
 * A monotonic millisecond clock that cannot read zero.
 *
 * `DummyEnemyVisualSync` needs a MONOTONIC DELTA and nothing else, and it is the
 * only reason this helper exists. The census caught why: `planarSamples` sat at 0
 * for every mob with a baseline present, so the guard `leanDt > 0` never opened,
 * which given `leanDt = lastSyncAt > 0 ? … : 0` means the clock it was reading
 * never returned anything greater than zero. Not an unlucky first frame — the whole
 * session, and `leanDt` gates the walk cycle, the mob lean and the speed sample
 * together.
 *
 * FALLS BACK TO A COUNTER, not to `Date.now()`. The failure being guarded against is
 * precisely a clock stuck at an absolute value, so falling back to another absolute
 * clock would reintroduce the same class of bug — and jump when the system time is
 * adjusted. A counter only has to advance between two calls in one tick, which it
 * does unconditionally. `performance` is absent under some non-browser test
 * environments; every branch here is monotonic, which is the actual contract.
 */
let fallbackClock = 0;

function monotonicNowMs(): number {
  const perf = (globalThis as { performance?: { now?: () => number } }).performance;
  if (perf && typeof perf.now === 'function') {
    const value = perf.now();
    if (Number.isFinite(value)) return value;
  }
  fallbackClock += 1;
  return fallbackClock;
}

export class DummyEnemyVisualSync {
  private readonly kernel: SimulationKernel;
  private readonly getPhysicsSystem: () => DummyPhysicsSystemAdapter | null;
  private readonly applyHitFeedback: (dummy: DummyEnemy) => void;
  /**
   * Optional Y-yaw override, resolved per entity.
   *
   * Present only when a pack AI surface is bound. `null` means "no opinion",
   * and the layer falls back to facing the player — which is correct for a mob
   * that is actively chasing and wrong for one that has not noticed yet.
   */
  private readonly resolveFacingYaw: ((entityId: string) => number | null) | null;
  /**
   * "Has this mob noticed the player", resolved per entity.
   *
   * Bound only when something owns an aggro state — in practice the frontier
   * pack system, which has a state machine and can answer for a mob that has
   * noticed the player and is now walking back to its anchor. Absent means this
   * synchroniser falls back to a proximity test, which cannot tell those two
   * apart. That asymmetry is the reason the port exists rather than a distance
   * check inline: in Aurelia the pack DOES know, and a mob that lost the player
   * should visibly put its arms down on the walk home.
   *
   * Returns `null` for "no opinion", which is not the same as `false`. A mode
   * with no pack AI has no answer, and must not be read as an answer of "dormant"
   * — that would render every mob in every non-Aurelia level as asleep.
   */
  private readonly resolveAggro: ((entityId: string) => boolean | null) | null;
  /**
   * Debug override for the pose, or null.
   *
   * Read through a getter rather than captured, so the console can turn it on
   * and off against a synchroniser that was built long before.
   */
  private readonly getArmPoseOverride: (() => number | null) | null;
  /**
   * Ground height, for the slope the body is stood on. Null disables alignment.
   *
   * A port rather than an import because this synchroniser has no authority over
   * the world: which terrain function is correct belongs to the mode, and a mob
   * standing on a walkable surface is not standing on the same surface the
   * editor's ground plane is drawn from. Binding nothing keeps every existing
   * caller bit-identical — the mobs are level, as they were.
   */
  private readonly terrainHeightAt: ((x: number, z: number) => number) | null;
  /** Reused so aligning every mob allocates nothing. */
  private readonly scratchQuaternion = new THREE.Quaternion();
  /**
   * Cornering lean, per mob.
   *
   * Fed the mob's AUTHORITATIVE yaw and producing a presentation roll, which is
   * why it can live here: this file already owns the only writable copy of the
   * mesh transform, and the entity's own rotation stays pure yaw.
   */
  private readonly leanBank = new LeanBank();
  /**
   * Ids seen this frame, so a dead mob's spring can be dropped.
   *
   * The map is otherwise a leak that outlives its subject: a mob that dies leaves
   * a bank behind it, and the next entity the registry hands that id would inherit
   * a lean the dead one was holding. Pruned here rather than on a death event
   * because this synchroniser never sees the death list, and a body that simply
   * stops appearing is the only signal it does get.
   */
  private readonly leanSeen = new Set<string>();
  /** Previous frame's clock reading, for the yaw rate. See `sync`. */
  private lastSyncAt = 0;

  constructor(options: {
    kernel: SimulationKernel;
    getPhysicsSystem: () => DummyPhysicsSystemAdapter | null;
    applyHitFeedback: (dummy: DummyEnemy) => void;
    resolveFacingYaw?: ((entityId: string) => number | null) | null;
    resolveAggro?: ((entityId: string) => boolean | null) | null;
    getArmPoseOverride?: (() => number | null) | null;
    terrainHeightAt?: ((x: number, z: number) => number) | null;
  }) {
    this.kernel = options.kernel;
    this.getPhysicsSystem = options.getPhysicsSystem;
    this.applyHitFeedback = options.applyHitFeedback;
    this.resolveFacingYaw = options.resolveFacingYaw ?? null;
    this.resolveAggro = options.resolveAggro ?? null;
    this.getArmPoseOverride = options.getArmPoseOverride ?? null;
    this.terrainHeightAt = options.terrainHeightAt ?? null;
  }

  /**
   * Push kernel positions to every living enemy's visuals.
   *
   * Allocation-free on the hot path: the read buffer, the dense index, and the
   * cached scene object are all reused, and the only object literal is the
   * physics body position (which the adapter requires).
   *
   * A per-enemy try/catch is deliberate. A single malformed prefab must not
   * abort the frame for every other enemy, and the watchdog treats a thrown
   * update as a freeze.
   */
  sync(dummies: Iterable<DummyEnemy>, localPlayerPosition: { x: number; y: number; z: number } | null): void {
    const readPosBuffer = this.kernel.positions.getReadBuffer();
    const physicsSystem = this.getPhysicsSystem();

    // The yaw rate the lean is derived from is a finite difference, so it needs a
    // delta — and `sync` is not given one, because every other thing it reads is
    // a buffer read that does not care. Taken from the simulation clock rather than
    // from a frame counter so a paused game produces no lean at all: zero delta is
    // zero rate, which is the correct answer for a mob that is not moving.
    // The clock for this method's delta, and why it is NOT the engine's.
//
// THE REQUIREMENT IS A MONOTONIC DELTA. Nothing else. `leanDt` feeds a
// finite-difference, so it needs two samples and the time between them, and it is
// clamped because a hitch must not teleport a mob.
//
// `engineTime.now()` cannot be relied on for that, and this file's own census proved
// it: `planarSamples` stayed at 0 for every mob, every frame, with a baseline
// present — so the guard `leanDt > 0` never opened, which given
// `leanDt = lastSyncAt > 0 ? … : 0` means `now` was never greater than zero. Not an
// unlucky first frame: the whole session. `performance.now()` is used instead,
// because that is the source this same feel layer already proves works — the camera
// lean in `ClientWorldRuntimeCoordinatorCameraSync` derives its delta the same way,
// and that one is visibly animating.
//
// A monotonic performance clock rather than the wall clock for two reasons that
// matter here: it cannot be zero (it is a small float from navigation start), and it
// is unaffected by wall-clock adjustments, which on a machine that has been awake
// for a week is not a theoretical concern.
//
// THE COST, STATED PLAINLY. The old comment here claimed the simulation clock so
// that "a paused game produces no lean at all". That intent is not preserved by this
// change and cannot be preserved this way: it was only ever satisfied by the clock
// being unable to advance, which is the same property that killed the walk cycle.
// Pausing should be asked for explicitly, by reading the engine's paused state, and
// not obtained as a side effect of trusting an absolute epoch that may read zero.
// Nothing in this file consults a paused flag today, so the honest statement is that
// the walk cycle and the mob lean now run on wall time and would keep animating
// while the game is paused. That is a real behaviour change and it is visible, so it
// is recorded here rather than discovered later.
const now = monotonicNowMs() / 1000;
    const leanDt = this.lastSyncAt > 0 ? Math.min(Math.max(now - this.lastSyncAt, 0), 0.1) : 0;
    this.lastSyncAt = now;
    this.leanSeen.clear();

    for (const dummy of dummies) {
      if (dummy.isDead || !dummy.visualEntity) continue;

      // CM-1: a dormant dummy is parked AND hidden (spatial tiering in
      // DummyEnemySystem sets the mesh invisible past the dormant cut), so
      // posing its arms/legs every frame was pure cost for pixels nobody
      // draws. Skip the whole per-mob body — but register the lean key
      // exactly like the hitstop hold below does, so `pruneLeanBank` does
      // not forget the spring and snap it to zero on wake.
      if (dummy.spatialTier === 'dormant') {
        if (dummy.visualEntityId) this.leanSeen.add(dummy.visualEntityId);
        continue;
      }

      try {
        const denseIndex = this.kernel.entities.getDenseIndex(dummy.handle);
        if (denseIndex < 0) continue;
        dummy.denseIndex = denseIndex;
        this.ensurePoiseBudget(dummy, denseIndex);
        const basePos = denseIndex * 3;

        // HITSTOP — the reader the freeze was always waiting for.
        //
        // `FeelCoordinator` requests freeze ticks on every heavy hit and calls
        // `hitstop.tick()` to decay them, but until this line NOTHING read the
        // result: `HitstopStorage.isFrozen` had no production caller anywhere, so
        // the counter was written, decremented and thrown away. Requesting a freeze
        // nobody checks is the same defect as `removeWeapon` with zero call sites —
        // correct code answering a question nobody asked. Half a wiring is worse
        // than none, because it reads as done.
        //
        // WHY HERE (presentation) AND NOT IN `DummyEnemySystem.update`
        // ------------------------------------------------------------
        // This loop is the only LIVE writer of a mob's rendered transform and pose,
        // it already derives `denseIndex`, and it is client-only — `server/tsconfig.json`
        // includes `src/**` alone, so the server has no copy of this file. Gating the
        // simulation instead would turn hitstop into a gameplay change: single player
        // would genuinely stop moving and attacking for six ticks, and under server
        // mob authority the kernel row is not integrated locally at all, so the same
        // code would silently do nothing there. Holding the PRESENTATION is what
        // `HitstopStorage.tick()`'s own docblock asks for — "it must skip the frame
        // advance for those entities while the world, particles and camera keep
        // running" — and it is correct in both authority modes.
        //
        // WHAT THIS COSTS, STATED RATHER THAN HIDDEN: the kernel position keeps
        // advancing while the hold lasts, so the mob snaps to it on the frame the
        // freeze expires — roughly 0.15–0.3 m for a 3–6 tick freeze at walking
        // speed — and one speed window reads high afterwards, because `lastVisX` is
        // not sampled while held and the resumed difference spans the hold. Both are
        // bounded, and both are the freeze doing its job. A freeze that also froze
        // the simulation would have no snap and would desync instead.
        //
        // The lean spring is REGISTERED while held but not advanced.
        // `pruneLeanBank` forgets any mob absent from `leanSeen` this frame, and a
        // forgotten spring re-inits to zero when the hold ends — which would snap a
        // mob out of a corner lean on the exact frame it unfreezes. Tracked but idle
        // is the only state that survives the hold.
        // Fail-OPEN, deliberately, and by optional chain rather than by a guard.
        //
        // `hitstops` is a store every real kernel has (`SimulationKernel` declares
        // it), so `?.` is not "defensive programming" — it is a statement about
        // what an ABSENT freeze feature must cost. This line sits inside the
        // per-mob `try`, and that `catch` swallows everything: a store that was
        // not attached would throw here, and the catch would then skip the ENTIRE
        // frame advance — transform, pose, physics body, the lot — for every mob,
        // forever, with no error anywhere. The visually correct failure of a
        // cosmetic gate is "no hitstop"; the visually wrong one is "nothing moves
        // again", and only the first is what a missing attachment means.
        //
        // The reverse direction — a store attached but its ticks never decayed —
        // is the failure that WOULD be visible, and it is what the wiring guard
        // test checks instead: see `attachHitstop` in the bootstrap.
        if (this.kernel.hitstops?.isFrozen(denseIndex) === true) {
          const heldLeanKey = dummy.visualEntityId;
          if (heldLeanKey) this.leanSeen.add(heldLeanKey);
          continue;
        }

const transform = dummy.visualEntity.getTransform();
      if (transform && transform.position) {
        // Read the transform's CURRENT value before this method overwrites it below.
        //
        // The walk cycle used to be derived from the kernel position buffer, which
        // is right exactly when the kernel is what moves the mob — single player, and
        // offline horde. In multiplayer it is the wrong signal completely: the horde
        // is server-authoritative, so the kernel row exists (the census reports
        // `hasKernelRow: true`) but nothing local integrates it. Its position buffer
        // holds the spawn-time value forever, which is why the mobs flickered once
        // when the spawn settled and then never moved a metre in the eyes of this
        // calculation. `planarSpeed` sat at exactly 0 for every mob, every frame,
        // and `poseLegs` — which eases to a stand whenever speed is under the
        // threshold — held every leg straight. The mobs walked; the legs stood.
        //
        // This value is measured BEFORE the overwrite below, so it is whatever the
        // LAST writer of this frame left behind. In multiplayer that is the snapshot
        // interpolator, which runs after this sync and therefore overwrites whatever
        // is written here — meaning consecutive frames' samples are consecutive
        // frames' real, on-screen positions. In single player there is no second
        // writer, the sample is the kernel value this method wrote last frame, and
        // the delta is the same kernel delta as before. Same numbers, so the offline
        // walk cycle is unchanged by this.
        //
        // Measuring the thing that is actually drawn rather than the buffer that is
        // supposed to drive it also removes the two-writers-on-one-field trap: this
        // no longer cares WHO moved the mob, only that it moved.
        const visX = transform.position.x;
        const visZ = transform.position.z;

        transform.position.x = readPosBuffer[basePos];
        transform.position.y = readPosBuffer[basePos + 1];
        transform.position.z = readPosBuffer[basePos + 2];

          // Facing. Precedence: an explicit yaw from the pack AI wins, then the
          // long-standing "face the local player" default. Without a player
          // (editor, or a session with no possessed avatar) the previous heading
          // stands.
          const overrideYaw = dummy.visualEntityId && this.resolveFacingYaw
            ? this.resolveFacingYaw(dummy.visualEntityId)
            : null;

          // Planar speed, from a finite difference of this frame's authoritative
          // position against last frame's. Taken here rather than inside `poseLegs`
          // because the position is already in hand and re-reading the buffer there
          // would be a second lookup for a number this line has already computed.
          //
          // A first frame has nothing to difference against and reads as zero, which
          // is right: a mob that has been observed exactly once has not moved. The
          // clock is the SAME real clock the lean and the arm blend use — the frame
          // delta would have been wrong here twice over, once because it is scaled by
          // the engine time scale and once because it is zero on a step frame, and a
          // walk cycle that froze on step frames would look like a stutter bug.
          //
          // A frame in which the position did NOT change decays the previous value
          // rather than replacing it with zero. That is the difference between a mob
          // that walks and a mob that takes steps: the kernel position of a `reduced`
          // spatial tier only moves every `REDUCED_TICK_INTERVAL`, so eleven frames
          // out of twelve genuinely report no movement while the mob is walking at
          // full speed. See `LEG_SPEED_DECAY` and `LEG_SPEED_MAX`.
          // Recorded for EVERY dummy on EVERY frame, before the baseline check, so the census
// reports the delta the sync actually had. It used to be written only inside the
// branch that differences — which made the field ambiguous between "the clock stood
// still" and "no sample ran", and it is read by a diagnostic whose entire purpose is
// to tell those apart. A field that cannot support the claim made of it is worse than
// no field.
        dummy.lastLeanDt = leanDt;

        if (dummy.lastVisX !== undefined && dummy.lastVisZ !== undefined) {
            // A baseline exists, so this mob has been observed before. Whether it can
            // be DIFFERENCED is a separate question from whether it moved, and the old
            // code conflated the two: `&& leanDt > 0` sent every zero-delta frame down
            // the `else`, which hard-resets `planarSpeed` to 0.
            //
            // That is wrong for the same reason the no-movement case already was, and
            // for the same reason the decay branch below exists: a frame that cannot be
            // differenced is not a frame with no movement. Two syncs inside one
            // millisecond, a clock that does not advance, a hitch that lands both
            // samples together — each of those produced a hard zero, and a hard zero
            // read by `poseLegs` is legs easing back to a stand. The mob flickered once
            // at spawn and then stood, and no amount of pivots or tuning would have
            // touched it, because the reset was upstream of all of that.
            if (leanDt > 0) {
              dummy.planarSamples = (dummy.planarSamples ?? 0) + 1;
              dummy.lastLeanDt = leanDt;
              const moveX = visX - dummy.lastVisX;
              const moveZ = visZ - dummy.lastVisZ;
              const distance = Math.hypot(moveX, moveZ);
              const measured = distance;
              // Accumulate the DISTANCE and publish one average per window, rather than
              // publishing a per-frame reading that is then smoothed or decayed. See
              // `LEG_SPEED_WINDOW` for why a staircase cannot be corrected after the
              // fact — the spike has to be averaged into the sum, not filtered out of
              // the result.
              dummy.speedWindowDistance = (dummy.speedWindowDistance ?? 0) + measured;
              dummy.speedWindowSeconds = (dummy.speedWindowSeconds ?? 0) + leanDt;
              if (dummy.speedWindowSeconds >= LEG_SPEED_WINDOW) {
                const average = dummy.speedWindowDistance / dummy.speedWindowSeconds;
                dummy.planarSpeed = Math.min(average, LEG_SPEED_MAX);
                dummy.speedWindowDistance = 0;
                dummy.speedWindowSeconds = 0;
              }
            }
            // Zero delta with a baseline: deliberately NOT touched. There is no
            // measurement to update it from, and the last real measurement stands.
          } else {
            // Genuinely no baseline — the mob has been observed exactly once, so it
            // has not moved. Zero is the correct answer here and only here, and the
            // window is reset with it so a mob that respawns cannot inherit a
            // half-filled window from its previous life.
            dummy.planarSpeed = 0;
            dummy.speedWindowDistance = 0;
            dummy.speedWindowSeconds = 0;
          }
          // The PRE-overwrite sample, deliberately. Setting these to the kernel value
          // that was just written above would compare this frame's real position
          // against last frame's frozen kernel value, which reports a large one-off
          // jump the moment the network takes over and then zero again forever —
          // the flicker this is meant to remove. Two consecutive pre-overwrite
          // samples are what this calculation needs.
          dummy.lastVisX = visX;
          dummy.lastVisZ = visZ;

          if (overrideYaw !== null) {
            if (!transform.rotation) transform.rotation = { x: 0, y: 0, z: 0 };
            transform.rotation.y = overrideYaw;
          } else if (localPlayerPosition) {
            const dx = localPlayerPosition.x - readPosBuffer[basePos];
            const dz = localPlayerPosition.z - readPosBuffer[basePos + 2];
            if (!transform.rotation) transform.rotation = { x: 0, y: 0, z: 0 };
            transform.rotation.y = Math.atan2(dx, dz);
          }

          dummy.visualEntity.setTransform(transform);

          // The mandatory direct write; see the file header.
          const visualMesh = dummy.visualMesh;
          if (visualMesh) {
            visualMesh.position.set(transform.position.x, transform.position.y, transform.position.z);

            // Attack/Cast animation offsets
            this.applyAttackAnimation(dummy, visualMesh, transform.rotation.y);
            this.applyCastAnimation(dummy, visualMesh);
            // The lean needs a key, and a mob with no visual entity id has no mesh
            // to lean anyway.
            const leanKey = dummy.visualEntityId;
            let roll = 0;
            if (leanKey) {
              this.leanSeen.add(leanKey);
              roll = this.leanBank.update(leanKey, transform.rotation.y, leanDt);
            }
            if (this.terrainHeightAt) {
              // QUATERNION, not Euler, whenever the ground is in play — and the
              // comment above the function is the reason: the composition order is
              // the whole behaviour, and `Euler.set` cannot express "lean, spin,
              // then align to the slope" without the caller having to reason about
              // Euler order to get it right.
              visualMesh.quaternion.copy(
                composeAlignedOrientation(
                  this.scratchQuaternion,
                  transform.rotation.y,
                  transform.position.x,
                  transform.position.z,
                  this.terrainHeightAt,
                  roll,
                ),
              );
            } else {
              // No terrain port, so there is no alignment to compose the roll into
              // and a quaternion buys nothing. Euler is enough — provided the order
              // is `YXZ`, so the roll lands in the body's own frame rather than
              // being applied about the world axes first. That ordering argument is
              // the same one the quaternion path above is making; it is just
              // expressible in two dimensions.
              visualMesh.rotation.order = 'YXZ';
              visualMesh.rotation.set(transform.rotation.x, transform.rotation.y, roll);
            }
          }
        }

        // Keep the projectile-overlap body in step with the render pose.
        const body = dummy.visualEntityId && physicsSystem
          ? physicsSystem.getBody(dummy.visualEntityId)
          : undefined;
        if (body) {
          body.position = {
            x: readPosBuffer[basePos],
            y: readPosBuffer[basePos + 1] + PHYSICS_BODY_Y_OFFSET,
            z: readPosBuffer[basePos + 2],
          };
        }

        this.applyHitFeedback(dummy);

        // Deliberately NOT guarded on `dummy.armL`. That guard is a chicken-and-
        // egg: the pivots are adopted lazily by `poseArms`, so a mob whose pivots
        // were never resolved could never reach the code that resolves them. The
        // cost of dropping it is one property read per mob on the first frame and
        // a boolean test thereafter — see `adoptArmPivots`.
        if (dummy.enemyType !== 'flyingMask') {
          // Arms and legs are siblings, not a chain.
          //
          // `poseLegs` used to be the last statement of `poseArms`, which made the
          // walk cycle depend on the aggro pose having succeeded. That is a real
          // dependency and it fails silently: `poseArms` throws inside the per-mob
          // `try` in `sync()`, the `catch` swallows it, and a mob whose arm block
          // hit an exception one frame kept stiff legs for the rest of the session
          // while still being moved, still being shot, and still looking correct from
          // the waist up. `ensurePoiseBudget` is the only statement in that block
          // that touches a kernel subsystem, so it is the one that can throw.
          this.poseArms(dummy, readPosBuffer[basePos], readPosBuffer[basePos + 2], localPlayerPosition);
          this.poseLegs(dummy, now, leanDt);
        }
      } catch {
        // Skip this enemy for this frame. See the method header.
      }
    }

    this.pruneLeanBank();
  }

  /**
   * Drop the spring of any mob that was not seen this frame.
   *
   * Was `[...this.leanBank.keys()]` followed by a `forget` per stale key — an
   * array of **every tracked mob id**, allocated once per frame, to perform a set
   * difference that usually removes nothing. The copy existed so that forgetting
   * could not mutate the map mid-walk; `LeanBank.pruneMissing` does the same
   * pruning without the copy and owns that argument, because it is a property of
   * the `Map` rather than of this call site.
   */
  private pruneLeanBank(): void {
    if (this.leanBank.trackedCount === 0) return;
    this.leanBank.pruneMissing(this.leanSeen);
  }

  /**
   * Give a mob its interruption budget, ONCE per dense index.
   *
   * WHY HERE AND NOT AT SPAWN
   * -------------------------
   * The dense index is what `PoiseStorage` is addressed by, and the index is only
   * resolvable once the entity exists. Spawn code would have to re-derive it, and
   * this synchroniser already derives it every frame for every living mob.
   *
   * WHY GUARDED BY THE INDEX, NOT BY A BOOLEAN
   * ------------------------------------------
   * A plain "already initialised" flag is wrong here, and wrong in a way that only
   * shows up after a kill. `SimulationKernel.destroyEntity` is a swap-remove: the
   * last entity slides into the dead one's dense slot. The mob that moved keeps its
   * own poise (the storage swaps the row), but a mob whose slot was taken by
   * something else is now a different entity wearing its body. Re-initialising when
   * the index changes means both cases converge on the right answer, and a mob that
   * arrives at a new index at full budget is a far better failure than one that
   * arrives at somebody else's half-spent one.
   *
   * The record carries the index as a loose property rather than a field on
   * `DummyEnemy`, for the same reason `__armPivotsSearched` does: this is
   * bookkeeping for this file, and the gameplay type is not ours to widen.
   */
  private ensurePoiseBudget(dummy: DummyEnemy, denseIndex: number): void {
    // No cast any more. `__poiseInitFor` was being attached to the record from
    // OUTSIDE the object literal through one, which is a property added after
    // construction — in V8 that is a hidden-class TRANSITION, so the mob's map
    // changed the first time this ran and the per-frame walks over `dummies` saw
    // a second shape. It is now a declared field initialised by
    // `createDummyRecord` to -1, which is not a real dense index, so the first mob
    // in the world still gets its grant.
    if (dummy.__poiseInitFor === denseIndex) return;
    dummy.__poiseInitFor = denseIndex;

    const profile = poiseProfileFor(dummy.enemyType);
    this.kernel.poise.setPoise(denseIndex, profile.maxPoise, profile.breakTier);
  }

  /**
   * The fallback "has it noticed you": is it close enough that it would have?
   *
   * With no player to measure against there is no question to answer, and the old
   * code reached regardless — so the answer here is `true`. Reading it as `false`
   * would make every dummy in an editor preview look asleep, in the one view
   * that exists to show what they look like.
   */
  private nearPlayer(
    x: number,
    z: number,
    localPlayerPosition: { x: number; y: number; z: number } | null,
  ): boolean {
    if (!localPlayerPosition) return true;
    const dx = localPlayerPosition.x - x;
    const dz = localPlayerPosition.z - z;
    return dx * dx + dz * dz <= DEFAULT_WAKE_DISTANCE_SQ;
  }

  /**
   * Resolves the arm pivots from the mesh if spawn never did.
   *
   * `armL` / `armR` have always been populated at spawn time, by a code path that
   * reads `leftArmPivot` out of the prefab's `userData`. When that resolution is
   * missing — a mob spawned through a route that builds the mesh without the
   * prefab, a mesh replaced after the fact, a role tell that reassigned the
   * pivot — the whole arm block silently does nothing, because the guard is
   * `if (dummy.armL || dummy.armR)`.
   *
   * That failure is invisible: the mob stands there in the correct prefab pose,
   * which is exactly what a working feature would look like if it were paused.
   * Resolving here instead of trusting the cached field costs one property read
   * per mob until it succeeds, and nothing afterwards.
   *
   * Deliberately NOT fatal. A mob whose mesh genuinely has no pivots is left
   * alone rather than being given a stub it cannot animate.
   */
  private adoptArmPivots(dummy: DummyEnemy): void {
    if ((dummy.armL || dummy.armR) && !dummy.__armPivotsSearched) return;
    dummy.__armPivotsSearched = true;
    const mesh = dummy.visualMesh;
    if (!mesh) return;
    const data = (mesh as unknown as { userData?: Record<string, unknown> }).userData;
    if (!data) return;
    if (!dummy.armL) dummy.armL = data['leftArmPivot'] ?? null;
    if (!dummy.armR) dummy.armR = data['rightArmPivot'] ?? null;
  }

  /**
   * Raises or lowers this mob's arms, and swings them only while they are up.
   *
   * Two behaviours the previous unconditional assignment did not have:
   *
   *   1. The pose is BLENDED, from `dummy.armPose` (0 = down, 1 = reaching).
   *      Snapping between the two would defeat the purpose — a player cannot read
   *      "it noticed me" from a mob that was already in that pose a frame ago.
   *      `armPose` is stored on the dummy rather than in a map here so the
   *      per-enemy state travels with the entity through spawn and despawn.
   *
   *   2. The swing is PER-MOB. The old `sin(t * HZ)` used one global clock, so
   *      every mob in a pack swung in lockstep from the same phase; multiplying by
   *      a golden-ratio offset per handle scatters them evenly with no table.
   *
   * The swing is also suppressed at rest rather than scaled toward zero: an idle
   * arm that still twitches reads as a twitch, not as "resting".
   */
  private poseArms(
    dummy: DummyEnemy,
    x: number,
    z: number,
    localPlayerPosition: { x: number; y: number; z: number } | null,
  ): void {
    let aggro: boolean;
    const override = this.getArmPoseOverride?.() ?? null;
    if (override !== null) {
      // A forced pose still goes through the blend, so switching the override on
      // raises the arms over the same 0.33 s rather than snapping. A diagnostic
      // that moves differently from the real thing teaches the wrong thing.
      aggro = override >= 0.5;
    } else if (dummy.visualEntityId && this.resolveAggro) {
      // `null` means the authority declined to answer — either no pack AI is
      // bound, or the surface has been swapped for the next mode. Both cases
      // belong to the proximity fallback below, NOT to "not aggro".
      const answer = this.resolveAggro(dummy.visualEntityId);
      if (answer === null || answer === undefined) {
        aggro = this.nearPlayer(x, z, localPlayerPosition);
      } else {
        aggro = answer;
      }
    } else {
      aggro = this.nearPlayer(x, z, localPlayerPosition);
    }

    const t = engineTime.now() / 1000;
    this.adoptArmPivots(dummy);
    const step = Math.min(1, (t - (dummy.armPoseAt ?? t)) / ARM_POSE_LERP_SECONDS);
    dummy.armPoseAt = t;

    const current = dummy.armPose ?? (aggro ? 1 : 0);
    const pose = current + ((aggro ? 1 : 0) - current) * step;
    dummy.armPose = pose;

    if (dummy.armL) {
      (dummy.armL as THREE.Object3D).rotation.x =
        ARM_REST_POSE + (ARM_REACH_POSE - ARM_REST_POSE) * pose;
    }
    if (dummy.armR) {
      (dummy.armR as THREE.Object3D).rotation.x =
        ARM_REST_POSE + (ARM_REACH_POSE - ARM_REST_POSE) * pose;
    }
    if (pose >= 0.999) {
      // Swing only once the arms are actually up. Below that the mob is either
      // still waking or already going back to sleep, and in both cases a moving
      // arm would contradict the pose it is halfway through.
      const phase = t * ARM_SWING_HZ + dummy.handle * PHASE_SPREAD * Math.PI;
      if (dummy.armL) {
        (dummy.armL as THREE.Object3D).rotation.x += Math.sin(phase) * ARM_SWING_AMPLITUDE;
      }
      if (dummy.armR) {
        (dummy.armR as THREE.Object3D).rotation.x += Math.sin(phase + Math.PI) * ARM_SWING_AMPLITUDE;
      }
    }

    this.pulseEyes(dummy, t);
  }

  /**
   * Resolves the leg pivots from the mesh if spawn never did.
   *
   * The twin of `adoptArmPivots`, and it exists because the asymmetry was the bug:
   * arms self-healed on their first frame, legs never did. `createVisualEntity`
   * resolves both pairs in the same `if (mesh)` block, so a mob that missed them
   * missed both — and the arms were rescued a frame later while the legs stayed
   * `undefined` until the record died. The symptom is precise and easy to misread:
   * a mob that reaches for you perfectly and glides along the floor with box legs
   * held at `rotation.x = 0`, which is also what a mob standing still looks like.
   *
   * The same latch applies: without `__legPivotsSearched`, a mob whose mesh
   * genuinely carries no hip pivots — `flyingMaskPrefab` has no limbs at all — would
   * re-read `userData` on every mob on every frame, forever, to keep discovering the
   * same nothing.
   */
  private adoptLegPivots(dummy: DummyEnemy): void {
    if ((dummy.legL || dummy.legR) && !dummy.__legPivotsSearched) return;
    dummy.__legPivotsSearched = true;
    const mesh = dummy.visualMesh;
    if (!mesh) return;
    const data = (mesh as unknown as { userData?: Record<string, unknown> }).userData;
    if (!data) return;
    if (!dummy.legL) dummy.legL = data['leftLegPivot'] ?? null;
    if (!dummy.legR) dummy.legR = data['rightLegPivot'] ?? null;
  }

  /**
   * The walk cycle: legs swinging in antiphase, scaled by how fast the mob is
   * actually going.
   *
   * THE MOBS WALKED WITH THEIR ARMS AND NOTHING ELSE, because nothing in this file
   * ever wrote a leg. Two separate gaps had to close for this to be possible at
   * all: the prefab had no hip pivots, so a rotation would have hinged each leg
   * about the middle of its own shin; and the dummy record had nowhere to keep the
   * speed the cycle needs.
   *
   * SCALED BY REAL SPEED, and not merely switched on above a threshold. A binary
   * gate would make a mob that decelerates snap to a full stop mid-stride, which
   * reads as a glitch; here the stride shrinks continuously and a mob easing to a
   * halt finishes its step. `speedFactor` is clamped, so a sprint does not turn
   * into a pogo.
   *
   * ANTIPHASE, and the sign matters: `leftLeg = -swing`, `rightLeg = +swing`, which
   * is the mirror of the arm phase. Both legs on the same phase is a hop, not a
   * walk, and it is the single most common way a hand-written walk cycle goes
   * wrong.
   *
   * Per-mob phase from the same golden-ratio spread the arm swing uses, so a pack
   * does not march in lockstep — a group of a dozen mobs moving as one body reads
   * as a single animated prop.
   */
  private poseLegs(dummy: DummyEnemy, t: number, dt: number): void {
    // Adopted here for the same reason the arms are: the guard below is
    // chicken-and-egg otherwise, and a mob whose pivots were never resolved could
    // never reach the code that resolves them.
    this.adoptLegPivots(dummy);
    if (!dummy.legL && !dummy.legR) return;

    const planarSpeed = dummy.planarSpeed ?? 0;
    if (planarSpeed <= LEG_SPEED_THRESHOLD) {
      // Ease to a stand rather than stopping dead: the legs are mid-swing whenever
      // the mob stops moving, and snapping them to zero is a visible pop at the
      // exact moment the player is watching the mob's feet.
      //
      // Exponential, against the real delta. The old form was
      // `LEG_RESET_RATE * (1 / 60)` per frame, which is a hardcoded assumption
      // about frame rate dressed up as a constant.
      const reset = 1 - Math.exp(-LEG_RESET_RATE * Math.max(dt, 0));
      if (dummy.legL) {
        const leg = dummy.legL as THREE.Object3D;
        leg.rotation.x -= leg.rotation.x * reset;
      }
      if (dummy.legR) {
        const leg = dummy.legR as THREE.Object3D;
        leg.rotation.x -= leg.rotation.x * reset;
      }
      return;
    }

    const speedFactor = Math.min(1, planarSpeed / LEG_SPEED_NORMALIZER);
    const phase = t * LEG_SWING_HZ + dummy.handle * PHASE_SPREAD * Math.PI;
    const swing = Math.sin(phase) * LEG_SWING_AMPLITUDE * speedFactor;
    if (dummy.legL) (dummy.legL as THREE.Object3D).rotation.x = -swing;
    if (dummy.legR) (dummy.legR as THREE.Object3D).rotation.x = swing;
  }

  /**
   * The eye pulse.
   *
   * The eyes are already unlit and bright — they read as glowing because nothing
   * in the scene dims them. What they could not do was MOVE, and a static pair of
   * dots on a mob that is otherwise moving reads as a sticker.
   *
   * A COLOUR PULSE, not an emissive one, and that is a constraint rather than a
   * preference. `MeshBasicMaterial` has no emissive channel, which is exactly why
   * `DummyEnemySystem.applyHitFeedback` skips the eyes and a hit flashes the face
   * white around two dots that hold steady. Introducing an emissive channel to
   * drive a glow would have switched the eyes to flashing with the rest of the
   * body and quietly thrown away that tell.
   *
   * The colour is written on the shared eye material, which is why the prefab gave
   * the eyes an instance of their own — a pulse on the shared one would have made
   * every shaman's staff orb throb in time with his eyes.
   *
   * Aggro-linked as well as time-linked, but only as a floor: the pulse is always
   * present so a dormant mob is not a prop with a dead stare, and an alerted one
   * simply runs hotter.
   */
  private pulseEyes(dummy: DummyEnemy, t: number): void {
    const material = this.eyeMaterial(dummy);
    if (!material) return;

    const alerted = (dummy.armPose ?? 0) >= 0.999;
    const wave = 0.5 + 0.5 * Math.sin(t * EYE_PULSE_HZ + dummy.handle * PHASE_SPREAD * Math.PI * 2);
    // Lerp between a dull ember and a hot near-white. The top of the range is
    // deliberately short of pure white: a mob whose eyes clip to white is a mob
    // with its eyes turned off, because white is where nothing more can happen.
    const intensity = wave * (alerted ? 1 : EYE_CALM_SCALE);
    material.color.setRGB(
      EYE_DIM_R + (EYE_BRIGHT_R - EYE_DIM_R) * intensity,
      EYE_DIM_G + (EYE_BRIGHT_G - EYE_DIM_G) * intensity,
      EYE_DIM_B + (EYE_BRIGHT_B - EYE_DIM_B) * intensity,
    );
  }

  /**
   * The eye material for a mob, resolved once and cached on the record.
   *
   * Read off the eye MESHES rather than looked up separately, because the prefab
   * publishes the meshes and not the material — the meshes are what the pulse needs
   * to find, and one array is one less thing the prefab has to keep consistent.
   */
  private eyeMaterial(dummy: DummyEnemy): THREE.MeshBasicMaterial | null {
    const cached = dummy.eyeMat;
    if (cached === null && dummy.__eyeMatSearched !== true) {
      dummy.__eyeMatSearched = true;
      const data = (dummy.visualMesh as unknown as { userData?: Record<string, unknown> } | null)?.userData;
      const meshes = data?.eyeMeshes;
      if (Array.isArray(meshes) && meshes.length > 0) {
        const first = meshes[0] as THREE.Mesh;
        dummy.eyeMat = first?.material as THREE.MeshBasicMaterial;
      }
    }
    return dummy.eyeMat ?? null;
  }

  /**
   * Applies a forward lunge animation during melee attack wind-up and impact.
   *
   * The lunge peaks at the transition from wind-up to impact, giving the player
   * a visual cue that the swing is committed. The offset is along the mob's
   * facing direction (yaw), so it reads as the mob stepping into the swing.
   */
  private applyAttackAnimation(
    dummy: DummyEnemy,
    mesh: THREE.Object3D,
    yaw: number,
  ): void {
    const phase = dummy.attackPhase ?? ATTACK_IDLE;
    if (phase !== ATTACK_WIND_UP && phase !== ATTACK_IMPACT) return;

    const timer = dummy.attackTimer ?? 0;
    const windUpDuration = ATTACK_WIND_UP_SECONDS;
    const impactDuration = ATTACK_IMPACT_SECONDS; // 0, instantaneous
    const recoveryDuration = ATTACK_RECOVERY_SECONDS;

    // Progress through wind-up (0 to 1), then a brief hold at impact
    let progress: number;
    if (phase === ATTACK_WIND_UP) {
      // Wind-up: ease in (slow start, fast end) to sell the commitment
      const t = 1 - timer / windUpDuration;
      progress = t * t; // quadratic ease-in
    } else {
      // Impact: hold the peak briefly
      progress = 1;
    }

    // Lunge distance: peak at ~0.35m forward, scaled by progress
    const maxLunge = 0.35;
    const lunge = maxLunge * progress;

    // Apply along facing direction (yaw)
    mesh.position.x += Math.sin(yaw) * lunge;
    mesh.position.z += Math.cos(yaw) * lunge;
  }

  /**
   * Applies an upward jump animation during ability cast wind-up and impact.
   *
   * The jump peaks at the transition from wind-up to impact, giving the player
   * a visual cue that the cast is committed. The offset is purely vertical.
   */
  private applyCastAnimation(dummy: DummyEnemy, mesh: THREE.Object3D): void {
    const phase = dummy.castPhase ?? CAST_IDLE;
    if (phase !== CAST_WIND_UP && phase !== CAST_IMPACT) return;

    const timer = dummy.castTimer ?? 0;
    const windUpDuration = CAST_WIND_UP_SECONDS;
    const impactDuration = 0.1; // brief impact frame

    let progress: number;
    if (phase === CAST_WIND_UP) {
      // Wind-up: ease out (fast start, slow end) to sell the gather
      const t = 1 - timer / windUpDuration;
      progress = 1 - (1 - t) * (1 - t); // quadratic ease-out
    } else {
      // Impact: hold the peak briefly
      progress = 1;
    }

    // Jump height: peak at ~0.4m up, scaled by progress
    const maxJump = 0.4;
    const jump = maxJump * progress;

    mesh.position.y += jump;
  }
}

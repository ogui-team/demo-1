/**
 * EnemyHealthBars — a small billboarded health bar above every frontier mob.
 *
 * WHY WORLD-SPACE PLANES AND NOT DOM ELEMENTS
 * -------------------------------------------
 * A DOM bar per enemy means one absolutely-positioned `<div>` per mob, re-styled
 * every frame from a projected screen position. Fifty mobs is fifty elements
 * thrashing layout and fifty hit tests on the overlay layer, on the same frame
 * the renderer is already doing the real work. World-space sprites are drawn by
 * the renderer the frame we already have, and a sprite needs no projection at all
 * because it always faces the camera.
 *
 * WHY POOLED
 * ----------
 * One background sprite plus one fill sprite per live mob, taken from a pool
 * that only ever grows to the largest mob count seen and is then reused for the
 * rest of the session. A pack of fifty allocates 100 sprites once; despawning and
 * respawning allocates nothing.
 *
 * WHY IT IS ALWAYS-ON
 * -------------------
 * The bar's job is to answer "is that tank nearly dead, and should I keep hitting
 * it or switch to the shaman". A fade-in-after-first-hit bar cannot answer that
 * for a mob you have not hit yet, which is exactly the moment the question
 * matters for a role whose whole point is absorbing damage. So the bar is
 * unconditional, and the `distance`-based cull is what keeps the cost bounded.
 *
 * ZERO ALLOCATION ON THE FRAME PATH
 * ---------------------------------
 * One `Vector3` scratch for the camera and one for the anchor, both reused. The
 * pool entries are objects allocated up front, not per frame.
 */

import * as THREE from 'three';
import type { EnemyVariantId } from '@shared/contracts';

/** Minimal slice of `DummyEnemy` this overlay reads. */
export interface EnemyHealthBarTarget {
  /**
   * Optional, and that is a mismatch with the real record: `DummyEnemy` declares
   * `visualEntityId?: string | null`, so it can be `undefined` before
   * `createVisualEntity` has run. Narrowing the overlay to `string | null` made
   * the real type unassignable and pushed the error to the call site, which is
   * exactly where it is hardest to read.
   */
  visualEntityId?: string | null;
  position: readonly [number, number, number];
  enemyType: 'default' | 'flyingMask';
  /** Silhouette multiplier, so the bar scales with the body it belongs to. */
  visualScale?: number;
  /**
   * The mob's level, drawn as a chip beside the bar.
   *
   * Optional: the client's local singleplayer dummies have no zone tier, and a
   * source with no level must be structurally satisfiable without inventing a
   * number for it. `0` or absent renders no chip at all.
   */
  level?: number;
  /**
   * Which variant body this is, so the bar can anchor to the height the player
   * can actually see rather than to a nominal 2.04 m.
   *
   * Optional and structurally satisfied: the director hands the live
   * `DummyEnemy` record through `forEachTarget`, which always carries a
   * `variantId`, so this widening needs no change at that call site.
   */
  variantId?: EnemyVariantId;
  /** Spatial tier: a dormant mob is 100 m away and does not need a bar. */
  spatialTier?: 'active' | 'reduced' | 'dormant';
}

export interface EnemyHealthBarsConfig {
  getScene: () => THREE.Scene | null;
  getCamera: () => THREE.Camera | null;
  /** Live mobs, walked allocation-free. */
  forEachTarget: (visit: (target: EnemyHealthBarTarget, ratio: number) => void) => void;
  /**
   * Phase 3: an optional SECOND source, walked in the same frame.
   *
   * There are now two mob populations and they do not know about each other:
   * the client's local `DummyEnemySystem` dummies (single-player, and what the
   * director supplies) and the server-authoritative pack from
   * `FrontierPackPresenter`. They are the same thing to a player — an enemy
   * with a health bar — so they share one overlay and one pool.
   *
   * Additive rather than replacing `forEachTarget`, so the director's existing
   * call site is untouched and a world with only local dummies behaves exactly
   * as it did. The slot pool is shared, which is what keeps that affordable:
   * the cost of a bar is the sprite pair, and fifty of those exist either way.
   */
  forEachAdditionalTarget?: (visit: (target: EnemyHealthBarTarget, ratio: number) => void) => void;
  /**
   * Height resolver for the additional source. Optional because the pack
   * presenter knows its own archetype heights and the local dummies do not
   * share them — a stalker and a `pack_common_mid` are not the same silhouette.
   */
  additionalMobHeight?: (target: EnemyHealthBarTarget) => number;
  /** Height of a 1x mob's body; bars sit this far above it. */
  mobHeight: (target: EnemyHealthBarTarget) => number;
  /** Beyond this distance no bar is drawn. Default 25 m (CM-1). */
  maxDistance?: number;
  /**
   * Minimum seconds between placement walks (CM-1: <= 10 Hz). The walk —
   * source iteration plus every slot position/scale/colour write — runs at
   * most this often when the caller supplies a frame delta to `update(dt)`.
   * Bars are sprites in world space, so between walks they ride their last
   * placement for up to one interval: at 10 Hz that is a 100 ms lag on a
   * readout nobody reads to frame precision. `0` disables the throttle.
   * Default 0.1.
   */
  updateIntervalSeconds?: number;
  /**
   * The bar is shown only while the mob's ratio is BELOW this (i.e. once it
   * has taken damage); at/above it the mob is pristine and draws no bar and
   * claims no slot. Corpses are excluded separately by the dead-ratio check.
   * Default 1.0: any damage shows the bar.
   */
  showBelowRatio?: number;
  enableLogging?: boolean;
}

/** One mob's worth of pooled geometry. */
interface BarSlot {
  background: THREE.Sprite;
  fill: THREE.Sprite;
  /**
   * The level chip, left of the bar. Built eagerly with the slot rather than
   * lazily on first use: a lazily built sprite that is never wired is exactly
   * the "constructed but not connected" failure this system cannot afford, and
   * a hidden extra sprite costs nothing per frame.
   */
  level: THREE.Sprite;
  /** The entity this slot is currently drawn for, for reuse matching. */
  ownerId: string | null;
  /**
   * The frame generation that last claimed this slot.
   *
   * A frame counter rather than a boolean, so a mob that is culled this frame
   * keeps its slot instead of being reassigned on the next one.
   */
  seenGeneration: number;
}

const BAR_WORLD_WIDTH = 1.05;
const BAR_WORLD_HEIGHT = 0.11;
/** Gap between the top of the body and the bottom of the bar, in world units. */
const BAR_LIFT = 0.22;
/** Backdrop width as a multiple of the fill width, so there is a visible margin. */
const BAR_PADDING = 1.18;
/** Level chip width as a multiple of the bar height; the chip is a circle. */
const LEVEL_CHIP_SCALE = 1.0;
/** Gap between the bar's left edge and the chip, in world units. */
const LEVEL_CHIP_GAP = 0.06;
/** Above this the number is a data error, not a level; draw no chip. */
const MAX_DRAWN_LEVEL = 99;

/**
 * One canvas texture per distinct LEVEL, shared by every bar on screen.
 *
 * Cached per level and never per mob. Levels are a small authored set — the
 * zone table runs to 12 — while mobs churn constantly, so a texture per bar
 * turns a static readout into a per-frame GPU upload. This is the trap the
 * world labels already paid for once: a canvas texture is a GPU resource, and
 * whoever creates it owns its disposal.
 */
const LEVEL_TEXTURE_CACHE = new Map<number, THREE.CanvasTexture>();

/**
 * Absolute colour for a level, deliberately NOT relative to the player.
 *
 * Grey-green in the low districts, through amber, to red at the authored top.
 * Relative difficulty colouring is the MMORPG convention and is the right
 * eventual answer, but it needs the player's level on this wire and a colour
 * that recomputes when the player levels is a colour nobody learns. This one
 * means the same thing in every district on the map.
 */
function levelColorHex(level: number): number {
  if (level <= 3) return 0x9aa89a;
  if (level <= 6) return 0xb8b060;
  if (level <= 9) return 0xc09048;
  if (level <= 12) return 0xb86048;
  return 0xc04040;
}

function levelTexture(level: number): THREE.CanvasTexture {
  const cached = LEVEL_TEXTURE_CACHE.get(level);
  if (cached) return cached;

  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 64;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.clearRect(0, 0, 64, 64);
    // A dark plate behind the digits. Without it a pale level-1 number over a
    // pale sky is unreadable — the bar beside it has a backdrop for exactly this
    // reason.
    ctx.fillStyle = 'rgba(20, 9, 10, 0.82)';
    ctx.beginPath();
    ctx.arc(32, 32, 29, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#' + levelColorHex(level).toString(16).padStart(6, '0');
    ctx.font = 'bold 36px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(level), 32, 34);
  }

  const texture = new THREE.CanvasTexture(canvas);
  LEVEL_TEXTURE_CACHE.set(level, texture);
  return texture;
}
/**
 * CM-1: bars only within 25 m. Further out a bar is illegible anyway (the
 * distance scale already shrinks it), and every pooled slot claimed beyond
 * melee-plus-a-step is per-frame sprite writes for a fight the player has
 * not joined. Was 60 m.
 */
const DEFAULT_MAX_DISTANCE = 25;
/** CM-1: placement walks at most 10 Hz (see `updateIntervalSeconds`). */
const DEFAULT_UPDATE_INTERVAL_SECONDS = 0.1;
const DEFAULT_SHOW_BELOW = 1;
/**
 * Ceiling on pooled bars, Phase 3.
 *
 * Sized for both populations at once — roughly the authored `populationCap`
 * ceiling of 14 per zone plus the local dummy count, with headroom. Well under
 * the 256-mob simulation cap, because a bar is only ever wanted for a mob the
 * player can see and `maxDistance` is what actually bounds that.
 */
const MAX_BAR_SLOTS = 64;

export class EnemyHealthBars {
  private readonly getScene: () => THREE.Scene | null;
  private readonly getCamera: () => THREE.Camera | null;
  private readonly forEachTarget: EnemyHealthBarsConfig['forEachTarget'];
  // Phase 3. Mutable, NOT readonly, because the second source is attached after
  // construction: the presenter is built in `bootstrapClientRuntime` while this
  // overlay is built inside the director, and the director is constructed
  // first. Readonly would have forced the wiring order to change for a
  // dependency that is genuinely optional.
  private forEachAdditionalTarget: EnemyHealthBarsConfig['forEachAdditionalTarget'];
  /**
   * Non-optional even though the CONFIG key is, because both the constructor
   * and `setAdditionalMobSource` assign a real function unconditionally. The
   * field is never observed while undefined — `walkSource` is only reached
   * behind a `forEachAdditionalTarget` check — so making it optional here would
   * force a redundant guard at a place that cannot be reached in that state.
   */
  private additionalMobHeight: NonNullable<EnemyHealthBarsConfig['additionalMobHeight']>;
  private readonly mobHeight: EnemyHealthBarsConfig['mobHeight'];
  private readonly maxDistanceSq: number;
  private readonly updateIntervalSeconds: number;
  /** Seconds accumulated toward the next placement walk (CM-1 throttle). */
  private throttleAccumulator = Number.POSITIVE_INFINITY;
  /** update() calls skipped by the throttle. Diagnostics only. */
  private throttledFrames = 0;
  private readonly showBelowRatio: number;
  private readonly log: boolean;

  private group: THREE.Group | null = null;
  private readonly slots: BarSlot[] = [];
  /** Reused per frame. Both are mutated, never reallocated. */
  private readonly cameraScratch = new THREE.Vector3();
  private readonly anchorScratch = new THREE.Vector3();
  /** The camera's right axis, used to place the level chip beside the bar. */
  private readonly cameraRight = new THREE.Vector3();
  private renderedCount = 0;
  /**
   * Diagnostics for "there are no bars", which this class cannot report on its own.
   *
   * `updateFrames` counts CALLS, so a caller that never invokes `update()` in the
   * current mode leaves it at 0 while every other field looks healthy — which is
   * precisely the bug this overlay shipped with. The two `*ResolvedLastFrame`
   * flags cover the two early returns in `update()`, and `tally` breaks the
   * per-target filters apart so a dropped mob can be attributed to one of them
   * instead of to the overlay as a whole.
   *
   * All of this is write-only during normal play and read by `getDebugState()`.
   * The tallies are plain integer fields rather than anything clever because the
   * hot path cannot afford an allocation and a counter cannot afford a lookup.
   */
  private updateFrames = 0;
  private sceneResolvedLastFrame = false;
  private cameraResolvedLastFrame = false;
  private readonly tally = { offered: 0, noVisualId: 0, dormant: 0, deadRatio: 0, tooFar: 0, noSlot: 0 };
  /**
   * Monotonic frame counter. Incremented once per `update()` and stamped onto
   * each slot the walk claims; anything not stamped this round is stale.
   *
   * A number and not a boolean deliberately: a mob that is culled in one frame
   * and visible in the next must keep the SAME slot, or fifty bars reassign
   * themselves every time the player turns around.
   */
  private generation = 0;

  constructor(config: EnemyHealthBarsConfig) {
    this.getScene = config.getScene;
    this.getCamera = config.getCamera;
    this.forEachTarget = config.forEachTarget;
    // Phase 3. Both optional, and the height resolver defaults to the primary
    // one rather than to a literal — a pack mob with no resolver of its own
    // should get the same anchor a local dummy would, not a bar at its feet.
    this.forEachAdditionalTarget = config.forEachAdditionalTarget;
    this.additionalMobHeight = config.additionalMobHeight ?? config.mobHeight;
    // `mobHeight` is required, so the old `?? (() => 2)` fallback here was dead
    // code. It read as "a caller may omit this and get 2 m" while the type said
    // the opposite, and 2 m is not even a mob's height any more — the director
    // resolves it per variant now, so a stalker is 1.77 m and a brute is 4.4.
    this.mobHeight = config.mobHeight;
    const maxDistance = config.maxDistance ?? DEFAULT_MAX_DISTANCE;
    this.maxDistanceSq = maxDistance * maxDistance;
    this.updateIntervalSeconds = Math.max(0, config.updateIntervalSeconds ?? DEFAULT_UPDATE_INTERVAL_SECONDS);
    this.showBelowRatio = config.showBelowRatio ?? DEFAULT_SHOW_BELOW;
    this.log = config.enableLogging ?? false;
  }

  /**
   * Attach the server-authoritative pack as a second mob source (Phase 3).
   *
   * Exists because the two objects are built in the wrong order to pass the
   * source through the constructor: the director owns the overlay and is
   * constructed before the presenter exists. Restructuring the director's
   * construction order to fix a cosmetic wiring problem would be a far larger
   * change than an explicit, idempotent setter.
   *
   * Passing `null` detaches. That is not only a teardown nicety — on a P-toggle
   * the world is rebuilt and a stale source would keep walking visual slots
   * that no longer have meshes, which is exactly the kind of failure that only
   * shows up after a restart nobody was watching.
   */
  setAdditionalMobSource(
    forEachTarget: EnemyHealthBarsConfig['forEachAdditionalTarget'],
    mobHeight?: EnemyHealthBarsConfig['additionalMobHeight'],
  ): void {
    // Detaching still has to leave a valid height behind: `update()` checks the
    // source before walking it, so the stale resolver is never called, but a
    // field that is sometimes `undefined` is a field that will be read
    // undefined someday.
    this.additionalMobHeight = mobHeight ?? this.mobHeight;
    this.forEachAdditionalTarget = forEachTarget ?? undefined;
  }

  /**
   * Parented lazily and exactly once.
   *
   * The scene does not exist at construction time — the world is built later and
   * rebuilt on every P-toggle — so the group is created on the first update that
   * actually finds a scene, and then re-parented if the scene changed.
   */
  private ensureGroup(): THREE.Group | null {
    const scene = this.getScene();
    if (!scene) return null;
    if (this.group !== null && this.group.parent === scene) return this.group;
    if (this.group !== null) this.group.removeFromParent();
    this.group = new THREE.Group();
    this.group.name = 'EnemyHealthBars';
    // `renderOrder` and `depthTest: false` put the bars in front of geometry
    // that should occlude them. A bar that vanishes behind its own mob is a bug
    // report waiting to happen, and the bar is thin enough that drawing it over
    // terrain reads as a HUD element rather than as a wallhack.
    this.group.renderOrder = 900;
    scene.add(this.group);
    // NOT behind `this.log`, which is off by default.
    //
    // This is the one piece of evidence that the overlay ever came up, and it was
    // muted on exactly the failure that needed it: `resolveScene` returned null
    // unconditionally in every mode, so this line never ran, and "no bars" reported
    // nothing at all. A once-per-lifetime success message costs one line of console
    // per session and is worth far more than the tidiness of a quiet boot.
    console.log('[EnemyHealthBars] overlay group attached to scene');
    return this.group;
  }

  /** One bar for `ownerId`, taken from the pool or newly built. */
  private acquireSlot(ownerId: string): BarSlot | null {
    for (let i = 0; i < this.slots.length; i += 1) {
      if (this.slots[i].ownerId === ownerId) {
        this.slots[i].seenGeneration = this.generation;
        return this.slots[i];
      }
    }
    for (let i = 0; i < this.slots.length; i += 1) {
      if (this.slots[i].ownerId === null) {
        this.slots[i].ownerId = ownerId;
        this.slots[i].seenGeneration = this.generation;
        return this.slots[i];
      }
    }
    // Hard cap. `maxDistance` already bounds how many bars are VISIBLE, so this
    // is not a rendering budget — it is a guard against the pool growing
    // without bound when the mob id churns. Phase 3 added a second source, and
    // two sources that both churn ids (local dummies respawning, pack mobs dying
    // and the next snapshot reusing a slot) will grow this list by two per
    // event where one source grew it by one. Above the cap the bar is dropped
    // rather than the nearest existing one reassigned, because reassigning
    // would make a visible bar flicker to a different mob.
    if (this.slots.length >= MAX_BAR_SLOTS) return null;
    const slot = this.createSlot(ownerId);
    slot.seenGeneration = this.generation;
    this.slots.push(slot);
    return slot;
  }

  private createSlot(ownerId: string): BarSlot {
    // Read once, after the lazy group build above guarantees a non-null group.
    const group = this.group as THREE.Group;
    const background = new THREE.Sprite(new THREE.SpriteMaterial({
      color: 0x14090a,
      transparent: true,
      opacity: 0.82,
      depthTest: false,
      depthWrite: false,
      // Anchor the bar's left edge so the FILL can grow from the left by
      // scaling x alone. Centred sprites shrink toward the middle, which reads
      // as a bar that empties from both ends.
      sizeAttenuation: true,
    }));
    background.renderOrder = 901;
    background.visible = false;

    const fill = new THREE.Sprite(new THREE.SpriteMaterial({
      // Matches the OGUI `hpFull` the bar is recoloured to on its first frame.
      // The initial value is only visible if a slot is created and never
      // updated, but a wrong default there shows up as a green flash.
      color: 0x6aaa6c,
      transparent: true,
      opacity: 0.95,
      depthTest: false,
      depthWrite: false,
      sizeAttenuation: true,
    }));
    fill.renderOrder = 902;
    fill.visible = false;
    fill.center.set(0, 0.5);

    const levelChip = new THREE.Sprite(new THREE.SpriteMaterial({
      transparent: true,
      opacity: 0.95,
      depthTest: false,
      depthWrite: false,
      sizeAttenuation: true,
    }));
    levelChip.renderOrder = 903;
    levelChip.visible = false;

    group.add(background);
    group.add(fill);
    group.add(levelChip);
    return {
      background,
      fill,
      level: levelChip,
      ownerId,
      seenGeneration: this.generation,
    };
  }

  /**
   * Positions and fills every bar for this frame.
   *
   * Walks the live mob set, so a mob that despawned loses its bar on the very
   * next WALK — the pool slot is released rather than left pointing at a dead
   * entity, which is what would otherwise accumulate a permanent row of
   * full-health bars frozen at their last position. (CM-1: walks are
   * throttled to 10 Hz when the caller supplies dt, so "next frame" above
   * means next walk, at most 100 ms later.)
   */
  update(dtSeconds?: number): void {
    // CM-1 throttle, FIRST — before ensureGroup, so a skipped call costs
    // nothing at all. The accumulator starts at +Infinity so the first call
    // always walks (a bar appearing one interval late after a fight joins
    // would read as the overlay being broken). A caller that supplies no dt
    // (tests, one-shot refreshes) always walks: the throttle is a frame-rate
    // budget for the per-frame caller, not a licence to skip work nobody
    // asked to skip. `updateFrames` still counts throttled calls, so
    // "update ran" diagnostics keep their meaning.
    this.updateFrames += 1;
    if (dtSeconds !== undefined && this.updateIntervalSeconds > 0) {
      this.throttleAccumulator += dtSeconds;
      if (this.throttleAccumulator < this.updateIntervalSeconds) {
        this.throttledFrames += 1;
        return;
      }
      this.throttleAccumulator = 0;
    }
    const group = this.ensureGroup();
    // Recorded BEFORE the early return, because "the update ran but the scene
    // accessor returned null" and "the update never ran" have to be told apart,
    // and `groupAttached` reads false for both.
    this.sceneResolvedLastFrame = group !== null;
    // (`updateFrames` was incremented at the top, before the throttle gate,
    // so throttled calls still count as calls.)
    if (group === null) return;
    const camera = this.getCamera();
    this.cameraResolvedLastFrame = camera !== null;
    if (camera === null) {
      this.hideAll();
      return;
    }

    camera.getWorldPosition(this.cameraScratch);
    // Column 0 of the camera's world matrix IS its right vector, so this is a
    // read and not a derivation. Once per frame rather than once per mob: both
    // billboards face the camera, and an offset along WORLD X would slide the
    // chip across the screen as the player turns.
    this.cameraRight.setFromMatrixColumn(camera.matrixWorld, 0);
    this.generation += 1;
    this.renderedCount = 0;
    // Reset here, after the two early returns, so the tallies describe a frame
    // that actually walked the sources. A stale tally from an earlier frame is
    // worse than none: it reads as data.
    const tally = this.tally;
    tally.offered = 0; tally.noVisualId = 0; tally.dormant = 0;
    tally.deadRatio = 0; tally.tooFar = 0; tally.noSlot = 0;

    this.walkSource(this.forEachTarget, this.mobHeight);
    // Phase 3. Same frame, same pool, same generation counter — so a local
    // dummy and a pack mob cannot both claim one slot in one frame, and a slot
    // freed by one source is reusable by the other.
    // Bound to a local, not tested inline. TypeScript does not carry the
    // narrowing of `this.forEachAdditionalTarget` through the `walkSource` call,
    // so `if (this.forEachAdditionalTarget)` narrowed nothing and the error
    // pointed at the argument rather than at the missing guard — which is the
    // shape of error that invites "fix" by widening the parameter, i.e. by
    // making the source silently optional inside the one method that must not
    // be. A const keeps the check where it belongs.
    const forEachAdditional = this.forEachAdditionalTarget;
    if (forEachAdditional) {
      this.walkSource(forEachAdditional, this.additionalMobHeight);
    }

    // ONCE per frame, after BOTH sources. This is the part that would be easy
    // to get wrong: releasing stale slots inside the per-source walk would let
    // the second source free every slot the first one just claimed, and with
    // local dummies still populating the overlay the second half of the frame
    // would cancel the first half's bars. A single release at the end is what
    // makes "one generation, many sources" mean anything.
    this.releaseStaleSlots();
  }

  /**
   * One source, one pass of the shared slot pool.
   *
   * Split out of `update()` so adding a second population cannot fork the
   * placement maths. The two mob sets are unrelated to each other; the bar
   * geometry they share is not.
   */
  private walkSource(
    forEachTarget: EnemyHealthBarsConfig['forEachTarget'],
    mobHeight: EnemyHealthBarsConfig['mobHeight'],
  ): void {
    forEachTarget((target, ratio) => {
      this.tally.offered += 1;
      const visualId = target.visualEntityId;
      if (!visualId) { this.tally.noVisualId += 1; return; }
      // A dormant mob is parked and hidden; a bar floating over an invisible
      // enemy is the exact artefact this whole system exists to avoid.
      if ((target.spatialTier ?? 'active') === 'dormant') { this.tally.dormant += 1; return; }
      if (ratio <= 0) { this.tally.deadRatio += 1; return; }

      const anchorX = target.position[0];
      const anchorY = target.position[1] + mobHeight(target) + BAR_LIFT;
      const anchorZ = target.position[2];

      const dx = anchorX - this.cameraScratch.x;
      const dy = anchorY - this.cameraScratch.y;
      const dz = anchorZ - this.cameraScratch.z;
      const distanceSq = dx * dx + dy * dy + dz * dz;
      if (distanceSq > this.maxDistanceSq) { this.tally.tooFar += 1; return; }

      // Undamaged (full-health) mobs draw nothing and claim no slot: a bar is
      // the readout of a fight already joined, not a nameplate for every mob
      // in range. Gating before acquisition means unattacked mobs allocate no
      // sprites and cost no per-frame writes; `releaseStaleSlots` frees the
      // slot the frame a mob heals back to full, so a healed bar disappears.
      if (ratio >= this.showBelowRatio) return;

      const slot = this.acquireSlot(visualId);
      if (slot === null) { this.tally.noSlot += 1; return; }

      // The bar scales with the body AND shrinks a little with distance, so a
      // pack of brutes does not turn the screen into a grid of billboards. The
      // floor keeps a far-off bar legible instead of collapsing to a pixel.
      const distance = Math.sqrt(distanceSq);
      const distanceScale = Math.max(0.55, Math.min(1, 26 / Math.max(4, distance)));
      const width = BAR_WORLD_WIDTH * (target.visualScale ?? 1) * distanceScale;
      const height = BAR_WORLD_HEIGHT * (target.visualScale ?? 1) * distanceScale;

      this.anchorScratch.set(anchorX, anchorY, anchorZ);
      slot.background.position.copy(this.anchorScratch);
      slot.background.scale.set(width * BAR_PADDING, height, 1);
      slot.background.visible = true;

      slot.fill.position.copy(this.anchorScratch);
      // The background is CENTRED (0.5, 0.5) and the fill is LEFT-ANCHORED
      // (0, 0.5), so the fill has to be walked back by half the background's
      // WIDTH for their left edges to line up. Shifting by the padding rather
      // than by the full width would leave the bar hanging off to the right of
      // its own backdrop.
      //
      // Along the CAMERA's right axis, not world X: both sprites are billboards,
      // so their local +X maps to screen right. A world-X offset is only a
      // left-edge alignment while the camera happens to face down Z; viewed
      // side-on it slides the fill off its backdrop by the full half-width. The
      // level chip below already offsets this way for the same reason.
      const fillHalfWidth = (width * BAR_PADDING) * 0.5;
      slot.fill.position.x -= this.cameraRight.x * fillHalfWidth;
      slot.fill.position.y -= this.cameraRight.y * fillHalfWidth;
      slot.fill.position.z -= this.cameraRight.z * fillHalfWidth;
      // Fill is full height and full padded width so the green bar flushes the
      // black backdrop on all four sides: half-height, centred, or unpadded
      // would leave black showing above/below/beside the green and read as
      // misaligned.
      slot.fill.scale.set(width * BAR_PADDING * ratio, height, 1);
      // Green while healthy, amber at half, red near death. A single red bar
      // cannot distinguish "one shot from killing it" from "a fresh spawn", and
      // that is the whole decision the player is making.
      //
      // These are the OGUI state colours, not the saturated web defaults they
      // started as. A mob bar is the one enemy health read on screen at all
      // times, and at #d8452f it shouted over a scene it is supposed to sit
      // quietly on top of. Desaturated, it matches the player's own health bar
      // in the corner — so "red" means the same thing in both places.
      const material = slot.fill.material as THREE.SpriteMaterial;
      material.color.setHex(ratio > 0.5 ? 0x6aaa6c : ratio > 0.22 ? 0xb89040 : 0xa84848);
      slot.fill.visible = ratio < this.showBelowRatio;

      // The level chip, left of the bar. Offset along the CAMERA's right axis
      // for the same reason the bar is a billboard: a world-X offset would park
      // the chip on top of the bar whenever the player views it side-on.
      const level = target.level ?? 0;
      const chipMaterial = slot.level.material as THREE.SpriteMaterial;
      if (level > 0 && level <= MAX_DRAWN_LEVEL) {
        const tex = levelTexture(level);
        if (chipMaterial.map !== tex) {
          chipMaterial.map = tex;
          chipMaterial.needsUpdate = true;
        }
        const chipSize = height * LEVEL_CHIP_SCALE;
        const half = (width * BAR_PADDING) * 0.5 + LEVEL_CHIP_GAP + chipSize * 0.5;
        slot.level.position.set(
          anchorX - this.cameraRight.x * half,
          anchorY - this.cameraRight.y * half,
          anchorZ - this.cameraRight.z * half,
        );
        slot.level.scale.set(chipSize, chipSize, 1);
        slot.level.visible = true;
      } else {
        // Cleared, not just hidden: a slot is recycled, and leaving the previous
        // occupant's texture on it means the NEXT mob to borrow the slot shows
        // its predecessor's level for one frame before the map is reassigned.
        if (chipMaterial.map !== null) {
          chipMaterial.map = null;
          chipMaterial.needsUpdate = true;
        }
        slot.level.visible = false;
      }

      this.renderedCount += 1;
    });
  }

  /**
   * Returns every slot not claimed this frame to the pool.
   *
   * Uses a per-frame GENERATION rather than visibility, and that distinction
   * matters. A live mob can legitimately have both sprites hidden this frame —
   * it is at full health, or it is 60 m away — and a visibility test would
   * release its slot, so the next frame would hand it a different one. With
   * fifty mobs churning slots every frame the bars would flicker and the pool
   * would never converge on a stable assignment.
   */
  private releaseStaleSlots(): void {
    for (let i = 0; i < this.slots.length; i += 1) {
      const slot = this.slots[i];
      if (slot.ownerId === null) continue;
      if (slot.seenGeneration === this.generation) continue;
      slot.background.visible = false;
      slot.fill.visible = false;
      slot.level.visible = false;
      slot.ownerId = null;
    }
  }

  private hideAll(): void {
    for (let i = 0; i < this.slots.length; i += 1) {
      const slot = this.slots[i];
      slot.background.visible = false;
      slot.fill.visible = false;
      slot.level.visible = false;
      slot.ownerId = null;
    }
  }

  /**
   * Detaches the group and disposes its materials.
   *
   * Called on mode teardown. The sprites are shared per slot, so disposing is
   * one material per sprite — and NOT skipping it leaks a material per mob per
   * mode change, which is the same class of leak the pack anchor table had.
   */
  dispose(): void {
    for (let i = 0; i < this.slots.length; i += 1) {
      const slot = this.slots[i];
      slot.background.removeFromParent();
      slot.fill.removeFromParent();
      slot.level.removeFromParent();
      (slot.background.material as THREE.Material).dispose();
      (slot.fill.material as THREE.Material).dispose();
      (slot.level.material as THREE.Material).dispose();
    }
    this.slots.length = 0;
    this.group?.removeFromParent();
    this.group = null;
    this.renderedCount = 0;
    // The level textures are MODULE-cached rather than per instance, so they are
    // disposed here too — a mode change that skipped this would leave a canvas
    // texture uploaded on the GPU for every level it ever showed.
    for (const texture of LEVEL_TEXTURE_CACHE.values()) texture.dispose();
    LEVEL_TEXTURE_CACHE.clear();
  }

  /**
   * Per-stage tallies from the last `update()`, plus the frame counter.
   *
   * ADDED BECAUSE THIS CLASS FAILS SILENTLY AND TOTALY. "No bars" has six
   * possible causes between `update()` being called and a sprite being visible —
   * the caller never called it, the scene accessor returned null, the camera was
   * null, the source offered nothing, every target was filtered by tier / ratio /
   * distance, or the pool was exhausted — and `rendered: 0` looks identical in
   * every one of them. Each of those has a different fix, and none of them can be
   * told apart from the outside.
   *
   * `frames` is the discriminator for the first: a director that never calls
   * `update()` in this mode leaves it at 0 while every other number reads
   * perfectly healthy, which is the shape of bug this overlay had.
   */
  getDebugState(): {
    pooled: number;
    rendered: number;
    groupAttached: boolean;
    frames: number;
    sceneResolved: boolean;
    cameraResolved: boolean;
    targetsOffered: number;
    skippedNoVisualId: number;
    skippedDormant: number;
    skippedDeadRatio: number;
    skippedTooFar: number;
    skippedNoSlot: number;
    /** CM-1: update(dt) calls skipped by the 10 Hz throttle. */
    throttledFrames: number;
  } {
    return {
      pooled: this.slots.length,
      rendered: this.renderedCount,
      // `!= null` covers both null and undefined, so a group that was never
      // created reports as detached instead of as attached.
      groupAttached: this.group?.parent != null,
      frames: this.updateFrames,
      sceneResolved: this.sceneResolvedLastFrame,
      cameraResolved: this.cameraResolvedLastFrame,
      targetsOffered: this.tally.offered,
      skippedNoVisualId: this.tally.noVisualId,
      skippedDormant: this.tally.dormant,
      skippedDeadRatio: this.tally.deadRatio,
      skippedTooFar: this.tally.tooFar,
      skippedNoSlot: this.tally.noSlot,
      throttledFrames: this.throttledFrames,
    };
  }
}

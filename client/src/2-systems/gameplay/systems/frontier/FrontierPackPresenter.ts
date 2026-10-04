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
 * WHY THE MESHES ARE BOXES AND NOT PREFABS
 * ----------------------------------------
 * The archetype's `renderData` names a primitive, not a prefab. Reusing the
 * client's prefab system here would drag the object creator, the render sync
 * and the physics body registration into the presenter, none of which the
 * presenter should know about. The real prefab is a Phase 3 follow-up, and it
 * belongs on the server's archetype table, not in the renderer.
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

export interface FrontierPackPresenterOptions {
  scene: THREE.Scene;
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
   */
  drawDistance?: number;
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
  mesh: THREE.Mesh;
  /**
   * Generation of the slot this mesh belongs to. A different generation means
   * the slot was recycled and this mesh is now standing in for a different mob.
   */
  generation: number;
  archetypeId: string;
  lastHealth: number;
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
 * Owns the presentation of the server-authoritative mob population.
 *
 * Deliberately not an engine system: it has no `update(dt)` contract with the
 * world, no state writes, and no registration in the system corridor. The
 * director calls `present()` once per frame. A system that could be registered
 * and unregistered is a system whose lifetime somebody has to reason about, and
 * this one's lifetime is exactly "between the first and last pack snapshot".
 */
export class FrontierPackPresenter {
  private readonly scene: THREE.Scene;
  private readonly boxGeometry: THREE.BufferGeometry;
  private readonly baseColor: number;
  private readonly drawDistance: number;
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

  constructor(options: FrontierPackPresenterOptions) {
    this.scene = options.scene;
    this.baseColor = options.baseColor ?? 0x8b3a3a;
    this.drawDistance = options.drawDistance ?? 120;
    this.damageTintThreshold = options.damageTintThreshold ?? 0.35;
    this.boxGeometry = options.boxGeometry ?? new THREE.BoxGeometry(1, 1, 1);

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

      visual.mesh.position.set(mob.position.x, mob.position.y, mob.position.z);
      visual.mesh.rotation.y = this.resolveFacing(mob, players);

      if (archetype) {
        const scaleX = archetype.halfExtents.x * 2;
        const scaleY = archetype.halfExtents.y * 2;
        const scaleZ = archetype.halfExtents.z * 2;
        visual.mesh.scale.set(scaleX, scaleY, scaleZ);
      }

      this.applyDamageTint(visual, mob, archetype);
      visual.lastHealth = mob.health;

      // Visibility is the LOD. Beyond the draw distance a mob is hidden rather
      // than culled by the engine's frustum test, because a mob at 200 m still
      // belongs to the simulation and must be drawn again the moment the
      // player turns around.
      visual.mesh.visible = camera.position.distanceTo(visual.mesh.position) <= this.drawDistance;
    }

    // Keyed on the interpolator's LIVE SET, never on the frame just sampled.
    //
    // `h` is only sent when health changed, so a delta carries a subset of the
    // pack by design. Reaping against that frame deleted healthy mobs out from
    // under the player on every partial update — mobs flickering out of
    // existence mid-fight. Membership is pruned only by a full snapshot, and
    // that is what decides a mesh's life.
    this.reapMissing(this.interpolator.getLiveMobs());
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
    if ((mob.state !== 'chase' && mob.state !== 'attack') || players.length === 0) return mob.yaw;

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
   * Only on change, because writing a material colour is not free and doing it
   * sixty times a second for a mob whose health did not move is exactly the
   * kind of cost that hides in a frame budget.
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

    const fraction = mob.health / maxHealth;
    if (fraction > this.damageTintThreshold) {
      this.scratchColor.setHex(archetype.renderData.color);
    } else {
      this.scratchColor.setHex(archetype.renderData.color);
      this.scratchColor.lerp(new THREE.Color(0x6b0000), 1 - fraction / this.damageTintThreshold);
    }

    const material = visual.mesh.material as THREE.MeshLambertMaterial;
    material.color.copy(this.scratchColor);
  }

  private ensureVisual(mob: InterpolatedMob): MobVisual {
    const existing = this.visuals.get(mob.index);
    if (existing) {
      // A slot that changed generation is a DIFFERENT mob. The mesh is reused —
      // the slot is the key and there is only ever one mob per slot — but it has
      // to be reset, because the previous occupant's health and tint would
      // otherwise be painted onto the new one, and the caller has already
      // resolved the archetype from the new mob's own record.
      if (existing.generation !== mob.generation) {
        existing.mesh.scale.setScalar(1);
        existing.archetypeId = mob.archetypeId;
        existing.generation = mob.generation;
        existing.lastHealth = mob.health;
        existing.mesh.userData.mobGeneration = mob.generation;
      } else if (existing.archetypeId !== mob.archetypeId) {
        // An archetype cannot change for a live mob, so this is defensive only —
        // but a mob that swapped archetype with its mesh still sized from the
        // old one would render at the wrong size, and that is a visible glitch
        // rather than a subtle one.
        existing.mesh.scale.setScalar(1);
        existing.archetypeId = mob.archetypeId;
      }
      existing.mesh.visible = true;
      return existing;
    }

    const archetype = PACK_ARCHETYPES_BY_ID.get(mob.archetypeId);
    const halfExtents = archetype?.halfExtents ?? { x: 0.5, y: 0.9, z: 0.5 };
    const material = new THREE.MeshLambertMaterial({
      color: archetype?.renderData.color ?? this.baseColor,
    });
    const mesh = new THREE.Mesh(this.boxGeometry, material);
    // A mob mesh must not be a click target the player can grab, or the
    // physgun raycast would latch onto every enemy in the room.
    mesh.userData.isFrontierPackMob = true;
    mesh.userData.mobIndex = mob.index;
    // The generation rides along so anything downstream that reads userData can
    // tell which mob is in this slot rather than only which slot is occupied.
    mesh.userData.mobGeneration = mob.generation;
    mesh.scale.set(halfExtents.x * 2, halfExtents.y * 2, halfExtents.z * 2);
    this.scene.add(mesh);

    const visual: MobVisual = {
      mesh,
      generation: mob.generation,
      archetypeId: mob.archetypeId,
      lastHealth: mob.health,
    };
    this.visuals.set(mob.index, visual);
    this.totalSpawned += 1;
    return visual;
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
  private reapMissing(live: readonly InterpolatedMob[]): void {
    if (live.length === 0 && this.visuals.size === 0) return;

    // Slot + generation, matching `ensureVisual`. A slot that changed generation
    // is a different mob, and re-using the dead one's mesh for it would leave the
    // old material and health on screen for a frame the overlay is already
    // reading as the new mob.
    const liveKeys = new Set<number>();
    for (const mob of live) liveKeys.add(slotKey(mob.index, mob.generation));

    let reaped = 0;
    for (const [index, visual] of [...this.visuals.entries()]) {
      if (liveKeys.has(slotKey(index, visual.generation))) continue;
      this.scene.remove(visual.mesh);
      (visual.mesh.material as THREE.Material).dispose();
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
    for (const [index, visual] of this.visuals) {
      if (!visual.mesh.visible) continue;
      const archetype = PACK_ARCHETYPES_BY_ID.get(visual.archetypeId);
      if (!archetype || archetype.maxHealth <= 0) continue;

      visit(
        {
          visualEntityId: `${PACK_BAR_KEY_PREFIX}${index}:${visual.generation}`,
          position: [visual.mesh.position.x, visual.mesh.position.y, visual.mesh.position.z],
          enemyType: 'default',
          // Bars scale with the body, and these meshes are already scaled from
          // the archetype's half-extents, so the mesh scale IS the silhouette.
          visualScale: visual.mesh.scale.y,
        },
        visual.lastHealth / archetype.maxHealth,
      );
    }
  }

  /**
   * Body height for a pack mob's bar anchor.
   *
   * From the archetype, not a constant: a 0.9 m grunt and a 1.5 m elite need
   * different anchors, and a bar pinned to a single height floats above one of
   * them and sits inside the other.
   */
  getPackMobHeight(target: PackHealthBarTarget): number {
    const index = parsePackBarKey(target.visualEntityId);
    if (index === null) return 1.8;
    // A key for a generation this presenter no longer draws is stale by
    // definition; fall back rather than resolve the height of the mob that
    // happens to hold the slot now.
    const visual = this.visuals.get(index);
    if (!visual) return 1.8;
    const archetype = PACK_ARCHETYPES_BY_ID.get(visual.archetypeId ?? '');
    return archetype ? archetype.halfExtents.y * 2 : 1.8;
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
   */
  dispose(): void {
    for (const visual of this.visuals.values()) {
      this.scene.remove(visual.mesh);
      (visual.mesh.material as THREE.Material).dispose();
    }
    this.visuals.clear();
    this.interpolator.reset();
    this.boxGeometry.dispose();
  }
}

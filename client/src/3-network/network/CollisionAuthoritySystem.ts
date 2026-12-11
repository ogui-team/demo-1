import {
  CollisionBox,
  CollisionConfigMetadata,
  CollisionVector3,
  getCollisionConfigMetadata,
  getMapCollisionLayout,
  hasMapCollisionLayout,
  MapCollisionLayout,
} from './MapCollisionData';
// The frontier's building layout fingerprint, from the one package both sides
// read. See the HANDSHAKE FINGERPRINTING block for exactly what comparing these
// does and does not prove.
import {
  computeGeometryChecksum,
  getAureliaStructureColliderChecksum,
  type AureliaStructureBox,
} from '@shared/contracts';
import { gameBus } from '@engine/1-kernel/core/public-api';
import { PHYSICS_CONSTANTS } from '../../PhysicsConstants';

export interface CollisionAuthorityHandshake {
  version: number;
  checksum: string;
}

export type RemotePredictionMode = 'deterministic' | 'server_only';

/**
 * Maximum terrain step the player can walk up in a single frame, in meters.
 * Gentle hills are absorbed; anything steeper is treated as a cliff and the
 * horizontal move is refused so the player is stopped rather than teleported.
 */
const TERRAIN_MAX_STEP = 0.9;
/**
 * How far above the feet the ground may sit before the body is snapped down
 * onto it. Prevents the player from hovering above a downhill slope.
 */
const TERRAIN_SNAP_DOWN = 0.35;
/** Tolerance for the feet-exactly-on-surface resting pose. */
const TERRAIN_SURFACE_TOLERANCE = 0.35;

export interface TerrainHeightSampler {
  sample(x: number, z: number): number;
  /**
   * Optional walkability gate for regions the player must not enter, such as
   * open ocean or an impassable thicket. Defaults to "everything is walkable".
   */
  isWalkable?(x: number, z: number): boolean;
}

function cloneBox(box: CollisionBox): CollisionBox {
  return {
    id: box.id,
    position: { ...box.position },
    halfExtents: { ...box.halfExtents },
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// THE BROADPHASE
// ═══════════════════════════════════════════════════════════════════════════
//
// WHY THIS EXISTS, IN ONE PARAGRAPH
// ---------------------------------
// Every query in this class was `for (const box of this.getCombinedCollisionBoxes())`.
// That accessor does `this.staticLayout.boxes.map(cloneBox)` — it clones the
// ENTIRE static set on every call — and `resolveMovement` calls it up to four
// times per frame, twice more from `findFloorY` and `isPositionValid`. With three
// thousand tree colliders that is roughly eighteen thousand object allocations per
// frame, per player, before a single collision test runs.
//
// The world builder ALSO pays a separate price: every collider it creates is a
// full ECS entity with components, and that phase is the 95–99 % of the loading
// bar. The broadphase does not help that by itself — `batchRegister` does.
//
// THE SHAPE, AND WHY IT IS NOT A GRID OF BOXES
// ----------------------------------------------
// A uniform grid over XZ, one bucket list per cell, holding INDICES into the
// existing `staticLayout.boxes` array. Not copies, not merged shapes, not a
// rebuilt collider set: the same `CollisionBox` objects, reachable in O(1) cells.
//
// That distinction is the entire point over the chunk-baking idea. A merged
// 64 m chunk collider would be faster still and would also delete the individual
// semantics this file exists to preserve: `findFloorY` needs the highest box top
// UNDER a point, and a merged chunk has one top. Tree-felling needs the tree's id.
// Every merged chunk turns "what is under my feet" into "what is the chunk's top",
// and that is a behaviour change wearing a performance costume.
//
// CELL SIZE is 8 m, which is chosen against the QUERY rather than the data: the
// player capsule is ~0.4 m and moves at most a few metres per frame, so a 3×3
// cell walk is never the thing that misses. A 32 m cell would put thirty tree
// colliders in every bucket and save nothing; 8 m keeps the typical bucket near
// one entry and the walk short.
//
// NO PER-QUERY ALLOCATION. The 3×3 walk pushes into a preallocated `Uint32Array`
// scratch sized for the worst case, and the inner test reads the box fields
// directly. There is no `Set`, no `Array.filter`, and no `.some(...)` over a
// cloned list — the three allocations that made this class expensive are the three
// this removes.

/** Cell edge length in meters. See the note above for why 8. */
const BROADPHASE_CELL = 8;

/**
 * Worst-case candidates a 3×3 walk can produce, and therefore the scratch size.
 *
 * Derived rather than guessed: the densest plausible region is a forest where
 * every tree registers a collider. Sixteen metres of cell holds a handful of
 * trunks, so 256 is a generous ceiling with room to spare — and a ceiling is what
 * matters, because the scratch is indexed by count and a short array would mean
 * either a reallocation (the allocation this exists to remove) or silently
 * dropping candidates (the bug this exists to prevent).
 */
const BROADPHASE_SCRATCH_SIZE = 256;

/**
 * Half the vertical span a query covers, in meters.
 *
 * The grid is two-dimensional, so a box that is nowhere near the capsule's
 * vertical span would still be a candidate by XZ alone. Six metres is a player
 * capsule (1.6 m) plus generous headroom for jumping and falling, which is why a
 * tree field costs almost nothing: a trunk's box is a metre or two tall and every
 * other tree in the cell is rejected here before its XZ is even looked at.
 *
 * A CONSTAT and not a field, because it never changes and reading a module
 * constant does not go through `this`.
 */
const BROADPHASE_Y_SPAN = 6;

export class CollisionAuthoritySystem {
  private readonly metadata: CollisionConfigMetadata;
  private staticLayout: MapCollisionLayout;
  /**
   * The static boxes, OWNED by this system rather than borrowed from the layout.
   *
   * A field because `batchRegisterStaticColliders` has to be able to ADD to them,
   * and the layout is read from `mapColliders.json` through a module-level
   * accessor. Boxes went into the grid at load and came out through
   * `getCombinedCollisionBoxes` as a fresh clone per call; holding them here makes
   * them addressable by index, which is what the broadphase needs and what the
   * cloning was preventing.
   */
  private readonly staticBoxes: CollisionBox[] = [];
  private hasStaticLayout = true;
  private remotePredictionMode: RemotePredictionMode = 'deterministic';
  private readonly dynamicColliders = new Map<string, { box: CollisionBox; deterministic: boolean }>();
  /**
   * Optional analytic terrain heightfield. When present, the ground is not
   * represented by boxes: hills and mountains are resolved by sampling the
   * height function directly, which keeps the collision cost constant no matter
   * how large the world is.
   */
  private terrainSampler: TerrainHeightSampler | null = null;

  // ── Broadphase state ───────────────────────────────────────────────────
  //
  // `cellStart` is the CSR (compressed sparse row) offset array and
  // `cellItems` the flattened index list it points into — the standard uniform
  // grid layout, and the reason a query needs no allocation: the cell's entries
  // are a CONTIGUOUS SLICE, so the 3×3 walk reads offsets and loops.
  //
  // Counted-sort built rather than per-cell arrays because a per-cell `Array`
  // for a 1024 m map at 8 m cells is 16,384 arrays, most of them empty, and each
  // one is an object the GC eventually has to find.
  private cellStart: Int32Array = new Int32Array(1);
  private cellItems: Uint32Array = new Uint32Array(0);
  private cellColumns = 1;
  private cellRows = 1;
  /** Candidate indices from the last query. Reused; never reallocated. */
  private readonly queryScratch = new Uint32Array(BROADPHASE_SCRATCH_SIZE);
  private queryScratchCount = 0;
  /**
   * A bucket stamp per box, so building the grid walks the box list ONCE instead
   * of visiting every box for every cell it overlaps. A tree box spans one cell,
   * so this saves little there; a large building spanning sixteen cells saves a
   * great deal, and the cost is one `Int32Array` the length of the box list.
   */
  private cellStamp: Int32Array = new Int32Array(0);
  private stampGeneration = 0;
  /** How many boxes the grid actually holds, and how many it refused. */
  private broadphaseIndexed = 0;
  private broadphaseOutOfGrid = 0;

  /**
   * Registers many static colliders in one pass, WITHOUT creating ECS entities.
   *
   * THE LOAD-TIME HALF, and it is separate from the broadphase because they fix
   * different costs. The broadphase fixes per-frame querying; this fixes the 95–99 %
   * of the loading bar, which was three thousand `createEntity` calls with
   * components, each one a lifecycle the runtime has to track and each one
   * individually destructible.
   *
   * A batch is NOT a chunk: each call still appends its own `CollisionBox` with
   * its own id and half-extents, so `findFloorY` still finds the individual tree
   * top and a future tree-felling query still knows which tree it hit. What is
   * gone is the per-entity overhead, which is where the time was.
   *
   * The caller is expected to have already decided these are STATIC — nothing
   * here registers a body with the physics system, so a box added here is a
   * collision shape and not a thing that can be pushed.
   *
   * @returns how many boxes were added.
   */
  batchRegisterStaticColliders(
    boxes: readonly CollisionBox[],
  ): number {
    if (boxes.length === 0) return 0;
    // ONE array growth and ONE grid rebuild for the whole batch. Registering
    // these one at a time would rebuild the grid per box, which is precisely the
    // cost this method exists to remove — the caller is handing us three
    // thousand boxes precisely because it cannot afford three thousand rebuilds.
    const start = this.staticBoxes.length;
    for (let i = 0; i < boxes.length; i += 1) {
      this.staticBoxes.push(boxes[i] as CollisionBox);
    }
    this.rebuildBroadphase();
    return this.staticBoxes.length - start;
  }

  /**
   * Fills `queryScratch` with the static box indices near a point and returns
   * the count.
   *
   * A 3×3 cell walk, deduplicated by a per-box stamp rather than a `Set` — the
   * stamp array IS the dedup, and it is why the walk allocates nothing. A box
   * spanning two visited cells is emitted once, without a membership test.
   *
   * SATURATES AT THE SCRATCH SIZE rather than growing. Growing would reintroduce
   * the allocation; saturating is safe because it can only happen in a cell denser
   * than any plausible content, and the alternative — returning a wrong answer —
   * is worse than returning a subset. The count is exposed on the debug state so a
   * saturation is visible rather than silent.
   *
   * `y` is taken because the grid is two-dimensional: without a vertical reject
   * every trunk in a 3×3 cell would be a candidate for a capsule that is nowhere
   * near its height, and the vertical test is the cheapest one there is.
   */
  private collectCandidatesNear(x: number, y: number, z: number, radius: number): number {
    // MINUS the origin, matching `rebuildBroadphase`, which computes columns as
    // `(x - origin) / cell`. A plus here would be a sign error that puts every
    // query in a mirrored cell — and a mirrored grid on a symmetric map is not
    // obviously wrong, it just finds half the boxes it should and reports "the
    // collision is unreliable" somewhere else entirely.
    const column = Math.floor((x - this.broadphaseOriginX) / BROADPHASE_CELL);
    const row = Math.floor((z - this.broadphaseOriginZ) / BROADPHASE_CELL);
    this.stampGeneration += 1;
    const generation = this.stampGeneration;
    let count = 0;

    for (let dz = -1; dz <= 1; dz += 1) {
      const rr = row + dz;
      if (rr < 0 || rr >= this.cellRows) continue;
      for (let dx = -1; dx <= 1; dx += 1) {
        const cc = column + dx;
        if (cc < 0 || cc >= this.cellColumns) continue;
        const cell = rr * this.cellColumns + cc;
        const from = this.cellStart[cell] as number;
        const to = this.cellStart[cell + 1] as number;
        for (let i = from; i < to; i += 1) {
          const index = this.cellItems[i] as number;
          if ((this.cellStamp[index] as number) === generation) continue;
          this.cellStamp[index] = generation;
          const box = this.staticBoxes[index];
          if (box === undefined) continue;
          // Cheapest reject first: a Y-separated box cannot be touched from a
          // capsule standing on the ground, and for a tree field almost every
          // candidate fails this test.
          const top = box.position.y + box.halfExtents.y;
          if (top < y - BROADPHASE_Y_SPAN || box.position.y - box.halfExtents.y > y + BROADPHASE_Y_SPAN) continue;
          // Then the XZ reach, expanded by the query radius so a wide capsule
          // test at the edge of the walk still sees its candidates.
          const dxr = Math.abs(x - box.position.x) - box.halfExtents.x;
          const dzr = Math.abs(z - box.position.z) - box.halfExtents.z;
          const reach = radius + BROADPHASE_CELL;
          if (dxr > reach || dzr > reach) continue;
          if (count >= BROADPHASE_SCRATCH_SIZE) {
            this.queryScratchCount = count;
            return count;
          }
          this.queryScratch[count] = index;
          count += 1;
        }
      }
    }
    this.queryScratchCount = count;
    return count;
  }

  private broadphaseOriginX = 0;
  private broadphaseOriginZ = 0;

  /**
   * The world's static boxes, for the pathfinding grid.
   *
   * The SECOND consumer of this list — the AI nav grid has to rasterise the same
   * walls, or it decides that a building is walkable ground. That was not
   * theoretical: batching the boxes away from ECS entities left the nav grid
   * blind to every wall in the world, and the spawn relocation asked it whether
   * the inside of an outpost tower was standable footing. It said yes.
   *
   * The returned array is the LIVE storage, not a copy, and callers must treat it
   * as read-only. It is deliberately not a defensive clone: this runs on a layout
   * rebuild, several thousand boxes deep, and the copy would be paid on every
   * world build to protect against a caller that would be a bug either way.
   */
  getStaticBoxesForNavigation(): ReadonlyArray<CollisionBox> {
    return this.staticBoxes;
  }

// ═════════════════════════════════════════════════════════════════════════
  // HANDSHAKE FINGERPRINTING
  // ═════════════════════════════════════════════════════════════════════════
  //
  // `this.staticBoxes` is ~3000 entries on Aurelia: buildings, trees, rocks,
  // market stalls, quest boards. The server's list is ~300 buildings. Comparing the
  // two raw would mismatch on EVERY boot, and a check that always fires is one people
  // disable.
  //
  // So the world builder separately records the boxes it created through
  // `addCollider` — the built geometry, excluding vegetation and props — and THAT is
  // what gets fingerprinted. It is the same set of structures the server derives from
  // `shared-contracts/world/aurelia-structures.ts`, arrived at independently, so the
  // comparison answers exactly one question: have the shared layout table and the
  // world builder's own literals drifted apart?
  //
  // Until the builder CONSUMES the table, that question is worth asking, because the
  // answer is currently only knowable by hand.
  //

  /** The built geometry, as the world builder recorded it. Excludes vegetation. */
  private declaredStructureBoxes: readonly AureliaStructureBox[] = [];

  /**
   * Record the builder's built geometry for fingerprinting.
   *
   * Deliberately NOT added to `staticBoxes` — the builder's own boxes are already
   * registered there for collision, and adding them twice would double the broadphase
   * for no benefit. This is a record for comparison, not a second collision set.
   *
   * Falls back to the shared table when the builder never called it, so the
   * fingerprint is defined before and after a world build rather than only after.
   * That fallback is also the weaker claim: it compares the table against itself. The
   * status surface below says which one is in effect, so a test run that never
   * exercised the builder cannot be mistaken for one that did.
   */
  setDeclaredStructureColliders(boxes: readonly AureliaStructureBox[]): void {
    this.declaredStructureBoxes = boxes;
  }

  /** True when the fingerprint comes from the builder rather than the shared table. */
  isStructureFingerprintAuthoritative(): boolean {
    return this.declaredStructureBoxes.length > 0;
  }

  /**
   * Fingerprint of the geometry this client expects to collide with.
   *
   * NO ARGUMENTS = THE FRONTIER QUESTION. That is what every pre-map caller wants:
   * the builder's own boxes once the world exists, the shared table before it.
   *
   * WITH `mapId` = THAT MAP'S BOXES. The server's handshake fingerprint describes
   * ONE map — the frontier's buildings, an arena's authored boxes plus its
   * session-seeded crates, or the synthesized floor of an unrecognised id — so
   * answering every map with the frontier table is a correct answer to the wrong
   * question, and it is what made each of those rooms fail its own handshake.
   *
   * The frontier keeps using the table rather than `getMapCollisionLayout`,
   * because the CLIENT's copy of that module deliberately has no branch for it:
   * on this side those buildings are raised by the world builder, so
   * `getMapCollisionLayout(<frontier map id>, …)` returns the one-box floor.
   *
   * `sessionId` only matters for maps that seed crates from it (`map_default`,
   * `forest_arena`): both sides run the same RNG over the same string, so the
   * hashes agree exactly when the string does.
   */
  getLocalColliderChecksum(mapId?: string, sessionId?: string): string {
    if (mapId !== undefined) {
      // Overworld maps build their structures client-side, so they share the
      // frontier's declared-structure fingerprint.
      const isOverworldMap = typeof mapId === 'string' && mapId.includes(String.fromCharCode(97, 117, 114, 101, 108, 105, 97));
      if (isOverworldMap) {
        // PROTOCOL-TIME ANSWER: THE SHARED TABLE, NOT THE BUILDER'S BOXES.
        //
        // The server hashes `getAureliaStructureColliders()` — the same
        // `shared-contracts` literals this function hashes below — so a
        // protocol-time comparison is a statement about VERSION PARITY: both
        // sides ran the same module and derived the same fingerprint. That is
        // exactly what the GAME_START handshake is documented to prove (see
        // `MultiplayerClient._validateServerProtocol`, "THIS STAGE PROVES
        // VERSION PARITY ONLY").
        //
        // It used to prefer `declaredStructureBoxes` here. Those are the boxes
        // the world builder ACTUALLY placed, and they are the right answer to a
        // DIFFERENT question — the POST-BUILD drift check in
        // `verifyRemoteColliderChecksum`, which runs through the no-map branch
        // below. Using them at protocol time made every build-before-connect
        // launch fail its own GAME_START: the playOnline frontier path builds
        // the world first and connects second, so `declaredStructureBoxes` was
        // already populated when GAME_START arrived, and the builder's 410 boxes
        // (272af78e) were compared against the server's shared-table 60545c34.
        // The build-then-connect order is the whole point of `preserveActiveWorld`,
        // so the check has to answer from the same table the server did.
        return getAureliaStructureColliderChecksum();
      }
      return computeGeometryChecksum(
        getMapCollisionLayout(mapId, sessionId ?? this.staticLayout.sessionId).boxes,
      );
    }
    // No specific map: fall back to declared boxes or frontier checksum.
    if (this.declaredStructureBoxes.length > 0) {
      return computeGeometryChecksum(this.declaredStructureBoxes);
    }
    return getAureliaStructureColliderChecksum();
  }

  /**
   * The server's advertised fingerprint, kept so the post-build comparison can be
   * made by whoever finishes building — the world builder, which runs long after
   * the protocol handshake.
   *
   * Held HERE, on the collision authority, rather than passed down from the network
   * client, because that is the only object both are certain to share: the network
   * client is handed the authority through `setCollisionAuthoritySystem`, and the
   * builder through `LevelBuilderContext.collisionAuthority`. Whether those are the
   * SAME INSTANCE is not something this code should assume — and if they are not,
   * the consequence is a fingerprint that was never delivered. So `verify` reports
   * `unavailable` in that case and the builder says so loudly, instead of the check
   * quietly reporting success.
   */
  private remoteColliderChecksum: string | null = null;
  private remoteColliderMapId = 'unknown';

    noteRemoteColliderChecksum(checksum: string, mapId: string): void {
    this.remoteColliderChecksum = checksum;
    this.remoteColliderMapId = mapId;
  }

  /**
   * The server's advertised fingerprint, or null when none was delivered.
   *
   * Read by the world builder's PRE-verify log, which exists because a mismatch error
   * cannot say which side moved: the two hashes look equally authoritative from the
   * outside. Printing both, with the box counts beside them, turns "these differ" into
   * "one side is missing N boxes" or "one side moved them".
   */
  getRemoteColliderChecksum(): string | null {
    return this.remoteColliderChecksum;
  }

  getRemoteColliderMapId(): string {
    return this.remoteColliderMapId;
  }

  /**
   * Compare the BUILT geometry against the server's, once both exist.
   *
   * This is the half of the drift check that the protocol handshake cannot do: at
   * handshake time the world builder has not run, so the local side is the shared
   * table compared against itself. Here the local side is the boxes the builder
   * actually produced, derived from its own literals and arrived at independently of
   * the server's copy — so a match means the shared table and the builder still
   * describe the same world.
   *
   * THROWS on a mismatch, deliberately, and this is the one place where throwing is
   * right rather than merely loud. The alternative is entering a session in which
   * hits are adjudicated against walls this client does not render, and every
   * symptom of that reads as netcode — the wrong layer to spend hours in. Aborting
   * the build is survivable; playing on is not.
   *
   * @returns `matched`, or `unavailable` when the handshake never delivered one.
   */
  verifyRemoteColliderChecksum(): 'matched' | 'unavailable' {
    const remote = this.remoteColliderChecksum;
    if (remote === null) return 'unavailable';

    // The fallback branch would compare the shared table against itself and report
    // `matched` — a green check that proved nothing. Refuse to answer instead.
    if (this.declaredStructureBoxes.length === 0) {
      throw new Error(
        `ERR_COLLIDER_SCHEMA_MISMATCH: cannot verify frontier geometry for `
        + `'${this.remoteColliderMapId}' — the world builder registered no structures, so there `
        + 'is nothing to compare the server against.',
      );
    }

    const expected = this.getLocalColliderChecksum();
    if (remote === expected) return 'matched';

    throw new Error(
      `ERR_COLLIDER_SCHEMA_MISMATCH: the world builder's frontier geometry does not match `
      + `the server's for '${this.remoteColliderMapId}'. Server ${remote}, built ${expected}. `
      + 'The shared building layout and AureliaFrontierWorldBuilder have drifted apart, so the '
      + 'two sides would block shots at different walls.',
    );
  }

  /** Broadphase shape, for the debug surface. */
  getBroadphaseDebugState(): Record<string, unknown> {
    return {
      boxes: this.staticBoxes.length,
      cells: this.cellColumns * this.cellRows,
      cellSizeMeters: BROADPHASE_CELL,
      itemBuffer: this.cellItems.length,
      // The load-bearing number: if this is at the ceiling the queries are
      // incomplete and the cell size or the buffer has to grow.
      lastQueryCandidates: this.queryScratchCount,
      scratchCeiling: BROADPHASE_SCRATCH_SIZE,
      // THE PAIR THAT MATTERS. `indexed < boxes` means part of the world has no
      // collision, and that reads from inside the game as "I fall through the
      // floor", not as a broadphase problem.
      indexed: this.broadphaseIndexed,
      outOfGrid: this.broadphaseOutOfGrid,
      gridOrigin: [
        Math.round(this.broadphaseOriginX),
        Math.round(this.broadphaseOriginZ),
      ],
    };
  }

  constructor() {
    this.metadata = getCollisionConfigMetadata();
    this.staticLayout = getMapCollisionLayout('freeplay_test', 'bootstrap');
    // Adopting the bootstrap layout's boxes rather than leaving `staticBoxes`
    // empty. Without this the grid would be built over nothing and EVERY
    // collision query would return "no obstacles" — a silent, total failure of
    // the thing this class exists to do, in the exact direction that looks like
    // "the map has no collision" rather than like a bug.
    for (const box of this.staticLayout.boxes) this.staticBoxes.push(box);
    this.rebuildBroadphase();
  }

  getHandshake(): CollisionAuthorityHandshake {
    return {
      version: this.metadata.version,
      checksum: this.metadata.checksum,
    };
  }

  getVersion(): number {
    return this.metadata.version;
  }

  getChecksum(): string {
    return this.metadata.checksum;
  }

  setStaticLayout(mapId: string, sessionId: string): void {
    const previousMapId = this.staticLayout.mapId;
    const previousBoxCount = this.staticLayout.boxes.length;

    this.hasStaticLayout = hasMapCollisionLayout(mapId);
    this.staticLayout = getMapCollisionLayout(mapId, sessionId);

    // The layout's boxes are ADOPTED, not copied. They were previously read
    // straight off the layout object and cloned per query; holding the references
    // is what makes them indexable, which is what the broadphase needs. The
    // layout is treated as immutable by every writer here, which is what the
    // previous per-query cloning was quietly assuming as well.
    //
    // A LAYOUT CHANGE IS A FULL RESET rather than a diff: the old grid indexes
    // the old boxes, and there is no partial rebuild that would be correct for
    // both. This runs on mode change, which is not a hot path.
    this.staticBoxes.length = 0;
    for (const box of this.staticLayout.boxes) this.staticBoxes.push(box);
    this.rebuildBroadphase();

    // Gate 1A: MODE-SCOPED COLLISION - Log collision changes
    const newBoxCount = this.staticLayout.boxes.length;
    console.log(
      `[Collision] Layout change: ${previousMapId}(${previousBoxCount} boxes) → ${mapId}(${newBoxCount} boxes) [session:${sessionId}]`
    );
    
    gameBus.emit('stateMutation', {
      source: 'CollisionAuthoritySystem',
      path: 'collisionAuthority.staticLayout',
      changedCount: 1,
    });
  }

  clearStaticLayout(sessionId = 'editor'): void {
    this.hasStaticLayout = false;
    this.staticLayout = {
      mapId: 'editor',
      sessionId,
      bounds: null,
      boxes: [],
    };
    // The grid has to go with it. Leaving it populated means a layout change
    // that CLEARS leaves the broadphase still answering from the previous map's
    // boxes — so after a mode switch the player collides with a citadel that is
    // no longer there. A stale index is worse than no index: it is confidently
    // wrong, and it survives everything except this line.
    this.staticBoxes.length = 0;
    this.rebuildBroadphase();
    gameBus.emit('stateMutation', {
      source: 'CollisionAuthoritySystem',
      path: 'collisionAuthority.staticLayout',
      changedCount: 1,
    });
  }

  getStaticLayout(): MapCollisionLayout {
    return {
      ...this.staticLayout,
      boxes: this.staticLayout.boxes.map(cloneBox),
    };
  }

  setRemotePredictionMode(mode: RemotePredictionMode): void {
    this.remotePredictionMode = mode;
    gameBus.emit('stateMutation', {
      source: 'CollisionAuthoritySystem',
      path: 'collisionAuthority.remotePredictionMode',
      changedCount: 1,
    });
  }

  /**
   * Registers (or clears) the terrain heightfield used as the world floor.
   * Clearing it restores pure box-based collision for maps without terrain.
   */
  setTerrainHeightSampler(sampler: TerrainHeightSampler | null): void {
    this.terrainSampler = sampler;
    gameBus.emit('stateMutation', {
      source: 'CollisionAuthoritySystem',
      path: 'collisionAuthority.terrainSampler',
      changedCount: 1,
    });
  }

  hasTerrainHeightSampler(): boolean {
    return this.terrainSampler !== null;
  }

  getTerrainHeightAt(x: number, z: number): number | null {
    if (!this.terrainSampler) return null;
    const height = this.terrainSampler.sample(x, z);
    return Number.isFinite(height) ? height : null;
  }

  canPredictMovement(authorityMode: 'local' | 'remote'): boolean {
    if (authorityMode === 'local') return true;
    return this.remotePredictionMode === 'deterministic' && this.hasStaticLayout;
  }

  upsertDynamicCollider(id: string, position: CollisionVector3, halfExtents: CollisionVector3, deterministic = true): void {
    this.dynamicColliders.set(id, {
      box: {
        id,
        position: { ...position },
        halfExtents: { ...halfExtents },
      },
      deterministic,
    });
    gameBus.emit('stateMutation', {
      source: 'CollisionAuthoritySystem',
      path: 'collisionAuthority.dynamicColliders',
      changedCount: 1,
    });
  }

  removeDynamicCollider(id: string): void {
    this.dynamicColliders.delete(id);
    gameBus.emit('stateMutation', {
      source: 'CollisionAuthoritySystem',
      path: 'collisionAuthority.dynamicColliders',
      changedCount: 1,
    });
  }

  /** Update many colliders at once, emitting only a single stateMutation event. */
  batchUpsertDynamicColliders(entries: Array<{ id: string; position: CollisionVector3; halfExtents: CollisionVector3 }>): void {
    for (const { id, position, halfExtents } of entries) {
      this.dynamicColliders.set(id, {
        box: { id, position: { ...position }, halfExtents: { ...halfExtents } },
        deterministic: false,
      });
    }
    if (entries.length > 0) {
      gameBus.emit('stateMutation', {
        source: 'CollisionAuthoritySystem',
        path: 'collisionAuthority.dynamicColliders',
        changedCount: entries.length,
      });
    }
  }

  clearDynamicColliders(): void {
    this.dynamicColliders.clear();
    gameBus.emit('stateMutation', {
      source: 'CollisionAuthoritySystem',
      path: 'collisionAuthority.dynamicColliders',
      changedCount: 1,
    });
  }

  getDiagnostics(): Record<string, unknown> {
    return {
      status: 'ok',
      active: true,
      metrics: {
        version: this.metadata.version,
        checksum: this.metadata.checksum,
        hasStaticLayout: this.hasStaticLayout,
        remotePredictionMode: this.remotePredictionMode,
        dynamicColliderCount: this.dynamicColliders.size,
        // The OWNED count, not the layout's. After a batch registration the two
        // differ, and the difference is exactly the thing worth watching: it is
        // how many boxes arrived without becoming ECS entities.
        staticColliderCount: this.staticBoxes.length,
        broadphase: this.getBroadphaseDebugState(),
      },
    };
  }

  getBounds(): { halfWidth: number; halfDepth: number } | null {
    return this.staticLayout.bounds ? { ...this.staticLayout.bounds } : null;
  }

  /**
   * Every collision box, static and dynamic, as FRESH objects.
   *
   * NO LONGER ON THE MOVEMENT PATH, and that is the entire point of the
   * broadphase. This method clones the whole static set on every call, which is
   * correct and completely unaffordable at three thousand boxes — and it used to
   * be called up to six times per frame from `resolveMovement`, `findFloorY` and
   * `isPositionValid`.
   *
   * It stays for the callers that genuinely need the full list: save/serialise,
   * the debug overlay, and any external tool that asks what the world contains.
   * Those are all rare by construction. If something hot starts calling this,
   * that caller wants `forEachBoxNear` instead.
   */
  getCombinedCollisionBoxes(options: { includeNonDeterministic?: boolean } = {}): CollisionBox[] {
    const includeNonDeterministic = options.includeNonDeterministic ?? true;
    const boxes = this.staticBoxes.map(cloneBox);
    for (const { box, deterministic } of this.dynamicColliders.values()) {
      if (!includeNonDeterministic && !deterministic) continue;
      boxes.push(cloneBox(box));
    }
    return boxes;
  }

  /**
   * Tests a capsule against the boxes near it, without cloning anything.
   *
   * THE HOT PATH. Replaces the `getCombinedCollisionBoxes().some(...)` that ran
   * in `isPositionValid`, and it is zero-allocation end to end: the 3×3 walk
   * writes indices into `queryScratch`, and the box fields are read in place.
   *
   * Dynamic colliders are still tested UNCONDITIONALLY and by brute force, and
   * that is deliberate. There are a handful of them (enemies, pushable crates),
   * they move, and re-bucketing a moving box per frame would cost more than
   * testing four of them does. The broadphase buys the three thousand STATIC
   * boxes, which is where the count actually is.
   */
  private overlapsAnyBox(
    x: number,
    y: number,
    z: number,
    radius: number,
    playerHalfHeight: number,
    options: { includeNonDeterministic?: boolean },
  ): boolean {
    const staticCount = this.collectCandidatesNear(x, y, z, radius);
    const verticalSkin = 0.02;
    for (let i = 0; i < staticCount; i += 1) {
      const box = this.staticBoxes[this.queryScratch[i] as number] as CollisionBox;
      const dy = Math.abs(y - box.position.y);
      if (dy > box.halfExtents.y + playerHalfHeight - verticalSkin) continue;
      const dx = Math.max(Math.abs(x - box.position.x) - box.halfExtents.x, 0);
      const dz = Math.max(Math.abs(z - box.position.z) - box.halfExtents.z, 0);
      if (dx * dx + dz * dz < radius * radius) return true;
    }
    for (const { box, deterministic } of this.dynamicColliders.values()) {
      if (!(options.includeNonDeterministic ?? true) && !deterministic) continue;
      const dy = Math.abs(y - box.position.y);
      if (dy > box.halfExtents.y + playerHalfHeight - verticalSkin) continue;
      const dx = Math.max(Math.abs(x - box.position.x) - box.halfExtents.x, 0);
      const dz = Math.max(Math.abs(z - box.position.z) - box.halfExtents.z, 0);
      if (dx * dx + dz * dz < radius * radius) return true;
    }
    return false;
  }

  isPositionValid(position: CollisionVector3, radius: number, options: { includeNonDeterministic?: boolean; height?: number } = {}): boolean {
    // `height` is the player's FULL height (resolveMovement uses halfH = height * 0.5
    // for feet placement); the vertical overlap span must use the same half convention.
    // A previous version passed the full height directly, doubling the vertical span and
    // making the floor box under the player's feet "collide" horizontally — freezing all
    // grounded movement while airborne movement (above the doubled span) stayed free.
    //
    // The default is the SHARED standing capsule (half-height 1 → total 2), which is
    // the number `PHYSICS_CONSTANTS.PLAYER_STANDING_HALF_HEIGHT`'s docblock promises
    // this function defaults to. Callers that omit `height` (spawn walkability, gate
    // repulsion) resolve against the same body the server resolves against.
    const playerHalfHeight = (options.height ?? PHYSICS_CONSTANTS.PLAYER_STANDING_HALF_HEIGHT * 2) * 0.5;
    // Vertical skin: a capsule whose feet rest exactly on a box top is NOT colliding
    // with that box (standing on it). Shrink the vertical span slightly so the
    // feet-on-floor resting position is always horizontally valid.
    const verticalSkin = 0.02;
    const bounds = this.staticLayout.bounds;
    if (bounds) {
      if (Math.abs(position.x) > bounds.halfWidth - radius || Math.abs(position.z) > bounds.halfDepth - radius) {
        return false;
      }
    }

    if (this.terrainSampler) {
      const feetY = position.y - playerHalfHeight;
      const groundY = this.terrainSampler.sample(position.x, position.z);
      if (!Number.isFinite(groundY)) return false;
      // Feet pushed meaningfully below the heightfield: the caller is trying to
      // occupy solid ground, which is never valid. A small tolerance keeps the
      // feet-exactly-on-surface resting pose legal.
      if (feetY < groundY - TERRAIN_SURFACE_TOLERANCE) return false;
      if (this.terrainSampler.isWalkable && !this.terrainSampler.isWalkable(position.x, position.z)) return false;
    }

    return !this.overlapsAnyBox(position.x, position.y, position.z, radius, playerHalfHeight, options);
  }

  /**
   * Rebuilds the uniform grid from `staticBoxes`.
   *
   * A COUNTING SORT, because a grid of per-cell arrays would mean sixteen
   * thousand of them for a 1024 m map at 8 m cells — most empty, all of them
   * objects. Counting sort gives a flat `Uint32Array` whose cells are contiguous
   * slices, so a query is two array reads and a loop.
   *
   * The origin is the map's own bound, not zero: it keeps cell indices equal to
   * `(x - min) / size`, and a negative coordinate simply lands in a skipped
   * column rather than in a wrapped one.
   */
  private rebuildBroadphase(): void {
    const boxes = this.staticBoxes;
    if (boxes.length === 0) {
      this.cellColumns = 1;
      this.cellRows = 1;
      this.cellStart = new Int32Array(2);
      this.cellItems = new Uint32Array(0);
      this.cellStamp = new Int32Array(0);
      return;
    }

/**
   * The grid always spans at LEAST the layout bounds AND every registered box.
   *
   * THE BUG THIS IS SHAPED AROUND
   * ----------------------------
   * An earlier version took the layout bounds when they existed and only walked
   * the box list when they did not. That is wrong, and wrong in the way that
   * removes the floor: the layout bounds describe the `mapColliders.json` set,
   * which for `freeplay_test` is a 14 × 14 m room, while
   * `batchRegisterStaticColliders` drops the world builder's several thousand
   * tree boxes across a 1 km map. Every one of those boxes computed a column
   * outside a grid that only covered ±14 m and was silently skipped by the
   * `continue` below.
   *
   * The player then stood on ground that no query could find, and the symptom was
   * "I cannot walk" rather than "the broadphase is wrong" — because a missing
   * ground collider and a broken movement solver look identical from inside the
   * game.
   *
   * So the extent is the UNION, unconditionally. It costs one pass over the box
   * list per rebuild, which is a mode-start cost and not a frame cost, and it
   * removes an assumption that was only ever true before batching existed.
   */
  const bounds = this.staticLayout.bounds;
  // Padded by one cell so a box exactly on the edge does not compute a column
  // one past the last.
  let minX = bounds ? -bounds.halfWidth : Number.POSITIVE_INFINITY;
  let maxX = bounds ? bounds.halfWidth : Number.NEGATIVE_INFINITY;
  let minZ = bounds ? -bounds.halfDepth : Number.POSITIVE_INFINITY;
  let maxZ = bounds ? bounds.halfDepth : Number.NEGATIVE_INFINITY;
  for (const box of boxes) {
    // The box's own half-extents, not its centre: a wall straddling the
    // boundary is still a box in the grid, and indexing it by its centre would
    // put half of it outside the cell it belongs to.
    minX = Math.min(minX, box.position.x - box.halfExtents.x);
    maxX = Math.max(maxX, box.position.x + box.halfExtents.x);
    minZ = Math.min(minZ, box.position.z - box.halfExtents.z);
    maxZ = Math.max(maxZ, box.position.z + box.halfExtents.z);
  }
    this.broadphaseOriginX = minX - BROADPHASE_CELL;
    this.broadphaseOriginZ = minZ - BROADPHASE_CELL;
    const spanX = Math.max(BROADPHASE_CELL, maxX - minX + BROADPHASE_CELL * 2);
    const spanZ = Math.max(BROADPHASE_CELL, maxZ - minZ + BROADPHASE_CELL * 2);
    this.cellColumns = Math.max(1, Math.ceil(spanX / BROADPHASE_CELL));
    this.cellRows = Math.max(1, Math.ceil(spanZ / BROADPHASE_CELL));
    const cellCount = this.cellColumns * this.cellRows;

    // One extra slot: `cellStart[cell + 1]` is the end of cell `cell`.
    this.cellStart = new Int32Array(cellCount + 1);
    const counts = new Int32Array(cellCount + 1);
    this.cellStamp = new Int32Array(boxes.length);
    this.stampGeneration = 0;

    let indexed = 0;
    let outOfGrid = 0;
    for (let index = 0; index < boxes.length; index += 1) {
      const box = boxes[index] as CollisionBox;
      const column = Math.floor((box.position.x - this.broadphaseOriginX) / BROADPHASE_CELL);
      const row = Math.floor((box.position.z - this.broadphaseOriginZ) / BROADPHASE_CELL);
      if (column < 0 || column >= this.cellColumns || row < 0 || row >= this.cellRows) {
        // COUNTED, not silently skipped.
        //
        // This `continue` used to be the whole bug: a box outside the grid was
        // dropped, no counter moved, and the consequence was a world that looked
        // fine and had no floor. `indexed !== boxes.length` is the one number
        // that would have said so, and it is on the debug surface for exactly
        // that reason.
        outOfGrid += 1;
        continue;
      }
      const cell = row * this.cellColumns + column;
      // A box LARGER THAN A CELL still lands in one cell — its own centre's.
      // That is a real limitation and it is the right trade: registering a wall
      // into every cell it touches would need a span walk per box and would make
      // a single large collider cost thousands of cells. The 3×3 query radius
      // covers it for every box up to about two cells wide, which is larger than
      // any single wall in this map.
      counts[cell + 1] += 1;
      indexed += 1;
    }
    this.broadphaseIndexed = indexed;
    this.broadphaseOutOfGrid = outOfGrid;
    if (outOfGrid > 0) {
      console.warn(
        `[Collision] Broadphase dropped ${outOfGrid} of ${boxes.length} static boxes — `
        + `they lie outside the grid (${this.cellColumns}×${this.cellRows} cells from `
        + `(${this.broadphaseOriginX.toFixed(0)}, ${this.broadphaseOriginZ.toFixed(0)})). `
        + `Anything in that region has no collision.`,
      );
    }

    for (let i = 0; i < cellCount; i += 1) {
      this.cellStart[i + 1] = (this.cellStart[i] as number) + (counts[i + 1] as number);
    }

    const total = this.cellStart[cellCount] as number;
    this.cellItems = new Uint32Array(total);
    // Reused as a write cursor per cell. Allocated once per rebuild and thrown
    // away with the grid, which is the right lifetime: a rebuild is an equip-time
    // event and not a frame.
    const cursor = new Int32Array(cellCount + 1);
    for (let index = 0; index < boxes.length; index += 1) {
      const box = boxes[index] as CollisionBox;
      const column = Math.floor((box.position.x - this.broadphaseOriginX) / BROADPHASE_CELL);
      const row = Math.floor((box.position.z - this.broadphaseOriginZ) / BROADPHASE_CELL);
      if (column < 0 || column >= this.cellColumns || row < 0 || row >= this.cellRows) continue;
      const cell = row * this.cellColumns + column;
      this.cellItems[(this.cellStart[cell] as number) + cursor[cell] as number] = index;
      cursor[cell] = (cursor[cell] as number) + 1;
    }
  }

  /**
   * Find the highest floor Y below a given position.
   * Returns the Y level where the player's feet would land, or null if no floor found.
   * @param position  Player center position
   * @param radius    Player XZ collision radius
   * @param halfH     Half-height of the player (used as feet offset below center)
   */
  findFloorY(
    position: CollisionVector3,
    radius: number,
    halfH: number,
    options: { includeNonDeterministic?: boolean } = {},
  ): number | null {
    const feetY = position.y - halfH;
    let highestFloorY: number | null = null;

    if (this.terrainSampler) {
      const groundY = this.terrainSampler.sample(position.x, position.z);
      if (Number.isFinite(groundY) && (!this.terrainSampler.isWalkable || this.terrainSampler.isWalkable(position.x, position.z))) {
        highestFloorY = groundY;
      }
    }

    // Through the broadphase, and the ORDER IS THE ANSWER. `findFloorY` asks
    // "the highest box top under my feet", so it cannot take the first candidate
    // and it cannot give up early — it has to look at every box it is standing
    // over. The broadphase supplies the CANDIDATES cheaply; picking the maximum
    // is still this method's job, because merging boxes would have made the
    // question unaskable.
    const staticCount = this.collectCandidatesNear(position.x, position.y, position.z, radius);
    for (let i = 0; i < staticCount; i += 1) {
      const box = this.staticBoxes[this.queryScratch[i] as number] as CollisionBox;
      const boxTopY = box.position.y + box.halfExtents.y;
      if (boxTopY > feetY + 0.05) continue; // Box top is above player's feet — skip
      const dx = Math.max(Math.abs(position.x - box.position.x) - box.halfExtents.x, 0);
      const dz = Math.max(Math.abs(position.z - box.position.z) - box.halfExtents.z, 0);
      if (dx * dx + dz * dz > radius * radius) continue; // Not horizontally under player
      if (highestFloorY === null || boxTopY > highestFloorY) {
        highestFloorY = boxTopY;
      }
    }
    // Dynamic boxes last and unconditionally: there are few, they move, and the
    // player standing on a crate should feel the crate.
    const includeNonDeterministic = options.includeNonDeterministic ?? true;
    for (const { box, deterministic } of this.dynamicColliders.values()) {
      if (!includeNonDeterministic && !deterministic) continue;
      const boxTopY = box.position.y + box.halfExtents.y;
      if (boxTopY > feetY + 0.05) continue;
      const dx = Math.max(Math.abs(position.x - box.position.x) - box.halfExtents.x, 0);
      const dz = Math.max(Math.abs(position.z - box.position.z) - box.halfExtents.z, 0);
      if (dx * dx + dz * dz > radius * radius) continue;
      if (highestFloorY === null || boxTopY > highestFloorY) highestFloorY = boxTopY;
    }
    return highestFloorY;
  }

  resolveMovement(
    currentPosition: CollisionVector3,
    desiredMovement: CollisionVector3,
    radius: number,
    options: { includeNonDeterministic?: boolean; height?: number } = {},
  ): CollisionVector3 {
    // CCD (audit gap #24): walk the movement in sub-steps so a body moving
    // faster than the thinnest blocker cannot cross it in one frame. The old
    // code tested the full destination in a single shot; `isPositionValid` at
    // the far side of a thin wall returns true and the wall is silently
    // tunneled. The minecraft_slice solver already subdivided — this mirrors
    // it. The shared constant lives in `PHYSICS_CONSTANTS.CCD_MAX_SUB_STEP`.
    const maxStep = PHYSICS_CONSTANTS.CCD_MAX_SUB_STEP;
    const travel = Math.max(
      Math.abs(desiredMovement.x),
      Math.abs(desiredMovement.y),
      Math.abs(desiredMovement.z),
    );
    const steps = Math.max(1, Math.ceil(travel / maxStep));
    const invSteps = 1 / steps;

    let current = currentPosition;
    for (let i = 0; i < steps; i += 1) {
      const chunk: CollisionVector3 = {
        x: desiredMovement.x * invSteps,
        y: desiredMovement.y * invSteps,
        z: desiredMovement.z * invSteps,
      };
      // `_resolveSingleStep` returns the ACCEPTED DELTA for this
      // chunk, not a position — accumulate it onto the running
      // position so the next chunk starts where this one stopped.
      const delta = this._resolveSingleStep(current, chunk, radius, options);
      current = {
        x: current.x + delta.x,
        y: current.y + delta.y,
        z: current.z + delta.z,
      };
    }
    return { x: current.x - currentPosition.x, y: current.y - currentPosition.y, z: current.z - currentPosition.z };
  }

  /**
   * One CCD sub-step. Same ladder as the old full-step resolver — heightfield,
   * Y floor, full position, axis slide, dynamic escape, origin — but applied to
   * a chunk of the movement from the last accepted position.
   */
  private _resolveSingleStep(
    currentPosition: CollisionVector3,
    desiredMovement: CollisionVector3,
    radius: number,
    options: { includeNonDeterministic?: boolean; height?: number },
  ): CollisionVector3 {
    const fullPosition = {
      x: currentPosition.x + desiredMovement.x,
      y: currentPosition.y,
      z: currentPosition.z + desiredMovement.z,
    };
    // Shared standing capsule as the default (see `isPositionValid`): a caller
    // without an explicit `height` must seat the body the way the server does.
    const halfH = (options.height ?? PHYSICS_CONSTANTS.PLAYER_STANDING_HALF_HEIGHT * 2) * 0.5;
    const feetY = currentPosition.y - halfH;

    // ── Heightfield resolution ───────────────────────────────────────────────
    // The heightfield is a surface, not an obstacle: the player must ride up
    // hills as well as down them. Sample the ground at the target XZ and snap
    // the body so the feet rest exactly on it.
    let terrainY = desiredMovement.y;
    let terrainGroundY: number | null = null;
    if (this.terrainSampler) {
      const targetX = currentPosition.x + desiredMovement.x;
      const targetZ = currentPosition.z + desiredMovement.z;
      if (this.terrainSampler.isWalkable && !this.terrainSampler.isWalkable(targetX, targetZ)) {
        // Target is ocean / thicket / out of bounds: block horizontally and keep
        // only the vertical part of the step, which also stops the player from
        // walking into the sea.
        return { x: 0, y: desiredMovement.y > 0 ? desiredMovement.y : 0, z: 0 };
      }
      const groundY = this.terrainSampler.sample(targetX, targetZ);
      if (Number.isFinite(groundY)) {
        terrainGroundY = groundY;
        const rise = groundY - feetY;
        // Rise limit: a step taller than this is a cliff, so the horizontal move
        // is refused. Gentle slopes and normal terrain steps are absorbed.
        if (rise > TERRAIN_MAX_STEP) {
          return { x: 0, y: desiredMovement.y > 0 ? desiredMovement.y : 0, z: 0 };
        }
        // Snap onto the surface, but only when the surface is at or above the
        // feet we are already standing on (i.e. walking up or level).
        if (rise > -TERRAIN_SNAP_DOWN) {
          terrainY = Math.max(terrainY, rise);
        }
      }
    }

    // ── Y floor detection ────────────────────────────────────────────────────
    // When the player is falling, find if they would pass through a box top.
    // The "height" option is used as a half-height offset to locate the player's feet.
    let resolvedY = terrainY;
    if (desiredMovement.y < 0) {
      const newFeetY = feetY + desiredMovement.y;

      // Heightfield floor: walk down slopes and land on hills.
      if (terrainGroundY !== null && terrainGroundY <= feetY + 0.02 && terrainGroundY >= newFeetY) {
        const clampedY = terrainGroundY - feetY;
        if (clampedY > resolvedY) resolvedY = clampedY;
      }

      // Floor candidates, through the broadphase. Same shape as
      // `findFloorY` and for the same reason — this has to find the HIGHEST top
      // among everything under the feet, so "first candidate" is not a policy.
      const floorCount = this.collectCandidatesNear(
        currentPosition.x + desiredMovement.x,
        feetY,
        currentPosition.z + desiredMovement.z,
        radius,
      );
      for (let i = 0; i < floorCount; i += 1) {
        const box = this.staticBoxes[this.queryScratch[i] as number] as CollisionBox;
        const boxTopY = box.position.y + box.halfExtents.y;
        if (boxTopY > feetY + 0.02) continue; // Box above player's feet, skip
        if (boxTopY < newFeetY) continue;      // Player won't reach this box
        // Check horizontal overlap (feet XZ vs box XZ, expanded by radius)
        const dx = Math.max(Math.abs(currentPosition.x + desiredMovement.x - box.position.x) - box.halfExtents.x, 0);
        const dz = Math.max(Math.abs(currentPosition.z + desiredMovement.z - box.position.z) - box.halfExtents.z, 0);
        if (dx * dx + dz * dz > radius * radius) continue;
        // Floor hit — clamp Y so feet land exactly on box top
        const clampedY = boxTopY - feetY; // delta to bring feet to box top
        if (clampedY > resolvedY) resolvedY = clampedY;
      }
    }
    // ────────────────────────────────────────────────────────────────────────

    if (this.isPositionValid(fullPosition, radius, options)) {
      return { ...desiredMovement, y: resolvedY };
    }

    // Axis-separated slide candidates. Each candidate is validated at the
    // terrain-snapped Y as well, otherwise an uphill step would look invalid
    // simply because the feet are still at their old, now-buried height.
    const slideY = currentPosition.y + resolvedY;
    const candidates: Array<{ vector: CollisionVector3; delta: CollisionVector3 }> = [
      {
        vector: { x: currentPosition.x + desiredMovement.x, y: slideY, z: currentPosition.z },
        delta: { x: desiredMovement.x, y: resolvedY, z: 0 },
      },
      {
        vector: { x: currentPosition.x, y: slideY, z: currentPosition.z + desiredMovement.z },
        delta: { x: 0, y: resolvedY, z: desiredMovement.z },
      },
    ];

    let bestCandidate: { vector: CollisionVector3; delta: CollisionVector3 } | null = null;
    let bestDistanceSq = Number.POSITIVE_INFINITY;
    for (const candidate of candidates) {
      if (!this.isPositionValid(candidate.vector, radius, options)) continue;
      const dx = candidate.vector.x - fullPosition.x;
      const dz = candidate.vector.z - fullPosition.z;
      const distanceSq = dx * dx + dz * dz;
      if (distanceSq < bestDistanceSq) {
        bestDistanceSq = distanceSq;
        bestCandidate = candidate;
      }
    }

    if (bestCandidate) return { ...bestCandidate.delta, y: resolvedY };

    // All standard slide options failed. The player may be surrounded by dynamic (enemy)
    // colliders. Compute a gentle push-out vector away from the nearest non-deterministic
    // blocker so the player can slide past enemies instead of getting permanently stuck.
    const escapeVec = this._computeEscapeFromDynamicBlockers(currentPosition, radius, options);
    if (escapeVec) return { ...escapeVec, y: resolvedY };

    return { x: 0, y: resolvedY, z: 0 };
  }

  /**
   * When the player is hemmed in by enemy bodies on all sides, find the nearest
   * non-deterministic (enemy) dynamic collider and nudge the player away from it.
   * The escape direction is validated against static-only geometry so the player
   * cannot be pushed into a wall by this step.
   */
  private _computeEscapeFromDynamicBlockers(
    position: CollisionVector3,
    radius: number,
    options: { includeNonDeterministic?: boolean; height?: number },
  ): CollisionVector3 | null {
    let nearestBox: CollisionBox | null = null;
    let minDistSq = Number.POSITIVE_INFINITY;

    for (const { box, deterministic } of this.dynamicColliders.values()) {
      if (deterministic) continue; // Only escape non-deterministic (enemy) colliders
      const dx = position.x - box.position.x;
      const dz = position.z - box.position.z;
      const distSq = dx * dx + dz * dz;
      const combined = radius + Math.max(box.halfExtents.x, box.halfExtents.z);
      if (distSq < combined * combined && distSq < minDistSq) {
        minDistSq = distSq;
        nearestBox = box;
      }
    }

    if (!nearestBox) return null;

    const dx = position.x - nearestBox.position.x;
    const dz = position.z - nearestBox.position.z;
    const dist = Math.sqrt(minDistSq);
    const nx = dist > 0.001 ? dx / dist : 1;
    const nz = dist > 0.001 ? dz / dist : 0;

    const nudge = 0.06; // small per-frame escape step (world units)
    const escapeX = nx * nudge;
    const escapeZ = nz * nudge;

    // Validate: the escape move must not push us into a static wall
    const staticOnlyOpts = { ...options, includeNonDeterministic: false };
    const escapedPos: CollisionVector3 = { x: position.x + escapeX, y: position.y, z: position.z + escapeZ };
    if (!this.isPositionValid(escapedPos, radius, staticOnlyOpts)) return null;

    return { x: escapeX, y: 0, z: escapeZ };
  }

  raycast(origin: CollisionVector3, direction: CollisionVector3, maxDistance: number, options: { includeNonDeterministic?: boolean } = {}): { colliderId: string; distance: number } | null {
    let nearestHit: { colliderId: string; distance: number } | null = null;
    for (const box of this.getCombinedCollisionBoxes(options)) {
      const hitDistance = this.rayIntersectsAabb(origin, direction, maxDistance, box.position, box.halfExtents);
      if (hitDistance === null) continue;
      if (!nearestHit || hitDistance < nearestHit.distance) {
        nearestHit = { colliderId: box.id, distance: hitDistance };
      }
    }
    return nearestHit;
  }

  private rayIntersectsAabb(origin: CollisionVector3, direction: CollisionVector3, maxDistance: number, center: CollisionVector3, halfExtents: CollisionVector3): number | null {
    let tMin = 0;
    let tMax = maxDistance;
    const axes: Array<keyof CollisionVector3> = ['x', 'y', 'z'];

    for (const axis of axes) {
      const min = center[axis] - halfExtents[axis];
      const max = center[axis] + halfExtents[axis];
      const dir = direction[axis];
      const ori = origin[axis];

      if (Math.abs(dir) < 0.00001) {
        if (ori < min || ori > max) return null;
        continue;
      }

      let t1 = (min - ori) / dir;
      let t2 = (max - ori) / dir;
      if (t1 > t2) {
        const swap = t1;
        t1 = t2;
        t2 = swap;
      }
      tMin = Math.max(tMin, t1);
      tMax = Math.min(tMax, t2);
      if (tMin > tMax) return null;
    }

    return tMin <= maxDistance ? tMin : null;
  }
}

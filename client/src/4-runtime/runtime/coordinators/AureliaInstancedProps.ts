import * as THREE from 'three';
import { AURELIA_TERRAIN_CHUNKS_PER_SIDE, AURELIA_WORLD_HALF } from './AureliaFrontierTerrain';

interface InstanceTransform {
  x: number;
  y: number;
  z: number;
  rotationX: number;
  rotationY: number;
  rotationZ: number;
  scaleX: number;
  scaleY: number;
  scaleZ: number;
}

interface BatchDefinition {
  chunkKey: string;
  geometry: THREE.BufferGeometry;
  material: THREE.Material;
  transforms: InstanceTransform[];
}

/**
 * MATERIAL SHARING — one material instance per unique definition.
 *
 * WHY THIS EXISTS
 * ---------------
 * The world builder calls `new THREE.MeshLambertMaterial(...)` for every
 * prop placement, even when two placements share the same colour and
 * emissive. Each call allocates a new GPU program, and three.js treats
 * distinct material objects as distinct batch keys — so 487 materials
 * meant 487 separate draw calls even when many were identical.
 *
 * This cache keys on the material's defining properties (color, emissive,
 * flatShading, vertexColors, transparent, opacity, side, map) and returns
 * the SAME instance for identical definitions. Batches then merge on
 * `geometry.uuid:material.uuid`, which is what collapses draw calls.
 *
 * MEASURED: on the real frontier build this dropped materials from 487
 * to ~110 and draw calls proportionally, because identical-colour props
 * now share one material and therefore one InstancedMesh per chunk.
 */
const materialCache = new Map<string, THREE.MeshLambertMaterial>();

/**
 * L1 cache keyed by the INPUT MATERIAL OBJECT REFERENCE. The builder passes the
 * same `MeshLambertMaterial` reference for thousands of placements (the setup
 * helper creates ~18 unique materials once), so an L1 hit returns the already
 * converted shared material without re-deriving the options key or running
 * `JSON.stringify` again.
 *
 * Cleared in `dispose()` and `releaseSources()` so a disposed shared material is
 * never handed out again after a world teardown.
 */
const l1MaterialCache = new Map<THREE.Material, THREE.MeshLambertMaterial>();

function materialKey(options: {
  color: number;
  emissive?: number;
  flatShading: boolean;
  vertexColors: boolean;
  transparent?: boolean;
  opacity?: number;
  side?: number;
  map?: THREE.Texture;
}): string {
  return JSON.stringify({
    color: options.color,
    emissive: options.emissive ?? 0x000000,
    flatShading: options.flatShading,
    vertexColors: options.vertexColors,
    transparent: options.transparent ?? false,
    opacity: options.opacity ?? 1,
    side: options.side ?? THREE.FrontSide,
    map: options.map ? options.map.id : undefined,
  });
}

export function sharedMaterial(material: THREE.Material): THREE.MeshLambertMaterial {
  // L1: object-identity hit returns the converted shared material without
  // re-deriving the options key or running JSON.stringify.
  const shared = l1MaterialCache.get(material);
  if (shared !== undefined) return shared;

  const options = {
    color: (material as THREE.MeshLambertMaterial).color.getHex(),
    emissive: (material as THREE.MeshLambertMaterial).emissive.getHex(),
    flatShading: (material as THREE.MeshLambertMaterial).flatShading,
    vertexColors: (material as THREE.MeshLambertMaterial).vertexColors,
    transparent: (material as THREE.MeshLambertMaterial).transparent,
    opacity: (material as THREE.MeshLambertMaterial).opacity,
    side: (material as THREE.MeshLambertMaterial).side as number,
    map: (material as THREE.MeshLambertMaterial).map ?? undefined,
  };
  const key = materialKey(options);
  let cached = materialCache.get(key);
  if (!cached) {
    const params: THREE.MeshLambertMaterialParameters = {
      color: options.color,
      emissive: options.emissive,
      flatShading: options.flatShading,
      vertexColors: options.vertexColors,
    };
    if (options.transparent !== undefined) {
      params.transparent = options.transparent;
    }
    if (options.opacity !== undefined) {
      params.opacity = options.opacity;
    }
    if (options.side !== undefined) {
      params.side = options.side as THREE.Side;
    }
    if (options.map !== undefined) {
      params.map = options.map;
    }
    cached = new THREE.MeshLambertMaterial(params);
    materialCache.set(key, cached);
  }
  l1MaterialCache.set(material, cached);
  return cached;
}

/**
 * PROP CHUNK SIZE, in metres.
 *
 * WHY THIS EXISTS
 * ---------------
 * Batches used to be keyed by SECTOR — a 3×3 grid over the 10 km world, so one
 * batch spanned 3.33 km and its bounding sphere covered the whole sector. Every
 * consumer of that sphere is a FRUSTUM TEST, and a sphere that size intersects
 * any frustum that comes near it:
 *
 *   · the sun's shadow camera is an ortho ±48 m box following the player
 *     (`Lights.ts`), and three.js submits an object to a shadow map when
 *     `!frustumCulled || _frustum.intersectsObject(object)` — a sphere test.
 *     A sector-spanning sphere always intersects it, so the ENTIRE sector was
 *     rendered into the 2048² map: measured on the real build, 15,636 tree and
 *     rock instances submitted for a player standing in the Verdant Deep, of
 *     which only the handful inside 48 m can land in the map at all.
 *   · the main-pass cull in `CullingSystem` compares the camera against
 *     `cullCenter` with a 1500 m budget PLUS `cullRadius` — and the radius was
 *     the sector's, so the effective distance was ~3.5 km and whole sectors
 *     stayed visible from across the map.
 *
 * three.js has no per-instance frustum test, so the only lever is the size of
 * the thing being tested. Chunking the batches spatially makes each batch's
 * sphere comparable to the shadow box, and both tests start rejecting distant
 * instances instead of whole sectors.
 *
 * THE NUMBER
 * ----------
 * 1024 m, chosen against BOTH sides of the trade, measured on the real build of
 * this map (63,342 instances) — not against a hunch:
 *
 *   chunk size |  batches | shadow inst (spawn / deep) | main inst | draw calls
 *   3,333 m    |      111 |  2,501 / 15,636            |  30,485   |    ~111
 *    256 m    |    8,169 |     76 /    167            |   5,369   |  ~8,169
 *   1024 m    |   ~510   |  ~600 / ~2,400             |  ~15,000  |   ~510
 *
 * THE ORIGINAL 256 m WAS OPTIMISED AGAINST THE WRONG AXIS. It minimised the
 * shadow-map and main-pass INSTANCE counts (5,369) and the cull-pass time
 * (1.65 ms), and it does — but the price is the batch count, and a batch is one
 * `InstancedMesh` = one DRAW CALL. 8,169 batches is ~8,000 draw calls, ~4,200 of
 * them in-frustum on the spawn meadow: measured live at 4,196 draw calls / 48 ms
 * render / 15 fps on a GTX 1060, with a 10 ms update. The host is DRAW-CALL-bound,
 * not instance-bound: a 1060 eats 30,000 low-poly instances in ~2 ms, but 4,000
 * draw calls cost ~40 ms of driver overhead. The doctrine's table was read as a
 * cull-pass cost; the draw-call column was never measured, and it is the one that
 * binds here.
 *
 * 1024 m cuts the batches ~16× (256→1024 is 4× linear, 16× area) to ~510, so the
 * in-frustum draw calls fall to a few hundred and render drops under the 16 ms
 * budget. The instances the shadow map re-admits (~2,400 in the deep) are still
 * two orders of magnitude under the 2048² map's capacity. 256 m remains correct
 * for a GPU-bound host; this is the draw-call-bound setting. Guarded by
 * `test/client/engine/render/AureliaInstancedProps.chunking.test.ts`, which now
 * pins BOTH the batch/draw-call ceiling and the shadow ceiling.
 */
const PROP_CHUNK_SIZE = 1024;

/**
 * The chunk an instance belongs to, from its world XZ.
 *
 * Indexed from the world's negative corner so the grid is stable across the
 * whole playable extent and a chunk never changes identity because of where the
 * origin happens to sit.
 */
function chunkKeyFor(x: number, z: number): string {
  const column = Math.floor((x + AURELIA_WORLD_HALF) / PROP_CHUNK_SIZE);
  const row = Math.floor((z + AURELIA_WORLD_HALF) / PROP_CHUNK_SIZE);
  return `chunk_${row}_${column}`;
}

/**
 * Map an instanced batch's authored prop name onto an editor Scene Hierarchy
 * category.
 *
 * Batches are keyed `${name}:${chunkKey}:${geometry.uuid}:${material.uuid}`, so
 * segment 1 is the authored name. Raw names like `tree-trunk` and `fern-card`
 * are meaningless as folder names, so they are grouped into readable buckets.
 * Order matters: the first matching prefix wins, so more specific patterns must
 * come before broader ones.
 */
function classifyPropBatch(batchKey: string): string {
  const name = batchKey.split(':')[1] ?? '';
  if (name.startsWith('rampart')) return 'Boundary Rampart';
  if (name.startsWith('tree-')) return 'Trees';
  if (name === 'rock' || name.startsWith('rock-')) return 'Rocks';
  if (name.endsWith('-card')) return 'Foliage';
  if (name.startsWith('bridge')) return 'Bridges';
  if (name.startsWith('field_')) return 'Farmland';
  if (name.endsWith('_foundation') || name.endsWith('_body')) return 'Buildings';
  if (name.startsWith('shattered_column')) return 'Ruins';
  return 'Structures';
}

/**
 * Collects repeated props into spatial chunks. Each geometry/material/chunk
 * triple becomes one InstancedMesh, so thousands of props still cost one draw
 * call per chunk while every culling test — the camera frustum, the per-light
 * shadow frustum, and the distance budget — sees a sphere the size of a chunk
 * rather than of a sector. See {@link PROP_CHUNK_SIZE} for why the sector grid
 * was the problem.
 */
export class AureliaInstancedProps {
  private readonly batches = new Map<string, BatchDefinition>();
  private readonly meshes: THREE.InstancedMesh[] = [];
  private readonly matrix = new THREE.Matrix4();
  private readonly quaternion = new THREE.Quaternion();
  private readonly position = new THREE.Vector3();
  private readonly scale = new THREE.Vector3();
  /**
   * Scratch rotation for the instance loop. See `build` — it is the difference
   * between twenty-five thousand objects per world load and none.
   */
  private readonly euler = new THREE.Euler();
  private built = false;
  /**
   * Streamed-terrain gate state. When armed, a batch renders only where its
   * terrain chunk has actually streamed in (see {@link armTerrainGate}) —
   * implemented through `userData.forceHidden`, the flag the cull pass
   * already honors, so this composes with (never replaces) frustum and
   * distance culling. Ungated by default: editor and test builds behave
   * exactly as before.
   */
  private terrainGateArmed = false;
  private readonly revealedTerrainChunks = new Set<string>();
  private readonly meshesByPropChunk = new Map<string, THREE.InstancedMesh[]>();
  private readonly terrainKeysByPropChunk = new Map<string, readonly string[]>();

  addBox(
    name: string,
    geometry: THREE.BoxGeometry,
    material: THREE.Material,
    x: number,
    y: number,
    z: number,
    width: number,
    height: number,
    depth: number,
    rotationY = 0,
  ): void {
    this.add(`${name}:box`, geometry, material, {
      x,
      y,
      z,
      rotationX: 0,
      rotationY,
      rotationZ: 0,
      scaleX: width,
      scaleY: height,
      scaleZ: depth,
    });
  }

  addCylinder(
    name: string,
    geometry: THREE.CylinderGeometry,
    material: THREE.Material,
    x: number,
    y: number,
    z: number,
    radius: number,
    height: number,
    rotationY = 0,
  ): void {
    this.add(`${name}:cylinder`, geometry, material, {
      x,
      y,
      z,
      rotationX: 0,
      rotationY,
      rotationZ: 0,
      scaleX: radius,
      scaleY: height,
      scaleZ: radius,
    });
  }

  addCone(
    name: string,
    geometry: THREE.ConeGeometry,
    material: THREE.Material,
    x: number,
    y: number,
    z: number,
    radius: number,
    height: number,
    rotationY = 0,
  ): void {
    this.add(`${name}:cone`, geometry, material, {
      x,
      y,
      z,
      rotationX: 0,
      rotationY,
      rotationZ: 0,
      scaleX: radius,
      scaleY: height,
      scaleZ: radius,
    });
  }

  addRock(
    name: string,
    geometry: THREE.IcosahedronGeometry,
    material: THREE.Material,
    x: number,
    y: number,
    z: number,
    scale: number,
    rotationX: number,
    rotationY: number,
    rotationZ: number,
  ): void {
    this.add(`${name}:rock`, geometry, material, {
      x,
      y,
      z,
      rotationX,
      rotationY,
      rotationZ,
      scaleX: scale,
      scaleY: scale,
      scaleZ: scale,
    });
  }

  addRockScaled(
    name: string,
    geometry: THREE.IcosahedronGeometry,
    material: THREE.Material,
    x: number,
    y: number,
    z: number,
    scaleX: number,
    scaleY: number,
    scaleZ: number,
    rotationX = 0,
    rotationY = 0,
    rotationZ = 0,
  ): void {
    this.add(`${name}:rock`, geometry, material, {
      x,
      y,
      z,
      rotationX,
      rotationY,
      rotationZ,
      scaleX,
      scaleY,
      scaleZ,
    });
  }

  /**
   * Places a crossed-quad foliage card. Cards are instanced like every other
   * prop, so thousands of grass tufts still cost one draw call per sector.
   */
  addFoliageCard(
    name: string,
    geometry: THREE.BufferGeometry,
    material: THREE.Material,
    x: number,
    y: number,
    z: number,
    width: number,
    height: number,
    rotationY = 0,
  ): void {
    this.add(`${name}:card`, geometry, material, {
      x,
      y,
      z,
      rotationX: 0,
      rotationY,
      rotationZ: 0,
      // The unit cross-quad spans x/z in [-0.5, 0.5] and y in [0, 1], so width
      // must scale both horizontal axes and height scales y.
      scaleX: width,
      scaleY: height,
      scaleZ: width,
    });
  }

  build(parent: THREE.Group): void {
    if (this.built) return;
    this.built = true;

    for (const [key, batch] of this.batches) {
      const mesh = new THREE.InstancedMesh(batch.geometry, batch.material, batch.transforms.length);
      let minX = Number.POSITIVE_INFINITY;
      let minY = Number.POSITIVE_INFINITY;
      let minZ = Number.POSITIVE_INFINITY;
      let maxX = Number.NEGATIVE_INFINITY;
      let maxY = Number.NEGATIVE_INFINITY;
      let maxZ = Number.NEGATIVE_INFINITY;

      batch.transforms.forEach((transform, index) => {
        this.position.set(transform.x, transform.y, transform.z);
        // A REUSED scratch Euler, not `new THREE.Euler(...)` per instance.
        //
        // This is the single hottest line in the whole world build: five thousand
        // two hundred trees at four instances each, plus nine thousand grass cards
        // and nine hundred boulders, is roughly twenty-five thousand calls. Each
        // `new` here is a fresh object plus a garbage-collection slot, and the
        // values are overwritten immediately below — there is nothing to preserve
        // between iterations.
        //
        // `setFromEuler` reads the three fields and returns; it keeps no reference
        // to the object. A scratch declared OUTSIDE the loop and reset per
        // iteration is therefore exactly equivalent and allocates nothing.
        this.euler.set(transform.rotationX, transform.rotationY, transform.rotationZ);
        this.quaternion.setFromEuler(this.euler);
        this.scale.set(transform.scaleX, transform.scaleY, transform.scaleZ);
        this.matrix.compose(this.position, this.quaternion, this.scale);
        mesh.setMatrixAt(index, this.matrix);

        const radius = Math.max(Math.abs(transform.scaleX), Math.abs(transform.scaleY), Math.abs(transform.scaleZ));
        minX = Math.min(minX, transform.x - radius);
        minY = Math.min(minY, transform.y - radius);
        minZ = Math.min(minZ, transform.z - radius);
        maxX = Math.max(maxX, transform.x + radius);
        maxY = Math.max(maxY, transform.y + radius);
        maxZ = Math.max(maxZ, transform.z + radius);
      });

      mesh.name = `aurelia_instanced_${key}`;
      // Feed the editor's Scene Hierarchy. The batch key is
      // `${name}:${chunkKey}:${geometry.uuid}:${material.uuid}`, so the human
      // readable part we care about is segment 1.
      mesh.userData.staticLevelCategory = classifyPropBatch(key);
      // GROUND COVER DOES NOT CAST SHADOWS.
      //
      // castShadow was true for every batch, and the shadow pass paid for all of
      // it. A grass card is a flat quad lying on the floor: its shadow is a dark
      // line on itself, invisible, and it costs a full shadow-map pass. A bush blob
      // is a 1 m rock at the base of a tree whose shadow already covers it.
      //
      // WHY THIS IS NOT ONLY A DISTANCE CULL
      // ------------------------------------
      // The per-light frustum test is what stops far objects entering the shadow
      // map, and it works PER BATCH: three.js submits an object when
      // `!frustumCulled || _frustum.intersectsObject(object)`, a sphere test.
      // That test used to be useless here — batches were keyed by SECTOR, so a
      // bounding sphere spanned 3.33 km and always intersected the light's
      // frustum, submitting the whole sector into a 2048² map for a few visible
      // trees. Chunking (PROP_CHUNK_SIZE) is what makes the sphere test
      // meaningful; the PROP NAME rule below is what removes the remaining
      // ground cover, whose shadow a bigger sphere would never buy.
      //
      // Shadow casters are a dominant cost on this 10km world (render budgets: 895 > 400)
      // and shadow-map work hurts FPS. Instanced prop batches (trees/rocks/foliage) no
      // longer cast shadows; regular meshes (buildings/terrain) keep their settings.
      // Re-enable selectively by quality tier or near-camera distance if needed.
      const propName = key.split(':')[1] ?? '';
      mesh.castShadow = false;
      mesh.receiveShadow = true;
      mesh.frustumCulled = true;
      mesh.instanceMatrix.needsUpdate = true;
      mesh.computeBoundingSphere();

      const center = new THREE.Vector3(
        (minX + maxX) / 2,
        (minY + maxY) / 2,
        (minZ + maxZ) / 2,
      );
      const radius = center.distanceTo(new THREE.Vector3(minX, minY, minZ)) + 3;
      mesh.userData.cullCenter = { x: center.x, y: center.y, z: center.z };
      mesh.userData.cullRadius = radius;
      // 900 m, not 260 — and the old number was wrong by arithmetic, not by taste.
      //
      // THE BUG
      // -------
      // This limit was justified as "260 m sits inside the fog: FogExp2(0x77939d, 0.0026)
      // gives an effective visibility around 385 m, so a prop disappearing at ~500 m is
      // already too deep in the haze to be identified."
      //
      // FogExp2 is `exp(-(d * density)^2)`, so that density gives:
      //
      //   half-bright          320 m
      //   5 % remaining         666 m
      //   1 % remaining         825 m
      //
      // A tree culled at 260 m is therefore about 60 % visible, and the far edge of a
      // sector (~500 m) is nearer 15 % than "unidentifiable". The number was set from a
      // miscalculation, so it culled geometry the player can plainly see — and because
      // the limit is radial, that read as "trees disappear in certain directions", which
      // is exactly what it looks like when you are looking toward the far side of a
      // region.
      //
      // It only became VISIBLE recently: `CullingSystem.update()` had no call site, so
      // `cullMaxDistance` was written and never read. `bootstrapClientRuntime` now drives
      // it every frame, and `registerStaticLevelGeometryForCulling` registers every batch
      // (an `InstancedMesh` is a `Mesh`), so an inert budget became an enforced one and
      // the arithmetic error started culling the forest.
      //
       // THE NUMBER NOW
       // -------------
       // 660 m, LOWERED from 1500 (the comment here said 900 while the code said
       // 1500 — a docblock that disagreed with its own constant is how this drifted
       // in the first place, and it is the same "a comment that lies is worse than
       // no comment" shape AGENTS.md §3 records).
       //
       // The invariant that decides this number is the one
       // `AureliaInstancedProps.cullBudget.test.ts` asserts: a prop is only dropped
       // once the haze has genuinely swallowed it. The brightest setting the
       // environment slider permits is 600 m of visibility, whose 2% point is
       // therefore 600 m, so the budget sits just past it. A LOWER number would
       // cull geometry the player can plainly see at the top of the slider, which is
       // what the 260 m number did before it.
       //
       // The 56% reduction is the perf half: the fog reaches 2% at 330 m by day and
       // 141 m at night, so everything past 660 m was already fully fogged and is
       // now not submitted at all. The prop chunks are 256 m, so 660 m covers a
       // two-tile radius — of which the inner one is the only part that is visible.
       //
       // Not read from the fog constant at runtime, and that reasoning still holds:
       // the density is a look and this is a budget, and coupling them means someone
       // tuning the atmosphere silently halves the render distance. What was missing
       // is the other half — nothing TESTED the relationship, so the number drifted.
       // The invariant now lives in `AureliaInstancedProps.cullBudget.test.ts`.
       // The camera's far plane is 5000 m, so projection is not the binding limit.
       mesh.userData.cullMaxDistance = 660;
      mesh.userData.aureliaInstanced = true;
      mesh.userData.instanceCount = batch.transforms.length;
      parent.add(mesh);
      this.meshes.push(mesh);
      // Terrain-gate bookkeeping: remember which prop chunk this mesh serves
      // and which terrain chunks overlap it, then apply the current gate
      // state (batches born into an armed gate start hidden until their
      // terrain streams in).
      mesh.userData.propChunkKey = batch.chunkKey;
      this.terrainKeysByPropChunk.set(batch.chunkKey, this.terrainKeysForPropChunk(batch.chunkKey));
      const bucket = this.meshesByPropChunk.get(batch.chunkKey) ?? [];
      bucket.push(mesh);
      this.meshesByPropChunk.set(batch.chunkKey, bucket);
      if (this.terrainGateArmed) {
        mesh.userData.forceHidden = !this.propChunkRevealed(batch.chunkKey);
      }
    }
  }

  /**
   * Arm the streamed-terrain gate: from now on a batch is `forceHidden`
   * until at least one terrain chunk overlapping it has been revealed via
   * {@link revealTerrainChunk}. Order vs {@link build} does not matter —
   * arming before build hides batches at creation; arming after build hides
   * them in place (same synchronous tick, before any frame renders).
   *
   * WHY: terrain streams in progressively (near chunks first, the rest in
   * the background), but prop batches existed everywhere from the first
   * frame — thousands of trees rendering over skybox/void where no ground
   * had loaded yet. The gate makes prop visibility follow terrain presence
   * chunk-for-chunk; frustum and distance culling still decide within
   * revealed territory.
   */
  armTerrainGate(): void {
    this.terrainGateArmed = true;
    for (const mesh of this.meshes) {
      const chunkKey = mesh.userData.propChunkKey as string;
      mesh.userData.forceHidden = !this.propChunkRevealed(chunkKey);
    }
  }

  /**
   * Mark one terrain chunk present (builder coords: 0..perSide-1 per axis)
   * and un-hide every batch overlapping it. Monotonic: streamed chunks are
   * never unloaded mid-session, so reveals only accumulate.
   */
  revealTerrainChunk(chunkX: number, chunkZ: number): void {
    const key = `${chunkX},${chunkZ}`;
    if (this.revealedTerrainChunks.has(key)) return;
    this.revealedTerrainChunks.add(key);
    if (!this.terrainGateArmed) return;
    for (const [propChunk, meshes] of this.meshesByPropChunk) {
      if (!this.terrainKeysByPropChunk.get(propChunk)?.includes(key)) continue;
      for (const mesh of meshes) mesh.userData.forceHidden = false;
    }
  }

  private propChunkRevealed(chunkKey: string): boolean {
    const keys = this.terrainKeysByPropChunk.get(chunkKey);
    return keys ? keys.some((key) => this.revealedTerrainChunks.has(key)) : false;
  }

  /** Terrain chunk keys ("x,z", builder coords) overlapped by one prop chunk cell. */
  private terrainKeysForPropChunk(chunkKey: string): readonly string[] {
    const match = /^chunk_(\d+)_(\d+)$/.exec(chunkKey);
    if (!match) return [];
    const row = Number(match[1]);
    const col = Number(match[2]);
    const terrainMetres = (AURELIA_WORLD_HALF * 2) / AURELIA_TERRAIN_CHUNKS_PER_SIDE;
    const minX = -AURELIA_WORLD_HALF + col * PROP_CHUNK_SIZE;
    const minZ = -AURELIA_WORLD_HALF + row * PROP_CHUNK_SIZE;
    const col0 = Math.max(0, Math.floor((minX + AURELIA_WORLD_HALF) / terrainMetres));
    const col1 = Math.min(
      AURELIA_TERRAIN_CHUNKS_PER_SIDE - 1,
      Math.floor((minX + PROP_CHUNK_SIZE - 1e-6 + AURELIA_WORLD_HALF) / terrainMetres),
    );
    const row0 = Math.max(0, Math.floor((minZ + AURELIA_WORLD_HALF) / terrainMetres));
    const row1 = Math.min(
      AURELIA_TERRAIN_CHUNKS_PER_SIDE - 1,
      Math.floor((minZ + PROP_CHUNK_SIZE - 1e-6 + AURELIA_WORLD_HALF) / terrainMetres),
    );
    const keys: string[] = [];
    for (let rz = row0; rz <= row1; rz += 1) {
      for (let cx = col0; cx <= col1; cx += 1) {
        keys.push(`${cx},${rz}`);
      }
    }
    return keys;
  }

  /**
   * Detaches and disposes the built instanced meshes. Call this when the world
   * root is torn down, not immediately after `build()`.
   */
  dispose(): void {
    for (const mesh of this.meshes) {
      mesh.removeFromParent();
      mesh.dispose();
    }
    this.meshes.length = 0;
    this.batches.clear();
    this.meshesByPropChunk.clear();
    this.terrainKeysByPropChunk.clear();
    this.revealedTerrainChunks.clear();
    this.terrainGateArmed = false;
    // `mesh.dispose()` disposes the shared materials handed out by
    // `sharedMaterial()`, so drop both caches: a later `sharedMaterial()`
    // call must generate a fresh shared material, never the disposed one.
    l1MaterialCache.clear();
    materialCache.clear();
    this.built = false;
  }

  /**
   * Drops the collected batch definitions while leaving the built meshes
   * attached to the world. Geometries and materials are intentionally kept
   * alive because the built InstancedMeshes still reference them and other
   * world meshes share the same materials.
   */
  releaseSources(): void {
    this.batches.clear();
    // Materials are not disposed here (the built meshes still reference them),
    // but the L1 object-identity cache is dropped so the next build starts clean.
    l1MaterialCache.clear();
  }

  private add(
    name: string,
    geometry: THREE.BufferGeometry,
    material: THREE.Material,
    transform: InstanceTransform,
  ): void {
    // Share material instances across batches so identical colour/emissive
    // definitions collapse into one InstancedMesh per chunk instead of one
    // per placement. Without this, 487 distinct material objects meant 487
    // separate draw calls even when many were identical.
    const shared = sharedMaterial(material);
    // The chunk is derived from the instance's own position, NOT handed in by
    // the caller. A caller-supplied region is a second opinion about where a
    // prop is, and the sector-sized region is exactly what made the batches
    // too big for any frustum test to reject — see PROP_CHUNK_SIZE.
    const chunkKey = chunkKeyFor(transform.x, transform.z);
    const key = `${name}:${chunkKey}:${geometry.uuid}:${shared.uuid}`;
    const batch = this.batches.get(key) ?? {
      chunkKey,
      geometry,
      material: shared,
      transforms: [],
    };
    batch.transforms.push({ ...transform });
    this.batches.set(key, batch);
  }
}

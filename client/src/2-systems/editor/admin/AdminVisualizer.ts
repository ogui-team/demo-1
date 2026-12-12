/**
 * AdminVisualizer — real debug-draw overlays for the admin panel.
 *
 * Every previous RENDER tab toggle only wrote a log line. This service owns
 * actual Three.js geometry so the toggles have a visible effect.
 *
 * Design rules:
 *  - Helpers are created ONCE on demand and then only shown/hidden. Rebuilding
 *    a 1000-box collider overlay every frame is exactly the stutter a stress
 *    test cannot tolerate.
 *  - Everything lives in a single owned root group. `dispose()` removes and
 *    disposes all of it, so unmounting cannot leak GPU buffers.
 *  - Own materials only. Wireframe mode must never mutate a shared material,
 *    because that would also affect the shipping render path and the PS1 /
 *    CrunchyModern pipelines that cache program variants.
 */

import * as THREE from 'three';
import { getEngineLogger } from '@engine/0-foundation/logging/EngineLogger';

export type VisualizerId = 'collision' | 'playerHitbox' | 'navmesh' | 'spatialGrid' | 'lightGizmos' | 'cameraFrustum';

/**
 * Shape of the boxes returned by CollisionAuthoritySystem.getCombinedCollisionBoxes().
 * They are CENTRE + HALF-EXTENTS, not min/max corners — reading them as min/max
 * silently produced zero drawable boxes.
 */
interface CollisionBoxLike {
  id?: string;
  position?: { x: number; y: number; z: number };
  halfExtents?: { x: number; y: number; z: number };
  // Tolerated so a future min/max layout still draws instead of vanishing.
  min?: { x: number; y: number; z: number };
  max?: { x: number; y: number; z: number };
}

/**
 * The local player's collider, resolved live. Returns null while no body
 * exists (a local session may not register one at all) so the overlay simply
 * draws nothing rather than inventing a box at the origin.
 */
export interface PlayerHitboxLike {
  position: { x: number; y: number; z: number };
  radius?: number;
  halfExtents?: { x: number; y: number; z: number };
}

export interface AdminVisualizerDeps {
  getScene: () => THREE.Scene | null;
  /**
   * The active level group — the node the floating origin offsets.
   *
   * OPTIONAL, and the overlay root is parented to it when it exists. It has to be,
   * because the collision boxes and the navmesh grid are world-space data while the
   * meshes they annotate are drawn at `world - origin`; adding the root to the scene
   * instead put the overlay a whole origin away from its own geometry, and since the
   * collision wireframe has `depthTest: false` it then drew over the real world and
   * read as missing geometry. Falls back to the scene for maps with no level group.
   */
  getMapRootNode?: () => THREE.Object3D | null;
  getCamera: () => THREE.PerspectiveCamera | null;
  getCollisionBoxes: () => CollisionBoxLike[];
  /** Optional: the local player capsule. Omit to disable the hitbox overlay. */
  getPlayerHitbox?: () => PlayerHitboxLike | null;
  getNavGrid: () => { width: number; height: number; cellSize: number; originX: number; originZ: number; isBlocked(gx: number, gz: number): boolean } | null;
  getSpatialGridInfo: () => { cellSize: number; min: { x: number; z: number }; max: { x: number; z: number } } | null;
  /**
   * Ground height at a world XZ, used to DRAPE the nav/grid overlays over the
   * terrain. Optional so the admin panel still works on a flat test map.
   *
   * This is the difference between a useful overlay and an invisible one: the
   * overlays used to be pinned to y = 0.05, which was correct for the old flat
   * 384m world but buried every single cell inside the 1024m Aurelia
   * heightfield. Toggling NAVMESH appeared to do nothing at all.
   */
  getGroundHeight?: (x: number, z: number) => number;
}

/** Upper bound on drawn helpers, so a 5000-enemy stress test cannot melt the GPU. */
const MAX_COLLISION_BOXES = 2000;

/**
 * Upper bound on drawn nav cells. A 512x512 grid is 262,144 cells; filling an
 * InstancedMesh with all of them costs ~16 MB of matrix data and buries the
 * scene in translucent green. Sampling every Nth cell keeps the shape of the
 * mesh readable at a fraction of the cost.
 */
const MAX_NAV_CELLS = 40000;

/** How far above the sampled ground the nav overlay floats, to beat z-fighting. */
const NAV_OVERLAY_LIFT = 0.35;

export class AdminVisualizer {
  private readonly deps: AdminVisualizerDeps;
  private root: THREE.Group | null = null;

  private collisionGroup: THREE.Group | null = null;
  private playerGroup: THREE.Group | null = null;
  private navGroup: THREE.Group | null = null;
  private gridGroup: THREE.Group | null = null;
  private lightGroup: THREE.Group | null = null;
  private frustumHelper: THREE.LineSegments | null = null;

  // The player capsule moves every frame, so unlike the world boxes these
  // objects are CREATED ONCE and mutated in place. Rebuilding geometry per
  // frame is the exact stutter a stress test cannot tolerate.
  private playerCapsule: THREE.Mesh | null = null;
  private playerHead: THREE.Mesh | null = null;
  private playerGroundLine: THREE.Line | null = null;

  private readonly ownedGeometries: THREE.BufferGeometry[] = [];
  private readonly ownedMaterials: THREE.Material[] = [];

  private enabled = new Set<VisualizerId>();
  private collisionSignature = '';
  private navSignature = '';
  private gridSignature = '';

  constructor(deps: AdminVisualizerDeps) {
    this.deps = deps;
  }

  isEnabled(id: VisualizerId): boolean {
    return this.enabled.has(id);
  }

  setEnabled(id: VisualizerId, enabled: boolean): void {
    if (enabled) this.enabled.add(id);
    else this.enabled.delete(id);

    // RECONCILE THE HOST FIRST, UNCONDITIONALLY.
    //
    // Each `sync*` below short-circuits when its signature is unchanged, which is the
    // right thing for the geometry and the wrong thing for the PARENT: a level swap
    // replaces the level group without changing a single collision box, so a re-parent
    // that only happened inside a rebuild would never run. The overlay would stay
    // attached to the disposed group and draw into a detached subtree — invisible, with
    // no error and no counter that moves.
    //
    // `ensureRoot` is two property reads and a comparison when nothing has changed, so
    // paying it on every toggle is not the cost; paying it only on a rebuild is the bug.
    if (enabled) this.ensureRoot();

    switch (id) {
      case 'collision':
        this.syncCollision(enabled);
        break;
      case 'playerHitbox':
        this.syncPlayerHitbox(enabled);
        break;
      case 'navmesh':
        this.syncNavMesh(enabled);
        break;
      case 'spatialGrid':
        this.syncSpatialGrid(enabled);
        break;
      case 'lightGizmos':
        this.syncLightGizmos(enabled);
        break;
      case 'cameraFrustum':
        this.syncCameraFrustum(enabled);
        break;
    }
  }

  toggle(id: VisualizerId): boolean {
    const next = !this.enabled.has(id);
    this.setEnabled(id, next);
    return next;
  }

  /**
   * Rebuild any helper whose underlying data changed. Called once per frame.
   *
   * The world-data rebuilds (collision boxes, navmesh, spatial grid) are
   * throttled to ~4 Hz: each sync disposes and recreates its tracked
   * geometries/materials, and at 60 Hz that is continuous GPU alloc/free
   * churn for data that is static between entity spawns. ≤250 ms of
   * staleness in a DEBUG overlay is the right trade (the same cadence
   * DebugOverlay uses). The player capsule is not rebuilt at all — it is
   * created once and mutated in place (see its field comment).
   */
  private rebuildFrameCounter = 0;

  update(): void {
    if (this.enabled.has('playerHitbox')) this.updatePlayerHitbox();
    this.rebuildFrameCounter += 1;
    if (this.rebuildFrameCounter % 15 !== 0) return;
    if (this.enabled.has('collision')) this.syncCollision(true);
    if (this.enabled.has('navmesh')) this.syncNavMesh(true);
    if (this.enabled.has('spatialGrid')) this.syncSpatialGrid(true);
  }

  private ensureRoot(): THREE.Group | null {
    const parent = this.deps.getMapRootNode?.() ?? null;
    const host = parent ?? this.deps.getScene();
    if (!host) return null;

    // RE-PARENT WHEN THE HOST CHANGES. A level swap tears the old group down and
    // builds a new one; a cached root left attached to the disposed one would draw
    // into a detached subtree — invisible, with no error, which is the same class of
    // failure as the one this method used to have.
    if (this.root && this.root.parent !== host) {
      host.add(this.root);
      return this.root;
    }
    if (this.root) return this.root;

    const root = new THREE.Group();
    root.name = 'admin-visualizer';
    root.userData.isAdminVisualizer = true;
    // PARENTED TO THE LEVEL GROUP, NOT THE SCENE. This is the whole fix, and it is
    // one line.
    //
    // `applyRenderOriginToLevelGroup` offsets the active level group by `-origin`, so
    // the geometry this overlay describes is drawn at `world - origin`. The collision
    // boxes and the navmesh grid are WORLD-space data — numeric boxes registered from
    // absolute coordinates, and a grid anchored on the world origin — and this method
    // added the root to the SCENE. So after the first rebase the overlay was drawn a
    // whole origin away from the thing it was annotating.
    //
    // It read as missing geometry rather than as a misplaced annotation, because the
    // collision wireframe sets `depthTest: false` with `renderOrder: 999` (see
    // `syncCollision`). Depth testing off means it draws OVER whatever is actually
    // there — so a player standing in an open field saw a castle's worth of wireframe
    // drawn on top of them, and mobs behind it appeared to vanish. Both reports were
    // the overlay, not the world.
    host.add(root);
    this.root = root;
    return root;
  }

  private track<T extends THREE.BufferGeometry>(geometry: T): T {
    this.ownedGeometries.push(geometry);
    return geometry;
  }

  private trackMaterial<T extends THREE.Material>(material: T): T {
    this.ownedMaterials.push(material);
    return material;
  }

  // ── Collision / hitbox boxes ─────────────────────────────────────────────

  private syncCollision(enabled: boolean): void {
    if (!enabled) {
      this.disposeGroup(this.collisionGroup);
      this.collisionGroup = null;
      this.collisionSignature = '';
      return;
    }
    const boxes = this.deps.getCollisionBoxes() ?? [];
    // A cheap signature avoids rebuilding geometry on a frame where the
    // collision layout has not actually moved.
    const signature = `${boxes.length}`;
    if (signature === this.collisionSignature && this.collisionGroup) return;
    this.collisionSignature = signature;

    this.disposeGroup(this.collisionGroup);
    const root = this.ensureRoot();
    if (!root) return;

    const group = new THREE.Group();
    group.name = 'admin-collision';
    const geometry = this.track(new THREE.BoxGeometry(1, 1, 1));
    const material = this.trackMaterial(new THREE.LineBasicMaterial({
      color: 0xff5252,
      transparent: true,
      opacity: 0.55,
      depthTest: false,
    }));
    const edges = this.track(new THREE.EdgesGeometry(geometry));
    // The source BoxGeometry is only used to derive `edges` — it is never
    // added to the scene graph, so traversing the group would never reach it
    // and `disposeGroup` would release the edge geometry while leaking this
    // one on every rebuild. It is released explicitly instead.
    geometry.dispose();
    const geometryIndex = this.ownedGeometries.indexOf(geometry);
    if (geometryIndex >= 0) this.ownedGeometries.splice(geometryIndex, 1);

    const limit = Math.min(boxes.length, MAX_COLLISION_BOXES);
    for (let i = 0; i < limit; i++) {
      const box = this.toBoxSpec(boxes[i]);
      if (!box) continue;
      const line = new THREE.LineSegments(edges, material);
      line.position.set(box.cx, box.cy, box.cz);
      line.scale.set(box.sx, box.sy, box.sz);
      line.renderOrder = 999;
      group.add(line);
    }
    root.add(group);
    this.collisionGroup = group;

    if (boxes.length > limit) {
      getEngineLogger().info('AdminVisualizer', `Collision overlay truncated to ${limit}/${boxes.length} boxes.`, );
    }
  }

  // ── Player hitbox + camera relationship ─────────────────────────────────

  /**
   * Draws the local player's collider, their facing direction, and a plumb
   * line to the ground.
   *
   * The purpose is camera debugging: in a third-person rig the camera is
   * offset BEHIND and ABOVE the capsule, and the usual failure mode is a
   * shoulder offset that clips through geometry or a pitch that puts the
   * character off-centre. Seeing the capsule makes the relationship obvious in
   * a way that staring at the player mesh never does.
   */
  private syncPlayerHitbox(enabled: boolean): void {
    if (!enabled) {
      this.disposeGroup(this.playerGroup);
      this.playerGroup = null;
      this.playerCapsule = null;
      this.playerHead = null;
      this.playerGroundLine = null;
      return;
    }
    if (this.playerGroup) return;

    const root = this.ensureRoot();
    if (!root) return;

    const group = new THREE.Group();
    group.name = 'admin-player-hitbox';
    // Excluded from wireframe mode: it is already line art, and swapping its
    // material would destroy the colour coding.
    group.userData.isAdminVisualizer = true;

    // Capsule wireframe. SphereGeometry's wireframe is a lat/long mesh, which
    // reads clearly as a capsule silhouette at this scale.
    const capsuleGeo = this.track(new THREE.CapsuleGeometry(0.5, 1.0, 4, 12));
    const capsuleMat = this.trackMaterial(new THREE.MeshBasicMaterial({
      color: 0x00e5ff,
      wireframe: true,
      transparent: true,
      opacity: 0.9,
      depthTest: false,
    }));
    this.playerCapsule = new THREE.Mesh(capsuleGeo, capsuleMat);
    this.playerCapsule.renderOrder = 1001;
    group.add(this.playerCapsule);

    // Head marker, so head height and pitch are readable at a glance.
    const headGeo = this.track(new THREE.SphereGeometry(0.16, 12, 8));
    const headMat = this.trackMaterial(new THREE.MeshBasicMaterial({
      color: 0xffd54f,
      depthTest: false,
    }));
    this.playerHead = new THREE.Mesh(headGeo, headMat);
    this.playerHead.renderOrder = 1002;
    group.add(this.playerHead);

    // Plumb line from the capsule centre to the ground: makes "is the player
    // floating / sunk into terrain" answerable without reading coordinates.
    const plumbGeo = this.track(new THREE.BufferGeometry());
    plumbGeo.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 0, 0, 0], 3));
    const plumbMat = this.trackMaterial(new THREE.LineBasicMaterial({
      color: 0x76ff03,
      transparent: true,
      opacity: 0.8,
      depthTest: false,
    }));
    this.playerGroundLine = new THREE.Line(plumbGeo, plumbMat);
    this.playerGroundLine.renderOrder = 1001;
    group.add(this.playerGroundLine);

    root.add(group);
    this.playerGroup = group;
    this.updatePlayerHitbox();
  }

  /** Mutates the player helpers in place. Cheap enough to call every frame. */
  private updatePlayerHitbox(): void {
    if (!this.enabled.has('playerHitbox') || !this.playerGroup) return;
    const hitbox = this.deps.getPlayerHitbox?.() ?? null;
    const group = this.playerGroup;
    if (!hitbox) {
      // No player body this session (common in local play). Hide rather than
      // park a box at the origin, which would be actively misleading.
      group.visible = false;
      return;
    }
    group.visible = true;

    const { x, y, z } = hitbox.position;
    const radius = hitbox.radius ?? 0.5;
    const height = hitbox.halfExtents ? hitbox.halfExtents.y * 2 : 2;

    if (this.playerCapsule) {
      this.playerCapsule.position.set(x, y, z);
      // CapsuleGeometry(0.5, 1.0) is radius 0.5 with a 1.0 cylindrical section,
      // i.e. 2.0 tall overall. Scale to the real body height.
      this.playerCapsule.scale.set(radius / 0.5, height / 2.0, radius / 0.5);
    }
    if (this.playerHead) {
      this.playerHead.position.set(x, y + height * 0.5, z);
    }
    if (this.playerGroundLine) {
      const pos = this.playerGroundLine.geometry.getAttribute('position') as THREE.BufferAttribute;
      pos.setXYZ(0, x, y, z);
      const groundY = this.deps.getGroundHeight?.(x, z) ?? 0;
      pos.setXYZ(1, x, groundY, z);
      pos.needsUpdate = true;
      // Bound the plumb line so a player far off the map does not draw a
      // 1000-unit green streak across the whole scene.
      this.playerGroundLine.geometry.computeBoundingSphere();
    }
  }

  private toBoxSpec(box: CollisionBoxLike): { cx: number; cy: number; cz: number; sx: number; sy: number; sz: number } | null {
    // Primary form: centre + half extents (what the collision authority emits).
    if (box.position && box.halfExtents) {
      const h = box.halfExtents;
      return {
        cx: box.position.x,
        cy: box.position.y,
        cz: box.position.z,
        sx: Math.abs(h.x) * 2 || 0.01,
        sy: Math.abs(h.y) * 2 || 0.01,
        sz: Math.abs(h.z) * 2 || 0.01,
      };
    }
    // Fallback: explicit min/max corners.
    if (box.min && box.max) {
      return {
        cx: (box.min.x + box.max.x) / 2,
        cy: (box.min.y + box.max.y) / 2,
        cz: (box.min.z + box.max.z) / 2,
        sx: Math.abs(box.max.x - box.min.x) || 0.01,
        sy: Math.abs(box.max.y - box.min.y) || 0.01,
        sz: Math.abs(box.max.z - box.min.z) || 0.01,
      };
    }
    return null;
  }

  // ── NavMesh walkable cells ───────────────────────────────────────────────

  private syncNavMesh(enabled: boolean): void {
    if (!enabled) {
      this.disposeGroup(this.navGroup);
      this.navGroup = null;
      this.navSignature = '';
      return;
    }
    const grid = this.deps.getNavGrid();
    if (!grid) {
      this.setGroupVisible(this.navGroup, false);
      return;
    }
    // Signature includes the grid dimensions AND the walkable/blocked split, so
    // a nav rebuild (new obstacles, new terrain) actually repaints. Previously
    // only the dimensions were hashed, so `update()` short-circuited forever
    // after the first draw and the overlay showed a stale, wrong mesh.
    let walkableEstimate = 0;
    for (let gz = 0; gz < grid.height; gz += 8) {
      for (let gx = 0; gx < grid.width; gx += 8) {
        if (!grid.isBlocked(gx, gz)) walkableEstimate++;
      }
    }
    const signature = `${grid.width}x${grid.height}@${grid.cellSize}#${walkableEstimate}`;
    if (signature === this.navSignature && this.navGroup) {
      this.navGroup.visible = true;
      return;
    }
    this.navSignature = signature;

    this.disposeGroup(this.navGroup);
    const root = this.ensureRoot();
    if (!root) return;

    const group = new THREE.Group();
    group.name = 'admin-navmesh';
    const geometry = this.track(new THREE.PlaneGeometry(grid.cellSize * 0.86, grid.cellSize * 0.86));
    const walkable = this.trackMaterial(new THREE.MeshBasicMaterial({
      color: 0x35c46a, transparent: true, opacity: 0.16, depthWrite: false,
    }));
    const blocked = this.trackMaterial(new THREE.MeshBasicMaterial({
      color: 0xd04040, transparent: true, opacity: 0.14, depthWrite: false,
    }));

    // InstancedMesh: one draw call for a 512x512 grid instead of 262k objects.
    // Capacity is the DOWN-SAMPLED count, not width*height, so a full-size
    // grid does not allocate two 16 MB matrix buffers up front.
    const stride = Math.max(1, Math.ceil(Math.sqrt((grid.width * grid.height) / MAX_NAV_CELLS)));
    const capacity = Math.max(1, Math.ceil(grid.width / stride) * Math.ceil(grid.height / stride));
    const instances = new THREE.InstancedMesh(geometry, walkable, capacity);
    const blockedMesh = new THREE.InstancedMesh(geometry, blocked, capacity);
    const matrix = new THREE.Matrix4();
    const quat = new THREE.Quaternion().setFromEuler(new THREE.Euler(-Math.PI / 2, 0, 0));
    const scale = new THREE.Vector3(1, 1, 1);

    let walkableCount = 0;
    let blockedCount = 0;
    const position = new THREE.Vector3();
    // Stride down-sample: 262k cells is far more than anyone can read on
    // screen, and a full instanced fill is a visible hitch. Every Nth cell in
    // both axes preserves the silhouette of the walkable region (N=3 on a
    // 512 grid still yields ~29k cells, well under the cap).
    const getGround = this.deps.getGroundHeight;
    for (let gz = 0; gz < grid.height; gz += stride) {
      for (let gx = 0; gx < grid.width; gx += stride) {
        const isBlocked = grid.isBlocked(gx, gz);
        const x = grid.originX + (gx + 0.5) * grid.cellSize;
        const z = grid.originZ + (gz + 0.5) * grid.cellSize;
        // Drape over the heightfield instead of a flat plane. Without this the
        // whole overlay sits under the terrain and reads as "toggle does
        // nothing".
        const y = (getGround ? getGround(x, z) : 0) + NAV_OVERLAY_LIFT;
        matrix.compose(position.set(x, y, z), quat, scale);
        if (isBlocked) {
          blockedMesh.setMatrixAt(blockedCount++, matrix);
        } else {
          instances.setMatrixAt(walkableCount++, matrix);
        }
      }
    }
    instances.count = walkableCount;
    blockedMesh.count = blockedCount;
    instances.instanceMatrix.needsUpdate = true;
    blockedMesh.instanceMatrix.needsUpdate = true;
    instances.frustumCulled = false;
    blockedMesh.frustumCulled = false;
    group.add(instances, blockedMesh);
    root.add(group);
    this.navGroup = group;
  }

  // ── Spatial partition grid ───────────────────────────────────────────────

  private syncSpatialGrid(enabled: boolean): void {
    if (!enabled) {
      this.disposeGroup(this.gridGroup);
      this.gridGroup = null;
      this.gridSignature = '';
      return;
    }
    const info = this.deps.getSpatialGridInfo();
    if (!info) {
      this.setGroupVisible(this.gridGroup, false);
      return;
    }
    const signature = `${info.min.x},${info.min.z},${info.max.x},${info.max.z}@${info.cellSize}`;
    if (signature === this.gridSignature && this.gridGroup) {
      this.gridGroup.visible = true;
      return;
    }
    this.gridSignature = signature;

    this.disposeGroup(this.gridGroup);
    const root = this.ensureRoot();
    if (!root) return;

    const group = new THREE.Group();
    group.name = 'admin-spatial-grid';
    const geometry = this.track(new THREE.BufferGeometry());
    const material = this.trackMaterial(new THREE.LineBasicMaterial({
      color: 0x4aa3ff, transparent: true, opacity: 0.22, depthTest: false,
    }));

    const vertices: number[] = [];
    const { cellSize, min, max } = info;
    const getGround = this.deps.getGroundHeight;
    const yAt = (x: number, z: number) => (getGround ? getGround(x, z) : 0) + NAV_OVERLAY_LIFT;
    for (let x = min.x; x <= max.x; x += cellSize) {
      // Split each line into segments that follow the ground, so the grid
      // drapes over hills instead of being buried inside them.
      for (let z = min.z; z < max.z; z += cellSize) {
        const z2 = Math.min(z + cellSize, max.z);
        vertices.push(x, yAt(x, z), z, x, yAt(x, z2), z2);
      }
    }
    for (let z = min.z; z <= max.z; z += cellSize) {
      for (let x = min.x; x < max.x; x += cellSize) {
        const x2 = Math.min(x + cellSize, max.x);
        vertices.push(x, yAt(x, z), z, x2, yAt(x2, z), z);
      }
    }
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
    const lines = new THREE.LineSegments(geometry, material);
    lines.renderOrder = 998;
    group.add(lines);
    root.add(group);
    this.gridGroup = group;
  }

  // ── Light gizmos ─────────────────────────────────────────────────────────

  private syncLightGizmos(enabled: boolean): void {
    if (!enabled) {
      this.disposeGroup(this.lightGroup);
      this.lightGroup = null;
      return;
    }
    this.disposeGroup(this.lightGroup);
    this.lightGroup = null;
    const root = this.ensureRoot();
    const scene = this.deps.getScene();
    if (!root || !scene) return;

    const group = new THREE.Group();
    group.name = 'admin-light-gizmos';
    let count = 0;
    scene.traverse((object) => {
      const light = object as THREE.Light;
      if (!(light as { isLight?: boolean }).isLight) return;
      count += 1;
      // The old sphere-helper constructor no longer exists in this three
      // version, so the marker is built explicitly: a small wireframe sphere
      // parked at the light's world position. It is a static indicator, not a
      // tracker, so it does not need to follow the light every frame.
      const gizmo = new THREE.Group();
      gizmo.userData.isAdminVisualizer = true;
      const marker = new THREE.Mesh(
        new THREE.SphereGeometry(0.6, 8, 6),
        new THREE.MeshBasicMaterial({ color: 0xffe066, wireframe: true }),
      );
      marker.position.copy(light.getWorldPosition(new THREE.Vector3()));
      gizmo.add(marker);
      // Traverse: the helper's own mesh geometry/material must be disposed too.
      gizmo.traverse((child: THREE.Object3D) => {
        const mesh = child as THREE.Mesh;
        mesh.userData.isAdminVisualizer = true;
        const geo = mesh.geometry;
        const mat = mesh.material;
        if (geo) this.ownedGeometries.push(geo);
        if (Array.isArray(mat)) mat.forEach((m) => this.ownedMaterials.push(m));
        else if (mat) this.ownedMaterials.push(mat);
      });
      group.add(gizmo);
    });
    root.add(group);
    this.lightGroup = group;
    if (count === 0) {
      getEngineLogger().info('AdminVisualizer', 'No lights found in the active scene.');
    }
  }

  // ── Camera frustum ───────────────────────────────────────────────────────

  private syncCameraFrustum(enabled: boolean): void {
    if (!enabled) {
      this.disposeGroup(this.frustumHelper);
      this.frustumHelper = null;
      return;
    }
    const root = this.ensureRoot();
    const camera = this.deps.getCamera();
    if (!root || !camera) return;

    // Created ONCE and reused (the player-capsule pattern above): the
    // geometry is two fixed points — only the matrix moves, per frame, in
    // `updateCameraFrustum`. The previous version disposed and recreated
    // geometry+material on EVERY sync call (and, being untracked, leaked
    // the GPU buffers besides).
    if (this.frustumHelper) {
      if (this.frustumHelper.parent !== root) root.add(this.frustumHelper);
      return;
    }

    const geometry = this.track(new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0, -1),
    ]));
    const material = this.trackMaterial(new THREE.LineBasicMaterial({ color: 0x7fdfff, depthTest: false }));
    const helper = new THREE.LineSegments(geometry, material);
    helper.userData.isAdminVisualizer = true;
    helper.frustumCulled = false;
    root.add(helper);
    this.frustumHelper = helper;
  }

  /** Reposition the frustum helper; called per frame while enabled. */
  updateCameraFrustum(): void {
    if (!this.frustumHelper) return;
    const camera = this.deps.getCamera();
    if (!camera) return;
    camera.updateMatrixWorld();
    this.frustumHelper.matrixAutoUpdate = false;
    this.frustumHelper.matrix.copy(camera.matrixWorld);
  }

  /**
   * Wireframe mode via a scene-wide override material swap.
   *
   * Two things this must NOT do:
   *  - mutate `mesh.material.wireframe` (materials are shared across meshes and
   *    with the render pipelines, so the flag leaks into the shipping path);
   *  - rebuild the scene. Swapping to a single shared override material is one
   *    material reassignment per mesh and fully reversible.
   */
  setWireframe(enabled: boolean): number {
    if (!enabled) {
      this.restoreWireframe();
      return 0;
    }
    const scene = this.deps.getScene();
    const override = this.ensureWireframeMaterial();
    if (!scene || !override) return 0;
    if (this.wireframeActive) return this.wireframeRestore.size;

    let affected = 0;
    scene.traverse((object) => {
      const mesh = object as THREE.Mesh;
      if (!(mesh as { isMesh?: boolean }).isMesh) return;
      // Never override our own gizmo materials — they are already line art.
      if (mesh.userData.isAdminVisualizer) return;
      if (mesh.material === override) return;
      this.wireframeRestore.set(mesh, mesh.material);
      mesh.material = override;
      affected += 1;
    });
    this.wireframeActive = true;
    return affected;
  }

  isWireframeActive(): boolean {
    return this.wireframeActive;
  }

  private wireframeMaterial: THREE.MeshBasicMaterial | null = null;
  private wireframeRestore = new Map<THREE.Mesh, THREE.Material | THREE.Material[]>();
  private wireframeActive = false;

  private ensureWireframeMaterial(): THREE.MeshBasicMaterial | null {
    if (!this.wireframeMaterial) {
      this.wireframeMaterial = new THREE.MeshBasicMaterial({
        color: 0x9fd0ff,
        wireframe: true,
        transparent: true,
        opacity: 0.9,
      });
      this.ownedMaterials.push(this.wireframeMaterial);
    }
    return this.wireframeMaterial;
  }

  /** Undo setWireframe(true) by restoring each mesh's original material. */
  restoreWireframe(): void {
    if (!this.wireframeActive) return;
    for (const [mesh, material] of this.wireframeRestore) {
      mesh.material = material;
    }
    this.wireframeRestore.clear();
    this.wireframeActive = false;
  }

  // ── Teardown ─────────────────────────────────────────────────────────────

  private disposeGroup(group: THREE.Object3D | null): void {
    if (!group) return;
    group.parent?.remove(group);

    // Releases what the group owned, and prunes the central lists.
    //
    // This used to only detach the group and stamp `isAdminVisualizer` on the
    // children, on the stated grounds that geometry and material are "owned
    // centrally" — which is true of the ARRAYS, but nothing ever pruned them.
    // Every toggle re-ran the sync, every sync pushed fresh geometry and
    // materials through `track`/`trackMaterial`, and the only place that
    // disposed anything was `dispose()` on the whole visualizer. So switching
    // the navmesh, spatial grid, collider overlay or light gizmos on and off
    // grew two arrays without bound, and the GPU buffers behind them stayed
    // allocated for the life of the page.
    //
    // `dispose()` drains the arrays, but by then the leak has already happened
    // once per toggle, not once per visualizer.
    // These groups SHARE resources across their children: `syncCollision`
    // creates one `EdgesGeometry` and one material and hands the same pair to
    // up to `MAX_COLLISION_BOXES` `LineSegments`. Disposing per child would
    // release the same buffer hundreds of times and remove the shared entry
    // from the ownership list on the first hit, so the later ones would be
    // freed without being untracked — leaving the central list pointing at
    // disposed resources for `dispose()` to touch a second time.
    //
    // The `indexOf >= 0` guard is what makes it idempotent: whichever child is
    // visited first untracks and disposes the shared resource, and the rest
    // find nothing left to claim.
    const collectGeometry = (geometry: THREE.BufferGeometry | undefined): void => {
      if (!geometry) return;
      const index = this.ownedGeometries.indexOf(geometry);
      if (index >= 0) {
        this.ownedGeometries.splice(index, 1);
        geometry.dispose();
      }
    };
    const collectMaterial = (material: THREE.Material): void => {
      const index = this.ownedMaterials.indexOf(material);
      if (index >= 0) {
        this.ownedMaterials.splice(index, 1);
        material.dispose();
      }
    };

    group.traverse((child) => {
      const disposable = child as THREE.Mesh & {
        geometry?: THREE.BufferGeometry;
        material?: THREE.Material | THREE.Material[];
      };
      collectGeometry(disposable.geometry);
      const material = disposable.material;
      if (Array.isArray(material)) material.forEach(collectMaterial);
      else if (material) collectMaterial(material);
    });
  }

  private setGroupVisible(group: THREE.Object3D | null, visible: boolean): void {
    if (group) group.visible = visible;
  }

  dispose(): void {
    this.restoreWireframe();

    if (this.root) {
      this.root.parent?.remove(this.root);
      this.root.clear();
      this.root = null;
    }
    for (const geometry of this.ownedGeometries) geometry.dispose();
    for (const material of this.ownedMaterials) material.dispose();
    this.ownedGeometries.length = 0;
    this.ownedMaterials.length = 0;

    this.collisionGroup = null;
    this.navGroup = null;
    this.gridGroup = null;
    this.lightGroup = null;
    this.frustumHelper = null;
    this.wireframeMaterial = null;
    this.wireframeRestore.clear();
    this.enabled.clear();
  }
}

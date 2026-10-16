/**
 * The admin overlay annotates the level, so it has to live in the level's space.
 *
 * THE BUG THIS LOCKS
 * ------------------
 * `applyRenderOriginToLevelGroup` offsets the active level group by `-origin`, so the
 * meshes an operator wants to debug are drawn at `world - origin`.
 *
 * The overlay's DATA is world-space: the collision boxes are numeric
 * `(cx, cy, cz, halfExtents)` tuples registered from absolute coordinates, and the
 * navmesh grid is anchored on the world origin (`originX = -(width·cellSize)/2`).
 * `AdminVisualizer.ensureRoot` added its root to the **scene**.
 *
 * So after the first rebase the overlay was drawn a whole origin away from the thing
 * it was annotating. And it read as *missing geometry* rather than as a misplaced
 * annotation, because the collision wireframe is
 *
 *   LineBasicMaterial({ transparent: true, opacity: 0.55, depthTest: false })
 *   line.renderOrder = 999;
 *
 * — depth testing off, drawn over everything. A player standing in an open field saw a
 * citadel's worth of red wireframe drawn on top of them and reported being inside
 * invisible geometry; mobs behind it appeared to vanish. Both reports were the overlay.
 * Neither was culling, and the "NavMesh rebuilt and overlay refreshed" log line in the
 * screenshot is the admin button that triggers the rebuild that redraws it.
 *
 * The fix is one line — parent the root to the level group — and this file exists so
 * the line cannot be reverted into a bug that only shows up after a 256 m walk.
 */
import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest';
import * as THREE from 'three';
import { AdminVisualizer } from '@engine/2-systems/editor/admin/AdminVisualizer';

interface Deps {
  scene: THREE.Scene;
  mapRoot: THREE.Group | null;
  /** Shaped like `CollisionBoxLike` — `position`/`halfExtents`, not `cx/cy/cz`. */
  collisionBoxes: Array<{
    id: string;
    position: { x: number; y: number; z: number };
    halfExtents: { x: number; y: number; z: number };
  }>;
}

function makeHarness(): { deps: Deps; visualizer: AdminVisualizer } {
  const scene = new THREE.Scene();
  const deps: Deps = {
    scene,
    mapRoot: null,
    collisionBoxes: [
      { id: 'a', position: { x: 12, y: 4, z: -30 }, halfExtents: { x: 2, y: 2, z: 2 } },
      { id: 'b', position: { x: 40, y: 6, z: 80 }, halfExtents: { x: 4, y: 4, z: 4 } },
    ],
  };

  const visualizer = new AdminVisualizer({
    getScene: () => deps.scene,
    getMapRootNode: () => deps.mapRoot,
    getCamera: () => null,
    getCollisionBoxes: () => deps.collisionBoxes,
    getNavGrid: () => null,
    getSpatialGridInfo: () => null,
    getGroundHeight: () => 0,
  });

  return { deps, visualizer };
}

function findRoot(scene: THREE.Scene): THREE.Group | null {
  let found: THREE.Group | null = null;
  scene.traverse((object) => {
    if ((object as THREE.Group).name === 'admin-visualizer') found = object as THREE.Group;
  });
  return found;
}

describe('AdminVisualizer coordinate space', () => {
  beforeEach(() => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('parents the overlay root to the level group, not the scene', () => {
    const { deps, visualizer } = makeHarness();
    const levelGroup = new THREE.Group();
    levelGroup.name = 'active-level';
    deps.scene.add(levelGroup);
    deps.mapRoot = levelGroup;

    visualizer.setEnabled('collision', true);

    const root = findRoot(deps.scene);
    expect(root).not.toBeNull();
    // THE assertion. A scene-rooted overlay is a whole origin away from the geometry
    // it describes once the floating origin rebases.
    expect(root!.parent).toBe(levelGroup);
  });

  it('moves with the level group when the origin shifts', () => {
    // The point of parenting rather than subtracting the origin per frame: the overlay
    // tracks every future rebase for free, and cannot fall behind by one.
    const { deps, visualizer } = makeHarness();
    const levelGroup = new THREE.Group();
    deps.scene.add(levelGroup);
    deps.mapRoot = levelGroup;

    visualizer.setEnabled('collision', true);

    levelGroup.position.set(-500, 0, -500);
    levelGroup.updateMatrixWorld(true);

    const root = findRoot(deps.scene)!;
    expect(root.position.x).toBe(0);
    expect(root.getWorldPosition(new THREE.Vector3()).x).toBe(-500);
  });

  it('re-parents when the level group is swapped', () => {
    // A level swap tears the old group down and builds a new one. A cached root left
    // attached to the disposed one would draw into a detached subtree: invisible, with
    // no error — the same silent failure this file is about, one level up.
    const { deps, visualizer } = makeHarness();
    const first = new THREE.Group();
    deps.scene.add(first);
    deps.mapRoot = first;
    visualizer.setEnabled('collision', true);

    const second = new THREE.Group();
    deps.scene.add(second);
    deps.mapRoot = second;
    visualizer.setEnabled('collision', true);

    expect(findRoot(deps.scene)!.parent).toBe(second);
  });

  it('falls back to the scene when there is no level group', () => {
    // Maps with no level group — the flat test map — must still get an overlay.
    // Degrading to nothing would make the RENDER tab look broken for a reason that
    // has nothing to do with the bug being guarded.
    const { deps, visualizer } = makeHarness();
    deps.mapRoot = null;

    visualizer.setEnabled('collision', true);

    expect(findRoot(deps.scene)!.parent).toBe(deps.scene);
  });

  it('creates only ONE root, however many overlays are enabled', () => {
    // Three overlays used to be three candidates for the same cached node. If the
    // host check ever stopped matching, a second root would appear and the overlays
    // would diverge — two annotation layers, one of them describing nothing.
    const { deps, visualizer } = makeHarness();
    const levelGroup = new THREE.Group();
    deps.scene.add(levelGroup);
    deps.mapRoot = levelGroup;

    visualizer.setEnabled('collision', true);
    visualizer.setEnabled('navmesh', true);
    visualizer.setEnabled('spatialGrid', true);

    let roots = 0;
    deps.scene.traverse((object) => {
      if ((object as THREE.Group).name === 'admin-visualizer') roots += 1;
    });
    expect(roots).toBe(1);
  });

  it('annotates world-space collision data unchanged — the shift is the parent\'s job', () => {
    // The overlay must NOT also subtract the origin from its own numbers. If it did,
    // the two corrections would cancel and it would be right by accident, then wrong
    // the moment the parent changed. The data stays world; the parent carries the
    // offset.
    const { deps, visualizer } = makeHarness();
    const levelGroup = new THREE.Group();
    levelGroup.position.set(-500, 0, -500);
    deps.scene.add(levelGroup);
    deps.mapRoot = levelGroup;

    visualizer.setEnabled('collision', true);

    const lines: THREE.Object3D[] = [];
    findRoot(deps.scene)!.traverse((object) => {
      if ((object as THREE.LineSegments).isLineSegments === true) lines.push(object);
    });
    expect(lines.length).toBe(2);
    // Still the raw world coordinate, with the shift expressed once by the parent.
    expect(lines[0].position.x).toBe(12);
    expect(lines[0].position.z).toBe(-30);
  });
});
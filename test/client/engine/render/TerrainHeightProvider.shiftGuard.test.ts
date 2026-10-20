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
 * A world-space bake may not be taken from a mesh the floating origin has moved.
 *
 * THE LOOSE END THIS CLOSES
 * -------------------------
 * `TerrainHeightProvider.setActiveMesh(mesh)` bakes the mesh's vertices through
 * `matrixWorld` into a grid, and every caller of `sample(x, z)` passes WORLD XZ. For a
 * mesh parented under the active level group those are different spaces: the group is
 * offset by `-origin`, so the bake lands in RENDER space and the samplers answer with
 * terrain heights displaced by up to a whole origin — to `Dismemberment` and
 * `GroundCursorDecal`, which both gate on `hasActiveMesh()`.
 *
 * Nothing calls it with anything but `null` today, so it is dormant. Dormant is not
 * safe: `setActiveMesh` is a public method on a foundation-layer singleton, and the one
 * thing a caller would reach for is the obvious one — hand it the terrain.
 *
 * WHY IT REFUSES RATHER THAN CORRECTING
 * -------------------------------------
 * A bake cannot be fixed at query time. The group's offset CHANGES on every rebase, so
 * a grid baked once is stale the moment the player walks far enough to trip one, and
 * there is no "bake the world positions" that stays true. The honest options are to
 * refuse, or to document and hope. So it refuses — loudly, because the failure it
 * prevents is silent and wrong in a direction nobody would look for.
 *
 * Refusing degrades to `hasActiveMesh() === false`, which is the truthful signal: the
 * mesh path is unavailable, and `sample` falls through to the analytic base provider.
 */
import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest';
import * as THREE from 'three';
import { TerrainHeightProvider } from '@engine/0-foundation/foundation/TerrainHeightProvider';

function terrainMesh(widthSegments = 8): THREE.Mesh {
  const geometry = new THREE.PlaneGeometry(400, 400, widthSegments, widthSegments);
  geometry.rotateX(-Math.PI / 2);
  geometry.computeBoundingBox();
  const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial());
  mesh.position.set(120, 7, -80);
  mesh.updateMatrixWorld(true);
  return mesh;
}

describe('TerrainHeightProvider.setActiveMesh', () => {
  beforeEach(() => {
    TerrainHeightProvider.setBaseProvider(null);
    TerrainHeightProvider.dispose();
  });

  afterEach(() => {
    TerrainHeightProvider.dispose();
    vi.restoreAllMocks();
  });

  it('bakes an UNSHIFTED mesh, so the world-space path still works', () => {
    // The legitimate case, pinned so the guard cannot degenerate into "always refuse".
    const mesh = terrainMesh();
    TerrainHeightProvider.setActiveMesh(mesh);

    expect(TerrainHeightProvider.hasActiveMesh()).toBe(true);
    // World XZ, as authored — the mesh has no shifted ancestor here.
    expect(TerrainHeightProvider.getHeightAt(120, -80, -1)).toBeCloseTo(7, 3);
  });

  it('REFUSES a mesh under the floating-origin shift', () => {
    // The bug. A level mesh is parented under the group that `applyRenderOriginToLevelGroup`
    // offsets by -origin, so its `matrixWorld` is render space while `sample` is called
    // with world XZ.
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const levelGroup = new THREE.Group();
    levelGroup.position.set(-500, 0, -500);
    const mesh = terrainMesh();
    levelGroup.add(mesh);
    mesh.updateMatrixWorld(true);

    TerrainHeightProvider.setActiveMesh(mesh);

    expect(TerrainHeightProvider.hasActiveMesh()).toBe(false);
    // And it says so, rather than quietly answering with displaced heights.
    expect(warn).toHaveBeenCalled();
    expect(String(warn.mock.calls[0]?.[0])).toContain('floating-origin');
  });

  it('falls back to the analytic provider when it refuses', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    TerrainHeightProvider.setBaseProvider(() => 42);

    const levelGroup = new THREE.Group();
    levelGroup.position.set(0, 12, -300);
    const mesh = terrainMesh();
    levelGroup.add(mesh);
    mesh.updateMatrixWorld(true);
    TerrainHeightProvider.setActiveMesh(mesh);

    // The refusal must not leave `sample` without an answer — that would return the
    // caller's fallback and look like flat terrain.
    expect(TerrainHeightProvider.getHeightAt(0, 0, -1)).toBe(42);
  });

  it('refuses even when the ancestor offset is small — no threshold to tune', () => {
    // A magnitude threshold is the tempting version and the wrong one: the error scales
    // with the offset, so any cut-off is wrong somewhere, and the failures nearest the
    // cut-off are the ones nobody reports.
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const levelGroup = new THREE.Group();
    levelGroup.position.set(-0.5, 0, 0.5);
    const mesh = terrainMesh();
    levelGroup.add(mesh);
    mesh.updateMatrixWorld(true);

    TerrainHeightProvider.setActiveMesh(mesh);

    expect(TerrainHeightProvider.hasActiveMesh()).toBe(false);
  });

  it('accepts a mesh whose own transform is non-identity but unshifted', () => {
    // The documented false positive: a mesh placed away from the origin is fine,
    // because it is the ANCESTOR offset that matters. This case exists so the guard is
    // visibly about ancestors rather than about "position is not zero" — otherwise a
    // future edit would tighten it into refusing every placed mesh.
    const mesh = terrainMesh();
    TerrainHeightProvider.setActiveMesh(mesh);
    expect(TerrainHeightProvider.hasActiveMesh()).toBe(true);
  });

  it('clears cleanly on null and on dispose', () => {
    TerrainHeightProvider.setActiveMesh(terrainMesh());
    expect(TerrainHeightProvider.hasActiveMesh()).toBe(true);

    TerrainHeightProvider.setActiveMesh(null);
    expect(TerrainHeightProvider.hasActiveMesh()).toBe(false);

    TerrainHeightProvider.setActiveMesh(terrainMesh());
    TerrainHeightProvider.dispose();
    expect(TerrainHeightProvider.hasActiveMesh()).toBe(false);
  });

  it('answers via the fallback once disposed, rather than a stale grid', () => {
    TerrainHeightProvider.setActiveMesh(terrainMesh());
    TerrainHeightProvider.dispose();

    // The property under test: no stale grid. The baked mesh would answer 7
    // at (120, -80); anything else proves the grid did not survive dispose.
    // The answer is the caller's fallback because `dispose` clears BOTH the
    // mesh grid and the base provider — installing one afterwards is the
    // live-runtime order, and the fallback is what dispose's contract
    // promises.
    expect(TerrainHeightProvider.getHeightAt(120, -80, -1)).toBe(-1);
    expect(TerrainHeightProvider.hasActiveMesh()).toBe(false);
  });
});
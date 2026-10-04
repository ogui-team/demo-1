import * as THREE from 'three';

/**
 * Scene triangle census.
 *
 * WHY THIS EXISTS
 * ---------------
 * The performance overlay reports one number — "tris 1.26M (all passes)" — and
 * the instinct afterwards is to argue about which optimisation to do next. That
 * argument cannot be settled with a total. This attributes the total to the
 * objects that carry it, so the next decision is arithmetic instead of taste.
 *
 * It also answers the question a frame counter cannot: whether a frame is
 * expensive because of geometry the camera can SEE or geometry that is merely
 * loaded. Those have opposite fixes (cull it / shrink it), and only this
 * distinguishes them.
 *
 * WHAT IT DELIBERATELY DOES NOT DO
 * -------------------------------
 * - It does not sample over time. A census is a snapshot; frame-varying budgets
 *   belong to the flythrough sweep, which owns that measurement.
 * - It does not judge. A number is not a budget. `assertTriangleBudget` is the
 *   separate, opt-in helper for a test that wants a ceiling.
 */

export interface CensusEntry {
  name: string;
  type: string;
  /** Triangles per instance, i.e. what one copy of the geometry costs. */
  trisPerInstance: number;
  /** Instance count for an InstancedMesh, otherwise 1. */
  instances: number;
  /** trisPerInstance × instances. */
  triangles: number;
  visible: boolean;
  castShadow: boolean;
  receiveShadow: boolean;
  /** `false` means the object opts out of frustum culling and is always drawn. */
  frustumCulled: boolean;
  parent: string;
  depth: number;
}

export interface SceneCensus {
  objects: number;
  /** Every triangle in the graph, visible or not. */
  totalTriangles: number;
  /** Triangles in objects that are actually visible. */
  visibleTriangles: number;
  /**
   * Visible triangles in shadow-casting objects. These are paid a SECOND time by
   * the shadow pass, which is why the overlay says "all passes".
   */
  shadowTriangles: number;
  /** Objects drawn every frame regardless of the camera. */
  unculledCount: number;
  byType: Record<string, number>;
  /** The heaviest visible objects, largest first. */
  top: CensusEntry[];
}

function trianglesOf(geometry: THREE.BufferGeometry): number {
  const position = geometry.getAttribute('position');
  if (!position) return 0;
  const index = geometry.getIndex();
  // Indexed geometry is the normal case and is the cheaper one to transform.
  return index ? Math.floor(index.count / 3) : Math.floor(position.count / 3);
}

export function censusScene(root: THREE.Object3D, topCount = 20): SceneCensus {
  const entries: CensusEntry[] = [];

  root.traverse((object) => {
    const mesh = object as THREE.Mesh;
    const geometry = mesh.geometry;
    if (!geometry) return;

    const perInstance = trianglesOf(geometry);
    if (perInstance === 0) return;

    const instances = (mesh as unknown as THREE.InstancedMesh).isInstancedMesh
      ? Math.max(1, (mesh as unknown as THREE.InstancedMesh).count)
      : 1;

    entries.push({
      name: object.name || '(unnamed)',
      type: object.type,
      trisPerInstance: perInstance,
      instances,
      triangles: perInstance * instances,
      visible: object.visible,
      castShadow: object.castShadow === true,
      receiveShadow: object.receiveShadow === true,
      frustumCulled: object.frustumCulled !== false,
      parent: object.parent?.name || object.parent?.type || '',
      depth: (() => {
        let depth = 0;
        for (let node = object.parent; node; node = node.parent) depth += 1;
        return depth;
      })(),
    });
  });

  const sum = (list: CensusEntry[]): number => list.reduce((total, entry) => total + entry.triangles, 0);
  const visible = entries.filter((entry) => entry.visible);
  const byType: Record<string, number> = {};
  for (const entry of entries) byType[entry.type] = (byType[entry.type] ?? 0) + entry.triangles;

  return {
    objects: entries.length,
    totalTriangles: sum(entries),
    visibleTriangles: sum(visible),
    shadowTriangles: sum(visible.filter((entry) => entry.castShadow)),
    unculledCount: visible.filter((entry) => !entry.frustumCulled).length,
    byType,
    top: visible.slice().sort((a, b) => b.triangles - a.triangles).slice(0, topCount),
  };
}

/**
 * Opt-in ceiling check for a test that wants a triangle budget.
 *
 * The default budget is deliberately generous: it exists to catch a change that
 * multiplies geometry, not to enforce a performance target nobody measured on
 * the target hardware. Tighten it per scene with real numbers, and only from a
 * measurement — a budget invented in a test is a claim wearing a test's clothes.
 */
export const DEFAULT_TRIANGLE_BUDGET = 2_000_000;

export function assertTriangleBudget(census: SceneCensus, budget = DEFAULT_TRIANGLE_BUDGET): void {
  if (census.visibleTriangles <= budget) return;
  const worst = census.top.slice(0, 5)
    .map((entry) => `${entry.name} (${entry.triangles}${entry.instances > 1 ? ` ×${entry.instances}` : ''})`)
    .join(', ');
  throw new Error(
    `visible triangles ${census.visibleTriangles} exceed the budget of ${budget}. Heaviest: ${worst}`,
  );
}

/** One-line summary for a log or a HUD, largest contributors first. */
export function formatCensus(census: SceneCensus, topCount = 5): string {
  const parts = [
    `${census.visibleTriangles} visible tris`,
    `${census.shadowTriangles} in shadow casters`,
    `${census.objects} objects`,
    `${census.unculledCount} unculled`,
  ];
  if (census.top.length > 0) {
    const worst = census.top.slice(0, topCount)
      .map((entry) => `${entry.name}:${entry.triangles}`)
      .join(' ');
    parts.push(`heaviest ${worst}`);
  }
  return parts.join(' · ');
}
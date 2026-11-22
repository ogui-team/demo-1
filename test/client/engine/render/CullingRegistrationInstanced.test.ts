import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

/**
 * The instanced batches ARE registered for culling.
 *
 * THE BUG
 * -------
 * `registerStaticLevelGeometryForCulling` used to skip every
 * `THREE.InstancedMesh`, with a comment claiming "three.js's own frustum test
 * plus the per-object cullMaxDistance already handles them". Nothing read
 * `cullMaxDistance` for an unregistered object: the batches carry the 660 m
 * budget baked by `AureliaInstancedProps.build()`, but the only consumer of
 * that budget is `CullingSystem.update()`, which iterates REGISTERED entries.
 * Unregistered batches therefore got three.js's per-frame frustum test against
 * the camera's 5000 m far plane and nothing else — every chunk in view was
 * submitted regardless of the budget.
 *
 * Measured 2026-11-18 on the real build (solo frontier, Sunwell spawn): 3,292
 * of 3,524 batches "visible", 1,762 draws/frame. After re-registering: the
 * distance test culls every batch past 660 m + chunk radius.
 *
 * The skip was introduced when chunks were 256 m (10,240 batches → the cull
 * pass would have run 3-4 ms, over the 2.5 ms budget). At 512 m the same world
 * is 3,524 batches and custom-center entries skip the matrix compose, landing
 * ≈ 1 ms per 0.1 s pass. The chunk size and the registration are one trade.
 *
 * A source scan rather than a behavioral test (the coordinator's constructor
 * needs the full runtime): call sites and absence-of-skip are facts a regex
 * can check, per the repo's AureliaInstancedProps.cullBudget.test.ts
 * convention. The region assertions make the scan fail loudly if the method
 * moves or is renamed — a scan whose region silently matched nothing would
 * pass on any input whatsoever.
 */

const ROOT = resolve(__dirname, '../../../../')
const COORDINATOR = resolve(
  ROOT,
  'client/src/4-runtime/runtime/coordinators/ClientWorldRuntimeCoordinator.ts',
)

describe('registerStaticLevelGeometryForCulling', () => {
  it('registers InstancedMesh batches instead of skipping them', () => {
    const source = readFileSync(COORDINATOR, 'utf8')

    // The method body: from its signature to the next method at the same
    // indent. A scan that cannot find the method is not testing the wiring.
    const region = source.match(
      /registerStaticLevelGeometryForCulling\(group: THREE\.Group\): void \{([\s\S]*?)\n {2}\}/,
    )
    expect(
      region,
      'registerStaticLevelGeometryForCulling moved or was renamed — this guard is no longer testing anything',
    ).not.toBeNull()

    // The skip itself: `instanceof THREE.InstancedMesh` followed by an early
    // return inside the traverse. Its absence is the fix; if someone re-adds
    // the skip for entry-count reasons, the chunk size has to be revisited in
    // the same change (the two numbers are one trade).
    expect(
      region![1],
      'registerStaticLevelGeometryForCulling skips InstancedMesh again — the baked cullMaxDistance is unread for them and every batch in the 5000 m frustum is drawn',
    ).not.toMatch(/instanceof THREE\.InstancedMesh\s*\)\s*return/)

    // And the registration itself survives: InstancedMesh extends Mesh, so the
    // Mesh branch adopts the batches once the skip is gone.
    expect(
      region![1],
      'the Mesh registration branch is gone — nothing adopts the batches and the distance budget is dead again',
    ).toMatch(/registerForCulling\(object, registrationId, 'render'\)/)
  })
})
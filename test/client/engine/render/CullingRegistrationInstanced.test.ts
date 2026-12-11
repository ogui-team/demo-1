import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

/**
 * The instanced batches are NOT registered for culling, and that is a trade
 * with a measurement on both sides.
 *
 * THE HISTORY, BECAUSE THIS ASSERTION HAS FLIPPED TWICE
 * ----------------------------------------------------
 * On 2026-11-18 the batches WERE registered, and this file asserted the skip
 * could not come back. That measurement was taken with 512 m chunks (3,524
 * batches, cull pass ≈ 1 ms per 0.1 s pass): the baked 660 m `cullMaxDistance`
 * on each batch was otherwise unread, so every batch inside three.js's 5,000 m
 * far plane was submitted, and re-registering cut 3,292 "visible" batches down
 * to the distance budget.
 *
 * The chunk size then moved back to 256 m (see `PROP_CHUNK_SIZE` in
 * `AureliaInstancedProps.ts`, measured against the shadow pass), which roughly
 * triples the batch count. Re-measured on 2026-12-05 through the real
 * `CullingSystem` in `RenderBudgetMeasurement.test.ts`, with every batch
 * registered: 11,016 cull entries cost 5.45 / 4.80 / 2.83 ms per pass at the
 * three player vantages, against `PerformanceBudgets.cullPassWarnMs` of 2.5.
 * The skip is what buys that budget back, and three.js's own frustum test
 * (batches carry `frustumCulled = true`) still rejects what the camera cannot
 * see. What is lost is the DISTANCE test for props.
 *
 * So the two numbers are one trade, exactly as the previous version of this
 * file said: if the skip is removed, the chunk size has to be revisited in the
 * same change, and vice versa. This test pins both ends so neither can move
 * alone.
 *
 * A source scan rather than a behavioral test (the coordinator's constructor
 * needs the full runtime): call sites and absence-of-skip are facts a regex
 * can check, per the repo's `AureliaInstancedProps.cullBudget.test.ts`
 * convention. The region assertion makes the scan fail loudly if the method
 * moves or is renamed — a scan whose region silently matched nothing would
 * pass on any input whatsoever.
 */

const ROOT = resolve(__dirname, '../../../../')
const COORDINATOR = resolve(
  ROOT,
  'client/src/4-runtime/runtime/coordinators/ClientWorldRuntimeCoordinator.ts',
)
const INSTANCED_PROPS = resolve(
  ROOT,
  'client/src/4-runtime/runtime/coordinators/AureliaInstancedProps.ts',
)

describe('registerStaticLevelGeometryForCulling', () => {
  it('keeps the InstancedMesh skip and the chunk size it was measured at', () => {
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

    // The skip: `instanceof THREE.InstancedMesh` followed by an early return
    // inside the traverse. Removing it is a decision that owes the chunk size
    // a fresh measurement (see the file docblock) — this assertion is the
    // question, not the answer.
    expect(
      region![1],
      'the InstancedMesh skip is gone — re-registering every batch at 256 m chunks measured 5.45 ms against a 2.5 ms cull budget; revisit PROP_CHUNK_SIZE in the same change',
    ).toMatch(/instanceof THREE\.InstancedMesh\s*\)\s*return/)

    // And the rest of the registration survives: the skip is specific to the
    // batches that carry their own baked cull data, not a disable.
    expect(
      region![1],
      'the Mesh registration branch is gone — ordinary level meshes stop being culled',
    ).toMatch(/registerForCulling\(object, registrationId, 'render'\)/)

    // The other half of the trade. If chunks shrink or grow, the entry count
    // and therefore the cull-pass cost move, and the skip decision has to be
    // re-measured rather than inherited. 1024 m is the draw-call-bound setting
    // (256 m produced ~8,169 batches = ~8,000 draw calls, 15 fps live); see
    // AureliaInstancedProps.chunking.test.ts for the two-sided guard.
    const props = readFileSync(INSTANCED_PROPS, 'utf8')
    expect(props, 'PROP_CHUNK_SIZE moved without revisiting the culling trade')
      .toMatch(/const PROP_CHUNK_SIZE = 1024;/)

    // The skip's premise: the batches really do carry their own cull data, so
    // skipping them is "unregistered distance budget", not "no distance data".
    expect(props).toMatch(/mesh\.userData\.cullCenter = /)
    expect(props).toMatch(/mesh\.userData\.cullRadius = /)
    expect(props).toMatch(/mesh\.userData\.cullMaxDistance = /)
  })
})

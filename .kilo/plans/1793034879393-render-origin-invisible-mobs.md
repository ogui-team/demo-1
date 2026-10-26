# Fix Plan — Invisible Mobs Outside Spawn + Black Trees / Pitch Black Rocks

**Goal:** Mobs should remain visible (not just healthbars) when walking away from spawn; trees should not be pitch-black at high quality; rocks should not be pitch-black. The floating-origin render-space vs world-space split and the foliage AO bake in local space are the likely causes.

**Agent:** client-render

**Evidence from playtest (Session A):**
- `K15 Floating origin` — "i walk outside, enemy mobs turn invisible (i only see their healthbars, which also seem buggy, the black and green isnt aligned); i also find the verdant hollow waypoint ^^ walking past the level 12 invisible mobs.. and some pitch black rocks :D"
- `K2 Foliage AO bake` — "trees are entirely black :D, signboard, sunwell merchant too, some foliage also seems super bright"
- `A3.2 Foliage` — "only in the higher quality settings the trees are black.. we do also lack the new trees that were made recently with the random seed generator etc.."
- `A5.2 Fog` — "fog doesnt really change color depending on the daytime? ... the background silhouette becomes sorta greyish at 0.26 time of day with storm front or overcast mist selected"

**Code to inspect:**
- `client/src/2-systems/render/world/OriginRebaseSystem.ts` — floating origin, render-space vs world-space split.
- `client/src/2-systems/render/VertexAO.ts:12-84` — `applyVertexAOToGroup`, ground factor from local y (known bug: instanced unit primitives baked as ground contact).
- `client/src/2-systems/render/**` — culling (`frustumCulled`), shadow map (`WebGLShadowMap.renderObject` reads `frustumCulled`).
- `client/src/4-runtime/runtime/bootstrap/systemRegistration.ts` — `registerStaticLevelGeometryForCulling`, culling entries with `space` field.
- `client/src/2-systems/render/**` — fog, time-of-day, sky shader (`AtmosphericSkyShader.ts`).
- `AGENTS.md §4b` — floating origin rules: `space: 'world' | 'render'` on culling entries; only `THREE.Object3D` transforms are in render space.

**Steps:**
1. Reproduce: Walk ~256 m from aurelia_hub spawn. Observe: mobs invisible (healthbars only, misaligned), pitch black rocks.
2. Confirm culling entries for level geometry carry `space: 'render'` and entity meshes carry `space: 'world'`; consumers must not mix them.
3. Raycast against level geometry: step into render space, cast, step back. Make the round trip visible in code.
4. Fix foliage AO: skip `InstancedMesh` shared unit geometry in `applyVertexAOToGroup` so per-instance scale isn't baked as ground contact (trees black).
5. Fix fog/time-of-day: fog color should track daytime; horizon should match sky at storm front / overcast transitions.
6. Verify instanced batch chunking (256 m) so shadow sphere doesn't swallow whole sectors (K16, stuttering).

**Verification:**
- Walk 256 m from spawn: mobs visible, healthbars aligned, no pitch-black rocks.
- Trees not black at high quality; cards not brighter than trees.
- Fog color changes with daytime; horizon properly shaded at storm front / overcast.
- `npm run type-check`
- `npm run validate:architecture`
- `npx vitest run --config test/vitest.config.ts test/render test/client/engine/render`
- Re-run Session A3.1–A3.5 and K2/K15/K16 from the playtest plan: all Worked? = Y

**Playtest reference:** `.kilo/plans/1793034879393-aurelia-hub-playtest.md` (Session A A3, K2/K15/K16)
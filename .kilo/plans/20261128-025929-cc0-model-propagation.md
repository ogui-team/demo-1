# Work Order — CC0 Model Import Pipeline (multi-source → engine `.glb`)

> Handoff-ready. Implement top-to-bottom. Do not rebuild what exists (§3). Do not touch
> lead-owned files directly (§11). Evidence for every claim (§9).

---

## 1. Handoff summary

| Field | Value |
|---|---|
| **Target** | A repeatable Node pipeline that turns curated CC0 sources into engine-ready `.glb`, wired **additively** (`cc0_*` pack) **and** as **overrides** of procedural blockout bodies. |
| **In-Scope Whitelist** | `scripts/cc0-import/**` (new), `scripts/pack-models.mjs` (arg), `client/src/assets/props/cc0_*` (new), `client/src/assets/models/cc0Overrides.ts` (new), `client/src/assets/models/index.ts` (additive loop + guarded register), `client/src/assets/prefabs/cc0_prefabs.ts` (new), `package.json` (devDeps + script), `test/client/assets/Cc0AssetPack.test.ts` (new). |
| **Out of Scope** | No engine/layer changes, no new systems, no edits to `PrefabVisualSource`/`GltfModelCache`/`EntityRenderer`, no CI integration of the importer, no commit/merge (lead does that). |
| **Deterministic Acceptance Test** | `node scripts/cc0-import/run.mjs --source=quaternius --limit=5` → 5 `.glb` + `cc0_manifest.json` + `cc0Assets.ts`; `node scripts/pack-models.mjs --manifest=…` packs them; `npx vitest run --config test/vitest.config.ts test/client/assets/Cc0AssetPack.test.ts` is green and **fails if the manifest↔registry↔file join is broken**. Plus `npm run type-check` + `npm run validate:architecture` + `npm run validate:authority`. |
| **Definition of Done** | Small curated pack committed (assets + manifest + registry + test green), override proven on one key in the live editor, perf within `PerformanceBudgets`, handover note written. |

---

## 2. Goal & aesthetic

Make the world's "models that aren't really there" (procedural blockout bodies) real, using
the best-fit **CC0** sources — no licensing friction. Aesthetic target: **dystopic / eldritch
/ occult / ruined low-poly**, matching the tropical-horror frontier and gothic maps. The
engine is already a drop-in `.glb` override host; this is a content pipeline, not an engine change.

---

## 3. What already exists — do NOT rebuild

| Thing | Location | Why it matters |
|---|---|---|
| Authored-model override layer | `client/src/2-systems/gameplay/systems/assets/GltfModelCache.ts` | Loads `/assets/models/<key>.glb` (or packed `all_models.glb`), extracts by `node[0].name === key`, origin-to-feet, arm pivots, procedural fallback. Meshopt decoder already wired. |
| Packer | `scripts/pack-models.mjs` | Merges per-key `.glb` → `all_models.glb`, `node[0].name = template`, manifest-driven `{template,file}`. Hardcoded to `biome_manifest.json`. |
| Pack precedent | `client/src/assets/props/{biomeAssets.ts,biome_manifest.json,index.ts}` | The 106-prop biome pack: registry + placement/stats + exports. Copy its shape. |
| Registry API | `AssetRegistry.{registerAuthoredModelAsset,hasAsset,hasModelTemplate}` | `registerAuthoredModelAsset` early-returns if a template exists. |
| Guards | `AssetIntegrityValidator`, `ModelBrowserPanel`, `BiomeAssetPack.test.ts` | Integrity report, editor browser, the test to mirror. |
| Toolchain | Node v24; **no Blender**, no `gltf-transform` yet | Add `@gltf-transform/cli` + unzip as devDeps. |

---

## 4. Load-bearing correction (verified, not assumed)

`EntityRenderer` `custom` (L794) and `dummyPrefab` (L758) call `createBestAvailableInstance(key)`,
which **prefers a loaded `.glb` and only then falls back to the procedural template**. So
dropping `<key>.glb` overrides a templated key **without deleting its registration** —
`models/README.md`'s "procedural wins" describes the older `AssetRegistry.createInstance` path,
not the live renderer path. **Override = a single choke-point skip (§8 Stage 6), not table surgery.**

---

## 5. Decisions (locked)

1. **Bulk** import pipeline (download + convert + pack), not a one-off PoC.
2. Wire **both** additive pack **and** override, fully, in v1.
3. **Multi-source**, curated for the dystopic/eldritch style (§6); one `SourceAdapter` interface.
4. Default **`--no-ai`** (human-authored preferred); AI packs opt-in.
5. v1 ships the pipeline + a **small curated pack**; scale is a flag (`--limit`/allowlist).

---

## 6. Curated CC0 sources (ranked by fit × license-clean × pipeline-friendliness)

| # | Source | License / auth | Fit & picks | Caveat |
|---|---|---|---|---|
| 1 | **Quaternius** (quaternius.com / poly.pizza / opengameart.org) | CC0, no auth | *Modular Dungeons* (45+ walls/floors/arches/doors/pedestal/crate/barrel/skull/chest/statue); *Ultimate Monsters* (50 animated, glTF); *Fantasy Props MegaKit* (94 CC0). **Best polygon-budget match.** | Low detail by design |
| 2 | **3DAssets.dev "Hollowwick Halloween"** | CC0, no auth, three.js-ready GLB, no decoders | Gothic/occult/graveyard (mausoleum, sarcophagus, coffin, headstones, candelabrum, ritual table, grimoire, scrying orb, brazier, cauldron, apothecary cabinet, gates, ghosts, skulls). **Strongest theme match.** | AI-generated; some scenes ~54k tris → decimate |
| 3 | **Sketchfab CC0 curated** (Data API) | CC0, `$SKETCHFAB_TOKEN` | *Lovecraft – Ancient Ones* (Cthulhu, Deep One, Ghast, idols, relics); *Lovecraftian* (cultist, Nightgaunt); *occult shop assets* (candelabrum, grail, potions, gargoyle); *Dark Academia CC0* (skulls, celestial globe, cabinet); *Cursed Wrought Iron Reliquary* (29.5k tris). | Per-model license check; rate limits |
| 4 | **Smithsonian Open Access** (3d.si.edu) | CC0, `$SMITHSONIAN_KEY` | Skeletons/crania, ritual vessels (taotie), reliquaries, statues → ancient eldritch relics. | High-poly → heavy decimation; cultural-sensitivity filter |
| 5 | **Poly Haven** (polyhaven.com) | CC0, no auth | Grounded filler (lanterns, crates, chains, tools). | Realistic → clashing; use sparingly |
| 6 | **OpenGameArt / Terraintale** | CC0 (filter; some CC BY) | Quaternius mirrors; *animated daemon* (rigged); 152 CC0 clutter (amphorae, canopic jars, bone piles, skull rack, ribcage, fetish pole, rune circle). | Filter to CC0 only |

**License rule (all sources):** verify CC0 **per asset** (never trust a collection label);
record `source`, `sourceUrl`, `license`, `aiGenerated` in the manifest; skip CC BY.

---

## 7. Pipeline (all new code under `scripts/cc0-import/`, outside `client/src`)

`validate:architecture` never scans `scripts/` (same as `experiments/`).

### Stage 0 — scaffold
`run.mjs` (orchestrator: `--source --limit --allow --deny --maxTris --no-ai --dry-run`),
`sources/` adapters, shared `Store` (on-disk cache + cursor + provenance log).

### Stage 1 — `download.mjs` (source-pluggable)
Interface: `SourceAdapter { list(cursor): {items, next}; fetchAsset(item): {zip|glb, meta} }`.
- `sketchfab.mjs` — `GET /v3/collections/{uid}/models` → `GET /v3/models/{uid}/download`
  (signed `gltf.url`, ~300s) → ZIP. `Bearer $SKETCHFAB_TOKEN`; backoff + token rotation; uid cache.
- `quaternius.mjs` / `opengameart.mjs` — static CC0 pack ZIPs; unzip; enumerate GLBs. No auth.
- `3dassets.mjs` — read pack `manifest.json` (CDN GLB URLs); fetch per model. No auth/decoders.
- `smithsonian.mjs` — `api.data.gov` (`$SMITHSONIAN_KEY`), `media_usage=CC0`, fetch glb/obj.
- `polyhaven.mjs` — CC0 models via API.
- **License gate (all):** assert CC0 per asset; record provenance. **Curate by type**
  (reliquary/altar/cross/statue/vessel/casket/skull/gate).

### Stage 2 — `convert.mjs` (`@gltf-transform/cli`)
Unzip → `optimize`/`simplify` (decimate), `resize` (≤256px), `prune`, meshopt → single `.glb`.
- **Budget:** ≤ ~2000 tris LOD0, ≤256px, 1–3 materials; skip over `--maxTris`.
- **Scale (loader does NOT):** measure `Box3`, scale uniformly to `defaultHeight`, bake into GLB,
  record `scaleFactor`.
- **Material fit (#1 visual risk):** authored `.glb` keep their own materials
  (`preserveModelColors` skips authored) → photoreal PBR clashes with flat Lambert. Per source:
  (a) bake to one `baseColor` + flat/Lambert-friendly material, or (b) hero-only PBR. Strip
  normal/rough/metal maps for bulk; sampler = nearest.
- **Collision:** derive `box`/`cylinder` from `Box3`, or `decorative: true`.
- Do **not** double-shift origin (`normalizeToFeet` owns Y).

### Stage 3 — `build-manifest.mjs`
Emit `client/src/assets/props/cc0_manifest.json` (biome shape + `source, sourceUrl, license,
aiGenerated, defaultHeight, scaleFactor, decorative`) and `cc0Assets.ts` (`CC0_PROP_REGISTRY`).
**Namespacing:** `cc0_<source>_<slug>` (e.g. `cc0_q_skull`, `cc0_hh_sarcophagus`); filename ==
key == `node[0].name`; dedupe by content hash. Emit `cc0Overrides.ts` (`CC0_OVERRIDE_KEYS`).

### Stage 4 — pack
Parameterize `pack-models.mjs` with `--manifest=<path>`; merge manifests → `all_models.glb`.
Output `.glb` → `client/public/assets/models/`; rerun pack.

### Stage 5 — wire (additive)
`assets/models/index.ts`: table-driven `registerAuthoredModelAsset(key, /assets/models/<file>)`
from `CC0_PROP_REGISTRY` (mirror biome loop L627). New `prefabs/cc0_prefabs.ts` so props are placeable.

### Stage 6 — wire (override, single choke point)
`index.ts` registration loops pass a **guarded** `registerModelTemplate` that skips
`CC0_OVERRIDE_KEYS` (one local wrapper, reversible). Override mode drops the `.glb` at the
existing key **and** adds it to the set. `index.ts` is lead-owned → emit a reviewable diff.

### Stage 7 — place (additive must appear)
Deterministic scatter (seeded RNG via determinism shim — no wall-clock) per map/biome
(gothic→castle, eldritch→frontier altars, monsters→enemy variants); density + allowlist = config.
Unique meshes can't instance → budget draw calls / static-batch.

---

## 8. New / changed files

- **New:** `scripts/cc0-import/{run,download,convert,build-manifest}.mjs`,
  `scripts/cc0-import/sources/{sketchfab,quaternius,opengameart,3dassets,smithsonian,polyhaven}.mjs`,
  `scripts/cc0-import/README.md`.
- **New (client, layer-null `assets/`):** `props/cc0_manifest.json`, `props/cc0Assets.ts`,
  `prefabs/cc0_prefabs.ts`, `models/cc0Overrides.ts`.
- **Changed (shared, lead-batched):** `scripts/pack-models.mjs` (arg),
  `assets/models/index.ts` (additive loop + guarded register), `package.json`
  (devDeps `@gltf-transform/cli`, `yauzl`/`adm-zip`; script `cc0:import`).
- **New test:** `test/client/assets/Cc0AssetPack.test.ts` (mirror `BiomeAssetPack.test.ts`).

---

## 9. Verification (AGENTS §6 — evidence, not claims)

1. `node scripts/cc0-import/run.mjs --source=quaternius --limit=5 --dry-run` → 5 enumerated,
   CC0 asserted, no writes.
2. `--limit=5` → 5 `.glb`, manifest + registry generated, pack merges.
3. `npx vitest run --config test/vitest.config.ts test/client/assets/Cc0AssetPack.test.ts`
   → manifest↔registry↔file agree; real loader; origin at feet; **scale == `defaultHeight`**;
   **collision or `decorative`**; budget; material mode. **Mutation-check** (break join → fails).
4. Override proof: map one blockout key → cc0 source, run override, boot editor, real mesh draws
   (ModelBrowser = authored), `AssetIntegrity` green.
5. `npm run type-check` + `npm run validate:architecture` + `npm run validate:authority`.
6. Perf: place a CC0 pack, confirm within `PerformanceBudgets` (cull-pass ms, shadow instances).

---

## 10. Definition of Done / milestones

- **M1 Scaffold + Quaternius adapter + convert + pack** (no auth) → 5-prop additive pack green.
- **M2 Wire additive (registry + prefabs + scatter) + `Cc0AssetPack.test.ts`** green.
- **M3 Override mode + one key proven in editor.**
- **M4 Add 3DAssets + Sketchfab adapters; curated pack; perf pass; handover note.**

---

## 11. Guardrails & traps

- **filename == key == `node[0].name`** or the loader silently falls back (biome test guards it).
- **No double origin shift** — loader owns `normalizeToFeet`; `groundOffsetY` is provenance only.
- **Black-hole classifier:** converter "skip" logs the reason (never `catch {}`); unknown stays observable.
- **Disposal:** converted models are cache-owned; never dispose shared geometry per instance.
- **Determinism:** scatter uses the seeded shim; no wall-clock/unseeded randomness.
- **Shared/lead-owned** (`index.ts`, `pack-models.mjs`, `PrefabVisualSource`): emit diffs, lead merges;
  stage only your files; the tree is often dirty (other agents).
- **Rollout:** 5-model batch before any full run; scale is a config change.

---

## 12. Gaps & risks (must be handled, not discovered later)

1. **Art-style clash** — authored `.glb` keep materials; photoreal clashes with flat Lambert → Stage 2.
2. **Scale not normalized by loader** — bake to `defaultHeight`.
3. **No collision on imports** — derive or `decorative`.
4. **Draw calls / VRAM / cache thrash** — unique meshes defeat instancing; `MAX_CACHED_MODELS=32`
   thrashes; `all_models.glb` fetched whole → cap size / stream (`?glbstream=1`) / per-file.
5. **Enemy/weapon swaps** — animated monsters vs procedural `poseArms` (double-animate/T-pose);
   weapons need grip alignment.
6. **Placement deterministic + per-map curated** — one mixed-style blob reads incoherent.
7. **Non-copyright rights** — CC0 ≠ trademark/publicity/cultural-sensitivity; filter + provenance.
8. **Reproducibility** — pin source versions/hashes; importer never in CI (only pack + test).
9. **Override shadowing nuance** — `isAuthoredModelAsset` false (template exists) while
   `isAuthoredModelBody` true once loaded; test the live path, not the flag.
10. **AI content** — default `--no-ai`.

---

## 13. Resource reality

- Auth: Sketchfab `$SKETCHFAB_TOKEN`, Smithsonian `$SMITHSONIAN_KEY`; others none. Missing key →
  skip that source, run the rest.
- Rate limits + 300s signed URLs → bulk is hours, resumable, backoff.
- Storage: source ZIPs tens of GB; cache + `--limit` + decimation keep packed output small
  (biome = 2.7 MB / 106). Cap packed size / stream / strip PBR for VRAM.

## 14. Open follow-ups (non-blocking)

- Confirm CC0 license UIDs per source (Sketchfab `GET /v3/licenses`; Smithsonian `media_usage`).
- AI allowed by default? (default: no). LOD1/LOD2 or LOD0-only in v1?
- First batch: Quaternius *Modular Dungeons* + *Fantasy Props* (additive) + one eldritch reliquary (override).
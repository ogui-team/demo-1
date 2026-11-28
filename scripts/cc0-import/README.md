# scripts/cc0-import

A repeatable Node pipeline that turns curated **CC0** sources into engine-budget
`.glb` bodies, then wires them into the game **additively** (a `cc0_*` prop pack)
and, when a key is listed as an override, **in place of** a procedural blockout.

It lives outside `client/src` on purpose: `validate:architecture` never scans
`scripts/`, so the pipeline may use Node built-ins and devDeps freely. The
importer is **never run in CI** — only the committed pack (the generated
manifest + registry + `.glb` bodies) and `Cc0AssetPack.test.ts` are.

## Quick start

```bash
# 1. Enumerate + license-gate only (no writes)
node scripts/cc0-import/run.mjs --source=quaternius --limit=5 --dry-run

# 2. Download + convert + emit artifacts (5-model batch)
node scripts/cc0-import/run.mjs --source=quaternius --limit=5

# 3. Merge the CC0 pack into all_models.glb (biome is always included)
node scripts/pack-models.mjs --manifest=client/src/assets/props/cc0_manifest.json

# 4. Verify the join (registry == manifest == disk) through the real loader
npx vitest run --config test/vitest.config.ts test/client/assets/Cc0AssetPack.test.ts
```

`npm run cc0:import -- --source=quaternius --limit=5` is the same as step 2.

## Flags

| Flag | Meaning |
|---|---|
| `--source` | adapter id: `quaternius`, `polyhaven`, `3dassets`, `sketchfab`, `smithsonian`, `opengameart` (required) |
| `--limit` | max models to import this run (default 5) |
| `--allow` / `--deny` | comma lists of id substrings to keep / drop |
| `--maxTris` | LOD0 triangle ceiling (default 2000) |
| `--no-ai` | skip AI-generated assets (**default on**; `--no-ai=false` to include) |
| `--dry-run` | enumerate + license-gate, write nothing |

## Stages

1. **run.mjs** — orchestrator: list → license gate → allow/deny/ai filter →
   fetch (cached) → convert → build-manifest.
2. **download.mjs** — the `SourceAdapter` contract (`list(cursor)`,
   `fetchAsset(item)`), honest HTTP helpers (a `text/html` 200 is refused, never
   parsed as JSON/GLB), and `Store` (content-hash cache + per-source cursor +
   provenance log under `.cache/`, git-ignored).
3. **sources/**.mjs — one adapter per source. `quaternius` resolves the CC0
   Modular Dungeons pack through poly.pizza's static GLB CDN (no auth);
   `polyhaven` uses the public API (no auth); `3dassets` reads a configured
   `manifest.json`; `sketchfab` / `smithsonian` need a token/key (observable
   skip when unset); `opengameart` fails loudly on non-GLB (FBX/OBJ) mirrors.
4. **convert.mjs** — gltf-transform: strip PBR maps (keep baseColor), force
   NEAREST samplers, weld → simplify (decimate) → prune → dedup, **bake a uniform
   scale to `defaultHeight`** (the loader does not scale), name `node[0]` after
   the key, write one uncompressed `.glb`. Over-budget models are **skipped with
   the reason logged** (never a silent catch).
5. **build-manifest.mjs** — emits the three client artifacts (below), deduping by
   content hash.

## Output artifacts

| File | Role |
|---|---|
| `client/src/assets/props/cc0_manifest.json` | placement + provenance (biome shape): collision, stats, `defaultHeight`, `scaleFactor`, `decorative`, `source/sourceUrl/license/aiGenerated`, `groundOffsetY` |
| `client/src/assets/props/cc0Assets.ts` | `CC0_PROP_REGISTRY` (id → definition) |
| `client/src/assets/prefabs/cc0_prefabs.ts` | `CC0_PROP_PREFABS`, derived at load (placeable in the spawn/object browser) |
| `client/src/assets/models/cc0Overrides.ts` | `CC0_OVERRIDE_KEYS` (empty for an additive-only pack) |
| `client/public/assets/models/cc0/<key>.glb` | per-prop bodies (in a subdir so the biome pack's "exactly 106 in the root" invariant holds) |
| `client/public/assets/models/all_models.glb` | the packed file the runtime loads (biome + cc0 merged) |

## The join (load-bearing)

`filename == key == node[0].name`. A mismatch is silent at runtime: the loader
requests a URL that is not there and draws a procedural placeholder.
`Cc0AssetPack.test.ts` asserts registry == manifest == disk and that every body
parses through the real `GLTFLoader` at the right height, on the ground, within
budget, with collision or `decorative`.

## Overrides

A key in `CC0_OVERRIDE_KEYS` is skipped by the guarded `registerModelTemplate`
in `models/index.ts`, so the authored `.glb` is the only body. The live renderer
already prefers a loaded `.glb` over a procedural template
(`GltfModelCache.createBestAvailableInstance`), so the guard is the single choke
point that makes the file unambiguous. Empty set = additive-only pack.

## Traps encoded here

- **filename == key == node[0].name** — or silent fallback.
- **No double origin shift** — the loader owns `normalizeToFeet`; `groundOffsetY`
  is provenance only.
- **Scale is baked** — the loader does not scale; `scaleFactor` is recorded.
- **No silent skips** — over-budget / non-GLB / unconfigured sources log the reason.
- **Determinism** — seeds derive from content hash; no wall-clock, no RNG.
- **Cache-owned bodies** — instances are marked `sharedAssetInstance`; never
  dispose per-instance geometry.
- **Pinned sources** — the poly.pizza bundle URL is pinned; the importer is not
  in CI.

## Not done here (follow-ups)

- **Deterministic scatter** (Stage 7): auto-placing the pack per map/biome via the
  determinism shim. The prefabs are placeable by hand in the editor today.
- **Enemy/weapon swaps**: animated monsters vs procedural `poseArms`; weapons need
  grip alignment.
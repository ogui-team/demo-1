# Adding a model

Every model in this engine is either **generated in TypeScript** or **a `.glb` you
drop into `public/assets/models/`**. There is no other kind, and no authoring tool
in the middle: the whole point is that a model is a function call or a file, never a
blob the engine has to be taught to interpret.

Both routes end at the same place — an **asset key** like `model_crate_supply` — and
every prefab references it by that key. So content decides *what* something is, and
the two routes decide *how* it is drawn.

| | Generated (default) | Authored `.glb` |
|---|---|---|
| Where | `client/src/assets/models/*.ts` | `public/assets/models/<key>.glb` |
| Wins over the other? | **Yes** | No — a generated template for the same key always wins |
| Cost to the repo | ~110 KB of TypeScript for the whole library | The file, plus the loader |
| Good for | Everything structural, all crates, walls, trees, weapons | Hero art the procedural route cannot express |

The rule in the second row is the important one, and it is deliberate: **a generated
template always beats a dropped-in file.** Dropping `model_axe.glb` next to the
generated `model_axe` changes nothing until you delete or rename the template. That
is what stops someone else's art silently re-skinning existing content, and it means
the fallback direction is always safe.

---

## Route 1 — a generated model

### 1. Write the builder

A builder is `() => THREE.Group`. No arguments, no module-scope construction — the
group is built when the registry asks, so an unused model costs nothing.

```ts
// client/src/assets/models/props.ts
import * as THREE from 'three';
import { mesh, placed, slab } from './shared';

function createMineCrate(): THREE.Group {
  const group = new THREE.Group();

  const body = slab(0.9, 0.7, 0.9, 0x5a4a2a);   // base sits on y = 0
  const lid = mesh(new THREE.BoxGeometry(0.95, 0.12, 0.95), 0x3f3319);
  lid.position.y = 0.76;

  const band = mesh(new THREE.BoxGeometry(0.98, 0.08, 0.2), 0x2a2416);
  const bandB = placed(band, 0, 0.35, 0);        // clone-and-place for repeats

  group.add(body, lid, band, bandB);
  return group;
}

export const PROP_MODELS: ReadonlyArray<readonly [string, () => THREE.Group]> = [
  ['model_mine_crate', createMineCrate],
];
```

**Origin convention: the base sits on `y = 0`.** A model centred on its own origin
lands in the world half-buried. `slab()` does that maths for you.

### 2. Material rules — these are not stylistic preferences

Use the helpers from `./shared` rather than a raw `MeshLambertMaterial`:

| Helper | For |
|---|---|
| `mesh(geometry, color)` | Every structural surface: `MeshLambertMaterial` + `flatShading: true`. |
| `glowMesh(geometry, color, intensity = 1.6)` | A surface that IS the light. A point light alone leaves the mesh flat grey, which reads as a bug rather than as magic. |
| `slab(w, h, d, color)` | A box resting on the ground. |
| `placed(source, x, y, z)` | A clone-and-place for repeated elements. |

Lambert is the cheapest lit material three.js offers, and these are flat-faceted
low-poly forms where a specular highlight would look like a mistake. `flatShading` is
why a box reads as a *carved* object instead of a placeholder, at zero texture cost.

**Enemies are the one deliberate exception** — `MeshPhongMaterial`, because the hit
flash drives per-variant emissive at runtime, which Lambert cannot do cheaply.

Keeping the helpers is what makes style consistency *structural*: a model cannot end
up on a different material without importing a different helper on purpose, and that
choice is visible at the import line rather than buried in a file nobody re-reads.

### 3. Register it

Existing families — `ALTAR_MODELS`, `FETISH_MODELS`, `FX_MODELS`, `ENEMY_MODELS` —
are `ReadonlyArray<readonly [assetKey, builder]>` registered in one loop each by
`registerBuiltinModelAssets()` in `client/src/assets/models/index.ts`.

**Adding to an existing family is one array entry** — no second registration line.
That adjacency of key and builder is what lets the validator find a mismatch by
reading one array instead of diffing two files.

A **new family** is three steps: the module with its table, an export from
`models/index.ts`, and one loop beside the existing four:

```ts
for (const [key, factory] of PROP_MODELS) registerModelTemplate(key, factory);
```

### 4. Name the key

Convention: `model_<subject>_<variant>`.

```
model_crate_supply     model_weapon_shotgun     model_tome_dark
model_rock_large       model_vegetation_vine    model_pillar_gothic
```

Two vocabularies can coexist on purpose. `model_shotgun` is registered as an *alias*
because two item templates point at it while the registry has only ever held
`model_weapon_shotgun`. **Prefer the name your content already uses** and add an
alias line rather than renaming a registered key — renaming fixes one content file
and breaks the other.

---

## Route 2 — an authored `.glb`

For art the procedural route cannot express.

1. Put the file at **`public/assets/models/<assetKey>.glb`** — the filename must be
   the asset key plus `.glb`.
2. Make sure **no generated template exists for that key**. If one does, it wins and
   your file is inert.
3. Load it: `void loadGltfModel(key)`, then check `hasLoadedGltfModel(key)` before
   instantiating. `createBestAvailableInstance(key)` returns the loaded model when
   there is one and the procedural template otherwise, so **it always produces
   something** — a broken model degrades to the fallback instead of to nothing.

`GltfModelCache` normalises the origin to the model's feet and resolves arm pivots,
so a hand-authored rig drops in the same way a generated one does. It also checks the
response `content-type` before parsing: the dev server's `historyApiFallback` answers
every unmatched path with `index.html` and HTTP 200, so a *missing* `.glb` otherwise
fails inside the parser as a **corrupt model** rather than as a missing file.

---

## Wiring it into the world

A prefab (`client/src/assets/prefabs/*.json`) names the model through `assetKey`:

```json
{
  "id": "Prefab_MineCrate",
  "entityType": "Prefab_MineCrate",
  "assetKey": "model_mine_crate",
  "gridW": 1, "gridH": 1
}
```

Item models are referenced the same way from the item definition.

An unresolvable `assetKey` renders as the grey wireframe fallback.

---

## Checking it resolves

`AssetIntegrityValidator` cross-references every declared `assetKey` (from prefabs
and from item definitions) against every registered template, in **both** directions:

- **declared but never built** — the key is wrong, or the builder was forgotten
- **built but never referenced** — dead weight; a model nobody can see

It runs at boot and warns in the console
(`bootstrapClientRuntime.ts`, via `reportAssetIntegrity()`). The same report is
surfaced in the **Model Browser** panel in the editor, so an authoring gap is visible
in the tool rather than only in a console someone has to know to open.

In code:

```ts
import { collectUnresolvedAssetKeys } from '@engine/gameplay/systems/assets/AssetIntegrityValidator';
const report = collectUnresolvedAssetKeys();
```

There is **no `npm run audit:assets` script** — the validator is exercised at boot and
through the panel. Do not add one to a runbook that does not exist.

---

## Where it goes wrong

| Symptom | Cause |
|---|---|
| Grey wireframe box | `assetKey` does not resolve. Check the validator report first. |
| A `.glb` is ignored entirely | A generated template exists for that key. The template wins. |
| Model half-buried in the floor | Built centred on its own origin. Use `slab()`, or offset by `height / 2`. |
| Model looks flat and lifeless | Raw `MeshLambertMaterial` without `flatShading: true`. Use `mesh()`. |
| Light-emitting prop reads as matte grey | A point light with no emissive mesh. Use `glowMesh()`. |
| Model exists only in the editor | A family table that was never wired into `registerBuiltinModelAssets()`. |
| Missing `.glb` reported as a corrupt model | Should not happen — `GltfModelCache` content-type checks for exactly this. If you hit it, that check was bypassed. |
| Prefab resolves but never spawns | Prefab JSON invalid: `gridW`/`gridH` missing, or the id is not in the spawn library. |

---

## Why generated models are the default

A `.glb` per prop is a binary in the repository, a loader path, a compression
decision, and a version skew between what the editor authored and what ships. Making
every model a function means:

- the diff of a colour change is **one hex value on one line**,
- a model can be **derived** — `placed()` repeats a shape instead of copying a mesh,
- the validator can *prove* every declared key resolves, because both sides are code,
- and the whole library is ~110 KB of TypeScript instead of tens of megabytes.

The cost is honest: you cannot sculpt in an external DCC tool and expect the result to
appear by itself. That is what Route 2 is for, and it is a file plus a key — no engine
change, no plugin API, no migration.
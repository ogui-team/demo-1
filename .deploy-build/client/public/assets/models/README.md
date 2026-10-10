# Drop-in 3D models

Files placed here are served at `/assets/models/<name>.glb` — the exact URL
`EntityRenderer.ensurePendingAssetReload` and `PrefabSystem` already request for
a prefab's `assetKey`. No webpack config change and no registration code needed.

## Which file gets loaded

The key is derived mechanically:

| Source                              | URL requested                    |
| ----------------------------------- | -------------------------------- |
| prefab with `"assetKey": "my_axe"`  | `/assets/models/my_axe.glb`      |
| render data `assetKey: "my_axe"`    | `/assets/models/my_axe.glb`      |

So the filename must equal the key plus `.glb`, lower-case snake case.

## The registry problem — read this before you author a file

Dropping in a `.glb` does **not** make the model render. `AssetIntegrityValidator`
reports every key as resolving only because `AssetRegistry` has a procedural
template registered under that key; the `.glb` is only consulted when that key
is *absent*. A key with both a procedural template and a `.glb` silently keeps
the procedural one.

That is intentional: it makes the GLB path a drop-in override for content that
does not exist yet, never a silent re-skin of existing content. To make a `.glb`
take effect you must remove the procedural registration for that key.

## Origin contract

Models are bottom-anchored: **y = 0 is the base**, because the sim writes
`position.y` straight from the terrain height sampler. A GLB exported with its
origin at the geometric centre will spawn half-buried. In Blender export with
+Y up and the object's origin on the ground plane.

## Enemy arm pivots (optional)

Only relevant if the model is used as an enemy. `DummyEnemyVisualSync.poseArms`
writes `rotation.x` every frame on:

- `userData.leftArmPivot`
- `userData.rightArmPivot`

If those nodes are absent the arms stay rigid, which reads as a T-pose in play.
Blender object names do not survive `.glb` export by default — set the node names
explicitly in the export's node-name field, or the pivot search finds nothing.

## Enemy model cache

`DummyEnemySystem` keys its model cache on `variantId`, with the procedural
builder as fallback. A GLTF-authored enemy replaces the procedural body for its
variant only — other variants are unaffected.

## Format notes

- `.glb` (binary) only. A `.gltf` with external `.bin`/textures needs those
  siblings here too, at matching relative paths.
- Draco/Meshopt compression needs the matching decoder wired into `GLTFLoader`;
  the current loader sets neither, so a Draco-compressed file fails and falls
  back to a procedural placeholder. Export uncompressed.
- Textures are `NearestFilter` by convention (PS1 look), set per-texture in
  `AssetLoader.loadTexture`.

## Failure is visible, not silent

A failed load logs and falls back to a procedural placeholder marked
`userData.assetLoadFallback = true`. Watch for that flag: it means your file was
found-in-name but unusable, and the world is showing a stand-in.
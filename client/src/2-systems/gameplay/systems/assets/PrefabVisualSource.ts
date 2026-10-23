/**
 * PrefabVisualSource — which of a prefab's two authored bodies gets drawn.
 *
 * WHY THIS EXISTS AS A MODULE
 * ---------------------------
 * A prefab in this engine can describe its appearance TWICE, and until this
 * module existed the rule for choosing between them was written out inline at
 * the one call site that mattered:
 *
 *   - `assetKey` — a key into the model registry (`client/src/assets/models`).
 *     Today that resolves to a registered procedural template, because there are
 *     no `.glb` files in the repo. It is the layer a real model is dropped into.
 *   - `compositeMesh` — a hand-authored list of primitive parts.
 *
 * The whole tropical enemy catalogue carries BOTH on every one of its 60
 * entries. `PrefabSystem.toSpawnDef` therefore picked one (`assetKey`, when it
 * resolves) and the frontier pack presenter picked the other (`compositeMesh`,
 * unconditionally), with no test anywhere noticing the two had drifted — so the
 * same prefab drew one body in singleplayer and a different one online. The
 * singleplayer body is the detailed model; the multiplayer body is a six-box
 * stick figure. Both are "correct" against their own code.
 *
 * That is the recurring shape in this repo taken to its logical end: a builder
 * did the right thing, and a SECOND builder for the same data answered a
 * different question. The fix is not to make the presenter agree by hand — it is
 * to have exactly one rule.
 *
 * WHAT CALLERS DO WITH IT
 * -----------------------
 *   `model`    → `createBestAvailableInstance(assetKey)` (see below)
 *   `composite`→ `buildCompositeObject(prefab.compositeMesh)`
 *   `primitive`→ nothing to draw; the caller shows its own fallback
 *
 * WHY THE STRUCTURAL TYPE, NOT `PrefabDefinition`
 * -----------------------------------------------
 * `PrefabDefinition` lives in `systems/spawning/PrefabSystem`, and
 * `PrefabSystem` imports this module's neighbours — importing it back would make
 * the two modules circular. The decision reads exactly two fields, so it declares
 * exactly two fields. A caller that adds a third is changing the rule and should
 * have to come here to do it.
 */

import { hasAsset } from './AssetRegistry';

/**
 * The two fields the decision reads.
 *
 * `readonly unknown[]` rather than either concrete part type on purpose:
 * `PrefabSystem` sees `CompositeMeshPart[]` and
 * `FrontierPackPresenter` sees `RenderCompositePart[]`, and the decision does not
 * care which — it only asks whether the list is non-empty.
 */
export interface PrefabVisualShape {
  readonly assetKey?: string;
  readonly modelKey?: string;
  readonly compositeMesh?: readonly unknown[];
}

/**
 * Which body a prefab draws.
 *
 * `model` is a slight misnomer kept because it is the honest one: the key
 * resolves through `createBestAvailableInstance`, which prefers a loaded `.glb`
 * and falls back to the registered procedural template. The point of the branch
 * is that BOTH are swappable from outside this engine — dropping a `.glb` at
 * `public/assets/models/<key>.glb` upgrades every caller at once, with no code
 * change here. That is what makes this layer a placeholder the author can
 * replace rather than a fixture.
 */
export type PrefabVisualSourceKind = 'model' | 'composite' | 'primitive';

export interface ResolvedPrefabVisualSource {
  readonly kind: PrefabVisualSourceKind;
  /** Non-null exactly when `kind === 'model'`. */
  readonly assetKey: string | null;
  /** Non-empty exactly when `kind === 'composite'`. The resolved parts, so no caller reaches back into `prefab.compositeMesh`. */
  readonly compositeParts: readonly unknown[];
}

/**
 * THE ONE RULE. Every consumer of a prefab's appearance must call this.
 *
 * `assetKey` wins whenever it RESOLVES, not merely whenever it is present. That
 * distinction is the whole reason this is a function and not a ternary at each
 * call site: an unresolvable key resolved through `EntityRenderer`'s `custom`
 * branch draws the grey wireframe box, which would turn one broken export into a
 * whole invisible archetype — so a key that has nothing behind it must fall back
 * to the body that IS there.
 */
export function resolvePrefabVisualSource(prefab: PrefabVisualShape): ResolvedPrefabVisualSource {
  const assetKey = prefab.assetKey ?? prefab.modelKey;
  if (assetKey !== undefined && hasAsset(assetKey)) {
    return { kind: 'model', assetKey, compositeParts: [] };
  }
  if (prefab.compositeMesh && prefab.compositeMesh.length > 0) {
    return { kind: 'composite', assetKey: null, compositeParts: prefab.compositeMesh };
  }
  return { kind: 'primitive', assetKey: null, compositeParts: [] };
}

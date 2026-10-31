# Plan: Rework Aurelia Hub Drop Visuals to Actual Item Models

## Goal

In the Aurelia hub (local spawning path), defeated enemies drop loot through
`FrontierGroundDropSystem`. Today an item drop is always rendered as the shared
loot chest composite (`buildChestDef`), regardless of what was rolled, so every
drop looks like a box. The user wants each dropped item to render as its real
3D model (the same model the world uses for that item as a pickup), while
keeping the existing gravity spill/bounce animation ("loot jumps out of the
enemy") and the deferred-grant interactable semantics.

Gold bags already render as a coin-bag composite and stay as-is.

## Affected surfaces

- `client/src/2-systems/gameplay/systems/frontier/FrontierGroundDropSystem.ts`
  - `place()` chooses the spawn def.
  - `buildChestDef()` (free function) builds the box composite + interactable.
  - Add a model-backed builder and a port to resolve an item id → model key.
- `client/src/4-runtime/ui/AureliaFrontierRuntimeDirector.ts`
  - Constructs `FrontierGroundDropSystem` with ports (~line 1303). Add a
    `resolveItemModel` port wired to `worldRuntime.prefabSystem`.
- `client/src/assets/prefabs/pickup_*.json`
  - Missing hub-drop prefabs for `weapon_club`, `weapon_dagger`,
    `weapon_shortsword`, `weapon_macuahuitl`, `tome_frost_nova`,
    `bandage` (and reuse `pickup_ammo_box` for ammo). Their `assetKey` must
    point at the already-registered procedural models (`model_club`, etc.).
- Shared contracts (optional, phase 2): `buildDropWorldObject` /
  `WorldObjectAuthorityService` for multiplayer drops.

## Design

### 1. Model resolution port

Add to `FrontierGroundDropPorts`:

```ts
resolveItemModel?: (itemId: string) => { assetKey: string } | null;
```

Absent ⇒ every item falls back to the chest composite (current behaviour), so
tests and older directors keep working.

### 2. Model-backed drop builder

In `FrontierGroundDropSystem`, when `place()` handles a non-autoCollect drop
(chest path) and `resolveItemModel` returns an asset key for
`pending.itemId ?? pending.consumableId`, build instead:

```ts
function buildModelItemDef(pending, assetKey, position): SpawnDef {
  return {
    name: 'LootItem',
    entityType: 'WorldItem',
    networked: false,
    transform: baseTransform(position),
    components: [
      createRenderComponent('custom', <color from item or white>, { assetKey }, {}),
      asComponent(createInteractableComponent({
        interactionType: 'item',
        pickupable: true,
        itemId: pending.itemId ?? pending.consumableId,
        prompt: `Take ${label}`,
        highlightable: true,
      })),
    ],
  };
}
```

Colour: prefer the item's catalog colour; default white if unresolved. The
interactable keeps the deferred-grant contract (`openChest` / `takeChestByLabel`
match on `pending.itemId`), so payout logic is unchanged.

When no model resolves, use the existing `buildChestDef`.

### 3. place() wiring

`place()` already receives `pending`. Resolve the label and, when
`!autoCollect`, consult `ports.resolveItemModel?.(label)`. Pass the result to
the builder selection. Keep `buildCoinBagDef` for gold bags.

### 4. Director wiring

In `AureliaFrontierRuntimeDirector`, implement:

```ts
resolveItemModel: (itemId) => {
  const rt = this.config.worldRuntime as any;
  const prefabSystem = rt?.prefabSystem;
  if (!prefabSystem?.getPrefab) return null;
  const candidateIds = [
    `pickup_${itemId}`,
    itemId.startsWith('weapon_') ? `pickup_${itemId.slice('weapon_'.length)}` : null,
    itemId === 'ammo_9mm' || itemId.startsWith('ammo_') ? 'pickup_ammo_box' : null,
    itemId === 'bandage' || itemId === 'health_small' ? 'pickup_medkit' : null,
    itemId.startsWith('tome_') ? 'pickup_tome_dark' : null, // fallback; prefer specific
  ].filter(Boolean) as string[];
  for (const id of candidateIds) {
    const prefab = prefabSystem.getPrefab(id);
    if (prefab?.assetKey) return { assetKey: prefab.assetKey };
  }
  return null;
},
```

Better: a direct map for hub items to avoid guessing. But the candidate list
covers the common cases; add explicit pickup prefabs (phase 1) so resolution
succeeds.

### 5. Missing pickup prefabs (phase 1)

Create JSON files under `client/src/assets/prefabs/`:

- `pickup_club.json` → assetKey `model_club`, interactable itemId `weapon_club`
- `pickup_dagger.json` → `model_dagger`, `weapon_dagger`
- `pickup_shortsword.json` → `model_shortsword`, `weapon_shortsword`
- `pickup_macuahuitl.json` → `model_macuahuitl`, `weapon_macuahuitl`
- `pickup_tome_frost_nova.json` → `model_tome_dark`, `tome_frost_nova`
- `pickup_bandage.json` → reuse `model_medkit_pickup` or a bandage model if
  present; else `model_medkit_pickup`.

Follow the existing pickup prefab schema (assetKey, collider, interactable,
pickup, tags). The model templates already exist; only the prefab JSON is new.

### 6. Spill animation

No change required: `place()` still creates the object through `spawnObject`
and `stepSpills` integrates position via `updateTransform`. The model entity
supports transform updates through `ObjectCreatorSystem` (same path as chests).
Ensure the new SpawnDef's render component uses a primitive collider size so
bounds are reasonable (use prefab collider sizes or defaults).

### 7. Server / multiplayer (phase 2, optional)

`buildDropWorldObject` sends `renderData: buildLootChestRenderData()`. To show
models in multiplayer, either:
- server sends an `assetKey`/`modelKey` in metadata and client resolves; or
- client resolves model from `itemId` in `WorldObjectAuthorityService.spawnServerDrop`,
  overriding `renderData.meshType` to `'custom'` with `geometry.assetKey`.

Multiplayer drops do not spill today; adding spill there is a separate task.
Scope this plan to the hub (client-local) path; note phase 2.

## Validation

- Unit: `FrontierGroundDropSystem` tests for model-backed spawn when
  `resolveItemModel` returns a key; fallback to chest when null; interactable
  itemId preserved.
- Mutation: removing `resolveItemModel` wiring reverts to chests (existing
  tests still pass).
- Live: defeat a husk in the hub; dropped weapon/tome/consumable renders as
  its model and arcs out with gravity; E opens/grants correctly.
- Type-check + architecture + doctrine.

## Out of scope

- Multiplayer drop visuals (phase 2).
- New procedural models (reuse existing registered templates).
- Changing payout/affix logic.
</content>
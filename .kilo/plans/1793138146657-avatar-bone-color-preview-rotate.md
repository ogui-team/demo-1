# Plan: Unified character creation system

## Goal
Replace the fractured character creators (`MenuIdentitySystem`, `CharacterSheetPanel`, `AureliaCharacterSelect`, `AureliaAttributeAllocator`) with one shared `CharacterEditorCore` over a single `CharacterProfile` v3. The profile owns identity, class, attributes, and nested appearance. Adding a class or model becomes one registry entry plus one default appearance.

## Decisions
- `CharacterProfile` v3 stores `appearance: CharacterAppearance` (nested). Old v1/v2 keys are ignored: clean slate, no migration.
- Collapse the Tropical and Frontier class families into one `CharacterClassId`, equal to the existing Frontier gameplay ids (`vanguard` | `ranger` | `arcanist` | `graveborn`). `TropicalHorrorArchetypeId` is removed entirely. Presentation/default-appearance data is keyed by `CharacterClassId` in one registry.
- One `CharacterEditorCore` renders the creator; surfaces are thin wrappers.
- No internal scroll containers. Compact two-column layout with a small side preview; responsive down to 360px; page scroll only as a fallback below 360px.
- Server uses `CharacterClassId` for player class and validates against the shared registry.
- `boneColor` is part of `CharacterAppearance`.

## Data model
- Shared contracts: `CharacterClassId` (aliased to Frontier ids initially), `CharacterAppearance` (plain: colors/scales/model/texture/boneColor), `CharacterClassDefinition` (gameplay + presentation/default appearance keyed by `CharacterClassId`), `CHARACTER_CLASSES`, `CHARACTER_CLASS_IDS`, `resolveCharacterClass`, `deriveCharacterStats`. `TropicalHorrorArchetypeId` removed.
- Client: `AvatarAppearance` aliases shared `CharacterAppearance`.
- Client profile: `CharacterProfile` v3 with `classId`, `allocation`, `gender`, `hardcore`, `jobId`, `name`, `createdAtMs`, `sessionId`, and `appearance: CharacterAppearance`.
- `AvatarBuilder` imports shared `CharacterAppearance` and uses `appearance.boneColor` for the undead bone material.
- `PlayerAppearanceState` is replaced by thin `CharacterAppearanceState` keeping `@Replicated/@SaveGame`, keyed by `classId` + nested `appearance`.

## Shared editor core
Create `client/src/4-runtime/ui/character/CharacterEditorCore.ts`.

Responsibilities:
- Own one `CharacterProfile`.
- Render class picker, name, gender, hardcore, attributes, and appearance controls.
- Render a small preview canvas using `createAvatarGroup`.
- Support pointer drag to rotate the preview; pause auto-rotation while dragging.
- Emit `onChange(profile)` and `onCommit(profile)`.
- Support section flags (`class`, `attributes`, `appearance`) so wrappers can hide parts.
- No scrollbars inside the core.

## Wrappers
- `AureliaCharacterSelect`: full-screen gate using the core in full mode plus confirm/cancel buttons.
- `CharacterSheetPanel`: roster list plus the core in full mode plus save/cancel.
- Customize screen: core in appearance-only mode, replacing `MenuIdentitySystem`.
- `MenuIdentitySystem`: remove after references are migrated; bootstrap no longer constructs it.

## State and persistence
- Storage key: `aurelia.character.v3`. Readers only accept v3.
- On core changes, wrappers write `lobby.localPlayer.appearance` and `player.local.appearance` from `profile.appearance`, and write `profile.classId` to archetype state paths.
- On commit, wrappers persist the profile and update the server character when online.

## Server
- `CharacterClassId` in shared contracts.
- `CharacterRecord` and join payload use `classId` instead of separate Tropical/Frontier ids.
- `resolveAuthoritativeCharacter` validates `classId` against `CHARACTER_CLASSES`.
- `PlayerState.archetypeId` becomes the unified `classId`; clients resolve presentation from the class registry.

## Layout
- Core root: two columns, approximately `180px` preview and `1fr` form.
- Preview canvas approximately `180x180`, camera framed for the full body.
- Controls use compact two-column grids and shortened labels.
- Below 360px, collapse to one column with a 140px preview and allow page scroll as fallback only.
- No internal scroll containers.

## Affected files
- `packages/shared-contracts/src/gameplay/archetypes.ts` — remove `TropicalHorrorArchetypeId`/presentation or merge into class registry.
- `packages/shared-contracts/src/gameplay/frontier-archetypes.ts` — become `CharacterClassId` + `CharacterClassDefinition`/presentation registry.
- `client/src/2-systems/gameplay/game/AvatarBuilder.ts` — import shared `CharacterAppearance`, add `boneColor`, use it for undead bone material.
- `client/src/2-systems/gameplay/systems/gas/PlayerAppearanceState.ts` — replace with `CharacterAppearanceState` (`classId` + nested `appearance`).
- `client/src/2-systems/gameplay/systems/world/AdaptiveRuntimeLayer.ts` — use `CharacterAppearanceState`.
- `client/src/4-runtime/ui/character/CharacterEditorCore.ts` — new shared core.
- `client/src/4-runtime/ui/MenuIdentitySystem.ts` — remove after migration.
- `client/src/4-runtime/ui/AureliaCharacterSelect.ts` — wrapper over core.
- `client/src/4-runtime/ui/CharacterSheetPanel.ts` — wrapper over core + roster.
- `client/src/4-runtime/ui/AureliaAttributeAllocator.ts` — repurpose or remove.
- `client/src/4-runtime/ui/MainMenu.ts`, `UICompositionCoordinator.ts`, bootstrap files — rewire identity/preview to core.
- `server/src/auth/character-store.ts`, `server/src/core/GameSession.ts`, `server/src/session/playerSessionRuntime.ts` — `classId` instead of Tropical/Frontier ids.

## Ordered tasks
1. Add shared `CharacterClassId`, `CharacterAppearance`, `CharacterClassDefinition`, `CHARACTER_CLASSES`; remove Tropical ids.
2. Update `AvatarBuilder`: shared `CharacterAppearance`, add `boneColor`, undead bone material uses it.
3. Replace `PlayerAppearanceState` with `CharacterAppearanceState`; update `AdaptiveRuntimeLayer`.
4. Create `CharacterEditorCore`: preview canvas, drag rotation, class/attribute/appearance controls, no-scroll layout, `onChange`/`onCommit`.
5. Rewire `AureliaCharacterSelect`, `CharacterSheetPanel`, customize screen to core; remove `MenuIdentitySystem` and bootstrap/menu references.
6. Persistence: v3 storage key, ignore old keys, write state paths on change, persist on commit.
7. Server: `CharacterRecord`/join payload/`PlayerState` use `classId`; `resolveAuthoritativeCharacter` validates against `CHARACTER_CLASSES`.
8. Update tests for new APIs; run type-check, architecture, doctrine.

## Validation
- `npm run type-check`
- `npm run validate:architecture`
- `npm run validate:doctrine`
- Update existing character tests to the new core/profile APIs.
- Add or update tests for:
  - v3 profile round-trip
  - class registry resolution
  - core emits profile changes
  - bone color reaches `AvatarBuilder`

## Risks
- Large rename from two class families to one id touches many readers.
- Removing `MenuIdentitySystem` requires careful bootstrap/menu wiring.
- No-scroll layout may need tuning on very small viewports.
- Clean slate intentionally discards old characters.

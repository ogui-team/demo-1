# Tome Marathon — Behavior Layer Plan

**Status:** Plan (implementation pending B1–B6 below)
**Scope:** Make all 300 marathon skills castable with distinct, visible gameplay effects; close the `'self'` delivery gap; resurrect dead behavior modifier payloads; wire mechanic-tag dispatch; keep layer boundaries (behavior interpretation in 2-systems, data in shared-contracts).
**Data layer:** Complete — committed in `80725b87` (see `docs/tome-marathon-progress.md`).

---

## 1. Goal & non-goals

### Goals
- Every marathon skill casts and produces a visible, correct effect matching its archetype + mechanic.
- `'self'` delivery (portal archetype: 30 skills; spirit-walk, curse-of-one, illusionist) no longer silently does nothing.
- `triggerModifiers`/`movementModifiers`/`fieldModifiers` payloads reach runtime consumers (currently dropped by `resolveBuild`).
- Mechanic tags (`linked-nodes`, `moving-spawn`, `two-stage`, `terrain-shift`, `mega-construct`, `chain-trigger`, `foundation`) dispatch to handlers in 2-systems.
- Mutation-checked regression tests for every mechanic.
- A visual skill gallery (`docs/skill-gallery.html`) derived from the single source of truth so the full set can be reviewed.

### Non-goals (follow-up)
- Art/model creation per skill (VFX beyond what AbilitySystem already supports).
- Server-side per-mechanic execution (server validates tome eligibility + cast geometry; client executes effects — the established model).
- Movement techniques menu/UI beyond 'self' delivery behavior bridging.

---

## 2. Current state — gaps (evidence)

| Gap | Evidence | Skills affected |
|---|---|---|
| No `case 'self'` in AbilitySystem delivery switch | `client/src/2-systems/gameplay/systems/gas/AbilitySystem.ts:609-644` — switch handles projectile/hitscan/area/beam/summon; no self/default | ~32 skills: 30 marathon portal + spirit-walk, curse-of-one, illusionist |
| Behavior IDs dead | Only air-reset (`601`), homing (`686`), piercing (`687`) read by AbilitySystem; `triggerModifiers`/`movementModifiers`/`fieldModifiers` dropped by `resolveBuild` (`SkillBuildResolver.ts:82-162`) | echo-cast, cast-on-hit, persistent-casting, shadow-clone, root-field, etc. |
| Mechanic tags data-only | `packages/shared-contracts/src/gameplay/tome-marathon.ts:21-26` doc; `mechanicForPhaseBlock()` at 137-148; no consumer in client or server | All 300 marathon skills' mechanics |
| `ResolvedSkill` lacks mechanic tag | `packages/shared-contracts/src/gameplay/skillBuild.ts:61-82` — interface has no `mechanic` field | Every mechanic-dependent handler needs an extra lookup |

## 3. Architecture

Layer order respected: `0-foundation < 1-kernel < 2-systems < 3-network < 4-runtime`. Behavior interpretation lives in `client/src/2-systems/gameplay/systems/gas/` — same layer as AbilitySystem. shared-contracts stays data-only: `tome-marathon.ts:24-25` states interpretation lives in AbilitySystem, never here.

### Data flow

```
SkillCastInputTrigger (2-systems/progression)
  → castSkill → AbilitySystem.activateResolvedSkill(resolved, origin, direction)
    → ResolvedSkill.mechanic  (new: from definition tags via resolveBuild)
    → ResolvedSkill.behaviorMovement / .behaviorTrigger / .behaviorField
      → SkillMechanicDispatcher (new module, 2-systems/gas)
        → per-mechanic handler (linked-nodes, moving-spawn, two-stage, terrain-shift, mega-construct, chain-trigger)
      → Delivery switch extended with case 'self' → _executeSelf
        → portal-blink / spirit-walk bridge / cursed / untargetable
```

### New modules (`client/src/2-systems/gameplay/systems/gas/`)

| File | Responsibility |
|---|---|
| `SkillMechanicDispatcher.ts` | Reads `resolved.mechanic` + behavior payloads; dispatches to mechanic handlers; owns per-handler registries; no skillId branching |
| `SkillMechanicHandlers.ts` | One handler function per mechanic; reuses `_spawnProjectile`/`_executeAoE`/`_executeSummon` via injected callbacks |
| `SkillSelfDelivery.ts` | `case 'self'` handling: portal blink, spirit-walk bridge, cursed, untargetable |
| `SkillBehaviorBridge.ts` | Applies movement/trigger/field modifier payloads to caster/target (activateSpiritWalk bridge, effect system) |

### Contract extensions (`packages/shared-contracts/src/gameplay/skillBuild.ts`)

- `ResolvedSkill.mechanic?: SkillMechanicTag | null` — mechanic tag extracted from `definition.tags` by `resolveBuild`
- `ResolvedSkill.behaviorMovement?: readonly BuildModifier[]`, `.behaviorTrigger?:`, `.behaviorField?:` — payloads resolver currently drops
- `SKILL_MECHANIC_TAGS` union; `mechanicForDefinition(def): SkillMechanicTag | null` helper

No behavior interpretation added to shared-contracts — `mechanicForDefinition` is a pure tag extractor.

---

## 4. Mechanic specifications

Each spec lists intent, trigger, effect, params, and reuse anchor in AbilitySystem. All handler code lives in 2-systems/gas.

### 4.1 foundation (Phase 1, all archetypes; skills 1–100)
- **Intent:** Standard cast — delivery type already executes. No extra behavior.
- **Trigger:** On cast (immediate).
- **Effect:** Existing delivery switch (`_spawnProjectile`/`_executeAoE`/`_executeSummon`/`_executeHitscan`) plus existing impact VFX.
- **Handler:** None — falls through to existing delivery switch.
- **Edge cases:** None.

### 4.2 linked-nodes (Phase 2 thirds 0)
- **Intent:** Spawn N node entities in a ring around impact; a beam connects each consecutive pair; each node pulses AoE damage over time.
- **Trigger:** On cast (immediate).
- **Effect:** For i in 0..N-1 spawn node at `origin + ringOffset(i, radius)`. Each node = persistent AoE zone (tickInterval 1000ms) dealing `scaledDamage / N` per tick to entities inside `radius`. Beam VFX between consecutive nodes on cast.
- **Params:** N=4, radius = `resolved.areaRadius` or fallback 8, duration 8000ms, tickInterval 1000ms.
- **Reuse:** `_executeAoE` per node (zone registration + `_applyAoEDamage`), `_spawnImpactVFX` for beams.

### 4.3 moving-spawn (Phase 2 thirds 1)
- **Intent:** Spawn K constructs that travel from origin toward aim point and deal impact damage on arrival.
- **Trigger:** On cast (immediate).
- **Effect:** K projectiles launched from origin toward aim point at `projectileSpeed`, each dealing `scaledDamage / K` on impact. Spread angled so they visibly move as a group.
- **Params:** K=3, speed 8 m/s, spreadDeg 15, projectileRadius 0.5.
- **Reuse:** `_spawnProjectile` with `homing: false` (projectiles move toward aim point; impact damage via existing hit path).
- **Note:** Full autonomous summon-movement needs an engine per-frame tick hook (see §8 risks); projectile spread is the MVP that reads as "moving spawns".

### 4.4 two-stage (Phase 2 thirds 2)
- **Intent:** Cast → immediate delivery (stage 1) → after delay, second delivery at same point (stage 2).
- **Trigger:** On cast (stage 1 immediate); stage 2 scheduled by timer.
- **Effect:** Fire `deliveryType` of stage 1 immediately. After `stage2DelayMs`, fire the same delivery at the same origin/direction with `stage2Damage = scaledDamage * 0.7`. Cast bar shows total duration.
- **Params:** stage2DelayMs = 1500, stage2DamageFactor = 0.7.
- **Reuse:** Existing delivery switch invoked twice (second via `setTimeout` in dispatcher, coordinated with cooldown/mana already spent once).

### 4.5 terrain-shift (Phase 3 thirds 0)
- **Intent:** Spawn a ground decal at impact + persistent zone that damages + slows targets standing in it.
- **Trigger:** On cast (immediate zone).
- **Effect:** `_executeAoE` registers a persistent zone at `origin` with `radius = areaRadius`, `duration`, `tickInterval`. Each tick applies `scaledDamage * 0.4` damage and a "slow" effect to entities inside (via EffectSystemAdapter `apply`). Ground decal VFX on cast.
- **Params:** duration 10000ms, tickInterval 1000ms, slow magnitude 0.5.
- **Reuse:** `_executeAoE` (persistent zone), EffectSystemAdapter (`hasTag`/`apply`).

### 4.6 mega-construct (Phase 3 thirds 1)
- **Intent:** Large summon entity at impact with aura ticks (persistent-casting pattern).
- **Trigger:** On cast (summon immediate; aura ticks).
- **Effect:** `_executeSummon`-style entity creation at impact point with `render` component (large mesh). Register aura zone around summon: every `tickInterval`, apply AoE damage `scaledDamage * 0.4` within `auraRadius`. Despawn after `duration`.
- **Params:** duration 30000ms, tickInterval 2000ms, auraRadius 6.
- **Reuse:** `_executeSummon` entity creation pattern; periodic AoE via dispatcher tick registry.

### 4.7 chain-trigger (Phase 3 thirds 2)
- **Intent:** Projectile/hitscan that on first hit jumps to up to N nearby enemies, damage decaying per jump.
- **Trigger:** On first hit entity.
- **Effect:** After initial delivery hits entity E, run `physics.overlapSphere(E.position, jumpRange)` to find nearby entities; spawn secondary hitscan/projectile from E to each jump target with `damage * decay^jump`. Max N jumps, no re-hit same entity per cast.
- **Params:** jumps 3, jumpRange 8, decay 0.7.
- **Reuse:** `_executeHitscan`/`_spawnProjectile`; physics `overlapSphere` via runtime surface adapter; hit callback registry for per-cast jump state.
- **Note:** Requires hitting entities (not just ground) — works where hit entity data is available.

---

## 5. 'self' delivery + portal spec

Add `case 'self'` to the AbilitySystem delivery switch → `SkillSelfDelivery._executeSelf(casterId, skillId, shape, scaledDamage, resolved)`.

It branches only on `resolved.behaviorMovement` + archetype tag (never skillId):

| Input | Effect | Reuse |
|---|---|---|
| archetype `portal` (marathon portal skills) | Blink caster to aim point (range clamped); VFX at origin and target | entity adapter `setPosition`, `_spawnCastVFX`/`_spawnImpactVFX` |
| behaviorMovement contains `spirit-walk` | `MovementTechniqueSystem.activateSpiritWalk(entityId, untargetableMs, moveSpeedBonus)` | existing MovementTechniqueSystem lines 166-175 (currently no production caller) |
| behaviorMovement contains `untargetable` | Apply untargetable effect via EffectSystemAdapter | `apply(entityId, 'untargetable', casterId, durationMs)` |
| behaviorMovement contains `movement-recoil` | Apply recoil impulse away from aim | existing movement impulse path |
| none (self skill w/o payloads) | Cast VFX only (no geometry) — matches prior spirit-walk/curse-of-one/illusionist behavior | `_spawnCastVFX` |

This fixes the pre-existing silence for spirit-walk/curse-of-one/illusionist too (they currently spend mana/cooldown with no delivery effect).

---

## 6. Behavior ID activation

Make resolver payloads reachable:
- `resolveBuild` returns `movementModifiers`/`triggerModifiers`/`fieldModifiers` (collected at `SkillBuildResolver.ts:82-84, 105-107, 128-130`) → extend `ResolvedSkill` with `behaviorMovement`, `behaviorTrigger`, `behaviorField`.
- `AbilitySystem.activateResolvedSkill` passes them to `SkillMechanicDispatcher` + `SkillBehaviorBridge`.
- Bridge: movement modifiers → caster state; trigger modifiers → registered per-cast (hook into `hitCallbacks`); field modifiers → zones.

---

## 7. Server parity

- `ServerTomeService.validateCast` / `AbilityRules.ts` validate tome eligibility + cast geometry per delivery type. Add `'self'` to the server delivery acceptance table if absent (server-side table at `server/src/rules/AbilityRules.ts` currently maps spirit-walk/curse-of-one to `'AoE'` — align to `'self'`).
- No per-mechanic server execution (client executes effects; server reconciles state — established model).
- Document decision; marathon mechanics are client-visual/execution layer.

---

## 8. Milestones & acceptance tests

| Milestone | Content | Acceptance test (command + result) |
|---|---|---|
| B0 | Plan doc + skill gallery (`docs/tome-marathon-behavior-plan.md`, `docs/skill-gallery.html`) | `npx vitest run test/client/gameplay/TomeMarathon.integrity.test.ts` 13/13; gallery HTML opens and lists 300 skills |
| B1 | Contract extension: `ResolvedSkill.mechanic` + behavior payloads; `mechanicForDefinition`; `resolveBuild` pass-through | `npm run type-check` 0 errors; new test `test/client/gameplay/SkillMechanic.contract.test.ts` asserts marathon skill mechanics match spec |
| B2 | `'self'` delivery case + `_executeSelf`; portal blink; spirit-walk bridge; cursed/untargetable | New test asserts portal/self skills fire VFX + movement; `npm run validate:architecture` 0 violations |
| B3 | `SkillMechanicDispatcher` + linked-nodes + two-stage | Mutation-checked tests: nodes spawn at ring positions + zones tick; two-stage fires second stage after delay |
| B4 | moving-spawn + terrain-shift + mega-construct | Tests: projectiles spawn toward aim; ground zone + slow; summon with aura ticks + despawn |
| B5 | chain-trigger + behavior trigger wiring (cast-on-hit echoes) | Tests: damage chains to N nearby targets with decay; no re-hit same entity |
| B6 | Full sweep + gallery regeneration + gates | All new tests pass; `npm run validate:architecture` 0 violations; `npm run type-check` 0 errors; gallery lists 300 skills |

Each test file is mutation-checked: reintroducing the gap (e.g. removing `case 'self'`, dropping mechanic tags) must fail ≥1 test.

---

## 9. Risks & doctrine notes

- **No skillId branching in dispatcher.** Branch only on mechanic tag + archetype tag + behavior payloads (AGENTS.md §3: duplicate-mapping ownership — one owner of one mapping). If a handler needs archetype-specific tuning, read it from data, not a skillId table.
- **Mechanic data lives only in shared-contracts tags.** `tome-marathon.ts` owns the decision "which body does this prefab draw"-equivalent here: which mechanic a skill carries. 2-systems interprets.
- **Per-frame ticking (moving-spawn/mega-construct)** must go through an existing AbilitySystem update hook — no independent RAF loop (minigame-launch-without-render-loop doctrine; ticks belong in the engine loop).
- **`'self'` fix is a bug fix, not behavior change.** Existing self skills currently do nothing in delivery; making them work restores intended behavior without altering tuning.
- **Gallery derived from single source of truth.** `scripts/generate-skill-gallery.mjs` imports `packages/shared-contracts/dist/index.js` — never hand-type skill data into the gallery (prevents the "two builders of one mapping" drift).
- **Suppress findings with `// doctrine-allow` + reason** only where a rule fires on correct code; standing entries go in `scripts/agent-doctrine-allow.json`.

---

## 10. Gallery (out of band, for review)

`docs/skill-gallery.html` — static HTML, generated from MARATHON_SPEC. 300 cards with element color swatch, archetype glyph, phase badge, mechanic badge, delivery icon, stats (damage, mana, cooldown, cast time, range, minLevel, attribute req), evolution tier summary (6 tiers at [1,6,12,18,24,30]), description. Filters: phase / element / archetype / mechanic / delivery.

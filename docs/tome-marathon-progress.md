# Tome Marathon Progress — v0.3.2

## Status: COMPLETE — 300/300 skills wired and verified

**Completed:** 2026-12-25
**Generator:** `packages/shared-contracts/src/gameplay/tome-marathon.ts`
**Integrity test:** `test/client/gameplay/TomeMarathon.integrity.test.ts` (13 tests, all passing)

## Architecture

The 300-skill marathon is implemented as a **data-driven generator**, not 300 hand-typed rows:

- **Vocabulary** (30 element words × 30 archetype words): 10 elements each with 3 phase-words
  (`Cinder/Ember/Infernal`, `Rime/Hoarfrost/Glacial`, `Thorn/Bramble/Verdant`, `Umbral/Gloom/Duskveil`,
  `Hallowed/Seraphic/Radiant`, `Glyph/Runic/Prismatic`, `Null/Entropic/Nihility`,
  `Storm/Volt/Fulminic`, `Crimson/Marrow/Visceral`, `Stone/Basalt/Monolithic`)
  × 10 archetypes each with 3 phase-words
  (`Bastion/Bulwark/Rampart`, `Cage/Vault/Dome`, `Snare/Pit/Field`, `Mist/Haze/Veil`,
  `Leash/Chain/Bond`, `Sentinel/Warden/Turret`, `Echo/Copy/Mirror`, `Gate/Rift/Passage`,
  `Bind/Lock/Suppression`, `Swarm/Horde/Legion`)
- **Expansion**: element × archetype per phase = 100 skills per phase, 300 total. All unique by construction.
- **Builders**: pure functions expand the spec into all 7 required structures. No runtime interpretation of mechanics lives in shared-contracts — the mechanic tag is data; `AbilitySystem` (2-systems) owns dispatch.

## Wiring inventory (per skill — all 300)

| Structure | File | Status |
|-----------|------|--------|
| `TOME_TAGS` | `skillBuild.ts:909` | ✅ 26 handwritten + 300 marathon |
| `TOME_TAG_TO_SKILL_ID` | `skillBuild.ts:943` | ✅ 25 handwritten + 300 marathon |
| `SKILL_DEFINITIONS` | `skillBuild.ts:206` | ✅ 29 handwritten + 300 marathon |
| `TOME_REQUIREMENTS` | `TomeContracts.ts:120` | ✅ 24 handwritten + 300 marathon |
| `EVOLUTION_GRAPHS` | `skillBuild.ts:814` | ✅ 25 handwritten + 300 marathon |
| `ITEM_CATALOG` | `item-catalog.ts:46` | ✅ 300 marathon entries |
| `AURELIA_SKILLS` | `aurelia-economy.ts:139` | ✅ 5 handwritten + 300 marathon |

## Level/attribute curve

| Phase | Skill range | minLevel range | Mechanic |
|-------|-------------|----------------|----------|
| 1     | 1–100       | 1–25           | foundation |
| 2     | 101–200     | 10–34          | linked-nodes / moving-spawn / two-stage |
| 3     | 201–300     | 22–46          | terrain-shift / mega-construct / chain-trigger |

Attribute distribution (even): energy 90, dexterity 90, vitality 60, strength 60.

## Evolution graphs

Every marathon skill has a 6-node evolution graph at `TIER_LEVELS = [1, 6, 12, 18, 24, 30]`,
with one exclusive group per tier and a linear prerequisite chain. Milestones apply pure
`BuildModifier` objects. Node ids are prefixed with `(archetype-char)_(element-char)` and
suffixed with `_t(tier)`.

## Milestone checklist — ALL COMPLETE

- [x] M0: recon + generator module + wiring + integrity test + progress file
- [x] M1–M9 (Phase 1, skills 1–100): BLOCKER/ENCLOSURE/TRAP/CLOUD/TETHER/SENTRY/CLONE/PORTAL/SEAL/SWARM archetypes
- [x] M10–M19 (Phase 2, skills 101–200): + LINKED_NODES / MOVING_SPAWN / TWO_STAGE mechanics
- [x] M20–M29 (Phase 3, skills 201–300): + TERRAIN_SHIFT / MEGA_CONSTRUCT / CHAIN_TRIGGER mechanics

## Verification evidence

```
npm run type-check                                  # server + client + test + worker: 0 errors
npm run validate:architecture                       # 0 violations (2 pre-existing LOC warnings)
npx vitest run --config test/vitest.config.ts \
  test/client/gameplay/TomeMarathon.integrity.test.ts  # 13/13 passed
npx vitest run --config test/vitest.config.ts \
  test/client/gameplay/TomeMarathon.integrity.test.ts \
  test/contracts/TomeContracts.test.ts \
  test/server/ServerTomeService.test.ts             # 76/76 passed
```

## Integrity test coverage (13 tests)

1. `MARATHON_SPEC.length === 300`
2. Every marathon `TOME_TAG_TO_SKILL_ID` entry maps to its spec's skill id (bidirectional)
3. Every marathon skill's `SKILL_DEFINITIONS` entry exists with correct `requiredTomeTag`, `maxLevel`, `tags`
4. Every marathon tome's requirement row exists via `linkForTomeItemId` (minLevel 1..60)
5. Every marathon skill's evolution graph covers all 6 `TIER_LEVELS`
6. Every marathon tome has an `ITEM_CATALOG` entry
7. Every marathon skill has an `AURELIA_SKILLS` entry
8. Every marathon tome registers in `TOME_TAGS`
9. No duplicate tome item ids
10. Skill ids are unique and kebab-case
11. `minLevel` ramps within phase-specific bounds (P1: 1–30, P2: 10–40, P3: 22–50)
12. Attribute distribution balanced (all 4 attributes present, each > 50 skills)
13. `TOME_SKILL_LINKS_BY_TOME_ITEM_ID.size >= 325` (300 marathon + 25 pre-existing)

## Sample skill ids (first/last per phase)

| n | skill id | name | element | archetype | phase |
|---|----------|------|---------|-----------|-------|
| 1 | cinder-bastion | Cinder Bastion | fire | blocker | 1 |
| 10 | stone-bastion | Stone Bastion | earth | blocker | 1 |
| 11 | rime-cage | Rime Cage | frost | enclosure | 1 |
| 100 | stone-swarm | Stone Swarm | earth | swarm | 1 |
| 101 | ember-bulwark | Ember Bulwark | fire | blocker | 2 |
| 200 | basalt-horde | Basalt Horde | earth | swarm | 2 |
| 201 | infernal-rampart | Infernal Rampart | fire | blocker | 3 |
| 300 | monolithic-legion | Monolithic Legion | earth | swarm | 3 |

## Future integration work (NOT part of this marathon)

The mechanic tags in `SKILL_DEFINITIONS[].tags` (e.g. `'terrain-shift'`, `'mega-construct'`, `'chain-trigger'`) are data hooks for future `AbilitySystem` dispatch. Implementing the actual gameplay effects of these mechanics is follow-up work in `client/src/2-systems/gameplay/systems/gas/AbilitySystem.ts` and the server's `ServerTomeService.validateCast`. The marathon delivers the data layer; the behavior layer is separate.

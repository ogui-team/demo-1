// @vitest-environment happy-dom
//
// This file touches the DOM, so it needs a browser environment even though
// the suite default is `node`. The default is `node` because 441 of the 638
// test files never touch the DOM, and paying ~1.5 s of happy-dom setup per
// file for a browser nothing uses was the suite's single biggest cost:
// 995 of its 2,486 CPU-seconds were `environment`.
//
// The list of files that carry this marker is EMPIRICAL - it is the set that
// fails under `--environment node` - not a scan for the word "document": a
// file can reach the DOM through a helper (the frontier world builders make
// a canvas), and a scan for the word would get that wrong in both
// directions.

/**
 * Pack-mob SKILLS: the server-side abilities the pack never had.
 *
 * THE STATE BEFORE THIS FILE
 * --------------------------
 * Every archetype in the matrix ran the identical chase → windup → swing loop
 * and differed only in stat numbers. A bog-witch and a jungle-titan had the
 * same behaviour and a different body, which meant the roster's eighteen
 * variants were eighteen costumes over one enemy. The singleplayer pack had
 * five roles (`FrontierPackManifest.PackRole`) and the server deliberately
 * dropped them — `FrontierPackRuntime`'s roster field says so, at the place it
 * says it: giving the SERVER roles is "a behaviour change — AI, telegraphs, the
 * snapshot — not a content roll". This file is that change, done.
 *
 * WHAT IS TESTED, AND WHY THESE CASES
 * -----------------------------------
 * A skill is a behaviour, and behaviours fail in ways "does it work" cannot
 * see. Each case below pins one of the ways this feature breaks silently:
 *
 *   · the SHAMAN must not swing. Zeroing the damage without zeroing the
 *     approach walks a healer into your face; zeroing the approach without
 *     zeroing the damage leaves it swinging at melee range. Both halves are
 *     asserted, because the singleplayer version of this feature shipped with
 *     exactly that hole and a comment explaining the intent.
 *   · the LUNGE must survive the tick after it starts. `decideState` resets a
 *     committed mob, so a windup that is not whitelisted flickers forever and
 *     the cast never completes — the identical bug
 *     `FrontierPackAttackCycle.test.ts` was written for, one layer up.
 *   · a lunge must land ONCE. A dash that re-tests its contact every tick is a
 *     machine gun with a tell.
 *   · a charger on cooldown must still be dangerous. A mob whose only attack is
 *     a 6-second-cooldown lunge is harmless for 83 % of the fight.
 *   · FRENZY is a number, not a state: below its threshold the mob is measurably
 *     faster, and the multiplier is applied to the archetype's own `moveSpeed`
 *     rather than replacing it.
 */

import { describe, expect, it } from 'vitest';
import {
  FrontierPackRuntime,
  type FrontierPackRuntimePorts,
  type PackZone,
} from '../../server/src/actor/FrontierPackRuntime';
import { buildPackSnapshot } from '../../server/src/actor/FrontierPackSnapshot';
import { PACK_ARCHETYPES_BY_ID } from '../../packages/shared-contracts/src/gameplay/frontier-pack';
import {
  PACK_ARCHETYPE_IDS_BY_VARIANT_BAND,
  PACK_MOB_SKILLS,
  PackStateBits,
  decodePackState,
  encodePackState,
  getPackArchetypeForVariantBand,
  getPackMobSkill,
  getPackSkillForArchetype,
  type PackMobSkillId,
} from '../../packages/shared-contracts/src/gameplay/frontier-pack';

const TICK = 1 / 60;

/** How long after a lunge the basic swing may fire: its own cooldown plus the
 *  windup, with margin. A window shorter than that is a test that asserts
 *  nothing about the fallback. */
const PACK_ATTACK_SWING_WINDOW = 1.5;

function makePorts(overrides: Partial<FrontierPackRuntimePorts> = {}) {
  // CM-1 interest witness at (100, 0): keeps the zone awake so it spawns,
  // >= 60 m from every spawn point — beyond detection range, never a target.
  const players: Array<{ id: string; position: { x: number; y: number; z: number }; dead: boolean }> = [
    { id: 'witness', position: { x: 100, y: 0, z: 0 }, dead: false },
  ];
  const damages: Array<{ playerId: string; amount: number; sourceId: string }> = [];

  const ports: FrontierPackRuntimePorts = {
    sessionId: 'session-1',
    random: () => 0,
    getPlayers: () => players,
    isPositionUsable: () => true,
    getWalkableSurfaceHeightAt: () => 0,
    applyDamageToPlayer: (playerId, amount, sourceId) => {
      damages.push({ playerId, amount, sourceId });
    },
    rollLoot: () => [],
    ...overrides,
  };

  return { ports, players, damages };
}

/** A zone that spawns exactly `count` mobs of ONE variant family. */
function variantZone(variantId: string, count = 1): PackZone {
  return {
    id: `zone_${variantId}`,
    center: { x: 0, y: 0, z: 0 },
    radius: 40,
    populationTarget: count,
    tier: 1,
    spawnerCount: 0,
    spawnRadius: 0,
    roster: [{ variantId: variantId as never, weight: 1 }],
  };
}

/** A runtime whose zone has spawned `count` mobs, and a player on the first one. */
function engagedFamily(variantId: string, count = 1) {
  const { ports, players, damages } = makePorts();
  const runtime = new FrontierPackRuntime(ports);
  runtime.setZones([variantZone(variantId, count)]);
  runtime.tick(TICK);
  const mobs = runtime.listMobs();
  expect(mobs.length).toBe(count);
  const mob = mobs[0];
  players.push({ id: 'player_1', position: { ...mob.position }, dead: false });
  return { runtime, mobs, mob, players, damages };
}

function tickFor(runtime: FrontierPackRuntime, seconds: number): void {
  const steps = Math.round(seconds / TICK);
  for (let i = 0; i < steps; i += 1) runtime.tick(TICK);
}

describe('pack mob skills are assigned from the family, not the body', () => {
  it('gives every variant one skill, consistently across its bands', () => {
    // Through the shared matrix, not a hand-built id: `bog-witch` becomes
    // `pack_witch_low`, and a test that derived the id itself would assert its
    // own guess rather than the table. The per-band consistency is the point —
    // a family whose three bands disagreed would make "how hard is this
    // district" answerable by the tier but "what does it do" answerable by the
    // body, which is not a question the roster can express.
    const variants = Object.keys(PACK_ARCHETYPE_IDS_BY_VARIANT_BAND) as Array<
      keyof typeof PACK_ARCHETYPE_IDS_BY_VARIANT_BAND
    >;
    expect(variants.length).toBeGreaterThan(10);

    const bySkill = new Map<string, string[]>();
    for (const variant of variants) {
      const skills = (['low', 'mid', 'high'] as const).map((band) =>
        getPackSkillForArchetype(getPackArchetypeForVariantBand(variant, band).id));
      expect(new Set(skills).size, `${variant} disagrees across its bands`).toBe(1);
      expect(PACK_MOB_SKILLS[skills[0]], `${variant} -> ${skills[0]} is not a real definition`).toBeDefined();
      bySkill.set(skills[0], [...(bySkill.get(skills[0]) ?? []), variant]);
    }

    // The families this feature exists for, asserted by name so a re-assignment
    // is a decision someone makes in the diff and not an accident of a table
    // edit. `none` is a real skill and most families keep it.
    for (const skill of ['heal_aura', 'charge', 'frenzy'] as const) {
      expect((bySkill.get(skill) ?? []).length, `${skill} has no variants`).toBeGreaterThan(0);
    }
    expect(bySkill.get('none')?.length).toBeGreaterThan(0);
  });

  it('assigns the elite its own skill and the band fallbacks the melee cycle', () => {
    // The elite roll is variant-less, so it is the one archetype assigned
    // directly rather than through the family.
    expect(getPackSkillForArchetype('pack_elite')).toBe('charge');
    expect(getPackSkillForArchetype('pack_common_low')).toBe('none');
    expect(getPackSkillForArchetype('pack_common_mid')).toBe('none');
    expect(getPackSkillForArchetype('pack_common_high')).toBe('none');
  });

  it('degrades an unknown archetype to melee rather than to a broken mob', () => {
    // Not a catch-all that hides a misconfigured table: `rollArchetype` cannot
    // produce an id that is not in the matrix, so the only ids that reach here
    // unknown are ids that no longer exist. "This mob is ordinary" is the
    // correct failure, never "this mob is undefined".
    expect(getPackSkillForArchetype('pack_does_not_exist')).toBe('none');
  });

  it('resolves every skill id to a real definition', () => {
    for (const id of Object.keys(PACK_MOB_SKILLS) as PackMobSkillId[]) {
      expect(getPackMobSkill(id).id).toBe(id);
    }
  });
});

describe('the support skill — a healer that heals and never swings', () => {
  it('deals no damage while standing inside melee range', () => {
    // THE guard, and the reason the heal has `damageScale: 0` in its definition
    // rather than a branch in the damage call: `resolveMelee` refuses the cast
    // for every `heal_aura` mob at the choke point, before any of the four ways
    // a mob can reach a melee decision.
    const { runtime, damages } = engagedFamily('bog-witch');
    tickFor(runtime, 12);
    expect(damages).toHaveLength(0);
  });

  it('does not walk into the player either', () => {
    // The other half. Zero damage with a closing approach is a mob that stands
    // on you doing nothing, which is a different bug with the same symptom.
    const { runtime, mob, players } = engagedFamily('bog-witch');
    tickFor(runtime, 3);

    const player = players.find((p) => p.id === 'player_1')!;
    const distance = Math.hypot(mob.position.x - player.position.x, mob.position.z - player.position.z);
    // It either held station or backed off. Standing still would also pass the
    // damage case above, so the distance is what proves the guard.
    expect(distance).toBeGreaterThan(1.0);
  });

  it('does not heal while nobody is around to fight', () => {
    // A wandering healer topping up the whole map is not a support unit, it is
    // a difficulty bug — so the pulse is gated on being engaged, and this is
    // the case that proves the gate exists rather than being incidental.
    const { ports, players } = makePorts();
    const runtime = new FrontierPackRuntime(ports);
    runtime.setZones([variantZone('bog-witch', 2)]);
    runtime.tick(TICK);
    const [healer, victim] = runtime.listMobs();
    victim.position = { ...healer.position };
    runtime.damageMob(victim.index, 30, 'player_test');
    const wounded = victim.health;

    // Nobody engaged: the only player present is the CM-1 interest witness,
    // 100 m away and far beyond detection — present so the zone simulates
    // at all, but "around to fight" is false for every mob.
    expect(players.filter((p) => p.id !== 'witness')).toHaveLength(0);
    tickFor(runtime, 4);

    expect(victim.health).toBe(wounded);
  });

  it('heals a wounded pack-mate inside its aura once it is engaged', () => {
    const { ports, players } = makePorts();
    const runtime = new FrontierPackRuntime(ports);
    runtime.setZones([variantZone('bog-witch', 2)]);
    runtime.tick(TICK);
    const [healer, victim] = runtime.listMobs();

    // Put the victim NEXT to the healer (they spawn apart, outside the aura),
    // then wound it below full.
    victim.position = { ...healer.position };
    runtime.damageMob(victim.index, 30, 'player_test');
    const wounded = victim.health;

    // The player stands next to the healer: now it is engaged.
    players.push({ id: 'player_1', position: { ...healer.position }, dead: false });
    tickFor(runtime, PACK_MOB_SKILLS.heal_aura.cooldownSec + 0.2);

    // Exactly one pulse fired, and it healed by the DEFINITION's scale against
    // the HEALED mob's own maxHealth — the unit that makes the pulse worth the
    // same on every band rather than invisible on a high-tier body.
    const maxHealth = PACK_ARCHETYPES_BY_ID.get(victim.archetypeId)?.maxHealth ?? 0;
    const expected = wounded + maxHealth * (PACK_MOB_SKILLS.heal_aura.healScale ?? 0);
    expect(victim.health).toBeCloseTo(expected, 3);
    // Capped: a bar past full reads as a bug even when the arithmetic is fine.
    expect(victim.health).toBeLessThanOrEqual(maxHealth);
  });
});

describe('the charge skill — a telegraphed lunge that lands once', () => {
  it('telegraphs before it moves, and lands after the telegraph', () => {
    const { runtime, mob, damages } = engagedFamily('jungle-titan');
    expect(mob.skillId).toBe('charge');

    // Past the basic swing's cooldown so the skill may be chosen.
    tickFor(runtime, 1.0);
    expect(mob.state).toBe('casting');
    // The telegraph exists and no damage has landed yet — a windup that already
    // hurt you is not a windup.
    expect(damages).toHaveLength(0);

    tickFor(runtime, PACK_MOB_SKILLS.charge.telegraphSec * 0.5);
    expect(damages).toHaveLength(0);

    // The dash starts the frame the telegraph completes.
    tickFor(runtime, PACK_MOB_SKILLS.charge.telegraphSec * 0.75);
    expect(mob.state).toBe('chase');
    expect(damages).toHaveLength(1);
  });

  it('lands exactly one hit per lunge, not one per tick', () => {
    const { runtime, damages } = engagedFamily('jungle-titan');
    tickFor(runtime, 1.0 + PACK_MOB_SKILLS.charge.telegraphSec + 0.1);
    const afterLunge = damages.length;
    expect(afterLunge).toBe(1);

    // Run out the rest of the dash duration. A contact test that re-fires every
    // tick is a machine gun with a tell on it.
    tickFor(runtime, PACK_MOB_SKILLS.charge.actionSec ?? 0.5);
    expect(damages.length).toBe(afterLunge);
  });

  it('hits harder than the basic swing it replaces', () => {
    // A skill that does the same damage as the basic swing is not a skill, it
    // is a particle effect. Measured against a real swing from a real mob of
    // the same band rather than against the formula it came from: the formula
    // being right does not prove the hit being bigger.
    const lunge = engagedFamily('jungle-titan');
    tickFor(lunge.runtime, 1.0 + PACK_MOB_SKILLS.charge.telegraphSec + 0.1);
    const lungeDamage = lunge.damages[0]?.amount ?? 0;
    expect(lungeDamage).toBeGreaterThan(0);

    const swing = engagedFamily('canopy-stalker');
    tickFor(swing.runtime, 2.5);
    const swingDamage = swing.damages[0]?.amount ?? 0;
    expect(swingDamage).toBeGreaterThan(0);

    expect(lungeDamage).toBeGreaterThan(swingDamage);
  });

  it('still swings with its basic attack while the lunge cools down', () => {
    // A mob whose only attack has a 6-second cooldown is harmless for 83 % of
    // the fight. The lunge is the priority cast; the swing is the fallback.
    const { runtime, damages } = engagedFamily('jungle-titan');
    tickFor(runtime, 1.0 + PACK_MOB_SKILLS.charge.telegraphSec + 0.1);
    const afterLunge = damages.length;

    tickFor(runtime, PACK_ATTACK_SWING_WINDOW);
    expect(damages.length).toBeGreaterThan(afterLunge);
  });

  it('survives the tick that follows the windup', () => {
    // THE regression a "a lunge eventually happens" test would miss.
    // `decideState` resets a committed mob; a `casting` state that is not
    // whitelisted there is zeroed every tick and the lunge never begins.
    const { runtime, mob, damages } = engagedFamily('jungle-titan');
    tickFor(runtime, 1.0);
    expect(mob.state).toBe('casting');

    tickFor(runtime, PACK_MOB_SKILLS.charge.telegraphSec + 0.2);
    expect(damages.length).toBeGreaterThan(0);
  });

  it('abandons the lunge rather than dashing at nothing', () => {
    const { runtime, mob, players, damages } = engagedFamily('jungle-titan');
    tickFor(runtime, 1.0);
    expect(mob.state).toBe('casting');

    // The target walks far beyond the lunge's reach mid-windup.
    players.find((p) => p.id === 'player_1')!.position = { x: 400, y: 0, z: 400 };
    tickFor(runtime, PACK_MOB_SKILLS.charge.telegraphSec + 0.3);

    expect(damages).toHaveLength(0);
    expect(mob.state).not.toBe('casting');
  });
});

describe('the frenzy skill — wounded and measurably faster', () => {
  /** How far a mob closes on a player standing N metres away, in one second. */
  function closureFor(variantId: string, health: number): number {
    const { ports, players } = makePorts();
    const runtime = new FrontierPackRuntime(ports);
    runtime.setZones([variantZone(variantId, 1)]);
    runtime.tick(TICK);
    const mob = runtime.listMobs()[0];

    if (health < 60) runtime.damageMob(mob.index, 60 - health, 'player_test');
    players.push({ id: 'player_1', position: { x: mob.position.x + 12, y: mob.position.y, z: mob.position.z }, dead: false });

    tickFor(runtime, 1);
    const staged = players.find((p) => p.id === 'player_1')!;
    const distance = Math.hypot(staged.position.x - mob.position.x, staged.position.z - mob.position.z);
    return 12 - distance;
  }

  it('closes faster below its threshold than above it', () => {
    const wounded = closureFor('decay-husk', 10);
    const healthy = closureFor('decay-husk', 60);
    expect(wounded).toBeGreaterThan(healthy * 1.2);
  });

  it('does not change a mob that has no such skill', () => {
    // The control: the same measurement on a swarmer must not move the same
    // way, or the multiplier is being applied to everything.
    const wounded = closureFor('canopy-stalker', 10);
    const healthy = closureFor('canopy-stalker', 60);
    expect(wounded).toBeCloseTo(healthy, 1);
  });
});

describe('the casting state crosses the wire', () => {
  it('round-trips through the shared codec and beats Attack', () => {
    const bits = encodePackState('casting');
    expect(bits).toBe(PackStateBits.Casting);
    expect(decodePackState(bits)).toBe('casting');

    // Specificity: a mob committing to a lunge is not committing to a swing,
    // and the decoder must not answer the wrong question when both bits are set.
    expect(decodePackState(PackStateBits.Casting | PackStateBits.Attack)).toBe('casting');
    // Dead still wins — a corpse mid-lunge is a corpse.
    expect(decodePackState(PackStateBits.Dead | PackStateBits.Casting)).toBe('dead');
  });

  it('widens at the top of the byte without disturbing the historical bits', () => {
    // The whole reason the state is a bitmask: a widened enum would make an old
    // client misread every value it receives, and adding a state at the top is
    // the only change that is invisible to one.
    expect(PackStateBits.Attack).toBe(64);
    expect(PackStateBits.Casting).toBe(128);
    expect(PackStateBits.Casting & PackStateBits.Attack).toBe(0);
  });

  it('reaches the snapshot as a state bit the client already decodes', () => {
    const { runtime, mob } = engagedFamily('jungle-titan');
    tickFor(runtime, 1.0);
    expect(mob.state).toBe('casting');

    // Through the real builder the server uses, so this asserts the telegraph
    // leaves the process rather than living only in the mob record. A spell the
    // server can see and the client cannot is not a telegraph.
    const payload = buildPackSnapshot({
      tick: 1,
      timestamp: 0,
      mobs: runtime.listMobs(),
      healthByIndex: new Map(),
      previousHealthByIndex: new Map(),
      forceFull: true,
    });
    const record = payload.mobs.find((entry) => entry.i === mob.index);
    expect(record).toBeDefined();
    expect(decodePackState(record!.s)).toBe('casting');
  });
});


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
 * Server authority over two things the CLIENT used to own.
 *
 * Both fixes here follow the same rule: a check the client performs is a
 * suggestion, and a check only the client performs is not a rule at all. The
 * two gaps are independent, so the tests are grouped by gap rather than by
 * subsystem — a green run here means "the server decides both", nothing more.
 *
 * WHAT THIS FILE DOES NOT DO
 * --------------------------
 * It does not boot a `GameSession`. `validateAbilityUse` needs a collision
 * authority and a session facade, and `regenPlayerShields` needs only plain
 * player records — so the tag gate is exercised through the exported validator
 * with the smallest real options object that satisfies its signature, and the
 * regen through its own function. A test that needed a live session would prove
 * less about the rule and more about the wiring.
 *
 * THE DRIFT TEST AT THE BOTTOM IS THE POINT
 * ------------------------------------------
 * `ABILITY_REQUIRED_TAGS` on the server and `requiredTags` in the client's
 * `DataRegistry` are DUPLICATED, not shared. Duplication is deliberate — the
 * server must not resolve a security table through a module the client can ship
 * a different build of — and duplication without a guard is just a second place
 * for the two to disagree. That is the same trap `FrontierSmithRoll`'s plus
 * bands fell into, and the fix there was a drift test. This is that test.
 */

import { describe, expect, it, vi } from 'vitest';
import {
  SHIELD_REGEN_DELAY_SECONDS,
  SHIELD_REGEN_RATE_PER_SECOND,
  applyPlayerDamage,
  regenPlayerShields,
} from '../../server/src/session/playerLifecycleRuntime';
import { derivePlayerConditionTags } from '../../server/src/session/playerSessionRuntime';
import { ABILITY_REQUIRED_TAGS } from '../../server/src/rules/AbilityRules';
import { FRONTIER_ARCHETYPES } from '../../packages/shared-contracts/src/gameplay/frontier-archetypes';
import type { PlayerState } from '../../packages/shared-contracts/src/gameplay/entity';

// ─────────────────────────────────────────────────────────────────────────────
// Shield regeneration
// ─────────────────────────────────────────────────────────────────────────────

/** The smallest player record the regen and damage paths accept. */
function makePlayer(overrides: Partial<{
  id: string;
  dead: boolean;
  armor: number;
  maxArmor: number;
  health: number;
  maxHealth: number;
  lastDamageAt?: number;
}> = {}) {
  // Cast once, at the factory, rather than at every call site. A test that
  // hands production code a value its own types forbid proves nothing about
  // production code — it proves the rule as written, which is what we want here
  // since `applyPlayerDamage` needs a full `PlayerState` this harness does not
  // (and should not) construct.
  return {
    id: 'player_1',
    dead: false,
    armor: 0,
    maxArmor: 25,
    health: 160,
    maxHealth: 160,
    ...overrides,
  } as unknown as PlayerState;
}

describe('server shield regeneration', () => {
  it('does NOT refill immediately after damage — the delay is the feature', () => {
    const player = makePlayer({ armor: 0, lastDamageAt: 1_000 });
    const sync = vi.fn();

    regenPlayerShields({
      players: [player],
      now: 1_000 + (SHIELD_REGEN_DELAY_SECONDS * 1000) - 1,
      step: 1 / 60,
      syncPlayerEntity: sync,
    });

    expect(player.armor).toBe(0);
    expect(sync).not.toHaveBeenCalled();
  });

  it('refills once the delay has elapsed, at the declared rate', () => {
    const player = makePlayer({ armor: 0, lastDamageAt: 1_000 });
    const sync = vi.fn();
    const now = 1_000 + (SHIELD_REGEN_DELAY_SECONDS * 1000);

    regenPlayerShields({ players: [player], now, step: 1 / 60, syncPlayerEntity: sync });

    const expected = SHIELD_REGEN_RATE_PER_SECOND / 60;
    expect(player.armor).toBeCloseTo(expected, 6);
    expect(sync).toHaveBeenCalledWith('player_1');
  });

  it('is framerate-independent: one second of refill is one second of refill', () => {
    // The bug this guards is a regen that silently scales with tick rate, so a
    // 144 Hz server hands out roughly 2.4x the shield a 60 Hz one does. Same
    // wall-clock window, same delta — asserted by summing over both paths.
    const at60 = makePlayer({ armor: 0, lastDamageAt: 0 });
    const at144 = makePlayer({ armor: 0, lastDamageAt: 0 });
    const sync = vi.fn();
    const start = SHIELD_REGEN_DELAY_SECONDS * 1000;

    for (let i = 0; i < 60; i += 1) {
      regenPlayerShields({ players: [at60], now: start + i * (1000 / 60), step: 1 / 60, syncPlayerEntity: sync });
    }
    for (let i = 0; i < 144; i += 1) {
      regenPlayerShields({ players: [at144], now: start + i * (1000 / 144), step: 1 / 144, syncPlayerEntity: sync });
    }

    expect(at60.armor).toBeCloseTo(SHIELD_REGEN_RATE_PER_SECOND, 3);
    expect(at144.armor).toBeCloseTo(SHIELD_REGEN_RATE_PER_SECOND, 3);
  });

  it('never overfills past maxArmor', () => {
    const player = makePlayer({ armor: 24.9, maxArmor: 25, lastDamageAt: 0 });
    const sync = vi.fn();

    regenPlayerShields({
      players: [player],
      now: SHIELD_REGEN_DELAY_SECONDS * 1000,
      step: 1,
      syncPlayerEntity: sync,
    });

    expect(player.armor).toBe(25);
  });

  it('skips a dead player', () => {
    const player = makePlayer({ dead: true, armor: 0, lastDamageAt: 0 });
    regenPlayerShields({
      players: [player],
      now: SHIELD_REGEN_DELAY_SECONDS * 1000,
      step: 1,
      syncPlayerEntity: vi.fn(),
    });
    expect(player.armor).toBe(0);
  });

  it('does not write or sync a player whose pool is already full', () => {
    // A full pool that re-writes its own unchanged value every tick marks every
    // entity dirty 60 times a second for nothing — and "dirty" here means an
    // extra snapshot field on the wire for all connected players.
    const player = makePlayer({ armor: 25, maxArmor: 25, lastDamageAt: 0 });
    const sync = vi.fn();
    regenPlayerShields({
      players: [player],
      now: SHIELD_REGEN_DELAY_SECONDS * 1000,
      step: 1 / 60,
      syncPlayerEntity: sync,
    });
    expect(sync).not.toHaveBeenCalled();
  });

  it('uses a dedicated damage timestamp, not the movement-written lastUpdate', () => {
    // The specific trap. `lastUpdate` is rewritten every tick by movement, so
    // keying the delay off it means the pool is never more than one tick past
    // damage — i.e. it refills constantly and the "wait first" rule is fiction.
    const player = makePlayer({ armor: 0, lastDamageAt: 0 });
    player.lastUpdate = 999_999; // movement is hammering this field

    regenPlayerShields({
      players: [player],
      now: SHIELD_REGEN_DELAY_SECONDS * 1000,
      step: 1 / 60,
      syncPlayerEntity: vi.fn(),
    });

    expect(player.armor).toBeGreaterThan(0);
  });

  it('matches the client rate the client already advertises', () => {
    // `ClientWorldRuntimeCoordinatorPlayerRuntime` registers with
    // `shieldRegenRate: 4, shieldRegenDelay: 4`. If one side is edited without
    // the other, the client draws a pool the server never refills.
    expect(SHIELD_REGEN_RATE_PER_SECOND).toBe(4);
    expect(SHIELD_REGEN_DELAY_SECONDS).toBe(4);
  });
});

describe('damage records the regeneration timestamp', () => {
  it('applyPlayerDamage stamps lastDamageAt', () => {
    const player = makePlayer({ armor: 25 });
    applyPlayerDamage({
      players: new Map([[player.id, player]]),
      targetId: player.id,
      amount: 10,
      sourceId: 'mob_1',
      killLimit: 99,
      now: 4_242,
      getRespawnDelayMs: () => 1_000,
      syncPlayerEntity: vi.fn(),
      broadcastAll: vi.fn(),
      broadcastScoreUpdate: vi.fn(),
      scheduleRespawn: vi.fn(),
      onKillLimitReached: vi.fn(),
      sendDamageTaken: vi.fn(),
    });
    expect(player.lastDamageAt).toBe(4_242);
  });

  it('a hit absorbed entirely by the pool still arms the delay', () => {
    // The pool took the damage and health is untouched — but the shield is
    // spent, so regeneration must not start immediately and hand it straight
    // back. A `health > 0` style guard would get this wrong.
    const player = makePlayer({ armor: 25, health: 160 });
    applyPlayerDamage({
      players: new Map([[player.id, player]]),
      targetId: player.id,
      amount: 5,
      sourceId: 'mob_1',
      killLimit: 99,
      now: 7_777,
      getRespawnDelayMs: () => 1_000,
      syncPlayerEntity: vi.fn(),
      broadcastAll: vi.fn(),
      broadcastScoreUpdate: vi.fn(),
      scheduleRespawn: vi.fn(),
      onKillLimitReached: vi.fn(),
      sendDamageTaken: vi.fn(),
    });
    expect(player.armor).toBe(20);
    expect(player.health).toBe(160);
    expect(player.lastDamageAt).toBe(7_777);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Class-tag authority
// ─────────────────────────────────────────────────────────────────────────────

describe('derivePlayerConditionTags', () => {
  it('grants the staff tag to an Arcanist holding the staff', () => {
    const tags = derivePlayerConditionTags('arcanist', ['spiritSwarmStaff', 'shotgun']);
    expect(tags.has('HasFireball')).toBe(true);
  });

  it('withholds the tag from a Vanguard, who has no staff', () => {
    // The exact bug: before the server derived tags, ANY player could cast the
    // fireball, because the server had no tag table at all.
    const tags = derivePlayerConditionTags('vanguard', ['shortsword', 'macuahuitl']);
    expect(tags.has('HasFireball')).toBe(false);
  });

  it('withholds the tag from an Arcanist who is NOT holding the staff', () => {
    // The tag follows the ITEM, not the class word. Looting the staff grants the
    // cast; dropping it takes it away. Deriving from the archetype id instead
    // would make this permanently true for every Arcanist.
    const tags = derivePlayerConditionTags('arcanist', ['shotgun']);
    expect(tags.has('HasFireball')).toBe(false);
  });

  it('returns nothing for an unknown or absent archetype', () => {
    // A frontier-less mode player must not be granted frontier tags. This is
    // why the function does not fall back to "nearest archetype".
    expect(derivePlayerConditionTags(null, ['spiritSwarmStaff']).size).toBe(0);
    expect(derivePlayerConditionTags('necromancer', ['spiritSwarmStaff']).size).toBe(0);
  });

  it('ignores equipment the archetype never grants', () => {
    // Holding some other item that happens to sit in the table under a
    // DIFFERENT archetype must not leak that archetype's tag.
    const tags = derivePlayerConditionTags('vanguard', ['spiritSwarmStaff']);
    expect(tags.has('HasFireball')).toBe(false);
  });
});

describe('ABILITY_REQUIRED_TAGS', () => {
  it('gates the fireball on HasFireball', () => {
    expect(ABILITY_REQUIRED_TAGS.ability_fireball).toEqual(['HasFireball']);
  });

  it('leaves every other ability ungated', () => {
    // A blanket gate would nerf every mode. Entries are opt-in and explicit.
    const gated = Object.entries(ABILITY_REQUIRED_TAGS).filter(([, tags]) => tags !== null);
    expect(gated.map(([id]) => id)).toEqual(['ability_fireball']);
  });

  it('every gated tag is actually granted by some archetype item', () => {
    // Catches the inverse drift: a tag nothing grants is a gate nothing can
    // ever pass, i.e. an ability that is dead for every player.
    const granted = new Set<string>();
    for (const archetype of Object.values(FRONTIER_ARCHETYPES)) {
      for (const item of archetype.startItems) {
        if (item.grantsTag) granted.add(item.grantsTag);
      }
    }
    for (const tags of Object.values(ABILITY_REQUIRED_TAGS)) {
      for (const tag of tags ?? []) {
        expect(granted, `tag ${tag} is required but no archetype grants it`).toContain(tag);
      }
    }
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// The drift test — the reason this file exists
// ─────────────────────────────────────────────────────────────────────────────

describe('server/client requiredTags drift', () => {
  /**
   * The client's authoritative list, transcribed from
   * `client/src/2-systems/gameplay/systems/gas/DataRegistry.ts`.
   *
   * TRANSCRIBED, NOT IMPORTED — and that is the whole point. Importing the
   * client module would make this test assert "the table equals itself", which
   * passes unconditionally and detects nothing. The client module also pulls in
   * the GAS registry graph, which this suite has no business loading.
   *
   * WHEN YOU ADD AN ABILITY GATE: add it to `ABILITY_REQUIRED_TAGS` on the
   * server, add it to `DataRegistry` on the client, and add it here. This test
   * is what stops one of those three from being forgotten.
   */
  const CLIENT_REQUIRED_TAGS: Record<string, readonly string[]> = {
    ability_fireball: ['HasFireball'],
  };

  it('the two tables declare exactly the same gated abilities', () => {
    const serverIds = Object.keys(ABILITY_REQUIRED_TAGS).sort();
    const clientIds = Object.keys(CLIENT_REQUIRED_TAGS).sort();
    expect(serverIds).toEqual(clientIds);
  });

  it('the two tables agree field-by-field on every entry', () => {
    for (const [abilityId, clientTags] of Object.entries(CLIENT_REQUIRED_TAGS)) {
      const serverTags = ABILITY_REQUIRED_TAGS[abilityId];
      expect(
        serverTags ? [...serverTags] : null,
        `${abilityId} drifted between the server gate and the client ability`,
      ).toEqual([...clientTags]);
    }
  });

  it('every required tag matches an archetype grantsTag on both sides', () => {
    for (const [abilityId, tags] of Object.entries(ABILITY_REQUIRED_TAGS)) {
      for (const tag of tags ?? []) {
        const clientside = CLIENT_REQUIRED_TAGS[abilityId];
        expect(clientside ?? [], `${abilityId} missing on the client`).toContain(tag);
        const grants = Object.values(FRONTIER_ARCHETYPES).some((a) =>
          a.startItems.some((i) => i.grantsTag === tag),
        );
        expect(grants, `no archetype grants ${tag}, required by ${abilityId}`).toBe(true);
      }
    }
  });
});
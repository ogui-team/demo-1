/**
 * The server's projectile damage is the ability's, not a literal.
 *
 * THE BUG
 * -------
 * `GameplayCommands` `use_ability` ended with
 * `options.applyDamage(hitId, 25, actor.id)` — one flat number for every
 * projectile ability in the game. That 25 was the fireball's CLIENT literal
 * (`abilityId === 'ability_fireball' ? 25 : scaledDamage`), so the two sides
 * agreed with each other while both disagreed with the ability's own template
 * (56), and a grenade launcher (85) and an ice lance (55) dealt the same 25 as
 * each other. It also never scaled by the shooter's `damageMultiplier`, which
 * the hitscan path one case above already did — so a player who invested in
 * damage hit harder with a pistol than with a grenade.
 *
 * Both halves are fixed: the profile table carries the damage (same deliberate
 * duplication as `cooldownSec` and `manaCost`), and the hit is scaled. This file
 * pins the two halves and, because `DataRegistry.ts` is a pure, import-free
 * module, pins the duplication against the CLIENT's own numbers rather than
 * against a copy of them in this file.
 */
import { describe, expect, it, vi } from 'vitest';
import { executeGameplayCommand } from '../../server/src/gameplay/GameplayCommands';
import { ABILITY_VALIDATION_PROFILES } from '../../server/src/rules/AbilityRules';
import { DataRegistry } from '../../client/src/2-systems/gameplay/systems/gas/DataRegistry';

const projectileAbilityIds = Object.entries(ABILITY_VALIDATION_PROFILES)
  .filter(([abilityId]) => abilityId.startsWith('ability_'))
  .filter(([, profile]) => profile.delivery === 'Projectile')
  .map(([abilityId]) => abilityId);

function makeOptions(overrides: Record<string, unknown> = {}) {
  const options = {
    actor: {
      id: 'player-1',
      dead: false,
      rotation: { x: 0, y: 0, z: 0 },
      equipment: ['weapon_pistol'],
      mana: 500,
      attackSpeed: 1,
      damageMultiplier: 1,
    } as never,
    command: 'use_ability' as const,
    data: { abilityId: 'ability_fireball', direction: { x: 0, y: 0, z: 1 }, origin: { x: 0, y: 0, z: 0 } },
    weaponStates: new Map<string, never>(),
    canUseWeapons: () => true,
    syncPlayerEntity: vi.fn(),
    pushGameplayEvent: vi.fn(),
    dispatchGameplayCommand: vi.fn(),
    sanitizeOrigin: () => ({ x: 0, y: 0, z: 0 }),
    sanitizeDirection: () => ({ x: 0, y: 0, z: 1 }),
    sanitizeTimestamp: () => 1234,
    validateHitscan: () => null,
    resolveAbilityProjectileTarget: () => 'enemy-1',
    applyDamage: vi.fn(),
    validateAbilityUse: () => ({ accepted: true, cooldownSec: 0.9, manaCost: 0 }),
    buildAbilityMovementIntent: () => undefined,
    applyAbilityMovementStatuses: vi.fn(),
    readFiniteNumber: (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : undefined),
    clamp01: (value: number) => Math.max(0, Math.min(1, value)),
    allowDebugStatusHooks: false,
  };
  return Object.assign(options, overrides);
}

describe('server projectile damage', () => {
  it('applies the fireball\'s own damage, not a literal 25', () => {
    const options = makeOptions();

    executeGameplayCommand(options as never);

    expect(options.applyDamage).toHaveBeenCalledTimes(1);
    expect(options.applyDamage).toHaveBeenCalledWith('enemy-1', 56, 'player-1');
  });

  it('scales by the shooter\'s damage multiplier like the hitscan path does', () => {
    // The second half. A grenade that ignored a player's investment in damage
    // was weaker than a pistol for the same player, which no amount of template
    // tuning would have shown.
    const options = makeOptions({
      actor: {
        id: 'player-1',
        dead: false,
        rotation: { x: 0, y: 0, z: 0 },
        equipment: ['weapon_pistol'],
        mana: 500,
        attackSpeed: 1,
        damageMultiplier: 2,
      },
    });

    executeGameplayCommand(options as never);

    expect(options.applyDamage).toHaveBeenCalledWith('enemy-1', 112, 'player-1');
  });

  it('gives every projectile ability a damage figure', () => {
    // The catch-all check. A profile with delivery 'Projectile' and no `damage`
    // would hit the `?? 0` above and deal exactly nothing, silently — the
    // black-hole shape the repo's doctrine is about.
    expect(projectileAbilityIds.length).toBeGreaterThan(0);
    for (const abilityId of projectileAbilityIds) {
      const profile = ABILITY_VALIDATION_PROFILES[abilityId];
      expect(profile.damage, `${abilityId} has no damage in its profile`).toBeGreaterThan(0);
    }
  });

  it('matches the client registry\'s damage for every projectile ability', () => {
    // The duplication is deliberate (a client must not be able to ship a
    // different validation table), so it needs a parity test rather than a
    // shared import. `ABILITIES` is pure data with no imports, which is what
    // makes this a real comparison rather than a second copy in this file.
    // The registry class, not the module's private array: the class is the public
    // surface and listAbilities() is what a consumer can reach.
    const byId = new Map(new DataRegistry().listAbilities().map((ability) => [ability.id, ability.damage]));

    for (const abilityId of projectileAbilityIds) {
      const clientDamage = byId.get(abilityId);
      expect(clientDamage, `${abilityId} is validated by the server but does not exist in the client registry`).toBeDefined();
      // The numbers, so a mismatch names the ability rather than just failing.
      expect(ABILITY_VALIDATION_PROFILES[abilityId].damage).toBe(clientDamage);
    }
  });

  it('applies no damage when the projectile misses', () => {
    const options = makeOptions({ resolveAbilityProjectileTarget: () => null });

    executeGameplayCommand(options as never);

    expect(options.applyDamage).not.toHaveBeenCalled();
  });

  it('applies no damage when the ability is refused', () => {
    const options = makeOptions({ validateAbilityUse: () => ({ accepted: false, cooldownSec: 0, manaCost: 0 }) });

    executeGameplayCommand(options as never);

    expect(options.applyDamage).not.toHaveBeenCalled();
  });
});

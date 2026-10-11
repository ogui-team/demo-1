/**
 * Duration effects DO something now that the tick exists.
 *
 * `test/client/gameplay/AbilityWiring.test.ts` pins that the frame calls
 * `EffectSystem.update`, which is the bug. This file pins what the bug COST: with
 * no tick, every Duration effect in the game was permanent and no DoT ever fired.
 *
 *   · `status_burning` — −5 hp every 0.5 s for 4 s, attached to TWELVE abilities
 *     (grenade, flare shot, arcane burst, three of the Ten, the fire imp's
 *     attacks…). Before the tick it dealt nothing, forever.
 *   · `status_rooted` — roots for 2 s. Before the tick it rooted FOREVER, and the
 *     same effect is what `buildLocalStatusMovementModifier` reads to decide
 *     whether the player may move, so one root effect soft-locked movement for
 *     the rest of the session.
 *
 * The distinction matters: a wiring test proves the call happens, and this one
 * proves the thing the call is for. A stub that returns early would pass the
 * first and fail the second.
 */
import { describe, expect, it } from 'vitest';
import { DataRegistry } from '../../../client/src/2-systems/gameplay/systems/gas/DataRegistry';
import { EffectSystem } from '../../../client/src/2-systems/gameplay/systems/gas/EffectSystem';
import { EntityAttributeStore } from '../../../client/src/2-systems/gameplay/systems/gas/AttributeContainer';

const registry = new DataRegistry();
const attributes = new EntityAttributeStore();
const effects = new EffectSystem(registry, attributes);

/** Advance the effect system the way the frame does, in 60 Hz steps. */
function tickFor(seconds: number): void {
  const steps = Math.round(seconds * 60);
  for (let step = 0; step < steps; step += 1) effects.update(1 / 60);
}

describe('duration effects tick, expire and stop', () => {
  it('deals the burning DoT on its interval and stops when it expires', () => {
    const entity = 'mob_burning';
    attributes.ensure(entity).setBase('Health', 100);
    effects.apply(entity, 'status_burning', 'ability_flare_shot');

    // One interval in: one tick of damage, and only one.
    tickFor(0.6);
    const afterFirst = attributes.get(entity)!.snapshot().Health;
    expect(afterFirst).toBe(95);

    // Two intervals in: two ticks. A DoT that fires once is a hit with a delay.
    tickFor(0.5);
    const afterSecond = attributes.get(entity)!.snapshot().Health;
    expect(afterSecond).toBe(90);

    // The full duration, then well past it: the effect has expired, the modifier
    // is REMOVED, and health stops falling. This is the half that the missing
    // tick got wrong in the other direction — an effect that never ends is as
    // broken as a DoT that never lands.
    tickFor(4.0);
    const afterExpiry = attributes.get(entity)!.snapshot().Health;
    expect(effects.getActiveEffects(entity)).toHaveLength(0);
    tickFor(2.0);
    expect(attributes.get(entity)!.snapshot().Health).toBe(afterExpiry);
    expect(afterExpiry).toBeGreaterThan(0);
  });

  it('expires the root instead of rooting forever', () => {
    // THE soft-lock. `buildLocalStatusMovementModifier` reads `status_rooted` to
    // decide whether the player may move, so a root that never expires is a player
    // who can never move again — and `clearAll` on a mode change was the only
    // thing that ever took it off.
    const player = 'player_rooted';
    effects.apply(player, 'status_rooted', 'ability_arcane_burst');
    expect(effects.hasTag(player, 'Rooted')).toBe(true);

    // The duration is authoritative in the template; read it rather than
    // assuming 2 s, so a retune of the effect does not silently orphan this case.
    const template = registry.getEffect('status_rooted');
    expect(template?.kind).toBe('Duration');
    tickFor((template?.duration ?? 2) + 0.5);

    expect(effects.hasTag(player, 'Rooted')).toBe(false);
    expect(effects.getActiveEffects(player)).toHaveLength(0);
  });

  it('keeps a passive bonus alive through the same tick that expires a DoT', () => {
    // A `Passive` applies its modifiers once and keeps no active record, so the
    // thing that must survive the tick is the ATTRIBUTE, not the record. A
    // "make everything expire" change to `update` would break this, and asserting
    // on `getActiveEffects` here would have asserted the wrong shape entirely.
    const entity = 'player_passive';
    const before = attributes.ensure(entity).snapshot().MaxHealth;
    effects.apply(entity, 'stat_base_health', 'item_tome');

    const afterApply = attributes.get(entity)!.snapshot().MaxHealth;
    expect(afterApply).toBe(before + 50);

    tickFor(10);
    expect(attributes.get(entity)!.snapshot().MaxHealth).toBe(afterApply);
  });
});

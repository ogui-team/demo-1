/**
 * CLASS-001, third half — the class's signature ability is granted at spawn.
 *
 * `FRONTIER_ARCHETYPES[*].signatureAbilityId` was authored data with no reader
 * anywhere in the tree. The docblock that introduced the field says the
 * archetype is "the source of truth for what a class can do", and nothing ever
 * asked it what the class could DO. An Arcanist spawned with the right weapons,
 * a character sheet naming Frost Nova, and no way to cast it — and because
 * abilities are granted by ITEMS and no item grants Frost Nova, the ability
 * never entered the actionbar at all.
 *
 * THE MECHANISM IS THE TEST: `AbilitySystem.grantClassAbility` is armed by the
 * real `_rebuildArmed`, so the grant has to SURVIVE an item-grant rebuild. A
 * grant armed only from the spawn path — armAbility(), called once, outside the
 * rebuild — is the whole defect wearing a different hat: it would work until the
 * player picked something up, at which point `syncItemGrants` re-arms from its
 * own sources and the class ability silently disappears.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AbilitySystem } from '../../../client/src/2-systems/gameplay/systems/gas/AbilitySystem';
import { DataRegistry } from '../../../client/src/2-systems/gameplay/systems/gas/DataRegistry';
import { EntityAttributeStore } from '../../../client/src/2-systems/gameplay/systems/gas/AttributeContainer';
import { FRONTIER_ARCHETYPES } from '../../../packages/shared-contracts/src/gameplay/frontier-archetypes';

/** The real registry and attribute store; the rest of the ports stay doubles. */
function makeAbilitySystem(): { abilities: AbilitySystem; registry: DataRegistry } {
  const registry = new DataRegistry();
  const abilities = new AbilitySystem({
    registry,
    attributes: new EntityAttributeStore(),
    effects: { apply: vi.fn(), getActiveEffects: vi.fn(() => []), clearAll: vi.fn() },
    items: {
      initPlayer: vi.fn(),
      getAllGrantedAbilities: vi.fn(() => []),
      getAllArmedAbilities: vi.fn(() => []),
    },
    physics: {
      raycast: vi.fn(() => ({ hit: false })),
      overlapSphere: vi.fn(() => []),
      addBody: vi.fn(),
      removeBody: vi.fn(),
      getBody: vi.fn(() => undefined),
    },
    health: { applyDamage: vi.fn(() => 0), get: vi.fn(() => null), register: vi.fn() },
    entityManager: { createEntity: vi.fn(() => ({ id: 'e', addComponent: vi.fn() })), getEntity: vi.fn(() => null), destroyEntity: vi.fn() },
    multiplayer: null,
    enableLogging: false,
  } as never);
  return { abilities, registry };
}

describe('CLASS-001 — the signature ability', () => {
  let system: AbilitySystem;

  beforeEach(() => {
    ({ abilities: system } = makeAbilitySystem());
  });

  it('grants the arcanist their Frost Nova without hijacking LMB/primary fire', () => {
    const abilityId = FRONTIER_ARCHETYPES.arcanist.signatureAbilityId;
    expect(abilityId, 'the archetype names a signature ability').toBe('ability_frost_nova');

    expect(system.grantClassAbility('player-1', abilityId)).toBe(true);
    // Class signatures are armed on `secondary`, NOT `primary`: arming on primary
    // at primaryAbility priority beat weapons and auto-cast the signature on every
    // LMB click (only falling back to weapon fire while on cooldown). Primary is
    // reserved for weapon fire.
    const primary = system.resolveInput('player-1', 'primary');
    expect(primary.kind, 'signature must not consume primary/LMB').not.toBe('ability');
    expect(system.resolveInput('player-1', 'secondary')).toMatchObject({
      kind: 'ability',
      abilityId,
    });
  });

  it('survives an item-grant rebuild, which is how picking something up used to lose it', () => {
    // THE REGRESSION. `syncItemGrants` is a full rebuild of the armed input
    // path, so anything armed outside it is wiped by the next inventory
    // change. Arming the class grant INSIDE the rebuild is the fix.
    const abilityId = FRONTIER_ARCHETYPES.arcanist.signatureAbilityId;
    system.grantClassAbility('player-1', abilityId);

    system.syncItemGrants('player-1');

    expect(system.resolveInput('player-1', 'secondary')).toMatchObject({
      kind: 'ability',
      abilityId,
    });
    expect(system.resolveInput('player-1', 'primary').kind).not.toBe('ability');
  });

  it('every archetype signature is a real ability in the registry', () => {
    // A grant naming an id the registry does not know is granted-but-dead:
    // `grantClassAbility` refuses it and says so, so a typo in an archetype
    // cannot hide as "the ability never fires".
    const { registry } = makeAbilitySystem();
    for (const [id, archetype] of Object.entries(FRONTIER_ARCHETYPES)) {
      expect(registry.getAbility(archetype.signatureAbilityId), `${id}: ${archetype.signatureAbilityId}`).toBeDefined();
      expect(system.grantClassAbility('spawn', archetype.signatureAbilityId), id).toBe(true);
    }
  });

  it('refuses an unknown ability id instead of arming a dead entry', () => {
    expect(system.grantClassAbility('player-1', 'ability_nope')).toBe(false);
    expect(system.resolveInput('player-1', 'primary')).not.toMatchObject({
      kind: 'ability',
      abilityId: 'ability_nope',
    });
  });

  it('does not lose another player\'s class ability in a rebuild for a different one', () => {
    // A rebuild triggered by player A touching their inventory must not take
    // player B's class ability off the button. The armed arrays are PER SYSTEM
    // by design (`_rebuildArmed`'s docblock), so both players' class grants
    // share the slot — what must hold is that neither drops out.
    const frostNova = FRONTIER_ARCHETYPES.arcanist.signatureAbilityId;
    const totem = FRONTIER_ARCHETYPES.ranger.signatureAbilityId;
    system.grantClassAbility('player-arcanist', frostNova);
    system.grantClassAbility('player-warcaller', totem);

    system.syncItemGrants('player-arcanist');

    expect(system.resolveInput('player-arcanist', 'secondary').kind).toBe('ability');
    expect(system.resolveInput('player-warcaller', 'secondary').kind).toBe('ability');
    // Neither hijacks LMB/primary.
    expect(system.resolveInput('player-arcanist', 'primary').kind).not.toBe('ability');
    expect(system.resolveInput('player-warcaller', 'primary').kind).not.toBe('ability');
  });
});

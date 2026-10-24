/**
 * GAS-001 — awakening the dead `summonAI` component (combat extension).
 *
 * `summonAI` (masterId, moveSpeed, attackRange, damagePerHit, health, alive)
 * was written at summon spawn in `AbilitySystem._executeSummon` but never read.
 * Summons sat frozen at their spawn point forever. This test drives the REAL
 * `AbilitySystem.update()` through the REAL summon loop to prove the follow AI
 * now moves summoned guardians toward their master, attacks enemies within
 * range, leashes back when the target dies, teleports if the master gets too
 * far, and spreads multiple summons radially so they never stack.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AbilitySystem } from '../../../../client/src/2-systems/gameplay/systems/gas/AbilitySystem';
import { DataRegistry } from '../../../../client/src/2-systems/gameplay/systems/gas/DataRegistry';
import { EntityAttributeStore } from '../../../../client/src/2-systems/gameplay/systems/gas/AttributeContainer';

/** Minimal entity double that tracks position and components like layer-1 Entity. */
class TestEntity {
  id: string;
  position: { x: number; y: number; z: number };
  components = new Map<string, { name: string; data: any }>();
  constructor(id: string, position: { x: number; y: number; z: number }) {
    this.id = id;
    this.position = { ...position };
  }
  getPosition(): { x: number; y: number; z: number } {
    return { ...this.position };
  }
  setPosition(p: { x: number; y: number; z: number }): void {
    this.position = { ...p };
  }
  getComponent(name: string): { name: string; data: any } | undefined {
    return this.components.get(name);
  }
  addComponent(c: { name: string; data: any }): void {
    this.components.set(c.name, c);
  }
}

function makeEntityManager() {
  const entities = new Map<string, TestEntity>();
  return {
    createEntity: vi.fn((_type: string, config: { position: { x: number; y: number; z: number }; rotation: { x: number; y: number; z: number } }) => {
      const e = new TestEntity(`e_${entities.size + 1}`, config.position);
      entities.set(e.id, e);
      return e;
    }),
    getEntity: vi.fn((id: string) => entities.get(id)),
    destroyEntity: vi.fn((id: string) => entities.delete(id)),
    getEntities: vi.fn(() => entities.values()),
  };
}

function makeAbilitySystem() {
  const registry = new DataRegistry();
  const entityManager = makeEntityManager();
  const applyDamage = vi.fn(() => 0);
  const healthGet = vi.fn(() => ({ hp: 100, maxHp: 100, isDead: false }));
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
      overlapSphereFiltered: vi.fn(() => []),
    },
    health: { applyDamage, get: healthGet, register: vi.fn() },
    entityManager,
    multiplayer: null,
    enableLogging: false,
  } as never);
  return { abilities, registry, entityManager, applyDamage, healthGet };
}

function spawnSummon(
  system: AbilitySystem,
  entityManager: ReturnType<typeof makeEntityManager>,
  casterId: string,
  summonPos: { x: number; y: number; z: number },
  masterPos: { x: number; y: number; z: number },
  overrides?: { moveSpeed?: number; attackRange?: number; alive?: boolean; lifetime?: number; damagePerHit?: number; health?: number },
): { summonId: string; masterId: string } {
  // Master entity
  const master = entityManager.createEntity('Player', { position: masterPos, rotation: { x: 0, y: 0, z: 0 } });
  // Summon entity
  const summon = entityManager.createEntity('GAS_Summon', { position: summonPos, rotation: { x: 0, y: 0, z: 0 } });
  // summonAI component on the summon (written by _executeSummon at spawn)
  summon.addComponent({
    name: 'summonAI',
    data: {
      masterId: master.id,
      abilityId: 'ability_summon_guardian_drone',
      spawnContext: 'pet',
      maxHealth: 105,
      health: overrides?.health ?? 105,
      damagePerHit: overrides?.damagePerHit ?? 16,
      attackRange: overrides?.attackRange ?? 8,
      moveSpeed: overrides?.moveSpeed ?? 4.2,
      alive: overrides?.alive ?? true,
    },
  });
  // Register in the summons map (written by _executeSummon at spawn)
  const record = {
    entityId: summon.id,
    casterId: master.id,
    abilityId: 'ability_summon_guardian_drone',
    lifetime: overrides?.lifetime ?? -1,
    age: 0,
    sourceItemId: null,
  };
  const existing = (system as any).summons.get(master.id) ?? [];
  existing.push(record);
  (system as any).summons.set(master.id, existing);
  return { summonId: summon.id, masterId: master.id };
}

describe('GAS-001 — summon follow AI', () => {
  let system: AbilitySystem;
  let entityManager: ReturnType<typeof makeEntityManager>;
  let applyDamage: ReturnType<typeof vi.fn>;
  let healthGet: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    ({ abilities: system, entityManager, applyDamage, healthGet } = makeAbilitySystem());
  });

  // ─── Existing follow-behaviour tests (1–7) ───

  it('1. moves the summon toward its master by moveSpeed * dt', () => {
    const { summonId } = spawnSummon(system, entityManager, 'master', { x: 10, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, { moveSpeed: 4.2 });

    system.update(0.1);

    const summon = entityManager.getEntity(summonId);
    expect(summon).toBeDefined();
    // Separation index 0 → target at (+2.5, 0, 0) from master. Summon at (10,0,0)
    // moves toward (2.5,0,0) by 0.42 m → 9.58.
    expect(summon!.getPosition().x).toBeCloseTo(9.58, 2);
    expect(summon!.getPosition().z).toBeCloseTo(0, 2);
  });

  it('2. stops inside the stop radius — no jitter on the master', () => {
    const { summonId } = spawnSummon(system, entityManager, 'master', { x: 1, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, { moveSpeed: 4.2 });

    const before = entityManager.getEntity(summonId)!.getPosition();
    system.update(0.1);
    const after = entityManager.getEntity(summonId)!.getPosition();

    // Within STOP_RADIUS (2.5 m) of master: no movement at all
    expect(after.x).toBe(before.x);
    expect(after.z).toBe(before.z);
  });

  it('3. does not move when the master entity is destroyed', () => {
    const { summonId, masterId } = spawnSummon(system, entityManager, 'master', { x: 10, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, { moveSpeed: 4.2 });

    entityManager.destroyEntity(masterId);
    system.update(0.1);

    const summon = entityManager.getEntity(summonId);
    expect(summon).toBeDefined();
    expect(summon!.getPosition().x).toBe(10);
    expect(summon!.getPosition().z).toBe(0);
  });

  it('4. despawns the summon when lifetime expires', () => {
    const { summonId } = spawnSummon(system, entityManager, 'master', { x: 5, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, { moveSpeed: 4.2, lifetime: 0.1 });

    system.update(0.2);

    expect(entityManager.getEntity(summonId)).toBeUndefined();
  });

  it('5. does not move when summonAI.alive is false', () => {
    const { summonId } = spawnSummon(system, entityManager, 'master', { x: 10, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, { moveSpeed: 4.2, alive: false });

    system.update(0.1);

    const summon = entityManager.getEntity(summonId);
    expect(summon!.getPosition().x).toBe(10);
    expect(summon!.getPosition().z).toBe(0);
  });

  it('6. does not move when moveSpeed is 0 or missing', () => {
    const { summonId } = spawnSummon(system, entityManager, 'master', { x: 10, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, { moveSpeed: 0 });

    system.update(0.1);

    const summon = entityManager.getEntity(summonId);
    expect(summon!.getPosition().x).toBe(10);
    expect(summon!.getPosition().z).toBe(0);
  });

  it('7. clamps to the stop radius — never overshoots past STOP_RADIUS', () => {
    // update() caps dt at 0.1 → step = 4.2 * 0.1 = 0.42.
    // Summon at 2.9 m from master, separation target at 2.5 m. Distance to target = 0.4 m.
    // Travel = min(0.42, 0.4) = 0.4 → lands exactly at 2.5 m.
    const { summonId } = spawnSummon(system, entityManager, 'master', { x: 2.9, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, { moveSpeed: 4.2 });

    system.update(1.0);

    const summon = entityManager.getEntity(summonId);
    const dist = Math.hypot(summon!.getPosition().x, summon!.getPosition().z);
    expect(dist).toBeCloseTo(2.5, 2);
  });

  // ─── New combat-behaviour tests (8–15) ───

  it('8. deals damagePerHit to an enemy within attackRange', () => {
    const { summonId } = spawnSummon(system, entityManager, 'master', { x: 2, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, { moveSpeed: 0, attackRange: 8, damagePerHit: 16 });
    const enemy = entityManager.createEntity('Enemy', { position: { x: 5, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 } });
    (system as any).physics.overlapSphereFiltered = vi.fn(() => [enemy.id]);
    healthGet.mockReturnValue({ hp: 100, maxHp: 100, isDead: false });

    system.update(0.1);

    expect(applyDamage).toHaveBeenCalledWith(enemy.id, {
      amount: 16,
      type: 'Physical',
      sourceId: summonId,
    });
  });

  it('9. obeys attack cooldown interval — does not deal damage every frame', () => {
    const { summonId } = spawnSummon(system, entityManager, 'master', { x: 2, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, { moveSpeed: 0, attackRange: 8, damagePerHit: 16 });
    const enemy = entityManager.createEntity('Enemy', { position: { x: 5, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 } });
    (system as any).physics.overlapSphereFiltered = vi.fn(() => [enemy.id]);
    healthGet.mockReturnValue({ hp: 100, maxHp: 100, isDead: false });

    // First tick: cooldown timer starts at 0 → deals damage immediately, resets to 1.0 s
    system.update(0.1);
    expect(applyDamage).toHaveBeenCalledTimes(1);

    // Next several ticks: cooldown still counting down, no damage
    system.update(0.05);
    system.update(0.05);
    system.update(0.05);
    system.update(0.05);
    system.update(0.05);
    expect(applyDamage).toHaveBeenCalledTimes(1);
  });

  it('10. switches from follow to attack mode when enemy enters range', () => {
    // Summon far from master (outside stop radius) so it WOULD follow,
    // but an enemy is within attackRange so it attacks instead of following.
    const { summonId } = spawnSummon(system, entityManager, 'master', { x: 10, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, { moveSpeed: 4.2, attackRange: 8, damagePerHit: 16 });
    const before = entityManager.getEntity(summonId)!.getPosition();
    const enemy = entityManager.createEntity('Enemy', { position: { x: 5, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 } });
    (system as any).physics.overlapSphereFiltered = vi.fn(() => [enemy.id]);
    healthGet.mockReturnValue({ hp: 100, maxHp: 100, isDead: false });

    system.update(0.1);

    // Summon did NOT move toward master (attack mode suppresses following)
    const after = entityManager.getEntity(summonId)!;
    expect(after.getPosition().x).toBe(before.x);
    expect(after.getPosition().z).toBe(before.z);
    // But damage was dealt
    expect(applyDamage).toHaveBeenCalledTimes(1);
  });

  it('11. returns to master when target is killed', () => {
    const { summonId } = spawnSummon(system, entityManager, 'master', { x: 5, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, { moveSpeed: 4.2, attackRange: 8, damagePerHit: 16 });
    const enemy = entityManager.createEntity('Enemy', { position: { x: 6, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 } });
    (system as any).physics.overlapSphereFiltered = vi.fn(() => [enemy.id]);

    // Tick 1: enemy alive → attack mode (no follow)
    healthGet.mockReturnValue({ hp: 100, maxHp: 100, isDead: false });
    system.update(0.1);
    const afterAttack = entityManager.getEntity(summonId)!;
    expect(afterAttack.getPosition().x).toBe(5); // didn't move toward master

    // Tick 2: enemy dead → physics no longer reports it, breaks combat, returns to follow mode
    healthGet.mockReturnValue({ hp: 0, maxHp: 100, isDead: true });
    (system as any).physics.overlapSphereFiltered = vi.fn(() => []);
    system.update(0.1);
    const afterReturn = entityManager.getEntity(summonId)!;
    // Should now move toward master: 5 - 0.42 = 4.58 (separation target at +2.5 X)
    expect(afterReturn.getPosition().x).toBeCloseTo(4.58, 2);
  });

  it('12. teleports to master if distance exceeds LEASH_TELEPORT_RADIUS', () => {
    const { summonId } = spawnSummon(system, entityManager, 'master', { x: 40, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, { moveSpeed: 4.2 });

    system.update(0.1);

    const summon = entityManager.getEntity(summonId);
    // Snapped to master position
    expect(summon!.getPosition().x).toBe(0);
    expect(summon!.getPosition().y).toBe(0);
    expect(summon!.getPosition().z).toBe(0);
  });

  it('13. multi-drone spatial separation — two summons do not share identical destination', () => {
    const master = entityManager.createEntity('Player', { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 } });
    const s1 = entityManager.createEntity('GAS_Summon', { position: { x: 10, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 } });
    s1.addComponent({
      name: 'summonAI',
      data: { masterId: master.id, moveSpeed: 4.2, attackRange: 8, damagePerHit: 16, health: 105, alive: true },
    });
    const s2 = entityManager.createEntity('GAS_Summon', { position: { x: 10, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 } });
    s2.addComponent({
      name: 'summonAI',
      data: { masterId: master.id, moveSpeed: 4.2, attackRange: 8, damagePerHit: 16, health: 105, alive: true },
    });
    (system as any).summons.set(master.id, [
      { entityId: s1.id, casterId: master.id, abilityId: 'a', lifetime: -1, age: 0, sourceItemId: null },
      { entityId: s2.id, casterId: master.id, abilityId: 'a', lifetime: -1, age: 0, sourceItemId: null },
    ]);

    system.update(0.1);

    const p1 = s1.getPosition();
    const p2 = s2.getPosition();
    // Different radial angles → different movement vectors → different positions
    expect(p1.x).not.toBe(p2.x);
    expect(p1.z).not.toBe(p2.z);
    // Neither is at the exact same coordinate
    expect(Math.hypot(p1.x - p2.x, p1.z - p2.z)).toBeGreaterThan(0.01);
  });

  it('14. dies and stops attacking when health <= 0', () => {
    const { summonId } = spawnSummon(system, entityManager, 'master', { x: 2, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, { moveSpeed: 4.2, health: 0 });

    // Tick triggers the health<=0 check inside _advanceSummonAI
    system.update(0.1);

    const summon = entityManager.getEntity(summonId)!;
    const ai = summon.getComponent('summonAI')!.data as any;
    expect(ai.alive).toBe(false);

    // Should not move even though master is far away
    expect(summon.getPosition().x).toBe(2);
    expect(summon.getPosition().z).toBe(0);
  });

  it('15. diagonal vector normalization — speed is invariant to angle', () => {
    // Master at (0, 0, 10), summon at (-10, 0, 0) → 45° diagonal approach.
    const { summonId } = spawnSummon(system, entityManager, 'master', { x: -10, y: 0, z: 0 }, { x: 0, y: 0, z: 10 }, { moveSpeed: 4.2 });
    system.update(0.1);

    const summon = entityManager.getEntity(summonId)!;
    const pos = summon.getPosition();
    // Distance from master in XZ plane before: hypot(10, 10) ≈ 14.14
    // After moving 0.42 m toward master: dist ≈ 14.14 - 0.42 = 13.72
    const distAfter = Math.hypot(pos.x, pos.z - 10);
    expect(distAfter).toBeCloseTo(13.72, 1);

    // Compare: moving straight along X axis at same speed covers 0.42 m
    const { summonId: s2 } = spawnSummon(system, entityManager, 'master2', { x: -10, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, { moveSpeed: 4.2 });
    // Need a separate master for this; but the key assertion is that diagonal
    // movement covers exactly 0.42 m, not 0.42 * sqrt(2) ≈ 0.59 m.
    const dx = Math.abs(pos.x - (-10));
    const dz = Math.abs(pos.z - 0);
    const distMoved = Math.hypot(dx, dz);
    expect(distMoved).toBeCloseTo(0.42, 2);
  });
});

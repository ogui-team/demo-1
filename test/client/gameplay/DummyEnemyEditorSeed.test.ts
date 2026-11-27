/**
 * Editor-placed enemies must become active dummies on play entry.
 *
 * THE BUG (B2)
 * ------------
 * The editor lets you place enemy prefabs (Prefab_Enemy with a gameplay
 * component). On play entry (P), those entities are deserialized into the ECS
 * world but NOTHING converts them to DummyEnemy records. They sit as visual-only
 * props with no AI, health, or ticking — "dropped enemies not working on play".
 *
 * The fix: DummyEnemySystem.seedFromEditorEntities() runs on first update() in
 * play mode, converts each gameplay-component enemy to a dummy at its authored
 * position, hides the original editor mesh via editorProperties.visible=false,
 * and restores the mesh on clearAll() (play exit).
 *
 * These tests pin the conversion, the hide, and the restore.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DummyEnemySystem } from '@engine/gameplay/systems/spawning/DummyEnemySystem';
import type { SimulationKernel } from '@engine/core/kernel/SimulationKernel';

/** Minimal entity stub matching the Entity interface used by seedFromEditorEntities. */
function makeEntity(id: string, overrides: {
  hasGameplay?: boolean;
  aiType?: string;
  x?: number;
  y?: number;
  z?: number;
} = {}) {
  const components = new Map<string, { name: string; data?: Record<string, unknown> }>();
  if (overrides.hasGameplay) {
    components.set('gameplay', {
      name: 'gameplay',
      data: { hp: 100, speed: 3, aiType: overrides.aiType ?? 'bloodspawn' },
    });
  }
  return {
    id,
    hasComponent: (name: string) => components.has(name),
    getComponent: (name: string) => components.get(name),
    getTransform: () => ({
      position: { x: overrides.x ?? 0, y: overrides.y ?? 0, z: overrides.z ?? 0 },
      rotation: { x: 0, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
    }),
    addComponent: vi.fn((comp: { name: string; data?: Record<string, unknown> }) => {
      components.set(comp.name, comp);
    }),
    removeComponent: vi.fn((name: string) => {
      components.delete(name);
    }),
    _components: components,
  };
}

function makeKernelStub() {
  const kernel = {
    positions: new Float32Array(1500),
    velocities: new Float32Array(1500),
    initialized: true,
    createEntity: vi.fn(() => ({ id: 1, denseIndex: 0 })),
    entities: { getDenseIndex: vi.fn(() => 0), destroyEntity: vi.fn() },
    healths: { setMaxHealth: vi.fn(), setHealth: vi.fn() },
    setHealth: vi.fn(),
    damageEntity: vi.fn(),
    destroyEntity: vi.fn(),
  } as unknown as SimulationKernel;
  return { kernel };
}

function makeEntityManager(entities: ReturnType<typeof makeEntity>[]) {
  return {
    getEntities: () => entities,
    getEntity: (id: string) => entities.find((e) => e.id === id) ?? null,
    destroyEntity: vi.fn(),
    createEntity: vi.fn(),
  };
}

function makeSystem(entities: ReturnType<typeof makeEntity>[]) {
  const { kernel } = makeKernelStub();
  const entityManager = makeEntityManager(entities);
  const system = new DummyEnemySystem(kernel);
  system.setEntityManager(entityManager as never);
  // Spy on spawnDummy so we can verify calls without needing a full kernel mock
  const spawnSpy = vi.spyOn(system, 'spawnDummy').mockReturnValue(null);
  return { system, spawnSpy, entityManager };
}

describe('editor-placed enemies become active dummies on play entry', () => {
  beforeEach(() => { vi.restoreAllMocks(); });

  it('converts gameplay-component enemies to dummies and hides the original mesh', () => {
    const enemy = makeEntity('enemy_1', { hasGameplay: true, aiType: 'bloodspawn', x: 5, y: 1, z: 10 });
    const { system, spawnSpy } = makeSystem([enemy]);

    (system as unknown as { seedFromEditorEntities(): void }).seedFromEditorEntities();

    // A dummy was spawned at the authored position with the mapped variant
    expect(spawnSpy).toHaveBeenCalledTimes(1);
    expect(spawnSpy).toHaveBeenCalledWith(5, 1, 10, 'default', 'blood-monarch', 'enemy_1', 1, null, undefined, 1);

    // The original editor mesh is hidden
    expect(enemy.hasComponent('editorProperties')).toBe(true);
    expect(enemy.getComponent('editorProperties')?.data).toEqual({ visible: false });
  });

  it('maps different aiTypes to different variants (enemy variety)', () => {
    const witch = makeEntity('enemy_witch', { hasGameplay: true, aiType: 'witch_doctor' });
    const raptor = makeEntity('enemy_raptor', { hasGameplay: true, aiType: 'nightmare_raptor' });
    const golem = makeEntity('enemy_golem', { hasGameplay: true, aiType: 'mud_golem' });
    const { system, spawnSpy } = makeSystem([witch, raptor, golem]);

    (system as unknown as { seedFromEditorEntities(): void }).seedFromEditorEntities();

    expect(spawnSpy).toHaveBeenCalledTimes(3);
    const variants = spawnSpy.mock.calls.map((call) => call[4]);
    // Each aiType maps to a distinct variant — not all decay-husk
    expect(variants).toContain('bog-witch');
    expect(variants).toContain('nightmare-raptor');
    expect(variants).toContain('bog-fiend');
    expect(new Set(variants).size).toBe(3);
  });

  it('falls back to decay-husk for unknown aiTypes', () => {
    const unknown = makeEntity('enemy_unknown', { hasGameplay: true, aiType: 'totally_new_enemy' });
    const { system, spawnSpy } = makeSystem([unknown]);

    (system as unknown as { seedFromEditorEntities(): void }).seedFromEditorEntities();

    expect(spawnSpy).toHaveBeenCalledWith(0, 0, 0, 'default', 'decay-husk', 'enemy_unknown', 1, null, undefined, 1);
  });

  it('skips mounts (aiType === "mount")', () => {
    const mount = makeEntity('mount_1', { hasGameplay: true, aiType: 'mount' });
    const { system, spawnSpy } = makeSystem([mount]);

    (system as unknown as { seedFromEditorEntities(): void }).seedFromEditorEntities();

    expect(spawnSpy).not.toHaveBeenCalled();
    expect(mount.hasComponent('editorProperties')).toBe(false);
  });

  it('skips entities without a gameplay component', () => {
    const prop = makeEntity('prop_1', { hasGameplay: false });
    const { system, spawnSpy } = makeSystem([prop]);

    (system as unknown as { seedFromEditorEntities(): void }).seedFromEditorEntities();

    expect(spawnSpy).not.toHaveBeenCalled();
  });

  it('runs only once per play session (idempotent)', () => {
    const enemy = makeEntity('enemy_1', { hasGameplay: true, aiType: 'bloodspawn' });
    const { system, spawnSpy } = makeSystem([enemy]);

    const seed = (system as unknown as { seedFromEditorEntities(): void }).seedFromEditorEntities.bind(system);
    seed();
    seed(); // second call should be a no-op

    expect(spawnSpy).toHaveBeenCalledTimes(1);
  });

  it('restores original editor meshes on clearAll (play exit)', () => {
    const enemy = makeEntity('enemy_1', { hasGameplay: true, aiType: 'bloodspawn', x: 1, y: 0, z: 1 });
    const { system } = makeSystem([enemy]);

    // Seed (hides the mesh and tracks the entity)
    (system as unknown as { seedFromEditorEntities(): void }).seedFromEditorEntities();
    expect(enemy.hasComponent('editorProperties')).toBe(true);

    // Clear (restores the mesh)
    system.clearAll();
    expect(enemy.hasComponent('editorProperties')).toBe(false);
    expect(enemy.removeComponent).toHaveBeenCalledWith('editorProperties');
  });
});
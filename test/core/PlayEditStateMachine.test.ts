import { describe, expect, it, vi, beforeEach } from 'vitest';

import { PlayEditStateMachine, type PlayEditStateMachineConfig } from '../../client/src/1-kernel/core/PlayEditStateMachine';
import type { AppState } from '../../client/src/1-kernel/core/EngineController';
import type { Transform } from '../../client/src/1-kernel/core/Entity';

function makeTransform(overrides: Partial<Transform> = {}): Transform {
  return {
    position: { x: 0, y: 0, z: 0 },
    rotation: { x: 0, y: 0, z: 0 },
    scale: { x: 1, y: 1, z: 1 },
    ...overrides,
  };
}

function makeEntity(id: string, type: string, transform: Transform) {
  return {
    id,
    type,
    getTransform: () => ({ ...transform }),
    setTransform: vi.fn((next: Partial<Transform>) => {
      Object.assign(transform, next);
    }),
    getPosition: () => ({ ...transform.position }),
    setPosition: vi.fn(),
    getRotation: () => ({ ...transform.rotation }),
    setRotation: vi.fn(),
    getScale: () => ({ ...transform.scale }),
    setScale: vi.fn(),
    hasComponent: () => false,
  } as unknown as {
    id: string;
    type: string;
    getTransform: () => Transform;
    setTransform: (t: Partial<Transform>) => void;
    setPosition: (p: { x: number; y: number; z: number }) => void;
  };
}

function makeEntityManager(entities: { id: string; type: string; transform: Transform }[]) {
  const live = new Map(
    entities.map((e) => [e.id, makeEntity(e.id, e.type, e.transform)]),
  );
  return {
    getEntities: () => Array.from(live.values()),
    getEntity: (id: string) => live.get(id) ?? undefined,
    destroyEntity: vi.fn((id: string) => {
      if (live.has(id)) {
        live.delete(id);
        return true;
      }
      return false;
    }),
    __live: live,
  };
}

function makeTransformSystem(entities: { id: string; type: string; transform: Transform }[]) {
  const store = new Map(
    entities.map((e) => [e.id, { ...e.transform }]),
  );
  return {
    getTransform: (entity: { id: string }) => ({ ...(store.get(entity.id) ?? makeTransform()) }),
    setTransform: vi.fn((entity: { id: string }, next: Transform) => {
      store.set(entity.id, { ...next });
    }),
    __store: store,
  } as unknown as { getTransform: (e: { id: string }) => Transform; setTransform: (e: { id: string }, t: Transform) => void; __store: Map<string, Transform> };
}

function makeEngineController() {
  let state: AppState = 'menu';
  let runtimeMode: 'editor' | 'play' = 'editor';
  let transitionLock = false;
  const transitions: string[] = [];
  const runtimeModes: string[] = [];
  return {
    get state() { return state; },
    get runtimeMode() { return runtimeMode; },
    transition: vi.fn((next: AppState): boolean => {
      if (transitionLock) return false;
      if (next === state) return false;
      transitionLock = true;
      state = next;
      transitions.push(next);
      transitionLock = false;
      return true;
    }),
    setRuntimeMode: vi.fn((next: 'editor' | 'play') => {
      runtimeMode = next;
      runtimeModes.push(next);
      return true;
    }),
    __getInternal: () => ({ state, runtimeMode, transitions, runtimeModes }),
    __setState: (s: AppState) => { state = s; },
  } as unknown as { state: AppState; runtimeMode: 'editor' | 'play'; transition: (n: AppState) => boolean; setRuntimeMode: (m: 'editor' | 'play') => boolean; __getInternal: () => any; __setState: (s: AppState) => void };
}

function makeConfig(overrides: Partial<PlayEditStateMachineConfig> = {}) {
  const baseEntities = [
    { id: 'author_a', type: 'whitebox', transform: makeTransform({ position: { x: 1, y: 2, z: 3 } }) },
    { id: 'author_b', type: 'light', transform: makeTransform({ position: { x: 4, y: 5, z: 6 } }) },
  ];
  const entityManager = makeEntityManager(baseEntities);
  const transformSystem = makeTransformSystem(baseEntities);
  const engineController = makeEngineController();
  const onBuffersDirty = vi.fn();
  return {
    entityManager,
    transformSystem,
    engineController,
    onBuffersDirty,
    config: {
      engineController,
      entityManager,
      transformSystem,
      onBuffersDirty,
      ...overrides,
    } as unknown as PlayEditStateMachineConfig,
  };
}

describe('PlayEditStateMachine — Editor ↔ Play cycle', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('enters play mode, captures authoring snapshot, and sets runtime mode play', () => {
    const { engineController, entityManager, config } = makeConfig();
    const machine = new PlayEditStateMachine(config);

    expect(machine.isInPlayMode).toBe(false);
    expect(machine.isTransitioning).toBe(false);

    const ok = machine.enterPlayMode();
    expect(ok).toBe(true);
    expect(machine.isInPlayMode).toBe(true);
    expect(engineController.setRuntimeMode).toHaveBeenCalledWith('play', expect.anything());
    // Snapshot captured both authoring entities.
    expect(machine.getAuthoringSnapshots().size).toBe(2);
    expect(machine.isAuthoringEntity('author_a')).toBe(true);
    expect(machine.isAuthoringEntity('author_b')).toBe(true);
    const snapshot = machine.getAuthoringSnapshots().get('author_a');
    expect(snapshot?.position).toEqual({ x: 1, y: 2, z: 3 });
  });

  it('blocks a second enterPlayMode while already in play mode', () => {
    const { engineController, config } = makeConfig();
    const machine = new PlayEditStateMachine(config);

    expect(machine.enterPlayMode()).toBe(true);
    expect(machine.enterPlayMode()).toBe(false);
    // setRuntimeMode must only be called once.
    expect(engineController.setRuntimeMode).toHaveBeenCalledTimes(1);
  });

  it('restores authoring transforms on exit', () => {
    const { engineController, entityManager, transformSystem, config } = makeConfig();
    const machine = new PlayEditStateMachine(config);
    machine.enterPlayMode();

    // An authoring entity is moved during play.
    const authorA = entityManager.getEntity('author_a');
    authorA!.setPosition({ x: 99, y: 99, z: 99 });

    const ok = machine.exitPlayMode();
    expect(ok).toBe(true);
    expect(machine.isInPlayMode).toBe(false);
    // Transform restored to authored value.
    expect(transformSystem.__store.get('author_a')?.position).toEqual({ x: 1, y: 2, z: 3 });
    expect(engineController.setRuntimeMode).toHaveBeenLastCalledWith('editor', expect.anything());
  });

  it('destroys runtime-spawned entities on exit', () => {
    const { entityManager, config } = makeConfig();
    const machine = new PlayEditStateMachine(config);
    machine.enterPlayMode();

    // A mob is spawned during play (not in the authoring set).
    const mob = makeEntity('mob_1', 'enemy', makeTransform({ position: { x: 5, y: 5, z: 5 } }));
    entityManager.__live.set('mob_1', mob);

    const ok = machine.exitPlayMode();
    expect(ok).toBe(true);
    expect(entityManager.destroyEntity).toHaveBeenCalledWith('mob_1');
    expect(entityManager.__live.has('mob_1')).toBe(false);
    // Authoring entities survive.
    expect(entityManager.__live.has('author_a')).toBe(true);
    expect(entityManager.__live.has('author_b')).toBe(true);
  });

  it('invokes onBuffersDirty after restore', () => {
    const { onBuffersDirty, config } = makeConfig();
    const machine = new PlayEditStateMachine(config);
    machine.enterPlayMode();
    machine.exitPlayMode();
    expect(onBuffersDirty).toHaveBeenCalledTimes(1);
  });

  it('blocks exitPlayMode when not in play mode', () => {
    const { config } = makeConfig();
    const machine = new PlayEditStateMachine(config);
    expect(machine.exitPlayMode()).toBe(false);
  });

  it('does not leave transitioning true after a full cycle', () => {
    const { config } = makeConfig();
    const machine = new PlayEditStateMachine(config);
    machine.enterPlayMode();
    expect(machine.isTransitioning).toBe(false);
    machine.exitPlayMode();
    expect(machine.isTransitioning).toBe(false);
  });

  it('exitPlayMode restores transforms even for entities that survived play', () => {
    const { entityManager, transformSystem, config } = makeConfig();
    const machine = new PlayEditStateMachine(config);
    machine.enterPlayMode();

    const b = entityManager.getEntity('author_b');
    b!.setPosition({ x: 777, y: 777, z: 777 });

    machine.exitPlayMode();
    expect(transformSystem.__store.get('author_b')?.position).toEqual({ x: 4, y: 5, z: 6 });
  });

  it('registerRuntimeEntity marks an entity as non-authoring so it is cleaned up', () => {
    const { entityManager, config } = makeConfig();
    const machine = new PlayEditStateMachine(config);
    machine.enterPlayMode();

    machine.registerRuntimeEntity('author_a');
    machine.exitPlayMode();
    expect(entityManager.destroyEntity).toHaveBeenCalledWith('author_a');
  });

  it('does not crash when an authoring entity was removed during play', () => {
    const { entityManager, config } = makeConfig();
    const machine = new PlayEditStateMachine(config);
    machine.enterPlayMode();

    entityManager.destroyEntity('author_a');

    expect(() => machine.exitPlayMode()).not.toThrow();
    expect(machine.isInPlayMode).toBe(false);
  });
});

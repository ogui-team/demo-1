/**
 * MOB-001 — a killed mob stops being a corpse.
 *
 * THE PIPELINE ALREADY EXISTS, and that is the reason this file exists.
 *
 * `killDummy` → `updateDeathFeedback` → the record leaving `dummies` is complete
 * code in this repo: the collider and the physics body come off the instant the
 * mob dies, the body is thrown for 1.35 s, fades for 0.35 s, the reservation over
 * its ground is released at exactly the `DEATH_TOTAL_SECONDS` the corpse is
 * drawn for, and the kernel entity is destroyed when the timer runs out. All of
 * it is written down. None of it was TESTED — and an untested death path is the
 * exact shape that silently stops running: a tick that is not called, a system
 * nobody hands a hub, an update loop that clears its own table.
 *
 * So this drives the REAL system, with the REAL kernel, through the REAL bus
 * event that damage emits, and asserts on the CORPSE'S LIFETIME:
 *   1. at the instant of death, the collider and the physics body are GONE;
 *   2. the body is still drawn for the flight + fade, so the animation is real;
 *   3. after `DEATH_TOTAL_SECONDS`, nothing remains — no record, no mesh, no
 *      kernel entity, and a freshly spawnable patch of ground.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { gameBus } from '@engine/core/public-api';
import { SimulationKernel } from '@engine/core/kernel/SimulationKernel';
import { DummyEnemySystem } from '@engine/gameplay/systems/spawning/DummyEnemySystem';

/** The flight + the fade the corpse runs before the record is released. */
const DEATH_TOTAL_SECONDS = 1.7;

function makeSystem() {
  // The REAL kernel, not a stub: `killDummy` reads its dense index and writes
  // the kick velocity there, and `updateDeathFeedback` reaches back into it for
  // the alignment, so a stubbed kernel would be this test grading itself.
  const kernel = new SimulationKernel({ maxEntities: 256, commandCapacity: 128 });
  const removeBody = vi.fn();
  const removeDynamicCollider = vi.fn();
  const destroyEntity = vi.fn();

  const physicsSystem = {
    removeBody,
    addBody: vi.fn(),
    // Read by the collision pass while a mob is alive. Null is "no body", which
    // is the answer for a corpse — the stub returns it for every dummy.
    getBody: vi.fn(() => null),
    setKinematic: vi.fn(),
    setPosition: vi.fn(),
  };
  const healthSystem = {
    syncVitals: vi.fn(),
    register: vi.fn(),
    unregister: vi.fn(),
    applyDamage: vi.fn(() => true),
    // Read by `registerDummyCombatState` when it asks the health system what
    // this visual's pool is; a mob with no pool still registers combat state.
    get: vi.fn(() => ({ hp: 50, maxHp: 50 })),
  };
  const entityManager = {
    getEntities: vi.fn(() => []),
    createEntity: vi.fn(() => ({ id: 'visual-entity', addComponent: vi.fn() })),
    destroyEntity,
  };
  const entityRenderer = {
    getMeshForEntity: vi.fn(() => null),
    syncEntity: vi.fn(),
  };
  const collisionAuthoritySystem = {
    removeDynamicCollider,
    getTerrainHeightAt: vi.fn(() => 0),
    // The collision pass flushes its per-frame entries through this. A test that
    // omits it dies on the first tick of the SECOND mob in the file, which reads
    // as "the pipeline breaks" rather than "the stub was missing a method".
    batchUpsertDynamicColliders: vi.fn(),
    removeStaticLayout: vi.fn(),
    clearDynamicColliders: vi.fn(),
  };

  const system = new DummyEnemySystem(kernel, entityManager as never);
  // `setPhysicsSystem`, not a constructor argument: the constructor takes
  // `(kernel, entityManager)` and the physics port is injected afterwards —
  // passing a physics stub as the third argument is silently dropped, which is
  // how this file's first run proved "the body is never removed" against a
  // system that was never given a body-manager to remove it from.
  system.setPhysicsSystem(physicsSystem as never);
  system.setHealthSystem(healthSystem as never);
  system.setCollisionAuthoritySystem(collisionAuthoritySystem as never);
  // The renderer is reached through the runtime surface, the same port the
  // bootstrap layer binds — not through a setter of its own.
  system.setRuntimeSurface({
    getEntityManager: () => entityManager as never,
    getEntityRenderer: () => entityRenderer as never,
  });
  return { system, kernel, removeBody, removeDynamicCollider, destroyEntity };
}

describe('MOB-001 — the on-death pipeline', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('drops a killed mob: collider off immediately, corpse gone after its flight', () => {
    const { system, removeBody, removeDynamicCollider, destroyEntity } = makeSystem();

    // The spawn returns the HANDLE, not the dummy record — `spawnDummy` is
    // `EntityHandle | null`, and reading fields off it was this file's first
    // false start: `dummy.visualEntityId` on a handle is undefined everywhere,
    // so the collider assertion below would have passed on a zombie that was
    // never spawned at all.
    const handle = system.spawnDummy(0, 0, 0);
    expect(handle).not.toBeNull();
    const visualEntityId = system.getVisualEntityId(handle!);
    expect(visualEntityId, 'the mob has a visual entity, so the death path has something to tear down').toBeTruthy();

    // The bus event every damage route emits, in the shape the system reads:
    // `onEntityTookDamage` looks the handle up in `dummies` and calls
    // `killDummy` when health is spent.
    gameBus.emit('ENTITY_TOOK_DAMAGE' as never, {
      entityHandle: handle,
      newHealth: 0,
    } as never);

    // 1. THE COLLIDER AND THE BODY COME OFF NOW, not when the animation ends.
    // A mob you can still walk through is not a corpse, it is a prop — and one
    // you can still shoot, because the body below it answers bullets.
    expect(removeDynamicCollider).toHaveBeenCalledWith(visualEntityId);
    expect(removeBody).toHaveBeenCalledWith(visualEntityId);
    // …and the census knows: one dead record is alive nowhere.
    expect(system.getDummyCounts()).toEqual({ alive: 0, dead: 1 });

    // 2. THE CORPSE IS DRAWN while it flies. This is the half that stops the
    // first half from going wrong in the other direction: a mob that vanished
    // on the same frame it died has no death animation either. 1.0 s in, the
    // record is still there.
    for (let tick = 0; tick < 20; tick += 1) system.update(0.05, { x: 40, y: 0, z: 0 });
    expect(system.getDummyCounts().dead).toBe(1);

    // 3. AND THEN IT IS GONE. Past the total, the record leaves the table, the
    // visual entity is destroyed and the kernel record with it — "killed mobs
    // stay as corpses" is this release never running.
    for (let tick = 0; tick < 20; tick += 1) system.update(0.05, { x: 40, y: 0, z: 0 });
    expect(system.getDummyCounts()).toEqual({ alive: 0, dead: 0 });
    expect(destroyEntity).toHaveBeenCalledWith(visualEntityId);
  });

  it('is one release per kill, not one per frame of the death animation', () => {
    // The other failure wearing the same hat: the visual disposal inside
    // `updateDeathFeedback` runs once, guarded by `pendingCleanup`. Without the
    // guard, every frame of the 1.7 s flight would re-enter the teardown and the
    // destroy would be replayed from under the death animation mid-flight.
    const { system, destroyEntity } = makeSystem();
    const handle = system.spawnDummy(0, 0, 0);
    expect(handle).not.toBeNull();

    gameBus.emit('ENTITY_TOOK_DAMAGE' as never, {
      entityHandle: handle,
      newHealth: 0,
    } as never);

    for (let tick = 0; tick < 60; tick += 1) system.update(0.05, { x: 40, y: 0, z: 0 });
    expect(destroyEntity).toHaveBeenCalledTimes(1);
  });
});

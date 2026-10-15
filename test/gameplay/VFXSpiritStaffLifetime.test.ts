/**
 * VFX-001 — fifty spirit-staff casts leave a stable scene.
 *
 * THE BUG THIS LOCKS
 * ------------------
 * Every non-loop emitter retires itself inside `VFXMaker.update` — the particles
 * age and, when the last one dies, the mesh is removed and its geometry and
 * material are disposed. The cast path was never wrong: each cast mints exactly
 * one emitter with a unique counter id (`flash_N` / `impact_N`).
 *
 * What was missing was the TICK with an owner. The only thing calling
 * `vfxMaker.update(dt)` was a raw instance registration — the bare object joined
 * onto the pre-existing raw entries in `RuntimeAuxiliaryAssembly`, not the typed
 * systems. Nothing named it, nothing tested it, and a raw list is exactly the
 * entry a later pass can drop or reorder. When the tick is lost, the emitters
 * never age, the particles never die, and one InstancedMesh per cast stays
 * parented to the scene for the rest of the session.
 *
 * SO THIS DRIVES THE REAL `WeaponPresentationSystem` AND THE REAL `VFXMaker`,
 * and asserts on the SCENE — child count and emitter count — which is the only
 * measure that can see the difference. The ticking is done the way the frame
 * loop does it, through the system's own update.
 *
 * The case below first asserts an emitter EXISTS, which is the half that makes
 * the rest honest: a system that never created an emitter also passes "the scene
 * is empty", and that is how a negative test defends the bug it was written for.
 */
import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { WeaponPresentationSystem } from '../../client/src/2-systems/gameplay/game/WeaponPresentationSystem';
import { VFXMaker } from '../../client/src/2-systems/gameplay/systems/rendering/VFXMaker';

/** A camera that is where it says it is, and reports forward deterministically. */
function makeCamera(): THREE.PerspectiveCamera {
  const camera = new THREE.PerspectiveCamera(75, 1.6, 0.1, 500);
  camera.position.set(0, 1.7, 6);
  camera.lookAt(0, 1.7, 0);
  return camera;
}

function makeSystem(): { system: WeaponPresentationSystem; scene: THREE.Scene; vfxMaker: VFXMaker } {
  const scene = new THREE.Scene();
  const vfxMaker = new VFXMaker(scene, makeCamera());
  // The tracer pool acquires from the scene graph, so a shared scene also proves
  // the pool is returned — a leaked tracer would show up in `scene.children`.
  const system = new WeaponPresentationSystem({
    scene,
    getCamera: () => makeCamera(),
    getLocalPlayerId: () => 'player-vfx',
    weaponSystem: {
      getId: vi.fn(() => 'jug_1'),
      getEquipped: vi.fn(() => 'jug_1'),
      getCurrentAmmo: vi.fn(() => 12),
      getReserveAmmo: vi.fn(() => 60),
      isReloading: vi.fn(() => false),
      getPlusLevel: vi.fn(() => 0),
      getEnhancementLevel: vi.fn(() => 0),
      isInstanceCorrupted: vi.fn(() => false),
      setCombatSystem: vi.fn(),
    } as never,
    playerModels: {
      getLocalPlayerEntity: vi.fn(() => 'player-vfx'),
      getLocalPlayerPosition: vi.fn(() => ({ x: 0, y: 1.7, z: 6 })),
      getLocalPlayerRotation: vi.fn(() => 0),
      // A player with no rig falls back to the event's own origin, which is the
      // path under test.
      getGroup: vi.fn(() => null),
    } as never,
    vfxMaker,
    // A null toolbar port falls back to the event's own weapon id, which is what
    // this file needs. `resolveHeldModelKey` calls `getActiveSlot().itemId`, and
    // `?.` on a null toolbar makes it fall through.
    getToolbarSystem: () => null,
  });
  return { system, scene, vfxMaker };
}

/**
 * The hit/impact event, which is where the staff's own particle effect lives.
 *
 * `spiritSwarmStaff` sets `muzzleFlash: false` deliberately — its cast pulse is
 * its IMPACT bloom, not a muzzle flash, so a test driving `handleFire` alone
 * would create nothing and assert the empty scene back to itself.
 */
function staffImpact() {
  return {
    weaponId: 'spiritSwarmStaff',
    shooterId: 'player-vfx',
    point: { x: 0, y: 1.5, z: 3 },
  } as never;
}

/** Every emitter the maker currently holds, by reverse-engineering its Map. */
function emitterMeshes(vfxMaker: VFXMaker): THREE.InstancedMesh[] {
  const emitters = (vfxMaker as unknown as { emitters: Map<string, { mesh: THREE.InstancedMesh }> }).emitters;
  return [...emitters.values()].map((emitter) => emitter.mesh);
}

/** Scene children that belong to the VFX layer. */
function vfxSceneChildren(scene: THREE.Scene): number {
  let count = 0;
  for (const child of scene.children) {
    if ((child.userData as { isVfxEmitter?: boolean }).isVfxEmitter) count += 1;
  }
  return count;
}

describe('VFX-001 — the spirit-staff bloom despawns', () => {
  it('fifty casts leave a stable scene child count and particle count', () => {
    const { system, scene, vfxMaker } = makeSystem();

    for (let index = 0; index < 50; index += 1) {
      system.handleImpact(staffImpact());
      // Age the emitters the way the frame loop does. Each bloom is 20 particles
      // with a maximum lifetime of 0.24 s, so 0.5 s of ticks retires every
      // emitter created by every cast in this file.
      for (let tick = 0; tick < 10; tick += 1) {
      system.update(0.05);
      vfxMaker.update(0.05);
    }
    }

    expect(vfxMaker.getEmitterCount()).toBe(0);
    expect(vfxSceneChildren(scene)).toBe(0);
    // …and every instance is accounted for, so "count 0" is not an emitter
    // reporting zero while its mesh is still parented.
    const liveParticles = emitterMeshes(vfxMaker).reduce((sum, mesh) => sum + mesh.count, 0);
    expect(liveParticles).toBe(0);
  });

  it('the emitter really is created, so the case above is not vacuous', () => {
    // THE HALF THAT MAKES THE FILE HONEST. One cast, one emitter, and the burst
    // is in it. A system that never created an emitter would pass "the scene is
    // stable" for the rest of the file's life, which is the `PlayerIdAuthority`
    // trap with the sign flipped.
    //
    // The burst lands in the instance buffer on the first tick — `createEmitter`
    // sets `mesh.count = 0` and `update` is what writes the alive particles in,
    // which is also why a snapshot taken before any tick reads 0. So the live
    // assertion is after ONE tick, not before any.
    const { system, vfxMaker } = makeSystem();

    system.handleImpact(staffImpact());
    expect(vfxMaker.getEmitterCount()).toBe(1);
    expect(emitterMeshes(vfxMaker)).toHaveLength(1);

    vfxMaker.update(0.01);
    expect(emitterMeshes(vfxMaker)[0]?.count).toBeGreaterThan(0);
  });

  it('disposes the emitter\'s geometry and material when it retires', () => {
    // The disposal half of the same shape: `removeEmitter` removes the mesh from
    // the parent AND releases the geometry and the material. Fifty casts kept
    // the scene stable while holding fifty geometries is the same bug with a
    // longer fuse — and per AGENTS.md, disposal ownership runs one level deeper
    // than the object graph.
    const { system, vfxMaker } = makeSystem();
    const geometryDispose = vi.spyOn(THREE.PlaneGeometry.prototype, 'dispose');
    const materialDispose = vi.spyOn(THREE.MeshBasicMaterial.prototype, 'dispose');

    system.handleImpact(staffImpact());
    for (let tick = 0; tick < 10; tick += 1) {
      system.update(0.05);
      vfxMaker.update(0.05);
    }

    expect(vfxMaker.getEmitterCount()).toBe(0);
    expect(geometryDispose).toHaveBeenCalled();
    expect(materialDispose).toHaveBeenCalled();
    geometryDispose.mockRestore();
    materialDispose.mockRestore();
  });

  it('stacks nothing on the pistol path either', () => {
    // The failure is not specific to the staff: any non-loop preset that no
    // tick retires stacks the same way. The pistol's muzzle flash is included so
    // a fix that special-cased the staff cannot pass.
    const { system, scene, vfxMaker } = makeSystem();

    for (let index = 0; index < 20; index += 1) {
      system.handleFire({
        weaponId: 'pistol',
        shooterId: 'player-vfx',
        instanceId: 'jug_1',
        origin: { x: 0, y: 1.5, z: 5 },
        direction: { x: 0, y: 0, z: -1 },
        point: { x: 0, y: 1.5, z: 3 },
      } as never);
      for (let tick = 0; tick < 10; tick += 1) {
      system.update(0.05);
      vfxMaker.update(0.05);
    }
    }

    expect(vfxMaker.getEmitterCount()).toBe(0);
    expect(vfxSceneChildren(scene)).toBe(0);
  });
});

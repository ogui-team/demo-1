/**
 * The interpolation port — what `SimulationKernel` used to lie about.
 *
 * The kernel held `interpolationSystem = { interpolate: () => {} }`: an object
 * whose only method was a name no caller invokes, while the one caller that
 * reached for it (`EntityRenderer.update()`) called `.update()`. So the field
 * asserted an integration that did not exist, in a shape that would have thrown
 * on contact.
 *
 * Two things are pinned here, and the second matters more than the first:
 *
 *  1. The kernel no longer carries the field. A removed capability gets an
 *     assertion that it is GONE — see AGENTS.md §3 on tests that can only fail
 *     if what they name can change.
 *  2. The port on the consumer actually WORKS. A port nobody has ever satisfied
 *     is a placeholder wearing an interface, which is the same defect one layer
 *     down. So the test drives `update()` and reads the resulting mesh position,
 *     not just the fact that a setter exists.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { EntityRenderer } from '@engine/render/EntityRenderer';
import { SimulationKernel } from '@engine/core/kernel/SimulationKernel';
import type { EntityHandle } from '@engine/core/kernel/types';

// The module reads `Engine.random.next()` once per `update()` to decide whether
// to log. It is a global attached at runtime by `Engine.ts`; the test supplies the
// one method it touches rather than booting the engine.
beforeEach(() => {
  (globalThis as any).Engine = { random: { next: () => 1 }, time: { now: () => 0 } };
});

const HANDLE = { slot: 1, generation: 0 } as unknown as EntityHandle;

function makeEntityManager() {
  return {
    onEntityCreated: () => () => {},
    onEntityDestroyed: () => () => {},
    onEntityUpdated: () => () => {},
    getEntities: () => [],
    addEntity: () => {},
    removeEntity: () => {},
    updateEntity: () => {},
  } as any;
}

/** Two kernel positions, deliberately far from the interpolated values below. */
const RAW_POSITIONS = new Float32Array([1, 2, 3, 4, 5, 6]);
const INTERPOLATED_POSITIONS = new Float32Array([90, 80, 70, 40, 50, 60]);

function makeRenderer() {
  const scene = new THREE.Scene();
  const renderer = new EntityRenderer(makeEntityManager(), scene, undefined, false);

  const mesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
  mesh.userData.isFallbackMesh = true;
  // The mesh table is private and has no public "register a fallback mesh" entry
  // point, so the test places one directly. That is a reach into internals, and
  // it is deliberate: `update()` reads this table and nothing else, so this is
  // the only way to observe the buffer it chose.
  (renderer as any).meshMap.set(HANDLE, mesh);

  renderer.setKernel({
    positions: { getReadBuffer: () => RAW_POSITIONS },
    entities: { activeCount: 2, getDenseIndex: () => 0 },
  } as any);

  return { renderer, mesh };
}

describe('EntityRenderer interpolation port', () => {
  it('reads the kernel read buffer when no interpolator is injected', () => {
    const { renderer, mesh } = makeRenderer();
    renderer.update();
    expect(mesh.position.x).toBe(1);
    expect(mesh.position.y).toBe(2);
    expect(mesh.position.z).toBe(3);
  });

  it('uses the injected interpolator\'s buffer when one is supplied', () => {
    // The assertion that makes this a port rather than a placeholder: the
    // numbers on the mesh come from the injected object, so satisfying it
    // observably changes rendering.
    const { renderer, mesh } = makeRenderer();
    renderer.setInterpolationSystem({ update: () => INTERPOLATED_POSITIONS });
    renderer.update();
    expect(mesh.position.x).toBe(90);
    expect(mesh.position.y).toBe(80);
    expect(mesh.position.z).toBe(70);
  });

  it('calls the interpolator with the kernel\'s active count', () => {
    const { renderer } = makeRenderer();
    const update = vi.fn(() => INTERPOLATED_POSITIONS);
    renderer.setInterpolationSystem({ update });
    renderer.update();
    expect(update).toHaveBeenCalledWith(2);
  });

  it('returns to raw positions when the interpolator is withdrawn', () => {
    // Otherwise `null` would be a one-way door: the only way back to the correct
    // rendering would be a new renderer.
    const { renderer, mesh } = makeRenderer();
    renderer.setInterpolationSystem({ update: () => INTERPOLATED_POSITIONS });
    renderer.update();
    renderer.setInterpolationSystem(null);
    renderer.update();
    expect(mesh.position.x).toBe(1);
  });
});

describe('SimulationKernel no longer owns a rendering concern', () => {
  it('has no interpolationSystem field at all', () => {
    // The removed capability, asserted as gone. A test that merely checked the
    // renderer would pass again the moment someone re-added the fake object.
    const kernel = new SimulationKernel({ maxEntities: 8, commandCapacity: 16 });
    expect('interpolationSystem' in kernel).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(SimulationKernel.prototype, 'interpolationSystem')).toBe(false);
  });

  it('leaves tickManager intact, so removing the field cost nothing', () => {
    const kernel = new SimulationKernel({ maxEntities: 8, commandCapacity: 16 });
    expect(kernel.tickManager).toBeDefined();
  });
});
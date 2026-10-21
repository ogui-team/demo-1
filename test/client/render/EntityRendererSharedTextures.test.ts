/**
 * The per-entity CanvasTexture leak.
 *
 * THE DEFECT
 * ----------
 * `createCheckerTexture` and `createPrototypeGridTexture` built a BRAND NEW
 * `THREE.CanvasTexture` for every entity that asked for one. Two hundred
 * cycled entities meant two hundred 128×128 canvas textures, each with its
 * own GPU upload: the same twelve hundred pixels, copied two hundred times,
 * re-uploaded every time a mob was recycled. Nothing was unreachable, so
 * nothing "leaked" in the sense a garbage collector would notice — the cost
 * was in the COUNT, and it scaled with the population rather than with the
 * number of distinct appearances.
 *
 * HOW THIS IS MEASURED
 * --------------------
 * Two ways, because one way is not enough:
 *
 *  1. A COUNT: how many canvases were created, and how many distinct texture
 *     objects do the two hundred entities sample. This is machine-independent
 *     and it is the primary assertion.
 *
 *  2. A HEAP measurement, taken as the MINIMUM of SEVERAL samples. A single
 *     `heapUsed` reading is a measurement of the MACHINE, not of the code:
 *     noise, a background allocation, or a GC that has not run yet can only
 *     make the number LARGER. Taking the minimum of repeated samples of the
 *     same state filters that noise out, and the minimum is the closest
 *     estimate of what the code actually retains.
 *
 * THE CACHE IS STATIC, SO EVERY TEST USES ITS OWN APPEARANCE
 * ----------------------------------------------------------
 * The shared texture cache is a class-level map, which is the point of it —
 * and which means a test that reuses another test's appearance would find
 * the texture already built and would measure nothing. Every test below
 * therefore names a colour nobody else uses.
 *
 * DISPOSAL OWNERSHIP
 * ------------------
 * Whoever creates a GPU resource owns its `dispose()`. The cache creates these
 * textures, so the CACHE disposes them — and the per-entity teardown must
 * NOT, because every other entity drawing the same checkerboard samples the
 * same texture object. Disposing it per entity would delete the texture out
 * from under all of them: a black or magenta square on every other mob, long
 * after the entity that "caused" it is gone.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { EntityRenderer } from '@engine/render/EntityRenderer';

// ─── A canvas that actually allocates pixels ─────────────────────────────────
//
// The memory measurement only means something if the canvas holds real bytes.
// A stub that stores nothing would make the heap test pass against the bug.

interface FakeCanvas {
  width: number;
  height: number;
  pixels: Uint8Array | null;
  getContext: (type: string) => unknown;
}

let canvasCreations = 0;

function makeFakeCanvas(): FakeCanvas {
  const canvas: FakeCanvas = {
    width: 0,
    height: 0,
    pixels: null,
    getContext: () => ({
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 0,
      fillRect: () => {},
      beginPath: () => {},
      moveTo: () => {},
      lineTo: () => {},
      stroke: () => {},
    }),
  };
  let width = 0;
  let height = 0;
  Object.defineProperty(canvas, 'width', {
    get: () => width,
    set: (value: number) => {
      width = value;
      canvas.pixels = new Uint8Array(width * height * 4);
    },
  });
  Object.defineProperty(canvas, 'height', {
    get: () => height,
    set: (value: number) => {
      height = value;
      canvas.pixels = new Uint8Array(width * height * 4);
    },
  });
  return canvas;
}

function installFakeCanvas(): void {
  canvasCreations = 0;
  vi.stubGlobal('document', {
    createElement: (tag: string) => {
      if (tag !== 'canvas') return {};
      canvasCreations += 1;
      return makeFakeCanvas();
    },
  });
}

// ─── The entity/renderer harness ─────────────────────────────────────────────

function makeEntityManager() {
  const created: Array<(entity: unknown) => void> = [];
  const destroyed: Array<(entity: unknown) => void> = [];
  const manager = {
    onEntityCreated: (callback: (entity: unknown) => void) => {
      created.push(callback);
      return () => {};
    },
    onEntityDestroyed: (callback: (entity: unknown) => void) => {
      destroyed.push(callback);
      return () => {};
    },
    onEntityUpdated: () => () => {},
    getEntities: () => [],
    getEntity: () => undefined,
  } as any;
  return {
    manager,
    spawn: (entity: unknown) => created.forEach((callback) => callback(entity)),
    kill: (entity: unknown) => destroyed.forEach((callback) => callback(entity)),
  };
}

function makeEntity(id: string, colorA: string) {
  const renderData = {
    meshType: 'box',
    color: 0xffffff,
    texture: {
      type: 'checkerboard',
      size: 128,
      colorA,
      colorB: '#999999',
      repeat: { x: 64, y: 64 },
    },
  };
  return {
    id,
    type: 'Prop',
    hasComponent: () => false,
    getComponent: (name: string) => (name === 'render' ? { data: renderData } : undefined),
    getTransform: () => ({
      position: { x: 0, y: 0, z: 0 },
      rotation: { x: 0, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
    }),
  } as any;
}

function makeRenderer() {
  const scene = new THREE.Scene();
  const entityManager = makeEntityManager();
  // The third slot is the ENTITY ROOT (a `THREE.Group`), and the fourth is
  // the logging flag. A `false` in the third slot is the exact mistake the
  // constructor's own docblock warns about — "a boolean in the third slot
  // becomes the scene" — and the constructor tolerates it, so the mistake is
  // invisible until something else breaks. The flag goes in its own slot.
  const renderer = new EntityRenderer(entityManager.manager, scene, undefined, false);
  return { renderer, scene, ...entityManager };
}

/** The texture each entity's material samples. */
function textureOf(renderer: EntityRenderer, entityId: string): THREE.Texture | null {
  const mesh = (renderer as any).meshMap.get(entityId) as THREE.Object3D | undefined;
  if (!mesh) return null;
  let found: THREE.Texture | null = null;
  mesh.traverse((object) => {
    if (!(object instanceof THREE.Mesh)) return;
    const material = object.material as THREE.Material;
    const map = (material as unknown as { map?: THREE.Texture }).map;
    if (map) found = map;
  });
  return found;
}

const ENTITY_COUNT = 200;

beforeEach(() => {
  installFakeCanvas();
  (globalThis as any).Engine = { random: { next: () => 1 }, time: { now: () => 0 } };
});

describe('the per-entity CanvasTexture leak', () => {
  it('creates ONE canvas for two hundred entities that look the same', () => {
    const { renderer, spawn } = makeRenderer();
    const before = EntityRenderer.sharedTextureCount;

    for (let index = 0; index < ENTITY_COUNT; index++) {
      spawn(makeEntity(`leak-${index}`, '#1a1a1a'));
    }

    // The COUNT. Two hundred entities, one appearance, so the appearance must
    // be built once. Before the fix this was 200.
    expect(canvasCreations).toBe(1);
    expect(EntityRenderer.sharedTextureCount).toBe(before + 1);
  });

  it('makes every entity sample the SAME texture object', () => {
    const { renderer, spawn } = makeRenderer();

    for (let index = 0; index < ENTITY_COUNT; index++) {
      spawn(makeEntity(`same-${index}`, '#2b2b2b'));
    }

    const first = textureOf(renderer, 'same-0');
    expect(first).not.toBeNull();
    for (let index = 1; index < ENTITY_COUNT; index++) {
      expect(textureOf(renderer, `same-${index}`)).toBe(first);
    }
  });

  it('still builds a SEPARATE texture for a genuinely different appearance', () => {
    const { renderer, spawn } = makeRenderer();
    spawn(makeEntity('look-a', '#3c3c3c'));
    spawn(makeEntity('look-b', '#4d4d4d'));

    const first = textureOf(renderer, 'look-a');
    const second = textureOf(renderer, 'look-b');
    expect(first).not.toBeNull();
    expect(second).not.toBeNull();
    // Two appearances, two textures. Sharing them would be the "one owner
    // stamps its answer onto everybody else" shape in reverse.
    expect(first).not.toBe(second);
    expect(canvasCreations).toBe(2);
  });
});

describe('the shared texture is not disposed per entity', () => {
  it('survives one entity being removed', () => {
    const { renderer, spawn, kill } = makeRenderer();
    spawn(makeEntity('owner-0', '#5e5e5e'));
    spawn(makeEntity('owner-1', '#5e5e5e'));

    const shared = textureOf(renderer, 'owner-0');
    expect(shared).not.toBeNull();
    const disposeSpy = vi.spyOn(shared!, 'dispose');

    kill(makeEntity('owner-0', '#5e5e5e'));

    // The other entity is still drawing with that texture. Disposing it here
    // would leave it sampling a deleted texture.
    expect(disposeSpy).not.toHaveBeenCalled();
    expect(textureOf(renderer, 'owner-1')).toBe(shared);
  });

  it('is disposed by the owner — the renderer — when it goes away', () => {
    const { renderer, spawn } = makeRenderer();
    spawn(makeEntity('last-0', '#6f6f6f'));

    const shared = textureOf(renderer, 'last-0');
    expect(shared).not.toBeNull();
    const disposeSpy = vi.spyOn(shared!, 'dispose');

    renderer.destroy();

    expect(disposeSpy).toHaveBeenCalled();
  });
});

describe('the memory the leak actually costs', () => {
  it('retains one texture worth of pixels, not two hundred', () => {
    const gc = (globalThis as { gc?: () => void }).gc;
    if (typeof gc !== 'function') {
      // The count assertions above do not depend on a heap, and they are the
      // primary evidence. The heap measurement is skipped, not failed: it
      // needs `--expose-gc`, which the vitest config provides but a bare
      // `node` run does not.
      console.warn('[EntityRendererSharedTextures] globalThis.gc is unavailable; the heap measurement is skipped.');
      return;
    }

    const { renderer, spawn } = makeRenderer();

    gc();
    const baseline = process.memoryUsage().arrayBuffers;

    for (let index = 0; index < ENTITY_COUNT; index++) {
      spawn(makeEntity(`mem-${index}`, '#7a7a7a'));
    }

    // SEVERAL samples of the SAME state, and the MINIMUM of them. Noise can
    // only ADD allocations, so the smallest reading is the closest estimate
    // of what the code retains; a single reading against a hard floor passes
    // alone and fails in a parallel run.
    //
    // `arrayBuffers`, NOT `heapUsed`: a canvas's pixels are a typed array's
    // backing store, and V8 keeps those OUTSIDE the JavaScript heap. Reading
    // `heapUsed` here would have measured the objects that POINT at the
    // pixels — a few hundred bytes each — and the leak would have been
    // invisible to it. The bytes that cost VRAM are the ones the browser
    // allocates for the texture, so those are the ones to measure.
    const samples: number[] = [];
    for (let sample = 0; sample < 5; sample++) {
      gc();
      samples.push(process.memoryUsage().arrayBuffers - baseline);
    }
    const retained = Math.min(...samples);

    // 128×128×4 bytes is 64 KiB per texture. Two hundred of them is 12.5 MiB;
    // one is 64 KiB. The floor sits between the two, with room for the two
    // hundred meshes' own geometry buffers.
    const FLOOR_BYTES = 6 * 1024 * 1024;
    expect(retained).toBeLessThan(FLOOR_BYTES);
    expect(renderer).toBeDefined();
  });
});

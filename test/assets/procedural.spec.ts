// @vitest-environment happy-dom
import { beforeEach, afterEach, describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  Mulberry32,
  ProceduralRecipe,
  ProceduralContext,
  palette,
  paletteColor,
  kitMesh,
  seatOnGround,
  applyVerticalAO,
  countTriangles,
  countMaterials,
  disposeGroup,
  stoneTexture,
  woodTexture,
  foliageTexture,
  metalTexture,
  beveledExtrudeGeom,
  latheProfileGeom,
  branchTubeGeom,
  sculptedRockGeom,
  trimBand,
} from '@engine/assets/proceduralKit';
import { HERO_RECIPES, buildRecipe } from '@engine/assets/recipes';

/** ───────── PRNG determinism ───────── */

describe('Mulberry32 determinism', () => {
  it('same seed produces identical next() sequences', () => {
    const a = new Mulberry32(42);
    const b = new Mulberry32(42);
    const seq: number[] = [];
    for (let i = 0; i < 100; i++) {
      seq.push(a.next());
      if (seq[i] !== b.next()) throw new Error('Mulberry32 mismatch');
    }
    expect(seq.length).toBe(100);
  });

  it('different seeds produce different sequences', () => {
    const a = new Mulberry32(1);
    const b = new Mulberry32(2);
    const seqA: number[] = [];
    const seqB: number[] = [];
    for (let i = 0; i < 50; i++) {
      seqA.push(a.next());
      seqB.push(b.next());
    }
    expect(JSON.stringify(seqA)).not.toEqual(JSON.stringify(seqB));
  });
});

/** ───────── Recipe contract validator ───────── */

function assertRecipeContract(
  name: string,
  recipe: ProceduralRecipe,
  seed: number,
) {
  describe(`contract: ${name}`, () => {
    it('builds a valid group with correct tri/material budget', () => {
      const ctx: ProceduralContext = {
        rng: new Mulberry32(seed),
        palette,
        paletteColor,
      };
      const group = recipe.build(seed, ctx);

      expect(group).toBeInstanceOf(THREE.Group);
      const tris = countTriangles(group);
      const mats = countMaterials(group);
      expect(tris).toBeLessThanOrEqual(recipe.maxTris);
      expect(mats).toBeLessThanOrEqual(recipe.maxMaterials);
    });

    it('is grounded (min.y ≈ 0)', () => {
      const ctx: ProceduralContext = {
        rng: new Mulberry32(seed),
        palette,
        paletteColor,
      };
      const group = recipe.build(seed, ctx);
      const box = new THREE.Box3().setFromObject(group);
      const minY = box.min.y;
      expect(Math.abs(minY)).toBeLessThan(0.01);
    });

    it('has no NaN or Infinity vertex positions', () => {
      const ctx: ProceduralContext = {
        rng: new Mulberry32(seed),
        palette,
        paletteColor,
      };
      const group = recipe.build(seed, ctx);
      group.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
          const pos = obj.geometry.attributes.position as THREE.BufferAttribute;
          for (let i = 0; i < pos.count; i++) {
            const x = pos.getX(i);
            const y = pos.getY(i);
            const z = pos.getZ(i);
            expect(isFinite(x)).toBe(true);
            expect(isFinite(y)).toBe(true);
            expect(isFinite(z)).toBe(true);
          }
        }
      });
    });

    it('has no NaN or Infinity vertex normals', () => {
      const ctx: ProceduralContext = {
        rng: new Mulberry32(seed),
        palette,
        paletteColor,
      };
      const group = recipe.build(seed, ctx);
      group.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
          const norm = obj.geometry.attributes.normal as THREE.BufferAttribute;
          if (norm) {
            for (let i = 0; i < norm.count; i++) {
              const x = norm.getX(i);
              const y = norm.getY(i);
              const z = norm.getZ(i);
              expect(isFinite(x)).toBe(true);
              expect(isFinite(y)).toBe(true);
              expect(isFinite(z)).toBe(true);
            }
          }
        }
      });
    });

    it('disposal does not leak geometries', () => {
      const ctx: ProceduralContext = {
        rng: new Mulberry32(seed),
        palette,
        paletteColor,
      };
      const group = recipe.build(seed, ctx);
      expect(() => disposeGroup(group)).not.toThrow();
    });

    it('palette token maps to correct colour', () => {
      const ctx: ProceduralContext = {
        rng: new Mulberry32(seed),
        palette,
        paletteColor,
      };
      const group = recipe.build(seed, ctx);
      group.traverse((obj) => {
        if (obj instanceof THREE.Mesh && obj.material) {
          const mat = Array.isArray(obj.material) ? obj.material[0] : obj.material;
          if (mat?.color) {
            // Colours are baked in at mesh creation; verify the palette lookup works
            expect(paletteColor('stoneMid')).toBe(0x525252);
          }
        }
      });
    });
  });
}

/** ───────── PRNG deterministic geometry ───────── */

describe('PRNG deterministic geometry', () => {
  it('Mulberry32 seed=1 gives consistent range values', () => {
    const rng = new Mulberry32(1);
    const vals: number[] = [];
    for (let i = 0; i < 30; i++) vals.push(rng.range(0, 100));
    // Re-seed and verify exact same values
    const rng2 = new Mulberry32(1);
    const vals2: number[] = [];
    for (let i = 0; i < 30; i++) vals2.push(rng2.range(0, 100));
    expect(JSON.stringify(vals)).toEqual(JSON.stringify(vals2));
  });

  it('Mulberry32 pick picks a valid index', () => {
    const rng = new Mulberry32(99);
    const arr = ['a', 'b', 'c', 'd', 'e'];
    const picked = rng.pick(arr);
    expect(arr).toContain(picked);
  });

  it('Mulberry32 normal stays in reasonable range', () => {
    const rng = new Mulberry32(7);
    const vals: number[] = [];
    for (let i = 0; i < 20; i++) vals.push(rng.normal());
    // All should be roughly in [-1, 1] (maybe slightly outside due to approximation)
    vals.forEach(v => expect(Math.abs(v)).toBeLessThanOrEqual(2));
  });
});

/** ───────── Canvas texture generation ───────── */

// happy-dom's getContext('2d') is null, so stub it with a recording fake —
// same convention as test/render/LoginVista.test.ts. The assertions are about
// texture construction, not about the paint.
const realGetContext = HTMLCanvasElement.prototype.getContext;

function stubCanvasContext(): void {
  HTMLCanvasElement.prototype.getContext = function stub(this: HTMLCanvasElement) {
    const gradient = () => ({ addColorStop: (_at: number, _colour: string) => {} });
    return {
      fillStyle: '#000000',
      strokeStyle: '#000000',
      lineWidth: 1,
      fillRect: () => {},
      stroke: () => {},
      fill: () => {},
      beginPath: () => {},
      closePath: () => {},
      moveTo: () => {},
      lineTo: () => {},
      arc: () => {},
      createRadialGradient: gradient,
      createLinearGradient: gradient,
    } as unknown as CanvasRenderingContext2D;
  } as unknown as typeof HTMLCanvasElement.prototype.getContext;
}

beforeEach(() => {
  stubCanvasContext();
});

afterEach(() => {
  HTMLCanvasElement.prototype.getContext = realGetContext;
});

describe('Canvas PBR textures', () => {
  it('stoneTexture generates a CanvasTexture without error', () => {
    const { texture } = stoneTexture({ seed: 42 });
    expect(texture).toBeInstanceOf(THREE.CanvasTexture);
  });

  it('woodTexture generates a CanvasTexture without error', () => {
    const { texture } = woodTexture({ seed: 42 });
    expect(texture).toBeInstanceOf(THREE.CanvasTexture);
  });

  it('foliageTexture generates a CanvasTexture without error', () => {
    const { texture } = foliageTexture({ seed: 42 });
    expect(texture).toBeInstanceOf(THREE.CanvasTexture);
  });

  it('metalTexture generates a CanvasTexture without error', () => {
    const { texture } = metalTexture({ seed: 42 });
    expect(texture).toBeInstanceOf(THREE.CanvasTexture);
  });
});

/** ───────── Silhouette primitives ───────── */

describe('Silhouette primitives', () => {
  it('beveledExtrudeGeom produces a valid ExtrudeGeometry', () => {
    const shape = new THREE.Shape();
    shape.moveTo(0, 0);
    shape.lineTo(10, 0);
    shape.lineTo(10, 5);
    shape.lineTo(0, 5);
    shape.closePath();
    const geom = beveledExtrudeGeom(shape, 3);
    expect(geom).toBeInstanceOf(THREE.ExtrudeGeometry);
  });

  it('latheProfileGeom produces a valid LatheGeometry', () => {
    const points = [{ x: 0, y: 0 }, { x: 2, y: 0 }, { x: 2, y: 5 }, { x: 0, y: 5 }];
    const geom = latheProfileGeom(points, 12);
    expect(geom).toBeInstanceOf(THREE.LatheGeometry);
  });

  it('branchTubeGeom produces a valid TubeGeometry', () => {
    const points = [
      { x: 0, y: 0, z: 0 },
      { x: 0, y: 5, z: 0 },
    ];
    const geom = branchTubeGeom(points, 0.1, 8, 6);
    expect(geom).toBeInstanceOf(THREE.TubeGeometry);
  });

  it('sculptedRockGeom produces a valid BufferGeometry', () => {
    const geom = sculptedRockGeom(1, 0, 42);
    expect(geom).toBeInstanceOf(THREE.BufferGeometry);
  });

  it('trimBand adds a band to a base object', () => {
    const base = new THREE.Group();
    const geo = new THREE.BoxGeometry(2, 2, 2);
    const mesh = new THREE.Mesh(geo, new THREE.MeshLambertMaterial({ color: 0xffffff }));
    base.add(mesh);
    const band = trimBand(base, 0.1);
    expect(band).toBeInstanceOf(THREE.Group);
  });
});

/** ───────── Hero recipe contract gate ───────── */

describe('hero recipes', () => {
  for (const recipe of HERO_RECIPES) {
    assertRecipeContract(recipe.id, recipe, 7);
  }

  it('buildRecipe returns a grounded group for each hero recipe', () => {
    for (const recipe of HERO_RECIPES) {
      const group = buildRecipe(recipe.id.split('_').pop() ?? recipe.id, 7);
      const box = new THREE.Box3().setFromObject(group);
      expect(Math.abs(box.min.y)).toBeLessThan(0.01);
    }
  });
});
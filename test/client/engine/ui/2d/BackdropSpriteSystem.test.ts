// @vitest-environment happy-dom
//
// Covers the SVG backdrop generator and the BackdropSpriteSystem wiring.
// The SVG string is a pure function (no canvas). The system is tested with a
// pre-registered mock atlas plus a mocked generateBackdropAtlas, because
// happy-dom does not implement the 2D canvas context generateBackdropAtlas
// needs to rasterize into a texture — that rendering path is exercised in the
// browser, not here. What is locked in here: the SVG content, the registration
// decision, the background render pass, per-layer update and dispose.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';

vi.mock('@engine/render/2d/BackdropAtlasGenerator', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@engine/render/2d/BackdropAtlasGenerator')>();
  const sentinelAtlas = {
    id: 'backdrop_svg',
    texture: new THREE.Texture(),
    width: 2048,
    height: 768,
    frames: {
      backdrop: { id: 'backdrop', x: 0, y: 0, width: 2048, height: 768, anchorX: 0.5, anchorY: 0 },
    },
    image: null,
  };
  return {
    ...actual,
    generateBackdropAtlas: vi.fn(() => sentinelAtlas),
  };
});

import {
  buildBackdropScene,
  buildBackdropSVG,
  generateBackdropAtlas,
  resolveBackdropSunMoon,
  resolveBackdropVariant,
} from '@engine/render/2d/BackdropAtlasGenerator';
import {
  BackdropSpriteSystem,
  computeBackdropSpriteSize,
} from '@engine/gameplay/systems/2d/BackdropSpriteSystem';

function makeAtlasSystem(atlases: Map<string, unknown>) {
  return {
    getAtlas: (id: string) => atlases.get(id) ?? null,
    registerAtlas: vi.fn((atlas: { id: string }) => {
      atlases.set(atlas.id, atlas);
    }),
    noteUsage: vi.fn(),
  };
}

function makeContext(atlases: Map<string, unknown>) {
  const atlasSystem = makeAtlasSystem(atlases);
  const camera2D = {
    getBounds: () => ({ left: -100, right: 100, top: 50, bottom: -50 }),
    getWorldCamera: () => new THREE.OrthographicCamera(),
  };
  const ctx = {
    systems: { spriteAtlasSystem: atlasSystem, camera2DSystem: camera2D },
  } as unknown as Parameters<BackdropSpriteSystem['init']>[0];
  return { ctx, atlasSystem, camera2D };
}

function metricsOf(system: BackdropSpriteSystem): { layerCount: number } {
  return system.getDebugState().metrics as { layerCount: number };
}

const preregistered = () => {
  const atlases = new Map<string, unknown>();
  atlases.set('backdrop_svg', {
    id: 'backdrop_svg',
    texture: new THREE.Texture(),
    width: 2048,
    height: 768,
    frames: {
      backdrop: { id: 'backdrop', x: 0, y: 0, width: 2048, height: 768, anchorX: 0.5, anchorY: 0 },
    },
    image: null,
  });
  return atlases;
};

describe('buildBackdropSVG', () => {
  it('emits a full backdrop: sky gradient, three mountain ranges and a village silhouette', () => {
    const svg = buildBackdropSVG();
    expect(svg).toContain('<svg');
    expect(svg).toContain('linearGradient');
    expect(svg).toContain('#0f172a'); // default sky top
    // 3 mountain range polygons + 1 village polygon (the sky is a rect, not a polygon)
    expect(svg.match(/<polygon/g)?.length).toBe(4);
    // Village silhouette is the only #000000 fill (the gradient uses stop-color, not fill)
    expect(svg).toContain('fill="#000000"');
  });

  it('omits the village silhouette when includeVillage is false', () => {
    const svg = buildBackdropSVG({ includeVillage: false });
    expect(svg.match(/<polygon/g)?.length).toBe(3); // mountains only
    expect(svg).not.toContain('fill="#000000"');
  });

  it('uses a moon instead of a sun when requested', () => {
    const svg = buildBackdropSVG({ sunMoon: 'moon' });
    expect(svg).toContain('#e2e8f0'); // moon color
    expect(svg).not.toContain('#fbbf24'); // no sun
  });

  it('renders no sun/moon when sunMoon is none', () => {
    const svg = buildBackdropSVG({ sunMoon: 'none' });
    expect(svg).not.toContain('#fbbf24');
    expect(svg).not.toContain('#e2e8f0');
  });

  it('defaults to no sun/moon body', () => {
    const svg = buildBackdropSVG();
    expect(svg).not.toContain('#fbbf24');
    expect(svg).not.toContain('#e2e8f0');
  });

  it('resolves the body option, defaulting to none', () => {
    expect(resolveBackdropSunMoon({})).toBe('none');
    expect(resolveBackdropSunMoon({ sunMoon: 'moon' })).toBe('moon');
    expect(resolveBackdropSunMoon({ sunMoon: 'sun' })).toBe('sun');
  });
});

describe('backdrop variants', () => {
  it('defaults to the mountainous backdrop', () => {
    expect(resolveBackdropVariant({})).toBe('mountains');
    expect(resolveBackdropVariant({ variant: 'sea' })).toBe('sea');
    expect(resolveBackdropVariant({ variant: 'forest' })).toBe('forest');
    expect(resolveBackdropVariant({ variant: 'lowlands' })).toBe('lowlands');
  });

  it('mountains carries a dominant rear peak and a village silhouette by default', () => {
    const scene = buildBackdropScene({});
    expect(scene.shapes).toHaveLength(4); // 3 ranges + village
    const rear = scene.shapes[0];
    const peak = rear.points.find(([, y]) => y / scene.height < 0.3);
    expect(peak).toBeDefined();
    expect(scene.shapes.some((shape) => shape.fill === '#000000')).toBe(true);
  });

  it('mountains can omit the village silhouette', () => {
    const scene = buildBackdropScene({ includeVillage: false });
    expect(scene.shapes).toHaveLength(3);
    expect(scene.shapes.some((shape) => shape.fill === '#000000')).toBe(false);
  });

  it('sea paints a headland and three water bands', () => {
    const scene = buildBackdropScene({ variant: 'sea' });
    expect(scene.shapes).toHaveLength(4);
    const fills = scene.shapes.map((shape) => shape.fill);
    expect(fills).toContain('#123b52');
    expect(fills).toContain('#0d2a3d');
    expect(fills).toContain('#081b28');
    expect(fills).not.toContain('#000000');
  });

  it('forest paints layered conifer treelines plus a clearing', () => {
    const scene = buildBackdropScene({ variant: 'forest' });
    expect(scene.shapes).toHaveLength(4);
    const fills = scene.shapes.map((shape) => shape.fill);
    expect(fills).toContain('#14251a');
    expect(fills).toContain('#0e1a12');
    expect(fills).toContain('#081009');
  });

  it('lowlands paints rolling hills and two field bands', () => {
    const scene = buildBackdropScene({ variant: 'lowlands' });
    expect(scene.shapes).toHaveLength(5);
    const fills = scene.shapes.map((shape) => shape.fill);
    expect(fills).toContain('#4a5a3a');
    expect(fills).toContain('#5a5a3a');
    const luminance = (hex: string) => {
      const value = Number.parseInt(hex.slice(1), 16);
      const r = (value >> 16) & 255;
      const g = (value >> 8) & 255;
      const b = value & 255;
      return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
    };
    for (const fill of fills) expect(luminance(fill)).toBeGreaterThan(0.15);
    expect(luminance(scene.skyTop)).toBeGreaterThan(0.15);
    expect(luminance(scene.skyHorizon)).toBeGreaterThan(luminance(scene.skyTop));
  });

  it('emits the mountain peak in the SVG at the authored coordinate', () => {
    const svg = buildBackdropSVG();
    // 0.4 * 2048, 0.18 * 768 — the dominant rear summit.
    expect(svg).toContain('819.2,138.24');
  });

  it('gives every variant a distinct SVG document', () => {
    const variants = ['mountains', 'sea', 'forest', 'lowlands'] as const;
    const rendered = variants.map((variant) => buildBackdropSVG({ variant }));
    for (const variant of variants) {
      for (const other of variants) {
        if (variant === other) continue;
        expect(rendered[variants.indexOf(variant)]).not.toBe(rendered[variants.indexOf(other)]);
      }
    }
  });
});

describe('computeBackdropSpriteSize', () => {
  it('cover-fits a 2048x768 image (aspect 2.667) into a 42x24 view without letterboxing', () => {
    // 42/24 = 1.75 < 2.667, so height is the constraint and width grows.
    const size = computeBackdropSpriteSize(
      { left: -21, right: 21, top: 12, bottom: -12 },
      2048 / 768,
    );
    expect(size.height).toBeCloseTo(24, 5);
    expect(size.width).toBeCloseTo(24 * (2048 / 768), 5);
  });

  it('uses width when the view is wider than the image', () => {
    const size = computeBackdropSpriteSize(
      { left: -100, right: 100, top: 10, bottom: -10 },
      2048 / 768,
    );
    expect(size.width).toBeCloseTo(200, 5);
    expect(size.height).toBeCloseTo(200 / (2048 / 768), 5);
  });

  it('is symmetric and non-negative for a square view', () => {
    const size = computeBackdropSpriteSize(
      { left: -10, right: 10, top: 10, bottom: -10 },
      2048 / 768,
    );
    expect(size.width).toBeGreaterThan(0);
    expect(size.height).toBeGreaterThan(0);
  });
});

describe('BackdropSpriteSystem', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  it('registers the backdrop atlas on init when absent', () => {
    const atlases = new Map<string, unknown>();
    const { ctx, atlasSystem } = makeContext(atlases);
    const system = new BackdropSpriteSystem();
    system.init(ctx);

    expect(atlasSystem.registerAtlas).toHaveBeenCalledTimes(1);
    expect(atlasSystem.registerAtlas).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'backdrop_svg' }),
    );
    expect(system.getDebugState().status).toBe('ok');
    expect(metricsOf(system).layerCount).toBe(1);
  });

  it('skips registration when the atlas already exists', () => {
    const atlases = preregistered();
    const { ctx, atlasSystem } = makeContext(atlases);
    const system = new BackdropSpriteSystem();
    system.init(ctx);

    expect(atlasSystem.registerAtlas).not.toHaveBeenCalled();
  });

  it('produces a single background-layer render pass', () => {
    const atlases = preregistered();
    const { ctx } = makeContext(atlases);
    const system = new BackdropSpriteSystem();
    system.init(ctx);

    const passes = system.getRenderPasses();
    expect(passes).toHaveLength(1);
    expect(passes[0].layer).toBe('background');
    expect(passes[0].scene).toBeDefined();
    expect(passes[0].camera).toBeDefined();
  });

  it('renders the layer on update and marks atlas usage', () => {
    const atlases = preregistered();
    const { ctx, atlasSystem } = makeContext(atlases);
    const system = new BackdropSpriteSystem();
    system.init(ctx);

    system.update();

    expect(atlasSystem.noteUsage).toHaveBeenCalledWith('backdrop_svg', 3);
    expect(metricsOf(system).layerCount).toBe(1);
  });

  it('is a no-op when the camera2D system is missing', () => {
    const atlases = preregistered();
    const atlasSystem = makeAtlasSystem(atlases);
    const ctx = {
      systems: { spriteAtlasSystem: atlasSystem },
    } as unknown as Parameters<BackdropSpriteSystem['init']>[0];
    const system = new BackdropSpriteSystem();
    system.init(ctx);

    expect(() => system.update()).not.toThrow();
  });

  it('dispose releases the batches without throwing', () => {
    const atlases = preregistered();
    const { ctx } = makeContext(atlases);
    const system = new BackdropSpriteSystem();
    system.init(ctx);
    system.update();

    expect(() => system.dispose()).not.toThrow();
  });

  it('is suppressed in the hub profile: no registration, no pass, no update', () => {
    const atlases = new Map<string, unknown>();
    const { ctx, atlasSystem } = makeContext(atlases);
    const system = new BackdropSpriteSystem({ isHub: () => true });
    system.init(ctx);

    expect(atlasSystem.registerAtlas).not.toHaveBeenCalled();
    expect(system.getRenderPasses()).toHaveLength(0);

    system.update();
    expect(atlasSystem.noteUsage).not.toHaveBeenCalled();
  });

  it('generates the requested variant for non-hub modes', () => {
    const atlases = new Map<string, unknown>();
    const { ctx } = makeContext(atlases);
    const system = new BackdropSpriteSystem({ variant: () => 'sea' });
    system.init(ctx);

    expect(generateBackdropAtlas).toHaveBeenCalledWith({ variant: 'sea' });
  });
});

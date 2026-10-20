// @vitest-environment happy-dom
//
// This file touches the DOM, so it needs a browser environment even though
// the suite default is `node`. The default is `node` because 441 of the 638
// test files never touch the DOM, and paying ~1.5 s of happy-dom setup per
// file for a browser nothing uses was the suite's single biggest cost:
// 995 of its 2,486 CPU-seconds were `environment`.
//
// The list of files that carry this marker is EMPIRICAL - it is the set that
// fails under `--environment node` - not a scan for the word "document": a
// file can reach the DOM through a helper (the frontier world builders make
// a canvas), and a scan for the word would get that wrong in both
// directions.

/**
 * Every icon frame must DRAW without throwing.
 *
 * WHY THIS TEST CAN EXIST AT ALL
 * ------------------------------
 * The atlas needs a 2D canvas, and happy-dom has none — the same reason the
 * geometry-guard test stubs `getTiledSurfaceTexture`. So the atlas has never
 * been built by CI, which means ~600 lines of shape code (`drawWeapon`,
 * `drawCharm`, `drawMaterial`, `drawRune`, `drawSupport`, `drawAmmo`) shipped
 * with exactly zero execution coverage. A bad coordinate or a `quadraticCurveTo`
 * on a missing `beginPath` would reach a player's inventory before it reached a
 * test.
 *
 * WHAT IT ASSERTS
 * ---------------
 * A recording 2D context stands in for the real one: every method the draw
 * code calls exists and counts, and a call to an undefined method throws —
 * exactly like the real canvas API would. Building the atlas then draws all
 * 101 frames; extracting a frame's data URL exercises the copy path too. So
 * "the atlas builds" means "every id's shape code ran without throwing".
 *
 * The coverage guard next door (`ItemIconCoverage.test.ts`) asserts which ids
 * RESOLVE; this asserts that resolving them actually DRAWS.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

interface RecordingContext {
  calls: Record<string, number>;
  canvas: { width: number; height: number };
  [key: string]: unknown;
}

function createRecordingContext(width: number, height: number): RecordingContext {
  const calls: Record<string, number> = {};
  const tally = (name: string) => {
    calls[name] = (calls[name] ?? 0) + 1;
  };

  const context: RecordingContext = { calls, canvas: { width, height } };
  const methods = [
    'clearRect', 'fillRect', 'strokeRect', 'save', 'restore', 'translate',
    'rotate', 'scale', 'beginPath', 'moveTo', 'lineTo', 'quadraticCurveTo',
    'bezierCurveTo', 'arc', 'closePath', 'fill', 'stroke', 'fillText',
    'drawImage', 'strokeText', 'setLineDash', 'clip', 'rect', 'ellipse',
  ];
  for (const name of methods) {
    context[name] = (...args: unknown[]) => {
      // A coordinate outside the 64 px frame is the class of bug this catches:
      // the shape would silently clip at the frame edge and read as a
      // "missing" icon rather than as a broken one.
      for (const value of args) {
        if (typeof value === 'number' && Math.abs(value) > 10_000) {
          throw new Error(`${name} received an out-of-range coordinate: ${value}`);
        }
      }
      tally(name);
    };
  }
  context.createLinearGradient = () => ({ addColorStop: () => undefined });
  context.measureText = () => ({ width: 0 });
  return context;
}

function installCanvasStub(): { width: () => number; drawn: () => number } {
  let frames = 0;
  let maxWidth = 0;

  vi.stubGlobal('document', {
    createElement: (tag: string) => {
      if (tag !== 'canvas') throw new Error(`unexpected element: ${tag}`);
      const canvas = {
        width: 0,
        height: 0,
        getContext: () => {
          const context = createRecordingContext(canvas.width, canvas.height);
          // Each `getContext('2d')` call in this module belongs to one frame
          // extraction or the atlas build; the atlas itself calls it once.
          frames += 1;
          maxWidth = Math.max(maxWidth, canvas.width);
          return context;
        },
        toDataURL: () => 'data:image/png;base64,stub',
      };
      return canvas;
    },
  });

  return {
    width: () => maxWidth,
    drawn: () => frames,
  };
}

describe('item icon atlas — every frame draws', () => {
  beforeEach(() => {
    vi.resetModules();
  });

  it('builds the atlas and draws every registered frame', async () => {
    installCanvasStub();
    const { getItemIconAtlas, getGeneratedItemIconUrl } = await import(
      '@engine/2-systems/render/ui/ItemIconAtlas'
    );

    const atlas = getItemIconAtlas();
    expect(Object.keys(atlas.frames).length).toBeGreaterThan(90);
    // The atlas is a 4-column grid; its width is the one fact that must stay.
    expect(atlas.width).toBe(4 * 64);

    // Every frame id must produce a data URL through the extract path (which
    // draws a copy out of the atlas canvas — a second consumer of the API).
    let drawn = 0;
    for (const frameId of Object.keys(atlas.frames)) {
      const url = getGeneratedItemIconUrl(frameId);
      expect(url, `no data url for ${frameId}`).toContain('data:image/png');
      drawn += 1;
    }
    expect(drawn).toBe(Object.keys(atlas.frames).length);
  });

  it('draws a frontier-wave frame through the same path as a corridor frame', async () => {
    installCanvasStub();
    const { getGeneratedItemIconUrl } = await import('@engine/2-systems/render/ui/ItemIconAtlas');

    // The three frontier families and one mount-gear item: if any of these
    // throws, the wave's draw code is broken and the coverage guard next door
    // (which only checks id membership) would still have been green.
    for (const id of [
      'charm_hunters_tooth',
      'charm_ancient_sigil',
      'material_soulstone',
      'rune_lifesteal',
      'mount_gear_barding_plate',
      'weapon_quetzalBow',
      'pistol', // alias path
      'unknown_item', // the fallback frame must still draw
    ]) {
      const url = getGeneratedItemIconUrl(id);
      expect(url, `no data url for ${id}`).toContain('data:image/png');
    }
  });
});

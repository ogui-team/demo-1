import { describe, expect, it } from 'vitest';
import {
  DIORAMA_CAMERA,
  DisposableOverlaySet,
  FLY_CAMERA,
  hydrateOverworldToEditor,
  validateOverworldExport,
  slopeBand,
  type EditorPatchLayer,
  type OverlayLayer,
} from '../../client/src/4-runtime/editor/OverworldHydration';

function layer(id: string, enabled = true): OverlayLayer & { disposed: boolean } {
  let disposed = false;
  return {
    id,
    kind: 'heightlines',
    enabled,
    get disposed() { return disposed; },
    dispose: () => { disposed = true; },
  } as OverlayLayer & { disposed: boolean };
}

function patch(id: string): EditorPatchLayer {
  let reverted = false;
  return {
    id,
    edits: new Map([['k', 1]]),
    revert: () => { reverted = true; },
  } as EditorPatchLayer;
}

describe('hydrateOverworldToEditor (E23)', () => {
  it('builds a document with terrain + one patch layer per enabled region', () => {
    const r = hydrateOverworldToEditor({
      mapId: 'aurelia_frontier',
      spec: { terrain: true, water: true, cityBuilder: true, packs: true, zoneBounds: true },
      spawnPoint: [0, 1, 0],
    });
    expect(r.document.levelId).toBe('aurelia_frontier');
    expect(r.document.terrain).not.toBeNull();
    expect(r.patchLayers.length).toBe(5);
    expect(r.issues).toEqual([]);
    // each patch layer reverts without throwing
    for (const p of r.patchLayers) expect(() => p.revert()).not.toThrow();
  });

  it('omits disabled regions and reports terrain disabled', () => {
    const r = hydrateOverworldToEditor({
      mapId: 'm',
      spec: { terrain: false, water: true, cityBuilder: false, packs: false, zoneBounds: false },
      spawnPoint: [1, 2, 3],
    });
    expect(r.document.terrain).toBeNull();
    expect(r.patchLayers.length).toBe(1); // water only
    expect(r.issues).toContain('terrain_disabled');
  });
});

describe('Aurelia overworld load / diorama topo (E23)', () => {
  it('disposes every pooled overlay and reports zero leaks', () => {
    const set = new DisposableOverlaySet();
    const a = layer('a');
    const b = layer('b');
    set.add(a);
    set.add(b);
    expect(set.size).toBe(2);
    set.disposeAll();
    expect(set.size).toBe(0);
    expect(a.disposed).toBe(true);
    expect(b.disposed).toBe(true);
  });

  it('rejects adding after disposal', () => {
    const set = new DisposableOverlaySet();
    set.disposeAll();
    expect(() => set.add(layer('x'))).toThrow('overlay_set_disposed');
  });

  it('classifies slope bands correctly', () => {
    expect(slopeBand(10)).toBe('flat');
    expect(slopeBand(27)).toBe('flat');
    expect(slopeBand(28)).toBe('rolling');
    expect(slopeBand(30)).toBe('rolling');
    expect(slopeBand(44)).toBe('rolling');
    expect(slopeBand(46)).toBe('cliff');
  });

  it('validates export: requires terrain for diorama and rejects duplicate/disabled layers', () => {
    const ok = validateOverworldExport({
      spec: { terrain: true, water: true, cityBuilder: true, packs: true, zoneBounds: true },
      layers: [layer('h')],
      patchLayers: [patch('p1')],
      cameraMode: 'diorama',
    });
    expect(ok.ok).toBe(true);

    const bad = validateOverworldExport({
      spec: { terrain: false, water: true, cityBuilder: true, packs: true, zoneBounds: true },
      layers: [layer('h'), layer('h', false)],
      patchLayers: [patch('p1')],
      cameraMode: 'diorama',
    });
    expect(bad.ok).toBe(false);
    expect(bad.issues).toContain('diorama_needs_terrain');
    expect(bad.issues).toContain('duplicate_layer:h');
    expect(bad.issues).toContain('disabled_layer:h');
  });

  it('distinguishes fly from diorama camera presets', () => {
    expect(DIORAMA_CAMERA.mode).toBe('diorama');
    expect(FLY_CAMERA.mode).toBe('fly');
    expect(DIORAMA_CAMERA.fogOverride).not.toBeNull();
    expect(FLY_CAMERA.fogOverride).toBeNull();
  });
});

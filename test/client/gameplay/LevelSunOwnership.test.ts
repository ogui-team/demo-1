/**
 * Build the real levels and count their shadow-casting directional lights.
 *
 * WHY A BUILT LEVEL AND NOT A SOURCE SCAN
 * ---------------------------------------
 * `test/client/gameplay/LevelSunShadow.test.ts` proves the mechanism (a level that
 * calls `createLevelSun` claims the shadows, and gets a correctly sized shadow
 * volume). It cannot prove that any level actually CALLS it — that is a question
 * about call sites, and `AGENTS.md` §3 is explicit that a source scan whose region
 * extraction quietly matches nothing passes on any input whatsoever.
 *
 * So this builds the levels. `buildRTSTestMap` and `buildForestArena` take a
 * `LevelBuilderContext` whose only hard requirement is a culling registration
 * callback, so they run headless. `buildAureliaFrontierWorld` is async, touches
 * terrain sampling and reports progress, and is covered here only by the source
 * assertion at the bottom — which is stated as such rather than dressed up as a
 * measurement.
 *
 * THE INVARIANT
 * -------------
 * Exactly one shadow-casting directional light per level, and it covers the level.
 * Three stacked shadow maps is three times the DARKNESS in every shadowed area,
 * which is what made the benchmark arenas read as unlit instead of lit.
 */
import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest';
import * as THREE from 'three';
import fs from 'node:fs';
import path from 'node:path';
import {
  buildRTSTestMap,
  buildForestArena,
} from '@engine/4-runtime/runtime/coordinators/ClientWorldRuntimeCoordinatorLevelBuilders';
import {
  initLights,
  getDirectionalLight,
  isGlobalSunShadowClaimed,
} from '@engine/2-systems/render/Lights';
import { initScene, clearScene } from '@engine/2-systems/render/Scene';
import { mountEngineGlobalProxy } from '@engine/0-foundation/foundation/EngineGlobals';

function makeContext() {
  return {
    scriptedLevelSystem: null,
    registerStaticLevelGeometryForCulling: () => {},
    tagGeneratedBoundsEntity: () => {},
  };
}

/**
 * This suite runs under the default `node` environment (no DOM), but
 * `buildForestArena` inlines a return-portal label that calls
 * `document.createElement('canvas')` and a 2D context. A local stub keeps the
 * product path untouched — the label is inert here because nothing rasterises
 * it — and lets the real level builder run headless.
 */
function makeCanvasStub(): any {
  const ctx = {
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 0,
    font: '',
    textAlign: '',
    textBaseline: '',
    clearRect: () => {},
    fillRect: () => {},
    strokeRect: () => {},
    fillText: () => {},
  };
  return { width: 0, height: 0, getContext: () => ctx };
}

interface ShadowCaster {
  light: THREE.DirectionalLight;
  extent: number;
  mapSize: number;
}

/** Every shadow-casting directional light in the built group. */
function shadowCastersIn(group: THREE.Group): ShadowCaster[] {
  const found: ShadowCaster[] = [];
  group.traverse((object) => {
    const light = object as THREE.DirectionalLight;
    if (light.isDirectionalLight !== true || light.castShadow !== true) return;
    const cam = light.shadow.camera as THREE.OrthographicCamera;
    found.push({
      light,
      extent: cam.right,
      mapSize: light.shadow.mapSize.width,
    });
  });
  return found;
}

describe('levels own their shadows', () => {
  beforeEach(() => {
    vi.stubGlobal('document', { createElement: () => makeCanvasStub() });
    mountEngineGlobalProxy();
    initScene();
    initLights();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    clearScene();
  });

  it('the RTS arena has exactly one shadow caster, sized to the 110 m map', () => {
    const group = buildRTSTestMap(makeContext(), 'test-session');
    const casters = shadowCastersIn(group);

    // THE ASSERTION. Two here meant the level's sun plus the global fallback, and
    // every shadowed square in the arena was darkened twice.
    expect(casters).toHaveLength(1);
    // The map is 110 m square with walls at ±54. The old bare DirectionalLight left
    // this at three's ±5 default — a 10 m stamp at the origin.
    expect(casters[0].extent).toBe(60);
    expect(casters[0].mapSize).toBe(2048);
    // And the global sun stood down.
    expect(getDirectionalLight()!.castShadow).toBe(false);
    expect(isGlobalSunShadowClaimed()).toBe(true);
  });

  it('the forest arena has exactly one shadow caster, sized to FOREST_HALF_EXTENT', () => {
    const group = buildForestArena(makeContext(), 'test-session');
    const casters = shadowCastersIn(group);

    expect(casters).toHaveLength(1);
    // FOREST_HALF_EXTENT is 58; 62 covers the boundary props.
    expect(casters[0].extent).toBe(62);
    expect(getDirectionalLight()!.castShadow).toBe(false);
  });

  it('every level caster has a projection that matches its extent', () => {
    // A shadow box written but never applied is the silent version: the light is
    // configured, the fields read correctly, and the rendered volume is still ±5.
    for (const [name, build] of [
      ['rts', () => buildRTSTestMap(makeContext(), 's')],
      ['forest', () => buildForestArena(makeContext(), 's')],
    ] as const) {
      initLights();
      const casters = shadowCastersIn(build());
      expect(casters.length, name).toBe(1);
      const cam = casters[0].light.shadow.camera as THREE.OrthographicCamera;
      const expected = new THREE.OrthographicCamera(
        -casters[0].extent,
        casters[0].extent,
        casters[0].extent,
        -casters[0].extent,
        cam.near,
        cam.far,
      );
      expected.updateProjectionMatrix();
      expect(cam.projectionMatrix.elements, name).toEqual(expected.projectionMatrix.elements);
    }
  });

  it('no level caster is sized at three.js\'s ±5 default', () => {
    // Stated as its own case because "extent === 5" is the exact fingerprint of the
    // bug, and a general size assertion could drift past it without noticing.
    for (const build of [
      () => buildRTSTestMap(makeContext(), 's'),
      () => buildForestArena(makeContext(), 's'),
    ]) {
      initLights();
      for (const caster of shadowCastersIn(build())) {
        expect(caster.extent).toBeGreaterThan(5);
      }
    }
  });

  it('Aurelia keeps the camera-following global sun instead of a postage stamp', () => {
    // Source-level, and labelled as such: `buildAureliaFrontierWorld` is async,
    // samples terrain ~40,000 times and reports build progress, so building it here
    // would be testing the terrain system.
    //
    // The assertion is the one that matters for Aurelia: its sun must NOT cast,
    // because a 9 800 m world at one shadow map cannot be covered at usable
    // resolution (4096/9800 ≈ 0.42 texels per metre, against the global sun's
    // ~21). The builder carries the full arithmetic; this is the source-level
    // half because the real build is async terrain work.
    const source = fs.readFileSync(
      path.resolve(process.cwd(), 'client/src/4-runtime/runtime/coordinators/AureliaFrontierWorldBuilder.ts'),
      'utf8',
    );
    const start = source.indexOf("name = 'aurelia_sun'");
    const sunBlock = source.slice(start, source.indexOf('root.add(sun)', start));

    // Non-empty, or the slice matched nothing and both assertions below are vacuous.
    expect(start).toBeGreaterThan(-1);
    expect(sunBlock.length).toBeGreaterThan(0);
    expect(sunBlock).toMatch(/sun\.castShadow = false/);

    // It must not also claim the global sun's shadow, or the level ends up with NO
    // caster at all — which is the failure mode of "each level owns its shadows"
    // applied to a world too big to shadow.
    //
    // Asserted on the CALL SHAPE (`createLevelSun(` followed by an object literal),
    // not the bare identifier. The bare identifier appears in this level's
    // explanatory comment — it explains why the call is deliberately NOT made — so
    // matching it would fail on prose. A scan that greps a region for a token its
    // own documentation mentions is a scan that measures the comment.
    expect(sunBlock).not.toMatch(/createLevelSun\s*\(\s*\{/);
  });

  it('parents Aurelia sun and target together so floating-origin shifts preserve direction', () => {
    const source = fs.readFileSync(
      path.resolve(process.cwd(), 'client/src/4-runtime/runtime/coordinators/AureliaFrontierWorldBuilder.ts'),
      'utf8',
    );
    const start = source.indexOf("name = 'aurelia_sun'");
    const end = source.indexOf('scene.background', start);
    const sunBlock = source.slice(start, end);

    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    expect(sunBlock).toMatch(/root\.add\(sun\);\s*root\.add\(sun\.target\);/);

    const levelRoot = new THREE.Group();
    const sun = new THREE.DirectionalLight(0xffffff, 1);
    sun.position.set(-260, 420, 210);
    levelRoot.add(sun, sun.target);
    levelRoot.updateMatrixWorld(true);
    const beforeShift = sun.getWorldDirection(new THREE.Vector3());

    levelRoot.position.set(-256, 0, 0);
    levelRoot.updateMatrixWorld(true);
    const afterShift = sun.getWorldDirection(new THREE.Vector3());
    expect(afterShift.dot(beforeShift)).toBeCloseTo(1, 6);
  });

  it('the editor baseline Skylight does not stack a third shadow map', () => {
    // `ensureEditorEnvironment()` runs from `LevelPersistenceService` on every level
    // load, so a Skylight with `castShadow: true` put a third caster on every loaded
    // world — and at three's ±5 default it was shading a 10 m box at the origin.
    const source = fs.readFileSync(
      path.resolve(process.cwd(), 'client/src/4-runtime/runtime/WorldBuildService.ts'),
      'utf8',
    );
    // Anchored on `createEntity('Skylight' …)`, not on `name: 'light'` — that string
    // also appears later in the file, so anchoring on it produced an INVERTED slice
    // (end before start), which is empty, which made the assertion below vacuous.
    // An empty slice satisfies every regex.
    const start = source.indexOf("createEntity('Skylight'");
    const skylight = source.slice(start, source.indexOf("entityType: 'Skylight'", start));

    expect(start).toBeGreaterThan(-1);
    expect(skylight.length).toBeGreaterThan(0);
    expect(skylight).toMatch(/castShadow: false/);
  });
});
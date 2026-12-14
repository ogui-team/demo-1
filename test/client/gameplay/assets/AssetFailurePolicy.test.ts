/**
 * ONE failure policy, for both loaders.
 *
 * THE TWO BEHAVIOURS THIS REPLACES
 * -------------------------------
 *  - `loadGLTF` SWALLOWED: it logged, built a primitive placeholder, cached
 *    it, and never tried again. The player saw a placeholder and had no way
 *    to know anything was wrong.
 *  - `loadTexture` RETHREW: the exception escaped into whichever caller
 *    happened to be awaiting it.
 *
 * Two contradictory policies are worse than one wrong one, because a caller
 * cannot write code that is right for both. So there is ONE policy now, in
 * ONE module, and this suite asserts that BOTH loaders obey it — the
 * unification is the product, not an implementation detail.
 *
 * The policy is: a failed load is RECORDED, DEGRADES to something drawable,
 * and NEVER THROWS at the loader's API.
 */

// The GLTF loader is mocked so the decode step is deterministic and does not
// need a GPU. `parse` is the entry point the budget-routed loader uses, and
// the hoisted flag lets one test decode successfully while the rest fail.
const gltfMock = vi.hoisted(() => ({ parseShouldFail: true }));

vi.mock('three/examples/jsm/loaders/GLTFLoader.js', async () => {
  const THREE = await import('three');
  function GLTFLoaderMock(this: any) {
    this.load = vi.fn();
    this.parse = vi.fn((_data: unknown, _path: string, onLoad?: (gltf: unknown) => void, onError?: (event: unknown) => void) => {
      if (gltfMock.parseShouldFail) {
        onError?.({ message: 'decode failed' });
        return;
      }
      // A REAL Group, because the registry's dispose path walks the scene.
      const scene = new THREE.Group();
      scene.name = 'mocked-model';
      onLoad?.({
        scene,
        scenes: [scene],
        animations: [],
        parser: null,
        cameras: [],
        asset: { version: '2.0' },
        userData: {},
      });
    });
    this.setPath = vi.fn();
    // AssetLoader wires the meshopt decoder on every loader (legacy-core M4);
    // the real GLTFLoader has the method, so the mock must too.
    this.setMeshoptDecoder = vi.fn();
  }
  return { GLTFLoader: GLTFLoaderMock };
});

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { dispose, loadGLTF, loadTexture } from '@engine/gameplay/systems/assets/AssetLoader';
import {
  assetLoadReport,
  loadWithUnifiedFailurePolicy,
  type AssetLoadFailure,
} from '@engine/gameplay/systems/assets/AssetLoadReport';

const MODEL_KEY = 'policy-model-missing';
const MODEL_URL = '/assets/models/policy-model-missing.glb';
const TEXTURE_KEY = 'policy-texture-missing';
const TEXTURE_URL = '/assets/textures/policy-texture-missing.png';

function notFoundResponse(): any {
  return {
    ok: false,
    status: 404,
    arrayBuffer: async () => new ArrayBuffer(0),
  };
}

beforeEach(() => {
  assetLoadReport.reset();
  gltfMock.parseShouldFail = true;
  dispose(MODEL_KEY);
  dispose(TEXTURE_KEY);
  vi.stubGlobal('fetch', vi.fn(async () => notFoundResponse()));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('the unified failure policy', () => {
  it('loadGLTF does not throw — it resolves with a degraded value', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const gltf = await loadGLTF(MODEL_KEY, MODEL_URL);

    expect(gltf.scene).toBeInstanceOf(THREE.Group);
    expect(gltf.scene.userData.missingAsset).toBe(true);
    expect(gltf.scene.userData.assetLoadFallback).toBe(true);
    expect(warn).toHaveBeenCalled();
  });

  it('loadTexture does not throw either — the OLD behaviour rethrew', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    // Before the unification this REJECTED, and the rejection escaped into
    // whichever caller happened to be awaiting it.
    const texture = await loadTexture(TEXTURE_KEY, TEXTURE_URL);

    expect(texture).toBeInstanceOf(THREE.Texture);
    expect(texture.userData.missingAsset).toBe(true);
    expect(warn).toHaveBeenCalled();
  });

  it('records exactly ONE failure per failed load, for BOTH kinds', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await loadGLTF(MODEL_KEY, MODEL_URL);
    await loadTexture(TEXTURE_KEY, TEXTURE_URL);

    const failures = assetLoadReport.failureList;
    expect(failures).toHaveLength(2);

    const model = failures.find((failure) => failure.key === MODEL_KEY);
    const texture = failures.find((failure) => failure.key === TEXTURE_KEY);
    expect(model).toBeDefined();
    expect(texture).toBeDefined();

    // The two failures have the SAME SHAPE. That is the unification: one
    // policy, one record, whichever loader produced it.
    expect(model!.kind).toBe('model');
    expect(texture!.kind).toBe('texture');
    for (const failure of failures) {
      expect(failure.reason.length).toBeGreaterThan(0);
      expect(failure.attempts).toBeGreaterThanOrEqual(1);
      expect(typeof failure.terminal).toBe('boolean');
      expect(failure.at).toBeGreaterThan(0);
    }
  });

  it('marks a 404 as TERMINAL — the server gave the answer', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await loadGLTF(MODEL_KEY, MODEL_URL);

    const failure = assetLoadReport.failureList.find((entry) => entry.key === MODEL_KEY);
    expect(failure!.terminal).toBe(true);
  });

  it('tells the PLAYER that content is missing', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const seen: Array<readonly AssetLoadFailure[]> = [];
    const unsubscribe = assetLoadReport.onMissing((failures) => seen.push(failures));

    await loadGLTF(MODEL_KEY, MODEL_URL);
    await loadTexture(TEXTURE_KEY, TEXTURE_URL);
    unsubscribe();

    expect(seen.length).toBe(2);
    expect(assetLoadReport.missingCount).toBe(2);
    // The LAST notification carries BOTH failures, so a surface that shows
    // the count is showing the truth rather than the last event.
    expect(seen[seen.length - 1]).toHaveLength(2);
  });

  it('reports the bytes that came off the network', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    gltfMock.parseShouldFail = false;
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      status: 200,
      arrayBuffer: async () => new ArrayBuffer(2048),
    })));

    // A successful load must not be reported as a failure.
    await loadGLTF(MODEL_KEY, MODEL_URL);
    expect(assetLoadReport.failureList).toHaveLength(0);
    expect(assetLoadReport.progress.completed).toBe(1);
    expect(assetLoadReport.progress.loadedBytes).toBe(2048);
  });
});

describe('loadWithUnifiedFailurePolicy — the policy function itself', () => {
  it('resolves with the value on success and reports nothing', async () => {
    const outcome = await loadWithUnifiedFailurePolicy<string>({
      key: 'k',
      url: '/u',
      kind: 'texture',
      load: async () => 'value',
      fallback: () => 'fallback',
    });
    expect(outcome.failed).toBe(false);
    expect(outcome.value).toBe('value');
    expect(outcome.failure).toBeNull();
  });

  it('resolves with the FALLBACK on failure and never throws', async () => {
    const outcome = await loadWithUnifiedFailurePolicy<string>({
      key: 'k',
      url: '/u',
      kind: 'texture',
      load: async () => {
        throw new Error('boom');
      },
      fallback: () => 'fallback',
    });
    expect(outcome.failed).toBe(true);
    expect(outcome.value).toBe('fallback');
    expect(outcome.failure).not.toBeNull();
    expect(outcome.failure!.reason).toContain('boom');
  });
});

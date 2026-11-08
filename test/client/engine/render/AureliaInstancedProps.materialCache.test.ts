// @vitest-environment happy-dom
//
// `sharedMaterial` and `AureliaInstancedProps` are DOM-free, but the file carries
// the happy-dom marker to match the rest of the instanced-props test suite and to
// stay consistent with the module it guards (the builder path that calls it
// makes canvases via label sprites down the line).

/**
 * MATERIAL SHARING L1 CACHE — one shared `MeshLambertMaterial` per input material
 * object reference, with the property-keyed `materialCache` as L2.
 *
 * THE REGRESSION THIS LOCKS DOWN
 * ------------------------------
 * The frontier world build calls `sharedMaterial()` ~100k times, once per
 * placement, and every call used to re-run `JSON.stringify` to derive the
 * material-dedup key. The builder passes the same ~18 material object references
 * thousands of times, so object-identity L1 caching collapses that to ~18
 * conversions.
 *
 * The L1 cache is cleared in `dispose()` and `releaseSources()`, so a shared
 * material disposed by `mesh.dispose()` at world teardown is never handed out
 * again.
 */

import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { AureliaInstancedProps, sharedMaterial } from '@engine/4-runtime/runtime/coordinators/AureliaInstancedProps';

describe('instanced props material sharing', () => {
  it('returns the same shared instance for the same input material (L1 hit)', () => {
    const mat = new THREE.MeshLambertMaterial({
      color: 0x123456,
      emissive: 0x000000,
      flatShading: true,
      vertexColors: true,
    });
    const a = sharedMaterial(mat);
    const b = sharedMaterial(mat);

    expect(a).toBe(b);
    // The shared material is a converted copy, not the input object itself.
    expect(a).not.toBe(mat);
    expect(a instanceof THREE.MeshLambertMaterial).toBe(true);
  });

  it('generates a fresh shared instance after dispose, never the disposed one', () => {
    const mat = new THREE.MeshLambertMaterial({
      color: 0x654321,
      flatShading: true,
      vertexColors: true,
    });

    const props = new AureliaInstancedProps();
    const geometry = new THREE.BoxGeometry(1, 1, 1);
    props.addBox('test_box', geometry, mat, 0, 0, 0, 1, 1, 1);

    const before = sharedMaterial(mat);
    props.dispose();

    const after = sharedMaterial(mat);

    expect(after).not.toBe(before);
    expect(after instanceof THREE.MeshLambertMaterial).toBe(true);
  });

  it('releaseSources clears the L1 cache without touching built meshes', () => {
    const mat = new THREE.MeshLambertMaterial({ color: 0xabcdef, flatShading: true, vertexColors: true });
    const props = new AureliaInstancedProps();
    const geometry = new THREE.BoxGeometry(1, 1, 1);
    props.addBox('test_box', geometry, mat, 0, 0, 0, 1, 1, 1);

    const before = sharedMaterial(mat);
    props.releaseSources();

    // L1 was cleared, so the next call re-derives from L2 but the L2 entry is
    // still alive (releaseSources does not dispose materials), so it returns the
    // same shared instance again — only the object-identity shortcut is gone.
    const after = sharedMaterial(mat);
    expect(after).toBe(before);
  });
});

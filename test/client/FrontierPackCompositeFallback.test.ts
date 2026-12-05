/**
 * The rig fallback — the branch the pack used to ALWAYS take.
 *
 * `resolvePrefabMesh` prefers the prefab's `assetKey` model and falls back to the
 * prefab's `compositeMesh` rig when the key does not resolve. That fallback is
 * not a formality: it is what keeps one broken export from removing an archetype
 * from the world, and it is what every pack mob was before 2026-10-14.
 *
 * The rig has invariants the model does NOT, and dropping them would have been
 * the quiet part of the fix:
 *
 *   - the tier ORDERING is fitted to the archetype's collider height, which is
 *     the one number that cannot drift from what the server simulates;
 *   - the drawn height therefore equals the collider height.
 *
 * Both came from a real bug — `resolvePrefabMesh` once flattened every body to a
 * hard 1.8 m, all four tiers rendered identically tall, and the elite was the
 * NARROWEST mob on screen. They are asserted here, on the branch that still has
 * them, rather than deleted because the model path made them inconvenient.
 *
 * The model path's own suite is `FrontierPackMobVisuals.test.ts`. A model is
 * drawn at its authored size and asserts the OPPOSITE of the height fit, on
 * purpose: fitting a 0.73 m quadruped to a 2.0 m collider stretched it to 4.4 m.
 *
 * SEAM: `resolvePrefabVisualSource` is mocked to force the composite branch. That
 * is the one function whose output chooses the branch, and mocking it here means
 * neither the prefabs, the builder nor the presenter's fallback logic is replaced.
 */

import * as THREE from 'three';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PACK_ARCHETYPES, PackStateBits } from '@shared/contracts';
import { BUILTIN_PREFABS } from '../../client/src/assets/prefabs';

const INTERVAL = 50;
const MOB_SLOT = 0;

/** Flips the mocked decision back and forth. */
const state = { forceComposite: true };

vi.mock('@engine/gameplay/systems/assets/PrefabVisualSource', () => ({
  resolvePrefabVisualSource: (prefab: { assetKey?: string; compositeMesh?: readonly unknown[] }) => {
    if (state.forceComposite) {
      if (prefab.compositeMesh && prefab.compositeMesh.length > 0) {
        return { kind: 'composite', assetKey: null };
      }
      return { kind: 'primitive', assetKey: null };
    }
    const assetKey = prefab.assetKey;
    if (assetKey !== undefined) return { kind: 'model', assetKey };
    if (prefab.compositeMesh && prefab.compositeMesh.length > 0) {
      return { kind: 'composite', assetKey: null };
    }
    return { kind: 'primitive', assetKey: null };
  },
}));

let FrontierPackPresenter: any;
beforeAll(async () => {
  ({ FrontierPackPresenter } = await import('@engine/gameplay/systems/frontier/FrontierPackPresenter'));
});

function snapshot(tick: number, timestamp: number, mobs: Array<{ i: number; a?: string; g?: number }>) {
  return {
    tick,
    timestamp,
    full: true,
    mobs: mobs.map((mob) => ({
      i: mob.i,
      g: mob.g ?? 1,
      a: mob.a ?? 'pack_common_low',
      x: 0,
      y: 0,
      z: 0,
      r: 0,
      s: PackStateBits.Wander,
    })),
  };
}

function makePresenter() {
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(70, 1, 0.1, 1000);
  camera.position.set(0, 5, 20);
  return { scene, camera, presenter: new FrontierPackPresenter({ scene }) };
}

function partsOf(root: THREE.Object3D): THREE.Mesh[] {
  const out: THREE.Mesh[] = [];
  root.traverse((child) => { if (child instanceof THREE.Mesh) out.push(child); });
  return out;
}

describe('the composite rig fallback keeps the tier invariants', () => {
  beforeEach(() => {
    state.forceComposite = true;
    vi.restoreAllMocks();
  });

  it('draws the RIG when the assetKey does not resolve', () => {
    const { presenter, camera } = makePresenter();
    presenter.pushSnapshot(snapshot(1, 1 * INTERVAL, [{ i: MOB_SLOT }]));
    presenter.present(camera, INTERVAL + 1);

    const prefab = BUILTIN_PREFABS['enemy_jungle_stalker' as keyof typeof BUILTIN_PREFABS] as {
      compositeMesh?: readonly unknown[];
    };
    // The rig's own part count, not "several". Mocking the decision is the point:
    // with the model branch forced off, the body must be the rig and ONLY the
    // rig — 6 parts, all of them.
    expect(partsOf(presenter.visuals.get(MOB_SLOT)!.mesh).length).toBe(prefab.compositeMesh?.length ?? 0);
  });

  it('keeps the tier ORDERING, fitted to each collider', () => {
    // The bug this pins once existed: every body was flattened to a hard 1.8 m, so
    // four tiers rendered identically tall and the elite was the NARROWEST mob on
    // screen. The fit target is the archetype's own collider height, so the
    // ordering is monotonic by construction and cannot drift from what the server
    // simulates.
    const { presenter, camera } = makePresenter();
    presenter.pushSnapshot(snapshot(1, 1 * INTERVAL, [
      { i: 0, a: 'pack_common_low' },
      { i: 1, a: 'pack_common_mid' },
      { i: 2, a: 'pack_common_high' },
      { i: 3, a: 'pack_elite' },
    ]));
    presenter.present(camera, INTERVAL + 1);

    const measured = [0, 1, 2, 3].map((i) => {
      const size = new THREE.Box3()
        .setFromObject(presenter.visuals.get(i)!.mesh)
        .getSize(new THREE.Vector3());
      return { id: PACK_ARCHETYPES[i].id, height: size.y, width: Math.max(size.x, size.z) };
    });

    for (let i = 1; i < measured.length; i += 1) {
      expect(
        measured[i].height,
        `${measured[i].id} (${measured[i].height.toFixed(2)} m) is not taller than `
        + `${measured[i - 1].id} (${measured[i - 1].height.toFixed(2)} m)`,
      ).toBeGreaterThan(measured[i - 1].height);
      expect(
        measured[i].width,
        `${measured[i].id} (${measured[i].width.toFixed(2)} m) is not bulkier than `
        + `${measured[i - 1].id} (${measured[i - 1].width.toFixed(2)} m)`,
      ).toBeGreaterThan(measured[i - 1].width);
    }

    for (let i = 0; i < measured.length; i += 1) {
      const colliderHeight = PACK_ARCHETYPES[i].halfExtents.y * 2;
      expect(
        measured[i].height,
        `${measured[i].id} is drawn ${measured[i].height.toFixed(2)} m but its collider is `
        + `${colliderHeight.toFixed(2)} m`,
      ).toBeCloseTo(colliderHeight, 1);
    }
  });

  it('still prefers the MODEL once a key resolves again', () => {
    // The seam runs both ways: the same mock, flipped, must restore the model
    // branch. A suite that can only ever produce the fallback cannot tell the
    // fallback from the fix.
    //
    // The second push changes BOTH the generation and the archetype, because
    // `ensureVisual` reuses a body across a generation change when the archetype
    // is unchanged — that reuse is itself correct and separately pinned.
    const { presenter, camera } = makePresenter();
    state.forceComposite = true;
    presenter.pushSnapshot(snapshot(1, 1 * INTERVAL, [{ i: MOB_SLOT, a: 'pack_common_low', g: 1 }]));
    presenter.present(camera, INTERVAL + 1);
    const asRig = partsOf(presenter.visuals.get(MOB_SLOT)!.mesh).length;

    state.forceComposite = false;
    presenter.pushSnapshot(snapshot(2, INTERVAL * 2, [{ i: MOB_SLOT, a: 'pack_common_mid', g: 2 }]));
    presenter.present(camera, INTERVAL * 2 + 1);
    const asModel = partsOf(presenter.visuals.get(MOB_SLOT)!.mesh).length;

    expect(asRig).toBe(6);
    expect(asModel, 'the mock flipped but the body did not rebuild').toBeGreaterThan(asRig);
  });
});

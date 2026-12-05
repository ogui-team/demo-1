/**
 * Frontier mobs move, and they move for the reason the data says they should.
 *
 * THE SYMPTOM
 * -----------
 * Frontier pack mobs were composite bodies whose parts carried
 * `animation: 'wiggle' | 'float'`, and they stood completely still. The handoff
 * recorded this as "nothing drives the animation", and that was half of it.
 *
 * WHAT WAS ACTUALLY WRONG — three independent breaks, each reproducing the same
 * still picture:
 *
 * 1. The driver could not see them. `EntityRenderer.updateCompositeAnimations`
 *    exists, is correct, and iterates `EntityRenderer`'s own `meshMap`.
 *    `FrontierPackPresenter.buildVisual` adds pack bodies straight to the scene
 *    and never registers them there. A correct driver, correctly ticked, applied
 *    to a population the frontier mobs are not part of.
 * 2. There was almost nothing to drive. Of 24 parts across the four mob prefabs,
 *    exactly ONE was animated — a single `float` orb on the elite. The other
 *    three tiers had no animated part at all, so a perfect wiring fix would have
 *    left three quarters of the population frozen. Measured, not assumed.
 * 3. The tiers were indistinguishable. Separate from motion and covered by
 *    `FrontierPackMobVisuals.test.ts`, but part of the same "the mob work was
 *    believed done" story: every tier rendered 1.80 m tall.
 *
 * These tests are written against the OUTSIDE — sample the real per-frame entry
 * point twice and compare — rather than calling a driver directly. A test that
 * invokes the driver it is testing would pass even if nothing called it, which is
 * break (1) exactly.
 *
 * WHY THIS SUITE FORCES THE COMPOSITE BRANCH
 * ------------------------------------------
 * Since 2026-10-14 the pack draws the prefab's `assetKey` MODEL, and a model has
 * no `compositeAnimation` parts — which is correct and is why the default pack no
 * longer animates. The motion MACHINERY is untouched, still live, and still the
 * only thing that can move a rig, so the rig is what this suite has to drive.
 *
 * The consequence is stated rather than hidden: with the model branch taken,
 * `captureMotionParts` finds nothing and the mob stands still. Adding idle
 * animation to model bodies is its own piece of work and needs a different
 * mechanism from per-part `animation` tags — a swappable model cannot carry them.
 *
 * `resolvePrefabVisualSource` is mocked for exactly that reason, and it is the
 * seam used instead of swapping prefabs or stubbing the builder: the branch
 * decision is the one thing being overridden.
 */

import { beforeAll, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { PACK_ARCHETYPES, PackStateBits } from '@shared/contracts';
import { BUILTIN_PREFABS } from '../../client/src/assets/prefabs';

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

const INTERVAL = 50;

function snapshot(tick: number, timestamp: number, mobs: Array<{ i: number; a?: string; x?: number }>) {
  return {
    tick, timestamp, full: true,
    mobs: mobs.map((mob) => ({
      i: mob.i, g: 1, a: mob.a ?? 'pack_common_low',
      x: mob.x ?? 0, y: 0, z: 0, r: 0, s: PackStateBits.Wander,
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
  root.traverse((c) => { if (c instanceof THREE.Mesh) out.push(c); });
  return out;
}

type Pose = { x: number; y: number; z: number; rz: number };

function poseOf(root: THREE.Object3D): Pose[] {
  return partsOf(root).map((p) => ({ x: p.position.x, y: p.position.y, z: p.position.z, rz: p.rotation.z }));
}

function movedParts(before: Pose[], after: Pose[]): number {
  return before.filter((b, i) => {
    const a = after[i];
    return a && (b.x !== a.x || b.y !== a.y || b.z !== a.z || b.rz !== a.rz);
  }).length;
}

describe('frontier mobs animate', () => {
  it('moves a mob\'s parts between two presents, with no state change in between', () => {
    // The same snapshot, sampled seconds apart. Nothing about the pack changed,
    // so ANY difference in part transforms is animation and nothing else — which
    // is what makes this able to fail when the driver is unwired.
    const { presenter, camera } = makePresenter();
    presenter.pushSnapshot(snapshot(1, INTERVAL, [{ i: 0, a: 'pack_elite' }]));
    presenter.present(camera, INTERVAL + 1);
    const before = poseOf(presenter.visuals.get(0)!.mesh);

    presenter.present(camera, INTERVAL + 4.0);
    const after = poseOf(presenter.visuals.get(0)!.mesh);

    expect(movedParts(before, after), 'the elite stood perfectly still across 3 s').toBeGreaterThan(0);
  });

  it('moves EVERY tier, not just the one that happened to have an animated part', () => {
    // The failure this guards is per-archetype and silent: the elite had one
    // animated orb, the other three had none, and a suite written against the
    // elite alone would be green while three quarters of the population stood
    // rigid. Asserted per archetype so the failure names the tier.
    const { presenter, camera } = makePresenter();
    presenter.pushSnapshot(snapshot(1, INTERVAL, PACK_ARCHETYPES.map((a, i) => ({ i, a: a.id }))));
    presenter.present(camera, INTERVAL + 1);
    const before = PACK_ARCHETYPES.map((_, i) => poseOf(presenter.visuals.get(i)!.mesh));

    presenter.present(camera, INTERVAL + 4.0);
    const after = PACK_ARCHETYPES.map((_, i) => poseOf(presenter.visuals.get(i)!.mesh));

    for (const [i, archetype] of PACK_ARCHETYPES.entries()) {
      const moved = movedParts(before[i], after[i]);
      expect(moved, `${archetype.id} did not move at all — its prefab has no animated part`)
        .toBeGreaterThan(0);
      // And not "every part", which would be a rigid body scaling rather than
      // an animation: the torso must hold still while a limb swings.
      expect(moved, `${archetype.id} moved ALL of its parts, so it is not articulated`)
        .toBeLessThan(after[i].length);
    }
  });

  it('gives every mob prefab at least one animated part, checked at the catalogue', () => {
    // Checked HERE, at the data, rather than only at the draw call. The whole
    // failure was in the prefab data and the draw path had no opinion about it —
    // a mob with no animated part is a perfectly valid, completely still mob as
    // far as the renderer is concerned.
    const inert: string[] = [];
    for (const archetype of PACK_ARCHETYPES) {
      const prefab = (BUILTIN_PREFABS as Record<string, { compositeMesh?: Array<{ animation?: string }> }>)[
        archetype.visualPrefab ?? ''
      ];
      const parts = prefab?.compositeMesh ?? [];
      if (!parts.some((p) => p.animation === 'wiggle' || p.animation === 'float')) {
        inert.push(`${archetype.id} (${archetype.visualPrefab}): ${parts.length} parts, none animated`);
      }
    }
    expect(inert, 'mob prefabs with nothing that can move:\n' + inert.join('\n')).toEqual([]);
  });

  it('does not drift: displacement stays bounded by the animation amplitude', () => {
    // The classic failure of a per-frame driver is a base value written THROUGH
    // instead of copied from, so the animation compounds — the wobble widens
    // every frame and the part walks away from its body.
    //
    // A phase-based check would be fragile: the three sines run at 5, 6 and 1.8
    // with different per-part phases, so there is no `t` at which all of them are
    // simultaneously back at zero. The amplitude bound is the real property and
    // it is phase-independent — a compound would exceed it within a few seconds
    // and never come back.
    const AMPLITUDE = 0.05;
    const { presenter, camera } = makePresenter();
    presenter.pushSnapshot(snapshot(1, INTERVAL, [{ i: 0, a: 'pack_common_high' }]));
    presenter.present(camera, INTERVAL + 1);

    const mesh = presenter.visuals.get(0)!.mesh;
    const parts = partsOf(mesh);
    const authored = parts.map((p) => (p.userData.basePosition as THREE.Vector3).clone());
    const animated = parts.filter((p) => p.userData.compositeAnimation === 'wiggle'
      || p.userData.compositeAnimation === 'float');
    // Precondition: a drift test on a body with nothing moving observes nothing.
    expect(animated.length, 'no part is authored as animated, so drift cannot be observed').toBeGreaterThan(0);

    // A minute of frames. Long enough for any compounding to be unmistakable.
    let worst = 0;
    for (let frame = 1; frame <= 600; frame += 1) {
      presenter.present(camera, INTERVAL + 1 + frame * 0.1);
      for (const [i, part] of parts.entries()) {
        worst = Math.max(
          worst,
          Math.abs(part.position.x - authored[i].x),
          Math.abs(part.position.y - authored[i].y),
          Math.abs(part.position.z - authored[i].z),
        );
      }
    }
    expect(
      worst,
      `a part drifted ${worst.toFixed(3)} m from its authored position; the base is being written through`,
    ).toBeLessThanOrEqual(AMPLITUDE + 1e-6);
  });

  it('re-resolves the moving parts when a recycled slot changes archetype', () => {
    // The motion list is captured at build time, exactly like the tint bases, and
    // for the same reason: a slot recycled from a mob with animated parts into
    // one without would keep animating a body that has nothing to animate — and
    // a slot recycled INTO a mob with animated parts would keep the outgoing
    // mob's part list, animating nothing on the new one.
    const { presenter, camera } = makePresenter();
    presenter.pushSnapshot(snapshot(1, INTERVAL, [{ i: 0, a: 'pack_elite', g: 1 }] as never));
    presenter.present(camera, INTERVAL + 1);
    expect(presenter.visuals.get(0)!.motionParts.length).toBeGreaterThan(0);

    presenter.pushSnapshot(snapshot(2, INTERVAL, [{ i: 0, a: 'pack_common_low', g: 2 }] as never));
    presenter.present(camera, INTERVAL * 2 + 1);

    const visual = presenter.visuals.get(0)!;
    // Identity, not just "something moves". A stale list would still animate —
    // it would animate the OUTGOING body's meshes, which are disposed and no
    // longer in the scene, so the new mob would stand rigid while the driver
    // reported work being done every frame. That is the failure, and "some part
    // moved" cannot see it.
    const currentParts = new Set(partsOf(visual.mesh));
    expect(visual.motionParts.length, 'the rebuilt body has nothing to animate').toBeGreaterThan(0);
    for (const animated of visual.motionParts) {
      expect(
        currentParts.has(animated.mesh),
        'the motion list still points at a mesh from the previous occupant of this slot',
      ).toBe(true);
    }

    const before = poseOf(visual.mesh);
    presenter.present(camera, INTERVAL * 2 + 4.0);
    expect(movedParts(before, poseOf(visual.mesh)), 'the rebuilt body stands still').toBeGreaterThan(0);
  });

  it('freezes a mob past the draw distance, and resumes it on re-entry', () => {
    // Distance is this class's LOD, and a hidden mob is not on screen, so driving
    // its parts is work for nobody. Asserted on the OBSERVABLE — a hidden mob's
    // parts hold still — rather than on the cache, because the cache is populated
    // at build time and the gate is at draw time. Those are different things and a
    // test on the wrong one passes while the work is still being done.
    const { presenter, camera } = makePresenter();
    presenter.pushSnapshot(snapshot(1, INTERVAL, [{ i: 0, a: 'pack_elite', x: 5000 }]));
    presenter.present(camera, INTERVAL + 1);

    const hiddenVisual = presenter.visuals.get(0)!;
    expect(hiddenVisual.mesh.visible, 'the mob is in range, so this test proves nothing').toBe(false);
    const hidden = poseOf(hiddenVisual.mesh);
    presenter.present(camera, INTERVAL + 4.0);
    expect(movedParts(hidden, poseOf(hiddenVisual.mesh)), 'a mob nobody can see is being animated').toBe(0);

    // And it must not stay frozen: a mob that walks back into range has to pick
    // up from the clock, not sit at a stale phase. Moving the mob through a
    // snapshot rather than by writing `mesh.position` — `present()` rewrites that
    // from the snapshot every frame, so a manual write would be undone before it
    // was ever read.
    presenter.pushSnapshot(snapshot(2, INTERVAL, [{ i: 0, a: 'pack_elite', x: 0 }]));
    presenter.present(camera, INTERVAL * 2 + 1);
    const visual = presenter.visuals.get(0)!;
    expect(visual.mesh.visible, 'the mob walked back into range and is still hidden').toBe(true);
    const reentered = poseOf(visual.mesh);
    presenter.present(camera, INTERVAL * 2 + 4.0);
    expect(movedParts(reentered, poseOf(visual.mesh)), 'the mob is visible again but not animating').toBeGreaterThan(0);
  });
});

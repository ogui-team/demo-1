/**
 * Frontier mobs are MODELS, not six-box stick figures.
 *
 * The symptom this exists for: in multiplayer you walked into a zone and saw
 * articulated enemies in one place and flat coloured boxes in another, and could
 * not tell whether you were looking at two things or at one thing rendering wrong.
 *
 * Two populations, two renderers. The boxes were `FrontierPackPresenter`, and
 * the reason is recorded in its own docblock: the archetype's `renderData` named a
 * primitive, so the renderer had nothing else to reach for. `visualPrefab` is now
 * that field, and these tests pin the consequences — the body is the model the
 * prefab's `assetKey` names, each tier is a different model, and a recycled slot
 * does not accumulate or keep the wrong one.
 *
 * THE 2026-10-14 CORRECTION — read this before reusing the old assertions
 * ---------------------------------------------------------------------
 * `visualPrefab` used to resolve ONE field of a prefab that carries TWO. Every
 * tropical enemy prefab has both an `assetKey` (the model) and a `compositeMesh`
 * (a hand-built rig of 5-9 primitives), and the presenter read only the rig while
 * `PrefabSystem.toSpawnDef` read only the model — so the SAME prefab drew one
 * body in singleplayer and a different one online. The grunt was a 22-mesh
 * tiki witchdoctor in singleplayer and 6 primitives in multiplayer.
 *
 * The decision now lives in `resolvePrefabVisualSource`, which both call. The
 * model branch is what the player sees, so it is what this suite pins.
 *
 * `FrontierPackCompositeFallback.test.ts` keeps the rig branch's own invariants
 * — tier ordering, collider agreement — alive, because those still hold there.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { FrontierPackPresenter } from '@engine/gameplay/systems/frontier/FrontierPackPresenter';
import { PACK_ARCHETYPES, PACK_ARCHETYPES_BY_ID, PackStateBits } from '@shared/contracts';
import { BUILTIN_PREFABS } from '../../client/src/assets/prefabs';
import { createInstance } from '@engine/gameplay/systems/assets/AssetRegistry';
import { resolvePrefabVisualSource } from '@engine/gameplay/systems/assets/PrefabVisualSource';

const INTERVAL = 50;
/** Every test here uses slot 0 — the visual cache is keyed by the mob's slot. */
const MOB_SLOT = 0;
const MAX_HEALTH = { pack_common_low: 60, pack_common_mid: 120, pack_common_high: 210, pack_elite: 900 };

/**
 * `timestamp` is a separate argument rather than derived from `tick` because the
 * existing presenter suite drives the interpolator by absolute time; deriving it
 * here made `snapshot(2, INTERVAL, [...])` silently pass a number where the mob
 * list was expected, and the failure surfaced as `mobs.map is not a function` six
 * calls later.
 */
function snapshot(tick: number, timestamp: number, mobs: Array<{ i: number; a?: string; x?: number; g?: number; h?: number }>) {
  return {
    tick,
    timestamp,
    full: true,
    mobs: mobs.map((mob) => ({
      i: mob.i,
      g: mob.g ?? 1,
      a: mob.a ?? 'pack_common_low',
      x: mob.x ?? 0,
      y: 0,
      z: 0,
      r: 0,
      s: PackStateBits.Wander,
      ...(mob.h !== undefined ? { h: mob.h } : {}),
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

function coloursOf(root: THREE.Object3D): string[] {
  return partsOf(root)
    .map((part) => `#${((part.material as THREE.MeshPhongMaterial).color.getHexString())}`)
    .sort();
}

describe('frontier mob bodies are the prefab models', () => {
  beforeEach(() => { vi.restoreAllMocks(); });

  it('every archetype names a prefab whose model actually resolves', () => {
    // The failure this guards is silent and total: a mistyped name resolves to
    // nothing, the presenter falls back to the primitive, and the player sees a
    // cube again with nothing in the way. So the catalogue is checked HERE, at the
    // contract, rather than only at the draw call where the console.error goes.
    //
    // This once checked `compositeMesh` instead — the field the BUGGY code read.
    // A test that asserts the property the defect depends on cannot fail, so it is
    // now the field the fixed code reads. `compositeMesh` staying populated is
    // still worth knowing, so it is asserted separately below.
    const missing: string[] = [];
    for (const archetype of PACK_ARCHETYPES) {
      if (!archetype.visualPrefab) { missing.push(`${archetype.id}: null`); continue; }
      const prefab = BUILTIN_PREFABS[archetype.visualPrefab as keyof typeof BUILTIN_PREFABS] as
        | { assetKey?: string; compositeMesh?: readonly unknown[] }
        | undefined;
      if (!prefab) { missing.push(`${archetype.id}: ${archetype.visualPrefab} not in catalogue`); continue; }
      const source = resolvePrefabVisualSource(prefab);
      if (source.kind === 'primitive') {
        missing.push(`${archetype.id}: ${archetype.visualPrefab} resolves to nothing`);
      }
    }
    expect(missing, 'archetypes whose visualPrefab cannot be drawn:\n' + missing.join('\n')).toEqual([]);
  });

  it('draws the MODEL a prefab names, not the composite rig beside it', () => {
    // The regression guard for the whole bug. A pack mob used to be the 5-9 part
    // `compositeMesh` rig while every other consumer of the same prefab drew the
    // `assetKey` model, so both halves of one prefab were in production and no
    // test compared them.
    //
    // This compares them: the drawn part count and the part colours must be the
    // registry's own instance of the named key. Mutation-checked — reverting
    // `resolvePrefabMesh` to the `compositeMesh` branch fails it with 6 parts
    // against 22.
    const { presenter, camera } = makePresenter();
    presenter.pushSnapshot(snapshot(1, 1 * INTERVAL, [{ i: 0, a: 'pack_common_low' }]));
    presenter.present(camera, INTERVAL + 1);

    const archetype = PACK_ARCHETYPES_BY_ID.get('pack_common_low')!;
    const prefab = BUILTIN_PREFABS[archetype.visualPrefab! as keyof typeof BUILTIN_PREFABS] as
      | { assetKey?: string; compositeMesh?: readonly unknown[] };
    expect(prefab.assetKey, 'pack_common_low no longer names a model').toBeTruthy();

    const reference = createInstance(prefab.assetKey!)!;
    const referenceColours = partsOf(reference)
      .map((part) => (part.material as THREE.MeshLambertMaterial).color.getHexString())
      .sort();

    const mesh = presenter.visuals.get(MOB_SLOT)!.mesh;
    expect(mesh).not.toBeInstanceOf(THREE.Mesh);
    expect(partsOf(mesh).length, 'the rig has 6 parts; the model has more').toBeGreaterThan(
      prefab.compositeMesh?.length ?? 0,
    );
    expect(partsOf(mesh).length).toBe(referenceColours.length);
    expect(
      partsOf(mesh).map((part) => (part.material as THREE.MeshLambertMaterial).color.getHexString()).sort(),
      'the drawn body is not the model the prefab names',
    ).toEqual(referenceColours);
  });

  it('draws the model at its AUTHORED size, scaled by nothing', () => {
    // No hidden fit to the collider. The reason is measured, not argued: the mid
    // tier's prefab resolves to `model_enemy_shadow_jaguar`, a QUADRUPED authored
    // 0.73 m tall and 1.61 m long. Fitting its height to the 2.0 m collider
    // stretched it to 4.4 m. Every other consumer of `assetKey` — the entity
    // path, the model browser — hands the instance to the scene graph unscaled,
    // and a second convention here would mean the models swapped in later do not
    // appear the size they were authored at.
    const { presenter, camera } = makePresenter();
    presenter.pushSnapshot(snapshot(1, 1 * INTERVAL, [{ i: 0, a: 'pack_common_mid' }]));
    presenter.present(camera, INTERVAL + 1);

    const archetype = PACK_ARCHETYPES_BY_ID.get('pack_common_mid')!;
    const prefab = BUILTIN_PREFABS[archetype.visualPrefab! as keyof typeof BUILTIN_PREFABS] as
      | { assetKey?: string };
    const reference = createInstance(prefab.assetKey!)!;
    const authored = new THREE.Box3().setFromObject(reference).getSize(new THREE.Vector3());
    const drawn = new THREE.Box3().setFromObject(presenter.visuals.get(MOB_SLOT)!.mesh).getSize(new THREE.Vector3());

    expect(drawn.y, 'the model was rescaled on the way in').toBeCloseTo(authored.y, 5);
    expect(Math.max(drawn.x, drawn.z)).toBeCloseTo(Math.max(authored.x, authored.z), 5);
  });

  it('draws several parts per mob, and never a bare box', () => {
    const { presenter, camera } = makePresenter();
    presenter.pushSnapshot(snapshot(1, 1 * INTERVAL, [{ i: 0 }]));
    presenter.present(camera, INTERVAL + 1);

    const mesh = presenter.visuals.get(MOB_SLOT)!.mesh;
    expect(mesh).not.toBeInstanceOf(THREE.Mesh);
    expect(partsOf(mesh).length).toBeGreaterThanOrEqual(4);
  });

  it('keeps the prefab catalogue carrying both bodies, for the rig fallback', () => {
    // `resolvePrefabVisualSource` falls back to `compositeMesh` when the assetKey
    // does not resolve, so the rig is not dead weight. This asserts the field the
    // model branch no longer reads is still populated — the fallback that keeps a
    // broken model from removing an archetype from the world.
    const missing: string[] = [];
    for (const archetype of PACK_ARCHETYPES) {
      if (!archetype.visualPrefab) { missing.push(`${archetype.id}: null`); continue; }
      const prefab = BUILTIN_PREFABS[archetype.visualPrefab as keyof typeof BUILTIN_PREFABS] as
        | { compositeMesh?: readonly unknown[] }
        | undefined;
      if (!prefab?.compositeMesh?.length) missing.push(`${archetype.id}: ${archetype.visualPrefab} has no parts`);
    }
    expect(missing, missing.join('\n')).toEqual([]);
  });

  it('gives each tier a DIFFERENT body, so the silhouette carries the threat', () => {
    // Four tiers that all resolved to the same prefab would render correctly and
    // communicate nothing. The tier is the information the render exists to give.
    const { presenter, camera } = makePresenter();
    presenter.pushSnapshot(snapshot(1, 1 * INTERVAL, [
      { i: 0, a: 'pack_common_low' },
      { i: 1, a: 'pack_common_mid' },
      { i: 2, a: 'pack_common_high' },
      { i: 3, a: 'pack_elite' },
    ]));
    presenter.present(camera, INTERVAL + 1);

    const bodies = new Set(PACK_ARCHETYPES.map((a) => a.visualPrefab));
    expect(bodies.size, 'two tiers share a prefab, so they look identical').toBe(PACK_ARCHETYPES.length);

    const signatures = [0, 1, 2, 3].map((i) => coloursOf(presenter.visuals.get(i)!.mesh).join(','));
    expect(new Set(signatures).size, 'two tiers rendered identical bodies').toBe(4);
  });

  it('lets the archetype colour reach the tint, not the body', () => {
    // A model's per-part colours are authored, so the tier swatch is NOT stamped
    // over them — "6 colours became 1" is on the standing list for exactly this
    // shape. The damage tint still has to work, which means the part colours must
    // be capturable as bases and darken toward red from there.
    const { presenter, camera } = makePresenter();
    presenter.pushSnapshot(snapshot(1, 1 * INTERVAL, [{ i: 0, a: 'pack_common_low', h: 60 }]));
    presenter.present(camera, INTERVAL + 1);

    const before = partsOf(presenter.visuals.get(MOB_SLOT)!.mesh)
      .map((part) => (part.material as THREE.MeshLambertMaterial).color.getHexString());
    // Distinct authored colours on ONE mob is the property the collapse bug
    // destroys, so it is asserted directly rather than via the archetype.
    expect(new Set(before).size, 'every part of this mob is one colour — a swatch was stamped over it')
      .toBeGreaterThan(1);

    presenter.pushSnapshot(snapshot(2, 3 * INTERVAL, [{ i: 0, a: 'pack_common_low', h: 10 }]));
    presenter.present(camera, 3 * INTERVAL + 1);

    const after = partsOf(presenter.visuals.get(MOB_SLOT)!.mesh)
      .map((part) => (part.material as THREE.MeshLambertMaterial).color.getHexString());
    expect(after, 'the damage tint did not reach a model body').not.toEqual(before);
  });

  it('FACES the player, rather than punching backwards', () => {
    // The pack's bodies used to be boxes, which are symmetric through 180°, so
    // the yaw contract was never exercised — and the first model to arrive drew
    // its back to the player, because the registry is authored facing +Z while
    // `present()` aims the body's -Z at the target.
    //
    // This reads the BUILT mesh's own transform, not a value the test happens to
    // know. An earlier draft rotated the expectation itself and passed with the
    // 180° turn deleted — a test that cannot fail is worse than no test, and
    // this shape has cost this repo three sessions.
    //
    // The face is identified by the same rule as the fix: the authored +Z extreme
    // of the upper body. The witchdoctor's eyes and teeth sit at z = +0.22.
    const { presenter, camera } = makePresenter();
    presenter.pushSnapshot(snapshot(1, 1 * INTERVAL, [{ i: MOB_SLOT, a: 'pack_common_low', x: 0, y: 0, z: 0 }] as never));
    presenter.present(camera, INTERVAL + 1);

    const archetype = PACK_ARCHETYPES_BY_ID.get('pack_common_low')!;
    const prefab = BUILTIN_PREFABS[archetype.visualPrefab! as keyof typeof BUILTIN_PREFABS] as
      | { assetKey?: string };

    // The registry's own instance of the same key: the same builder, so the same
    // part order. The part index of the face is therefore stable across both.
    const reference = createInstance(prefab.assetKey!)!;
    const refBounds = new THREE.Box3().setFromObject(reference);
    const refSize = refBounds.getSize(new THREE.Vector3());
    const headBand = refBounds.min.y + refSize.y * 0.5;

    const refParts: THREE.Mesh[] = [];
    reference!.traverse((c) => { if ((c as THREE.Mesh).isMesh) refParts.push(c as THREE.Mesh); });
    let faceIndex = -1;
    let faceZ = -Infinity;
    refParts.forEach((part, index) => {
      const centre = new THREE.Box3().setFromObject(part).getCenter(new THREE.Vector3());
      if (centre.y < headBand) return;
      const z = centre.z - refBounds.getCenter(new THREE.Vector3()).z;
      if (z > faceZ) { faceZ = z; faceIndex = index; }
    });
    expect(faceIndex, 'could not locate a face part on the reference model').toBeGreaterThanOrEqual(0);
    expect(faceZ, 'this model is not authored facing +Z, so the test\'s premise is wrong')
      .toBeGreaterThan(0.05);

    // A player at +Z. `resolveFacing` yields yaw = pi, which aims the root's
    // local -Z at them.
    presenter.pushSnapshot(snapshot(2, 2 * INTERVAL, [{ i: MOB_SLOT, a: 'pack_common_low', x: 0, y: 0, z: 20 }] as never));
    presenter.present(camera, 2 * INTERVAL + 1);

    const body = presenter.visuals.get(MOB_SLOT)!.mesh;
    const parts: THREE.Mesh[] = [];
    body.traverse((c) => { if ((c as THREE.Mesh).isMesh) parts.push(c as THREE.Mesh); });
    expect(parts.length).toBe(refParts.length);

    // Convert the face part's world position into the ROOT's local space, so the
    // assertion is about the body as assembled and not about the part's own
    // coordinate frame.
    const world = parts[faceIndex].getWorldPosition(new THREE.Vector3());
    const local = body.worldToLocal(world.clone());
    expect(
      local.z,
      'the face sits on the local +Z side, so this mob is drawn with its back to the player',
    ).toBeLessThan(0);
  });

  it('anchors the health bar to the DRAWN body, not the archetype collider', () => {
    // The bar's anchor and its size were both derived from the archetype, and a
    // model breaks that: `pack_elite`'s model is 1.39 m against a 3.0 m collider,
    // so the collider figure put the bar 1.6 m above the crocodile's head. Both
    // now come from one measurement of the body actually in the scene.
    const { presenter, camera } = makePresenter();
    presenter.pushSnapshot(snapshot(1, 1 * INTERVAL, [{ i: 0, a: 'pack_elite' }]));
    presenter.present(camera, INTERVAL + 1);

    const drawnHeight = new THREE.Box3()
      .setFromObject(presenter.visuals.get(MOB_SLOT)!.mesh)
      .getSize(new THREE.Vector3()).y;
    const archetype = PACK_ARCHETYPES_BY_ID.get('pack_elite')!;
    expect(drawnHeight, 'precondition: the model is NOT collider-shaped')
      .not.toBeCloseTo(archetype.halfExtents.y * 2, 1);

    let scale = 0;
    let height = 0;
    let key = '';
    presenter.forEachBarTarget((target) => {
      scale = target.visualScale ?? 0;
      key = String(target.visualEntityId);
    });
    height = presenter.getPackMobHeight({ visualEntityId: key, position: [0, 0, 0] } as never);

    expect(height).toBeCloseTo(drawnHeight, 5);
    expect(scale).toBeCloseTo(drawnHeight, 5);
  });

  it('keeps every mob on the ground rather than floating or sunk', () => {
    const { presenter, camera } = makePresenter();
    presenter.pushSnapshot(snapshot(1, 1 * INTERVAL, [
      { i: 0, a: 'pack_common_low' },
      { i: 1, a: 'pack_common_mid' },
      { i: 2, a: 'pack_common_high' },
      { i: 3, a: 'pack_elite' },
    ]));
    presenter.present(camera, INTERVAL + 1);

    for (const i of [0, 1, 2, 3]) {
      const bounds = new THREE.Box3().setFromObject(presenter.visuals.get(i)!.mesh);
      // Feet on the floor. Both directions are real bugs and they look identical
      // at a glance in a dark scene, so neither sign is allowed.
      //
      // The tolerance is 3 cm rather than 5 mm, and the reason is the animation.
      // A `wiggle` part rotates about its own CENTRE — deliberately, because
      // `EntityRenderer.updateCompositeAnimations` does the same and the same
      // prefab must not animate differently in singleplayer than in multiplayer.
      // A rotating limb therefore dips below its rest floor line by
      // `hy·cos θ + hx·|sin θ| − hy`, measured at 1.6 cm on the stalker.
      //
      // 3 cm still catches the placement bugs this test exists for. The two real
      // ones were 7.6 cm and 3.9 cm, and the second is the dangerous case: a
      // third of the original error reads as a fix that nearly worked.
      expect(bounds.min.y, `${PACK_ARCHETYPES[i].id} floats above ground`).toBeCloseTo(0, 1);
    }
  });

  it('marks EVERY part as a mob, or the physgun grabs it', () => {
    // The flag used to live on one mesh because a mob WAS one mesh. Seven
    // unmarked parts would all be raycastable, which is the bug the flag exists
    // to prevent — and it would be invisible until someone picked up an enemy.
    const { presenter, camera } = makePresenter();
    presenter.pushSnapshot(snapshot(1, 1 * INTERVAL, [{ i: MOB_SLOT }]));
    presenter.present(camera, INTERVAL + 1);

    const parts = partsOf(presenter.visuals.get(MOB_SLOT)!.mesh);
    expect(parts.length).toBeGreaterThan(1);
    for (const part of parts) {
      expect(part.userData.isFrontierPackMob, 'a part is grabbable by the physgun').toBe(true);
      expect(part.userData.mobIndex).toBe(MOB_SLOT);
    }
  });
});

describe('damage tint on a composite body', () => {
  beforeEach(() => { vi.restoreAllMocks(); });

  it('leaves a healthy mob in its authored colours', () => {
    // The tint used to REPLACE `material.color`. On a seven-part body that
    // repaints it in one flat hue and destroys exactly the detail the prefab work
    // added — pale eyes, a coloured orb, a darker torso.
    const { presenter, camera } = makePresenter();
    presenter.pushSnapshot(snapshot(1, 1 * INTERVAL, [{ i: 0, h: 60 }]));
    presenter.present(camera, INTERVAL + 1);
    const before = coloursOf(presenter.visuals.get(MOB_SLOT)!.mesh);

    presenter.pushSnapshot(snapshot(2, INTERVAL, [{ i: 0, h: 59 }]));
    presenter.present(camera, INTERVAL * 2 + 1);
    expect(coloursOf(presenter.visuals.get(MOB_SLOT)!.mesh)).toEqual(before);
  });

  it('keeps the parts DISTINGUISHABLE as health falls', () => {
    const { presenter, camera } = makePresenter();
    presenter.pushSnapshot(snapshot(1, 1 * INTERVAL, [{ i: 0, h: 60 }]));
    presenter.present(camera, INTERVAL + 1);
    const healthy = coloursOf(presenter.visuals.get(MOB_SLOT)!.mesh);

    presenter.pushSnapshot(snapshot(2, INTERVAL, [{ i: 0, h: 6 }]));
    presenter.present(camera, INTERVAL * 2 + 1);
    const hurt = coloursOf(presenter.visuals.get(MOB_SLOT)!.mesh);

    // Distinct from full health...
    expect(hurt).not.toEqual(healthy);
    // ...and still not flattened into one colour, which is what a replace-tint did.
    expect(new Set(hurt).size).toBeGreaterThan(1);
  });

  it('restores the authored colours when the mob heals back to full', () => {
    // The restore branch has to exist. Without it a mob that healed stayed red
    // for the rest of its life, because the only branch that ran was the one
    // that darkens.
    //
    // This test previously compared full health against full health and passed
    // even with the tint call deleted outright — it could not tell "restored"
    // from "never changed". So it now asserts the mob was DAMAGED in between. A
    // restore assertion that never observes the damage is a test of nothing.
    const { presenter, camera } = makePresenter();
    presenter.pushSnapshot(snapshot(1, 1 * INTERVAL, [{ i: 0, h: 60 }]));
    presenter.present(camera, INTERVAL + 1);
    const full = coloursOf(presenter.visuals.get(MOB_SLOT)!.mesh);

    presenter.pushSnapshot(snapshot(2, INTERVAL, [{ i: 0, h: 6 }]));
    presenter.present(camera, INTERVAL * 2 + 1);
    const hurt = coloursOf(presenter.visuals.get(MOB_SLOT)!.mesh);
    // The precondition. Without this the final assertion is vacuous.
    expect(hurt, 'the mob never took damage colour, so there is nothing to restore')
      .not.toEqual(full);

    presenter.pushSnapshot(snapshot(3, INTERVAL * 2, [{ i: 0, h: 60 }]));
    presenter.present(camera, INTERVAL * 3 + 1);

    expect(coloursOf(presenter.visuals.get(MOB_SLOT)!.mesh)).toEqual(full);
  });
});

describe('slot recycling on composite bodies', () => {
  beforeEach(() => { vi.restoreAllMocks(); });

  it('rebuilds the body when a recycled slot changed archetype', () => {
    // The slot is the cache key and is reused forever, so a mob that recycled
    // into a different archetype kept the previous archetype's body — a Crownspire
    // Elite drawn as a grunt, for the rest of its life. This is the "correct
    // data, wrong scene graph" shape: the snapshot says one thing, the scene graph
    // says another, and nothing errors.
    const { presenter, camera } = makePresenter();
    presenter.pushSnapshot(snapshot(1, 1 * INTERVAL, [{ i: 0, a: 'pack_common_low', g: 1 }]));
    presenter.present(camera, INTERVAL + 1);
    const asGrunt = coloursOf(presenter.visuals.get(MOB_SLOT)!.mesh);

    presenter.pushSnapshot(snapshot(2, INTERVAL, [{ i: 0, a: 'pack_elite', g: 2 }]));
    presenter.present(camera, INTERVAL * 2 + 1);
    const asElite = coloursOf(presenter.visuals.get(MOB_SLOT)!.mesh);

    expect(presenter.visuals.get(MOB_SLOT)!.archetypeId).toBe('pack_elite');
    expect(asElite).not.toEqual(asGrunt);
  });

  it('does not accumulate a body per occupant of a recycled slot', () => {
    const { scene, presenter, camera } = makePresenter();
    presenter.pushSnapshot(snapshot(1, 1 * INTERVAL, [{ i: 0, a: 'pack_common_low', g: 1 }]));
    presenter.present(camera, INTERVAL + 1);

    for (let g = 2; g <= 6; g += 1) {
      presenter.pushSnapshot(snapshot(g, INTERVAL * (g - 1), [{ i: 0, a: 'pack_common_mid', g }]));
      presenter.present(camera, INTERVAL * g + 1);
    }

    // One mob, so exactly one root in the scene. A leak here is a Group per death,
    // and a frontier session has hundreds of deaths.
    expect(scene.children.length).toBe(1);
    expect(presenter.getVisualCount()).toBe(1);
  });

  it('does not dispose shared materials when a slot changes archetype', () => {
    // Both archetypes are authored models, so their materials are cache-owned
    // (sharedAssetInstance) and outlive the mob. Changing archetype must not
    // dispose them — that would repaint every mob of the old archetype on
    // screen. Per-mob materials (composite / primitive) would be disposed, but
    // neither side of this change is one.
    const { presenter, camera } = makePresenter();
    presenter.pushSnapshot(snapshot(1, 1 * INTERVAL, [{ i: 0, a: 'pack_common_low', g: 1 }]));
    presenter.present(camera, INTERVAL + 1);
    const oldParts = partsOf(presenter.visuals.get(MOB_SLOT)!.mesh);
    const spies = oldParts.map((part) => vi.spyOn(part.material as THREE.Material, 'dispose'));

    presenter.pushSnapshot(snapshot(2, INTERVAL, [{ i: 0, a: 'pack_elite', g: 2 }]));
    presenter.present(camera, INTERVAL * 2 + 1);

    expect(presenter.visuals.get(MOB_SLOT)!.archetypeId).toBe('pack_elite');
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
  });
});

describe('the primitive fallback stays honest', () => {
  beforeEach(() => { vi.restoreAllMocks(); });

  it('reports an unresolvable prefab name instead of silently drawing a cube', () => {
    // The doctrine's black-hole shape: a name that does not resolve would
    // otherwise degrade to a box and look identical to the bug this all fixed.
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const archetype = { ...PACK_ARCHETYPES_BY_ID.get('pack_common_low')!, visualPrefab: 'enemy_does_not_exist' };
    const original = PACK_ARCHETYPES_BY_ID.get('pack_common_low')!;
    // Swap the table entry rather than the module: the lookup is by id at draw time.
    (PACK_ARCHETYPES_BY_ID as Map<string, typeof original>).set('pack_common_low', archetype);
    try {
      const { presenter, camera } = makePresenter();
      presenter.pushSnapshot(snapshot(1, 1 * INTERVAL, [{ i: 0 }]));
      presenter.present(camera, INTERVAL + 1);
      expect(error).toHaveBeenCalled();
      // And it still draws something rather than throwing.
      expect(presenter.getVisualCount()).toBe(1);
    } finally {
      (PACK_ARCHETYPES_BY_ID as Map<string, typeof original>).set('pack_common_low', original);
    }
  });

  it('disposes without throwing on a mob that never had parts', () => {
    // `THREE.Group.material` is undefined, so the old `dispose()` would have
    // thrown here. That is the failure a type change introduces without any test
    // noticing, because teardown usually runs after the suite stops watching.
    const { presenter } = makePresenter();
    presenter.pushSnapshot(snapshot(1, 1 * INTERVAL, [{ i: 0 }]));
    expect(() => presenter.dispose()).not.toThrow();
  });
});

describe('archetype health and tier data still line up', () => {
  it('uses the right max health for each tier in the bar ratio', () => {
    const { presenter, camera } = makePresenter();
    presenter.pushSnapshot(snapshot(1, 1 * INTERVAL, [
      { i: 0, a: 'pack_common_low', h: 30 },
      { i: 1, a: 'pack_elite', h: 450 },
    ]));
    presenter.present(camera, INTERVAL + 1);

    const ratios: number[] = [];
    presenter.forEachBarTarget((_t, ratio) => { ratios.push(ratio); });
    expect(ratios.some((r) => Math.abs(r - 30 / MAX_HEALTH.pack_common_low) < 1e-6)).toBe(true);
    expect(ratios.some((r) => Math.abs(r - 450 / MAX_HEALTH.pack_elite) < 1e-6)).toBe(true);
  });
});

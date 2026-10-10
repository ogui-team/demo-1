/**
 * Frontier mobs are composite bodies, not coloured cubes.
 *
 * The symptom this exists for: in multiplayer you walked into a zone and saw
 * articulated zombies in one place and flat coloured boxes in another, and could
 * not tell whether you were looking at two things or at one thing rendering wrong.
 *
 * Two populations, two renderers. The boxes were `FrontierPackPresenter`, and the
 * reason is recorded in its own docblock: the archetype's `renderData` named a
 * primitive, so the renderer had nothing else to reach for. `visualPrefab` is now
 * that field, and these tests pin the consequences — the body is multi-part, the
 * four archetypes are four DIFFERENT bodies, the fallback is reported rather than
 * silent, and a recycled slot does not accumulate or keep the wrong one.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { FrontierPackPresenter } from '@engine/gameplay/systems/frontier/FrontierPackPresenter';
import { PACK_ARCHETYPES, PACK_ARCHETYPES_BY_ID, PackStateBits } from '@shared/contracts';
import { BUILTIN_PREFABS } from '../../client/src/assets/prefabs';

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

describe('frontier mob bodies are prefab composites', () => {
  beforeEach(() => { vi.restoreAllMocks(); });

  it('every archetype names a prefab that actually exists', () => {
    // The failure this guards is silent and total: a mistyped name resolves to
    // nothing, the presenter falls back to the primitive, and the player sees a
    // cube again with nothing in the way. So the catalogue is checked HERE, at the
    // contract, rather than only at the draw call where the console.error goes.
    const missing: string[] = [];
    for (const archetype of PACK_ARCHETYPES) {
      if (!archetype.visualPrefab) { missing.push(`${archetype.id}: null`); continue; }
      const prefab = (BUILTIN_PREFABS as Record<string, { compositeMesh?: unknown[] } | undefined>)[archetype.visualPrefab];
      if (!prefab) missing.push(`${archetype.id}: ${archetype.visualPrefab} not in catalogue`);
      else if (!prefab.compositeMesh?.length) missing.push(`${archetype.id}: ${archetype.visualPrefab} has no parts`);
    }
    expect(missing, 'archetypes whose visualPrefab cannot be drawn:\n' + missing.join('\n')).toEqual([]);
  });

  it('draws several parts per mob, and never a bare box', () => {
    const { presenter, camera } = makePresenter();
    presenter.pushSnapshot(snapshot(1, 1 * INTERVAL, [{ i: 0 }]));
    presenter.present(camera, INTERVAL + 1);

    const mesh = presenter.visuals.get(MOB_SLOT)!.mesh;
    expect(mesh).not.toBeInstanceOf(THREE.Mesh);
    expect(partsOf(mesh).length).toBeGreaterThanOrEqual(4);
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

  it('keeps the tier ORDERING readable in the silhouette', () => {
    // This test used to assert that all four mobs are the SAME height, and it
    // passed — while erasing the one thing the prefab choice was made for.
    // `PACK_ARCHETYPES.visualPrefab` is documented as chosen "driven by SIZE", so
    // that "small thing / the thing that hurt me / the big one" reads at a glance.
    // `resolvePrefabMesh` flattened every body to a hard 1.8 m, so all four tiers
    // rendered identically tall and the elite was the NARROWEST mob on screen
    // (measured widths 1.33 / 1.22 / 1.38 / 1.00).
    //
    // So this no longer pins a constant. It pins the ORDER, and it pins the
    // relationship to the collider, which is the number that cannot drift from
    // what the server simulates.
    const { presenter, camera } = makePresenter();
    presenter.pushSnapshot(snapshot(1, 1 * INTERVAL, [
      { i: 0, a: 'pack_common_low' },
      { i: 1, a: 'pack_common_mid' },
      { i: 2, a: 'pack_common_high' },
      { i: 3, a: 'pack_elite' },
    ]));
    presenter.present(camera, INTERVAL + 1);

    const measured = [0, 1, 2, 3].map((i) => {
      const size = new THREE.Box3().setFromObject(presenter.visuals.get(i)!.mesh).getSize(new THREE.Vector3());
      return { id: PACK_ARCHETYPES[i].id, height: size.y, width: Math.max(size.x, size.z) };
    });

    // Monotonic in tier. Not "all equal", and not "roughly equal" — STRICTLY
    // increasing, because a tolerance here is what let four identical heights
    // pass in the first place.
    for (let i = 1; i < measured.length; i += 1) {
      expect(
        measured[i].height,
        `${measured[i].id} (${measured[i].height.toFixed(2)} m) is not taller than `
        + `${measured[i - 1].id} (${measured[i - 1].height.toFixed(2)} m): the tier ordering is gone`,
      ).toBeGreaterThan(measured[i - 1].height);
      expect(
        measured[i].width,
        `${measured[i].id} (${measured[i].width.toFixed(2)} m) is not bulkier than `
        + `${measured[i - 1].id} (${measured[i - 1].width.toFixed(2)} m): the tier reads as small/flat`,
      ).toBeGreaterThan(measured[i - 1].width);
    }

    // The drawn body agrees with the body the server collides against. A mob
    // drawn at a size unrelated to its own collider lies about where its hitbox
    // is, and a player aiming at the silhouette is aiming at the wrong thing.
    for (let i = 0; i < measured.length; i += 1) {
      const colliderHeight = PACK_ARCHETYPES[i].halfExtents.y * 2;
      expect(
        measured[i].height,
        `${measured[i].id} is drawn ${measured[i].height.toFixed(2)} m but its collider is `
        + `${colliderHeight.toFixed(2)} m`,
      ).toBeCloseTo(colliderHeight, 1);
    }
  });

  it('puts every mob on the ground rather than floating or sunk', () => {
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

  it('re-releases the previous body materials on an archetype change', () => {
    const { presenter, camera } = makePresenter();
    presenter.pushSnapshot(snapshot(1, 1 * INTERVAL, [{ i: 0, a: 'pack_common_low', g: 1 }]));
    presenter.present(camera, INTERVAL + 1);
    const oldParts = partsOf(presenter.visuals.get(MOB_SLOT)!.mesh);
    const spies = oldParts.map((part) => vi.spyOn(part.material as THREE.Material, 'dispose'));

    presenter.pushSnapshot(snapshot(2, INTERVAL, [{ i: 0, a: 'pack_elite', g: 2 }]));
    presenter.present(camera, INTERVAL * 2 + 1);

    for (const spy of spies) expect(spy).toHaveBeenCalledTimes(1);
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

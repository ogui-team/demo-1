/**
 * The render-side game-feel modules: dismemberment, the blood field, the ground
 * cursor decal, and the game cursor's CSS contract.
 *
 * Separate from `GameFeelSystems` because these three construct `THREE` objects
 * and add them to scenes. If a scene-graph assumption here is wrong, the failure
 * belongs to this file alone.
 */

import { describe, it, expect, beforeEach } from 'vitest';
import * as THREE from 'three';

import {
  clearDismemberments,
  dismemberLimb,
  DISMEMBER_TAG,
  DISMEMBER_LIMB_ID_TAG,
  LIMB_HEAD,
  activeDismembermentCount,
  getDismembermentDiagnostics,
  setDismembermentGround,
  updateDismemberments,
} from '@engine/2-systems/render/Dismemberment';

import {
  activeBloodSplatCount,
  clearBloodSplats,
  getBloodSplatDiagnostics,
  isDepthReconstructionAvailable,
  setDepthReconstructionAvailable,
  spawnHitSplat,
  spawnKillSplat,
  updateBloodSplats,
} from '@engine/2-systems/render/BloodSplatField';

import { GAME_CURSOR_STYLE } from '@engine/2-systems/render/GameCursor';

// ─── Dismemberment ───────────────────────────────────────────────────────────

/** The detached parts, as meshes. `container.children[0]` is the BODY root. */
function detachedParts(container: THREE.Group): THREE.Mesh[] {
  return container.children.filter((child): child is THREE.Mesh => child instanceof THREE.Mesh);
}

describe('dismemberment', () => {
  /**
   * A stand-in for the mob prefab: a root group with a tagged skull and jaw, and
   * nothing else. Exactly the structure `createDummyPrefabObject` produces around
   * the head, because the tag search is all that matters here.
   *
   * TWO tags per mesh, and that is the current contract. It used to be one
   * (`DISMEMBER_HEAD_TAG = true`) back when a cut could only ever mean "the head";
   * the API was generalised to `dismemberLimb` with a limb id so one call can take
   * a whole arm, and this fixture was never moved across. `dismemberLimb` matches
   * on `DISMEMBER_TAG` AND the id, so tagging only the first silently detaches
   * nothing — which is how thirteen tests in this file came to fail with
   * `dismemberHead is not a function` and then, once the name was fixed, with a
   * zero that looked like a physics bug.
   */
  function makeBody(): { root: THREE.Group; container: THREE.Group; head: THREE.Mesh; jaw: THREE.Mesh } {
    const container = new THREE.Group();
    const root = new THREE.Group();
    container.add(root);

    const geometry = new THREE.BoxGeometry(0.3, 0.3, 0.3);
    const material = new THREE.MeshBasicMaterial();

    const tag = (mesh: THREE.Mesh): void => {
      mesh.userData[DISMEMBER_TAG] = true;
      mesh.userData[DISMEMBER_LIMB_ID_TAG] = LIMB_HEAD;
    };

    const head = new THREE.Mesh(geometry, material);
    tag(head);
    head.position.set(0, 1.8, 0);
    root.add(head);

    const jaw = new THREE.Mesh(geometry, material);
    tag(jaw);
    jaw.position.set(0, 1.62, 0.05);
    root.add(jaw);

    return { root, container, head, jaw };
  }

  beforeEach(() => {
    clearDismemberments();
    setDismembermentGround(null);
  });

  it('finds nothing on a body with no tagged head', () => {
    const container = new THREE.Group();
    const root = new THREE.Group();
    container.add(root);
    root.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial()));

    // An authored .glb with no tag: the honest answer is zero, not a search that
    // grabs whichever mesh happens to be highest.
    expect(dismemberLimb(root, container, 0, 0)).toBe(0);
  });

  it('detaches every tagged part and hides it on the body', () => {
    const { root, container, head, jaw } = makeBody();
    expect(dismemberLimb(root, container, 1, 0)).toBe(2);

    expect(head.visible).toBe(false);
    expect(jaw.visible).toBe(false);
    expect(activeDismembermentCount()).toBe(2);
    // `container.children` also holds the body root, so the count has to be of the
    // MESHES. Reading `children.length` here counts the corpse's own group and
    // passes for the wrong reason — or fails for the wrong reason, which is worse.
    expect(detachedParts(container)).toHaveLength(2);
  });

  it('only searches the subtree it was given, not the whole scene', () => {
    const { root, container } = makeBody();
    const other = makeBody();
    other.root.position.set(50, 0, 0);
    container.add(other.root);

    expect(dismemberLimb(root, container, 1, 0)).toBe(2);
    // The neighbouring mob keeps its head.
    expect(other.head.visible).toBe(true);
  });

  it('places the parts in the container, not at the world origin', () => {
    const { root, container } = makeBody();
    container.position.set(100, 5, -20);
    container.updateMatrixWorld(true);
    root.updateMatrixWorld(true);

    dismemberLimb(root, container, 1, 0);
    const detached = detachedParts(container)[0];
    // Parented as a child of a container that is NOT at the origin, so its
    // position has to be container-local or it lands 100 m away.
    expect(detached.position.y).toBeGreaterThan(1);
    expect(detached.position.y).toBeLessThan(3);
  });

  it('gives the parts their own material rather than the body\'s', () => {
    const { root, container, head } = makeBody();
    dismemberLimb(root, container, 1, 0);
    const detached = detachedParts(container)[0];

    // THE hazard this design exists for: the mob's head material is per-prefab and
    // disposed with the mob. A detached head holding it would render with a
    // disposed material — which looks like a shading bug, not a lifetime bug.
    expect(detached.material).not.toBe(head.material);
  });

  it('sends the parts away from the blow, and upward', () => {
    const { root, container } = makeBody();
    dismemberLimb(root, container, 1, 0);
    const parts = detachedParts(container);
    expect(parts).toHaveLength(2);
    // Each part's OWN starting height: the skull sits at 1.8 and the jaw below it,
    // so a fixed threshold would only ever prove that the skull went up.
    const startHeights = parts.map((part) => part.position.y);

    // VELOCITY, not position. Straight after the cut, every part still sits exactly
    // where the head was — asserting on position here would pass with the impulse
    // sign inverted, because both bodies start at x = 0.
    updateDismemberments(1 / 60);
    expect(parts.filter((part) => part.position.x < 0)).toHaveLength(2);
    // Knocked off sideways and up, not thrown along the swing.
    expect(parts.filter((part, i) => part.position.y > startHeights[i])).toHaveLength(2);
  });

  it('lands a part and then stops integrating it', () => {
    setDismembermentGround(() => 0);
    const { root, container } = makeBody();
    dismemberLimb(root, container, 1, 0);
    const detached = detachedParts(container)[0];

    for (let i = 0; i < 10; i++) updateDismemberments(1 / 60);
    const airborne = detached.position.y;
    expect(airborne).toBeGreaterThan(1.8);

    // A head that pings forever reads as a rubber ball; BOUNCE_LIMIT is one, then
    // it rests and sinks.
    for (let i = 0; i < 300; i++) updateDismemberments(1 / 60);
    expect(detached.position.y).toBeLessThan(airborne);
    expect(detached.position.y).toBeLessThan(0);
  });

  it('retires an orphaned part instead of integrating a destroyed container', () => {
    setDismembermentGround(() => 0);
    const { root, container } = makeBody();
    dismemberLimb(root, container, 1, 0);

    // A mode change disposes the container. A record left pointing at a mesh with
    // no parent would hold geometries alive until its lifetime ran out.
    container.clear();
    updateDismemberments(1 / 60);
    expect(activeDismembermentCount()).toBe(0);
  });

  it('recycles a retired mesh instead of allocating a new one', () => {
    setDismembermentGround(() => 0);
    const { root, container } = makeBody();
    dismemberLimb(root, container, 1, 0);
    container.clear();
    updateDismemberments(1 / 60);

    const before = getDismembermentDiagnostics().pooledMeshes as number;
    expect(before).toBeGreaterThan(0);

    const second = makeBody();
    dismemberLimb(second.root, second.container, 1, 0);
    expect(getDismembermentDiagnostics().pooledMeshes as number).toBeLessThan(before);
  });

  it('lands a part on the ground height it was told, with no sampler wired at all', () => {
    // THE horde-arena case. Neither the collision authority nor
    // `TerrainHeightProvider` exists outside the Aurelia frontier, so the only
    // ground available is the body's own origin at the moment of the cut. Getting
    // this wrong produced a head hanging in mid-air where the enemy had stood.
    setDismembermentGround(null);
    const { root, container } = makeBody();
    // A body standing on a floor 7 m below the origin — the head is 1.8 m up, so
    // the gap between them is the thing that has to be closed.
    root.position.y = 7;

    dismemberLimb(root, container, 1, 0, 7);
    const detached = detachedParts(container)[0];

    // Sampled at the moment of landing, NOT after the full three seconds.
    //
    // A part that has come to rest deliberately sinks — `SINK_SPEED` in
    // `Dismemberment.ts`, "a head that stops dead on the ground reads as an object
    // that was switched off". So the final position is `7 − 0.35 · (time since it
    // came to rest)`, and a window assertion on it measures the sink constant
    // rather than the ground. That is what the old `< 7 / > 6.5` pair did: it
    // passed for a body landing anywhere in a half-metre band below the floor, and
    // it only ever ran at all by accident.
    //
    // What this test is actually about is that `groundY` is honoured: the part
    // must come down ONTO 7 — not to a plane at its own starting height (8.8),
    // which is the bug the parameter was added to kill, and not through it. The
    // integrator clamps to exactly `ground` on the landing frame
    // (`mesh.position.y = ground`), so that frame is the precise thing to assert.
    let landedAt: number | null = null;
    for (let i = 0; i < 180 && landedAt === null; i++) {
      updateDismemberments(1 / 60);
      if (detached.position.y <= 7 + 1e-6) landedAt = detached.position.y;
    }

    expect(landedAt).not.toBeNull();
    expect(landedAt!).toBeCloseTo(7, 3);
  });

  it('lets a part fall forever when no floor is known at any level', () => {
    setDismembermentGround(null);
    const { root, container } = makeBody();
    // No ground argument at all: the part has nothing to land on.
    dismemberLimb(root, container, 1, 0);
    for (let i = 0; i < 60 * 10; i++) updateDismemberments(1 / 60);

    // It retired on its lifetime rather than hanging at head height. A head that
    // vanishes is a bug nobody remembers; a head that hangs in the air is not.
    expect(activeDismembermentCount()).toBe(0);
  });

  it('ignores a missing body or container', () => {
    expect(dismemberLimb(null, new THREE.Group(), 0, 0)).toBe(0);
    const { root } = makeBody();
    expect(dismemberLimb(root, null, 0, 0)).toBe(0);
  });

  it('clears everything on demand', () => {
    const { root, container } = makeBody();
    dismemberLimb(root, container, 1, 0);
    expect(activeDismembermentCount()).toBe(2);
    clearDismemberments();
    expect(activeDismembermentCount()).toBe(0);
  });
});

// ─── Blood splats ────────────────────────────────────────────────────────────

describe('blood splat field', () => {
  beforeEach(() => {
    clearBloodSplats();
    setDepthReconstructionAvailable(true);
  });

  it('starts empty', () => {
    expect(activeBloodSplatCount()).toBe(0);
    updateBloodSplats(1 / 60);
    expect(activeBloodSplatCount()).toBe(0);
  });

  it('takes a kill splat and a hit splat', () => {
    expect(spawnKillSplat(1, 2, 3)).toBe(true);
    expect(spawnHitSplat(4, 5, 6)).toBe(true);
    expect(activeBloodSplatCount()).toBe(2);
  });

  it('holds full strength for half its life, then fades', () => {
    spawnKillSplat(0, 0, 0);
    // Nothing exported for reading a splat's strength, so the observable proxy is
    // the lifetime: it must still be alive well past the halfway point.
    for (let i = 0; i < 60 * 3; i++) updateBloodSplats(1 / 60);
    expect(activeBloodSplatCount()).toBe(1);
    for (let i = 0; i < 60 * 15; i++) updateBloodSplats(1 / 60);
    expect(activeBloodSplatCount()).toBe(0);
  });

  it('refuses a non-finite position', () => {
    expect(spawnKillSplat(Number.NaN, 0, 0)).toBe(false);
    expect(activeBloodSplatCount()).toBe(0);
  });

  it('reports when reconstruction is unavailable rather than painting wrongly', () => {
    setDepthReconstructionAvailable(false);
    expect(isDepthReconstructionAvailable()).toBe(false);
    spawnKillSplat(0, 0, 0);
    expect(getBloodSplatDiagnostics().reconstruction).toBe(false);
  });
});

// ─── Game cursor ─────────────────────────────────────────────────────────────

describe('game cursor', () => {
  it('is a centred data URI with a fallback, not a bare url()', () => {
    // `cursor: url(...)` with no fallback can leave the player with an invisible
    // pointer if the value fails to parse; the trailing `auto` is the degradation.
    expect(GAME_CURSOR_STYLE.startsWith("url('data:image/svg+xml,")).toBe(true);
    expect(GAME_CURSOR_STYLE.endsWith(') 16 16, auto')).toBe(true);
  });

  it('percent-encodes the characters that would break the CSS url()', () => {
    // A bare `#` starts a colour token and a bare `<` ends the data URI's mediatype
    // parsing; both fail silently in a browser and produce no cursor at all.
    expect(GAME_CURSOR_STYLE).not.toContain('#');
    expect(GAME_CURSOR_STYLE).not.toContain('<');
    expect(GAME_CURSOR_STYLE).toContain('%23');
    expect(GAME_CURSOR_STYLE).toContain('%3C');
  });
});
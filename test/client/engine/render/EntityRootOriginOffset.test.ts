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
 * The entity root's render-window displacement, and the THREE call sites that
 * must all apply it.
 *
 * THE BUG THIS LOCKS
 * ------------------
 * The floating origin moves the CAMERA into render space for the duration of a
 * frame and the entity meshes are world-space children of `entityRoot`, so the
 * group carries the same `-origin` translation during every window.
 * `Renderer.render()` and `PS1RenderingPipeline.render()` each opened with
 * that translation, hand-written, and the THIRD entry point — the CrunchyModern
 * branch in `EngineBootstrapCore` — opened the window, rendered the world and
 * never translated the root at all. Nothing type-checked it: the branch looks
 * complete, the terrain is rebased by a different mechanism
 * (`applyRenderOriginToLevelGroup` runs persistently), so the bug is invisible
 * at spawn and appears only after the first rebase past the band, as player and
 * mobs displaced by the player's own distance from spawn.
 *
 * Three hand-written copies of one window application is the cause; the module
 * exists so there is one implementation. The behavioural cases below pin the
 * implementation; the structural cases at the bottom pin the CALL SITES, because
 * a fourth path hand-writing its own copy is how the next one goes missing.
 */
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  offsetEntityRootForRenderWindow,
  resolveEntityRoot,
  restoreEntityRootAfterRenderWindow,
} from '@engine/2-systems/render/world/EntityRootOriginOffset';
import { RenderOriginShift } from '@engine/2-systems/render/world/RenderOriginShift';

const ROOT = resolve(__dirname, '../../../../');
const RENDERER = resolve(ROOT, 'client/src/2-systems/render/Renderer.ts');
const PS1_PIPELINE = resolve(ROOT, 'client/src/2-systems/render/PS1RenderingPipeline.ts');
const BOOTSTRAP = resolve(ROOT, 'client/src/4-runtime/runtime/foundation/EngineBootstrapCore.ts');

function sceneWithEntityRoot(): { scene: THREE.Scene; entityRoot: THREE.Group } {
  const scene = new THREE.Scene();
  const entityRoot = new THREE.Group();
  entityRoot.name = 'entityRoot';
  // A world-space entity mesh child, the way the kernel parents them.
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1));
  mesh.position.set(1500, 3, -900);
  entityRoot.add(mesh);
  scene.add(entityRoot);
  return { scene, entityRoot };
}

describe('the entity root follows the window (EntityRootOriginOffset)', () => {
  it('displaces the root by -origin while the window is open', () => {
    const { scene, entityRoot } = sceneWithEntityRoot();
    const shift = new RenderOriginShift({ initialX: 1500, initialY: 3, initialZ: -900, hysteresisMetres: 0 });

    const displaced = offsetEntityRootForRenderWindow(scene, shift);

    // The SAME node the scene holds, not a copy — a second lookup would be a
    // second opinion about which group is live.
    expect(displaced).toBe(entityRoot);
    // The exact translation the camera took, and nothing else: the group is not
    // scaled or rotated to carry the offset.
    expect(entityRoot.position.x).toBe(-1500);
    expect(entityRoot.position.y).toBe(-3);
    expect(entityRoot.position.z).toBe(900);
    // The mesh child's own WORLD position is untouched — the offset lives on
    // the parent, so the kernel can keep writing world positions into it.
    const child = entityRoot.children[0] as THREE.Mesh;
    expect(child.position.x).toBe(1500);
    expect(child.position.z).toBe(-900);

    shift.dispose();
  });

  it('displaces by -origin and not +origin, and the sign is the whole bug', () => {
    // A flipped sign displaces the entities the OTHER way — same magnitude, so
    // a distance-only assertion cannot tell them apart. This is the discriminator.
    const { scene, entityRoot } = sceneWithEntityRoot();
    const shift = new RenderOriginShift({ initialX: 800, initialY: 0, initialZ: 0, hysteresisMetres: 0 });
    offsetEntityRootForRenderWindow(scene, shift);
    expect(entityRoot.position.x).toBeLessThan(0);
    shift.dispose();
  });

  it('leaves the scene untouched at the identity origin', () => {
    // `?rebase=0`, and every frame before the first rebase: no second space, so
    // nothing is written — byte-identical to the pre-feature behaviour rather
    // than approximately equal to it.
    const { scene, entityRoot } = sceneWithEntityRoot();
    const shift = new RenderOriginShift({ initialX: 0, initialY: 0, initialZ: 0, hysteresisMetres: 0 });
    expect(offsetEntityRootForRenderWindow(scene, shift)).toBeNull();
    expect(entityRoot.position.x).toBe(0);
    expect(entityRoot.position.y).toBe(0);
    expect(entityRoot.position.z).toBe(0);
    shift.dispose();
  });

  it('leaves the scene untouched when no origin is bound', () => {
    const { scene, entityRoot } = sceneWithEntityRoot();
    expect(offsetEntityRootForRenderWindow(scene, null)).toBeNull();
    expect(entityRoot.position.x).toBe(0);
    expect(entityRoot.position.y).toBe(0);
    expect(entityRoot.position.z).toBe(0);
  });

  it('returns null for a scene without the group, and restore is safe on it', () => {
    // A level built before the bootstrap attaches the root: no group, no throw,
    // and the restore accepts the null it was handed.
    const scene = new THREE.Scene();
    expect(offsetEntityRootForRenderWindow(scene, null)).toBeNull();
    expect(() => restoreEntityRootAfterRenderWindow(null)).not.toThrow();
  });

  it('restores the root exactly, and does not compound across windows', () => {
    // `finally` semantics: the restore must leave the group exactly as it was,
    // or a later frame's write lands on a moved parent — the "later pass
    // silently undid it" shape in miniature.
    const { scene, entityRoot } = sceneWithEntityRoot();
    const shift = new RenderOriginShift({ initialX: 1500, initialY: 3, initialZ: -900, hysteresisMetres: 0 });

    for (let frame = 0; frame < 3; frame += 1) {
      const displaced = offsetEntityRootForRenderWindow(scene, shift);
      expect(entityRoot.position.x).toBe(-1500);
      restoreEntityRootAfterRenderWindow(displaced);
      expect(entityRoot.position.x).toBe(0);
      expect(entityRoot.position.y).toBe(0);
      expect(entityRoot.position.z).toBe(0);
    }
    shift.dispose();
  });
});

describe('all three render entry points apply the entity root offset', () => {
  // THE CALL-SITE GUARD — the actual shape of this bug was "wired in two of
  // three paths". A source scan, like the chunk-size and cull-budget guards,
  // because the wiring is not observable from a unit test: the entry points
  // need a GL context. Each scan asserts its region was FOUND before asserting
  // its content, so a rename or a moved line fails loudly instead of the
  // guard quietly matching nothing.

  function source(file: string): string {
    return readFileSync(file, 'utf8');
  }

  it('finds all three files — it is not a vacuous scan', () => {
    for (const file of [RENDERER, PS1_PIPELINE, BOOTSTRAP]) {
      expect(source(file).length, file).toBeGreaterThan(1000);
    }
  });

  it('calls both halves of the offset in Renderer.render', () => {
    const text = source(RENDERER);
    expect(text).toContain('offsetEntityRootForRenderWindow(scene, renderOrigin)');
    expect(text).toContain('restoreEntityRootAfterRenderWindow(displacedEntityRoot)');
  });

  it('calls both halves of the offset in PS1RenderingPipeline.render', () => {
    const text = source(PS1_PIPELINE);
    expect(text).toContain('offsetEntityRootForRenderWindow(this.scene, origin)');
    expect(text).toContain('restoreEntityRootAfterRenderWindow(displacedEntityRoot)');
  });

  it('calls both halves of the offset in the render closure', () => {
    // The render closure in EngineBootstrapCore opens the render window,
    // applies the entity root offset, renders, then restores — all inside the
    // same finally block so the offset cannot leak across frames.
    const text = source(BOOTSTRAP);
    const closureStart = text.indexOf('const renderUnsub = onRender(() => {');
    expect(closureStart, 'the render closure moved — this guard is no longer testing anything').toBeGreaterThan(-1);
    const closureEnd = text.indexOf('cleanupCallbacks.push(renderUnsub);', closureStart);
    expect(closureEnd, 'the render closure end moved — this guard is no longer testing anything').toBeGreaterThan(closureStart);
    const closure = text.slice(closureStart, closureEnd);

    expect(closure).toContain('offsetEntityRootForRenderWindow(scene, origin)');
    expect(closure).toContain('restoreEntityRootAfterRenderWindow(displaced)');
    expect(closure).toContain('renderingPipeline.render()');
    // The offset is applied BEFORE the pipeline render and restored AFTER:
    expect(closure.indexOf('offsetEntityRootForRenderWindow')).toBeLessThan(closure.indexOf('renderingPipeline.render()'));
    expect(closure.indexOf('restoreEntityRootAfterRenderWindow')).toBeGreaterThan(closure.indexOf('renderingPipeline.render()'));
    // The restore is inside the finally block:
    const finallyIndex = closure.lastIndexOf('} finally {');
    expect(finallyIndex).toBeGreaterThan(-1);
    expect(closure.slice(finallyIndex)).toContain('restoreEntityRootAfterRenderWindow(displaced)');
  });
});

describe('resolveEntityRoot follows a scene-root swap', () => {
  it('returns the MOUNTED clone, not the reference the caller held', () => {
    const scene = new THREE.Scene();
    const boot = new THREE.Group();
    boot.name = 'entityRoot';
    scene.add(boot);

    // What `replaceSceneRoot` does: swap the children for clones. The boot
    // reference is detached; the clone keeps the name.
    scene.clear();
    const mounted = new THREE.Group();
    mounted.name = 'entityRoot';
    scene.add(mounted);

    expect(resolveEntityRoot(scene)).toBe(mounted);
    expect(resolveEntityRoot(scene)).not.toBe(boot);
  });

  it('falls back to the scene when there is no entity root at all', () => {
    const scene = new THREE.Scene();
    expect(resolveEntityRoot(scene)).toBe(scene);
  });
});

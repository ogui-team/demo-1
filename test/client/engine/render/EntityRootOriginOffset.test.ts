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

  it('calls both halves of the offset in the CrunchyModern branch', () => {
    // The one that was missing. The region is extracted between the branch
    // marker and its composite call so a future edit that moves the window
    // application out of the branch cannot pass by accident.
    const text = source(BOOTSTRAP);
    const branchStart = text.indexOf('if (useCrunchyModernPipeline && crunchyModernPipeline && baseSceneRenderTarget)');
    expect(branchStart, 'the CrunchyModern branch marker moved — this guard is no longer testing anything').toBeGreaterThan(-1);
    // With the semicolon: the branch's own docblock mentions the un-suffixed
    // call a paragraph earlier, and a slice that ends at the comment would
    // measure nothing.
    const composite = text.indexOf('crunchyModernPipeline.update();', branchStart);
    expect(composite, 'the crunchy composite call moved — this guard is no longer testing anything').toBeGreaterThan(branchStart);
    const branch = text.slice(branchStart, composite);

    expect(branch).toContain('origin.beginRenderFrame(activeCamera)');
    expect(branch).toContain('offsetEntityRootForRenderWindow(scene, origin)');
    expect(branch).toContain('restoreEntityRootAfterRenderWindow(displacedEntityRoot)');
    // And the offset is applied AFTER the window opens and BEFORE the world
    // stage draws, which is the only ordering that is correct: before the
    // window the origin has not been read yet, after the world render the
    // entities have already been drawn at the wrong place. The world stage is
    // now `renderWorldFrameInto` (see WorldFrameStage); the string is what the
    // branch calls, not a hand-inlined sequence.
    expect(branch.indexOf('beginRenderFrame')).toBeLessThan(branch.indexOf('offsetEntityRootForRenderWindow'));
    expect(branch.indexOf('offsetEntityRootForRenderWindow')).toBeLessThan(branch.indexOf('renderWorldFrameInto({'));
    // And the restore is INSIDE the window's `finally`, not after it: a restore
    // placed after `endRenderFrame` would run against a camera already back in
    // world space, which is harmless for the root but leaves the ordering
    // contract undocumented and free to drift.
    const finallyIndex = branch.lastIndexOf('} finally {');
    expect(finallyIndex).toBeGreaterThan(-1);
    expect(branch.slice(finallyIndex)).toContain('restoreEntityRootAfterRenderWindow(displacedEntityRoot)');
  });
});

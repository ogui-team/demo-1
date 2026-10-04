/**
 * Enemy models that are prefab-driven rather than variant-driven.
 *
 * WHY THIS FILE IS SEPARATE FROM THE THREE FAMILIES
 * -------------------------------------------------
 * `altars.ts`, `fetish.ts` and `fx.ts` author PROPS — things a level designer
 * places. They are bottom-anchored, sized against box colliders, and never
 * animated. This file authors a thing that FIGHTS, which is a different set of
 * obligations, and mixing the two styles in one module would hide the
 * difference.
 *
 * THE TWO CONTRACTS A MODEL HERE MUST HONOUR
 * ------------------------------------------
 * `DummyEnemySystem.createVisualEntity` documents them, and both fail SILENTLY
 * if broken, which is what makes them worth stating again here:
 *
 *  1. ORIGIN AT THE FEET. Enemy positions are written from the terrain height
 *     at the entity's XZ, so a model authored around its centre sinks by half
 *     its height. Every builder here grows upward from y=0.
 *
 *  2. `userData.leftArmPivot` / `userData.rightArmPivot` MUST BE PRESENT, as
 *     shoulder-joint `Object3D`s. Procedural arm animation reads them and
 *     degrades to a silent no-op when they are absent — the mob walks with its
 *     arms rigidly glued to its sides and nothing appears in any log.
 *
 * A GLTF-authored enemy dropped in later (see the seam in
 * `DummyEnemySystem`) must satisfy both, which is why they are enforced by
 * convention here rather than by a runtime check.
 */

import * as THREE from 'three';
import { glowMesh } from './shared';

/** Ability-system enemy: arcane flesh, glowing seams. */
const FLESH = 0x6a5a70;
const FLESH_DARK = 0x4a3e50;
/** Cold arcane light — this creature's whole identity is that it glows. */
const ARCANE = 0xb46bff;

/**
 * The enemy body needs its own material instances, not the shared `mesh()`
 * helper, because the whole point is that the parts SHARE one material so the
 * renderer uploads a single program for the entire body.
 *
 * `MeshLambertMaterial` rather than `MeshPhongMaterial` (which
 * `EntityRenderer.createDummyPrefabObject` uses for variants): these enemies
 * are not hit-flashed, and per-enemy material cloning is what lets each mob
 * tint its own seams without mutating every other mob in the scene.
 */
function fleshMaterial(color: number): THREE.MeshLambertMaterial {
  return new THREE.MeshLambertMaterial({ color, flatShading: true });
}

/**
 * Proportions as fractions of total height.
 *
 * Mirroring `EntityRenderer.BODY_PROPORTIONS` rather than inventing new ones,
 * so a GAS ability enemy and a `DummyEnemySystem` husk read as the same
 * species of body at the same player distance. A player who knows what a 1.9m
 * humanoid looks like in this game should not be startled by a second one.
 */
const P = {
  legHeight: 0.46,
  torsoCentre: 0.62,
  torsoWidth: 0.34,
  torsoDepth: 0.2,
  headCentre: 0.9,
  headWidth: 0.22,
  headHeight: 0.24,
  shoulderY: 0.8,
  shoulderSpread: 0.26,
  armLength: 0.58,
  armWidth: 0.11,
} as const;

/**
 * The ability-system base enemy.
 *
 * Built as a humanoid in the `EntityRenderer` idiom — tapered torso, box skull,
 * arms on shoulder pivots — rather than as one of the prop shapes, because it
 * is animated and the animation assumes a body with a gait.
 *
 * The glowing seams are the distinguishing tell. Everything else in the enemy
 * roster is differentiated by SILHOUETTE (see `applyRoleTells`, and the same
 * rule the model families follow), but this one has no variant axis at all: it
 * is a single prefab, so shape cannot carry the identity and the emissive has
 * to. That is the one legitimate reason to break the shape-not-colour rule, and
 * it is why the glow is on the SEAMS rather than washing the whole body — a
 * uniformly glowing humanoid would lose its form entirely at distance.
 */
function createAbilityEnemyBase(): THREE.Group {
  const height = 1.9;
  const root = new THREE.Group();
  // One material per tone, shared by every part that uses it.
  const bodyMaterial = fleshMaterial(FLESH);
  const darkMaterial = fleshMaterial(FLESH_DARK);

  // ── Legs ───────────────────────────────────────────────────────────────────
  // Bottom-anchored: the leg spans exactly 0..legHeight so the soles sit on the
  // model origin and nothing is swallowed by the torso above.
  const legH = P.legHeight * height;
  const legW = 0.13 * height;
  const legSpread = 0.11 * height;
  const legGeometry = new THREE.BoxGeometry(legW, legH, legW);
  for (const sign of [-1, 1]) {
    const leg = new THREE.Mesh(legGeometry, bodyMaterial);
    leg.position.set(sign * legSpread, legH * 0.5, 0);
    leg.castShadow = true;
    root.add(leg);
  }

  // ── Torso ─────────────────────────────────────────────────────────────────
  const torsoH = 0.42 * height;
  const torsoY = P.torsoCentre * height;
  const torso = new THREE.Mesh(
    new THREE.BoxGeometry(P.torsoWidth * height, torsoH, P.torsoDepth * height),
    bodyMaterial,
  );
  torso.position.y = torsoY;
  torso.castShadow = true;
  root.add(torso);

  // A narrower waist under the ribcage, so the silhouette has a shoulder line
  // instead of being one slab — same construction as the husk body.
  const waist = new THREE.Mesh(
    new THREE.BoxGeometry(P.torsoWidth * height * 0.76, torsoH * 0.5, P.torsoDepth * height * 0.88),
    darkMaterial,
  );
  waist.position.y = torsoY - torsoH * 0.66;
  root.add(waist);

  // ── Head ──────────────────────────────────────────────────────────────────
  // A box, deliberately: a sphere on a torso is the "ball on a stick" look
  // that `EntityRenderer` already replaced for exactly this reason.
  const headW = P.headWidth * height;
  const headH = P.headHeight * height;
  const headY = P.headCentre * height;
  const head = new THREE.Mesh(new THREE.BoxGeometry(headW, headH, headW * 0.9), bodyMaterial);
  head.position.y = headY;
  head.castShadow = true;
  root.add(head);

  const jaw = new THREE.Mesh(new THREE.BoxGeometry(headW * 0.74, headH * 0.4, headW * 0.8), darkMaterial);
  jaw.position.set(0, headY - headH * 0.4, headW * 0.08);
  root.add(jaw);

  for (const sign of [-1, 1]) {
    const eye = glowMesh(new THREE.BoxGeometry(headW * 0.2, headW * 0.14, headW * 0.08), ARCANE, 2.6);
    eye.position.set(sign * headW * 0.24, headY + headH * 0.06, headW * 0.46);
    root.add(eye);
  }

  // ── Arms, ON SHOULDER PIVOTS ─────────────────────────────────────────────
  // Contract 2. These groups are what procedural animation rotates; without
  // them the arms are welded to the torso in a fixed pose and nothing logs.
  const armLen = P.armLength * height;
  const armW = P.armWidth * height;
  const shoulderY = P.shoulderY * height;
  const shoulderSpread = P.shoulderSpread * height;
  const armGeometry = new THREE.BoxGeometry(armW, armLen, armW * 0.92);
  for (const [side, sign] of [['left', -1], ['right', 1]] as const) {
    const pivot = new THREE.Group();
    // Named AND stashed on userData. The renderer caches the lookup defensively
    // but the name is what a human reads when debugging the scene graph.
    pivot.name = `${side}ArmPivot`;
    pivot.position.set(sign * shoulderSpread, shoulderY, 0);
    // Arms hanging slightly forward — a neutral ready pose, not a T-pose.
    pivot.rotation.x = -0.12;
    const arm = new THREE.Mesh(armGeometry, bodyMaterial);
    arm.position.y = -armLen * 0.5;
    arm.castShadow = true;
    pivot.add(arm);
    root.add(pivot);
    root.userData[`${side}ArmPivot`] = pivot;
  }

  // ── Arcane seams ─────────────────────────────────────────────────────────
  // The identity tell, placed on the torso edges where they read as cracks
  // rather than as a glowing stripe down the middle.
  for (const [x, y] of [[-0.14, 0.66], [0.14, 0.6], [0.0, 0.72]] as const) {
    const seam = glowMesh(new THREE.BoxGeometry(0.05, 0.22, 0.04), ARCANE, 2.2);
    seam.position.set(x * height, y * height, (P.torsoDepth * height) / 2 + 0.01);
    root.add(seam);
  }
  // A core in the chest, visible from the front and the back.
  const core = glowMesh(new THREE.OctahedronGeometry(0.1, 0), ARCANE, 2.8);
  core.position.set(0, torsoY + torsoH * 0.12, (P.torsoDepth * height) / 2 + 0.02);
  root.add(core);

  root.traverse((child) => {
    if (!(child instanceof THREE.Mesh)) return;
    child.castShadow = true;
    child.receiveShadow = true;
  });

  return root;
}

export const ENEMY_MODELS: ReadonlyArray<readonly [string, () => THREE.Group]> = [
  ['model_ability_enemy_base', createAbilityEnemyBase],
];

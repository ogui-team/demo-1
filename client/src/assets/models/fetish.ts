/**
 * Fetish / mask family — 22 procedural models for `tropical_horror_prefabs.ts`.
 *
 * WHAT MAKES THESE HARD, AND WHY THE SHAPES ARE SO VARIED
 * ------------------------------------------------------
 * Every entry in this file is a small wooden, bone or cloth object stuck on a
 * pole in a jungle. If you build them honestly from that description they all
 * come out the same — a post with a lump on top — and the prefab library
 * becomes twenty-two near-identical thumbnails. So the rule throughout is:
 * distinguish by SILHOUETTE first, detail second.
 *
 * That is the same principle `EntityRenderer.applyRoleTells` follows for
 * enemies, and for the same reason: at distance, in fog, or with the scene's
 * distance desaturation turned up, colour is not available to the player. A
 * player must be able to name what they are looking at from its outline.
 *
 * Hence the deliberate extremes in this file:
 *
 *   TALL + THIN      spear_rune, pendant_spirit, lantern_goat, mask_palm_shaman
 *   LOW + WIDE       fetish_wreath, drum_ritual, bone_garland, scroll_voodoo
 *   BULKY / ENCLOSED effigy_straw, stake_bleeding, shrine_bone_ring
 *   DELICATE         chime_bone, rattle_spirit, pouch_talismans
 *
 * A vertical forest of poles would read as visual noise, so the wide and bulky
 * shapes are as load-bearing as the tall ones: they break up the skyline.
 *
 * ORIGIN CONTRACT
 * ---------------
 * Bottom-anchored on y=0 throughout. These prefabs are placed on terrain and
 * their colliders are sized from the model origin, so a vertically-centred
 * model sinks into the ground by half its height and looks like it is half
 * buried. Every builder here grows upward from zero.
 */

import * as THREE from 'three';
import { mesh, glowMesh, slab } from './shared';

/** Aged bone and bone shadow. */
const BONE = 0xcdc2a4;
const BONE_DARK = 0x9a8f74;
/** Weathered tropical hardwood, and its lighter weathered face. */
const WOOD = 0x3a2b20;
const WOOD_LIGHT = 0x54402f;
const WOOD_PALE = 0x6b5a44;
/** Rusted iron. */
const IRON = 0x3d3d42;
const IRON_LIGHT = 0x55555c;
/** Ritual accent glows — green and red, matching the declared light rig. */
const GREEN = 0x22ff55;
const RED = 0xff2200;
/** Cloth, cord, raffia. */
const CLOTH = 0x6b5a3f;
const CLOTH_PALE = 0x8a7856;
const RATTAN = 0x7a6a4a;
/** Weathered stone, for the one fetish that stands on a built plinth. */
const STONE_DARK = 0x3a3733;

// ── Masks ────────────────────────────────────────────────────────────────────

function createMaskVoodooTree(): THREE.Group {
  // A face carved INTO a trunk section, so the silhouette is a tree that
  // happens to be watching rather than a mask hung on a tree.
  const group = new THREE.Group();
  const trunk = mesh(new THREE.CylinderGeometry(0.3, 0.36, 1.8, 7), WOOD);
  trunk.position.y = 0.9;
  const brow = mesh(new THREE.BoxGeometry(0.52, 0.1, 0.16), WOOD_PALE);
  brow.position.set(0, 1.42, 0.3);
  const jaw = mesh(new THREE.BoxGeometry(0.44, 0.2, 0.14), WOOD_PALE);
  jaw.position.set(0, 1.12, 0.3);
  // Two slots rather than round eyes: horizontal cuts are the mask language
  // that reads as carved, not as googly.
  for (const x of [-0.14, 0.14]) {
    const eye = glowMesh(new THREE.BoxGeometry(0.16, 0.06, 0.06), GREEN, 2.3);
    eye.position.set(x, 1.3, 0.37);
    group.add(eye);
  }
  const mouth = mesh(new THREE.BoxGeometry(0.26, 0.07, 0.06), 0x1c1410);
  mouth.position.set(0, 0.96, 0.36);
  // A crown of small spikes, so it is legible against a tree line.
  for (let i = 0; i < 5; i++) {
    const angle = (i / 5) * Math.PI * 2;
    const spike = mesh(new THREE.ConeGeometry(0.05, 0.24, 4), BONE_DARK);
    spike.position.set(Math.cos(angle) * 0.22, 1.92, Math.sin(angle) * 0.22);
    group.add(spike);
  }
  group.add(trunk, brow, jaw, mouth);
  return group;
}

function createMaskSkullTotem(): THREE.Group {
  // The tallest fetish in the set. A totem is a STACK, and the stacking is the
  // whole read — three carved heads on one pole, each smaller than the last.
  const group = new THREE.Group();
  const post = mesh(new THREE.CylinderGeometry(0.07, 0.09, 2.2, 6), WOOD);
  post.position.y = 1.1;
  group.add(post);
  const tiers: Array<[number, number]> = [[0.42, 1.72], [0.34, 2.06], [0.26, 2.34]];
  for (const [size, y] of tiers) {
    const head = mesh(new THREE.BoxGeometry(size, size * 0.9, size * 0.8), BONE);
    head.position.y = y;
    const jaw = mesh(new THREE.BoxGeometry(size * 0.72, size * 0.34, size * 0.66), BONE_DARK);
    jaw.position.set(0, y - size * 0.55, size * 0.06);
    group.add(head, jaw);
  }
  // A single pair of eyes on the middle head only — three glowing faces
  // would read as a crowd, not as a totem.
  for (const x of [-0.09, 0.09]) {
    const eye = glowMesh(new THREE.BoxGeometry(0.07, 0.05, 0.04), RED, 2.4);
    eye.position.set(x, 2.1, 0.16);
    group.add(eye);
  }
  return group;
}

function createMaskShrunkenHead(): THREE.Group {
  // Deliberately the SMALLEST head in the set on a tall thin stake — the
  // horror is the disproportion, so the head is undersized rather than the
  // stake being short.
  const group = new THREE.Group();
  const stake = mesh(new THREE.CylinderGeometry(0.04, 0.05, 1.6, 5), IRON);
  stake.position.y = 0.8;
  const neckWrap = mesh(new THREE.CylinderGeometry(0.07, 0.09, 0.14, 6), CLOTH);
  neckWrap.position.y = 1.5;
  const head = mesh(new THREE.SphereGeometry(0.19, 8, 6), 0x8a6a52);
  head.scale.set(0.9, 1.1, 0.95);
  head.position.y = 1.72;
  // The stitching: three dark bands across the scalp, which is what makes it
  // read as shrunken rather than as an ordinary head.
  for (let i = 0; i < 3; i++) {
    const stitch = mesh(new THREE.BoxGeometry(0.36, 0.03, 0.34), 0x2a1a12);
    stitch.position.y = 1.66 + i * 0.08;
    group.add(stitch);
  }
  for (const x of [-0.07, 0.07]) {
    const eye = glowMesh(new THREE.BoxGeometry(0.05, 0.03, 0.03), GREEN, 1.9);
    eye.position.set(x, 1.76, 0.17);
    group.add(eye);
  }
  group.add(stake, neckWrap, head);
  return group;
}

function createMaskSpiritLoom(): THREE.Group {
  // A LOOM is a frame with a weave in it, so the silhouette is a rectangle
  // with tensioned threads — a shape no other fetish in this file has.
  const group = new THREE.Group();
  for (const [x, y] of [[-0.55, 1.0], [0.55, 1.0], [-0.55, 1.9], [0.55, 1.9]] as const) {
    const post = mesh(new THREE.BoxGeometry(0.08, 1.0, 0.08), WOOD_LIGHT);
    post.position.set(x, y, 0);
    group.add(post);
  }
  // Cross-bars top and bottom, then warp threads between them.
  for (const y of [1.5, 1.9]) {
    const bar = mesh(new THREE.BoxGeometry(1.24, 0.07, 0.09), WOOD_LIGHT);
    bar.position.set(0, y, 0);
    group.add(bar);
  }
  for (let i = 0; i < 6; i++) {
    const thread = glowMesh(new THREE.BoxGeometry(0.03, 0.78, 0.03), 0x7ce8ff, 1.2);
    thread.position.set(-0.45 + i * 0.18, 1.3, 0);
    group.add(thread);
  }
  const shuttle = mesh(new THREE.BoxGeometry(0.2, 0.06, 0.06), BONE);
  shuttle.position.set(0.18, 1.32, 0.06);
  group.add(shuttle);
  return group;
}

function createMaskCursedWood(): THREE.Group {
  // A slab with a face, deliberately crude and asymmetric — the asymmetry is
  // what separates "cursed" from "carved". A symmetrical mask reads as craft.
  const group = new THREE.Group();
  const post = mesh(new THREE.BoxGeometry(0.09, 1.0, 0.09), WOOD);
  post.position.y = 0.5;
  const board = mesh(new THREE.BoxGeometry(0.68, 0.9, 0.12), WOOD_PALE);
  board.position.set(0.04, 1.44, 0);
  board.rotation.z = 0.09;
  const eyeL = glowMesh(new THREE.BoxGeometry(0.13, 0.09, 0.05), RED, 2.1);
  eyeL.position.set(-0.14, 1.56, 0.08);
  const eyeR = glowMesh(new THREE.BoxGeometry(0.13, 0.09, 0.05), RED, 2.1);
  eyeR.position.set(0.22, 1.5, 0.08);
  // A split down the face, offset from centre for the same reason.
  const split = mesh(new THREE.BoxGeometry(0.05, 0.5, 0.06), 0x1a1410);
  split.position.set(0.08, 1.32, 0.08);
  split.rotation.z = -0.14;
  group.add(post, board, eyeL, eyeR, split);
  return group;
}

function createMaskPalmShaman(): THREE.Group {
  // Broad and frond-crowned: the widest mask in the set, so it does not
  // compete with the skull totem for the "tall" read.
  const group = new THREE.Group();
  const post = mesh(new THREE.CylinderGeometry(0.08, 0.1, 1.4, 6), WOOD);
  post.position.y = 0.7;
  const face = mesh(new THREE.BoxGeometry(0.56, 0.62, 0.14), CLOTH);
  face.position.set(0, 1.5, 0.08);
  for (const x of [-0.13, 0.13]) {
    const eye = glowMesh(new THREE.BoxGeometry(0.14, 0.08, 0.05), GREEN, 2.2);
    eye.position.set(x, 1.56, 0.16);
    group.add(eye);
  }
  const mouth = mesh(new THREE.BoxGeometry(0.3, 0.1, 0.06), 0x2a1a12);
  mouth.position.set(0, 1.34, 0.16);
  // Five fronds radiating back — the palm silhouette, unmistakably.
  for (let i = 0; i < 5; i++) {
    const angle = -0.6 + i * 0.3;
    const frond = mesh(new THREE.ConeGeometry(0.09, 0.85, 4), 0x2f5239);
    frond.position.set(Math.sin(i * 0.7 - 0.4) * 0.3, 1.95, -0.15 - Math.cos(i * 0.6) * 0.08);
    frond.rotation.z = angle;
    frond.rotation.x = -0.7;
    group.add(frond);
  }
  group.add(post, face, mouth);
  return group;
}

// ── Instruments and bone ─────────────────────────────────────────────────────

function createChimeBone(): THREE.Group {
  // Delicate and vertical: tubes hanging inside a hanging frame. The frame is
  // thin on purpose so the tubes are what the eye catches.
  const group = new THREE.Group();
  const post = mesh(new THREE.CylinderGeometry(0.05, 0.06, 1.8, 5), WOOD);
  post.position.y = 0.9;
  const arm = mesh(new THREE.BoxGeometry(0.7, 0.05, 0.05), WOOD);
  arm.position.set(0.2, 1.76, 0);
  group.add(post, arm);
  // Four tubes of DIFFERENT lengths — a chime with equal tubes is a xylophone
  // and cannot make a chord.
  for (let i = 0; i < 4; i++) {
    const len = 0.9 - i * 0.14;
    const tube = mesh(new THREE.CylinderGeometry(0.045, 0.045, len, 6), BONE);
    tube.position.set(-0.1 + i * 0.18, 1.72 - len / 2, 0);
    group.add(tube);
  }
  const clapper = glowMesh(new THREE.SphereGeometry(0.07, 7, 5), GREEN, 1.7);
  clapper.position.set(0.25, 1.6, 0);
  group.add(clapper);
  return group;
}

function createDrumRitual(): THREE.Group {
  // Low, wide and barrel-shaped: a squat cylinder on a frame, breaking the
  // pole-and-lump rhythm that every other fetish in this file would otherwise
  // fall into.
  const group = new THREE.Group();
  const body = mesh(new THREE.CylinderGeometry(0.55, 0.55, 0.62, 12), WOOD_LIGHT);
  body.position.y = 0.78;
  // Rope lacing zig-zagging down the shell, the detail that reads as tension.
  for (let i = 0; i < 8; i++) {
    const angle = (i / 8) * Math.PI * 2;
    const rope = mesh(new THREE.BoxGeometry(0.04, 0.66, 0.04), RATTAN);
    rope.position.set(Math.cos(angle) * 0.55, 0.78, Math.sin(angle) * 0.55);
    group.add(rope);
  }
  for (const y of [1.1, 0.46]) {
    const skin = mesh(new THREE.CylinderGeometry(0.57, 0.57, 0.07, 12), CLOTH_PALE);
    skin.position.y = y;
    group.add(skin);
  }
  const emblem = glowMesh(new THREE.CylinderGeometry(0.22, 0.22, 0.04, 10), RED, 1.8);
  emblem.position.y = 1.15;
  // A-frame stand, so the drum is raised off the ground rather than sunk in it.
  for (const x of [-0.44, 0.44]) {
    const leg = mesh(new THREE.BoxGeometry(0.08, 0.5, 0.08), WOOD);
    leg.position.set(x, 0.24, 0.16);
    leg.rotation.x = 0.3;
    const legBack = mesh(new THREE.BoxGeometry(0.08, 0.5, 0.08), WOOD);
    legBack.position.set(x, 0.24, -0.16);
    legBack.rotation.x = -0.3;
    group.add(leg, legBack);
  }
  group.add(body, emblem);
  return group;
}

function createEffigyStraw(): THREE.Group {
  // Bulky and human-shaped: the only fetish here that is unmistakably a BODY.
  // Crossed arms and a bowed head sell that at a glance.
  const group = new THREE.Group();
  const legs = mesh(new THREE.CylinderGeometry(0.26, 0.3, 0.9, 6), CLOTH);
  legs.position.y = 0.45;
  const torso = mesh(new THREE.CylinderGeometry(0.4, 0.3, 0.85, 7), CLOTH_PALE);
  torso.position.y = 1.28;
  const head = mesh(new THREE.SphereGeometry(0.24, 8, 6), 0xa8894f);
  head.position.set(0, 1.86, 0.12);
  // Crossed arms, angled inward.
  for (const sign of [-1, 1]) {
    const arm = mesh(new THREE.BoxGeometry(0.62, 0.12, 0.12), 0xa8894f);
    arm.position.set(0, 1.44, 0.16);
    arm.rotation.z = sign * 0.5;
    group.add(arm);
  }
  // Raffia binding at the neck and waist.
  for (const y of [1.62, 1.0]) {
    const bind = mesh(new THREE.TorusGeometry(0.28, 0.045, 4, 10), RATTAN);
    bind.rotation.x = Math.PI / 2;
    bind.position.y = y;
    group.add(bind);
  }
  // Eye slots, dark rather than glowing: this one is abandoned, not animated.
  for (const x of [-0.08, 0.08]) {
    const eye = mesh(new THREE.BoxGeometry(0.07, 0.04, 0.03), 0x1a1008);
    eye.position.set(x, 1.88, 0.33);
    group.add(eye);
  }
  group.add(legs, torso, head);
  return group;
}

function createStakeBleeding(): THREE.Group {
  // A cluster, not a single stake. Three at different heights and angles is
  // what makes it read as a group of impaled things rather than one fence post.
  const group = new THREE.Group();
  const stakes: Array<[number, number, number, number]> = [
    [-0.36, 0, 0.12, 2.2], [0.3, 0.1, -0.16, 1.7], [0.02, -0.3, 0.34, 1.35],
  ];
  for (const [x, z, tilt, h] of stakes) {
    const stake = mesh(new THREE.BoxGeometry(0.1, h, 0.1), WOOD);
    stake.position.set(x, h / 2, z);
    stake.rotation.z = tilt;
    group.add(stake);
    // The point, so the stake is a weapon and not a post.
    const tip = mesh(new THREE.ConeGeometry(0.07, 0.22, 4), IRON_LIGHT);
    tip.position.set(x + Math.sin(tilt) * h * 0.5, h + 0.08, z);
    tip.rotation.z = tilt;
    group.add(tip);
  }
  // Something impaled on the tallest one, low enough to be a detail.
  const bundle = mesh(new THREE.DodecahedronGeometry(0.2, 0), CLOTH);
  bundle.position.set(-0.5, 1.34, 0.14);
  const stain = glowMesh(new THREE.BoxGeometry(0.3, 0.42, 0.04), RED, 1.6);
  stain.position.set(-0.36, 1.6, 0.22);
  group.add(bundle, stain);
  return group;
}

function createFetishWreath(): THREE.Group {
  // A flat ring, viewed face-on. Nothing else in this file is a ring in the
  // vertical plane, so its silhouette is unique in the set.
  const group = new THREE.Group();
  const wreath = mesh(new THREE.TorusGeometry(0.62, 0.13, 5, 14), RATTAN);
  wreath.position.set(0, 0.66, 0);
  group.add(wreath);
  // Knotted offerings spaced around the ring, irregularly, so it does not
  // read as a machine part.
  const offerings: Array<[number, number]> = [
    [0.7, 0.2], [2.2, 0.1], [3.6, 0.25], [4.7, 0.1], [5.6, 0.22],
  ];
  for (const [angle, size] of offerings) {
    const knot = mesh(new THREE.DodecahedronGeometry(size, 0), CLOTH_PALE);
    knot.position.set(Math.cos(angle) * 0.66, 0.66 + Math.sin(angle) * 0.66, 0.05);
    group.add(knot);
  }
  const charm = glowMesh(new THREE.OctahedronGeometry(0.13, 0), GREEN, 2.1);
  charm.position.set(0, 0.66, 0.18);
  // Two sticks propping it upright.
  for (const sign of [-1, 1]) {
    const stick = mesh(new THREE.BoxGeometry(0.06, 0.68, 0.06), WOOD);
    stick.position.set(sign * 0.5, 0.34, -0.12);
    stick.rotation.z = sign * 0.22;
    group.add(stick);
  }
  group.add(charm);
  return group;
}

function createTwigIdol(): THREE.Group {
  // A cage of bound twigs with something inside. Woven silhouette, and the
  // glow behind the gaps makes the interior read as the light source.
  const group = new THREE.Group();
  const core = glowMesh(new THREE.DodecahedronGeometry(0.3, 0), GREEN, 2.0);
  core.position.y = 1.15;
  group.add(core);
  // Vertical stakes bound at the top: a shrine, not a bundle.
  for (let i = 0; i < 7; i++) {
    const angle = (i / 7) * Math.PI * 2;
    const twig = mesh(new THREE.CylinderGeometry(0.035, 0.05, 2.3, 4), WOOD);
    twig.position.set(Math.cos(angle) * 0.52, 1.15, Math.sin(angle) * 0.52);
    // Lean the ring inward toward the top, so it is a cage and not a fence.
    twig.rotation.z = -Math.cos(angle) * 0.09;
    twig.rotation.x = Math.sin(angle) * 0.09;
    group.add(twig);
  }
  const binding = mesh(new THREE.TorusGeometry(0.52, 0.05, 4, 14), RATTAN);
  binding.rotation.x = Math.PI / 2;
  binding.position.y = 2.2;
  const bindingLow = mesh(new THREE.TorusGeometry(0.5, 0.045, 4, 14), RATTAN);
  bindingLow.rotation.x = Math.PI / 2;
  bindingLow.position.y = 0.16;
  group.add(binding, bindingLow);
  return group;
}

function createBoneGarland(): THREE.Group {
  // A swagged rope of small bones — a CATENARY, hung between two posts. The
  // droop is the entire character of the shape; a straight line would read as
  // a fence wire.
  //
  // The swag is given DEPTH (a gentle S in Z) rather than living in a single
  // vertical plane. A perfectly flat garland is a 2-D cutout: seen from the
  // editor's high default camera or the thumbnail's three-quarter view it is
  // edge-on, and the eleven near-identical bones line up and overlap into what
  // reads as "several copies mashed together" even though it is one clean
  // 17-mesh body (see test/client/assets/BoneGarlandMeshCount.test.ts). The
  // depth wave keeps it reading as a hanging rope from any angle.
  const group = new THREE.Group();
  for (const sign of [-1, 1]) {
    const post = mesh(new THREE.CylinderGeometry(0.06, 0.07, 1.0, 5), WOOD);
    post.position.set(sign * 0.8, 0.5, 0);
    group.add(post);
  }
  for (let i = 0; i < 11; i++) {
    const t = i / 10;
    const x = -0.8 + t * 1.6;
    // Parabolic sag: endpoints at the post tops, midpoint lowest.
    const y = 0.96 - Math.sin(t * Math.PI) * 0.34;
    // Depth wave: the rope swings toward/away from the viewer along its length,
    // so the body has real volume instead of being a flat vertical card.
    const z = Math.sin(t * Math.PI * 2) * 0.14;
    const bone = mesh(new THREE.BoxGeometry(0.1, 0.11, 0.09), BONE);
    bone.position.set(x, y, z);
    bone.rotation.z = Math.cos(t * Math.PI) * 0.4;
    // Yaw each bone to follow the depth tangent, so the rope twists in 3-D
    // instead of presenting one flat face to every camera.
    bone.rotation.y = Math.cos(t * Math.PI * 2) * 0.6;
    group.add(bone);
    if (i % 3 === 0) {
      const bead = glowMesh(new THREE.OctahedronGeometry(0.05, 0), RED, 1.5);
      bead.position.set(x, y - 0.1, z);
      group.add(bead);
    }
  }
  return group;
}

function createSpearRune(): THREE.Group {
  // The tallest fetish in the set at 2.8m and by far the thinnest. A vertical
  // accent that reads as a boundary marker or a warning, which is what a runed
  // spear stand is for.
  const group = new THREE.Group();
  const base = slab(0.5, 0.14, 0.5, WOOD);
  const shaft = mesh(new THREE.CylinderGeometry(0.045, 0.06, 2.6, 6), IRON);
  shaft.position.y = 1.36;
  const head = mesh(new THREE.ConeGeometry(0.11, 0.42, 4), IRON_LIGHT);
  head.position.y = 2.86;
  // Three rune bands, the reason it is "runed" rather than just a spear.
  for (const y of [1.0, 1.7, 2.3]) {
    const band = glowMesh(new THREE.CylinderGeometry(0.075, 0.075, 0.13, 6), GREEN, 2.1);
    band.position.y = y;
    group.add(band);
  }
  const tassel = mesh(new THREE.ConeGeometry(0.09, 0.26, 5), CLOTH);
  tassel.position.set(0, 0.86, 0);
  tassel.rotation.x = Math.PI;
  group.add(base, shaft, head, tassel);
  return group;
}

function createPendantSpirit(): THREE.Group {
  // Small, narrow, and suspended. Deliberately the most delicate object in the
  // set — it should look like it would blow away.
  const group = new THREE.Group();
  const hook = mesh(new THREE.CylinderGeometry(0.02, 0.02, 0.3, 4), IRON);
  hook.position.y = 1.45;
  const cord = mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.5, 4), CLOTH);
  cord.position.y = 1.05;
  const stone = mesh(new THREE.DodecahedronGeometry(0.17, 0), 0x6a7a72);
  stone.position.y = 0.68;
  const glow = glowMesh(new THREE.OctahedronGeometry(0.09, 0), 0x7ce8ff, 2.4);
  glow.position.set(0, 0.68, 0.14);
  // Three trailing threads below the stone.
  for (let i = 0; i < 3; i++) {
    const thread = mesh(new THREE.BoxGeometry(0.02, 0.24, 0.02), CLOTH_PALE);
    thread.position.set(-0.06 + i * 0.06, 0.42, 0);
    group.add(thread);
  }
  // A forked stand, so a suspended object has something to hang from.
  for (const sign of [-1, 1]) {
    const leg = mesh(new THREE.BoxGeometry(0.06, 1.5, 0.06), WOOD);
    leg.position.set(sign * 0.2, 0.75, -0.1);
    leg.rotation.z = sign * 0.14;
    group.add(leg);
  }
  group.add(hook, cord, stone, glow);
  return group;
}

function createShrineBoneRing(): THREE.Group {
  // Bulky and enclosed: a bone cage over a plinth, with the ring standing
  // upright inside it. The biggest volume in the set after the effigy.
  const group = new THREE.Group();
  const plinth = slab(2.2, 0.3, 2.2, STONE_DARK);
  // Nine ribs rising from the plinth and meeting at a crown.
  for (let i = 0; i < 9; i++) {
    const angle = (i / 9) * Math.PI * 2;
    const rib = mesh(new THREE.BoxGeometry(0.08, 1.4, 0.08), BONE);
    rib.position.set(Math.cos(angle) * 0.8, 0.86, Math.sin(angle) * 0.8);
    // Lean inward so the ribs meet overhead.
    rib.rotation.z = -Math.cos(angle) * 0.26;
    rib.rotation.x = Math.sin(angle) * 0.26;
    group.add(rib);
  }
  const crown = mesh(new THREE.TorusGeometry(0.42, 0.06, 4, 12), BONE_DARK);
  crown.rotation.x = Math.PI / 2;
  crown.position.y = 1.56;
  const ring = glowMesh(new THREE.TorusGeometry(0.5, 0.07, 4, 18), GREEN, 2.1);
  ring.position.set(0, 1.0, 0);
  group.add(plinth, crown, ring);
  return group;
}

function createPouchTalismans(): THREE.Group {
  // Compact and soft. A slumped bag with a drawstring, deliberately asymmetric
  // — the sag on one side is what stops it reading as a box.
  const group = new THREE.Group();
  const body = mesh(new THREE.SphereGeometry(0.32, 8, 6), CLOTH);
  body.scale.set(1.15, 0.85, 0.95);
  body.position.set(0.04, 0.3, 0);
  const neck = mesh(new THREE.CylinderGeometry(0.1, 0.2, 0.16, 7), CLOTH_PALE);
  neck.position.set(-0.06, 0.54, 0);
  const cord = mesh(new THREE.TorusGeometry(0.11, 0.025, 4, 10), RATTAN);
  cord.rotation.x = Math.PI / 2;
  cord.position.set(-0.06, 0.6, 0);
  // Talisman bundles spilling out of the neck — the reason it is a talisman
  // pouch rather than a coin purse.
  for (let i = 0; i < 4; i++) {
    const angle = (i / 4) * Math.PI * 2;
    const bundle = mesh(new THREE.BoxGeometry(0.07, 0.3, 0.07), CLOTH_PALE);
    bundle.position.set(-0.06 + Math.cos(angle) * 0.06, 0.74, Math.sin(angle) * 0.06);
    bundle.rotation.z = Math.cos(angle) * 0.3;
    group.add(bundle);
  }
  const charm = glowMesh(new THREE.OctahedronGeometry(0.07, 0), RED, 1.8);
  charm.position.set(0.2, 0.34, 0.3);
  group.add(body, neck, cord, charm);
  return group;
}

function createLanternGoat(): THREE.Group {
  // Tall, with the light INSIDE a cage. The glow has to be occluded by the
  // frame, so the light reads as contained rather than as a floating sphere.
  const group = new THREE.Group();
  const post = mesh(new THREE.CylinderGeometry(0.05, 0.06, 1.4, 5), WOOD);
  post.position.y = 0.7;
  const arm = mesh(new THREE.BoxGeometry(0.44, 0.05, 0.05), IRON);
  arm.position.set(0.16, 1.38, 0);
  group.add(post, arm);
  const core = glowMesh(new THREE.SphereGeometry(0.15, 8, 6), 0xffb03a, 2.5);
  core.position.set(0.3, 1.16, 0);
  group.add(core);
  // Four corner uprights of the lantern cage.
  for (const [x, z] of [[0.15, 0.15], [0.15, -0.15], [0.45, 0.15], [0.45, -0.15]] as const) {
    const bar = mesh(new THREE.BoxGeometry(0.03, 0.36, 0.03), IRON);
    bar.position.set(x, 1.16, z);
    group.add(bar);
  }
  for (const y of [1.34, 0.98]) {
    const rim = mesh(new THREE.BoxGeometry(0.36, 0.04, 0.36), IRON);
    rim.position.set(0.3, y, 0);
    group.add(rim);
  }
  // The goat skull on top — the family name, made literal and readable.
  const skull = mesh(new THREE.BoxGeometry(0.16, 0.14, 0.22), BONE);
  skull.position.set(0.3, 1.44, 0);
  for (const sign of [-1, 1]) {
    const horn = mesh(new THREE.ConeGeometry(0.04, 0.2, 4), BONE);
    horn.position.set(0.3 + sign * 0.09, 1.56, -0.04);
    horn.rotation.z = sign * 0.6;
    group.add(horn);
  }
  group.add(skull);
  return group;
}

function createScrollVoodoo(): THREE.Group {
  // Low and wide: a partially unrolled scroll lying open. The curl is built
  // from a half-cylinder so it reads as paper under tension.
  const group = new THREE.Group();
  const roll = mesh(new THREE.CylinderGeometry(0.13, 0.13, 0.9, 8), CLOTH_PALE);
  roll.rotation.z = Math.PI / 2;
  roll.position.set(0, 0.13, 0.1);
  const sheet = mesh(new THREE.BoxGeometry(0.72, 0.02, 0.5), 0xcfc2a0);
  sheet.position.set(0, 0.02, -0.22);
  group.add(roll, sheet);
  // Two end-caps of exposed roll, so the sheet is visibly attached to it.
  for (const sign of [-1, 1]) {
    const cap = mesh(new THREE.TorusGeometry(0.13, 0.03, 4, 8), RATTAN);
    cap.rotation.y = Math.PI / 2;
    cap.position.set(sign * 0.44, 0.13, 0.1);
    group.add(cap);
  }
  // Painted sigil on the exposed sheet.
  const sigil = glowMesh(new THREE.BoxGeometry(0.24, 0.02, 0.24), RED, 1.9);
  sigil.position.set(0, 0.04, -0.22);
  group.add(sigil);
  // A stone weight holding the scroll open.
  const weight = mesh(new THREE.DodecahedronGeometry(0.12, 0), 0x555555);
  weight.position.set(0, 0.1, -0.42);
  group.add(weight);
  return group;
}

function createBrazierHellfire(): THREE.Group {
  // Three legs and a wide bowl, unmistakably a fire pit — and the only fetish
  // whose light source is genuinely meant to be fire.
  const group = new THREE.Group();
  const bowl = mesh(new THREE.CylinderGeometry(0.62, 0.36, 0.42, 10), IRON);
  bowl.position.y = 0.76;
  group.add(bowl);
  for (let i = 0; i < 3; i++) {
    const angle = (i / 3) * Math.PI * 2;
    const leg = mesh(new THREE.BoxGeometry(0.1, 0.58, 0.1), IRON);
    leg.position.set(Math.cos(angle) * 0.34, 0.29, Math.sin(angle) * 0.34);
    leg.rotation.z = -Math.cos(angle) * 0.24;
    leg.rotation.x = Math.sin(angle) * 0.24;
    group.add(leg);
  }
  // Coals under the flames, so the fire sits in something.
  const coals = glowMesh(new THREE.CylinderGeometry(0.5, 0.44, 0.1, 10), RED, 2.2);
  coals.position.y = 0.94;
  group.add(coals);
  for (let i = 0; i < 7; i++) {
    const h = 0.44 + (i % 3) * 0.26;
    const flame = glowMesh(new THREE.ConeGeometry(0.15, h, 5), 0xff7a1f, 2.4);
    flame.position.set(Math.cos(i * 0.9) * 0.2, 1.0 + h / 2, Math.sin(i * 0.9) * 0.2);
    group.add(flame);
  }
  return group;
}

function createPlinthAftermath(): THREE.Group {
  // A toppled, broken column. Squat, wide and entirely asymmetric — the only
  // deliberately RUINED silhouette in the set.
  const group = new THREE.Group();
  const drumA = mesh(new THREE.CylinderGeometry(0.6, 0.62, 0.34, 10), 0x54514c);
  drumA.position.set(0.1, 0.17, 0.06);
  drumA.rotation.z = 0.06;
  const drumB = mesh(new THREE.CylinderGeometry(0.56, 0.58, 0.3, 10), 0x4a4744);
  drumB.position.set(-0.34, 0.44, -0.1);
  drumB.rotation.z = 0.32;
  const drumC = mesh(new THREE.CylinderGeometry(0.5, 0.52, 0.26, 10), 0x5c5954);
  drumC.position.set(0.38, 0.38, -0.28);
  drumC.rotation.z = -0.5;
  group.add(drumA, drumB, drumC);
  // Fallen flutes lying in the debris, catching the light.
  for (let i = 0; i < 4; i++) {
    const flute = mesh(new THREE.BoxGeometry(0.1, 0.36, 0.1), 0x63605a);
    flute.position.set(-0.6 + i * 0.42, 0.12, 0.42);
    flute.rotation.set(Math.PI / 2, i * 0.4, 0.2);
    group.add(flute);
  }
  const ember = glowMesh(new THREE.OctahedronGeometry(0.08, 0), RED, 1.6);
  ember.position.set(0.05, 0.4, 0.34);
  group.add(ember);
  return group;
}

function createRattleSpirit(): THREE.Group {
  // The most delicate and the smallest: a gourd on a short handle with a
  // visible seed rattle. Nothing else in the set is this light in the hand.
  const group = new THREE.Group();
  const handle = mesh(new THREE.CylinderGeometry(0.025, 0.03, 0.42, 5), WOOD);
  handle.position.y = 0.21;
  // A double-gourd profile via two stacked spheres of different size — the
  // shape that says "rattle" at any size.
  const lower = mesh(new THREE.SphereGeometry(0.19, 8, 6), 0xa8894f);
  lower.scale.set(1, 0.85, 1);
  lower.position.y = 0.56;
  const upper = mesh(new THREE.SphereGeometry(0.12, 8, 6), 0xa8894f);
  upper.position.y = 0.78;
  group.add(handle, lower, upper);
  const collar = mesh(new THREE.CylinderGeometry(0.06, 0.09, 0.06, 6), RATTAN);
  collar.position.y = 0.68;
  group.add(collar);
  // Burn marks and painted dots: the rattle is decorated, not blank.
  for (let i = 0; i < 5; i++) {
    const angle = (i / 5) * Math.PI * 2;
    const dot = glowMesh(new THREE.BoxGeometry(0.05, 0.05, 0.04), 0x7ce8ff, 1.3);
    dot.position.set(Math.cos(angle) * 0.15, 0.56, Math.sin(angle) * 0.15);
    group.add(dot);
  }
  return group;
}

export const FETISH_MODELS: ReadonlyArray<readonly [string, () => THREE.Group]> = [
  ['model_mask_voodoo_tree', createMaskVoodooTree],
  ['model_mask_skull_totem', createMaskSkullTotem],
  ['model_mask_shrunken_head', createMaskShrunkenHead],
  ['model_mask_spirit_loom', createMaskSpiritLoom],
  ['model_mask_cursed_wood', createMaskCursedWood],
  ['model_mask_palm_shaman', createMaskPalmShaman],
  ['model_chime_bone', createChimeBone],
  ['model_drum_ritual', createDrumRitual],
  ['model_effigy_straw', createEffigyStraw],
  ['model_stake_bleeding', createStakeBleeding],
  ['model_fetish_wreath', createFetishWreath],
  ['model_twig_idol', createTwigIdol],
  ['model_bone_garland', createBoneGarland],
  ['model_spear_rune', createSpearRune],
  ['model_pendant_spirit', createPendantSpirit],
  ['model_shrine_bone_ring', createShrineBoneRing],
  ['model_pouch_talismans', createPouchTalismans],
  ['model_lantern_goat', createLanternGoat],
  ['model_scroll_voodoo', createScrollVoodoo],
  ['model_brazier_hellfire', createBrazierHellfire],
  ['model_plinth_aftermath', createPlinthAftermath],
  ['model_rattle_spirit', createRattleSpirit],
];

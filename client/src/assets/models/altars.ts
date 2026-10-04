/**
 * Altar family — 22 procedural models for `tropical_horror_prefabs.ts`.
 *
 * WHY THESE EXISTED ONLY AS KEYS
 * -----------------------------
 * `prop_altar_*` is the largest group in the tropical-horror prefab set: 22
 * entries, each with a collider, two flickering point lights (green + red) and
 * an `assetKey` — and, until now, no model behind that key. They loaded into
 * the editor library, could be placed, and rendered as a grey wireframe box.
 *
 * Every one declares the SAME two lights regardless of what it is: a green
 * `#22FF55` at intensity 3.4 and a red `#FF2200` at 2.6, both flickering. That
 * is a content bug, not art direction — a Serpent Lair and a Runic Circle
 * have no business casting identical coloured light. It is also a useful
 * signal: the lights were authored as "something occult happens here" rather
 * than per-prop, so the MODELS are free to carry their own identity through
 * silhouette and surface colour without contradicting the light rig.
 *
 * WHAT IS DELIBERATELY SHARED
 * ---------------------------
 * Every altar here is built from the same small vocabulary: a stepped base, a
 * vertical element, and a glowing focal point. That is not laziness, it is what
 * makes 22 objects read as one family. A player who learns "altars are stepped
 * stone with a light in them" recognises every one of them at distance, and
 * then distinguishes a throne from an obelisk from a brazier by silhouette.
 * Variety in the detail, consistency in the grammar.
 *
 * GREEN AND RED ARE USED AS A PAIR THROUGHOUT, matching the declared light rig
 * — but never on the same element. Green is the ritual's active, outward-facing
 * energy (glyphs, flames, offerings); red is the cost of it (blood, wounds,
 * the parts of the altar that have already been paid for). Keeping them on
 * separate parts means the two lights read as two sources rather than one
 * muddy average.
 *
 * ORIGIN CONTRACT
 * ---------------
 * Bottom-anchored on y=0. These prefabs are placed on terrain and their
 * colliders are sized from the origin, so a centred model would sink by half
 * its height. The altar base sits ON y=0 and grows upward.
 */

import * as THREE from 'three';
import { mesh, glowMesh, slab } from './shared';

/** Ritual green. Matches the declared `#22FF55` point light. */
const RITUAL_GREEN = 0x22ff55;
/** Offering red. Matches the declared `#FF2200` point light. */
const BLOOD_RED = 0xff2200;
/** Wet jungle stone — the altar body. */
const STONE_DARK = 0x2e2b28;
const STONE_MID = 0x413c37;
const STONE_LIGHT = 0x565049;
/** Weathered wood and bone. */
const WOOD = 0x3a2b20;
const BONE = 0xcdc2a4;
const BONE_DARK = 0x9a8f74;
const IRON = 0x3d3d42;

/**
 * The stepped plinth every altar stands on.
 *
 * Three steps of decreasing width is the single most reused form in this file,
 * and it is why the family reads as related: the eye locks onto the stepped
 * base and then reads the top element for identity.
 */
function steppedBase(width: number, color = STONE_DARK): THREE.Group {
  const group = new THREE.Group();
  const stepH = 0.16;
  // `slab` already centres itself vertically, so these three need no
  // repositioning — they stack purely by height.
  group.add(slab(width, stepH, width, color));
  const midW = width * 0.78;
  const mid = slab(midW, stepH, midW, color);
  mid.position.y = stepH * 1.5;
  const topW = width * 0.58;
  const top = slab(topW, stepH, topW, color);
  top.position.y = stepH * 2.5;
  group.add(mid, top);
  return group;
}

/**
 * A flat glowing disc laid into the top surface — the ritual focus.
 *
 * A ring rather than a solid disc, so the stone shows through the middle and
 * the glow reads as an inlay instead of a lamp.
 */
function runeRing(radius: number, color = RITUAL_GREEN, y = 0.52): THREE.Mesh {
  const ring = glowMesh(new THREE.TorusGeometry(radius, radius * 0.09, 4, 16), color, 1.8);
  ring.rotation.x = Math.PI / 2;
  ring.position.y = y;
  return ring;
}

// ── The 22 altars ────────────────────────────────────────────────────────────

function createAltarBoneCoven(): THREE.Group {
  const group = steppedBase(2.0);
  const bowl = mesh(new THREE.CylinderGeometry(0.42, 0.3, 0.34, 8), BONE_DARK);
  bowl.position.y = 0.62;
  const ring = runeRing(0.34);
  // Ribs leaning inward over the bowl, so the silhouette is "cauldron" not "table".
  for (let i = 0; i < 6; i++) {
    const angle = (i / 6) * Math.PI * 2;
    const rib = mesh(new THREE.BoxGeometry(0.06, 0.7, 0.06), BONE);
    rib.position.set(Math.cos(angle) * 0.3, 0.85, Math.sin(angle) * 0.3);
    rib.rotation.z = Math.cos(angle) * 0.22;
    rib.rotation.x = -Math.sin(angle) * 0.22;
    group.add(rib);
  }
  group.add(bowl, ring);
  return group;
}

function createAltarRunicCircle(): THREE.Group {
  const group = new THREE.Group();
  // Almost flat: the collider is only 0.2 tall, so this must read as an
  // inlay on the ground rather than as an object standing on it.
  const outer = glowMesh(new THREE.TorusGeometry(1.35, 0.07, 4, 24), RITUAL_GREEN, 2.2);
  outer.rotation.x = Math.PI / 2;
  outer.position.y = 0.04;
  const inner = glowMesh(new THREE.TorusGeometry(0.95, 0.05, 4, 20), RITUAL_GREEN, 1.6);
  inner.rotation.x = Math.PI / 2;
  inner.position.y = 0.05;
  const pillar = mesh(new THREE.BoxGeometry(0.34, 0.2, 0.34), STONE_MID);
  pillar.position.y = 0.1;
  // Radial ticks between the rings — the part that makes it a RUNE circle
  // rather than two concentric circles.
  for (let i = 0; i < 8; i++) {
    const angle = (i / 8) * Math.PI * 2;
    const tick = mesh(new THREE.BoxGeometry(0.08, 0.06, 0.24), STONE_LIGHT);
    tick.position.set(Math.cos(angle) * 1.15, 0.06, Math.sin(angle) * 1.15);
    tick.rotation.y = -angle;
    group.add(tick);
  }
  group.add(outer, inner, pillar);
  return group;
}

function createAltarPentagramFloor(): THREE.Group {
  const group = new THREE.Group();
  // A five-pointed star laid flat, built from five thin crossing bars. Bars
  // rather than lines because lines have no thickness at grazing angles and
  // would disappear exactly when the player is looking down at it.
  const plate = slab(3.8, 0.1, 3.8, 0x241c1c);
  const points: Array<[number, number]> = [
    [0, 1.55], [1.44, 0.48], [0.89, -1.25], [-0.89, -1.25], [-1.44, 0.48],
  ];
  for (let i = 0; i < 5; i++) {
    const [x1, z1] = points[i];
    const [x2, z2] = points[(i + 2) % 5];
    const dx = x2 - x1;
    const dz = z2 - z1;
    const bar = glowMesh(new THREE.BoxGeometry(Math.hypot(dx, dz), 0.05, 0.1), BLOOD_RED, 1.5);
    bar.position.set((x1 + x2) / 2, 0.09, (z1 + z2) / 2);
    bar.rotation.y = -Math.atan2(dz, dx);
    group.add(bar);
  }
  group.add(plate);
  return group;
}

function createAltarIronMaiden(): THREE.Group {
  const group = new THREE.Group();
  const base = slab(1.8, 0.2, 1.8, STONE_DARK);
  // Four corner posts, because a cage has to be enterable-looking to read as
  // a cage. Open on one side at this budget.
  for (const [x, z] of [[-0.72, -0.72], [0.72, -0.72], [-0.72, 0.72], [0.72, 0.72]] as const) {
    const post = mesh(new THREE.BoxGeometry(0.1, 2.6, 0.1), IRON);
    post.position.set(x, 1.3, z);
    group.add(post);
  }
  const lid = mesh(new THREE.BoxGeometry(1.7, 0.16, 1.7), IRON);
  lid.position.y = 2.68;
  const spike = mesh(new THREE.ConeGeometry(0.09, 0.5, 5), 0x6a5a52);
  spike.position.y = 2.5;
  spike.rotation.x = Math.PI;
  group.add(base, lid, spike);
  return group;
}

function createAltarChaliceBlood(): THREE.Group {
  const group = steppedBase(1.4, STONE_LIGHT);
  const stem = mesh(new THREE.CylinderGeometry(0.09, 0.13, 0.42, 8), BONE_DARK);
  stem.position.y = 0.75;
  const cup = mesh(new THREE.CylinderGeometry(0.32, 0.14, 0.3, 10), BONE);
  cup.position.y = 1.1;
  const fill = glowMesh(new THREE.CylinderGeometry(0.27, 0.27, 0.04, 10), BLOOD_RED, 1.9);
  fill.position.y = 1.2;
  group.add(stem, cup, fill);
  return group;
}

function createAltarCandleWax(): THREE.Group {
  const group = steppedBase(1.6);
  // [x offset, candle height]. Heights are deliberately uneven — five
  // identical candles read as a fence, not as an offering.
  const candles: ReadonlyArray<readonly [number, number]> = [
    [-0.3, 0.3], [0.3, 0.34], [0, 0.42], [-0.42, 0.24], [0.42, 0.26],
  ];
  for (const [x, h] of candles) {
    const candle = mesh(new THREE.CylinderGeometry(0.07, 0.08, h, 6), 0xd8cdb4);
    candle.position.set(x, 0.48 + h / 2, x * 0.4);
    const flame = glowMesh(new THREE.ConeGeometry(0.06, 0.16, 5), RITUAL_GREEN, 2.4);
    flame.position.set(x, 0.48 + h + 0.08, x * 0.4);
    group.add(candle, flame);
  }
  return group;
}

function createAltarChainLacuna(): THREE.Group {
  const group = steppedBase(2.0, STONE_MID);
  // A hanging chain: alternating rotated links, deliberately irregular so it
  // reads as slack rather than as a coil.
  let y = 0.55;
  let drift = 0;
  for (let i = 0; i < 7; i++) {
    const link = mesh(new THREE.TorusGeometry(0.11, 0.035, 4, 8), IRON);
    link.position.set(drift, y, 0);
    link.rotation.y = i % 2 === 0 ? 0 : Math.PI / 2;
    link.rotation.x = Math.PI / 2;
    group.add(link);
    y += 0.16;
    drift += i % 2 === 0 ? 0.05 : -0.05;
  }
  const heart = glowMesh(new THREE.OctahedronGeometry(0.16, 0), RITUAL_GREEN, 1.8);
  heart.position.set(drift, y + 0.1, 0);
  group.add(heart);
  return group;
}

function createAltarVoodooThrone(): THREE.Group {
  const group = steppedBase(2.2, STONE_DARK);
  const seat = slab(1.0, 0.24, 0.9, WOOD);
  seat.position.y = 0.62;
  const back = slab(1.0, 1.5, 0.18, WOOD);
  back.position.set(0, 1.4, -0.4);
  // Two horns, the single detail that turns a chair into a THRONE at range.
  for (const x of [-0.44, 0.44]) {
    const horn = mesh(new THREE.ConeGeometry(0.12, 0.7, 6), BONE);
    horn.position.set(x, 2.3, -0.4);
    horn.rotation.z = x > 0 ? -0.4 : 0.4;
    group.add(horn);
  }
  const sigil = glowMesh(new THREE.BoxGeometry(0.5, 0.5, 0.05), RITUAL_GREEN, 1.4);
  sigil.position.set(0, 1.5, -0.3);
  group.add(seat, back, sigil);
  return group;
}

function createAltarRitualTable(): THREE.Group {
  const group = new THREE.Group();
  const top = slab(2.4, 0.16, 1.6, WOOD);
  top.position.y = 0.86;
  for (const [x, z] of [[-1.0, -0.6], [1.0, -0.6], [-1.0, 0.6], [1.0, 0.6]] as const) {
    const leg = mesh(new THREE.BoxGeometry(0.14, 0.78, 0.14), WOOD);
    leg.position.set(x, 0.39, z);
    group.add(leg);
  }
  const bowl = mesh(new THREE.CylinderGeometry(0.24, 0.18, 0.2, 8), BONE_DARK);
  bowl.position.y = 1.04;
  const offering = glowMesh(new THREE.SphereGeometry(0.13, 8, 6), BLOOD_RED, 1.7);
  offering.position.y = 1.12;
  group.add(top, bowl, offering);
  return group;
}

function createAltarDemonicGate(): THREE.Group {
  const group = new THREE.Group();
  const base = slab(2.6, 0.2, 1.0, STONE_DARK);
  // The arch itself: two uprights and a lintel, so light passing through the
  // opening is the point of the object.
  for (const x of [-1.1, 1.1]) {
    const upright = mesh(new THREE.BoxGeometry(0.36, 3.0, 0.5), STONE_MID);
    upright.position.set(x, 1.7, 0);
    group.add(upright);
  }
  const lintel = mesh(new THREE.BoxGeometry(2.7, 0.44, 0.56), STONE_MID);
  lintel.position.y = 3.4;
  const portal = glowMesh(new THREE.BoxGeometry(1.85, 2.9, 0.08), 0x6a1f8a, 1.9);
  portal.position.set(0, 1.7, 0);
  const skull = mesh(new THREE.BoxGeometry(0.5, 0.5, 0.34), BONE);
  skull.position.set(0, 3.7, 0);
  group.add(base, lintel, portal, skull);
  return group;
}

function createAltarCurseStone(): THREE.Group {
  const group = steppedBase(1.6, STONE_MID);
  const stone = mesh(new THREE.DodecahedronGeometry(0.62, 0), STONE_LIGHT);
  stone.scale.set(1, 1.35, 1);
  stone.position.y = 1.15;
  // Red cracks, placed as three offset boxes rather than as a texture.
  for (const [x, y, z, r] of [[0.2, 1.3, 0.2, 0.3], [-0.24, 1.0, -0.14, -0.5], [0.06, 0.85, -0.28, 0.9]] as const) {
    const crack = glowMesh(new THREE.BoxGeometry(0.06, 0.34, 0.06), BLOOD_RED, 2.2);
    crack.position.set(x, y, z);
    crack.rotation.z = r;
    group.add(crack);
  }
  group.add(stone);
  return group;
}

function createAltarAbyssalPodium(): THREE.Group {
  const group = steppedBase(2.0, 0x1c1a22);
  // A well: a dark cylinder recessed into the podium, which reads as depth
  // without needing an actual hole in the geometry.
  const well = mesh(new THREE.CylinderGeometry(0.62, 0.5, 0.34, 12), 0x0d0b10);
  well.position.y = 0.5;
  const rim = glowMesh(new THREE.TorusGeometry(0.62, 0.05, 4, 16), 0x7a3aff, 1.9);
  rim.rotation.x = Math.PI / 2;
  rim.position.y = 0.68;
  group.add(well, rim);
  return group;
}

function createAltarWitchcraftAltar(): THREE.Group {
  const group = steppedBase(2.5, 0x241f2a);
  const slabTop = mesh(new THREE.BoxGeometry(1.7, 0.2, 1.7), 0x2e2836);
  slabTop.position.y = 0.58;
  // A chalk pentagram drawn ON the slab: five thin bars, same construction as
  // the floor star but smaller and greener, so the two read as the same rite
  // at different scales.
  const points: Array<[number, number]> = [[0, 0.62], [0.6, 0.2], [0.37, -0.52], [-0.37, -0.52], [-0.6, 0.2]];
  for (let i = 0; i < 5; i++) {
    const [x1, z1] = points[i];
    const [x2, z2] = points[(i + 2) % 5];
    const bar = glowMesh(new THREE.BoxGeometry(Math.hypot(x2 - x1, z2 - z1), 0.03, 0.05), RITUAL_GREEN, 1.3);
    bar.position.set((x1 + x2) / 2, 0.69, (z1 + z2) / 2);
    bar.rotation.y = -Math.atan2(z2 - z1, x2 - x1);
    group.add(bar);
  }
  group.add(slabTop);
  return group;
}

function createAltarSkeletonStand(): THREE.Group {
  const group = steppedBase(1.5, STONE_DARK);
  const post = mesh(new THREE.CylinderGeometry(0.1, 0.13, 1.1, 6), BONE_DARK);
  post.position.y = 1.05;
  const skull = mesh(new THREE.BoxGeometry(0.42, 0.42, 0.4), BONE);
  skull.position.y = 1.85;
  const jaw = mesh(new THREE.BoxGeometry(0.3, 0.16, 0.3), BONE_DARK);
  jaw.position.set(0, 1.6, 0.05);
  for (const x of [-0.1, 0.1]) {
    const eye = glowMesh(new THREE.BoxGeometry(0.08, 0.08, 0.05), RITUAL_GREEN, 2.2);
    eye.position.set(x, 1.9, 0.2);
    group.add(eye);
  }
  // Ribcage slats hanging off the post.
  for (let i = 0; i < 4; i++) {
    const rib = mesh(new THREE.BoxGeometry(0.5, 0.06, 0.1), BONE);
    rib.position.y = 1.0 + i * 0.16;
    group.add(rib);
  }
  group.add(post, skull, jaw);
  return group;
}

function createAltarJungleSacrificial(): THREE.Group {
  const group = steppedBase(2.8, STONE_MID);
  const basin = mesh(new THREE.CylinderGeometry(0.9, 0.7, 0.36, 12), 0x3a2f2a);
  basin.position.y = 0.66;
  const liquid = glowMesh(new THREE.CylinderGeometry(0.84, 0.84, 0.06, 12), BLOOD_RED, 1.5);
  liquid.position.y = 0.84;
  // Four stakes around the rim: the "sacrificial" half of the read.
  for (let i = 0; i < 4; i++) {
    const angle = (i / 4) * Math.PI * 2 + Math.PI / 4;
    const stake = mesh(new THREE.ConeGeometry(0.1, 0.8, 5), WOOD);
    stake.position.set(Math.cos(angle) * 1.05, 0.88, Math.sin(angle) * 1.05);
    stake.rotation.z = Math.cos(angle) * 0.2;
    group.add(stake);
  }
  group.add(basin, liquid);
  return group;
}

function createAltarSerpentLair(): THREE.Group {
  const group = steppedBase(2.2, 0x1f2a22);
  // A coiled body: a ring of overlapping spheres, thicker at the back so the
  // coil reads as having a head end.
  for (let i = 0; i < 9; i++) {
    const angle = (i / 9) * Math.PI * 2;
    const r = 0.78;
    const seg = mesh(
      new THREE.SphereGeometry(i === 0 ? 0.26 : 0.2, 7, 5),
      i === 0 ? 0x3f6b4a : 0x2f5239,
    );
    seg.position.set(Math.cos(angle) * r, 0.62, Math.sin(angle) * r);
    group.add(seg);
  }
  const head = mesh(new THREE.BoxGeometry(0.34, 0.24, 0.5), 0x4a7d58);
  head.position.set(0, 0.66, 0.95);
  const eye = glowMesh(new THREE.BoxGeometry(0.24, 0.07, 0.05), RITUAL_GREEN, 2.6);
  eye.position.set(0, 0.72, 1.18);
  group.add(head, eye);
  return group;
}

function createAltarCrimsonVessel(): THREE.Group {
  const group = steppedBase(1.8, 0x2a1d1d);
  const vessel = mesh(new THREE.CylinderGeometry(0.44, 0.3, 1.0, 10), 0x4a2320);
  vessel.position.y = 1.0;
  const neck = mesh(new THREE.CylinderGeometry(0.18, 0.26, 0.34, 8), 0x5c2b26);
  neck.position.y = 1.66;
  const brew = glowMesh(new THREE.SphereGeometry(0.16, 8, 6), BLOOD_RED, 2.1);
  brew.position.y = 1.86;
  // Two handles, because a vessel you can grip reads as a vessel.
  for (const x of [-0.4, 0.4]) {
    const handle = mesh(new THREE.TorusGeometry(0.16, 0.04, 4, 8), 0x5c2b26);
    handle.position.set(x, 1.2, 0);
    handle.rotation.y = Math.PI / 2;
    group.add(handle);
  }
  group.add(vessel, neck, brew);
  return group;
}

function createAltarEldritchObelisk(): THREE.Group {
  const group = steppedBase(1.2, 0x1a1a20);
  // The tallest altar in the set at 4.2m, and deliberately so: it is a
  // landmark, and vertical landmarks are how a player navigates without a map.
  const shaft = mesh(new THREE.BoxGeometry(0.62, 3.9, 0.62), 0x272430);
  shaft.position.y = 2.35;
  const tip = mesh(new THREE.ConeGeometry(0.44, 0.7, 4), 0x272430);
  tip.position.y = 4.5;
  tip.rotation.y = Math.PI / 4;
  // Eye, centred and forward-facing. One eye, because a pair reads as a face
  // and a face reads as a creature, which is a different model.
  const eye = glowMesh(new THREE.SphereGeometry(0.17, 10, 8), 0xb46bff, 2.3);
  eye.position.set(0, 3.4, 0.32);
  group.add(shaft, tip, eye);
  return group;
}

function createAltarBloodletGlyph(): THREE.Group {
  const group = new THREE.Group();
  const base = slab(2.4, 0.5, 2.4, STONE_DARK);
  // A single glyph, not a star: four radiating bars and a centre dot.
  const glyph = glowMesh(new THREE.BoxGeometry(1.5, 0.04, 0.09), BLOOD_RED, 1.6);
  glyph.position.y = 0.52;
  const glyphCross = glyph.clone();
  glyphCross.rotation.y = Math.PI / 2;
  const dot = glowMesh(new THREE.CylinderGeometry(0.14, 0.14, 0.05, 10), BLOOD_RED, 2.2);
  dot.position.y = 0.53;
  group.add(base, glyph, glyphCross, dot);
  return group;
}

function createAltarNightshadePyre(): THREE.Group {
  const group = steppedBase(2.0, 0x201f1a);
  // A brazier of twigs, burning green. The flames are cones of differing
  // heights so the fire has an uneven top edge.
  const bowl = mesh(new THREE.CylinderGeometry(0.62, 0.4, 0.36, 10), IRON);
  bowl.position.y = 0.72;
  for (let i = 0; i < 6; i++) {
    const h = 0.4 + (i % 3) * 0.22;
    const flame = glowMesh(new THREE.ConeGeometry(0.16, h, 5), 0x5cff8a, 2.2);
    flame.position.set(Math.cos(i * 1.05) * 0.22, 0.9 + h / 2, Math.sin(i * 1.05) * 0.22);
    group.add(flame);
  }
  for (let i = 0; i < 4; i++) {
    const twig = mesh(new THREE.CylinderGeometry(0.04, 0.05, 0.8, 4), WOOD);
    twig.position.set(Math.cos(i * 1.6) * 0.14, 0.78, Math.sin(i * 1.6) * 0.14);
    twig.rotation.z = Math.cos(i * 1.6) * 0.6;
    twig.rotation.x = Math.sin(i * 1.6) * 0.6;
    group.add(twig);
  }
  group.add(bowl);
  return group;
}

function createAltarCeremonyPlatform(): THREE.Group {
  const group = new THREE.Group();
  // Wide and low (3.2 x 0.6): this is a floor, not a monument.
  const deck = slab(3.2, 0.6, 3.2, STONE_MID);
  const lip = mesh(new THREE.BoxGeometry(3.3, 0.1, 3.3), STONE_DARK);
  lip.position.y = 0.55;
  const ring = glowMesh(new THREE.TorusGeometry(1.2, 0.06, 4, 24), RITUAL_GREEN, 1.7);
  ring.rotation.x = Math.PI / 2;
  ring.position.y = 0.62;
  // Four corner braziers, so the platform reads as lit rather than painted.
  for (const [x, z] of [[-1.3, -1.3], [1.3, -1.3], [-1.3, 1.3], [1.3, 1.3]] as const) {
    const post = mesh(new THREE.BoxGeometry(0.16, 0.5, 0.16), STONE_LIGHT);
    post.position.set(x, 0.85, z);
    const fire = glowMesh(new THREE.SphereGeometry(0.13, 7, 5), RITUAL_GREEN, 2.3);
    fire.position.set(x, 1.2, z);
    group.add(post, fire);
  }
  group.add(deck, lip, ring);
  return group;
}

/**
 * The 22nd altar — an OPTIONAL one, not a missing one.
 *
 * `prop_altar_sacrificial_obsidian` is the only altar in the prefab set that
 * uses the inline `compositeMesh` path instead of an `assetKey`. That path
 * works: `EntityRenderer`'s `composite` meshType assembles the parts from the
 * prefab's own data, so this prefab renders correctly today and always has.
 *
 * This builder therefore has no caller demanding it. It exists because the
 * composite form and a model template are two authoring styles for the same
 * object, and leaving the family at 21 of 22 would invite a future editor to
 * "fix" the inconsistency by deleting the wrong one. If the prefab is ever
 * migrated to an `assetKey`, this is the model it should point at.
 *
 * It is registered anyway — `registerModelTemplate` is idempotent, and the
 * prefab does not reference it — so the model browser shows a complete family.
 */
function createAltarSacrificialObsidian(): THREE.Group {
  const group = steppedBase(2.4, 0x14131a);
  // Obsidian: near-black with a violet cast, and darker than its own base, so
  // it reads as a hole in the ground rather than as a structure.
  const table = mesh(new THREE.BoxGeometry(1.9, 0.26, 1.9), 0x1c1a24);
  table.position.y = 0.66;
  const blade = mesh(new THREE.BoxGeometry(0.1, 1.1, 0.34), 0x2a2634);
  blade.position.set(0, 1.28, 0);
  const edge = glowMesh(new THREE.BoxGeometry(0.04, 1.0, 0.06), 0x8f5cff, 1.9);
  edge.position.set(0, 1.3, 0.18);
  group.add(table, blade, edge);
  return group;
}

export const ALTAR_MODELS: ReadonlyArray<readonly [string, () => THREE.Group]> = [
  ['model_altar_bone_coven', createAltarBoneCoven],
  ['model_altar_runic_circle', createAltarRunicCircle],
  ['model_altar_pentagram_floor', createAltarPentagramFloor],
  ['model_altar_iron_maiden', createAltarIronMaiden],
  ['model_altar_chalice_blood', createAltarChaliceBlood],
  ['model_altar_candle_wax', createAltarCandleWax],
  ['model_altar_chain_lacuna', createAltarChainLacuna],
  ['model_altar_voodoo_throne', createAltarVoodooThrone],
  ['model_altar_ritual_table', createAltarRitualTable],
  ['model_altar_demonic_gate', createAltarDemonicGate],
  ['model_altar_curse_stone', createAltarCurseStone],
  ['model_altar_abyssal_podium', createAltarAbyssalPodium],
  ['model_altar_witchcraft_altar', createAltarWitchcraftAltar],
  ['model_altar_skeleton_stand', createAltarSkeletonStand],
  ['model_altar_jungle_sacrificial', createAltarJungleSacrificial],
  ['model_altar_serpent_lair', createAltarSerpentLair],
  ['model_altar_crimson_vessel', createAltarCrimsonVessel],
  ['model_altar_eldritch_obelisk', createAltarEldritchObelisk],
  ['model_altar_bloodlet_glyph', createAltarBloodletGlyph],
  ['model_altar_nightshade_pyre', createAltarNightshadePyre],
  ['model_altar_ceremony_platform', createAltarCeremonyPlatform],
  ['model_altar_sacrificial_obsidian', createAltarSacrificialObsidian],
];

/**
 * FX family — 21 procedural models for `tropical_horror_prefabs.ts`.
 *
 * WHY THESE ARE ALL EMISSIVE AND THE PROPS ARE NOT
 * ------------------------------------------------
 * Every one of these 21 is a `Prefab_FX` with NO collider, and every one
 * declares a flickering point light. That combination is the definition of
 * "this object is a light source you can see", and it is a different authoring
 * problem from the props in `altars.ts` and `fetish.ts`, which are lit BY
 * lights rather than being lights.
 *
 * A props-and-fetish model built from `mesh()` alone is correct: the declared
 * point light does the work. Build an FX model the same way and you get the
 * exact bug this engine has already produced once — a green glow lighting the
 * ground while the object casting it stays flat matte grey, which reads as a
 * broken material rather than as magic. So every FX here uses `glowMesh` for
 * its light-emitting surfaces, and reserves `mesh()` for the physical shell
 * around them.
 *
 * NO COLLIDERS, SO NOTHING HERE NEEDS A FOOTPRINT
 * -----------------------------------------------
 * The props are sized and placed against box colliders and must be
 * bottom-anchored on y=0. These have no colliders at all, so the origin rule
 * does not apply — they are placed at the emitter's position and are free to
 * grow in whatever direction reads best, which is why several of them float
 * above their origin. That asymmetry with the other two family modules is
 * intentional and worth knowing before editing.
 *
 * SILHOUETTE IS THE ONLY RELIABLE READ
 * ------------------------------------
 * These are all glows, and a glow at distance is a bright blob. So the SHAPE
 * of the glow is what distinguishes them: a vertical pillar, a horizontal
 * layer, a rising column, an orbiting ring. Twenty-one models that were all
 * "a glowing sphere" would be indistinguishable in exactly the conditions
 * where a player most needs to tell them apart — which is precisely the
 * situation the props were designed for.
 */

import * as THREE from 'three';
import { mesh, glowMesh, slab } from './shared';

/**
 * The glow palette, shared with the declared light rig where one exists.
 *
 * Kept as a small set on purpose: twenty-one distinct hues would be visual
 * noise and would not survive distance desaturation anyway. Each hue below
 * carries a meaning, and every model in this file picks one.
 */
const TOXIC_GREEN = 0x5cff8a;   // poison, spore, spore-bloom
const SPIRIT_BLUE = 0x7ce8ff;   // wisp, mote, spirit
const HELLFIRE = 0xff7a1f;      // fire, ember, ember-beam
const BLOOD_RED = 0xff2200;     // curse, blood, corruption
const ARCANE_VIOLET = 0xb46bff; // rune, phosphor, arcane
const ROT_BROWN = 0x9a7a4a;     // fungal, ashen, neutral rot

/**
 * A ring of motes at a fixed radius.
 *
 * The workhorse of this file. Eight orbiting points read as "a contained
 * magical effect" from any angle and cost eight tiny meshes, and because they
 * are on a ring they stay legible when the glow itself has bloomed out into
 * an unreadable smear.
 */
function moteRing(radius: number, count: number, color: number, y = 0): THREE.Group {
  const group = new THREE.Group();
  for (let i = 0; i < count; i++) {
    const angle = (i / count) * Math.PI * 2;
    const mote = glowMesh(new THREE.OctahedronGeometry(0.09, 0), color, 2.2);
    mote.position.set(Math.cos(angle) * radius, y, Math.sin(angle) * radius);
    group.add(mote);
  }
  return group;
}

// ── Fire and ember ───────────────────────────────────────────────────────────

function createFirepitGreen(): THREE.Group {
  // A fire pit whose fire burns green. Reads at distance as "wrong-coloured
  // fire", which is more alarming than any amount of flame detail.
  const group = new THREE.Group();
  const coals = glowMesh(new THREE.CylinderGeometry(0.5, 0.44, 0.14, 10), 0x1f6b3a, 1.6);
  coals.position.y = 0.07;
  group.add(coals);
  // Eight stones around the rim, low and irregular — a ring of fire, not a
  // brazier, which `fetish.ts` already owns.
  for (let i = 0; i < 8; i++) {
    const angle = (i / 8) * Math.PI * 2;
    const stone = mesh(new THREE.DodecahedronGeometry(0.16, 0), 0x3a3a36);
    stone.position.set(Math.cos(angle) * 0.5, 0.06, Math.sin(angle) * 0.5);
    stone.rotation.set(i * 0.4, i * 0.7, 0);
    group.add(stone);
  }
  for (let i = 0; i < 6; i++) {
    const h = 0.5 + (i % 3) * 0.28;
    const flame = glowMesh(new THREE.ConeGeometry(0.17, h, 5), TOXIC_GREEN, 2.4);
    flame.position.set(Math.cos(i * 1.05) * 0.18, 0.14 + h / 2, Math.sin(i * 1.05) * 0.18);
    group.add(flame);
  }
  const ring = moteRing(0.66, 6, TOXIC_GREEN, 0.3);
  group.add(ring);
  return group;
}

function createMistEmber(): THREE.Group {
  // A vertical emitter: embers rising in a column. The vertical read is the
  // point — it is the only model in this set whose glow is TALL.
  const group = new THREE.Group();
  const vents = mesh(new THREE.CylinderGeometry(0.3, 0.4, 0.3, 8), 0x2a2420);
  vents.position.y = 0.15;
  group.add(vents);
  // Embers at staggered heights and radii, so the column is dense at the base
  // and disperses as it rises.
  for (let i = 0; i < 11; i++) {
    const t = i / 10;
    const y = 0.3 + t * 1.5;
    const ember = glowMesh(new THREE.OctahedronGeometry(0.07 - t * 0.03, 0), HELLFIRE, 2.3);
    ember.position.set(Math.cos(i * 2.1) * 0.2 * (0.3 + t), y, Math.sin(i * 2.1) * 0.2 * (0.3 + t));
    group.add(ember);
  }
  return group;
}

function createEmberShroud(): THREE.Group {
  // A low horizontal cluster. Short and wide on purpose, so it is the inverse
  // of `mist_ember` at a glance and the two never confuse.
  const group = new THREE.Group();
  for (let i = 0; i < 7; i++) {
    const angle = (i / 7) * Math.PI * 2;
    const radius = 0.24 + (i % 3) * 0.12;
    const ember = glowMesh(new THREE.DodecahedronGeometry(0.13, 0), HELLFIRE, 2.0);
    ember.position.set(Math.cos(angle) * radius, 0.2 + (i % 2) * 0.18, Math.sin(angle) * radius);
    group.add(ember);
  }
  const bed = glowMesh(new THREE.CylinderGeometry(0.44, 0.4, 0.08, 10), 0x8a3a10, 1.7);
  bed.position.y = 0.04;
  group.add(bed);
  return group;
}

function createBloodEmbers(): THREE.Group {
  // A BEAM, and the only model in this set that is a directional streak. It is
  // meant to be seen from the side, crossing the frame.
  const group = new THREE.Group();
  const emitter = mesh(new THREE.CylinderGeometry(0.16, 0.22, 0.26, 8), 0x2a1010);
  emitter.position.y = 0.13;
  group.add(emitter);
  // Stacked slabs narrowing along the beam axis: a cone of light made of
  // discrete cross-sections, which is what gives it direction at low cost.
  for (let i = 0; i < 7; i++) {
    const t = i / 6;
    const slabMesh = glowMesh(
      new THREE.BoxGeometry(0.34 - t * 0.2, 0.09, 0.34 - t * 0.2),
      BLOOD_RED,
      2.2 - t * 0.5,
    );
    slabMesh.position.y = 0.3 + t * 1.4;
    group.add(slabMesh);
  }
  return group;
}

function createGhostEmber(): THREE.Group {
  // A hovering cluster with a hollow centre, so it reads as a shell of light
  // rather than as a solid ball — the "ghost" in ghost ember.
  const group = new THREE.Group();
  const core = glowMesh(new THREE.OctahedronGeometry(0.2, 0), 0xbfd8ff, 1.4);
  core.position.y = 0.5;
  group.add(core);
  // Two counter-rotating rings around it.
  const ringA = moteRing(0.42, 7, SPIRIT_BLUE, 0.5);
  const ringB = moteRing(0.32, 5, 0xbfd8ff, 0.62);
  ringB.rotation.z = Math.PI / 2;
  group.add(ringA, ringB);
  return group;
}

function createWormlightOrb(): THREE.Group {
  // A pale segmented orb trailing a tail of diminishing segments — a
  // "worm" of light. The only segmented-orb emitter in the set, and the
  // tapering tail is what separates it from `ghost_ember`'s hollow shell.
  const group = new THREE.Group();
  const head = glowMesh(new THREE.SphereGeometry(0.24, 9, 7), 0xd8f0a0, 2.6);
  head.position.y = 0.72;
  group.add(head);
  // Tail segments shrinking and curving away, so it reads as moving.
  for (let i = 1; i <= 5; i++) {
    const segment = glowMesh(
      new THREE.SphereGeometry(0.19 - i * 0.028, 7, 5),
      0xd8f0a0,
      2.3 - i * 0.22,
    );
    segment.position.set(Math.sin(i * 0.9) * 0.14, 0.72 - i * 0.17, i * 0.06);
    group.add(segment);
  }
  // Two feelers, which is what makes the head a worm's rather than a ball's.
  for (const sign of [-1, 1]) {
    const feeler = glowMesh(new THREE.ConeGeometry(0.03, 0.22, 4), 0xd8f0a0, 2.4);
    feeler.position.set(sign * 0.1, 0.94, 0.04);
    feeler.rotation.z = sign * 0.5;
    group.add(feeler);
  }
  const halo = moteRing(0.34, 5, 0xd8f0a0, 0.72);
  group.add(halo);
  return group;
}

// ── Toxic and fungal ────────────────────────────────────────────────────────

function createToxicSwampFog(): THREE.Group {
  // A LOW, WIDE haze. Nothing about it is vertical, so it cannot be confused
  // with any of the columns in this file.
  const group = new THREE.Group();
  for (let i = 0; i < 5; i++) {
    const angle = (i / 5) * Math.PI * 2;
    const puff = glowMesh(
      new THREE.SphereGeometry(0.34, 7, 5),
      TOXIC_GREEN,
      1.3 - i * 0.1,
    );
    puff.scale.set(1.25, 0.55, 1.25);
    puff.position.set(Math.cos(angle) * 0.42, 0.12 + (i % 2) * 0.12, Math.sin(angle) * 0.42);
    group.add(puff);
  }
  const pool = glowMesh(new THREE.CylinderGeometry(0.72, 0.66, 0.06, 12), 0x2a7a44, 1.2);
  pool.position.y = 0.03;
  group.add(pool);
  return group;
}

function createToxicBubble(): THREE.Group {
  // Bubbles RISING: a scattered upward drift of spheres of mixed size, over a
  // small pool. The upward motion is the whole character.
  const group = new THREE.Group();
  const pool = glowMesh(new THREE.CylinderGeometry(0.34, 0.3, 0.08, 10), 0x1f6b3a, 1.6);
  pool.position.y = 0.04;
  group.add(pool);
  // Varying sizes, because equal bubbles read as a grid.
  const sizes = [0.13, 0.09, 0.16, 0.07, 0.11, 0.08, 0.14];
  for (let i = 0; i < sizes.length; i++) {
    const bubble = glowMesh(new THREE.SphereGeometry(sizes[i], 8, 6), TOXIC_GREEN, 2.1);
    const angle = i * 1.7;
    bubble.position.set(Math.cos(angle) * 0.2, 0.2 + i * 0.24, Math.sin(angle) * 0.2);
    group.add(bubble);
  }
  return group;
}

function createFungalCloud(): THREE.Group {
  // A domed cap of drifting spores over a stubby stalk. Reads as "fungus",
  // which is the one noun in this set that needs organic rather than geometric.
  const group = new THREE.Group();
  const stalk = mesh(new THREE.CylinderGeometry(0.14, 0.2, 0.3, 7), 0x6a5a3f);
  stalk.position.y = 0.15;
  group.add(stalk);
  const cap = glowMesh(new THREE.SphereGeometry(0.4, 9, 5, 0, Math.PI * 2, 0, Math.PI * 0.55), ROT_BROWN, 1.7);
  cap.position.y = 0.34;
  group.add(cap);
  // Spores drifting off the cap edge.
  for (let i = 0; i < 6; i++) {
    const angle = (i / 6) * Math.PI * 2;
    const spore = glowMesh(new THREE.OctahedronGeometry(0.06, 0), ROT_BROWN, 1.9);
    spore.position.set(Math.cos(angle) * 0.5, 0.5 + (i % 2) * 0.22, Math.sin(angle) * 0.5);
    group.add(spore);
  }
  return group;
}

function createSporeGlow(): THREE.Group {
  // A stem with a glowing head — bioluminescence. The single most recognisable
  // shape in the set, so it gets the clearest silhouette.
  const group = new THREE.Group();
  const stem = mesh(new THREE.CylinderGeometry(0.07, 0.1, 0.7, 6), 0x4a4438);
  stem.position.y = 0.35;
  const cap = glowMesh(new THREE.SphereGeometry(0.26, 9, 6), TOXIC_GREEN, 2.4);
  cap.scale.set(1, 0.8, 1);
  cap.position.y = 0.8;
  // Gills underneath, which is what makes it read as a mushroom rather than a
  // lollipop — and catches light from below.
  const gills = glowMesh(new THREE.CylinderGeometry(0.26, 0.16, 0.06, 10), 0x2a8a4a, 1.4);
  gills.position.y = 0.66;
  group.add(stem, cap, gills);
  const ring = moteRing(0.42, 6, TOXIC_GREEN, 0.55);
  group.add(ring);
  return group;
}

function createNightmireBloom(): THREE.Group {
  // A closed bud with petals, glowing from inside. Petals rather than another
  // ring of motes, so the organic shapes in this file are not all the same form.
  const group = new THREE.Group();
  const core = glowMesh(new THREE.SphereGeometry(0.2, 8, 6), ARCANE_VIOLET, 2.3);
  core.position.y = 0.3;
  group.add(core);
  // Five petals leaning outward and down, leaving the core visible between them.
  for (let i = 0; i < 5; i++) {
    const angle = (i / 5) * Math.PI * 2;
    const petal = glowMesh(new THREE.ConeGeometry(0.11, 0.44, 4), 0x8a5cff, 1.6);
    petal.position.set(Math.cos(angle) * 0.22, 0.26, Math.sin(angle) * 0.22);
    petal.rotation.z = Math.cos(angle) * 0.85;
    petal.rotation.x = -Math.sin(angle) * 0.85;
    group.add(petal);
  }
  const stem = mesh(new THREE.CylinderGeometry(0.04, 0.06, 0.3, 5), 0x3a2f4a);
  stem.position.y = 0.15;
  group.add(stem);
  return group;
}

// ── Spirit ───────────────────────────────────────────────────────────────────

function createWispSpirit(): THREE.Group {
  // A free-floating orb with a trailing tail. Floats well above the origin,
  // which is permitted here (no collider) and is what makes it read as a
  // hovering spirit rather than a ground decoration.
  const group = new THREE.Group();
  const core = glowMesh(new THREE.SphereGeometry(0.22, 9, 7), SPIRIT_BLUE, 2.5);
  core.position.y = 0.9;
  group.add(core);
  // A tapering tail below the orb: three shrinking spheres, which is the same
  // "teardrop" construction as `rattle_spirit`'s gourd and ties the set
  // together.
  const tail: Array<[number, number]> = [[0.14, 0.68], [0.1, 0.5], [0.06, 0.36]];
  for (const [size, y] of tail) {
    const drop = glowMesh(new THREE.SphereGeometry(size, 7, 5), SPIRIT_BLUE, 1.9);
    drop.position.y = y;
    group.add(drop);
  }
  const ring = moteRing(0.36, 5, 0xbfd8ff, 0.9);
  group.add(ring);
  return group;
}

function createSpectralMote(): THREE.Group {
  // A CLOUD: many motes in a loose sphere. Deliberately the least structured
  // emitter in the file, so it reads as diffuse rather than as an object.
  const group = new THREE.Group();
  for (let i = 0; i < 14; i++) {
    // Spread by a golden-angle spiral so the cloud is even without needing a
    // random source — deterministic, so the model looks identical every time.
    const t = i / 14;
    const phi = Math.acos(1 - 2 * t);
    const theta = i * 2.39996;
    const radius = 0.42 + (i % 3) * 0.1;
    const mote = glowMesh(new THREE.OctahedronGeometry(0.07, 0), SPIRIT_BLUE, 2.1);
    mote.position.set(
      Math.sin(phi) * Math.cos(theta) * radius,
      0.6 + Math.cos(phi) * radius * 0.7,
      Math.sin(phi) * Math.sin(theta) * radius,
    );
    group.add(mote);
  }
  const haze = glowMesh(new THREE.SphereGeometry(0.4, 8, 6), SPIRIT_BLUE, 0.7);
  haze.position.y = 0.6;
  group.add(haze);
  return group;
}

function createPulseFleshSack(): THREE.Group {
  // A hanging sack, glowing through its skin. The only soft-bodied emitter in
  // the set; the low, sagging silhouette is deliberate.
  const group = new THREE.Group();
  const cord = mesh(new THREE.CylinderGeometry(0.02, 0.02, 0.3, 4), 0x4a3a2a);
  cord.position.y = 0.95;
  const body = glowMesh(new THREE.SphereGeometry(0.36, 9, 7), 0xc0405a, 1.5);
  body.scale.set(0.95, 1.2, 0.95);
  body.position.y = 0.6;
  group.add(cord, body);
  // Veins: thin bright lines over the surface, so it reads as skin over
  // something hot rather than as a coloured ball.
  for (let i = 0; i < 5; i++) {
    const angle = (i / 5) * Math.PI * 2;
    const vein = glowMesh(new THREE.BoxGeometry(0.04, 0.5, 0.04), 0xff5566, 1.9);
    vein.position.set(Math.cos(angle) * 0.3, 0.62, Math.sin(angle) * 0.3);
    group.add(vein);
  }
  const binding = mesh(new THREE.TorusGeometry(0.14, 0.04, 4, 10), 0x4a3a2a);
  binding.rotation.x = Math.PI / 2;
  binding.position.y = 0.86;
  group.add(binding);
  return group;
}

// ── Arcane / curse ───────────────────────────────────────────────────────────

function createRuneGlow(): THREE.Group {
  // A vertical glyph column. The rune version of `mist_ember`: same columnar
  // read, but hard-edged violet instead of soft orange, so the two never
  // confuse despite sharing a silhouette.
  const group = new THREE.Group();
  const pillar = glowMesh(new THREE.CylinderGeometry(0.14, 0.2, 2.2, 8), ARCANE_VIOLET, 2.0);
  pillar.position.y = 1.1;
  group.add(pillar);
  // Three rune bands breaking up the shaft into readable sections.
  for (const y of [0.5, 1.1, 1.7]) {
    const band = glowMesh(new THREE.BoxGeometry(0.34, 0.1, 0.34), 0xe0c0ff, 2.5);
    band.position.y = y;
    group.add(band);
  }
  const cap = glowMesh(new THREE.OctahedronGeometry(0.22, 0), 0xe0c0ff, 2.6);
  cap.position.y = 2.35;
  group.add(cap);
  return group;
}

function createPulseRunePillar(): THREE.Group {
  // A rune pillar with an orbiting band — the difference from `rune_glow` is
  // the motion. A static column and a rotating one read as different effects
  // even when the player cannot see the animation clearly.
  const group = new THREE.Group();
  const core = glowMesh(new THREE.CylinderGeometry(0.16, 0.22, 1.6, 8), ARCANE_VIOLET, 1.8);
  core.position.y = 0.8;
  group.add(core);
  // Two bands at different heights and tilts, so the orbit reads as 3D.
  const bandA = glowMesh(new THREE.TorusGeometry(0.4, 0.05, 4, 14), 0xe0c0ff, 2.4);
  bandA.rotation.x = Math.PI / 2;
  bandA.position.y = 0.7;
  const bandB = glowMesh(new THREE.TorusGeometry(0.32, 0.045, 4, 14), 0x9a5cff, 2.3);
  bandB.rotation.set(Math.PI / 2.6, 0, Math.PI / 3);
  bandB.position.y = 1.15;
  group.add(bandA, bandB);
  const base = slab(0.6, 0.12, 0.6, 0x241f2a);
  group.add(base);
  return group;
}

function createCurseBurst(): THREE.Group {
  // A FOUNTAIN: light spraying upward and outward from a point. Distinct from
  // the columns because it has no vertical shaft at all — the light IS the
  // shape, and it moves.
  const group = new THREE.Group();
  const source = glowMesh(new THREE.SphereGeometry(0.16, 8, 6), BLOOD_RED, 2.5);
  source.position.y = 0.16;
  group.add(source);
  // Droplets flung along ballistic arcs, thinning with distance.
  for (let i = 0; i < 9; i++) {
    const angle = (i / 9) * Math.PI * 2;
    const dist = 0.36 + (i % 3) * 0.16;
    const drop = glowMesh(new THREE.OctahedronGeometry(0.08 - (i % 3) * 0.015, 0), 0xff5544, 2.2);
    drop.position.set(Math.cos(angle) * dist, 0.42 + (i % 3) * 0.24, Math.sin(angle) * dist);
    group.add(drop);
  }
  const splash = moteRing(0.62, 7, BLOOD_RED, 0.06);
  group.add(splash);
  return group;
}

function createAshenPillar(): THREE.Group {
  // A tapering column with an ember core, rising from rubble. Reads as "burned
  // out", which is why its glow is dimmer than every other violet pillar.
  const group = new THREE.Group();
  const column = mesh(new THREE.CylinderGeometry(0.24, 0.42, 2.0, 7), 0x2a2622);
  column.position.y = 1.0;
  group.add(column);
  // Ember seams glowing through the ash, not a solid glowing column.
  for (let i = 0; i < 4; i++) {
    const y = 0.3 + i * 0.46;
    const seam = glowMesh(new THREE.TorusGeometry(0.3 - i * 0.02, 0.035, 4, 10), 0xb44a10, 2.1);
    seam.rotation.set(Math.PI / 2, 0, i * 0.3);
    seam.position.y = y;
    group.add(seam);
  }
  const crown = glowMesh(new THREE.OctahedronGeometry(0.16, 0), 0xd85a1a, 2.4);
  crown.position.y = 2.12;
  group.add(crown);
  // Rubble at the foot.
  for (let i = 0; i < 5; i++) {
    const angle = (i / 5) * Math.PI * 2;
    const chunk = mesh(new THREE.DodecahedronGeometry(0.12, 0), 0x35312d);
    chunk.position.set(Math.cos(angle) * 0.46, 0.06, Math.sin(angle) * 0.46);
    group.add(chunk);
  }
  return group;
}

function createVenomDrift(): THREE.Group {
  // A horizontal DRIFT: droplets moving along a line rather than rising or
  // falling. The one axis-aligned effect in the set.
  const group = new THREE.Group();
  const nozzle = mesh(new THREE.ConeGeometry(0.16, 0.3, 6), 0x2a2a2a);
  nozzle.rotation.z = -Math.PI / 2;
  nozzle.position.set(-0.5, 0.24, 0);
  group.add(nozzle);
  // Droplets spaced along the drift axis, shrinking and fading.
  for (let i = 0; i < 7; i++) {
    const t = i / 6;
    const drop = glowMesh(new THREE.SphereGeometry(0.12 - t * 0.06, 7, 5), 0x9aff3a, 2.3 - t * 0.6);
    drop.position.set(-0.32 + t * 1.1, 0.24 + Math.sin(i * 1.4) * 0.06, 0);
    group.add(drop);
  }
  return group;
}

function createGlowshrine(): THREE.Group {
  // The brightest and largest emitter in the set, and the only one with
  // architecture. A stepped base carrying a radiant core: it is a landmark,
  // so it is sized and lit to be visible from across a zone.
  const group = new THREE.Group();
  const stepA = slab(1.2, 0.16, 1.2, 0x2e2a34);
  const stepB = slab(0.9, 0.16, 0.9, 0x3a3542);
  stepB.position.y = 0.24;
  const stepC = slab(0.62, 0.16, 0.62, 0x464050);
  stepC.position.y = 0.4;
  group.add(stepA, stepB, stepC);
  const core = glowMesh(new THREE.OctahedronGeometry(0.4, 0), 0xffd8a0, 2.8);
  core.position.y = 1.0;
  group.add(core);
  // Four corner shards framing the core — the shrine's "architecture".
  for (const [x, z] of [[-0.4, -0.4], [0.4, -0.4], [-0.4, 0.4], [0.4, 0.4]] as const) {
    const shard = glowMesh(new THREE.ConeGeometry(0.1, 0.7, 4), ARCANE_VIOLET, 2.0);
    shard.position.set(x, 0.9, z);
    shard.rotation.z = x > 0 ? -0.2 : 0.2;
    shard.rotation.x = z > 0 ? 0.2 : -0.2;
    group.add(shard);
  }
  const halo = moteRing(0.68, 8, 0xffd8a0, 1.0);
  group.add(halo);
  return group;
}

function createPhosphorFlare(): THREE.Group {
  // A flare on a spike, throwing light upward. The spike is what separates it
  // from `ashen_pillar` and `rune_glow` — it is a beacon you can see over
  // obstacles, not a column you walk around.
  const group = new THREE.Group();
  const spike = mesh(new THREE.ConeGeometry(0.14, 1.5, 6), 0x3a3530);
  spike.position.y = 0.75;
  group.add(spike);
  const flare = glowMesh(new THREE.ConeGeometry(0.2, 0.6, 6), 0x9fffd8, 2.8);
  flare.position.y = 1.7;
  group.add(flare);
  // An upward flare cone of light, narrow and tall.
  const shaft = glowMesh(new THREE.CylinderGeometry(0.06, 0.16, 0.8, 6), 0x9fffd8, 1.8);
  shaft.position.y = 2.3;
  group.add(shaft);
  const ring = moteRing(0.3, 5, 0x9fffd8, 1.7);
  group.add(ring);
  return group;
}

export const FX_MODELS: ReadonlyArray<readonly [string, () => THREE.Group]> = [
  ['model_firepit_green', createFirepitGreen],
  ['model_mist_ember', createMistEmber],
  ['model_ember_shroud', createEmberShroud],
  ['model_blood_embers', createBloodEmbers],
  ['model_ghost_ember', createGhostEmber],
  ['model_wormlight_orb', createWormlightOrb],
  ['model_toxic_swamp_fog', createToxicSwampFog],
  ['model_toxic_bubble', createToxicBubble],
  ['model_fungal_cloud', createFungalCloud],
  ['model_spore_glow', createSporeGlow],
  ['model_nightmire_bloom', createNightmireBloom],
  ['model_wisp_spirit', createWispSpirit],
  ['model_spectral_mote', createSpectralMote],
  ['model_pulse_flesh_sack', createPulseFleshSack],
  ['model_rune_glow', createRuneGlow],
  ['model_pulse_rune_pillar', createPulseRunePillar],
  ['model_curse_burst', createCurseBurst],
  ['model_ashen_pillar', createAshenPillar],
  ['model_venom_drift', createVenomDrift],
  ['model_glowshrine', createGlowshrine],
  ['model_phosphor_flare', createPhosphorFlare],
];

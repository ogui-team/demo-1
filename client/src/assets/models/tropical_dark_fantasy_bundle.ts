/**
 * TROPICAL DARK FANTASY ALL-IN-ONE ENGINE MODEL BUNDLE
 * Total Models: 169 unique (Weapons, Enemies, Shrines & Props)
 *
 * Wired into the registry by `registerBuiltinModelAssets()` in
 * `client/src/assets/models/index.ts` — three of its keys
 * (model_weapon_shotgun, model_tome_dark, model_pillar_gothic) are
 * registered there first, and registration is first-wins, so those
 * keep the versions index.ts authored.
 * Origin convention: Ground base sits on y = 0.
 * Material specification: FlatShading low-poly Lambert/Phong + GlowMesh.
 */
import * as THREE from 'three';
import { enemyMesh, glowMesh, mesh, placed, slab } from './shared';

// Model: Mine Crate (Docs Reference) (model_mine_crate)
// Description: Reference model from engine docs with slab base, lid, and repeating bands.
function createMineCrate(): THREE.Group {
  const group = new THREE.Group();

  const body = slab(0.9, 0.7, 0.9, 0x5a4a2a);   // base sits on y = 0

  const lid = mesh(new THREE.BoxGeometry(0.95, 0.12, 0.95), 0x3f3319);
  lid.position.y = 0.76;

  const band = mesh(new THREE.BoxGeometry(0.98, 0.08, 0.2), 0x2a2416);
  band.position.y = 0.18;

  const bandB = placed(band, 0, 0.48, 0);

  group.add(body, lid, band, bandB);
  return group;
}

// Model: Double-Barrel Shotgun (model_weapon_shotgun)
// Description: Double-barrel breach-loading shotgun with walnut stock, steel frame, and twin barrels.
function createShotgun(): THREE.Group {
  const group = new THREE.Group();

  const stock = mesh(new THREE.BoxGeometry(0.08, 0.18, 0.35), 0x3f3319);
  stock.position.set(0, 0.3, -0.4);
  stock.rotation.x = THREE.MathUtils.degToRad(-12);

  const grip = mesh(new THREE.BoxGeometry(0.07, 0.14, 0.16), 0x2a2416);
  grip.position.set(0, 0.22, -0.15);
  grip.rotation.x = THREE.MathUtils.degToRad(22);

  const receiver = mesh(new THREE.BoxGeometry(0.1, 0.14, 0.25), 0x334155);
  receiver.position.set(0, 0.32, 0.02);

  const triggerGuard = mesh(new THREE.TorusGeometry(0.045, 0.012, 4, 6), 0x64748b);
  triggerGuard.position.set(0, 0.22, -0.04);
  triggerGuard.rotation.y = THREE.MathUtils.degToRad(90);

  const barrelLeft = mesh(new THREE.CylinderGeometry(0.032, 0.032, 0.75, 8), 0x1e293b);
  barrelLeft.position.set(-0.034, 0.35, 0.52);
  barrelLeft.rotation.x = THREE.MathUtils.degToRad(90);

  const barrelRight = mesh(new THREE.CylinderGeometry(0.032, 0.032, 0.75, 8), 0x1e293b);
  barrelRight.position.set(0.034, 0.35, 0.52);
  barrelRight.rotation.x = THREE.MathUtils.degToRad(90);

  const forend = mesh(new THREE.BoxGeometry(0.12, 0.08, 0.3), 0x5a4a2a);
  forend.position.set(0, 0.28, 0.32);

  const sightBead = mesh(new THREE.SphereGeometry(0.016, 4, 3), 0xf59e0b);
  sightBead.position.set(0, 0.39, 0.88);

  group.add(stock, grip, receiver, triggerGuard, barrelLeft, barrelRight, forend, sightBead);
  return group;
}

// Model: Runic Battleaxe (model_axe_runic)
// Description: Double-headed dwarven battleaxe with glowing runic soul core and leather bindings.
function createRunicAxe(): THREE.Group {
  const group = new THREE.Group();

  const shaft = mesh(new THREE.CylinderGeometry(0.035, 0.04, 1.1, 8), 0x2a2416);
  shaft.position.y = 0.55;

  const gripWrap = mesh(new THREE.CylinderGeometry(0.044, 0.044, 0.35, 8), 0x6e4720);
  gripWrap.position.y = 0.3;

  const pommel = mesh(new THREE.ConeGeometry(0.065, 0.09, 6), 0x64748b);
  pommel.position.y = 0.045;
  pommel.rotation.x = THREE.MathUtils.degToRad(180);

  const collar = mesh(new THREE.BoxGeometry(0.12, 0.15, 0.12), 0x334155);
  collar.position.y = 0.95;

  const bladeLeft = mesh(new THREE.CylinderGeometry(0.32, 0.32, 0.04, 3), 0xcbd5e1);
  bladeLeft.position.set(-0.22, 0.95, 0);
  bladeLeft.rotation.x = THREE.MathUtils.degToRad(90);
  bladeLeft.rotation.z = THREE.MathUtils.degToRad(90);

  const bladeRight = mesh(new THREE.CylinderGeometry(0.32, 0.32, 0.04, 3), 0xcbd5e1);
  bladeRight.position.set(0.22, 0.95, 0);
  bladeRight.rotation.x = THREE.MathUtils.degToRad(90);
  bladeRight.rotation.z = THREE.MathUtils.degToRad(-90);

  const runeCore = glowMesh(new THREE.OctahedronGeometry(0.065, 0), 0x06b6d4, 2.2);
  runeCore.position.set(0, 0.95, 0.065);
  runeCore.rotation.y = THREE.MathUtils.degToRad(45);

  const headSpike = mesh(new THREE.ConeGeometry(0.04, 0.16, 4), 0x64748b);
  headSpike.position.y = 1.12;
  headSpike.rotation.y = THREE.MathUtils.degToRad(45);

  group.add(shaft, gripWrap, pommel, collar, bladeLeft, bladeRight, runeCore, headSpike);
  return group;
}

// Model: Gothic Broadsword (model_sword_bastard)
// Description: Two-handed bastard sword with faceted fuller, brass crossguard, and ruby pommel.
function createBastardSword(): THREE.Group {
  const group = new THREE.Group();

  const pommel = glowMesh(new THREE.OctahedronGeometry(0.055, 0), 0xef4444, 1.4);
  pommel.position.y = 0.06;
  pommel.rotation.y = THREE.MathUtils.degToRad(45);

  const grip = mesh(new THREE.CylinderGeometry(0.024, 0.026, 0.28, 6), 0x1c1917);
  grip.position.y = 0.22;

  const crossguard = mesh(new THREE.BoxGeometry(0.44, 0.04, 0.07), 0xf59e0b);
  crossguard.position.y = 0.38;

  const blade = mesh(new THREE.BoxGeometry(0.08, 0.85, 0.02), 0xcbd5e1);
  blade.position.y = 0.83;

  const tip = mesh(new THREE.ConeGeometry(0.056, 0.16, 4), 0xcbd5e1);
  tip.position.y = 1.33;
  tip.rotation.y = THREE.MathUtils.degToRad(45);

  const fullerGroove = mesh(new THREE.BoxGeometry(0.025, 0.65, 0.025), 0x334155);
  fullerGroove.position.y = 0.75;

  group.add(pommel, grip, crossguard, blade, tip, fullerGroove);
  return group;
}

// Model: Archmage Fire Staff (model_staff_fire)
// Description: Enchanted walking staff with brass stabilization rings and levitating hellfire crystal.
function createFireStaff(): THREE.Group {
  const group = new THREE.Group();

  const woodShaft = mesh(new THREE.CylinderGeometry(0.035, 0.03, 1.4, 7), 0x5a4a2a);
  woodShaft.position.y = 0.7;

  const bottomFerrule = mesh(new THREE.ConeGeometry(0.038, 0.1, 6), 0xb45309);
  bottomFerrule.position.y = 0.05;
  bottomFerrule.rotation.x = THREE.MathUtils.degToRad(180);

  const middleRing = mesh(new THREE.TorusGeometry(0.055, 0.015, 4, 8), 0xf59e0b);
  middleRing.position.y = 0.85;
  middleRing.rotation.x = THREE.MathUtils.degToRad(90);

  const topRing = mesh(new THREE.TorusGeometry(0.065, 0.02, 4, 8), 0xf59e0b);
  topRing.position.y = 1.38;
  topRing.rotation.x = THREE.MathUtils.degToRad(90);

  const clawLeft = mesh(new THREE.ConeGeometry(0.025, 0.22, 4), 0x334155);
  clawLeft.position.set(-0.07, 1.48, 0);
  clawLeft.rotation.z = THREE.MathUtils.degToRad(-25);

  const clawRight = mesh(new THREE.ConeGeometry(0.025, 0.22, 4), 0x334155);
  clawRight.position.set(0.07, 1.48, 0);
  clawRight.rotation.z = THREE.MathUtils.degToRad(25);

  const fireCrystal = glowMesh(new THREE.OctahedronGeometry(0.11, 0), 0xf97316, 2.8);
  fireCrystal.position.y = 1.54;
  fireCrystal.rotation.x = THREE.MathUtils.degToRad(15);
  fireCrystal.rotation.y = THREE.MathUtils.degToRad(45);
  fireCrystal.rotation.z = THREE.MathUtils.degToRad(10);

  group.add(woodShaft, bottomFerrule, middleRing, topRing, clawLeft, clawRight, fireCrystal);
  return group;
}

// Model: Sci-Fi Plasma Carbine (model_weapon_blaster)
// Description: Tactical energy carbine with glowing soul-cyan plasma cell and rail chassis.
function createPlasmaBlaster(): THREE.Group {
  const group = new THREE.Group();

  const mainChassis = mesh(new THREE.BoxGeometry(0.1, 0.16, 0.45), 0x1e293b);
  mainChassis.position.y = 0.32;

  const ergonomicGrip = mesh(new THREE.BoxGeometry(0.08, 0.18, 0.12), 0x0f172a);
  ergonomicGrip.position.set(0, 0.16, -0.12);
  ergonomicGrip.rotation.x = THREE.MathUtils.degToRad(22);

  const plasmaCell = glowMesh(new THREE.CylinderGeometry(0.042, 0.042, 0.22, 8), 0x06b6d4, 2.5);
  plasmaCell.position.set(0, 0.32, 0.02);
  plasmaCell.rotation.x = THREE.MathUtils.degToRad(90);

  const emitterBarrel = mesh(new THREE.BoxGeometry(0.08, 0.09, 0.4), 0x334155);
  emitterBarrel.position.set(0, 0.34, 0.38);

  const plasmaMuzzle = glowMesh(new THREE.CylinderGeometry(0.038, 0.048, 0.08, 6), 0x06b6d4, 1.8);
  plasmaMuzzle.position.set(0, 0.34, 0.62);
  plasmaMuzzle.rotation.x = THREE.MathUtils.degToRad(90);

  const topScopeRail = mesh(new THREE.BoxGeometry(0.04, 0.04, 0.3), 0xeab308);
  topScopeRail.position.set(0, 0.42, 0.05);

  group.add(mainChassis, ergonomicGrip, plasmaCell, emitterBarrel, plasmaMuzzle, topScopeRail);
  return group;
}

// Model: Grimoire of the Void (model_tome_dark)
// Description: Ancient leather-bound tome with parchment leaves and a pulsing void eye.
function createDarkTome(): THREE.Group {
  const group = new THREE.Group();

  const backCover = slab(0.42, 0.03, 0.55, 0x1c1917);   // base sits on y = 0

  const parchmentPages = mesh(new THREE.BoxGeometry(0.38, 0.12, 0.5), 0xd4c7b0);
  parchmentPages.position.set(0.01, 0.09, 0);

  const frontCover = mesh(new THREE.BoxGeometry(0.42, 0.03, 0.55), 0x1c1917);
  frontCover.position.y = 0.165;

  const leatherSpine = mesh(new THREE.BoxGeometry(0.04, 0.165, 0.55), 0x2a2416);
  leatherSpine.position.set(-0.2, 0.09, 0);

  const voidEyeRune = glowMesh(new THREE.OctahedronGeometry(0.07, 0), 0xa855f7, 2.4);
  voidEyeRune.position.set(0.02, 0.19, 0);
  voidEyeRune.rotation.y = THREE.MathUtils.degToRad(45);

  group.add(backCover, parchmentPages, frontCover, leatherSpine, voidEyeRune);
  return group;
}

// Model: Gothic Dungeon Pillar (model_pillar_gothic)
// Description: Carved granite architectural column with stepped plinth and crown capital.
function createGothicPillar(): THREE.Group {
  const group = new THREE.Group();

  const plinthBase = slab(0.8, 0.18, 0.8, 0x1e293b);   // base sits on y = 0

  const secondStep = mesh(new THREE.BoxGeometry(0.65, 0.12, 0.65), 0x334155);
  secondStep.position.y = 0.24;

  const columnShaft = mesh(new THREE.CylinderGeometry(0.24, 0.26, 1.6, 8), 0x475569);
  columnShaft.position.y = 1.1;

  const capitalCrown = mesh(new THREE.BoxGeometry(0.72, 0.16, 0.72), 0x334155);
  capitalCrown.position.y = 1.98;

  const abacusSlab = mesh(new THREE.BoxGeometry(0.85, 0.1, 0.85), 0x1e293b);
  abacusSlab.position.y = 2.11;

  group.add(plinthBase, secondStep, columnShaft, capitalCrown, abacusSlab);
  return group;
}

// Model: Dwarven War Maul (model_hammer_war)
// Description: Heavy crushing weapon with faceted striking head and rear armor-piercing spike.
function createWarHammer(): THREE.Group {
  const group = new THREE.Group();

  const steelShaft = mesh(new THREE.CylinderGeometry(0.036, 0.038, 0.95, 8), 0x334155);
  steelShaft.position.y = 0.475;

  const leatherGrip = mesh(new THREE.CylinderGeometry(0.044, 0.044, 0.32, 8), 0x6e4720);
  leatherGrip.position.y = 0.28;

  const pommelRing = mesh(new THREE.TorusGeometry(0.05, 0.016, 4, 8), 0xb45309);
  pommelRing.position.y = 0.035;
  pommelRing.rotation.y = THREE.MathUtils.degToRad(90);

  const strikingBlock = mesh(new THREE.BoxGeometry(0.22, 0.2, 0.38), 0x64748b);
  strikingBlock.position.set(0, 0.88, 0.04);

  const strikingFace = mesh(new THREE.BoxGeometry(0.24, 0.22, 0.08), 0xcbd5e1);
  strikingFace.position.set(0, 0.88, 0.24);

  const piercingBeak = mesh(new THREE.ConeGeometry(0.065, 0.26, 4), 0xcbd5e1);
  piercingBeak.position.set(0, 0.88, -0.26);
  piercingBeak.rotation.x = THREE.MathUtils.degToRad(-90);
  piercingBeak.rotation.y = THREE.MathUtils.degToRad(45);

  const crownNut = mesh(new THREE.OctahedronGeometry(0.055, 0), 0xf59e0b);
  crownNut.position.set(0, 1.01, 0.04);
  crownNut.rotation.y = THREE.MathUtils.degToRad(45);

  group.add(steelShaft, leatherGrip, pommelRing, strikingBlock, strikingFace, piercingBeak, crownNut);
  return group;
}

// Model: Tiki Witch Doctor (model_enemy_tiki_witchdoctor)
// Description: Tribal necromancer in carved grimace mask, feathered ceremonial headdress, shrunken heads, and glowing skull staff.
function createTikiWitchdoctor(): THREE.Group {
  const group = new THREE.Group();

  const footLeft = slab(0.12, 0.08, 0.18, 0x3f3319);   // base sits on y = 0
  footLeft.position.x = -0.14;
  footLeft.position.z = 0.04;
  footLeft.position.y += 0.005;
  footLeft.rotation.y = THREE.MathUtils.degToRad(-10);

  const footRight = slab(0.12, 0.08, 0.18, 0x3f3319);   // base sits on y = 0
  footRight.position.x = 0.14;
  footRight.position.z = 0.04;
  footRight.position.y += 0.005;
  footRight.rotation.y = THREE.MathUtils.degToRad(10);

  const shinLeft = enemyMesh(new THREE.CylinderGeometry(0.045, 0.04, 0.28, 6), 0x5a4a2a);
  shinLeft.position.set(-0.14, 0.205, 0);
  shinLeft.rotation.z = THREE.MathUtils.degToRad(-4);

  const shinRight = enemyMesh(new THREE.CylinderGeometry(0.045, 0.04, 0.28, 6), 0x5a4a2a);
  shinRight.position.set(0.14, 0.205, 0);
  shinRight.rotation.z = THREE.MathUtils.degToRad(4);

  const grassLoincloth = enemyMesh(new THREE.CylinderGeometry(0.22, 0.22, 0.18, 3), 0x65a30d);
  grassLoincloth.position.set(0, 0.385, 0.04);
  grassLoincloth.rotation.x = THREE.MathUtils.degToRad(180);

  const pelvisBoneBelt = enemyMesh(new THREE.BoxGeometry(0.32, 0.12, 0.22), 0x2a2416);
  pelvisBoneBelt.position.y = 0.445;

  const shrunkenHeadBelt = enemyMesh(new THREE.OctahedronGeometry(0.05, 0), 0xd4c7b0);
  shrunkenHeadBelt.position.set(0, 0.445, 0.13);
  shrunkenHeadBelt.rotation.y = THREE.MathUtils.degToRad(45);

  const ribbedTorso = enemyMesh(new THREE.BoxGeometry(0.34, 0.42, 0.24), 0x5a4a2a);
  ribbedTorso.position.y = 0.685;

  const fangNecklace = enemyMesh(new THREE.TorusGeometry(0.16, 0.02, 4, 8), 0xf59e0b);
  fangNecklace.position.set(0, 0.885, 0.04);
  fangNecklace.rotation.x = THREE.MathUtils.degToRad(75);

  const carvedTotemMask = enemyMesh(new THREE.BoxGeometry(0.38, 0.52, 0.14), 0x2a2416);
  carvedTotemMask.position.set(0, 1.085, 0.14);
  carvedTotemMask.rotation.x = THREE.MathUtils.degToRad(-6);

  const maskNoseBridge = enemyMesh(new THREE.CylinderGeometry(0.1, 0.1, 0.04, 3), 0xb45309);
  maskNoseBridge.position.set(0, 1.065, 0.22);

  const soulEyeLeft = glowMesh(new THREE.OctahedronGeometry(0.045, 0), 0x06b6d4, 2.8);
  soulEyeLeft.position.set(-0.09, 1.145, 0.22);

  const soulEyeRight = glowMesh(new THREE.OctahedronGeometry(0.045, 0), 0x06b6d4, 2.8);
  soulEyeRight.position.set(0.09, 1.145, 0.22);

  const grimaceTeeth = glowMesh(new THREE.BoxGeometry(0.2, 0.05, 0.04), 0xef4444, 2.2);
  grimaceTeeth.position.set(0, 0.945, 0.22);

  const quetzalCrownL = enemyMesh(new THREE.CylinderGeometry(0.32, 0.32, 0.04, 3), 0xdc2626);
  quetzalCrownL.position.set(-0.15, 1.455, 0.06);
  quetzalCrownL.rotation.z = THREE.MathUtils.degToRad(-145);

  const quetzalCrownCenter = enemyMesh(new THREE.CylinderGeometry(0.4, 0.4, 0.04, 3), 0x16a34a);
  quetzalCrownCenter.position.set(0, 1.525, 0.05);
  quetzalCrownCenter.rotation.z = THREE.MathUtils.degToRad(180);

  const quetzalCrownR = enemyMesh(new THREE.CylinderGeometry(0.32, 0.32, 0.04, 3), 0xeab308);
  quetzalCrownR.position.set(0.15, 1.455, 0.06);
  quetzalCrownR.rotation.z = THREE.MathUtils.degToRad(145);

  const armLeft = enemyMesh(new THREE.CylinderGeometry(0.045, 0.038, 0.46, 6), 0x5a4a2a);
  armLeft.position.set(-0.25, 0.655, 0.05);
  armLeft.rotation.x = THREE.MathUtils.degToRad(15);
  armLeft.rotation.z = THREE.MathUtils.degToRad(15);

  const gourdRattle = enemyMesh(new THREE.OctahedronGeometry(0.09, 0), 0xca8a04);
  gourdRattle.position.set(-0.34, 0.445, 0.16);
  gourdRattle.rotation.y = THREE.MathUtils.degToRad(45);

  const boneStaffPole = enemyMesh(new THREE.CylinderGeometry(0.025, 0.03, 1.45, 6), 0xe2e8f0);
  boneStaffPole.position.set(0.32, 0.725, 0.15);
  boneStaffPole.rotation.z = THREE.MathUtils.degToRad(-8);

  const staffCryingSkull = enemyMesh(new THREE.BoxGeometry(0.15, 0.18, 0.16), 0xd4c7b0);
  staffCryingSkull.position.set(0.42, 1.425, 0.15);
  staffCryingSkull.rotation.y = THREE.MathUtils.degToRad(-15);

  const floatingSoulCore = glowMesh(new THREE.OctahedronGeometry(0.08, 0), 0xa855f7, 3.2);
  floatingSoulCore.position.set(0.42, 1.625, 0.15);
  floatingSoulCore.rotation.y = THREE.MathUtils.degToRad(45);

  group.add(footLeft, footRight, shinLeft, shinRight, grassLoincloth, pelvisBoneBelt, shrunkenHeadBelt, ribbedTorso, fangNecklace, carvedTotemMask, maskNoseBridge, soulEyeLeft, soulEyeRight, grimaceTeeth, quetzalCrownL, quetzalCrownCenter, quetzalCrownR, armLeft, gourdRattle, boneStaffPole, staffCryingSkull, floatingSoulCore);
  return group;
}

// Model: Volcanic Obsidian Golem (model_enemy_obsidian_golem)
// Description: Heavy armored juggernaut forged from fractured basalt monoliths with magma core and volcanic smoke vents.
function createObsidianGolem(): THREE.Group {
  const group = new THREE.Group();

  const basaltFootL = slab(0.38, 0.24, 0.5, 0x090d16);   // base sits on y = 0
  basaltFootL.position.x = -0.34;
  basaltFootL.position.z = 0.05;
  basaltFootL.rotation.y = THREE.MathUtils.degToRad(-5);

  const basaltFootR = slab(0.38, 0.24, 0.5, 0x090d16);   // base sits on y = 0
  basaltFootR.position.x = 0.34;
  basaltFootR.position.z = 0.05;
  basaltFootR.rotation.y = THREE.MathUtils.degToRad(5);

  const shinColumnL = enemyMesh(new THREE.BoxGeometry(0.28, 0.48, 0.32), 0x1e293b);
  shinColumnL.position.set(-0.34, 0.44, 0);

  const shinColumnR = enemyMesh(new THREE.BoxGeometry(0.28, 0.48, 0.32), 0x1e293b);
  shinColumnR.position.set(0.34, 0.44, 0);

  const magmaKneeL = glowMesh(new THREE.ConeGeometry(0.08, 0.18, 4), 0xf97316, 2.6);
  magmaKneeL.position.set(-0.34, 0.65, 0.18);
  magmaKneeL.rotation.x = THREE.MathUtils.degToRad(90);

  const magmaKneeR = glowMesh(new THREE.ConeGeometry(0.08, 0.18, 4), 0xf97316, 2.6);
  magmaKneeR.position.set(0.34, 0.65, 0.18);
  magmaKneeR.rotation.x = THREE.MathUtils.degToRad(90);

  const keystonePelvis = enemyMesh(new THREE.BoxGeometry(0.72, 0.32, 0.44), 0x0f172a);
  keystonePelvis.position.y = 0.78;

  const magmaFurnaceHeart = glowMesh(new THREE.OctahedronGeometry(0.22, 0), 0xf97316, 3.5);
  magmaFurnaceHeart.position.set(0, 1.05, 0.05);
  magmaFurnaceHeart.rotation.y = THREE.MathUtils.degToRad(45);

  const chestPlatingL = enemyMesh(new THREE.BoxGeometry(0.4, 0.62, 0.52), 0x090d16);
  chestPlatingL.position.set(-0.32, 1.15, 0);
  chestPlatingL.rotation.y = THREE.MathUtils.degToRad(8);

  const chestPlatingR = enemyMesh(new THREE.BoxGeometry(0.4, 0.62, 0.52), 0x090d16);
  chestPlatingR.position.set(0.32, 1.15, 0);
  chestPlatingR.rotation.y = THREE.MathUtils.degToRad(-8);

  const spikedPauldronL = enemyMesh(new THREE.ConeGeometry(0.26, 0.42, 4), 0x1e293b);
  spikedPauldronL.position.set(-0.68, 1.45, 0);
  spikedPauldronL.rotation.y = THREE.MathUtils.degToRad(45);
  spikedPauldronL.rotation.z = THREE.MathUtils.degToRad(45);

  const spikedPauldronR = enemyMesh(new THREE.ConeGeometry(0.26, 0.42, 4), 0x1e293b);
  spikedPauldronR.position.set(0.68, 1.45, 0);
  spikedPauldronR.rotation.y = THREE.MathUtils.degToRad(45);
  spikedPauldronR.rotation.z = THREE.MathUtils.degToRad(-45);

  const boulderHammerFistL = enemyMesh(new THREE.BoxGeometry(0.36, 0.85, 0.42), 0x090d16);
  boulderHammerFistL.position.set(-0.75, 0.82, 0.15);
  boulderHammerFistL.rotation.x = THREE.MathUtils.degToRad(20);

  const boulderHammerFistR = enemyMesh(new THREE.BoxGeometry(0.36, 0.85, 0.42), 0x090d16);
  boulderHammerFistR.position.set(0.75, 0.82, 0.15);
  boulderHammerFistR.rotation.x = THREE.MathUtils.degToRad(20);

  const basaltCragSkull = enemyMesh(new THREE.BoxGeometry(0.38, 0.34, 0.38), 0x090d16);
  basaltCragSkull.position.set(0, 1.55, 0.08);

  const magmaGazeSlit = glowMesh(new THREE.BoxGeometry(0.28, 0.06, 0.08), 0xef4444, 3);
  magmaGazeSlit.position.set(0, 1.58, 0.28);

  const obsidianHornL = enemyMesh(new THREE.ConeGeometry(0.08, 0.36, 3), 0x1e293b);
  obsidianHornL.position.set(-0.22, 1.82, 0.05);
  obsidianHornL.rotation.x = THREE.MathUtils.degToRad(-10);
  obsidianHornL.rotation.z = THREE.MathUtils.degToRad(-35);

  const obsidianHornR = enemyMesh(new THREE.ConeGeometry(0.08, 0.36, 3), 0x1e293b);
  obsidianHornR.position.set(0.22, 1.82, 0.05);
  obsidianHornR.rotation.x = THREE.MathUtils.degToRad(-10);
  obsidianHornR.rotation.z = THREE.MathUtils.degToRad(35);

  group.add(basaltFootL, basaltFootR, shinColumnL, shinColumnR, magmaKneeL, magmaKneeR, keystonePelvis, magmaFurnaceHeart, chestPlatingL, chestPlatingR, spikedPauldronL, spikedPauldronR, boulderHammerFistL, boulderHammerFistR, basaltCragSkull, magmaGazeSlit, obsidianHornL, obsidianHornR);
  return group;
}

// Model: Emerald Jade Mantis (model_enemy_jade_mantis)
// Description: Six-legged razor predator carved from imperial jade with dual scythe arms and faceted amber eyes.
function createJadeMantis(): THREE.Group {
  const group = new THREE.Group();

  const backLegL = enemyMesh(new THREE.CylinderGeometry(0.035, 0.015, 0.65, 4), 0x064e3b);
  backLegL.position.set(-0.25, 0.325, -0.3);
  backLegL.rotation.x = THREE.MathUtils.degToRad(-25);
  backLegL.rotation.z = THREE.MathUtils.degToRad(-35);

  const backLegR = enemyMesh(new THREE.CylinderGeometry(0.035, 0.015, 0.65, 4), 0x064e3b);
  backLegR.position.set(0.25, 0.325, -0.3);
  backLegR.rotation.x = THREE.MathUtils.degToRad(-25);
  backLegR.rotation.z = THREE.MathUtils.degToRad(35);

  const midLegL = enemyMesh(new THREE.CylinderGeometry(0.035, 0.015, 0.6, 4), 0x064e3b);
  midLegL.position.set(-0.3, 0.325, 0);
  midLegL.rotation.z = THREE.MathUtils.degToRad(-45);

  const midLegR = enemyMesh(new THREE.CylinderGeometry(0.035, 0.015, 0.6, 4), 0x064e3b);
  midLegR.position.set(0.3, 0.325, 0);
  midLegR.rotation.z = THREE.MathUtils.degToRad(45);

  const segmentedAbdomen = enemyMesh(new THREE.CylinderGeometry(0.18, 0.06, 0.85, 6), 0x10b981);
  segmentedAbdomen.position.set(0, 0.505, -0.42);
  segmentedAbdomen.rotation.x = THREE.MathUtils.degToRad(-45);

  const elongatedThorax = enemyMesh(new THREE.CylinderGeometry(0.12, 0.15, 0.7, 6), 0x059669);
  elongatedThorax.position.set(0, 0.845, 0.08);
  elongatedThorax.rotation.x = THREE.MathUtils.degToRad(30);

  const chitinNeckGuard = enemyMesh(new THREE.TorusGeometry(0.14, 0.03, 4, 6), 0x047857);
  chitinNeckGuard.position.set(0, 1.175, 0.22);
  chitinNeckGuard.rotation.x = THREE.MathUtils.degToRad(60);

  const triangularHead = enemyMesh(new THREE.CylinderGeometry(0.2, 0.2, 0.18, 3), 0x047857);
  triangularHead.position.set(0, 1.305, 0.32);
  triangularHead.rotation.x = THREE.MathUtils.degToRad(180);

  const compoundEyeL = glowMesh(new THREE.OctahedronGeometry(0.07, 0), 0xfde047, 2.4);
  compoundEyeL.position.set(-0.11, 1.345, 0.38);
  compoundEyeL.rotation.y = THREE.MathUtils.degToRad(45);

  const compoundEyeR = glowMesh(new THREE.OctahedronGeometry(0.07, 0), 0xfde047, 2.4);
  compoundEyeR.position.set(0.11, 1.345, 0.38);
  compoundEyeR.rotation.y = THREE.MathUtils.degToRad(45);

  const mandibleL = enemyMesh(new THREE.ConeGeometry(0.02, 0.3, 3), 0x34d399);
  mandibleL.position.set(-0.05, 1.505, 0.42);
  mandibleL.rotation.x = THREE.MathUtils.degToRad(45);
  mandibleL.rotation.z = THREE.MathUtils.degToRad(-20);

  const mandibleR = enemyMesh(new THREE.ConeGeometry(0.02, 0.3, 3), 0x34d399);
  mandibleR.position.set(0.05, 1.505, 0.42);
  mandibleR.rotation.x = THREE.MathUtils.degToRad(45);
  mandibleR.rotation.z = THREE.MathUtils.degToRad(20);

  const raptorialHumerusL = enemyMesh(new THREE.CylinderGeometry(0.05, 0.04, 0.42, 5), 0x059669);
  raptorialHumerusL.position.set(-0.22, 1.075, 0.25);
  raptorialHumerusL.rotation.x = THREE.MathUtils.degToRad(45);
  raptorialHumerusL.rotation.z = THREE.MathUtils.degToRad(-35);

  const raptorialHumerusR = enemyMesh(new THREE.CylinderGeometry(0.05, 0.04, 0.42, 5), 0x059669);
  raptorialHumerusR.position.set(0.22, 1.075, 0.25);
  raptorialHumerusR.rotation.x = THREE.MathUtils.degToRad(45);
  raptorialHumerusR.rotation.z = THREE.MathUtils.degToRad(35);

  const serratedBladeL = enemyMesh(new THREE.CylinderGeometry(0.38, 0.38, 0.035, 3), 0x34d399);
  serratedBladeL.position.set(-0.28, 0.805, 0.42);
  serratedBladeL.rotation.x = THREE.MathUtils.degToRad(75);
  serratedBladeL.rotation.y = THREE.MathUtils.degToRad(-20);
  serratedBladeL.rotation.z = THREE.MathUtils.degToRad(90);

  const serratedBladeR = enemyMesh(new THREE.CylinderGeometry(0.38, 0.38, 0.035, 3), 0x34d399);
  serratedBladeR.position.set(0.28, 0.805, 0.42);
  serratedBladeR.rotation.x = THREE.MathUtils.degToRad(75);
  serratedBladeR.rotation.y = THREE.MathUtils.degToRad(20);
  serratedBladeR.rotation.z = THREE.MathUtils.degToRad(-90);

  group.add(backLegL, backLegR, midLegL, midLegR, segmentedAbdomen, elongatedThorax, chitinNeckGuard, triangularHead, compoundEyeL, compoundEyeR, mandibleL, mandibleR, raptorialHumerusL, raptorialHumerusR, serratedBladeL, serratedBladeR);
  return group;
}

// Model: Serpent Cult Priest (model_enemy_serpent_priest)
// Description: Ophidian necromancer with coiled serpentine tail, cobra crest, ceremonial obsidian kris, and glowing jade chest eye.
function createSerpentPriest(): THREE.Group {
  const group = new THREE.Group();

  const coiledBase = enemyMesh(new THREE.TorusGeometry(0.44, 0.16, 6, 10), 0x064e3b);
  coiledBase.position.y = 0.15;
  coiledBase.rotation.x = THREE.MathUtils.degToRad(90);

  const innerTailCoil = enemyMesh(new THREE.CylinderGeometry(0.3, 0.36, 0.35, 7), 0x047857);
  innerTailCoil.position.y = 0.24;

  const scaledBellyStrip = enemyMesh(new THREE.BoxGeometry(0.2, 0.55, 0.06), 0xa7f3d0);
  scaledBellyStrip.position.set(0, 0.64, 0.14);

  const slenderReptileTorso = enemyMesh(new THREE.CylinderGeometry(0.16, 0.22, 0.6, 7), 0x065f46);
  slenderReptileTorso.position.y = 0.64;

  const flaredCobraHood = enemyMesh(new THREE.BoxGeometry(0.72, 0.5, 0.06), 0x064e3b);
  flaredCobraHood.position.set(0, 1.04, -0.06);
  flaredCobraHood.rotation.x = THREE.MathUtils.degToRad(-10);

  const hoodEyeSigil = glowMesh(new THREE.OctahedronGeometry(0.12, 0), 0xf59e0b, 2.6);
  hoodEyeSigil.position.set(0, 1.14, -0.1);
  hoodEyeSigil.rotation.y = THREE.MathUtils.degToRad(45);

  const viperSnout = enemyMesh(new THREE.ConeGeometry(0.14, 0.34, 4), 0x059669);
  viperSnout.position.set(0, 1.04, 0.16);
  viperSnout.rotation.x = THREE.MathUtils.degToRad(90);
  viperSnout.rotation.y = THREE.MathUtils.degToRad(45);

  const slitEyeL = glowMesh(new THREE.OctahedronGeometry(0.045, 0), 0xfde047, 2.8);
  slitEyeL.position.set(-0.09, 1.07, 0.24);

  const slitEyeR = glowMesh(new THREE.OctahedronGeometry(0.045, 0), 0xfde047, 2.8);
  slitEyeR.position.set(0.09, 1.07, 0.24);

  const venomFangL = enemyMesh(new THREE.ConeGeometry(0.02, 0.12, 3), 0xf8fafc);
  venomFangL.position.set(-0.05, 0.94, 0.28);
  venomFangL.rotation.x = THREE.MathUtils.degToRad(-15);

  const venomFangR = enemyMesh(new THREE.ConeGeometry(0.02, 0.12, 3), 0xf8fafc);
  venomFangR.position.set(0.05, 0.94, 0.28);
  venomFangR.rotation.x = THREE.MathUtils.degToRad(-15);

  const priestArmR = enemyMesh(new THREE.CylinderGeometry(0.04, 0.035, 0.44, 5), 0x047857);
  priestArmR.position.set(0.28, 0.64, 0.12);
  priestArmR.rotation.x = THREE.MathUtils.degToRad(25);
  priestArmR.rotation.z = THREE.MathUtils.degToRad(-20);

  const sacrificialWavyKris = enemyMesh(new THREE.CylinderGeometry(0.25, 0.25, 0.03, 3), 0x10b981);
  sacrificialWavyKris.position.set(0.38, 0.54, 0.3);
  sacrificialWavyKris.rotation.x = THREE.MathUtils.degToRad(90);
  sacrificialWavyKris.rotation.z = THREE.MathUtils.degToRad(45);

  group.add(coiledBase, innerTailCoil, scaledBellyStrip, slenderReptileTorso, flaredCobraHood, hoodEyeSigil, viperSnout, slitEyeL, slitEyeR, venomFangL, venomFangR, priestArmR, sacrificialWavyKris);
  return group;
}

// Model: Sun Temple Guardian (model_enemy_sun_guardian)
// Description: Golden-armored terracota sentinel with eagle helmet, radiant solar disk shield, and heavy obsidian cleaver.
function createSunGuardian(): THREE.Group {
  const group = new THREE.Group();

  const terracottaBootL = slab(0.16, 0.1, 0.28, 0x78350f);   // base sits on y = 0
  terracottaBootL.position.x = -0.18;
  terracottaBootL.position.z = 0.05;

  const terracottaBootR = slab(0.16, 0.1, 0.28, 0x78350f);   // base sits on y = 0
  terracottaBootR.position.x = 0.18;
  terracottaBootR.position.z = 0.05;

  const brassGreaveL = enemyMesh(new THREE.BoxGeometry(0.18, 0.38, 0.2), 0xb45309);
  brassGreaveL.position.set(-0.18, 0.28, 0);

  const brassGreaveR = enemyMesh(new THREE.BoxGeometry(0.18, 0.38, 0.2), 0xb45309);
  brassGreaveR.position.set(0.18, 0.28, 0);

  const goldTassets = enemyMesh(new THREE.BoxGeometry(0.48, 0.2, 0.32), 0xf59e0b);
  goldTassets.position.y = 0.54;

  const ornateCuirass = enemyMesh(new THREE.BoxGeometry(0.46, 0.46, 0.32), 0xd97706);
  ornateCuirass.position.y = 0.82;

  const cuirassSunPlaque = glowMesh(new THREE.OctahedronGeometry(0.1, 0), 0xfde047, 3);
  cuirassSunPlaque.position.set(0, 0.85, 0.18);
  cuirassSunPlaque.rotation.y = THREE.MathUtils.degToRad(45);

  const eagleWingPauldronL = enemyMesh(new THREE.CylinderGeometry(0.22, 0.22, 0.08, 3), 0xf59e0b);
  eagleWingPauldronL.position.set(-0.34, 1.05, 0);
  eagleWingPauldronL.rotation.z = THREE.MathUtils.degToRad(90);

  const eagleWingPauldronR = enemyMesh(new THREE.CylinderGeometry(0.22, 0.22, 0.08, 3), 0xf59e0b);
  eagleWingPauldronR.position.set(0.34, 1.05, 0);
  eagleWingPauldronR.rotation.z = THREE.MathUtils.degToRad(-90);

  const sunShieldRim = enemyMesh(new THREE.TorusGeometry(0.34, 0.03, 4, 10), 0xb45309);
  sunShieldRim.position.set(-0.42, 0.8, 0.2);
  sunShieldRim.rotation.x = THREE.MathUtils.degToRad(90);

  const sunShieldFace = glowMesh(new THREE.CylinderGeometry(0.32, 0.32, 0.04, 8), 0xf59e0b, 2.2);
  sunShieldFace.position.set(-0.42, 0.8, 0.2);
  sunShieldFace.rotation.x = THREE.MathUtils.degToRad(90);

  const ceremonialMacuahuitl = enemyMesh(new THREE.BoxGeometry(0.12, 0.95, 0.04), 0x0f172a);
  ceremonialMacuahuitl.position.set(0.42, 0.8, 0.1);
  ceremonialMacuahuitl.rotation.x = THREE.MathUtils.degToRad(20);
  ceremonialMacuahuitl.rotation.z = THREE.MathUtils.degToRad(-15);

  const eagleBeakHelmet = enemyMesh(new THREE.ConeGeometry(0.22, 0.42, 4), 0xb45309);
  eagleBeakHelmet.position.set(0, 1.25, 0.02);
  eagleBeakHelmet.rotation.y = THREE.MathUtils.degToRad(45);

  const goldenBeakVisor = enemyMesh(new THREE.ConeGeometry(0.08, 0.22, 3), 0xf59e0b);
  goldenBeakVisor.position.set(0, 1.2, 0.2);
  goldenBeakVisor.rotation.x = THREE.MathUtils.degToRad(90);

  group.add(terracottaBootL, terracottaBootR, brassGreaveL, brassGreaveR, goldTassets, ornateCuirass, cuirassSunPlaque, eagleWingPauldronL, eagleWingPauldronR, sunShieldRim, sunShieldFace, ceremonialMacuahuitl, eagleBeakHelmet, goldenBeakVisor);
  return group;
}

// Model: Jaguar Blood Knight (model_enemy_jaguar_blood_knight)
// Description: Elite jungle warrior cloaked in spotted jaguar pelt, holding twin serrated macuahuitl blades with glowing blood eyes.
function createJaguarBloodKnight(): THREE.Group {
  const group = new THREE.Group();

  const muscularLegs = enemyMesh(new THREE.BoxGeometry(0.32, 0.44, 0.24), 0x6e4720);
  muscularLegs.position.y = 0.22;

  const leatherCuirass = enemyMesh(new THREE.BoxGeometry(0.4, 0.48, 0.28), 0x3f3319);
  leatherCuirass.position.y = 0.65;

  const jaguarPeltCloak = enemyMesh(new THREE.BoxGeometry(0.48, 0.72, 0.1), 0xca8a04);
  jaguarPeltCloak.position.set(0, 0.68, -0.16);
  jaguarPeltCloak.rotation.x = THREE.MathUtils.degToRad(8);

  const gapingJaguarJaws = enemyMesh(new THREE.BoxGeometry(0.36, 0.32, 0.38), 0xca8a04);
  gapingJaguarJaws.position.set(0, 1.05, 0.08);

  const upperFangL = enemyMesh(new THREE.ConeGeometry(0.03, 0.14, 3), 0xf8fafc);
  upperFangL.position.set(-0.1, 0.94, 0.25);
  upperFangL.rotation.x = THREE.MathUtils.degToRad(-15);

  const upperFangR = enemyMesh(new THREE.ConeGeometry(0.03, 0.14, 3), 0xf8fafc);
  upperFangR.position.set(0.1, 0.94, 0.25);
  upperFangR.rotation.x = THREE.MathUtils.degToRad(-15);

  const warpaintFace = enemyMesh(new THREE.BoxGeometry(0.24, 0.2, 0.2), 0x5a4a2a);
  warpaintFace.position.set(0, 0.98, 0.12);

  const bloodEyeL = glowMesh(new THREE.OctahedronGeometry(0.04, 0), 0xef4444, 3.2);
  bloodEyeL.position.set(-0.07, 1.02, 0.23);

  const bloodEyeR = glowMesh(new THREE.OctahedronGeometry(0.04, 0), 0xef4444, 3.2);
  bloodEyeR.position.set(0.07, 1.02, 0.23);

  const warMacuahuitlL = enemyMesh(new THREE.BoxGeometry(0.08, 0.85, 0.04), 0x090d16);
  warMacuahuitlL.position.set(-0.36, 0.65, 0.2);
  warMacuahuitlL.rotation.x = THREE.MathUtils.degToRad(15);
  warMacuahuitlL.rotation.z = THREE.MathUtils.degToRad(10);

  const warMacuahuitlR = enemyMesh(new THREE.BoxGeometry(0.08, 0.85, 0.04), 0x090d16);
  warMacuahuitlR.position.set(0.36, 0.65, 0.2);
  warMacuahuitlR.rotation.x = THREE.MathUtils.degToRad(15);
  warMacuahuitlR.rotation.z = THREE.MathUtils.degToRad(-10);

  group.add(muscularLegs, leatherCuirass, jaguarPeltCloak, gapingJaguarJaws, upperFangL, upperFangR, warpaintFace, bloodEyeL, bloodEyeR, warMacuahuitlL, warMacuahuitlR);
  return group;
}

// Model: Cenote Drowned Siren (model_enemy_cenote_siren)
// Description: Spectral aquatic water-spirit with coral horn crowns, shimmering turquoise fins, and weeping glowing tears.
function createCenoteSiren(): THREE.Group {
  const group = new THREE.Group();

  const ghostlyWaterTail = glowMesh(new THREE.ConeGeometry(0.35, 0.9, 6), 0x0891b2, 2.2);
  ghostlyWaterTail.position.y = 0.45;
  ghostlyWaterTail.rotation.x = THREE.MathUtils.degToRad(180);

  const caudalFinL = glowMesh(new THREE.CylinderGeometry(0.32, 0.32, 0.03, 3), 0x06b6d4, 2.6);
  caudalFinL.position.set(-0.22, 0.15, 0);
  caudalFinL.rotation.z = THREE.MathUtils.degToRad(-60);

  const caudalFinR = glowMesh(new THREE.CylinderGeometry(0.32, 0.32, 0.03, 3), 0x06b6d4, 2.6);
  caudalFinR.position.set(0.22, 0.15, 0);
  caudalFinR.rotation.z = THREE.MathUtils.degToRad(60);

  const paleCoralTorso = enemyMesh(new THREE.CylinderGeometry(0.14, 0.18, 0.5, 6), 0xe0f2fe);
  paleCoralTorso.position.y = 0.95;

  const coralExoskeleton = enemyMesh(new THREE.BoxGeometry(0.35, 0.35, 0.22), 0xf43f5e);
  coralExoskeleton.position.y = 0.98;

  const sirenHead = enemyMesh(new THREE.CylinderGeometry(0.12, 0.1, 0.25, 6), 0xe0f2fe);
  sirenHead.position.y = 1.3;

  const glowingTearL = glowMesh(new THREE.OctahedronGeometry(0.045, 0), 0x38bdf8, 3.5);
  glowingTearL.position.set(-0.06, 1.32, 0.11);

  const glowingTearR = glowMesh(new THREE.OctahedronGeometry(0.045, 0), 0x38bdf8, 3.5);
  glowingTearR.position.set(0.06, 1.32, 0.11);

  const branchingCoralHorns = enemyMesh(new THREE.CylinderGeometry(0.36, 0.36, 0.05, 3), 0xfb7185);
  branchingCoralHorns.position.y = 1.55;
  branchingCoralHorns.rotation.z = THREE.MathUtils.degToRad(180);

  group.add(ghostlyWaterTail, caudalFinL, caudalFinR, paleCoralTorso, coralExoskeleton, sirenHead, glowingTearL, glowingTearR, branchingCoralHorns);
  return group;
}

// Model: Chupacabra Nightstalker (model_enemy_chupacabra_stalker)
// Description: Hunchebacked reptilian biped with quills along its spine, oversized red eyes, and needle fangs.
function createChupacabraStalker(): THREE.Group {
  const group = new THREE.Group();

  const clawFootL = slab(0.12, 0.08, 0.3, 0x1c1917);   // base sits on y = 0
  clawFootL.position.x = -0.2;
  clawFootL.position.z = 0.05;
  clawFootL.rotation.y = THREE.MathUtils.degToRad(-10);

  const clawFootR = slab(0.12, 0.08, 0.3, 0x1c1917);   // base sits on y = 0
  clawFootR.position.x = 0.2;
  clawFootR.position.z = 0.05;
  clawFootR.rotation.y = THREE.MathUtils.degToRad(10);

  const digitigradeLegL = enemyMesh(new THREE.CylinderGeometry(0.05, 0.035, 0.45, 5), 0x44403c);
  digitigradeLegL.position.set(-0.2, 0.28, -0.05);
  digitigradeLegL.rotation.x = THREE.MathUtils.degToRad(25);

  const digitigradeLegR = enemyMesh(new THREE.CylinderGeometry(0.05, 0.035, 0.45, 5), 0x44403c);
  digitigradeLegR.position.set(0.2, 0.28, -0.05);
  digitigradeLegR.rotation.x = THREE.MathUtils.degToRad(25);

  const hunchedTorso = enemyMesh(new THREE.BoxGeometry(0.36, 0.5, 0.6), 0x292524);
  hunchedTorso.position.set(0, 0.68, 0.1);
  hunchedTorso.rotation.x = THREE.MathUtils.degToRad(35);

  const dorsalQuill1 = enemyMesh(new THREE.ConeGeometry(0.03, 0.26, 3), 0xdc2626);
  dorsalQuill1.position.set(0, 0.95, -0.1);
  dorsalQuill1.rotation.x = THREE.MathUtils.degToRad(-45);

  const dorsalQuill2 = enemyMesh(new THREE.ConeGeometry(0.035, 0.32, 3), 0xdc2626);
  dorsalQuill2.position.set(0, 0.85, -0.02);
  dorsalQuill2.rotation.x = THREE.MathUtils.degToRad(-45);

  const dorsalQuill3 = enemyMesh(new THREE.ConeGeometry(0.03, 0.24, 3), 0xdc2626);
  dorsalQuill3.position.set(0, 0.75, 0.06);
  dorsalQuill3.rotation.x = THREE.MathUtils.degToRad(-45);

  const gargoyleAlienSkull = enemyMesh(new THREE.ConeGeometry(0.16, 0.36, 4), 0x1c1917);
  gargoyleAlienSkull.position.set(0, 0.95, 0.42);
  gargoyleAlienSkull.rotation.x = THREE.MathUtils.degToRad(90);
  gargoyleAlienSkull.rotation.y = THREE.MathUtils.degToRad(45);

  const crimsonEyeL = glowMesh(new THREE.OctahedronGeometry(0.06, 0), 0xef4444, 3.5);
  crimsonEyeL.position.set(-0.1, 1, 0.46);

  const crimsonEyeR = glowMesh(new THREE.OctahedronGeometry(0.06, 0), 0xef4444, 3.5);
  crimsonEyeR.position.set(0.1, 1, 0.46);

  const slashingClawL = enemyMesh(new THREE.ConeGeometry(0.04, 0.35, 3), 0xe2e8f0);
  slashingClawL.position.set(-0.25, 0.5, 0.4);
  slashingClawL.rotation.x = THREE.MathUtils.degToRad(45);
  slashingClawL.rotation.z = THREE.MathUtils.degToRad(-20);

  const slashingClawR = enemyMesh(new THREE.ConeGeometry(0.04, 0.35, 3), 0xe2e8f0);
  slashingClawR.position.set(0.25, 0.5, 0.4);
  slashingClawR.rotation.x = THREE.MathUtils.degToRad(45);
  slashingClawR.rotation.z = THREE.MathUtils.degToRad(20);

  group.add(clawFootL, clawFootR, digitigradeLegL, digitigradeLegR, hunchedTorso, dorsalQuill1, dorsalQuill2, dorsalQuill3, gargoyleAlienSkull, crimsonEyeL, crimsonEyeR, slashingClawL, slashingClawR);
  return group;
}

// Model: Wicker Burning Colossus (model_enemy_wicker_colossus)
// Description: Towering effigy of bound wicker twigs, dry vines, and crackling internal ritual fire.
function createWickerColossus(): THREE.Group {
  const group = new THREE.Group();

  const wickerStiltL = enemyMesh(new THREE.CylinderGeometry(0.08, 0.06, 0.8, 5), 0x5a4a2a);
  wickerStiltL.position.set(-0.28, 0.4, 0);
  wickerStiltL.rotation.z = THREE.MathUtils.degToRad(-5);

  const wickerStiltR = enemyMesh(new THREE.CylinderGeometry(0.08, 0.06, 0.8, 5), 0x5a4a2a);
  wickerStiltR.position.set(0.28, 0.4, 0);
  wickerStiltR.rotation.z = THREE.MathUtils.degToRad(5);

  const slattedCagePelvis = enemyMesh(new THREE.BoxGeometry(0.65, 0.35, 0.45), 0x3f3319);
  slattedCagePelvis.position.y = 0.85;

  const sacrificialBonfire = glowMesh(new THREE.OctahedronGeometry(0.24, 0), 0xf97316, 3.8);
  sacrificialBonfire.position.y = 1.2;
  sacrificialBonfire.rotation.y = THREE.MathUtils.degToRad(45);

  const braidedWickerChest = enemyMesh(new THREE.BoxGeometry(0.72, 0.65, 0.52), 0x5a4a2a);
  braidedWickerChest.position.y = 1.25;

  const basketHead = enemyMesh(new THREE.BoxGeometry(0.35, 0.38, 0.35), 0x3f3319);
  basketHead.position.y = 1.75;

  const strawAntlerL = enemyMesh(new THREE.ConeGeometry(0.05, 0.45, 3), 0xca8a04);
  strawAntlerL.position.set(-0.22, 2.05, 0);
  strawAntlerL.rotation.z = THREE.MathUtils.degToRad(-35);

  const strawAntlerR = enemyMesh(new THREE.ConeGeometry(0.05, 0.45, 3), 0xca8a04);
  strawAntlerR.position.set(0.22, 2.05, 0);
  strawAntlerR.rotation.z = THREE.MathUtils.degToRad(35);

  const timberArmL = enemyMesh(new THREE.CylinderGeometry(0.06, 0.05, 0.9, 5), 0x5a4a2a);
  timberArmL.position.set(-0.55, 1.15, 0.1);
  timberArmL.rotation.x = THREE.MathUtils.degToRad(20);
  timberArmL.rotation.z = THREE.MathUtils.degToRad(15);

  const timberArmR = enemyMesh(new THREE.CylinderGeometry(0.06, 0.05, 0.9, 5), 0x5a4a2a);
  timberArmR.position.set(0.55, 1.15, 0.1);
  timberArmR.rotation.x = THREE.MathUtils.degToRad(20);
  timberArmR.rotation.z = THREE.MathUtils.degToRad(-15);

  group.add(wickerStiltL, wickerStiltR, slattedCagePelvis, sacrificialBonfire, braidedWickerChest, basketHead, strawAntlerL, strawAntlerR, timberArmL, timberArmR);
  return group;
}

// Model: Golden Scarab Pharaoh (model_enemy_golden_scarab)
// Description: Gilded royal mummy entombed inside a heavy gold scarab carapace with glowing lapis lazuli gemstones.
function createGoldenScarab(): THREE.Group {
  const group = new THREE.Group();

  const alabasterSlab = slab(0.6, 0.12, 0.6, 0xcbd5e1);   // base sits on y = 0

  const linenLegs = enemyMesh(new THREE.BoxGeometry(0.28, 0.5, 0.24), 0xd4c7b0);
  linenLegs.position.y = 0.32;

  const shendytKilt = enemyMesh(new THREE.CylinderGeometry(0.24, 0.24, 0.2, 3), 0xf59e0b);
  shendytKilt.position.set(0, 0.55, 0.08);
  shendytKilt.rotation.x = THREE.MathUtils.degToRad(180);

  const gildedMummyTorso = enemyMesh(new THREE.BoxGeometry(0.42, 0.52, 0.3), 0xf59e0b);
  gildedMummyTorso.position.y = 0.88;

  const goldElytraWings = enemyMesh(new THREE.BoxGeometry(0.65, 0.6, 0.1), 0xd97706);
  goldElytraWings.position.set(0, 0.95, -0.16);
  goldElytraWings.rotation.x = THREE.MathUtils.degToRad(-10);

  const lapisScarabAmulet = glowMesh(new THREE.OctahedronGeometry(0.09, 0), 0x0284c7, 3.2);
  lapisScarabAmulet.position.set(0, 0.92, 0.16);
  lapisScarabAmulet.rotation.y = THREE.MathUtils.degToRad(45);

  const nemesCrown = enemyMesh(new THREE.CylinderGeometry(0.32, 0.32, 0.32, 3), 0x0284c7);
  nemesCrown.position.y = 1.35;
  nemesCrown.rotation.x = THREE.MathUtils.degToRad(180);

  const deathMaskFace = enemyMesh(new THREE.BoxGeometry(0.24, 0.28, 0.18), 0xf59e0b);
  deathMaskFace.position.set(0, 1.25, 0.1);

  const pharaohCrook = enemyMesh(new THREE.TorusGeometry(0.08, 0.02, 4, 6), 0xf59e0b);
  pharaohCrook.position.set(-0.28, 1.05, 0.2);
  pharaohCrook.rotation.y = THREE.MathUtils.degToRad(90);

  const nekhakhaFlail = enemyMesh(new THREE.CylinderGeometry(0.02, 0.02, 0.55, 5), 0xf59e0b);
  nekhakhaFlail.position.set(0.28, 0.95, 0.2);
  nekhakhaFlail.rotation.x = THREE.MathUtils.degToRad(20);

  group.add(alabasterSlab, linenLegs, shendytKilt, gildedMummyTorso, goldElytraWings, lapisScarabAmulet, nemesCrown, deathMaskFace, pharaohCrook, nekhakhaFlail);
  return group;
}

// Model: Crocodile Sobek Executioner (model_enemy_sobek_executioner)
// Description: Massive crocodilian brute with elongated toothy jaw, heavy ironwood cleaver, and spiked tail.
function createSobekExecutioner(): THREE.Group {
  const group = new THREE.Group();

  const crocFootL = slab(0.25, 0.15, 0.4, 0x14532d);   // base sits on y = 0
  crocFootL.position.x = -0.28;
  crocFootL.position.z = 0.1;
  crocFootL.position.y += 0.075;
  crocFootL.rotation.y = THREE.MathUtils.degToRad(-10);

  const crocFootR = slab(0.25, 0.15, 0.4, 0x14532d);   // base sits on y = 0
  crocFootR.position.x = 0.28;
  crocFootR.position.z = 0.1;
  crocFootR.position.y += 0.075;
  crocFootR.rotation.y = THREE.MathUtils.degToRad(10);

  const heavySpikedTail = enemyMesh(new THREE.ConeGeometry(0.22, 0.85, 5), 0x14532d);
  heavySpikedTail.position.set(0, 0.425, -0.45);
  heavySpikedTail.rotation.x = THREE.MathUtils.degToRad(-75);

  const scaledChest = enemyMesh(new THREE.BoxGeometry(0.58, 0.65, 0.45), 0x166534);
  scaledChest.position.y = 0.795;

  const backArmorSpikes = enemyMesh(new THREE.CylinderGeometry(0.35, 0.35, 0.1, 3), 0x052e16);
  backArmorSpikes.position.set(0, 0.875, -0.25);
  backArmorSpikes.rotation.y = THREE.MathUtils.degToRad(90);

  const toothyMawLower = enemyMesh(new THREE.BoxGeometry(0.28, 0.12, 0.6), 0x14532d);
  toothyMawLower.position.set(0, 1.225, 0.3);
  toothyMawLower.rotation.x = THREE.MathUtils.degToRad(-5);

  const crocodileSnout = enemyMesh(new THREE.BoxGeometry(0.26, 0.14, 0.6), 0x166534);
  crocodileSnout.position.set(0, 1.355, 0.3);
  crocodileSnout.rotation.x = THREE.MathUtils.degToRad(5);

  const interlockingTeeth = enemyMesh(new THREE.BoxGeometry(0.24, 0.08, 0.55), 0xf8fafc);
  interlockingTeeth.position.set(0, 1.275, 0.3);

  const amberEyeL = glowMesh(new THREE.OctahedronGeometry(0.05, 0), 0xf59e0b, 2.8);
  amberEyeL.position.set(-0.12, 1.415, 0.12);

  const amberEyeR = glowMesh(new THREE.OctahedronGeometry(0.05, 0), 0xf59e0b, 2.8);
  amberEyeR.position.set(0.12, 1.415, 0.12);

  const executionerGreatCleaver = enemyMesh(new THREE.BoxGeometry(0.25, 1.1, 0.05), 0x334155);
  executionerGreatCleaver.position.set(0.55, 0.875, 0.2);
  executionerGreatCleaver.rotation.x = THREE.MathUtils.degToRad(25);
  executionerGreatCleaver.rotation.z = THREE.MathUtils.degToRad(-10);

  group.add(crocFootL, crocFootR, heavySpikedTail, scaledChest, backArmorSpikes, toothyMawLower, crocodileSnout, interlockingTeeth, amberEyeL, amberEyeR, executionerGreatCleaver);
  return group;
}

// Model: Blood Mosquito Harvester (model_enemy_blood_mosquito)
// Description: Airborne parasitoid chimera with translucent red abdomen sac, barbed needle proboscis, and vibrating chitin wings.
function createBloodMosquito(): THREE.Group {
  const group = new THREE.Group();

  const swollenBloodSac = glowMesh(new THREE.OctahedronGeometry(0.32, 0), 0xdc2626, 3.4);
  swollenBloodSac.position.set(0, 0.225, -0.3);
  swollenBloodSac.rotation.y = THREE.MathUtils.degToRad(45);

  const blackChitinThorax = enemyMesh(new THREE.BoxGeometry(0.32, 0.35, 0.35), 0x090d16);
  blackChitinThorax.position.set(0, 0.475, 0.05);

  const vibratingWingL = glowMesh(new THREE.CylinderGeometry(0.55, 0.55, 0.02, 3), 0x38bdf8, 2);
  vibratingWingL.position.set(-0.4, 0.725, 0);
  vibratingWingL.rotation.x = THREE.MathUtils.degToRad(25);
  vibratingWingL.rotation.z = THREE.MathUtils.degToRad(-45);

  const vibratingWingR = glowMesh(new THREE.CylinderGeometry(0.55, 0.55, 0.02, 3), 0x38bdf8, 2);
  vibratingWingR.position.set(0.4, 0.725, 0);
  vibratingWingR.rotation.x = THREE.MathUtils.degToRad(25);
  vibratingWingR.rotation.z = THREE.MathUtils.degToRad(45);

  const proboscisHead = enemyMesh(new THREE.ConeGeometry(0.12, 0.22, 4), 0x090d16);
  proboscisHead.position.set(0, 0.575, 0.28);
  proboscisHead.rotation.x = THREE.MathUtils.degToRad(90);
  proboscisHead.rotation.y = THREE.MathUtils.degToRad(45);

  const siphoningProboscis = enemyMesh(new THREE.ConeGeometry(0.025, 0.75, 3), 0x991b1b);
  siphoningProboscis.position.set(0, 0.375, 0.58);
  siphoningProboscis.rotation.x = THREE.MathUtils.degToRad(65);

  const compoundEyeL = glowMesh(new THREE.OctahedronGeometry(0.06, 0), 0xef4444, 2.6);
  compoundEyeL.position.set(-0.08, 0.625, 0.32);

  const compoundEyeR = glowMesh(new THREE.OctahedronGeometry(0.06, 0), 0xef4444, 2.6);
  compoundEyeR.position.set(0.08, 0.625, 0.32);

  group.add(swollenBloodSac, blackChitinThorax, vibratingWingL, vibratingWingR, proboscisHead, siphoningProboscis, compoundEyeL, compoundEyeR);
  return group;
}

// Model: Centipede Chitin Priest (model_enemy_centipede_priest)
// Description: Six-armed burrowing shaman in carapace segments, wielding obsidian prayer daggers and bone bells.
function createCentipedePriest(): THREE.Group {
  const group = new THREE.Group();

  const chitinSegmentsBase = enemyMesh(new THREE.CylinderGeometry(0.24, 0.32, 0.45, 8), 0x2a2416);
  chitinSegmentsBase.position.y = 0.225;

  const segmentedTorso = enemyMesh(new THREE.CylinderGeometry(0.18, 0.24, 0.65, 7), 0x3f3319);
  segmentedTorso.position.y = 0.72;

  const armTopL = enemyMesh(new THREE.CylinderGeometry(0.035, 0.03, 0.45, 4), 0xb45309);
  armTopL.position.set(-0.28, 0.95, 0.1);
  armTopL.rotation.x = THREE.MathUtils.degToRad(25);
  armTopL.rotation.z = THREE.MathUtils.degToRad(35);

  const armTopR = enemyMesh(new THREE.CylinderGeometry(0.035, 0.03, 0.45, 4), 0xb45309);
  armTopR.position.set(0.28, 0.95, 0.1);
  armTopR.rotation.x = THREE.MathUtils.degToRad(25);
  armTopR.rotation.z = THREE.MathUtils.degToRad(-35);

  const armMidL = enemyMesh(new THREE.CylinderGeometry(0.035, 0.03, 0.42, 4), 0xb45309);
  armMidL.position.set(-0.28, 0.75, 0.1);
  armMidL.rotation.x = THREE.MathUtils.degToRad(10);
  armMidL.rotation.z = THREE.MathUtils.degToRad(45);

  const armMidR = enemyMesh(new THREE.CylinderGeometry(0.035, 0.03, 0.42, 4), 0xb45309);
  armMidR.position.set(0.28, 0.75, 0.1);
  armMidR.rotation.x = THREE.MathUtils.degToRad(10);
  armMidR.rotation.z = THREE.MathUtils.degToRad(-45);

  const armLowL = enemyMesh(new THREE.CylinderGeometry(0.035, 0.03, 0.4, 4), 0xb45309);
  armLowL.position.set(-0.26, 0.55, 0.1);
  armLowL.rotation.x = THREE.MathUtils.degToRad(-10);
  armLowL.rotation.z = THREE.MathUtils.degToRad(55);

  const armLowR = enemyMesh(new THREE.CylinderGeometry(0.035, 0.03, 0.4, 4), 0xb45309);
  armLowR.position.set(0.26, 0.55, 0.1);
  armLowR.rotation.x = THREE.MathUtils.degToRad(-10);
  armLowR.rotation.z = THREE.MathUtils.degToRad(-55);

  const skullCarapaceMask = enemyMesh(new THREE.BoxGeometry(0.32, 0.35, 0.22), 0xd4c7b0);
  skullCarapaceMask.position.set(0, 1.2, 0.08);

  const mandiblePincerL = enemyMesh(new THREE.ConeGeometry(0.04, 0.25, 3), 0x090d16);
  mandiblePincerL.position.set(-0.15, 1.15, 0.22);
  mandiblePincerL.rotation.x = THREE.MathUtils.degToRad(45);
  mandiblePincerL.rotation.z = THREE.MathUtils.degToRad(-25);

  const mandiblePincerR = enemyMesh(new THREE.ConeGeometry(0.04, 0.25, 3), 0x090d16);
  mandiblePincerR.position.set(0.15, 1.15, 0.22);
  mandiblePincerR.rotation.x = THREE.MathUtils.degToRad(45);
  mandiblePincerR.rotation.z = THREE.MathUtils.degToRad(25);

  const amberCluster = glowMesh(new THREE.OctahedronGeometry(0.06, 0), 0xf59e0b, 2.8);
  amberCluster.position.set(0, 1.25, 0.2);
  amberCluster.rotation.y = THREE.MathUtils.degToRad(45);

  group.add(chitinSegmentsBase, segmentedTorso, armTopL, armTopR, armMidL, armMidR, armLowL, armLowR, skullCarapaceMask, mandiblePincerL, mandiblePincerR, amberCluster);
  return group;
}

// Model: Tar-Pit Shadow Fiend (model_enemy_tar_fiend)
// Description: Amorphous pitch-black void horror rising from boiling pitch, bubbling with volcanic sulfur cores.
function createTarFiend(): THREE.Group {
  const group = new THREE.Group();

  const boilingTarBase = slab(0.85, 0.2, 0.85, 0x090d16);   // base sits on y = 0

  const coilingVoidStem = enemyMesh(new THREE.CylinderGeometry(0.35, 0.45, 0.55, 7), 0x0f172a);
  coilingVoidStem.position.y = 0.35;

  const sulfurBubble1 = glowMesh(new THREE.OctahedronGeometry(0.12, 0), 0xfacc15, 3);
  sulfurBubble1.position.set(-0.22, 0.65, 0.18);
  sulfurBubble1.rotation.y = THREE.MathUtils.degToRad(45);

  const sulfurBubble2 = glowMesh(new THREE.OctahedronGeometry(0.09, 0), 0xf97316, 2.8);
  sulfurBubble2.position.set(0.24, 0.55, -0.15);
  sulfurBubble2.rotation.y = THREE.MathUtils.degToRad(45);

  const spikedVoidTorso = enemyMesh(new THREE.BoxGeometry(0.5, 0.55, 0.4), 0x090d16);
  spikedVoidTorso.position.y = 0.88;
  spikedVoidTorso.rotation.x = THREE.MathUtils.degToRad(10);

  const sludgeWhipL = enemyMesh(new THREE.ConeGeometry(0.08, 0.85, 4), 0x0f172a);
  sludgeWhipL.position.set(-0.45, 0.75, 0.25);
  sludgeWhipL.rotation.x = THREE.MathUtils.degToRad(45);
  sludgeWhipL.rotation.z = THREE.MathUtils.degToRad(-35);

  const sludgeWhipR = enemyMesh(new THREE.ConeGeometry(0.08, 0.85, 4), 0x0f172a);
  sludgeWhipR.position.set(0.45, 0.75, 0.25);
  sludgeWhipR.rotation.x = THREE.MathUtils.degToRad(45);
  sludgeWhipR.rotation.z = THREE.MathUtils.degToRad(35);

  const screamingVoidMaw = glowMesh(new THREE.CylinderGeometry(0.25, 0.25, 0.18, 3), 0xef4444, 3.2);
  screamingVoidMaw.position.set(0, 1.25, 0.15);
  screamingVoidMaw.rotation.x = THREE.MathUtils.degToRad(180);

  group.add(boilingTarBase, coilingVoidStem, sulfurBubble1, sulfurBubble2, spikedVoidTorso, sludgeWhipL, sludgeWhipR, screamingVoidMaw);
  return group;
}

// Model: Ironwood Root Treant (model_enemy_ironwood_treant)
// Description: Ancient mangrove root titan with mossy foliage canopy, glowing emerald heart rune, and gnarled branch claws.
function createIronwoodTreant(): THREE.Group {
  const group = new THREE.Group();

  const buttressRootL = slab(0.35, 0.25, 0.5, 0x3f3319);   // base sits on y = 0
  buttressRootL.position.x = -0.3;
  buttressRootL.position.z = 0.05;
  buttressRootL.rotation.y = THREE.MathUtils.degToRad(-15);

  const buttressRootR = slab(0.35, 0.25, 0.5, 0x3f3319);   // base sits on y = 0
  buttressRootR.position.x = 0.3;
  buttressRootR.position.z = 0.05;
  buttressRootR.rotation.y = THREE.MathUtils.degToRad(15);

  const massiveTrunk = enemyMesh(new THREE.CylinderGeometry(0.32, 0.42, 0.85, 7), 0x2a2416);
  massiveTrunk.position.y = 0.55;

  const emeraldHeartRune = glowMesh(new THREE.OctahedronGeometry(0.14, 0), 0x10b981, 3.2);
  emeraldHeartRune.position.set(0, 0.82, 0.32);
  emeraldHeartRune.rotation.y = THREE.MathUtils.degToRad(45);

  const mossCanopy = enemyMesh(new THREE.CylinderGeometry(0.65, 0.5, 0.45, 8), 0x166534);
  mossCanopy.position.y = 1.25;

  const wildFoliageDome = enemyMesh(new THREE.ConeGeometry(0.6, 0.5, 7), 0x15803d);
  wildFoliageDome.position.y = 1.6;

  const ironwoodBranchArmL = enemyMesh(new THREE.CylinderGeometry(0.08, 0.06, 0.85, 5), 0x3f3319);
  ironwoodBranchArmL.position.set(-0.55, 1, 0.15);
  ironwoodBranchArmL.rotation.x = THREE.MathUtils.degToRad(25);
  ironwoodBranchArmL.rotation.z = THREE.MathUtils.degToRad(30);

  const ironwoodBranchArmR = enemyMesh(new THREE.CylinderGeometry(0.08, 0.06, 0.85, 5), 0x3f3319);
  ironwoodBranchArmR.position.set(0.55, 1, 0.15);
  ironwoodBranchArmR.rotation.x = THREE.MathUtils.degToRad(25);
  ironwoodBranchArmR.rotation.z = THREE.MathUtils.degToRad(-30);

  group.add(buttressRootL, buttressRootR, massiveTrunk, emeraldHeartRune, mossCanopy, wildFoliageDome, ironwoodBranchArmL, ironwoodBranchArmR);
  return group;
}

// Model: Winged Quetzal Seraph (model_enemy_quetzal_seraph)
// Description: Solar celestial bird-beast adorned with emerald and crimson feathers, twin curved talons, and radiant sun halo.
function createQuetzalSeraph(): THREE.Group {
  const group = new THREE.Group();

  const birdTalonL = slab(0.16, 0.08, 0.3, 0xf59e0b);   // base sits on y = 0
  birdTalonL.position.x = -0.2;
  birdTalonL.position.z = 0.05;
  birdTalonL.rotation.y = THREE.MathUtils.degToRad(-10);

  const birdTalonR = slab(0.16, 0.08, 0.3, 0xf59e0b);   // base sits on y = 0
  birdTalonR.position.x = 0.2;
  birdTalonR.position.z = 0.05;
  birdTalonR.rotation.y = THREE.MathUtils.degToRad(10);

  const scaledBirdLegs = enemyMesh(new THREE.CylinderGeometry(0.05, 0.04, 0.38, 5), 0xd97706);
  scaledBirdLegs.position.y = 0.25;

  const featheredTorso = enemyMesh(new THREE.BoxGeometry(0.38, 0.5, 0.3), 0x047857);
  featheredTorso.position.y = 0.65;

  const sunFeatherWingL = enemyMesh(new THREE.CylinderGeometry(0.8, 0.8, 0.05, 3), 0x10b981);
  sunFeatherWingL.position.set(-0.55, 0.95, 0);
  sunFeatherWingL.rotation.z = THREE.MathUtils.degToRad(75);

  const sunFeatherWingR = enemyMesh(new THREE.CylinderGeometry(0.8, 0.8, 0.05, 3), 0x10b981);
  sunFeatherWingR.position.set(0.55, 0.95, 0);
  sunFeatherWingR.rotation.z = THREE.MathUtils.degToRad(-75);

  const raptorBeakHead = enemyMesh(new THREE.ConeGeometry(0.16, 0.35, 4), 0xf59e0b);
  raptorBeakHead.position.set(0, 1.05, 0.18);
  raptorBeakHead.rotation.x = THREE.MathUtils.degToRad(90);
  raptorBeakHead.rotation.y = THREE.MathUtils.degToRad(45);

  const solarAuraHalo = glowMesh(new THREE.TorusGeometry(0.32, 0.03, 4, 8), 0xfde047, 3.5);
  solarAuraHalo.position.set(0, 1.25, -0.05);

  group.add(birdTalonL, birdTalonR, scaledBirdLegs, featheredTorso, sunFeatherWingL, sunFeatherWingR, raptorBeakHead, solarAuraHalo);
  return group;
}

// Model: Pyrite Gold Golem (model_enemy_pyrite_golem)
// Description: Bulky cubic elemental of fools-gold mineral crystal clusters with radiant amber optical cores.
function createPyriteGolem(): THREE.Group {
  const group = new THREE.Group();

  const pyriteBlockFootL = slab(0.35, 0.22, 0.4, 0xb45309);   // base sits on y = 0
  pyriteBlockFootL.position.x = -0.3;
  pyriteBlockFootL.position.z = 0;

  const pyriteBlockFootR = slab(0.35, 0.22, 0.4, 0xb45309);   // base sits on y = 0
  pyriteBlockFootR.position.x = 0.3;
  pyriteBlockFootR.position.z = 0;

  const cubicPelvis = enemyMesh(new THREE.BoxGeometry(0.65, 0.35, 0.4), 0xd97706);
  cubicPelvis.position.y = 0.45;

  const crystallizedChest = enemyMesh(new THREE.BoxGeometry(0.85, 0.6, 0.55), 0xf59e0b);
  crystallizedChest.position.y = 0.95;

  const glowingPyriteHeart = glowMesh(new THREE.OctahedronGeometry(0.18, 0), 0xfde047, 3.5);
  glowingPyriteHeart.position.set(0, 0.95, 0.28);
  glowingPyriteHeart.rotation.y = THREE.MathUtils.degToRad(45);

  const cubicHammerFistL = enemyMesh(new THREE.BoxGeometry(0.3, 0.75, 0.3), 0xb45309);
  cubicHammerFistL.position.set(-0.65, 0.7, 0.1);
  cubicHammerFistL.rotation.x = THREE.MathUtils.degToRad(15);

  const cubicHammerFistR = enemyMesh(new THREE.BoxGeometry(0.3, 0.75, 0.3), 0xb45309);
  cubicHammerFistR.position.set(0.65, 0.7, 0.1);
  cubicHammerFistR.rotation.x = THREE.MathUtils.degToRad(15);

  const facetedCrystalHead = enemyMesh(new THREE.OctahedronGeometry(0.22, 0), 0xf59e0b);
  facetedCrystalHead.position.y = 1.45;
  facetedCrystalHead.rotation.y = THREE.MathUtils.degToRad(45);

  group.add(pyriteBlockFootL, pyriteBlockFootR, cubicPelvis, crystallizedChest, glowingPyriteHeart, cubicHammerFistL, cubicHammerFistR, facetedCrystalHead);
  return group;
}

// Model: Swamp Bog Fiend (model_enemy_bog_fiend)
// Description: Submerged mire horror covered in phosphorescent toadstools, rotting mangrove bark, and toothy mud maw.
function createBogFiend(): THREE.Group {
  const group = new THREE.Group();

  const mireBaseSlab = slab(0.85, 0.3, 0.85, 0x1e293b);   // base sits on y = 0

  const mossyBackDome = enemyMesh(new THREE.BoxGeometry(0.65, 0.45, 0.65), 0x166534);
  mossyBackDome.position.y = 0.45;

  const mudMawLower = enemyMesh(new THREE.BoxGeometry(0.42, 0.15, 0.35), 0x064e3b);
  mudMawLower.position.set(0, 0.38, 0.38);
  mudMawLower.rotation.x = THREE.MathUtils.degToRad(-10);

  const mudMawUpper = enemyMesh(new THREE.BoxGeometry(0.4, 0.18, 0.35), 0x047857);
  mudMawUpper.position.set(0, 0.55, 0.36);
  mudMawUpper.rotation.x = THREE.MathUtils.degToRad(10);

  const glowMushroom1 = glowMesh(new THREE.ConeGeometry(0.12, 0.22, 5), 0xa855f7, 3.2);
  glowMushroom1.position.set(-0.2, 0.82, 0.05);
  glowMushroom1.rotation.x = THREE.MathUtils.degToRad(10);
  glowMushroom1.rotation.z = THREE.MathUtils.degToRad(-20);

  const glowMushroom2 = glowMesh(new THREE.ConeGeometry(0.1, 0.18, 5), 0x10b981, 3);
  glowMushroom2.position.set(0.18, 0.85, -0.1);
  glowMushroom2.rotation.x = THREE.MathUtils.degToRad(-10);
  glowMushroom2.rotation.z = THREE.MathUtils.degToRad(25);

  const lurkingEye1 = glowMesh(new THREE.OctahedronGeometry(0.045, 0), 0xfacc15, 2.8);
  lurkingEye1.position.set(-0.12, 0.62, 0.48);

  const lurkingEye2 = glowMesh(new THREE.OctahedronGeometry(0.045, 0), 0xfacc15, 2.8);
  lurkingEye2.position.set(0.12, 0.62, 0.48);

  group.add(mireBaseSlab, mossyBackDome, mudMawLower, mudMawUpper, glowMushroom1, glowMushroom2, lurkingEye1, lurkingEye2);
  return group;
}

// Model: Shadow Jaguar Demon (model_enemy_shadow_jaguar)
// Description: Panavision nocturnal predator stalker with smoky obsidian pelt, spinal fur bristles, and piercing fiery gaze.
function createShadowJaguar(): THREE.Group {
  const group = new THREE.Group();

  const stalkerBody = enemyMesh(new THREE.BoxGeometry(0.38, 0.34, 0.85), 0x090d16);
  stalkerBody.position.y = 0.38;

  const clawLegFL = enemyMesh(new THREE.CylinderGeometry(0.06, 0.045, 0.4, 6), 0x090d16);
  clawLegFL.position.set(-0.2, 0.2, 0.32);

  const clawLegFR = enemyMesh(new THREE.CylinderGeometry(0.06, 0.045, 0.4, 6), 0x090d16);
  clawLegFR.position.set(0.2, 0.2, 0.32);

  const clawLegBL = enemyMesh(new THREE.CylinderGeometry(0.06, 0.045, 0.4, 6), 0x090d16);
  clawLegBL.position.set(-0.2, 0.2, -0.32);

  const clawLegBR = enemyMesh(new THREE.CylinderGeometry(0.06, 0.045, 0.4, 6), 0x090d16);
  clawLegBR.position.set(0.2, 0.2, -0.32);

  const bristleFurSpine = enemyMesh(new THREE.CylinderGeometry(0.4, 0.4, 0.08, 3), 0x1e293b);
  bristleFurSpine.position.y = 0.62;
  bristleFurSpine.rotation.y = THREE.MathUtils.degToRad(90);

  const pantherSkull = enemyMesh(new THREE.BoxGeometry(0.32, 0.28, 0.32), 0x090d16);
  pantherSkull.position.set(0, 0.58, 0.5);

  const toothedSnout = enemyMesh(new THREE.BoxGeometry(0.2, 0.16, 0.2), 0x1c1917);
  toothedSnout.position.set(0, 0.52, 0.68);

  const magmaEyeL = glowMesh(new THREE.OctahedronGeometry(0.05, 0), 0xf59e0b, 3.2);
  magmaEyeL.position.set(-0.09, 0.62, 0.64);

  const magmaEyeR = glowMesh(new THREE.OctahedronGeometry(0.05, 0), 0xf59e0b, 3.2);
  magmaEyeR.position.set(0.09, 0.62, 0.64);

  const whipTail = enemyMesh(new THREE.CylinderGeometry(0.03, 0.015, 0.6, 5), 0x090d16);
  whipTail.position.set(0, 0.5, -0.6);
  whipTail.rotation.x = THREE.MathUtils.degToRad(-45);

  group.add(stalkerBody, clawLegFL, clawLegFR, clawLegBL, clawLegBR, bristleFurSpine, pantherSkull, toothedSnout, magmaEyeL, magmaEyeR, whipTail);
  return group;
}

// Model: Drowned Conquistador (model_enemy_drowned_conquistador)
// Description: Waterlogged revenant soldier in rusted morion helmet, seaweed wraps, rusted rapier, and barnacle-encrusted cuirass.
function createDrownedConquistador(): THREE.Group {
  const group = new THREE.Group();

  const rustedBootL = slab(0.14, 0.09, 0.25, 0x334155);   // base sits on y = 0
  rustedBootL.position.x = -0.15;
  rustedBootL.position.z = 0.04;

  const rustedBootR = slab(0.14, 0.09, 0.25, 0x334155);   // base sits on y = 0
  rustedBootR.position.x = 0.15;
  rustedBootR.position.z = 0.04;

  const barnacleGreaves = enemyMesh(new THREE.BoxGeometry(0.32, 0.44, 0.22), 0x475569);
  barnacleGreaves.position.y = 0.24;

  const rustedPlates = enemyMesh(new THREE.BoxGeometry(0.42, 0.18, 0.26), 0x78350f);
  rustedPlates.position.y = 0.52;

  const conquistadorCuirass = enemyMesh(new THREE.BoxGeometry(0.4, 0.48, 0.28), 0x64748b);
  conquistadorCuirass.position.y = 0.78;

  const greenGhoulSkull = enemyMesh(new THREE.BoxGeometry(0.24, 0.28, 0.24), 0x6ee7b7);
  greenGhoulSkull.position.y = 1.12;

  const drownedSoulEyeL = glowMesh(new THREE.OctahedronGeometry(0.04, 0), 0x06b6d4, 3.2);
  drownedSoulEyeL.position.set(-0.07, 1.15, 0.12);

  const drownedSoulEyeR = glowMesh(new THREE.OctahedronGeometry(0.04, 0), 0x06b6d4, 3.2);
  drownedSoulEyeR.position.set(0.07, 1.15, 0.12);

  const spanishMorionHelmet = enemyMesh(new THREE.CylinderGeometry(0.28, 0.28, 0.18, 3), 0x334155);
  spanishMorionHelmet.position.y = 1.35;
  spanishMorionHelmet.rotation.y = THREE.MathUtils.degToRad(90);

  const rustedEstocRapier = enemyMesh(new THREE.CylinderGeometry(0.015, 0.02, 0.95, 4), 0xcbd5e1);
  rustedEstocRapier.position.set(0.35, 0.65, 0.2);
  rustedEstocRapier.rotation.x = THREE.MathUtils.degToRad(45);

  group.add(rustedBootL, rustedBootR, barnacleGreaves, rustedPlates, conquistadorCuirass, greenGhoulSkull, drownedSoulEyeL, drownedSoulEyeR, spanishMorionHelmet, rustedEstocRapier);
  return group;
}

// Model: Cannibal Chieftain (model_enemy_cannibal_chieftain)
// Description: Brutal apex chieftain in bone-carved ribcage armor, wielding an enormous split-jaw war club.
function createCannibalChieftain(): THREE.Group {
  const group = new THREE.Group();

  const heavyLegs = enemyMesh(new THREE.BoxGeometry(0.36, 0.44, 0.28), 0x5a4a2a);
  heavyLegs.position.y = 0.22;

  const ribcageHarness = enemyMesh(new THREE.BoxGeometry(0.46, 0.52, 0.32), 0xe2e8f0);
  ribcageHarness.position.y = 0.68;

  const scarredSkull = enemyMesh(new THREE.BoxGeometry(0.28, 0.32, 0.28), 0x3f3319);
  scarredSkull.position.y = 1.1;

  const beastJawMask = enemyMesh(new THREE.ConeGeometry(0.16, 0.22, 4), 0xf8fafc);
  beastJawMask.position.set(0, 1.05, 0.18);
  beastJawMask.rotation.x = THREE.MathUtils.degToRad(90);
  beastJawMask.rotation.y = THREE.MathUtils.degToRad(45);

  const furiousEyeL = glowMesh(new THREE.OctahedronGeometry(0.045, 0), 0xef4444, 3);
  furiousEyeL.position.set(-0.08, 1.14, 0.15);

  const furiousEyeR = glowMesh(new THREE.OctahedronGeometry(0.045, 0), 0xef4444, 3);
  furiousEyeR.position.set(0.08, 1.14, 0.15);

  const crushingBoneClub = enemyMesh(new THREE.CylinderGeometry(0.08, 0.04, 1.05, 6), 0xcbd5e1);
  crushingBoneClub.position.set(0.42, 0.72, 0.2);
  crushingBoneClub.rotation.x = THREE.MathUtils.degToRad(20);
  crushingBoneClub.rotation.z = THREE.MathUtils.degToRad(-15);

  group.add(heavyLegs, ribcageHarness, scarredSkull, beastJawMask, furiousEyeL, furiousEyeR, crushingBoneClub);
  return group;
}

// Model: Necrotic Bone Colossus (model_enemy_bone_colossus)
// Description: Gargantuan brute formed from fused sacrificial skeletons, crowned with animal skull horn horns.
function createBoneColossus(): THREE.Group {
  const group = new THREE.Group();

  const skeletalFootL = slab(0.32, 0.18, 0.44, 0xcbd5e1);   // base sits on y = 0
  skeletalFootL.position.x = -0.3;
  skeletalFootL.position.z = 0.04;

  const skeletalFootR = slab(0.32, 0.18, 0.44, 0xcbd5e1);   // base sits on y = 0
  skeletalFootR.position.x = 0.3;
  skeletalFootR.position.z = 0.04;

  const fusedFemurL = enemyMesh(new THREE.CylinderGeometry(0.09, 0.08, 0.55, 6), 0xe2e8f0);
  fusedFemurL.position.set(-0.3, 0.45, 0);

  const fusedFemurR = enemyMesh(new THREE.CylinderGeometry(0.09, 0.08, 0.55, 6), 0xe2e8f0);
  fusedFemurR.position.set(0.3, 0.45, 0);

  const pelvicRing = enemyMesh(new THREE.BoxGeometry(0.72, 0.35, 0.45), 0xcbd5e1);
  pelvicRing.position.y = 0.8;

  const giantSpinalRibcage = enemyMesh(new THREE.BoxGeometry(0.8, 0.65, 0.52), 0xf1f5f9);
  giantSpinalRibcage.position.y = 1.25;

  const soulFlamesCore = glowMesh(new THREE.OctahedronGeometry(0.22, 0), 0x10b981, 3.5);
  soulFlamesCore.position.set(0, 1.25, 0.05);
  soulFlamesCore.rotation.y = THREE.MathUtils.degToRad(45);

  const beastHornSkull = enemyMesh(new THREE.BoxGeometry(0.38, 0.4, 0.38), 0xe2e8f0);
  beastHornSkull.position.y = 1.75;

  const mammothHornL = enemyMesh(new THREE.ConeGeometry(0.09, 0.6, 4), 0xcbd5e1);
  mammothHornL.position.set(-0.28, 2.05, 0);
  mammothHornL.rotation.z = THREE.MathUtils.degToRad(-45);

  const mammothHornR = enemyMesh(new THREE.ConeGeometry(0.09, 0.6, 4), 0xcbd5e1);
  mammothHornR.position.set(0.28, 2.05, 0);
  mammothHornR.rotation.z = THREE.MathUtils.degToRad(45);

  group.add(skeletalFootL, skeletalFootR, fusedFemurL, fusedFemurR, pelvicRing, giantSpinalRibcage, soulFlamesCore, beastHornSkull, mammothHornL, mammothHornR);
  return group;
}

// Model: Bamboo Grove Golem (model_enemy_bamboo_golem)
// Description: Slender green animated automaton composed of tightly lashed bamboo poles and jade joints.
function createBambooGolem(): THREE.Group {
  const group = new THREE.Group();

  const bambooShinL = enemyMesh(new THREE.CylinderGeometry(0.05, 0.05, 0.6, 6), 0x16a34a);
  bambooShinL.position.set(-0.18, 0.3, 0);

  const bambooShinR = enemyMesh(new THREE.CylinderGeometry(0.05, 0.05, 0.6, 6), 0x16a34a);
  bambooShinR.position.set(0.18, 0.3, 0);

  const bambooTrunkBundle = enemyMesh(new THREE.CylinderGeometry(0.18, 0.22, 0.65, 8), 0x15803d);
  bambooTrunkBundle.position.y = 0.85;

  const twineLashing = enemyMesh(new THREE.TorusGeometry(0.2, 0.03, 4, 8), 0xca8a04);
  twineLashing.position.y = 0.85;
  twineLashing.rotation.x = THREE.MathUtils.degToRad(90);

  const carvedBambooMask = enemyMesh(new THREE.BoxGeometry(0.26, 0.32, 0.2), 0x16a34a);
  carvedBambooMask.position.y = 1.3;

  const jadeRuneEye = glowMesh(new THREE.OctahedronGeometry(0.07, 0), 0x34d399, 3);
  jadeRuneEye.position.set(0, 1.32, 0.11);
  jadeRuneEye.rotation.y = THREE.MathUtils.degToRad(45);

  const sharpenedBambooStake = enemyMesh(new THREE.ConeGeometry(0.04, 1.25, 4), 0xca8a04);
  sharpenedBambooStake.position.set(0.35, 0.8, 0.2);
  sharpenedBambooStake.rotation.x = THREE.MathUtils.degToRad(15);

  group.add(bambooShinL, bambooShinR, bambooTrunkBundle, twineLashing, carvedBambooMask, jadeRuneEye, sharpenedBambooStake);
  return group;
}

// Model: Cursed Sun-Priest Mummy (model_enemy_sun_priest_mummy)
// Description: Bandaged solar sorcerer with desiccated flesh, gilded pectoral solar emblem, and smoking incense staff.
function createSunPriestMummy(): THREE.Group {
  const group = new THREE.Group();

  const shroudedLegs = enemyMesh(new THREE.BoxGeometry(0.28, 0.5, 0.22), 0x78716c);
  shroudedLegs.position.y = 0.25;

  const mummyTorso = enemyMesh(new THREE.BoxGeometry(0.36, 0.55, 0.26), 0xa8a29e);
  mummyTorso.position.y = 0.72;

  const goldSunDisk = glowMesh(new THREE.CylinderGeometry(0.16, 0.16, 0.04, 8), 0xf59e0b, 3.2);
  goldSunDisk.position.set(0, 0.82, 0.15);
  goldSunDisk.rotation.x = THREE.MathUtils.degToRad(90);

  const witheredHead = enemyMesh(new THREE.BoxGeometry(0.22, 0.28, 0.22), 0x78716c);
  witheredHead.position.y = 1.15;

  const solarPyreEyes = glowMesh(new THREE.OctahedronGeometry(0.05, 0), 0xf97316, 3.5);
  solarPyreEyes.position.set(0, 1.18, 0.12);
  solarPyreEyes.rotation.y = THREE.MathUtils.degToRad(45);

  const incenseCenserStaff = enemyMesh(new THREE.CylinderGeometry(0.02, 0.02, 1.3, 5), 0xb45309);
  incenseCenserStaff.position.set(0.32, 0.65, 0.15);
  incenseCenserStaff.rotation.z = THREE.MathUtils.degToRad(-8);

  group.add(shroudedLegs, mummyTorso, goldSunDisk, witheredHead, solarPyreEyes, incenseCenserStaff);
  return group;
}

// Model: Siren of the Mangroves (model_enemy_mangrove_siren)
// Description: Creeping amphibious siren adorned with bioluminescent lily pads and poisonous coral spine hair.
function createMangroveSiren(): THREE.Group {
  const group = new THREE.Group();

  const frogLegs = enemyMesh(new THREE.CylinderGeometry(0.07, 0.04, 0.45, 5), 0x047857);
  frogLegs.position.y = 0.225;

  const sleekAquaTorso = enemyMesh(new THREE.CylinderGeometry(0.16, 0.18, 0.52, 6), 0x065f46);
  sleekAquaTorso.position.y = 0.65;

  const lilyPadSkirt = enemyMesh(new THREE.CylinderGeometry(0.38, 0.25, 0.08, 7), 0x10b981);
  lilyPadSkirt.position.y = 0.48;

  const amphibianHead = enemyMesh(new THREE.ConeGeometry(0.15, 0.28, 4), 0x047857);
  amphibianHead.position.set(0, 1.02, 0.08);
  amphibianHead.rotation.x = THREE.MathUtils.degToRad(90);
  amphibianHead.rotation.y = THREE.MathUtils.degToRad(45);

  const anglerLureBulb = glowMesh(new THREE.OctahedronGeometry(0.075, 0), 0x06b6d4, 3.5);
  anglerLureBulb.position.set(0, 1.35, 0.25);
  anglerLureBulb.rotation.y = THREE.MathUtils.degToRad(45);

  group.add(frogLegs, sleekAquaTorso, lilyPadSkirt, amphibianHead, anglerLureBulb);
  return group;
}

// Model: Vampire Bat Chimera (model_enemy_bat_chimera)
// Description: Winged nocturnal blood-drainer with leathery wings, canine snout, and hooked roosting claws.
function createBatChimera(): THREE.Group {
  const group = new THREE.Group();

  const hookedFeet = slab(0.22, 0.08, 0.25, 0x1c1917);   // base sits on y = 0

  const furryTorso = enemyMesh(new THREE.BoxGeometry(0.32, 0.44, 0.26), 0x292524);
  furryTorso.position.y = 0.35;

  const leatheryWingL = enemyMesh(new THREE.CylinderGeometry(0.75, 0.75, 0.03, 3), 0x1c1917);
  leatheryWingL.position.set(-0.55, 0.55, 0);
  leatheryWingL.rotation.z = THREE.MathUtils.degToRad(60);

  const leatheryWingR = enemyMesh(new THREE.CylinderGeometry(0.75, 0.75, 0.03, 3), 0x1c1917);
  leatheryWingR.position.set(0.55, 0.55, 0);
  leatheryWingR.rotation.z = THREE.MathUtils.degToRad(-60);

  const batFaceSnout = enemyMesh(new THREE.BoxGeometry(0.24, 0.25, 0.24), 0x1c1917);
  batFaceSnout.position.set(0, 0.72, 0.05);

  const echolocationEarL = enemyMesh(new THREE.ConeGeometry(0.06, 0.25, 3), 0x7f1d1d);
  echolocationEarL.position.set(-0.12, 0.95, 0);
  echolocationEarL.rotation.z = THREE.MathUtils.degToRad(-25);

  const echolocationEarR = enemyMesh(new THREE.ConeGeometry(0.06, 0.25, 3), 0x7f1d1d);
  echolocationEarR.position.set(0.12, 0.95, 0);
  echolocationEarR.rotation.z = THREE.MathUtils.degToRad(25);

  const bloodSensors = glowMesh(new THREE.OctahedronGeometry(0.045, 0), 0xef4444, 3);
  bloodSensors.position.set(0, 0.75, 0.18);
  bloodSensors.rotation.y = THREE.MathUtils.degToRad(45);

  group.add(hookedFeet, furryTorso, leatheryWingL, leatheryWingR, batFaceSnout, echolocationEarL, echolocationEarR, bloodSensors);
  return group;
}

// Model: Toxic Dart-Frog Shaman (model_enemy_dart_frog_shaman)
// Description: Vivid electric-blue poisonous amphibian mystic holding an obsidian blowpipe and toxic gourd.
function createDartFrogShaman(): THREE.Group {
  const group = new THREE.Group();

  const squatLegs = enemyMesh(new THREE.BoxGeometry(0.35, 0.25, 0.35), 0x0284c7);
  squatLegs.position.y = 0.125;

  const bulbousBelly = enemyMesh(new THREE.CylinderGeometry(0.22, 0.25, 0.42, 7), 0x0284c7);
  bulbousBelly.position.y = 0.42;

  const warningPattern = glowMesh(new THREE.OctahedronGeometry(0.08, 0), 0xfacc15, 3);
  warningPattern.position.set(0, 0.45, 0.22);
  warningPattern.rotation.y = THREE.MathUtils.degToRad(45);

  const wideFrogMouth = enemyMesh(new THREE.BoxGeometry(0.38, 0.2, 0.3), 0x0369a1);
  wideFrogMouth.position.set(0, 0.72, 0.06);

  const goldenBulbEyeL = glowMesh(new THREE.OctahedronGeometry(0.06, 0), 0xf59e0b, 3.2);
  goldenBulbEyeL.position.set(-0.14, 0.82, 0.1);

  const goldenBulbEyeR = glowMesh(new THREE.OctahedronGeometry(0.06, 0), 0xf59e0b, 3.2);
  goldenBulbEyeR.position.set(0.14, 0.82, 0.1);

  const bambooBlowgun = enemyMesh(new THREE.CylinderGeometry(0.02, 0.02, 0.9, 4), 0x166534);
  bambooBlowgun.position.set(0.28, 0.55, 0.25);
  bambooBlowgun.rotation.x = THREE.MathUtils.degToRad(30);

  group.add(squatLegs, bulbousBelly, warningPattern, wideFrogMouth, goldenBulbEyeL, goldenBulbEyeR, bambooBlowgun);
  return group;
}

// Model: Temple Obsidian Gargoyle (model_enemy_obsidian_gargoyle)
// Description: Perched predator of knapped volcanic glass with razor wings and twin curling horns.
function createObsidianGargoyle(): THREE.Group {
  const group = new THREE.Group();

  const stonePedestal = slab(0.45, 0.2, 0.45, 0x1e293b);   // base sits on y = 0

  const gargoyleTorso = enemyMesh(new THREE.BoxGeometry(0.38, 0.48, 0.3), 0x090d16);
  gargoyleTorso.position.y = 0.45;
  gargoyleTorso.rotation.x = THREE.MathUtils.degToRad(10);

  const facetedWingL = enemyMesh(new THREE.CylinderGeometry(0.65, 0.65, 0.04, 3), 0x0f172a);
  facetedWingL.position.set(-0.45, 0.75, -0.05);
  facetedWingL.rotation.x = THREE.MathUtils.degToRad(15);
  facetedWingL.rotation.z = THREE.MathUtils.degToRad(65);

  const facetedWingR = enemyMesh(new THREE.CylinderGeometry(0.65, 0.65, 0.04, 3), 0x0f172a);
  facetedWingR.position.set(0.45, 0.75, -0.05);
  facetedWingR.rotation.x = THREE.MathUtils.degToRad(15);
  facetedWingR.rotation.z = THREE.MathUtils.degToRad(-65);

  const demonSkull = enemyMesh(new THREE.BoxGeometry(0.26, 0.28, 0.26), 0x090d16);
  demonSkull.position.set(0, 0.85, 0.08);

  const obsidianHornL = enemyMesh(new THREE.ConeGeometry(0.05, 0.32, 3), 0x0f172a);
  obsidianHornL.position.set(-0.14, 1.1, 0);
  obsidianHornL.rotation.z = THREE.MathUtils.degToRad(-35);

  const obsidianHornR = enemyMesh(new THREE.ConeGeometry(0.05, 0.32, 3), 0x0f172a);
  obsidianHornR.position.set(0.14, 1.1, 0);
  obsidianHornR.rotation.z = THREE.MathUtils.degToRad(35);

  const fissureEyes = glowMesh(new THREE.OctahedronGeometry(0.045, 0), 0xf97316, 3.2);
  fissureEyes.position.set(0, 0.88, 0.22);
  fissureEyes.rotation.y = THREE.MathUtils.degToRad(45);

  group.add(stonePedestal, gargoyleTorso, facetedWingL, facetedWingR, demonSkull, obsidianHornL, obsidianHornR, fissureEyes);
  return group;
}

// Model: Headhunter Skull Collector (model_enemy_skull_collector)
// Description: Bloodthirsty marauder carrying a towering pole of shrunken trophy skulls and ironwood kukri.
function createSkullCollector(): THREE.Group {
  const group = new THREE.Group();

  const leatherPantsLegs = enemyMesh(new THREE.BoxGeometry(0.3, 0.42, 0.22), 0x3f3319);
  leatherPantsLegs.position.y = 0.21;

  const scarredTorso = enemyMesh(new THREE.BoxGeometry(0.38, 0.48, 0.26), 0x5a4a2a);
  scarredTorso.position.y = 0.65;

  const skullTrophySpike = enemyMesh(new THREE.CylinderGeometry(0.02, 0.025, 1.55, 5), 0x2a2416);
  skullTrophySpike.position.set(-0.25, 0.9, -0.15);
  skullTrophySpike.rotation.z = THREE.MathUtils.degToRad(5);

  const trophySkull1 = enemyMesh(new THREE.OctahedronGeometry(0.07, 0), 0xe2e8f0);
  trophySkull1.position.set(-0.25, 1.1, -0.15);
  trophySkull1.rotation.y = THREE.MathUtils.degToRad(45);

  const trophySkull2 = enemyMesh(new THREE.OctahedronGeometry(0.065, 0), 0xcbd5e1);
  trophySkull2.position.set(-0.25, 1.3, -0.15);
  trophySkull2.rotation.y = THREE.MathUtils.degToRad(45);

  const trophySkull3 = enemyMesh(new THREE.OctahedronGeometry(0.06, 0), 0xe2e8f0);
  trophySkull3.position.set(-0.25, 1.5, -0.15);
  trophySkull3.rotation.y = THREE.MathUtils.degToRad(45);

  const maskedHead = enemyMesh(new THREE.BoxGeometry(0.25, 0.28, 0.22), 0x2a2416);
  maskedHead.position.y = 1.05;

  const heavyKukri = enemyMesh(new THREE.CylinderGeometry(0.35, 0.35, 0.03, 3), 0x94a3b8);
  heavyKukri.position.set(0.35, 0.6, 0.2);
  heavyKukri.rotation.x = THREE.MathUtils.degToRad(90);
  heavyKukri.rotation.z = THREE.MathUtils.degToRad(25);

  group.add(leatherPantsLegs, scarredTorso, skullTrophySpike, trophySkull1, trophySkull2, trophySkull3, maskedHead, heavyKukri);
  return group;
}

// Model: Bog Witch Antler Matriarch (model_enemy_bog_witch)
// Description: Grotesque mire hag crowned with towering stag antlers, draped in rotten Spanish moss and weeping boils.
function createBogWitch(): THREE.Group {
  const group = new THREE.Group();

  const mossTornShroud = enemyMesh(new THREE.ConeGeometry(0.45, 0.85, 7), 0x166534);
  mossTornShroud.position.y = 0.425;
  mossTornShroud.rotation.x = THREE.MathUtils.degToRad(180);

  const crookedTorso = enemyMesh(new THREE.CylinderGeometry(0.16, 0.2, 0.5, 6), 0x2a2416);
  crookedTorso.position.y = 0.885;
  crookedTorso.rotation.x = THREE.MathUtils.degToRad(10);

  const hagFace = enemyMesh(new THREE.BoxGeometry(0.24, 0.26, 0.22), 0x44403c);
  hagFace.position.set(0, 1.205, 0.06);

  const greatAntlerL = enemyMesh(new THREE.ConeGeometry(0.04, 0.75, 4), 0xe2e8f0);
  greatAntlerL.position.set(-0.24, 1.605, 0);
  greatAntlerL.rotation.z = THREE.MathUtils.degToRad(-45);

  const greatAntlerR = enemyMesh(new THREE.ConeGeometry(0.04, 0.75, 4), 0xe2e8f0);
  greatAntlerR.position.set(0.24, 1.605, 0);
  greatAntlerR.rotation.z = THREE.MathUtils.degToRad(45);

  const gnarledRootStaff = enemyMesh(new THREE.CylinderGeometry(0.025, 0.03, 1.4, 5), 0x3f3319);
  gnarledRootStaff.position.set(0.38, 0.705, 0.2);
  gnarledRootStaff.rotation.z = THREE.MathUtils.degToRad(-10);

  const cryingSkullFetish = glowMesh(new THREE.OctahedronGeometry(0.085, 0), 0xa855f7, 3.4);
  cryingSkullFetish.position.set(0.38, 1.405, 0.2);
  cryingSkullFetish.rotation.y = THREE.MathUtils.degToRad(45);

  group.add(mossTornShroud, crookedTorso, hagFace, greatAntlerL, greatAntlerR, gnarledRootStaff, cryingSkullFetish);
  return group;
}

// Model: Bleeding Heart Temple Idol (model_enemy_bleeding_heart_idol)
// Description: Animated sacrificial stone effigy with an exposed cavernous chest cavity pumping glowing magma blood.
function createBleedingHeartIdol(): THREE.Group {
  const group = new THREE.Group();

  const carvedStoneBase = slab(0.7, 0.25, 0.7, 0x334155);   // base sits on y = 0

  const steppedTier = enemyMesh(new THREE.BoxGeometry(0.55, 0.35, 0.55), 0x1e293b);
  steppedTier.position.y = 0.38;

  const monolithTorso = enemyMesh(new THREE.BoxGeometry(0.65, 0.7, 0.45), 0x0f172a);
  monolithTorso.position.y = 0.9;

  const heartWell = enemyMesh(new THREE.BoxGeometry(0.3, 0.35, 0.2), 0x7f1d1d);
  heartWell.position.set(0, 0.95, 0.18);

  const pulsingBloodRuby = glowMesh(new THREE.OctahedronGeometry(0.16, 0), 0xef4444, 3.8);
  pulsingBloodRuby.position.set(0, 0.95, 0.2);
  pulsingBloodRuby.rotation.y = THREE.MathUtils.degToRad(45);

  const grimacingBasaltFace = enemyMesh(new THREE.CylinderGeometry(0.3, 0.3, 0.35, 3), 0x1e293b);
  grimacingBasaltFace.position.y = 1.4;
  grimacingBasaltFace.rotation.x = THREE.MathUtils.degToRad(180);

  const rubyGazeL = glowMesh(new THREE.OctahedronGeometry(0.05, 0), 0xef4444, 3.2);
  rubyGazeL.position.set(-0.1, 1.42, 0.18);

  const rubyGazeR = glowMesh(new THREE.OctahedronGeometry(0.05, 0), 0xef4444, 3.2);
  rubyGazeR.position.set(0.1, 1.42, 0.18);

  group.add(carvedStoneBase, steppedTier, monolithTorso, heartWell, pulsingBloodRuby, grimacingBasaltFace, rubyGazeL, rubyGazeR);
  return group;
}

// Model: Floating Relic Sentry (model_enemy_relic_sentry)
// Description: Levitating ancient mechanism composed of concentric counter-rotating carved sun dials with a radiant core.
function createRelicSentry(): THREE.Group {
  const group = new THREE.Group();

  const levitatingSunCore = glowMesh(new THREE.OctahedronGeometry(0.25, 0), 0xf59e0b, 3.8);
  levitatingSunCore.position.y = 0.7;
  levitatingSunCore.rotation.y = THREE.MathUtils.degToRad(45);

  const innerSolarRing = enemyMesh(new THREE.TorusGeometry(0.42, 0.04, 4, 8), 0xb45309);
  innerSolarRing.position.y = 0.7;
  innerSolarRing.rotation.x = THREE.MathUtils.degToRad(45);

  const outerCalendarRing = enemyMesh(new THREE.TorusGeometry(0.65, 0.05, 4, 10), 0x78350f);
  outerCalendarRing.position.y = 0.7;
  outerCalendarRing.rotation.x = THREE.MathUtils.degToRad(-45);

  const polarNeedleTop = enemyMesh(new THREE.ConeGeometry(0.06, 0.4, 4), 0xd97706);
  polarNeedleTop.position.y = 1.2;

  const polarNeedleBottom = enemyMesh(new THREE.ConeGeometry(0.06, 0.4, 4), 0xd97706);
  polarNeedleBottom.position.y = 0.2;
  polarNeedleBottom.rotation.x = THREE.MathUtils.degToRad(180);

  group.add(levitatingSunCore, innerSolarRing, outerCalendarRing, polarNeedleTop, polarNeedleBottom);
  return group;
}

// Model: Caiman Swamp Beastlord (model_enemy_caiman_beastlord)
// Description: Heavily armored reptilian warmaster wielding a dual-headed caiman bone axe with jagged teeth fringes.
function createCaimanBeastlord(): THREE.Group {
  const group = new THREE.Group();

  const scaledWarGreaves = enemyMesh(new THREE.BoxGeometry(0.38, 0.44, 0.28), 0x166534);
  scaledWarGreaves.position.y = 0.22;

  const platedCaimanChest = enemyMesh(new THREE.BoxGeometry(0.52, 0.58, 0.36), 0x14532d);
  platedCaimanChest.position.y = 0.72;

  const boneJawCollar = enemyMesh(new THREE.TorusGeometry(0.22, 0.04, 4, 8), 0xe2e8f0);
  boneJawCollar.position.set(0, 1.05, 0.05);
  boneJawCollar.rotation.x = THREE.MathUtils.degToRad(70);

  const alligatorSkullMask = enemyMesh(new THREE.BoxGeometry(0.32, 0.32, 0.48), 0x052e16);
  alligatorSkullMask.position.set(0, 1.25, 0.15);

  const broadSnout = enemyMesh(new THREE.BoxGeometry(0.24, 0.15, 0.42), 0x14532d);
  broadSnout.position.set(0, 1.2, 0.45);

  const amberEyeL = glowMesh(new THREE.OctahedronGeometry(0.05, 0), 0xf59e0b, 3);
  amberEyeL.position.set(-0.12, 1.35, 0.25);

  const amberEyeR = glowMesh(new THREE.OctahedronGeometry(0.05, 0), 0xf59e0b, 3);
  amberEyeR.position.set(0.12, 1.35, 0.25);

  const greatCaimanAxe = enemyMesh(new THREE.BoxGeometry(0.2, 1.2, 0.06), 0x334155);
  greatCaimanAxe.position.set(0.48, 0.8, 0.2);
  greatCaimanAxe.rotation.x = THREE.MathUtils.degToRad(20);
  greatCaimanAxe.rotation.z = THREE.MathUtils.degToRad(-10);

  group.add(scaledWarGreaves, platedCaimanChest, boneJawCollar, alligatorSkullMask, broadSnout, amberEyeL, amberEyeR, greatCaimanAxe);
  return group;
}

// Model: Miasma Cloud Ghoul (model_enemy_miasma_ghoul)
// Description: Spectral decay wraith swirling with emerald fog, floating necrotic ribcage, and hollow wailing skull.
function createMiasmaGhoul(): THREE.Group {
  const group = new THREE.Group();

  const swirlingMistColumn = glowMesh(new THREE.ConeGeometry(0.45, 0.85, 6), 0x047857, 2.2);
  swirlingMistColumn.position.y = 0.425;
  swirlingMistColumn.rotation.x = THREE.MathUtils.degToRad(180);

  const floatingSkeletalRibs = enemyMesh(new THREE.BoxGeometry(0.45, 0.45, 0.35), 0xcbd5e1);
  floatingSkeletalRibs.position.y = 0.885;

  const swallowedSoulEmber = glowMesh(new THREE.OctahedronGeometry(0.16, 0), 0x10b981, 3.5);
  swallowedSoulEmber.position.y = 0.885;
  swallowedSoulEmber.rotation.y = THREE.MathUtils.degToRad(45);

  const wailingWraithSkull = enemyMesh(new THREE.BoxGeometry(0.25, 0.3, 0.28), 0xe2e8f0);
  wailingWraithSkull.position.y = 1.255;

  const emeraldSoulEyeL = glowMesh(new THREE.OctahedronGeometry(0.045, 0), 0x34d399, 3.4);
  emeraldSoulEyeL.position.set(-0.07, 1.285, 0.14);

  const emeraldSoulEyeR = glowMesh(new THREE.OctahedronGeometry(0.045, 0), 0x34d399, 3.4);
  emeraldSoulEyeR.position.set(0.07, 1.285, 0.14);

  group.add(swirlingMistColumn, floatingSkeletalRibs, swallowedSoulEmber, wailingWraithSkull, emeraldSoulEyeL, emeraldSoulEyeR);
  return group;
}

// Model: Volcanic Ash Zombie (model_enemy_ash_zombie)
// Description: Charred calcified cadaver preserved in hot pumice ash, cracked with burning orange magma veins.
function createAshZombie(): THREE.Group {
  const group = new THREE.Group();

  const pumiceLegs = enemyMesh(new THREE.BoxGeometry(0.3, 0.48, 0.22), 0x334155);
  pumiceLegs.position.y = 0.24;

  const fissuredChest = enemyMesh(new THREE.BoxGeometry(0.4, 0.52, 0.28), 0x1e293b);
  fissuredChest.position.y = 0.72;

  const magmaVeinSlit = glowMesh(new THREE.BoxGeometry(0.1, 0.3, 0.04), 0xf97316, 3.2);
  magmaVeinSlit.position.set(0, 0.75, 0.15);
  magmaVeinSlit.rotation.z = THREE.MathUtils.degToRad(15);

  const charredSkull = enemyMesh(new THREE.BoxGeometry(0.24, 0.28, 0.24), 0x0f172a);
  charredSkull.position.y = 1.12;

  const pyroclasticEye = glowMesh(new THREE.OctahedronGeometry(0.05, 0), 0xef4444, 3.6);
  pyroclasticEye.position.set(0, 1.15, 0.12);
  pyroclasticEye.rotation.y = THREE.MathUtils.degToRad(45);

  const moltenClawArmL = enemyMesh(new THREE.CylinderGeometry(0.05, 0.035, 0.6, 5), 0x1e293b);
  moltenClawArmL.position.set(-0.28, 0.65, 0.15);
  moltenClawArmL.rotation.x = THREE.MathUtils.degToRad(30);

  const moltenClawArmR = enemyMesh(new THREE.CylinderGeometry(0.05, 0.035, 0.6, 5), 0x1e293b);
  moltenClawArmR.position.set(0.28, 0.65, 0.15);
  moltenClawArmR.rotation.x = THREE.MathUtils.degToRad(30);

  group.add(pumiceLegs, fissuredChest, magmaVeinSlit, charredSkull, pyroclasticEye, moltenClawArmL, moltenClawArmR);
  return group;
}

// Model: Thorn-Crown Bramble Dryad (model_enemy_thorn_dryad)
// Description: Vengeful forest nymph woven from barbed vines, blooming toxic scarlet orchids, and barbed leaf daggers.
function createThornDryad(): THREE.Group {
  const group = new THREE.Group();

  const twistedVineRoots = enemyMesh(new THREE.CylinderGeometry(0.15, 0.28, 0.5, 6), 0x3f3319);
  twistedVineRoots.position.y = 0.25;

  const barkTorso = enemyMesh(new THREE.CylinderGeometry(0.12, 0.15, 0.45, 6), 0x5a4a2a);
  barkTorso.position.y = 0.72;

  const bloodOrchidBlossom = glowMesh(new THREE.OctahedronGeometry(0.12, 0), 0xef4444, 2.8);
  bloodOrchidBlossom.position.set(0, 0.78, 0.14);
  bloodOrchidBlossom.rotation.y = THREE.MathUtils.degToRad(45);

  const carvedWoodFace = enemyMesh(new THREE.BoxGeometry(0.2, 0.25, 0.2), 0x3f3319);
  carvedWoodFace.position.y = 1.08;

  const thornBrierCrown = enemyMesh(new THREE.TorusGeometry(0.18, 0.03, 4, 8), 0x14532d);
  thornBrierCrown.position.y = 1.25;
  thornBrierCrown.rotation.x = THREE.MathUtils.degToRad(80);

  const amberResinGaze = glowMesh(new THREE.OctahedronGeometry(0.04, 0), 0xf59e0b, 3.2);
  amberResinGaze.position.set(0, 1.1, 0.11);
  amberResinGaze.rotation.y = THREE.MathUtils.degToRad(45);

  group.add(twistedVineRoots, barkTorso, bloodOrchidBlossom, carvedWoodFace, thornBrierCrown, amberResinGaze);
  return group;
}

// Model: Voodoo Loa Baron (model_enemy_loa_baron)
// Description: Dapper necromancer loa in a tall cemetery top hat, painted skull visage, purple satin coat, and silver skull cane.
function createLoaBaron(): THREE.Group {
  const group = new THREE.Group();

  const tailoredTrousers = enemyMesh(new THREE.BoxGeometry(0.28, 0.48, 0.22), 0x090d16);
  tailoredTrousers.position.y = 0.24;

  const purpleFrockCoat = enemyMesh(new THREE.BoxGeometry(0.42, 0.55, 0.28), 0x581c87);
  purpleFrockCoat.position.y = 0.72;

  const silkCravat = enemyMesh(new THREE.OctahedronGeometry(0.07, 0), 0xf43f5e);
  silkCravat.position.set(0, 0.88, 0.15);
  silkCravat.rotation.y = THREE.MathUtils.degToRad(45);

  const paintedSkullFace = enemyMesh(new THREE.BoxGeometry(0.24, 0.26, 0.24), 0xf8fafc);
  paintedSkullFace.position.y = 1.12;

  const hatBrim = enemyMesh(new THREE.CylinderGeometry(0.26, 0.26, 0.03, 8), 0x090d16);
  hatBrim.position.y = 1.28;

  const hatCrown = enemyMesh(new THREE.CylinderGeometry(0.18, 0.2, 0.38, 8), 0x090d16);
  hatCrown.position.y = 1.48;

  const hatMiniSkull = enemyMesh(new THREE.OctahedronGeometry(0.05, 0), 0xf8fafc);
  hatMiniSkull.position.set(0, 1.34, 0.18);
  hatMiniSkull.rotation.y = THREE.MathUtils.degToRad(45);

  const silverSkullCane = enemyMesh(new THREE.CylinderGeometry(0.02, 0.015, 1.1, 6), 0xcbd5e1);
  silverSkullCane.position.set(0.32, 0.55, 0.1);

  group.add(tailoredTrousers, purpleFrockCoat, silkCravat, paintedSkullFace, hatBrim, hatCrown, hatMiniSkull, silverSkullCane);
  return group;
}

// Model: Golden Sun Beetle King (model_enemy_sun_beetle_king)
// Description: Armored golden scarab monstrosity with split pincers, burnished bronze shell, and jewel-studded legs.
function createSunBeetleKing(): THREE.Group {
  const group = new THREE.Group();

  const jointedLegsL = enemyMesh(new THREE.CylinderGeometry(0.04, 0.02, 0.6, 4), 0xb45309);
  jointedLegsL.position.set(-0.4, 0.3, 0);
  jointedLegsL.rotation.z = THREE.MathUtils.degToRad(-45);

  const jointedLegsR = enemyMesh(new THREE.CylinderGeometry(0.04, 0.02, 0.6, 4), 0xb45309);
  jointedLegsR.position.set(0.4, 0.3, 0);
  jointedLegsR.rotation.z = THREE.MathUtils.degToRad(45);

  const heavyGoldCarapace = enemyMesh(new THREE.CylinderGeometry(0.5, 0.45, 0.55, 7), 0xf59e0b);
  heavyGoldCarapace.position.y = 0.65;

  const wingLineRune = enemyMesh(new THREE.BoxGeometry(0.04, 0.56, 0.46), 0x090d16);
  wingLineRune.position.y = 0.65;

  const rhinoBeetleHorn = enemyMesh(new THREE.ConeGeometry(0.08, 0.55, 4), 0xb45309);
  rhinoBeetleHorn.position.set(0, 1.05, 0.35);
  rhinoBeetleHorn.rotation.x = THREE.MathUtils.degToRad(45);

  const rubyBeetleEyes = glowMesh(new THREE.OctahedronGeometry(0.06, 0), 0xef4444, 3.2);
  rubyBeetleEyes.position.set(0, 0.9, 0.4);
  rubyBeetleEyes.rotation.y = THREE.MathUtils.degToRad(45);

  group.add(jointedLegsL, jointedLegsR, heavyGoldCarapace, wingLineRune, rhinoBeetleHorn, rubyBeetleEyes);
  return group;
}

// Model: Spectral Spanish Inquisitor (model_enemy_spectral_inquisitor)
// Description: Floating phantom torturer draped in blood-red cassock, iron executioner mask, and branding iron scepter.
function createSpectralInquisitor(): THREE.Group {
  const group = new THREE.Group();

  const floatingCrimsonCassock = enemyMesh(new THREE.ConeGeometry(0.45, 0.95, 7), 0x7f1d1d);
  floatingCrimsonCassock.position.y = 0.475;
  floatingCrimsonCassock.rotation.x = THREE.MathUtils.degToRad(180);

  const clericalChest = enemyMesh(new THREE.CylinderGeometry(0.18, 0.22, 0.5, 6), 0x991b1b);
  clericalChest.position.y = 0.945;

  const reliquaryCrucifix = glowMesh(new THREE.BoxGeometry(0.16, 0.25, 0.04), 0xf59e0b, 2.8);
  reliquaryCrucifix.position.set(0, 0.975, 0.16);

  const punishmentIronMask = enemyMesh(new THREE.BoxGeometry(0.24, 0.3, 0.24), 0x334155);
  punishmentIronMask.position.y = 1.295;

  const hatefulGazeSlits = glowMesh(new THREE.BoxGeometry(0.16, 0.04, 0.04), 0xf59e0b, 3.5);
  hatefulGazeSlits.position.set(0, 1.335, 0.12);

  const hereticBrandingIron = enemyMesh(new THREE.CylinderGeometry(0.02, 0.02, 1.25, 4), 0x475569);
  hereticBrandingIron.position.set(0.35, 0.745, 0.15);
  hereticBrandingIron.rotation.x = THREE.MathUtils.degToRad(20);

  group.add(floatingCrimsonCassock, clericalChest, reliquaryCrucifix, punishmentIronMask, hatefulGazeSlits, hereticBrandingIron);
  return group;
}

// Model: Volcanic Lava Salamander (model_enemy_lava_salamander)
// Description: Quadruped reptilian magma lurker with glowing lava dorsal frill and dripping magma throat.
function createLavaSalamander(): THREE.Group {
  const group = new THREE.Group();

  const lowBasaltBody = enemyMesh(new THREE.BoxGeometry(0.45, 0.28, 0.95), 0x090d16);
  lowBasaltBody.position.y = 0.25;

  const clawFL = slab(0.16, 0.08, 0.25, 0x1e293b);   // base sits on y = 0
  clawFL.position.x = -0.3;
  clawFL.position.z = 0.32;
  clawFL.rotation.y = THREE.MathUtils.degToRad(-20);

  const clawFR = slab(0.16, 0.08, 0.25, 0x1e293b);   // base sits on y = 0
  clawFR.position.x = 0.3;
  clawFR.position.z = 0.32;
  clawFR.rotation.y = THREE.MathUtils.degToRad(20);

  const clawBL = slab(0.16, 0.08, 0.25, 0x1e293b);   // base sits on y = 0
  clawBL.position.x = -0.3;
  clawBL.position.z = -0.32;
  clawBL.rotation.y = THREE.MathUtils.degToRad(-20);

  const clawBR = slab(0.16, 0.08, 0.25, 0x1e293b);   // base sits on y = 0
  clawBR.position.x = 0.3;
  clawBR.position.z = -0.32;
  clawBR.rotation.y = THREE.MathUtils.degToRad(20);

  const fireFrillSpines = glowMesh(new THREE.CylinderGeometry(0.45, 0.45, 0.08, 3), 0xf97316, 3.5);
  fireFrillSpines.position.y = 0.52;
  fireFrillSpines.rotation.y = THREE.MathUtils.degToRad(90);

  const flatSalamanderMaw = enemyMesh(new THREE.BoxGeometry(0.38, 0.18, 0.4), 0x090d16);
  flatSalamanderMaw.position.set(0, 0.35, 0.55);

  const burningAmberEyes = glowMesh(new THREE.OctahedronGeometry(0.05, 0), 0xfde047, 3);
  burningAmberEyes.position.set(0, 0.42, 0.62);
  burningAmberEyes.rotation.y = THREE.MathUtils.degToRad(45);

  group.add(lowBasaltBody, clawFL, clawFR, clawBL, clawBR, fireFrillSpines, flatSalamanderMaw, burningAmberEyes);
  return group;
}

// Model: Petrified Root Stalker (model_enemy_root_stalker)
// Description: Tall, spindly wooden horror with needle-thin limbs, wicker ribcage, and weeping tree resin eyes.
function createRootStalker(): THREE.Group {
  const group = new THREE.Group();

  const needleStiltL = enemyMesh(new THREE.CylinderGeometry(0.035, 0.02, 0.95, 4), 0x2a2416);
  needleStiltL.position.set(-0.2, 0.475, 0);
  needleStiltL.rotation.z = THREE.MathUtils.degToRad(-5);

  const needleStiltR = enemyMesh(new THREE.CylinderGeometry(0.035, 0.02, 0.95, 4), 0x2a2416);
  needleStiltR.position.set(0.2, 0.475, 0);
  needleStiltR.rotation.z = THREE.MathUtils.degToRad(5);

  const brierTorso = enemyMesh(new THREE.BoxGeometry(0.28, 0.55, 0.2), 0x3f3319);
  brierTorso.position.y = 1.195;

  const splitLogSkull = enemyMesh(new THREE.CylinderGeometry(0.08, 0.1, 0.38, 5), 0x2a2416);
  splitLogSkull.position.y = 1.645;

  const resinSapEye = glowMesh(new THREE.OctahedronGeometry(0.05, 0), 0xf59e0b, 3.2);
  resinSapEye.position.set(0, 1.675, 0.08);
  resinSapEye.rotation.y = THREE.MathUtils.degToRad(45);

  group.add(needleStiltL, needleStiltR, brierTorso, splitLogSkull, resinSapEye);
  return group;
}

// Model: Coral Reef Abomination (model_enemy_coral_abomination)
// Description: Aquatic chimera encrusted in razor fire coral, spiraling nautilus shell head, and clutching anemone whips.
function createCoralAbomination(): THREE.Group {
  const group = new THREE.Group();

  const brainCoralFoot = slab(0.65, 0.3, 0.65, 0x0369a1);   // base sits on y = 0

  const barnacleMassTorso = enemyMesh(new THREE.BoxGeometry(0.55, 0.6, 0.45), 0x0f766e);
  barnacleMassTorso.position.y = 0.55;

  const fireCoralSpines = enemyMesh(new THREE.ConeGeometry(0.12, 0.45, 4), 0xf43f5e);
  fireCoralSpines.position.set(-0.25, 0.95, -0.1);
  fireCoralSpines.rotation.x = THREE.MathUtils.degToRad(-25);
  fireCoralSpines.rotation.z = THREE.MathUtils.degToRad(-35);

  const nautilusSpiralHead = enemyMesh(new THREE.TorusGeometry(0.25, 0.1, 6, 8), 0xfef08a);
  nautilusSpiralHead.position.set(0, 1.1, 0.05);
  nautilusSpiralHead.rotation.y = THREE.MathUtils.degToRad(90);

  const bioluminescentPupil = glowMesh(new THREE.OctahedronGeometry(0.07, 0), 0x06b6d4, 3.5);
  bioluminescentPupil.position.set(0, 1.1, 0.22);
  bioluminescentPupil.rotation.y = THREE.MathUtils.degToRad(45);

  group.add(brainCoralFoot, barnacleMassTorso, fireCoralSpines, nautilusSpiralHead, bioluminescentPupil);
  return group;
}

// Model: Jungle Harpy Matriarch (model_enemy_harpy_matriarch)
// Description: Vicious bird-woman with razor quetzal feathers, curved raptor talons, and a screaming obsidian beak.
function createHarpyMatriarch(): THREE.Group {
  const group = new THREE.Group();

  const raptorClawL = slab(0.15, 0.08, 0.3, 0xf59e0b);   // base sits on y = 0
  raptorClawL.position.x = -0.18;
  raptorClawL.position.z = 0.05;
  raptorClawL.rotation.y = THREE.MathUtils.degToRad(-10);

  const raptorClawR = slab(0.15, 0.08, 0.3, 0xf59e0b);   // base sits on y = 0
  raptorClawR.position.x = 0.18;
  raptorClawR.position.z = 0.05;
  raptorClawR.rotation.y = THREE.MathUtils.degToRad(10);

  const birdLegs = enemyMesh(new THREE.CylinderGeometry(0.05, 0.04, 0.4, 5), 0xb45309);
  birdLegs.position.y = 0.25;

  const featheredChest = enemyMesh(new THREE.BoxGeometry(0.36, 0.48, 0.28), 0x047857);
  featheredChest.position.y = 0.65;

  const spreadFeatherWingL = enemyMesh(new THREE.CylinderGeometry(0.75, 0.75, 0.04, 3), 0x10b981);
  spreadFeatherWingL.position.set(-0.5, 0.9, 0);
  spreadFeatherWingL.rotation.x = THREE.MathUtils.degToRad(10);
  spreadFeatherWingL.rotation.z = THREE.MathUtils.degToRad(65);

  const spreadFeatherWingR = enemyMesh(new THREE.CylinderGeometry(0.75, 0.75, 0.04, 3), 0x10b981);
  spreadFeatherWingR.position.set(0.5, 0.9, 0);
  spreadFeatherWingR.rotation.x = THREE.MathUtils.degToRad(10);
  spreadFeatherWingR.rotation.z = THREE.MathUtils.degToRad(-65);

  const screamingBeakFace = enemyMesh(new THREE.ConeGeometry(0.14, 0.32, 4), 0x090d16);
  screamingBeakFace.position.set(0, 1.05, 0.12);
  screamingBeakFace.rotation.x = THREE.MathUtils.degToRad(90);
  screamingBeakFace.rotation.y = THREE.MathUtils.degToRad(45);

  const crimsonCrown = enemyMesh(new THREE.CylinderGeometry(0.28, 0.28, 0.04, 3), 0xef4444);
  crimsonCrown.position.y = 1.3;
  crimsonCrown.rotation.z = THREE.MathUtils.degToRad(180);

  group.add(raptorClawL, raptorClawR, birdLegs, featheredChest, spreadFeatherWingL, spreadFeatherWingR, screamingBeakFace, crimsonCrown);
  return group;
}

// Model: Eclipse Shadow Drake (model_enemy_shadow_drake)
// Description: Nocturnal wyvern of midnight obsidian with dual horn crests, sweeping bat wings, and amethyst breath glow.
function createShadowDrake(): THREE.Group {
  const group = new THREE.Group();

  const dragonBody = enemyMesh(new THREE.BoxGeometry(0.42, 0.38, 0.8), 0x090d16);
  dragonBody.position.y = 0.19;

  const rearingNeck = enemyMesh(new THREE.CylinderGeometry(0.14, 0.18, 0.55, 6), 0x090d16);
  rearingNeck.position.set(0, 0.54, 0.25);
  rearingNeck.rotation.x = THREE.MathUtils.degToRad(-25);

  const hornedDrakeSkull = enemyMesh(new THREE.CylinderGeometry(0.22, 0.22, 0.28, 3), 0x1e293b);
  hornedDrakeSkull.position.set(0, 0.84, 0.4);
  hornedDrakeSkull.rotation.x = THREE.MathUtils.degToRad(90);

  const drakeHornL = enemyMesh(new THREE.ConeGeometry(0.05, 0.4, 3), 0x090d16);
  drakeHornL.position.set(-0.15, 1.04, 0.35);
  drakeHornL.rotation.x = THREE.MathUtils.degToRad(-30);
  drakeHornL.rotation.z = THREE.MathUtils.degToRad(-25);

  const drakeHornR = enemyMesh(new THREE.ConeGeometry(0.05, 0.4, 3), 0x090d16);
  drakeHornR.position.set(0.15, 1.04, 0.35);
  drakeHornR.rotation.x = THREE.MathUtils.degToRad(-30);
  drakeHornR.rotation.z = THREE.MathUtils.degToRad(25);

  const massiveVoidWingL = enemyMesh(new THREE.CylinderGeometry(0.9, 0.9, 0.04, 3), 0x312e81);
  massiveVoidWingL.position.set(-0.65, 0.49, 0);
  massiveVoidWingL.rotation.z = THREE.MathUtils.degToRad(70);

  const massiveVoidWingR = enemyMesh(new THREE.CylinderGeometry(0.9, 0.9, 0.04, 3), 0x312e81);
  massiveVoidWingR.position.set(0.65, 0.49, 0);
  massiveVoidWingR.rotation.z = THREE.MathUtils.degToRad(-70);

  const amethystMawFlame = glowMesh(new THREE.OctahedronGeometry(0.08, 0), 0xa855f7, 3.8);
  amethystMawFlame.position.set(0, 0.79, 0.55);
  amethystMawFlame.rotation.y = THREE.MathUtils.degToRad(45);

  group.add(dragonBody, rearingNeck, hornedDrakeSkull, drakeHornL, drakeHornR, massiveVoidWingL, massiveVoidWingR, amethystMawFlame);
  return group;
}

// Model: Bloated Mire Leech Beast (model_enemy_mire_beast)
// Description: Repulsive swollen swamp slug with concentric ringed needle teeth, pulsating blood sac, and slimy ridges.
function createMireBeast(): THREE.Group {
  const group = new THREE.Group();

  const slugBellySlab = slab(0.8, 0.35, 1.1, 0x1e293b);   // base sits on y = 0

  const bloodSwollenBack = enemyMesh(new THREE.SphereGeometry(0.45, 7, 4), 0x7f1d1d);
  bloodSwollenBack.position.set(0, 0.5, -0.1);

  const circularNeedleMaw = glowMesh(new THREE.TorusGeometry(0.28, 0.08, 6, 8), 0xb91c1c, 2.6);
  circularNeedleMaw.position.set(0, 0.35, 0.55);
  circularNeedleMaw.rotation.x = THREE.MathUtils.degToRad(90);

  const acidGullet = glowMesh(new THREE.OctahedronGeometry(0.15, 0), 0xef4444, 3.5);
  acidGullet.position.set(0, 0.35, 0.45);
  acidGullet.rotation.y = THREE.MathUtils.degToRad(45);

  group.add(slugBellySlab, bloodSwollenBack, circularNeedleMaw, acidGullet);
  return group;
}

// Model: Feathered Sun Serpent (model_enemy_sun_serpent)
// Description: Legendary solar dragon rearing upon golden coils with jade winglets and radiant sun crest.
function createSunSerpent(): THREE.Group {
  const group = new THREE.Group();

  const goldCoils = enemyMesh(new THREE.TorusGeometry(0.48, 0.18, 6, 10), 0xb45309);
  goldCoils.position.y = 0.15;
  goldCoils.rotation.x = THREE.MathUtils.degToRad(90);

  const emeraldSpineColumn = enemyMesh(new THREE.CylinderGeometry(0.16, 0.24, 0.9, 7), 0x047857);
  emeraldSpineColumn.position.set(0, 0.67, 0.1);
  emeraldSpineColumn.rotation.x = THREE.MathUtils.degToRad(-15);

  const jadeWingletL = enemyMesh(new THREE.CylinderGeometry(0.45, 0.45, 0.03, 3), 0x10b981);
  jadeWingletL.position.set(-0.3, 0.82, 0.05);
  jadeWingletL.rotation.z = THREE.MathUtils.degToRad(45);

  const jadeWingletR = enemyMesh(new THREE.CylinderGeometry(0.45, 0.45, 0.03, 3), 0x10b981);
  jadeWingletR.position.set(0.3, 0.82, 0.05);
  jadeWingletR.rotation.z = THREE.MathUtils.degToRad(-45);

  const solarDragonSnout = enemyMesh(new THREE.ConeGeometry(0.18, 0.42, 4), 0xf59e0b);
  solarDragonSnout.position.set(0, 1.12, 0.28);
  solarDragonSnout.rotation.x = THREE.MathUtils.degToRad(90);
  solarDragonSnout.rotation.y = THREE.MathUtils.degToRad(45);

  const sunBurstCrest = glowMesh(new THREE.CylinderGeometry(0.38, 0.38, 0.04, 3), 0xef4444, 3.2);
  sunBurstCrest.position.set(0, 1.37, 0.12);
  sunBurstCrest.rotation.x = THREE.MathUtils.degToRad(-35);

  group.add(goldCoils, emeraldSpineColumn, jadeWingletL, jadeWingletR, solarDragonSnout, sunBurstCrest);
  return group;
}

// Model: Blood-Sacrifice High Priest (model_enemy_sacrifice_priest)
// Description: Zealot in towering jaguar skull mitre, wielding a curved gold sacrificial athame and blood basin.
function createSacrificePriest(): THREE.Group {
  const group = new THREE.Group();

  const flowingBloodRobe = enemyMesh(new THREE.CylinderGeometry(0.22, 0.36, 0.75, 7), 0x7f1d1d);
  flowingBloodRobe.position.y = 0.375;

  const gildedTorcChest = enemyMesh(new THREE.BoxGeometry(0.38, 0.44, 0.26), 0xf59e0b);
  gildedTorcChest.position.y = 0.85;

  const sacrificialHeartAmulet = glowMesh(new THREE.OctahedronGeometry(0.08, 0), 0xef4444, 3.4);
  sacrificialHeartAmulet.position.set(0, 0.88, 0.15);
  sacrificialHeartAmulet.rotation.y = THREE.MathUtils.degToRad(45);

  const priestVisage = enemyMesh(new THREE.BoxGeometry(0.22, 0.26, 0.22), 0x5a4a2a);
  priestVisage.position.y = 1.2;

  const jaguarSkullMitre = enemyMesh(new THREE.ConeGeometry(0.2, 0.55, 4), 0xd97706);
  jaguarSkullMitre.position.y = 1.55;
  jaguarSkullMitre.rotation.y = THREE.MathUtils.degToRad(45);

  const obsidianAthame = enemyMesh(new THREE.CylinderGeometry(0.28, 0.28, 0.025, 3), 0x090d16);
  obsidianAthame.position.set(0.35, 0.85, 0.22);
  obsidianAthame.rotation.x = THREE.MathUtils.degToRad(90);
  obsidianAthame.rotation.z = THREE.MathUtils.degToRad(45);

  group.add(flowingBloodRobe, gildedTorcChest, sacrificialHeartAmulet, priestVisage, jaguarSkullMitre, obsidianAthame);
  return group;
}

// Model: Triple-Headed Totem Juggernaut (model_enemy_totem_juggernaut)
// Description: Imposing wooden colossus carved with three vertically stacked grimacing faces that spew spectral sparks.
function createTotemJuggernaut(): THREE.Group {
  const group = new THREE.Group();

  const carvedFootBase = slab(0.65, 0.2, 0.65, 0x2a2416);   // base sits on y = 0

  const lowestTotemFace = enemyMesh(new THREE.BoxGeometry(0.52, 0.45, 0.45), 0x3f3319);
  lowestTotemFace.position.y = 0.45;

  const eyeTier1 = glowMesh(new THREE.OctahedronGeometry(0.06, 0), 0xef4444, 3);
  eyeTier1.position.set(0, 0.48, 0.24);
  eyeTier1.rotation.y = THREE.MathUtils.degToRad(45);

  const midTotemFace = enemyMesh(new THREE.BoxGeometry(0.46, 0.45, 0.42), 0x5a4a2a);
  midTotemFace.position.y = 0.9;

  const eyeTier2 = glowMesh(new THREE.OctahedronGeometry(0.06, 0), 0xf59e0b, 3);
  eyeTier2.position.set(0, 0.92, 0.22);
  eyeTier2.rotation.y = THREE.MathUtils.degToRad(45);

  const topTotemFace = enemyMesh(new THREE.BoxGeometry(0.4, 0.45, 0.38), 0x6e4720);
  topTotemFace.position.y = 1.35;

  const eyeTier3 = glowMesh(new THREE.OctahedronGeometry(0.06, 0), 0x06b6d4, 3.5);
  eyeTier3.position.set(0, 1.38, 0.2);
  eyeTier3.rotation.y = THREE.MathUtils.degToRad(45);

  const grandTotemPlumes = enemyMesh(new THREE.CylinderGeometry(0.45, 0.45, 0.05, 3), 0xdc2626);
  grandTotemPlumes.position.y = 1.75;
  grandTotemPlumes.rotation.z = THREE.MathUtils.degToRad(180);

  group.add(carvedFootBase, lowestTotemFace, eyeTier1, midTotemFace, eyeTier2, topTotemFace, eyeTier3, grandTotemPlumes);
  return group;
}

// Model: Volcanic Basalt Centurion (model_enemy_obsidian_centurion)
// Description: Heavy armored Roman-Mayan fusion legionnaire with basalt scutum tower shield and glowing magma pilum spear.
function createObsidianCenturion(): THREE.Group {
  const group = new THREE.Group();

  const heavyGreaves = enemyMesh(new THREE.BoxGeometry(0.34, 0.46, 0.24), 0x0f172a);
  heavyGreaves.position.y = 0.23;

  const segmentedLoricaChest = enemyMesh(new THREE.BoxGeometry(0.46, 0.52, 0.32), 0x1e293b);
  segmentedLoricaChest.position.y = 0.72;

  const basaltTowerShield = enemyMesh(new THREE.BoxGeometry(0.42, 0.95, 0.08), 0x090d16);
  basaltTowerShield.position.set(-0.38, 0.7, 0.2);
  basaltTowerShield.rotation.y = THREE.MathUtils.degToRad(20);

  const magmaShieldBoss = glowMesh(new THREE.OctahedronGeometry(0.1, 0), 0xf97316, 3.2);
  magmaShieldBoss.position.set(-0.35, 0.7, 0.26);
  magmaShieldBoss.rotation.y = THREE.MathUtils.degToRad(45);

  const obsidianPilumSpear = enemyMesh(new THREE.CylinderGeometry(0.02, 0.02, 1.5, 5), 0xcbd5e1);
  obsidianPilumSpear.position.set(0.38, 0.85, 0.15);
  obsidianPilumSpear.rotation.x = THREE.MathUtils.degToRad(15);
  obsidianPilumSpear.rotation.z = THREE.MathUtils.degToRad(-5);

  const crestedGaleaHelmet = enemyMesh(new THREE.ConeGeometry(0.2, 0.35, 4), 0x1e293b);
  crestedGaleaHelmet.position.y = 1.2;
  crestedGaleaHelmet.rotation.y = THREE.MathUtils.degToRad(45);

  const crimsonHorsehairPlume = enemyMesh(new THREE.BoxGeometry(0.06, 0.25, 0.35), 0xdc2626);
  crimsonHorsehairPlume.position.y = 1.45;

  group.add(heavyGreaves, segmentedLoricaChest, basaltTowerShield, magmaShieldBoss, obsidianPilumSpear, crestedGaleaHelmet, crimsonHorsehairPlume);
  return group;
}

// Model: Cenote Abyssal Kraken (model_enemy_abyssal_kraken)
// Description: Horrifying deep-cave cephalopod biped with squid mantle head, glowing bioluminescent suckers, and writhing tentacle beard.
function createAbyssalKraken(): THREE.Group {
  const group = new THREE.Group();

  const aquaticMuscledLegs = enemyMesh(new THREE.BoxGeometry(0.35, 0.46, 0.26), 0x0f766e);
  aquaticMuscledLegs.position.y = 0.23;

  const deepSeaTorso = enemyMesh(new THREE.CylinderGeometry(0.2, 0.24, 0.58, 7), 0x042f2e);
  deepSeaTorso.position.y = 0.72;

  const squidMantleCrown = enemyMesh(new THREE.ConeGeometry(0.24, 0.65, 6), 0x0f766e);
  squidMantleCrown.position.y = 1.45;

  const beardTentacleL = enemyMesh(new THREE.ConeGeometry(0.04, 0.45, 4), 0x14b8a6);
  beardTentacleL.position.set(-0.12, 0.95, 0.2);
  beardTentacleL.rotation.x = THREE.MathUtils.degToRad(30);
  beardTentacleL.rotation.z = THREE.MathUtils.degToRad(-15);

  const beardTentacleR = enemyMesh(new THREE.ConeGeometry(0.04, 0.45, 4), 0x14b8a6);
  beardTentacleR.position.set(0.12, 0.95, 0.2);
  beardTentacleR.rotation.x = THREE.MathUtils.degToRad(30);
  beardTentacleR.rotation.z = THREE.MathUtils.degToRad(15);

  const beardTentacleCenter = enemyMesh(new THREE.ConeGeometry(0.045, 0.5, 4), 0x14b8a6);
  beardTentacleCenter.position.set(0, 0.9, 0.22);
  beardTentacleCenter.rotation.x = THREE.MathUtils.degToRad(45);

  const abyssalEyeL = glowMesh(new THREE.OctahedronGeometry(0.06, 0), 0x06b6d4, 3.5);
  abyssalEyeL.position.set(-0.12, 1.2, 0.16);

  const abyssalEyeR = glowMesh(new THREE.OctahedronGeometry(0.06, 0), 0x06b6d4, 3.5);
  abyssalEyeR.position.set(0.12, 1.2, 0.16);

  group.add(aquaticMuscledLegs, deepSeaTorso, squidMantleCrown, beardTentacleL, beardTentacleR, beardTentacleCenter, abyssalEyeL, abyssalEyeR);
  return group;
}

// Model: Ah Puch, The Obsidian Dreadlord (model_enemy_ah_puch_dreadlord)
// Description: Colossal Mayan underworld death-sovereign in jade-inlaid obsidian armor, rotating crown ring, weeping soul scythe, and a pulsing necrotic ribcage furnace.
function createAhPuchDreadlord(): THREE.Group {
  const group = new THREE.Group();

  const greaveLeft = slab(0.22, 0.12, 0.32, 0x090d16);   // base sits on y = 0
  greaveLeft.position.x = -0.24;
  greaveLeft.position.z = 0.05;
  greaveLeft.rotation.y = THREE.MathUtils.degToRad(-10);

  const greaveRight = slab(0.22, 0.12, 0.32, 0x090d16);   // base sits on y = 0
  greaveRight.position.x = 0.24;
  greaveRight.position.z = 0.05;
  greaveRight.rotation.y = THREE.MathUtils.degToRad(10);

  const platedShinL = enemyMesh(new THREE.CylinderGeometry(0.09, 0.08, 0.5, 6), 0x1e293b);
  platedShinL.position.set(-0.24, 0.32, 0);
  platedShinL.rotation.z = THREE.MathUtils.degToRad(-4);

  const platedShinR = enemyMesh(new THREE.CylinderGeometry(0.09, 0.08, 0.5, 6), 0x1e293b);
  platedShinR.position.set(0.24, 0.32, 0);
  platedShinR.rotation.z = THREE.MathUtils.degToRad(4);

  const ornatePelvisBelt = enemyMesh(new THREE.BoxGeometry(0.62, 0.22, 0.36), 0x0f172a);
  ornatePelvisBelt.position.y = 0.68;

  const jadeBuckleEmblem = glowMesh(new THREE.OctahedronGeometry(0.1, 0), 0x10b981, 3.5);
  jadeBuckleEmblem.position.set(0, 0.68, 0.2);
  jadeBuckleEmblem.rotation.y = THREE.MathUtils.degToRad(45);

  const hangingTasselL = enemyMesh(new THREE.ConeGeometry(0.05, 0.38, 4), 0x047857);
  hangingTasselL.position.set(-0.2, 0.45, 0.18);
  hangingTasselL.rotation.x = THREE.MathUtils.degToRad(10);
  hangingTasselL.rotation.z = THREE.MathUtils.degToRad(-10);

  const hangingTasselR = enemyMesh(new THREE.ConeGeometry(0.05, 0.38, 4), 0x047857);
  hangingTasselR.position.set(0.2, 0.45, 0.18);
  hangingTasselR.rotation.x = THREE.MathUtils.degToRad(10);
  hangingTasselR.rotation.z = THREE.MathUtils.degToRad(10);

  const obsidianRibcage = enemyMesh(new THREE.BoxGeometry(0.72, 0.58, 0.42), 0x020617);
  obsidianRibcage.position.y = 1.05;

  const soulFurnaceCore = glowMesh(new THREE.OctahedronGeometry(0.16, 0), 0x10b981, 4.5);
  soulFurnaceCore.position.set(0, 1.05, 0.08);
  soulFurnaceCore.rotation.y = THREE.MathUtils.degToRad(45);

  const hornedPauldronL = enemyMesh(new THREE.CylinderGeometry(0.24, 0.24, 0.28, 3), 0x1e293b);
  hornedPauldronL.position.set(-0.48, 1.35, 0);
  hornedPauldronL.rotation.z = THREE.MathUtils.degToRad(35);

  const hornedPauldronR = enemyMesh(new THREE.CylinderGeometry(0.24, 0.24, 0.28, 3), 0x1e293b);
  hornedPauldronR.position.set(0.48, 1.35, 0);
  hornedPauldronR.rotation.z = THREE.MathUtils.degToRad(-35);

  const carvedDeathMask = enemyMesh(new THREE.BoxGeometry(0.36, 0.42, 0.32), 0x334155);
  carvedDeathMask.position.set(0, 1.45, 0.05);

  const spectralEyeL = glowMesh(new THREE.OctahedronGeometry(0.05, 0), 0xa855f7, 3.5);
  spectralEyeL.position.set(-0.1, 1.5, 0.22);
  spectralEyeL.rotation.y = THREE.MathUtils.degToRad(45);

  const spectralEyeR = glowMesh(new THREE.OctahedronGeometry(0.05, 0), 0xa855f7, 3.5);
  spectralEyeR.position.set(0.1, 1.5, 0.22);
  spectralEyeR.rotation.y = THREE.MathUtils.degToRad(45);

  const floatingCrownHalo = glowMesh(new THREE.TorusGeometry(0.32, 0.04, 6, 16), 0x064e3b, 3);
  floatingCrownHalo.position.y = 1.85;
  floatingCrownHalo.rotation.x = THREE.MathUtils.degToRad(75);

  const scytheShaft = enemyMesh(new THREE.CylinderGeometry(0.03, 0.03, 1.9, 5), 0x090d16);
  scytheShaft.position.set(0.55, 1.05, 0.25);
  scytheShaft.rotation.x = THREE.MathUtils.degToRad(15);
  scytheShaft.rotation.z = THREE.MathUtils.degToRad(-10);

  const weepingScytheBlade = glowMesh(new THREE.CylinderGeometry(0.55, 0.55, 0.06, 3), 0x10b981, 4);
  weepingScytheBlade.position.set(0.72, 1.85, 0.35);
  weepingScytheBlade.rotation.x = THREE.MathUtils.degToRad(30);
  weepingScytheBlade.rotation.y = THREE.MathUtils.degToRad(45);
  weepingScytheBlade.rotation.z = THREE.MathUtils.degToRad(-120);

  group.add(greaveLeft, greaveRight, platedShinL, platedShinR, ornatePelvisBelt, jadeBuckleEmblem, hangingTasselL, hangingTasselR, obsidianRibcage, soulFurnaceCore, hornedPauldronL, hornedPauldronR, carvedDeathMask, spectralEyeL, spectralEyeR, floatingCrownHalo, scytheShaft, weepingScytheBlade);
  return group;
}

// Model: Kukulkan, Feathered Eclipse Dragon (model_enemy_feathered_eclipse_serpent)
// Description: Divine serpentine dragon consumed by black-sun solar eclipse fire. Massive flapping quetzal wings, coiled serpentine tiers, and an ominous floating eclipse corona orb.
function createFeatheredEclipseSerpent(): THREE.Group {
  const group = new THREE.Group();

  const lowestCoilRing = enemyMesh(new THREE.TorusGeometry(0.65, 0.18, 8, 16), 0x064e3b);
  lowestCoilRing.position.y = 0.18;
  lowestCoilRing.rotation.x = THREE.MathUtils.degToRad(90);

  const midAscendingCoil = enemyMesh(new THREE.CylinderGeometry(0.45, 0.55, 0.55, 8), 0x047857);
  midAscendingCoil.position.set(0, 0.55, -0.05);
  midAscendingCoil.rotation.x = THREE.MathUtils.degToRad(10);

  const uprightSerpentChest = enemyMesh(new THREE.CylinderGeometry(0.32, 0.42, 0.65, 8), 0x0f172a);
  uprightSerpentChest.position.set(0, 1.1, 0.08);
  uprightSerpentChest.rotation.x = THREE.MathUtils.degToRad(-15);

  const goldenVentralPlates = mesh(new THREE.BoxGeometry(0.35, 0.6, 0.08), 0xeab308);
  goldenVentralPlates.position.set(0, 1.12, 0.32);
  goldenVentralPlates.rotation.x = THREE.MathUtils.degToRad(-15);

  const featheredNeck = enemyMesh(new THREE.CylinderGeometry(0.22, 0.3, 0.45, 7), 0x047857);
  featheredNeck.position.set(0, 1.55, 0.05);
  featheredNeck.rotation.x = THREE.MathUtils.degToRad(10);

  const fangedDragonSkull = enemyMesh(new THREE.BoxGeometry(0.4, 0.32, 0.55), 0x022c22);
  fangedDragonSkull.position.set(0, 1.85, 0.2);
  fangedDragonSkull.rotation.x = THREE.MathUtils.degToRad(10);

  const emeraldSnoutHorn = enemyMesh(new THREE.ConeGeometry(0.12, 0.38, 4), 0x10b981);
  emeraldSnoutHorn.position.set(0, 2.1, 0.38);
  emeraldSnoutHorn.rotation.x = THREE.MathUtils.degToRad(45);

  const eclipseEyeL = glowMesh(new THREE.OctahedronGeometry(0.07, 0), 0xf59e0b, 4);
  eclipseEyeL.position.set(-0.18, 1.9, 0.3);

  const eclipseEyeR = glowMesh(new THREE.OctahedronGeometry(0.07, 0), 0xf59e0b, 4);
  eclipseEyeR.position.set(0.18, 1.9, 0.3);

  const quetzalWingLeft = enemyMesh(new THREE.CylinderGeometry(0.95, 0.95, 0.08, 3), 0x059669);
  quetzalWingLeft.position.set(-0.75, 1.55, -0.1);
  quetzalWingLeft.rotation.x = THREE.MathUtils.degToRad(20);
  quetzalWingLeft.rotation.y = THREE.MathUtils.degToRad(-35);
  quetzalWingLeft.rotation.z = THREE.MathUtils.degToRad(140);

  const quetzalWingRight = enemyMesh(new THREE.CylinderGeometry(0.95, 0.95, 0.08, 3), 0x059669);
  quetzalWingRight.position.set(0.75, 1.55, -0.1);
  quetzalWingRight.rotation.x = THREE.MathUtils.degToRad(20);
  quetzalWingRight.rotation.y = THREE.MathUtils.degToRad(35);
  quetzalWingRight.rotation.z = THREE.MathUtils.degToRad(-140);

  const floatingEclipseCorona = glowMesh(new THREE.OctahedronGeometry(0.22, 0), 0xf97316, 5);
  floatingEclipseCorona.position.set(0, 2.45, 0.2);
  floatingEclipseCorona.rotation.y = THREE.MathUtils.degToRad(45);

  const trailingPlumeTail = enemyMesh(new THREE.CylinderGeometry(0.55, 0.55, 0.06, 3), 0x047857);
  trailingPlumeTail.position.set(0, 0.35, -0.7);
  trailingPlumeTail.rotation.x = THREE.MathUtils.degToRad(-140);

  group.add(lowestCoilRing, midAscendingCoil, uprightSerpentChest, goldenVentralPlates, featheredNeck, fangedDragonSkull, emeraldSnoutHorn, eclipseEyeL, eclipseEyeR, quetzalWingLeft, quetzalWingRight, floatingEclipseCorona, trailingPlumeTail);
  return group;
}

// Model: Gorgon of the Searing Cenote (model_enemy_searing_cenote_gorgon)
// Description: Six-armed serpentine naga empress from subterranean volcanic cenotes with writhing coral vipers crown, twin obsidian sickles, and floating sulfur urn.
function createSearingCenoteGorgon(): THREE.Group {
  const group = new THREE.Group();

  const coiledNagaTail = enemyMesh(new THREE.CylinderGeometry(0.45, 0.6, 0.45, 8), 0x0f766e);
  coiledNagaTail.position.y = 0.225;

  const ventralTailRidge = enemyMesh(new THREE.CylinderGeometry(0.35, 0.35, 0.3, 3), 0x14b8a6);
  ventralTailRidge.position.set(0, 0.255, 0.45);
  ventralTailRidge.rotation.x = THREE.MathUtils.degToRad(90);

  const carapaceTorso = enemyMesh(new THREE.CylinderGeometry(0.24, 0.32, 0.65, 7), 0x134e4a);
  carapaceTorso.position.y = 0.725;

  const upperArmL = enemyMesh(new THREE.CylinderGeometry(0.045, 0.045, 0.45, 5), 0x0d9488);
  upperArmL.position.set(-0.36, 0.955, 0.08);
  upperArmL.rotation.x = THREE.MathUtils.degToRad(45);
  upperArmL.rotation.z = THREE.MathUtils.degToRad(35);

  const upperArmR = enemyMesh(new THREE.CylinderGeometry(0.045, 0.045, 0.45, 5), 0x0d9488);
  upperArmR.position.set(0.36, 0.955, 0.08);
  upperArmR.rotation.x = THREE.MathUtils.degToRad(45);
  upperArmR.rotation.z = THREE.MathUtils.degToRad(-35);

  const midArmL = enemyMesh(new THREE.CylinderGeometry(0.04, 0.04, 0.4, 5), 0x0f766e);
  midArmL.position.set(-0.34, 0.755, 0.12);
  midArmL.rotation.x = THREE.MathUtils.degToRad(10);
  midArmL.rotation.z = THREE.MathUtils.degToRad(50);

  const midArmR = enemyMesh(new THREE.CylinderGeometry(0.04, 0.04, 0.4, 5), 0x0f766e);
  midArmR.position.set(0.34, 0.755, 0.12);
  midArmR.rotation.x = THREE.MathUtils.degToRad(10);
  midArmR.rotation.z = THREE.MathUtils.degToRad(-50);

  const obsidianSickleL = enemyMesh(new THREE.CylinderGeometry(0.35, 0.35, 0.04, 3), 0x020617);
  obsidianSickleL.position.set(-0.52, 0.855, 0.32);
  obsidianSickleL.rotation.y = THREE.MathUtils.degToRad(60);
  obsidianSickleL.rotation.z = THREE.MathUtils.degToRad(-45);

  const obsidianSickleR = enemyMesh(new THREE.CylinderGeometry(0.35, 0.35, 0.04, 3), 0x020617);
  obsidianSickleR.position.set(0.52, 0.855, 0.32);
  obsidianSickleR.rotation.y = THREE.MathUtils.degToRad(-60);
  obsidianSickleR.rotation.z = THREE.MathUtils.degToRad(45);

  const gorgonCrownHead = enemyMesh(new THREE.BoxGeometry(0.28, 0.35, 0.3), 0x115e59);
  gorgonCrownHead.position.y = 1.255;

  const writhingCoralTentacles = enemyMesh(new THREE.ConeGeometry(0.28, 0.48, 5), 0x059669);
  writhingCoralTentacles.position.set(0, 1.555, -0.05);
  writhingCoralTentacles.rotation.x = THREE.MathUtils.degToRad(-15);

  const pulsingVenomCore = glowMesh(new THREE.OctahedronGeometry(0.12, 0), 0x06b6d4, 4);
  pulsingVenomCore.position.set(0, 0.785, 0.18);
  pulsingVenomCore.rotation.y = THREE.MathUtils.degToRad(45);

  const floatingSulfurUrn = glowMesh(new THREE.OctahedronGeometry(0.15, 0), 0xeab308, 3.5);
  floatingSulfurUrn.position.set(0, 1.255, 0.35);
  floatingSulfurUrn.rotation.y = THREE.MathUtils.degToRad(45);

  group.add(coiledNagaTail, ventralTailRidge, carapaceTorso, upperArmL, upperArmR, midArmL, midArmR, obsidianSickleL, obsidianSickleR, gorgonCrownHead, writhingCoralTentacles, pulsingVenomCore, floatingSulfurUrn);
  return group;
}

// Model: Volcanic Balor Juggernaut (model_enemy_volcanic_balor_juggernaut)
// Description: Titanic quadruped basalt siege brute with living magma plate carapace, roaring furnace heart, colossal spiked hammer arm, and hanging cinder cages.
function createVolcanicBalorJuggernaut(): THREE.Group {
  const group = new THREE.Group();

  const pillarLegFL = enemyMesh(new THREE.CylinderGeometry(0.16, 0.18, 0.65, 6), 0x1c1917);
  pillarLegFL.position.set(-0.42, 0.325, 0.35);
  pillarLegFL.rotation.x = THREE.MathUtils.degToRad(5);
  pillarLegFL.rotation.z = THREE.MathUtils.degToRad(-5);

  const pillarLegFR = enemyMesh(new THREE.CylinderGeometry(0.16, 0.18, 0.65, 6), 0x1c1917);
  pillarLegFR.position.set(0.42, 0.325, 0.35);
  pillarLegFR.rotation.x = THREE.MathUtils.degToRad(5);
  pillarLegFR.rotation.z = THREE.MathUtils.degToRad(5);

  const pillarLegBL = enemyMesh(new THREE.CylinderGeometry(0.16, 0.18, 0.65, 6), 0x1c1917);
  pillarLegBL.position.set(-0.42, 0.325, -0.35);
  pillarLegBL.rotation.x = THREE.MathUtils.degToRad(-5);
  pillarLegBL.rotation.z = THREE.MathUtils.degToRad(-5);

  const pillarLegBR = enemyMesh(new THREE.CylinderGeometry(0.16, 0.18, 0.65, 6), 0x1c1917);
  pillarLegBR.position.set(0.42, 0.325, -0.35);
  pillarLegBR.rotation.x = THREE.MathUtils.degToRad(-5);
  pillarLegBR.rotation.z = THREE.MathUtils.degToRad(5);

  const tectonicBasaltBody = enemyMesh(new THREE.BoxGeometry(0.95, 0.6, 1.1), 0x292524);
  tectonicBasaltBody.position.y = 0.805;

  const blazingMagmaCore = glowMesh(new THREE.OctahedronGeometry(0.22, 0), 0xef4444, 5);
  blazingMagmaCore.position.set(0, 0.825, 0.52);
  blazingMagmaCore.rotation.y = THREE.MathUtils.degToRad(45);

  const crushingHammerArm = enemyMesh(new THREE.BoxGeometry(0.35, 0.55, 0.55), 0x0c0a09);
  crushingHammerArm.position.set(0.75, 0.655, 0.4);
  crushingHammerArm.rotation.x = THREE.MathUtils.degToRad(20);

  const magmaHammerSpike = glowMesh(new THREE.ConeGeometry(0.14, 0.32, 4), 0xf97316, 3.5);
  magmaHammerSpike.position.set(0.75, 0.655, 0.75);
  magmaHammerSpike.rotation.x = THREE.MathUtils.degToRad(90);

  const hornedDemonSkull = enemyMesh(new THREE.BoxGeometry(0.45, 0.4, 0.5), 0x1c1917);
  hornedDemonSkull.position.set(0, 1.155, 0.5);
  hornedDemonSkull.rotation.x = THREE.MathUtils.degToRad(10);

  const basaltHornL = enemyMesh(new THREE.ConeGeometry(0.1, 0.5, 4), 0x44403c);
  basaltHornL.position.set(-0.28, 1.455, 0.4);
  basaltHornL.rotation.x = THREE.MathUtils.degToRad(-25);
  basaltHornL.rotation.z = THREE.MathUtils.degToRad(-35);

  const basaltHornR = enemyMesh(new THREE.ConeGeometry(0.1, 0.5, 4), 0x44403c);
  basaltHornR.position.set(0.28, 1.455, 0.4);
  basaltHornR.rotation.x = THREE.MathUtils.degToRad(-25);
  basaltHornR.rotation.z = THREE.MathUtils.degToRad(35);

  const swingingCinderCage = glowMesh(new THREE.BoxGeometry(0.22, 0.35, 0.22), 0xf59e0b, 3.2);
  swingingCinderCage.position.set(-0.65, 0.605, -0.2);

  group.add(pillarLegFL, pillarLegFR, pillarLegBL, pillarLegBR, tectonicBasaltBody, blazingMagmaCore, crushingHammerArm, magmaHammerSpike, hornedDemonSkull, basaltHornL, basaltHornR, swingingCinderCage);
  return group;
}

// Model: Chac-Mool Blood Harbinger (model_enemy_chacmool_blood_harbinger)
// Description: Reanimated stone sacrificial effigy levitating over blood runes. Encircling orbit of severed obsidian skulls, hovering stone hands, and boiling sacrificial basin.
function createChacmoolBloodHarbinger(): THREE.Group {
  const group = new THREE.Group();

  const sacrificialAltarBase = slab(1.1, 0.25, 0.8, 0x334155);   // base sits on y = 0

  const recliningIdolTorso = enemyMesh(new THREE.BoxGeometry(0.6, 0.45, 0.65), 0x475569);
  recliningIdolTorso.position.set(0, 0.33, -0.05);
  recliningIdolTorso.rotation.x = THREE.MathUtils.degToRad(-15);

  const turnedIdolFace = enemyMesh(new THREE.BoxGeometry(0.35, 0.35, 0.35), 0x334155);
  turnedIdolFace.position.set(0, 0.7, -0.2);
  turnedIdolFace.rotation.y = THREE.MathUtils.degToRad(-45);

  const jadeEarspoolL = glowMesh(new THREE.OctahedronGeometry(0.08, 0), 0x10b981, 3);
  jadeEarspoolL.position.set(-0.22, 0.7, -0.2);

  const jadeEarspoolR = glowMesh(new THREE.OctahedronGeometry(0.08, 0), 0x10b981, 3);
  jadeEarspoolR.position.set(0.22, 0.7, -0.2);

  const sacrificialBloodBasin = enemyMesh(new THREE.CylinderGeometry(0.26, 0.18, 0.22, 7), 0x1e293b);
  sacrificialBloodBasin.position.set(0, 0.5, 0.18);

  const pulsingSacrificialCore = glowMesh(new THREE.OctahedronGeometry(0.18, 0), 0xdc2626, 4.5);
  pulsingSacrificialCore.position.set(0, 0.6, 0.18);
  pulsingSacrificialCore.rotation.y = THREE.MathUtils.degToRad(45);

  const hoveringHandL = enemyMesh(new THREE.BoxGeometry(0.15, 0.2, 0.15), 0x64748b);
  hoveringHandL.position.set(-0.48, 0.56, 0.25);
  hoveringHandL.rotation.y = THREE.MathUtils.degToRad(20);

  const hoveringHandR = enemyMesh(new THREE.BoxGeometry(0.15, 0.2, 0.15), 0x64748b);
  hoveringHandR.position.set(0.48, 0.56, 0.25);
  hoveringHandR.rotation.y = THREE.MathUtils.degToRad(-20);

  const orbitingSkullRing = glowMesh(new THREE.TorusGeometry(0.85, 0.06, 6, 16), 0x090d16, 2.8);
  orbitingSkullRing.position.y = 0.73;
  orbitingSkullRing.rotation.x = THREE.MathUtils.degToRad(20);

  group.add(sacrificialAltarBase, recliningIdolTorso, turnedIdolFace, jadeEarspoolL, jadeEarspoolR, sacrificialBloodBasin, pulsingSacrificialCore, hoveringHandL, hoveringHandR, orbitingSkullRing);
  return group;
}

// Model: Camazotz, Blood-King Bat God (model_enemy_camazotz_blood_monarch)
// Description: Ancient mythological vampire bat god with colossal ribbed wings, glowing supersonic throat organ, razor bone claws, and dangling soul lantern.
function createCamazotzBloodMonarch(): THREE.Group {
  const group = new THREE.Group();

  const perchingTalons = enemyMesh(new THREE.BoxGeometry(0.38, 0.14, 0.35), 0x18181b);
  perchingTalons.position.y = 0.07;

  const sinewyBatLegs = enemyMesh(new THREE.CylinderGeometry(0.12, 0.09, 0.45, 6), 0x27272a);
  sinewyBatLegs.position.set(0, 0.35, -0.05);
  sinewyBatLegs.rotation.x = THREE.MathUtils.degToRad(15);

  const muscledVampireTorso = enemyMesh(new THREE.BoxGeometry(0.55, 0.65, 0.38), 0x09090b);
  muscledVampireTorso.position.set(0, 0.85, 0.05);
  muscledVampireTorso.rotation.x = THREE.MathUtils.degToRad(-10);

  const pulsingSonicCore = glowMesh(new THREE.OctahedronGeometry(0.14, 0), 0xef4444, 4.8);
  pulsingSonicCore.position.set(0, 1.1, 0.22);
  pulsingSonicCore.rotation.y = THREE.MathUtils.degToRad(45);

  const leatheryWingL = enemyMesh(new THREE.CylinderGeometry(0.9, 0.9, 0.06, 3), 0x18181b);
  leatheryWingL.position.set(-0.75, 1.05, 0);
  leatheryWingL.rotation.x = THREE.MathUtils.degToRad(10);
  leatheryWingL.rotation.y = THREE.MathUtils.degToRad(-45);
  leatheryWingL.rotation.z = THREE.MathUtils.degToRad(125);

  const leatheryWingR = enemyMesh(new THREE.CylinderGeometry(0.9, 0.9, 0.06, 3), 0x18181b);
  leatheryWingR.position.set(0.75, 1.05, 0);
  leatheryWingR.rotation.x = THREE.MathUtils.degToRad(10);
  leatheryWingR.rotation.y = THREE.MathUtils.degToRad(45);
  leatheryWingR.rotation.z = THREE.MathUtils.degToRad(-125);

  const monstrousBatHead = enemyMesh(new THREE.BoxGeometry(0.36, 0.38, 0.42), 0x27272a);
  monstrousBatHead.position.set(0, 1.42, 0.12);
  monstrousBatHead.rotation.x = THREE.MathUtils.degToRad(5);

  const pointedEarL = enemyMesh(new THREE.ConeGeometry(0.08, 0.42, 3), 0x3f3f46);
  pointedEarL.position.set(-0.18, 1.78, 0.08);
  pointedEarL.rotation.x = THREE.MathUtils.degToRad(15);
  pointedEarL.rotation.z = THREE.MathUtils.degToRad(-25);

  const pointedEarR = enemyMesh(new THREE.ConeGeometry(0.08, 0.42, 3), 0x3f3f46);
  pointedEarR.position.set(0.18, 1.78, 0.08);
  pointedEarR.rotation.x = THREE.MathUtils.degToRad(15);
  pointedEarR.rotation.z = THREE.MathUtils.degToRad(25);

  const vampiricFangL = mesh(new THREE.ConeGeometry(0.03, 0.16, 3), 0xf8fafc);
  vampiricFangL.position.set(-0.08, 1.28, 0.32);
  vampiricFangL.rotation.x = THREE.MathUtils.degToRad(180);

  const vampiricFangR = mesh(new THREE.ConeGeometry(0.03, 0.16, 3), 0xf8fafc);
  vampiricFangR.position.set(0.08, 1.28, 0.32);
  vampiricFangR.rotation.x = THREE.MathUtils.degToRad(180);

  const hangingSoulLantern = glowMesh(new THREE.OctahedronGeometry(0.16, 0), 0x8b5cf6, 3.8);
  hangingSoulLantern.position.set(0, 0.5, 0.28);
  hangingSoulLantern.rotation.y = THREE.MathUtils.degToRad(45);

  group.add(perchingTalons, sinewyBatLegs, muscledVampireTorso, pulsingSonicCore, leatheryWingL, leatheryWingR, monstrousBatHead, pointedEarL, pointedEarR, vampiricFangL, vampiricFangR, hangingSoulLantern);
  return group;
}

// Model: Bioluminescent Deep-Trench Leviathan (model_enemy_deep_trench_leviathan)
// Description: Deep-ocean chitinous chimeric monstrosity with an illuminated anglerfish lure stalk, cyan pulsing organ clusters, and dorsal crystal coral fins.
function createDeepTrenchLeviathan(): THREE.Group {
  const group = new THREE.Group();

  const frontCrabPillars = enemyMesh(new THREE.BoxGeometry(0.9, 0.42, 0.25), 0x042f2e);
  frontCrabPillars.position.set(0, 0.21, 0.35);

  const rearCrabPillars = enemyMesh(new THREE.BoxGeometry(0.9, 0.42, 0.25), 0x042f2e);
  rearCrabPillars.position.set(0, 0.21, -0.35);

  const abyssalChitinTorso = enemyMesh(new THREE.CylinderGeometry(0.42, 0.48, 0.65, 7), 0x134e4a);
  abyssalChitinTorso.position.y = 0.68;
  abyssalChitinTorso.rotation.x = THREE.MathUtils.degToRad(20);

  const bioluminescentNodesL = glowMesh(new THREE.OctahedronGeometry(0.1, 0), 0x06b6d4, 4.2);
  bioluminescentNodesL.position.set(-0.44, 0.72, 0.05);
  bioluminescentNodesL.rotation.y = THREE.MathUtils.degToRad(45);

  const bioluminescentNodesR = glowMesh(new THREE.OctahedronGeometry(0.1, 0), 0x06b6d4, 4.2);
  bioluminescentNodesR.position.set(0.44, 0.72, 0.05);
  bioluminescentNodesR.rotation.y = THREE.MathUtils.degToRad(45);

  const dorsalCoralCrest = glowMesh(new THREE.CylinderGeometry(0.42, 0.42, 0.08, 3), 0x0ea5e9, 3);
  dorsalCoralCrest.position.set(0, 1.15, -0.28);
  dorsalCoralCrest.rotation.x = THREE.MathUtils.degToRad(-45);

  const anglerLeviathanHead = enemyMesh(new THREE.BoxGeometry(0.46, 0.38, 0.52), 0x0f766e);
  anglerLeviathanHead.position.set(0, 0.95, 0.35);
  anglerLeviathanHead.rotation.x = THREE.MathUtils.degToRad(15);

  const lurePeduncleStalk = enemyMesh(new THREE.CylinderGeometry(0.02, 0.03, 0.58, 4), 0x14b8a6);
  lurePeduncleStalk.position.set(0, 1.38, 0.42);
  lurePeduncleStalk.rotation.x = THREE.MathUtils.degToRad(-45);

  const floatingAnglerLure = glowMesh(new THREE.OctahedronGeometry(0.15, 0), 0x22d3ee, 5.5);
  floatingAnglerLure.position.set(0, 1.65, 0.65);
  floatingAnglerLure.rotation.y = THREE.MathUtils.degToRad(45);

  const sideTentacleBladeL = enemyMesh(new THREE.ConeGeometry(0.06, 0.55, 4), 0x0d9488);
  sideTentacleBladeL.position.set(-0.35, 0.5, 0.35);
  sideTentacleBladeL.rotation.x = THREE.MathUtils.degToRad(30);
  sideTentacleBladeL.rotation.z = THREE.MathUtils.degToRad(-35);

  const sideTentacleBladeR = enemyMesh(new THREE.ConeGeometry(0.06, 0.55, 4), 0x0d9488);
  sideTentacleBladeR.position.set(0.35, 0.5, 0.35);
  sideTentacleBladeR.rotation.x = THREE.MathUtils.degToRad(30);
  sideTentacleBladeR.rotation.z = THREE.MathUtils.degToRad(35);

  group.add(frontCrabPillars, rearCrabPillars, abyssalChitinTorso, bioluminescentNodesL, bioluminescentNodesR, dorsalCoralCrest, anglerLeviathanHead, lurePeduncleStalk, floatingAnglerLure, sideTentacleBladeL, sideTentacleBladeR);
  return group;
}

// Model: Tzekel-Kan, Void Sun Archon (model_enemy_tzekel_kan_archon)
// Description: Levitating eclipse high-priest sorcerer shielded by 3 orbiting smoking obsidian mirrors and hovering dark star eclipse sigil.
function createTzekelKanArchon(): THREE.Group {
  const group = new THREE.Group();

  const floatingPriestlyVestments = enemyMesh(new THREE.ConeGeometry(0.4, 0.68, 7), 0x78350f);
  floatingPriestlyVestments.position.y = 0.34;
  floatingPriestlyVestments.rotation.x = THREE.MathUtils.degToRad(180);

  const slenderAdornedTorso = enemyMesh(new THREE.CylinderGeometry(0.18, 0.22, 0.5, 6), 0xb45309);
  slenderAdornedTorso.position.y = 0.87;

  const turquoisePectoralShield = mesh(new THREE.BoxGeometry(0.32, 0.22, 0.06), 0x06b6d4);
  turquoisePectoralShield.position.set(0, 0.9, 0.16);

  const goldenSkullDeathMask = mesh(new THREE.BoxGeometry(0.26, 0.32, 0.26), 0xeab308);
  goldenSkullDeathMask.position.set(0, 1.27, 0.05);

  const voidEyeL = glowMesh(new THREE.OctahedronGeometry(0.04, 0), 0x7c3aed, 4);
  voidEyeL.position.set(-0.08, 1.3, 0.19);
  voidEyeL.rotation.y = THREE.MathUtils.degToRad(45);

  const voidEyeR = glowMesh(new THREE.OctahedronGeometry(0.04, 0), 0x7c3aed, 4);
  voidEyeR.position.set(0.08, 1.3, 0.19);
  voidEyeR.rotation.y = THREE.MathUtils.degToRad(45);

  const toweringQuetzalPlumes = enemyMesh(new THREE.CylinderGeometry(0.6, 0.6, 0.05, 3), 0x059669);
  toweringQuetzalPlumes.position.set(0, 1.74, -0.05);
  toweringQuetzalPlumes.rotation.z = THREE.MathUtils.degToRad(180);

  const floatingDarkStarCore = glowMesh(new THREE.OctahedronGeometry(0.18, 0), 0x9333ea, 5);
  floatingDarkStarCore.position.set(0, 1.07, 0.38);
  floatingDarkStarCore.rotation.y = THREE.MathUtils.degToRad(45);

  const orbitingObsidianMirrors = glowMesh(new THREE.TorusGeometry(0.72, 0.04, 6, 16), 0x090d16, 2.5);
  orbitingObsidianMirrors.position.y = 1.02;
  orbitingObsidianMirrors.rotation.x = THREE.MathUtils.degToRad(15);

  group.add(floatingPriestlyVestments, slenderAdornedTorso, turquoisePectoralShield, goldenSkullDeathMask, voidEyeL, voidEyeR, toweringQuetzalPlumes, floatingDarkStarCore, orbitingObsidianMirrors);
  return group;
}

// Model: The Ancient Jungle Colossus (model_enemy_ancient_jungle_colossus)
// Description: Titanic stepped-pyramid temple animated by primal jungle sorcery. Stone pillar arms, creeping hanging vines, and a giant rotating jade sun gear in its chest.
function createAncientJungleColossus(): THREE.Group {
  const group = new THREE.Group();

  const megalithFootL = slab(0.42, 0.22, 0.52, 0x27272a);   // base sits on y = 0
  megalithFootL.position.x = -0.48;
  megalithFootL.position.z = 0;

  const megalithFootR = slab(0.42, 0.22, 0.52, 0x27272a);   // base sits on y = 0
  megalithFootR.position.x = 0.48;
  megalithFootR.position.z = 0;

  const stonePillarLegL = enemyMesh(new THREE.BoxGeometry(0.35, 0.65, 0.38), 0x3f3f46);
  stonePillarLegL.position.set(-0.48, 0.41, 0);

  const stonePillarLegR = enemyMesh(new THREE.BoxGeometry(0.35, 0.65, 0.38), 0x3f3f46);
  stonePillarLegR.position.set(0.48, 0.41, 0);

  const steppedPyramidTorso = enemyMesh(new THREE.BoxGeometry(1.15, 0.82, 0.8), 0x52525b);
  steppedPyramidTorso.position.y = 1.04;

  const mossOvergrowth = enemyMesh(new THREE.BoxGeometry(1.2, 0.15, 0.85), 0x15803d);
  mossOvergrowth.position.y = 1.44;

  const rotatingJadeSunGear = glowMesh(new THREE.CylinderGeometry(0.28, 0.28, 0.12, 8), 0x10b981, 4);
  rotatingJadeSunGear.position.set(0, 1.04, 0.42);
  rotatingJadeSunGear.rotation.x = THREE.MathUtils.degToRad(90);

  const colossalFistArmL = enemyMesh(new THREE.BoxGeometry(0.32, 0.95, 0.35), 0x3f3f46);
  colossalFistArmL.position.set(-0.85, 0.94, 0.15);
  colossalFistArmL.rotation.x = THREE.MathUtils.degToRad(15);
  colossalFistArmL.rotation.z = THREE.MathUtils.degToRad(5);

  const colossalFistArmR = enemyMesh(new THREE.BoxGeometry(0.32, 0.95, 0.35), 0x3f3f46);
  colossalFistArmR.position.set(0.85, 0.94, 0.15);
  colossalFistArmR.rotation.x = THREE.MathUtils.degToRad(15);
  colossalFistArmR.rotation.z = THREE.MathUtils.degToRad(-5);

  const hangingJungleVinesL = enemyMesh(new THREE.ConeGeometry(0.08, 0.65, 3), 0x166534);
  hangingJungleVinesL.position.set(-0.85, 0.39, 0.25);
  hangingJungleVinesL.rotation.x = THREE.MathUtils.degToRad(10);

  const hangingJungleVinesR = enemyMesh(new THREE.ConeGeometry(0.08, 0.65, 3), 0x166534);
  hangingJungleVinesR.position.set(0.85, 0.39, 0.25);
  hangingJungleVinesR.rotation.x = THREE.MathUtils.degToRad(10);

  const templeShrineHead = enemyMesh(new THREE.BoxGeometry(0.5, 0.45, 0.5), 0x3f3f46);
  templeShrineHead.position.y = 1.67;

  const emeraldEyeGlow = glowMesh(new THREE.BoxGeometry(0.35, 0.06, 0.06), 0x34d399, 4.5);
  emeraldEyeGlow.position.set(0, 1.67, 0.26);

  group.add(megalithFootL, megalithFootR, stonePillarLegL, stonePillarLegR, steppedPyramidTorso, mossOvergrowth, rotatingJadeSunGear, colossalFistArmL, colossalFistArmR, hangingJungleVinesL, hangingJungleVinesR, templeShrineHead, emeraldEyeGlow);
  return group;
}

// Model: Ixchel, The Blood Moon Empress (model_enemy_ixchel_blood_moon_empress)
// Description: Ghostly astral goddess of tidal darkness with a rotating blood-moon crescent halo, floating celestial water serpent familiars, and pulsating astral heart.
function createIxchelBloodMoonEmpress(): THREE.Group {
  const group = new THREE.Group();

  const floatingEtherealShroud = enemyMesh(new THREE.ConeGeometry(0.52, 0.85, 8), 0x1e1b4b);
  floatingEtherealShroud.position.y = 0.55;
  floatingEtherealShroud.rotation.x = THREE.MathUtils.degToRad(180);

  const hangingAstralTassels = enemyMesh(new THREE.ConeGeometry(0.06, 0.5, 4), 0x4338ca);
  hangingAstralTassels.position.set(0, 0.25, 0.3);
  hangingAstralTassels.rotation.x = THREE.MathUtils.degToRad(15);

  const spectralPorcelainTorso = mesh(new THREE.CylinderGeometry(0.18, 0.22, 0.55, 6), 0xe0e7ff);
  spectralPorcelainTorso.position.y = 1.15;

  const pulsingAstralHeart = glowMesh(new THREE.OctahedronGeometry(0.14, 0), 0x8b5cf6, 4.8);
  pulsingAstralHeart.position.set(0, 1.2, 0.14);
  pulsingAstralHeart.rotation.y = THREE.MathUtils.degToRad(45);

  const empressVisage = mesh(new THREE.BoxGeometry(0.24, 0.3, 0.24), 0xe0e7ff);
  empressVisage.position.y = 1.58;

  const cryingSpectralEyes = glowMesh(new THREE.OctahedronGeometry(0.05, 0), 0xdc2626, 4);
  cryingSpectralEyes.position.set(0, 1.6, 0.13);

  const obsidianCrescentTiara = enemyMesh(new THREE.CylinderGeometry(0.32, 0.32, 0.06, 3), 0x090d16);
  obsidianCrescentTiara.position.set(0, 1.82, 0.04);
  obsidianCrescentTiara.rotation.z = THREE.MathUtils.degToRad(180);

  const floatingBloodMoonHalo = glowMesh(new THREE.TorusGeometry(0.55, 0.05, 6, 20), 0xdc2626, 4.2);
  floatingBloodMoonHalo.position.set(0, 1.72, -0.15);
  floatingBloodMoonHalo.rotation.x = THREE.MathUtils.degToRad(75);

  const waterSerpentFamiliarL = glowMesh(new THREE.ConeGeometry(0.08, 0.45, 4), 0x38bdf8, 3.5);
  waterSerpentFamiliarL.position.set(-0.45, 1.4, 0.2);
  waterSerpentFamiliarL.rotation.x = THREE.MathUtils.degToRad(25);
  waterSerpentFamiliarL.rotation.z = THREE.MathUtils.degToRad(-35);

  const waterSerpentFamiliarR = glowMesh(new THREE.ConeGeometry(0.08, 0.45, 4), 0x38bdf8, 3.5);
  waterSerpentFamiliarR.position.set(0.45, 1.4, 0.2);
  waterSerpentFamiliarR.rotation.x = THREE.MathUtils.degToRad(25);
  waterSerpentFamiliarR.rotation.z = THREE.MathUtils.degToRad(35);

  group.add(floatingEtherealShroud, hangingAstralTassels, spectralPorcelainTorso, pulsingAstralHeart, empressVisage, cryingSpectralEyes, obsidianCrescentTiara, floatingBloodMoonHalo, waterSerpentFamiliarL, waterSerpentFamiliarR);
  return group;
}

// Model: Sun Step Pyramid (model_temple_step_pyramid)
// Description: Stepped sandstone ziggurat crowned with an obsidian ritual altar stone.
function createTempleStepPyramid(): THREE.Group {
  const group = new THREE.Group();

  const tier1Base = slab(1.8, 0.25, 1.8, 0x78716c);   // base sits on y = 0

  const tier2 = mesh(new THREE.BoxGeometry(1.4, 0.25, 1.4), 0x57534e);
  tier2.position.y = 0.375;

  const tier3 = mesh(new THREE.BoxGeometry(1, 0.25, 1), 0x78716c);
  tier3.position.y = 0.625;

  const apexAltar = mesh(new THREE.BoxGeometry(0.55, 0.2, 0.55), 0x0f172a);
  apexAltar.position.y = 0.85;

  const sunFire = glowMesh(new THREE.OctahedronGeometry(0.12, 0), 0xf59e0b, 2.8);
  sunFire.position.y = 1.02;
  sunFire.rotation.y = THREE.MathUtils.degToRad(45);

  group.add(tier1Base, tier2, tier3, apexAltar, sunFire);
  return group;
}

// Model: Sacrificial Blood Altar (model_altar_sacrificial_sun)
// Description: Ancient blood-grooved granite slab with sacrificial braziers and golden sun medallion.
function createAltarSacrificialSun(): THREE.Group {
  const group = new THREE.Group();

  const granitePlinth = slab(1.2, 0.2, 0.8, 0x1e293b);   // base sits on y = 0

  const legLeft = mesh(new THREE.BoxGeometry(0.25, 0.45, 0.6), 0x334155);
  legLeft.position.set(-0.4, 0.425, 0);

  const legRight = mesh(new THREE.BoxGeometry(0.25, 0.45, 0.6), 0x334155);
  legRight.position.set(0.4, 0.425, 0);

  const bloodTable = mesh(new THREE.BoxGeometry(1.3, 0.14, 0.85), 0x475569);
  bloodTable.position.y = 0.72;

  const bloodBasin = glowMesh(new THREE.BoxGeometry(0.4, 0.05, 0.4), 0xdc2626, 1.6);
  bloodBasin.position.y = 0.81;

  group.add(granitePlinth, legLeft, legRight, bloodTable, bloodBasin);
  return group;
}

// Model: Tiki Jungle Palisade Gate (model_prop_tiki_gate)
// Description: Fortified wooden palisade entryway topped with carved tribal war masks.
function createPropTikiGate(): THREE.Group {
  const group = new THREE.Group();

  const postLeft = mesh(new THREE.CylinderGeometry(0.14, 0.16, 1.8, 7), 0x3f3319);
  postLeft.position.set(-0.65, 0.9, 0);

  const postRight = mesh(new THREE.CylinderGeometry(0.14, 0.16, 1.8, 7), 0x3f3319);
  postRight.position.set(0.65, 0.9, 0);

  const lintelBeam = mesh(new THREE.BoxGeometry(1.6, 0.22, 0.25), 0x2a2416);
  lintelBeam.position.y = 1.7;

  const lintelMask = mesh(new THREE.BoxGeometry(0.45, 0.4, 0.18), 0x5a4a2a);
  lintelMask.position.set(0, 1.95, 0.08);

  const wardEye = glowMesh(new THREE.OctahedronGeometry(0.065, 0), 0xef4444, 2.2);
  wardEye.position.set(0, 1.98, 0.19);
  wardEye.rotation.y = THREE.MathUtils.degToRad(45);

  group.add(postLeft, postRight, lintelBeam, lintelMask, wardEye);
  return group;
}

// Model: Sacrificial Iron Brazier (model_prop_brazier_hellfire)
// Description: Forged iron fire cauldron containing sacred coals that burn with eternal brimstone.
function createPropBrazierHellfire(): THREE.Group {
  const group = new THREE.Group();

  const tripodBase = slab(0.55, 0.15, 0.55, 0x1c1917);   // base sits on y = 0

  const stem = mesh(new THREE.CylinderGeometry(0.1, 0.12, 0.6, 6), 0x334155);
  stem.position.y = 0.45;

  const fireBowl = mesh(new THREE.ConeGeometry(0.4, 0.35, 7), 0x1c1917);
  fireBowl.position.y = 0.9;
  fireBowl.rotation.x = THREE.MathUtils.degToRad(180);

  const brimstoneFire = glowMesh(new THREE.OctahedronGeometry(0.18, 0), 0xf97316, 3.2);
  brimstoneFire.position.y = 1.12;
  brimstoneFire.rotation.y = THREE.MathUtils.degToRad(45);
  brimstoneFire.rotation.z = THREE.MathUtils.degToRad(10);

  group.add(tripodBase, stem, fireBowl, brimstoneFire);
  return group;
}

// Model: Runic Obsidian Obelisk (model_prop_obelisk_obsidian)
// Description: Faceted volcanic glass spire engraved with glowing cyan astrological glyphs.
function createPropObeliskObsidian(): THREE.Group {
  const group = new THREE.Group();

  const plinth = slab(0.8, 0.25, 0.8, 0x090d16);   // base sits on y = 0

  const taperedShaft = mesh(new THREE.CylinderGeometry(0.18, 0.28, 1.8, 4), 0x0f172a);
  taperedShaft.position.y = 1.15;
  taperedShaft.rotation.y = THREE.MathUtils.degToRad(45);

  const pyramidionApex = glowMesh(new THREE.ConeGeometry(0.25, 0.45, 4), 0x06b6d4, 2.4);
  pyramidionApex.position.y = 2.25;
  pyramidionApex.rotation.y = THREE.MathUtils.degToRad(45);

  group.add(plinth, taperedShaft, pyramidionApex);
  return group;
}

// Model: Cannibal Skull Trophy Pike (model_prop_skull_pike)
// Description: Sharpened bamboo stake impaling human skull trophies to mark forbidden borders.
function createPropSkullPike(): THREE.Group {
  const group = new THREE.Group();

  const bambooPike = mesh(new THREE.CylinderGeometry(0.04, 0.05, 1.8, 6), 0x8a7758);
  bambooPike.position.y = 0.9;
  bambooPike.rotation.z = THREE.MathUtils.degToRad(3);

  const lowerSkull = mesh(new THREE.BoxGeometry(0.2, 0.24, 0.2), 0xd4c7b0);
  lowerSkull.position.set(0, 1.25, 0.04);
  lowerSkull.rotation.y = THREE.MathUtils.degToRad(15);

  const topSkull = mesh(new THREE.BoxGeometry(0.2, 0.24, 0.2), 0xcbd5e1);
  topSkull.position.set(0, 1.6, 0.04);
  topSkull.rotation.y = THREE.MathUtils.degToRad(-10);

  const featherTie = mesh(new THREE.CylinderGeometry(0.18, 0.18, 0.04, 3), 0xef4444);
  featherTie.position.set(0, 1.75, 0.1);
  featherTie.rotation.x = THREE.MathUtils.degToRad(45);

  group.add(bambooPike, lowerSkull, topSkull, featherTie);
  return group;
}

// Model: Punji Stake Pit Trap (model_prop_bamboo_trap_pit)
// Description: Concealed pit lined with needle-sharp fire-hardened bamboo stakes.
function createPropBambooTrapPit(): THREE.Group {
  const group = new THREE.Group();

  const pitFrame = slab(1.1, 0.08, 1.1, 0x3f3319);   // base sits on y = 0

  const punjiStake1 = mesh(new THREE.ConeGeometry(0.04, 0.35, 4), 0x5a4a2a);
  punjiStake1.position.set(-0.25, 0.2, -0.25);

  const punjiStake2 = mesh(new THREE.ConeGeometry(0.04, 0.35, 4), 0x5a4a2a);
  punjiStake2.position.set(0.25, 0.2, -0.25);

  const punjiStake3 = mesh(new THREE.ConeGeometry(0.04, 0.35, 4), 0x5a4a2a);
  punjiStake3.position.set(-0.25, 0.2, 0.25);

  const punjiStake4 = mesh(new THREE.ConeGeometry(0.04, 0.35, 4), 0x5a4a2a);
  punjiStake4.position.set(0.25, 0.2, 0.25);

  const centerPunji = mesh(new THREE.ConeGeometry(0.05, 0.42, 4), 0x2a2416);
  centerPunji.position.y = 0.24;

  group.add(pitFrame, punjiStake1, punjiStake2, punjiStake3, punjiStake4, centerPunji);
  return group;
}

// Model: Cursed Conquistador Treasure Chest (model_prop_pirate_chest_cursed)
// Description: Iron-banded treasure coffer radiating an unholy ghostly green luminescence.
function createPropPirateChestCursed(): THREE.Group {
  const group = new THREE.Group();

  const chestSlab = slab(0.85, 0.42, 0.55, 0x2a2416);   // base sits on y = 0

  const archedLid = mesh(new THREE.BoxGeometry(0.88, 0.2, 0.58), 0x3f3319);
  archedLid.position.y = 0.52;

  const ironBandLeft = mesh(new THREE.BoxGeometry(0.06, 0.62, 0.6), 0x1e293b);
  ironBandLeft.position.set(-0.25, 0.31, 0);

  const ironBandRight = mesh(new THREE.BoxGeometry(0.06, 0.62, 0.6), 0x1e293b);
  ironBandRight.position.set(0.25, 0.31, 0);

  const cursedRuneLock = glowMesh(new THREE.OctahedronGeometry(0.08, 0), 0x10b981, 2.8);
  cursedRuneLock.position.set(0, 0.42, 0.3);
  cursedRuneLock.rotation.y = THREE.MathUtils.degToRad(45);

  group.add(chestSlab, archedLid, ironBandLeft, ironBandRight, cursedRuneLock);
  return group;
}

// Model: Jade Serpent Shrine (model_shrine_jade_totem)
// Description: Sacred prayer alcove housing a coiled jade serpent carving that drips venom.
function createShrineJadeTotem(): THREE.Group {
  const group = new THREE.Group();

  const plinth = slab(0.9, 0.3, 0.75, 0x1e293b);   // base sits on y = 0

  const sanctuaryWall = mesh(new THREE.BoxGeometry(0.8, 1.1, 0.18), 0x334155);
  sanctuaryWall.position.set(0, 0.85, -0.25);

  const roofSlab = mesh(new THREE.BoxGeometry(0.95, 0.12, 0.65), 0x1e293b);
  roofSlab.position.y = 1.45;

  const jadeSerpent = glowMesh(new THREE.CylinderGeometry(0.12, 0.16, 0.65, 6), 0x10b981, 1.8);
  jadeSerpent.position.set(0, 0.625, 0.05);

  group.add(plinth, sanctuaryWall, roofSlab, jadeSerpent);
  return group;
}

// Model: Gilded Sun Calendar Disc (model_prop_mayan_calendar)
// Description: Gigantic stone astronomical disk inscribed with solar cycles and apocalypse dates.
function createPropMayanCalendar(): THREE.Group {
  const group = new THREE.Group();

  const stoneStand = slab(0.7, 0.28, 0.5, 0x475569);   // base sits on y = 0

  const solarStone = mesh(new THREE.CylinderGeometry(0.75, 0.75, 0.12, 12), 0xd97706);
  solarStone.position.y = 0.95;
  solarStone.rotation.x = THREE.MathUtils.degToRad(90);

  const sunFaceHub = glowMesh(new THREE.CylinderGeometry(0.28, 0.28, 0.16, 8), 0xf59e0b, 1.7);
  sunFaceHub.position.set(0, 0.95, 0.04);
  sunFaceHub.rotation.x = THREE.MathUtils.degToRad(90);

  group.add(stoneStand, solarStone, sunFaceHub);
  return group;
}

// Model: Ancient Jungle Banyan Trunk (model_prop_jungle_banyan_tree)
// Description: Gnarled tropical strangler fig tree with massive aerial root pillars.
function createPropJungleBanyanTree(): THREE.Group {
  const group = new THREE.Group();

  const buttressRoot1 = mesh(new THREE.CylinderGeometry(0.18, 0.35, 1.4, 6), 0x3f3319);
  buttressRoot1.position.set(-0.35, 0.7, -0.2);
  buttressRoot1.rotation.x = THREE.MathUtils.degToRad(10);
  buttressRoot1.rotation.z = THREE.MathUtils.degToRad(-15);

  const buttressRoot2 = mesh(new THREE.CylinderGeometry(0.2, 0.38, 1.5, 6), 0x3f3319);
  buttressRoot2.position.set(0.35, 0.75, -0.15);
  buttressRoot2.rotation.x = THREE.MathUtils.degToRad(5);
  buttressRoot2.rotation.z = THREE.MathUtils.degToRad(15);

  const aerialRootFront = mesh(new THREE.CylinderGeometry(0.15, 0.28, 1.3, 5), 0x2a2416);
  aerialRootFront.position.set(0, 0.65, 0.3);
  aerialRootFront.rotation.x = THREE.MathUtils.degToRad(-10);

  const mossyCanopy = mesh(new THREE.BoxGeometry(1.3, 0.45, 1.3), 0x166534);
  mossyCanopy.position.y = 1.55;
  mossyCanopy.rotation.y = THREE.MathUtils.degToRad(20);

  group.add(buttressRoot1, buttressRoot2, aerialRootFront, mossyCanopy);
  return group;
}

// Model: Embalmed Emperor Sarcophagus (model_prop_sarcophagus_golden)
// Description: Heavy gilded tomb casket adorned with turquoise inlays and royal burial plumes.
function createPropSarcophagusGolden(): THREE.Group {
  const group = new THREE.Group();

  const stonePedestal = slab(0.65, 0.2, 1.4, 0x1e293b);   // base sits on y = 0

  const goldCasket = mesh(new THREE.BoxGeometry(0.55, 0.42, 1.3), 0xd97706);
  goldCasket.position.y = 0.41;

  const maskEffigy = glowMesh(new THREE.ConeGeometry(0.22, 0.35, 4), 0xf59e0b, 1.6);
  maskEffigy.position.set(0, 0.65, -0.35);
  maskEffigy.rotation.x = THREE.MathUtils.degToRad(-75);
  maskEffigy.rotation.y = THREE.MathUtils.degToRad(45);

  group.add(stonePedestal, goldCasket, maskEffigy);
  return group;
}

// Model: Cenote Blood Font (model_prop_fountain_blood)
// Description: Carved limestone basin overflowing with sacrificial blood that feeds underground rivers.
function createPropFountainBlood(): THREE.Group {
  const group = new THREE.Group();

  const fontPedestal = slab(0.9, 0.25, 0.9, 0x334155);   // base sits on y = 0

  const centralShaft = mesh(new THREE.CylinderGeometry(0.2, 0.25, 0.5, 8), 0x475569);
  centralShaft.position.y = 0.5;

  const limestoneBowl = mesh(new THREE.CylinderGeometry(0.65, 0.45, 0.3, 8), 0x334155);
  limestoneBowl.position.y = 0.85;

  const bloodPool = glowMesh(new THREE.CylinderGeometry(0.58, 0.58, 0.05, 8), 0xb91c1c, 2.2);
  bloodPool.position.y = 0.98;

  group.add(fontPedestal, centralShaft, limestoneBowl, bloodPool);
  return group;
}

// Model: Eclipse Sundial Gnomon (model_prop_sun_dial_gilded)
// Description: Astronomical stone dial with angled bronze pointer measuring lunar occultations.
function createPropSunDialGilded(): THREE.Group {
  const group = new THREE.Group();

  const steppedDial = slab(0.85, 0.35, 0.85, 0x475569);   // base sits on y = 0

  const hourRing = mesh(new THREE.TorusGeometry(0.32, 0.04, 4, 12), 0xf59e0b);
  hourRing.position.y = 0.38;
  hourRing.rotation.x = THREE.MathUtils.degToRad(90);

  const pointerWedge = mesh(new THREE.CylinderGeometry(0.28, 0.28, 0.04, 3), 0xb45309);
  pointerWedge.position.y = 0.5;
  pointerWedge.rotation.z = THREE.MathUtils.degToRad(45);

  group.add(steppedDial, hourRing, pointerWedge);
  return group;
}

// Model: Golden Monkey Deity Relic (model_prop_idol_monkey_gold)
// Description: Solid gold statuette depicting the monkey god Hanuman clutching an emerald pearl.
function createPropIdolMonkeyGold(): THREE.Group {
  const group = new THREE.Group();

  const pedestal = slab(0.5, 0.25, 0.5, 0x1e293b);   // base sits on y = 0

  const goldBody = mesh(new THREE.CylinderGeometry(0.16, 0.18, 0.45, 6), 0xf59e0b);
  goldBody.position.y = 0.475;

  const monkeyHead = mesh(new THREE.BoxGeometry(0.22, 0.22, 0.2), 0xf59e0b);
  monkeyHead.position.y = 0.8;

  const emeraldPearl = glowMesh(new THREE.OctahedronGeometry(0.08, 0), 0x10b981, 3);
  emeraldPearl.position.set(0, 0.5, 0.2);
  emeraldPearl.rotation.y = THREE.MathUtils.degToRad(45);

  group.add(pedestal, goldBody, monkeyHead, emeraldPearl);
  return group;
}

// Model: Bayou Voodoo Spirit Altar (model_prop_voodoo_shrine)
// Description: Wooden table stacked with rum flasks, cigars, rooster skulls, and candle tallow.
function createPropVoodooShrine(): THREE.Group {
  const group = new THREE.Group();

  const woodTrestle = slab(0.95, 0.65, 0.5, 0x3f3319);   // base sits on y = 0

  const candleLeft = glowMesh(new THREE.CylinderGeometry(0.03, 0.03, 0.2, 4), 0xfde047, 2.2);
  candleLeft.position.set(-0.3, 0.75, 0);

  const candleRight = glowMesh(new THREE.CylinderGeometry(0.03, 0.03, 0.2, 4), 0xfde047, 2.2);
  candleRight.position.set(0.3, 0.75, 0);

  const ramSkull = mesh(new THREE.BoxGeometry(0.2, 0.16, 0.18), 0xcbd5e1);
  ramSkull.position.y = 0.75;

  group.add(woodTrestle, candleLeft, candleRight, ramSkull);
  return group;
}

// Model: Overgrown Temple Pillar (model_prop_moss_pillar)
// Description: Cracked fluted stone column choked with creeping jungle vines and hanging moss.
function createPropMossPillar(): THREE.Group {
  const group = new THREE.Group();

  const plinth = slab(0.7, 0.2, 0.7, 0x334155);   // base sits on y = 0

  const columnShaft = mesh(new THREE.CylinderGeometry(0.22, 0.24, 1.5, 8), 0x475569);
  columnShaft.position.y = 0.95;

  const clingingVines = mesh(new THREE.TorusGeometry(0.26, 0.04, 4, 8), 0x166534);
  clingingVines.position.y = 0.8;
  clingingVines.rotation.x = THREE.MathUtils.degToRad(45);

  const capital = mesh(new THREE.BoxGeometry(0.65, 0.15, 0.65), 0x1e293b);
  capital.position.y = 1.75;

  group.add(plinth, columnShaft, clingingVines, capital);
  return group;
}

// Model: Witches Magma Cauldron (model_prop_lava_cauldron)
// Description: Heavy cast-iron cauldron brimming with bubbling geothermal lava and obsidian dross.
function createPropLavaCauldron(): THREE.Group {
  const group = new THREE.Group();

  const feetSlab = slab(0.6, 0.1, 0.6, 0x090d16);   // base sits on y = 0

  const ironCauldron = mesh(new THREE.CylinderGeometry(0.42, 0.32, 0.5, 8), 0x1e293b);
  ironCauldron.position.y = 0.35;

  const boilingLava = glowMesh(new THREE.CylinderGeometry(0.38, 0.38, 0.05, 8), 0xf97316, 3.4);
  boilingLava.position.y = 0.58;

  group.add(feetSlab, ironCauldron, boilingLava);
  return group;
}

// Model: Rusted Bronze Swivel Gun (model_prop_conquistador_cannon)
// Description: Aged brass coastal battery cannon half-buried in volcanic black sand.
function createPropConquistadorCannon(): THREE.Group {
  const group = new THREE.Group();

  const timberCarriage = slab(0.45, 0.28, 0.9, 0x3f3319);   // base sits on y = 0

  const bronzeBarrel = mesh(new THREE.CylinderGeometry(0.09, 0.14, 1.1, 8), 0xb45309);
  bronzeBarrel.position.set(0, 0.42, 0.1);
  bronzeBarrel.rotation.x = THREE.MathUtils.degToRad(75);

  const touchHole = glowMesh(new THREE.OctahedronGeometry(0.04, 0), 0xeab308, 1.8);
  touchHole.position.set(0, 0.56, -0.3);

  group.add(timberCarriage, bronzeBarrel, touchHole);
  return group;
}

// Model: Bronze Ritual Gong (model_prop_ceremonial_gong)
// Description: Suspended brass instrument used to signal the moment of solar eclipse sacrifice.
function createPropCeremonialGong(): THREE.Group {
  const group = new THREE.Group();

  const timberFrame = slab(1.1, 1.5, 0.2, 0x2a2416);   // base sits on y = 0

  const gongPlate = mesh(new THREE.CylinderGeometry(0.45, 0.45, 0.05, 10), 0xf59e0b);
  gongPlate.position.y = 0.85;
  gongPlate.rotation.x = THREE.MathUtils.degToRad(90);

  const centralBoss = glowMesh(new THREE.SphereGeometry(0.12, 6, 4), 0xf59e0b, 1.6);
  centralBoss.position.set(0, 0.85, 0.03);

  group.add(timberFrame, gongPlate, centralBoss);
  return group;
}

// Model: Jaguar Tooth Macuahuitl (model_weapon_macuahuitl_obsidian)
// Description: Carved ironwood broad club embedded with 12 razor-sharp knapped obsidian volcanic glass blades and a feathered pommel.
function createMacuahuitlObsidian(): THREE.Group {
  const group = new THREE.Group();

  const pommelBead = mesh(new THREE.OctahedronGeometry(0.05, 0), 0xf59e0b);
  pommelBead.position.y = 0.04;
  pommelBead.rotation.y = THREE.MathUtils.degToRad(45);

  const quetzalTassel = mesh(new THREE.CylinderGeometry(0.12, 0.12, 0.03, 3), 0x10b981);
  quetzalTassel.position.y = 0.02;
  quetzalTassel.rotation.x = THREE.MathUtils.degToRad(180);

  const leatherWrappedGrip = mesh(new THREE.CylinderGeometry(0.032, 0.034, 0.28, 8), 0x6e4720);
  leatherWrappedGrip.position.y = 0.2;

  const crossStopCollar = mesh(new THREE.BoxGeometry(0.14, 0.04, 0.08), 0x3f3319);
  crossStopCollar.position.y = 0.35;

  const ironwoodSpine = mesh(new THREE.BoxGeometry(0.11, 0.85, 0.045), 0x2a2416);
  ironwoodSpine.position.y = 0.8;

  const obsidianLeft1 = mesh(new THREE.CylinderGeometry(0.065, 0.065, 0.015, 3), 0x090d16);
  obsidianLeft1.position.set(-0.075, 0.5, 0);
  obsidianLeft1.rotation.z = THREE.MathUtils.degToRad(90);

  const obsidianRight1 = mesh(new THREE.CylinderGeometry(0.065, 0.065, 0.015, 3), 0x090d16);
  obsidianRight1.position.set(0.075, 0.5, 0);
  obsidianRight1.rotation.z = THREE.MathUtils.degToRad(-90);

  const obsidianLeft2 = mesh(new THREE.CylinderGeometry(0.07, 0.07, 0.015, 3), 0x090d16);
  obsidianLeft2.position.set(-0.075, 0.65, 0);
  obsidianLeft2.rotation.z = THREE.MathUtils.degToRad(90);

  const obsidianRight2 = mesh(new THREE.CylinderGeometry(0.07, 0.07, 0.015, 3), 0x090d16);
  obsidianRight2.position.set(0.075, 0.65, 0);
  obsidianRight2.rotation.z = THREE.MathUtils.degToRad(-90);

  const obsidianLeft3 = mesh(new THREE.CylinderGeometry(0.07, 0.07, 0.015, 3), 0x090d16);
  obsidianLeft3.position.set(-0.075, 0.8, 0);
  obsidianLeft3.rotation.z = THREE.MathUtils.degToRad(90);

  const obsidianRight3 = mesh(new THREE.CylinderGeometry(0.07, 0.07, 0.015, 3), 0x090d16);
  obsidianRight3.position.set(0.075, 0.8, 0);
  obsidianRight3.rotation.z = THREE.MathUtils.degToRad(-90);

  const obsidianLeft4 = mesh(new THREE.CylinderGeometry(0.075, 0.075, 0.015, 3), 0x090d16);
  obsidianLeft4.position.set(-0.075, 0.95, 0);
  obsidianLeft4.rotation.z = THREE.MathUtils.degToRad(90);

  const obsidianRight4 = mesh(new THREE.CylinderGeometry(0.075, 0.075, 0.015, 3), 0x090d16);
  obsidianRight4.position.set(0.075, 0.95, 0);
  obsidianRight4.rotation.z = THREE.MathUtils.degToRad(-90);

  const obsidianLeft5 = mesh(new THREE.CylinderGeometry(0.07, 0.07, 0.015, 3), 0x090d16);
  obsidianLeft5.position.set(-0.075, 1.1, 0);
  obsidianLeft5.rotation.z = THREE.MathUtils.degToRad(90);

  const obsidianRight5 = mesh(new THREE.CylinderGeometry(0.07, 0.07, 0.015, 3), 0x090d16);
  obsidianRight5.position.set(0.075, 1.1, 0);
  obsidianRight5.rotation.z = THREE.MathUtils.degToRad(-90);

  const solarGoldCap = glowMesh(new THREE.OctahedronGeometry(0.045, 0), 0xf59e0b, 1.8);
  solarGoldCap.position.y = 1.25;
  solarGoldCap.rotation.y = THREE.MathUtils.degToRad(45);

  group.add(pommelBead, quetzalTassel, leatherWrappedGrip, crossStopCollar, ironwoodSpine, obsidianLeft1, obsidianRight1, obsidianLeft2, obsidianRight2, obsidianLeft3, obsidianRight3, obsidianLeft4, obsidianRight4, obsidianLeft5, obsidianRight5, solarGoldCap);
  return group;
}

// Model: Serpent Spine Bone Flail (model_weapon_vertebrae_flail)
// Description: Horror flail constructed from linked vertebrae spinal segments ending in a hollow crying skull striking head.
function createVertebraeFlail(): THREE.Group {
  const group = new THREE.Group();

  const carvedTeakHandle = mesh(new THREE.CylinderGeometry(0.03, 0.035, 0.32, 7), 0x3f3319);
  carvedTeakHandle.position.y = 0.16;

  const brassFerrule = mesh(new THREE.TorusGeometry(0.04, 0.012, 4, 8), 0xb45309);
  brassFerrule.position.y = 0.33;
  brassFerrule.rotation.x = THREE.MathUtils.degToRad(90);

  const spineBone1 = mesh(new THREE.BoxGeometry(0.07, 0.09, 0.06), 0xcbd5e1);
  spineBone1.position.set(0, 0.42, 0.02);
  spineBone1.rotation.x = THREE.MathUtils.degToRad(10);

  const spineBone2 = mesh(new THREE.BoxGeometry(0.065, 0.09, 0.06), 0xe2e8f0);
  spineBone2.position.set(0, 0.54, 0.05);
  spineBone2.rotation.x = THREE.MathUtils.degToRad(20);

  const spineBone3 = mesh(new THREE.BoxGeometry(0.06, 0.09, 0.06), 0xcbd5e1);
  spineBone3.position.set(0, 0.67, 0.1);
  spineBone3.rotation.x = THREE.MathUtils.degToRad(30);

  const spineBone4 = mesh(new THREE.BoxGeometry(0.055, 0.09, 0.06), 0xe2e8f0);
  spineBone4.position.set(0, 0.81, 0.18);
  spineBone4.rotation.x = THREE.MathUtils.degToRad(40);

  const strikingSkullHead = mesh(new THREE.BoxGeometry(0.18, 0.22, 0.18), 0xd4c7b0);
  strikingSkullHead.position.set(0, 0.98, 0.3);
  strikingSkullHead.rotation.x = THREE.MathUtils.degToRad(50);

  const bloodEyeL = glowMesh(new THREE.OctahedronGeometry(0.035, 0), 0xef4444, 2.6);
  bloodEyeL.position.set(-0.05, 1.02, 0.39);

  const bloodEyeR = glowMesh(new THREE.OctahedronGeometry(0.035, 0), 0xef4444, 2.6);
  bloodEyeR.position.set(0.05, 1.02, 0.39);

  const fangHook = mesh(new THREE.ConeGeometry(0.03, 0.16, 4), 0xcbd5e1);
  fangHook.position.set(0, 0.9, 0.35);
  fangHook.rotation.x = THREE.MathUtils.degToRad(90);

  group.add(carvedTeakHandle, brassFerrule, spineBone1, spineBone2, spineBone3, spineBone4, strikingSkullHead, bloodEyeL, bloodEyeR, fangHook);
  return group;
}

// Model: Cursed Waves Kris (model_weapon_kris_wavy_jade)
// Description: Spiritual ceremonial sacrificial dagger with asymmetrical wavy flame blade and carved teak demon hilt.
function createKrisWavyJade(): THREE.Group {
  const group = new THREE.Group();

  const garudaPommel = mesh(new THREE.ConeGeometry(0.045, 0.08, 5), 0x3f3319);
  garudaPommel.position.y = 0.04;
  garudaPommel.rotation.x = THREE.MathUtils.degToRad(180);

  const bentDemonHilt = mesh(new THREE.CylinderGeometry(0.026, 0.032, 0.18, 7), 0x2a2416);
  bentDemonHilt.position.y = 0.14;
  bentDemonHilt.rotation.x = THREE.MathUtils.degToRad(15);

  const mendakBrassRing = mesh(new THREE.TorusGeometry(0.038, 0.012, 4, 8), 0xf59e0b);
  mendakBrassRing.position.set(0, 0.24, 0.02);
  mendakBrassRing.rotation.x = THREE.MathUtils.degToRad(90);

  const asymmetricGuard = mesh(new THREE.BoxGeometry(0.16, 0.03, 0.05), 0x064e3b);
  asymmetricGuard.position.set(-0.02, 0.27, 0.02);
  asymmetricGuard.rotation.z = THREE.MathUtils.degToRad(-10);

  const bladeWave1 = mesh(new THREE.CylinderGeometry(0.07, 0.07, 0.14, 3), 0x10b981);
  bladeWave1.position.set(0.02, 0.38, 0);
  bladeWave1.rotation.z = THREE.MathUtils.degToRad(-25);

  const bladeWave2 = mesh(new THREE.CylinderGeometry(0.065, 0.065, 0.14, 3), 0x059669);
  bladeWave2.position.set(-0.02, 0.52, 0);
  bladeWave2.rotation.z = THREE.MathUtils.degToRad(25);

  const bladeWave3 = mesh(new THREE.CylinderGeometry(0.06, 0.06, 0.14, 3), 0x10b981);
  bladeWave3.position.set(0.02, 0.66, 0);
  bladeWave3.rotation.z = THREE.MathUtils.degToRad(-25);

  const needleTip = mesh(new THREE.ConeGeometry(0.035, 0.18, 4), 0x34d399);
  needleTip.position.y = 0.82;
  needleTip.rotation.y = THREE.MathUtils.degToRad(45);

  const poisonFullerRune = glowMesh(new THREE.BoxGeometry(0.012, 0.45, 0.02), 0x06b6d4, 2.2);
  poisonFullerRune.position.y = 0.52;

  group.add(garudaPommel, bentDemonHilt, mendakBrassRing, asymmetricGuard, bladeWave1, bladeWave2, bladeWave3, needleTip, poisonFullerRune);
  return group;
}

// Model: Ironwood Skullcrusher Club (model_weapon_tiki_skullcrusher)
// Description: Massive dense mangrove timber cudgel with faceted striking facets and shark-tooth inlays.
function createTikiSkullcrusher(): THREE.Group {
  const group = new THREE.Group();

  const twineGrip = mesh(new THREE.CylinderGeometry(0.038, 0.042, 0.35, 8), 0x5a4a2a);
  twineGrip.position.y = 0.175;

  const taperedShaft = mesh(new THREE.CylinderGeometry(0.08, 0.04, 0.55, 8), 0x2a2416);
  taperedShaft.position.y = 0.6;

  const facetedStrikingBlock = mesh(new THREE.CylinderGeometry(0.16, 0.12, 0.38, 6), 0x1c1917);
  facetedStrikingBlock.position.y = 1.05;
  facetedStrikingBlock.rotation.y = THREE.MathUtils.degToRad(30);

  const sharkTooth1 = mesh(new THREE.ConeGeometry(0.04, 0.14, 3), 0xf8fafc);
  sharkTooth1.position.set(-0.14, 1.05, 0);
  sharkTooth1.rotation.z = THREE.MathUtils.degToRad(90);

  const sharkTooth2 = mesh(new THREE.ConeGeometry(0.04, 0.14, 3), 0xf8fafc);
  sharkTooth2.position.set(0.14, 1.05, 0);
  sharkTooth2.rotation.z = THREE.MathUtils.degToRad(-90);

  const sharkTooth3 = mesh(new THREE.ConeGeometry(0.04, 0.14, 3), 0xf8fafc);
  sharkTooth3.position.set(0, 1.05, -0.14);
  sharkTooth3.rotation.x = THREE.MathUtils.degToRad(90);

  const sharkTooth4 = mesh(new THREE.ConeGeometry(0.04, 0.14, 3), 0xf8fafc);
  sharkTooth4.position.set(0, 1.05, 0.14);
  sharkTooth4.rotation.x = THREE.MathUtils.degToRad(-90);

  const warPaintCrown = mesh(new THREE.ConeGeometry(0.08, 0.12, 6), 0xdc2626);
  warPaintCrown.position.y = 1.28;

  group.add(twineGrip, taperedShaft, facetedStrikingBlock, sharkTooth1, sharkTooth2, sharkTooth3, sharkTooth4, warPaintCrown);
  return group;
}

// Model: Bamboo Dart Blowgun & Spike (model_weapon_blowgun_bamboo)
// Description: Long-barreled cured bamboo sniper tube bound with sinew and tipped with an obsidian thrusting blade.
function createBlowgunBamboo(): THREE.Group {
  const group = new THREE.Group();

  const boneMouthpiece = mesh(new THREE.CylinderGeometry(0.038, 0.028, 0.09, 8), 0xd4c7b0);
  boneMouthpiece.position.y = 0.05;

  const bambooSegment1 = mesh(new THREE.CylinderGeometry(0.024, 0.026, 0.45, 8), 0x8a7758);
  bambooSegment1.position.y = 0.32;

  const bambooNode1 = mesh(new THREE.TorusGeometry(0.032, 0.008, 4, 8), 0x5a4a2a);
  bambooNode1.position.y = 0.55;
  bambooNode1.rotation.x = THREE.MathUtils.degToRad(90);

  const bambooSegment2 = mesh(new THREE.CylinderGeometry(0.022, 0.024, 0.5, 8), 0x8a7758);
  bambooSegment2.position.y = 0.8;

  const bambooNode2 = mesh(new THREE.TorusGeometry(0.03, 0.008, 4, 8), 0x5a4a2a);
  bambooNode2.position.y = 1.05;
  bambooNode2.rotation.x = THREE.MathUtils.degToRad(90);

  const bambooMuzzle = mesh(new THREE.CylinderGeometry(0.02, 0.022, 0.35, 8), 0x8a7758);
  bambooMuzzle.position.y = 1.22;

  const obsidianBayonet = mesh(new THREE.CylinderGeometry(0.045, 0.045, 0.22, 3), 0x090d16);
  obsidianBayonet.position.set(0.035, 1.4, 0);
  obsidianBayonet.rotation.z = THREE.MathUtils.degToRad(-10);

  const curareFlask = glowMesh(new THREE.OctahedronGeometry(0.035, 0), 0x10b981, 2.4);
  curareFlask.position.set(-0.035, 0.4, 0);

  group.add(boneMouthpiece, bambooSegment1, bambooNode1, bambooSegment2, bambooNode2, bambooMuzzle, obsidianBayonet, curareFlask);
  return group;
}

// Model: Conquistador Brass Blunderbuss (model_weapon_blunderbuss_conquistador)
// Description: Heavy flared naval firearm with ornate flared dragon muzzle, walnut stock, and engraved lockplate.
function createBlunderbussConquistador(): THREE.Group {
  const group = new THREE.Group();

  const carvedStock = mesh(new THREE.BoxGeometry(0.09, 0.22, 0.4), 0x3f3319);
  carvedStock.position.set(0, 0.25, -0.3);
  carvedStock.rotation.x = THREE.MathUtils.degToRad(-20);

  const brassLockplate = mesh(new THREE.BoxGeometry(0.11, 0.12, 0.22), 0xb45309);
  brassLockplate.position.set(0, 0.3, 0.02);

  const scrollTriggerGuard = mesh(new THREE.TorusGeometry(0.045, 0.012, 4, 6), 0xf59e0b);
  scrollTriggerGuard.position.set(0, 0.2, -0.04);
  scrollTriggerGuard.rotation.y = THREE.MathUtils.degToRad(90);

  const taperedBarrel = mesh(new THREE.CylinderGeometry(0.05, 0.042, 0.55, 8), 0xb45309);
  taperedBarrel.position.set(0, 0.35, 0.35);
  taperedBarrel.rotation.x = THREE.MathUtils.degToRad(90);

  const flaredDragonMuzzle = mesh(new THREE.ConeGeometry(0.11, 0.16, 8), 0xf59e0b);
  flaredDragonMuzzle.position.set(0, 0.35, 0.68);
  flaredDragonMuzzle.rotation.x = THREE.MathUtils.degToRad(-90);

  const darkMuzzleBore = mesh(new THREE.CylinderGeometry(0.065, 0.065, 0.02, 8), 0x090d16);
  darkMuzzleBore.position.set(0, 0.35, 0.76);
  darkMuzzleBore.rotation.x = THREE.MathUtils.degToRad(90);

  const woodRamrod = mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.65, 5), 0x5a4a2a);
  woodRamrod.position.set(0, 0.27, 0.38);
  woodRamrod.rotation.x = THREE.MathUtils.degToRad(90);

  group.add(carvedStock, brassLockplate, scrollTriggerGuard, taperedBarrel, flaredDragonMuzzle, darkMuzzleBore, woodRamrod);
  return group;
}

// Model: Voodoo Death Skull Rattle (model_weapon_shaman_skull_rattle)
// Description: Occult offhand ritual wand that curses enemies through rhythmic bone clatter and soul embers.
function createShamanSkullRattle(): THREE.Group {
  const group = new THREE.Group();

  const wrappedHaft = mesh(new THREE.CylinderGeometry(0.025, 0.028, 0.38, 7), 0x5a4a2a);
  wrappedHaft.position.y = 0.2;

  const leatherTie = mesh(new THREE.TorusGeometry(0.035, 0.01, 4, 6), 0x7f1d1d);
  leatherTie.position.y = 0.38;
  leatherTie.rotation.x = THREE.MathUtils.degToRad(90);

  const gourdChamber = mesh(new THREE.SphereGeometry(0.12, 6, 4), 0x8a7758);
  gourdChamber.position.y = 0.52;

  const shrunkenSkull = mesh(new THREE.BoxGeometry(0.15, 0.18, 0.15), 0xcbd5e1);
  shrunkenSkull.position.y = 0.68;

  const emberEye1 = glowMesh(new THREE.OctahedronGeometry(0.035, 0), 0xa855f7, 2.8);
  emberEye1.position.set(-0.045, 0.72, 0.08);

  const emberEye2 = glowMesh(new THREE.OctahedronGeometry(0.035, 0), 0xa855f7, 2.8);
  emberEye2.position.set(0.045, 0.72, 0.08);

  const macawFeathers = mesh(new THREE.CylinderGeometry(0.18, 0.18, 0.03, 3), 0xdc2626);
  macawFeathers.position.y = 0.86;
  macawFeathers.rotation.z = THREE.MathUtils.degToRad(180);

  group.add(wrappedHaft, leatherTie, gourdChamber, shrunkenSkull, emberEye1, emberEye2, macawFeathers);
  return group;
}

// Model: Cenote Maiden Reaper Scythe (model_weapon_scythe_cenote_jade)
// Description: Curved ritual scythe with long banyan branch shaft and translucent emerald jade crescent blade.
function createScytheCenoteJade(): THREE.Group {
  const group = new THREE.Group();

  const brassFoot = mesh(new THREE.ConeGeometry(0.035, 0.1, 5), 0xb45309);
  brassFoot.position.y = 0.05;
  brassFoot.rotation.x = THREE.MathUtils.degToRad(180);

  const banyanShaft = mesh(new THREE.CylinderGeometry(0.034, 0.038, 1.5, 8), 0x3f3319);
  banyanShaft.position.y = 0.8;

  const bronzeNeckSocket = mesh(new THREE.BoxGeometry(0.12, 0.16, 0.1), 0xb45309);
  bronzeNeckSocket.position.y = 1.52;

  const jadeCrescent = mesh(new THREE.TorusGeometry(0.42, 0.04, 4, 8), 0x10b981);
  jadeCrescent.position.set(0.28, 1.56, 0);
  jadeCrescent.rotation.z = THREE.MathUtils.degToRad(45);

  const jadeBeakTip = mesh(new THREE.ConeGeometry(0.04, 0.22, 3), 0x34d399);
  jadeBeakTip.position.set(0.55, 1.35, 0);
  jadeBeakTip.rotation.z = THREE.MathUtils.degToRad(-110);

  const cenoteSoulOrb = glowMesh(new THREE.OctahedronGeometry(0.075, 0), 0x06b6d4, 2.8);
  cenoteSoulOrb.position.set(0, 1.55, 0.06);
  cenoteSoulOrb.rotation.y = THREE.MathUtils.degToRad(45);

  group.add(brassFoot, banyanShaft, bronzeNeckSocket, jadeCrescent, jadeBeakTip, cenoteSoulOrb);
  return group;
}

// Model: Buccaneer Basket-Hilt Cutlass (model_weapon_cutlass_buccaneer)
// Description: Heavy curved naval boarding cutlass with solid brass basket guard and notched steel blade.
function createCutlassBuccaneer(): THREE.Group {
  const group = new THREE.Group();

  const brassRoundPommel = mesh(new THREE.SphereGeometry(0.045, 6, 4), 0xf59e0b);
  brassRoundPommel.position.y = 0.05;

  const shagreenGrip = mesh(new THREE.CylinderGeometry(0.024, 0.026, 0.22, 7), 0x1c1917);
  shagreenGrip.position.y = 0.18;

  const halfBasketGuard = mesh(new THREE.SphereGeometry(0.11, 6, 4), 0xb45309);
  halfBasketGuard.position.set(0.03, 0.24, 0.04);

  const forwardQuillon = mesh(new THREE.CylinderGeometry(0.015, 0.015, 0.12, 5), 0xf59e0b);
  forwardQuillon.position.set(0, 0.32, -0.06);
  forwardQuillon.rotation.x = THREE.MathUtils.degToRad(45);

  const curvedBlade = mesh(new THREE.BoxGeometry(0.08, 0.65, 0.025), 0xcbd5e1);
  curvedBlade.position.set(0, 0.66, 0.02);

  const clipPointTip = mesh(new THREE.CylinderGeometry(0.09, 0.09, 0.16, 3), 0x94a3b8);
  clipPointTip.position.set(0.01, 1.05, 0.02);
  clipPointTip.rotation.z = THREE.MathUtils.degToRad(-20);

  const deepFuller = mesh(new THREE.BoxGeometry(0.02, 0.5, 0.03), 0x334155);
  deepFuller.position.set(0, 0.64, 0.02);

  group.add(brassRoundPommel, shagreenGrip, halfBasketGuard, forwardQuillon, curvedBlade, clipPointTip, deepFuller);
  return group;
}

// Model: Rootbound Mangrove Maul (model_weapon_mangrove_root_maul)
// Description: Primal blunt club forged from living petrified mangrove roots wrapping a basalt river boulder.
function createMangroveRootMaul(): THREE.Group {
  const group = new THREE.Group();

  const gnarledHandle = mesh(new THREE.CylinderGeometry(0.045, 0.05, 0.85, 8), 0x3f3319);
  gnarledHandle.position.y = 0.425;

  const creepingVine = mesh(new THREE.TorusGeometry(0.065, 0.016, 4, 8), 0x166534);
  creepingVine.position.y = 0.65;
  creepingVine.rotation.x = THREE.MathUtils.degToRad(45);

  const riverBasaltHead = mesh(new THREE.BoxGeometry(0.32, 0.28, 0.42), 0x1e293b);
  riverBasaltHead.position.set(0, 0.88, 0.05);

  const claspRootL = mesh(new THREE.CylinderGeometry(0.035, 0.04, 0.38, 5), 0x5a4a2a);
  claspRootL.position.set(-0.16, 0.88, 0.05);
  claspRootL.rotation.z = THREE.MathUtils.degToRad(20);

  const claspRootR = mesh(new THREE.CylinderGeometry(0.035, 0.04, 0.38, 5), 0x5a4a2a);
  claspRootR.position.set(0.16, 0.88, 0.05);
  claspRootR.rotation.z = THREE.MathUtils.degToRad(-20);

  const swampHeartGem = glowMesh(new THREE.OctahedronGeometry(0.075, 0), 0x10b981, 2.2);
  swampHeartGem.position.set(0, 0.88, 0.26);
  swampHeartGem.rotation.y = THREE.MathUtils.degToRad(45);

  group.add(gnarledHandle, creepingVine, riverBasaltHead, claspRootL, claspRootR, swampHeartGem);
  return group;
}

// Model: Sun-Moon Eclipse Poleaxe (model_weapon_halberd_eclipse)
// Description: Polearm combining a crescent solar blade, an armor-puncturing raven beak spike, and gold counterweight.
function createHalberdEclipse(): THREE.Group {
  const group = new THREE.Group();

  const goldButtSpike = mesh(new THREE.ConeGeometry(0.04, 0.14, 4), 0xf59e0b);
  goldButtSpike.position.y = 0.07;
  goldButtSpike.rotation.x = THREE.MathUtils.degToRad(180);

  const ashWoodHaft = mesh(new THREE.CylinderGeometry(0.036, 0.038, 1.6, 8), 0x2a2416);
  ashWoodHaft.position.y = 0.85;

  const ironSocketHead = mesh(new THREE.BoxGeometry(0.1, 0.22, 0.1), 0x475569);
  ironSocketHead.position.y = 1.62;

  const solarAxeCrescent = mesh(new THREE.CylinderGeometry(0.35, 0.35, 0.035, 3), 0xf59e0b);
  solarAxeCrescent.position.set(0.22, 1.62, 0);
  solarAxeCrescent.rotation.z = THREE.MathUtils.degToRad(-90);

  const ravenBeakPick = mesh(new THREE.ConeGeometry(0.05, 0.28, 4), 0x0f172a);
  ravenBeakPick.position.set(-0.2, 1.62, 0);
  ravenBeakPick.rotation.z = THREE.MathUtils.degToRad(90);

  const thrustingSpike = mesh(new THREE.ConeGeometry(0.045, 0.35, 4), 0xcbd5e1);
  thrustingSpike.position.y = 1.88;
  thrustingSpike.rotation.y = THREE.MathUtils.degToRad(45);

  const goldSolarCentre = glowMesh(new THREE.OctahedronGeometry(0.06, 0), 0xfde047, 2.4);
  goldSolarCentre.position.set(0, 1.62, 0.06);
  goldSolarCentre.rotation.y = THREE.MathUtils.degToRad(45);

  group.add(goldButtSpike, ashWoodHaft, ironSocketHead, solarAxeCrescent, ravenBeakPick, thrustingSpike, goldSolarCentre);
  return group;
}

// Model: Amazon Piranha Saw-Blade (model_weapon_sword_piranha_jaw)
// Description: Short sword fashioned from a real fossilized piranha mandible with serrated interlocking enamel teeth.
function createSwordPiranhaJaw(): THREE.Group {
  const group = new THREE.Group();

  const fishTailPommel = mesh(new THREE.CylinderGeometry(0.08, 0.08, 0.03, 3), 0x047857);
  fishTailPommel.position.y = 0.05;
  fishTailPommel.rotation.x = THREE.MathUtils.degToRad(180);

  const curedSkinGrip = mesh(new THREE.CylinderGeometry(0.026, 0.028, 0.22, 6), 0x064e3b);
  curedSkinGrip.position.y = 0.18;

  const curvedJawSpine = mesh(new THREE.BoxGeometry(0.09, 0.65, 0.035), 0xd4c7b0);
  curvedJawSpine.position.y = 0.58;

  const tooth1 = mesh(new THREE.ConeGeometry(0.025, 0.08, 3), 0xf8fafc);
  tooth1.position.set(0.06, 0.35, 0);
  tooth1.rotation.z = THREE.MathUtils.degToRad(-90);

  const tooth2 = mesh(new THREE.ConeGeometry(0.025, 0.08, 3), 0xf8fafc);
  tooth2.position.set(0.06, 0.45, 0);
  tooth2.rotation.z = THREE.MathUtils.degToRad(-90);

  const tooth3 = mesh(new THREE.ConeGeometry(0.025, 0.08, 3), 0xf8fafc);
  tooth3.position.set(0.06, 0.55, 0);
  tooth3.rotation.z = THREE.MathUtils.degToRad(-90);

  const tooth4 = mesh(new THREE.ConeGeometry(0.025, 0.08, 3), 0xf8fafc);
  tooth4.position.set(0.06, 0.65, 0);
  tooth4.rotation.z = THREE.MathUtils.degToRad(-90);

  const tooth5 = mesh(new THREE.ConeGeometry(0.025, 0.08, 3), 0xf8fafc);
  tooth5.position.set(0.06, 0.75, 0);
  tooth5.rotation.z = THREE.MathUtils.degToRad(-90);

  const frontFang = mesh(new THREE.ConeGeometry(0.04, 0.16, 4), 0xf8fafc);
  frontFang.position.y = 0.95;

  group.add(fishTailPommel, curedSkinGrip, curvedJawSpine, tooth1, tooth2, tooth3, tooth4, tooth5, frontFang);
  return group;
}

// Model: Soul Devourer Lantern Mace (model_weapon_mace_soul_lantern)
// Description: Heavy morningstar mace whose head is an enclosed bronze brazier lantern holding captive screaming spirit ectoplasm.
function createMaceSoulLantern(): THREE.Group {
  const group = new THREE.Group();

  const ironFlangedShaft = mesh(new THREE.CylinderGeometry(0.038, 0.042, 0.75, 8), 0x1e293b);
  ironFlangedShaft.position.y = 0.38;

  const counterweightBall = mesh(new THREE.SphereGeometry(0.06, 6, 4), 0xb45309);
  counterweightBall.position.y = 0.05;

  const brazierFloor = mesh(new THREE.BoxGeometry(0.24, 0.06, 0.24), 0xb45309);
  brazierFloor.position.y = 0.78;

  const cornerStrut1 = mesh(new THREE.CylinderGeometry(0.015, 0.015, 0.24, 4), 0xf59e0b);
  cornerStrut1.position.set(-0.1, 0.92, -0.1);

  const cornerStrut2 = mesh(new THREE.CylinderGeometry(0.015, 0.015, 0.24, 4), 0xf59e0b);
  cornerStrut2.position.set(0.1, 0.92, -0.1);

  const cornerStrut3 = mesh(new THREE.CylinderGeometry(0.015, 0.015, 0.24, 4), 0xf59e0b);
  cornerStrut3.position.set(-0.1, 0.92, 0.1);

  const cornerStrut4 = mesh(new THREE.CylinderGeometry(0.015, 0.015, 0.24, 4), 0xf59e0b);
  cornerStrut4.position.set(0.1, 0.92, 0.1);

  const ectoplasmicSoul = glowMesh(new THREE.OctahedronGeometry(0.09, 0), 0x06b6d4, 3.2);
  ectoplasmicSoul.position.y = 0.92;
  ectoplasmicSoul.rotation.x = THREE.MathUtils.degToRad(20);
  ectoplasmicSoul.rotation.y = THREE.MathUtils.degToRad(45);
  ectoplasmicSoul.rotation.z = THREE.MathUtils.degToRad(10);

  const pyramidalCap = mesh(new THREE.ConeGeometry(0.18, 0.18, 4), 0xb45309);
  pyramidalCap.position.y = 1.12;
  pyramidalCap.rotation.y = THREE.MathUtils.degToRad(45);

  group.add(ironFlangedShaft, counterweightBall, brazierFloor, cornerStrut1, cornerStrut2, cornerStrut3, cornerStrut4, ectoplasmicSoul, pyramidalCap);
  return group;
}

// Model: Volcanic Brimstone Harpoon (model_weapon_harpoon_brimstone)
// Description: Heavy sea-monster spear barbed with twin volcanic obsidian hooks and wrapped in sulfur-soaked linen.
function createHarpoonBrimstone(): THREE.Group {
  const group = new THREE.Group();

  const heavyPineHaft = mesh(new THREE.CylinderGeometry(0.038, 0.042, 1.45, 8), 0x5a4a2a);
  heavyPineHaft.position.y = 0.725;

  const sulfurLinenWrap = mesh(new THREE.CylinderGeometry(0.046, 0.046, 0.35, 7), 0xeab308);
  sulfurLinenWrap.position.y = 1.25;

  const forgedIronShank = mesh(new THREE.CylinderGeometry(0.024, 0.03, 0.45, 6), 0x334155);
  forgedIronShank.position.y = 1.62;

  const pointedBarbedTip = mesh(new THREE.ConeGeometry(0.065, 0.28, 4), 0xcbd5e1);
  pointedBarbedTip.position.y = 1.95;
  pointedBarbedTip.rotation.y = THREE.MathUtils.degToRad(45);

  const obsidianBarbL = mesh(new THREE.CylinderGeometry(0.11, 0.11, 0.02, 3), 0x090d16);
  obsidianBarbL.position.set(-0.08, 1.75, 0);
  obsidianBarbL.rotation.z = THREE.MathUtils.degToRad(140);

  const obsidianBarbR = mesh(new THREE.CylinderGeometry(0.11, 0.11, 0.02, 3), 0x090d16);
  obsidianBarbR.position.set(0.08, 1.75, 0);
  obsidianBarbR.rotation.z = THREE.MathUtils.degToRad(-140);

  const brimstoneSpikeGem = glowMesh(new THREE.OctahedronGeometry(0.045, 0), 0xf97316, 2.6);
  brimstoneSpikeGem.position.set(0, 1.82, 0.03);

  group.add(heavyPineHaft, sulfurLinenWrap, forgedIronShank, pointedBarbedTip, obsidianBarbL, obsidianBarbR, brimstoneSpikeGem);
  return group;
}

// Model: Cannibal Flesh Grimoire (model_weapon_tome_flesh_occult)
// Description: Unholy spellbook bound in tanned human leather with brass tooth clasps and an all-seeing pupil.
function createTomeFleshOccult(): THREE.Group {
  const group = new THREE.Group();

  const skinBackCover = mesh(new THREE.BoxGeometry(0.38, 0.48, 0.03), 0x6e4720);
  skinBackCover.position.y = 0.4;

  const parchmentBlock = mesh(new THREE.BoxGeometry(0.34, 0.44, 0.12), 0xd4c7b0);
  parchmentBlock.position.set(0.01, 0.4, 0.07);

  const skinFrontCover = mesh(new THREE.BoxGeometry(0.38, 0.48, 0.03), 0x6e4720);
  skinFrontCover.position.set(0, 0.4, 0.15);

  const stitchedSpine = mesh(new THREE.CylinderGeometry(0.08, 0.08, 0.48, 6), 0x2a2416);
  stitchedSpine.position.set(-0.19, 0.4, 0.075);

  const allSeeingEvilEye = glowMesh(new THREE.OctahedronGeometry(0.075, 0), 0xef4444, 2.8);
  allSeeingEvilEye.position.set(0.03, 0.4, 0.17);
  allSeeingEvilEye.rotation.y = THREE.MathUtils.degToRad(45);

  const boneClaspTop = mesh(new THREE.CylinderGeometry(0.05, 0.05, 0.04, 3), 0xcbd5e1);
  boneClaspTop.position.set(0.18, 0.55, 0.075);
  boneClaspTop.rotation.y = THREE.MathUtils.degToRad(90);

  const boneClaspBottom = mesh(new THREE.CylinderGeometry(0.05, 0.05, 0.04, 3), 0xcbd5e1);
  boneClaspBottom.position.set(0.18, 0.25, 0.075);
  boneClaspBottom.rotation.y = THREE.MathUtils.degToRad(90);

  group.add(skinBackCover, parchmentBlock, skinFrontCover, stitchedSpine, allSeeingEvilEye, boneClaspTop, boneClaspBottom);
  return group;
}

// Model: Dendrobates Toxic Stiletto (model_weapon_stiletto_poison_dart)
// Description: Narrow needle dagger coated with concentrated batrachotoxin, decorated with vibrant poison frog skin.
function createStilettoPoisonDart(): THREE.Group {
  const group = new THREE.Group();

  const frogIdolPommel = mesh(new THREE.SphereGeometry(0.038, 5, 3), 0xeab308);
  frogIdolPommel.position.y = 0.04;

  const yellowSkinGrip = mesh(new THREE.CylinderGeometry(0.02, 0.022, 0.18, 7), 0xeab308);
  yellowSkinGrip.position.y = 0.14;

  const blackSteelGuard = mesh(new THREE.BoxGeometry(0.12, 0.02, 0.03), 0x090d16);
  blackSteelGuard.position.y = 0.24;

  const needleTriangularBlade = mesh(new THREE.ConeGeometry(0.028, 0.55, 3), 0x10b981);
  needleTriangularBlade.position.y = 0.52;

  const nerveVenomGlow = glowMesh(new THREE.OctahedronGeometry(0.03, 0), 0xeab308, 2.2);
  nerveVenomGlow.position.y = 0.72;
  nerveVenomGlow.rotation.y = THREE.MathUtils.degToRad(45);

  group.add(frogIdolPommel, yellowSkinGrip, blackSteelGuard, needleTriangularBlade, nerveVenomGlow);
  return group;
}

// Model: Quetzal Recurve Longbow (model_weapon_bow_quetzal_recurve)
// Description: Laminated yew and horn recurve bow adorned with emerald quetzal plumes and cured gut string.
function createBowQuetzalRecurve(): THREE.Group {
  const group = new THREE.Group();

  const centralRiser = mesh(new THREE.BoxGeometry(0.04, 0.18, 0.06), 0x6e4720);
  centralRiser.position.y = 0.5;

  const upperLimb = mesh(new THREE.CylinderGeometry(0.02, 0.028, 0.52, 6), 0x2a2416);
  upperLimb.position.set(0, 0.82, -0.05);
  upperLimb.rotation.x = THREE.MathUtils.degToRad(15);

  const upperTipCurve = mesh(new THREE.CylinderGeometry(0.015, 0.02, 0.22, 5), 0xf59e0b);
  upperTipCurve.position.set(0, 1.15, 0.02);
  upperTipCurve.rotation.x = THREE.MathUtils.degToRad(-25);

  const lowerLimb = mesh(new THREE.CylinderGeometry(0.028, 0.02, 0.52, 6), 0x2a2416);
  lowerLimb.position.set(0, 0.18, -0.05);
  lowerLimb.rotation.x = THREE.MathUtils.degToRad(-15);

  const lowerTipCurve = mesh(new THREE.CylinderGeometry(0.02, 0.015, 0.22, 5), 0xf59e0b);
  lowerTipCurve.position.set(0, -0.15, 0.02);
  lowerTipCurve.rotation.x = THREE.MathUtils.degToRad(25);

  const sinewString = mesh(new THREE.CylinderGeometry(0.005, 0.005, 1.35, 3), 0xcbd5e1);
  sinewString.position.set(0, 0.5, 0.1);

  const quetzalPlume = mesh(new THREE.CylinderGeometry(0.16, 0.16, 0.02, 3), 0x10b981);
  quetzalPlume.position.set(0, 0.58, -0.06);
  quetzalPlume.rotation.z = THREE.MathUtils.degToRad(180);

  group.add(centralRiser, upperLimb, upperTipCurve, lowerLimb, lowerTipCurve, sinewString, quetzalPlume);
  return group;
}

// Model: Solar Eclipse Naginata Glaive (model_weapon_glaive_sun_disc)
// Description: Pole weapon bearing a wide sweeping falchion blade counterbalanced with a radiant solar wheel.
function createGlaiveSunDisc(): THREE.Group {
  const group = new THREE.Group();

  const darkWoodHaft = mesh(new THREE.CylinderGeometry(0.034, 0.036, 1.3, 8), 0x2a2416);
  darkWoodHaft.position.y = 0.65;

  const brassSunDiscTsuba = glowMesh(new THREE.CylinderGeometry(0.14, 0.14, 0.03, 8), 0xf59e0b, 1.6);
  brassSunDiscTsuba.position.y = 1.25;

  const sweepingGlaiveBlade = mesh(new THREE.CylinderGeometry(0.22, 0.22, 0.65, 3), 0xcbd5e1);
  sweepingGlaiveBlade.position.set(0.08, 1.62, 0);
  sweepingGlaiveBlade.rotation.z = THREE.MathUtils.degToRad(-15);

  const sunRuneSpine = glowMesh(new THREE.BoxGeometry(0.02, 0.5, 0.02), 0xf59e0b, 2.2);
  sunRuneSpine.position.set(0.03, 1.6, 0);

  group.add(darkWoodHaft, brassSunDiscTsuba, sweepingGlaiveBlade, sunRuneSpine);
  return group;
}

// Model: Aboriginal Spiked Kylle Boomerang (model_weapon_boomerang_kylle_spiked)
// Description: Heavy curved hardwood aerodynamics weapon with barbed ironwood claws on both tips.
function createBoomerangKylleSpiked(): THREE.Group {
  const group = new THREE.Group();

  const centralElbow = mesh(new THREE.BoxGeometry(0.14, 0.12, 0.04), 0x3f3319);
  centralElbow.position.y = 0.5;

  const leftWing = mesh(new THREE.BoxGeometry(0.08, 0.42, 0.035), 0x2a2416);
  leftWing.position.set(-0.18, 0.35, 0);
  leftWing.rotation.z = THREE.MathUtils.degToRad(45);

  const rightWing = mesh(new THREE.BoxGeometry(0.08, 0.42, 0.035), 0x2a2416);
  rightWing.position.set(0.18, 0.35, 0);
  rightWing.rotation.z = THREE.MathUtils.degToRad(-45);

  const leftBarbedTip = mesh(new THREE.ConeGeometry(0.04, 0.14, 3), 0x090d16);
  leftBarbedTip.position.set(-0.34, 0.18, 0);
  leftBarbedTip.rotation.z = THREE.MathUtils.degToRad(135);

  const rightBarbedTip = mesh(new THREE.ConeGeometry(0.04, 0.14, 3), 0x090d16);
  rightBarbedTip.position.set(0.34, 0.18, 0);
  rightBarbedTip.rotation.z = THREE.MathUtils.degToRad(-135);

  const whirlwindGlyph = glowMesh(new THREE.OctahedronGeometry(0.045, 0), 0x06b6d4, 2.2);
  whirlwindGlyph.position.set(0, 0.5, 0.025);
  whirlwindGlyph.rotation.y = THREE.MathUtils.degToRad(45);

  group.add(centralElbow, leftWing, rightWing, leftBarbedTip, rightBarbedTip, whirlwindGlyph);
  return group;
}

// Model: Cursed Butchering Cleaver (model_weapon_cleaver_cannibal)
// Description: Crude, heavy steel slaughter cleaver notched from bone impact with leather finger loops.
function createCleaverCannibal(): THREE.Group {
  const group = new THREE.Group();

  const boundGrip = mesh(new THREE.CylinderGeometry(0.03, 0.032, 0.24, 7), 0x6e4720);
  boundGrip.position.y = 0.14;

  const thickSpine = mesh(new THREE.BoxGeometry(0.05, 0.55, 0.04), 0x334155);
  thickSpine.position.set(-0.08, 0.48, 0);

  const broadChoppingFace = mesh(new THREE.BoxGeometry(0.22, 0.52, 0.02), 0xcbd5e1);
  broadChoppingFace.position.set(0.03, 0.48, 0);

  const meatHookTip = mesh(new THREE.ConeGeometry(0.04, 0.12, 3), 0xcbd5e1);
  meatHookTip.position.set(0.14, 0.74, 0);
  meatHookTip.rotation.z = THREE.MathUtils.degToRad(-45);

  const butcherStain = glowMesh(new THREE.BoxGeometry(0.12, 0.35, 0.025), 0xb91c1c, 1.8);
  butcherStain.position.set(0.03, 0.48, 0);

  group.add(boundGrip, thickSpine, broadChoppingFace, meatHookTip, butcherStain);
  return group;
}

// Model: Shrunken Head Totem Pike (model_weapon_pike_shrunken_head)
// Description: Long bamboo war pike crowned with a shrunken enemy skull, raven quills, and a needle spearhead.
function createPikeShrunkenHead(): THREE.Group {
  const group = new THREE.Group();

  const brassButtCap = mesh(new THREE.CylinderGeometry(0.035, 0.035, 0.12, 6), 0xb45309);
  brassButtCap.position.y = 0.06;

  const darkBambooShaft = mesh(new THREE.CylinderGeometry(0.032, 0.035, 1.6, 8), 0x5a4a2a);
  darkBambooShaft.position.y = 0.9;

  const shrunkenHeadTotem = mesh(new THREE.SphereGeometry(0.09, 6, 4), 0x3f3319);
  shrunkenHeadTotem.position.y = 1.62;

  const glowingAmberEye = glowMesh(new THREE.OctahedronGeometry(0.035, 0), 0xf59e0b, 2.5);
  glowingAmberEye.position.set(0, 1.64, 0.08);

  const boneNeedleSpear = mesh(new THREE.ConeGeometry(0.045, 0.38, 4), 0xcbd5e1);
  boneNeedleSpear.position.y = 1.9;
  boneNeedleSpear.rotation.y = THREE.MathUtils.degToRad(45);

  group.add(brassButtCap, darkBambooShaft, shrunkenHeadTotem, glowingAmberEye, boneNeedleSpear);
  return group;
}

// Model: Repeating Ironwood Crossbow (model_weapon_crossbow_repeater_jungle)
// Description: Automatic lever-action wooden crossbow with vertical poison dart hopper and spring steel prod.
function createCrossbowRepeaterJungle(): THREE.Group {
  const group = new THREE.Group();

  const heavyWalnutStock = mesh(new THREE.BoxGeometry(0.09, 0.16, 0.7), 0x2a2416);
  heavyWalnutStock.position.y = 0.3;

  const leverPump = mesh(new THREE.BoxGeometry(0.05, 0.22, 0.08), 0x6e4720);
  leverPump.position.set(0, 0.16, -0.1);
  leverPump.rotation.x = THREE.MathUtils.degToRad(20);

  const poisonDartHopper = mesh(new THREE.BoxGeometry(0.08, 0.24, 0.35), 0x3f3319);
  poisonDartHopper.position.set(0, 0.46, 0.08);

  const laminatedSteelBowProd = mesh(new THREE.BoxGeometry(0.75, 0.04, 0.08), 0x475569);
  laminatedSteelBowProd.position.set(0, 0.34, 0.35);

  const windRuneCore = glowMesh(new THREE.OctahedronGeometry(0.04, 0), 0x06b6d4, 2.2);
  windRuneCore.position.set(0, 0.42, 0.36);
  windRuneCore.rotation.y = THREE.MathUtils.degToRad(45);

  group.add(heavyWalnutStock, leverPump, poisonDartHopper, laminatedSteelBowProd, windRuneCore);
  return group;
}

// Model: Conquistador Cup-Hilt Rapier (model_weapon_rapier_cup_hilt)
// Description: Renaissance naval rapier with deeply chiseled hemispherical cup guard and diamond-section thrusting blade.
function createRapierCupHilt(): THREE.Group {
  const group = new THREE.Group();

  const facetedPlumPommel = mesh(new THREE.OctahedronGeometry(0.045, 0), 0xcbd5e1);
  facetedPlumPommel.position.y = 0.05;
  facetedPlumPommel.rotation.y = THREE.MathUtils.degToRad(45);

  const spiralWireGrip = mesh(new THREE.CylinderGeometry(0.022, 0.024, 0.22, 8), 0x1c1917);
  spiralWireGrip.position.y = 0.18;

  const piercedSteelCup = mesh(new THREE.SphereGeometry(0.12, 7, 4), 0x94a3b8);
  piercedSteelCup.position.set(0, 0.26, 0.02);

  const longStraightQuillons = mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.32, 5), 0xcbd5e1);
  longStraightQuillons.position.y = 0.3;
  longStraightQuillons.rotation.z = THREE.MathUtils.degToRad(90);

  const needleDiamondBlade = mesh(new THREE.BoxGeometry(0.035, 0.95, 0.025), 0xe2e8f0);
  needleDiamondBlade.position.y = 0.8;

  const needleStilettoTip = mesh(new THREE.ConeGeometry(0.022, 0.18, 4), 0xcbd5e1);
  needleStilettoTip.position.y = 1.34;
  needleStilettoTip.rotation.y = THREE.MathUtils.degToRad(45);

  group.add(facetedPlumPommel, spiralWireGrip, piercedSteelCup, longStraightQuillons, needleDiamondBlade, needleStilettoTip);
  return group;
}

// Model: Abyssal Coral Trident (model_weapon_trident_coral_abyssal)
// Description: Ancient marine trident forged from calcified staghorn coral branches that paralyze on contact.
function createTridentCoralAbyssal(): THREE.Group {
  const group = new THREE.Group();

  const petrifiedCoralShaft = mesh(new THREE.CylinderGeometry(0.038, 0.042, 1.5, 8), 0x0e7490);
  petrifiedCoralShaft.position.y = 0.75;

  const barnacleSocket = mesh(new THREE.BoxGeometry(0.22, 0.14, 0.1), 0x0891b2);
  barnacleSocket.position.y = 1.55;

  const centerProng = mesh(new THREE.ConeGeometry(0.045, 0.45, 4), 0xf43f5e);
  centerProng.position.y = 1.82;
  centerProng.rotation.y = THREE.MathUtils.degToRad(45);

  const leftProng = mesh(new THREE.ConeGeometry(0.04, 0.38, 4), 0xfb7185);
  leftProng.position.set(-0.16, 1.76, 0);
  leftProng.rotation.z = THREE.MathUtils.degToRad(-10);

  const rightProng = mesh(new THREE.ConeGeometry(0.04, 0.38, 4), 0xfb7185);
  rightProng.position.set(0.16, 1.76, 0);
  rightProng.rotation.z = THREE.MathUtils.degToRad(10);

  const bioluminescentPearl = glowMesh(new THREE.OctahedronGeometry(0.065, 0), 0x06b6d4, 2.8);
  bioluminescentPearl.position.set(0, 1.55, 0.06);
  bioluminescentPearl.rotation.y = THREE.MathUtils.degToRad(45);

  group.add(petrifiedCoralShaft, barnacleSocket, centerProng, leftProng, rightProng, bioluminescentPearl);
  return group;
}

// Model: Cursed Buccaneer Flintlock (model_weapon_pistol_flintlock_cursed)
// Description: Carved ivory-grip sea pistol with etched silver octagonal barrel and spectral green flash-pan.
function createPistolFlintlockCursed(): THREE.Group {
  const group = new THREE.Group();

  const walrusIvoryGrip = mesh(new THREE.BoxGeometry(0.08, 0.18, 0.15), 0xd4c7b0);
  walrusIvoryGrip.position.set(0, 0.2, -0.12);
  walrusIvoryGrip.rotation.x = THREE.MathUtils.degToRad(25);

  const silverLock = mesh(new THREE.BoxGeometry(0.1, 0.1, 0.18), 0xcbd5e1);
  silverLock.position.set(0, 0.28, 0.02);

  const octagonalBarrel = mesh(new THREE.CylinderGeometry(0.038, 0.042, 0.42, 8), 0x94a3b8);
  octagonalBarrel.position.set(0, 0.32, 0.28);
  octagonalBarrel.rotation.x = THREE.MathUtils.degToRad(90);

  const greenSoulFlint = glowMesh(new THREE.OctahedronGeometry(0.035, 0), 0x10b981, 2.6);
  greenSoulFlint.position.set(0.04, 0.38, 0);
  greenSoulFlint.rotation.y = THREE.MathUtils.degToRad(45);

  const curvedTrigger = mesh(new THREE.TorusGeometry(0.035, 0.008, 4, 6), 0x475569);
  curvedTrigger.position.set(0, 0.2, 0.02);
  curvedTrigger.rotation.y = THREE.MathUtils.degToRad(90);

  group.add(walrusIvoryGrip, silverLock, octagonalBarrel, greenSoulFlint, curvedTrigger);
  return group;
}

// Model: Inti Solar Priest Scepter (model_weapon_scepter_sun_inti)
// Description: Heavy solid gold royal rod topped with a radiating solar crown and glowing amber core.
function createScepterSunInti(): THREE.Group {
  const group = new THREE.Group();

  const steppedGoldBase = mesh(new THREE.CylinderGeometry(0.04, 0.05, 0.12, 8), 0xb45309);
  steppedGoldBase.position.y = 0.06;

  const flutedGoldRod = mesh(new THREE.CylinderGeometry(0.035, 0.038, 0.85, 8), 0xf59e0b);
  flutedGoldRod.position.y = 0.52;

  const rubyInlayCollar = mesh(new THREE.TorusGeometry(0.055, 0.015, 4, 8), 0xef4444);
  rubyInlayCollar.position.y = 0.85;
  rubyInlayCollar.rotation.x = THREE.MathUtils.degToRad(90);

  const sunBurstCrown = mesh(new THREE.CylinderGeometry(0.18, 0.18, 0.04, 10), 0xf59e0b);
  sunBurstCrown.position.y = 1.05;

  const sunGemCore = glowMesh(new THREE.OctahedronGeometry(0.085, 0), 0xfde047, 3.2);
  sunGemCore.position.y = 1.05;
  sunGemCore.rotation.y = THREE.MathUtils.degToRad(45);

  group.add(steppedGoldBase, flutedGoldRod, rubyInlayCollar, sunBurstCrown, sunGemCore);
  return group;
}

// Model: Crocodilian Tail Bone Warclub (model_weapon_club_caiman_tail)
// Description: Reptilian war mace shaped from reinforced caiman scutes, bone spikes, and leather wraps.
function createClubCaimanTail(): THREE.Group {
  const group = new THREE.Group();

  const hideWrapGrip = mesh(new THREE.CylinderGeometry(0.035, 0.038, 0.28, 7), 0x6e4720);
  hideWrapGrip.position.y = 0.14;

  const vertebralColumn = mesh(new THREE.CylinderGeometry(0.065, 0.045, 0.75, 7), 0x166534);
  vertebralColumn.position.y = 0.62;

  const osteodermScute1 = mesh(new THREE.ConeGeometry(0.045, 0.14, 3), 0x0f172a);
  osteodermScute1.position.set(-0.07, 0.45, 0);
  osteodermScute1.rotation.z = THREE.MathUtils.degToRad(90);

  const osteodermScute2 = mesh(new THREE.ConeGeometry(0.05, 0.15, 3), 0x0f172a);
  osteodermScute2.position.set(0.07, 0.6, 0);
  osteodermScute2.rotation.z = THREE.MathUtils.degToRad(-90);

  const osteodermScute3 = mesh(new THREE.ConeGeometry(0.055, 0.16, 3), 0x0f172a);
  osteodermScute3.position.set(-0.08, 0.75, 0);
  osteodermScute3.rotation.z = THREE.MathUtils.degToRad(90);

  const spikedTip = mesh(new THREE.ConeGeometry(0.06, 0.25, 4), 0x090d16);
  spikedTip.position.y = 1.08;
  spikedTip.rotation.y = THREE.MathUtils.degToRad(45);

  group.add(hideWrapGrip, vertebralColumn, osteodermScute1, osteodermScute2, osteodermScute3, spikedTip);
  return group;
}

// Model: Chupacabra Spine Stiletto (model_weapon_stiletto_chupacabra_quill)
// Description: Hollow bone stiletto made from a legendary desert beast quill that siphons blood on contact.
function createStilettoChupacabraQuill(): THREE.Group {
  const group = new THREE.Group();

  const beastClawPommel = mesh(new THREE.ConeGeometry(0.035, 0.08, 3), 0x2a2416);
  beastClawPommel.position.y = 0.04;
  beastClawPommel.rotation.x = THREE.MathUtils.degToRad(180);

  const sinewGrip = mesh(new THREE.CylinderGeometry(0.022, 0.024, 0.18, 6), 0x7f1d1d);
  sinewGrip.position.y = 0.14;

  const needleQuillBlade = mesh(new THREE.ConeGeometry(0.032, 0.65, 4), 0xcbd5e1);
  needleQuillBlade.position.y = 0.52;
  needleQuillBlade.rotation.y = THREE.MathUtils.degToRad(45);

  const hollowBloodVein = glowMesh(new THREE.CylinderGeometry(0.01, 0.01, 0.55, 4), 0xef4444, 2.8);
  hollowBloodVein.position.y = 0.5;

  group.add(beastClawPommel, sinewGrip, needleQuillBlade, hollowBloodVein);
  return group;
}

// Model: Volcanic Crescent Greataxe (model_weapon_greataxe_obsidian_crescent)
// Description: Two-handed battleaxe with massive mirrored black glass crescent blades bound with copper rings.
function createGreataxeObsidianCrescent(): THREE.Group {
  const group = new THREE.Group();

  const ironwoodHaft = mesh(new THREE.CylinderGeometry(0.038, 0.042, 1.25, 8), 0x2a2416);
  ironwoodHaft.position.y = 0.625;

  const copperBindingCollar = mesh(new THREE.BoxGeometry(0.14, 0.22, 0.12), 0xb45309);
  copperBindingCollar.position.y = 1.05;

  const obsidianCrescentL = mesh(new THREE.CylinderGeometry(0.38, 0.38, 0.038, 3), 0x090d16);
  obsidianCrescentL.position.set(-0.25, 1.05, 0);
  obsidianCrescentL.rotation.z = THREE.MathUtils.degToRad(90);

  const obsidianCrescentR = mesh(new THREE.CylinderGeometry(0.38, 0.38, 0.038, 3), 0x090d16);
  obsidianCrescentR.position.set(0.25, 1.05, 0);
  obsidianCrescentR.rotation.z = THREE.MathUtils.degToRad(-90);

  const fissureHeartGem = glowMesh(new THREE.OctahedronGeometry(0.075, 0), 0xf97316, 2.8);
  fissureHeartGem.position.set(0, 1.05, 0.07);
  fissureHeartGem.rotation.y = THREE.MathUtils.degToRad(45);

  const beakSpike = mesh(new THREE.ConeGeometry(0.045, 0.22, 4), 0x334155);
  beakSpike.position.y = 1.28;
  beakSpike.rotation.y = THREE.MathUtils.degToRad(45);

  group.add(ironwoodHaft, copperBindingCollar, obsidianCrescentL, obsidianCrescentR, fissureHeartGem, beakSpike);
  return group;
}

// Model: Arachnid Fang Katar (model_weapon_katar_spider_fang)
// Description: Horizontal grip push dagger flanked by twin hollow venomous tarantula chelicerae fangs.
function createKatarSpiderFang(): THREE.Group {
  const group = new THREE.Group();

  const gripCrossbar1 = mesh(new THREE.CylinderGeometry(0.018, 0.018, 0.14, 6), 0x1c1917);
  gripCrossbar1.position.y = 0.12;
  gripCrossbar1.rotation.z = THREE.MathUtils.degToRad(90);

  const gripCrossbar2 = mesh(new THREE.CylinderGeometry(0.018, 0.018, 0.14, 6), 0x1c1917);
  gripCrossbar2.position.y = 0.18;
  gripCrossbar2.rotation.z = THREE.MathUtils.degToRad(90);

  const sideRailL = mesh(new THREE.BoxGeometry(0.02, 0.28, 0.04), 0x334155);
  sideRailL.position.set(-0.08, 0.16, 0);

  const sideRailR = mesh(new THREE.BoxGeometry(0.02, 0.28, 0.04), 0x334155);
  sideRailR.position.set(0.08, 0.16, 0);

  const chitinFangL = mesh(new THREE.ConeGeometry(0.04, 0.42, 3), 0x090d16);
  chitinFangL.position.set(-0.05, 0.48, 0);
  chitinFangL.rotation.z = THREE.MathUtils.degToRad(-8);

  const chitinFangR = mesh(new THREE.ConeGeometry(0.04, 0.42, 3), 0x090d16);
  chitinFangR.position.set(0.05, 0.48, 0);
  chitinFangR.rotation.z = THREE.MathUtils.degToRad(8);

  const venomSacGem = glowMesh(new THREE.OctahedronGeometry(0.05, 0), 0x10b981, 2.6);
  venomSacGem.position.y = 0.32;
  venomSacGem.rotation.y = THREE.MathUtils.degToRad(45);

  group.add(gripCrossbar1, gripCrossbar2, sideRailL, sideRailR, chitinFangL, chitinFangR, venomSacGem);
  return group;
}

// Model: Banded Ironwood War Cudgel (model_weapon_cudgel_ironwood)
// Description: Heavy bludgeon carved from dense heartwood, reinforced with iron bands and shark-tooth spikes.
function createCudgelIronwood(): THREE.Group {
  const group = new THREE.Group();

  const weightedWoodPommel = mesh(new THREE.CylinderGeometry(0.045, 0.05, 0.08, 7), 0x3f3319);
  weightedWoodPommel.position.y = 0.04;

  const rawhideGrip = mesh(new THREE.CylinderGeometry(0.032, 0.035, 0.35, 8), 0x6e4720);
  rawhideGrip.position.y = 0.22;

  const flutedHeartwoodHaft = mesh(new THREE.CylinderGeometry(0.075, 0.04, 0.75, 8), 0x2a2416);
  flutedHeartwoodHaft.position.y = 0.72;

  const forgedIronBand1 = mesh(new THREE.TorusGeometry(0.065, 0.015, 4, 8), 0x475569);
  forgedIronBand1.position.y = 0.65;
  forgedIronBand1.rotation.x = THREE.MathUtils.degToRad(90);

  const forgedIronBand2 = mesh(new THREE.TorusGeometry(0.075, 0.015, 4, 8), 0x475569);
  forgedIronBand2.position.y = 0.9;
  forgedIronBand2.rotation.x = THREE.MathUtils.degToRad(90);

  const sharkToothSpike1 = mesh(new THREE.ConeGeometry(0.03, 0.12, 3), 0xf8fafc);
  sharkToothSpike1.position.set(-0.08, 0.85, 0);
  sharkToothSpike1.rotation.z = THREE.MathUtils.degToRad(90);

  const sharkToothSpike2 = mesh(new THREE.ConeGeometry(0.03, 0.12, 3), 0xf8fafc);
  sharkToothSpike2.position.set(0.08, 0.85, 0);
  sharkToothSpike2.rotation.z = THREE.MathUtils.degToRad(-90);

  const bluntCrownStud = mesh(new THREE.OctahedronGeometry(0.05, 0), 0xcbd5e1);
  bluntCrownStud.position.y = 1.12;
  bluntCrownStud.rotation.y = THREE.MathUtils.degToRad(45);

  group.add(weightedWoodPommel, rawhideGrip, flutedHeartwoodHaft, forgedIronBand1, forgedIronBand2, sharkToothSpike1, sharkToothSpike2, bluntCrownStud);
  return group;
}

// Model: Carved Totem Polearm (model_weapon_halberd_tiki_totem)
// Description: Ceremonial teak polearm crowned with a grimacing grimace-mask spearhead and hooked crescent blade.
function createHalberdTikiTotem(): THREE.Group {
  const group = new THREE.Group();

  const bronzeButtSpike = mesh(new THREE.ConeGeometry(0.035, 0.14, 4), 0xb45309);
  bronzeButtSpike.position.y = 0.07;
  bronzeButtSpike.rotation.x = THREE.MathUtils.degToRad(180);

  const teakShaft = mesh(new THREE.CylinderGeometry(0.03, 0.032, 1.45, 7), 0x5a4a2a);
  teakShaft.position.y = 0.82;

  const carvedTotemSocket = mesh(new THREE.BoxGeometry(0.14, 0.28, 0.12), 0x2a2416);
  carvedTotemSocket.position.y = 1.48;

  const obsidianSpearTip = mesh(new THREE.ConeGeometry(0.06, 0.38, 4), 0x090d16);
  obsidianSpearTip.position.y = 1.78;
  obsidianSpearTip.rotation.y = THREE.MathUtils.degToRad(45);

  const hookedAxeCrescent = mesh(new THREE.CylinderGeometry(0.28, 0.28, 0.035, 3), 0x0f172a);
  hookedAxeCrescent.position.set(-0.18, 1.48, 0);
  hookedAxeCrescent.rotation.z = THREE.MathUtils.degToRad(90);

  const soulEyeCore = glowMesh(new THREE.OctahedronGeometry(0.04, 0), 0x06b6d4, 2.8);
  soulEyeCore.position.set(0, 1.48, 0.08);
  soulEyeCore.rotation.y = THREE.MathUtils.degToRad(45);

  group.add(bronzeButtSpike, teakShaft, carvedTotemSocket, obsidianSpearTip, hookedAxeCrescent, soulEyeCore);
  return group;
}

// Model: Split-Bamboo Heavy Arbalest (model_weapon_arbalest_bamboo)
// Description: Recurve siege crossbow framed from lashing bamboo laths, bone trigger nut, and broadhead bolt rail.
function createArbalestBamboo(): THREE.Group {
  const group = new THREE.Group();

  const teakStockTrough = mesh(new THREE.BoxGeometry(0.09, 0.12, 0.85), 0x3f3319);
  teakStockTrough.position.y = 0.25;

  const curvedShoulderRest = mesh(new THREE.BoxGeometry(0.11, 0.2, 0.15), 0x2a2416);
  curvedShoulderRest.position.set(0, 0.25, -0.42);
  curvedShoulderRest.rotation.x = THREE.MathUtils.degToRad(-15);

  const bambooProdLeft = mesh(new THREE.CylinderGeometry(0.02, 0.035, 0.65, 6), 0x16a34a);
  bambooProdLeft.position.set(-0.3, 0.28, 0.38);
  bambooProdLeft.rotation.y = THREE.MathUtils.degToRad(25);
  bambooProdLeft.rotation.z = THREE.MathUtils.degToRad(80);

  const bambooProdRight = mesh(new THREE.CylinderGeometry(0.02, 0.035, 0.65, 6), 0x16a34a);
  bambooProdRight.position.set(0.3, 0.28, 0.38);
  bambooProdRight.rotation.y = THREE.MathUtils.degToRad(-25);
  bambooProdRight.rotation.z = THREE.MathUtils.degToRad(-80);

  const bronzeFootStirrup = mesh(new THREE.TorusGeometry(0.12, 0.015, 4, 8), 0xb45309);
  bronzeFootStirrup.position.set(0, 0.25, 0.52);
  bronzeFootStirrup.rotation.x = THREE.MathUtils.degToRad(90);

  const poisonBroadheadBolt = glowMesh(new THREE.CylinderGeometry(0.012, 0.015, 0.55, 4), 0x10b981, 2.4);
  poisonBroadheadBolt.position.set(0, 0.33, 0.18);
  poisonBroadheadBolt.rotation.x = THREE.MathUtils.degToRad(90);

  group.add(teakStockTrough, curvedShoulderRest, bambooProdLeft, bambooProdRight, bronzeFootStirrup, poisonBroadheadBolt);
  return group;
}

// Model: Mangrove Burl Morningstar (model_weapon_mace_mangrove_burl)
// Description: Dense gnarl of mangrove burl wood studded with knapped obsidian teeth and bound in climbing vines.
function createMaceMangroveBurl(): THREE.Group {
  const group = new THREE.Group();

  const vineGrip = mesh(new THREE.CylinderGeometry(0.03, 0.032, 0.35, 7), 0x166534);
  vineGrip.position.y = 0.2;

  const twistedWoodHaft = mesh(new THREE.CylinderGeometry(0.04, 0.032, 0.65, 6), 0x3f3319);
  twistedWoodHaft.position.y = 0.65;

  const massiveBurlSphere = mesh(new THREE.SphereGeometry(0.18, 7, 4), 0x2a2416);
  massiveBurlSphere.position.y = 1.05;

  const obsidianThorn1 = mesh(new THREE.ConeGeometry(0.04, 0.16, 3), 0x090d16);
  obsidianThorn1.position.set(-0.18, 1.05, 0);
  obsidianThorn1.rotation.z = THREE.MathUtils.degToRad(90);

  const obsidianThorn2 = mesh(new THREE.ConeGeometry(0.04, 0.16, 3), 0x090d16);
  obsidianThorn2.position.set(0.18, 1.05, 0);
  obsidianThorn2.rotation.z = THREE.MathUtils.degToRad(-90);

  const obsidianThorn3 = mesh(new THREE.ConeGeometry(0.04, 0.16, 3), 0x090d16);
  obsidianThorn3.position.set(0, 1.05, 0.18);
  obsidianThorn3.rotation.x = THREE.MathUtils.degToRad(90);

  const crownSpike = mesh(new THREE.ConeGeometry(0.045, 0.22, 4), 0xcbd5e1);
  crownSpike.position.y = 1.28;
  crownSpike.rotation.y = THREE.MathUtils.degToRad(45);

  group.add(vineGrip, twistedWoodHaft, massiveBurlSphere, obsidianThorn1, obsidianThorn2, obsidianThorn3, crownSpike);
  return group;
}

// Model: Thornwood Reaping Sickle (model_weapon_sickle_thornwood)
// Description: Curved harvesting sickle carved from petrified brier wood, armed with barbed plant thorns.
function createSickleThornwood(): THREE.Group {
  const group = new THREE.Group();

  const brierHandle = mesh(new THREE.CylinderGeometry(0.026, 0.03, 0.28, 6), 0x3f3319);
  brierHandle.position.y = 0.14;

  const copperFerrule = mesh(new THREE.TorusGeometry(0.036, 0.012, 4, 6), 0xb45309);
  copperFerrule.position.y = 0.28;
  copperFerrule.rotation.x = THREE.MathUtils.degToRad(90);

  const curvedSickleSpine = mesh(new THREE.CylinderGeometry(0.03, 0.035, 0.45, 6), 0x2a2416);
  curvedSickleSpine.position.set(-0.08, 0.48, 0);
  curvedSickleSpine.rotation.z = THREE.MathUtils.degToRad(-25);

  const hookedThornBlade = mesh(new THREE.CylinderGeometry(0.35, 0.35, 0.028, 3), 0x059669);
  hookedThornBlade.position.set(-0.2, 0.65, 0);
  hookedThornBlade.rotation.z = THREE.MathUtils.degToRad(-120);

  const poisonOrchidGem = glowMesh(new THREE.OctahedronGeometry(0.045, 0), 0xef4444, 2.8);
  poisonOrchidGem.position.set(-0.06, 0.32, 0.03);
  poisonOrchidGem.rotation.y = THREE.MathUtils.degToRad(45);

  group.add(brierHandle, copperFerrule, curvedSickleSpine, hookedThornBlade, poisonOrchidGem);
  return group;
}

// Model: Carved Snakewood Blowpipe (model_weapon_blowgun_snakewood)
// Description: Long precision blowpipe carved with spiraling serpent scales and a horn mouthpiece.
function createBlowgunSnakewood(): THREE.Group {
  const group = new THREE.Group();

  const buffaloHornMouthpiece = mesh(new THREE.ConeGeometry(0.05, 0.1, 6), 0x090d16);
  buffaloHornMouthpiece.position.y = 0.05;
  buffaloHornMouthpiece.rotation.x = THREE.MathUtils.degToRad(180);

  const snakewoodTube = mesh(new THREE.CylinderGeometry(0.02, 0.022, 1.45, 7), 0x5a4a2a);
  snakewoodTube.position.y = 0.8;

  const muzzleSerpentHead = mesh(new THREE.BoxGeometry(0.06, 0.12, 0.08), 0x166534);
  muzzleSerpentHead.position.y = 1.55;

  const viperEyeL = glowMesh(new THREE.OctahedronGeometry(0.025, 0), 0xef4444, 3);
  viperEyeL.position.set(-0.035, 1.56, 0.03);

  const viperEyeR = glowMesh(new THREE.OctahedronGeometry(0.025, 0), 0xef4444, 3);
  viperEyeR.position.set(0.035, 1.56, 0.03);

  group.add(buffaloHornMouthpiece, snakewoodTube, muzzleSerpentHead, viperEyeL, viperEyeR);
  return group;
}

// Model: Sacred Cedar Boar Spear (model_weapon_spear_cedar_boar)
// Description: Stout hardwood thrusting spear equipped with a brass lugged crossbar and leaf-shaped blade.
function createSpearCedarBoar(): THREE.Group {
  const group = new THREE.Group();

  const straightCedarShaft = mesh(new THREE.CylinderGeometry(0.028, 0.03, 1.5, 7), 0x8a7758);
  straightCedarShaft.position.y = 0.75;

  const brassStoppingLug = mesh(new THREE.CylinderGeometry(0.015, 0.015, 0.32, 5), 0xb45309);
  brassStoppingLug.position.y = 1.45;
  brassStoppingLug.rotation.z = THREE.MathUtils.degToRad(90);

  const leafSteelBlade = mesh(new THREE.ConeGeometry(0.065, 0.45, 4), 0x94a3b8);
  leafSteelBlade.position.y = 1.72;
  leafSteelBlade.rotation.y = THREE.MathUtils.degToRad(45);

  group.add(straightCedarShaft, brassStoppingLug, leafSteelBlade);
  return group;
}

// Model: Petrified Teak Broadaxe (model_weapon_battleaxe_petrified_teak)
// Description: Ancient mineralized ironwood axe with a razor-honed stone-grain bearded head and horn wedges.
function createBattleaxePetrifiedTeak(): THREE.Group {
  const group = new THREE.Group();

  const curvedAshHaft = mesh(new THREE.CylinderGeometry(0.034, 0.038, 1.15, 7), 0x6e4720);
  curvedAshHaft.position.y = 0.58;

  const petrifiedBeardedHead = mesh(new THREE.CylinderGeometry(0.38, 0.38, 0.045, 3), 0x1e293b);
  petrifiedBeardedHead.position.set(-0.18, 0.98, 0);
  petrifiedBeardedHead.rotation.z = THREE.MathUtils.degToRad(85);

  const crowbillSpike = mesh(new THREE.ConeGeometry(0.035, 0.22, 4), 0x090d16);
  crowbillSpike.position.set(0.15, 0.98, 0);
  crowbillSpike.rotation.z = THREE.MathUtils.degToRad(-90);

  const treeRingSoulGem = glowMesh(new THREE.OctahedronGeometry(0.05, 0), 0xf59e0b, 2.5);
  treeRingSoulGem.position.set(0, 0.98, 0.04);
  treeRingSoulGem.rotation.y = THREE.MathUtils.degToRad(45);

  group.add(curvedAshHaft, petrifiedBeardedHead, crowbillSpike, treeRingSoulGem);
  return group;
}

// Model: Driftwood Sea Anchor Maul (model_weapon_maul_driftwood_anchor)
// Description: Massive gnarled salt-encrusted driftwood stump bound to a rusted cast-iron anchor fluke.
function createMaulDriftwoodAnchor(): THREE.Group {
  const group = new THREE.Group();

  const thickOakHaft = mesh(new THREE.CylinderGeometry(0.045, 0.05, 1.25, 8), 0x78716c);
  thickOakHaft.position.y = 0.625;

  const forgedMooringRing = mesh(new THREE.TorusGeometry(0.08, 0.02, 4, 8), 0x475569);
  forgedMooringRing.position.y = 0.06;
  forgedMooringRing.rotation.x = THREE.MathUtils.degToRad(90);

  const gnarledBurlHead = mesh(new THREE.CylinderGeometry(0.18, 0.16, 0.35, 8), 0x57534e);
  gnarledBurlHead.position.y = 1.05;
  gnarledBurlHead.rotation.x = THREE.MathUtils.degToRad(90);

  const rustedAnchorFlukeL = mesh(new THREE.ConeGeometry(0.06, 0.38, 4), 0x334155);
  rustedAnchorFlukeL.position.set(-0.24, 1.05, 0);
  rustedAnchorFlukeL.rotation.z = THREE.MathUtils.degToRad(90);

  const rustedAnchorFlukeR = mesh(new THREE.ConeGeometry(0.06, 0.38, 4), 0x334155);
  rustedAnchorFlukeR.position.set(0.24, 1.05, 0);
  rustedAnchorFlukeR.rotation.z = THREE.MathUtils.degToRad(-90);

  group.add(thickOakHaft, forgedMooringRing, gnarledBurlHead, rustedAnchorFlukeL, rustedAnchorFlukeR);
  return group;
}

// Model: Quetzal Plume War Glaive (model_weapon_glaive_quetzal_plume)
// Description: Graceful sweeping pole-blade with aerodynamic hardwood shaft and vibrant quetzal feather tassels.
function createGlaiveQuetzalPlume(): THREE.Group {
  const group = new THREE.Group();

  const lacqueredBambooShaft = mesh(new THREE.CylinderGeometry(0.026, 0.028, 1.45, 7), 0x3f3319);
  lacqueredBambooShaft.position.y = 0.725;

  const sweptGlaiveBlade = mesh(new THREE.CylinderGeometry(0.45, 0.45, 0.03, 3), 0x10b981);
  sweptGlaiveBlade.position.set(-0.08, 1.55, 0);
  sweptGlaiveBlade.rotation.z = THREE.MathUtils.degToRad(45);

  const plumeTassel1 = mesh(new THREE.ConeGeometry(0.05, 0.35, 3), 0xef4444);
  plumeTassel1.position.set(0.06, 1.35, 0);
  plumeTassel1.rotation.z = THREE.MathUtils.degToRad(-15);

  const plumeTassel2 = mesh(new THREE.ConeGeometry(0.04, 0.3, 3), 0xf59e0b);
  plumeTassel2.position.set(0.08, 1.32, 0.04);
  plumeTassel2.rotation.x = THREE.MathUtils.degToRad(10);
  plumeTassel2.rotation.z = THREE.MathUtils.degToRad(-25);

  group.add(lacqueredBambooShaft, sweptGlaiveBlade, plumeTassel1, plumeTassel2);
  return group;
}

// Model: Splintered Wood Billhook (model_weapon_billhook_hickory)
// Description: Guerilla polearm with a curved hooked bill designed to rip enemy shields and unhorse cavalry.
function createBillhookHickory(): THREE.Group {
  const group = new THREE.Group();

  const hickoryHaft = mesh(new THREE.CylinderGeometry(0.03, 0.032, 1.35, 6), 0x8a7758);
  hickoryHaft.position.y = 0.675;

  const ironSocketCollar = mesh(new THREE.CylinderGeometry(0.038, 0.035, 0.18, 6), 0x334155);
  ironSocketCollar.position.y = 1.35;

  const hookedBeakBlade = mesh(new THREE.CylinderGeometry(0.32, 0.32, 0.032, 3), 0x64748b);
  hookedBeakBlade.position.set(-0.12, 1.5, 0);
  hookedBeakBlade.rotation.z = THREE.MathUtils.degToRad(-60);

  const thrustSpike = mesh(new THREE.ConeGeometry(0.03, 0.28, 4), 0x94a3b8);
  thrustSpike.position.y = 1.62;
  thrustSpike.rotation.y = THREE.MathUtils.degToRad(45);

  group.add(hickoryHaft, ironSocketCollar, hookedBeakBlade, thrustSpike);
  return group;
}

// Model: Bloodwood War Truncheon (model_weapon_baton_bloodwood_spikes)
// Description: Dense crimson bloodwood truncheon studded with faceted pyrite studs and leather lanyard.
function createBatonBloodwoodSpikes(): THREE.Group {
  const group = new THREE.Group();

  const groovedGrip = mesh(new THREE.CylinderGeometry(0.026, 0.03, 0.22, 7), 0x7f1d1d);
  groovedGrip.position.y = 0.12;

  const leatherWristLoop = mesh(new THREE.TorusGeometry(0.05, 0.008, 4, 6), 0x3f3319);
  leatherWristLoop.position.y = 0.02;
  leatherWristLoop.rotation.x = THREE.MathUtils.degToRad(90);

  const spikedShaft = mesh(new THREE.CylinderGeometry(0.045, 0.03, 0.65, 7), 0x991b1b);
  spikedShaft.position.y = 0.55;

  const pyriteStud1 = mesh(new THREE.OctahedronGeometry(0.035, 0), 0xf59e0b);
  pyriteStud1.position.set(-0.045, 0.65, 0);
  pyriteStud1.rotation.y = THREE.MathUtils.degToRad(45);

  const pyriteStud2 = mesh(new THREE.OctahedronGeometry(0.035, 0), 0xf59e0b);
  pyriteStud2.position.set(0.045, 0.65, 0);
  pyriteStud2.rotation.y = THREE.MathUtils.degToRad(45);

  const pyriteStud3 = mesh(new THREE.OctahedronGeometry(0.035, 0), 0xf59e0b);
  pyriteStud3.position.set(0, 0.78, 0.045);
  pyriteStud3.rotation.y = THREE.MathUtils.degToRad(45);

  group.add(groovedGrip, leatherWristLoop, spikedShaft, pyriteStud1, pyriteStud2, pyriteStud3);
  return group;
}

// Model: Hollow Reed Venom Stiletto (model_weapon_stiletto_poison_reed)
// Description: Concealed assassin stiletto fashioned from hardened bamboo reed with a toxic reservoir.
function createStilettoPoisonReed(): THREE.Group {
  const group = new THREE.Group();

  const stopperBead = mesh(new THREE.OctahedronGeometry(0.04, 0), 0x047857);
  stopperBead.position.y = 0.04;
  stopperBead.rotation.y = THREE.MathUtils.degToRad(45);

  const carvedCaneHilt = mesh(new THREE.CylinderGeometry(0.024, 0.025, 0.18, 6), 0x16a34a);
  carvedCaneHilt.position.y = 0.14;

  const bambooNeedleBlade = mesh(new THREE.ConeGeometry(0.025, 0.45, 4), 0xd97706);
  bambooNeedleBlade.position.y = 0.45;
  bambooNeedleBlade.rotation.y = THREE.MathUtils.degToRad(45);

  const curareCore = glowMesh(new THREE.CylinderGeometry(0.008, 0.008, 0.35, 4), 0x10b981, 2.8);
  curareCore.position.y = 0.45;

  group.add(stopperBead, carvedCaneHilt, bambooNeedleBlade, curareCore);
  return group;
}

// Model: Ancestral Totem Greatmaul (model_weapon_greatmaul_totem)
// Description: Two-handed war sledge carved from a colossal sacred log, portraying three guardian ancestor spirits.
function createGreatmaulTotem(): THREE.Group {
  const group = new THREE.Group();

  const twoHandedGrip = mesh(new THREE.CylinderGeometry(0.04, 0.042, 0.55, 8), 0x3f3319);
  twoHandedGrip.position.y = 0.3;

  const ironwoodHaft = mesh(new THREE.CylinderGeometry(0.045, 0.04, 0.85, 8), 0x2a2416);
  ironwoodHaft.position.y = 0.85;

  const cubicTotemHammerHead = mesh(new THREE.BoxGeometry(0.38, 0.32, 0.28), 0x5a4a2a);
  cubicTotemHammerHead.position.y = 1.25;

  const maskRuneEyeL = glowMesh(new THREE.OctahedronGeometry(0.04, 0), 0xef4444, 3);
  maskRuneEyeL.position.set(-0.08, 1.28, 0.15);

  const maskRuneEyeR = glowMesh(new THREE.OctahedronGeometry(0.04, 0), 0xef4444, 3);
  maskRuneEyeR.position.set(0.08, 1.28, 0.15);

  group.add(twoHandedGrip, ironwoodHaft, cubicTotemHammerHead, maskRuneEyeL, maskRuneEyeR);
  return group;
}

// Model: Triple Knot Cypress Flail (model_weapon_flail_cypress_knots)
// Description: Swamp warfare weapon featuring three spiked cypress root nodules hanging from braided sinew ropes.
function createFlailCypressKnots(): THREE.Group {
  const group = new THREE.Group();

  const leatherCappedHandle = mesh(new THREE.CylinderGeometry(0.028, 0.032, 0.38, 7), 0x3f3319);
  leatherCappedHandle.position.y = 0.2;

  const braidedSinewCord = mesh(new THREE.CylinderGeometry(0.015, 0.015, 0.35, 4), 0xca8a04);
  braidedSinewCord.position.set(0, 0.55, 0.08);
  braidedSinewCord.rotation.x = THREE.MathUtils.degToRad(25);

  const spikedRootBall1 = mesh(new THREE.SphereGeometry(0.1, 6, 4), 0x2a2416);
  spikedRootBall1.position.set(-0.08, 0.8, 0.16);

  const spikedRootBall2 = mesh(new THREE.SphereGeometry(0.09, 6, 4), 0x2a2416);
  spikedRootBall2.position.set(0.08, 0.8, 0.16);

  group.add(leatherCappedHandle, braidedSinewCord, spikedRootBall1, spikedRootBall2);
  return group;
}

// Model: Yew Sinew Recurve Warbow (model_weapon_bow_yew_sinew)
// Description: High-draw compound recurve warbow bound in snakeskin and reinforced with horn nocks.
function createBowYewSinew(): THREE.Group {
  const group = new THREE.Group();

  const centerRiserGrip = mesh(new THREE.BoxGeometry(0.05, 0.18, 0.06), 0x7f1d1d);
  centerRiserGrip.position.y = 0.5;

  const upperYewLimb = mesh(new THREE.CylinderGeometry(0.018, 0.025, 0.65, 6), 0xd97706);
  upperYewLimb.position.set(0, 0.82, -0.08);
  upperYewLimb.rotation.x = THREE.MathUtils.degToRad(18);

  const lowerYewLimb = mesh(new THREE.CylinderGeometry(0.025, 0.018, 0.65, 6), 0xd97706);
  lowerYewLimb.position.set(0, 0.18, -0.08);
  lowerYewLimb.rotation.x = THREE.MathUtils.degToRad(-18);

  const twistedSinewString = mesh(new THREE.CylinderGeometry(0.005, 0.005, 1.25, 3), 0xf8fafc);
  twistedSinewString.position.set(0, 0.5, -0.2);

  group.add(centerRiserGrip, upperYewLimb, lowerYewLimb, twistedSinewString);
  return group;
}

// Model: Gourd Soul-Rattle Mace (model_weapon_mace_soul_rattle)
// Description: Ceremonial mace crafted from a dried spirit gourd filled with consecrated bone dice and feathers.
function createMaceSoulRattle(): THREE.Group {
  const group = new THREE.Group();

  const ebonyGripHaft = mesh(new THREE.CylinderGeometry(0.028, 0.03, 0.55, 7), 0x090d16);
  ebonyGripHaft.position.y = 0.3;

  const spiritGourdGlobe = mesh(new THREE.SphereGeometry(0.16, 7, 4), 0xca8a04);
  spiritGourdGlobe.position.y = 0.72;

  const ancestorSpiritGem = glowMesh(new THREE.OctahedronGeometry(0.08, 0), 0x10b981, 3.2);
  ancestorSpiritGem.position.y = 0.72;
  ancestorSpiritGem.rotation.y = THREE.MathUtils.degToRad(45);

  const crownPlumes = mesh(new THREE.CylinderGeometry(0.22, 0.22, 0.02, 3), 0x0284c7);
  crownPlumes.position.y = 0.95;
  crownPlumes.rotation.z = THREE.MathUtils.degToRad(180);

  group.add(ebonyGripHaft, spiritGourdGlobe, ancestorSpiritGem, crownPlumes);
  return group;
}

// Model: Inti Solar Razor Chakram (model_weapon_chakram_sun_inti)
// Description: Aerodynamic throwing disc ring of razor gold brass inlaid with turquoise runic sunburst rays.
function createChakramSunInti(): THREE.Group {
  const group = new THREE.Group();

  const gripRingHole = mesh(new THREE.TorusGeometry(0.18, 0.02, 4, 10), 0xb45309);
  gripRingHole.position.y = 0.5;
  gripRingHole.rotation.x = THREE.MathUtils.degToRad(90);

  const razorBevelDisk = mesh(new THREE.CylinderGeometry(0.28, 0.28, 0.02, 10), 0xf59e0b);
  razorBevelDisk.position.y = 0.5;

  const solarTurquoiseSun = glowMesh(new THREE.OctahedronGeometry(0.07, 0), 0x06b6d4, 3.4);
  solarTurquoiseSun.position.set(0, 0.5, 0.02);
  solarTurquoiseSun.rotation.y = THREE.MathUtils.degToRad(45);

  group.add(gripRingHole, razorBevelDisk, solarTurquoiseSun);
  return group;
}

// Model: Ancestral Spirit Bell Mace (model_weapon_mace_ancestral_bell)
// Description: Heavy resonant bronze bell hung with woven talismans that banishes wraiths on every strike.
function createMaceAncestralBell(): THREE.Group {
  const group = new THREE.Group();

  const rosewoodHaft = mesh(new THREE.CylinderGeometry(0.035, 0.038, 0.85, 7), 0x581c87);
  rosewoodHaft.position.y = 0.45;

  const bronzeBellStriker = mesh(new THREE.ConeGeometry(0.2, 0.32, 7), 0xb45309);
  bronzeBellStriker.position.y = 0.98;
  bronzeBellStriker.rotation.x = THREE.MathUtils.degToRad(180);

  const holyClapperGem = glowMesh(new THREE.OctahedronGeometry(0.08, 0), 0xfacc15, 3.5);
  holyClapperGem.position.y = 0.88;
  holyClapperGem.rotation.y = THREE.MathUtils.degToRad(45);

  group.add(rosewoodHaft, bronzeBellStriker, holyClapperGem);
  return group;
}

// Model: Ghost-Feather Tessen War Fan (model_weapon_fan_ghost_feather)
// Description: Iron-spined folding battle fan hung with spectral heron feathers and razor obsidian ribs.
function createFanGhostFeather(): THREE.Group {
  const group = new THREE.Group();

  const brassRivetPivot = mesh(new THREE.CylinderGeometry(0.025, 0.025, 0.08, 6), 0xf59e0b);
  brassRivetPivot.position.y = 0.08;
  brassRivetPivot.rotation.z = THREE.MathUtils.degToRad(90);

  const outerIronGuardL = mesh(new THREE.BoxGeometry(0.03, 0.42, 0.015), 0x334155);
  outerIronGuardL.position.set(-0.15, 0.28, 0);
  outerIronGuardL.rotation.z = THREE.MathUtils.degToRad(25);

  const outerIronGuardR = mesh(new THREE.BoxGeometry(0.03, 0.42, 0.015), 0x334155);
  outerIronGuardR.position.set(0.15, 0.28, 0);
  outerIronGuardR.rotation.z = THREE.MathUtils.degToRad(-25);

  const spectralSilkLeaf = glowMesh(new THREE.CylinderGeometry(0.38, 0.38, 0.01, 3), 0x38bdf8, 2.5);
  spectralSilkLeaf.position.y = 0.35;

  group.add(brassRivetPivot, outerIronGuardL, outerIronGuardR, spectralSilkLeaf);
  return group;
}

// Model: Eclipse Amethyst Crescent Glaive (model_weapon_polearm_eclipse_crescent)
// Description: Two-handed lunar staff featuring a mirrored double-crescent blade and floating void amethyst.
function createPolearmEclipseCrescent(): THREE.Group {
  const group = new THREE.Group();

  const ebonyStaff = mesh(new THREE.CylinderGeometry(0.032, 0.035, 1.5, 8), 0x090d16);
  ebonyStaff.position.y = 0.75;

  const amethystCrescentBlade = mesh(new THREE.TorusGeometry(0.26, 0.025, 4, 8), 0x7c3aed);
  amethystCrescentBlade.position.y = 1.48;
  amethystCrescentBlade.rotation.x = THREE.MathUtils.degToRad(90);

  const floatingEclipseCore = glowMesh(new THREE.OctahedronGeometry(0.085, 0), 0xa855f7, 3.5);
  floatingEclipseCore.position.y = 1.48;
  floatingEclipseCore.rotation.y = THREE.MathUtils.degToRad(45);

  group.add(ebonyStaff, amethystCrescentBlade, floatingEclipseCore);
  return group;
}

// Model: Obsidian Soul Mirror Poleaxe (model_weapon_poleaxe_soul_mirror)
// Description: Heavy halberd whose axe face is a mirror-polished volcanic obsidian disc that traps spirits.
function createPoleaxeSoulMirror(): THREE.Group {
  const group = new THREE.Group();

  const braidedTeakShaft = mesh(new THREE.CylinderGeometry(0.035, 0.038, 1.4, 7), 0x3f3319);
  braidedTeakShaft.position.y = 0.7;

  const polishedObsidianMirror = mesh(new THREE.CylinderGeometry(0.22, 0.22, 0.035, 8), 0x090d16);
  polishedObsidianMirror.position.set(-0.18, 1.35, 0);
  polishedObsidianMirror.rotation.z = THREE.MathUtils.degToRad(90);

  const copperMirrorBezel = mesh(new THREE.TorusGeometry(0.23, 0.015, 4, 8), 0xb45309);
  copperMirrorBezel.position.set(-0.18, 1.35, 0);
  copperMirrorBezel.rotation.y = THREE.MathUtils.degToRad(90);

  const topArmorPiercer = mesh(new THREE.ConeGeometry(0.045, 0.35, 4), 0xcbd5e1);
  topArmorPiercer.position.y = 1.58;
  topArmorPiercer.rotation.y = THREE.MathUtils.degToRad(45);

  group.add(braidedTeakShaft, polishedObsidianMirror, copperMirrorBezel, topArmorPiercer);
  return group;
}

// Model: Celestial Meteorite Spud (model_weapon_spud_meteorite_blade)
// Description: Chiseled stela spear made from extraterrestrial nickel-iron meteoric meteorite found in a cenote.
function createSpudMeteoriteBlade(): THREE.Group {
  const group = new THREE.Group();

  const ashWoodHaft = mesh(new THREE.CylinderGeometry(0.032, 0.035, 1.35, 6), 0x57534e);
  ashWoodHaft.position.y = 0.68;

  const meteoricChiselHead = mesh(new THREE.BoxGeometry(0.12, 0.45, 0.04), 0x0f172a);
  meteoricChiselHead.position.y = 1.52;

  const pulsingCosmicCore = glowMesh(new THREE.OctahedronGeometry(0.06, 0), 0x38bdf8, 3.5);
  pulsingCosmicCore.position.set(0, 1.45, 0.04);
  pulsingCosmicCore.rotation.y = THREE.MathUtils.degToRad(45);

  group.add(ashWoodHaft, meteoricChiselHead, pulsingCosmicCore);
  return group;
}

// Model: Rainmaker Thunder Crook (model_weapon_staff_rainmaker_crook)
// Description: Spiraling water-mage staff topped with a spiraling lightning coil and roaring storm sapphire.
function createStaffRainmakerCrook(): THREE.Group {
  const group = new THREE.Group();

  const driftwoodStaffPole = mesh(new THREE.CylinderGeometry(0.03, 0.035, 1.45, 7), 0x2a2416);
  driftwoodStaffPole.position.y = 0.725;

  const stormSpiralCrook = mesh(new THREE.TorusGeometry(0.18, 0.03, 4, 8), 0x0284c7);
  stormSpiralCrook.position.y = 1.45;
  stormSpiralCrook.rotation.y = THREE.MathUtils.degToRad(90);

  const lightningSapphire = glowMesh(new THREE.OctahedronGeometry(0.09, 0), 0x06b6d4, 3.8);
  lightningSapphire.position.y = 1.45;
  lightningSapphire.rotation.y = THREE.MathUtils.degToRad(45);

  group.add(driftwoodStaffPole, stormSpiralCrook, lightningSapphire);
  return group;
}

// Model: Razor Consecration Aspergillum (model_weapon_aspergillum_holy_razor)
// Description: Spiked liturgical sprinkling mace that expels caustic blessed water from serrated hollow chambers.
function createAspergillumHolyRazor(): THREE.Group {
  const group = new THREE.Group();

  const silverFlutedGrip = mesh(new THREE.CylinderGeometry(0.028, 0.03, 0.35, 8), 0xcbd5e1);
  silverFlutedGrip.position.y = 0.2;

  const perforatedHolyGlobe = mesh(new THREE.SphereGeometry(0.14, 8, 5), 0xf59e0b);
  perforatedHolyGlobe.position.y = 0.65;

  const blessedLightCore = glowMesh(new THREE.OctahedronGeometry(0.075, 0), 0x38bdf8, 3.2);
  blessedLightCore.position.y = 0.65;
  blessedLightCore.rotation.y = THREE.MathUtils.degToRad(45);

  group.add(silverFlutedGrip, perforatedHolyGlobe, blessedLightCore);
  return group;
}

// Model: Shamanic Dreamcatcher Dart (model_weapon_dart_dreamcatcher)
// Description: Aerodynamic war javelin strung with a willow hoop web that ensnares enemy shadows.
function createDartDreamcatcher(): THREE.Group {
  const group = new THREE.Group();

  const cedarDartShaft = mesh(new THREE.CylinderGeometry(0.02, 0.022, 1.15, 6), 0x8a7758);
  cedarDartShaft.position.y = 0.58;

  const willowWebHoop = mesh(new THREE.TorusGeometry(0.16, 0.012, 4, 8), 0x3f3319);
  willowWebHoop.position.y = 0.95;
  willowWebHoop.rotation.x = THREE.MathUtils.degToRad(90);

  const turquoiseSpiderBead = glowMesh(new THREE.OctahedronGeometry(0.04, 0), 0x10b981, 2.8);
  turquoiseSpiderBead.position.y = 0.95;
  turquoiseSpiderBead.rotation.y = THREE.MathUtils.degToRad(45);

  const boneNeedleTip = mesh(new THREE.ConeGeometry(0.03, 0.25, 4), 0xf8fafc);
  boneNeedleTip.position.y = 1.25;
  boneNeedleTip.rotation.y = THREE.MathUtils.degToRad(45);

  group.add(cedarDartShaft, willowWebHoop, turquoiseSpiderBead, boneNeedleTip);
  return group;
}

// Model: Consecrated Jade Lotus Rapier (model_weapon_rapier_lotus_jade)
// Description: Elven-grade thrusting blade with a blooming jade lotus basket guard and needle stiletto fuller.
function createRapierLotusJade(): THREE.Group {
  const group = new THREE.Group();

  const sharkskinGrip = mesh(new THREE.CylinderGeometry(0.022, 0.025, 0.22, 8), 0x064e3b);
  sharkskinGrip.position.y = 0.14;

  const lotusPetalBasket = mesh(new THREE.SphereGeometry(0.12, 6, 4), 0x10b981);
  lotusPetalBasket.position.y = 0.25;

  const needleRapierSpine = mesh(new THREE.CylinderGeometry(0.01, 0.018, 0.95, 4), 0xcbd5e1);
  needleRapierSpine.position.y = 0.75;

  const lotusDewRune = glowMesh(new THREE.OctahedronGeometry(0.035, 0), 0x34d399, 3);
  lotusDewRune.position.y = 0.32;
  lotusDewRune.rotation.y = THREE.MathUtils.degToRad(45);

  group.add(sharkskinGrip, lotusPetalBasket, needleRapierSpine, lotusDewRune);
  return group;
}

// Model: Ancient Elder Mandible Sickle (model_weapon_sickle_ancestor_bone)
// Description: Sacrificial harvesting blade knapped from the jawbone of a legendary tribal seer.
function createSickleAncestorBone(): THREE.Group {
  const group = new THREE.Group();

  const leatherBinding = mesh(new THREE.CylinderGeometry(0.028, 0.03, 0.25, 6), 0x6e4720);
  leatherBinding.position.y = 0.14;

  const mandibleBoneCurvature = mesh(new THREE.CylinderGeometry(0.35, 0.35, 0.035, 3), 0xf1f5f9);
  mandibleBoneCurvature.position.set(-0.12, 0.42, 0);
  mandibleBoneCurvature.rotation.z = THREE.MathUtils.degToRad(85);

  const fossilTeethEdge = mesh(new THREE.BoxGeometry(0.04, 0.32, 0.02), 0xfef08a);
  fossilTeethEdge.position.set(-0.22, 0.48, 0);
  fossilTeethEdge.rotation.z = THREE.MathUtils.degToRad(20);

  group.add(leatherBinding, mandibleBoneCurvature, fossilTeethEdge);
  return group;
}

// Model: Copal Smoke Censer Flail (model_weapon_flail_copal_censer)
// Description: Swinging brass censer urn burning mystical copal tree resin with ember vents and skull vents.
function createFlailCopalCenser(): THREE.Group {
  const group = new THREE.Group();

  const braidedTeakHaft = mesh(new THREE.CylinderGeometry(0.03, 0.032, 0.5, 6), 0x5a4a2a);
  braidedTeakHaft.position.y = 0.25;

  const bronzeChainLink = mesh(new THREE.CylinderGeometry(0.015, 0.015, 0.35, 4), 0xb45309);
  bronzeChainLink.position.set(0, 0.65, 0.05);
  bronzeChainLink.rotation.x = THREE.MathUtils.degToRad(15);

  const facetedCenserUrn = mesh(new THREE.OctahedronGeometry(0.16, 0), 0xb45309);
  facetedCenserUrn.position.set(0, 0.95, 0.12);
  facetedCenserUrn.rotation.y = THREE.MathUtils.degToRad(45);

  const burningCopalEmbers = glowMesh(new THREE.OctahedronGeometry(0.09, 0), 0xf97316, 3.5);
  burningCopalEmbers.position.set(0, 0.95, 0.12);
  burningCopalEmbers.rotation.y = THREE.MathUtils.degToRad(45);

  group.add(braidedTeakHaft, bronzeChainLink, facetedCenserUrn, burningCopalEmbers);
  return group;
}

// Model: Inti Solar Flare Dart Caster (model_weapon_caster_solar_dart)
// Description: Gilded Mayan hand cannon firing alchemical phosphorus needles ignited by internal sunlight mirrors.
function createCasterSolarDart(): THREE.Group {
  const group = new THREE.Group();

  const carvedStock = mesh(new THREE.BoxGeometry(0.08, 0.16, 0.45), 0x78350f);
  carvedStock.position.set(0, 0.25, -0.1);

  const flutedGoldBarrel = mesh(new THREE.CylinderGeometry(0.045, 0.05, 0.55, 8), 0xf59e0b);
  flutedGoldBarrel.position.set(0, 0.35, 0.25);
  flutedGoldBarrel.rotation.x = THREE.MathUtils.degToRad(90);

  const focusingAmberLens = glowMesh(new THREE.OctahedronGeometry(0.06, 0), 0xfde047, 3.8);
  focusingAmberLens.position.set(0, 0.35, 0.53);
  focusingAmberLens.rotation.y = THREE.MathUtils.degToRad(45);

  group.add(carvedStock, flutedGoldBarrel, focusingAmberLens);
  return group;
}

// Model: Sacrificial Ribcage War Scythe (model_weapon_scythe_human_ribcage)
// Description: Gruesome two-handed war scythe framed from a calcified spine with articulated human rib razor blades.
function createScytheHumanRibcage(): THREE.Group {
  const group = new THREE.Group();

  const calcifiedSpineHaft = mesh(new THREE.CylinderGeometry(0.038, 0.042, 1.5, 7), 0xcbd5e1);
  calcifiedSpineHaft.position.y = 0.75;

  const pelvicMountRing = mesh(new THREE.BoxGeometry(0.18, 0.14, 0.15), 0x94a3b8);
  pelvicMountRing.position.y = 1.45;

  const sweepingRibBlade = mesh(new THREE.CylinderGeometry(0.65, 0.65, 0.035, 3), 0xf8fafc);
  sweepingRibBlade.position.set(-0.3, 1.52, 0);
  sweepingRibBlade.rotation.z = THREE.MathUtils.degToRad(115);

  const screamingHeartRune = glowMesh(new THREE.OctahedronGeometry(0.08, 0), 0xdc2626, 3.5);
  screamingHeartRune.position.set(0, 1.45, 0.08);
  screamingHeartRune.rotation.y = THREE.MathUtils.degToRad(45);

  group.add(calcifiedSpineHaft, pelvicMountRing, sweepingRibBlade, screamingHeartRune);
  return group;
}

// Model: Flayed Flesh Vertebrae Whip (model_weapon_whip_flayed_spine)
// Description: Barbed segmented spinal cord whip lashed in tanned human hide with iron meat-hooks.
function createWhipFlayedSpine(): THREE.Group {
  const group = new THREE.Group();

  const femurHandle = mesh(new THREE.CylinderGeometry(0.028, 0.034, 0.32, 6), 0xd4c7b0);
  femurHandle.position.y = 0.16;

  const spinalLink1 = mesh(new THREE.BoxGeometry(0.06, 0.08, 0.05), 0xe2e8f0);
  spinalLink1.position.set(0, 0.38, 0.03);
  spinalLink1.rotation.x = THREE.MathUtils.degToRad(15);

  const spinalLink2 = mesh(new THREE.BoxGeometry(0.055, 0.08, 0.05), 0xe2e8f0);
  spinalLink2.position.set(0, 0.52, 0.08);
  spinalLink2.rotation.x = THREE.MathUtils.degToRad(30);

  const spinalLink3 = mesh(new THREE.BoxGeometry(0.05, 0.08, 0.05), 0xe2e8f0);
  spinalLink3.position.set(0, 0.67, 0.16);
  spinalLink3.rotation.x = THREE.MathUtils.degToRad(45);

  const butcherIronHook = mesh(new THREE.TorusGeometry(0.08, 0.015, 4, 6), 0x7f1d1d);
  butcherIronHook.position.set(0, 0.85, 0.28);
  butcherIronHook.rotation.y = THREE.MathUtils.degToRad(90);

  group.add(femurHandle, spinalLink1, spinalLink2, spinalLink3, butcherIronHook);
  return group;
}

// Model: Abyssal Jawbone Cleaver (model_weapon_falchion_demon_jaw)
// Description: Single-edged heavy chopping sword fashioned from a monstrous demon jawbone with razor molars.
function createFalchionDemonJaw(): THREE.Group {
  const group = new THREE.Group();

  const hideWrappedHilt = mesh(new THREE.CylinderGeometry(0.028, 0.032, 0.26, 7), 0x2a2416);
  hideWrappedHilt.position.y = 0.13;

  const spikedCrossguard = mesh(new THREE.BoxGeometry(0.16, 0.04, 0.07), 0x1c1917);
  spikedCrossguard.position.y = 0.27;

  const jawboneSpine = mesh(new THREE.BoxGeometry(0.14, 0.75, 0.05), 0xd4c7b0);
  jawboneSpine.position.set(-0.03, 0.68, 0);
  jawboneSpine.rotation.z = THREE.MathUtils.degToRad(5);

  const serratedFangsEdge = mesh(new THREE.CylinderGeometry(0.18, 0.18, 0.72, 3), 0xf8fafc);
  serratedFangsEdge.position.set(0.06, 0.68, 0);
  serratedFangsEdge.rotation.z = THREE.MathUtils.degToRad(-90);

  const jawSoulGem = glowMesh(new THREE.OctahedronGeometry(0.045, 0), 0xef4444, 3.2);
  jawSoulGem.position.set(0, 0.35, 0.03);
  jawSoulGem.rotation.y = THREE.MathUtils.degToRad(45);

  group.add(hideWrappedHilt, spikedCrossguard, jawboneSpine, serratedFangsEdge, jawSoulGem);
  return group;
}

// Model: Bleeding Sacrificial Athame (model_weapon_athame_bleeding_obsidian)
// Description: Ceremonial knapped volcanic blade that continually drips glowing crimson supernatural ichor.
function createAthameBleedingObsidian(): THREE.Group {
  const group = new THREE.Group();

  const goldSnakePommel = mesh(new THREE.ConeGeometry(0.038, 0.08, 4), 0xb45309);
  goldSnakePommel.position.y = 0.04;
  goldSnakePommel.rotation.x = THREE.MathUtils.degToRad(180);

  const blackLeatherGrip = mesh(new THREE.CylinderGeometry(0.024, 0.026, 0.18, 7), 0x1c1917);
  blackLeatherGrip.position.y = 0.14;

  const sunSnakeQuillons = mesh(new THREE.BoxGeometry(0.16, 0.03, 0.05), 0xf59e0b);
  sunSnakeQuillons.position.y = 0.24;

  const knappedObsidianBlade = mesh(new THREE.CylinderGeometry(0.08, 0.08, 0.45, 3), 0x090d16);
  knappedObsidianBlade.position.y = 0.48;

  const bloodFullerVein = glowMesh(new THREE.BoxGeometry(0.015, 0.4, 0.02), 0xef4444, 3.5);
  bloodFullerVein.position.y = 0.48;

  group.add(goldSnakePommel, blackLeatherGrip, sunSnakeQuillons, knappedObsidianBlade, bloodFullerVein);
  return group;
}

// Model: Parasite Larvae Crying Stiletto (model_weapon_stiletto_parasite_needle)
// Description: Vile puncture dagger containing living parasitic jungle worms that feed upon victims.
function createStilettoParasiteNeedle(): THREE.Group {
  const group = new THREE.Group();

  const chitinSegmentGrip = mesh(new THREE.CylinderGeometry(0.025, 0.028, 0.2, 6), 0x44403c);
  chitinSegmentGrip.position.y = 0.12;

  const larvaeReservoirGem = glowMesh(new THREE.OctahedronGeometry(0.06, 0), 0x84cc16, 2.8);
  larvaeReservoirGem.position.y = 0.24;
  larvaeReservoirGem.rotation.y = THREE.MathUtils.degToRad(45);

  const hollowBoneSpike = mesh(new THREE.ConeGeometry(0.025, 0.5, 3), 0xf1f5f9);
  hollowBoneSpike.position.y = 0.52;

  group.add(chitinSegmentGrip, larvaeReservoirGem, hollowBoneSpike);
  return group;
}

// Model: Desiccated Mummy Arm Cudgel (model_weapon_club_mummy_arm)
// Description: A preserved mummified warrior arm clutching a chipped volcanic basalt skull crusher.
function createClubMummyArm(): THREE.Group {
  const group = new THREE.Group();

  const elbowSocketJoint = mesh(new THREE.CylinderGeometry(0.035, 0.04, 0.15, 6), 0x78716c);
  elbowSocketJoint.position.y = 0.08;

  const bandagedForearm = mesh(new THREE.CylinderGeometry(0.038, 0.035, 0.45, 7), 0xa8a29e);
  bandagedForearm.position.y = 0.38;

  const clawedGripHand = mesh(new THREE.BoxGeometry(0.1, 0.12, 0.1), 0x78716c);
  clawedGripHand.position.y = 0.65;

  const grippedBasaltCrag = mesh(new THREE.BoxGeometry(0.18, 0.25, 0.18), 0x090d16);
  grippedBasaltCrag.position.set(0, 0.82, 0.05);
  grippedBasaltCrag.rotation.x = THREE.MathUtils.degToRad(15);
  grippedBasaltCrag.rotation.y = THREE.MathUtils.degToRad(25);

  const trappedSoulEmber = glowMesh(new THREE.OctahedronGeometry(0.045, 0), 0xf97316, 3);
  trappedSoulEmber.position.set(0, 0.82, 0.14);
  trappedSoulEmber.rotation.y = THREE.MathUtils.degToRad(45);

  group.add(elbowSocketJoint, bandagedForearm, clawedGripHand, grippedBasaltCrag, trappedSoulEmber);
  return group;
}

// Model: Weeping Eyeball Flanged Mace (model_weapon_mace_eldritch_eyeball)
// Description: Occult warmace embedded with living, weeping ocular organs that stare unnervingly at targets.
function createMaceEldritchEyeball(): THREE.Group {
  const group = new THREE.Group();

  const twistedIronHaft = mesh(new THREE.CylinderGeometry(0.03, 0.034, 0.75, 7), 0x1e293b);
  twistedIronHaft.position.y = 0.4;

  const flangedSocketHead = mesh(new THREE.BoxGeometry(0.18, 0.25, 0.18), 0x090d16);
  flangedSocketHead.position.y = 0.88;

  const weepingEyeFront = glowMesh(new THREE.OctahedronGeometry(0.06, 0), 0xfacc15, 3.2);
  weepingEyeFront.position.set(0, 0.88, 0.1);
  weepingEyeFront.rotation.y = THREE.MathUtils.degToRad(45);

  const weepingEyeBack = glowMesh(new THREE.OctahedronGeometry(0.06, 0), 0xfacc15, 3.2);
  weepingEyeBack.position.set(0, 0.88, -0.1);
  weepingEyeBack.rotation.y = THREE.MathUtils.degToRad(45);

  const slittedPupil = mesh(new THREE.BoxGeometry(0.015, 0.06, 0.02), 0x000000);
  slittedPupil.position.set(0, 0.88, 0.16);

  group.add(twistedIronHaft, flangedSocketHead, weepingEyeFront, weepingEyeBack, slittedPupil);
  return group;
}

// Model: Screaming Skull War Harpoon (model_weapon_harpoon_screaming_skull)
// Description: Heavy barbed whaling harpoon tipped with a screaming jawless human skull and iron flukes.
function createHarpoonScreamingSkull(): THREE.Group {
  const group = new THREE.Group();

  const heavyAshShaft = mesh(new THREE.CylinderGeometry(0.03, 0.032, 1.45, 7), 0x57534e);
  heavyAshShaft.position.y = 0.75;

  const carvedSacrificeSkull = mesh(new THREE.BoxGeometry(0.16, 0.18, 0.18), 0xe2e8f0);
  carvedSacrificeSkull.position.y = 1.48;

  const ironBarbLeft = mesh(new THREE.ConeGeometry(0.04, 0.28, 3), 0x334155);
  ironBarbLeft.position.set(-0.14, 1.45, 0);
  ironBarbLeft.rotation.z = THREE.MathUtils.degToRad(135);

  const ironBarbRight = mesh(new THREE.ConeGeometry(0.04, 0.28, 3), 0x334155);
  ironBarbRight.position.set(0.14, 1.45, 0);
  ironBarbRight.rotation.z = THREE.MathUtils.degToRad(-135);

  const thrustSpike = mesh(new THREE.ConeGeometry(0.05, 0.35, 4), 0x0f172a);
  thrustSpike.position.y = 1.75;
  thrustSpike.rotation.y = THREE.MathUtils.degToRad(45);

  group.add(heavyAshShaft, carvedSacrificeSkull, ironBarbLeft, ironBarbRight, thrustSpike);
  return group;
}

// Model: Cursed Soul Kusarigama (model_weapon_kusarigama_soul_sickle)
// Description: Chained sickle and iron weight bound by spectral links that siphon vitality.
function createKusarigamaSoulSickle(): THREE.Group {
  const group = new THREE.Group();

  const carvedBoneHandle = mesh(new THREE.CylinderGeometry(0.026, 0.028, 0.35, 6), 0xcbd5e1);
  carvedBoneHandle.position.y = 0.18;

  const scytheKamaBlade = mesh(new THREE.CylinderGeometry(0.38, 0.38, 0.03, 3), 0x1e293b);
  scytheKamaBlade.position.set(-0.15, 0.38, 0);
  scytheKamaBlade.rotation.z = THREE.MathUtils.degToRad(90);

  const phantomChainCoil = glowMesh(new THREE.TorusGeometry(0.08, 0.015, 4, 6), 0x06b6d4, 2.8);
  phantomChainCoil.position.y = 0.04;
  phantomChainCoil.rotation.x = THREE.MathUtils.degToRad(90);

  group.add(carvedBoneHandle, scytheKamaBlade, phantomChainCoil);
  return group;
}

// Model: Carrion Crow Beak Khopesh (model_weapon_khopesh_carrion_beak)
// Description: Hooked Egyptian sickle sword forged from black meteoric iron in the silhouette of a carrion crow beak.
function createKhopeshCarrionBeak(): THREE.Group {
  const group = new THREE.Group();

  const crowSkullPommel = mesh(new THREE.ConeGeometry(0.04, 0.08, 3), 0x090d16);
  crowSkullPommel.position.y = 0.04;
  crowSkullPommel.rotation.x = THREE.MathUtils.degToRad(180);

  const ebonyGrip = mesh(new THREE.CylinderGeometry(0.026, 0.028, 0.22, 7), 0x1c1917);
  ebonyGrip.position.y = 0.16;

  const straightBaseBlade = mesh(new THREE.BoxGeometry(0.05, 0.35, 0.03), 0x0f172a);
  straightBaseBlade.position.y = 0.42;

  const sickleHookBeak = mesh(new THREE.CylinderGeometry(0.42, 0.42, 0.03, 3), 0x090d16);
  sickleHookBeak.position.set(-0.15, 0.72, 0);
  sickleHookBeak.rotation.z = THREE.MathUtils.degToRad(60);

  const crowSoulEye = glowMesh(new THREE.OctahedronGeometry(0.035, 0), 0xa855f7, 3);
  crowSoulEye.position.set(0, 0.6, 0.02);
  crowSoulEye.rotation.y = THREE.MathUtils.degToRad(45);

  group.add(crowSkullPommel, ebonyGrip, straightBaseBlade, sickleHookBeak, crowSoulEye);
  return group;
}

// Model: Blood Drinker Punch Katar (model_weapon_katar_blood_drinker)
// Description: Heavy push dagger with twin side rails and a grooved blood-drinking triangular broad dagger.
function createKatarBloodDrinker(): THREE.Group {
  const group = new THREE.Group();

  const crossGripBar = mesh(new THREE.CylinderGeometry(0.018, 0.018, 0.15, 6), 0x2a2416);
  crossGripBar.position.y = 0.12;
  crossGripBar.rotation.z = THREE.MathUtils.degToRad(90);

  const wristGuardL = mesh(new THREE.BoxGeometry(0.02, 0.26, 0.04), 0x475569);
  wristGuardL.position.set(-0.08, 0.15, 0);

  const wristGuardR = mesh(new THREE.BoxGeometry(0.02, 0.26, 0.04), 0x475569);
  wristGuardR.position.set(0.08, 0.15, 0);

  const triangularPunchBlade = mesh(new THREE.CylinderGeometry(0.18, 0.18, 0.55, 3), 0x7f1d1d);
  triangularPunchBlade.position.y = 0.52;

  const pulsingVeinGem = glowMesh(new THREE.OctahedronGeometry(0.05, 0), 0xef4444, 3.5);
  pulsingVeinGem.position.set(0, 0.32, 0.03);
  pulsingVeinGem.rotation.y = THREE.MathUtils.degToRad(45);

  group.add(crossGripBar, wristGuardL, wristGuardR, triangularPunchBlade, pulsingVeinGem);
  return group;
}

// Model: Weeping Maw Flesh Stiletto (model_weapon_stiletto_weeping_maw)
// Description: A living dagger with a fleshy hilt and toothy mouth that gnaws on the wielder and victims alike.
function createStilettoWeepingMaw(): THREE.Group {
  const group = new THREE.Group();

  const fleshPouchGrip = mesh(new THREE.CylinderGeometry(0.03, 0.035, 0.2, 6), 0x991b1b);
  fleshPouchGrip.position.y = 0.12;

  const fangedCollarMouth = mesh(new THREE.TorusGeometry(0.05, 0.015, 4, 6), 0xf8fafc);
  fangedCollarMouth.position.y = 0.23;
  fangedCollarMouth.rotation.x = THREE.MathUtils.degToRad(90);

  const boneSpineBlade = mesh(new THREE.ConeGeometry(0.03, 0.48, 4), 0xcbd5e1);
  boneSpineBlade.position.y = 0.48;
  boneSpineBlade.rotation.y = THREE.MathUtils.degToRad(45);

  group.add(fleshPouchGrip, fangedCollarMouth, boneSpineBlade);
  return group;
}

// Model: Cemetery Grave-Dirt Cleaver (model_weapon_cleaver_grave_shovel)
// Description: Reinforced square shovel spade blade sharpened to a razor guillotine edge, engraved with necromantic wards.
function createCleaverGraveShovel(): THREE.Group {
  const group = new THREE.Group();

  const hickoryShovelShaft = mesh(new THREE.CylinderGeometry(0.03, 0.032, 0.85, 7), 0x57534e);
  hickoryShovelShaft.position.y = 0.45;

  const tGripCross = mesh(new THREE.CylinderGeometry(0.02, 0.02, 0.16, 5), 0x334155);
  tGripCross.position.y = 0.04;
  tGripCross.rotation.z = THREE.MathUtils.degToRad(90);

  const squareCleaverSpade = mesh(new THREE.BoxGeometry(0.24, 0.38, 0.03), 0x1e293b);
  squareCleaverSpade.position.y = 1.05;

  const cemeteryWard = glowMesh(new THREE.OctahedronGeometry(0.045, 0), 0x10b981, 2.8);
  cemeteryWard.position.set(0, 1.05, 0.02);
  cemeteryWard.rotation.y = THREE.MathUtils.degToRad(45);

  group.add(hickoryShovelShaft, tGripCross, squareCleaverSpade, cemeteryWard);
  return group;
}

// Model: Severed Tendon Harpoon Net (model_weapon_launcher_tendon_net)
// Description: Horror hand catapult that discharges barbed bone weights linked with dried tendon nets.
function createLauncherTendonNet(): THREE.Group {
  const group = new THREE.Group();

  const boneCatapultFrame = mesh(new THREE.BoxGeometry(0.22, 0.3, 0.18), 0xd4c7b0);
  boneCatapultFrame.position.y = 0.25;

  const ribcageCup = mesh(new THREE.SphereGeometry(0.12, 6, 4), 0xf1f5f9);
  ribcageCup.position.set(0, 0.38, 0.05);

  const barbedWeightsBall = glowMesh(new THREE.OctahedronGeometry(0.06, 0), 0xdc2626, 3);
  barbedWeightsBall.position.set(0, 0.38, 0.05);
  barbedWeightsBall.rotation.y = THREE.MathUtils.degToRad(45);

  group.add(boneCatapultFrame, ribcageCup, barbedWeightsBall);
  return group;
}

// Model: Necromancer Corpse Flute Blade (model_weapon_stiletto_corpse_flute)
// Description: Concealed stiletto hollowed with finger holes like a bone flute, whistling a death dirge as it swings.
function createStilettoCorpseFlute(): THREE.Group {
  const group = new THREE.Group();

  const fluteMouthpiece = mesh(new THREE.ConeGeometry(0.035, 0.08, 4), 0xf1f5f9);
  fluteMouthpiece.position.y = 0.04;
  fluteMouthpiece.rotation.x = THREE.MathUtils.degToRad(180);

  const flutedBoneShaft = mesh(new THREE.CylinderGeometry(0.024, 0.026, 0.55, 6), 0xe2e8f0);
  flutedBoneShaft.position.y = 0.35;

  const triangularNeedlePoint = mesh(new THREE.ConeGeometry(0.025, 0.25, 3), 0xcbd5e1);
  triangularNeedlePoint.position.y = 0.72;

  const dirgeVoiceGem = glowMesh(new THREE.OctahedronGeometry(0.035, 0), 0x06b6d4, 2.8);
  dirgeVoiceGem.position.set(0, 0.3, 0.03);
  dirgeVoiceGem.rotation.y = THREE.MathUtils.degToRad(45);

  group.add(fluteMouthpiece, flutedBoneShaft, triangularNeedlePoint, dirgeVoiceGem);
  return group;
}

// Model: Gilded Royal Inti Macuahuitl (model_weapon_macuahuitl_gilded_royal)
// Description: Imperial gold-plated hardwood war club set with mirrored pyrites and emerald serpent carvings.
function createMacuahuitlGildedRoyal(): THREE.Group {
  const group = new THREE.Group();

  const silkWrappedGrip = mesh(new THREE.CylinderGeometry(0.032, 0.035, 0.28, 8), 0x7f1d1d);
  silkWrappedGrip.position.y = 0.16;

  const gildedPlankBody = mesh(new THREE.BoxGeometry(0.12, 0.85, 0.05), 0xf59e0b);
  gildedPlankBody.position.y = 0.72;

  const pyriteFacetL = mesh(new THREE.CylinderGeometry(0.07, 0.07, 0.75, 3), 0xb45309);
  pyriteFacetL.position.set(-0.08, 0.75, 0);
  pyriteFacetL.rotation.z = THREE.MathUtils.degToRad(90);

  const pyriteFacetR = mesh(new THREE.CylinderGeometry(0.07, 0.07, 0.75, 3), 0xb45309);
  pyriteFacetR.position.set(0.08, 0.75, 0);
  pyriteFacetR.rotation.z = THREE.MathUtils.degToRad(-90);

  const royalSunRuby = glowMesh(new THREE.OctahedronGeometry(0.055, 0), 0xef4444, 3.5);
  royalSunRuby.position.y = 1.18;
  royalSunRuby.rotation.y = THREE.MathUtils.degToRad(45);

  group.add(silkWrappedGrip, gildedPlankBody, pyriteFacetL, pyriteFacetR, royalSunRuby);
  return group;
}

// Model: Chimera Brass Estoc (model_weapon_estoc_chimera_brass)
// Description: Stout square-section thrusting sword with a roaring lion brass quillon guard and ruby pommel.
function createEstocChimeraBrass(): THREE.Group {
  const group = new THREE.Group();

  const lionHeadPommel = mesh(new THREE.OctahedronGeometry(0.045, 0), 0xef4444);
  lionHeadPommel.position.y = 0.04;
  lionHeadPommel.rotation.y = THREE.MathUtils.degToRad(45);

  const wireBoundGrip = mesh(new THREE.CylinderGeometry(0.024, 0.026, 0.22, 8), 0x475569);
  wireBoundGrip.position.y = 0.16;

  const brassLionQuillons = mesh(new THREE.BoxGeometry(0.26, 0.04, 0.06), 0xf59e0b);
  brassLionQuillons.position.y = 0.28;

  const squareEstocSpike = mesh(new THREE.BoxGeometry(0.035, 0.95, 0.035), 0xcbd5e1);
  squareEstocSpike.position.y = 0.78;
  squareEstocSpike.rotation.y = THREE.MathUtils.degToRad(45);

  group.add(lionHeadPommel, wireBoundGrip, brassLionQuillons, squareEstocSpike);
  return group;
}

// Model: Volcanic Basalt Greatsword (model_weapon_claymore_volcanic_basalt)
// Description: Colossal two-handed broadsword chiseled from a single black basalt slab with glowing magma runes.
function createClaymoreVolcanicBasalt(): THREE.Group {
  const group = new THREE.Group();

  const fissurePommelSphere = mesh(new THREE.SphereGeometry(0.05, 6, 4), 0x090d16);
  fissurePommelSphere.position.y = 0.05;

  const longTwoHandGrip = mesh(new THREE.CylinderGeometry(0.032, 0.034, 0.38, 8), 0x1e293b);
  longTwoHandGrip.position.y = 0.26;

  const basaltCrossQuillons = mesh(new THREE.BoxGeometry(0.36, 0.05, 0.08), 0x090d16);
  basaltCrossQuillons.position.y = 0.48;

  const heavyBasaltBlade = mesh(new THREE.BoxGeometry(0.15, 1.15, 0.04), 0x0f172a);
  heavyBasaltBlade.position.y = 1.08;

  const magmaFullerRune = glowMesh(new THREE.BoxGeometry(0.025, 0.95, 0.045), 0xf97316, 3.5);
  magmaFullerRune.position.y = 1.05;

  group.add(fissurePommelSphere, longTwoHandGrip, basaltCrossQuillons, heavyBasaltBlade, magmaFullerRune);
  return group;
}

// Model: Ophidian Flame Zweihander (model_weapon_zweihander_serpent_fang)
// Description: Undulating wavy flamberge greatsword framed by twin coiled serpent crossguards and emerald venom quillons.
function createZweihanderSerpentFang(): THREE.Group {
  const group = new THREE.Group();

  const wrappedTwoHanderHilt = mesh(new THREE.CylinderGeometry(0.03, 0.032, 0.42, 7), 0x064e3b);
  wrappedTwoHanderHilt.position.y = 0.24;

  const coiledCobraCrossguard = mesh(new THREE.TorusGeometry(0.16, 0.025, 4, 8), 0x047857);
  coiledCobraCrossguard.position.y = 0.48;
  coiledCobraCrossguard.rotation.x = THREE.MathUtils.degToRad(90);

  const undulatingWavyBlade = mesh(new THREE.BoxGeometry(0.12, 1.25, 0.035), 0x10b981);
  undulatingWavyBlade.position.y = 1.12;

  const venomHeartGem = glowMesh(new THREE.OctahedronGeometry(0.06, 0), 0x34d399, 3.4);
  venomHeartGem.position.set(0, 0.48, 0.04);
  venomHeartGem.rotation.y = THREE.MathUtils.degToRad(45);

  group.add(wrappedTwoHanderHilt, coiledCobraCrossguard, undulatingWavyBlade, venomHeartGem);
  return group;
}

// Model: Sunken Galleon Barnacle Cutlass (model_weapon_cutlass_sunken_galleon)
// Description: Naval boarding saber recovered from a reef wreck, encrusted with sea shells, brass basket hilt, and coral blade.
function createCutlassSunkenGalleon(): THREE.Group {
  const group = new THREE.Group();

  const brassNavalCap = mesh(new THREE.SphereGeometry(0.04, 6, 4), 0xb45309);
  brassNavalCap.position.y = 0.04;

  const sharkskinGrip = mesh(new THREE.CylinderGeometry(0.025, 0.028, 0.18, 6), 0x334155);
  sharkskinGrip.position.y = 0.14;

  const brassBasketShell = mesh(new THREE.SphereGeometry(0.11, 5, 3), 0xf59e0b);
  brassBasketShell.position.set(0, 0.22, 0.04);

  const curvedCutlassBlade = mesh(new THREE.CylinderGeometry(0.35, 0.35, 0.65, 3), 0x0f766e);
  curvedCutlassBlade.position.set(-0.08, 0.58, 0);
  curvedCutlassBlade.rotation.z = THREE.MathUtils.degToRad(15);

  group.add(brassNavalCap, sharkskinGrip, brassBasketShell, curvedCutlassBlade);
  return group;
}

// Model: Tiki Bomb Idol (model_bomb_tiki)
// Description: Carved wooden tiki idol packed with explosive powder, topped with
// a sputtering fuse. Glowing eyes and mouth, powder-keg straps, tribal paint.
// Small enough to carry (~1 m tall), used as the drift-bomb device.
function createTikiBomb(): THREE.Group {
  const group = new THREE.Group();

  // Main bomb body: carved tiki idol torso, sits on y = 0 at its base.
  const body = enemyMesh(new THREE.BoxGeometry(0.7, 1.1, 0.7), 0x5a3e1a);
  body.position.y = 0.55;
  body.castShadow = true;
  group.add(body);

  // Carved tiki face: recessed mask plate on the front.
  const facePlate = enemyMesh(new THREE.BoxGeometry(0.42, 0.5, 0.04), 0x3a2815);
  facePlate.position.set(0, 0.62, 0.36);
  group.add(facePlate);

  // Glowing eyes.
  const eyeL = glowMesh(new THREE.OctahedronGeometry(0.035, 0), 0x06b6d4, 3.0);
  eyeL.position.set(-0.11, 0.68, 0.375);
  group.add(eyeL);
  const eyeR = glowMesh(new THREE.OctahedronGeometry(0.035, 0), 0x06b6d4, 3.0);
  eyeR.position.set(0.11, 0.68, 0.375);
  group.add(eyeR);

  // Glowing mouth.
  const mouth = glowMesh(new THREE.BoxGeometry(0.18, 0.04, 0.04), 0xff5a1f, 2.5);
  mouth.position.set(0, 0.42, 0.375);
  group.add(mouth);

  // Nose bridge.
  const nose = enemyMesh(new THREE.BoxGeometry(0.06, 0.08, 0.06), 0x4a332d);
  nose.position.set(0, 0.64, 0.41);
  group.add(nose);

  // Headdress / feather crest on top of head.
  const crestBase = enemyMesh(new THREE.CylinderGeometry(0.14, 0.14, 0.16, 6), 0x3a2815);
  crestBase.position.set(0, 1.12, 0);
  group.add(crestBase);
  const feather = enemyMesh(new THREE.ConeGeometry(0.12, 0.5, 4), 0x8b0000);
  feather.position.set(0, 1.46, 0);
  group.add(feather);

  // Powder-keg straps around the body.
  const strapTop = enemyMesh(new THREE.BoxGeometry(0.78, 0.05, 0.78), 0x2a2416);
  strapTop.position.y = 1.0;
  group.add(strapTop);
  const strapBottom = enemyMesh(new THREE.BoxGeometry(0.78, 0.05, 0.78), 0x2a2416);
  strapBottom.position.y = 0.1;
  group.add(strapBottom);

  // Fuse sticking out of the top.
  const fuse = enemyMesh(new THREE.CylinderGeometry(0.03, 0.03, 0.4, 6), 0x6b4a2a);
  fuse.position.set(0, 1.36, 0);
  group.add(fuse);
  const fuseTip = glowMesh(new THREE.SphereGeometry(0.05, 6, 6), 0xff5a1f, 2.0);
  fuseTip.position.set(0, 1.58, 0);
  group.add(fuseTip);

  // Bottom base plate so it sits flat.
  const base = enemyMesh(new THREE.BoxGeometry(0.8, 0.06, 0.8), 0x3a2815);
  base.position.y = 0.03;
  group.add(base);

  return group;
}

export const WEAPON_MODELS: ReadonlyArray<readonly [string, () => THREE.Group]> = [
  ['model_bomb_tiki', createTikiBomb],
  ['model_weapon_shotgun', createShotgun],
  ['model_axe_runic', createRunicAxe],
  ['model_sword_bastard', createBastardSword],
  ['model_staff_fire', createFireStaff],
  ['model_weapon_blaster', createPlasmaBlaster],
  ['model_hammer_war', createWarHammer],
  ['model_weapon_macuahuitl_obsidian', createMacuahuitlObsidian],
  ['model_weapon_vertebrae_flail', createVertebraeFlail],
  ['model_weapon_kris_wavy_jade', createKrisWavyJade],
  ['model_weapon_tiki_skullcrusher', createTikiSkullcrusher],
  ['model_weapon_blowgun_bamboo', createBlowgunBamboo],
  ['model_weapon_blunderbuss_conquistador', createBlunderbussConquistador],
  ['model_weapon_shaman_skull_rattle', createShamanSkullRattle],
  ['model_weapon_scythe_cenote_jade', createScytheCenoteJade],
  ['model_weapon_cutlass_buccaneer', createCutlassBuccaneer],
  ['model_weapon_mangrove_root_maul', createMangroveRootMaul],
  ['model_weapon_halberd_eclipse', createHalberdEclipse],
  ['model_weapon_sword_piranha_jaw', createSwordPiranhaJaw],
  ['model_weapon_mace_soul_lantern', createMaceSoulLantern],
  ['model_weapon_harpoon_brimstone', createHarpoonBrimstone],
  ['model_weapon_tome_flesh_occult', createTomeFleshOccult],
  ['model_weapon_stiletto_poison_dart', createStilettoPoisonDart],
  ['model_weapon_bow_quetzal_recurve', createBowQuetzalRecurve],
  ['model_weapon_glaive_sun_disc', createGlaiveSunDisc],
  ['model_weapon_boomerang_kylle_spiked', createBoomerangKylleSpiked],
  ['model_weapon_cleaver_cannibal', createCleaverCannibal],
  ['model_weapon_pike_shrunken_head', createPikeShrunkenHead],
  ['model_weapon_crossbow_repeater_jungle', createCrossbowRepeaterJungle],
  ['model_weapon_rapier_cup_hilt', createRapierCupHilt],
  ['model_weapon_trident_coral_abyssal', createTridentCoralAbyssal],
  ['model_weapon_pistol_flintlock_cursed', createPistolFlintlockCursed],
  ['model_weapon_scepter_sun_inti', createScepterSunInti],
  ['model_weapon_club_caiman_tail', createClubCaimanTail],
  ['model_weapon_stiletto_chupacabra_quill', createStilettoChupacabraQuill],
  ['model_weapon_greataxe_obsidian_crescent', createGreataxeObsidianCrescent],
  ['model_weapon_katar_spider_fang', createKatarSpiderFang],
  ['model_weapon_cudgel_ironwood', createCudgelIronwood],
  ['model_weapon_halberd_tiki_totem', createHalberdTikiTotem],
  ['model_weapon_arbalest_bamboo', createArbalestBamboo],
  ['model_weapon_mace_mangrove_burl', createMaceMangroveBurl],
  ['model_weapon_sickle_thornwood', createSickleThornwood],
  ['model_weapon_blowgun_snakewood', createBlowgunSnakewood],
  ['model_weapon_spear_cedar_boar', createSpearCedarBoar],
  ['model_weapon_battleaxe_petrified_teak', createBattleaxePetrifiedTeak],
  ['model_weapon_maul_driftwood_anchor', createMaulDriftwoodAnchor],
  ['model_weapon_glaive_quetzal_plume', createGlaiveQuetzalPlume],
  ['model_weapon_billhook_hickory', createBillhookHickory],
  ['model_weapon_baton_bloodwood_spikes', createBatonBloodwoodSpikes],
  ['model_weapon_stiletto_poison_reed', createStilettoPoisonReed],
  ['model_weapon_greatmaul_totem', createGreatmaulTotem],
  ['model_weapon_flail_cypress_knots', createFlailCypressKnots],
  ['model_weapon_bow_yew_sinew', createBowYewSinew],
  ['model_weapon_mace_soul_rattle', createMaceSoulRattle],
  ['model_weapon_chakram_sun_inti', createChakramSunInti],
  ['model_weapon_mace_ancestral_bell', createMaceAncestralBell],
  ['model_weapon_fan_ghost_feather', createFanGhostFeather],
  ['model_weapon_polearm_eclipse_crescent', createPolearmEclipseCrescent],
  ['model_weapon_poleaxe_soul_mirror', createPoleaxeSoulMirror],
  ['model_weapon_spud_meteorite_blade', createSpudMeteoriteBlade],
  ['model_weapon_staff_rainmaker_crook', createStaffRainmakerCrook],
  ['model_weapon_aspergillum_holy_razor', createAspergillumHolyRazor],
  ['model_weapon_dart_dreamcatcher', createDartDreamcatcher],
  ['model_weapon_rapier_lotus_jade', createRapierLotusJade],
  ['model_weapon_sickle_ancestor_bone', createSickleAncestorBone],
  ['model_weapon_flail_copal_censer', createFlailCopalCenser],
  ['model_weapon_caster_solar_dart', createCasterSolarDart],
  ['model_weapon_scythe_human_ribcage', createScytheHumanRibcage],
  ['model_weapon_whip_flayed_spine', createWhipFlayedSpine],
  ['model_weapon_falchion_demon_jaw', createFalchionDemonJaw],
  ['model_weapon_athame_bleeding_obsidian', createAthameBleedingObsidian],
  ['model_weapon_stiletto_parasite_needle', createStilettoParasiteNeedle],
  ['model_weapon_club_mummy_arm', createClubMummyArm],
  ['model_weapon_mace_eldritch_eyeball', createMaceEldritchEyeball],
  ['model_weapon_harpoon_screaming_skull', createHarpoonScreamingSkull],
  ['model_weapon_kusarigama_soul_sickle', createKusarigamaSoulSickle],
  ['model_weapon_khopesh_carrion_beak', createKhopeshCarrionBeak],
  ['model_weapon_katar_blood_drinker', createKatarBloodDrinker],
  ['model_weapon_stiletto_weeping_maw', createStilettoWeepingMaw],
  ['model_weapon_cleaver_grave_shovel', createCleaverGraveShovel],
  ['model_weapon_launcher_tendon_net', createLauncherTendonNet],
  ['model_weapon_stiletto_corpse_flute', createStilettoCorpseFlute],
  ['model_weapon_macuahuitl_gilded_royal', createMacuahuitlGildedRoyal],
  ['model_weapon_estoc_chimera_brass', createEstocChimeraBrass],
  ['model_weapon_claymore_volcanic_basalt', createClaymoreVolcanicBasalt],
  ['model_weapon_zweihander_serpent_fang', createZweihanderSerpentFang],
  ['model_weapon_cutlass_sunken_galleon', createCutlassSunkenGalleon],
];

export const ENEMY_MODELS: ReadonlyArray<readonly [string, () => THREE.Group]> = [
  ['model_enemy_tiki_witchdoctor', createTikiWitchdoctor],
  ['model_enemy_obsidian_golem', createObsidianGolem],
  ['model_enemy_jade_mantis', createJadeMantis],
  ['model_enemy_serpent_priest', createSerpentPriest],
  ['model_enemy_sun_guardian', createSunGuardian],
  ['model_enemy_jaguar_blood_knight', createJaguarBloodKnight],
  ['model_enemy_cenote_siren', createCenoteSiren],
  ['model_enemy_chupacabra_stalker', createChupacabraStalker],
  ['model_enemy_wicker_colossus', createWickerColossus],
  ['model_enemy_golden_scarab', createGoldenScarab],
  ['model_enemy_sobek_executioner', createSobekExecutioner],
  ['model_enemy_blood_mosquito', createBloodMosquito],
  ['model_enemy_centipede_priest', createCentipedePriest],
  ['model_enemy_tar_fiend', createTarFiend],
  ['model_enemy_ironwood_treant', createIronwoodTreant],
  ['model_enemy_quetzal_seraph', createQuetzalSeraph],
  ['model_enemy_pyrite_golem', createPyriteGolem],
  ['model_enemy_bog_fiend', createBogFiend],
  ['model_enemy_shadow_jaguar', createShadowJaguar],
  ['model_enemy_drowned_conquistador', createDrownedConquistador],
  ['model_enemy_cannibal_chieftain', createCannibalChieftain],
  ['model_enemy_bone_colossus', createBoneColossus],
  ['model_enemy_bamboo_golem', createBambooGolem],
  ['model_enemy_sun_priest_mummy', createSunPriestMummy],
  ['model_enemy_mangrove_siren', createMangroveSiren],
  ['model_enemy_bat_chimera', createBatChimera],
  ['model_enemy_dart_frog_shaman', createDartFrogShaman],
  ['model_enemy_obsidian_gargoyle', createObsidianGargoyle],
  ['model_enemy_skull_collector', createSkullCollector],
  ['model_enemy_bog_witch', createBogWitch],
  ['model_enemy_bleeding_heart_idol', createBleedingHeartIdol],
  ['model_enemy_relic_sentry', createRelicSentry],
  ['model_enemy_caiman_beastlord', createCaimanBeastlord],
  ['model_enemy_miasma_ghoul', createMiasmaGhoul],
  ['model_enemy_ash_zombie', createAshZombie],
  ['model_enemy_thorn_dryad', createThornDryad],
  ['model_enemy_loa_baron', createLoaBaron],
  ['model_enemy_sun_beetle_king', createSunBeetleKing],
  ['model_enemy_spectral_inquisitor', createSpectralInquisitor],
  ['model_enemy_lava_salamander', createLavaSalamander],
  ['model_enemy_root_stalker', createRootStalker],
  ['model_enemy_coral_abomination', createCoralAbomination],
  ['model_enemy_harpy_matriarch', createHarpyMatriarch],
  ['model_enemy_shadow_drake', createShadowDrake],
  ['model_enemy_mire_beast', createMireBeast],
  ['model_enemy_sun_serpent', createSunSerpent],
  ['model_enemy_sacrifice_priest', createSacrificePriest],
  ['model_enemy_totem_juggernaut', createTotemJuggernaut],
  ['model_enemy_obsidian_centurion', createObsidianCenturion],
  ['model_enemy_abyssal_kraken', createAbyssalKraken],
  ['model_enemy_ah_puch_dreadlord', createAhPuchDreadlord],
  ['model_enemy_feathered_eclipse_serpent', createFeatheredEclipseSerpent],
  ['model_enemy_searing_cenote_gorgon', createSearingCenoteGorgon],
  ['model_enemy_volcanic_balor_juggernaut', createVolcanicBalorJuggernaut],
  ['model_enemy_chacmool_blood_harbinger', createChacmoolBloodHarbinger],
  ['model_enemy_camazotz_blood_monarch', createCamazotzBloodMonarch],
  ['model_enemy_deep_trench_leviathan', createDeepTrenchLeviathan],
  ['model_enemy_tzekel_kan_archon', createTzekelKanArchon],
  ['model_enemy_ancient_jungle_colossus', createAncientJungleColossus],
  ['model_enemy_ixchel_blood_moon_empress', createIxchelBloodMoonEmpress],
];

export const PROP_MODELS: ReadonlyArray<readonly [string, () => THREE.Group]> = [
  ['model_mine_crate', createMineCrate],
  ['model_tome_dark', createDarkTome],
  ['model_pillar_gothic', createGothicPillar],
  ['model_prop_tiki_gate', createPropTikiGate],
  ['model_prop_brazier_hellfire', createPropBrazierHellfire],
  ['model_prop_obelisk_obsidian', createPropObeliskObsidian],
  ['model_prop_bamboo_trap_pit', createPropBambooTrapPit],
  ['model_prop_pirate_chest_cursed', createPropPirateChestCursed],
  ['model_prop_mayan_calendar', createPropMayanCalendar],
  ['model_prop_jungle_banyan_tree', createPropJungleBanyanTree],
  ['model_prop_sarcophagus_golden', createPropSarcophagusGolden],
  ['model_prop_sun_dial_gilded', createPropSunDialGilded],
  ['model_prop_moss_pillar', createPropMossPillar],
  ['model_prop_lava_cauldron', createPropLavaCauldron],
  ['model_prop_conquistador_cannon', createPropConquistadorCannon],
  ['model_prop_ceremonial_gong', createPropCeremonialGong],
];

export const ALTAR_MODELS: ReadonlyArray<readonly [string, () => THREE.Group]> = [
  ['model_temple_step_pyramid', createTempleStepPyramid],
  ['model_altar_sacrificial_sun', createAltarSacrificialSun],
  ['model_shrine_jade_totem', createShrineJadeTotem],
  ['model_prop_fountain_blood', createPropFountainBlood],
];

export const FETISH_MODELS: ReadonlyArray<readonly [string, () => THREE.Group]> = [
  ['model_prop_skull_pike', createPropSkullPike],
  ['model_prop_idol_monkey_gold', createPropIdolMonkeyGold],
  ['model_prop_voodoo_shrine', createPropVoodooShrine],
];

/**
 * Registers all 171 models into the engine asset registry in one step.
 * 
 * Usage in client/src/assets/models/index.ts:
 *   import { registerAllTropicalDarkFantasyModels } from './tropical_bundle';
 *   // inside registerBuiltinModelAssets():
 *   registerAllTropicalDarkFantasyModels(registerModelTemplate);
 */
export function registerAllTropicalDarkFantasyModels(
  registerModelTemplate: (key: string, factory: () => THREE.Group) => void
): void {
  for (const [key, factory] of WEAPON_MODELS) registerModelTemplate(key, factory);
  for (const [key, factory] of ENEMY_MODELS) registerModelTemplate(key, factory);
  for (const [key, factory] of PROP_MODELS) registerModelTemplate(key, factory);
  for (const [key, factory] of ALTAR_MODELS) registerModelTemplate(key, factory);
  for (const [key, factory] of FETISH_MODELS) registerModelTemplate(key, factory);
}

/**
 * ─────────────────────────────────────────────────────────────────────────────
 * FRONTIER PACK SYSTEM BINDINGS
 * Direct integration with FrontierPackSystem.syncMob(init)
 * ─────────────────────────────────────────────────────────────────────────────
 */
export interface FrontierPackMobInit {
  readonly entityId: string;
  readonly x: number;
  readonly z: number;
  readonly chaseSpeed: number;
  readonly sentinelCandidate?: boolean;
  readonly packMember?: boolean;
  readonly leash?: { x: number; z: number; radius: number } | null;
  readonly role?: number;
  readonly scale?: number;
  readonly enemyType?: 'default' | 'flyingMask';
  readonly airborne?: boolean;
  readonly separationWeight?: number;
}

export const FRONTIER_ENEMY_PACK_PROFILES: Record<
  string,
  {
    role: number;
    chaseSpeed: number;
    separationWeight: number;
    scale: number;
    airborne: boolean;
    enemyType: 'default' | 'flyingMask';
    sentinelCandidate: boolean;
    packMember: boolean;
    roleLabel: string;
  }
> = {
  'model_enemy_tiki_witchdoctor': { role: 0, chaseSpeed: 3.5, separationWeight: 1.2, scale: 1, airborne: false, enemyType: 'default', sentinelCandidate: false, packMember: true, roleLabel: 'SWARMER' },
  'model_enemy_obsidian_golem': { role: 0, chaseSpeed: 3.5, separationWeight: 1.2, scale: 1, airborne: false, enemyType: 'default', sentinelCandidate: false, packMember: true, roleLabel: 'SWARMER' },
  'model_enemy_jade_mantis': { role: 0, chaseSpeed: 3.5, separationWeight: 1.2, scale: 1, airborne: false, enemyType: 'default', sentinelCandidate: false, packMember: true, roleLabel: 'SWARMER' },
  'model_enemy_serpent_priest': { role: 0, chaseSpeed: 3.5, separationWeight: 1.2, scale: 1, airborne: false, enemyType: 'default', sentinelCandidate: false, packMember: true, roleLabel: 'SWARMER' },
  'model_enemy_sun_guardian': { role: 0, chaseSpeed: 3.5, separationWeight: 1.2, scale: 1, airborne: false, enemyType: 'default', sentinelCandidate: false, packMember: true, roleLabel: 'SWARMER' },
  'model_enemy_jaguar_blood_knight': { role: 0, chaseSpeed: 3.5, separationWeight: 1.2, scale: 1, airborne: false, enemyType: 'default', sentinelCandidate: false, packMember: true, roleLabel: 'SWARMER' },
  'model_enemy_cenote_siren': { role: 0, chaseSpeed: 3.5, separationWeight: 1.2, scale: 1, airborne: false, enemyType: 'default', sentinelCandidate: false, packMember: true, roleLabel: 'SWARMER' },
  'model_enemy_chupacabra_stalker': { role: 0, chaseSpeed: 3.5, separationWeight: 1.2, scale: 1, airborne: false, enemyType: 'default', sentinelCandidate: false, packMember: true, roleLabel: 'SWARMER' },
  'model_enemy_wicker_colossus': { role: 0, chaseSpeed: 3.5, separationWeight: 1.2, scale: 1, airborne: false, enemyType: 'default', sentinelCandidate: false, packMember: true, roleLabel: 'SWARMER' },
  'model_enemy_golden_scarab': { role: 0, chaseSpeed: 3.5, separationWeight: 1.2, scale: 1, airborne: false, enemyType: 'default', sentinelCandidate: false, packMember: true, roleLabel: 'SWARMER' },
  'model_enemy_sobek_executioner': { role: 0, chaseSpeed: 3.5, separationWeight: 1.2, scale: 1, airborne: false, enemyType: 'default', sentinelCandidate: false, packMember: true, roleLabel: 'SWARMER' },
  'model_enemy_blood_mosquito': { role: 0, chaseSpeed: 3.5, separationWeight: 1.2, scale: 1, airborne: false, enemyType: 'default', sentinelCandidate: false, packMember: true, roleLabel: 'SWARMER' },
  'model_enemy_centipede_priest': { role: 0, chaseSpeed: 3.5, separationWeight: 1.2, scale: 1, airborne: false, enemyType: 'default', sentinelCandidate: false, packMember: true, roleLabel: 'SWARMER' },
  'model_enemy_tar_fiend': { role: 0, chaseSpeed: 3.5, separationWeight: 1.2, scale: 1, airborne: false, enemyType: 'default', sentinelCandidate: false, packMember: true, roleLabel: 'SWARMER' },
  'model_enemy_ironwood_treant': { role: 0, chaseSpeed: 3.5, separationWeight: 1.2, scale: 1, airborne: false, enemyType: 'default', sentinelCandidate: false, packMember: true, roleLabel: 'SWARMER' },
  'model_enemy_quetzal_seraph': { role: 0, chaseSpeed: 3.5, separationWeight: 1.2, scale: 1, airborne: false, enemyType: 'default', sentinelCandidate: false, packMember: true, roleLabel: 'SWARMER' },
  'model_enemy_pyrite_golem': { role: 0, chaseSpeed: 3.5, separationWeight: 1.2, scale: 1, airborne: false, enemyType: 'default', sentinelCandidate: false, packMember: true, roleLabel: 'SWARMER' },
  'model_enemy_bog_fiend': { role: 0, chaseSpeed: 3.5, separationWeight: 1.2, scale: 1, airborne: false, enemyType: 'default', sentinelCandidate: false, packMember: true, roleLabel: 'SWARMER' },
  'model_enemy_shadow_jaguar': { role: 0, chaseSpeed: 3.5, separationWeight: 1.2, scale: 1, airborne: false, enemyType: 'default', sentinelCandidate: false, packMember: true, roleLabel: 'SWARMER' },
  'model_enemy_drowned_conquistador': { role: 0, chaseSpeed: 3.5, separationWeight: 1.2, scale: 1, airborne: false, enemyType: 'default', sentinelCandidate: false, packMember: true, roleLabel: 'SWARMER' },
  'model_enemy_cannibal_chieftain': { role: 0, chaseSpeed: 3.5, separationWeight: 1.2, scale: 1, airborne: false, enemyType: 'default', sentinelCandidate: false, packMember: true, roleLabel: 'SWARMER' },
  'model_enemy_bone_colossus': { role: 0, chaseSpeed: 3.5, separationWeight: 1.2, scale: 1, airborne: false, enemyType: 'default', sentinelCandidate: false, packMember: true, roleLabel: 'SWARMER' },
  'model_enemy_bamboo_golem': { role: 0, chaseSpeed: 3.5, separationWeight: 1.2, scale: 1, airborne: false, enemyType: 'default', sentinelCandidate: false, packMember: true, roleLabel: 'SWARMER' },
  'model_enemy_sun_priest_mummy': { role: 0, chaseSpeed: 3.5, separationWeight: 1.2, scale: 1, airborne: false, enemyType: 'default', sentinelCandidate: false, packMember: true, roleLabel: 'SWARMER' },
  'model_enemy_mangrove_siren': { role: 0, chaseSpeed: 3.5, separationWeight: 1.2, scale: 1, airborne: false, enemyType: 'default', sentinelCandidate: false, packMember: true, roleLabel: 'SWARMER' },
  'model_enemy_bat_chimera': { role: 0, chaseSpeed: 3.5, separationWeight: 1.2, scale: 1, airborne: false, enemyType: 'default', sentinelCandidate: false, packMember: true, roleLabel: 'SWARMER' },
  'model_enemy_dart_frog_shaman': { role: 0, chaseSpeed: 3.5, separationWeight: 1.2, scale: 1, airborne: false, enemyType: 'default', sentinelCandidate: false, packMember: true, roleLabel: 'SWARMER' },
  'model_enemy_obsidian_gargoyle': { role: 0, chaseSpeed: 3.5, separationWeight: 1.2, scale: 1, airborne: false, enemyType: 'default', sentinelCandidate: false, packMember: true, roleLabel: 'SWARMER' },
  'model_enemy_skull_collector': { role: 0, chaseSpeed: 3.5, separationWeight: 1.2, scale: 1, airborne: false, enemyType: 'default', sentinelCandidate: false, packMember: true, roleLabel: 'SWARMER' },
  'model_enemy_bog_witch': { role: 0, chaseSpeed: 3.5, separationWeight: 1.2, scale: 1, airborne: false, enemyType: 'default', sentinelCandidate: false, packMember: true, roleLabel: 'SWARMER' },
  'model_enemy_bleeding_heart_idol': { role: 0, chaseSpeed: 3.5, separationWeight: 1.2, scale: 1, airborne: false, enemyType: 'default', sentinelCandidate: false, packMember: true, roleLabel: 'SWARMER' },
  'model_enemy_relic_sentry': { role: 0, chaseSpeed: 3.5, separationWeight: 1.2, scale: 1, airborne: false, enemyType: 'default', sentinelCandidate: false, packMember: true, roleLabel: 'SWARMER' },
  'model_enemy_caiman_beastlord': { role: 0, chaseSpeed: 3.5, separationWeight: 1.2, scale: 1, airborne: false, enemyType: 'default', sentinelCandidate: false, packMember: true, roleLabel: 'SWARMER' },
  'model_enemy_miasma_ghoul': { role: 0, chaseSpeed: 3.5, separationWeight: 1.2, scale: 1, airborne: false, enemyType: 'default', sentinelCandidate: false, packMember: true, roleLabel: 'SWARMER' },
  'model_enemy_ash_zombie': { role: 0, chaseSpeed: 3.5, separationWeight: 1.2, scale: 1, airborne: false, enemyType: 'default', sentinelCandidate: false, packMember: true, roleLabel: 'SWARMER' },
  'model_enemy_thorn_dryad': { role: 0, chaseSpeed: 3.5, separationWeight: 1.2, scale: 1, airborne: false, enemyType: 'default', sentinelCandidate: false, packMember: true, roleLabel: 'SWARMER' },
  'model_enemy_loa_baron': { role: 0, chaseSpeed: 3.5, separationWeight: 1.2, scale: 1, airborne: false, enemyType: 'default', sentinelCandidate: false, packMember: true, roleLabel: 'SWARMER' },
  'model_enemy_sun_beetle_king': { role: 0, chaseSpeed: 3.5, separationWeight: 1.2, scale: 1, airborne: false, enemyType: 'default', sentinelCandidate: false, packMember: true, roleLabel: 'SWARMER' },
  'model_enemy_spectral_inquisitor': { role: 0, chaseSpeed: 3.5, separationWeight: 1.2, scale: 1, airborne: false, enemyType: 'default', sentinelCandidate: false, packMember: true, roleLabel: 'SWARMER' },
  'model_enemy_lava_salamander': { role: 0, chaseSpeed: 3.5, separationWeight: 1.2, scale: 1, airborne: false, enemyType: 'default', sentinelCandidate: false, packMember: true, roleLabel: 'SWARMER' },
  'model_enemy_root_stalker': { role: 0, chaseSpeed: 3.5, separationWeight: 1.2, scale: 1, airborne: false, enemyType: 'default', sentinelCandidate: false, packMember: true, roleLabel: 'SWARMER' },
  'model_enemy_coral_abomination': { role: 0, chaseSpeed: 3.5, separationWeight: 1.2, scale: 1, airborne: false, enemyType: 'default', sentinelCandidate: false, packMember: true, roleLabel: 'SWARMER' },
  'model_enemy_harpy_matriarch': { role: 0, chaseSpeed: 3.5, separationWeight: 1.2, scale: 1, airborne: false, enemyType: 'default', sentinelCandidate: false, packMember: true, roleLabel: 'SWARMER' },
  'model_enemy_shadow_drake': { role: 0, chaseSpeed: 3.5, separationWeight: 1.2, scale: 1, airborne: false, enemyType: 'default', sentinelCandidate: false, packMember: true, roleLabel: 'SWARMER' },
  'model_enemy_mire_beast': { role: 0, chaseSpeed: 3.5, separationWeight: 1.2, scale: 1, airborne: false, enemyType: 'default', sentinelCandidate: false, packMember: true, roleLabel: 'SWARMER' },
  'model_enemy_sun_serpent': { role: 0, chaseSpeed: 3.5, separationWeight: 1.2, scale: 1, airborne: false, enemyType: 'default', sentinelCandidate: false, packMember: true, roleLabel: 'SWARMER' },
  'model_enemy_sacrifice_priest': { role: 0, chaseSpeed: 3.5, separationWeight: 1.2, scale: 1, airborne: false, enemyType: 'default', sentinelCandidate: false, packMember: true, roleLabel: 'SWARMER' },
  'model_enemy_totem_juggernaut': { role: 0, chaseSpeed: 3.5, separationWeight: 1.2, scale: 1, airborne: false, enemyType: 'default', sentinelCandidate: false, packMember: true, roleLabel: 'SWARMER' },
  'model_enemy_obsidian_centurion': { role: 0, chaseSpeed: 3.5, separationWeight: 1.2, scale: 1, airborne: false, enemyType: 'default', sentinelCandidate: false, packMember: true, roleLabel: 'SWARMER' },
  'model_enemy_abyssal_kraken': { role: 0, chaseSpeed: 3.5, separationWeight: 1.2, scale: 1, airborne: false, enemyType: 'default', sentinelCandidate: false, packMember: true, roleLabel: 'SWARMER' },
  'model_enemy_ah_puch_dreadlord': { role: 1, chaseSpeed: 3, separationWeight: 2.2, scale: 1.5, airborne: false, enemyType: 'default', sentinelCandidate: false, packMember: true, roleLabel: 'BOSS' },
  'model_enemy_feathered_eclipse_serpent': { role: 1, chaseSpeed: 4, separationWeight: 2.5, scale: 1.8, airborne: true, enemyType: 'flyingMask', sentinelCandidate: false, packMember: true, roleLabel: 'BOSS' },
  'model_enemy_searing_cenote_gorgon': { role: 1, chaseSpeed: 3.6, separationWeight: 1.8, scale: 1.3, airborne: false, enemyType: 'default', sentinelCandidate: false, packMember: true, roleLabel: 'ELITE' },
  'model_enemy_volcanic_balor_juggernaut': { role: 1, chaseSpeed: 2.8, separationWeight: 3, scale: 1.7, airborne: false, enemyType: 'default', sentinelCandidate: false, packMember: true, roleLabel: 'BOSS' },
  'model_enemy_chacmool_blood_harbinger': { role: 1, chaseSpeed: 2.6, separationWeight: 2.4, scale: 1.4, airborne: false, enemyType: 'default', sentinelCandidate: false, packMember: true, roleLabel: 'BOSS' },
  'model_enemy_camazotz_blood_monarch': { role: 1, chaseSpeed: 4.5, separationWeight: 2, scale: 1.5, airborne: false, enemyType: 'default', sentinelCandidate: false, packMember: true, roleLabel: 'BOSS' },
  'model_enemy_deep_trench_leviathan': { role: 1, chaseSpeed: 3.4, separationWeight: 2.2, scale: 1.4, airborne: false, enemyType: 'default', sentinelCandidate: false, packMember: true, roleLabel: 'BOSS' },
  'model_enemy_tzekel_kan_archon': { role: 1, chaseSpeed: 3.2, separationWeight: 2, scale: 1.3, airborne: false, enemyType: 'default', sentinelCandidate: false, packMember: true, roleLabel: 'BOSS' },
  'model_enemy_ancient_jungle_colossus': { role: 1, chaseSpeed: 2.2, separationWeight: 3.2, scale: 2, airborne: false, enemyType: 'default', sentinelCandidate: false, packMember: true, roleLabel: 'BOSS' },
  'model_enemy_ixchel_blood_moon_empress': { role: 1, chaseSpeed: 3, separationWeight: 2, scale: 1.4, airborne: false, enemyType: 'default', sentinelCandidate: false, packMember: true, roleLabel: 'BOSS' },
};

/**
 * Creates a ready-to-use FrontierPackMobInit registration request
 * to pass directly into frontierPackSystem.syncMob(init)!
 */
export function createPackMobInit(
  assetKey: string,
  entityId: string,
  x: number,
  z: number,
  customLeash?: { x: number; z: number; radius: number } | null
): FrontierPackMobInit {
  const profile = FRONTIER_ENEMY_PACK_PROFILES[assetKey] || {
    role: 0,
    chaseSpeed: 3.5,
    separationWeight: 1.2,
    scale: 1.0,
    airborne: false,
    enemyType: 'default',
    sentinelCandidate: false,
    packMember: true,
    roleLabel: 'SWARMER',
  };

  return {
    entityId,
    x,
    z,
    chaseSpeed: profile.chaseSpeed,
    role: profile.role,
    scale: profile.scale,
    airborne: profile.airborne,
    enemyType: profile.enemyType,
    sentinelCandidate: profile.sentinelCandidate,
    separationWeight: profile.separationWeight,
    packMember: profile.packMember,
    leash: customLeash ?? null,
  };
}

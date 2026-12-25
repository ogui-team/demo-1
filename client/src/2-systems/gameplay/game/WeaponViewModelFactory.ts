/**
 * WeaponViewModelFactory — first-person weapon silhouettes.
 *
 * WHY THIS FILE EXISTS
 * --------------------
 * There used to be exactly one model in the whole first-person layer: four
 * boxes shaped like a pistol, shared by every weapon. Per-weapon differences
 * were limited to colour, scale and position, so a shotgun was a 1.08x wider
 * pistol and a longsword was a long pistol. You could not tell what you were
 * holding without reading the HUD.
 *
 * These are silhouette builders: the receiver length, the barrel diameter, the
 * magazine shape and the stock are per weapon class, so the shape alone tells
 * you the class.
 *
 * ZERO-ALLOCATION RULE
 * --------------------
 * A build is created ONCE per weapon key and cached. Switching weapons only
 * re-parents a cached hierarchy onto the view model root — it never builds, and
 * never disposes-and-recreates.
 *
 * Inside a build, geometry is shared too: there is ONE unit box, ONE unit tube
 * and ONE unit cone for the entire system, and every part is a mesh that sizes
 * itself through `scale`. So a cached pistol is ~14 meshes and ZERO geometries.
 * A naive builder would have allocated 14 BoxGeometry objects per weapon and
 * then thrown them away on every weapon swap, which is exactly the per-frame
 * garbage this engine is not allowed to produce.
 *
 * ANCHOR CONTRACT
 * ---------------
 * Every build carries its own `muzzleAnchor` placed at its own muzzle, and the
 * caller re-points the tracer / flash / glow paths at the active build's anchor.
 * Muzzle flash, tracer origin and the plus-glow therefore sit correctly on a
 * grenade launcher without any of them knowing which weapon is held.
 *
 * Plus-level accents are geometry that ALWAYS EXISTS and is switched on by
 * tier, rather than geometry that is added at +7. Building two variants per
 * weapon would double the cache for no visual gain, and a weapon that grows
 * new parts the moment you smith it is worse than one whose inlays light up.
 *
 * ONE CLASS RESOLVER, TWO CONSUMERS
 * ---------------------------------
 * {@link resolveWeaponSilhouetteClass} is the single authority on which shape
 * family a key belongs to, and it is deliberately exported rather than kept as a
 * private `switch`. The presentation system used to carry its own pose table
 * keyed on exact weapon keys, and the two drifted: the factory could build a
 * longsword, a shortsword and a physgun, while the presentation system refused to
 * mount any of them because the pose table had no entry — an empty hand for three
 * shipped weapons, with nothing in the log. One resolver, consulted by both,
 * removes the failure mode instead of documenting it.
 */

import * as THREE from 'three';
import { resolveCombatWeaponKey } from '../systems/combat/WeaponContracts';
import { CORRUPTION_EMISSIVE_COLOR, PHYSGUN_KEY, SILHOUETTE_REPRESENTATIVE, WEAPON_EMISSIVE_TIERS } from './WeaponViewModelFactoryConstants';
import type { EmissiveTier, WeaponViewModelBuild, WeaponViewModelMaterials } from './WeaponViewModelFactoryTypes';
import { WeaponSilhouetteClass } from './WeaponViewModelFactoryTypes';

interface TomeAccent {
  color: number;
  emissive: number;
  intensity: number;
}

const TOME_ACCENT_COLORS: Record<string, TomeAccent> = {
  default: { color: 0x7cb3ff, emissive: 0x4a8cff, intensity: 1.4 },
  fire: { color: 0xff9900, emissive: 0xff4400, intensity: 1.8 },
  frost: { color: 0x99ccff, emissive: 0x4488ff, intensity: 1.6 },
  thunder: { color: 0xaa66ff, emissive: 0x6600ff, intensity: 1.7 },
  shadow: { color: 0x6644aa, emissive: 0x4400aa, intensity: 1.5 },
  poison: { color: 0x88dd44, emissive: 0x44ff44, intensity: 1.6 },
  blood: { color: 0xff4444, emissive: 0xff0000, intensity: 1.7 },
  light: { color: 0xffdd44, emissive: 0xffaa00, intensity: 1.9 },
  earth: { color: 0xaa8844, emissive: 0x886600, intensity: 1.5 },
  water: { color: 0x66aadd, emissive: 0x4488cc, intensity: 1.6 },
  wind: { color: 0x88dd88, emissive: 0x44ff88, intensity: 1.6 },
  crystal: { color: 0xddddff, emissive: 0xaaaaee, intensity: 1.5 },
  spirit: { color: 0xbb88dd, emissive: 0x8844dd, intensity: 1.6 },
  arcane: { color: 0xff88ff, emissive: 0xff00ff, intensity: 1.8 },
  chaos: { color: 0x44ff88, emissive: 0x00ff44, intensity: 1.7 },
  time: { color: 0xddaa00, emissive: 0xaa8800, intensity: 1.8 },
  star: { color: 0xaa88ff, emissive: 0x6644ff, intensity: 1.7 },
  plasma: { color: 0x44ffff, emissive: 0x00ffff, intensity: 1.8 },
  quantum: { color: 0x88ffff, emissive: 0x44ffff, intensity: 1.8 },
  hyper: { color: 0x88ffff, emissive: 0x44ffff, intensity: 1.8 },
  neon: { color: 0xff88ff, emissive: 0xff00ff, intensity: 1.9 },
  prism: { color: 0xffdd44, emissive: 0xffaa00, intensity: 1.8 },
  celestial: { color: 0xffdd44, emissive: 0xffaa00, intensity: 1.9 },
  eclipse: { color: 0x6644aa, emissive: 0x4400aa, intensity: 1.6 },
  mystic: { color: 0xbb88dd, emissive: 0x8844dd, intensity: 1.7 },
  veil: { color: 0x8888aa, emissive: 0x555577, intensity: 1.4 },
  twilight: { color: 0xffaa66, emissive: 0xff8800, intensity: 1.7 },
};

function tomeElementForKey(key: string): string {
  const k = key.toLowerCase();
  if (k.includes('fire') || k.includes('flame') || k.includes('lava')) return 'fire';
  if (k.includes('frost') || k.includes('ice') || k.includes('snow')) return 'frost';
  if (k.includes('thunder') || k.includes('storm') || k.includes('gale')) return 'thunder';
  if (k.includes('shadow') || k.includes('void') || k.includes('rift')) return 'shadow';
  if (k.includes('poison') || k.includes('acid')) return 'poison';
  if (k.includes('blood')) return 'blood';
  if (k.includes('light') || k.includes('radiant') || k.includes('dawn') || k.includes('sun')) return 'light';
  if (k.includes('earth') || k.includes('nature') || k.includes('root')) return 'earth';
  if (k.includes('water')) return 'water';
  if (k.includes('wind')) return 'wind';
  if (k.includes('crystal') || k.includes('rune') || k.includes('ring') || k.includes('spiral')) return 'crystal';
  if (k.includes('spirit') || k.includes('necrom') || k.includes('curse')) return 'spirit';
  if (k.includes('arcane') || k.includes('laser')) return 'arcane';
  if (k.includes('chaos') || k.includes('glitch')) return 'chaos';
  if (k.includes('time')) return 'time';
  if (k.includes('star') || k.includes('nova') || k.includes('cosmic') || k.includes('nebula')) return 'star';
  if (k.includes('plasma') || k.includes('quantum') || k.includes('hyper')) return 'plasma';
  if (k.includes('neon')) return 'neon';
  if (k.includes('prism')) return 'prism';
  if (k.includes('celestial')) return 'celestial';
  if (k.includes('eclipse')) return 'eclipse';
  if (k.includes('mystic')) return 'mystic';
  if (k.includes('veil')) return 'veil';
  if (k.includes('twilight')) return 'twilight';
  if (k.includes('fang')) return 'crystal';
  return 'default';
}

function makeAccentMaterial(base: THREE.Material): THREE.MeshLambertMaterial {
  const baseColor = (base as THREE.MeshLambertMaterial).color;
  return new THREE.MeshLambertMaterial({
    color: typeof baseColor?.getHex === 'function' ? baseColor.getHex() : 0xffffff,
    emissive: 0x000000,
    emissiveIntensity: 1,
    flatShading: true,
    depthTest: true,
    depthWrite: true,
  });
}

/**
 * Resolves the accent colour and intensity for a plus level.
 *
 * `isCorrupted` WINS over the tier. A +12 branded relic keeps its plus level in
 * the stats, so tinting it gold would advertise the best item in the bag while
 * it is half-brittle, soulbound and immune to further smithing. Red says "this
 * is a relic", which is the information the player actually needs at a glance.
 *
 * The tier's intensity is kept, so a corrupted +12 still looks powerful — it
 * just no longer looks desirable.
 */
export function resolveEmissiveTier(enhancementLevel: number, isCorrupted = false): EmissiveTier | null {
  let hit: EmissiveTier | null = null;
  for (const tier of WEAPON_EMISSIVE_TIERS) {
    if (enhancementLevel >= tier.from) hit = tier;
  }
  if (isCorrupted) {
    if (!hit) hit = { from: 0, color: CORRUPTION_EMISSIVE_COLOR, intensity: 1.2 };
    return { from: hit.from, color: CORRUPTION_EMISSIVE_COLOR, intensity: hit.intensity };
  }
  return hit;
}

/**
 * Normalises an inventory item id to a weapon key.
 *
 * THE presentation layer is fed BOTH vocabularies, which is the whole reason
 * this function exists:
 *
 *  - the TOOLBAR hands out catalog ids (`weapon_macuahuitl`, `weapon_rifle_ar`)
 *  - the COMBAT layer speaks `WEAPON_PRESETS` keys (`macuahuitl`, `rifle`)
 *
 * Switching the silhouette class on the raw toolbar id sent every single weapon
 * to the `default` arm — which is SIDEARM — so a macuahuitl, a rifle and a flare
 * gun all drew the same pistol. The feel table missed for the same reason, which
 * is why the recoil also looked uniform.
 *
 * The `weapon_` aliases (`rifle_ar` → `rifle`, `knife` → `macuahuitl`) resolve
 * through the shared contracts table rather than a second local copy, so the
 * view model, the toolbar and the combat layer cannot drift apart on which item
 * is which weapon.
 *
 * Non-`weapon_` ids pass through untouched: `physgun_tool` is a tool, is not in
 * the combat layer at all, and must survive as its own key.
 */
export function normalizeSilhouetteKey(itemOrWeaponId: string): string {
  if (!itemOrWeaponId.startsWith('weapon_')) return itemOrWeaponId;
  return resolveCombatWeaponKey(itemOrWeaponId) ?? itemOrWeaponId;
}

/**
 * Which shape family a weapon key belongs to.
 *
 * A blade is a blade for shape purposes, but not for FEEL — the macuahuitl, the
 * shortsword and the longsword want visibly different recoil, because their
 * reach differs by more than a factor of two. So the class answers "what shape
 * does this draw", and the presentation layer keys its feel table on the exact
 * key and falls back to the class's representative weapon.
 *
 * @see resolveSilhouetteRepresentative for the fallback direction.
 */
export function resolveWeaponSilhouetteClass(weaponKey: string): WeaponSilhouetteClass {
  const normalized = normalizeSilhouetteKey(weaponKey);
  // Every tome is a caster's book/staff, never the SIDEARM default — without
  // this short-circuit all 46 tome presets fell through to the pistol arm.
  if (normalized.startsWith('tome_')) return WeaponSilhouetteClass.STAFF;
  switch (normalized) {
    case PHYSGUN_KEY:
      return WeaponSilhouetteClass.PHYSGUN;
    case 'smg':
      // Was missing entirely, which is why the SMG was drawn as a pistol: the
      // `default` arm below is SIDEARM, so an SMG came out as a plausible-looking
      // sidearm and nothing flagged it. A whole weapon class, silently wearing
      // another one's geometry.
      return WeaponSilhouetteClass.SMG;
    case 'flareGun':
      return WeaponSilhouetteClass.SIDEARM;
    // ── The loot expansion. Class is only the FALLBACK now that each of these
    // has a builder, but it is what the presentation system's feel table falls
    // back on, so it has to be right or a war scythe borrows a pistol's recoil.
    case 'revolver':
    case 'machinePistol':
      return WeaponSilhouetteClass.SIDEARM;
    case 'shotgun':
    case 'scatterGun':
    case 'autoShotgun':
      return WeaponSilhouetteClass.SHOTGUN;
    case 'rifle':
    case 'burstRifle':
    case 'repeater':
    case 'marksmanRifle':
    case 'plasmaCarbine':
      return WeaponSilhouetteClass.LONG_GUN;
    case 'grenadeLauncher':
    // The flamethrower is a LAUNCHER by feel, not by shape: heavy, front-heavy,
    // and it commits you to standing still. Borrowing the grenade launcher's
    // recoil profile is right; borrowing its silhouette is not, which is why the
    // class is a fallback and not a builder.
    case 'flamethrower':
    case 'incinerator_gauntlet':
      return WeaponSilhouetteClass.LAUNCHER;
    case 'poisonBlowgun':
    // The bone caster is a poison weapon, so it inherits the blowgun's precise,
    // low-recoil feel rather than the staff's caster cadence.
    case 'boneCaster':
      return WeaponSilhouetteClass.BLOWGUN;
    case 'nailgun':
    case 'arcProjector':
      return WeaponSilhouetteClass.SMG;
    case 'macuahuitl':
    case 'knife':
    // Combat Knife (LOC-001): its own preset now, so it must not fall through
    // to SIDEARM and be drawn as a pistol. A blade is a blade.
    case 'shortsword':
    case 'longsword':
    case 'warScythe':
    case 'glaive':
    case 'stoneHammer':
    case 'karambit':
    case 'boneCudgel':
    // ── The melee generation that had NO class at all. ────────────────────────
    // Every one of these fell through the `default` arm below to SIDEARM and
    // was drawn as a pistol — eight swords, two axes, a halberd, a hammer and
    // a scythe, all holding a handgun, with nothing anywhere saying so. The
    // same shape as the SMG and the longbow before them: a missing `case` in a
    // classifier whose fallback is a DIFFERENT THING rather than an error.
    //
    // They are all BLADE-family for shape, which is what the class means — a
    // hafted head on a grip, whether that head cuts, crushes or reaps. Each has
    // a feel profile of its own (the presentation system's table is keyed on the
    // exact key), so the recoil still differs per weapon; only the GEOMETRY is
    // shared, and sharing it is what the family builder is for.
    case 'shortswordDawn':
    case 'bastardSword':
    case 'runicAxe':
    case 'halberdEclipse':
    case 'warHammer':
    case 'jadeDagger':
    case 'cenoteScythe':
    case 'sunDiscGlaive':
    case 'soulLanternMace':
    // ── Club and dagger were also absent. ─────────────────────────────────────
    // A club is a hafted blunt head — BLADE by shape. A dagger is a short blade
    // — BLADE by shape. Both fell through to SIDEARM and were drawn as pistols.
    case 'club':
    case 'dagger':
      return WeaponSilhouetteClass.BLADE;
    case 'spiritSwarmStaff':
    case 'spiritLantern':
    // The rallying horn's twin: a staff's shape and cadence, with its own glow.
    case 'fireStaff':
      return WeaponSilhouetteClass.STAFF;
    case 'quetzalBow':
      // Was absent, which is the whole of WEAP-001's "no mesh in hand": the
      // `default` arm is SIDEARM, so the longbow was drawn as a pistol —
      // plausible, unmistakably wrong, and silent. A bow is not a gun with a
      // longer barrel; it needs its own class and its own builder.
      return WeaponSilhouetteClass.BOW;
    // A crossbow is the bow family: a prod and a string with a stock. Borrowing
    // the bow's geometry gives it limbs and a nocked bolt rather than the
    // pistol it was being drawn as, and the stock is a proportion the bow
    // builder's riser already reads as.
    case 'jungleCrossbow':
    case 'longbow':
    case 'recurveBow':
      // The specialist bows: same shape family as quetzalBow, different draw
      // and damage. Borrow the bow's geometry rather than being drawn as a
      // pistol through the `default` arm.
      return WeaponSilhouetteClass.BOW;
    case 'crownsword':
    case 'titan_breaker':
    case 'merchant_dagger':
      return WeaponSilhouetteClass.BLADE;
    case 'wayfarer_reis':
      return WeaponSilhouetteClass.LONG_GUN;
    case 'warden_stave':
      return WeaponSilhouetteClass.STAFF;
    default:
      // A pistol is not a switch case of its own because the SIDEARM builder
      // already produces exactly the right body, and a `case 'pistol':` arm would
      // be a second place to forget to add the next sidearm.
      return WeaponSilhouetteClass.SIDEARM;
  }
}

/**
 * The weapon key whose FEEL a class falls back to.
 *
 * Chosen as the entry that most defines the class, because a new weapon in a
 * class should inherit the pose of its most characteristic member until someone

/**
 * The weapon key to borrow a pose profile from, given a key with no own entry.
 *
 * The representative is not necessarily a key that EXISTS in the feel table, so
 * the result is `string | null` and the caller decides what an absent
 * representative means. Returning null rather than a guess is the point: a
 * silent default here is how a longs sword ends up with a pistol's recoil.
 */
export function resolveSilhouetteRepresentative(weaponKey: string): string | null {
  const normalized = normalizeSilhouetteKey(weaponKey);
  const representative = SILHOUETTE_REPRESENTATIVE[resolveWeaponSilhouetteClass(normalized)];
  // The weapon IS its own class's representative. Returning the key here would
  // make the caller's step 2 a no-op lookup of a profile its step 1 already
  // missed, which reads as a confusing self-reference rather than as "nothing
  // to inherit".
  return representative === undefined || representative === normalized ? null : representative;
}

export class WeaponViewModelFactory {
  // ── Shared geometry. One of each, for the whole system. ────────────────
  private readonly unitBox = new THREE.BoxGeometry(1, 1, 1);
  private readonly unitTube = new THREE.CylinderGeometry(0.5, 0.5, 1, 10);
  /** Wide base, apex at +Y — rotated to point forward by `part()`. */
  private readonly unitCone = new THREE.ConeGeometry(0.5, 1, 10);

  private readonly cache = new Map<string, WeaponViewModelBuild>();
  private readonly renderOrder: number;

  constructor(
    private readonly materials: WeaponViewModelMaterials,
    renderOrder: number,
  ) {
    this.renderOrder = renderOrder;
  }

  /** Cached. Safe to call every frame; the second call is a map lookup. */
  build(weaponKey: string): WeaponViewModelBuild {
    // Cached on the NORMALISED key, so `weapon_rifle_ar` and `rifle` share one
    // build instead of building the same silhouette twice under two names.
    const key = normalizeSilhouetteKey(weaponKey);
    const existing = this.cache.get(key);
    if (existing) return existing;
    const created = this.buildUncached(key);
    this.cache.set(key, created);
    return created;
  }

  dispose(): void {
    for (const build of this.cache.values()) {
      build.root.removeFromParent();
      build.accentMaterial.dispose();
    }
    this.cache.clear();
    this.unitBox.dispose();
    this.unitTube.dispose();
    this.unitCone.dispose();
  }

  // ── Part helpers ───────────────────────────────────────────────────────

  /**
   * One part = one mesh on shared geometry.
   *
   * Size comes from `scale`, never from the geometry, which is what lets a
   * 30-part rifle cost zero geometry objects.
   */
  private part(
    parent: THREE.Object3D,
    geometry: THREE.BufferGeometry,
    material: THREE.Material,
    x: number, y: number, z: number,
    sx: number, sy: number, sz: number,
    rx = 0, ry = 0, rz = 0,
  ): THREE.Mesh {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.set(x, y, z);
    mesh.scale.set(sx, sy, sz);
    mesh.rotation.set(rx, ry, rz);
    mesh.renderOrder = this.renderOrder;
    parent.add(mesh);
    return mesh;
  }

  private box(
    parent: THREE.Object3D,
    material: THREE.Material,
    x: number, y: number, z: number,
    sx: number, sy: number, sz: number,
    rx = 0, ry = 0, rz = 0,
  ): THREE.Mesh {
    return this.part(parent, this.unitBox, material, x, y, z, sx, sy, sz, rx, ry, rz);
  }

  /**
   * A tube along the view axis. Cylinders are built on +Y, so the -90 deg
   * X rotation is what points them forward (-Z) — every barrel in the game.
   */
  private tube(
    parent: THREE.Object3D,
    material: THREE.Material,
    x: number, y: number, z: number,
    radius: number, length: number,
    rx = -Math.PI / 2,
  ): THREE.Mesh {
    return this.part(
      parent, this.unitTube, material, x, y, z,
      radius * 2, length, radius * 2,
      rx, 0, 0,
    );
  }

  /**
   * A cone whose apex points forward, for muzzle bells and blade tips.
   *
   * SINK THE BASE. A cone whose base plane is flush with the front face of the
   * part it caps shares that plane, and the two coplanar surfaces z-fight: the
   * tip flickers and reads as a faceted ball stuck on the end. The same applies
   * to `tube` — a collar must never have the radius of the barrel it wraps over
   * an overlapping length.
   *
   * Every caller therefore buries the base a few millimetres INSIDE the parent
   * part. What shows is the taper, and the join is a transverse intersection
   * rather than two surfaces fighting for the depth buffer.
   *
   * `sx`/`sy` squash the base cross-section, which is how a blade gets a point
   * as wide as its flat and as thin as its edge. Keep both pulled just inside
   * the parent's own cross-section, or the base pokes past an edge and reads as
   * a flare.
   */
  private nose(
    parent: THREE.Object3D,
    material: THREE.Material,
    x: number, y: number, z: number,
    radius: number, length: number,
    sx = 1, sy = 1,
  ): THREE.Mesh {
    return this.part(
      parent, this.unitCone, material, x, y, z,
      radius * 2 * sx, length, radius * 2 * sy,
      -Math.PI / 2, 0, 0,
    );
  }

  /** A thin luminous inlay. Every accent in every weapon is one of these. */
  private glow(
    build: { accents: THREE.Group; accentMaterial: THREE.MeshLambertMaterial },
    x: number, y: number, z: number,
    sx: number, sy: number, sz: number,
    rx = 0, ry = 0, rz = 0,
  ): THREE.Mesh {
    return this.part(build.accents, this.unitBox, build.accentMaterial, x, y, z, sx, sy, sz, rx, ry, rz);
  }

  /** Stacked thin plates: grip wrap, magazine curve, stock cheek. */
  private wrap(
    parent: THREE.Object3D,
    material: THREE.Material,
    x: number, y: number, z: number,
    sx: number, sy: number, sz: number,
    count: number,
    stepY: number,
    stepZ = 0,
    stepRx = 0,
  ): void {
    for (let i = 0; i < count; i++) {
      this.box(
        parent, material,
        x, y + stepY * i, z + stepZ * i,
        sx, sy, sz,
        stepRx * i, 0, 0,
      );
    }
  }

  // ── Dispatch ───────────────────────────────────────────────────────────

  private buildUncached(weaponKey: string): WeaponViewModelBuild {
    const root = new THREE.Group();
    const accents = new THREE.Group();
    accents.visible = false;
    const muzzleAnchor = new THREE.Object3D();
    const accentMaterial = makeAccentMaterial(this.materials.accent);
    const build: WeaponViewModelBuild = { root, muzzleAnchor, accents, accentMaterial };

    // Resolved ONCE and then switched on, rather than switching on `weaponKey`.
    // These two spellings look equivalent and are not: `weaponKey` is a string, so
    // `case WeaponSilhouetteClass.SIDEARM` (0) could never match it and every
    // weapon silently fell through to the default arm — which renders as a
    // plausible pistol, so nothing looked broken except the three silhouettes the
    // player was actually holding. One resolution, one discriminant.
    const silhouetteClass = resolveWeaponSilhouetteClass(weaponKey);

    // The PHYSGUN is a TOOL, not a weapon, so its emitters are STRUCTURAL: they
    // are lit from the first frame and stay lit at any plus level, because a tool
    // is never smithed. Stamped on the root's userData rather than inferred from
    // "the accent group happens to be visible", so the presentation system's tier
    // writer has an explicit flag to respect instead of a heuristic that has to
    // guess and can guess wrong on a weapon swap.
    if (silhouetteClass === WeaponSilhouetteClass.PHYSGUN) {
      accentMaterial.emissive.setHex(0x4de0d0);
      accentMaterial.emissiveIntensity = 1.6;
      root.userData.structuralGlow = true;
    }

    // ONE BUILDER PER WEAPON, class only as the fallback.
    //
    // Dispatch used to switch on the CLASS, which collapsed every weapon in a
    // family onto one shape plus a parameter: the three blades were the same
    // silhouette at three lengths, and the SMG — having no case at all — fell
    // through to SIDEARM and came out as a pistol. A parameter can stretch a
    // silhouette; it cannot make one heavier, or turn a club into a sword. The
    // exact key is the discriminant now, and the class is only consulted for a
    // key that has no builder of its own.
    this.dispatchBuilder(build, weaponKey, silhouetteClass);

    root.add(accents);
    root.add(muzzleAnchor);
    root.traverse((object) => { object.renderOrder = this.renderOrder; });
    return build;
  }

  private dispatchBuilder(
    build: WeaponViewModelBuild,
    weaponKey: string,
    silhouetteClass: WeaponSilhouetteClass,
  ): void {
    // Tome short-circuit: every tome draws the caster book, never the family
    // fallback (which for an unlisted key is the sidearm builder).
    if (normalizeSilhouetteKey(weaponKey).startsWith('tome_')) {
      this.buildTome(build, weaponKey);
      return;
    }
    switch (weaponKey) {
      case 'pistol':
        // The flare gun is a sidearm with a parameter, not a second builder: it
        // is the same frame and grip with a fatter barrel, and a builder of its
        // own would be the whole pose profile duplicated for one tube.
        this.buildSidearm(build, false);
        return;
      case 'flareGun':
        this.buildSidearm(build, true);
        return;
      case 'smg':
        this.buildSmg(build);
        return;
      case 'shotgun':
        this.buildShotgun(build);
        return;
      case 'rifle':
        this.buildLongGun(build, false);
        return;
      case 'burstRifle':
        this.buildLongGun(build, true);
        return;
      case 'grenadeLauncher':
        this.buildLauncher(build);
        return;
      case 'poisonBlowgun':
        this.buildBlowgun(build);
        return;
      case 'macuahuitl':
        this.buildMacuahuitl(build);
        return;
      case 'knife':
        this.buildKnife(build);
        return;
      case 'shortsword':
        this.buildShortsword(build);
        return;
      case 'longsword':
        this.buildLongsword(build);
        return;
      case 'spiritSwarmStaff':
        this.buildStaff(build);
        return;
      case 'quetzalBow':
        this.buildBow(build);
        return;
       case 'torch':
         this.buildTorch(build);
         return;
       case 'gold_bag':
         this.buildCoinBag(build);
         return;
        case 'tome_frost_nova':
        case 'tome_fireball':
        case 'tome_poison_seed':
        case 'tome_lesserFlame':
          this.buildTome(build, weaponKey);
          return;
      case PHYSGUN_KEY:
        this.buildPhysgun(build);
        return;
      // ── The loot expansion. One builder per weapon, not per family: a
      // parameter can stretch a silhouette but it cannot make a revolver a
      // cylinder gun or a karambit a ring.
      case 'revolver':
        this.buildRevolver(build);
        return;
      case 'machinePistol':
        this.buildMachinePistol(build);
        return;
      case 'repeater':
        this.buildRepeater(build);
        return;
      case 'marksmanRifle':
        this.buildMarksmanRifle(build);
        return;
      case 'scatterGun':
        this.buildScatterGun(build);
        return;
      case 'autoShotgun':
        this.buildAutoShotgun(build);
        return;
      case 'nailgun':
        this.buildNailgun(build);
        return;
      case 'arcProjector':
        this.buildArcProjector(build);
        return;
      case 'flamethrower':
        this.buildFlamethrower(build);
        return;
      case 'plasmaCarbine':
        this.buildPlasmaCarbine(build);
        return;
      case 'warScythe':
        this.buildWarScythe(build);
        return;
      case 'glaive':
        this.buildGlaive(build);
        return;
      case 'stoneHammer':
        this.buildStoneHammer(build);
        return;
      case 'karambit':
        this.buildKarambit(build);
        return;
      case 'boneCudgel':
        this.buildBoneCudgel(build);
        return;
      case 'spiritLantern':
        this.buildSpiritLantern(build);
        return;
      case 'boneCaster':
        this.buildBoneCaster(build);
        return;
      // ── Weapons authored after dispatchBuilder's original list: route each
      // to its closest matching builder so they draw their own silhouette
      // instead of the family fallback.
      case 'club':
        this.buildKnife(build);
        return;
      case 'shortswordDawn':
        this.buildShortsword(build);
        return;
      case 'bastardSword':
        this.buildLongsword(build);
        return;
      case 'runicAxe':
        this.buildMacuahuitl(build);
        return;
      case 'halberdEclipse':
        this.buildLongsword(build);
        return;
      case 'warHammer':
        this.buildStoneHammer(build);
        return;
      case 'jadeDagger':
        this.buildKnife(build);
        return;
      case 'cenoteScythe':
        this.buildWarScythe(build);
        return;
      case 'sunDiscGlaive':
        this.buildGlaive(build);
        return;
      case 'jungleCrossbow':
        this.buildBow(build);
        return;
      case 'incinerator_gauntlet':
        this.buildLauncher(build);
        return;
      default:
        break;
    }

    // No builder of its own — borrow the family's, so a newly added weapon still
    // gets a plausible hand rather than a hole.
    switch (silhouetteClass) {
      case WeaponSilhouetteClass.SHOTGUN:
        this.buildShotgun(build);
        return;
      case WeaponSilhouetteClass.LONG_GUN:
        this.buildLongGun(build, false);
        return;
      case WeaponSilhouetteClass.LAUNCHER:
        this.buildLauncher(build);
        return;
      case WeaponSilhouetteClass.BLOWGUN:
        this.buildBlowgun(build);
        return;
      case WeaponSilhouetteClass.BLADE:
        this.buildMacuahuitl(build);
        return;
      case WeaponSilhouetteClass.STAFF:
        this.buildStaff(build);
        return;
      case WeaponSilhouetteClass.BOW:
        // The family fallback for a future bow with no builder of its own.
        this.buildBow(build);
        return;
      case WeaponSilhouetteClass.PHYSGUN:
        this.buildPhysgun(build);
        return;
      case WeaponSilhouetteClass.SMG:
        this.buildSmg(build);
        return;
      case WeaponSilhouetteClass.SIDEARM:
      default:
        this.buildSidearm(build, false);
        return;
    }
  }

  // ── Silhouette classes ─────────────────────────────────────────────────

  /**
   * SIDEARM — pistol and flare gun.
   *
   * Recognisable by: a short compact slide, a visible trigger guard made of two
   * thin bars, a heavy angled grip, and a low square rear sight. The flare gun
   * is told apart by its fat, slightly up-angled signal barrel with a flared
   * bell and a second tube running alongside it.
   */
  private buildSidearm(build: WeaponViewModelBuild, signal: boolean): void {
    const { root, muzzleAnchor } = build;
    const body = this.materials.body;
    const grip = this.materials.grip;
    const accent = this.materials.accent;

    // Slide, with a beveled front step so the top is not a plain slab.
    this.box(root, body, 0, 0.015, -0.05, 0.072, 0.086, 0.30);
    this.box(root, body, 0, 0.052, -0.15, 0.064, 0.022, 0.10);

    if (signal) {
      // Fat angled signal barrel plus a bell — the flare gun's whole read.
      this.tube(root, body, 0, 0.02, -0.30, 0.036, 0.22, -Math.PI / 2 + 0.14);
      this.nose(root, body, 0, 0.05, -0.44, 0.055, 0.10);
      this.tube(root, accent, 0.030, -0.01, -0.24, 0.014, 0.20, -Math.PI / 2 + 0.14);
      muzzleAnchor.position.set(0, 0.06, -0.48);
    } else {
      this.tube(root, accent, 0, 0.015, -0.215, 0.017, 0.07);
      muzzleAnchor.position.set(0, 0.015, -0.26);
    }

    // Frame and trigger guard: two bars, because a single box reads as a solid
    // block and the gap is what makes it look like a pistol.
    this.box(root, body, 0, -0.055, 0.03, 0.066, 0.055, 0.17);
    this.box(root, accent, 0, -0.093, -0.025, 0.050, 0.012, 0.012);
    this.box(root, accent, 0, -0.076, 0.012, 0.050, 0.036, 0.011);
    this.box(root, accent, 0, -0.070, -0.043, 0.048, 0.012, 0.010);

    // Heavy grip with a leather wrap and a visible magazine base.
    this.box(root, grip, 0, -0.16, 0.105, 0.066, 0.20, 0.095, -0.30);
    this.wrap(root, accent, 0, -0.13, 0.088, 0.070, 0.010, 0.072, 4, 0.026, 0.007, -0.30);
    this.box(root, accent, 0, -0.253, 0.145, 0.056, 0.014, 0.086, -0.30);

    // Sights: a rear notch and a front post.
    this.box(root, accent, -0.018, 0.062, 0.075, 0.012, 0.018, 0.016);
    this.box(root, accent, 0.018, 0.062, 0.075, 0.012, 0.018, 0.016);
    this.box(root, accent, 0, 0.058, -0.185, 0.010, 0.020, 0.012);

    // Inlays: slide stripes and a grip medallion.
    this.glow(build, -0.038, 0.020, -0.06, 0.005, 0.014, 0.24);
    this.glow(build, 0.038, 0.020, -0.06, 0.005, 0.014, 0.24);
    this.glow(build, 0, -0.20, 0.075, 0.030, 0.030, 0.008, -0.30);
  }

  /**
   * SHOTGUN — the widest, lowest silhouette in the game.
   *
   * Recognisable by: TWO parallel barrels rather than one, a ribbed pump grip
   * under the barrel, and a heavy shoulder stock that drops away behind the
   * receiver. Nothing else in the game has twin tubes.
   */
  private buildShotgun(build: WeaponViewModelBuild): void {
    const { root, muzzleAnchor } = build;
    const body = this.materials.body;
    const grip = this.materials.grip;
    const accent = this.materials.accent;

    // Twin barrels with a clamp band.
    this.tube(root, body, -0.030, 0.012, -0.30, 0.022, 0.44);
    this.tube(root, body, 0.030, 0.012, -0.30, 0.022, 0.44);
    this.box(root, accent, 0, 0.012, -0.44, 0.098, 0.052, 0.030);
    this.box(root, accent, 0, 0.012, -0.16, 0.094, 0.050, 0.026);
    muzzleAnchor.position.set(0, 0.012, -0.53);

    // Ribbed pump action — four ridges is what sells "pump" at a glance.
    this.box(root, grip, 0, -0.062, -0.185, 0.104, 0.078, 0.19);
    this.wrap(root, accent, 0, -0.088, -0.250, 0.110, 0.013, 0.130, 4, 0.0, 0.034, 0);

    // Receiver, then a stock that drops hard — the "shoulder mounted" read.
    this.box(root, body, 0, -0.010, 0.045, 0.092, 0.112, 0.26);
    this.box(root, body, 0, -0.105, 0.235, 0.082, 0.115, 0.30, 0.24);
    this.box(root, body, 0, -0.036, 0.395, 0.090, 0.150, 0.045, 0.24);
    this.box(root, grip, 0, -0.058, 0.150, 0.070, 0.070, 0.14, 0.24);

    // Bead front sight on a raised rib.
    this.box(root, accent, 0, 0.052, -0.40, 0.010, 0.022, 0.012);
    this.box(root, accent, 0, 0.040, -0.24, 0.030, 0.014, 0.16);

    // Shell carrier on the receiver, plus barrel inlays.
    this.box(root, accent, -0.050, -0.040, 0.070, 0.012, 0.060, 0.150);
    this.box(root, accent, 0.050, -0.040, 0.070, 0.012, 0.060, 0.150);
    this.glow(build, 0, 0.040, -0.30, 0.014, 0.006, 0.34);
    this.glow(build, -0.050, -0.040, 0.070, 0.006, 0.050, 0.130);
    this.glow(build, 0.050, -0.040, 0.070, 0.006, 0.050, 0.130);
  }

  /**
   * LONG GUN — rifle and burst rifle.
   *
   * Recognisable by: a long slim barrel with a muzzle brake, a handguard with
   * energy grooves, a CURVED box magazine (the burst rifle's is straight and
   * stubbier, and its barrel is shorter — the two read apart at a glance), and
   * a stock with a raised cheek rest.
   */
  private buildLongGun(build: WeaponViewModelBuild, burst: boolean): void {
    const { root, muzzleAnchor } = build;
    const body = this.materials.body;
    const grip = this.materials.grip;
    const accent = this.materials.accent;
    const barrelLength = burst ? 0.30 : 0.42;
    const barrelZ = burst ? -0.24 : -0.31;

    this.tube(root, body, 0, 0.020, barrelZ, 0.016, barrelLength);
    // Muzzle brake: a fatter collar plus three slots. No other weapon has one.
    this.tube(root, accent, 0, 0.020, barrelZ - barrelLength / 2 - 0.030, 0.029, 0.070);
    for (let i = -1; i <= 1; i++) {
      this.box(root, body, i * 0.016, 0.020, barrelZ - barrelLength / 2 - 0.030, 0.008, 0.052, 0.046);
    }
    muzzleAnchor.position.set(0, 0.020, barrelZ - barrelLength / 2 - 0.075);

    // Handguard with a top rail.
    this.box(root, body, 0, 0.010, -0.19, 0.076, 0.080, burst ? 0.24 : 0.32);
    this.box(root, accent, 0, 0.052, -0.19, 0.040, 0.012, burst ? 0.24 : 0.32);
    this.wrap(root, accent, 0, -0.040, -0.26, 0.080, 0.010, 0.070, 3, 0.0, 0.042, 0);

    // Receiver and top rail.
    this.box(root, body, 0, -0.005, 0.055, 0.080, 0.100, 0.26);
    this.box(root, accent, 0, 0.055, -0.02, 0.034, 0.014, 0.30);

    if (burst) {
      // Straight, boxy, four visible rounds.
      this.box(root, grip, 0, -0.135, 0.030, 0.062, 0.150, 0.080, 0.06);
      this.wrap(root, accent, -0.018, -0.095, 0.030, 0.012, 0.060, 0.070, 2, 0.0, 0.0, 0);
      this.wrap(root, accent, 0.018, -0.095, 0.030, 0.012, 0.060, 0.070, 2, 0.0, 0.0, 0);
    } else {
      // Curved banana magazine: four plates, each rotated a little more.
      for (let i = 0; i < 4; i++) {
        this.box(
          root, grip,
          0, -0.098 - i * 0.036, 0.030 + i * 0.009,
          0.060, 0.040, 0.078,
          0.05 + i * 0.16, 0, 0,
        );
      }
      this.box(root, accent, 0, -0.244, 0.062, 0.064, 0.014, 0.080, 0.55);
    }

    // Pistol grip and a stock with a cheek riser.
    this.box(root, grip, 0, -0.135, 0.150, 0.062, 0.180, 0.088, -0.28);
    this.wrap(root, accent, 0, -0.110, 0.132, 0.066, 0.010, 0.070, 3, 0.026, 0.006, -0.28);
    this.box(root, body, 0, -0.060, 0.290, 0.070, 0.100, 0.26, 0.16);
    this.box(root, body, 0, 0.005, 0.250, 0.062, 0.030, 0.16, 0.16);
    this.box(root, grip, 0, -0.020, 0.412, 0.076, 0.130, 0.040, 0.16);

    // Iron sights, front and rear.
    this.box(root, accent, 0, 0.070, -0.30, 0.026, 0.026, 0.020);
    this.box(root, accent, 0, 0.072, 0.060, 0.036, 0.024, 0.018);

    // Inlays: three energy grooves stacked down the handguard, plus a mag base
    // plate on the rifle. A single groove reads as a scratch; three read as a
    // power cell.
    for (let i = -1; i <= 1; i++) {
      this.glow(build, 0, 0.018 + i * 0.022, -0.19, 0.070, 0.007, burst ? 0.20 : 0.28);
    }
    this.glow(build, -0.032, 0.020, -0.19, 0.005, 0.014, burst ? 0.20 : 0.28);
    this.glow(build, 0.032, 0.020, -0.19, 0.005, 0.014, burst ? 0.20 : 0.28);
    this.glow(build, 0, 0.058, 0.020, 0.026, 0.006, 0.22);
    if (!burst) this.glow(build, 0, -0.250, 0.065, 0.056, 0.008, 0.070, 0.55);
  }

  /**
   * LAUNCHER — grenade launcher.
   *
   * Recognisable by: a single FAT tube that dwarfs every other barrel, a muzzle
   * bell, a vertical foregrip under the barrel, and a drum on the side of the
   * receiver. All of that reads as "launcher" from the shape alone.
   */
  private buildLauncher(build: WeaponViewModelBuild): void {
    const { root, muzzleAnchor } = build;
    const body = this.materials.body;
    const grip = this.materials.grip;
    const accent = this.materials.accent;

    this.tube(root, body, 0, 0.020, -0.24, 0.046, 0.34);
    this.nose(root, accent, 0, 0.020, -0.435, 0.062, 0.10);
    this.tube(root, accent, 0, 0.020, -0.36, 0.055, 0.045);
    muzzleAnchor.position.set(0, 0.020, -0.49);

    // Hinge block and the big vertical foregrip with its ridges.
    this.box(root, body, 0, -0.050, -0.090, 0.108, 0.100, 0.150);
    this.box(root, grip, 0, -0.165, -0.215, 0.078, 0.170, 0.086);
    this.wrap(root, accent, 0, -0.230, -0.215, 0.086, 0.012, 0.070, 4, 0.0, 0.0, 0);

    // Body, side drum, grip and stock.
    this.box(root, body, 0, -0.010, 0.070, 0.116, 0.128, 0.250);
    // The drum's axis runs left-right, so it needs a Z rotation — a tube helper
    // with only an X rotation would stand it upright like a can on the receiver.
    this.part(root, this.unitTube, accent, 0.072, -0.010, 0.055, 0.210, 0.060, 0.210, 0, 0, Math.PI / 2);
    this.part(root, this.unitTube, body, 0.072, -0.010, 0.055, 0.124, 0.080, 0.124, 0, 0, Math.PI / 2);
    this.box(root, grip, 0, -0.140, 0.150, 0.068, 0.180, 0.092, -0.26);
    this.box(root, body, 0, -0.055, 0.285, 0.082, 0.110, 0.24, 0.18);
    this.box(root, grip, 0, -0.010, 0.398, 0.088, 0.140, 0.040, 0.18);

    // Top sight and ejection port.
    this.box(root, accent, 0, 0.062, -0.10, 0.030, 0.026, 0.070);
    this.box(root, accent, 0.062, 0.010, 0.030, 0.010, 0.050, 0.120);

    // Inlays: a pressure gauge ring, vent slots along the tube.
    this.glow(build, 0, 0.074, 0.040, 0.070, 0.006, 0.070);
    for (let i = 0; i < 3; i++) {
      this.glow(build, 0, 0.020, -0.20 - i * 0.06, 0.026, 0.020, 0.010);
    }
    this.glow(build, -0.062, 0.010, 0.030, 0.008, 0.060, 0.130);
    this.glow(build, 0.062, 0.010, 0.030, 0.008, 0.060, 0.130);
  }

  /**
   * BLOWGUN — the thinnest, longest silhouette.
   *
   * Recognisable by: an extremely long thin tube with BANDAGE RINGS threaded
   * along it, a bulbous mouthpiece and a poison bulb under the barrel. The
   * length alone separates it from everything else.
   */
  private buildBlowgun(build: WeaponViewModelBuild): void {
    const { root, muzzleAnchor } = build;
    const body = this.materials.body;
    const grip = this.materials.grip;
    const accent = this.materials.accent;

    this.tube(root, body, 0, 0.010, -0.30, 0.011, 0.62);
    // Bandages: five rings, the detail that makes it read as a blowgun.
    for (let i = 0; i < 5; i++) {
      this.tube(root, grip, 0, 0.010, -0.14 - i * 0.075, 0.020, 0.018, -Math.PI / 2);
    }
    this.tube(root, accent, 0, 0.010, -0.62, 0.016, 0.030);
    muzzleAnchor.position.set(0, 0.010, -0.65);

    // Mouthpiece, grip wrap, and the poison bulb.
    this.tube(root, grip, 0, 0.010, 0.030, 0.024, 0.070);
    this.tube(root, accent, 0, 0.010, 0.068, 0.028, 0.016);
    this.wrap(root, accent, 0, -0.070, 0.055, 0.052, 0.010, 0.046, 4, 0.024, 0.0, 0);
    this.tube(root, accent, 0, -0.055, -0.20, 0.030, 0.090, -Math.PI / 2);

    // Inlays: the reservoir glows, and a line runs the length of the tube.
    this.glow(build, 0, -0.055, -0.20, 0.014, 0.014, 0.070);
    this.glow(build, 0, 0.022, -0.30, 0.006, 0.006, 0.50);
  }

  /**
   * MACUAHUITL — the heavy one.
   *
   * Recognisable by: a BROAD, heavy blade rather than a long thin one, a head
   * that is WIDER than the blade it caps, obsidian shards protruding from both
   * edges, a stone guard angled down at the front, and a raked hardwood grip.
   *
   * It used to be `buildBlade(..., 'macuahuitl')` — the same builder as the two
   * swords, with a shorter `bladeLength`. Three weapons, one silhouette, one
   * number. That is why it read as a slightly stubby sword rather than as the
   * heavy club it is meant to be: nothing about it was heavier than the others.
   *
   * The one habit it shares with the swords is the `nose()` discipline: a cone's
   * base is always sunk a little way INTO the part it caps, never flush with its
   * front face. A flush base is a coplanar overlap, and coplanar overlaps
   * z-fight.
   */
  private buildMacuahuitl(build: WeaponViewModelBuild): void {
    const { root, muzzleAnchor } = build;
    const body = this.materials.body;
    const grip = this.materials.grip;
    const accent = this.materials.accent;

    // Bound hardwood grip, raked back like a chopping weapon.
    this.box(root, grip, 0, -0.150, 0.085, 0.072, 0.200, 0.090, -0.20);
    for (let i = 0; i < 4; i++) {
      this.box(root, accent, 0, -0.098 + i * 0.030, 0.066 - i * 0.006, 0.078, 0.013, 0.096, -0.20);
    }
    this.box(root, body, 0, -0.248, 0.105, 0.076, 0.038, 0.078, -0.20);

    // Chunky stone guard, tipped down at the front.
    this.box(root, body, 0, -0.046, 0.026, 0.108, 0.046, 0.052, 0.26);

    // The blade: a broad slab, not a rapier. Short and wide is the whole read.
    this.box(root, body, 0, 0.008, -0.230, 0.058, 0.088, 0.420);
    // A raised spine down its length. A blade without one is a plank.
    this.box(root, body, 0, 0.056, -0.230, 0.022, 0.016, 0.400);

    // The head is WIDER than the blade. That one proportion is what separates a
    // macuahuitl from a sword at a glance.
    this.box(root, body, 0, 0.008, -0.478, 0.074, 0.104, 0.076);
    // Blunt point, base sunk 0.031 into the head so the two never share a plane.
    this.nose(root, body, 0, 0.008, -0.505, 0.040, 0.060, 0.88, 0.90);

    // Obsidian edge shards, two a side and staggered. These are the weapon's
    // identity and the reason it must not be a sword: nothing else in the game
    // grows blades out of its own edge.
    for (let i = 0; i < 2; i++) {
      this.nose(root, accent, 0.036, 0.006 - i * 0.006, -0.150 - i * 0.170, 0.016, 0.075, 0.55, 0.85);
      this.nose(root, accent, -0.036, 0.006 + i * 0.006, -0.195 - i * 0.170, 0.016, 0.075, 0.55, 0.85);
    }

    // Binding collar where blade meets guard.
    this.box(root, accent, 0, 0.008, -0.030, 0.066, 0.094, 0.020);

    // Inlay: a lit fuller line along the spine.
    this.glow(build, 0, 0.066, -0.230, 0.010, 0.005, 0.360);

    muzzleAnchor.position.set(0, 0.008, -0.56);
  }

  /**
   * SHORTSWORD — the stubby one.
   *
   * Recognisable by: a SHORT single-edged blade with a wedge cross-section
   * rather than a slab, a long ricasso, a thin wide crossguard with two small
   * quillon tips, a stubby grip, and a flat DISC pommel that nothing else in the
   * game has. The disc is what says "dirk" where a block would say "sword".
   */
  private buildShortsword(build: WeaponViewModelBuild): void {
    const { root, muzzleAnchor } = build;
    const body = this.materials.body;
    const grip = this.materials.grip;
    const accent = this.materials.accent;

    // Blade body, then a spine on top: the pair gives a wedge cross-section.
    this.box(root, body, 0, 0.006, -0.200, 0.050, 0.030, 0.280);
    this.box(root, body, 0, 0.026, -0.200, 0.024, 0.014, 0.270);
    // Point, base sunk 0.028 into the blade. Both radii are pulled just inside
    // the blade's own cross-section so the base ellipse never pokes past an edge
    // and reads as a flare.
    this.nose(root, body, 0, 0.006, -0.325, 0.026, 0.055, 0.95, 0.55);

    // Ricasso: a long unsharpened shoulder, which is what makes a shortsword
    // look like a shortsword and not a long sword with a grip stuck on.
    this.box(root, accent, 0, 0.006, -0.048, 0.056, 0.034, 0.036);

    // Thin wide crossguard plus two small quillon tips.
    this.box(root, accent, 0, -0.026, 0.006, 0.132, 0.024, 0.034);
    this.box(root, accent, 0.070, -0.026, 0.006, 0.020, 0.036, 0.028);
    this.box(root, accent, -0.070, -0.026, 0.006, 0.020, 0.036, 0.028);

    // Stubby grip.
    this.box(root, grip, 0, -0.108, 0.058, 0.052, 0.130, 0.066, -0.16);
    for (let i = 0; i < 3; i++) {
      this.box(root, accent, 0, -0.072 + i * 0.030, 0.050 - i * 0.005, 0.058, 0.012, 0.072, -0.16);
    }

    // Disc pommel, axis along the blade so it faces the player. Pulled forward of
    // the grip's rear face so no two flat faces end up coplanar.
    this.part(root, this.unitTube, accent, 0, -0.176, 0.068, 0.092, 0.030, 0.092, -Math.PI / 2);

    // Inlay: a short lit line along the spine.
    this.glow(build, 0, 0.035, -0.200, 0.006, 0.004, 0.220);

    muzzleAnchor.position.set(0, 0.006, -0.37);
  }

  /**
   * KNIFE - the combat knife (LOC-001). The smallest blade in the game.
   *
   * Recognisable by: a SHORT single-edged steel blade with a wedge
   * cross-section, a plain ricasso with NO crossguard (a knife is not a sword),
   * a slim wrapped grip, and a flat disc pommel like the shortsword's but
   * smaller. It is not a scaled shortsword: the proportions are their own, and
   * the missing guard is what says "field knife" at a glance where a quillon
   * would say "sidearm".
   *
   * It was drawn as a PISTOL for a whole sprint because it had no `case` in
   * `resolveWeaponSilhouetteClass` and none in this switch - the same silent
   * wrong-shape failure as the SMG and the longbow before it. The classifier
   * now files it as BLADE, and this builder is its own shape rather than a
   * borrowed macuahuitl: the macuahuitl's obsidian shards and wide head are
   * that weapon's identity, and a knife wearing them is a cleaver.
   */
  private buildKnife(build: WeaponViewModelBuild): void {
    const { root, muzzleAnchor } = build;
    const body = this.materials.body;
    const grip = this.materials.grip;
    const accent = this.materials.accent;

    // Slim wrapped grip, raked back like the macuahuitl's but slimmer.
    this.box(root, grip, 0, -0.120, 0.070, 0.052, 0.160, 0.068, -0.18);
    for (let i = 0; i < 3; i++) {
      this.box(root, accent, 0, -0.078 + i * 0.028, 0.054 - i * 0.006, 0.058, 0.012, 0.072, -0.18);
    }
    this.box(root, body, 0, -0.206, 0.088, 0.056, 0.032, 0.062, -0.18);

    // Short steel blade with a spine, giving a wedge cross-section.
    this.box(root, body, 0, 0.004, -0.150, 0.040, 0.062, 0.170);
    this.box(root, body, 0, 0.020, -0.150, 0.018, 0.010, 0.165);

    // Point, base sunk into the blade so the two never share a plane.
    this.nose(root, body, 0, 0.004, -0.245, 0.020, 0.042, 0.95, 0.55);

    // Ricasso only - deliberately NO crossguard. A knife's shoulderness is
    // what separates it from the shortsword, whose quillons give it away.
    this.box(root, accent, 0, 0.004, -0.036, 0.044, 0.026, 0.026);

    // Disc pommel, smaller than the shortsword's and axis along the blade.
    this.part(root, this.unitTube, accent, 0, -0.142, 0.056, 0.072, 0.024, 0.072, -Math.PI / 2);

    // Inlay: a short lit line along the spine.
    this.glow(build, 0, 0.028, -0.150, 0.005, 0.004, 0.150);

    muzzleAnchor.position.set(0, 0.004, -0.28);
  }

  /**
   * LONGSWORD — the long one.
   *
   * Recognisable by: a long NARROW symmetric blade with a fuller inlay down both
   * faces, a broad crossguard with two down-swept quillons, a two-handed grip
   * with five binding plates, and a CROWN pommel — a wide block with a raised
   * centre boss and a lit cross on its face. The name says crown; the old
   * builder gave it a plain angled box.
   */
  private buildLongsword(build: WeaponViewModelBuild): void {
    const { root, muzzleAnchor } = build;
    const body = this.materials.body;
    const grip = this.materials.grip;
    const accent = this.materials.accent;

    // Long, narrow, symmetric.
    this.box(root, body, 0, 0.004, -0.360, 0.040, 0.016, 0.520);
    // Point, base sunk 0.038 into the blade.
    this.nose(root, body, 0, 0.004, -0.605, 0.022, 0.075, 0.88, 0.36);

    // Fuller strips on both faces, standing 0.0035 proud of the blade.
    this.glow(build, 0.021, 0.004, -0.360, 0.005, 0.008, 0.440);
    this.glow(build, -0.021, 0.004, -0.360, 0.005, 0.008, 0.440);

    // Ricasso.
    this.box(root, accent, 0, 0.004, -0.082, 0.044, 0.024, 0.060);

    // Crossguard plus two quillons swept DOWN at the ends.
    this.box(root, accent, 0, -0.024, 0.010, 0.150, 0.026, 0.034);
    this.box(root, accent, 0.086, -0.048, 0.010, 0.034, 0.070, 0.028, 0, 0, -0.55);
    this.box(root, accent, -0.086, -0.048, 0.010, 0.034, 0.070, 0.028, 0, 0, 0.55);

    // Two-handed grip, five binding plates.
    this.box(root, grip, 0, -0.130, 0.078, 0.050, 0.190, 0.062, -0.10);
    for (let i = 0; i < 5; i++) {
      this.box(root, accent, 0, -0.062 - i * 0.034, 0.066 - i * 0.0034, 0.056, 0.013, 0.068, -0.10);
    }

    // Crown pommel. Deliberately NOT rotated, unlike the grip it caps: its rear
    // face then sits at an exact z, which is what lets the emblem be placed on
    // that face without guessing at a tilted plane.
    this.box(root, accent, 0, -0.230, 0.096, 0.078, 0.052, 0.058);
    this.box(root, body, 0, -0.230, 0.066, 0.036, 0.044, 0.030);
    this.glow(build, 0, -0.230, 0.127, 0.050, 0.006, 0.008);
    this.glow(build, 0, -0.230, 0.127, 0.008, 0.038, 0.008);

    muzzleAnchor.position.set(0, 0.004, -0.66);
  }

  /**
   * SMG — the compact full-auto.
   *
   * A class and a builder of its own because until now it had NEITHER: `smg` was
   * missing from the resolver entirely, so it fell through to the `default` arm
   * — SIDEARM — and was drawn as a pistol. A preset with a magazine of thirty, a
   * fire rate of eleven and a range of seventy, rendered as a twelve-round
   * sidearm. Nothing flagged it, because the result was a perfectly plausible gun.
   *
   * Recognisable by: a very SHORT barrel barely clear of a boxy receiver, a
   * top-mounted magazine (the loudest cue, and shared with nothing), a rail
   * trigger guard, and a thin folding stock instead of a full one. Every one of
   * those is the opposite of the rifle, which is the point.
   */
  private buildSmg(build: WeaponViewModelBuild): void {
    const { root, muzzleAnchor } = build;
    const body = this.materials.body;
    const grip = this.materials.grip;
    const accent = this.materials.accent;

    // Receiver. Everything else hangs off this.
    this.box(root, body, 0, 0.004, -0.020, 0.072, 0.090, 0.240);

    // Short barrel, and a muzzle collar at a DIFFERENT radius from it. Matching
    // radii over an overlapping length are coincident surfaces, which z-fight.
    this.tube(root, body, 0, 0.014, -0.170, 0.013, 0.150);
    this.tube(root, accent, 0, 0.014, -0.250, 0.022, 0.050);

    // Gas block, overlapping the barrel rather than resting on its tangent.
    this.box(root, body, 0, 0.036, -0.150, 0.030, 0.026, 0.050);

    // Top-mounted magazine, sunk 0.011 into the receiver's top face.
    this.box(root, grip, 0, 0.108, 0.016, 0.046, 0.140, 0.064, 0.06);

    // Frame, then a trigger guard rail that sits proud of its underside — the
    // proud rail is what leaves the gap that reads as a guard.
    this.box(root, body, 0, -0.052, 0.010, 0.062, 0.056, 0.150);
    this.box(root, accent, 0, -0.078, -0.014, 0.046, 0.014, 0.012);
    this.box(root, accent, 0, -0.078, 0.040, 0.046, 0.014, 0.012);
    this.box(root, body, 0, -0.086, 0.012, 0.040, 0.030, 0.044);

    // Raked pistol grip.
    this.box(root, grip, 0, -0.120, 0.096, 0.058, 0.150, 0.080, -0.24);
    for (let i = 0; i < 3; i++) {
      this.box(root, accent, 0, -0.082 - i * 0.032, 0.092 - i * 0.0076, 0.064, 0.013, 0.086, -0.24);
    }

    // Folding stock: two thin struts and a butt plate, half the bulk of the
    // rifle's stock. Slimness is most of what makes the silhouette read short.
    this.box(root, body, 0.038, 0.010, 0.160, 0.011, 0.026, 0.130);
    this.box(root, body, -0.038, 0.010, 0.160, 0.011, 0.026, 0.130);
    this.box(root, grip, 0, 0.010, 0.230, 0.082, 0.058, 0.022);

    // Iron sights, both sunk into whatever they sit on.
    this.box(root, accent, 0, 0.058, -0.150, 0.013, 0.026, 0.013);
    this.box(root, accent, -0.014, 0.056, 0.070, 0.012, 0.024, 0.016);
    this.box(root, accent, 0.014, 0.056, 0.070, 0.012, 0.024, 0.016);

    // Inlays: a receiver stripe, a magazine window, and a barrel rib. The rib is
    // wider than the barrel's chord at that height, so its edges stay buried in
    // the metal instead of hovering over the curve.
    this.glow(build, 0, 0.050, -0.020, 0.044, 0.005, 0.170);
    this.glow(build, 0, 0.090, -0.017, 0.030, 0.048, 0.005);
    this.glow(build, 0, 0.027, -0.180, 0.016, 0.006, 0.110);

    muzzleAnchor.position.set(0, 0.014, -0.30);
  }

  /**
   * STAFF — spirit-swarm staff.
   *
   * Recognisable by: a very long thin shaft, a bound grip, and a floating head
   * of three small orbs in a ring. The head is the weapon's whole read.
   */
  private buildStaff(build: WeaponViewModelBuild): void {
    const { root, muzzleAnchor } = build;
    const body = this.materials.body;
    const grip = this.materials.grip;
    const accent = this.materials.accent;

    this.tube(root, body, 0, 0.010, -0.24, 0.014, 0.86);
    for (let i = 0; i < 4; i++) {
      this.tube(root, grip, 0, 0.010, -0.02 - i * 0.055, 0.024, 0.020, -Math.PI / 2);
    }
    // The bound leather thong below the grip: ONE tilted plate, not a stack.
    //
    // This was a `wrap` call with nine arguments, and the ninth was `-0.12`.
    // For `wrap` that slot is `count`, and a negative count loops zero times — so
    // reading it as a wrap would make the part INVISIBLE rather than broken,
    // which is why it survived as long as it did. `-0.12` is a rotation, and
    // `box` takes it in exactly that position. Read as `box` the staff has the
    // angled binding it was always drawn with.
    this.box(root, grip, 0, -0.060, 0.040, 0.054, 0.052, 0.070, -0.12);

    // The head: a ring of three orbs, the only floating cluster in the game.
    this.tube(root, accent, 0, 0.010, -0.66, 0.048, 0.020, -Math.PI / 2);
    for (let i = 0; i < 3; i++) {
      const angle = (i / 3) * Math.PI * 2;
      this.box(
        root, accent,
        Math.cos(angle) * 0.048, 0.010 + Math.sin(angle) * 0.048, -0.66,
        0.030, 0.030, 0.030,
      );
    }
    this.nose(root, accent, 0, 0.010, -0.72, 0.030, 0.070);
    muzzleAnchor.position.set(0, 0.010, -0.70);

    // Inlays: the orbs and the shaft spine are the energy channels.
    for (let i = 0; i < 3; i++) {
      const angle = (i / 3) * Math.PI * 2;
      this.glow(
        build,
        Math.cos(angle) * 0.048, 0.010 + Math.sin(angle) * 0.048, -0.66,
        0.022, 0.022, 0.022,
      );
    }
    this.glow(build, 0, 0.026, -0.24, 0.008, 0.008, 0.70);
  }

  /**
   * BOW — the longbow.
   *
   * Recognisable by: a RISER in the middle with two limbs sweeping away from it,
   * a STRING drawn between the tips, and a nocked arrow that is only there when
   * something is drawn. There is no stock, no barrel and no receiver — the
   * silhouette is a curve with a line across it, and it is the only one in the
   * game that reads that way from any angle.
   *
   * The limbs are a stack of short boxes each rotated a little further than the
   * last, which is what makes them read as a recurve rather than as a bent
   * stick: the curve is real geometry, not a texture.
   *
   * ⚠ THE STRING IS A CHILD OF THE BUILD, NOT OF A LIMB. The presentation
   * system pulls it back while a draw is in progress by offsetting `string` on
   * X, and a string parented to a rotating limb would inherit that rotation and
   * shear. The nocked arrow travels with it for the same reason.
   */
  private buildBow(build: WeaponViewModelBuild): void {
    const { root, muzzleAnchor } = build;
    const body = this.materials.body;
    const grip = this.materials.grip;
    const accent = this.materials.accent;

    // ── Riser: the grip block in the middle. Everything else hangs off it.
    this.box(root, grip, 0, 0.010, 0.020, 0.052, 0.030, 0.26);
    // The arrow shelf the string sits in front of, and the sight window above.
    this.box(root, body, 0, 0.032, -0.055, 0.046, 0.016, 0.070);
    this.box(root, accent, 0, 0.024, -0.115, 0.014, 0.020, 0.012);

    // ── Limbs: eleven boxes per side, each rotated 0.055 rad further than the
    // last. The count is what makes the curve read as laminated horn and wood
    // rather than as a bent strip.
    const LIMB_SEGMENTS = 11;
    const SEGMENT_LENGTH = 0.062;
    const SEGMENT_STEP_ROT = 0.055;
    for (const side of [-1, 1] as const) {
      let angle = 0;
      let x = 0;
      let z = 0.15; // start at the far end of the riser
      for (let i = 0; i < LIMB_SEGMENTS; i += 1) {
        // Upper limbs sweep up and forward; the recurve tips curl back toward
        // the string, which is what the sign flip halfway along is for.
        const dir = i < LIMB_SEGMENTS / 2 ? 1 : -0.55;
        angle += SEGMENT_STEP_ROT * side * dir;
        x += Math.sin(angle) * SEGMENT_LENGTH * side;
        z += Math.cos(angle) * SEGMENT_LENGTH;
        this.box(
          root, body,
          x, 0.010, z,
          0.020, 0.014, SEGMENT_LENGTH * 1.06,
          0, 0, angle,
        );
      }
      // The tip nock: a small collar where the string is tied on. It is the
      // only part of the limb that is accent-coloured, so the eye finds the
      // two ends of the curve.
      this.box(root, accent, x, 0.010, z, 0.026, 0.018, 0.030, 0, 0, angle);
    }

    // ── String + nocked arrow, as ONE group so the draw moves them together.
    //
    // Grouped rather than individually parented because the draw animation is
    // a single translate, and two objects that must move as one are one object.
    const stringGroup = new THREE.Group();
    stringGroup.name = 'bowString';
    root.add(stringGroup);
    const stringZ = 0.30;
    this.tube(stringGroup, accent, 0, 0.010, stringZ, 0.004, 0.62, Math.PI / 2);
    const arrow = new THREE.Group();
    arrow.name = 'nockedArrow';
    stringGroup.add(arrow);
    this.tube(arrow, grip, 0, 0.010, stringZ - 0.30, 0.005, 0.60);
    // Fletching: three vanes, the same triplet the staff's orbs use, because a
    // single line reads as a dart and three read as an arrow.
    for (let i = 0; i < 3; i += 1) {
      const vaneAngle = (i / 3) * Math.PI * 2;
      this.box(
        arrow, accent,
        Math.cos(vaneAngle) * 0.014, 0.010 + Math.sin(vaneAngle) * 0.014, stringZ + 0.045,
        0.010, 0.010, 0.026,
      );
    }
    // The head, base sunk into the shaft so the two never share a plane.
    this.nose(arrow, accent, 0, 0.010, stringZ - 0.585, 0.012, 0.045, 0.7, 0.7);

    // The muzzle anchor is the string's rest position: a tracer or a loosed
    // arrow starts where the string is, which is where the shot comes from.
    muzzleAnchor.position.set(0, 0.010, stringZ);

    // Inlays: the riser's wrap bands and the limb laminations' glow line. Two
    // accents, not five — the bow's read is its curve, and inlays that compete
    // with it read as noise.
    for (let i = 0; i < 3; i += 1) {
      this.box(root, accent, 0, 0.010, 0.085 - i * 0.055, 0.056, 0.006, 0.010);
    }
    this.glow(build, 0, 0.040, 0.020, 0.030, 0.005, 0.220);
  }

  private buildTorch(build: WeaponViewModelBuild): void {
    const { root, muzzleAnchor } = build;
    const grip = this.materials.grip;
    const accent = build.accentMaterial;

    this.box(root, grip, 0.32, -0.16, -0.34, 0.055, 0.28, 0.055);
    this.box(root, this.materials.body, 0.32, 0.005, -0.34, 0.085, 0.045, 0.075);
    this.part(root, this.unitCone, accent, 0.32, 0.105, -0.34, 0.075, 0.16, 0.075);
    this.glow(build, 0.32, 0.095, -0.34, 0.08, 0.08, 0.08);
     muzzleAnchor.position.set(0.32, 0.16, -0.34);

     accent.color.setHex(0xffa43a);
     accent.emissive.setHex(0xff6b16);
     accent.emissiveIntensity = 1.8;
     build.accents.visible = true;
     root.userData.structuralGlow = true;
   }

   private buildCoinBag(build: WeaponViewModelBuild): void {
     const { root, muzzleAnchor } = build;
     const body = this.materials.body;
     const accent = build.accentMaterial;

     // Small sack.
     this.box(root, body, 0.28, -0.10, -0.30, 0.12, 0.16, 0.10);
     // Coin glint on top.
     this.glow(build, 0.28, -0.02, -0.30, 0.05, 0.05, 0.02);
     muzzleAnchor.position.set(0.28, -0.02, -0.34);

     accent.color.setHex(0xf7d15c);
     accent.emissive.setHex(0xffc247);
     accent.emissiveIntensity = 1.2;
     build.accents.visible = true;
   }

  private buildTome(build: WeaponViewModelBuild, weaponKey: string): void {
    const { root, muzzleAnchor } = build;
    const body = this.materials.body;
    const grip = this.materials.grip;
    const accent = build.accentMaterial;

    // Book cover (spine along Y).
    this.box(root, body, 0.28, -0.05, -0.30, 0.16, 0.22, 0.04);
    // Pages.
    this.box(root, grip, 0.28, -0.05, -0.27, 0.14, 0.20, 0.03);
    // Glowing rune on cover.
    this.glow(build, 0.28, -0.05, -0.32, 0.06, 0.06, 0.01);
    muzzleAnchor.position.set(0.28, -0.05, -0.34);

    const element = tomeElementForKey(weaponKey);
    const { color, emissive, intensity } = TOME_ACCENT_COLORS[element] ?? TOME_ACCENT_COLORS.default;

    accent.color.setHex(color);
    accent.emissive.setHex(emissive);
    accent.emissiveIntensity = intensity;
    build.accents.visible = true;
  }

  /**
   * PHYSGUN — the science-fiction tool, and the only model that is always
   * lit. It is not a weapon, so its "accents" are structural emitters rather
   * than plus-level decoration: the caller keeps them on at any level.
   */
  private buildPhysgun(build: WeaponViewModelBuild): void {
    const { root, muzzleAnchor, accents } = build;
    const body = this.materials.body;
    const grip = this.materials.grip;
    const accent = this.materials.accent;

    // Body with cooling vents.
    this.box(root, body, 0, 0.010, -0.02, 0.086, 0.098, 0.30);
    for (let i = 0; i < 4; i++) {
      this.box(root, grip, 0.046, 0.010, -0.09 + i * 0.045, 0.008, 0.060, 0.022);
      this.box(root, grip, -0.046, 0.010, -0.09 + i * 0.045, 0.008, 0.060, 0.022);
    }

    // Coil rings around the emitter stem.
    for (let i = 0; i < 3; i++) {
      this.tube(root, accent, 0, 0.010, -0.21 - i * 0.048, 0.034, 0.022, -Math.PI / 2);
    }
    this.tube(root, body, 0, 0.010, -0.26, 0.022, 0.20);

    // Three emitter claws. They splay outward, which is the whole silhouette.
    for (let i = 0; i < 3; i++) {
      const angle = (i / 3) * Math.PI * 2;
      this.box(
        root, body,
        Math.cos(angle) * 0.045, 0.010 + Math.sin(angle) * 0.045, -0.360,
        0.020, 0.020, 0.130, 0, angle, 0,
      );
      this.nose(
        root, accent,
        Math.cos(angle) * 0.062, 0.010 + Math.sin(angle) * 0.062, -0.430,
        0.020, 0.060, 1.0, 1.0,
      );
    }
    muzzleAnchor.position.set(0, 0.010, -0.40);

    // Grip.
    this.box(root, grip, 0, -0.110, 0.080, 0.064, 0.170, 0.090, -0.24);

    // The energy core: on permanently, because a tool is not smithed.
    accents.visible = true;
    this.part(accents, this.unitTube, build.accentMaterial, 0, 0.010, -0.135, 0.070, 0.110, 0.070, 0, 0, Math.PI / 2);
    // The emitter tip wraps the stem, so its radius must NOT match the stem's.
    // At 0.044 it was exactly the stem's 0.022 and the two 25 mm of overlapping
    // cylinder surface were coincident, which z-fights — the tip read as a
    // flickering faceted ball stuck on the barrel. 0.052 puts the glowing
    // surface strictly outside the stem's, so the overlap is a transverse
    // intersection (invisible) instead of two coplanar curves fighting for the
    // depth buffer. Still well inside the claws, whose inner edge is at 0.035.
    this.part(accents, this.unitTube, build.accentMaterial, 0, 0.010, -0.360, 0.052, 0.050, 0.052, -Math.PI / 2, 0, 0);
    for (let i = 0; i < 3; i++) {
      const angle = (i / 3) * Math.PI * 2;
      this.glow(
        build,
        Math.cos(angle) * 0.062, 0.010 + Math.sin(angle) * 0.062, -0.445,
        0.016, 0.016, 0.016,
      );
    }
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // LOOT EXPANSION — builders for the second weapon generation.
  //
  // These seventeen were reachable and unviewable: every one of them was a valid
  // preset and a valid grid item, so an elite could hand a player a Basalt Maul,
  // the `WeaponSystem` would equip and fire it correctly, and the factory had no
  // case for it — so `dispatchBuilder` fell through to the family arm and drew a
  // shortsword's silhouette. Not an empty hand, which would have been obvious;
  // a WRONG hand, which is worse, because the player has no way to tell that the
  // thing they just looted is not being drawn.
  //
  // Each builder below leads with ONE recognisable feature, the way the original
  // nine do — the long gun is a muzzle brake, the shotgun is twin tubes, the
  // launcher is a fat short bore. A silhouette that is merely "a box with a
  // barrel" is indistinguishable from the eleven other things that are also a
  // box with a barrel, and then the exercise is decoration.

  /**
   * REVOLVER — the heaviest sidearm in the pool.
   *
   * Recognisable by: an EXPOSED CYLINDER. The sidearm family is a slide, and
   * this is the one weapon here with a rotating drum sitting proud of the frame
   * behind a fixed barrel. That single part separates it from the pistol at a
   * glance and from the machine pistol, which is the other fast-looking gun.
   */
  private buildRevolver(build: WeaponViewModelBuild): void {
    const { root, muzzleAnchor } = build;
    const body = this.materials.body;
    const grip = this.materials.grip;
    const accent = this.materials.accent;

    // Long, thick barrel with a front sight blade.
    this.tube(root, body, 0, 0.020, -0.26, 0.019, 0.30);
    this.box(root, accent, 0, 0.048, -0.38, 0.010, 0.024, 0.014);
    this.nose(root, body, 0, 0.020, -0.415, 0.024, 0.040);
    muzzleAnchor.position.set(0, 0.020, -0.44);

    // The cylinder. Wider than the barrel by a wide margin, and deliberately NOT
    // the same radius — a flush collar over a barrel is the z-fight this file
    // documents in `nose()`.
    this.tube(root, accent, 0, 0.020, -0.115, 0.043, 0.075);
    // Hammer, swept back and clearly visible above the frame.
    this.box(root, accent, 0, 0.052, -0.055, 0.018, 0.046, 0.020, -0.35);

    // Frame, then the trigger guard as two bars with a gap between them.
    this.box(root, body, 0, -0.020, 0.010, 0.070, 0.070, 0.17);
    this.box(root, accent, 0, -0.070, -0.030, 0.052, 0.012, 0.012);
    this.box(root, accent, 0, -0.056, 0.010, 0.052, 0.038, 0.011);

    // A thick grip with a wooden grip panel and a visible medallion.
    this.box(root, grip, 0, -0.150, 0.105, 0.068, 0.215, 0.100, -0.28);
    this.box(root, body, 0.038, -0.150, 0.098, 0.012, 0.170, 0.090, -0.28);
    this.box(root, body, -0.038, -0.150, 0.098, 0.012, 0.170, 0.090, -0.28);
    this.box(root, accent, 0, -0.245, 0.152, 0.058, 0.014, 0.090, -0.28);

    // Inlays: a pair of frame stripes and a cylinder flute.
    this.glow(build, -0.037, 0.014, 0.010, 0.005, 0.014, 0.140);
    this.glow(build, 0.037, 0.014, 0.010, 0.005, 0.014, 0.140);
    this.glow(build, 0, 0.020, -0.115, 0.090, 0.014, 0.014, 0, 0, Math.PI / 2);
  }

  /**
   * MACHINE PISTOL — fast, and the only gun here whose magazine sits on TOP.
   *
   * Recognisable by: a top-mounted straight magazine. Every other weapon in the
   * game feeds from below, so the box riding on the spine is the whole read at
   * any distance. The trade is drawn in the geometry: no stock, no shoulder
   * anything, and a barrel shroud with cooling slots.
   */
  private buildMachinePistol(build: WeaponViewModelBuild): void {
    const { root, muzzleAnchor } = build;
    const body = this.materials.body;
    const grip = this.materials.grip;
    const accent = this.materials.accent;

    // Slender barrel inside a slotted shroud.
    this.tube(root, body, 0, 0.020, -0.28, 0.015, 0.30);
    this.box(root, body, 0, 0.020, -0.24, 0.058, 0.058, 0.24);
    for (let i = 0; i < 3; i++) {
      this.box(root, accent, 0, 0.020, -0.31 + i * 0.058, 0.062, 0.014, 0.022);
    }
    muzzleAnchor.position.set(0, 0.020, -0.44);

    // The top magazine. Straight, tall, and unmistakably not a sidearm.
    this.box(root, grip, 0, 0.078, -0.055, 0.052, 0.150, 0.200);
    this.box(root, accent, 0, 0.156, -0.055, 0.056, 0.014, 0.210);
    this.wrap(root, accent, 0.030, 0.040, -0.055, 0.010, 0.120, 0.180, 3, 0.0, 0.0, 0);

    // Receiver and a magazine well that visibly connects the two.
    this.box(root, body, 0, 0.010, 0.050, 0.066, 0.088, 0.24);
    this.box(root, body, 0, 0.044, 0.010, 0.060, 0.060, 0.150);

    // Trigger guard and a steep grip.
    this.box(root, accent, 0, -0.070, 0.000, 0.048, 0.012, 0.012);
    this.box(root, accent, 0, -0.056, 0.038, 0.048, 0.036, 0.011);
    this.box(root, grip, 0, -0.135, 0.105, 0.062, 0.180, 0.094, -0.34);
    this.wrap(root, accent, 0, -0.100, 0.085, 0.066, 0.010, 0.066, 3, 0.028, 0.006, -0.34);

    // Rear sight block and an inlay line down the receiver.
    this.box(root, accent, 0, 0.062, 0.140, 0.030, 0.020, 0.020);
    this.glow(build, 0, 0.078, -0.055, 0.014, 0.120, 0.180);
    this.glow(build, -0.034, 0.010, 0.050, 0.005, 0.020, 0.200);
  }

  /**
   * REPEATER — the lever action, and the gun that looks like it takes work.
   *
   * Recognisable by: the LEVER LOOP. A thin ring of metal hanging below the
   * receiver, angled back, is the single feature no other weapon in the pool
   * has, and it is what makes the weapon read as "operate me between shots"
   * without a HUD line saying so.
   */
  private buildRepeater(build: WeaponViewModelBuild): void {
    const { root, muzzleAnchor } = build;
    const body = this.materials.body;
    const grip = this.materials.grip;
    const accent = this.materials.accent;

    // A barrel with a squared-off forward section, then a front bead.
    this.tube(root, body, 0, 0.020, -0.30, 0.017, 0.40);
    this.box(root, body, 0, 0.020, -0.470, 0.040, 0.040, 0.080);
    this.box(root, accent, 0, 0.048, -0.500, 0.010, 0.022, 0.012);
    muzzleAnchor.position.set(0, 0.020, -0.52);

    // Receiver — the tallest block on the gun, which is the lever housing.
    this.box(root, body, 0, 0.000, 0.070, 0.082, 0.130, 0.240);
    this.box(root, accent, 0, 0.070, 0.070, 0.050, 0.014, 0.240);

    // The loop. Four bars forming a closed ring, angled back 0.35 rad, below
    // the receiver — a single torus would need its own geometry, and this file
    // has three shared primitives on purpose.
    const loopTilt = 0.35;
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
      this.box(
        root, accent,
        Math.cos(a) * 0.046, -0.098 + Math.sin(a) * 0.046, 0.088,
        0.024, 0.024, 0.024,
        loopTilt, 0, 0,
      );
    }
    this.box(root, accent, 0, -0.055, 0.020, 0.030, 0.030, 0.090);

    // Wooden forearm and a stock with a straight comb.
    this.box(root, grip, 0, -0.030, -0.230, 0.074, 0.080, 0.260);
    this.box(root, grip, 0, -0.070, 0.300, 0.078, 0.100, 0.320, 0.20);
    this.box(root, body, 0, -0.010, 0.430, 0.086, 0.130, 0.040, 0.20);
    this.box(root, grip, 0, -0.020, 0.215, 0.066, 0.064, 0.150, 0.20);

    this.glow(build, 0, 0.078, 0.070, 0.030, 0.008, 0.180);
    this.glow(build, 0, -0.030, -0.230, 0.010, 0.060, 0.200);
  }

  /**
   * MARKSMAN RIFLE — the furthest-reaching weapon in the pool.
   *
   * Recognisable by: a SCOPE. Nothing else here has optics, and a scope has to
   * be a tube on two rings with a lens, because that is what the eye reads and
   * a plain box above the receiver reads as a carry handle instead.
   */
  private buildMarksmanRifle(build: WeaponViewModelBuild): void {
    const { root, muzzleAnchor } = build;
    const body = this.materials.body;
    const grip = this.materials.grip;
    const accent = this.materials.accent;

    // A very long, very slim barrel — the length IS the range.
    this.tube(root, body, 0, 0.018, -0.400, 0.014, 0.62);
    this.tube(root, accent, 0, 0.018, -0.700, 0.026, 0.080);
    for (let i = -1; i <= 1; i++) {
      this.box(root, body, i * 0.013, 0.018, -0.700, 0.006, 0.044, 0.040);
    }
    muzzleAnchor.position.set(0, 0.018, -0.76);

    // Handguard, then a chassis receiver.
    this.box(root, body, 0, 0.005, -0.250, 0.070, 0.074, 0.340);
    this.wrap(root, accent, 0, -0.038, -0.320, 0.074, 0.010, 0.070, 3, 0.0, 0.046, 0);
    this.box(root, body, 0, 0.000, 0.090, 0.078, 0.104, 0.300);

    // The scope: tube, two rings, a front bell and a lit lens. Rings are 0.052
    // where the body is 0.078, so the ring's outer face is the tallest thing on
    // the gun — which is the point.
    this.tube(root, accent, 0, 0.086, -0.100, 0.030, 0.320);
    this.nose(root, body, 0, 0.086, -0.268, 0.044, 0.070);
    this.box(root, body, 0, 0.086, -0.180, 0.062, 0.062, 0.030);
    this.box(root, body, 0, 0.086, 0.040, 0.062, 0.062, 0.030);

    // Bipod, folded up under the handguard. Two thin legs and a hinge block.
    for (const side of [-1, 1]) {
      this.box(root, body, side * 0.030, -0.062, -0.360, 0.014, 0.110, 0.018, 0.22, 0, side * 0.10);
    }
    this.box(root, body, 0, -0.030, -0.352, 0.076, 0.028, 0.040);

    // Straight box magazine, then a thumbhole stock with a raised cheek.
    this.box(root, grip, 0, -0.135, 0.060, 0.060, 0.150, 0.090, 0.04);
    this.wrap(root, accent, 0, -0.095, 0.060, 0.064, 0.008, 0.080, 2, 0.0, 0.0, 0);
    this.box(root, grip, 0, -0.060, 0.320, 0.074, 0.096, 0.340, 0.16);
    this.box(root, grip, 0, 0.000, 0.250, 0.070, 0.046, 0.180, 0.16);
    this.box(root, body, 0, -0.020, 0.460, 0.082, 0.140, 0.040, 0.16);

    this.glow(build, 0, 0.086, -0.268, 0.060, 0.060, 0.010);
    this.glow(build, 0, 0.052, 0.070, 0.010, 0.006, 0.240);
  }

  /**
   * SCATTER GUN — nine pellets, and the shape admits it.
   *
   * Recognisable by: a short, VERY wide bore with a flat muzzle plate. The
   * scatter gun's whole identity is its pattern, so the barrel is stubby and fat
   * and the muzzle is capped by a plate rather than a ring.
   */
  private buildScatterGun(build: WeaponViewModelBuild): void {
    const { root, muzzleAnchor } = build;
    const body = this.materials.body;
    const grip = this.materials.grip;
    const accent = this.materials.accent;

    // A stubby oversized bore. 0.038 is nearly double the shotgun's tube.
    this.tube(root, body, 0, 0.014, -0.230, 0.038, 0.30);
    // Muzzle plate, sunk INTO the bore so its front face is the visible cap and
    // not a coplanar ring fighting the tube.
    this.box(root, body, 0, 0.014, -0.386, 0.084, 0.084, 0.030);
    this.box(root, accent, 0, 0.014, -0.402, 0.070, 0.070, 0.014);
    muzzleAnchor.position.set(0, 0.014, -0.42);

    // A ribbed heat shield over the bore.
    for (let i = 0; i < 4; i++) {
      this.box(root, body, 0, 0.052, -0.130 - i * 0.060, 0.050, 0.014, 0.026);
    }

    // Break-action receiver, visibly hinged, and a shell carrier loop.
    this.box(root, body, 0, -0.004, 0.050, 0.094, 0.112, 0.240);
    this.box(root, accent, 0, 0.058, 0.050, 0.060, 0.014, 0.200);
    this.box(root, accent, 0, -0.062, 0.020, 0.080, 0.016, 0.120);

    // Deep grip, short stock.
    this.box(root, grip, 0, -0.150, 0.115, 0.078, 0.200, 0.100, -0.26);
    this.wrap(root, accent, 0, -0.120, 0.100, 0.082, 0.010, 0.070, 4, 0.026, 0.005, -0.26);
    this.box(root, grip, 0, -0.070, 0.300, 0.080, 0.108, 0.300, 0.22);

    this.glow(build, 0, 0.014, -0.402, 0.052, 0.052, 0.008);
    this.glow(build, -0.048, -0.004, 0.050, 0.006, 0.060, 0.180);
    this.glow(build, 0.048, -0.004, 0.050, 0.006, 0.060, 0.180);
  }

  /**
   * AUTO SHOTGUN — the shotgun that does not stop between shots.
   *
   * Recognisable by: the DRUM. A boxy receiver with a wide, short drum slung
   * under it instead of a tube magazine, and a shroud full of slot cuts. The
   * drum is what says "automatic" at a glance, and it is the one shape here that
   * is wider than it is tall.
   */
  private buildAutoShotgun(build: WeaponViewModelBuild): void {
    const { root, muzzleAnchor } = build;
    const body = this.materials.body;
    const grip = this.materials.grip;
    const accent = this.materials.accent;

    // Fat short barrel, twin tubes this time — the automatic is a semi-
    // automatic, so the twin-barrel read is intentional.
    this.tube(root, body, -0.028, 0.014, -0.280, 0.024, 0.36);
    this.tube(root, body, 0.028, 0.014, -0.280, 0.024, 0.36);
    this.box(root, accent, 0, 0.014, -0.430, 0.104, 0.058, 0.034);
    muzzleAnchor.position.set(0, 0.014, -0.48);

    // Slotted shroud over the tubes.
    for (let i = 0; i < 5; i++) {
      this.box(root, body, 0, 0.048, -0.180 - i * 0.052, 0.116, 0.014, 0.030);
    }

    // The drum. Axis along Z, and wider than the receiver, which is the read.
    this.tube(root, accent, 0, -0.086, 0.040, 0.086, 0.130);
    this.box(root, body, 0, -0.086, 0.040, 0.184, 0.184, 0.024);
    this.box(root, body, 0, -0.086, 0.110, 0.140, 0.140, 0.020);

    // Boxy receiver above the drum.
    this.box(root, body, 0, 0.006, 0.070, 0.098, 0.108, 0.250);
    this.box(root, accent, 0, 0.064, 0.070, 0.062, 0.014, 0.220);

    // Grip, guard, and a folding stock.
    this.box(root, accent, 0, -0.070, 0.010, 0.050, 0.012, 0.012);
    this.box(root, grip, 0, -0.145, 0.130, 0.070, 0.185, 0.096, -0.30);
    this.box(root, body, 0, -0.030, 0.300, 0.026, 0.026, 0.220, 0.10);
    this.box(root, grip, 0, -0.056, 0.400, 0.086, 0.120, 0.040, 0.10);

    this.glow(build, 0, 0.014, -0.430, 0.090, 0.040, 0.010);
    this.glow(build, 0, -0.086, 0.040, 0.010, 0.150, 0.150, 0, 0, Math.PI / 2);
  }

  /**
   * NAILGUN — a tool that fires, and reads as one.
   *
   * Recognisable by: the TOP RAIL of nails, feeding straight back from a flat
   * driver plate, and a fuel drum on a curved hose. Every other gun has a
   * magazine; this has a belt, and the belt is its silhouette.
   */
  private buildNailgun(build: WeaponViewModelBuild): void {
    const { root, muzzleAnchor } = build;
    const body = this.materials.body;
    const grip = this.materials.grip;
    const accent = this.materials.accent;

    // Flat driver plate, not a tube — a nailer fires a flat head.
    this.box(root, body, 0, 0.016, -0.240, 0.100, 0.070, 0.300);
    this.box(root, accent, 0, 0.016, -0.396, 0.116, 0.086, 0.026);
    muzzleAnchor.position.set(0, 0.016, -0.42);

    // The nail rail: a long thin channel along the top, angled up and back.
    this.box(root, accent, 0, 0.070, -0.120, 0.046, 0.026, 0.420, 0.10);
    this.wrap(root, body, 0, 0.078, -0.300, 0.052, 0.030, 0.022, 5, 0.0, 0.040, 0.10);
    this.box(root, body, 0, 0.046, 0.096, 0.072, 0.070, 0.130);

    // Drum and hose. Three segments of a curve is enough to read as a hose and
    // costs three boxes.
    this.tube(root, accent, 0.086, -0.070, 0.060, 0.060, 0.120);
    for (let i = 0; i < 3; i++) {
      const a = -0.5 + i * 0.5;
      this.box(
        root, grip,
        0.086 + Math.sin(a) * 0.100, -0.070 + Math.cos(a) * 0.010, 0.060 - i * 0.048,
        0.024, 0.024, 0.052, 0, 0, a,
      );
    }

    // Grip, guard, and a stubby rear housing instead of a stock.
    this.box(root, accent, 0, -0.070, 0.010, 0.048, 0.012, 0.012);
    this.box(root, grip, 0, -0.140, 0.110, 0.070, 0.190, 0.098, -0.32);
    this.wrap(root, accent, 0, -0.110, 0.092, 0.074, 0.010, 0.068, 3, 0.028, 0.006, -0.32);
    this.box(root, body, 0, -0.010, 0.230, 0.082, 0.108, 0.180);

    this.glow(build, 0, 0.016, -0.396, 0.092, 0.060, 0.010);
    this.glow(build, 0, 0.074, -0.120, 0.012, 0.008, 0.400, 0.10);
  }

  /**
   * ARC PROJECTOR — the anti-swarm answer, and it is built like electricity.
   *
   * Recognisable by: TWO PRongs with a gap between them, and a stack of
   * insulator ribs that GROWS toward the muzzle. The widening stack is the
   * silhouette: no other weapon has ribs that get fatter toward the front.
   */
  private buildArcProjector(build: WeaponViewModelBuild): void {
    const { root, muzzleAnchor } = build;
    const body = this.materials.body;
    const grip = this.materials.grip;
    const accent = this.materials.accent;

    // Insulator ribs, 0.030 → 0.052. Each is a tube on the same axis; they are
    // spaced so no two share a surface.
    for (let i = 0; i < 4; i++) {
      this.tube(root, i % 2 === 0 ? body : accent, 0, 0.020, -0.140 - i * 0.072, 0.030 + i * 0.007, 0.044);
    }
    // Spine between the ribs, narrower than all of them.
    this.tube(root, body, 0, 0.020, -0.250, 0.024, 0.300);

    // The prongs. A visible gap is the entire point, so they are set well apart
    // and the anchor sits BETWEEN them, in the gap.
    this.box(root, body, -0.062, 0.020, -0.410, 0.028, 0.040, 0.200);
    this.box(root, body, 0.062, 0.020, -0.410, 0.028, 0.040, 0.200);
    this.nose(root, accent, -0.062, 0.020, -0.500, 0.020, 0.050);
    this.nose(root, accent, 0.062, 0.020, -0.500, 0.020, 0.050);
    muzzleAnchor.position.set(0, 0.020, -0.50);

    // Charge cell: a fat short tube in the receiver, with a window band.
    this.tube(root, accent, 0, -0.030, 0.060, 0.058, 0.150);
    this.box(root, body, 0, 0.040, 0.060, 0.100, 0.100, 0.180);
    this.box(root, grip, 0, -0.040, 0.100, 0.076, 0.140, 0.120, 0.10);

    // Grip, guard, and two cooling fins where a stock would be.
    this.box(root, accent, 0, -0.096, 0.010, 0.048, 0.012, 0.012);
    this.box(root, grip, 0, -0.165, 0.100, 0.068, 0.190, 0.096, -0.30);
    for (let i = 0; i < 2; i++) {
      this.box(root, body, 0, 0.010 - i * 0.044, 0.220, 0.090, 0.014, 0.130, 0.10);
    }

    // The arc itself, drawn in the gap the prongs leave open.
    this.glow(build, 0, 0.020, -0.430, 0.016, 0.100, 0.016, 0, 0, Math.PI / 2);
    this.glow(build, 0, -0.030, 0.060, 0.100, 0.010, 0.140, 0, 0, Math.PI / 2);
  }

  /**
   * FLAMETHROWER — a fuel tank with a gun bolted to the front of it.
   *
   * Recognisable by: the TANK. A long horizontal cylinder across the top of the
   * weapon with a filler cap, a pressure gauge, and a narrow ignition tube
   * running forward beneath it. Nothing else in the pool has a reservoir.
   */
  private buildFlamethrower(build: WeaponViewModelBuild): void {
    const { root, muzzleAnchor } = build;
    const body = this.materials.body;
    const grip = this.materials.grip;
    const accent = this.materials.accent;

    // Fuel tank across the spine, with a filler cap and a strap.
    this.tube(root, body, 0, 0.086, 0.030, 0.056, 0.340);
    this.box(root, accent, 0, 0.146, 0.010, 0.048, 0.026, 0.060);
    this.box(root, grip, 0, 0.086, 0.120, 0.130, 0.020, 0.050);
    this.box(root, grip, 0, 0.086, -0.060, 0.130, 0.020, 0.050);

    // Ignition tube running forward, tapering to a nozzle.
    this.tube(root, body, 0, 0.010, -0.240, 0.024, 0.340);
    this.tube(root, accent, 0, 0.010, -0.400, 0.032, 0.060);
    this.nose(root, body, 0, 0.010, -0.428, 0.034, 0.050);
    muzzleAnchor.position.set(0, 0.010, -0.46);

    // Pilot flame nozzle off to one side, and its feed line back to the tank.
    this.tube(root, accent, 0.058, 0.040, -0.330, 0.012, 0.180);
    this.box(root, accent, 0.058, 0.040, -0.424, 0.030, 0.030, 0.040);
    for (let i = 0; i < 3; i++) {
      this.box(root, body, 0.058 + i * 0.006, 0.062 + i * 0.020, -0.250 + i * 0.090, 0.018, 0.018, 0.090, 0, 0, -0.4 + i * 0.4);
    }

    // Receiver block, gauge, grip, and a shoulder brace instead of a stock.
    this.box(root, body, 0, -0.040, 0.110, 0.090, 0.120, 0.200);
    // The gauge face. `tube` takes ONE rotation, so the dial's axis is put on Z
    // — which faces the player. That is the correct reading anyway: a gauge the
    // wielder can see is a gauge, and getting it onto X would need a rotation
    // axis this helper does not expose.
    this.tube(root, accent, -0.050, 0.020, 0.030, 0.026, 0.016, Math.PI / 2);
    this.box(root, accent, 0, -0.070, 0.040, 0.048, 0.012, 0.012);
    this.box(root, grip, 0, -0.160, 0.130, 0.070, 0.190, 0.098, -0.28);
    this.wrap(root, accent, 0, -0.130, 0.112, 0.074, 0.010, 0.070, 3, 0.026, 0.006, -0.28);
    this.box(root, body, 0, -0.010, 0.290, 0.028, 0.028, 0.200, 0.10);
    this.box(root, grip, 0, -0.040, 0.380, 0.090, 0.110, 0.040, 0.10);

    this.glow(build, 0, 0.010, -0.428, 0.048, 0.048, 0.010);
    this.glow(build, 0.058, 0.040, -0.428, 0.020, 0.020, 0.020);
    this.glow(build, 0, 0.086, 0.030, 0.020, 0.020, 0.280, 0, 0, Math.PI / 2);
  }

  /**
   * PLASMA CARBINE — the pool's best all-rounder, and it is built like a coil.
   *
   * Recognisable by: the COIL STACK. Three concentric rings of INCREASING radius
   * down the barrel axis, the largest at the muzzle — a magnetic accelerator seen
   * from the side. The long gun's muzzle brake is small and at the tip; this
   * grows toward the front across a third of the weapon.
   */
  private buildPlasmaCarbine(build: WeaponViewModelBuild): void {
    const { root, muzzleAnchor } = build;
    const body = this.materials.body;
    const grip = this.materials.grip;
    const accent = this.materials.accent;

    // Spine, then three rings that grow: 0.026, 0.038, 0.050.
    this.tube(root, body, 0, 0.020, -0.240, 0.020, 0.400);
    for (let i = 0; i < 3; i++) {
      this.tube(root, accent, 0, 0.020, -0.160 - i * 0.110, 0.026 + i * 0.012, 0.030);
    }
    muzzleAnchor.position.set(0, 0.020, -0.46);

    // Angular receiver with a vented shroud, and a lit cell window.
    this.box(root, body, 0, 0.006, 0.070, 0.090, 0.110, 0.260);
    this.box(root, body, 0, 0.060, -0.060, 0.100, 0.014, 0.220);
    for (let i = 0; i < 3; i++) {
      this.box(root, accent, 0.048, 0.020, -0.040 - i * 0.060, 0.012, 0.046, 0.026);
      this.box(root, accent, -0.048, 0.020, -0.040 - i * 0.060, 0.012, 0.046, 0.026);
    }
    this.box(root, grip, 0, 0.082, 0.070, 0.052, 0.026, 0.190);

    // Curved energy magazine, then grip, guard, and a skeletal stock.
    this.box(root, grip, 0, -0.125, 0.030, 0.070, 0.150, 0.100, 0.10);
    this.wrap(root, accent, 0, -0.085, 0.030, 0.074, 0.008, 0.090, 3, 0.0, 0.0, 0);
    this.box(root, accent, 0, -0.070, 0.000, 0.050, 0.012, 0.012);
    this.box(root, grip, 0, -0.155, 0.115, 0.066, 0.180, 0.094, -0.32);
    this.box(root, body, 0, -0.020, 0.270, 0.030, 0.030, 0.180, 0.10);
    this.box(root, body, 0, -0.048, 0.300, 0.026, 0.100, 0.180, 0.10);
    this.box(root, grip, 0, -0.030, 0.360, 0.092, 0.130, 0.040, 0.10);

    // Inlays on the cell window and up the coils.
    this.glow(build, 0, 0.082, 0.070, 0.026, 0.010, 0.170);
    for (let i = 0; i < 3; i++) {
      this.glow(build, 0, 0.020, -0.160 - i * 0.110, 0.006, 0.010, 0.020, 0, 0, Math.PI / 2);
    }
  }

  /**
   * WAR SCYTHE — the longest reach in the pool, and it is the silhouette.
   *
   * Recognisable by: the BLADE CURVE. Four segments stepping outward and rotating
   * as they go, forming an arc, plus a short return hook at the top. A straight
   * blade would be a glaive; the arc is the entire difference between the two and
   * it has to be built from segments, because the shared primitives are a box, a
   * tube and a cone.
   */
  private buildWarScythe(build: WeaponViewModelBuild): void {
    const { root, muzzleAnchor } = build;
    const body = this.materials.body;
    const grip = this.materials.grip;
    const accent = this.materials.accent;

    // A long haft running the full length of the weapon.
    this.tube(root, grip, 0, 0, -0.150, 0.022, 0.720);
    this.tube(root, body, 0, 0, 0.290, 0.024, 0.180);
    this.wrap(root, accent, 0, -0.010, 0.180, 0.050, 0.012, 0.012, 4, 0.0, 0.036, 0);

    // The blade: four segments, each rotated a little more, each reaching further
    // out AND further forward. The rotation is what turns a row of boxes into a
    // curve; without it this is a plank.
    for (let i = 0; i < 4; i++) {
      const t = i / 3;
      this.box(
        root, body,
        0, 0.070 + t * 0.170, -0.380 - t * 0.180,
        0.020, 0.150 - t * 0.030, 0.130,
        -0.34 - t * 0.42, 0, 0,
      );
    }
    // The tip, cone-shaped and sunk into the last segment.
    this.nose(root, accent, 0, 0.276, -0.600, 0.048, 0.130, 1.5, 0.35);
    muzzleAnchor.position.set(0, 0.290, -0.63);

    // The return hook above the haft.
    this.box(root, body, 0, 0.086, -0.330, 0.018, 0.140, 0.090, 0.50);
    this.nose(root, accent, 0, 0.150, -0.372, 0.030, 0.070, 1.0, 0.4);

    // Collar where blade meets haft, binding wrap, and a butt spike.
    this.box(root, accent, 0, 0.048, -0.300, 0.056, 0.070, 0.060);
    this.box(root, accent, 0, 0, 0.386, 0.040, 0.040, 0.070);
    this.nose(root, body, 0, 0, 0.430, 0.028, 0.070, 1, 1);

    this.glow(build, 0, 0.070, -0.380, 0.008, 0.120, 0.460, -0.42, 0, 0);
    this.glow(build, 0, 0.086, -0.330, 0.008, 0.100, 0.020, 0.50, 0, 0);
  }

  /**
   * GLAIVE — a straight reach weapon, and the compromise in metal.
   *
   * Recognisable by: a LEAF blade, wide in the middle and tapering to both ends,
   * plus a small rear-facing blade. It is the one weapon whose silhouette is
   * symmetric along the haft — everything else in the blade family is weighted
   * forward.
   */
  private buildGlaive(build: WeaponViewModelBuild): void {
    const { root, muzzleAnchor } = build;
    const body = this.materials.body;
    const grip = this.materials.grip;
    const accent = this.materials.accent;

    // Haft with a leather grip section and a pommel spike.
    this.tube(root, grip, 0, 0, -0.180, 0.021, 0.640);
    this.wrap(root, accent, 0, -0.010, 0.180, 0.048, 0.012, 0.012, 5, 0.0, 0.034, 0);
    this.box(root, body, 0, 0, 0.190, 0.044, 0.044, 0.060);
    this.nose(root, accent, 0, 0, 0.240, 0.024, 0.070, 1, 1);

    // The leaf. Four segments, the middle two fatter than the outer two, so the
    // width curve is visible rather than a constant-width plank.
    const widths = [0.090, 0.130, 0.130, 0.090];
    for (let i = 0; i < 4; i++) {
      this.box(root, body, 0, 0, -0.380 - i * 0.090, 0.018, widths[i], 0.092);
    }
    // Centre ridge: a thin raised box running the blade's length.
    this.box(root, accent, 0, 0, -0.530, 0.026, 0.030, 0.330);
    this.nose(root, accent, 0, 0, -0.742, 0.046, 0.110, 1.4, 0.6);
    muzzleAnchor.position.set(0, 0, -0.78);

    // The rear blade, pointing back — the only weapon here with a second edge.
    this.box(root, body, 0, 0, -0.130, 0.016, 0.110, 0.080);
    this.nose(root, accent, 0, 0, -0.086, 0.038, 0.080, 1.2, 0.5);

    this.glow(build, 0, 0, -0.530, 0.010, 0.014, 0.310);
    this.glow(build, 0, 0, -0.130, 0.008, 0.080, 0.014);
  }

  /**
   * STONE HAMMER — the heaviest single hit in the frontier.
   *
   * Recognisable by: the HEAD. Two big blocks at DIFFERENT angles on a short
   * thick haft, with binding wraps below. The asymmetry is the point — a
   * symmetric head reads as a mallet, and a mallet is a tool, not a weapon.
   */
  private buildStoneHammer(build: WeaponViewModelBuild): void {
    const { root, muzzleAnchor } = build;
    const body = this.materials.body;
    const grip = this.materials.grip;
    const accent = this.materials.accent;

    // Short, very thick haft. Stone hammer, not a war maul with a long handle —
    // the shortness is why the swing rate is what it is.
    this.tube(root, grip, 0, 0, -0.060, 0.034, 0.440);
    this.tube(root, body, 0, 0, 0.190, 0.038, 0.120);
    this.wrap(root, accent, 0, 0, 0.140, 0.078, 0.014, 0.014, 4, 0.0, 0.026, 0);
    this.nose(root, body, 0, 0, 0.270, 0.036, 0.070, 1, 1);

    // The head: a main strike block, a shorter claw block angled off it, and a
    // wedge face that gives the striking surface an edge rather than a corner.
    this.box(root, body, 0, 0.010, -0.270, 0.150, 0.170, 0.200);
    this.box(root, body, 0.130, -0.030, -0.230, 0.110, 0.110, 0.140, 0, 0, -0.38);
    this.box(root, accent, 0, 0.010, -0.372, 0.156, 0.176, 0.030, 0, 0, 0);
    this.box(root, accent, -0.070, 0.010, -0.372, 0.014, 0.170, 0.026, 0, 0, 0);
    this.box(root, accent, 0.070, 0.010, -0.372, 0.014, 0.170, 0.026, 0, 0, 0);
    muzzleAnchor.position.set(0, 0.010, -0.40);

    // Grip wrap and a knuckle guard where the hand goes.
    this.box(root, grip, 0, -0.010, 0.030, 0.082, 0.086, 0.190);
    this.wrap(root, accent, 0, -0.010, -0.020, 0.086, 0.012, 0.012, 5, 0.0, 0.032, 0);
    for (const side of [-1, 1]) {
      this.box(root, accent, side * 0.060, 0.010, 0.090, 0.020, 0.090, 0.030);
    }

    this.glow(build, 0, 0.010, -0.372, 0.100, 0.120, 0.010);
    this.glow(build, 0, 0, 0.120, 0.020, 0.020, 0.060);
  }

  /**
   * KARAMBIT — the fastest melee in the pool, and the smallest.
   *
   * Recognisable by: the FINGER RING. A tube lying in the XY plane at the back
   * of the handle, which nothing else in the game has, plus a short hooked claw
   * instead of a straight edge. It is the only weapon here with a hole in it.
   */
  private buildKarambit(build: WeaponViewModelBuild): void {
    const { root, muzzleAnchor } = build;
    const body = this.materials.body;
    const grip = this.materials.grip;
    const accent = this.materials.accent;

    // The ring. Axis rotated onto Z so it reads as a hole from the side — the
    // only part of any weapon here that is a hole rather than a mass. `tube`
    // takes one rotation and that is all this needs: rotating +Y by 90° about X
    // puts the cylinder's axis along Z.
    this.tube(root, accent, 0, -0.010, 0.120, 0.052, 0.030, Math.PI / 2);
    this.tube(root, grip, 0, -0.010, 0.070, 0.052, 0.030, Math.PI / 2);
    this.box(root, body, 0, -0.010, 0.048, 0.070, 0.070, 0.040);

    // Short handle, deliberately stubby — a karambit is a flick, not a swing.
    this.box(root, grip, 0, -0.020, -0.020, 0.056, 0.070, 0.110, 0.10);
    this.wrap(root, accent, 0, -0.020, -0.020, 0.060, 0.010, 0.100, 3, 0.0, 0.0, 0.10);

    // The claw: four segments curving forward and INWARD, each rotated a little
    // more, with a ridged inner edge.
    for (let i = 0; i < 4; i++) {
      const t = i / 3;
      this.box(
        root, body,
        -t * t * 0.070, -0.010 + t * 0.070, -0.090 - t * 0.130,
        0.018, 0.070 - t * 0.020, 0.100,
        0, 0, -0.50 - t * 0.70,
      );
    }
    for (let i = 0; i < 3; i++) {
      const t = i / 2;
      this.box(
        root, accent,
        -t * t * 0.050, -0.026 + t * 0.050, -0.110 - t * 0.110,
        0.026, 0.014, 0.070,
        0, 0, -0.50 - t * 0.70,
      );
    }
    this.nose(root, accent, -0.070, 0.064, -0.234, 0.026, 0.060, 1.1, 0.6);
    muzzleAnchor.position.set(-0.070, 0.070, -0.26);

    this.glow(build, 0, -0.010, 0.120, 0.090, 0.090, 0.010, 0, 0, Math.PI / 2);
    this.glow(build, 0, -0.030, -0.140, 0.008, 0.012, 0.180, 0, 0, -0.80);
  }

  /**
   * BONE CUDGEL — the cheapest blade in the pool, and it should look it.
   *
   * Recognisable by: the KNOTS. Five irregular bumps of different sizes and
   * angles down a club. The irregularity is the whole point — an evenly spaced
   * row of identical spheres reads as a texture, and this is meant to read as
   * something that was grown rather than machined.
   */
  private buildBoneCudgel(build: WeaponViewModelBuild): void {
    const { root, muzzleAnchor } = build;
    const body = this.materials.body;
    const grip = this.materials.grip;
    const accent = this.materials.accent;

    // The club, thickening toward the striking end.
    this.tube(root, body, 0, 0, -0.100, 0.034, 0.240);
    this.tube(root, body, 0, 0, -0.250, 0.044, 0.140);
    this.nose(root, accent, 0, 0, -0.336, 0.048, 0.080, 1, 1);
    muzzleAnchor.position.set(0, 0, -0.36);

    // Five knots. Different sizes, different offsets, different rotations — the
    // asymmetry is the whole silhouette, so none of them share a size or an angle.
    const knots: Array<[number, number, number, number, number, number]> = [
      [-0.030, 0.028, -0.070, 0.034, 0.30, 0.22],
      [0.028, -0.024, -0.140, 0.028, 0.44, -0.30],
      [-0.020, -0.030, -0.215, 0.040, 0.18, 0.50],
      [0.024, 0.030, -0.280, 0.030, 0.36, -0.18],
      [0.000, 0.000, -0.235, 0.026, 0.52, 0.10],
    ];
    for (const [kx, ky, kz, kr, krx, kry] of knots) {
      this.part(root, this.unitTube, body, kx, ky, kz, kr * 2, kr * 0.8, kr * 2, Math.PI / 2, kry, krx);
    }

    // Grip wrap at the narrow end, and a leather thong.
    this.wrap(root, grip, 0, 0, 0.050, 0.072, 0.012, 0.012, 5, 0.0, 0.032, 0);
    this.box(root, accent, 0, -0.052, 0.040, 0.014, 0.014, 0.150, 0.3, 0, 0);

    this.glow(build, 0, 0, -0.336, 0.060, 0.060, 0.010);
  }

  /**
   * SPIRIT LANTERN — a caster built as the object it is named after.
   *
   * Recognisable by: the LANTERN BODY. A hollow box with four lit glass panels
   * and a hooked handle, hung off a short haft. The glowing panels are on the
   * body itself rather than inlaid, which is the difference between "a staff
   * with a light on it" and "a lantern on a stick".
   */
  private buildSpiritLantern(build: WeaponViewModelBuild): void {
    const { root, muzzleAnchor } = build;
    const body = this.materials.body;
    const grip = this.materials.grip;
    const accent = this.materials.accent;

    // Short haft with a bound grip and a butt cap.
    this.tube(root, grip, 0, -0.060, 0.150, 0.022, 0.340);
    this.wrap(root, accent, 0, -0.060, 0.090, 0.050, 0.012, 0.012, 5, 0.0, 0.030, 0);
    this.box(root, body, 0, -0.060, 0.330, 0.050, 0.050, 0.040);

    // The hanging hook. Three segments forming an inverted U above the lantern.
    for (let i = 0; i < 3; i++) {
      const a = (i / 3) * Math.PI;
      this.box(
        root, accent,
        Math.cos(a) * 0.052, -0.060 + 0.052 + Math.sin(a) * 0.052, -0.060,
        0.018, 0.018, 0.018, 0, 0, a,
      );
    }

    // Lantern body: a capped frame, not a solid block. Four corner posts and a
    // roof and floor is what leaves room for the panels to be visible.
    const ly = -0.150;
    for (const sx of [-1, 1]) {
      for (const sy of [-1, 1]) {
        this.box(root, body, sx * 0.070, ly + sy * 0.070, -0.060, 0.020, 0.020, 0.140);
      }
    }
    this.box(root, body, 0, ly + 0.086, -0.060, 0.170, 0.026, 0.170);
    this.box(root, body, 0, ly - 0.086, -0.060, 0.170, 0.026, 0.170);
    this.nose(root, accent, 0, ly - 0.110, -0.060, 0.070, 0.050, 1.2, 1.2);

    // The wisp inside, and four glass panels around it — one per facing.
    //
    // The two loops differ ONLY in which axis they step. They are not the same
    // loop written twice: the first puts a panel on each of the ±X faces and the
    // second on each of the ±Z faces, and together they are the reason the
    // lantern glows from every side instead of only from the right.
    this.part(root, this.unitBox, build.accentMaterial, 0, ly, -0.060, 0.070, 0.070, 0.070, 0, 0, 0);
    for (const px of [-0.078, 0.078]) {
      this.glow(build, px, ly, -0.060, 0.012, 0.120, 0.120);
    }
    for (const pz of [-0.078, 0.078]) {
      this.glow(build, -0.060, ly, pz, 0.120, 0.120, 0.012);
    }
    muzzleAnchor.position.set(0, ly, -0.16);

    this.glow(build, 0, ly, -0.132, 0.020, 0.110, 0.110);
  }

  /**
   * BONE CASTER — a skull on a haft, and the poison school's answer.
   *
   * Recognisable by: the SKULL. A cranium block with two lit eye sockets and a
   * ribbed jaw, which is a different silhouette from the staff's staff and from
   * the blowgun's tube. The eyes are the only emissive parts on the model at any
   * plus level — this one is a caster that glows because it is alive, not
   * because it was smithed.
   */
  private buildBoneCaster(build: WeaponViewModelBuild): void {
    const { root, muzzleAnchor } = build;
    const body = this.materials.body;
    const grip = this.materials.grip;
    const accent = this.materials.accent;

    // Short haft with a wrapped grip and a flared foot.
    this.tube(root, grip, 0, -0.060, 0.150, 0.023, 0.320);
    this.wrap(root, accent, 0, -0.060, 0.100, 0.050, 0.012, 0.012, 4, 0.0, 0.032, 0);
    this.box(root, body, 0, -0.060, 0.320, 0.062, 0.050, 0.040);
    this.box(root, body, 0, -0.060, 0.008, 0.044, 0.040, 0.030);

    // The cranium: a rounded block, a brow ridge that overhangs the eyes, and a
    // tapering snout. The overhang is what makes two lit dots read as a face.
    this.box(root, body, 0, 0.040, -0.130, 0.140, 0.140, 0.130);
    this.box(root, accent, 0, 0.014, -0.176, 0.150, 0.034, 0.060);
    this.box(root, body, 0, -0.010, -0.216, 0.090, 0.070, 0.070);
    muzzleAnchor.position.set(0, -0.010, -0.26);

    // Eye sockets, sunk in, plus a nasal slot.
    for (const side of [-1, 1]) {
      this.glow(build, side * 0.038, 0.038, -0.190, 0.030, 0.034, 0.014);
      this.box(root, accent, side * 0.038, 0.038, -0.176, 0.048, 0.050, 0.020);
    }
    this.glow(build, 0, -0.016, -0.196, 0.014, 0.030, 0.012);

    // Ribs down the neck: five short bars, decreasing, wrapped around the spine.
    for (let i = 0; i < 5; i++) {
      const t = i / 4;
      this.box(
        root, body,
        0, -0.030 - t * 0.130, -0.170 + t * 0.150,
        0.110 - t * 0.030, 0.014, 0.026,
        t * 0.5, 0, 0,
      );
    }

    // A cowl over the shoulders, which is what ties the skull to the haft.
    this.box(root, grip, 0, -0.058, -0.020, 0.150, 0.070, 0.120, 0.14);
    this.box(root, accent, 0, -0.028, -0.010, 0.120, 0.020, 0.100, 0.14);

    this.glow(build, 0, 0.040, -0.130, 0.010, 0.010, 0.120);
  }
}

// ─── Re-exports ─────────────────────────────────────────────────────────────
// Every public symbol previously exported from WeaponViewModelFactory.ts is
// still available. Types and constants moved to dedicated modules are
// re-exported here; functions and the class remain defined in this file.

export type {
  WeaponViewModelBuild,
  WeaponViewModelMaterials,
  EmissiveTier,
} from './WeaponViewModelFactoryTypes';

export { WeaponSilhouetteClass } from './WeaponViewModelFactoryTypes';

export {
  CORRUPTION_EMISSIVE_COLOR,
  WEAPON_EMISSIVE_TIERS,
  PHYSGUN_KEY,
  SILHOUETTE_REPRESENTATIVE,
} from './WeaponViewModelFactoryConstants';

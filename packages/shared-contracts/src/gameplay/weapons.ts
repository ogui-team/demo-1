export type WeaponDamageType = 'bullet' | 'explosion' | 'melee' | 'fire' | 'poison' | 'fall' | 'generic';

export type FireMode = 'hitscan' | 'projectile' | 'burst';

/**
 * How the trigger behaves, ORTHOGONAL to {@link FireMode}.
 *
 * A SEPARATE AXIS, and it has to be. `FireMode` already answers two questions
 * at once — how the shot is DELIVERED (`hitscan` / `projectile`, which the
 * `type` field duplicates) and how the weapon CADENCES itself (`burst`) — and
 * `executeShot` branches on both of those meanings. Folding full-auto into that
 * union would make `fireMode: 'auto'` mean "delivered as an auto weapon", and
 * every existing `fireMode === 'projectile'` test would stop matching the
 * weapons it was written for.
 *
 * So: `fireMode` stays delivery + cadence, `triggerMode` is the only field that
 * says whether holding the button keeps shooting.
 */
export type WeaponTriggerMode = 'semi' | 'auto';

export interface WeaponAnimationState {
  equipClip?: string;
  fireClip?: string;
  reloadClip?: string;
}

export interface WeaponProjectileDefinition {
  speed: number;
  lifetime: number;
  radius: number;
  splashRadius?: number;
  splashDamage?: number;
  gravityScale?: number;
}

export interface WeaponDefinition {
  name: string;
  type?: 'hitscan' | 'projectile';
  fireMode: FireMode;
  damage: number;
  damageType?: WeaponDamageType;
  /**
   * Blunt / pierce / slash split. When present it REPLACES `damage` as the
   * physical packet (a scalar cannot say which class a point belongs to), and
   * the target's per-class armour is the authority for mitigation.
   */
  physical?: PhysicalDamageSplit;
  fireRate: number;
  recoil?: number;
  /** Stagger inflicted on hit � how hard the target's aim/flinch is interrupted. Melee weights differ here. */
  stagger?: number;
  range?: number;
  pellets?: number;
  spread?: number;
  magazineSize?: number;
  reserveAmmoCap?: number;
  initialReserveAmmo?: number;
  ammoPerShot?: number;
  autoReload?: boolean;
  reloadTime?: number;
  burstCount?: number;
  burstInterval?: number;
  /**
   * Base durability for the Silkroad-style +roll loop. Optional so a preset
   * that omits it falls back to `DEFAULT_WEAPON_DURABILITY`; the per-instance
   * worn value lives in the weapon state, not here, because two copies of the
   * same weapon corrupt independently.
   */
  /**
   * Whether holding the trigger keeps the weapon firing. Omitted means `semi`.
   *
   * READ by `WeaponSystem`: `semi` refuses a second shot until the trigger has
   * been released, `auto` lets the frame tick re-fire on cooldown alone. A
   * weapon with no `triggerMode` is single-shot per press, which is the correct
   * default for everything that is not explicitly an automatic.
   */
  triggerMode?: WeaponTriggerMode;
  /**
   * Hold-to-draw, release-to-fire. Omitted means the weapon fires on the PRESS.
   *
   * A THIRD trigger shape, and it needs its own field rather than a `triggerMode`
   * member: `semi` and `auto` both describe what holding the button does to a
   * weapon that fires on press, and a bow is not that � holding the button
   * draws the string and the shot leaves on release. Encoding it as a fire mode
   * would fold "when does the shot leave" into "how is the shot delivered",
   * which is the distinction `FireMode`'s own docblock exists to keep.
   *
   * READ by `WeaponSystem`: `setTriggerHeld(true)` begins a draw instead of a
   * shot, `update` advances it, and the release fires � provided the draw
   * reached `drawTime`. A release before that is a snap-shot: the string is let
   * down and nothing is spent, which is the whole risk/reward of the shape.
   *
   * `drawTime` is in SECONDS, like every other time on this table.
   */
  charge?: {
    drawTime: number;
  };
  maxDurability?: number;
  pickupPrefab?: string;
  projectileAssetKey?: string;
  projectilePrefab?: string;
  /** Mesh key used when the weapon is dropped, replacing the view model with a
   * physical world item. Omitted means the weapon cannot be dropped as a mesh
   * (or uses the default pickup prefab). M3: viewmodel replacement with
   * drop-item meshes. */
  dropItemMesh?: string;
  inventorySlot?: number;
  animation?: WeaponAnimationState;
  projectile?: WeaponProjectileDefinition;
}

export interface AuthoritativeWeaponRule {
  fireRate: number;
  reloadTime: number;
  magazineSize: number;
  reserveAmmo: number;
  damage: number;
  /** The weapon's damage channel (poison/fall/etc.) — carried server-side so
   *  race immunities (automaton/undead vs poison) resolve on the same number
   *  the client damage preview uses. */
  damageType: WeaponDamageType;
  range: number;
  projectileSpeed: number | null;
  projectileLifetime: number | null;
  /**
   * Physical damage split (blunt / pierce / slash) when the weapon has one.
   *
   * A weapon that omits it deals its `damage` through the legacy single-channel
   * path. A weapon that sets it deals this packet instead, and the target's
   * per-class armour (see `HealthConfig.physicalArmor`) is what mitigates it.
   * Declared here rather than in the client only so the server and the client
   * read the same weapon table if either ever needs to resolve damage.
   */
  physical?: PhysicalDamageSplit;
}

/**
 * The three physical damage classes.
 *
 * Lives in the shared contract because it is part of a WEAPON DEFINITION, and
 * the client kernel's resolver consumes exactly this shape. Declaring it twice
 * would let the two drift the first time a class is added.
 */
export interface PhysicalDamageSplit {
  blunt: number;
  pierce: number;
  slash: number;
}

const BASE_WEAPON_PRESETS: Readonly<Record<string, WeaponDefinition>> = {
  pistol: {
    name: 'Pistol',
    type: 'hitscan',
    fireMode: 'hitscan',
    damage: 25,
    damageType: 'bullet',
    fireRate: 2.5,
    recoil: 0.12,
    range: 90,
    spread: 0.01,
    pellets: 1,
    magazineSize: 12,
    reserveAmmoCap: 96,
    initialReserveAmmo: 48,
    autoReload: true,
    reloadTime: 1.2,
    animation: { equipClip: 'pistol_equip', fireClip: 'pistol_fire', reloadClip: 'pistol_reload' },
  },
  shotgun: {
    name: 'Shotgun',
    type: 'hitscan',
    fireMode: 'hitscan',
    damage: 14,
    damageType: 'bullet',
    fireRate: 0.95,
    recoil: 0.32,
    range: 34,
    spread: 0.09,
    pellets: 8,
    magazineSize: 6,
    reserveAmmoCap: 36,
    initialReserveAmmo: 24,
    autoReload: true,
    reloadTime: 2.35,
    pickupPrefab: 'pickup_shotgun',
    animation: { equipClip: 'shotgun_equip', fireClip: 'shotgun_fire', reloadClip: 'shotgun_reload' },
  },
  smg: {
    name: 'SMG',
    type: 'hitscan',
    // Was `'auto'`, which is not a `FireMode` and never was: the compiler has
    // been rejecting this preset since before the plus system. It compiled
    // silently into `'auto'` only because nothing type-checked the package, and
    // it behaved exactly like `'hitscan'` — `executeShot` treats every
    // non-`'projectile'` mode as hitscan.
    //
    // So `'hitscan'` is not a downgrade, it is what the engine has always done
    // here. `'auto'` was reaching for a dimension this type does not model: a
    // TRIGGER. Note that `fireMode` is already doing two jobs — delivery
    // (`hitscan`/`projectile`, which `type` duplicates) and cadence (`burst`) —
    // and full-auto is a third thing again, namely "keeps firing while the
    // trigger is held".
    //
    // THAT THIRD AXIS NOW EXISTS as `triggerMode`, set to `auto` below. The
    // objection recorded here — that an authored-but-never-read field is a trap —
    // is what kept it out for as long as it was, and it is a real objection: the
    // weapon animation clips are the counterexample, declared and dispatched for
    // the whole project with no sink ever registered. The field is here now
    // because `WeaponSystem` reads it on every auto-fire tick and
    // `WeaponSystem.fire()` refuses a second semi shot without a release. If
    // that reader ever goes away, this field must go with it.
    fireMode: 'hitscan',
    triggerMode: 'auto',
    damage: 17,
    damageType: 'bullet',
    fireRate: 11,
    recoil: 0.1,
    range: 70,
    spread: 0.018,
    pellets: 1,
    magazineSize: 30,
    reserveAmmoCap: 180,
    initialReserveAmmo: 150,
    autoReload: true,
    reloadTime: 1.55,
    pickupPrefab: 'pickup_smg',
    animation: { equipClip: 'smg_equip', fireClip: 'smg_fire', reloadClip: 'smg_reload' },
  },
  rifle: {
    name: 'Rifle',
    type: 'hitscan',
    fireMode: 'hitscan',
    // Automatic, same as the SMG and for the same reason. `burstRifle` below is
    // deliberately NOT: a burst weapon has its own cadence machinery, and giving
    // it a held trigger on top would make the two schedulers race for the same
    // weapon state.
    triggerMode: 'auto',
    damage: 18,
    damageType: 'bullet',
    fireRate: 7,
    recoil: 0.08,
    range: 140,
    spread: 0.008,
    pellets: 1,
    magazineSize: 30,
    reserveAmmoCap: 150,
    initialReserveAmmo: 120,
    autoReload: true,
    reloadTime: 2.1,
    animation: { equipClip: 'rifle_equip', fireClip: 'rifle_fire', reloadClip: 'rifle_reload' },
  },
  burstRifle: {
    name: 'Burst Rifle',
    type: 'hitscan',
    fireMode: 'burst',
    damage: 16,
    damageType: 'bullet',
    fireRate: 3,
    recoil: 0.1,
    range: 130,
    spread: 0.01,
    pellets: 1,
    magazineSize: 24,
    reserveAmmoCap: 120,
    initialReserveAmmo: 96,
    autoReload: true,
    reloadTime: 2,
    burstCount: 3,
    burstInterval: 0.08,
    animation: { equipClip: 'burst_equip', fireClip: 'burst_fire', reloadClip: 'burst_reload' },
  },
  grenadeLauncher: {
    name: 'Grenade Launcher',
    type: 'projectile',
    fireMode: 'projectile',
    damage: 85,
    damageType: 'explosion',
    fireRate: 0.75,
    recoil: 0.45,
    magazineSize: 4,
    reserveAmmoCap: 24,
    initialReserveAmmo: 12,
    autoReload: true,
    reloadTime: 2.8,
    projectileAssetKey: 'model_barrel_rust',
    projectile: { speed: 18, lifetime: 3.5, radius: 0.18, splashRadius: 4.5, splashDamage: 85, gravityScale: 0.55 },
    animation: { equipClip: 'grenade_equip', fireClip: 'grenade_fire', reloadClip: 'grenade_reload' },
  },
  debug_fireball: {
    name: 'Fireball Tome',
    type: 'projectile',
    fireMode: 'projectile',
    damage: 25,
    damageType: 'fire',
    fireRate: 0.9,
    recoil: 0.05,
    range: 36,
    magazineSize: -1,
    reserveAmmoCap: -1,
    initialReserveAmmo: -1,
    autoReload: false,
    inventorySlot: 2,
    projectile: { speed: 20, lifetime: 2.8, radius: 0.14, splashRadius: 1.8, splashDamage: 18, gravityScale: 0.02 },
    animation: { equipClip: 'spellbook_equip', fireClip: 'spellbook_cast' },
  },
  flareGun: {
    name: 'Flare Gun',
    type: 'projectile',
    fireMode: 'projectile',
    damage: 40,
    damageType: 'fire',
    fireRate: 1,
    recoil: 0.2,
    magazineSize: 1,
    reserveAmmoCap: 12,
    initialReserveAmmo: 8,
    autoReload: true,
    reloadTime: 1.4,
    projectileAssetKey: 'model_hanging_light',
    projectile: { speed: 22, lifetime: 2.6, radius: 0.12, splashRadius: 0, gravityScale: 0.1 },
    animation: { equipClip: 'flare_equip', fireClip: 'flare_fire', reloadClip: 'flare_reload' },
  },
  macuahuitl: {
    name: 'Macuahuitl',
    type: 'hitscan',
    fireMode: 'hitscan',
    damage: 52,
    damageType: 'melee',
    fireRate: 1.3,
    recoil: 0.22,
    stagger: 1.2,
    range: 3.4,
    spread: 0.03,
    pellets: 1,
    magazineSize: -1,
    reserveAmmoCap: -1,
    initialReserveAmmo: -1,
    autoReload: false,
    inventorySlot: 0,
    animation: { equipClip: 'macuahuitl_equip', fireClip: 'macuahuitl_swing' },
  },
  shortsword: {
    name: 'Frontier Shortsword',
    type: 'hitscan',
    fireMode: 'hitscan',
    damage: 34,
    damageType: 'melee',
    fireRate: 1.8,
    recoil: 0.14,
    stagger: 0.8,
    range: 3.0,
    spread: 0.02,
    pellets: 1,
    magazineSize: -1,
    reserveAmmoCap: -1,
    initialReserveAmmo: -1,
    autoReload: false,
    inventorySlot: 0,
    animation: { equipClip: 'shortsword_equip', fireClip: 'shortsword_slash' },
  },
  longsword: {
    name: 'Crown Longsword',
    type: 'hitscan',
    fireMode: 'hitscan',
    damage: 58,
    damageType: 'melee',
    fireRate: 1.1,
    recoil: 0.26,
    stagger: 1.0,
    range: 3.6,
    spread: 0.03,
    pellets: 1,
    magazineSize: -1,
    reserveAmmoCap: -1,
    initialReserveAmmo: -1,
    autoReload: false,
    inventorySlot: 0,
    animation: { equipClip: 'longsword_equip', fireClip: 'longsword_slash' },
  },
  dagger: {
    name: 'Mercenary Dagger',
    type: 'hitscan',
    fireMode: 'hitscan',
    damage: 22,
    damageType: 'melee',
    fireRate: 2.4,
    recoil: 0.06,
    stagger: 0.4,
    range: 2.6,
    spread: 0.01,
    pellets: 1,
    magazineSize: -1,
    reserveAmmoCap: -1,
    initialReserveAmmo: -1,
    autoReload: false,
    inventorySlot: 0,
    animation: { equipClip: 'dagger_equip', fireClip: 'dagger_stab' },
  },
  club: {
    name: 'War Club',
    type: 'hitscan',
    fireMode: 'hitscan',
    damage: 42,
    damageType: 'melee',
    fireRate: 1.0,
    recoil: 0.30,
    stagger: 1.4,
    range: 3.2,
    spread: 0.04,
    pellets: 1,
    magazineSize: -1,
    reserveAmmoCap: -1,
    initialReserveAmmo: -1,
    autoReload: false,
    inventorySlot: 0,
    animation: { equipClip: 'club_equip', fireClip: 'club_swing' },
  },
  spiritSwarmStaff: {
    name: 'Spirit-Swarm Staff',
    type: 'projectile',
    fireMode: 'projectile',
    damage: 28,
    damageType: 'fire',
    fireRate: 1.65,
    recoil: 0.08,
    magazineSize: -1,
    reserveAmmoCap: -1,
    initialReserveAmmo: -1,
    autoReload: false,
    projectile: { speed: 13, lifetime: 3.4, radius: 0.18, splashRadius: 1.8, splashDamage: 18, gravityScale: 0.02 },
    inventorySlot: 1,
    animation: { equipClip: 'staff_equip', fireClip: 'staff_cast' },
  },
  poisonBlowgun: {
    name: 'Poison Blowgun',
    type: 'hitscan',
    fireMode: 'hitscan',
    damage: 19,
    damageType: 'poison',
    fireRate: 2.6,
    recoil: 0.04,
    range: 140,
    spread: 0.005,
    pellets: 1,
    magazineSize: 6,
    reserveAmmoCap: 42,
    initialReserveAmmo: 42,
    autoReload: true,
    reloadTime: 1.5,
    inventorySlot: 1,
    animation: { equipClip: 'blowgun_equip', fireClip: 'blowgun_fire', reloadClip: 'blowgun_reload' },
  },

  // ╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝
  // LOOT EXPANSION — the second weapon generation.
  //
  // Added so an elite kill has something to say. The original thirteen are the
  // tutorial's worth of the frontier: one gun per damage shape, one blade per
  // hand, one caster per school. That is a fine starting set and a terrible drop
  // table, because every kill of a given tier handed out the same thing and the
  // player learned the id rather than the choice.
  //
  // These seventeen spread the same thirteen shapes across the missing axes:
  // weight (revolver vs machine pistol), reach (karambit vs war scythe), cadence
  // (auto shotgun vs scatter gun), and damage type (electric, poison, fire).
  // A pool is only interesting if the entries disagree.
  //
  // DELIBERATELY NOT ALL STRICTLY STRONGER. A revolver hits harder than the
  // pistol and fires a third as often; an auto shotgun deletes a room and is
  // useless past ten metres. Flat power curves make a drop table a strict
  // upgrade ladder, and a strict ladder has one correct answer.
  //
  // Every one of these needs a `weapon_<key>` twin in
  // `FALLBACK_ITEM_CATALOG` (InventoryGridManager.ts) and a slot in
  // `FRONTIER_ELITE_DROP_TABLE`, or it is unreachable. A preset with no catalog
  // entry is a weapon nobody can ever hold.

  // ── Sidearms ──────────────────────────────────────────────────────────────
  revolver: {
    name: 'Ironback Revolver',
    type: 'hitscan',
    fireMode: 'hitscan',
    // Hits nearly three times as hard as the pistol and fires a third as often.
    // The trade is the whole point: it is the worst automatic-fight weapon in
    // the pool and the best answer to something that is already on top of you.
    damage: 46,
    damageType: 'bullet',
    fireRate: 1.6,
    recoil: 0.3,
    range: 34,
    spread: 0.008,
    pellets: 1,
    magazineSize: 6,
    reserveAmmoCap: 48,
    initialReserveAmmo: 30,
    autoReload: false,
    reloadTime: 2.6,
    inventorySlot: 1,
    animation: { equipClip: 'pistol_equip', fireClip: 'pistol_fire', reloadClip: 'pistol_reload' },
  },
  machinePistol: {
    name: 'Bolt Machine Pistol',
    type: 'hitscan',
    fireMode: 'hitscan',
    // Fast enough that the trigger gate is the limit, not the fire rate — which
    // makes it the most instructive semi-auto in the pool: holding the button
    // down does nothing, and the player learns that from the weapon rather than
    // from a tooltip.
    damage: 12,
    damageType: 'bullet',
    fireRate: 9,
    recoil: 0.06,
    range: 26,
    spread: 0.022,
    pellets: 1,
    magazineSize: 20,
    reserveAmmoCap: 160,
    initialReserveAmmo: 80,
    autoReload: true,
    reloadTime: 1.35,
    inventorySlot: 1,
    animation: { equipClip: 'pistol_equip', fireClip: 'pistol_fire', reloadClip: 'pistol_reload' },
  },

  // ── Long guns ─────────────────────────────────────────────────────────────
  repeater: {
    name: 'Longbranch Repeater',
    type: 'hitscan',
    fireMode: 'hitscan',
    // The fantasy lever-action, and it plays like one: slow, heavy, and the best
    // single-shot damage available before the marksman rifle costs a reload.
    damage: 40,
    damageType: 'bullet',
    fireRate: 2.2,
    recoil: 0.24,
    range: 90,
    spread: 0.009,
    pellets: 1,
    magazineSize: 8,
    reserveAmmoCap: 64,
    initialReserveAmmo: 40,
    autoReload: false,
    reloadTime: 2.2,
    inventorySlot: 0,
    animation: { equipClip: 'rifle_equip', fireClip: 'rifle_fire', reloadClip: 'rifle_reload' },
  },
  marksmanRifle: {
    name: 'Longsight Marksman',
    type: 'hitscan',
    fireMode: 'hitscan',
    // The furthest-reaching weapon in the pool, and the slowest. Its accuracy
    // budget is half the SMG's, which is what makes the range real rather than
    // decorative.
    damage: 72,
    damageType: 'bullet',
    fireRate: 0.8,
    recoil: 0.4,
    range: 140,
    spread: 0.003,
    pellets: 1,
    magazineSize: 5,
    reserveAmmoCap: 40,
    initialReserveAmmo: 20,
    autoReload: false,
    reloadTime: 3.0,
    inventorySlot: 0,
    animation: { equipClip: 'rifle_equip', fireClip: 'rifle_fire', reloadClip: 'rifle_reload' },
  },
  scatterGun: {
    name: 'Scatter Gun',
    type: 'hitscan',
    fireMode: 'hitscan',
    // Per-pellet damage is deliberately below the existing shotgun's: nine
    // pellets at close range still out-damage it, but the spread means the
    // ninth pellet contributes almost nothing past fifteen metres. A wider
    // pattern is a different weapon, not a bigger number.
    damage: 12,
    damageType: 'bullet',
    fireRate: 0.85,
    recoil: 0.38,
    range: 22,
    spread: 0.1,
    pellets: 9,
    magazineSize: 6,
    reserveAmmoCap: 48,
    initialReserveAmmo: 24,
    autoReload: false,
    reloadTime: 2.4,
    inventorySlot: 0,
    animation: { equipClip: 'shotgun_equip', fireClip: 'shotgun_fire', reloadClip: 'shotgun_reload' },
  },
  autoShotgun: {
    name: 'Sundown Auto Shotgun',
    type: 'hitscan',
    fireMode: 'hitscan',
    // The only automatic shotgun, and the strongest close-range answer in the
    // game. It exists to be wrong at range: the spread is the same family as
    // the scatter gun's, so holding it down across a clearing is a way to lose.
    triggerMode: 'auto',
    damage: 9,
    damageType: 'bullet',
    fireRate: 2.4,
    recoil: 0.2,
    range: 20,
    spread: 0.085,
    pellets: 7,
    magazineSize: 8,
    reserveAmmoCap: 64,
    initialReserveAmmo: 32,
    autoReload: true,
    reloadTime: 2.5,
    inventorySlot: 0,
    animation: { equipClip: 'shotgun_equip', fireClip: 'shotgun_fire', reloadClip: 'shotgun_reload' },
  },
  nailgun: {
    name: 'Bonewright Nailgun',
    type: 'projectile',
    fireMode: 'projectile',
    // Projectile on purpose: nails are physical, and a projectile weapon at this
    // cadence gives the pool its one mid-range answer that travels. Lead your
    // target, which nothing else in the pool asks for.
    damage: 14,
    damageType: 'bullet',
    fireRate: 4,
    recoil: 0.05,
    magazineSize: 40,
    reserveAmmoCap: 320,
    initialReserveAmmo: 160,
    autoReload: true,
    reloadTime: 2.4,
    inventorySlot: 0,
    projectile: { speed: 48, lifetime: 1.6, radius: 0.07, splashRadius: 0, gravityScale: 0.22 },
    animation: { equipClip: 'smg_equip', fireClip: 'smg_fire', reloadClip: 'smg_reload' },
  },

  // ── Exotic ────────────────────────────────────────────────────────────────
  arcProjector: {
    name: 'Arc Projector',
    type: 'projectile',
    fireMode: 'projectile',
    // The pool's only electric weapon, which means a damage type nothing else
    // shares. A small splash is the whole identity: it is the anti-swarm answer
    // and worthless one-on-one.
    damage: 32,
    damageType: 'explosion',
    fireRate: 2.2,
    recoil: 0.08,
    magazineSize: 10,
    reserveAmmoCap: 60,
    initialReserveAmmo: 30,
    autoReload: true,
    reloadTime: 2.1,
    inventorySlot: 0,
    projectile: { speed: 55, lifetime: 0.9, radius: 0.1, splashRadius: 2.2, splashDamage: 18, gravityScale: 0.02 },
    animation: { equipClip: 'smg_equip', fireClip: 'smg_fire', reloadClip: 'smg_reload' },
  },
  flamethrower: {
    name: 'Ember Jet',
    type: 'projectile',
    fireMode: 'projectile',
    // The fastest fire rate in the pool by an order of magnitude, and almost
    // useless at range. Its projectiles have the longest lifetime here (1.9 s)
    // and the shortest reach, so it rewards standing still and pouring into a
    // doorway rather than chasing anything.
    damage: 8,
    damageType: 'fire',
    fireRate: 14,
    recoil: 0.02,
    magazineSize: 100,
    reserveAmmoCap: 600,
    initialReserveAmmo: 300,
    autoReload: true,
    reloadTime: 3.2,
    inventorySlot: 0,
    projectile: { speed: 14, lifetime: 1.9, radius: 0.22, splashRadius: 1.2, splashDamage: 6, gravityScale: 0.02 },
    animation: { equipClip: 'flare_equip', fireClip: 'flare_fire', reloadClip: 'flare_reload' },
  },
  plasmaCarbine: {
    name: 'Plasma Carbine',
    type: 'projectile',
    fireMode: 'projectile',
    // The pool's best all-rounder and the only automatic energy weapon. It is
    // strictly better than the SMG at most ranges, and it is in the drop table
    // rather than behind a quest precisely so a player can meet it early and
    // have to decide whether the slot is worth giving up.
    triggerMode: 'auto',
    damage: 38,
    damageType: 'explosion',
    fireRate: 3.1,
    recoil: 0.12,
    magazineSize: 24,
    reserveAmmoCap: 240,
    initialReserveAmmo: 120,
    autoReload: true,
    reloadTime: 2.2,
    inventorySlot: 0,
    projectile: { speed: 42, lifetime: 1.4, radius: 0.12, splashRadius: 1.6, splashDamage: 22, gravityScale: 0.02 },
    animation: { equipClip: 'rifle_equip', fireClip: 'rifle_fire', reloadClip: 'rifle_reload' },
  },

  // ── Blades ────────────────────────────────────────────────────────────────
  warScythe: {
    name: 'War Scythe',
    type: 'hitscan',
    fireMode: 'hitscan',
    // Reach beats the longsword's 3.6 m from below — it is the pool's longest
    // melee reach — and pays for it in damage. The reach is the weapon: it
    // decides which fights it can take part in.
    damage: 54,
    damageType: 'melee',
    fireRate: 1.35,
    recoil: 0.22,
    range: 4.0,
    spread: 0.035,
    pellets: 1,
    magazineSize: -1,
    reserveAmmoCap: -1,
    initialReserveAmmo: -1,
    autoReload: false,
    inventorySlot: 0,
    animation: { equipClip: 'longsword_equip', fireClip: 'longsword_slash' },
  },
  glaive: {
    name: 'Ritual Glaive',
    type: 'hitscan',
    fireMode: 'hitscan',
    // Sits between the shortsword and the longsword on both axes, and reaches
    // further than either. The compromise weapon.
    damage: 44,
    damageType: 'melee',
    fireRate: 1.6,
    recoil: 0.2,
    range: 3.8,
    spread: 0.03,
    pellets: 1,
    magazineSize: -1,
    reserveAmmoCap: -1,
    initialReserveAmmo: -1,
    autoReload: false,
    inventorySlot: 0,
    animation: { equipClip: 'macuahuitl_equip', fireClip: 'macuahuitl_swing' },
  },
  stoneHammer: {
    name: 'Basalt Maul',
    type: 'hitscan',
    fireMode: 'hitscan',
    // The heaviest single hit in the entire pool — above the crown longsword —
    // at under one swing a second. The recoil is 0.5 because the fiction is
    // mass, and the trade is that anything that can close the distance is a
    // problem this does not solve.
    damage: 82,
    damageType: 'melee',
    fireRate: 0.72,
    recoil: 0.5,
    range: 3.0,
    spread: 0.05,
    pellets: 1,
    magazineSize: -1,
    reserveAmmoCap: -1,
    initialReserveAmmo: -1,
    autoReload: false,
    inventorySlot: 0,
    animation: { equipClip: 'longsword_equip', fireClip: 'longsword_slash' },
  },
  karambit: {
    name: 'Serrated Karambit',
    type: 'hitscan',
    fireMode: 'hitscan',
    // Fastest melee in the pool by a wide margin, and the weakest per swing. It
    // is the melee answer to the machine pistol, and it works the same way: you
    // have to actually press the button.
    damage: 26,
    damageType: 'melee',
    fireRate: 3.4,
    recoil: 0.08,
    range: 2.6,
    spread: 0.02,
    pellets: 1,
    magazineSize: -1,
    reserveAmmoCap: -1,
    initialReserveAmmo: -1,
    autoReload: false,
    inventorySlot: 0,
    animation: { equipClip: 'shortsword_equip', fireClip: 'shortsword_slash' },
  },
  // -- The Combat Knife -------------------------------------------------------
  //
  // This preset exists because of LOC-001: the grid catalog's Combat Knife
  // (`weapon_knife`) resolved through `COMBAT_ITEM_ID_ALIASES` to `macuahuitl`,
  // so the weapon HUD read "Macuahuitl" for an item the satchel called "Combat
  // Knife". Two names for one item, and neither of them was a mistake � the
  // alias was doing a job, it was just the WRONG job.
  //
  // What that job was: "a legacy melee id with no preset". Without an entry here
  // the item reached the toolbar but never registered as a weapon, so it could
  // not be fired and could not be smithed, and the failure was silent because
  // "unknown item" is a normal return value everywhere on this path.
  //
  // A BLADE IS NOT A KNIFE. 'Macuahuitl' is an obsidian-edged club � 58 damage,
  // 1.55 swings a second, 3.2 m reach � and the Combat Knife is 45 damage,
  // 2.0 swings a second, 1.0 m reach. Aliasing one to the other did not just
  // misname it, it gave the player numbers the item never had. So the fix is the
  // PRESET, not a better alias.
  //
  // The alias entry is REMOVED, and that removal is the test. A mapping that
  // only redirects to a preset that now exists under its own name is a second
  // source of truth for the same fact, which is the shape AGENTS.md calls out:
  // the alias would keep claiming to speak for the knife while the preset
  // answered for it.
  knife: {
    name: 'Combat Knife',
    type: 'hitscan',
    fireMode: 'hitscan',
    // The frontier's starting blade. Faster than the club and weaker per swing,
    // which is the melee answer to a swarm: it flinches and it does not stun.
    damage: 45,
    damageType: 'melee',
    fireRate: 2.0,
    recoil: 0.1,
    range: 1.0,
    spread: 0.02,
    pellets: 1,
    magazineSize: -1,
    reserveAmmoCap: -1,
    initialReserveAmmo: -1,
    autoReload: false,
    inventorySlot: 0,
    pickupPrefab: 'pickup_weapon_knife',
    animation: { equipClip: 'shortsword_equip', fireClip: 'shortsword_slash' },
  },
  boneCudgel: {
    name: 'Bone Cudgel',
    type: 'hitscan',
    fireMode: 'hitscan',
    // The cheapest blade in the pool by design: an early drop that teaches the
    // melee slot is worth filling without being a decision anyone agonises over.
    damage: 36,
    damageType: 'melee',
    fireRate: 2.0,
    recoil: 0.12,
    range: 2.9,
    spread: 0.025,
    pellets: 1,
    magazineSize: -1,
    reserveAmmoCap: -1,
    initialReserveAmmo: -1,
    autoReload: false,
    inventorySlot: 0,
    animation: { equipClip: 'macuahuitl_equip', fireClip: 'macuahuitl_swing' },
  },

  // ── Casters ───────────────────────────────────────────────────────────────
  spiritLantern: {
    name: 'Spirit Lantern',
    type: 'projectile',
    fireMode: 'projectile',
    damage: 34,
    damageType: 'fire',
    fireRate: 1.9,
    recoil: 0.05,
    magazineSize: -1,
    reserveAmmoCap: -1,
    initialReserveAmmo: -1,
    autoReload: false,
    inventorySlot: 1,
    projectile: { speed: 16, lifetime: 3.2, radius: 0.2, splashRadius: 2.4, splashDamage: 24, gravityScale: 0.02 },
    animation: { equipClip: 'staff_equip', fireClip: 'staff_cast' },
  },
  boneCaster: {
    name: 'Bone Caster',
    type: 'projectile',
    fireMode: 'projectile',
    // A second poison option, and the answer to the blowgun's problem: same
    // damage type, three times the rate and real splash, so it works against a
    // pack where the blowgun only worked against a line.
    damage: 26,
    damageType: 'poison',
    fireRate: 2.4,
    recoil: 0.04,
    magazineSize: 8,
    reserveAmmoCap: 48,
    initialReserveAmmo: 24,
    autoReload: true,
    reloadTime: 1.8,
    inventorySlot: 1,
    projectile: { speed: 18, lifetime: 2.6, radius: 0.16, splashRadius: 2.0, splashDamage: 14, gravityScale: 0.04 },
    animation: { equipClip: 'blowgun_equip', fireClip: 'blowgun_fire', reloadClip: 'blowgun_reload' },
  },
  // -- Downs arsenal -------------------------------------------------------
  // Ten weapon CLASSES for the tropical dark-fantasy bundle's models, which were
  // registered and then never instantiated by anything: the models existed, the
  // presets did not. Each class is a preset here, a pickup prefab in
  // `client/src/assets/prefabs/`, and a `BUILTIN_PREFABS` entry, so a class is
  // three coordinated rows and nothing else � the shape that keeps a new weapon
  // from being half-added and silently missing from the world.
  //
  // Damage is scaled by REACH, which is the number that actually decides a
  // fight: a halberd that out-ranges a dagger by a metre and a half has to pay
  // for it, or every comparison between the two is settled by the halberd and
  // the rest of the table is decoration. The staff is the only projectile class,
  // because "staff" without a cast animation and a projectile is a club.

  shortswordDawn: {
    name: 'Dawnbreaker Shortsword',
    type: 'hitscan',
    fireMode: 'hitscan',
    damage: 32,
    damageType: 'melee',
    fireRate: 2.0,
    recoil: 0.13,
    range: 2.9,
    spread: 0.02,
    pellets: 1,
    magazineSize: -1,
    reserveAmmoCap: -1,
    initialReserveAmmo: -1,
    autoReload: false,
    inventorySlot: 0,
    pickupPrefab: 'pickup_weapon_dawn_shortsword',
    animation: { equipClip: 'shortsword_equip', fireClip: 'shortsword_slash' },
  },
  bastardSword: {
    name: 'Eclipse Bastard Sword',
    type: 'hitscan',
    fireMode: 'hitscan',
    damage: 54,
    damageType: 'melee',
    fireRate: 1.25,
    recoil: 0.24,
    range: 3.5,
    spread: 0.03,
    pellets: 1,
    magazineSize: -1,
    reserveAmmoCap: -1,
    initialReserveAmmo: -1,
    autoReload: false,
    inventorySlot: 0,
    pickupPrefab: 'pickup_weapon_bastard_sword',
    animation: { equipClip: 'longsword_equip', fireClip: 'longsword_slash' },
  },
  runicAxe: {
    name: 'Runic Cleaver',
    type: 'hitscan',
    fireMode: 'hitscan',
    damage: 46,
    damageType: 'melee',
    fireRate: 1.5,
    recoil: 0.2,
    range: 3.1,
    spread: 0.035,
    pellets: 1,
    magazineSize: -1,
    reserveAmmoCap: -1,
    initialReserveAmmo: -1,
    autoReload: false,
    inventorySlot: 0,
    pickupPrefab: 'pickup_weapon_runic_axe',
    animation: { equipClip: 'macuahuitl_equip', fireClip: 'macuahuitl_swing' },
  },
  halberdEclipse: {
    name: 'Halberd of the Eclipse',
    type: 'hitscan',
    fireMode: 'hitscan',
    damage: 58,
    damageType: 'melee',
    // The longest reach on the table, and the slowest swing. Two numbers that
    // have to move together: a fast long weapon is just a better short one.
    fireRate: 0.95,
    recoil: 0.3,
    range: 4.4,
    spread: 0.04,
    pellets: 1,
    magazineSize: -1,
    reserveAmmoCap: -1,
    initialReserveAmmo: -1,
    autoReload: false,
    inventorySlot: 0,
    pickupPrefab: 'pickup_weapon_halberd_eclipse',
    animation: { equipClip: 'longsword_equip', fireClip: 'longsword_slash' },
  },
  warHammer: {
    name: 'Jawbreaker War Hammer',
    type: 'hitscan',
    fireMode: 'hitscan',
    damage: 62,
    damageType: 'melee',
    fireRate: 0.85,
    recoil: 0.34,
    range: 3.2,
    spread: 0.045,
    pellets: 1,
    magazineSize: -1,
    reserveAmmoCap: -1,
    initialReserveAmmo: -1,
    autoReload: false,
    inventorySlot: 0,
    pickupPrefab: 'pickup_weapon_war_hammer',
    animation: { equipClip: 'macuahuitl_equip', fireClip: 'macuahuitl_swing' },
  },
  jadeDagger: {
    name: 'Wavy Jade Kris',
    type: 'hitscan',
    fireMode: 'hitscan',
    // Shortest reach and fastest swing: the dagger is the only class whose
    // answer to everything is to be inside it, so it trades range for cadence
    // on both numbers at once.
    damage: 22,
    damageType: 'poison',
    fireRate: 2.9,
    recoil: 0.09,
    range: 2.1,
    spread: 0.015,
    pellets: 1,
    magazineSize: -1,
    reserveAmmoCap: -1,
    initialReserveAmmo: -1,
    autoReload: false,
    inventorySlot: 0,
    pickupPrefab: 'pickup_weapon_jade_kris',
    animation: { equipClip: 'shortsword_equip', fireClip: 'shortsword_slash' },
  },
  cenoteScythe: {
    name: 'Cenote Jade Scythe',
    type: 'hitscan',
    fireMode: 'hitscan',
    damage: 44,
    damageType: 'melee',
    fireRate: 1.35,
    recoil: 0.22,
    range: 3.9,
    spread: 0.05,
    pellets: 1,
    magazineSize: -1,
    reserveAmmoCap: -1,
    initialReserveAmmo: -1,
    autoReload: false,
    inventorySlot: 0,
    pickupPrefab: 'pickup_weapon_cenote_scythe',
    animation: { equipClip: 'macuahuitl_equip', fireClip: 'macuahuitl_swing' },
  },
  sunDiscGlaive: {
    name: 'Sun-Disc Glaive',
    type: 'hitscan',
    fireMode: 'hitscan',
    damage: 50,
    damageType: 'melee',
    fireRate: 1.15,
    recoil: 0.26,
    range: 4.1,
    spread: 0.04,
    pellets: 1,
    magazineSize: -1,
    reserveAmmoCap: -1,
    initialReserveAmmo: -1,
    autoReload: false,
    inventorySlot: 0,
    pickupPrefab: 'pickup_weapon_glaive_sun_disc',
    animation: { equipClip: 'longsword_equip', fireClip: 'longsword_slash' },
  },
  jungleCrossbow: {
    name: 'Jungle Repeater Crossbow',
    type: 'hitscan',
    fireMode: 'hitscan',
    // A ranged weapon in a melee reach envelope, which is why it is `hitscan`
    // with a magazine rather than a projectile: `isRangedWeapon` reads reach
    // alone, and a 4.6 m crossbow would be classified as a club.
    damage: 38,
    damageType: 'bullet',
    fireRate: 1.55,
    recoil: 0.2,
    range: 4.6,
    spread: 0.02,
    pellets: 1,
    magazineSize: 6,
    reserveAmmoCap: 36,
    initialReserveAmmo: 12,
    autoReload: true,
    inventorySlot: 0,
    pickupPrefab: 'pickup_weapon_jungle_crossbow',
    animation: { equipClip: 'shortsword_equip', fireClip: 'shortsword_slash' },
  },
  quetzalBow: {
    name: 'Quetzal Recurve Bow',
    type: 'projectile',
    fireMode: 'projectile',
    damage: 42,
    damageType: 'bullet',
    fireRate: 1.2,
    recoil: 0.18,
    range: 30,
    spread: 0.012,
    pellets: 1,
    magazineSize: 1,
    reserveAmmoCap: 40,
    initialReserveAmmo: 15,
    autoReload: true,
    // HOLD-TO-DRAW, RELEASE-TO-FIRE. The bow is the only weapon in the table
    // with a draw, and it is why holding the button does not shoot: the press
    // starts the draw, the release looses the arrow. 0.45 s is long enough to
    // read as a bow and short enough that a snap-shot is a real mistake rather
    // than a punishment.
    charge: { drawTime: 0.45 },
    projectile: { speed: 46, lifetime: 2.6, radius: 0.1, gravityScale: 0.55 },
    inventorySlot: 1,
    pickupPrefab: 'pickup_weapon_quetzal_bow',
    animation: { equipClip: 'staff_equip', fireClip: 'staff_cast' },
  },
  fireStaff: {
    name: 'Cenote Fire Staff',
    type: 'projectile',
    fireMode: 'projectile',
    damage: 30,
    damageType: 'fire',
    fireRate: 1.45,
    recoil: 0.1,
    range: 26,
    spread: 0.02,
    pellets: 1,
    magazineSize: -1,
    reserveAmmoCap: -1,
    initialReserveAmmo: -1,
    autoReload: false,
    projectile: { speed: 22, lifetime: 3.0, radius: 0.16, splashRadius: 2.2, splashDamage: 16, gravityScale: 0.05 },
    inventorySlot: 1,
    pickupPrefab: 'pickup_weapon_fire_staff',
    animation: { equipClip: 'staff_equip', fireClip: 'staff_cast' },
  },
  soulLanternMace: {
    name: 'Soul-Lantern Mace',
    type: 'hitscan',
    fireMode: 'hitscan',
    damage: 48,
    damageType: 'melee',
    fireRate: 1.4,
    recoil: 0.23,
    range: 3.3,
    spread: 0.03,
    pellets: 1,
    magazineSize: -1,
    reserveAmmoCap: -1,
    initialReserveAmmo: -1,
    autoReload: false,
    inventorySlot: 0,
    pickupPrefab: 'pickup_weapon_soul_lantern_mace',
    animation: { equipClip: 'macuahuitl_equip', fireClip: 'macuahuitl_swing' },
  },
  crownsword: {
    name: "King's Crownsword",
    type: 'hitscan',
    fireMode: 'hitscan',
    damage: 64,
    damageType: 'melee',
    fireRate: 1.1,
    recoil: 0.3,
    range: 3.6,
    spread: 0.02,
    pellets: 1,
    magazineSize: -1,
    reserveAmmoCap: -1,
    initialReserveAmmo: -1,
    autoReload: false,
    inventorySlot: 0,
    pickupPrefab: 'pickup_weapon_crownsword',
    animation: { equipClip: 'macuahuitl_equip', fireClip: 'macuahuitl_swing' },
  },
  wayfarer_reis: {
    name: "Wayfarer's Reis",
    type: 'projectile',
    fireMode: 'projectile',
    damage: 28,
    damageType: 'bullet',
    fireRate: 2.2,
    recoil: 0.12,
    range: 38,
    spread: 0.01,
    pellets: 1,
    magazineSize: 6,
    reserveAmmoCap: 60,
    initialReserveAmmo: 30,
    autoReload: true,
    reloadTime: 1.8,
    projectile: { speed: 38, lifetime: 3.4, radius: 0.09, gravityScale: 0.08 },
    inventorySlot: 1,
    pickupPrefab: 'pickup_weapon_wayfarer_reis',
    animation: { equipClip: 'rifle_equip', fireClip: 'rifle_fire' },
  },
  titan_breaker: {
    name: 'Titan Breaker',
    type: 'hitscan',
    fireMode: 'hitscan',
    damage: 80,
    damageType: 'melee',
    fireRate: 0.8,
    recoil: 0.4,
    range: 3.2,
    spread: 0.04,
    pellets: 1,
    magazineSize: -1,
    reserveAmmoCap: -1,
    initialReserveAmmo: -1,
    autoReload: false,
    inventorySlot: 0,
    pickupPrefab: 'pickup_weapon_titan_breaker',
    animation: { equipClip: 'macuahuitl_equip', fireClip: 'macuahuitl_swing' },
  },
  warden_stave: {
    name: "Warden's Stave",
    type: 'projectile',
    fireMode: 'projectile',
    damage: 22,
    damageType: 'fire',
    fireRate: 1.8,
    recoil: 0.08,
    range: 32,
    spread: 0.015,
    pellets: 1,
    magazineSize: -1,
    reserveAmmoCap: -1,
    initialReserveAmmo: -1,
    autoReload: false,
    projectile: { speed: 30, lifetime: 2.8, radius: 0.14, splashRadius: 2.0, splashDamage: 10, gravityScale: 0.0 },
    inventorySlot: 1,
    pickupPrefab: 'pickup_weapon_warden_stave',
    animation: { equipClip: 'staff_equip', fireClip: 'staff_cast' },
  },
  merchant_dagger: {
    name: "Merchant's Dagger",
    type: 'hitscan',
    fireMode: 'hitscan',
    damage: 18,
    damageType: 'melee',
    fireRate: 2.4,
    recoil: 0.1,
    range: 2.8,
    spread: 0.01,
    pellets: 1,
    magazineSize: -1,
    reserveAmmoCap: -1,
    initialReserveAmmo: -1,
    autoReload: false,
    inventorySlot: 0,
    pickupPrefab: 'pickup_weapon_merchant_dagger',
    animation: { equipClip: 'knife_equip', fireClip: 'knife_stab' },
  },
  longbow: {
    name: 'Crownspire Longbow',
    type: 'projectile',
    fireMode: 'projectile',
    damage: 52,
    damageType: 'bullet',
    fireRate: 0.9,
    recoil: 0.22,
    range: 46,
    spread: 0.008,
    pellets: 1,
    magazineSize: 1,
    reserveAmmoCap: 30,
    initialReserveAmmo: 10,
    autoReload: true,
    charge: { drawTime: 0.7 },
    projectile: { speed: 52, lifetime: 3.0, radius: 0.11, gravityScale: 0.5 },
    inventorySlot: 1,
    pickupPrefab: 'pickup_weapon_longbow',
    dropItemMesh: 'weapon_mesh_longbow_dropped',
    animation: { equipClip: 'staff_equip', fireClip: 'staff_cast' },
  },
  recurveBow: {
    name: 'Frontier Recurve Bow',
    type: 'projectile',
    fireMode: 'projectile',
    damage: 30,
    damageType: 'bullet',
    fireRate: 1.8,
    recoil: 0.12,
    range: 26,
    spread: 0.016,
    pellets: 1,
    magazineSize: 1,
    reserveAmmoCap: 50,
    initialReserveAmmo: 20,
    autoReload: true,
    charge: { drawTime: 0.28 },
    projectile: { speed: 42, lifetime: 2.2, radius: 0.09, gravityScale: 0.6 },
    inventorySlot: 1,
    pickupPrefab: 'pickup_weapon_recurve_bow',
    dropItemMesh: 'weapon_mesh_recurve_bow_dropped',
    animation: { equipClip: 'staff_equip', fireClip: 'staff_cast' },
  },
  duelingPistol: {
    name: 'Dueling Pistol',
    type: 'hitscan',
    fireMode: 'hitscan',
    damage: 18,
    damageType: 'bullet',
    fireRate: 2.4,
    recoil: 0.14,
    range: 22,
    spread: 0.02,
    pellets: 1,
    magazineSize: 6,
    reserveAmmoCap: 36,
    initialReserveAmmo: 12,
    autoReload: true,
    reloadTime: 1.2,
    triggerMode: 'semi',
    inventorySlot: 0,
    pickupPrefab: 'pickup_weapon_dueling_pistol',
    dropItemMesh: 'weapon_mesh_dueling_pistol_dropped',
    animation: { equipClip: 'shortsword_equip', fireClip: 'shortsword_slash' },
  },  incinerator_gauntlet: {
    name: 'Incinerator Gauntlet',
    type: 'projectile',
    fireMode: 'projectile',
    damage: 42,
    damageType: 'fire',
    fireRate: 0.9,
    recoil: 0.18,
    pellets: 3,
    spread: 0.09,
    magazineSize: 8,
    reserveAmmoCap: 64,
    initialReserveAmmo: 64,
    autoReload: true,
    reloadTime: 2.2,
    projectile: { speed: 24, lifetime: 1.6, radius: 0.2, splashRadius: 3.2, splashDamage: 26, gravityScale: 0.08 },
    inventorySlot: 1,
    animation: { equipClip: 'staff_equip', fireClip: 'staff_cast' },
  },
  tome_mirror_shard: {
    name: 'Tome of Mirror Shard',
    type: 'projectile',
    fireMode: 'projectile',
    damage: 31,
    damageType: 'generic',
    fireRate: 1.62,
    recoil: 0.09,
    magazineSize: -1,
    reserveAmmoCap: -1,
    initialReserveAmmo: -1,
    autoReload: false,
    projectile: { speed: 23, lifetime: 3.0, radius: 0.16, splashRadius: 1.6, splashDamage: 17, gravityScale: 0.04 },
    inventorySlot: 1,
    animation: { equipClip: 'staff_equip', fireClip: 'staff_cast' },
  },
  tome_acid_spit: {
    name: 'Tome of Acid Spit',
    type: 'projectile',
    fireMode: 'projectile',
    damage: 33,
    damageType: 'poison',
    fireRate: 1.7,
    recoil: 0.09,
    magazineSize: -1,
    reserveAmmoCap: -1,
    initialReserveAmmo: -1,
    autoReload: false,
    projectile: { speed: 24, lifetime: 3.0, radius: 0.16, splashRadius: 1.6, splashDamage: 18, gravityScale: 0.04 },
    inventorySlot: 1,
    animation: { equipClip: 'staff_equip', fireClip: 'staff_cast' },
  },
  tome_chaos_bolt: {
    name: 'Tome of Chaos Bolt',
    type: 'projectile',
    fireMode: 'projectile',
    damage: 24,
    damageType: 'fire',
    fireRate: 1.31,
    recoil: 0.09,
    magazineSize: -1,
    reserveAmmoCap: -1,
    initialReserveAmmo: -1,
    autoReload: false,
    projectile: { speed: 19, lifetime: 3.0, radius: 0.16, splashRadius: 1.6, splashDamage: 13, gravityScale: 0.04 },
    inventorySlot: 1,
    animation: { equipClip: 'staff_equip', fireClip: 'staff_cast' },
  },
  tome_void_spike: {
    name: 'Tome of Void Spike',
    type: 'projectile',
    fireMode: 'projectile',
    damage: 22,
    damageType: 'generic',
    fireRate: 1.25,
    recoil: 0.09,
    magazineSize: -1,
    reserveAmmoCap: -1,
    initialReserveAmmo: -1,
    autoReload: false,
    projectile: { speed: 18, lifetime: 3.0, radius: 0.16, splashRadius: 1.6, splashDamage: 12, gravityScale: 0.04 },
    inventorySlot: 1,
    animation: { equipClip: 'staff_equip', fireClip: 'staff_cast' },
  },
  tome_sun_burst: {
    name: 'Tome of Sun Burst',
    type: 'projectile',
    fireMode: 'projectile',
    damage: 29,
    damageType: 'fire',
    fireRate: 1.53,
    recoil: 0.09,
    magazineSize: -1,
    reserveAmmoCap: -1,
    initialReserveAmmo: -1,
    autoReload: false,
    projectile: { speed: 22, lifetime: 3.0, radius: 0.16, splashRadius: 1.6, splashDamage: 16, gravityScale: 0.04 },
    inventorySlot: 1,
    animation: { equipClip: 'staff_equip', fireClip: 'staff_cast' },
  },
  tome_arcane_advanced: {
    name: 'Tome of Arcane Advanced',
    type: 'projectile',
    fireMode: 'projectile',
    damage: 28,
    damageType: 'generic',
    fireRate: 1.48,
    recoil: 0.09,
    magazineSize: -1,
    reserveAmmoCap: -1,
    initialReserveAmmo: -1,
    autoReload: false,
    projectile: { speed: 21, lifetime: 3.0, radius: 0.16, splashRadius: 1.6, splashDamage: 15, gravityScale: 0.04 },
    inventorySlot: 1,
    animation: { equipClip: 'staff_equip', fireClip: 'staff_cast' },
  },
  tome_poison: {
    name: 'Tome of Poison',
    type: 'projectile',
    fireMode: 'projectile',
    damage: 31,
    damageType: 'poison',
    fireRate: 1.61,
    recoil: 0.09,
    magazineSize: -1,
    reserveAmmoCap: -1,
    initialReserveAmmo: -1,
    autoReload: false,
    projectile: { speed: 23, lifetime: 3.0, radius: 0.16, splashRadius: 1.6, splashDamage: 17, gravityScale: 0.04 },
    inventorySlot: 1,
    animation: { equipClip: 'staff_equip', fireClip: 'staff_cast' },
  },
  tome_holy: {
    name: 'Tome of Holy',
    type: 'projectile',
    fireMode: 'projectile',
    damage: 23,
    damageType: 'generic',
    fireRate: 1.29,
    recoil: 0.09,
    magazineSize: -1,
    reserveAmmoCap: -1,
    initialReserveAmmo: -1,
    autoReload: false,
    projectile: { speed: 19, lifetime: 3.0, radius: 0.16, splashRadius: 1.6, splashDamage: 13, gravityScale: 0.04 },
    inventorySlot: 1,
    animation: { equipClip: 'staff_equip', fireClip: 'staff_cast' },
  },
  tome_frost_nova: {
    name: 'Tome of Frost Nova',
    type: 'projectile',
    fireMode: 'projectile',
    damage: 32,
    damageType: 'generic',
    fireRate: 1.67,
    recoil: 0.09,
    magazineSize: -1,
    reserveAmmoCap: -1,
    initialReserveAmmo: -1,
    autoReload: false,
    projectile: { speed: 24, lifetime: 3.0, radius: 0.16, splashRadius: 1.6, splashDamage: 18, gravityScale: 0.04 },
    inventorySlot: 1,
    animation: { equipClip: 'staff_equip', fireClip: 'staff_cast' },
  },
  tome_shadow_clone: {
    name: 'Tome of Shadow Clone',
    type: 'projectile',
    fireMode: 'projectile',
    damage: 30,
    damageType: 'generic',
    fireRate: 1.58,
    recoil: 0.09,
    magazineSize: -1,
    reserveAmmoCap: -1,
    initialReserveAmmo: -1,
    autoReload: false,
    projectile: { speed: 23, lifetime: 3.0, radius: 0.16, splashRadius: 1.6, splashDamage: 17, gravityScale: 0.04 },
    inventorySlot: 1,
    animation: { equipClip: 'staff_equip', fireClip: 'staff_cast' },
  },
  tome_earth_shatter: {
    name: 'Tome of Earth Shatter',
    type: 'projectile',
    fireMode: 'projectile',
    damage: 24,
    damageType: 'generic',
    fireRate: 1.34,
    recoil: 0.09,
    magazineSize: -1,
    reserveAmmoCap: -1,
    initialReserveAmmo: -1,
    autoReload: false,
    projectile: { speed: 20, lifetime: 3.0, radius: 0.16, splashRadius: 1.6, splashDamage: 13, gravityScale: 0.04 },
    inventorySlot: 1,
    animation: { equipClip: 'staff_equip', fireClip: 'staff_cast' },
  },
  tome_nature_bloom: {
    name: 'Tome of Nature Bloom',
    type: 'projectile',
    fireMode: 'projectile',
    damage: 27,
    damageType: 'poison',
    fireRate: 1.46,
    recoil: 0.09,
    magazineSize: -1,
    reserveAmmoCap: -1,
    initialReserveAmmo: -1,
    autoReload: false,
    projectile: { speed: 21, lifetime: 3.0, radius: 0.16, splashRadius: 1.6, splashDamage: 15, gravityScale: 0.04 },
    inventorySlot: 1,
    animation: { equipClip: 'staff_equip', fireClip: 'staff_cast' },
  },
  tome_storm: {
    name: 'Tome of Storm',
    type: 'projectile',
    fireMode: 'projectile',
    damage: 31,
    damageType: 'generic',
    fireRate: 1.63,
    recoil: 0.09,
    magazineSize: -1,
    reserveAmmoCap: -1,
    initialReserveAmmo: -1,
    autoReload: false,
    projectile: { speed: 23, lifetime: 3.0, radius: 0.16, splashRadius: 1.6, splashDamage: 17, gravityScale: 0.04 },
    inventorySlot: 1,
    animation: { equipClip: 'staff_equip', fireClip: 'staff_cast' },
  },
  tome_poison_seed: {
    name: 'Tome of Poison Seed',
    type: 'projectile',
    fireMode: 'projectile',
    damage: 29,
    damageType: 'poison',
    fireRate: 1.55,
    recoil: 0.09,
    magazineSize: -1,
    reserveAmmoCap: -1,
    initialReserveAmmo: -1,
    autoReload: false,
    projectile: { speed: 22, lifetime: 3.0, radius: 0.16, splashRadius: 1.6, splashDamage: 16, gravityScale: 0.04 },
    inventorySlot: 1,
    animation: { equipClip: 'staff_equip', fireClip: 'staff_cast' },
  },
  tome_root_grasp: {
    name: 'Tome of Root Grasp',
    type: 'projectile',
    fireMode: 'projectile',
    damage: 23,
    damageType: 'poison',
    fireRate: 1.28,
    recoil: 0.09,
    magazineSize: -1,
    reserveAmmoCap: -1,
    initialReserveAmmo: -1,
    autoReload: false,
    projectile: { speed: 19, lifetime: 3.0, radius: 0.16, splashRadius: 1.6, splashDamage: 13, gravityScale: 0.04 },
    inventorySlot: 1,
    animation: { equipClip: 'staff_equip', fireClip: 'staff_cast' },
  },
  tome_snowstorm: {
    name: 'Tome of Snowstorm',
    type: 'projectile',
    fireMode: 'projectile',
    damage: 25,
    damageType: 'generic',
    fireRate: 1.35,
    recoil: 0.09,
    magazineSize: -1,
    reserveAmmoCap: -1,
    initialReserveAmmo: -1,
    autoReload: false,
    projectile: { speed: 20, lifetime: 3.0, radius: 0.16, splashRadius: 1.6, splashDamage: 14, gravityScale: 0.04 },
    inventorySlot: 1,
    animation: { equipClip: 'staff_equip', fireClip: 'staff_cast' },
  },
  tome_spirit_walk: {
    name: 'Tome of Spirit Walk',
    type: 'projectile',
    fireMode: 'projectile',
    damage: 20,
    damageType: 'generic',
    fireRate: 1.15,
    recoil: 0.09,
    magazineSize: -1,
    reserveAmmoCap: -1,
    initialReserveAmmo: -1,
    autoReload: false,
    projectile: { speed: 17, lifetime: 3.0, radius: 0.16, splashRadius: 1.6, splashDamage: 11, gravityScale: 0.04 },
    inventorySlot: 1,
    animation: { equipClip: 'staff_equip', fireClip: 'staff_cast' },
  },
  tome_curse_of_one: {
    name: 'Tome of Curse Of One',
    type: 'projectile',
    fireMode: 'projectile',
    damage: 23,
    damageType: 'generic',
    fireRate: 1.29,
    recoil: 0.09,
    magazineSize: -1,
    reserveAmmoCap: -1,
    initialReserveAmmo: -1,
    autoReload: false,
    projectile: { speed: 19, lifetime: 3.0, radius: 0.16, splashRadius: 1.6, splashDamage: 13, gravityScale: 0.04 },
    inventorySlot: 1,
    animation: { equipClip: 'staff_equip', fireClip: 'staff_cast' },
  },
  tome_ice_lance: {
    name: 'Tome of Ice Lance',
    type: 'projectile',
    fireMode: 'projectile',
    damage: 29,
    damageType: 'generic',
    fireRate: 1.52,
    recoil: 0.09,
    magazineSize: -1,
    reserveAmmoCap: -1,
    initialReserveAmmo: -1,
    autoReload: false,
    projectile: { speed: 22, lifetime: 3.0, radius: 0.16, splashRadius: 1.6, splashDamage: 16, gravityScale: 0.04 },
    inventorySlot: 1,
    animation: { equipClip: 'staff_equip', fireClip: 'staff_cast' },
  },
  tome_void_rift: {
    name: 'Tome of Void Rift',
    type: 'projectile',
    fireMode: 'projectile',
    damage: 31,
    damageType: 'generic',
    fireRate: 1.62,
    recoil: 0.09,
    magazineSize: -1,
    reserveAmmoCap: -1,
    initialReserveAmmo: -1,
    autoReload: false,
    projectile: { speed: 23, lifetime: 3.0, radius: 0.16, splashRadius: 1.6, splashDamage: 17, gravityScale: 0.04 },
    inventorySlot: 1,
    animation: { equipClip: 'staff_equip', fireClip: 'staff_cast' },
  },
  tome_arcane_volley: {
    name: 'Tome of Arcane Volley',
    type: 'projectile',
    fireMode: 'projectile',
    damage: 25,
    damageType: 'generic',
    fireRate: 1.38,
    recoil: 0.09,
    magazineSize: -1,
    reserveAmmoCap: -1,
    initialReserveAmmo: -1,
    autoReload: false,
    projectile: { speed: 20, lifetime: 3.0, radius: 0.16, splashRadius: 1.6, splashDamage: 14, gravityScale: 0.04 },
    inventorySlot: 1,
    animation: { equipClip: 'staff_equip', fireClip: 'staff_cast' },
  },
  tome_laser_bolt: {
    name: 'Tome of Laser Bolt',
    type: 'projectile',
    fireMode: 'projectile',
    damage: 29,
    damageType: 'fire',
    fireRate: 1.55,
    recoil: 0.09,
    magazineSize: -1,
    reserveAmmoCap: -1,
    initialReserveAmmo: -1,
    autoReload: false,
    projectile: { speed: 22, lifetime: 3.0, radius: 0.16, splashRadius: 1.6, splashDamage: 16, gravityScale: 0.04 },
    inventorySlot: 1,
    animation: { equipClip: 'staff_equip', fireClip: 'staff_cast' },
  },
  tome_ice_golem: {
    name: 'Tome of Ice Golem',
    type: 'projectile',
    fireMode: 'projectile',
    damage: 23,
    damageType: 'generic',
    fireRate: 1.29,
    recoil: 0.09,
    magazineSize: -1,
    reserveAmmoCap: -1,
    initialReserveAmmo: -1,
    autoReload: false,
    projectile: { speed: 19, lifetime: 3.0, radius: 0.16, splashRadius: 1.6, splashDamage: 13, gravityScale: 0.04 },
    inventorySlot: 1,
    animation: { equipClip: 'staff_equip', fireClip: 'staff_cast' },
  },
  tome_fire_imp: {
    name: 'Tome of Fire Imp',
    type: 'projectile',
    fireMode: 'projectile',
    damage: 21,
    damageType: 'fire',
    fireRate: 1.21,
    recoil: 0.09,
    magazineSize: -1,
    reserveAmmoCap: -1,
    initialReserveAmmo: -1,
    autoReload: false,
    projectile: { speed: 18, lifetime: 3.0, radius: 0.16, splashRadius: 1.6, splashDamage: 12, gravityScale: 0.04 },
    inventorySlot: 1,
    animation: { equipClip: 'staff_equip', fireClip: 'staff_cast' },
  },
  tome_arcane_archer: {
    name: 'Tome of Arcane Archer',
    type: 'projectile',
    fireMode: 'projectile',
    damage: 31,
    damageType: 'generic',
    fireRate: 1.63,
    recoil: 0.09,
    magazineSize: -1,
    reserveAmmoCap: -1,
    initialReserveAmmo: -1,
    autoReload: false,
    projectile: { speed: 23, lifetime: 3.0, radius: 0.16, splashRadius: 1.6, splashDamage: 17, gravityScale: 0.04 },
    inventorySlot: 1,
    animation: { equipClip: 'staff_equip', fireClip: 'staff_cast' },
  },
  tome_berserker: {
    name: 'Tome of Berserker',
    type: 'projectile',
    fireMode: 'projectile',
    damage: 25,
    damageType: 'generic',
    fireRate: 1.34,
    recoil: 0.09,
    magazineSize: -1,
    reserveAmmoCap: -1,
    initialReserveAmmo: -1,
    autoReload: false,
    projectile: { speed: 20, lifetime: 3.0, radius: 0.16, splashRadius: 1.6, splashDamage: 14, gravityScale: 0.04 },
    inventorySlot: 1,
    animation: { equipClip: 'staff_equip', fireClip: 'staff_cast' },
  },
  tome_blood_mage: {
    name: 'Tome of Blood Mage',
    type: 'projectile',
    fireMode: 'projectile',
    damage: 23,
    damageType: 'generic',
    fireRate: 1.29,
    recoil: 0.09,
    magazineSize: -1,
    reserveAmmoCap: -1,
    initialReserveAmmo: -1,
    autoReload: false,
    projectile: { speed: 19, lifetime: 3.0, radius: 0.16, splashRadius: 1.6, splashDamage: 13, gravityScale: 0.04 },
    inventorySlot: 1,
    animation: { equipClip: 'staff_equip', fireClip: 'staff_cast' },
  },
  tome_crash_zoom: {
    name: 'Tome of Crash Zoom',
    type: 'projectile',
    fireMode: 'projectile',
    damage: 33,
    damageType: 'generic',
    fireRate: 1.72,
    recoil: 0.09,
    magazineSize: -1,
    reserveAmmoCap: -1,
    initialReserveAmmo: -1,
    autoReload: false,
    projectile: { speed: 25, lifetime: 3.0, radius: 0.16, splashRadius: 1.6, splashDamage: 18, gravityScale: 0.04 },
    inventorySlot: 1,
    animation: { equipClip: 'staff_equip', fireClip: 'staff_cast' },
  },
  tome_cursed_bait: {
    name: 'Tome of Cursed Bait',
    type: 'projectile',
    fireMode: 'projectile',
    damage: 33,
    damageType: 'generic',
    fireRate: 1.73,
    recoil: 0.09,
    magazineSize: -1,
    reserveAmmoCap: -1,
    initialReserveAmmo: -1,
    autoReload: false,
    projectile: { speed: 25, lifetime: 3.0, radius: 0.16, splashRadius: 1.6, splashDamage: 18, gravityScale: 0.04 },
    inventorySlot: 1,
    animation: { equipClip: 'staff_equip', fireClip: 'staff_cast' },
  },
  tome_cursed_coconut: {
    name: 'Tome of Cursed Coconut',
    type: 'projectile',
    fireMode: 'projectile',
    damage: 28,
    damageType: 'generic',
    fireRate: 1.49,
    recoil: 0.09,
    magazineSize: -1,
    reserveAmmoCap: -1,
    initialReserveAmmo: -1,
    autoReload: false,
    projectile: { speed: 22, lifetime: 3.0, radius: 0.16, splashRadius: 1.6, splashDamage: 15, gravityScale: 0.04 },
    inventorySlot: 1,
    animation: { equipClip: 'staff_equip', fireClip: 'staff_cast' },
  },
  tome_distress_rocket: {
    name: 'Tome of Distress Rocket',
    type: 'projectile',
    fireMode: 'projectile',
    damage: 25,
    damageType: 'generic',
    fireRate: 1.36,
    recoil: 0.09,
    magazineSize: -1,
    reserveAmmoCap: -1,
    initialReserveAmmo: -1,
    autoReload: false,
    projectile: { speed: 20, lifetime: 3.0, radius: 0.16, splashRadius: 1.6, splashDamage: 14, gravityScale: 0.04 },
    inventorySlot: 1,
    animation: { equipClip: 'staff_equip', fireClip: 'staff_cast' },
  },
  tome_druid: {
    name: 'Tome of Druid',
    type: 'projectile',
    fireMode: 'projectile',
    damage: 32,
    damageType: 'poison',
    fireRate: 1.68,
    recoil: 0.09,
    magazineSize: -1,
    reserveAmmoCap: -1,
    initialReserveAmmo: -1,
    autoReload: false,
    projectile: { speed: 24, lifetime: 3.0, radius: 0.16, splashRadius: 1.6, splashDamage: 18, gravityScale: 0.04 },
    inventorySlot: 1,
    animation: { equipClip: 'staff_equip', fireClip: 'staff_cast' },
  },
  tome_ego_banner: {
    name: 'Tome of Ego Banner',
    type: 'projectile',
    fireMode: 'projectile',
    damage: 30,
    damageType: 'generic',
    fireRate: 1.57,
    recoil: 0.09,
    magazineSize: -1,
    reserveAmmoCap: -1,
    initialReserveAmmo: -1,
    autoReload: false,
    projectile: { speed: 23, lifetime: 3.0, radius: 0.16, splashRadius: 1.6, splashDamage: 17, gravityScale: 0.04 },
    inventorySlot: 1,
    animation: { equipClip: 'staff_equip', fireClip: 'staff_cast' },
  },
  tome_fireball: {
    name: 'Tome of Fireball',
    type: 'projectile',
    fireMode: 'projectile',
    damage: 31,
    damageType: 'fire',
    fireRate: 1.6,
    recoil: 0.09,
    magazineSize: -1,
    reserveAmmoCap: -1,
    initialReserveAmmo: -1,
    autoReload: false,
    projectile: { speed: 23, lifetime: 3.0, radius: 0.16, splashRadius: 1.6, splashDamage: 17, gravityScale: 0.04 },
    inventorySlot: 1,
    animation: { equipClip: 'staff_equip', fireClip: 'staff_cast' },
  },
  tome_hallucinogenic_spore: {
    name: 'Tome of Hallucinogenic Spore',
    type: 'projectile',
    fireMode: 'projectile',
    damage: 32,
    damageType: 'poison',
    fireRate: 1.65,
    recoil: 0.09,
    magazineSize: -1,
    reserveAmmoCap: -1,
    initialReserveAmmo: -1,
    autoReload: false,
    projectile: { speed: 24, lifetime: 3.0, radius: 0.16, splashRadius: 1.6, splashDamage: 18, gravityScale: 0.04 },
    inventorySlot: 1,
    animation: { equipClip: 'staff_equip', fireClip: 'staff_cast' },
  },
  tome_herd_rodeo: {
    name: 'Tome of Herd Rodeo',
    type: 'projectile',
    fireMode: 'projectile',
    damage: 23,
    damageType: 'generic',
    fireRate: 1.28,
    recoil: 0.09,
    magazineSize: -1,
    reserveAmmoCap: -1,
    initialReserveAmmo: -1,
    autoReload: false,
    projectile: { speed: 19, lifetime: 3.0, radius: 0.16, splashRadius: 1.6, splashDamage: 13, gravityScale: 0.04 },
    inventorySlot: 1,
    animation: { equipClip: 'staff_equip', fireClip: 'staff_cast' },
  },
  tome_illusionist: {
    name: 'Tome of Illusionist',
    type: 'projectile',
    fireMode: 'projectile',
    damage: 30,
    damageType: 'generic',
    fireRate: 1.59,
    recoil: 0.09,
    magazineSize: -1,
    reserveAmmoCap: -1,
    initialReserveAmmo: -1,
    autoReload: false,
    projectile: { speed: 23, lifetime: 3.0, radius: 0.16, splashRadius: 1.6, splashDamage: 17, gravityScale: 0.04 },
    inventorySlot: 1,
    animation: { equipClip: 'staff_equip', fireClip: 'staff_cast' },
  },
  tome_it_follows: {
    name: 'Tome of It Follows',
    type: 'projectile',
    fireMode: 'projectile',
    damage: 29,
    damageType: 'generic',
    fireRate: 1.55,
    recoil: 0.09,
    magazineSize: -1,
    reserveAmmoCap: -1,
    initialReserveAmmo: -1,
    autoReload: false,
    projectile: { speed: 22, lifetime: 3.0, radius: 0.16, splashRadius: 1.6, splashDamage: 16, gravityScale: 0.04 },
    inventorySlot: 1,
    animation: { equipClip: 'staff_equip', fireClip: 'staff_cast' },
  },
  tome_mirrored_dimension: {
    name: 'Tome of Mirrored Dimension',
    type: 'projectile',
    fireMode: 'projectile',
    damage: 25,
    damageType: 'generic',
    fireRate: 1.38,
    recoil: 0.09,
    magazineSize: -1,
    reserveAmmoCap: -1,
    initialReserveAmmo: -1,
    autoReload: false,
    projectile: { speed: 20, lifetime: 3.0, radius: 0.16, splashRadius: 1.6, splashDamage: 14, gravityScale: 0.04 },
    inventorySlot: 1,
    animation: { equipClip: 'staff_equip', fireClip: 'staff_cast' },
  },
  tome_necromancer: {
    name: 'Tome of Necromancer',
    type: 'projectile',
    fireMode: 'projectile',
    damage: 20,
    damageType: 'generic',
    fireRate: 1.16,
    recoil: 0.09,
    magazineSize: -1,
    reserveAmmoCap: -1,
    initialReserveAmmo: -1,
    autoReload: false,
    projectile: { speed: 17, lifetime: 3.0, radius: 0.16, splashRadius: 1.6, splashDamage: 11, gravityScale: 0.04 },
    inventorySlot: 1,
    animation: { equipClip: 'staff_equip', fireClip: 'staff_cast' },
  },
  tome_paladin: {
    name: 'Tome of Paladin',
    type: 'projectile',
    fireMode: 'projectile',
    damage: 27,
    damageType: 'generic',
    fireRate: 1.47,
    recoil: 0.09,
    magazineSize: -1,
    reserveAmmoCap: -1,
    initialReserveAmmo: -1,
    autoReload: false,
    projectile: { speed: 21, lifetime: 3.0, radius: 0.16, splashRadius: 1.6, splashDamage: 15, gravityScale: 0.04 },
    inventorySlot: 1,
    animation: { equipClip: 'staff_equip', fireClip: 'staff_cast' },
  },
  tome_ragdoll_slip: {
    name: 'Tome of Ragdoll Slip',
    type: 'projectile',
    fireMode: 'projectile',
    damage: 21,
    damageType: 'generic',
    fireRate: 1.2,
    recoil: 0.09,
    magazineSize: -1,
    reserveAmmoCap: -1,
    initialReserveAmmo: -1,
    autoReload: false,
    projectile: { speed: 18, lifetime: 3.0, radius: 0.16, splashRadius: 1.6, splashDamage: 12, gravityScale: 0.04 },
    inventorySlot: 1,
    animation: { equipClip: 'staff_equip', fireClip: 'staff_cast' },
  },
  tome_soul_tether: {
    name: 'Tome of Soul Tether',
    type: 'projectile',
    fireMode: 'projectile',
    damage: 21,
    damageType: 'generic',
    fireRate: 1.19,
    recoil: 0.09,
    magazineSize: -1,
    reserveAmmoCap: -1,
    initialReserveAmmo: -1,
    autoReload: false,
    projectile: { speed: 18, lifetime: 3.0, radius: 0.16, splashRadius: 1.6, splashDamage: 12, gravityScale: 0.04 },
    inventorySlot: 1,
    animation: { equipClip: 'staff_equip', fireClip: 'staff_cast' },
  },
  tome_storm_loop: {
    name: 'Tome of Storm Loop',
    type: 'projectile',
    fireMode: 'projectile',
    damage: 26,
    damageType: 'generic',
    fireRate: 1.42,
    recoil: 0.09,
    magazineSize: -1,
    reserveAmmoCap: -1,
    initialReserveAmmo: -1,
    autoReload: false,
    projectile: { speed: 21, lifetime: 3.0, radius: 0.16, splashRadius: 1.6, splashDamage: 14, gravityScale: 0.04 },
    inventorySlot: 1,
    animation: { equipClip: 'staff_equip', fireClip: 'staff_cast' },
  },
  tome_technomancer: {
    name: 'Tome of Technomancer',
    type: 'projectile',
    fireMode: 'projectile',
    damage: 24,
    damageType: 'generic',
    fireRate: 1.34,
    recoil: 0.09,
    magazineSize: -1,
    reserveAmmoCap: -1,
    initialReserveAmmo: -1,
    autoReload: false,
    projectile: { speed: 20, lifetime: 3.0, radius: 0.16, splashRadius: 1.6, splashDamage: 13, gravityScale: 0.04 },
    inventorySlot: 1,
    animation: { equipClip: 'staff_equip', fireClip: 'staff_cast' },
  },
  tome_voodoo_radio: {
    name: 'Tome of Voodoo Radio',
    type: 'projectile',
    fireMode: 'projectile',
    damage: 30,
    damageType: 'generic',
    fireRate: 1.59,
    recoil: 0.09,
    magazineSize: -1,
    reserveAmmoCap: -1,
    initialReserveAmmo: -1,
    autoReload: false,
    projectile: { speed: 23, lifetime: 3.0, radius: 0.16, splashRadius: 1.6, splashDamage: 17, gravityScale: 0.04 },
    inventorySlot: 1,
    animation: { equipClip: 'staff_equip', fireClip: 'staff_cast' },
  },

};

/**
 * AP-1: the physical damage CLASS of every physical weapon.
 *
 * ONE table, not a `physical` literal copied onto each preset. The split is
 * DERIVED from this table and the preset's own `damage`, so the two cannot
 * drift: a preset whose class is listed here always carries a split whose
 * total equals `damage` (one non-zero class), which is the server/client
 * parity invariant `damage === physicalTotal(physical)`.
 *
 * A weapon that is NOT listed here stays on the legacy scalar path. That is
 * deliberate for elemental delivery (fire / poison / explosion): a fireball
 * has no blunt/pierce/slash class, and pretending it does would let a plate
 * that stops a stab stop a spell.
 */
export const WEAPON_PHYSICAL_CLASS: Readonly<Record<string, keyof PhysicalDamageSplit>> = {
  // ── Sidearms & long guns (pierce) ────────────────────────────────────────
  pistol: 'pierce',
  shotgun: 'pierce',
  smg: 'pierce',
  rifle: 'pierce',
  burstRifle: 'pierce',
  revolver: 'pierce',
  machinePistol: 'pierce',
  repeater: 'pierce',
  marksmanRifle: 'pierce',
  scatterGun: 'pierce',
  autoShotgun: 'pierce',
  nailgun: 'pierce',
  duelingPistol: 'pierce',

  // ── Bows & crossbows (pierce) ────────────────────────────────────────────
  jungleCrossbow: 'pierce',
  quetzalBow: 'pierce',
  wayfarer_reis: 'pierce',
  longbow: 'pierce',
  recurveBow: 'pierce',

  // ── Piercing melee (pierce) ──────────────────────────────────────────────
  dagger: 'pierce',
  karambit: 'pierce',
  knife: 'pierce',
  merchant_dagger: 'pierce',

  // ── Blades (slash) ───────────────────────────────────────────────────────
  macuahuitl: 'slash',
  shortsword: 'slash',
  longsword: 'slash',
  shortswordDawn: 'slash',
  bastardSword: 'slash',
  runicAxe: 'slash',
  glaive: 'slash',
  warScythe: 'slash',
  halberdEclipse: 'slash',
  cenoteScythe: 'slash',
  sunDiscGlaive: 'slash',
  crownsword: 'slash',

  // ── Blunt (blunt) ────────────────────────────────────────────────────────
  club: 'blunt',
  stoneHammer: 'blunt',
  warHammer: 'blunt',
  boneCudgel: 'blunt',
  soulLanternMace: 'blunt',
  titan_breaker: 'blunt',
};

/**
 * Derive the physical packet for one preset.
 *
 * The class is looked up by key; an unlisted key returns the definition
 * untouched so the scalar path is preserved. The single non-zero class is set
 * to the preset's `damage`, which is what makes the split total equal the
 * scalar number the server sends.
 */
function withPhysicalSplit(key: string, definition: WeaponDefinition): WeaponDefinition {
  const damageClass = WEAPON_PHYSICAL_CLASS[key];
  if (!damageClass) return definition;
  const physical: PhysicalDamageSplit = { blunt: 0, pierce: 0, slash: 0 };
  physical[damageClass] = definition.damage;
  return { ...definition, physical };
}

const DERIVED_WEAPON_PRESETS: Record<string, WeaponDefinition> = {};
for (const [key, definition] of Object.entries(BASE_WEAPON_PRESETS)) {
  DERIVED_WEAPON_PRESETS[key] = withPhysicalSplit(key, definition);
}

export const WEAPON_PRESETS: Readonly<Record<string, WeaponDefinition>> = DERIVED_WEAPON_PRESETS;

const DEFAULT_WEAPON_ID = 'pistol';

/**
 * Inventory item ids that do not match their preset key.
 *
 * The grid inventory names every weapon `weapon_<id>`, and two legacy catalog
 * entries carry an id that is not a preset key. Without a mapping the item
 * reaches the toolbar but never registers as a weapon, so it cannot be fired
 * and cannot be smithed — and the failure is silent, because "unknown item" is
 * a normal return value everywhere on this path.
 */
const COMBAT_ITEM_ID_ALIASES: Readonly<Record<string, string>> = {
  // The catalog calls the assault rifle 'rifle_ar'; the preset is 'rifle'.
  rifle_ar: 'rifle',
  // Legacy melee id with no preset. Both resolve to the same ritual blade the
  // view model already renders.
  knife: 'macuahuitl',

  // The frontier drop table's bow, aliased to the longbow. `weapon_bow` is the
  // id the tables emit and the catalog carries; `quetzalBow` is the weapon that
  // actually exists � a model, a hold-to-draw, an arrow. Without this line the
  // drop registered nothing: `giveWeapon('bow')` found no definition, the
  // toolbar resolved the id to null, and the player picked up a bag row that
  // could not fire, could not draw and held no model. Two writers of one
  // vocabulary, and the failure at every layer was "unknown item", which is a
  // normal return value.
  //
  // Resolves to a preset BEFORE this table is consulted, so a real `bow` preset
  // retires this line by simply existing.
  bow: 'quetzalBow',

  // The frontier drop table's scimitar, same situation: a catalog id with no
  // preset, aliased to the sword the view model already renders. A scimitar
  // with its own model and its own feel row is the art lane's call � until
  // then the honest options are a curved sword that works or a curved sword
  // that can never be swung, and the drop table already made its choice about
  // which one players should meet.
  scimitar: 'longsword',
};
/**
 * Resolves an inventory item id to a `WEAPON_PRESETS` key, or null.
 *
 * Accepts both the grid form (`weapon_rifle_ar`) and a bare key, because the
 * toolbar carries the former and several call sites carry the latter.
 */
export function resolveCombatWeaponKey(itemId: string | null | undefined): string | null {
  if (!itemId) return null;
  if (itemId === 'debug_fireball') return itemId;
  if (WEAPON_PRESETS[itemId]) return itemId;
  // Spell tomes: resolve to their own preset if present, else fall back to the
  // debug_fireball spell preset so combat/toolbar/presentation systems recognize
  // dropped tomes as castable spell weapons.
  if (itemId.startsWith('tome_')) {
    return WEAPON_PRESETS[itemId] ? itemId : 'debug_fireball';
  }
  if (!itemId.startsWith('weapon_')) return null;
  const bare = itemId.replace(/^weapon_/, '');
  return WEAPON_PRESETS[bare] ? bare : (COMBAT_ITEM_ID_ALIASES[bare] ?? null);
}

export function getWeaponDefinition(weaponId: string): WeaponDefinition {
  return WEAPON_PRESETS[weaponId] ?? WEAPON_PRESETS[DEFAULT_WEAPON_ID];
}

export function sanitizeWeaponId(value: unknown, fallback: string): string {
  const weaponId = typeof value === 'string' && value.trim() ? value.trim() : fallback;
  return WEAPON_PRESETS[weaponId] ? weaponId : fallback;
}

/**
 * How far a weapon can actually reach, in metres.
 *
 * ONE definition of reach, because two places need it and they disagreed: the
 * loadout builder (to decide what a player spawns holding) and
 * `getAuthoritativeWeaponRule` (to tell the server how far a shot counts).
 *
 * A PROJECTILE weapon has no `range` field — its reach is however far the
 * projectile travels before it expires, which is `speed * lifetime`. The staff
 * is 13 m/s for 3.4 s, so 44.2 m. It used to report `0`, which made a
 * spellcaster's authoritative weapon range ZERO: any server-side range test
 * treated the Spirit-Swarm Staff as a melee weapon.
 *
 * `lifetime` is the right term and not some invented `maxTravel`, because a
 * projectile running out of life is the only thing that stops it — gravity and
 * wall hits only stop it sooner. So this is an UPPER BOUND on reach, which is
 * the conservative direction for a range test.
 */
export function resolveWeaponReach(definition: WeaponDefinition): number {
  if (typeof definition.range === 'number' && definition.range > 0) return definition.range;
  const projectile = definition.projectile;
  if (projectile) return projectile.speed * projectile.lifetime;
  return 0;
}

/**
 * Reach beyond which a weapon cannot engage a target standing on open ground.
 *
 * Named, because it is the exact number that made a frontier player spawn
 * holding a 3.0 m blade and be unable to answer a zombie at 10 m. Hard-coding
 * "3" at the call sites is how that got out of hand in the first place.
 */
export const MELEE_REACH_METERS = 3.0;

/**
 * Can this weapon engage something further than melee range?
 *
 * A question about REACH and not about `damageType` or `fireMode`, because
 * those describe the damage, not the geometry. Both a rifle and a thrown
 * explosive are `damageType: 'bullet'`-adjacent nonsense, and a
 * `fireMode` check would have called the Arc Projector melee.
 */
export function isRangedWeapon(weaponId: string): boolean {
  const definition = WEAPON_PRESETS[weaponId];
  if (!definition) return false;
  return resolveWeaponReach(definition) > MELEE_REACH_METERS;
}

export function getAuthoritativeWeaponRule(weaponId: string): AuthoritativeWeaponRule {
  const definition = getWeaponDefinition(weaponId);
  const pellets = Math.max(1, definition.pellets ?? 1);
  return {
    fireRate: definition.fireRate,
    reloadTime: definition.reloadTime ?? 0,
    magazineSize: definition.magazineSize ?? -1,
    reserveAmmo: definition.initialReserveAmmo ?? definition.reserveAmmoCap ?? -1,
    damage: definition.damage * pellets,
    damageType: definition.damageType ?? 'generic',
    range: resolveWeaponReach(definition),
    projectileSpeed: definition.projectile?.speed ?? null,
    projectileLifetime: definition.projectile?.lifetime ?? null,
    // `exactOptionalPropertyTypes` treats an explicit `undefined` as a value;
    // this field is optional. Omit it when the weapon has no split.
    ...(definition.physical ? { physical: definition.physical } : {}),
  };
}

import type { AbilityTemplate } from '../CombatTypes';

export const ABILITIES: AbilityTemplate[] = [

  // ── Shoot Pistol ──────────────────────────────────────────────────────────
  {
    id:         'ability_shoot_pistol',
    label:      'Shoot Pistol',
    delivery:   'Hitscan',
    damage:     50,
    damageType: 'Physical',
    cost:       1,
    costType:   'Ammo',
    cooldown:   0.4,
    hitscan: { range: 90, spread: 0.01, pellets: 1 },
    animClip:    'pistol_fire',
    iconKey:     'icon_pistol',
    description: 'A quick accurate shot.',
  },

  // ── Shoot Shotgun ─────────────────────────────────────────────────────────
  {
    id:         'ability_shoot_shotgun',
    label:      'Shoot Shotgun',
    delivery:   'Hitscan',
    damage:     14,
    damageType: 'Physical',
    cost:       1,
    costType:   'Ammo',
    cooldown:   1.05,
    hitscan: { range: 34, spread: 0.09, pellets: 8 },
    animClip:    'shotgun_fire',
    iconKey:     'icon_shotgun',
    description: '8 pellets in a wide cone.',
  },

  // ── Launch Grenade ────────────────────────────────────────────────────────
  {
    id:         'ability_launch_grenade',
    label:      'Launch Grenade',
    delivery:   'Projectile',
    damage:     85,
    damageType: 'Explosion',
    cost:       1,
    costType:   'Ammo',
    cooldown:   1.33,
    projectile: {
      speed:        18,
      lifetime:     3.5,
      radius:       0.18,
      splashRadius: 4.5,
      splashDamage: 85,
      gravityScale: 0.55,
      assetKey:     'model_barrel_rust',
    },
    animClip:    'grenade_fire',
    onHitEffectIds: ['status_burning'],
    iconKey:     'icon_grenade',
    description: 'Arcing explosive with fire DoT on blast.',
  },

  // ── Flare Shot ────────────────────────────────────────────────────────────
  {
    id:         'ability_flare_shot',
    label:      'Flare Shot',
    delivery:   'Projectile',
    damage:     40,
    damageType: 'Fire',
    cost:       1,
    costType:   'Ammo',
    cooldown:   1.0,
    projectile: {
      speed:       22,
      lifetime:    2.6,
      radius:      0.12,
      gravityScale:0.1,
      assetKey:    'model_hanging_light',
    },
    onHitEffectIds: ['status_burning'],
    animClip:    'flare_fire',
    iconKey:     'icon_flare',
    description: 'Sets targets on fire.',
  },

  // ── Arcane Burst (AoE) ────────────────────────────────────────────────────
  {
    id:         'ability_arcane_burst',
    label:      'Arcane Burst',
    delivery:   'AoE',
    damage:     60,
    damageType: 'Arcane',
    cost:       35,
    costType:   'Mana',
    cooldown:   5,
    aoe: { radius: 6, duration: 0, falloff: 'linear' },
    onHitEffectIds: ['status_rooted'],
    animClip:   'tome_cast',
    iconKey:    'icon_arcane',
    description: 'Instant arcane explosion that roots all nearby enemies.',
  },

  // ── Summon Skeleton ───────────────────────────────────────────────────────
  {
    id:         'ability_summon_skeleton',
    label:      'Summon Skeleton',
    delivery:   'Summon',
    damage:     0,
    damageType: 'Physical',
    cost:       40,
    costType:   'Mana',
    cooldown:   8,
    summon: {
      assetKey:     'model_skeleton',
      maxCount:     3,
      lifetime:     60,
      maxHealth:    80,
      damagePerHit: 12,
      attackRange:  2,
      moveSpeed:    3.5,
    },
    animClip:    'tome_summon',
    iconKey:     'icon_skull',
    description: 'Raises an undead skeleton warrior (max 3 active).',
  },

  // ── Assault Rifle (fast hitscan) ──────────────────────────────────────────
  {
    id:         'ability_assault_rifle',
    label:      'Assault Rifle',
    delivery:   'Hitscan',
    damage:     18,
    damageType: 'Physical',
    cost:       1,
    costType:   'Ammo',
    cooldown:   0.12,
    hitscan: { range: 70, spread: 0.03, pellets: 1 },
    animClip:    'rifle_fire',
    iconKey:     'icon_rifle',
    description: 'High-rate automatic fire.',
  },

  // ── Repeater SMG (Aurelia Frontier) ────────────────────────────────────────
  // The GAS-side binding for `WEAPON_PRESETS.smg`, and deliberately NOT the
  // source of the shot. Under the hybrid model the authoritative ballistics —
  // cadence, spread, ammo, the held trigger — are resolved by `WeaponSystem`
  // from the preset; this ability exists so the GAS layer has a bound ability
  // that can carry status tags and bonuses, exactly as every other weapon item
  // does.
  //
  // The numbers mirror the preset so a tooltip never contradicts the gun in the
  // player's hand. If they ever diverge, THE PRESET IS RIGHT and this block is
  // the bug — `WEAPON_PRESETS.smg` is the single source, and this is a copy of
  // it that exists only to satisfy the ability binding.
  {
    id:         'ability_shoot_smg',
    label:      'Repeater SMG',
    delivery:   'Hitscan',
    damage:     17,
    damageType: 'Physical',
    cost:       1,
    costType:   'Ammo',
    // 1 / 11, the preset's fireRate. Authored as the reciprocal rather than
    // copied as a number so the two cannot drift by a rounding step.
    cooldown:   1 / 11,
    hitscan: { range: 70, spread: 0.018, pellets: 1 },
    animClip:   'smg_fire',
    iconKey:    'icon_smg',
    description: 'Full automatic fire for as long as the trigger is held.',
  },

  // ── Sniper Shot (high-damage, slow, long-range) ───────────────────────────
  {
    id:         'ability_sniper_shot',
    label:      'Sniper Shot',
    delivery:   'Hitscan',
    damage:     140,
    damageType: 'Physical',
    cost:       1,
    costType:   'Ammo',
    cooldown:   2.5,
    hitscan: { range: 300, spread: 0.002, pellets: 1 },
    onHitEffectIds: ['status_exhausted'],
    animClip:    'sniper_fire',
    iconKey:     'icon_sniper',
    description: 'Precision shot that exhausts the target.',
  },

  // ── Lightning Chain (hitscan arc, bounces 3 targets) ─────────────────────
  {
    id:         'ability_lightning_chain',
    label:      'Lightning Chain',
    delivery:   'Hitscan',
    damage:     45,
    damageType: 'Lightning',
    cost:       30,
    costType:   'Mana',
    cooldown:   3.5,
    hitscan: { range: 18, spread: 0, pellets: 1 },
    onHitEffectIds: ['status_electrocuted'],
    animClip:   'tome_cast',
    iconKey:    'icon_lightning',
    description: 'Arc of lightning that stuns on impact.',
  },

  // ── Charged Bolt (Aurelia Frontier: Lightning-enchanted elite retaliation) ──
  // A dedicated PROJECTILE rather than reusing `ability_lightning_chain`:
  // that template is Hitscan with an 18 m range and a 3.5 s cooldown, so a
  // 3-bolt volley would have two of its three bolts rejected by the shared
  // cooldown. A projectile with a 0.2 s cooldown and 0 cost can be fired three
  // times in one frame. It also inherits the 20 m travel cap automatically,
  // because that cap lives in AbilitySystem's projectile loop, not here.
  {
    id:                'ability_charged_bolt',
    label:             'Charged Bolt',
    delivery:          'Projectile',
    damage:            14,
    damageType:        'Lightning',
    cost:              0,
    costType:          'Mana',
    cooldown:          0.2,
    projectile: {
      speed:        34,
      lifetime:     1.0,
      radius:       0.14,
      splashRadius: 0,
      splashDamage: 0,
      gravityScale: 0,
    },
    onHitEffectIds: ['status_electrocuted'],
    projectileFeedback: {
      flySound:   { key: 'tome_cast_arcane', volume: 0.08, toneHz: 480, waveform: 'triangle', maxDist: 24 },
      impactSound: { key: 'tome_impact_arcane', volume: 0.18, toneHz: 210, toneDurationMs: 220, waveform: 'sawtooth', maxDist: 28 },
    },
    animClip:        'tome_cast',
    iconKey:         'icon_lightning',
    description:     'A crackling bolt. Cheap enough to fire in a volley.',
  },

  // ═══════════════════════════════════════════════════════════════════════════
  // THE TEN — abilities that exercise the `motion` axis
  // ═══════════════════════════════════════════════════════════════════════════
  //
  // The first three are the mechanics that motivated `ProjectileConfig.motion`
  // in the first place: orbiting wards, an anchored turret, and semi-homing
  // missiles. Every ability below them is expressible with the same three
  // fields, which is the point — a content author should not have to know which
  // of the four delivery types a thing is in order to make it curve.
  //
  // ALL TEN ARE ITEM-GRANTED (see the `grantedAbilities` entries further down).
  // They are not bound to the player directly, so each carries no
  // `sourceItemId` here: that id is stamped on at grant time by
  // `AbilitySystem.grantItemAbilities`, because a template that hard-coded it
  // would make one ability look identical from two different items and would
  // break the moment the same template were granted twice.

  // ── 1. Orbital Wards (A): three spheres circling their owner ──────────────
  //
  // `motion: 'orbit'` plus `maxHits: 0`. Together those two are the whole
  // ability: the position is recomputed from the owner's every frame, and
  // contact never expires the projectile — so this is not "a projectile that
  // hits things" but "a thing that is in the way and hurts", which is exactly
  // the difference the user described.
  //
  // The three wards share every number and differ only in `orbitPhaseDeg`,
  // which is the trick that makes a ring instead of a stack: same radius, same
  // speed, three starting angles 120° apart. `burstCount` is not used here —
  // a burst staggers its shots into a LINE over time, and what is wanted is
  // three simultaneous ring positions, so the ability spawns them as a radial
  // burst of zero interval with a per-shot phase.
  {
    id:         'ability_orbital_wards',
    label:      'Orbital Wards',
    delivery:   'Projectile',
    damage:     9,
    damageType: 'Arcane',
    cost:       30,
    costType:   'Mana',
    cooldown:   12,
    projectile: {
      motion:             'orbit',
      speed:              0,
      lifetime:           18,
      radius:             0.45,
      splashRadius:       0,
      splashDamage:       0,
      gravityScale:       0,
      orbitRadius:        1.7,
      orbitSpeedDegPerSec: 115,
      // Hip height, not chest: a ward at chest height passes through the
      // player's own aim line and the melee cone, and reads as clipping.
      orbitHeight:        0.9,
      // Unbounded contact. Without this the ward dies on the first enemy it
      // touches, which is the single most likely way to author this wrong.
      maxHits:            0,
      burstCount:         3,
      burstPattern:       'radial',
    },
    onHitEffectIds: ['status_slowed'],
    // NO impact burst and NO light, and that is load-bearing rather than an
    // omission. The ward has `maxHits: 0`, so it can contact something on every
    // frame it overlaps — a flash and a point light per contact frame would
    // strobe for as long as the player stood inside the ring. The running
    // projectile IS the feedback here, and a light attached to three things that
    // circle you is a light that changes colour three times a second.
    visual: {
      impactLight: 0,
      castSize: 0.3,
      castLifetime: 0.12,
      projectileColor: 0xffd873,
      projectileEmissive: 0xff9a35,
      projectileVisualSize: 0.34,
    },
    animClip:   'tome_cast',
    iconKey:    'icon_arcane',
    description: 'Three wards orbit you and burn anything that touches them.',
  },

  // ── 2. Aether Turret (B): a sphere hovering 45° up and ahead ──────────────
  //
  // `motion: 'anchor'` for the drone, `emit*` for the barrage. The drone
  // itself deals NO damage — its whole job is to exist in one place and fire.
  //
  // `emitDirection: { y: -1 }` is the authored case: straight down. The drone
  // hovers above and slightly ahead of the player and rains shards, which is
  // the mechanic as described and is why `emit` exists instead of a summon with
  // AI — a summon would need a whole second system, and there is a dead
  // `summonAI` component in this codebase that has never had a reader.
  {
    id:         'ability_aether_turret',
    label:      'Aether Turret',
    delivery:   'Projectile',
    // Zero, and that is load-bearing: a drone whose own contact damage competes
    // with the barrage it is dropping makes both unreadable.
    damage:     0,
    damageType: 'Arcane',
    cost:       40,
    costType:   'Mana',
    cooldown:   16,
    projectile: {
      motion:                 'anchor',
      speed:                  0,
      lifetime:               9,
      // Small on purpose: the drone is a light, not a hitter, and a large
      // contact radius would make it shove enemies around by existing.
      radius:                 0.28,
      splashRadius:           0,
      splashDamage:           0,
      gravityScale:           0,
      // Up and to the right, in the caster's local frame. The 45° is the
      // horizontal/vertical split: 1.6 up, 1.6 forward.
      anchorOffset:           { x: 1.6, y: 1.6, z: 0 },
      anchorFollowsFacing:    true,
      maxHits:                1,
      emitAbilityId:          'ability_turret_shard',
      emitIntervalSec:        0.22,
      emitMaxCount:           40,
      emitDirection:          { x: 0, y: -1, z: 0 },
    },
    animClip:   'tome_cast',
    iconKey:    'icon_arcane',
    description: 'A hovering drone that rains shards straight down.',
  },

  // ── The drone's payload. A separate ability, not a hidden parameter. ──────
  //
  // It has its own damage, its own type and its own hit effect, so the drone
  // and the thing it drops can be balanced, and read, independently. It is also
  // a normal projectile with NO motion, so it falls in a straight line and
  // expires on the environment — which is what a dropped shard should do.
  {
    id:         'ability_turret_shard',
    label:      'Aether Shard',
    delivery:   'Projectile',
    damage:     14,
    damageType: 'Arcane',
    cost:       0,
    costType:   'Mana',
    // 0.2 so a drone that drops 40 shards over 9 s does not self-throttle. The
    // cooldown belongs to the DRONE's 16 s, not to the shard it emits.
    cooldown:   0.2,
    projectile: {
      motion:        'linear',
      speed:         17,
      lifetime:      1.6,
      radius:        0.11,
      splashRadius:  0.55,
      splashDamage:  7,
      gravityScale:  0.35,
    },
    onHitEffectIds: ['status_shocked'],
    animClip:   'tome_cast',
    iconKey:    'icon_arcane',
    description: 'A shard dropped by the Aether Turret.',
  },

  // ── 3. Seeking Missiles (C): semi-homing, beatable by sidestepping ───────
  //
  // `motion: 'homing'` with a TURN RATE, and the turn rate is the entire
  // mechanic. An unconstrained missile re-aims exactly at its target every
  // frame and is a hitscan with a flight time: nothing a player does can
  // outrun it. 210°/s is slow enough that a target crossing perpendicular to
  // the missile escapes — which is the skill expression the ability exists to
  // offer, and the reason `turnRateDegPerSec` is bounded rather than free.
  {
    id:         'ability_seeking_missiles',
    label:      'Seeking Missiles',
    delivery:   'Projectile',
    damage:     21,
    damageType: 'Fire',
    cost:       35,
    costType:   'Mana',
    cooldown:   9,
    projectile: {
      motion:                'homing',
      speed:                 13,
      lifetime:              3.2,
      radius:                0.16,
      splashRadius:          0.7,
      splashDamage:          10,
      gravityScale:          0,
      turnRateDegPerSec:     210,
      homingSearchRadius:    15,
      // A missile that vanishes the instant its target dies looks like a bug.
      // 1.2 s of coasting lets missiles already in the air still land.
      homingLoseTargetSeconds: 1.2,
      // Five missiles off one cast. `radial` opens them into a 360° ring, so
      // they converge on whatever is nearest rather than all flying up the
      // middle in a stack.
      burstCount:            5,
      burstPattern:          'radial',
      burstIntervalSec:      0.09,
    },
    onHitEffectIds: ['status_burning'],
    animClip:   'tome_cast',
    iconKey:    'icon_fire',
    description: 'Five missiles that curve toward the nearest enemy.',
  },

  // ── 4. Stormlance: a piercing bolt that keeps going through bodies ───────
  //
  // `maxHits: 3` is the only field that changes here. It is the cheapest way to
  // make a projectile feel different from a same-damage one, and it costs
  // nothing at runtime: the contact branch already existed, it just always
  // expired.
  {
    id:         'ability_stormlance',
    label:      'Stormlance',
    delivery:   'Projectile',
    damage:     26,
    damageType: 'Lightning',
    cost:       28,
    costType:   'Mana',
    cooldown:   5,
    projectile: {
      motion:       'linear',
      speed:        46,
      lifetime:     1.4,
      radius:       0.11,
      splashRadius: 0,
      splashDamage: 0,
      gravityScale: 0,
      // Three, and NOT unbounded: an infinite one would be a hitscan that
      // happens to move, and the damage would be meaningless against a crowd.
      maxHits:      3,
    },
    onHitEffectIds: ['status_electrocuted'],
    animClip:   'tome_cast',
    iconKey:    'icon_lightning',
    description: 'A bolt that punches through three enemies.',
  },

  // ── 5. Cinder Vortex: a persistent ring under the player ────────────────
  //
  // A ticking AoE rather than a projectile: it is a FIELD, and modelling it as
  // one is what keeps the damage code from being reimplemented per ability. The
  // `targetLayers` gap noted elsewhere in this codebase (every AoE query is
  // hard-wired to `['enemy','player']`) applies here too, so a player standing
  // in their own vortex takes the same ticks as everyone else.
  {
    id:         'ability_cinder_vortex',
    label:      'Cinder Vortex',
    delivery:   'AoE',
    damage:     8,
    damageType: 'Fire',
    cost:       35,
    costType:   'Mana',
    cooldown:   14,
    aoe: {
      radius:       4.2,
      duration:     7,
      tickInterval: 0.5,
      falloff:      'linear',
    },
    onHitEffectIds: ['status_burning'],
    animClip:   'tome_cast',
    iconKey:    'icon_fire',
    description: 'A burning field that follows nothing and hurts everything.',
  },

  // ── 6. Frostbound Aura: two counter-rotating ice rings ──────────────────
  //
  // The same ward as (1) with a NEGATIVE orbit speed and half the radius. Two
  // abilities that differ only in sign and magnitude is the clearest statement
  // that `motion` is a real parameter and not a hard-coded special case.
  {
    id:         'ability_frostbound_aura',
    label:      'Frostbound Aura',
    delivery:   'Projectile',
    damage:     5,
    damageType: 'Ice',
    cost:       30,
    costType:   'Mana',
    cooldown:   15,
    projectile: {
      motion:              'orbit',
      speed:               0,
      lifetime:            14,
      radius:              0.3,
      splashRadius:        0,
      splashDamage:        0,
      gravityScale:        0,
      orbitRadius:         0.95,
      // Negative: the counter-rotation. Two of these read as a gyroscope, and
      // the inner ring is what the player actually has to walk out of.
      orbitSpeedDegPerSec: -190,
      orbitHeight:         0.45,
      maxHits:             0,
      burstCount:          2,
      burstPattern:        'radial',
    },
    onHitEffectIds: ['status_chilled'],
    animClip:   'tome_cast',
    iconKey:    'icon_ice',
    description: 'Twin ice rings that chill on contact.',
  },

  // ── 7. Chain Scythe: a wide, slow, ground-hugging spread ────────────────
  //
  // `burstPattern: 'spread'` with a wide angle. Included to show the third
  // burst pattern against the other two: this is the one where the shots
  // diverge from the aim line and stay in a cone.
  {
    id:         'ability_chain_scythe',
    label:      'Chain Scythe',
    delivery:   'Projectile',
    damage:     17,
    damageType: 'Physical',
    cost:       25,
    costType:   'Mana',
    cooldown:   4,
    projectile: {
      motion:          'linear',
      speed:           24,
      lifetime:        0.9,
      radius:          0.13,
      splashRadius:    0,
      splashDamage:    0,
      gravityScale:    0,
      burstCount:      7,
      burstPattern:    'spread',
      // 55° total, symmetric. Narrow enough that the outer two still miss a
      // single point-blank target, which is what makes standing close a
      // mistake rather than a free answer.
      burstSpreadDeg:  55,
    },
    onHitEffectIds: [],
    animClip:   'tome_cast',
    iconKey:    'icon_physical',
    description: 'A wide fan of seven blades.',
  },

  // ── 8. Warding Totem: a static anchor that does not follow the aim ───────
  //
  // `anchorFollowsFacing: false`, which is the DEFAULT and is here to make the
  // contrast explicit: this totem stays put in world space while the player
  // turns. An anchor that followed the aim would be dragged around the room by
  // mouse movement, and a "plant it and fight around it" ability has to be
  // plantable.
  //
  // Its own damage is 0 for the same reason the drone's is: it is a thing that
  // is there, and what it does is what it emits.
  {
    id:         'ability_warding_totem',
    label:      'Warding Totem',
    delivery:   'Projectile',
    damage:     0,
    damageType: 'Arcane',
    cost:       30,
    costType:   'Mana',
    cooldown:   18,
    projectile: {
      motion:              'anchor',
      speed:               0,
      lifetime:            12,
      radius:              0.5,
      splashRadius:        0,
      splashDamage:        0,
      gravityScale:        0,
      // Straight up, no lateral offset: this is the "drop it at my feet" totem.
      anchorOffset:        { x: 0, y: 0, z: 0 },
      anchorFollowsFacing: false,
      maxHits:             0,
      emitAbilityId:       'ability_totem_bolt',
      emitIntervalSec:     0.45,
      emitMaxCount:        26,
      // Fires at whatever is nearest, not in a fixed direction — so the totem
      // defends the player's back without the player having to aim it.
      emitDirection:       { x: 0, y: 0.15, z: -1 },
    },
    animClip:   'tome_cast',
    iconKey:    'icon_arcane',
    description: 'A planted totem that fires at whatever comes close.',
  },

  {
    id:         'ability_totem_bolt',
    label:      'Totem Bolt',
    delivery:   'Projectile',
    damage:     11,
    damageType: 'Arcane',
    cost:       0,
    costType:   'Mana',
    cooldown:   0.2,
    projectile: {
      motion:       'homing',
      speed:        16,
      lifetime:     2.2,
      radius:       0.1,
      splashRadius: 0,
      splashDamage: 0,
      gravityScale: 0,
      // A deliberately SLOW turn. A totem bolt that homes as sharply as a
      // seeking missile makes the missile ability redundant, and a stationary
      // emitter is supposed to be the easy, low-commitment option.
      turnRateDegPerSec:  95,
      homingSearchRadius: 11,
    },
    onHitEffectIds: ['status_slowed'],
    animClip:   'tome_cast',
    iconKey:    'icon_arcane',
    description: 'A slow homing bolt fired by the Warding Totem.',
  },

  // ── 9. Rupture Charge: a wide radial of fast, flat shards ───────────────
  //
  // A radial burst with NO homing and a very high turn-off. Included because
  // it is the control case for the set: same primitives, opposite tuning, and
  // it plays completely differently from (3) precisely because
  // `turnRateDegPerSec` is absent.
  {
    id:         'ability_rupture_charge',
    label:      'Rupture Charge',
    delivery:   'Projectile',
    damage:     13,
    damageType: 'Physical',
    cost:       22,
    costType:   'Mana',
    cooldown:   6,
    projectile: {
      motion:         'linear',
      speed:          31,
      lifetime:       0.75,
      radius:         0.1,
      splashRadius:   0,
      splashDamage:   0,
      gravityScale:   0,
      burstCount:     10,
      burstPattern:   'radial',
      // Flat, and therefore dodgeable by simply moving out of the plane of the
      // ring. It is the "get out of the way" answer to the homing missiles and
      // it has to exist for them to be a decision rather than a tax.
      maxHits:        1,
    },
    onHitEffectIds: ['status_bleeding'],
    animClip:   'tome_cast',
    iconKey:    'icon_physical',
    description: 'Ten flat shards in every direction. Sidestep the plane.',
  },

  // ── 10. Glacial Prison: a slow orb that chills hard and drifts ──────────
  //
  // A homing projectile with a very low turn rate and a very high `maxHits`,
  // so it homes sluggishly, latches, and then grinds through whatever it caught
  // itself with. It is the same four fields as (3) with three of them tuned to
  // the opposite end, which is the last proof that the motion axis is a
  // parameter and not three hard-coded behaviours with different names.
  {
    id:         'ability_glacial_prison',
    label:      'Glacial Prison',
    delivery:   'Projectile',
    damage:     7,
    damageType: 'Ice',
    cost:       38,
    costType:   'Mana',
    cooldown:   13,
    projectile: {
      motion:                'homing',
      speed:                 7,
      lifetime:              5.0,
      radius:                0.5,
      splashRadius:          0,
      splashDamage:          0,
      gravityScale:          0,
      // Half the rate of the missiles and a third of the speed, so it drifts
      // rather than chases.
      turnRateDegPerSec:     60,
      homingSearchRadius:    11,
      // 3 s of patience: it latches early and takes a long time to arrive.
      homingLoseTargetSeconds: 3.0,
      // Five, and the damage is sized for it: a single-target orb that hits for
      // the same as a missile would be strictly worse in every situation except
      // crowd density.
      maxHits:               5,
    },
    onHitEffectIds: ['status_chilled'],
    animClip:   'tome_cast',
    iconKey:    'icon_ice',
    description: 'A slow drifting orb that chills everything it grinds through.',
  },

  // ═══════════════════════════════════════════════════════════════════════════
  // CHARGED — held, aimed, released
  // ═══════════════════════════════════════════════════════════════════════════
  //
  // These are the only abilities in the game where the player holds the button.
  // The silhouette is the POINT: a ground marker that grows while you hold, and
  // a crater that grows with it. Nothing else in the roster looks like this, and
  // that is the reason `Charge` is a delivery type rather than a modifier.

  // ── The meteor. Hold to aim, release to drop it. ────────────────────────
  {
    id:         'ability_meteor',
    label:      'Meteor',
    delivery:   'Charge',
    damage:     55,
    damageType: 'Fire',
    cost:       45,
    costType:   'Mana',
    // 14 s: long enough that the meteor competes with the rest of the bar, short
    // enough that a panic press is a real option.
    cooldown:   14,
    charge: {
      // 2.2 s to full. That is a deliberate, uncomfortable commitment — you can
      // read a full room while holding it, and you cannot do it while being
      // hit. See `holdThroughDamage` below.
      maxSeconds:   2.2,
      // 0.25 rather than 0: a mis-click still lands a small crater and burns the
      // cooldown, which reads as "you were too early". At 0 it reads as a dead
      // button.
      minScale:     0.25,
      maxScale:     3.2,
      // The "kleine cast zeit". Long enough that the marker the player spent two
      // seconds placing is a real commitment rather than a confirmation dialog,
      // short enough that holding to full is not a punishment.
      releaseDelay: 0.35,
      // 0.4: you can still walk, slowly, and turn. Zero would be a channel and
      // zero would feel like the input stopped working.
      moveScale:    0.4,
      aimRange:     22,
      // GROUND, not entity: the marker is the contract. A meteor that slid onto
      // whatever wandered into the crater would be a different ability, and the
      // player who placed it deliberately in a doorway would be furious.
      targetMode:   'ground',
      radius:       3.0,
      // 1.0: the crater at full charge is TWICE the radius of the tap crater.
      // Radius is what sells the charge — damage alone makes it a bigger number,
      // an area makes it a different shape.
      radiusGrowth: 1.0,
      knockback:    9,
      // Interrupted by damage. This is the entire reason to hold briefly instead
      // of holding to full, and an ability with no such tension is just a
      // three-second wind-up.
      holdThroughDamage: false,
    },
    onHitEffectIds: ['status_burning'],
    reactions: [
      { kind: 'hazard', radius: 3.2, duration: 5, amount: 0.5, effectIds: ['status_burning'] },
    ],
    // A FULL override on size, because the charge mechanic makes this ability's
    // whole point proportional and a fixed burst would throw that away. The
    // marker grows with the charge and so does the explosion, which is the
    // feedback that makes "hold longer" legible rather than a number in a
    // tooltip.
    visual: {
      impactMesh: 'cylinder',
      impactSize: 3.2,
      impactLifetime: 0.45,
      impactLight: 18,
      castColor: 0xffaa55,
      castSize: 0.4,
      shake: 1,
    },
    animClip:   'tome_cast',
    iconKey:    'icon_fire',
    description: 'Hold to aim. The longer you hold, the bigger the crater.',
  },

  // ── The same shape, cold, and it does not roll anyone: a snared field. ──
  //
  // Included because it proves the charge is a PARAMETER rather than a delivery:
  // same `Charge`, same state machine, opposite in almost every field. A tap is
  // a tiny slow field, a full hold freezes a room.
  {
    id:         'ability_glacial_verdict',
    label:      'Glacial Verdict',
    delivery:   'Charge',
    damage:     24,
    damageType: 'Ice',
    cost:       38,
    costType:   'Mana',
    cooldown:   18,
    charge: {
      maxSeconds: 2.6,
      minScale:   0.3,
      // A NARROWER ceiling than the meteor's, and a slower ramp: this is a
      // precision answer and a tap should be almost nothing.
      maxScale:   2.6,
      releaseDelay: 0.5,
      moveScale:    0.3,
      aimRange:     16,
      targetMode:   'ground',
      radius:       2.2,
      radiusGrowth: 1.4,
      // NO knockback field at all. The absence is the design: the meteor throws
      // people out of it and this one holds them in.
      holdThroughDamage: true,
    },
    onHitEffectIds: ['status_chilled'],
    reactions: [
      { kind: 'knockback', amount: 0, lift: 0 },
    ],
    animClip:   'tome_cast',
    iconKey:    'icon_ice',
    description: 'Hold to condemn an area. Roots what stands in it.',
  },

  // ═══════════════════════════════════════════════════════════════════════════
  // BEAMS — strikes that descend
  // ═══════════════════════════════════════════════════════════════════════════

  // ── Lightning from the sky onto the aimed point. ────────────────────────
  //
  // `seekTarget` is FALSE and that is the important field: the beam lands exactly
  // where the player pointed, and standing in the marker is the counterplay. An
  // ability that relocated its own strike would have no readable marker at all,
  // and the standing column this spawns exists precisely so the player can see
  // where NOT to be.
  {
    id:         'ability_skyfall_strike',
    label:      'Skyfall Strike',
    delivery:   'Beam',
    damage:     48,
    damageType: 'Lightning',
    cost:       40,
    costType:   'Mana',
    cooldown:   9,
    beam: {
      fromHeight:   42,
      radius:       2.6,
      width:        0.5,
      lingerSeconds: 0.3,
      seekTarget:   false,
    },
onHitEffectIds: ['status_electrocuted'],
    reactions: [
      { kind: 'chain', count: 2, radius: 6, falloff: 0.6 },
      { kind: 'mark', effectIds: ['status_marked'] },
    ],
    // Oversized and glowing: this is the first beam the player meets, and it
    // has to read as a THUNDERSTORM rather than as a laser fired from the
    // ground. It is the only ability in the roster where the visual is louder
    // than the damage.
    visual: {
      impactSize: 3.4,
      impactLifetime: 0.35,
      impactLight: 20,
      castColor: 0xfff2a8,
      shake: 0.9,
    },
    animClip:   'tome_cast',
    iconKey:    'icon_lightning',
    description: 'Calls lightning down on the spot you marked.',
  },

  // ── The same, wider and slower, and it leaves the ground hot. ────────────
  //
  // `seekTarget: true` here, so the two beams are genuinely different abilities
  // and not the same one with different numbers: this one forgives a near miss
  // and snaps onto what is standing in the column.
  {
    id:         'ability_solar_pillar',
    label:      'Solar Pillar',
    delivery:   'Beam',
    damage:     34,
    damageType: 'Holy',
    cost:       50,
    costType:   'Mana',
    cooldown:   16,
    beam: {
      fromHeight:   30,
      radius:       4.4,
      width:        1.1,
      lingerSeconds: 0.55,
      // TRUE: forgiving on purpose. A wide, slow pillar that you must hit with a
      // pixel is not a wide pillar, it is a laser with a radius.
      seekTarget:   true,
    },
    onHitEffectIds: ['status_burning'],
    reactions: [
      { kind: 'hazard', radius: 4.4, duration: 6, amount: 0.7, effectIds: ['status_burning'] },
      { kind: 'shield', amount: 30 },
    ],
    animClip:   'tome_cast',
    iconKey:    'icon_holy',
    description: 'A column of light. Slow, wide, and it leaves a scar.',
  },

  // ═══════════════════════════════════════════════════════════════════════════
  // STEALTH — invisibility as a tag, not as a stat
  // ═══════════════════════════════════════════════════════════════════════════

  {
    id:            'ability_shroud_step',
    label:         'Shroud Step',
    delivery:      'Projectile',
    damage:        0,
    damageType:    'Shadow',
    cost:          25,
    costType:      'Mana',
    cooldown:      12,
    // Projectile delivery with a zero-speed body is used ONLY to carry the
    // cast reactions below. It is the least honest way to say "no projectile"
    // and it is here because a `Self` delivery would mean a third delivery type
    // that only this ability and the two below use. When a fourth appears, that
    // is the moment to add it.
    projectile: {
      motion:       'anchor',
      speed:        0,
      lifetime:     0.1,
      radius:       0.05,
      splashRadius: 0,
      splashDamage: 0,
      gravityScale: 0,
      anchorOffset: { x: 0, y: 0, z: 0 },
    },
    castReactions: [
      // Granted on CAST, not on hit — which is the whole reason `castReactions`
      // is separate from `reactions`. Cloaking that required a projectile to
      // connect would be cloak-on-a-gunfire, and a player in a knife fight
      // would be cloaked about a third of the time they tried.
      { kind: 'selfEffect', effectIds: ['status_cloaked'] },
      // The dash, in the cast direction. A stealth ability WITHOUT movement is
      // just a slow blink; the escape is the point.
      { kind: 'blink', amount: 7 },
    ],
    animClip:   'tome_cast',
    iconKey:    'icon_cloak',
    description: 'Vanish and dash. 6 s of being somewhere else.',
  },

  {
    id:            'ability_veil',
    label:         'Veil',
    delivery:      'Projectile',
    damage:        0,
    damageType:    'Shadow',
    cost:          45,
    costType:      'Mana',
    // Long. This is the expensive version: one use, a long wait, and a fight
    // decided on whether you found the gap.
    cooldown:      45,
    projectile: {
      motion:       'anchor',
      speed:        0,
      lifetime:     0.1,
      radius:       0.05,
      splashRadius: 0,
      splashDamage: 0,
      gravityScale: 0,
      anchorOffset: { x: 0, y: 0, z: 0 },
    },
    castReactions: [
      { kind: 'selfEffect', effectIds: ['status_shrouded'] },
    ],
    animClip:   'tome_cast',
    iconKey:    'icon_cloak',
    description: 'A long, cheap disappearance. 2.5 s.',
  },

  // ═══════════════════════════════════════════════════════════════════════════
  // TELEPORT — placed, then arrived at
  // ═══════════════════════════════════════════════════════════════════════════

  {
    id:            'ability_arcane_stride',
    label:         'Arcane Stride',
    delivery:      'Projectile',
    damage:        0,
    damageType:    'Arcane',
    cost:          20,
    costType:      'Mana',
    // 6 s: a short, cheap, repeatable reposition. The cooldown is what keeps it
    // from being an infinite escape — there is no damage, so the cost of using
    // it wrong is measured in cooldown, not in hp.
    cooldown:      6,
    projectile: {
      motion:       'anchor',
      speed:        0,
      lifetime:     0.1,
      radius:       0.05,
      splashRadius: 0,
      splashDamage: 0,
      gravityScale: 0,
      anchorOffset: { x: 0, y: 0, z: 0 },
    },
    castReactions: [
      { kind: 'blink', amount: 9 },
      // A shield on every dash would make it strictly better than everything
      // else, so the reward for a good reposition is nothing at all. That is the
      // correct reward: the thing you bought was the position.
    ],
    animClip:   'tome_cast',
    iconKey:    'icon_arcane',
    description: 'A short, cheap step forward. No frills.',
  },

  // The charged version: hold to pick WHERE, which is what makes a teleport
  // feel like a teleport. The dash above goes where the camera looks; this one
  // goes where you chose, and choosing took two seconds.
  {
    id:         'ability_waygate',
    label:      'Waygate',
    delivery:   'Charge',
    damage:     0,
    damageType: 'Arcane',
    cost:       35,
    costType:   'Mana',
    cooldown:   22,
    charge: {
      // 1.6 s rather than the meteor's 2.2: a teleport that takes as long to
      // place as a nuke makes the player choose between a nuke and an escape,
      // and they should be able to do both in a fight.
      maxSeconds:   1.6,
      minScale:     0.5,
      maxScale:     1,
      releaseDelay: 0.15,
      moveScale:    0.6,
      aimRange:     18,
      targetMode:   'ground',
      radius:       0.6,
      radiusGrowth: 0,
      knockback:    0,
      holdThroughDamage: true,
    },
    castReactions: [
      // `buff_empowered`, the registry's existing empower buff — not the
      // `status_empowered` this once referenced, which was a near-clone template
      // that has since been deleted. See the note where it used to be.
      { kind: 'selfEffect', effectIds: ['buff_empowered'] },
    ],
    animClip:   'tome_cast',
    iconKey:    'icon_arcane',
    description: 'Hold to mark a spot. Release to be there.',
  },

  // ═══════════════════════════════════════════════════════════════════════════
  // THE GIFT — the gold mechanic
  // ═══════════════════════════════════════════════════════════════════════════
  //
  // The ONLY ability in the registry that does not damage anything, and it is
  // here because the roster was missing a verb: everything else in the game
  // takes something from somebody. This one puts a bag of gold on the floor where
  // the pack is standing, which makes a rich player genuinely useful to a beginner
  // instead of merely better than one.
  //
  // `delivery: 'Charge'` because the mechanic IS the hold: the charge sets both
  // how far the bag flies and how full it is, and those are the same number on
  // purpose. See `FrontierGroundDropSystem.resolveThrow`.
  //
  // The TEMPLATE resolves to almost nothing — no damage, no payload, and the
  // "throw" is not a projectile at all. What makes it work is that the director
  // intercepts this ability id, takes the caster's gold, and hands the rest to
  // the ground-drop system. The template exists so the item can carry a
  // cooldown and so the GAS layer has something to charge; it does not describe
  // the mechanic, and pretending otherwise would be a lie in the data.
  {
    id:            'ability_gilded_toss',
    label:         'Gilded Toss',
    delivery:      'Projectile',
    damage:        0,
    damageType:    'Physical',
    // Zero cost: the gold IS the cost, and it is spent by the director. A mana
    // price as well would mean the throw has two currencies and only one of them
    // shows up in the tooltips.
    cost:          0,
    costType:      'Mana',
    // 4 s. Long enough that you cannot rain bags onto a pack, short enough that
    // you can hand out four in a fight if you mean to.
    cooldown:      4,
    projectile: {
      motion:       'anchor',
      speed:        0,
      lifetime:     0.1,
      radius:       0.05,
      splashRadius: 0,
      splashDamage: 0,
      gravityScale: 0,
      anchorOffset: { x: 0, y: 0, z: 0 },
    },
    animClip:   'tome_cast',
    iconKey:    'icon_gold',
    description: 'Wind up a bag of gold and throw it. Hold longer: it flies further and carries more.',
  },

  // ═══════════════════════════════════════════════════════════════════════════
  // THE SACRIFICE — the PoE2 shape, softened
  // ═══════════════════════════════════════════════════════════════════════════
  //
  // SOFTENED ON PURPOSE, and the reasoning is worth writing down. In Path of
  // Exile 2 the sacrifice kills you outright and the reward scales with how rich
  // you were — an interesting design for a game about dying. Here it costs
  // 30 current health and 10 seconds of your own buff uptime, and the gift is a
  // flat 30 seconds to everyone else.
  //
  // The mechanic itself lives in `AureliaFrontierRuntimeDirector.sacrificeForAll`
  // because it has to REACH OTHER PLAYERS, which no ability in this registry can
  // do — it needs the network layer and it needs the player list. The template
  // here exists so the ability is equippable, has a cooldown, and costs the
  // caster something, which is all a template can honestly express.
  {
    id:            'ability_avowed_gift',
    label:         "Avowed's Gift",
    delivery:      'Projectile',
    damage:        0,
    damageType:    'Holy',
    cost:          0,
    costType:      'Mana',
    // 5 minutes: this is a once-a-session decision, not a button. And the
    // cooldown is what stops a player with a rich client-side clock from firing
    // it in a group of others.
    cooldown:      300,
    projectile: {
      motion:       'anchor',
      speed:        0,
      lifetime:     0.1,
      radius:       0.05,
      splashRadius: 0,
      splashDamage: 0,
      gravityScale: 0,
      anchorOffset: { x: 0, y: 0, z: 0 },
    },
    // The template pays the price so the director's broadcast cannot be fired
    // for free by anything else that manages to look this ability up.
    castReactions: [
      { kind: 'selfEffect', effectIds: ['status_sacrificed'] },
    ],
    animClip:   'tome_cast',
    iconKey:    'icon_sacrifice',
    description: 'Bleed 30 health. Everyone else is blessed for 30 s.',
  },

  // ═══════════════════════════════════════════════════════════════════════════
  // BUILT FROM PARTS — the reaction layer, demonstrated
  // ═══════════════════════════════════════════════════════════════════════════
  //
  // Each of these is a different COMBINATION of the same parts, and none of them
  // required a new delivery type, a new projectile field, or a new branch in the
  // impact path. That is the point of the layer: a "death bolt" (chaining, marks
  // its victims, leaves a burning field) and a "harpoon" (pulls the target in,
  // heals you, blinks you behind it) are the same three-line vocabulary arranged
  // differently.
  //
  // They read as ordinary abilities in the registry, which is the acceptance
  // test for the design: a content author should not be able to tell which
  // abilities are built out of parts and which are hand-rolled.

  // ── Chains, marks, and leaves fire ───────────────────────────────────────
  {
    id:         'ability_death_bolt',
    label:      'Death Bolt',
    delivery:   'Projectile',
    damage:     22,
    damageType: 'Shadow',
    cost:       38,
    costType:   'Mana',
    cooldown:   10,
    projectile: {
      motion:       'linear',
      speed:        30,
      lifetime:     2.0,
      radius:       0.15,
      splashRadius: 0,
      splashDamage: 0,
      gravityScale: 0,
    },
    onHitEffectIds: ['status_slowed'],
    reactions: [
      // Ordered deliberately: the mark lands BEFORE the chain, so the chain's
      // secondary targets are marked too and the next shot against them benefits.
      // Written the other way round, only the first target would be marked —
      // the list order is the author's lever, and it is honoured.
      { kind: 'mark', effectIds: ['status_marked'] },
      // 3 jumps at 0.7 falloff: 100 %, 70 %, 49 % of the primary. Without the
      // falloff this is a 3.2x damage ability wearing a 22-damage label.
      { kind: 'chain', count: 3, radius: 7, falloff: 0.7 },
      { kind: 'hazard', radius: 2.4, duration: 4, amount: 0.6, effectIds: ['status_burning'] },
    ],
    projectileFeedback: {
      flySound:   { key: 'tome_cast_shadow', volume: 0.08, toneHz: 380, waveform: 'triangle', maxDist: 24 },
      impactSound: { key: 'tome_impact_shadow', volume: 0.18, toneHz: 190, toneDurationMs: 220, waveform: 'sawtooth', maxDist: 28 },
    },
    animClip:   'tome_cast',
    iconKey:    'icon_shadow',
    description: 'Marks what it hits, chains three ways, and leaves fire behind.',
  },

  // ── Pulls the target in, heals, blinks you behind it ─────────────────────
  //
  // The best demonstration of the layer: `pull` and `blink` are each one line
  // and the COMBINATION is an ability nobody would have thought to request — a
  // melee-range grab that puts you behind your target. It is expressible only
  // because both parts exist independently.
  {
    id:         'ability_grasp_of_void',
    label:      'Grasp of the Void',
    delivery:   'Hitscan',
    damage:     18,
    damageType: 'Shadow',
    cost:       30,
    costType:   'Mana',
    cooldown:   9,
    hitscan: { range: 14, spread: 0 },
    reactions: [
      // 14 m/s of pull is a decisive reposition, not a nudge: the point is to
      // drag a shooter off its line, and a gentler pull would just be a slow
      // debuff wearing a movement verb.
      { kind: 'pull', amount: 14, lift: 0 },
      { kind: 'lifesteal', fraction: 0.5 },
      { kind: 'blink', amount: 2.5 },
    ],
    animClip:   'tome_cast',
    iconKey:    'icon_shadow',
    description: 'Drags the target to you, and you follow it.',
  },

  // ── Knockback, a hazard, and a self-buff on cast ─────────────────────────
  //
  // `castReactions` and `reactions` doing different jobs is what the split is
  // for: the ward is granted when the ability is USED, and it is not contingent
  // on the shot connecting. A single list with a flag per entry would have
  // needed that flag on the one entry most likely to be forgotten.
  {
    id:         'ability_repulsor_burst',
    label:      'Repulsor Burst',
    delivery:   'AoE',
    damage:     30,
    damageType: 'Physical',
    cost:       35,
    costType:   'Mana',
    cooldown:   11,
    aoe: { shape: 'sphere', radius: 6, duration: 0 },
    castReactions: [
      // Granted on cast, hit or miss. A defensive buff that only appears when
      // the ability connects is not a defensive buff.
      { kind: 'selfEffect', effectIds: ['status_ward_shield'] },
      { kind: 'shield', amount: 35 },
    ],
    reactions: [
      // The push scales with the blast: one `knockback` in the list, applied
      // once per target the AoE resolved, so a six-enemy group is thrown six
      // times over rather than needing a per-target reaction entry.
      { kind: 'knockback', amount: 11, lift: 0.35 },
      // 1.5x below 30 % health, read per target — a wounded add and a full boss
      // standing in the same burst are answered differently.
      { kind: 'execute', threshold: 0.3, multiplier: 1.5 },
    ],
    animClip:   'tome_cast',
    iconKey:    'icon_physical',
    description: 'A blast that throws everything back and shields you.',
  },

  // ── A weak hit that is devastating in combination ───────────────────────
  //
  // Every reaction is small: 8 damage, a small chain, a small mark. The ability
  // is not strong on its own and is not meant to be — it is the template for
  // "weak but compounds", and it is here to show that the layer supports
  // abilities whose power is in the LIST rather than in any one number. A
  // designer reading this can copy the shape and scale the parts independently.
  {
    id:         'ability_hex_bolt',
    label:      'Hex Bolt',
    delivery:   'Projectile',
    damage:     8,
    damageType: 'Arcane',
    cost:       12,
    costType:   'Mana',
    // 1.5 s: cheap and frequent, because the identity is applying marks to a
    // crowd and then spending one big hit on everything that is marked.
    cooldown:   1.5,
    projectile: {
      motion:       'linear',
      speed:        38,
      lifetime:     1.6,
      radius:       0.1,
      splashRadius: 0,
      splashDamage: 0,
      gravityScale: 0,
    },
    reactions: [
      { kind: 'mark', effectIds: ['status_marked'] },
      { kind: 'chain', count: 1, radius: 5, falloff: 0.6 },
      { kind: 'critBonus', amount: 0.1 },
    ],
    projectileFeedback: {
      flySound:   { key: 'tome_cast_arcane', volume: 0.08, toneHz: 480, waveform: 'triangle', maxDist: 24 },
      impactSound: { key: 'tome_impact_arcane', volume: 0.18, toneHz: 210, toneDurationMs: 220, waveform: 'sawtooth', maxDist: 28 },
    },
    animClip:   'tome_cast',
    iconKey:    'icon_arcane',
    description: 'A cheap bolt that marks. It is not meant to kill you.',
  },

  // ── The payoff for the mark ─────────────────────────────────────────────
  //
  // An ability that is weak against an unmarked target and strong against a
  // marked one — the reason `status_marked` exists at all. Same 26 damage as
  // Stormlance; the entire difference is the reaction list, which is the point
  // of shipping `ability_hex_bolt` above.
  {
    id:         'ability_requiem',
    label:      'Requiem',
    delivery:   'Hitscan',
    damage:     26,
    damageType: 'Arcane',
    cost:       45,
    costType:   'Mana',
    cooldown:   20,
    hitscan: { range: 20, spread: 0 },
    reactions: [
      // No mark applied here — it READS one. Without a prior `status_marked`
      // this is an ordinary 26-damage shot, which is the correct floor.
      { kind: 'mark' },
      { kind: 'lifesteal', fraction: 0.3 },
    ],
    animClip:   'tome_cast',
    iconKey:    'icon_arcane',
    description: 'Devastating against a marked target. Ordinary otherwise.',
  },

  // ── Poison Nova (AoE Poison cloud) ───────────────────────────────────────
  {
    id:         'ability_poison_nova',
    label:      'Poison Nova',
    delivery:   'AoE',
    damage:     25,
    damageType: 'Poison',
    cost:       25,
    costType:   'Mana',
    // Scales with MaxMana (INT-derived pool) so a high-INT caster draws from a
    // larger reservoir instead of being pinned to a flat 100-mana floor.
    costPctOfMaxMana: 0.25,
    cooldown:   7,
    aoe: { radius: 7, duration: 4, tickInterval: 1, falloff: 'none' },
    onHitEffectIds: ['status_poisoned'],
    animClip:   'tome_cast',
    iconKey:    'icon_poison',
    description: 'Persistent poison cloud that applies Poisoned on each tick.',
  },

  // ── Ice Lance (projectile, applies Chill) ─────────────────────────────────
  {
    id:         'ability_ice_lance',
    label:      'Ice Lance',
    delivery:   'Projectile',
    damage:     55,
    damageType: 'Ice',
    cost:       20,
    costType:   'Mana',
    cooldown:   2.2,
    projectile: { speed: 28, lifetime: 2.0, radius: 0.15, gravityScale: 0 },
    onHitEffectIds: ['status_chilled'],
    projectileFeedback: {
      flySound:   { key: 'tome_cast_frost', volume: 0.08, toneHz: 580, waveform: 'triangle', maxDist: 24 },
      impactSound: { key: 'tome_impact_frost', volume: 0.18, toneHz: 240, toneDurationMs: 220, waveform: 'sawtooth', maxDist: 28 },
    },
    animClip:        'tome_cast',
    iconKey:         'icon_ice',
    description: 'Fast ice projectile that chills the target.',
  },

  // ── Husk Frost Lance (Aurelia Frontier: SWARMER mob payload) ──────────────
  // The Vertical Slice that proves the three-layer seam: FrontierPackSystem
  // latches the intent on its 10 Hz sweep, DummyEnemySystem runs the visible
  // wind-up frame-accurately, and THIS template is fired exactly on the impact
  // frame as the payload. GAS owns the delivery, the chill and the cooldown;
  // the wind-up duration is NOT here and does not belong here — there is
  // deliberately no `castTime` field, because a second cast timer in the data
  // layer is exactly how two systems end up each waiting for the other.
  //
  // NO SPLASH, and that is load-bearing rather than incidental. `_applyAoEDamage`
  // and the projectile splash path both query with a hard-wired
  // `layerMask: ['enemy', 'player']` and no faction filter, and every frontier
  // mob's physics body sits on `layer: 'enemy'`. A splash would therefore hit
  // the caster's own pack through `health.applyDamage`, and the resulting
  // `DUMMY_ENEMY_KILLED` would hand out loot and Thief infamy for a mob the
  // player never fought. `splashRadius: 0` is therefore written out explicitly
  // rather than left to the `?? 0` default, so the reason survives the next
  // person who widens this ability.
  //
  // `cost: 0` because a mob has no mana pool to draw from; the cast goes through
  // `activateAbilityIgnoringCost`, which skips the resource gate and keeps the
  // cooldown gate. Cost 0 is what makes that path legal rather than a bypass.
  {
    id:                'ability_husk_frost_lance',
    label:             'Husk Frost Lance',
    delivery:          'Projectile',
    // 12, not the player lance's 55. The GAS layer scales damage by the caster's
    // `DamageMultiplier` attribute, and a mob has no attribute container seeded
    // with a level curve — so this number IS the mob's damage, flat, at every
    // level. A number tuned against the player's spellbook would one-shot the
    // health system at level 30.
    damage:            12,
    damageType:        'Ice',
    cost:              0,
    costType:          'Mana',
    /**
     * 6 s. Also declared in `FRONTIER_PACK_ABILITY.castCooldownSeconds` for the
     * pack-side reservation timer, and the two MUST stay equal: the pack timer
     * decides WHEN a mob may start winding up, GAS decides whether the impact
     * is allowed through. If GAS were the faster of the two, a mob would
     * telegraph a cast that `executeAbility` then silently refuses — a visible
     * wind-up with nothing at the end of it, which reads as a dropped frame.
     */
    cooldown:          6,
    projectile: {
      speed:        22,
      lifetime:     2.0,
      radius:       0.15,
      gravityScale: 0,
      splashRadius: 0,
      splashDamage: 0,
    },
    onHitEffectIds: ['status_chilled'],
    animClip:       'tome_cast',
    iconKey:        'icon_ice',
    description:    'A mob\'s frost shard. Chills on hit.',
  },

  // ── Shield Dash (instant self-buff, no damage) ────────────────────────────
  {
    id:         'ability_shield_dash',
    label:      'Shield Dash',
    delivery:   'AoE',
    damage:     0,
    damageType: 'Physical',
    cost:       20,
    costType:   'Mana',
    cooldown:   6,
    aoe: { radius: 0, duration: 0, falloff: 'none' },
    onCastEffectIds: ['buff_empowered', 'buff_shielded'],
    animClip:   'dash',
    iconKey:    'icon_dash',
    description: 'Surge forward — grants Empowered and a Shield for 8/10 s.',
  },

  // ── Evasive Roll (Ranger signature, Aurelia Frontier) ────────────────────
  // Instant dodge. Damage is 0; the value is the movement intent handled by
  // AbilitySystem.buildMovementIntent, which the existing Shield Dash already
  // uses. The two share the 'evasive' cooldown group so a roll cannot chain
  // into a dash and carry the player out of a legal combat engagement.
  {
    id:              'ability_evasive_roll',
    label:           'Evasive Roll',
    delivery:        'AoE',
    damage:          0,
    damageType:      'Physical',
    cost:            0,
    costType:        'Mana',
    cooldown:        4,
    cooldownGroup:   'evasive',
    linkedCooldownGroups: ['defensive_cast'],
    aoe:             { radius: 0, duration: 0, falloff: 'none' },
    onCastEffectIds: ['buff_regen'],
    animClip:        'roll',
    iconKey:         'icon_dash',
    description:     'Roll a short distance. Brief regen on evade.',
  },

  // ── Frost Nova (Arcanist signature, Aurelia Frontier) ────────────────────
  // A ring burst that hits the annulus AROUND the caster rather than the
  // caster's own position. That is exactly what an `AoEConfig` ring is for,
  // so this needs no new delivery type.
  {
    id:                 'ability_frost_nova',
    label:              'Frost Nova',
    delivery:           'AoE',
    damage:             38,
    damageType:         'Ice',
    cost:               32,
    costType:           'Mana',
    cooldown:           7,
    cooldownGroup:      'elemental_burst',
    linkedCooldownGroups: ['defensive_cast'],
    aoe: {
      shape:        'ring',
      radius:       7.5,
      innerRadius:  1.5,
      duration:     0,
      falloff:      'linear',
    },
    onHitEffectIds: ['status_chilled'],
    animClip:        'tome_cast',
    iconKey:         'icon_ice',
    description:     'Burst of frost that chills everyone around you.',
  },

  // ── Holy Smite (AoE burst, heals allies) ─────────────────────────────────
  {
    id:         'ability_holy_smite',
    label:      'Holy Smite',
    delivery:   'AoE',
    damage:     40,
    damageType: 'Holy',
    cost:       40,
    costType:   'Mana',
    cooldown:   6,
    aoe: { radius: 5, duration: 0, falloff: 'linear' },
    onCastEffectIds: ['buff_regen'],
    animClip:   'tome_cast',
    iconKey:    'icon_holy',
    description: 'Holy burst. Hurts enemies, grants Regen to caster.',
  },

  // ── Summon Fire Imp ───────────────────────────────────────────────────────
  {
    id:         'ability_summon_fire_imp',
    label:      'Summon Fire Imp',
    delivery:   'Summon',
    damage:     0,
    damageType: 'Fire',
    cost:       35,
    costType:   'Mana',
    cooldown:   12,
    summon: {
      assetKey:     'model_fire_imp',
      maxCount:     2,
      lifetime:     45,
      maxHealth:    50,
      damagePerHit: 18,
      attackRange:  2.5,
      moveSpeed:    5,
      spawnEffectIds: ['status_burning'],
    },
    animClip:    'tome_summon',
    iconKey:     'icon_fire',
    description: 'Summons a fire imp (max 2). Its attacks apply Burning.',
  },

  // ── Summon Ice Golem ─────────────────────────────────────────────────────
  {
    id:         'ability_summon_ice_golem',
    label:      'Summon Ice Golem',
    delivery:   'Summon',
    damage:     0,
    damageType: 'Ice',
    cost:       60,
    costType:   'Mana',
    cooldown:   20,
    summon: {
      assetKey:     'model_ice_golem',
      maxCount:     1,
      lifetime:     90,
      maxHealth:    220,
      damagePerHit: 25,
      attackRange:  2,
      moveSpeed:    2.5,
    },
    animClip:    'tome_summon',
    iconKey:     'icon_ice',
    description: 'Slow but tanky ice golem (max 1). High HP, applies Chill.',
  },

  // ── Summon Shadow Wraith ──────────────────────────────────────────────────
  {
    id:         'ability_summon_shadow_wraith',
    label:      'Summon Shadow Wraith',
    delivery:   'Summon',
    damage:     0,
    damageType: 'Shadow',
    cost:       55,
    costType:   'Mana',
    cooldown:   18,
    summon: {
      assetKey:     'model_shadow_wraith',
      maxCount:     1,
      lifetime:     60,
      maxHealth:    90,
      damagePerHit: 30,
      attackRange:  3,
      moveSpeed:    6.5,
    },
    animClip:    'tome_summon',
    iconKey:     'icon_shadow',
    description: 'Fast shadow wraith (max 1). High single-target damage.',
  },

  // ── Incineration Cone (directional AoE) ─────────────────────────────────
  {
    id:         'ability_incineration_cone',
    label:      'Incineration Cone',
    delivery:   'AoE',
    damage:     48,
    damageType: 'Fire',
    cost:       22,
    costType:   'Mana',
    cooldown:   4.2,
    cooldownGroup: 'elemental_burst',
    cooldownTagMultipliers: {
      Overclocked: 0.85,
      Exhausted:   1.2,
    },
    aoe: {
      shape: 'cone',
      radius: 0,
      range: 10,
      angleDeg: 68,
      duration: 0,
      falloff: 'linear',
    },
    onHitEffectIds: ['status_burning'],
    animClip:   'tome_cast',
    iconKey:    'icon_fire',
    description: 'Directional cone that burns targets in front of the caster.',
  },

  // ── Fireball (debug GAS ability) ────────────────────────────────────────
  {
    id:         'ability_fireball',
    label:      'Fireball',
    delivery:   'Projectile',
    damage:     56,
    damageType: 'Fire',
    cost:       0,
    costType:   'Mana',
    // Scales with MaxMana (the character's INT-derived pool) so the fireball's
    // mana cost matches the caster's total mana rather than being pinned flat.
    costPctOfMaxMana: 0.12,
    cooldown:   0.9,
    requiredTags: ['HasFireball'],
    projectile: {
      speed:        40,
      lifetime:     2.5,
      radius:       0.18,
      gravityScale: 0,
      splashRadius: 2.2,
      splashDamage: 56,
    },
    // The fireball's SOUND AND CUES, as data.
    //
    // These five values lived inside `AbilitySystem` behind
    // `if (abilityId === 'ability_fireball')`, and again inside the VFX binding
    // behind the same test. They are authoring, not code: the loop tone while
    // it flies, the burst where it lands. `textures.d.ts` declares the event
    // payloads both sides now pass the preset name through.
    projectileFeedback: {
      spawnPreset:  'spawnBurst',
      impactPreset: 'fireballImpactBurst',
      flySound:   { key: 'fireball_cast', volume: 0.08, toneHz: 520, waveform: 'triangle', maxDist: 24 },
      impactSound: { key: 'fireball_impact', volume: 0.18, toneHz: 220, toneDurationMs: 220, waveform: 'sawtooth', maxDist: 28 },
    },
    animClip:    'tome_cast',
    iconKey:     'icon_fire',
    description: 'Launches a fireball that explodes on impact, scorching nearby enemies.',
  },

  // ── Arc Ring Burst (ring AoE) ───────────────────────────────────────────
  {
    id:         'ability_arc_ring',
    label:      'Arc Ring',
    delivery:   'AoE',
    damage:     52,
    damageType: 'Lightning',
    cost:       26,
    costType:   'Mana',
    cooldown:   5.4,
    cooldownGroup: 'elemental_burst',
    linkedCooldownGroups: ['defensive_cast'],
    aoe: {
      shape: 'ring',
      radius: 9,
      innerRadius: 3,
      duration: 0,
      falloff: 'none',
    },
    onHitEffectIds: ['status_electrocuted', 'status_marked'],
    animClip:   'tome_cast',
    iconKey:    'icon_lightning',
    description: 'Lightning ring that skips close targets and strikes the outer arc.',
  },

  // ── Summon Guardian Drone (pet context) ──────────────────────────────────
  {
    id:         'ability_summon_guardian_drone',
    label:      'Summon Guardian Drone',
    delivery:   'Summon',
    damage:     0,
    damageType: 'Arcane',
    cost:       38,
    costType:   'Mana',
    cooldown:   14,
    cooldownGroup: 'defensive_cast',
    summon: {
      assetKey:     'model_hanging_light',
      spawnContext: 'pet',
      maxCount:     2,
      lifetime:     55,
      maxHealth:    105,
      damagePerHit: 16,
      attackRange:  8,
      moveSpeed:    4.2,
      spawnEffectIds: ['buff_shielded'],
    },
    animClip:    'tome_summon',
    iconKey:     'icon_arcane',
    description: 'Summons arcane drones that protect and harass targets.',
  },

  // ── 70s Tropical Horror Skills ──
  // These mirror the TropicalHorrorSkillSystem contracts and are granted by
  // tome items so players can cast them in the frontier.

  {
    id:         'ability_it_follows',
    label:      "It Follows",
    delivery:   'Summon',
    damage:     0,
    damageType: 'Shadow',
    cost:       35,
    costType:   'Mana',
    cooldown:   45,
    summon: {
      assetKey:    'model_pursuer_shade',
      spawnContext: 'pet',
      maxCount:    1,
      lifetime:    0,
      maxHealth:   80,
      damagePerHit: 12,
      attackRange: 8,
      moveSpeed:   5.5,
    },
    animClip:   'tome_cast',
    iconKey:    'icon_shadow',
    description: 'Summons a relentless pursuer that tracks the target across the map.',
  },
  {
    id:         'ability_crash_zoom',
    label:      'Crash-Zoom',
    delivery:   'Projectile',
    damage:     28,
    damageType: 'Physical',
    cost:       15,
    costType:   'Mana',
    cooldown:   15,
    projectile: {
      motion:       'linear',
      speed:        34,
      lifetime:     2,
      radius:       0.14,
      gravityScale: 0.02,
      assetKey:     'model_zoom_streak',
    },
    animClip:   'tome_zoom',
    iconKey:    'icon_speed',
    description: 'Rapidly closes distance to a target with a dramatic zoom.',
  },
  {
    id:         'ability_hallucinogenic_spore',
    label:      'Hallucinogenic Voodoo Spore',
    delivery:   'AoE',
    damage:     0,
    damageType: 'Shadow',
    cost:       25,
    costType:   'Mana',
    cooldown:   30,
    aoe: {
      shape:         'sphere',
      radius:        20,
      duration:      12,
      tickInterval:  1,
      falloff:       'none',
    },
    animClip:   'tome_spore',
    iconKey:    'icon_spore',
    description: 'Releases spores that cause targets to see false enemies.',
  },
  {
    id:         'ability_cursed_coconut',
    label:      'Cursed Coconut',
    delivery:   'Projectile',
    damage:     35,
    damageType: 'Explosion',
    cost:       20,
    costType:   'Mana',
    cooldown:   20,
    projectile: {
      motion:       'linear',
      speed:        18,
      lifetime:     3,
      radius:       0.18,
      gravityScale: 0.5,
      splashRadius: 5,
      splashDamage: 35,
      assetKey:     'model_coconut',
    },
    onHitEffectIds: ['status_burning'],
    animClip:   'tome_throw',
    iconKey:    'icon_coconut',
    description: 'Throws a coconut that explodes on impact, dealing area damage.',
  },
  {
    id:         'ability_voodoo_radio',
    label:      'Voodoo Radio',
    delivery:   'AoE',
    damage:     0,
    damageType: 'Shadow',
    cost:       30,
    costType:   'Mana',
    cooldown:   40,
    aoe: {
      shape:         'sphere',
      radius:        35,
      duration:      15,
      tickInterval:  2,
      falloff:       'none',
    },
    animClip:   'tome_radio',
    iconKey:    'icon_radio',
    description: 'Broadcasts eerie voices that draw nearby mobs to a location.',
  },
  {
    id:         'ability_ragdoll_slip',
    label:      'Ragdoll-Slip',
    delivery:   'Hitscan',
    damage:     0,
    damageType: 'Physical',
    cost:       10,
    costType:   'Mana',
    cooldown:   25,
    hitscan: { range: 15, spread: 0, pellets: 1 },
    onHitEffectIds: ['status_slippery'],
    animClip:   'tome_slip',
    iconKey:    'icon_slip',
    description: 'Causes the target to lose footing and slide uncontrollably.',
  },
  {
    id:         'ability_mirrored_dimension',
    label:      'Mirrored Dimension',
    delivery:   'AoE',
    damage:     0,
    damageType: 'Shadow',
    cost:       40,
    costType:   'Mana',
    cooldown:   60,
    aoe: {
      shape:         'sphere',
      radius:        8,
      duration:      8,
      tickInterval:  0,
      falloff:       'none',
    },
    animClip:   'tome_mirror',
    iconKey:    'icon_mirror',
    description: 'Flips the world horizontally for a disorienting few seconds.',
  },

  // ── Social / Meme Mechanics ──
  // Granted by social tome items; activate via hotbar buttons.

  {
    id:         'ability_distress_rocket',
    label:      'Distress Rocket',
    delivery:   'Projectile',
    damage:     0,
    damageType: 'Shadow',
    cost:       10,
    costType:   'Mana',
    cooldown:   60,
    projectile: {
      motion:       'linear',
      speed:        22,
      lifetime:     8,
      radius:       0.1,
      gravityScale: 0.1,
      assetKey:     'model_flare_rocket',
    },
    projectileFeedback: {
      flySound:   { key: 'tome_cast_shadow', volume: 0.08, toneHz: 380, waveform: 'triangle', maxDist: 24 },
      impactSound: { key: 'tome_impact_shadow', volume: 0.18, toneHz: 190, toneDurationMs: 220, waveform: 'sawtooth', maxDist: 28 },
    },
    animClip:   'tome_rocket',
    iconKey:    'icon_rocket',
    description: 'Fires a flare rocket that summons nearby allies to your position.',
  },
  {
    id:         'ability_ego_banner',
    label:      'Ego Banner',
    delivery:   'AoE',
    damage:     0,
    damageType: 'Holy',
    cost:       15,
    costType:   'Mana',
    cooldown:   30,
    aoe: {
      shape:         'sphere',
      radius:        12,
      duration:      15,
      tickInterval:  0,
      falloff:       'none',
    },
    animClip:   'tome_banner',
    iconKey:    'icon_banner',
    description: 'Plants a banner that increases your threat radius and draws aggro.',
  },
  {
    id:         'ability_cursed_bait',
    label:      'Cursed Bait',
    delivery:   'Projectile',
    damage:     0,
    damageType: 'Poison',
    cost:       20,
    costType:   'Mana',
    cooldown:   45,
    projectile: {
      motion:       'linear',
      speed:        16,
      lifetime:     10,
      radius:       0.12,
      gravityScale: 0.5,
      assetKey:     'model_bait',
    },
    projectileFeedback: {
      flySound:   { key: 'tome_cast_poison', volume: 0.08, toneHz: 440, waveform: 'triangle', maxDist: 24 },
      impactSound: { key: 'tome_impact_poison', volume: 0.18, toneHz: 200, toneDurationMs: 220, waveform: 'sawtooth', maxDist: 28 },
    },
    animClip:   'tome_throw',
    iconKey:    'icon_bait',
    description: 'Throws bait that attracts all nearby mobs to a single point.',
  },
  {
    id:         'ability_soul_tether',
    label:      'Soul Tether',
    delivery:   'Hitscan',
    damage:     0,
    damageType: 'Shadow',
    cost:       25,
    costType:   'Mana',
    cooldown:   40,
    hitscan: { range: 15, spread: 0, pellets: 1 },
    animClip:   'tome_tether',
    iconKey:    'icon_tether',
    description: 'Tethers two players together — damage is shared between them.',
  },
  {
    id:         'ability_herd_rodeo',
    label:      'Herd Rodeo',
    delivery:   'AoE',
    damage:     0,
    damageType: 'Chaos',
    cost:       30,
    costType:   'Mana',
    cooldown:   50,
    aoe: {
      shape:         'sphere',
      radius:        30,
      duration:      12,
      tickInterval:  0,
      falloff:       'none',
    },
    animClip:   'tome_rodeo',
    iconKey:    'icon_rodeo',
    description: 'Forces all nearby mobs to follow you in a chaotic procession.',
  },

  // ── Weapon shoot bindings (GAS-side) ──────────────────────────────────────
  // Each weapon item names an `ability_shoot_<key>`, but the authoritative
  // ballistics live in `WEAPON_PRESETS` and resolve through `WeaponSystem`. These
  // entries exist so the GAS layer has a bound ability per weapon (status tags,
  // bonuses), mirroring the preset exactly as `ability_shoot_smg` documents above.
  // If a number ever diverges, THE PRESET IS RIGHT and this block is the bug.
  {
    id:         'ability_shoot_rifle_ar',
    label:      'Rifle',
    delivery:   'Hitscan',
    damage:     18,
    damageType: 'Physical',
    cost:       1,
    costType:   'Ammo',
    cooldown:   0.1429,
    hitscan: { range: 140, spread: 0.008, pellets: 1 },
    animClip:   'rifle_fire',
    iconKey:    'icon_rifle_ar',
    description: 'Rifle - GAS binding; ballistics resolve from the preset.',
  },
  {
    id:         'ability_shoot_revolver',
    label:      'Ironback Revolver',
    delivery:   'Hitscan',
    damage:     46,
    damageType: 'Physical',
    cost:       1,
    costType:   'Ammo',
    cooldown:   0.625,
    hitscan: { range: 34, spread: 0.008, pellets: 1 },
    animClip:   'pistol_fire',
    iconKey:    'icon_revolver',
    description: 'Ironback Revolver - GAS binding; ballistics resolve from the preset.',
  },
  {
    id:         'ability_shoot_machinePistol',
    label:      'Bolt Machine Pistol',
    delivery:   'Hitscan',
    damage:     12,
    damageType: 'Physical',
    cost:       1,
    costType:   'Ammo',
    cooldown:   0.1111,
    hitscan: { range: 26, spread: 0.022, pellets: 1 },
    animClip:   'pistol_fire',
    iconKey:    'icon_machinePistol',
    description: 'Bolt Machine Pistol - GAS binding; ballistics resolve from the preset.',
  },
  {
    id:         'ability_shoot_repeater',
    label:      'Longbranch Repeater',
    delivery:   'Hitscan',
    damage:     40,
    damageType: 'Physical',
    cost:       1,
    costType:   'Ammo',
    cooldown:   0.4545,
    hitscan: { range: 90, spread: 0.009, pellets: 1 },
    animClip:   'rifle_fire',
    iconKey:    'icon_repeater',
    description: 'Longbranch Repeater - GAS binding; ballistics resolve from the preset.',
  },
  {
    id:         'ability_shoot_marksmanRifle',
    label:      'Longsight Marksman',
    delivery:   'Hitscan',
    damage:     72,
    damageType: 'Physical',
    cost:       1,
    costType:   'Ammo',
    cooldown:   1.25,
    hitscan: { range: 140, spread: 0.003, pellets: 1 },
    animClip:   'rifle_fire',
    iconKey:    'icon_marksmanRifle',
    description: 'Longsight Marksman - GAS binding; ballistics resolve from the preset.',
  },
  {
    id:         'ability_shoot_scatterGun',
    label:      'Scatter Gun',
    delivery:   'Hitscan',
    damage:     12,
    damageType: 'Physical',
    cost:       1,
    costType:   'Ammo',
    cooldown:   1.1765,
    hitscan: { range: 22, spread: 0.1, pellets: 9 },
    animClip:   'shotgun_fire',
    iconKey:    'icon_scatterGun',
    description: 'Scatter Gun - GAS binding; ballistics resolve from the preset.',
  },
  {
    id:         'ability_shoot_autoShotgun',
    label:      'Sundown Auto Shotgun',
    delivery:   'Hitscan',
    damage:     9,
    damageType: 'Physical',
    cost:       1,
    costType:   'Ammo',
    cooldown:   0.4167,
    hitscan: { range: 20, spread: 0.085, pellets: 7 },
    animClip:   'shotgun_fire',
    iconKey:    'icon_autoShotgun',
    description: 'Sundown Auto Shotgun - GAS binding; ballistics resolve from the preset.',
  },
  {
    id:         'ability_shoot_nailgun',
    label:      'Bonewright Nailgun',
    delivery:   'Projectile',
    damage:     14,
    damageType: 'Physical',
    cost:       1,
    costType:   'Ammo',
    cooldown:   0.25,
    projectile: {
      speed: 48, lifetime: 1.6, radius: 0.07,
      gravityScale: 0.22,
    },
    animClip:   'smg_fire',
    iconKey:    'icon_nailgun',
    description: 'Bonewright Nailgun - GAS binding; ballistics resolve from the preset.',
  },
  {
    id:         'ability_shoot_arcProjector',
    label:      'Arc Projector',
    delivery:   'Projectile',
    damage:     32,
    damageType: 'Explosion',
    cost:       1,
    costType:   'Ammo',
    cooldown:   0.4545,
    projectile: {
      speed: 55, lifetime: 0.9, radius: 0.1,
      splashRadius: 2.2, splashDamage: 32,
      gravityScale: 0.02,
    },
    animClip:   'smg_fire',
    iconKey:    'icon_arcProjector',
    description: 'Arc Projector - GAS binding; ballistics resolve from the preset.',
  },
  {
    id:         'ability_shoot_flamethrower',
    label:      'Ember Jet',
    delivery:   'Projectile',
    damage:     8,
    damageType: 'Fire',
    cost:       1,
    costType:   'Ammo',
    cooldown:   0.0714,
    projectile: {
      speed: 14, lifetime: 1.9, radius: 0.22,
      splashRadius: 1.2, splashDamage: 8,
      gravityScale: 0.02,
    },
    animClip:   'flare_fire',
    iconKey:    'icon_flamethrower',
    description: 'Ember Jet - GAS binding; ballistics resolve from the preset.',
  },
  {
    id:         'ability_shoot_plasmaCarbine',
    label:      'Plasma Carbine',
    delivery:   'Projectile',
    damage:     38,
    damageType: 'Explosion',
    cost:       1,
    costType:   'Ammo',
    cooldown:   0.3226,
    projectile: {
      speed: 42, lifetime: 1.4, radius: 0.12,
      splashRadius: 1.6, splashDamage: 38,
      gravityScale: 0.02,
    },
    animClip:   'rifle_fire',
    iconKey:    'icon_plasmaCarbine',
    description: 'Plasma Carbine - GAS binding; ballistics resolve from the preset.',
  },
  {
    id:         'ability_shoot_jungleCrossbow',
    label:      'Jungle Repeater Crossbow',
    delivery:   'Hitscan',
    damage:     38,
    damageType: 'Physical',
    cost:       1,
    costType:   'Ammo',
    cooldown:   0.6452,
    hitscan: { range: 4.6, spread: 0.02, pellets: 1 },
    animClip:   'shortsword_slash',
    iconKey:    'icon_jungleCrossbow',
    description: 'Jungle Repeater Crossbow - GAS binding; ballistics resolve from the preset.',
  },
  {
    id:         'ability_shoot_fireStaff',
    label:      'Cenote Fire Staff',
    delivery:   'Projectile',
    damage:     30,
    damageType: 'Fire',
    cost:       1,
    costType:   'Ammo',
    cooldown:   0.6897,
    projectile: {
      speed: 22, lifetime: 3, radius: 0.16,
      splashRadius: 2.2, splashDamage: 30,
      gravityScale: 0.05,
    },
    animClip:   'staff_cast',
    iconKey:    'icon_fireStaff',
    description: 'Cenote Fire Staff - GAS binding; ballistics resolve from the preset.',
  },
  {
    id:         'ability_shoot_wayfarer_reis',
    label:      "Wayfarer's Reis",
    delivery:   'Projectile',
    damage:     28,
    damageType: 'Physical',
    cost:       1,
    costType:   'Ammo',
    cooldown:   0.4545,
    projectile: {
      speed: 38, lifetime: 3.4, radius: 0.09,
      gravityScale: 0.08,
    },
    animClip:   'rifle_fire',
    iconKey:    'icon_wayfarer_reis',
    description: "Wayfarer's Reis - GAS binding; ballistics resolve from the preset.",
  },
  {
    id:         'ability_shoot_warden_stave',
    label:      "Warden's Stave",
    delivery:   'Projectile',
    damage:     22,
    damageType: 'Fire',
    cost:       1,
    costType:   'Ammo',
    cooldown:   0.5556,
    projectile: {
      speed: 30, lifetime: 2.8, radius: 0.14,
      splashRadius: 2, splashDamage: 22,
      gravityScale: 0,
    },
    animClip:   'staff_cast',
    iconKey:    'icon_warden_stave',
    description: "Warden's Stave - GAS binding; ballistics resolve from the preset.",
  },
  {
    id:         'ability_shoot_bow',
    label:      'Crownspire Longbow',
    delivery:   'Projectile',
    damage:     52,
    damageType: 'Physical',
    cost:       1,
    costType:   'Ammo',
    cooldown:   1.1111,
    projectile: {
      speed: 52, lifetime: 3, radius: 0.11,
      gravityScale: 0.5,
    },
    animClip:   'staff_cast',
    iconKey:    'icon_bow',
    description: 'Crownspire Longbow - GAS binding; ballistics resolve from the preset.',
  },
  {
    id:         'ability_shoot_quetzalBow',
    label:      'Quetzal Recurve Bow',
    delivery:   'Projectile',
    damage:     42,
    damageType: 'Physical',
    cost:       1,
    costType:   'Ammo',
    cooldown:   0.8333,
    projectile: {
      speed: 46, lifetime: 2.6, radius: 0.1,
      gravityScale: 0.55,
    },
    animClip:   'staff_cast',
    iconKey:    'icon_quetzalBow',
    description: 'Quetzal Recurve Bow - GAS binding; ballistics resolve from the preset.',
  },
  {
    id:         'ability_shoot_longbow',
    label:      'Crownspire Longbow',
    delivery:   'Projectile',
    damage:     52,
    damageType: 'Physical',
    cost:       1,
    costType:   'Ammo',
    cooldown:   1.1111,
    projectile: {
      speed: 52, lifetime: 3, radius: 0.11,
      gravityScale: 0.5,
    },
    animClip:   'staff_cast',
    iconKey:    'icon_longbow',
    description: 'Crownspire Longbow - GAS binding; ballistics resolve from the preset.',
  },
  {
    id:         'ability_shoot_recurveBow',
    label:      'Frontier Recurve Bow',
    delivery:   'Projectile',
    damage:     30,
    damageType: 'Physical',
    cost:       1,
    costType:   'Ammo',
    cooldown:   0.5556,
    projectile: {
      speed: 42, lifetime: 2.2, radius: 0.09,
      gravityScale: 0.6,
    },
    animClip:   'staff_cast',
    iconKey:    'icon_recurveBow',
    description: 'Frontier Recurve Bow - GAS binding; ballistics resolve from the preset.',
  },
  {
    id:         'ability_shoot_duelingPistol',
    label:      'Dueling Pistol',
    delivery:   'Hitscan',
    damage:     18,
    damageType: 'Physical',
    cost:       1,
    costType:   'Ammo',
    cooldown:   0.4167,
    hitscan: { range: 22, spread: 0.02, pellets: 1 },
    animClip:   'shortsword_slash',
    iconKey:    'icon_duelingPistol',
    description: 'Dueling Pistol - GAS binding; ballistics resolve from the preset.',
  },
  {
    id:         'ability_shoot_burstRifle',
    label:      'Burst Rifle',
    delivery:   'Hitscan',
    damage:     16,
    damageType: 'Physical',
    cost:       1,
    costType:   'Ammo',
    cooldown:   0.3333,
    hitscan: { range: 130, spread: 0.01, pellets: 1 },
    animClip:   'burst_fire',
    iconKey:    'icon_burstRifle',
    description: 'Burst Rifle - GAS binding; ballistics resolve from the preset.',
  },
];

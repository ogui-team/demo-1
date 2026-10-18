/**
 * DataRegistry.ts
 *
 * The single read-only registry of all item templates, ability templates,
 * and effect templates.  This is the "data layer" — no runtime state lives
 * here.  In production, each sub-registry can be loaded from a JSON file
 * fetched over HTTP so a GUI editor can write it without touching source code.
 *
 * Structure:
 *   DATA_REGISTRY.abilities   — AbilityTemplate[]
 *   DATA_REGISTRY.effects     — EffectTemplate[]
 *   DATA_REGISTRY.items       — ItemTemplate[]
 *
 * A companion `DataRegistry` class wraps the arrays in O(1) lookup maps and
 * supports hot-patching individual entries (useful for mod support / the GUI).
 */

import type {
  AbilityTemplate,
  EffectTemplate,
  ItemTemplate,
  ItemInstance,
  ItemAffix,
  AffixTier,
  Rarity,
} from './CombatTypes';

// ─────────────────────────────────────────────────────────────────────────────
// 1.  EFFECT TEMPLATES
// ─────────────────────────────────────────────────────────────────────────────

const EFFECTS: EffectTemplate[] = [

  // ── Base passive stats (equipped-item bonuses) ────────────────────────────

  {
    id:          'stat_base_health',
    label:       'Base Vitality',
    kind:        'Passive',
    modifiers:   [{ attribute: 'MaxHealth', op: 'Add', value: 50 }],
    description: '+50 Max Health',
    iconKey:     'icon_heart',
  },
  {
    id:          'stat_pistol_accuracy',
    label:       'Pistol Training',
    kind:        'Passive',
    modifiers:   [{ attribute: 'DamageMultiplier', op: 'MultiplyBase', value: 1.05 }],
    description: '+5% Damage',
    iconKey:     'icon_pistol',
  },
  {
    id:          'stat_tome_mana_bonus',
    label:       'Tome Resonance',
    kind:        'Passive',
    modifiers:   [{ attribute: 'MaxMana', op: 'Add', value: 30 }],
    description: '+30 Max Mana',
    iconKey:     'icon_mana',
  },

  // ── Affix effects — Savage (+15 % Damage) ─────────────────────────────────
  {
    id:          'affix_savage',
    label:       'Savage',
    kind:        'Passive',
    modifiers:   [{ attribute: 'DamageMultiplier', op: 'MultiplyBase', value: 1.15 }],
    tags:        ['Damage'],
    description: '+15% Damage',
    iconKey:     'icon_savage',
  },

  // ── Affix effects — Swift (+20 % AttackSpeed / CooldownReduction) ─────────
  {
    id:          'affix_swift',
    label:       'Swift',
    kind:        'Passive',
    modifiers:   [
      { attribute: 'AttackSpeed',      op: 'MultiplyBase', value: 1.20 },
      { attribute: 'CooldownReduction', op: 'Add',          value: 0.20 },
    ],
    tags:        ['Speed'],
    description: '+20% Attack Speed, +20% Cooldown Reduction',
    iconKey:     'icon_swift',
  },

  // ── Affix effects — Reinforced (+20 Armor) ────────────────────────────────
  {
    id:          'affix_reinforced',
    label:       'Reinforced',
    kind:        'Passive',
    modifiers:   [{ attribute: 'Armor', op: 'Add', value: 20 }],
    tags:        ['Defense'],
    description: '+20 Armor',
    iconKey:     'icon_shield',
  },

  // ── Affix effects — Vampiric (heals on hit; Instant applied to caster) ────
  {
    id:          'affix_vampiric',
    label:       'Vampiric',
    kind:        'Instant',   // delivered as onHitEffect to the caster
    modifiers:   [{ attribute: 'Health', op: 'Add', value: 5 }],
    tags:        ['Lifesteal'],
    description: 'Restore 5 Health on hit',
    iconKey:     'icon_vampire',
  },

  // ── Status effects — Burning (DoT) ────────────────────────────────────────
  {
    id:           'status_burning',
    label:        'Burning',
    kind:         'Duration',
    duration:     4,
    tickInterval: 0.5,
    modifiers:    [{ attribute: 'Health', op: 'Add', value: -5 }],   // -5 hp per tick
    tags:         ['OnFire'],
    description:  '−5 Health every 0.5 s for 4 s',
    iconKey:      'icon_fire',
  },

  // ── Status effects — Rooted ────────────────────────────────────────────────
  {
    id:        'status_rooted',
    label:     'Rooted',
    kind:      'Duration',
    duration:  2,
    modifiers: [{ attribute: 'MoveSpeed', op: 'MultiplyTotal', value: 0 }],
    tags:      ['Rooted', 'Crowd Control'],
    description: 'Cannot move for 2 s',
    iconKey:   'icon_root',
  },

  // ── Status effects — Poisoned (DoT) ───────────────────────────────────────
  {
    id:           'status_poisoned',
    label:        'Poisoned',
    kind:         'Duration',
    duration:     6,
    tickInterval: 0.75,
    modifiers:    [{ attribute: 'Health', op: 'Add', value: -4 }],
    tags:         ['Poisoned', 'DoT'],
    description:  '−4 Health every 0.75 s for 6 s',
    iconKey:      'icon_poison',
  },

  // ── Status effects — Chilled (slow) ──────────────────────────────────────
  {
    id:        'status_chilled',
    label:     'Chilled',
    kind:      'Duration',
    duration:  3,
    modifiers: [{ attribute: 'MoveSpeed', op: 'MultiplyTotal', value: 0.5 }],
    tags:      ['Chilled', 'Crowd Control'],
    description: 'Movement speed halved for 3 s',
    iconKey:   'icon_ice',
  },

  // ── Status effects — Slowed (the ten, #1 and #8) ────────────────────────
  //
  // A THIRD tier rather than a weaker `status_chilled`. Chilled is 0.5 and
  // carries the `Crowd Control` tag, so using it on every ward contact would
  // make a slow identical to a stun for cast-interrupt purposes and give the
  // orbiting wards a CC proc they should not have.
  {
    id:        'status_slowed',
    label:     'Slowed',
    kind:      'Duration',
    duration:  2,
    modifiers: [{ attribute: 'MoveSpeed', op: 'MultiplyTotal', value: 0.75 }],
    // Deliberately NOT `Crowd Control`: a slow that interrupted casts would
    // make the wards a stun-lock delivery, which is a different ability.
    tags:      ['Slowed'],
    description: 'Movement speed reduced by 25% for 2 s',
    iconKey:   'icon_slow',
  },

  // ── Status effects — Shocked (the Aether Turret's shard payload) ─────────
  {
    id:        'status_shocked',
    label:     'Shocked',
    kind:      'Duration',
    duration:  1.5,
    // A small flat damage-over-time, no CC. The turret's identity is the
    // VOLUME of shards, not the status it leaves, so the effect stays mild and
    // the shard's own 14 impact damage does the work.
    tickInterval: 0.5,
    modifiers: [{ attribute: 'Health', op: 'Add', value: -2 }],
    tags:      ['Shocked', 'DoT'],
    description: '−2 Health every 0.5 s for 1.5 s',
    iconKey:   'icon_lightning',
  },

  // ── Status effects — Bleeding (the Rupture Charge) ───────────────────────
  {
    id:           'status_bleeding',
    label:        'Bleeding',
    kind:         'Duration',
    duration:     5,
    tickInterval: 0.5,
    modifiers:    [{ attribute: 'Health', op: 'Add', value: -3 }],
    tags:         ['Bleeding', 'DoT'],
    description:  '−3 Health every 0.5 s for 5 s',
    iconKey:      'icon_physical',
  },

  // ── Status effects — the stealth set ────────────────────────────────────
  //
  // INVISIBILITY IS A TAG AND NOTHING ELSE, and that is the whole trick. There
  // is no `Visibility` attribute and adding one would be the wrong fix: a stat
  // that only ever has two meaningful values is not a stat, it is a boolean
  // wearing a number as a costume, and every consumer would have to decide
  // whether it meant opacity, detection range, or mesh visibility.
  //
  // So the effect carries the `Vanished` tag, and whoever needs to know — the
  // renderer hook, a detection check, the AI — asks the tag. One tag, many
  // consumers, and adding a third consumer costs nothing.
  {
    id:        'status_cloaked',
    label:     'Cloaked',
    kind:      'Duration',
    duration:  6,
    // Deliberately NOT MoveSpeed 0: cloaking should not root the caster, and an
    // ability that both hides you and pins you is two abilities wearing one
    // cooldown. The speed cost, if a build wants one, is a separate effect.
    modifiers: [],
    tags:      ['Vanished', 'Stealth'],
    description: 'Cannot be seen or targeted by hostile AI.',
    iconKey:   'icon_cloak',
  },
  {
    // A weaker cloak for the "step out, hit, step back" play. Same tag, so it
    // behaves identically — the difference is entirely the duration and the
    // cost, which is the right axis for that to vary on.
    id:        'status_shrouded',
    label:     'Shrouded',
    kind:      'Duration',
    duration:  2.5,
    modifiers: [],
    tags:      ['Vanished', 'Stealth'],
    description: 'Briefly unseen.',
    iconKey:   'icon_cloak',
  },
  {
    // The broken version, for the enemy: it does NOT carry `Vanished`, it carries
    // a detection range reduction. An ability that makes you easier to miss is a
    // different verb from one that makes you invisible, and conflating them is
    // how "invisible" ends up meaning "invisible to some things" without anyone
    // deciding which.
    id:        'status_blinded',
    label:     'Blinded',
    kind:      'Duration',
    duration:  4,
    modifiers: [],
    tags:      ['Blinded'],
    description: 'Hostile AI loses track of you.',
    iconKey:   'icon_cloak',
  },

  // ── Status effects — the sacrifice set ─────────────────────────────────
  {
    // The PoE2 shape, softened: not "die and everyone is stronger" but "spend
    // something real and everyone is stronger for a while". The buff is an
    // effect rather than a permanent attribute write precisely BECAUSE it is
    // temporary — a permanent sacrifice buff cannot be undone by a disconnect and
    // would accumulate across deaths.
    id:        'status_sacrificed',
    label:     'Sacrificed',
    kind:      'Duration',
    duration:  10,
    // The caster pays in CURRENT health, not max. That is the whole cost: a
    // percentage of max health is a death sentence for a low-health character and
    // a rounding error for a tank, and the ability should be usable by both.
    modifiers: [{ attribute: 'Health', op: 'Add', value: -30 }],
    tags:      ['Sacrifice'],
    description: 'You gave 30 health. Everyone is stronger for it.',
    iconKey:   'icon_sacrifice',
  },
  {
    // The buff the sacrificed player hands out. One effect, applied to everyone
    // else, and the whole multiplayer mechanic is a loop over players calling
    // `apply` — which is why it is an effect and not a bespoke broadcast state.
    id:        'status_avowed',
    label:     'Avowed',
    kind:      'Duration',
    duration:  30,
    modifiers: [
      { attribute: 'DamageMultiplier', op: 'MultiplyTotal', value: 1.15 },
      { attribute: 'Armor',           op: 'Add',            value: 12 },
    ],
    tags:      ['Blessed', 'Buff'],
    description: 'A fallen ally\'s gift. +15% damage, +12 armour.',
    iconKey:   'icon_blessing',
  },

  // ── Status effects — the reactions' vocabulary ───────────────────────────
  //
  // The reaction layer moves damage, impulses and healing; everything that
  // changes a NUMBER over time is still an effect, because that is what
  // `EffectTemplate` is for and adding a second way to express "slowed" is a
  // second thing to get wrong. These exist because the reactions reference
  // them by id and an id with no template is a silent no-op.
  {
    id:        'status_marked',
    label:     'Marked',
    kind:      'Duration',
    // 6 s: long enough that a `mark` is a decision rather than a burst, and
    // short enough that standing in one ability's reach does not pre-decide the
    // next fight.
    duration:  6,
    modifiers: [],
    // THE tag is the whole payload. The damage bonus is read from this tag by
    // `_resolveDamageModifiers`, not from a modifier, because the multiplier
    // applies to incoming damage and `AttributeModifier` can only change the
    // target's own stats. A mark that had a modifier would be silently useless.
    tags:      ['Marked', 'Vulnerable'],
    description: 'Takes 25% more damage.',
    iconKey:   'icon_mark',
  },
  {
    id:        'status_ward_shield',
    label:     'Warded',
    kind:      'Duration',
    // No `duration` and no `tickInterval`: the shield's lifetime is a PROPERTY OF
    // THE REACTION, and the effect is re-applied with a fresh magnitude each
    // time. A duration here would cap every shield at this number of seconds
    // regardless of what the ability asked for, which is the kind of quiet
    // override that is only noticed when a 10 s shield turns out to last 3.
    modifiers: [{ attribute: 'Shield', op: 'Add', value: 1 }],
    tags:      ['Warded', 'Shielded'],
    description: 'A ward that absorbs damage.',
    iconKey:   'icon_shield',
  },
  {
    id:        'status_lifesteal_pulse',
    label:     'Leech',
    kind:      'Duration',
    // 0.1 s and no tick: an INSTANT heal, expressed as an effect because the
    // health adapter has `applyDamage` and no heal. See `_reactLifesteal` for
    // why adding a heal to that adapter was the worse option.
    //
    // `value: 1` with the magnitude carrying the amount is what makes this
    // work: `EffectSystem` scales `Add` modifiers by the magnitude, so a
    // magnitude of 34 heals for 34.
    duration:  0.1,
    modifiers: [{ attribute: 'Health', op: 'Add', value: 1 }],
    tags:      ['Leeching'],
    description: 'Instantly restores health.',
    iconKey:   'icon_lifesteal',
  },
  // NO `status_empowered` HERE, and its absence is deliberate. This block
  // originally declared one — a second empower buff alongside the existing
  // `buff_empowered`, differing only in strength and in `MultiplyTotal` versus
  // `MultiplyBase`. That is the same mistake as the duplicated `status_marked`
  // below, one level up: two ids, near-identical labels and icons, and no way to
  // tell from a tooltips screen which one a player is carrying.
  //
  // `ability_waygate` uses `buff_empowered`. It wanted a stronger number, and
  // the honest place to want a stronger number is in the ability's own tuning —
  // not a near-clone template that exists only to hold the number.

  // ── Status effects — Elite Chill (Aurelia: Cold-enchanted champion) ──────
  // A SEPARATE template rather than `status_chilled` plus a scale factor.
  // `EffectSystem.apply`'s `rollMultiplier` only scales `Add`-op modifier
  // values; it deliberately leaves Multiply* ops alone, because those are
  // discrete tiers rather than rolls. Passing 0.25 to `status_chilled` would
  // therefore have been a SILENT NO-OP and the elite's chill would never have
  // applied at all. This encodes the 25% slow directly: speed × 0.75 for 3 s.
  {
    id:         'status_elite_chill',
    label:      'Frostbitten',
    kind:       'Duration',
    duration:   3,
    modifiers:  [{ attribute: 'MoveSpeed', op: 'MultiplyTotal', value: 0.75 }],
    tags:       ['Chilled', 'Crowd Control', 'Elite'],
    description: 'Movement slowed by 25% for 3 s',
    iconKey:    'icon_ice',
  },

  // ── Status effects — Electrocuted (brief stun) ────────────────────────────
  {
    id:        'status_electrocuted',
    label:     'Electrocuted',
    kind:      'Duration',
    duration:  0.8,
    modifiers: [
      { attribute: 'MoveSpeed',    op: 'MultiplyTotal', value: 0 },
      { attribute: 'AttackSpeed',  op: 'MultiplyTotal', value: 0 },
    ],
    tags:      ['Stunned', 'Electrocuted', 'Crowd Control'],
    description: 'Stunned for 0.8 s',
    iconKey:   'icon_lightning',
  },

  // ── Status effects — Exhausted (attack speed reduced) ─────────────────────
  {
    id:        'status_exhausted',
    label:     'Exhausted',
    kind:      'Duration',
    duration:  2,
    modifiers: [{ attribute: 'AttackSpeed', op: 'MultiplyTotal', value: 0.4 }],
    tags:      ['Exhausted', 'Debuff'],
    description: '−60% Attack Speed for 2 s',
    iconKey:   'icon_tired',
  },

  // ── Buffs — Regenerating ─────────────────────────────────────────────────
  {
    id:           'buff_regen',
    label:        'Regenerating',
    kind:         'Duration',
    duration:     5,
    tickInterval: 0.5,
    modifiers:    [{ attribute: 'Health', op: 'Add', value: 8 }],
    tags:         ['Healing', 'Buff'],
    description:  '+8 Health every 0.5 s for 5 s',
    iconKey:      'icon_heart_up',
  },

  // ── Buffs — Empowered (+30% damage for 8 s) ──────────────────────────────
  {
    id:        'buff_empowered',
    label:     'Empowered',
    kind:      'Duration',
    duration:  8,
    modifiers: [{ attribute: 'DamageMultiplier', op: 'MultiplyBase', value: 1.30 }],
    tags:      ['Empowered', 'Buff'],
    description: '+30% Damage for 8 s',
    iconKey:   'icon_power',
  },

  // ── Buffs — Shielded (absorb layer) ──────────────────────────────────────
  {
    id:        'buff_shielded',
    label:     'Shielded',
    kind:      'Duration',
    duration:  10,
    modifiers: [{ attribute: 'Shield', op: 'Add', value: 80 }],
    tags:      ['Shield', 'Buff'],
    description: '+80 Shield for 10 s',
    iconKey:   'icon_shield_up',
  },

  // ── Affix effects — Piercing (−20 Armor to target) ────────────────────────
  {
    id:        'affix_piercing',
    label:     'Piercing',
    kind:      'Duration',
    duration:  4,
    modifiers: [{ attribute: 'Armor', op: 'Add', value: -20 }],
    tags:      ['ArmorBreak', 'Debuff'],
    description: '−20 Armor for 4 s (applied to target on hit)',
    iconKey:   'icon_pierce',
  },

  // ── Affix effects — Chilling (apply Chill on hit) ─────────────────────────
  // Proxy affix: the actual slow is delivered via status_chilled. This affix
  // just gives the item the tag; AbilitySystem reads onHitEffectIds.
  {
    id:        'affix_chilling',
    label:     'Chilling',
    kind:      'Passive',
    modifiers: [{ attribute: 'CritChance', op: 'Add', value: 0.04 }],
    tags:      ['Chill'],
    description: 'Hits apply Chill; +4% Crit Chance',
    iconKey:   'icon_ice',
  },

  // ── Affix effects — Fortified (+40 Max Shield) ────────────────────────────
  {
    id:        'affix_fortified',
    label:     'Fortified',
    kind:      'Passive',
    modifiers: [{ attribute: 'MaxShield', op: 'Add', value: 40 }],
    tags:      ['Defense', 'Shield'],
    description: '+40 Max Shield',
    iconKey:   'icon_fortify',
  },

  // ── Affix effects — Staggering (apply Exhaustion on hit) ─────────────────
  {
    id:        'affix_staggering',
    label:     'Staggering',
    kind:      'Passive',
    modifiers: [{ attribute: 'Armor', op: 'Add', value: 5 }],
    tags:      ['Stagger'],
    description: 'Hits apply Exhaustion; +5 Armor',
    iconKey:   'icon_stagger',
  },

  // ── Affix effects — Volatile (+10% Fire Damage, AoE on kill) ─────────────
  {
    id:        'affix_volatile',
    label:     'Volatile',
    kind:      'Passive',
    modifiers: [{ attribute: 'DamageMultiplier', op: 'MultiplyBase', value: 1.10 }],
    tags:      ['Explosion', 'OnKill'],
    description: '+10% Damage; enemies explode on kill',
    iconKey:   'icon_volatile',
  },

  // ── Affix effects — Lifesurge (+6% Lifesteal) ────────────────────────────
  {
    id:        'affix_lifesurge',
    label:     'Lifesurge',
    kind:      'Passive',
    modifiers: [{ attribute: 'LifeSteal', op: 'Add', value: 0.06 }],
    tags:      ['Lifesteal'],
    description: '+6% Lifesteal',
    iconKey:   'icon_vampire',
  },

  // ── Affix effects — Corrupted (Shadow damage bonus, −10 Armor penalty) ────
  {
    id:        'affix_corrupted',
    label:     'Corrupted',
    kind:      'Passive',
    modifiers: [
      { attribute: 'DamageMultiplier', op: 'MultiplyBase', value: 1.20 },
      { attribute: 'Armor',            op: 'Add',          value: -10 },
    ],
    tags:      ['Shadow', 'Corrupted'],
    description: '+20% Damage, −10 Armor',
    iconKey:   'icon_corrupt',
  },

  // ── Affix effects — Overclocked (burst windows + conditional cooldowns) ─
  {
    id:        'affix_overclocked',
    label:     'Overclocked',
    kind:      'Passive',
    modifiers: [
      { attribute: 'AttackSpeed',       op: 'MultiplyBase', value: 1.12 },
      { attribute: 'CooldownReduction', op: 'Add',          value: 0.08 },
    ],
    tags:      ['Overclocked', 'Speed'],
    description: '+12% Attack Speed, +8% Cooldown Reduction',
    iconKey:   'icon_lightning',
  },

  // ── Affix effects — Bastion (shield channel support) ────────────────────
  {
    id:        'affix_bastion',
    label:     'Bastion',
    kind:      'Passive',
    modifiers: [
      { attribute: 'MaxShield', op: 'Add', value: 65 },
      { attribute: 'Armor',     op: 'Add', value: 10 },
    ],
    tags:      ['Defense', 'Shield', 'Bastion'],
    description: '+65 Max Shield, +10 Armor',
    iconKey:   'icon_shield',
  },

  // ── Status effects — Marked ──────────────────────────────────────────────
  //
  // THERE WAS A SECOND `status_marked` HERE, four hundred lines up, and the
  // LATER one won: `DataRegistry`'s constructor does
  // `for (const e of raw.effects) this.effects.set(e.id, e)`, and a Map `set`
  // overwrites. So the entry that was actually live was this one — `Armor −15`,
  // no `Vulnerable` tag, 5 s — while the documented tag-only version was dead
  // code in an array that `listEffects()` counted twice.
  //
  // It is deleted rather than merged, and the reason is the design note on the
  // surviving entry: the mark's damage bonus is read from the `Marked` TAG by
  // `_resolveDamageModifiers`, because an `AttributeModifier` can only change the
  // TARGET's own stats and cannot make it take more damage. The `Armor −15` here
  // was a plausible-looking mitigation of that, and it would have kept working
  // while the thing players were actually promised — "takes 25 % more damage" —
  // silently did not.
  //
  // `ability_arc_ring` and the three `mark` reactions referenced this id and are
  // unaffected: they all name it, and there is now exactly one name to resolve.
];

// ─────────────────────────────────────────────────────────────────────────────
// 2.  ABILITY TEMPLATES
// ─────────────────────────────────────────────────────────────────────────────

const ABILITIES: AbilityTemplate[] = [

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

  // ── Lore: Eclipse Abilities ──
  // Drawn from the Halberd of the Eclipse and the void between stars.

  {
    id:         'ability_eclipse_strike',
    label:      'Eclipse Strike',
    delivery:   'Hitscan',
    damage:     45,
    damageType: 'Shadow',
    cost:       20,
    costType:   'Mana',
    cooldown:   8,
    hitscan: { range: 10, spread: 0, pellets: 1 },
    animClip:   'weapon_heavy_swing',
    iconKey:    'icon_eclipse',
    description: 'A polearm sweep that drinks the light around it, leaving a lingering shadow.',
  },

  {
    id:         'ability_void_corona',
    label:      'Void Corona',
    delivery:   'AoE',
    damage:     25,
    damageType: 'Shadow',
    cost:       35,
    costType:   'Mana',
    cooldown:   20,
    aoe: {
      shape:         'sphere',
      radius:        8,
      duration:      6,
      tickInterval:  1,
      falloff:       'linear',
    },
    animClip:   'weapon_heavy_swing',
    iconKey:    'icon_void',
    description: 'Erupts a corona of absolute darkness that damages all enemies within.',
  },

  // ── Lore: Glacial Abilities ──
  // Bound within the Tome of Ice, forged from the cold of a dead star.

  {
    id:         'ability_glacial_shatter',
    label:      'Glacial Shatter',
    delivery:   'Projectile',
    damage:     35,
    damageType: 'Frost',
    cost:       18,
    costType:   'Mana',
    cooldown:   10,
    projectile: {
      motion:       'linear',
      speed:        18,
      lifetime:     6,
      radius:       0.15,
      gravityScale: 0.0,
      assetKey:     'model_ice_shard',
    },
    animClip:   'tome_frost',
    iconKey:    'icon_ice',
    description: 'Launches a shard of absolute-zero frost that shatters on impact.',
  },

  {
    id:         'ability_permafrost_aura',
    label:      'Permafrost Aura',
    delivery:   'AoE',
    damage:     12,
    damageType: 'Frost',
    cost:       30,
    costType:   'Mana',
    cooldown:   25,
    aoe: {
      shape:         'sphere',
      radius:        10,
      duration:      10,
      tickInterval:  1,
      falloff:       'none',
    },
    animClip:   'tome_frost',
    iconKey:    'icon_frost',
    description: 'Radiates freezing cold that slows and damages all enemies nearby.',
  },

  // ── Lore: Hollow King Abilities ──
  // Granted by the Sigil of the Hollow King; the dead answer its call.

  {
    id:         'ability_bone_nova',
    label:      'Bone Nova',
    delivery:   'AoE',
    damage:     30,
    damageType: 'Shadow',
    cost:       25,
    costType:   'Mana',
    cooldown:   15,
    aoe: {
      shape:         'sphere',
      radius:        12,
      duration:      0,
      tickInterval:  0,
      falloff:       'none',
    },
    animClip:   'sigil_bone',
    iconKey:    'icon_bone',
    description: 'Summons skeletal guardians that burst from the earth around you.',
  },

  {
    id:         'ability_grave_walk',
    label:      'Grave Walk',
    delivery:   'Hitscan',
    damage:     0,
    damageType: 'Shadow',
    cost:       15,
    costType:   'Mana',
    cooldown:   12,
    hitscan: { range: 20, spread: 0, pellets: 1 },
    animClip:   'sigil_bone',
    iconKey:    'icon_grave',
    description: 'Step between shadows; the void remembers your name and carries you.',
  },

  // ── Lore: Emberbrand Abilities ──
  // A wand of heartwood with a coal at its tip that never cools.

  {
    id:         'ability_ember_burst',
    label:      'Ember Burst',
    delivery:   'Projectile',
    damage:     28,
    damageType: 'Fire',
    cost:       14,
    costType:   'Mana',
    cooldown:   6,
    projectile: {
      motion:       'linear',
      speed:        20,
      lifetime:     5,
      radius:       0.12,
      gravityScale: 0.1,
      assetKey:     'model_ember',
    },
    animClip:   'tome_fire',
    iconKey:    'icon_ember',
    description: 'Hurls a ball of unquenchable flame that never dims.',
  },

  {
    id:         'ability_smolder_mark',
    label:      'Smolder Mark',
    delivery:   'Hitscan',
    damage:     8,
    damageType: 'Fire',
    cost:       10,
    costType:   'Mana',
    cooldown:   4,
    hitscan: { range: 15, spread: 0, pellets: 1 },
    animClip:   'tome_fire',
    iconKey:    'icon_smolder',
    description: 'Marks a target with a lingering ember that flares after a delay.',
  },

  // ── Lore: Stormcaller Abilities ──
  // Carved from the horn of a sky-beast; lightning answers its call.

  {
    id:         'ability_thunderclap',
    label:      'Thunderclap',
    delivery:   'AoE',
    damage:     40,
    damageType: 'Lightning',
    cost:       30,
    costType:   'Mana',
    cooldown:   18,
    aoe: {
      shape:         'sphere',
      radius:        10,
      duration:      0,
      tickInterval:  0,
      falloff:       'none',
    },
    animClip:   'horn_storm',
    iconKey:    'icon_thunder',
    description: 'Chain lightning leaps from target to target, arcing through the air.',
  },

  {
    id:         'ability_static_charge',
    label:      'Static Charge',
    delivery:   'Hitscan',
    damage:     15,
    damageType: 'Lightning',
    cost:       12,
    costType:   'Mana',
    cooldown:   8,
    hitscan: { range: 18, spread: 0, pellets: 1 },
    animClip:   'horn_storm',
    iconKey:    'icon_static',
    description: 'Calls down a bolt of lightning that chains between nearby enemies.',
  },
];

// ─────────────────────────────────────────────────────────────────────────────
// 3.  ITEM TEMPLATES
// ─────────────────────────────────────────────────────────────────────────────

const ITEMS: ItemTemplate[] = [

  // ── Base Pistol ───────────────────────────────────────────────────────────
  {
    id:               'base_pistol',
    label:            'Pistol',
    category:         'Weapon',
    equipSlot:        'Primary',
    activeAbilityId:  'ability_shoot_pistol',
    passiveEffectIds: ['stat_pistol_accuracy'],
    affixPool:        ['affix_savage', 'affix_swift', 'affix_vampiric'],
    magazineSize:     12,
    reserveAmmoCap:   96,
    reloadTime:       1.2,
    dropWeight:       10,
    minLevel:         1,
    iconKey:          'icon_pistol',
    meshKey:          'model_pistol',
    description:      'A reliable sidearm.',
  },

  // ── Base Shotgun ──────────────────────────────────────────────────────────
  {
    id:               'base_shotgun',
    label:            'Shotgun',
    category:         'Weapon',
    equipSlot:        'Primary',
    activeAbilityId:  'ability_shoot_shotgun',
    passiveEffectIds: [],
    affixPool:        ['affix_savage', 'affix_swift', 'affix_reinforced'],
    magazineSize:     6,
    reserveAmmoCap:   36,
    reloadTime:       2.35,
    dropWeight:       7,
    minLevel:         3,
    iconKey:          'icon_shotgun',
    meshKey:          'model_shotgun',
    description:      'Devastating at close range.',
  },

  // ── Base Grenade Launcher ─────────────────────────────────────────────────
  {
    id:               'base_grenade_launcher',
    label:            'Grenade Launcher',
    category:         'Weapon',
    equipSlot:        'Primary',
    activeAbilityId:  'ability_launch_grenade',
    passiveEffectIds: [],
    affixPool:        ['affix_savage', 'affix_reinforced'],
    magazineSize:     4,
    reserveAmmoCap:   24,
    reloadTime:       2.8,
    dropWeight:       3,
    minLevel:         8,
    iconKey:          'icon_grenade_launcher',
    meshKey:          'model_grenade_launcher',
    description:      'Bounces explosive projectiles.',
  },

  // ── Base Flare Gun ───────────────────────────────────────────────────────
  {
    id:               'base_flare_gun',
    label:            'Flare Gun',
    category:         'Weapon',
    equipSlot:        'Secondary',
    activeAbilityId:  'ability_flare_shot',
    passiveEffectIds: [],
    affixPool:        ['affix_swift', 'affix_vampiric'],
    magazineSize:     8,
    reserveAmmoCap:   32,
    reloadTime:       1.6,
    dropWeight:       3,
    minLevel:         4,
    iconKey:          'icon_flare',
    meshKey:          'model_pistol',
    description:      'Fires incendiary flares that ignite targets.',
  },

  // ── Base Necromancy Tome ──────────────────────────────────────────────────
  {
    id:               'base_necromancy_tome',
    label:            'Necromancy Tome',
    category:         'Tome',
    equipSlot:        'Spellbook',
    activeAbilityId:  'ability_summon_skeleton',
    passiveEffectIds: ['stat_tome_mana_bonus'],
    affixPool:        ['affix_swift', 'affix_savage'],
    dropWeight:       4,
    minLevel:         5,
    iconKey:          'icon_skull',
    meshKey:          'model_tome_dark',
    description:      'Binds the restless dead to your will.',
  },

  // ── Base Arcane Offhand ───────────────────────────────────────────────────
  {
    id:               'base_arcane_offhand',
    label:            'Arcane Focus',
    category:         'Offhand',
    equipSlot:        'Secondary',
    activeAbilityId:  'ability_arcane_burst',
    passiveEffectIds: ['stat_tome_mana_bonus'],
    affixPool:        ['affix_swift', 'affix_reinforced'],
    dropWeight:       4,
    minLevel:         6,
    iconKey:          'icon_arcane',
    meshKey:          'model_arcane_orb',
    description:      'Channels raw arcane energy into an explosive burst.',
  },

  // ── Ice Lance Tome ───────────────────────────────────────────────────────
  {
    id:               'tome_ice_lance',
    label:            'Tome of Ice',
    category:         'Tome',
    equipSlot:        'Spellbook',
    activeAbilityId:  'ability_ice_lance',
    passiveEffectIds: ['stat_tome_mana_bonus'],
    affixPool:        ['affix_fortified', 'affix_chilling'],
    dropWeight:       3,
    minLevel:         7,
    iconKey:          'icon_ice',
    meshKey:          'model_tome_dark',
    description:      'Launches a chilling ice lance that freezes foes.',
  },

  // ── Summon Fire Imp Tome ─────────────────────────────────────────────────
  {
    id:               'tome_fire_imp',
    label:            'Infernal Grimoire',
    category:         'Tome',
    equipSlot:        'Spellbook',
    activeAbilityId:  'ability_summon_fire_imp',
    passiveEffectIds: ['stat_tome_mana_bonus'],
    affixPool:        ['affix_overclocked', 'affix_vampiric'],
    dropWeight:       2,
    minLevel:         9,
    iconKey:          'icon_fire',
    meshKey:          'model_tome_dark',
    description:      'Summons fire imps to scorch your enemies.',
  },

  // ── Summon Ice Golem Tome ───────────────────────────────────────────────
  {
    id:               'tome_ice_golem',
    label:            'Frostbound Grimoire',
    category:         'Tome',
    equipSlot:        'Spellbook',
    activeAbilityId:  'ability_summon_ice_golem',
    passiveEffectIds: ['stat_tome_mana_bonus'],
    affixPool:        ['affix_fortified', 'affix_chilling'],
    dropWeight:       2,
    minLevel:         11,
    iconKey:          'icon_ice',
    meshKey:          'model_tome_dark',
    description:      'Summons a powerful ice golem to fight for you.',
  },

  // ── Fireball Tome (GAS pickup template) ───────────────────────────────────
  {
    id:               'debug_fireball',
    label:            'Fireball Tome',
    category:         'Tome',
    equipSlot:        'Spellbook',
    activeAbilityId:  'ability_fireball',
    passiveEffectIds: [],
    affixPool:        [],
    dropWeight:       1,
    minLevel:         0,
    iconKey:          'icon_fire',
    meshKey:          'model_tome_dark',
    description:      'Spellbook granting the Fireball ability.',
  },

  // ── Assault Rifle ─────────────────────────────────────────────────────────
  {
    id:               'base_assault_rifle',
    label:            'Assault Rifle',
    category:         'Weapon',
    equipSlot:        'Primary',
    activeAbilityId:  'ability_assault_rifle',
    passiveEffectIds: [],
    affixPool:        ['affix_savage', 'affix_swift', 'affix_vampiric', 'affix_volatile', 'affix_staggering'],
    magazineSize:     30,
    reserveAmmoCap:   150,
    reloadTime:       2.5,
    dropWeight:       6,
    minLevel:         5,
    iconKey:          'icon_rifle',
    meshKey:          'model_assault_rifle',
    description:      'Full-auto rifle with high magazine capacity.',
  },

  // ── Repeater SMG (Aurelia Frontier) ────────────────────────────────────────
  // Registers the SMG as a REAL item, which is the piece that was missing: the
  // `WEAPON_PRESETS.smg` entry and its `buildSmg` viewmodel both existed and
  // both worked, and nothing could reach either of them because no item ever
  // resolved to that preset key. A weapon nobody can hold is a weapon whose
  // model nobody ever sees.
  //
  // The `weapon_` PREFIX is load-bearing and matches what the grid inventory
  // calls every other weapon. It is also what `resolveCombatWeaponKey` strips to
  // find the preset, which is why this needs no alias entry: the item id is not
  // a preset key, and that is the normal case rather than a legacy exception.
  // `category: 'Weapon'` and `equipSlot: 'Primary'` are what put it on the
  // toolbar, and equipping it reaches `buildSmg` through the existing
  // definition-keyed dispatch — no new viewmodel wiring.
  {
    id:               'weapon_smg',
    label:            'Repeater SMG',
    category:         'Weapon',
    equipSlot:        'Primary',
    activeAbilityId:  'ability_shoot_smg',
    passiveEffectIds: [],
    // Only affixes verified to exist in the effect registry. A pool naming an
    // undefined effect is a silent no-op at roll time, which is a much worse
    // bug than a thinner pool.
    affixPool:        ['affix_savage', 'affix_swift', 'affix_staggering', 'affix_overclocked', 'affix_volatile'],
    magazineSize:     30,
    reserveAmmoCap:   180,
    reloadTime:       1.55,
    dropWeight:       5,
    minLevel:         6,
    iconKey:          'icon_smg',
    meshKey:          'model_smg',
    description:      'Full automatic repeater. Keeps firing for as long as the trigger is held.',
  },

  // ── Firearms under the `weapon_<id>` naming the grid inventory uses ────────
  // `FRONTIER_ELITE_DROP_TABLE` drops `weapon_<id>` ids, and until these three
  // existed the only way to put a gun in the drop table was to drop an id that
  // resolves to nothing. `addItem()` on an unknown id is a silent no-op, so the
  // elite would pay out gold, roll two affixes, and the gun would simply never
  // appear — with nothing in the log to say why.
  //
  // Each reuses the ability of its `base_*` sibling instead of declaring a
  // second one. The ability is the GAS binding; the PRESET is still what
  // resolves the shot, so two ids pointing at one ability produce two copies of
  // the same gun rather than two different guns.
  //
  // THE TWO IDS BELOW WERE WRONG AND THE COMMENT ABOVE ALREADY SAID SO. Both
  // named `ability_pistol_shot` and `ability_shotgun_blast`, and neither id
  // exists — the real ones are `ability_shoot_pistol` and
  // `ability_shoot_shotgun`, the same ones `base_pistol` and `base_shotgun` use.
  // A `getAbility()` miss is not an error: the weapon still drops, still equips,
  // still rolls two affixes, and simply never fires. Two of the most common
  // elite drops were inert.
  {
    id:               'weapon_pistol',
    label:            'Service Pistol',
    category:         'Weapon',
    equipSlot:        'Primary',
    activeAbilityId:  'ability_shoot_pistol',
    passiveEffectIds: [],
    affixPool:        ['affix_savage', 'affix_piercing'],
    magazineSize:     12,
    reserveAmmoCap:   96,
    reloadTime:       1.15,
    dropWeight:       8,
    minLevel:         1,
    iconKey:          'icon_pistol',
    meshKey:          'model_pistol',
    description:      'Reliable sidearm. One shot per trigger pull.',
  },
  {
    id:               'weapon_shotgun',
    label:            'Coach Gun',
    category:         'Weapon',
    equipSlot:        'Primary',
    activeAbilityId:  'ability_shoot_shotgun',
    passiveEffectIds: [],
    affixPool:        ['affix_staggering', 'affix_savage'],
    magazineSize:     6,
    reserveAmmoCap:   48,
    reloadTime:       2.2,
    dropWeight:       4,
    minLevel:         3,
    iconKey:          'icon_shotgun',
    meshKey:          'model_shotgun',
    description:      'Eight pellets of close-range argument. One shot per trigger pull.',
  },
  {
    id:               'weapon_rifle',
    label:            'Field Rifle',
    category:         'Weapon',
    equipSlot:        'Primary',
    activeAbilityId:  'ability_assault_rifle',
    passiveEffectIds: [],
    affixPool:        ['affix_piercing', 'affix_savage', 'affix_overclocked'],
    magazineSize:     20,
    reserveAmmoCap:   120,
    reloadTime:       2.0,
    dropWeight:       3,
    minLevel:         5,
    iconKey:          'icon_rifle',
    meshKey:          'model_assault_rifle',
    description:      'Full automatic rifle. Keeps firing while the trigger is held.',
  },

  // ── Sniper Rifle ──────────────────────────────────────────────────────────
  {
    id:               'base_sniper_rifle',
    label:            'Sniper Rifle',
    category:         'Weapon',
    equipSlot:        'Primary',
    activeAbilityId:  'ability_sniper_shot',
    passiveEffectIds: [],
    affixPool:        ['affix_piercing', 'affix_savage', 'affix_chilling', 'affix_corrupted'],
    magazineSize:     5,
    reserveAmmoCap:   30,
    reloadTime:       3.0,
    dropWeight:       3,
    minLevel:         8,
    iconKey:          'icon_sniper',
    meshKey:          'model_sniper_rifle',
    description:      'High-calibre precision rifle. Exhausts targets on hit.',
  },

  // ── Advanced Arcane Tome (Spellbook) ──────────────────────────────────────
  {
    id:               'tome_arcane_advanced',
    label:            'Grand Arcane Tome',
    category:         'Tome',
    equipSlot:        'Spellbook',
    activeAbilityId:  'ability_lightning_chain',
    passiveEffectIds: ['stat_tome_mana_bonus'],
    affixPool:        ['affix_swift', 'affix_fortified', 'affix_chilling'],
    dropWeight:       3,
    minLevel:         10,
    iconKey:          'icon_tome',
    meshKey:          'model_arcane_orb',
    description:      'Channels lightning through a chain of enemies.',
  },

  // ── Poison Tome (Spellbook) ───────────────────────────────────────────────
  {
    id:               'tome_poison',
    label:            'Tome of Plagues',
    category:         'Tome',
    equipSlot:        'Spellbook',
    activeAbilityId:  'ability_poison_nova',
    passiveEffectIds: ['stat_tome_mana_bonus'],
    affixPool:        ['affix_swift', 'affix_staggering', 'affix_vampiric'],
    dropWeight:       3,
    minLevel:         7,
    iconKey:          'icon_poison',
    meshKey:          'model_arcane_orb',
    description:      'Unleashes a persistent toxic cloud.',
  },

  // ── Holy Tome (Spellbook) ─────────────────────────────────────────────────
  {
    id:               'tome_holy',
    label:            'Holy Scripture',
    category:         'Tome',
    equipSlot:        'Spellbook',
    activeAbilityId:  'ability_holy_smite',
    passiveEffectIds: ['stat_base_health', 'stat_tome_mana_bonus'],
    affixPool:        ['affix_reinforced', 'affix_fortified', 'affix_lifesurge'],
    dropWeight:       2,
    minLevel:         12,
    iconKey:          'icon_holy',
    meshKey:          'model_arcane_orb',
    description:      'Holy burst that heals self while damaging enemies.',
  },

  // ── Dash Ring (Accessory) ─────────────────────────────────────────────────
  {
    id:               'accessory_dash_ring',
    label:            'Ring of Momentum',
    category:         'Accessory',
    equipSlot:        'None',
    activeAbilityId:  'ability_shield_dash',
    passiveEffectIds: [],
    affixPool:        ['affix_swift', 'affix_fortified', 'affix_lifesurge'],
    dropWeight:       2,
    minLevel:         5,
    iconKey:          'icon_ring',
    meshKey:          'model_ring',
    description:      'Grants Shield Dash ability. Empowers and shields on use.',
  },

  // ── Summoner Ring (Accessory) ─────────────────────────────────────────────
  {
    id:               'accessory_summoner_ring',
    label:            "Necromancer's Seal",
    category:         'Accessory',
    equipSlot:        'None',
    activeAbilityId:  'ability_summon_shadow_wraith',
    passiveEffectIds: ['stat_tome_mana_bonus'],
    affixPool:        ['affix_corrupted', 'affix_vampiric', 'affix_staggering'],
    dropWeight:       1,
    minLevel:         15,
    iconKey:          'icon_skull',
    meshKey:          'model_ring',
    description:      "Summons a Shadow Wraith. Channelling dark energy.",
  },

  // ── Incinerator Gauntlet (cone caster weapon) ───────────────────────────
  {
    id:               'weapon_incinerator_gauntlet',
    label:            'Incinerator Gauntlet',
    category:         'Weapon',
    equipSlot:        'Primary',
    activeAbilityId:  'ability_incineration_cone',
    passiveEffectIds: ['affix_overclocked'],
    affixPool:        ['affix_overclocked', 'affix_savage', 'affix_bastion'],
    dropWeight:       2,
    minLevel:         11,
    iconKey:          'icon_fire',
    meshKey:          'model_assault_rifle',
    description:      'Short-range cone caster with high pressure output.',
  },

  // ── Storm Loop Sigil (ring burst focus) ─────────────────────────────────
  {
    id:               'tome_storm_loop',
    label:            'Storm Loop Sigil',
    category:         'Tome',
    equipSlot:        'Spellbook',
    activeAbilityId:  'ability_arc_ring',
    passiveEffectIds: ['stat_tome_mana_bonus'],
    affixPool:        ['affix_overclocked', 'affix_chilling', 'affix_bastion'],
    dropWeight:       2,
    minLevel:         13,
    iconKey:          'icon_lightning',
    meshKey:          'model_tome_dark',
    description:      'Projects an electrified ring at medium range.',
  },

  // ── Guardian Prism (defensive summon accessory) ─────────────────────────
  {
    id:               'accessory_guardian_prism',
    label:            'Guardian Prism',
    category:         'Accessory',
    equipSlot:        'None',
    activeAbilityId:  'ability_summon_guardian_drone',
    passiveEffectIds: ['affix_bastion'],
    affixPool:        ['affix_bastion', 'affix_fortified', 'affix_lifesurge'],
    dropWeight:       1,
    minLevel:         14,
    iconKey:          'icon_shield',
    meshKey:          'model_ring',
    description:      'Summons guardian drones and reinforces your shield channel.',
  },

  // ── Consumables ──────────────────────────────────────────────────────────

  // Health Pack — instant-heal consumable
  {
    id:               'health_small',
    label:            'Health Pack',
    category:         'Consumable',
    equipSlot:        'None',
    activeAbilityId:  null as unknown as string,
    passiveEffectIds: [],
    affixPool:        [],
    dropWeight:       8,
    minLevel:         1,
    iconKey:          'icon_heart',
    description:      'Restores 25 health on use.',
  },

  // Pistol ammo
  {
    id:               'ammo_9mm',
    label:            '9mm Ammo',
    category:         'Consumable',
    equipSlot:        'None',
    activeAbilityId:  null as unknown as string,
    passiveEffectIds: [],
    affixPool:        [],
    dropWeight:       12,
    minLevel:         1,
    iconKey:          'icon_ammo',
    description:      'Standard 9mm pistol ammunition.',
  },

  // Shotgun shells
  {
    id:               'ammo_shells',
    label:            'Shotgun Shells',
    category:         'Consumable',
    equipSlot:        'None',
    activeAbilityId:  null as unknown as string,
    passiveEffectIds: [],
    affixPool:        [],
    dropWeight:       10,
    minLevel:         1,
    iconKey:          'icon_ammo',
    description:      'Standard shotgun shells.',
  },

  // Shotgun shells (legacy alias)
  {
    id:               'shotgun_shells',
    label:            'Shotgun Shells (Pack)',
    category:         'Consumable',
    equipSlot:        'None',
    activeAbilityId:  null as unknown as string,
    passiveEffectIds: [],
    affixPool:        [],
    dropWeight:       8,
    minLevel:         1,
    iconKey:          'icon_ammo',
    description:      'A pack of shotgun shells.',
  },

  // ═══════════════════════════════════════════════════════════════════════════
  // ITEMS — charged, beams, stealth, teleport, sacrifice
  // ═══════════════════════════════════════════════════════════════════════════
  {
    id:               'sigil_meteor',
    label:            'Meteor Sigil',
    category:         'Accessory',
    equipSlot:        'Spellbook',
    activeAbilityId:  'ability_meteor',
    grantedAbilities: ['ability_meteor'],
    inputSlot:        'primary',
    passiveEffectIds: [],
    affixPool:        ['affix_savage'],
    dropWeight:       1,
    minLevel:         12,
    iconKey:          'icon_fire',
    meshKey:          'model_ring',
    description:      'HOLD. Aim. The longer you hold, the bigger the crater.',
  },
  {
    id:               'sigil_glacial_verdict',
    label:            'Verdict Sigil',
    category:         'Accessory',
    equipSlot:        'Spellbook',
    activeAbilityId:  'ability_glacial_verdict',
    grantedAbilities: ['ability_glacial_verdict'],
    passiveEffectIds: [],
    affixPool:        ['affix_fortified'],
    dropWeight:       1,
    minLevel:         11,
    iconKey:          'icon_ice',
    meshKey:          'model_ring',
    description:      'HOLD. Condemn an area. It holds what stands in it.',
  },
  {
    id:               'sigil_skyfall',
    label:            'Skyfall Sigil',
    category:         'Accessory',
    equipSlot:        'Spellbook',
    activeAbilityId:  'ability_skyfall_strike',
    grantedAbilities: ['ability_skyfall_strike'],
    passiveEffectIds: [],
    affixPool:        ['affix_savage'],
    dropWeight:       2,
    minLevel:         9,
    iconKey:          'icon_lightning',
    meshKey:          'model_ring',
    description:      'Calls lightning down on the spot you mark.',
  },
  {
    id:               'sigil_solar_pillar',
    label:            'Solar Pillar',
    category:         'Accessory',
    equipSlot:        'Spellbook',
    activeAbilityId:  'ability_solar_pillar',
    grantedAbilities: ['ability_solar_pillar'],
    passiveEffectIds: [],
    affixPool:        ['affix_fortified', 'affix_savage'],
    dropWeight:       2,
    minLevel:         10,
    iconKey:          'icon_holy',
    meshKey:          'model_ring',
    description:      'A wide column of light. It leaves the ground hot.',
  },
  {
    // The stealth PAIR. Veil is 2.5 s and Step is 6 s with a dash, and neither is
    // worth carrying without the other — one is the setup, one is the payoff.
    id:               'sigil_shroud',
    label:            'Shroudweave',
    category:         'Accessory',
    equipSlot:        'Spellbook',
    activeAbilityId:  'ability_shroud_step',
    grantedAbilities: ['ability_shroud_step', 'ability_veil'],
    passiveEffectIds: [],
    // `affix_overclocked`, NOT an invented `affix_stealthy`: there is no stealth
    // affix in this registry, stealth is modelled as a status TAG (`Vanished`)
    // and nothing else, and a pool entry naming a template that does not exist
    // is not an error — it is a slot that silently rolls nothing, forever. Cooldown
    // reduction is also the right affix for a cloak item specifically: the cloak
    // is the thing you use off cooldown.
    affixPool:        ['affix_swift', 'affix_overclocked'],
    dropWeight:       2,
    minLevel:         8,
    iconKey:          'icon_cloak',
    meshKey:          'model_ring',
    description:      'Vanish, and vanish for good.',
  },
  {
    id:               'sigil_arcane_stride',
    label:            'Stride Sigil',
    category:         'Accessory',
    equipSlot:        'Spellbook',
    activeAbilityId:  'ability_arcane_stride',
    grantedAbilities: ['ability_arcane_stride', 'ability_waygate'],
    passiveEffectIds: [],
    affixPool:        ['affix_swift'],
    dropWeight:       3,
    minLevel:         4,
    iconKey:          'icon_arcane',
    meshKey:          'model_ring',
    description:      'A short dash, and a longer one you place yourself.',
  },
  {
    // The gold mechanic's item. `minLevel` is 1 and `dropWeight` is 0: this is
    // never rolled, because a mechanic that GIVES gold away cannot also be a
    // random drop. It is granted, never found.
    id:               'token_gilded_satchel',
    label:            'Gilded Satchel',
    category:         'Accessory',
    equipSlot:        'Spellbook',
    activeAbilityId:  'ability_gilded_toss',
    grantedAbilities: ['ability_gilded_toss'],
    passiveEffectIds: [],
    affixPool:        [],
    dropWeight:       0,
    minLevel:         1,
    iconKey:          'icon_gold',
    meshKey:          'model_ring',
    description:      'HOLD to wind up a bag of gold. Further means fuller.',
  },
  {
    // The sacrifice. Also never rolled, and the `minLevel` is high enough that a
    // beginner cannot stumble into a mechanic that reads as giving something away
    // for free. The director refuses it outright below the threshold as well.
    id:               'token_avowed_gift',
    label:            "Avowed's Gift",
    category:         'Accessory',
    equipSlot:        'Spellbook',
    activeAbilityId:  'ability_avowed_gift',
    grantedAbilities: ['ability_avowed_gift'],
    passiveEffectIds: [],
    affixPool:        [],
    dropWeight:       0,
    minLevel:         1,
    iconKey:          'icon_sacrifice',
    meshKey:          'model_ring',
    description:      'Bleed for every ally on the field.',
  },

  // ═══════════════════════════════════════════════════════════════════════════
  // THE PARTS — items for the reaction-composed abilities
  // ═══════════════════════════════════════════════════════════════════════════
  //
  // FIVE items, not five more one-per-property. The difference is the point of
  // the layer: `ability_hex_bolt` and `ability_requiem` are a PAIR, and the
  // Hexmark Codex grants both. Playing them apart is the intended experience —
  // the weak marking shot on its own does very little, and the payoff shot on
  // its own is an ordinary 26-damage ability — so an item that granted only one
  // half would ship a dead item and an item that granted only the payoff would
  // ship one that feels broken.
  //
  // This is also the first place `grantedAbilities` carries more than one entry,
  // which is the multi-grant case `sourceItemId` was designed for: two
  // projectiles in flight from the same item, released together.
  {
    id:               'sigil_death_bolt',
    label:            'Death Coil',
    category:         'Accessory',
    equipSlot:        'Spellbook',
    activeAbilityId:  'ability_death_bolt',
    grantedAbilities: ['ability_death_bolt'],
    passiveEffectIds: [],
    affixPool:        ['affix_savage'],
    dropWeight:       2,
    minLevel:         7,
    iconKey:          'icon_shadow',
    meshKey:          'model_ring',
    description:      'A bolt that marks, chains and leaves fire.',
  },
  {
    id:               'sigil_grasp_of_void',
    label:            'Grasp Seal',
    category:         'Accessory',
    equipSlot:        'Spellbook',
    activeAbilityId:  'ability_grasp_of_void',
    grantedAbilities: ['ability_grasp_of_void'],
    passiveEffectIds: [],
    affixPool:        ['affix_swift', 'affix_vampiric'],
    dropWeight:       2,
    minLevel:         6,
    iconKey:          'icon_shadow',
    meshKey:          'model_ring',
    description:      'Drags a target to you. You follow.',
  },
  {
    id:               'sigil_repulsor_burst',
    label:            'Repulsor Core',
    category:         'Accessory',
    equipSlot:        'Spellbook',
    activeAbilityId:  'ability_repulsor_burst',
    grantedAbilities: ['ability_repulsor_burst'],
    passiveEffectIds: [],
    affixPool:        ['affix_fortified', 'affix_lifesurge'],
    dropWeight:       2,
    minLevel:         6,
    iconKey:          'icon_physical',
    meshKey:          'model_ring',
    description:      'A blast that throws everything back and shields you.',
  },
  {
    // THE MULTI-GRANT ITEM. Two abilities, one item, and they are useless apart
    // — which is the only honest reason to ship them together.
    id:               'codex_hexmark',
    label:            'Hexmark Codex',
    category:         'Accessory',
    equipSlot:        'Spellbook',
    activeAbilityId:  'ability_hex_bolt',
    grantedAbilities: ['ability_hex_bolt', 'ability_requiem'],
    passiveEffectIds: [],
    affixPool:        ['affix_swift', 'affix_savage'],
    dropWeight:       2,
    minLevel:         9,
    iconKey:          'icon_arcane',
    meshKey:          'model_ring',
    description:      'A weak marking bolt, and a heavy shot that punishes marks.',
  },

  // ═══════════════════════════════════════════════════════════════════════════
  // THE TEN — one item per motion ability
  // ═══════════════════════════════════════════════════════════════════════════
  //
  // Each grants EXACTLY ONE ability, and that one-to-one shape is the point of
  // the arrangement: it makes `sourceItemId` unambiguous, so unequipping the
  // Orbital Sigil despawns the wards and nothing else. A single item granting
  // three abilities would still work, but the debug question "which item is
  // that shard from" would have three answers.
  //
  // `equipSlot: 'Spellbook'` for all ten, NOT `'None'`. `equip()` refuses a
  // `None` slot outright, so an accessory-shaped item carrying `None` can never
  // be equipped and its grant would never register — the ability would exist in
  // the registry, appear in the tooltip, and do nothing. The three existing
  // `None` accessories have exactly that problem already; these ten are not
  // going to be the fourth, fifth and sixth.
  //
  // `activeAbilityId` is set to the granted ability as well, so the existing
  // `activateSlot` path ALSO works and the item is usable before the grant
  // wiring is exercised. The grant exists for the zero-leak ownership, not for
  // the cast.
  {
    id:               'sigil_orbital_wards',
    label:            'Orbital Sigil',
    category:         'Accessory',
    equipSlot:        'Spellbook',
    activeAbilityId:  'ability_orbital_wards',
    grantedAbilities: ['ability_orbital_wards'],
    passiveEffectIds: [],
    affixPool:        ['affix_swift', 'affix_fortified'],
    dropWeight:       2,
    minLevel:         5,
    iconKey:          'icon_arcane',
    meshKey:          'model_ring',
    description:      'Three wards orbit you, burning whatever they touch.',
  },
  {
    id:               'sigil_aether_turret',
    label:            'Aether Drone',
    category:         'Accessory',
    equipSlot:        'Spellbook',
    activeAbilityId:  'ability_aether_turret',
    grantedAbilities: ['ability_aether_turret'],
    passiveEffectIds: [],
    affixPool:        ['affix_swift', 'affix_savage'],
    dropWeight:       2,
    minLevel:         7,
    iconKey:          'icon_arcane',
    meshKey:          'model_ring',
    description:      'A hovering drone rains shards straight down.',
  },
  {
    id:               'sigil_seeking_missiles',
    label:            'Seeker Cluster',
    category:         'Accessory',
    equipSlot:        'Spellbook',
    activeAbilityId:  'ability_seeking_missiles',
    grantedAbilities: ['ability_seeking_missiles'],
    passiveEffectIds: [],
    affixPool:        ['affix_savage', 'affix_swift'],
    dropWeight:       2,
    minLevel:         8,
    iconKey:          'icon_fire',
    meshKey:          'model_ring',
    description:      'Five missiles that curve toward the nearest enemy.',
  },
  {
    id:               'sigil_stormlance',
    label:            'Stormlance',
    category:         'Accessory',
    equipSlot:        'Spellbook',
    activeAbilityId:  'ability_stormlance',
    grantedAbilities: ['ability_stormlance'],
    passiveEffectIds: [],
    affixPool:        ['affix_savage'],
    dropWeight:       3,
    minLevel:         4,
    iconKey:          'icon_lightning',
    meshKey:          'model_ring',
    description:      'A bolt that punches through three enemies.',
  },
  {
    id:               'sigil_cinder_vortex',
    label:            'Cinder Brand',
    category:         'Accessory',
    equipSlot:        'Spellbook',
    activeAbilityId:  'ability_cinder_vortex',
    grantedAbilities: ['ability_cinder_vortex'],
    passiveEffectIds: [],
    affixPool:        ['affix_savage', 'affix_fortified'],
    dropWeight:       3,
    minLevel:         5,
    iconKey:          'icon_fire',
    meshKey:          'model_ring',
    description:      'A burning field follows nothing and hurts everything.',
  },
  {
    id:               'sigil_frostbound_aura',
    label:            'Frostbound Sigil',
    category:         'Accessory',
    equipSlot:        'Spellbook',
    activeAbilityId:  'ability_frostbound_aura',
    grantedAbilities: ['ability_frostbound_aura'],
    passiveEffectIds: [],
    affixPool:        ['affix_swift'],
    dropWeight:       3,
    minLevel:         4,
    iconKey:          'icon_ice',
    meshKey:          'model_ring',
    description:      'Twin counter-rotating ice rings that chill on contact.',
  },
  {
    id:               'sigil_chain_scythe',
    label:            'Scythe of Chains',
    category:         'Accessory',
    equipSlot:        'Spellbook',
    activeAbilityId:  'ability_chain_scythe',
    grantedAbilities: ['ability_chain_scythe'],
    passiveEffectIds: [],
    affixPool:        ['affix_savage', 'affix_swift'],
    dropWeight:       3,
    minLevel:         3,
    iconKey:          'icon_physical',
    meshKey:          'model_ring',
    description:      'A wide fan of seven blades.',
  },
  {
    id:               'sigil_warding_totem',
    label:            'Totemic Ward',
    category:         'Accessory',
    equipSlot:        'Spellbook',
    activeAbilityId:  'ability_warding_totem',
    grantedAbilities: ['ability_warding_totem'],
    passiveEffectIds: [],
    affixPool:        ['affix_fortified'],
    dropWeight:       2,
    minLevel:         6,
    iconKey:          'icon_arcane',
    meshKey:          'model_ring',
    description:      'A planted totem that fires at whatever comes close.',
  },
  {
    id:               'sigil_rupture_charge',
    label:            'Rupture Seal',
    category:         'Accessory',
    equipSlot:        'Spellbook',
    activeAbilityId:  'ability_rupture_charge',
    grantedAbilities: ['ability_rupture_charge'],
    passiveEffectIds: [],
    affixPool:        ['affix_swift'],
    dropWeight:       3,
    minLevel:         3,
    iconKey:          'icon_physical',
    meshKey:          'model_ring',
    description:      'Ten flat shards in every direction. Sidestep the plane.',
  },
  {
    id:               'sigil_glacial_prison',
    label:            'Glacial Sigil',
    category:         'Accessory',
    equipSlot:        'Spellbook',
    activeAbilityId:  'ability_glacial_prison',
    grantedAbilities: ['ability_glacial_prison'],
    passiveEffectIds: [],
    affixPool:        ['affix_savage', 'affix_fortified'],
    dropWeight:       2,
    minLevel:         9,
    iconKey:          'icon_ice',
    meshKey:          'model_ring',
    description:      'A slow drifting orb that chills everything it passes through.',
  },

  // ── 70s Tropical Horror Tomes ──
  // Grants the right to cast the matching Tropical Horror skill.
  {
    id:               'tome_it_follows',
    label:            'Tome of "It Follows"',
    category:         'Tome',
    equipSlot:        'Spellbook',
    activeAbilityId:  'ability_it_follows',
    passiveEffectIds: [],
    affixPool:        ['affix_savage', 'affix_swift', 'affix_vampiric'],
    dropWeight:       1,
    minLevel:         5,
    iconKey:          'icon_shadow',
    meshKey:          'model_tome_dark',
    description:      'A leather-bound grimoire that summons a relentless pursuer.',
  },
  {
    id:               'tome_crash_zoom',
    label:            "Tome of 'Crash-Zoom'",
    category:         'Tome',
    equipSlot:        'Spellbook',
    activeAbilityId:  'ability_crash_zoom',
    passiveEffectIds: [],
    affixPool:        ['affix_swift', 'affix_volatile'],
    dropWeight:       1,
    minLevel:         3,
    iconKey:          'icon_speed',
    meshKey:          'model_tome_dark',
    description:      'Pages that hum with speed. Grants the right to cast Crash-Zoom.',
  },
  {
    id:               'tome_hallucinogenic_spore',
    label:            'Tome of Hallucinogenic Spore',
    category:         'Tome',
    equipSlot:        'Spellbook',
    activeAbilityId:  'ability_hallucinogenic_spore',
    passiveEffectIds: [],
    affixPool:        ['affix_savage', 'affix_reinforced', 'affix_corrupted'],
    dropWeight:       1,
    minLevel:         7,
    iconKey:          'icon_spore',
    meshKey:          'model_tome_dark',
    description:      'Pressed spores between vellum. Causes targets to see false enemies.',
  },
  {
    id:               'tome_cursed_coconut',
    label:            'Tome of Cursed Coconut',
    category:         'Tome',
    equipSlot:        'Spellbook',
    activeAbilityId:  'ability_cursed_coconut',
    passiveEffectIds: [],
    affixPool:        ['affix_volatile', 'affix_staggering', 'affix_savage'],
    dropWeight:       1,
    minLevel:         4,
    iconKey:          'icon_coconut',
    meshKey:          'model_tome_dark',
    description:      'A coconut pressed into parchment. Explodes on impact.',
  },
  {
    id:               'tome_voodoo_radio',
    label:            'Tome of Voodoo Radio',
    category:         'Tome',
    equipSlot:        'Spellbook',
    activeAbilityId:  'ability_voodoo_radio',
    passiveEffectIds: [],
    affixPool:        ['affix_swift', 'affix_overclocked', 'affix_lifesurge'],
    dropWeight:       1,
    minLevel:         6,
    iconKey:          'icon_radio',
    meshKey:          'model_tome_dark',
    description:      'Broadcasts eerie voices that draw nearby mobs.',
  },
  {
    id:               'tome_ragdoll_slip',
    label:            'Tome of Ragdoll-Slip',
    category:         'Tome',
    equipSlot:        'Spellbook',
    activeAbilityId:  'ability_ragdoll_slip',
    passiveEffectIds: [],
    affixPool:        ['affix_savage', 'affix_chilling', 'affix_staggering'],
    dropWeight:       1,
    minLevel:         4,
    iconKey:          'icon_slip',
    meshKey:          'model_tome_dark',
    description:      'Causes the target to lose footing and slide.',
  },
  {
    id:               'tome_mirrored_dimension',
    label:            'Tome of Mirrored Dimension',
    category:         'Tome',
    equipSlot:        'Spellbook',
    activeAbilityId:  'ability_mirrored_dimension',
    passiveEffectIds: [],
    affixPool:        ['affix_overclocked', 'affix_bastion', 'affix_fortified'],
    dropWeight:       1,
    minLevel:         8,
    iconKey:          'icon_mirror',
    meshKey:          'model_tome_dark',
    description:      'Flips the world horizontally for a few seconds.',
  },

  // ── Social / Meme Tomes ──
  {
    id:               'tome_distress_rocket',
    label:            'Tome of Distress Rocket',
    category:         'Tome',
    equipSlot:        'Spellbook',
    activeAbilityId:  'ability_distress_rocket',
    passiveEffectIds: [],
    affixPool:        ['affix_savage', 'affix_lifesurge'],
    dropWeight:       1,
    minLevel:         6,
    iconKey:          'icon_rocket',
    meshKey:          'model_tome_dark',
    description:      'Summons nearby allies to your position.',
  },
  {
    id:               'tome_ego_banner',
    label:            'Tome of Ego Banner',
    category:         'Tome',
    equipSlot:        'Spellbook',
    activeAbilityId:  'ability_ego_banner',
    passiveEffectIds: [],
    affixPool:        ['affix_reinforced', 'affix_vampiric', 'affix_bastion'],
    dropWeight:       1,
    minLevel:         4,
    iconKey:          'icon_banner',
    meshKey:          'model_tome_dark',
    description:      'Draws aggro with a planted banner.',
  },
  {
    id:               'tome_cursed_bait',
    label:            'Tome of Cursed Bait',
    category:         'Tome',
    equipSlot:        'Spellbook',
    activeAbilityId:  'ability_cursed_bait',
    passiveEffectIds: [],
    affixPool:        ['affix_volatile', 'affix_corrupted', 'affix_staggering'],
    dropWeight:       1,
    minLevel:         5,
    iconKey:          'icon_bait',
    meshKey:          'model_tome_dark',
    description:      'Attracts all nearby mobs to a single point.',
  },
  {
    id:               'tome_soul_tether',
    label:            'Tome of Soul Tether',
    category:         'Tome',
    equipSlot:        'Spellbook',
    activeAbilityId:  'ability_soul_tether',
    passiveEffectIds: [],
    affixPool:        ['affix_lifesurge', 'affix_reinforced', 'affix_vampiric'],
    dropWeight:       1,
    minLevel:         7,
    iconKey:          'icon_tether',
    meshKey:          'model_tome_dark',
    description:      'Shares damage between two tethered players.',
  },
  {
    id:               'tome_herd_rodeo',
    label:            'Tome of Herd Rodeo',
    category:         'Tome',
    equipSlot:        'Spellbook',
    activeAbilityId:  'ability_herd_rodeo',
    passiveEffectIds: [],
    affixPool:        ['affix_swift', 'affix_overclocked', 'affix_volatile'],
    dropWeight:       1,
    minLevel:         6,
    iconKey:          'icon_rodeo',
    meshKey:          'model_tome_dark',
    description:      'Forces nearby mobs to follow you.',
  },

  // ── Lore: Halberd of the Eclipse ────────────────────────────────────────
  // A polearm forged from blackened sun-iron. Its blade drinks the light
  // around it, leaving a corona of shadow that lingers after each strike.
  {
    id:               'halberd_eclipse',
    label:            'Halberd of the Eclipse',
    category:         'Weapon',
    equipSlot:        'Primary',
    activeAbilityId:  'ability_shield_dash',
    passiveEffectIds: ['stat_pistol_accuracy'],
    affixPool:        ['affix_savage', 'affix_reinforced', 'affix_bastion'],
    dropWeight:       2,
    minLevel:         12,
    iconKey:          'icon_halberd',
    meshKey:          'model_halberd',
    description:      'Reach weapon that eclipses the sun with every swing.',
  },

  // ── Lore: Tome of Ice ───────────────────────────────────────────────────
  // Bound in frost-rime vellum, this tome hums with the cold of a dead star.
  // Its pages never thaw, even in dragonfire.
  {
    id:               'tome_ice',
    label:            'Tome of Ice',
    category:         'Tome',
    equipSlot:        'Spellbook',
    activeAbilityId:  'ability_ice_lance',
    passiveEffectIds: [],
    affixPool:        ['affix_volatile', 'affix_corrupted', 'affix_staggering'],
    dropWeight:       2,
    minLevel:         10,
    iconKey:          'icon_tome_ice',
    meshKey:          'model_tome_ice',
    description:      'Unleashes a lance of absolute-zero frost.',
  },

  // ── Lore: Sigil of the Hollow King ─────────────────────────────────────
  // A bone-white sigil carved from the first grave. It does not cast — it
  // remembers, and the dead answer its call.
  {
    id:               'sigil_hollow_king',
    label:            'Sigil of the Hollow King',
    category:         'Sigil',
    equipSlot:        'Secondary',
    activeAbilityId:  'ability_summon_skeleton',
    passiveEffectIds: [],
    affixPool:        ['affix_vampiric', 'affix_corrupted', 'affix_lifesurge'],
    dropWeight:       1,
    minLevel:         8,
    iconKey:          'icon_sigil_bone',
    meshKey:          'model_sigil_bone',
    description:      'Calls skeletal guardians from the hollow earth.',
  },

  // ── Lore: Emberbrand Wand ──────────────────────────────────────────────
  // A wand of heartwood with a coal at its tip that never cools. Sparks
  // leap from it unbidden, as if the wood itself remembers burning.
  {
    id:               'wand_emberbrand',
    label:            'Emberbrand Wand',
    category:         'Wand',
    equipSlot:        'Secondary',
    activeAbilityId:  'ability_fireball',
    passiveEffectIds: [],
    affixPool:        ['affix_swift', 'affix_overclocked', 'affix_volatile'],
    dropWeight:       3,
    minLevel:         5,
    iconKey:          'icon_wand',
    meshKey:          'model_wand',
    description:      'Hurls a ball of unquenchable flame.',
  },

  // ── Lore: Voidfathom Cloak ─────────────────────────────────────────────
  // Not an armour, not a weapon — a fold of nothing worn on the shoulders.
  // Grants no active ability, but its passive effects cling to the wearer.
  {
    id:               'cloak_voidfathom',
    label:            'Voidfathom Cloak',
    category:         'Armour',
    equipSlot:        'Secondary',
    activeAbilityId:  'ability_shroud_step',
    passiveEffectIds: [],
    affixPool:        ['affix_reinforced', 'affix_bastion', 'affix_lifesurge'],
    dropWeight:       1,
    minLevel:         15,
    iconKey:          'icon_cloak',
    meshKey:          'model_cloak',
    description:      'Step between shadows; the void remembers your name.',
  },

  // ── Lore: Stormcaller Horn ─────────────────────────────────────────────
  // Carved from the horn of a sky-beast. Blowing it does not make sound —
  // it makes lightning answer.
  {
    id:               'horn_stormcaller',
    label:            'Stormcaller Horn',
    category:         'Horn',
    equipSlot:        'Secondary',
    activeAbilityId:  'ability_lightning_chain',
    passiveEffectIds: [],
    affixPool:        ['affix_overclocked', 'affix_volatile', 'affix_staggering'],
    dropWeight:       1,
    minLevel:         11,
    iconKey:          'icon_horn',
    meshKey:          'model_horn',
    description:      'Chain lightning leaps from target to target.',
  },

  // ── Lore: Corona Ring ──────────────────────────────────────────────────
  // A band of eclipsed gold set with a shard of voidglass. Wearing it lets
  // the bearer pull darkness into a burning halo around themselves.
  {
    id:               'ring_corona',
    label:            'Corona Ring',
    category:         'Ring',
    equipSlot:        'Ring1',
    activeAbilityId:  'ability_void_corona',
    passiveEffectIds: [],
    affixPool:        ['affix_reinforced', 'affix_bastion', 'affix_vampiric'],
    dropWeight:       1,
    minLevel:         14,
    iconKey:          'icon_ring',
    meshKey:          'model_ring',
    description:      'A halo of voidflame that sears all who draw too near.',
  },

  // ── Lore: Frostbite Choker ─────────────────────────────────────────────
  // Carved from a glacier's heart. The air around it crystallizes, and breath
  // turns to mist even in high summer.
  {
    id:               'choker_frostbite',
    label:            'Frostbite Choker',
    category:         'Necklace',
    equipSlot:        'Secondary',
    activeAbilityId:  'ability_permafrost_aura',
    passiveEffectIds: [],
    affixPool:        ['affix_reinforced', 'affix_swift', 'affix_lifesurge'],
    dropWeight:       1,
    minLevel:         13,
    iconKey:          'icon_choker',
    meshKey:          'model_choker',
    description:      'Wear winter around your throat; let it radiate outward.',
  },

  // ── Lore: Duskblade ─────────────────────────────────────────────────────
  // A shortsword quenched in midnight. Its edge never catches the light, and
  // neither does its wielder — until the strike lands.
  {
    id:               'blade_dusk',
    label:            'Duskblade',
    category:         'Weapon',
    equipSlot:        'Secondary',
    activeAbilityId:  'ability_grave_walk',
    passiveEffectIds: [],
    affixPool:        ['affix_savage', 'affix_volatile', 'affix_staggering'],
    dropWeight:       2,
    minLevel:         9,
    iconKey:          'icon_dagger',
    meshKey:          'model_dagger',
    description:      'Step through shadow; strike where no light reaches.',
  },

  // ── Lore: Sun-forged Mace ───────────────────────────────────────────────
  // Beaten from a meteoric star. Blows ring like a bell, and the sound
  // leaves enemies deafened and burning.
  {
    id:               'mace_sunforged',
    label:            'Sun-forged Mace',
    category:         'Weapon',
    equipSlot:        'Primary',
    activeAbilityId:  'ability_thunderclap',
    passiveEffectIds: [],
    affixPool:        ['affix_savage', 'affix_reinforced', 'affix_bastion'],
    dropWeight:       2,
    minLevel:         10,
    iconKey:          'icon_mace',
    meshKey:          'model_mace',
    description:      'Heavy enough to fell a tree; hot enough to melt steel.',
  },

  // ── Lore: Whispering Skull ──────────────────────────────────────────────
  // Not bone, but memory shaped into bone. It murmurs the names of the dead
  // and, given leave, calls them back to fight.
  {
    id:               'skull_whispering',
    label:            'Whispering Skull',
    category:         'Sigil',
    equipSlot:        'Spellbook',
    activeAbilityId:  'ability_bone_nova',
    passiveEffectIds: [],
    affixPool:        ['affix_corrupted', 'affix_vampiric', 'affix_lifesurge'],
    dropWeight:       1,
    minLevel:         12,
    iconKey:          'icon_skull',
    meshKey:          'model_skull',
    description:      'The dead have much to say — and now, much to do.',
  },
];

// ─────────────────────────────────────────────────────────────────────────────
// 4.  RAW REGISTRY OBJECT
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Flat, JSON-serialisable registry.  Can be replaced wholesale by loading a
 * JSON config file from a server / editor tool.
 */
export const DATA_REGISTRY = {
  abilities: ABILITIES as readonly AbilityTemplate[],
  effects:   EFFECTS   as readonly EffectTemplate[],
  items:     ITEMS     as readonly ItemTemplate[],
} as const;

// ─────────────────────────────────────────────────────────────────────────────
// 5.  DataRegistry CLASS  — O(1) lookup  +  hot-patch support
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Runtime wrapper around DATA_REGISTRY.
 *
 * Creates O(1) lookup Maps at construction.  Call `patch*()` methods to add
 * or override individual entries at runtime (e.g. from a mod or live editor).
 */
export class DataRegistry {
  private readonly abilities = new Map<string, AbilityTemplate>();
  private readonly effects   = new Map<string, EffectTemplate>();
  private readonly items     = new Map<string, ItemTemplate>();

  constructor(raw = DATA_REGISTRY) {
    for (const a of raw.abilities) this.abilities.set(a.id, a);
    for (const e of raw.effects)   this.effects.set(e.id, e);
    for (const i of raw.items)     this.items.set(i.id, i);
  }

  // ── Lookups ───────────────────────────────────────────────────────────────

  getAbility(id: string): AbilityTemplate | undefined {
    return this.abilities.get(id);
  }

  getEffect(id: string): EffectTemplate | undefined {
    return this.effects.get(id);
  }

  getItem(id: string): ItemTemplate | undefined {
    return this.items.get(id);
  }

  listAbilities(): AbilityTemplate[]  { return [...this.abilities.values()]; }
  listEffects():   EffectTemplate[]   { return [...this.effects.values()]; }
  listItems():     ItemTemplate[]     { return [...this.items.values()]; }

  // ── Hot-patching ──────────────────────────────────────────────────────────

  /** Register or override a single ability template at runtime. */
  patchAbility(template: AbilityTemplate): void { this.abilities.set(template.id, template); }
  patchEffect(template: EffectTemplate):   void { this.effects.set(template.id, template); }
  patchItem(template: ItemTemplate):       void { this.items.set(template.id, template); }

  /**
   * Bulk-load all entries from a JSON-compatible plain object.
   * Useful for loading a server-provided data pack.
   */
  loadPack(pack: Partial<typeof DATA_REGISTRY>): void {
    for (const a of pack.abilities ?? []) this.patchAbility(a);
    for (const e of pack.effects   ?? []) this.patchEffect(e);
    for (const i of pack.items     ?? []) this.patchItem(i);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// 6.  ARCHITECTURE DEMO — "Level 5 Savage Pistol"
// ─────────────────────────────────────────────────────────────────────────────

/**
 * This function is purely documentary: it shows how the systems compose to
 * generate a named item instance and compute its final stats.
 *
 * Call it from the browser console with `import { demonstrateGAS } from '…'`
 * to see the log output.
 */
export function demonstrateGAS(): void {
  const registry = new DataRegistry();

  // ── Step 1: look up the base template ─────────────────────────────────────
  const pistolTemplate = registry.getItem('base_pistol')!;

  // ── Step 2: build the "Savage" affix (rolled at Major tier, 1.0× value) ──
  const savageAffix: ItemAffix = {
    templateId:     'affix_savage',
    tier:           'Major' as AffixTier,
    rollMultiplier: 1.0,   // exact base value of the affix
  };

  // ── Step 3: create the ItemInstance (UUID normally from crypto.randomUUID)─
  const savagePistol: ItemInstance = {
    uuid:         'demo-uuid-savage-pistol-lvl5',
    templateId:   pistolTemplate.id,
    level:        5,
    rarity:       'Magic' as Rarity,
    affixes:      [savageAffix],
    currentAmmo:  pistolTemplate.magazineSize,
    reserveAmmo:  pistolTemplate.reserveAmmoCap,
    lastModified: Engine.time.now(),
  };

  console.groupCollapsed('[GAS Demo] Level 5 Savage Pistol');
  console.log('Instance:', savagePistol);

  // ── Step 4: resolve all passive effects this item contributes ─────────────
  const baseEffects   = pistolTemplate.passiveEffectIds.map((id) => registry.getEffect(id)!);
  const affixEffects  = savagePistol.affixes.map((a) => {
    const tpl = registry.getEffect(a.templateId)!;
    return { affix: a, template: tpl };
  });

  console.log('Base passive effects:', baseEffects.map((e) => e.label));
  console.log('Affix effects:', affixEffects.map(({ template, affix }) =>
    `${template.label} ×${affix.rollMultiplier} [${affix.tier}]`
  ));

  // ── Step 5: calculate the final DamageMultiplier ──────────────────────────
  //   Base value = 1.0
  //   stat_pistol_accuracy  → MultiplyBase ×1.05  → 1.0 × 1.05  = 1.05
  //   affix_savage          → MultiplyBase ×1.15  → 1.05 × 1.15 = 1.2075  (approx)
  let dmgMul = 1.0;
  for (const e of baseEffects) {
    for (const m of e.modifiers) {
      if (m.attribute !== 'DamageMultiplier') continue;
      if (m.op === 'MultiplyBase')  dmgMul *= m.value;
      if (m.op === 'Add')           dmgMul += m.value;
    }
  }
  for (const { template, affix } of affixEffects) {
    for (const m of template.modifiers) {
      if (m.attribute !== 'DamageMultiplier') continue;
      const effectiveValue = m.op === 'Add'
        ? m.value * affix.rollMultiplier
        : m.value;   // multiplicative mods snap to discrete tiers
      if (m.op === 'MultiplyBase')   dmgMul *= effectiveValue;
      if (m.op === 'MultiplyTotal')  dmgMul *= effectiveValue;
      if (m.op === 'Add')            dmgMul += effectiveValue;
    }
  }

  // ── Step 6: resolve the active ability and apply multiplier ───────────────
  const ability    = registry.getAbility(savagePistol.abilityIdOverride ?? pistolTemplate.activeAbilityId)!;
  const finalDmg   = Math.round(ability.damage * dmgMul);

  console.log(`Active ability: ${ability.label} (base ${ability.damage} damage)`);
  console.log(`Final DamageMultiplier: ${dmgMul.toFixed(4)}`);
  console.log(`→ Effective damage per shot: ${finalDmg}`);
  console.groupEnd();
}

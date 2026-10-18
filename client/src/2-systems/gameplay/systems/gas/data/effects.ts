/**
 * effects.ts
 * ╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝
 *
 * Pure data: every EffectTemplate in the registry. Extracted from DataRegistry.ts
 * so balancing edits never touch the runtime class. No behaviour changes — the
 * array and every entry are identical.
 */

import type { EffectTemplate } from '../CombatTypes';

export const EFFECTS: EffectTemplate[] = [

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

  // ── Status effects — Slippery (lose footing, slide uncontrollably) ────────
  {
    id:        'status_slippery',
    label:     'Slippery',
    kind:      'Duration',
    duration:  3,
    modifiers: [{ attribute: 'MoveSpeed', op: 'MultiplyTotal', value: 1.4 }],
    tags:      ['Slippery', 'Crowd Control'],
    description: 'Lose footing and slide uncontrollably for 3 s',
    iconKey:   'icon_slip',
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

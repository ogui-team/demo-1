import type { ItemTemplate } from '../CombatTypes';

export const ITEMS: ItemTemplate[] = [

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

  // ── Frost Nova Tome (Arcanist signature) ──────────────────────────────────
  // Granted by the Arcanist archetype's startItems and bound to the signature
  // ability `ability_frost_nova`. The archetype names it but the template was
  // missing, so the item existed in the loadout yet resolved to nothing and the
  // tome sat in the backpack as a dead entry. Adding it here closes that seam:
  // the item now grants the same signature ability the class already arms.
  {
    id:               'tome_frost_nova',
    label:            'Tome of Frost Nova',
    category:         'Tome',
    equipSlot:        'Spellbook',
    activeAbilityId:  'ability_frost_nova',
    grantedAbilities: ['ability_frost_nova'],
    passiveEffectIds: ['stat_tome_mana_bonus'],
    affixPool:        ['affix_swift', 'affix_chilling'],
    dropWeight:       2,
    minLevel:         1,
    iconKey:          'icon_ice',
    meshKey:          'model_tome_dark',
    description:      'Burst of frost that chills everyone around you.',
  },

  // ── Fireball Tome (Frontier skill tome) ─────────────────────────────
  // Grants `ability_fireball` (Projectile, Fire). The archetype does not start
  // with it; it enters play through drops / loot / the skill-totem flow. Cost is
  // 0 because the fireball is gated by the `HasFireball` requiredTag rather than
  // by mana — see `ability_fireball` in abilities.ts.
  {
    id:               'tome_fireball',
    label:            'Tome of Fireball',
    category:         'Tome',
    equipSlot:        'Spellbook',
    activeAbilityId:  'ability_fireball',
    grantedAbilities: ['ability_fireball'],
    grantedConditionTags: ['HasFireball'],
    passiveEffectIds: ['stat_tome_mana_bonus'],
    affixPool:        ['affix_swift', 'affix_volatile'],
    dropWeight:       2,
    minLevel:         3,
    iconKey:          'icon_fire',
    meshKey:          'model_tome_dark',
    description:      'Launches a fireball that explodes on impact.',
  },

  // ── Poison Seed Tome (Frontier skill tome) ──────────────────────────
  // Grants `ability_poison_nova` (AoE Poison DoT). Its mana cost scales as a
  // fraction of MaxMana (costPctOfMaxMana), so a high-INT caster pays more total
  // mana but draws from a larger pool.
  {
    id:               'tome_poison_seed',
    label:            'Tome of Poison Seed',
    category:         'Tome',
    equipSlot:        'Spellbook',
    activeAbilityId:  'ability_poison_nova',
    grantedAbilities: ['ability_poison_nova'],
    passiveEffectIds: ['stat_tome_mana_bonus'],
    affixPool:        ['affix_chilling', 'affix_reinforced'],
    dropWeight:       2,
    minLevel:         3,
    iconKey:          'icon_nature',
    meshKey:          'model_tome_dark',
    description:      'A seed pressed between parchment. Sprouts a lingering poison cloud.',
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

  // ── Melee weapons (no magazine, no reload) ──────────────────────────────────
  // Melee attacks are handled by WeaponSystem.fireHitscan with magazineSize -1,
  // so they carry no activeAbilityId — the toolbar equips them directly and the
  // swing lands through the weapon definition's range/damage/stagger.
  {
    id:               'weapon_macuahuitl',
    label:            'Macuahuitl',
    category:         'Weapon',
    equipSlot:        'Primary',
    activeAbilityId:  null as unknown as string,
    passiveEffectIds: [],
    affixPool:        ['affix_savage', 'affix_staggering'],
    magazineSize:     -1,
    reserveAmmoCap:   -1,
    reloadTime:       0,
    dropWeight:       6,
    minLevel:         1,
    iconKey:          'icon_macuahuitl',
    meshKey:          'model_macuahuitl',
    description:      'Obsidian-edged blade. Heavy swing, heavy stagger.',
  },
  {
    id:               'weapon_shortsword',
    label:            'Frontier Shortsword',
    category:         'Weapon',
    equipSlot:        'Primary',
    activeAbilityId:  null as unknown as string,
    passiveEffectIds: [],
    affixPool:        ['affix_savage', 'affix_swift'],
    magazineSize:     -1,
    reserveAmmoCap:   -1,
    reloadTime:       0,
    dropWeight:       6,
    minLevel:         1,
    iconKey:          'icon_shortsword',
    meshKey:          'model_shortsword',
    description:      'Quick blade. Fast swings, light stagger.',
  },
  {
    id:               'weapon_longsword',
    label:            'Crown Longsword',
    category:         'Weapon',
    equipSlot:        'Primary',
    activeAbilityId:  null as unknown as string,
    passiveEffectIds: [],
    affixPool:        ['affix_savage', 'affix_staggering', 'affix_reinforced'],
    magazineSize:     -1,
    reserveAmmoCap:   -1,
    reloadTime:       0,
    dropWeight:       4,
    minLevel:         3,
    iconKey:          'icon_longsword',
    meshKey:          'model_longsword',
    description:      'Long reach, heavy cleave. The slowest swing of the blades.',
  },
  {
    id:               'weapon_dagger',
    label:            'Mercenary Dagger',
    category:         'Weapon',
    equipSlot:        'Primary',
    activeAbilityId:  null as unknown as string,
    passiveEffectIds: [],
    affixPool:        ['affix_swift', 'affix_piercing'],
    magazineSize:     -1,
    reserveAmmoCap:   -1,
    reloadTime:       0,
    dropWeight:       6,
    minLevel:         1,
    iconKey:          'icon_dagger',
    meshKey:          'model_dagger',
    description:      'Fastest melee in the game. Low damage, low stagger.',
  },
  {
    id:               'weapon_club',
    label:            'War Club',
    category:         'Weapon',
    equipSlot:        'Primary',
    activeAbilityId:  null as unknown as string,
    passiveEffectIds: [],
    affixPool:        ['affix_staggering', 'affix_reinforced'],
    magazineSize:     -1,
    reserveAmmoCap:   -1,
    reloadTime:       0,
    dropWeight:       5,
    minLevel:         2,
    iconKey:          'icon_club',
    meshKey:          'model_club',
    description:      'Blunt impact. Highest stagger of the melee line.',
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

  // ── Blood-mage Tome ─────────────────────────────────────────────────────
  {
    id:               'tome_blood_mage',
    label:            'Tome of Blood',
    category:         'Tome',
    equipSlot:        'Spellbook',
    activeAbilityId:  null as unknown as string,
    passiveEffectIds: ['stat_tome_mana_bonus'],
    affixPool:        ['affix_vampiric', 'affix_volatile'],
    dropWeight:       2,
    minLevel:         12,
    iconKey:          'icon_blood',
    meshKey:          'model_tome_dark',
    description:      'Trade your health for devastating blood magic.',
  },

  // ── Arcane Archer Tome ──────────────────────────────────────────────────
  {
    id:               'tome_arcane_archer',
    label:            "Arcanist's Longbow",
    category:         'Tome',
    equipSlot:        'Spellbook',
    activeAbilityId:  null as unknown as string,
    passiveEffectIds: ['stat_tome_mana_bonus'],
    affixPool:        ['affix_piercing', 'affix_chilling'],
    dropWeight:       2,
    minLevel:         10,
    iconKey:          'icon_arcane',
    meshKey:          'model_tome_dark',
    description:      'Fires arcane bolts that pierce through enemy ranks.',
  },

  // ── Necromancer Tome ────────────────────────────────────────────────────
  {
    id:               'tome_necromancer',
    label:            'Grimoire of Death',
    category:         'Tome',
    equipSlot:        'Spellbook',
    activeAbilityId:  null as unknown as string,
    passiveEffectIds: ['stat_tome_mana_bonus'],
    affixPool:        ['affix_corrupted', 'affix_lifesurge'],
    dropWeight:       2,
    minLevel:         14,
    iconKey:          'icon_death',
    meshKey:          'model_tome_dark',
    description:      'Command the dead to fight for you.',
  },

  // ── Paladin Tome ────────────────────────────────────────────────────────
  {
    id:               'tome_paladin',
    label:            'Codex of Light',
    category:         'Tome',
    equipSlot:        'Spellbook',
    activeAbilityId:  null as unknown as string,
    passiveEffectIds: ['stat_tome_mana_bonus', 'stat_base_health'],
    affixPool:        ['affix_fortified', 'affix_bastion'],
    dropWeight:       2,
    minLevel:         11,
    iconKey:          'icon_holy',
    meshKey:          'model_tome_dark',
    description:      'Channel holy light to heal and protect allies.',
  },

  // ── Berserker Tome ──────────────────────────────────────────────────────
  {
    id:               'tome_berserker',
    label:            'Tome of Rage',
    category:         'Tome',
    equipSlot:        'Spellbook',
    activeAbilityId:  null as unknown as string,
    passiveEffectIds: ['stat_tome_mana_bonus'],
    affixPool:        ['affix_staggering', 'affix_overclocked'],
    dropWeight:       2,
    minLevel:         10,
    iconKey:          'icon_rage',
    meshKey:          'model_tome_dark',
    description:      'Enter a berserk frenzy, trading defense for overwhelming power.',
  },

  // ── Druid Tome ──────────────────────────────────────────────────────────
  {
    id:               'tome_druid',
    label:            'Tome of the Wild',
    category:         'Tome',
    equipSlot:        'Spellbook',
    activeAbilityId:  null as unknown as string,
    passiveEffectIds: ['stat_tome_mana_bonus'],
    affixPool:        ['affix_chilling', 'affix_reinforced'],
    dropWeight:       2,
    minLevel:         13,
    iconKey:          'icon_nature',
    meshKey:          'model_tome_dark',
    description:      'Shape-shift and command the forces of nature.',
  },

  // ── Illusionist Tome ────────────────────────────────────────────────────
  {
    id:               'tome_illusionist',
    label:            "Mask of Mirrors",
    category:         'Tome',
    equipSlot:        'Spellbook',
    activeAbilityId:  null as unknown as string,
    passiveEffectIds: ['stat_tome_mana_bonus'],
    affixPool:        ['affix_staggering', 'affix_volatile'],
    dropWeight:       1,
    minLevel:         15,
    iconKey:          'icon_illusion',
    meshKey:          'model_tome_dark',
    description:      'Weave illusions to deceive and confound your foes.',
  },

  // ── Technomancer Tome ───────────────────────────────────────────────────
  {
    id:               'tome_technomancer',
    label:            'Codex of the Machine',
    category:         'Tome',
    equipSlot:        'Spellbook',
    activeAbilityId:  null as unknown as string,
    passiveEffectIds: ['stat_tome_mana_bonus'],
    affixPool:        ['affix_piercing', 'affix_overclocked'],
    dropWeight:       2,
    minLevel:         12,
    iconKey:          'icon_tech',
    meshKey:          'model_tome_dark',
    description:      'Blend ancient magic with futuristic technology.',
  },
];

// ─────────────────────────────────────────────────────────────────────────────
// 4.  RAW REGISTRY OBJECT
// ─────────────────────────────────────────────────────────────────────────────

# AI-Studio Roster-Snapshot (2026-10-28)

Erzeugt von `npm run rosters` (`scripts/export-id-rosters.mjs`).
Ein-Neu-Einbetten in die Forge-Apps, wenn sich die Quellen ändern — die
Apps dürfen diese Listen NICHT selbst pflegen (zweite Wahrheit).

### Quest-IDs (Duplicate-Check — Engine verweigert Duplikate bei registerAll) (10 ids · Quelle: `packages/shared-contracts/src/gameplay/frontier-quests.ts`)

```js
['frontier_kill_50', 'frontier_kill_500', 'frontier_kill_1000', 'frontier_kill_mid_1000', 'frontier_daily_smith', 'quest_skyclasp_ascent', 'frontier_meet_the_king', 'frontier_supply_the_caravan', 'frontier_guard_introduction', 'frontier_merchant_supplies']
```

### NPC-IDs (Visit/Giver-Ziele) (6 ids · Quelle: `packages/shared-contracts/src/world/aurelia-npcs.ts`)

```js
['npc_sunwell_bounty_board', 'npc_sunwell_smith', 'npc_castle_king', 'skyclasp_warden', 'npc_castle_guard', 'npc_sunwell_merchant']
```

### Wegpunkt-IDs (9 ids · Quelle: `packages/shared-contracts/src/gameplay/frontier-waypoints.ts`)

```js
['waypoint_skyclasp_sunspire', 'waypoint_crownspire_citadel', 'waypoint_willowmere', 'waypoint_emberfall', 'waypoint_greenford', 'waypoint_verdant_hollow', 'waypoint_bergkloster', 'waypoint_elder_reach', 'waypoint_grey_harbour']
```

### Gegner-Families · CLIENT-Vokabular (Zonen-Roster) (3 ids · Quelle: `packages/shared-contracts/src/gameplay/frontier-quests.ts`)

```js
['decay-husk', 'canopy-stalker', 'rot-mask']
```

### Gegner-Families · SERVER-Vokabular (Pack-Archetypen) (4 ids · Quelle: `packages/shared-contracts/src/gameplay/frontier-quests.ts`)

```js
['pack_common_low', 'pack_common_mid', 'pack_common_high', 'pack_elite']
```

### Resource-IDs (bekannt kreditiert) (2 ids · Quelle: `packages/shared-contracts/src/gameplay/constants.ts`)

```js
['castle_stone', 'plant_x']
```

### Item-IDs · Hauptkatalog (154 ids · Quelle: `server/src/data/itemCatalog.ts`)

```js
['health_potion_sm', 'health_potion_lg', 'stim_pack', 'mana_potion_sm', 'antidote_vial', 'sunwell_water', 'weapon_pistol', 'weapon_shotgun', 'weapon_rifle', 'weapon_rifle_ar', 'weapon_knife', 'weapon_dagger', 'weapon_club', 'weapon_smg', 'weapon_spiritSwarmStaff', 'weapon_shortsword', 'weapon_macuahuitl', 'weapon_poisonBlowgun', 'torch', 'tome_fireball', 'tome_storm', 'tome_shadow_clone', 'tome_earth_shatter', 'tome_nature_bloom', 'tome_void_rift', 'tome_arcane_volley', 'tome_poison_seed', 'tome_laser_bolt', 'tome_root_grasp', 'tome_snowstorm', 'tome_spirit_walk', 'tome_curse_of_one', 'tome_frost_nova', 'soulstone', 'armor_vest', 'armor_helmet', 'armor_boots', 'armor_gloves', 'armor_belt', 'amulet_wolf', 'ring_maw', 'ammo_9mm', 'ammo_shells', 'ammo_rifle_mag', 'ammo_smg_mag', 'key_red', 'key_blue', 'key_yellow', 'health_small', 'shotgun_shells', 'gold_small', 'gold_medium', 'gold_large', 'gold_elite', 'health_medium', 'health_large', 'weapon_scimitar', 'debug_fireball', 'weapon_bow', 'weapon_quetzalBow', 'weapon_longbow', 'weapon_recurveBow', 'weapon_duelingPistol', 'weapon_burstRifle', 'weapon_grenadeLauncher', 'weapon_flareGun', 'weapon_longsword', 'weapon_revolver', 'weapon_machinePistol', 'weapon_repeater', 'weapon_marksmanRifle', 'weapon_scatterGun', 'weapon_autoShotgun', 'weapon_nailgun', 'weapon_arcProjector', 'weapon_flamethrower', 'weapon_plasmaCarbine', 'weapon_warScythe', 'weapon_glaive', 'weapon_boneCudgel', 'weapon_stoneHammer', 'weapon_karambit', 'weapon_spiritLantern', 'weapon_boneCaster', 'weapon_shortswordDawn', 'weapon_bastardSword', 'weapon_runicAxe', 'weapon_halberdEclipse', 'weapon_warHammer', 'weapon_jadeDagger', 'weapon_cenoteScythe', 'weapon_sunDiscGlaive', 'weapon_jungleCrossbow', 'weapon_fireStaff', 'weapon_soulLanternMace', 'armor_leather', 'armor_chain', 'ammo_rifle', 'potion_focus', 'potion_heal', 'rune_shard', 'frontier_elixir', 'charm_hunters_tooth', 'charm_pilgrims_mark', 'charm_black_iron_fragment', 'charm_ashen_heart', 'charm_fortune_seal', 'charm_martyrs_token', 'charm_hollow_eye', 'charm_ancient_sigil', 'charm_crownspire_signet', 'charm_titan_bulwark', 'charm_wayfarers_mark', 'material_tempering_shard', 'material_wardstone', 'material_purification_seal', 'material_catalyst', 'material_soulstone', 'material_titan_heart', 'rune_elemental', 'rune_recoil', 'rune_lifesteal', 'rune_titan_strength', 'physgun_tool', 'data_chip', 'drift_bomb_device', 'gold_coin', 'grenade', 'mount_gear_saddle_leather', 'mount_gear_saddle_reinforced', 'mount_gear_saddle_masterwork', 'mount_gear_barding_leather', 'mount_gear_barding_chain', 'mount_gear_barding_plate', 'mount_gear_bags_simple', 'mount_gear_bags_reinforced', 'mount_gear_bags_expedition', 'tome_it_follows', 'tome_crash_zoom', 'tome_hallucinogenic_spore', 'tome_cursed_coconut', 'tome_voodoo_radio', 'tome_ragdoll_slip', 'tome_mirrored_dimension', 'tome_distress_rocket', 'tome_ego_banner', 'tome_cursed_bait', 'tome_soul_tether', 'tome_herd_rodeo', 'weapon_crownsword', 'weapon_wayfarer_reis', 'weapon_titan_breaker', 'weapon_warden_stave', 'weapon_merchant_dagger']
```

### Item-IDs · Frontier-Pool (29 ids · Quelle: `packages/shared-contracts/src/gameplay/frontier-items.ts`)

```js
['charm_hunters_tooth', 'charm_pilgrims_mark', 'charm_black_iron_fragment', 'charm_ashen_heart', 'charm_fortune_seal', 'charm_martyrs_token', 'charm_hollow_eye', 'charm_ancient_sigil', 'charm_crownspire_signet', 'charm_titan_bulwark', 'charm_wayfarers_mark', 'material_tempering_shard', 'material_wardstone', 'material_purification_seal', 'material_catalyst', 'material_soulstone', 'material_titan_heart', 'rune_elemental', 'rune_recoil', 'rune_lifesteal', 'rune_titan_strength', 'consumable_health_potion_small', 'consumable_health_potion', 'consumable_health_potion_large', 'consumable_mana_potion_small', 'consumable_mana_potion', 'consumable_antidote', 'consumable_scroll_recall', 'consumable_ration']
```

### Ability-IDs (Tome → Ability-Referenz) (19 ids · Quelle: `server/src/rules/AbilityRules.ts`)

```js
['ability_shoot_pistol', 'ability_shoot_shotgun', 'ability_assault_rifle', 'ability_sniper_shot', 'ability_lightning_chain', 'ability_launch_grenade', 'ability_flare_shot', 'ability_ice_lance', 'ability_arcane_burst', 'ability_poison_nova', 'ability_shield_dash', 'ability_holy_smite', 'ability_incineration_cone', 'ability_arc_ring', 'ability_summon_skeleton', 'ability_summon_fire_imp', 'ability_summon_ice_golem', 'ability_summon_shadow_wraith', 'ability_summon_guardian_drone']
```

### Charm-IDs (Affix-Hosts, FrontierCharmDefinition) (11 ids · Quelle: `packages/shared-contracts/src/gameplay/frontier-items.ts`)

```js
['charm_hunters_tooth', 'charm_pilgrims_mark', 'charm_black_iron_fragment', 'charm_ashen_heart', 'charm_fortune_seal', 'charm_martyrs_token', 'charm_hollow_eye', 'charm_ancient_sigil', 'charm_crownspire_signet', 'charm_titan_bulwark', 'charm_wayfarers_mark']
```

### Loot-Affixe (6 ids · append-only bit order · Quelle: `frontier-loot.ts` + `FrontierLootContract.ts`)

HINWEIS: Siebter Affix = Engine-Entscheidung (Bit-Reihenfolge ist permanent).

| id | label | attribute | value | op |
|---|---|---|---|---|
| of_the_ox | of the Ox | Strength | 5 | Add |
| of_the_falcon | of the Falcon | Dexterity | 5 | Add |
| of_the_bear | of the Bear | Vitality | 5 | Add |
| of_the_owl | of the Owl | Energy | 5 | Add |
| of_the_fox | of the Fox | MoveSpeed | 0.4 | Add |
| of_the_lion | of the Lion | DamageMultiplier | 0.06 | MultiplyBase |


> Hinweis App 2: `enemyFamily: null` ist das Dritte, erlaubte Vokabular —
> "zählt alles". Unbekannte Family → Engine warnt und zählt ebenfalls alles
> (`resolveQuestEnemyFamily`), Unbekannte Resource → zählt NIEMALS (nichts
> kreditiert sie) — die zwei Fälle haben entgegengesetzte Schwere.
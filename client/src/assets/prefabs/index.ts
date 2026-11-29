import barrelRust from './barrel_rust.json';
import crateSupply from './crate_supply.json';
import hangingLight from './hanging_light.json';
import lockerRust from './locker_rust.json';
import pickupAmmoBox from './pickup_ammo_box.json';
import pickupMedkit from './pickup_medkit.json';
import pickupShotgun from './pickup_shotgun.json';
import pickupPistol from './pickup_pistol.json';
import pickupGrenadeLauncher from './pickup_grenade_launcher.json';
import pickupFlareGun from './pickup_flare_gun.json';
import pickupAssaultRifle from './pickup_assault_rifle.json';
import pickupSniperRifle from './pickup_sniper_rifle.json';
import pickupIncineratorGauntlet from './pickup_incinerator_gauntlet.json';
import pickupTomeNecromancy from './pickup_tome_necromancy.json';
import pickupOffhandArcane from './pickup_offhand_arcane.json';
import pickupDebugFireball from './pickup_debug_fireball.json';
import pickupTomeIceLance from './pickup_tome_ice_lance.json';
import pickupTomeFireImp from './pickup_tome_fire_imp.json';
import pickupTomeIceGolem from './pickup_tome_ice_golem.json';
import pickupTomeArcaneAdvanced from './pickup_tome_arcane_advanced.json';
import pickupTomePoison from './pickup_tome_poison.json';
import pickupTomeHoly from './pickup_tome_holy.json';
import pickupTomeStormLoop from './pickup_tome_storm_loop.json';
import pickupSmg from './pickup_smg.json';
import pickupLongsword from './pickup_longsword.json';
import pickupKnife from './pickup_knife.json';
import pickupClub from './pickup_club.json';
import pickupDagger from './pickup_dagger.json';
import pickupShortsword from './pickup_shortsword.json';
import pickupMacuahuitl from './pickup_macuahuitl.json';
import pickupTomeFrostNova from './pickup_tome_frost_nova.json';
import pickupBandage from './pickup_bandage.json';
import pickupRingDash from './pickup_ring_dash.json';
import pickupRingSummoner from './pickup_ring_summoner.json';
import pickupPrismGuardian from './pickup_prism_guardian.json';
import playerSpawnPoint from './player_spawn_point.json';
import driftBombAttackerSpawnPoint from './drift_bomb_attacker_spawn_point.json';
import driftBombDefenderSpawnPoint from './drift_bomb_defender_spawn_point.json';
import playerV1 from './player_v1.json';
import rockLarge from './rock_large.json';
import treeDead from './tree_dead.json';
import treePine from './tree_pine.json';
import universalDummy from './universal_dummy.json';
import enemySpawnPoint from './enemy_spawn_point.json';
import enemySpawnerVolume from './enemy_spawner_volume.json';
import navmeshInitializer from './navmesh_initializer.json';
import castleWall from './castle_wall.json';
import castleArch from './castle_arch.json';
import castleTowerSection from './castle_tower_section.json';
import castleBattlement from './castle_battlement.json';
import castleStairStep from './castle_stair_step.json';
import castleBridgeSegment from './castle_bridge_segment.json';
import castleFloorTile from './castle_floor_tile.json';
import castleWindow from './castle_window.json';
import dungeonCorridor from './dungeon_corridor.json';
import dungeonCorner from './dungeon_corner.json';
import dungeonRitualRoom from './dungeon_ritual_room.json';
import dungeonVerticalShaft from './dungeon_vertical_shaft.json';
import vegetationVine from './vegetation_vine.json';
import vegetationGrassCluster from './vegetation_grass_cluster.json';
import vegetationMushroomCluster from './vegetation_mushroom_cluster.json';
import pillarGothic from './pillar_gothic.json';
import pillarIndustrialBeam from './pillar_industrial_beam.json';
import rockRubblePile from './rock_rubble_pile.json';
import woodenFencePost from './prop_wooden_fence_post.json';
import woodenFenceSegment from './prop_wooden_fence_segment.json';
import woodenFenceGate from './prop_wooden_fence_gate.json';
import propDoorSingle from './prop_door_single.json';
import propDoorDoubleCathedral from './prop_door_double_cathedral.json';
import propDoorSliding from './prop_door_sliding.json';
import propDoorDouble from './prop_door_double.json';
import wallWithOpening from './wall_with_opening.json';
import { MODEL_PREFABS } from '../packRegistry';
import woodenWell from './prop_wooden_well.json';
import torchStanding from './prop_torch_standing.json';
import torchWall from './prop_torch_wall.json';
import brazierHellfire from './prop_brazier_hellfire.json';
import obeliskObsidian from './prop_obelisk_obsidian.json';
import mossPillar from './prop_moss_pillar.json';
import lavaCauldron from './prop_lava_cauldron.json';
import ceremonialGong from './prop_ceremonial_gong.json';
import { TROPICAL_HORROR_PREFABS } from './tropical_horror_prefabs';
import { TEMPLE_PREFABS } from './temple_prefabs';
import { AURELIA_FRONTIER_PREFABS } from './aurelia_frontier_prefabs';
import { BIOME_PROP_PREFABS } from './biome_props_prefabs';
import { CC0_PROP_PREFABS } from './cc0_prefabs';
import { ROAD_KIT_PREFABS } from './road_kit_prefabs';

// Re-exported so the pack is addressable as a COLLECTION. The entries have to
// reach `BUILTIN_PREFABS` to be registerable; re-exporting is what lets the
// spawn library group them into their own folder and the generator offer them,
// without either having to hard-code four ids.
export { TROPICAL_HORROR_PREFABS, TEMPLE_PREFABS, AURELIA_FRONTIER_PREFABS, BIOME_PROP_PREFABS, CC0_PROP_PREFABS, ROAD_KIT_PREFABS };

// ── Downs weapon classes ──────────────────────────────────────────────────
// Twelve pickups, one per weapon class, each pointing at the model the
// class is built around. Generated as a block rather than twelve scattered
// lines because a weapon that exists as a preset with no prefab is invisible
// and a prefab with no preset cannot be picked up: the pair has to land together.
import pickupWeaponDawnShortsword from './pickup_weapon_dawn_shortsword.json';
import pickupWeaponBastardSword from './pickup_weapon_bastard_sword.json';
import pickupWeaponRunicAxe from './pickup_weapon_runic_axe.json';
import pickupWeaponHalberdEclipse from './pickup_weapon_halberd_eclipse.json';
import pickupWeaponWarHammer from './pickup_weapon_war_hammer.json';
import pickupWeaponJadeKris from './pickup_weapon_jade_kris.json';
import pickupWeaponCenoteScythe from './pickup_weapon_cenote_scythe.json';
import pickupWeaponGlaiveSunDisc from './pickup_weapon_glaive_sun_disc.json';
import pickupWeaponJungleCrossbow from './pickup_weapon_jungle_crossbow.json';
import pickupWeaponQuetzalBow from './pickup_weapon_quetzal_bow.json';
import pickupWeaponFireStaff from './pickup_weapon_fire_staff.json';
import pickupWeaponSoulLanternMace from './pickup_weapon_soul_lantern_mace.json';

export const BUILTIN_PREFABS = {
  barrel_rust: barrelRust,
  crate_supply: crateSupply,
  hanging_light: hangingLight,
  locker_rust: lockerRust,
  pickup_ammo_box: pickupAmmoBox,
  pickup_medkit: pickupMedkit,
  pickup_shotgun: pickupShotgun,
  pickup_pistol: pickupPistol,
  pickup_grenade_launcher: pickupGrenadeLauncher,
  pickup_flare_gun: pickupFlareGun,
  pickup_assault_rifle: pickupAssaultRifle,
  pickup_sniper_rifle: pickupSniperRifle,
  pickup_incinerator_gauntlet: pickupIncineratorGauntlet,
  pickup_tome_necromancy: pickupTomeNecromancy,
  pickup_weapon_dawn_shortsword: pickupWeaponDawnShortsword,
  pickup_weapon_bastard_sword: pickupWeaponBastardSword,
  pickup_weapon_runic_axe: pickupWeaponRunicAxe,
  pickup_weapon_halberd_eclipse: pickupWeaponHalberdEclipse,
  pickup_weapon_war_hammer: pickupWeaponWarHammer,
  pickup_weapon_jade_kris: pickupWeaponJadeKris,
  pickup_weapon_cenote_scythe: pickupWeaponCenoteScythe,
  pickup_weapon_glaive_sun_disc: pickupWeaponGlaiveSunDisc,
  pickup_weapon_jungle_crossbow: pickupWeaponJungleCrossbow,
  pickup_weapon_quetzal_bow: pickupWeaponQuetzalBow,
  pickup_weapon_fire_staff: pickupWeaponFireStaff,
  pickup_weapon_soul_lantern_mace: pickupWeaponSoulLanternMace,
  pickup_offhand_arcane: pickupOffhandArcane,
  pickup_debug_fireball: pickupDebugFireball,
  pickup_tome_ice_lance: pickupTomeIceLance,
  pickup_tome_fire_imp: pickupTomeFireImp,
  pickup_tome_ice_golem: pickupTomeIceGolem,
  pickup_tome_arcane_advanced: pickupTomeArcaneAdvanced,
  pickup_tome_poison: pickupTomePoison,
  pickup_tome_holy: pickupTomeHoly,
  pickup_tome_storm_loop: pickupTomeStormLoop,
  pickup_smg: pickupSmg,
  pickup_longsword: pickupLongsword,
  pickup_knife: pickupKnife,
  pickup_club: pickupClub,
  pickup_dagger: pickupDagger,
  pickup_shortsword: pickupShortsword,
  pickup_macuahuitl: pickupMacuahuitl,
  pickup_tome_frost_nova: pickupTomeFrostNova,
  pickup_bandage: pickupBandage,
  pickup_ring_dash: pickupRingDash,
  pickup_ring_summoner: pickupRingSummoner,
  pickup_prism_guardian: pickupPrismGuardian,
  player_spawn_point: playerSpawnPoint,
  drift_bomb_attacker_spawn_point: driftBombAttackerSpawnPoint,
  drift_bomb_defender_spawn_point: driftBombDefenderSpawnPoint,
  player_v1: playerV1,
  rock_large: rockLarge,
  tree_dead: treeDead,
  tree_pine: treePine,
  castle_wall: castleWall,
  castle_arch: castleArch,
  castle_tower_section: castleTowerSection,
  castle_battlement: castleBattlement,
  castle_stair_step: castleStairStep,
  castle_bridge_segment: castleBridgeSegment,
  castle_floor_tile: castleFloorTile,
  castle_window: castleWindow,
  dungeon_corridor: dungeonCorridor,
  dungeon_corner: dungeonCorner,
  dungeon_ritual_room: dungeonRitualRoom,
  dungeon_vertical_shaft: dungeonVerticalShaft,
  vegetation_vine: vegetationVine,
  vegetation_grass_cluster: vegetationGrassCluster,
  vegetation_mushroom_cluster: vegetationMushroomCluster,
  pillar_gothic: pillarGothic,
  pillar_industrial_beam: pillarIndustrialBeam,
  rock_rubble_pile: rockRubblePile,
  prop_wooden_fence_post: woodenFencePost,
  prop_wooden_fence_segment: woodenFenceSegment,
  prop_wooden_fence_gate: woodenFenceGate,
  prop_door_single: propDoorSingle,
  prop_door_double: propDoorDouble,
  wall_with_opening: wallWithOpening,
  prop_door_double_cathedral: propDoorDoubleCathedral,
  prop_door_sliding: propDoorSliding,
  prop_wooden_well: woodenWell,
  prop_torch_standing: torchStanding,
  prop_torch_wall: torchWall,
  prop_brazier_hellfire: brazierHellfire,
  prop_obelisk_obsidian: obeliskObsidian,
  prop_moss_pillar: mossPillar,
  prop_lava_cauldron: lavaCauldron,
  prop_ceremonial_gong: ceremonialGong,
  ...TROPICAL_HORROR_PREFABS,
  ...TEMPLE_PREFABS,
  ...AURELIA_FRONTIER_PREFABS,
  ...BIOME_PROP_PREFABS,
  ...CC0_PROP_PREFABS,
  ...MODEL_PREFABS,
  ...ROAD_KIT_PREFABS,
  universal_dummy: universalDummy,
  enemy_spawn_point: enemySpawnPoint,
  enemy_spawner_volume: enemySpawnerVolume,
  navmesh_initializer: navmeshInitializer,
} as const;

export type BuiltinPrefabName = keyof typeof BUILTIN_PREFABS;

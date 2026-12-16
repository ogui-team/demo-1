export * from './geometry/index';
export * from './network/index';
export * from './gameplay/index';
// The frontier vendor/skill/gold economy. Pure data + a deterministic service,
// engine-free, so it lives in the shared package beside the gold vocabulary.
export * from './gameplay/aurelia-economy';
export * from './sdk/index';
// Phase 3: the Aurelia zone table. Authored content, not behaviour — it moved
// here from `client/src/4-runtime/content/AureliaSpawnZones.ts` so the server
// can read the real per-district levels instead of hard-coding tier 1. The
// client file survives as a re-export shell, so its eight import sites are
// unchanged.
export * from './world/aurelia-zones';
// The mutable half of the zone table (discovery, alive counts, cooldowns).
// Pure and engine-free, so it lives beside the static content it operates on.
export * from './world/aurelia-zone-registry';
// The engine-free map projection + terrain bake shared by both HUD maps.
export * from './world/aurelia-map-projection';
export * from './world/chunk-topics';
// Phase 4: the Aurelia terrain ELEVATION function. The zone table above is
// authored content the server needed to READ; this is authored content the server
// needed to COMPUTE WITH. It moved out of the client runtime because the server
// cannot import 4-runtime, and every consumer outside the client — spawn
// validation, a future authoritative ground clamp — otherwise had to either
// reimplement the noise or guess a height and place a player inside a citadel.
export * from './spatial/aurelia-terrain';
// Kemnader Stausee terrain data (Part A) � lake, roads, river, flat zone.
export * from './spatial/kemnader-geo';
export * from './spatial/kemnader-terrain';
// Phase 5: where the frontier's quest-givers STAND. Quest objectives name NPCs by
// id, so the server has to be able to answer "did this player actually walk to
// that NPC" — an NPC table it cannot read is a visit objective the client gets to
// decide. Same reasoning as the zone table above.
export * from './world/aurelia-npcs';
// M3.1: Aurelia's BUILDING layout. The terrain function above tells the server
// where the GROUND is and the NPC table tells it where the quest-givers STAND;
// neither says what blocks a bullet. Without this the server's collision authority
// had no static geometry for the frontier at all, so `_raycastFrontierMobs` shot
// through the Crownspire keep and mobs saw players through town walls.
export * from './world/aurelia-structures';
// The landmark table — the ten monuments (Bergkloster, the windmills, ...)
// as pure site data. Structure colliders above consume it via
// `buildLandmarkBoxes`, and the client builder draws those same boxes, so
// this is the only place a monument's coordinates live.
export * from './world/aurelia-landmarks';
// Phase 6: where the frontier PUTS players. The zone table says how hard a
// district is, the terrain function says where the ground is, and the NPC table
// says where the quest-givers stand — but none of them says where a player
// spawns or respawns, and that list was readable only from `client/src/4-runtime`,
// which the server cannot import. A spawn position the server cannot read is a
// position the client decides, which is the authority inversion AGENTS.md §5
// forbids; the alternative was a second copy in `server/src` waiting to drift.
// The client's terrain module re-exports these, so no call site changed.
export * from './world/aurelia-anchors';
export * from './world/aurelia-seats';
// Dungeon portals / instance entry points. Explicit shared MMO contracts: overworld
// hub is persistent; dungeons are separate instances entered via teleporter/portal.
export * from './world/dungeon-portals';
// The walkable-floor guarantee, shared by the client's and the server's
// `MapCollisionData` so the two sides cannot disagree about where the ground is.
// Both already load the same `mapColliders.json`, so this is the last piece of
// the floor that was still maintained twice.
export * from './world/map-floor';
export * from './world/collision-checksum';
// World-object holder-lock ranges/speeds: one definition for the server's
// claim/hold validation and the client physgun's reach/hold clamps.
export * from './world/world-objects';
// The binary WORLD_DELTA codec. One format for both sides: the server
// encodes behind `SNAPSHOT_BINARY=1` (default off) and the client decodes
// the same bytes, so the flag cannot ever ship a frame no client can read.
export * from './snapshot/index';
// The main menu's "Latest Updates" feed: schema, untrusted-payload parser, and
// the seed/fallback content. Three readers have to agree on one shape — the
// server that serves `server/data/news.json`, the client that renders it, and
// the bundled default that is BOTH the server's seed and the client's answer
// when there is no server. See `news/news-feed.ts` for why an operator editing
// a JSON file on a box is exactly the threat model the parser exists for.
export * from './news/news-feed';
export * from './commands/Command';

// Wave 1: shared-contracts foundation � world integration tables.
// world-regions: acts, regions, connections (authored, placeholder).
export * from './world/world-regions';
// world-map-state: discovered regions, completed acts, walked connections,
// unlocked gates (immutable ledger, follows WaypointDiscoveryState pattern).
export * from './world/world-map-state';
// world-progression: abilities, quests, collected items, player level,
// gate / composite-gate checks.
export * from './world/world-progression';
// zone-audio: per-region ambient audio profiles.
export * from './world/zone-audio';
// flight-paths: fast-travel routes between regions.
export * from './world/flight-paths';
// time-of-day: per-hour lighting lookup.
export * from './world/time-of-day';
export * from './world/dungeon-portals';
// The playable-dungeon data format + starter packs (CM-4/CM-5). Consumers:
// server pack arming + collision layouts (both sides derive from
// `buildDungeonPackCollisionBoxes`), the client dungeon builder, and the
// editor exporter that produces packs from an EditorDocument.
export * from './world/dungeon-pack';
// Typed per-instance item payloads: tome progression + weapon appearance
// seeds on a shared ItemInstance, the deterministic mulberry32 PRNG, and the
// pure weapon-skin recipe resolver both sides read identically.
export * from './items/ItemContracts';
// Tome eligibility + modifier contracts: requirement/link registry joining
// TOME_TAG_TO_SKILL_ID (skillBuild) with Frontier attribute/level gates, and
// the pure rank/upgrade scaling the client bridge and server authority share.
export * from './skills/TomeContracts';

export * from './social/guild';
export * from './social/factions';
export * from './social/pvpZone';
export * from './social/glider';
export * from './social/communityEvents';
export * from './content/cultUniques';
export * from './gameplay/gameCartridge';
export * from './gameplay/easterEggs';

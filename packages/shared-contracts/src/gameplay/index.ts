export * from './archetypes';
// Ability movement impulses. Shared because a dash is a PREDICTED movement:
// the client must know the magnitude it will be moved by before the server
// answers, and two literals in two languages made the prediction half the
// truth. The ability VALIDATION tables stay duplicated in the server, which is
// a different question — see ability-movement.ts.
export * from './ability-movement';
export * from './chat';
export * from './rp-interactions';
export * from './raid';
export * from './skillBuild';
export * from './projectiles';
export * from './social-mechanics';
export * from './tropical-horror-skills';
export * from './caravan';
export * from './constants';
export * from './entity';
export * from './lifeState';
export * from './dungeonRun';
export * from './avatar-emote';
export * from './physical-armor';
export * from './physical-armor-table';
// Enemy VARIANT identity only — one union, one list. The zone roster, the pack
// archetype matrix and the offline dummy variants all name the same three
// bodies, and five hand-copied unions is how a sixth body reaches half its
// consumers. See the header.
export * from './enemy-variants';
export * from './equipment';
export * from './frontier-archetypes';
// The character-sheet identity unions. The server OWNS characters as of 2026-10-04, so it
// has to be able to validate a sheet rather than trust it — which needs the same gender and
// job member lists the client's creation screen uses. The unions and their member lists moved
// here; the authored job TABLE stayed client-side and is typed against `FrontierJobId`, so
// the two cannot disagree. See the header of `character-identity.ts`.
export * from './character-identity';
// Affix IDENTITY only — the universe and its bit order, so a server-side drop roll
// and the client's effect table cannot disagree about what an affix is. The effects
// stay client-side. See the header for why the drop roll has to move.
export * from './frontier-loot';
// Shared rolled-gear data/helpers (GAS affix-pool map, seed/eligibility) so
// server and client roll from one source of truth.
export * from './frontier-rolled-gear-shared';
// The grind item vocabulary — charms, enhancement materials, runes, and the
// classifier that keeps the new families readable on both sides of the wire.
// Identity and data live here; effects stay client-side, same split as the
// affixes above.
export * from './frontier-items';
// The zone loot axes — per-district bonus pools and family trickle drops,
// derived from the zone table's own level bands so a zone's economy and its
// mob tiers cannot disagree.
export * from './frontier-zone-loot';
// The soulstone stations — where a shard and a wardstone fuse into a
// guaranteed upgrade, and the one-hour rest that makes the guarantee a
// thing you travel for. Station positions are world content, so they live
// here with the zone table rather than in a client UI.
export * from './frontier-soulstones';
// The waypoint teleport network — Diablo-2-style obelisks you discover
// by walking to them, then teleport between discovered ones.
export * from './frontier-waypoints';
// Mounts — rideable creatures for fast open-world travel.
export * from './frontier-mounts';
// Gold is a VOCABULARY, and the vocabulary was written out on both sides with a
// comment on each promising they were kept in step. Nothing was. It is here now
// so that `itemCatalog` and `AureliaEconomyService` import one list instead of
// mirroring two — a server that counts a gold row the client does not know about
// prices a player correctly while their HUD reads zero. See the header.
export * from './frontier-gold';
export * from './frontier-pack';
// The loot chest, as ONE mapping: the server builds every drop on the wire and
// the client builds the same chest for singleplayer loot, and two copies is how
// multiplayer drops spent months rendering a box singleplayer had already
// replaced. See the header of `loot-drop-render.ts` for why the parts live here
// rather than on either side.
export * from './loot-drop-render';
// Diablo 2-style treasure class loot — TreasureClass definitions, drop rolling,
// quality determination. Shared side of d2decomped Phase 3: the server roll
// (W9, Wave 2) and the client singleplayer roll read the same table, and
// Frontier's own drop tables are not duplicated here — this layers on top.
export * from './d2-loot-rules';
// Diablo 2 inventory grid semantics — cell math and the placement rule, once.
// Shared side of d2decomped Phase 4: the client renders the grid, the server
// validates moves against it, and both read one footprint source.
export * from './d2-inventory-grid';
// Quests became server-authoritative on 2026-10-02, so the shapes and the
// authored content moved here for the same reason the zone table did: the server
// has to READ them, and a second copy of the definitions on each side is how the
// rules drift apart. `QuestSystem`'s state machine stayed in the client because it
// reads the engine clock — see the header of `quest-contracts.ts`.
export * from './quest-contracts';
export * from './frontier-quests';
// The quest RULES, not just their shapes. One implementation, run by whichever
// owns the session: the server in multiplayer, the client in singleplayer. Two
// authorities must not have two copies of a progression rule — that is how two
// players in one session end up with different quest logs.
export * from './quest-runtime';
export * from './progression';
export * from './skillBuild';
export * from './session';
export * from './weapons';
export * from './viewmodel-sockets';
export * from './projectiles';
export * from './caravan';
export * from './tropical-horror-skills';
export * from './social-mechanics';
export * from './chat';
export * from './world-production';
export * from './world-loot-container';
export * from './bestiary';
export * from './bank';
export * from './player-trading';
export * from './gathering-skills';
export * from './crafting';
export * from './social-list';
// Party membership — the server-owned group an instanced dungeon is keyed on.
export * from './party';
export * from './pokeemerald-flags';
export * from './pokeemerald-object-events';
export * from './item-catalog';

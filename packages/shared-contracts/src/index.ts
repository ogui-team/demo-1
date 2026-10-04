export * from './geometry/index';
export * from './network/index';
export * from './gameplay/index';
export * from './sdk/index';
// Phase 3: the Aurelia zone table. Authored content, not behaviour — it moved
// here from `client/src/4-runtime/content/AureliaSpawnZones.ts` so the server
// can read the real per-district levels instead of hard-coding tier 1. The
// client file survives as a re-export shell, so its eight import sites are
// unchanged.
export * from './world/aurelia-zones';
// Phase 4: the Aurelia terrain ELEVATION function. The zone table above is
// authored content the server needed to READ; this is authored content the server
// needed to COMPUTE WITH. It moved out of the client runtime because the server
// cannot import 4-runtime, and every consumer outside the client — spawn
// validation, a future authoritative ground clamp — otherwise had to either
// reimplement the noise or guess a height and place a player inside a citadel.
export * from './spatial/aurelia-terrain';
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

/**
 * Aurelia Frontier spawn zones — RE-EXPORT SHELL.
 *
 * The table itself moved to `packages/shared-contracts/src/world/aurelia-zones.ts`.
 *
 * WHY IT MOVED
 * ------------
 * The server needs these levels. Until Phase 3 it hard-coded `tier = 1` for
 * every pack zone, which is not a conservative default but a second, wrong,
 * silent answer to "how hard is this district" — a player in Verdant Hollow
 * (level 12) met level-1 mobs because the server could not read this file.
 *
 * WHY A SHELL RATHER THAN EDITING THE EIGHT IMPORT SITES
 * ------------------------------------------------------
 * The content is unchanged and the paths were not wrong; the module was simply
 * in the wrong layer. Re-exporting keeps this file as the client's single
 * entry point, so the move is one edit instead of eight, and any future move
 * is too. Nothing imports the shell from `shared-contracts` by mistake,
 * because nothing but the shell needs to.
 *
 * The content module has no engine imports, so this move cost no layering:
 * the server can read the table without being able to reach a single line of
 * the client's behaviour.
 *
 * See `aurelia-zones.ts` for the authored table and its design notes.
 */

export {
  AURELIA_SPAWN_ZONES,
  AURELIA_STARTING_ZONE_ID,
  AURELIA_STARTING_SPAWN,
  getAureliaSpawnZone,
  getInitiallyDiscoveredZoneIds,
  pickZoneEnemy,
  rollZoneLevel,
  resolveAureliaLeashRadius,
} from '@shared/contracts';

export type {
  AureliaBiome,
  AureliaSpawnZone,
  AureliaZoneEnemy,
  AureliaZoneId,
  AureliaZoneRole,
  AureliaZoneState,
} from '@shared/contracts';


// File: server/src/world/FrontierWorldPersistence.ts
//
// A FRONTIER THAT SURVIVES THE PROCESS
// ====================================
// Accounts, sessions, characters and inventories already live in `server/data/`. Everything in
// this file is the part that was still in RAM: the mob population of a persistent world, so that
// stopping the server and starting it again leaves the world where the players left it rather
// than refilling it from the spawner.
//
// WHY A SNAPSHOT AND NOT AN APPEND-ONLY LOG
// -----------------------------------------
// The whole world is ~170 actors, about 4 KB of JSON. Rewriting that every 15 seconds is free, and
// it buys two things a log cannot: there is no torn tail, and there is no replay to get subtly
// wrong. An append-only log has a partial final record by definition, and "restarted N times and
// lost the last N seconds" is the classic symptom of a compaction bug in one of them. At this
// size the log is the fragile choice, not the careful one.
//
// WHY A SEPARATE SCHEMA VERSION FROM THE WIRE
// -------------------------------------------
// `SNAPSHOT_SCHEMA_VERSION` is for the network and has the right semantics for it: an old client
// must be refused a new format. A persisted file needs the OPPOSITE handling on one specific
// case — a ROLLBACK, deploying an older build over a newer data directory. The old code cannot
// read the newer file, and the failure mode if it simply proceeds is catastrophic and silent: it
// starts an empty world, and the first snapshot it writes destroys the only copy of the real one.
// So the version is written into the file, a newer one is REFUSED, and — the part that matters —
// refusing LEAVES THE FILE ALONE.
//
// WHY ZONES ARE NOT PERSISTED
// ---------------------------
// Zones are authored in `@shared/contracts` and applied at build time. Persisting them would mean
// two sources for the same fact, and a mob whose home came from a stale file would stand in a
// district that no longer exists. So the file holds only what is genuinely runtime state, and
// `GameSession.importFrontierPackState` drops any mob in a zone this build does not define,
// returning the count so it is never a silent loss.

import * as fs from 'fs';
import * as path from 'path';
import type { FrontierPackWorldState, FrontierPackMob } from '../actor/FrontierPackRuntime';
import { AURELIA_SPAWN_ZONES, getPackSkillForArchetype } from '@shared/contracts';
import { resolveRecordFile, writeFileAtomic } from '../auth/record-store';

/** Identifies the file's SHAPE. A file with another schema here is not ours to interpret. */
export const FRONTIER_WORLD_SCHEMA = 'aurelia.frontier.world';

/**
 * Bump ONLY for a change that older code cannot read. Additive optional fields do not need a
 * bump — `parseSnapshot` fills them — and bumping for them costs a world every deploy.
 */
export const FRONTIER_WORLD_SCHEMA_VERSION = 1;

const LABEL = 'FrontierWorldStore';

export interface FrontierWorldFile {
  schema: typeof FRONTIER_WORLD_SCHEMA;
  version: number;
  savedAtMs: number;
  roomId: string;
  state: FrontierPackWorldState;
}

export type LoadOutcome =
  | { status: 'loaded'; file: FrontierWorldFile }
  /** No file yet. A first boot is not an error. */
  | { status: 'absent' }
  /** The file exists and is not readable by THIS build. The file is left untouched. */
  | { status: 'refused'; reason: string; version: number }
  /** Present but unusable. The file is left untouched, and the reason is reported. */
  | { status: 'corrupt'; reason: string };

/**
 * Room id → filename. Asserted, not sanitised.
 *
 * Room ids are server-minted (`lobby_7`), so this can only ever be violated by a bug — which is
 * exactly when you want a throw rather than a quiet write to `../../etc/passwd`. Same reasoning
 * as `assertCharacterIdShape` in the character store: the assertion is why the path is safe, not
 * the ids happening to be tidy.
 */
const ROOM_ID_SHAPE = /^lobby_[0-9]{1,9}$/;

export function resolveWorldFile(roomId: string): string {
  if (!ROOM_ID_SHAPE.test(roomId)) {
    throw new Error(`Not a room id this server issued: ${roomId}`);
  }
  return resolveRecordFile('worlds', `${roomId}.json`);
}

/**
 * Coerce one untrusted object into a mob record, or null.
 *
 * NUMBERS ARE CHECKED FOR FINITENESS, not just for being numbers. `JSON.parse('{"x": 1e999}')`
 * yields `Infinity`, and an `Infinity` position propagates into the spawner's `findSpawnPosition`
 * and then into every snapshot the client receives — where it becomes a mob at an undefined place
 * forever, with no error anywhere. `Number.isFinite` is the whole defence.
 */
function parseMob(raw: unknown): FrontierPackMob | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const value = raw as Record<string, unknown>;

  const finite = (input: unknown): number | null =>
    typeof input === 'number' && Number.isFinite(input) ? input : null;

  const index = finite(value.index);
  const generation = finite(value.generation);
  const health = finite(value.health);
  const stateSeconds = finite(value.stateSeconds);
  const wanderPhase = finite(value.wanderPhase);
  const wanderRadius = finite(value.wanderRadius);
  if (index === null || generation === null || health === null) return null;
  if (stateSeconds === null || wanderPhase === null || wanderRadius === null) return null;
  if (index < 0 || !Number.isInteger(index)) return null;

  if (typeof value.archetypeId !== 'string' || value.archetypeId.length === 0) return null;
  if (typeof value.zoneId !== 'string' || value.zoneId.length === 0) return null;

  const vec = (input: unknown): { x: number; y: number; z: number } | null => {
    if (typeof input !== 'object' || input === null) return null;
    const v = input as Record<string, unknown>;
    const x = finite(v.x);
    const y = finite(v.y);
    const z = finite(v.z);
    return x === null || y === null || z === null ? null : { x, y, z };
  };

  const position = vec(value.position);
  const spawnPosition = vec(value.spawnPosition);
  const rotation = vec(value.rotation);
  if (!position || !spawnPosition || !rotation) return null;

  // `state` is a closed union on the wire. Unknown input is DROPPED rather than defaulted to
  // 'wander': a mob in a state this build does not know is a mob whose behaviour is undefined,
  // and a default would hide that. One fewer mob is observable; a wrong one is not.
  if (typeof value.state !== 'string') return null;

  return {
    index,
    generation,
    archetypeId: value.archetypeId,
    zoneId: value.zoneId,
    // Re-derived from the AUTHORED zone table rather than read back from the
    // file. The level is a property of the zone, not of the mob that happened to
    // be standing in it: restoring a saved number would let a world file hold a
    // level that disagrees with the zone it names, and the zone is the single
    // source both the spawner and this reader must share.
    level: AURELIA_SPAWN_ZONES.find((z) => z.id === value.zoneId)?.level ?? 0,
    position,
    spawnPosition,
    rotation,
    health,
    slowedUntilMs: 0,
    state: value.state as FrontierPackMob['state'],
    targetPlayerId: typeof value.targetPlayerId === 'string' ? value.targetPlayerId : null,
    stateSeconds,
    wanderPhase,
    wanderRadius,
    // RE-DERIVED FROM THE ARCHETYPE, not read from the file.
    //
    // The save format predates skills and carries no skill fields, so reading
    // them is not an option — but more importantly the skill is a function of
    // the archetype, not of the world state. A mob saved last week restores
    // with the skill its family has TODAY, which is the same rule a freshly
    // spawned mob of that archetype follows. Persisting it would make a restore
    // disagree with a spawn of the identical mob, and that disagreement is the
    // drift class this module's other guards exist to refuse.
    skillId: getPackSkillForArchetype(value.archetypeId),
    skillCooldownSeconds: 0,
    skillActionSeconds: 0,
    skillHitLanded: false,
  };
}

/**
 * Read a file into a validated world, or say precisely why not.
 *
 * NEVER DELETES OR OVERWRITES on a refusal or a parse failure. The one copy of a player's world
 * is in that file, and a store that "recovers" from corruption by starting fresh is how a bad
 * afternoon becomes a lost week. A refused file also stays refused, loudly, until a human or a
 * newer build deals with it.
 */
export function loadWorld(roomId: string, file: string = resolveWorldFile(roomId)): LoadOutcome {
  let raw: string;
  try {
    if (!fs.existsSync(file)) return { status: 'absent' };
    raw = fs.readFileSync(file, 'utf-8');
  } catch (error) {
    // Readable path, unreadable file. Reported rather than treated as "no world", because the
    // difference between those two is the difference between a fresh frontier and a bug.
    console.error(`[${LABEL}] Could not read ${file}: ${(error as Error).message}`);
    return { status: 'corrupt', reason: `unreadable: ${(error as Error).message}` };
  }

  if (raw.trim().length === 0) {
    // An empty file is what an interrupted pre-atomic write leaves, and also what a `touch`ed
    // file looks like. Neither is worth a scary log line.
    return { status: 'absent' };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    console.error(`[${LABEL}] ${file} is not valid JSON: ${(error as Error).message}. LEFT IN PLACE.`);
    return { status: 'corrupt', reason: `invalid JSON: ${(error as Error).message}` };
  }

  if (typeof parsed !== 'object' || parsed === null) {
    return { status: 'corrupt', reason: 'not an object' };
  }
  const value = parsed as Record<string, unknown>;

  if (value.schema !== FRONTIER_WORLD_SCHEMA) {
    return { status: 'refused', reason: `unknown schema ${String(value.schema)}`, version: -1 };
  }

  const version = typeof value.version === 'number' && Number.isFinite(value.version) ? value.version : 0;
  if (version > FRONTIER_WORLD_SCHEMA_VERSION) {
    // THE ROLLBACK CASE. A newer build wrote this; the running code is older. Refusing is the
    // only safe answer, and the file is left exactly as it is.
    console.error(
      `[${LABEL}] ${file} was written by a NEWER build (v${version} > v${FRONTIER_WORLD_SCHEMA_VERSION}). ` +
      'Leaving it untouched. Deploy the newer build, or restore the file from backup.',
    );
    return { status: 'refused', reason: `newer schema v${version}`, version };
  }

  const state = value.state;
  if (typeof state !== 'object' || state === null) {
    return { status: 'corrupt', reason: 'missing state' };
  }
  const rawState = state as Record<string, unknown>;
  if (!Array.isArray(rawState.mobs)) {
    return { status: 'corrupt', reason: 'missing mobs' };
  }

  const generations = Array.isArray(rawState.slotGeneration) ? rawState.slotGeneration : [];
  const mobs: FrontierPackMob[] = [];
  let rejected = 0;
  for (const entry of rawState.mobs as unknown[]) {
    const mob = parseMob(entry);
    if (mob === null) {
      rejected += 1;
      continue;
    }
    mobs.push(mob);
  }
  if (rejected > 0) {
    // NOT a refusal. A few unreadable mobs among readable ones costs a few mobs; refusing the
    // whole world over them would cost all of them. The count is logged so the loss is visible.
    console.error(`[${LABEL}] ${rejected} of ${(rawState.mobs as unknown[]).length} mobs in ${file} were unreadable and will NOT come back.`);
  }

  return {
    status: 'loaded',
    file: {
      schema: FRONTIER_WORLD_SCHEMA,
      version,
      savedAtMs: typeof value.savedAtMs === 'number' && Number.isFinite(value.savedAtMs) ? value.savedAtMs : 0,
      roomId: typeof value.roomId === 'string' ? value.roomId : roomId,
      // Short arrays are padded rather than rejected: `importMobState` floors anything missing to
      // generation 1, and a file written by a build with a smaller actor cap is a legitimate
      // thing to meet after a ROLLBACK DOWN.
      state: { slotGeneration: generations.map((g) => (typeof g === 'number' ? g : 0)), mobs },
    },
  };
}

/**
 * Write the world atomically.
 *
 * THROWS on failure, and the caller decides what to do. A snapshot that cannot be written is an
 * event worth a log line and worth continuing to serve from memory — the world is still correct,
 * it just is not durable yet — but it must never be silent, because silent is how a player
 * discovers it by losing an evening's progress.
 */
export function saveWorld(
  roomId: string,
  state: FrontierPackWorldState,
  file: string = resolveWorldFile(roomId),
  now: number = Date.now(),
): void {
  const payload: FrontierWorldFile = {
    schema: FRONTIER_WORLD_SCHEMA,
    version: FRONTIER_WORLD_SCHEMA_VERSION,
    savedAtMs: now,
    roomId,
    state,
  };
  writeFileAtomic(file, JSON.stringify(payload, null, 2), LABEL);
}

/** Exposed for diagnostics: the directory a world would be written to. */
export function worldDirectory(): string {
  return path.dirname(resolveWorldFile('lobby_1'));
}

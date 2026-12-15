import { createIdleInputState } from '../movement/MovementRuntime';
import { PHYSICS_CONSTANTS } from '../PhysicsConstants';
import { getDefaultSpawnPointsForMap, type Vec3 } from '../sessionContracts';
import type { PlayerState } from '@shared/contracts';
import {
  cloneTropicalHorrorArchetypeAppearance,
  DEFAULT_TROPICAL_HORROR_ARCHETYPE_ID,
  getTropicalHorrorArchetype,
  resolveTropicalHorrorArchetypeId,
  resolveAuthoritativeCharacter,
  FRONTIER_ARCHETYPES,
  getFrontierPhysicalArmor,
  sanitizeRaceId,
  sanitizeVocationId,
  type FrontierArchetypeId,
  type FrontierAttributeAllocation,
  type TropicalHorrorArchetypeId,
} from '@shared/contracts';

interface SpawnablePlayer {
  dead: boolean;
  position: Vec3;
}

interface CreatePlayerStateOptions {
  id: string;
  name: string;
  appearance?: Record<string, unknown> | null;
  archetypeId?: TropicalHorrorArchetypeId | null;
  /** The D2 sheet class. Decides STATS when present. */
  frontierArchetypeId?: FrontierArchetypeId | string | null;
  /** The spent attribute points. NEVER derived stats — the server derives those. */
  allocation?: unknown;
  spawn: Vec3;
  now: number;
  equipment?: string[];
}

interface GetPlayerSpawnPointOptions<TPlayer extends SpawnablePlayer> {
  startIndex: number;
  spawnPoints: Vec3[];
  selectedMap: Parameters<typeof getDefaultSpawnPointsForMap>[0];
  players: Iterable<[string, TPlayer]>;
  excludePlayerId?: string;
  isPositionValid: (position: Vec3, radius: number) => boolean;
  playerCollisionRadius: number;
}

/**
 * The item id whose possession grants the fireball.
 *
 * Named once here rather than spelled twice, because the client spells it in a
 * GAS template id, a `PICKUP_MAP` key and an `itemPicked` branch, and every one
 * of those is a place a rename could land without reaching this file.
 */
const HAS_FIREBALL_TAG_ITEM = 'debug_fireball';

/**
 * The condition tags a player's OWN character grants them.
 *
 * WHY THE SERVER DERIVES THIS ITSELF
 * ----------------------------------
 * `FrontierStartItem.grantsTag` hangs off the ARCHETYPE's starting gear, and
 * the archetype table is in `@shared/contracts` — the one module both sides
 * legitimately read. So the server can resolve "does this character have
 * `HasFireball`?" from authored data without trusting a single field the client
 * sent.
 *
 * What the server must NOT do is read a tag list off the wire. A client that
 * sent `conditionTags: ['HasFireball']` would be asserting its own eligibility,
 * which is the thing being checked.
 *
 * WHY THIS IS EQUIPMENT-DERIVED AND NOT ARCHETYPE-DERIVED
 * The tag belongs to the STAFF, not to the word "arcanist". A Ranger who loots a
 * spirit-swarm staff off a corpse and equips it can cast the fireball; an
 * Arcanist who drops the staff cannot. That is the behaviour the client's
 * `grantsTag` placement already implies, so deriving it from `equipment` keeps
 * the two sides agreeing about who can do what.
 *
 * Returns a `Set` so the ability gate can ask about many required tags without
 * allocating per cast.
 */
export function derivePlayerConditionTags(
  frontierArchetypeId: FrontierArchetypeId | string | null | undefined,
  equipment: readonly string[] | undefined,
): Set<string> {
  const tags = new Set<string>();
  if (!frontierArchetypeId) return tags;

  const archetype = FRONTIER_ARCHETYPES[frontierArchetypeId as FrontierArchetypeId];
  if (!archetype) return tags;

  const held = new Set(equipment ?? []);
  for (const item of archetype.startItems) {
    if (!item.grantsTag) continue;
    // Only a tag the character still HOLDS counts. The auto-equip filter is
    // deliberately not applied: the tag follows the item into the hands, and
    // dropping the staff must take the capability away again.
    if (held.has(item.itemId)) tags.add(item.grantsTag);
  }

  // The TOME, and it is the one tag that is not archetype-derived.
  //
  // `debug_fireball` is a GAS item, not archetype starting gear, so no
  // archetype's startItems carry it and the loop above can never reach it. A
  // player of any class who loots the tome off a corpse must be able to cast
  // what it grants, and without this the server refuses the very cast the client
  // armed it for — the same failure as the missing tag on the client, from the
  // other end, and the two of them failing together is why a fireball was
  // never castable by anyone at all.
  //
  // This is the shape the docblock above describes: EQUIPMENT-derived, not
  // archetype-derived. A Ranger holding the tome can cast; a Vanguard who never
  // looted one cannot.
  if (held.has(HAS_FIREBALL_TAG_ITEM)) tags.add('HasFireball');

  return tags;
}

interface PlayerArchetypeRuntimeState {
  archetypeId: TropicalHorrorArchetypeId;
  archetypeName: string;
  health: number;
  maxHealth: number;
  armor: number;
  maxArmor: number;
  mana: number;
  maxMana: number;
  damageReduction: number;
  damageMultiplier: number;
  attackSpeed: number;
  /**
   * Sheet movement speed, from `deriveFrontierStats().moveSpeed`.
   *
   * Present in the character's derived stats all along but dropped on the floor
   * by this interface, so `PlayerState` never carried it and the snapshot had
   * nothing to send. See the field note on `PlayerState.moveSpeed`.
   */
  moveSpeed: number;
  equipment: string[];
}

/**
 * The character the client asked for, as the SERVER understands it.
 *
 * This is where the server becomes authoritative over a character sheet for the
 * first time. Until now it had no way to see the sheet at all: the archetype
 * table lived on the client, the attribute points lived in `localStorage`, and
 * the only vitals crossing the wire were the ones the client had already
 * derived for itself. The server re-derived its own numbers from a DIFFERENT
 * class table and simply assumed the two agreed — which is the same shape as
 * every other bug in this project: one side computes, the other side assumes.
 *
 * WHAT THE SERVER ACCEPTS
 * ----------------------
 * Point totals only. `resolveAuthoritativeCharacter` returns derived stats
 * computed HERE, from `frontier-archetypes.ts`, and those stats are what the
 * player state is built from. A client cannot inflate health or damage by
 * sending a number, because it never sends a number it can inflate.
 *
 * WHICH IS WHY FALLING BACK IS SAFE HERE
 * --------------------------------------
 * An absent or malformed sheet falls back to the archetype's own base
 * allocation — the same sheet a player gets from opening the creation screen.
 * That is not a cheat vector, and the distinction matters: the fallback hands
 * out a *default*, never a *client-supplied value*. It would be a cheat vector
 * if the payload carried health, and it is important that it does not.
 *
 * Note the returned `source`: 'sheet' vs 'default'. A character that fell back
 * is a character the server could not read, and that should be visible in
 * diagnostics rather than silently indistinguishable from a deliberate choice.
 */
function resolveFrontierCharacter(
  rawArchetypeId?: FrontierArchetypeId | string | null,
  rawAllocation?: unknown,
): {
  archetypeId: FrontierArchetypeId;
  archetypeName: string;
  allocation: FrontierAttributeAllocation;
  maxHealth: number;
  maxMana: number;
  maxShield: number;
  moveSpeed: number;
  armorFraction: number;
  damageMultiplier: number;
  attackSpeed: number;
  equipment: string[];
  source: 'sheet' | 'default';
} {
  const character = resolveAuthoritativeCharacter({
    archetypeId: rawArchetypeId,
    allocation: rawAllocation,
  });
  if (character) {
    const archetype = FRONTIER_ARCHETYPES[character.archetypeId];
    return {
      archetypeId: character.archetypeId,
      archetypeName: archetype.label,
      allocation: character.allocation,
      maxHealth: character.stats.maxHealth,
      maxMana: character.stats.maxMana,
      maxShield: archetype.vitals.maxShield,
      moveSpeed: character.stats.moveSpeed,
      armorFraction: character.stats.armor,
      damageMultiplier: character.stats.damageMultiplier,
      // The sheet has no attack-speed term — D2-style primaries here cover
      // health, mana, speed, crit and damage only. So the archetype does not
      // define one either, and this stays the neutral 1 the old default was.
      attackSpeed: 1,
      equipment: [...new Set(archetype.startItems.map((item) => item.itemId))],
      source: 'sheet',
    };
  }

  // No usable sheet. Default to the first archetype so a player who never
  // opened the creation screen still spawns as somebody rather than as nothing.
  const fallbackId: FrontierArchetypeId = 'vanguard';
  const archetype = FRONTIER_ARCHETYPES[fallbackId];
  const stats = FRONTIER_ARCHETYPES[fallbackId].vitals;
  return {
    archetypeId: fallbackId,
    archetypeName: archetype.label,
    allocation: { ...archetype.baseAllocation },
    maxHealth: stats.maxHealth,
    maxMana: stats.maxMana,
    maxShield: stats.maxShield,
    moveSpeed: stats.moveSpeed,
    armorFraction: stats.armor,
    damageMultiplier: stats.damageMultiplier,
    attackSpeed: 1,
    equipment: [...new Set(archetype.startItems.map((item) => item.itemId))],
    source: 'default',
  };
}

function resolvePlayerArchetypeRuntimeState(
  rawArchetypeId?: TropicalHorrorArchetypeId | null,
  equipment?: string[],
  rawFrontierArchetypeId?: FrontierArchetypeId | string | null,
  rawAllocation?: unknown,
): PlayerArchetypeRuntimeState {
  // The Frontier sheet wins when the client sent one.
  //
  // This is the branch that makes the server authoritative. It used to be
  // unconditional — the TropicalHorror table always decided — and the D2 sheet
  // existed purely on the client, so the two sides could disagree about a
  // player's health indefinitely and nothing would detect it.
  //
  // The key is which table is read, not which branch runs. Both branches below
  // are server-side reads of a `@shared/contracts` table, so there is no longer
  // a client-side number the server has to trust.
  if (rawFrontierArchetypeId != null || rawAllocation != null) {
    const character = resolveFrontierCharacter(rawFrontierArchetypeId, rawAllocation);
    return {
      // THE SHEET DECIDES STATS. IT DOES NOT DECIDE WHO YOU LOOK LIKE.
      //
      // This used to be a hardcoded `DEFAULT_TROPICAL_HORROR_ARCHETYPE_ID`, on the
      // reasoning that the sheet branch "wins". It does win — over the STATS — but
      // `archetypeId` is not a stat. It is the TropicalHorror id, and the contract
      // (`sessionContracts.ts`: "The D2 sheet class; decides stats. Distinct from
      // `archetypeId` above") says it decides APPEARANCE. Discarding the player's
      // lobby pick here threw that away in two places, both invisible:
      //
      //   · `createPlayerState`'s appearance fallback — `cloneTropicalHorrorArchetypeAppearance
      //     (archetype.archetypeId)` — so a reconnect or a late join that arrived
      //     without an `appearance` payload rebuilt the player as the DEFAULT altar
      //     instead of the Ravager they picked. First spawn looked right because
      //     `options.appearance` was still carrying the pick; the second one did not.
      //   · the scoreboard line (`GameSession` snapshot) — which sends `archetypeId`
      //     beside `archetypeName`, so the roster showed the sheet's class NAME next
      //     to the default altar's id, and the two disagreed on the same row.
      //
      // Both are the §3 shape rather than a crash: the stored `p.archetypeId` in the
      // lobby is still the player's pick, so the data is right, and the value the
      // runtime derives from it is quietly not.
      archetypeId: resolveTropicalHorrorArchetypeId(rawArchetypeId) ?? DEFAULT_TROPICAL_HORROR_ARCHETYPE_ID,
      archetypeName: character.archetypeName,
      health: character.maxHealth,
      maxHealth: character.maxHealth,
      // NOTE the unit, and it is a pre-existing trap this change walks past
      // rather than into: the server's `armor` / `maxArmor` fields are a SHIELD
      // pool elsewhere in this file, and `damageReduction` is the fraction. The
      // Frontier model has both concepts and they are not the same numbers, so
      // `maxArmor` takes the shield and `damageReduction` the fraction — the
      // same pairing the TropicalHorror branch used.
      armor: character.maxShield,
      maxArmor: character.maxShield,
      mana: character.maxMana,
      maxMana: character.maxMana,
      // `resolveFrontierCharacter` returns `moveSpeed` as a flat field, not
      // under `stats` — it re-exposes only the derived numbers its callers
      // need. Both branches compute it via `deriveFrontierStats`, so the sheet
      // and the default character agree on the value's provenance.
      moveSpeed: character.moveSpeed,
      damageReduction: character.armorFraction,
      damageMultiplier: character.damageMultiplier,
      attackSpeed: character.attackSpeed,
      equipment: [...new Set(equipment && equipment.length > 0 ? equipment : character.equipment)],
    };
  }

  const archetypeId = resolveTropicalHorrorArchetypeId(rawArchetypeId) ?? DEFAULT_TROPICAL_HORROR_ARCHETYPE_ID;
  const archetype = getTropicalHorrorArchetype(archetypeId);
  const resolvedEquipment = equipment && equipment.length > 0
    ? [...new Set(equipment)]
    : [...new Set(archetype.spawn.weapons.length > 0 ? archetype.spawn.weapons : ['pistol'])];

  return {
    archetypeId,
    archetypeName: archetype.stats.classLabel,
    health: archetype.stats.maxHealth,
    maxHealth: archetype.stats.maxHealth,
    armor: archetype.stats.maxShield,
    maxArmor: archetype.stats.maxShield,
    mana: archetype.stats.maxMana,
    maxMana: archetype.stats.maxMana,
    damageReduction: archetype.stats.armor,
    damageMultiplier: archetype.stats.damageMultiplier,
    attackSpeed: archetype.stats.attackSpeed,
    moveSpeed: archetype.stats.moveSpeed,
    equipment: resolvedEquipment,
  };
}

export function applyPlayerArchetypeState(
  player: PlayerState,
  archetypeId?: TropicalHorrorArchetypeId | null,
  equipment?: string[],
  frontierArchetypeId?: FrontierArchetypeId | string | null,
  allocation?: unknown,
): void {
  const archetype = resolvePlayerArchetypeRuntimeState(
    archetypeId ?? player.archetypeId,
    equipment ?? player.equipment,
    frontierArchetypeId ?? player.frontierArchetypeId,
    allocation ?? player.allocation,
  );
  player.archetypeId = archetype.archetypeId;
  player.archetypeName = archetype.archetypeName;
  player.health = archetype.health;
  player.maxHealth = archetype.maxHealth;
  player.armor = archetype.armor;
  player.maxArmor = archetype.maxArmor;
  player.mana = archetype.mana;
  player.maxMana = archetype.maxMana;
  player.damageReduction = archetype.damageReduction;
  // The per-class profile is derived from the SAME archetype the scalar
  // fraction came from, so the split and the legacy path cannot describe
  // different characters. Reset on every respawn because this function is
  // called by `resetPlayerRuntimeState`.
  player.physicalArmor = getFrontierPhysicalArmor(player.frontierArchetypeId);
  player.damageMultiplier = archetype.damageMultiplier;
  player.attackSpeed = archetype.attackSpeed;
  player.moveSpeed = archetype.moveSpeed;
  player.equipment = [...archetype.equipment];
}

export function createPlayerState(options: CreatePlayerStateOptions): PlayerState {
  const archetype = resolvePlayerArchetypeRuntimeState(
    options.archetypeId,
    options.equipment,
    options.frontierArchetypeId,
    options.allocation,
  );
  return {
    id: options.id,
    name: options.name,
    appearance: options.appearance
      ? { ...options.appearance }
      : { ...cloneTropicalHorrorArchetypeAppearance(archetype.archetypeId) },
    archetypeId: archetype.archetypeId,
    // The two class systems, both retained. `archetypeId` is the TropicalHorror
    // id that drives APPEARANCE (lobby selection, avatar look); `frontierArchetypeId`
    // is the D2 sheet class that drives STATS. They are no longer the same
    // decision, and collapsing them before the UI is consolidated would throw
    // away a player's chosen appearance — so both ride along until Schritt 3
    // removes one of them deliberately.
    frontierArchetypeId: options.frontierArchetypeId ?? null,
    allocation: options.allocation ?? null,
    archetypeName: archetype.archetypeName,
    position: { ...options.spawn },
    rotation: { x: 0, y: 0, z: 0 },
    velocity: { x: 0, y: 0, z: 0 },
    isCrouching: false,
    isAirborne: false,
    groundHeight: options.spawn.y,
    jumpHeld: false,
    currentInput: createIdleInputState(),
    jumpBufferRemaining: 0,
    coyoteTimeRemaining: 0,
    airJumpsRemaining: PHYSICS_CONSTANTS.PLAYER_AIR_JUMPS_MAX,
    pendingMovementIntent: null,
    activeMovementStatuses: [],
    statusMovementModifier: null,
    debugStatusOverride: null,
    health: archetype.health,
    maxHealth: archetype.maxHealth,
    armor: archetype.armor,
    maxArmor: archetype.maxArmor,
    mana: archetype.mana,
    maxMana: archetype.maxMana,
    damageReduction: archetype.damageReduction,
    damageMultiplier: archetype.damageMultiplier,
    attackSpeed: archetype.attackSpeed,
    moveSpeed: archetype.moveSpeed,
    dead: false,
    lastUpdate: options.now,
    lastInputSeq: 0,
    lastProcessedInputSeq: 0,
    lastProcessedInputTick: 0,
    lastMoveCommandAt: 0,
    kills: 0,
    deaths: 0,
    level: 1,
    exp: 0,
    ping: 0,
    equipment: [...archetype.equipment],
    respawnAt: null,
    lifeState: 'ALIVE',
    downedUntilMs: null,
    reviveProgress: 0,
    revivedByPlayerId: null,
    invulnerableUntilMs: null,
    revivesCount: 0,
    returnAnchor: null,
    // RP identity seeds from the (already sanitized) appearance record; the
    // session overrides both from the canonical character record when one
    // exists. Absent/garbage appearance values read as the shared defaults.
    raceId: sanitizeRaceId(options.appearance?.raceId),
    vocationId: sanitizeVocationId(options.appearance?.vocationId),
    emoteId: 'none',
    wantedLevel: 0,
    cuffedUntilMs: 0,
    blessingUntilMs: 0,
    lastOffenseAtMs: 0,
  };
}

export function resetPlayerRuntimeState(player: PlayerState, spawn: Vec3): void {
  player.position = { ...spawn };
  player.rotation = { x: 0, y: 0, z: 0 };
  player.velocity = { x: 0, y: 0, z: 0 };
  player.isCrouching = false;
  player.isAirborne = false;
  player.groundHeight = spawn.y;
  player.jumpHeld = false;
  player.currentInput = createIdleInputState();
  player.jumpBufferRemaining = 0;
  player.coyoteTimeRemaining = 0;
  player.airJumpsRemaining = PHYSICS_CONSTANTS.PLAYER_AIR_JUMPS_MAX;
  player.pendingMovementIntent = null;
  player.activeMovementStatuses = [];
  player.statusMovementModifier = null;
  player.debugStatusOverride = null;
  player.dead = false;
  player.respawnAt = null;
  player.lifeState = 'ALIVE';
  player.downedUntilMs = null;
  player.reviveProgress = 0;
  player.revivedByPlayerId = null;
  player.invulnerableUntilMs = null;
  player.lastMoveCommandAt = 0;
  // Respawn clears the RP transient state: a cuff does not survive death,
  // a blessing is spent, and nobody respawns mid-pose.
  player.emoteId = 'none';
  player.cuffedUntilMs = 0;
  player.blessingUntilMs = 0;

  // The character sheet is forwarded EXPLICITLY, even though it would arrive
  // anyway.
  //
  // It does arrive: `applyPlayerArchetypeState` reads `frontierArchetypeId` and
  // `allocation` off `player` when the arguments are `undefined`, so passing
  // three arguments has been correct by accident since Schritt 2. That is
  // exactly the dependency worth removing rather than relying on. A reader of
  // this line sees three arguments and reasonably concludes the respawn path
  // knows nothing about the sheet — and a future "tidy up the unused params"
  // edit would drop the `??` fallbacks and silently reduce every respawning
  // player to the default Vanguard, mid-match, with no error anywhere.
  //
  // Passing them by name makes the dependency a compile error if the signature
  // changes, which is the only kind that cannot be missed.
  //
  // `equipment` is deliberately NOT reset. It is the player's CURRENT kit, so a
  // respawn re-applies the character's stats without stripping gear picked up
  // since the spawn.
  applyPlayerArchetypeState(
    player,
    player.archetypeId,
    player.equipment,
    player.frontierArchetypeId,
    player.allocation,
  );
}

export function getPlayerSpawnPoint<TPlayer extends SpawnablePlayer>(options: GetPlayerSpawnPointOptions<TPlayer>): Vec3 {
  const points = options.spawnPoints.length > 0
    ? options.spawnPoints
    : getDefaultSpawnPointsForMap(options.selectedMap);
  const orderedCandidates = points.map((_, offset) => points[(options.startIndex + offset) % points.length]);

  for (const candidate of orderedCandidates) {
    if (isSpawnPositionUsable(candidate, options)) {
      return { ...candidate };
    }
  }

  for (const candidate of orderedCandidates) {
    const resolved = findNearbyValidSpawn(candidate, options);
    if (resolved) {
      return resolved;
    }
  }

  return { ...points[options.startIndex % points.length] };
}

function findNearbyValidSpawn<TPlayer extends SpawnablePlayer>(
  origin: Vec3,
  options: GetPlayerSpawnPointOptions<TPlayer>,
): Vec3 | null {
  const radii = [2, 4, 6, 8, 10, 12];
  const steps = 16;

  for (const radius of radii) {
    for (let step = 0; step < steps; step += 1) {
      const angle = (step / steps) * Math.PI * 2;
      const candidate = {
        x: origin.x + Math.cos(angle) * radius,
        y: origin.y,
        z: origin.z + Math.sin(angle) * radius,
      };
      if (isSpawnPositionUsable(candidate, options)) {
        return candidate;
      }
    }
  }

  return null;
}

function isSpawnPositionUsable<TPlayer extends SpawnablePlayer>(
  position: Vec3,
  options: GetPlayerSpawnPointOptions<TPlayer>,
): boolean {
  if (!options.isPositionValid(position, options.playerCollisionRadius)) {
    return false;
  }

  const minSpacingSq = 4;
  for (const [playerId, player] of options.players) {
    if (playerId === options.excludePlayerId || player.dead) continue;
    const dx = player.position.x - position.x;
    const dz = player.position.z - position.z;
    if (dx * dx + dz * dz < minSpacingSq) {
      return false;
    }
  }

  return true;
}
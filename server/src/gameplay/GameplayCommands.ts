import { ABILITY_VALIDATION_PROFILES, type MovementStatusId, type PlayerDebugStatusOverride } from '../rules/AbilityRules';
import { type GameplayEvent, type PlayerMovementIntent } from './GameplayTypes';
import { type Vec3 } from '../sessionContracts';
import { buildDebugStatusOverride, refreshPlayerStatusMovementModifier, type StatusTrackedPlayer } from './StatusRuntime';
import { getWeaponRule, sanitizeWeaponId } from '../rules/WeaponRules';
import { scaleDamageByZone, type HitLocation } from '../rules/hitLocation';
import { type CaravanCommand, type PhysicalDamageSplit, type TradeOfferedItem } from '@shared/contracts';
import { activateWeaponState, ensureWeaponState, type WeaponRuntimeState } from '../rules/WeaponRuntime';
import { serverSkillProgression } from './ServerSkillProgression';
import type { SkillId } from '@shared/contracts';

/**
 * Coerce a client-supplied trade item list into `TradeOfferedItem[]`.
 *
 * The wire payload is `unknown`; the old `as any` let whatever the client sent
 * straight into the trade state machine, which then trusted `itemId` and
 * `count` blindly. This keeps only well-formed rows (non-empty string id,
 * positive finite count), so a malformed offer degrades to "nothing offered"
 * rather than a corrupt trade.
 */
export function readTradeItems(value: unknown): TradeOfferedItem[] {
  if (!Array.isArray(value)) return [];
  const items: TradeOfferedItem[] = [];
  for (const raw of value) {
    if (!raw || typeof raw !== 'object') continue;
    const itemId = (raw as { itemId?: unknown }).itemId;
    const count = (raw as { count?: unknown }).count;
    if (typeof itemId !== 'string' || itemId.length === 0) continue;
    if (typeof count !== 'number' || !Number.isFinite(count)) continue;
    // Floor FIRST, then test: a 0.5 stack passes `> 0` and floors to a zero-count
    // row, which is a corrupt trade item.
    const whole = Math.floor(count);
    if (whole <= 0) continue;
    items.push({ itemId, count: whole });
  }
  return items;
}

export type GameplayCommand =
  | 'weapon_equip'
  | 'weapon_reload'
  | 'player_shoot'
  | 'use_ability'
  /**
   * Spend one unspent point on a tome upgrade axis. The client names
   * (instanceId, axis) only; `ServerTomeService.upgradeTome` re-derives
   * points/rank/caps from the stored instance and refuses atomically.
   */
  | 'upgrade_tome'
  | 'debug_set_status_movement'
  /**
   * Phase 5: accept a quest.
   *
   * Separate from `debug_set_status_movement` in the practical sense that this one
   * is a normal gameplay command a client sends without special permission, and
   * it inherits the 30/s `GAMEPLAY_COMMAND` rate-limit bucket automatically —
   * rate limiting is keyed off the MESSAGE TYPE in `index.ts`, not off the command
   * string.
   */
  | 'quest_accept'
  /** Phase 5: hand a finished quest in and take the reward. */
  | 'quest_claim'
  /**
   * Phase 5: the player entered an NPC's ring, advancing a `visit` objective.
   *
   * An INTENT, not an assertion. The client reports where it walked; the session
   * decides whether that is true, because a client allowed to *claim* a visit
   * could complete the daily by standing still.
   */
  | 'quest_visit'
  /**
   * The player reports arriving inside a zone, advancing a `reach-zone` objective.
   *
   * An INTENT, like `quest_visit`. The client sends the zone id from its
   * discovery boundary; the session re-tests the player's own position against
   * the same zone table (`isInsideZoneDiscoveryRadius` in shared-contracts)
   * before crediting, so a forged report from across the map credits nothing.
   * Until this command existed the client sent it into `default: break` and
   * online reach-zone objectives could never complete.
   */
  | 'quest_reach_zone'
  /**
   * Phase 6: the player activates a waypoint (discovers it).
   *
   * An INTENT. The client reports the waypoint id; the session validates the
   * player's position against the waypoint's interaction radius before crediting
   * the discovery. This prevents a forged discovery from anywhere on the map.
   */
  | 'waypoint_discover'
  /**
   * Phase 6: the player teleports from one discovered waypoint to another.
   *
   * An INTENT. The client reports the target waypoint id; the session validates
   * that the player is at a discovered waypoint, the target is discovered, and
   * the player is not in combat. The actual position write is done here after
   * validation.
   */
  | 'waypoint_teleport'
  /**
   * Mount: summon a mount (2s cast, cooldown after dismiss).
   */
  | 'mount_summon'
  | 'mount_dismiss'
  /**
   * Mount: dismiss the current mount.
   */
  /**
   * Phase 7: world map — walk a connection between two regions.
   *
   * An INTENT. The client reports the connection id; the session validates
   * that both endpoints are discovered regions before crediting the walk.
   */
  | 'worldmap_walk_connection'
  /**
   * Phase 7: world map — mark an act as completed.
   *
   * An INTENT. The client reports the act id; the session validates it.
   */
  | 'worldmap_complete_act'
  /**
   * Phase 7: world map — unlock a gate.
   *
   * An INTENT. The client reports the gate id; the session validates it.
   */
  | 'worldmap_unlock_gate'
  /**
   * MMO instance transition: enter an instanced dungeon through a portal.
   *
   * An INTENT validated against the player's authoritative server position and
   * the shared portal definition. The session/provisioning layer owns the
   * actual room/session transfer; this command only requests it.
   */
  | 'enter_dungeon_portal'
  /**
   * Mount: equip gear in a slot (saddle, barding, saddlebags).
   */
  | 'mount_gear_equip'
  /**
   * Mount: unequip gear from a slot.
   */
  | 'mount_gear_unequip'
  /**
   * F5: send a chat message (global / local / system).
   *
   * Gated on the frontier map HERE rather than in `GameplayCommands`, so the
   * generic command file stays map-agnostic. Fail-closed: a wrong map means no
   * chat, not chat in the wrong game.
   */
  | 'chat_send'
  // W8: bank
  | 'bank_deposit'
  | 'bank_withdraw'
  | 'bank_state'
  // W8: trading
  | 'trade_offer'
  | 'trade_accept'
  | 'trade_decline'
  | 'trade_cancel'
  // W8: gathering
  | 'gather'
  // W8: bestiary
  | 'bestiary_sight'
  | 'bestiary_kill'
  | 'bestiary_state'
  // W8: social lists
  | 'social_add_friend'
  | 'social_add_ignore'
  | 'social_remove_friend'
  | 'social_remove_ignore'
  | 'social_state'
  // W8: social mechanics
  | 'social_mechanic_activate'
  // W3: caravan (Silkroad convoy). The names come from `CARAVAN_COMMANDS` in
  // @shared/contracts, and the CLIENT sends from the same table. They used to
  // be two literals — the client sent `CARAVAN_START` and this union is
  // lowercase — so every caravan command hit `default: break`, silently. A
  // drift here is now a type error rather than a dead packet.
  | CaravanCommand;

export interface GameplayCommandActor extends StatusTrackedPlayer {
  id: string;
  dead: boolean;
  equipment: string[];
  mana: number;
  attackSpeed: number;
  /**
   * The attacker's outgoing damage scale.
   *
   * Declared here, non-optional, because BOTH damage paths in this file depend
   * on it: the player path via `applyDamage`, and the mob path directly. It was
   * previously reachable only through the `PlayerState` the session happens to
   * pass, so the mob path could not read it without the generic constraint
   * admitting to it — the exact shape of bug where a narrow interface hides a
   * rule the implementation needs.
   *
   * Non-optional matches `PlayerState`, which always populates it from the
   * archetype. A `?? 1` here would silently paper over a future actor that
   * forgot to set it.
   */
  damageMultiplier: number;
  pendingMovementIntent?: PlayerMovementIntent | null;
}

interface GameplayCommandExecutionOptions<TActor extends GameplayCommandActor> {
  actor: TActor;
  command: GameplayCommand;
  data: Record<string, unknown>;
  weaponStates: Map<string, WeaponRuntimeState>;
  canUseWeapons: (actor: TActor) => boolean;
  syncPlayerEntity: (playerId: string) => void;
  pushGameplayEvent: (event: GameplayEvent) => void;
  dispatchGameplayCommand: (command: GameplayCommand, data: Record<string, unknown>) => void;
  sanitizeOrigin: (actor: TActor, raw: unknown) => Vec3;
  sanitizeDirection: (raw: unknown) => Vec3;
  sanitizeTimestamp: (raw: unknown) => number;
  validateHitscan: (playerId: string, weaponId: string, origin: Vec3, direction: Vec3, timestamp: number) => string | null;
  /**
   * Apply authoritative damage. Returns true when this hit killed (or downed)
   * the target — the tome kill-XP seam. Sessions/doubles that don't report
   * outcomes return void, which callers read as "not killed".
   */
  applyDamage: (
    targetId: string,
    amount: number,
    sourceId: string,
    damage?: { hitLocation?: HitLocation; physical?: PhysicalDamageSplit; damageType?: string },
  ) => boolean | void;
  /**
   * Where on the already-validated target the ray landed.
   *
   * Optional: a session that wires no zone rules keeps the scalar path. The
   * session answers from the target's AUTHORITATIVE capsule, never the
   * client's mesh, so a forged "head" cannot turn into a server-side bonus.
   */
  resolveHitLocation?: (targetId: string, origin: Vec3, direction: Vec3, timestamp: number) => HitLocation | null;
  /**
   * Apply a movement status to a player.
   *
   * Optional for the same reason `resolveMobHit` is: a PvP session that wires
   * no statuses keeps working. The limb row of the zone table is the only
   * caller today, and it passes `status_slowed`.
   */
  applyMovementStatus?: (targetId: string, statusId: MovementStatusId, sourceId: string) => void;
  /**
   * Phase 5: accept / turn in a quest.
   *
   * Optional for the same reason `resolveMobHit` is — this file must not depend on
   * the quest runtime, so a PvP session that wires neither keeps working and
   * simply has no quests. Each port is also the place where the MAP gate lives:
   * the session answers "not a frontier session" by not wiring them, rather than
   * this file learning what a map is.
   *
   * Both take the player id from `actor`, never from `data`. A command that let a
   * client name whose quest to accept would be a command any player could use on
   * anyone else's log.
   */
  acceptQuest?: (playerId: string, questId: string) => void;
  claimQuest?: (playerId: string, questId: string) => void;
  /**
   * The player entered an NPC's ring.
   *
   * Takes the npc id from the wire and the player id from `actor`, never the
   * other way round. The port is NOT expected to trust the id: the session checks
   * the player's own position against `AURELIA_NPCS` before crediting, so a
   * forged `quest_visit` from a player standing in a field credits nothing.
   */
  visitNpc?: (playerId: string, npcId: string) => void;
  /**
   * The player reports arriving in a zone.
   *
   * Same trust shape as `visitNpc`: the id comes from the wire, the player id
   * from `actor`, and the session is NOT expected to trust the report — it
   * re-tests the player's position against the shared zone table first.
   */
  reachZone?: (playerId: string, zoneId: string) => void;
  /**
   * Phase 6: discover a waypoint.
   *
   * The client reports the waypoint id; the session validates the player's
   * position against the waypoint's interaction radius before crediting.
   * Optional so non-frontier sessions keep working.
   */
  discoverWaypoint?: (playerId: string, waypointId: string, playerX: number, playerZ: number) => boolean;
/**
   * Phase 6: teleport between waypoints.
   *
   * The client reports the target waypoint id; the session validates position,
   * discovery, and combat lock. The position write is done here.
   * Optional so non-frontier sessions keep working.
   */
  teleportToWaypoint?: (playerId: string, targetWaypointId: string, playerX: number, playerZ: number) => { ok: boolean; message?: string };
  /**
   * Phase 7: world map — walk a connection between two regions.
   */
  walkWorldConnection?: (playerId: string, connectionId: string) => boolean;
  /**
   * Phase 7: world map — mark an act as completed.
   */
  completeWorldAct?: (playerId: string, actId: string) => boolean;
  /**
   * Phase 7: world map — unlock a gate.
   */
  unlockWorldGate?: (playerId: string, gateId: string) => boolean;
  /**
   * Raycast the server-authoritative frontier mob population.
   *
   * Optional, so this file has no dependency on the pack runtime and every
   * existing caller and test double keeps working unchanged. When absent, mobs
   * simply are not shootable — which is the pre-Phase-3 behaviour, and the
   * right failure direction: a missing hook means "you cannot kill a mob", not
   * "you can kill anything".
   */
  resolveMobHit?: (request: {
    playerId: string;
    origin: Vec3;
    direction: Vec3;
    weaponId: string;
    range: number;
    timestamp: number;
  }) => { mobIndex: number; mobGeneration: number; mobDistance: number; hitLocation?: HitLocation } | null;
  damageFrontierMob?: (mobIndex: number, amount: number, sourcePlayerId: string) => void;
  validateAbilityUse: (actor: TActor, abilityId: string, data: Record<string, unknown>, now: number) => { accepted: boolean; cooldownSec: number; manaCost: number };
  /**
   * Tome authority: possession + level/attribute requirements for tome-gated
   * skills (`ServerTomeService.validateCast`). Optional so sessions without
   * tomes keep working; when wired, a refused cast breaks BEFORE mana or
   * cooldown are spent — a locked tome costs the player nothing.
   */
  validateTomeCast?: (playerId: string, skillId: string) => { ok: boolean; reason?: string };
  /**
   * Award tome XP on cast/hit. Returns the progress payload for the
   * `tomeProgress` event field, or null when nothing was awarded (not
   * tome-gated, no tome held, or the write failed).
   */
  awardTomeXp?: (playerId: string, skillId: string, source: 'cast' | 'hit' | 'kill') => { skillId: string; rank: number; xp: number; rankedUp: boolean; unspentPoints: number } | null;
  /**
   * Spend one unspent tome point on an upgrade axis. The session validates
   * everything against the stored instance; the client names only
   * (instance, axis). Optional so non-frontier sessions ignore the command.
   */
  upgradeTome?: (playerId: string, instanceId: string, axis: string) => { ok: boolean; reason?: string };
  resolveAbilityProjectileTarget: (playerId: string, origin: Vec3, direction: Vec3, range: number, timestamp: number) => string | null;
  buildAbilityMovementIntent: (actor: TActor, abilityId: string, data: Record<string, unknown>) => PlayerMovementIntent | undefined;
  applyAbilityMovementStatuses: (actor: TActor, abilityId: string, data: Record<string, unknown>, now: number) => void;
  readFiniteNumber: (value: unknown) => number | undefined;
  clamp01: (value: number) => number;
  allowDebugStatusHooks: boolean;
  /**
   * Mount: summon a mount for the player.
   * Optional — only wired in frontier sessions.
   */
  summonMount?: (playerId: string, variantId: string, position: { x: number; y: number; z: number }) => { ok: boolean; mountId?: string; cooldownMs?: number; reason?: string };
  /**
   * Mount: dismiss the player's current mount.
   * Optional — only wired in frontier sessions.
   */
  dismissMount?: (playerId: string) => { ok: boolean; cooldownMs?: number; reason?: string };
  /**
   * Mount: equip gear in a slot.
   * Optional — only wired in frontier sessions.
   */
  equipMountGear?: (playerId: string, slot: string, gearId: string) => { ok: boolean; reason?: string };
  /**
   * Mount: unequip gear from a slot.
   * Optional — only wired in frontier sessions.
   */
  unequipMountGear?: (playerId: string, slot: string) => { ok: boolean; reason?: string };
  /**
   * Mount: get the player's current mount state (for sync).
   * Optional — only wired in frontier sessions.
   */
  getMountState?: (playerId: string) => { instanceId: string; variantId: string; position: { x: number; y: number; z: number }; rotation: number; stamina: number; isGalloping: boolean; gear: Record<string, string>; ownerId: string; summonCooldownMs: number } | null;
  /**
   * Request a portal-to-instance transition. The implementation validates portal
   * id/proximity/eligibility using authoritative player state and asks the
   * server runtime to provision/transfer.
   */
  enterDungeonPortal?: (playerId: string, portalId: string, riskMode?: boolean) => void | Promise<void>;
  // W8 bank
  bankDeposit?: (playerId: string, itemId: string, count: number) => { ok: boolean; reason?: string };
  bankWithdraw?: (playerId: string, itemId: string, count: number) => { ok: boolean; reason?: string };
  bankState?: (playerId: string) => void;
  // W8 trading
  tradeOffer?: (fromPlayerId: string, toPlayerId: string, offeredItems: readonly { itemId: string; count: number }[], requestedItems: readonly { itemId: string; count: number }[]) => { ok: boolean; reason?: string; tradeId?: string };
  tradeAccept?: (playerId: string, tradeId: string) => { ok: boolean; reason?: string };
  tradeDecline?: (playerId: string, tradeId: string) => { ok: boolean; reason?: string };
  tradeCancel?: (playerId: string, tradeId: string) => { ok: boolean; reason?: string };
  // W8 gathering
  gatherNode?: (playerId: string, nodeId: string) => { ok: boolean; reason?: string };
  // W8 bestiary
  bestiarySight?: (playerId: string, variantId: string) => void;
  bestiaryKill?: (playerId: string, variantId: string) => void;
  bestiaryState?: (playerId: string) => void;
  // W8 social
  socialAddFriend?: (playerId: string, friendId: string, note?: string) => { ok: boolean; reason?: string };
  socialAddIgnore?: (playerId: string, targetId: string) => { ok: boolean; reason?: string };
  socialRemoveFriend?: (playerId: string, friendId: string) => { ok: boolean; reason?: string };
  socialRemoveIgnore?: (playerId: string, targetId: string) => { ok: boolean; reason?: string };
  socialState?: (playerId: string) => void;
  socialMechanicActivate?: (playerId: string, mechanicId: string, x: number, z: number) => { ok: boolean; reason?: string };
  // W3: caravan. Optional — only wired in frontier sessions. Fail-closed: a
  // session that wires none of these ignores the commands rather than running
  // them in a game that has no caravans.
  caravanStart?: (playerId: string, convoyId: string, waypointId: string) => void;
  caravanWaypoint?: (playerId: string, convoyId: string, waypointId: string) => void;
  caravanAttack?: (playerId: string, convoyId: string, damage: number) => void;
  caravanLoot?: (playerId: string, convoyId: string) => void;
  caravanArrived?: (playerId: string, convoyId: string) => void;
}

export function executeGameplayCommand<TActor extends GameplayCommandActor>(options: GameplayCommandExecutionOptions<TActor>): void {
  const { actor, command, data } = options;

  switch (command) {
    case 'weapon_equip': {
      if (actor.dead) break;
      const weaponId = sanitizeWeaponId(data.weaponId, actor.equipment[0] ?? 'pistol');
      const weaponState = ensureWeaponState(options.weaponStates, actor.id, weaponId);
      // Cancel an in-progress reload BEFORE the switch so the OUTGOING
      // weapon's stashed record doesn't inherit a reload this equip just
      // cancelled; then swap. `activateWeaponState` stashes the outgoing
      // weapon's flat numbers and loads the incoming weapon's own — rule
      // defaults on first use, `-1/-1` for melee, which is exactly what the
      // HUD's `∞` branch reads. The old code relabelled `equippedWeaponId`
      // over the shared block, which is how the Frontier Shortsword ended up
      // displaying the pistol's 12/96.
      weaponState.isReloading = false;
      weaponState.reloadEndsAt = 0;
      activateWeaponState(weaponState, weaponId);
      actor.equipment = [weaponId, ...actor.equipment.filter((item) => item !== weaponId)];
      options.syncPlayerEntity(actor.id);
      options.pushGameplayEvent({
        type: 'weapon_equip',
        playerId: actor.id,
        weaponId,
        equipment: [...actor.equipment],
        timestamp: Date.now(),
      });
      break;
    }
    case 'weapon_reload': {
      if (!options.canUseWeapons(actor)) break;
      const weaponId = sanitizeWeaponId(data.weaponId, actor.equipment[0] ?? 'pistol');
      const weaponState = ensureWeaponState(options.weaponStates, actor.id, weaponId);
      // The gates below must read the REQUESTED weapon's ammo rather than
      // whatever the shared block was last labelled with. No-op when the
      // weapon is already active (the normal case).
      activateWeaponState(weaponState, weaponId);
      const rule = getWeaponRule(weaponId);
      const now = Date.now();
      if (weaponState.isReloading && weaponState.reloadEndsAt > now) break;
      // Melee (`magazineSize === -1`) also lands here: `currentAmmo >=
      // magazineSize` is `-1 >= -1`, so a sword never starts a reload.
      if (weaponState.currentAmmo >= rule.magazineSize || weaponState.reserveAmmo <= 0) break;

      weaponState.isReloading = true;
      weaponState.reloadEndsAt = now + Math.round(rule.reloadTime * 1000);
      options.syncPlayerEntity(actor.id);
      options.pushGameplayEvent({
        type: 'weapon_reload',
        playerId: actor.id,
        weaponId,
        timestamp: now,
      });
      break;
    }
    case 'player_shoot': {
      if (!options.canUseWeapons(actor)) break;
      const weaponId = sanitizeWeaponId(data.weapon, actor.equipment[0] ?? 'pistol');
      const weaponState = ensureWeaponState(options.weaponStates, actor.id, weaponId);
      activateWeaponState(weaponState, weaponId);
      const rule = getWeaponRule(weaponId);
      const now = Date.now();
      if (weaponState.isReloading && weaponState.reloadEndsAt > now) break;

      const effectiveFireRate = Math.max(0.01, rule.fireRate * Math.max(0.1, actor.attackSpeed || 1));
      const minIntervalMs = Math.max(40, Math.round((1000 / effectiveFireRate) * 0.85));
      if (now - weaponState.lastShotAt < minIntervalMs) break;

      // `magazineSize === -1` is the melee/no-magazine sentinel: infinite
      // use, nothing to drain. The old shared block never took this branch
      // for a sword — it read the PISTOL's 12 and decremented the pistol on
      // every swing; and with a melee-first spawn it read `-1` and refused
      // the attack outright. Both are the same bug from two directions.
      // `magazineSize === -1` is the melee/no-magazine sentinel: infinite
      // use, nothing to drain. The old shared block never took this branch
      // for a sword — it read the PISTOL's 12 and decremented the pistol on
      // every swing; and with a melee-first spawn it read `-1` and refused
      // the attack outright. Both are the same bug from two directions.
      const hasMagazine = rule.magazineSize !== -1;
      if (hasMagazine && weaponState.currentAmmo <= 0) {
        if (weaponState.reserveAmmo > 0) {
          options.dispatchGameplayCommand('weapon_reload', { weaponId });
        }
        break;
      }

      const origin = options.sanitizeOrigin(actor, data.origin);
      const direction = options.sanitizeDirection(data.direction);
      const timestamp = options.sanitizeTimestamp(data.timestamp);
      const shotId = typeof data.shotId === 'string' && data.shotId.trim() ? data.shotId : `shot_${actor.id}_${now}`;

      weaponState.lastShotAt = now;
      weaponState.isReloading = false;
      weaponState.reloadEndsAt = 0;
      if (hasMagazine) {
        weaponState.currentAmmo = Math.max(0, weaponState.currentAmmo - 1);
      }

      const hitId = options.validateHitscan(actor.id, weaponId, origin, direction, timestamp);
      if (hitId) {
        // The zone is resolved once and used for BOTH the damage multiplier and
        // the limb status. It comes from the authoritative capsule, never the
        // client's mesh. `applyDamage` applies the multiplier itself, so the
        // unscaled `rule.damage` is what travels here.
        const zone = options.resolveHitLocation?.(hitId, origin, direction, timestamp) ?? null;
        options.applyDamage(hitId, rule.damage, actor.id, {
          hitLocation: zone ?? undefined,
          physical: rule.physical,
          damageType: rule.damageType,
        });
        if (zone === 'limb') {
          options.applyMovementStatus?.(hitId, 'status_slowed', actor.id);
        }
      }
      // Phase 3: server-authoritative frontier mobs are NOT in the collision
      // authority — deliberately, since putting them there would let them block
      // player movement, a balance decision nobody has made. That means the
      // hitscan above cannot see them and returns no hit.
      //
      // So the shooting path needs a second raycast. It is a port rather than an
      // extension, and it is the missing half of "a player can kill a mob".
      // `resolveMobHit` is injected so this file keeps no knowledge of the pack
      // runtime; the session supplies the implementation.
      const mobHit = options.resolveMobHit?.({
        playerId: actor.id,
        origin,
        direction,
        weaponId,
        range: rule.range,
        timestamp,
      });
      // Scaled by the same multiplier the PLAYER damage path applies, which
      // `GameSession.applyDamage` does and the pack path did not.
      //
      // This is an asymmetry, not a rounding difference: `applyDamage` looks
      // up the attacker and multiplies, then `damageFrontierMob` bypasses it
      // entirely by calling the pack runtime directly. So a player with any
      // damage buff hit players for more and mobs for less, from the same
      // trigger pull.
      //
      // The multiplier is applied HERE, at the one place both damage paths
      // pass through, rather than inside `damageFrontierMob` — that port is
      // also used by the dev/test paths, and duplicating a balance rule into
      // it would create a second place to forget it.
      //
      // Rounded to 2 decimals and clamped at zero, EXACTLY as
      // `GameSession.applyDamage` does for players. "The same multiplier" is
      // not the same as "the rule": both numbers come off one trigger pull and
      // must be on identical footing at the MULTIPLIER stage.
      //
      // That stage is where parity is claimed, and only there. The stages
      // after it are still not symmetric: `applyPlayerDamage` applies
      // `damageReduction` and consumes armor, and a mob has neither. That is a
      // deliberate consequence of mobs living outside the collision authority,
      // and closing it is a balance decision, not a copy-paste — so it is named
      // here rather than papered over by claiming full equivalence.
      //
      // NOT applied here: the client's `enhancementLevel` and
      // `skillDamageBonus`. Those live in the client's recomputed stat block,
      // and accepting them from the wire would mean trusting the client with
      // its own damage numbers. The server owns the weapon table until it
      // mirrors the smith and skill systems; that gap is a real one and is
      // recorded rather than papered over by trusting the shooter.
      //
      // Hoisted ABOVE the `if`, because the hit-feedback event below reports the
      // same figure. Declaring it inside the block and reading it in the event
      // spread is a block-scope error: a compile failure, and at runtime a
      // `ReferenceError` on every single mob hit.
      const scaledDamage = Math.max(0, Math.round(scaleDamageByZone(rule.damage * actor.damageMultiplier, mobHit?.hitLocation) * 100) / 100);
      if (mobHit) {
        options.damageFrontierMob?.(mobHit.mobIndex, scaledDamage, actor.id);
      }

      options.syncPlayerEntity(actor.id);
      options.pushGameplayEvent({
        type: 'player_shoot',
        shooterId: actor.id,
        weaponId,
        origin,
        direction,
        hitId,
        shotId,
        timestamp,
        // Phase 3: the mob result travels back on the shot that caused it.
        //
        // A separate `mob_hit` event would be cleaner in isolation, but it
        // costs a second packet per trigger pull and — worse — it can arrive
        // after the *next* shot, so a fast weapon pairs the wrong hit with the
        // wrong shot. The shotId is already the correlation key; reusing it means
        // the client can drop a hit that arrives after its shot was superseded.
        //
        // Only the SHOOTER is told. Broadcasting a hit confirmation for every
        // bullet in a firefight is noise; the mob's HP reaches everyone through
        // the snapshot, which is the only thing they act on.
        //
        // The generation rides along so the client can recognise a confirmation
        // for a mob that died mid-flight and whose slot has since been refilled.
        ...(mobHit
          ? {
              mobHit: {
                mobIndex: mobHit.mobIndex,
                mobGeneration: mobHit.mobGeneration,
                mobDistance: mobHit.mobDistance,
                // The SAME number that was applied above, not the raw weapon
                // table value. Reporting the pre-multiplier figure meant a
                // buffed shooter's hit marker read lower than the damage the
                // mob actually took — the client was told one thing and the
                // mob's HP bar did another, from one trigger pull.
                damage: scaledDamage,
              },
            }
          : {}),
      });
      break;
    }
    case 'use_ability': {
      if (actor.dead) break;
      const abilityId = typeof data.abilityId === 'string' ? data.abilityId.trim() : '';
      if (!abilityId) break;

      const now = Date.now();
      const validation = options.validateAbilityUse(actor, abilityId, data, now);
      if (!validation.accepted) break;

      // Tome authority: a tome-gated skill needs its tome held AND its
      // level/attribute requirements met. Checked after the generic ability
      // validation (cooldown/mana/gates) but BEFORE anything is spent, so a
      // refusal is free. The shared rule lives in contracts; the session
      // answers from its snapshot, never from client-sent numbers.
      const tomeValidation = options.validateTomeCast?.(actor.id, abilityId);
      if (tomeValidation && !tomeValidation.ok) break;

      actor.mana = Math.max(0, actor.mana - validation.manaCost);
      const movementIntent = options.buildAbilityMovementIntent(actor, abilityId, data);
      if (movementIntent) {
        actor.pendingMovementIntent = movementIntent;
      }

      const profile = ABILITY_VALIDATION_PROFILES[abilityId];
      let hitId: string | null = null;
      let tomeHitProgress: { skillId: string; rank: number; xp: number; rankedUp: boolean; unspentPoints: number } | null = null;
      if (profile?.delivery === 'Projectile') {
        const origin = options.sanitizeOrigin(actor, data.origin);
        const direction = options.sanitizeDirection(data.direction);
        const range = profile.maxRange ?? 0;
        hitId = options.resolveAbilityProjectileTarget(actor.id, origin, direction, range, now);
        if (hitId) {
          // The damage is the PROFILE's, not a literal.
          //
          // This was `options.applyDamage(hitId, 25, actor.id)` — one flat
          // number for every projectile ability in the game, which happened to
          // be the fireball's client-side literal as well. Two consequences,
          // both invisible until measured: a grenade launcher and an ice lance
          // dealt the same damage as each other and as the fireball, and none of
          // them scaled by the shooter's `damageMultiplier`, which the hitscan
          // path one case above already did.
          //
          // `damage` joins `cooldownSec`/`manaCost` as a field the profile
          // carries, in the same deliberate duplication: the server must not
          // resolve a damage figure through a module the client can ship a
          // different version of. `test/server/AbilityRules.test.ts` pins the
          // profile table to the client's registry so the duplication cannot
          // drift.
          const scaledDamage = (profile.damage ?? 0) * (actor.damageMultiplier ?? 1);
          const killed = options.applyDamage(hitId, scaledDamage, actor.id) === true;
          // Tome XP on the landed hit; a lethal hit awards kill XP INSTEAD
          // (the kill subsumes the hit — awarding both would pay 45 for one
          // projectile). `applyDamage` reports the kill via its return; the
          // session observes its own kill-credit callback, so this is the
          // authoritative outcome, not a re-derivation.
          tomeHitProgress = killed
            ? (options.awardTomeXp?.(actor.id, abilityId, 'kill') ?? null)
            : (options.awardTomeXp?.(actor.id, abilityId, 'hit') ?? null);
        }
      }

      options.applyAbilityMovementStatuses(actor, abilityId, data, now);
      options.syncPlayerEntity(actor.id);

      // ── Server-Authority Skill-XP nach erfolgreichem Cast ──
      let skillProgressEvent;
      const skillProfile = ABILITY_VALIDATION_PROFILES[abilityId];
      if (skillProfile) {
        const xpResult = serverSkillProgression.grantXP(actor.id, abilityId as SkillId, 10);
        if (xpResult) {
          skillProgressEvent = {
            skillId: abilityId,
            newLevel: xpResult.newLevel,
            newPoints: xpResult.newPoints,
            newXp: xpResult.newXp,
          };
        }
      }

      // Tome XP on cast. A hit this swing already awarded its own grant
      // (applied sequentially, both persisted); the event reports the hit
      // award when present because it is the later, larger fact.
      const tomeCastProgress = options.awardTomeXp?.(actor.id, abilityId, 'cast') ?? null;
      const tomeProgress = tomeHitProgress ?? tomeCastProgress;

      options.pushGameplayEvent({
        type: 'use_ability',
        playerId: actor.id,
        abilityId,
        cooldown: validation.cooldownSec,
        movementIntent,
        hitId,
        timestamp: now,
        skillProgress: skillProgressEvent,
        ...(tomeProgress ? { tomeProgress } : {}),
      });
      break;
    }
    case 'upgrade_tome': {
      // Spend one unspent point on a tome upgrade axis. The client names
      // (instance, axis) only; the session re-derives points/rank/caps from
      // the stored instance and refuses without mutating on any mismatch.
      // Success reaches the client as an inventory sync (the instance's
      // tomeState changed) — the same channel every other tome mutation uses.
      if (actor.dead) break;
      const instanceId = typeof data.instanceId === 'string' ? data.instanceId : '';
      const axis = typeof data.axis === 'string' ? data.axis : '';
      if (!instanceId || !axis) break;
      options.upgradeTome?.(actor.id, instanceId, axis);
      break;
    }
    case 'debug_set_status_movement': {
      if (!options.allowDebugStatusHooks) break;
      actor.debugStatusOverride = buildDebugStatusOverride(data, options.readFiniteNumber, options.clamp01);
      refreshPlayerStatusMovementModifier(actor, Date.now());
      options.syncPlayerEntity(actor.id);
      break;
    }
    case 'quest_accept': {
      // A dead player cannot walk to a bounty board, so acceptance is refused.
      // NOT refused on the claim side as well: a player who is killed by the
      // finishing blow arrives here dead with a completed quest, and refusing
      // that turn-in would mean the reward is only collectable by not dying —
      // which is a strange tax on a quest that was already earned.
      if (actor.dead) break;
      const questId = sanitizeQuestId(data.questId);
      if (!questId) break;
      options.acceptQuest?.(actor.id, questId);
      break;
    }
    case 'quest_claim': {
      const questId = sanitizeQuestId(data.questId);
      if (!questId) break;
      options.claimQuest?.(actor.id, questId);
      break;
    }
    case 'quest_visit': {
      // NOT gated on `actor.dead`. A visit is "this player was standing here",
      // and a player who got killed by the walk to the smith still walked to the
      // smith. Gating it would make the daily require surviving the approach.
      const npcId = sanitizeQuestId(data.npcId);
      if (!npcId) break;
      options.visitNpc?.(actor.id, npcId);
      break;
    }
    case 'quest_reach_zone': {
      // NOT gated on `actor.dead`, same reasoning as `quest_visit`: the arrival
      // already happened; dying on the way into the zone does not un-arrive it.
      const zoneId = typeof data.zoneId === 'string' ? data.zoneId.trim() : '';
      if (!zoneId) break;
      options.reachZone?.(actor.id, zoneId);
      break;
    }
    case 'waypoint_discover': {
      // An intent — validate position before crediting discovery.
      // Not gated on actor.dead: a player who dies at the waypoint still discovered it.
      const waypointId = typeof data.waypointId === 'string' ? data.waypointId.trim() : '';
      const playerX = options.readFiniteNumber(data.x);
      const playerZ = options.readFiniteNumber(data.z);
      if (!waypointId || playerX === undefined || playerZ === undefined) break;
      options.discoverWaypoint?.(actor.id, waypointId, playerX, playerZ);
      break;
    }
    case 'waypoint_teleport': {
      // An intent — validate position, discovery, and combat lock before teleporting.
      if (actor.dead) break;
      const targetWaypointId = typeof data.targetWaypointId === 'string' ? data.targetWaypointId.trim() : '';
      const playerX = options.readFiniteNumber(data.x);
      const playerZ = options.readFiniteNumber(data.z);
      if (!targetWaypointId || playerX === undefined || playerZ === undefined) break;
      options.teleportToWaypoint?.(actor.id, targetWaypointId, playerX, playerZ);
      break;
    }
    case 'worldmap_walk_connection': {
      const connectionId = typeof data.connectionId === 'string' ? data.connectionId.trim() : '';
      if (!connectionId) break;
      options.walkWorldConnection?.(actor.id, connectionId);
      break;
    }
    case 'worldmap_complete_act': {
      const actId = typeof data.actId === 'string' ? data.actId.trim() : '';
      if (!actId) break;
      options.completeWorldAct?.(actor.id, actId);
      break;
    }
    case 'worldmap_unlock_gate': {
      const gateId = typeof data.gateId === 'string' ? data.gateId.trim() : '';
      if (!gateId) break;
      options.unlockWorldGate?.(actor.id, gateId);
      break;
    }
    case 'enter_dungeon_portal': {
      if (actor.dead) break;
      const portalId = typeof data.portalId === 'string' ? data.portalId.trim() : '';
      if (!portalId) break;
      void options.enterDungeonPortal?.(actor.id, portalId, data.riskMode === true);
      break;
    }
    case 'mount_summon': {
      // Mount summon: player requests to summon a mount.
      // The session validates combat lock, cooldown, and spawns the mount.
      if (actor.dead) break;
      const variantId = typeof data.variantId === 'string' ? data.variantId.trim() : '';
      if (!variantId) break;
      // FLAT x/y/z — the shape `MultiplayerClient.sendMountSummon` actually
      // posts (`{ variantId, x, y, z }`), the same one `waypoint_teleport`
      // reads above. This case used to read a nested `data.position`, which
      // the client never sends: the guard broke and every summon was silently
      // refused server-side while the client waited for a MOUNT_STATE that
      // could never arrive — mounts appeared dead in multiplayer only.
      const summonX = options.readFiniteNumber(data.x);
      const summonY = options.readFiniteNumber(data.y);
      const summonZ = options.readFiniteNumber(data.z);
      if (summonX === undefined || summonY === undefined || summonZ === undefined) break;
      options.summonMount?.(actor.id, variantId, { x: summonX, y: summonY, z: summonZ });
      break;
    }
    case 'mount_dismiss': {
      // Mount dismiss: player requests to dismiss their current mount.
      if (actor.dead) break;
      options.dismissMount?.(actor.id);
      break;
    }
    case 'mount_gear_equip': {
      // Mount gear equip: player equips gear in a slot (saddle, barding, saddlebags).
      if (actor.dead) break;
      const slot = typeof data.slot === 'string' ? data.slot.trim() : '';
      const gearId = typeof data.gearId === 'string' ? data.gearId.trim() : '';
      if (!slot || !gearId) break;
      options.equipMountGear?.(actor.id, slot, gearId);
      break;
    }
    case 'mount_gear_unequip': {
      // Mount gear unequip: player removes gear from a slot.
      if (actor.dead) break;
      const slot = typeof data.slot === 'string' ? data.slot.trim() : '';
      if (!slot) break;
      options.unequipMountGear?.(actor.id, slot);
      break;
    }
    // ── W8 bank ───────────────────────────────────────────────────────────
    case 'bank_deposit': {
      const itemId = typeof data.itemId === 'string' ? data.itemId.trim() : '';
      const count = options.readFiniteNumber(data.quantity ?? data.count);
      if (!itemId || count === undefined) break;
      options.bankDeposit?.(actor.id, itemId, Math.floor(count));
      break;
    }
    case 'bank_withdraw': {
      const itemId = typeof data.itemId === 'string' ? data.itemId.trim() : '';
      const count = options.readFiniteNumber(data.quantity ?? data.count);
      if (!itemId || count === undefined) break;
      options.bankWithdraw?.(actor.id, itemId, Math.floor(count));
      break;
    }
    case 'bank_state': {
      options.bankState?.(actor.id);
      break;
    }
    // ── W8 trading ────────────────────────────────────────────────────────
    case 'trade_offer': {
      const toPlayerId = typeof data.targetId === 'string' ? data.targetId.trim() : (typeof data.toPlayerId === 'string' ? data.toPlayerId.trim() : '');
      const offeredItems = readTradeItems(data.offeredItems);
      const requestedItems = readTradeItems(data.requestedItems);
      if (!toPlayerId) break;
      options.tradeOffer?.(actor.id, toPlayerId, offeredItems, requestedItems);
      break;
    }
    case 'trade_accept': {
      const tradeId = typeof data.tradeId === 'string' ? data.tradeId.trim() : (typeof data.offerId === 'string' ? data.offerId.trim() : '');
      if (!tradeId) break;
      options.tradeAccept?.(actor.id, tradeId);
      break;
    }
    case 'trade_decline': {
      const tradeId = typeof data.tradeId === 'string' ? data.tradeId.trim() : (typeof data.offerId === 'string' ? data.offerId.trim() : '');
      if (!tradeId) break;
      options.tradeDecline?.(actor.id, tradeId);
      break;
    }
    case 'trade_cancel': {
      const tradeId = typeof data.tradeId === 'string' ? data.tradeId.trim() : (typeof data.offerId === 'string' ? data.offerId.trim() : '');
      if (!tradeId) break;
      options.tradeCancel?.(actor.id, tradeId);
      break;
    }
    // ── W8 gathering ──────────────────────────────────────────────────────
    case 'gather': {
      const nodeId = typeof data.nodeId === 'string' ? data.nodeId.trim() : '';
      if (!nodeId) break;
      options.gatherNode?.(actor.id, nodeId);
      break;
    }
    // ── W8 bestiary ───────────────────────────────────────────────────────
    case 'bestiary_sight': {
      const variantId = typeof data.variantId === 'string' ? data.variantId.trim() : '';
      if (!variantId) break;
      options.bestiarySight?.(actor.id, variantId);
      break;
    }
    case 'bestiary_kill': {
      const variantId = typeof data.variantId === 'string' ? data.variantId.trim() : '';
      if (!variantId) break;
      options.bestiaryKill?.(actor.id, variantId);
      break;
    }
    case 'bestiary_state': {
      options.bestiaryState?.(actor.id);
      break;
    }
    // ── W8 social lists ───────────────────────────────────────────────────
    case 'social_add_friend': {
      const friendId = typeof data.playerId === 'string' ? data.playerId.trim() : (typeof data.friendId === 'string' ? data.friendId.trim() : '');
      const note = typeof data.note === 'string' ? data.note : undefined;
      if (!friendId) break;
      options.socialAddFriend?.(actor.id, friendId, note);
      break;
    }
    case 'social_add_ignore': {
      const targetId = typeof data.playerId === 'string' ? data.playerId.trim() : (typeof data.targetId === 'string' ? data.targetId.trim() : '');
      if (!targetId) break;
      options.socialAddIgnore?.(actor.id, targetId);
      break;
    }
    case 'social_remove_friend': {
      const friendId = typeof data.playerId === 'string' ? data.playerId.trim() : (typeof data.friendId === 'string' ? data.friendId.trim() : '');
      if (!friendId) break;
      options.socialRemoveFriend?.(actor.id, friendId);
      break;
    }
    case 'social_remove_ignore': {
      const targetId = typeof data.playerId === 'string' ? data.playerId.trim() : (typeof data.targetId === 'string' ? data.targetId.trim() : '');
      if (!targetId) break;
      options.socialRemoveIgnore?.(actor.id, targetId);
      break;
    }
    case 'social_state': {
      options.socialState?.(actor.id);
      break;
    }
    // ── W8 social mechanics ───────────────────────────────────────────────
    case 'social_mechanic_activate': {
      const mechanicId = typeof data.mechanicId === 'string' ? data.mechanicId.trim() : '';
      const x = options.readFiniteNumber(data.x) ?? 0;
      const z = options.readFiniteNumber(data.z) ?? 0;
      if (!mechanicId) break;
      options.socialMechanicActivate?.(actor.id, mechanicId, x, z);
      break;
    }
    // ── W3 caravan ─────────────────────────────────────────────────────────
    case 'caravan_start': {
      const convoyId = typeof data.convoyId === 'string' ? data.convoyId.trim() : '';
      const waypointId = typeof data.waypointId === 'string' ? data.waypointId.trim() : '';
      if (!convoyId) break;
      options.caravanStart?.(actor.id, convoyId, waypointId);
      break;
    }
    case 'caravan_waypoint': {
      const convoyId = typeof data.convoyId === 'string' ? data.convoyId.trim() : '';
      const waypointId = typeof data.waypointId === 'string' ? data.waypointId.trim() : '';
      if (!convoyId || !waypointId) break;
      options.caravanWaypoint?.(actor.id, convoyId, waypointId);
      break;
    }
    case 'caravan_attack': {
      const convoyId = typeof data.convoyId === 'string' ? data.convoyId.trim() : '';
      const damage = options.readFiniteNumber(data.damage);
      if (!convoyId || damage === undefined) break;
      options.caravanAttack?.(actor.id, convoyId, Math.floor(damage));
      break;
    }
    case 'caravan_loot': {
      const convoyId = typeof data.convoyId === 'string' ? data.convoyId.trim() : '';
      if (!convoyId) break;
      options.caravanLoot?.(actor.id, convoyId);
      break;
    }
    case 'caravan_arrived': {
      const convoyId = typeof data.convoyId === 'string' ? data.convoyId.trim() : '';
      if (!convoyId) break;
      options.caravanArrived?.(actor.id, convoyId);
      break;
    }
    default:
      break;
  }
}

/**
 * A quest id off the wire.
 *
 * CLIENT-SUPPLIED AND USED AS A MAP KEY, so it gets the same treatment as a
 * weapon id: trimmed, and length-bounded. `recordKill` and `getState` iterate
 * `definitions`, not the wire string, so a long id cannot blow anything up on its
 * own — but an unbounded string becomes a Map key, an object key in a broadcast
 * payload, and a string in a log line, once per attempt. An empty result REFUSES
 * rather than passing `''` on, because `''` is a real key and "the client sent
 * nothing" and "the client named a quest the empty string" should not be the same
 * code path.
 *
 * This does NOT validate that the id exists. `acceptQuest`/`claimQuest` own that,
 * because they are the ones that can answer `unknown-quest` meaningfully — and a
 * refusal here could not be told apart from a game that simply has no quests.
 */
function sanitizeQuestId(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  // 64 is far above any authored id (`frontier_kill_canopy…` was 31) and far
  // below anything a player would notice being truncated.
  if (trimmed.length === 0 || trimmed.length > 64) return null;
  return trimmed;
}

/**
 * Actions that are handled by `executeLegacySessionAction` later in the chain.
 *
 * They are NOT gameplay commands, so the mapper returns null — but logging a
 * warning for them made a working appearance relay look like a failure. The
 * legacy handler is the owner; this list only keeps the mapper quiet.
 */
const LEGACY_HANDLED_ACTIONS: ReadonlySet<string> = new Set([
  'PLAYER_APPEARANCE',
  'WORLD_OBJECT_REMOVE',
  'WORLD_OBJECT_PLACE',
  'WORLD_OBJECT_UPDATE',
  'RESPAWN_REQUEST',
  'PLAYER_MODE_CHANGE',
  // Phase-4 loot intents: handled by dedicated GameSession branches after this
  // mapper (see `_handleItemPickupIntent` / `_handleInventoryDrop`), so a
  // warning here only makes working pickup/drop look broken.
  'item_pickup_intent',
  'ITEM_PICKUP_INTENT',
  'inventory_drop',
  'INVENTORY_DROP',
]);

export function mapLegacyGameplayAction(action: string): Exclude<GameplayCommand, 'debug_set_status_movement'> | null {
  switch (action) {
    case 'WEAPON_EQUIP':
      return 'weapon_equip';
    case 'WEAPON_RELOAD':
      return 'weapon_reload';
    case 'PLAYER_SHOOT':
      return 'player_shoot';
    case 'USE_ABILITY':
      return 'use_ability';
    case 'UPGRADE_TOME':
      return 'upgrade_tome';
    case 'WAYPOINT_DISCOVER':
      return 'waypoint_discover';
    case 'WAYPOINT_TELEPORT':
      return 'waypoint_teleport';
    case 'WORLD_MAP_WALK_CONNECTION':
      return 'worldmap_walk_connection';
    case 'WORLD_MAP_COMPLETE_ACT':
      return 'worldmap_complete_act';
    case 'WORLD_MAP_UNLOCK_GATE':
      return 'worldmap_unlock_gate';
    default:
      if (!LEGACY_HANDLED_ACTIONS.has(action)) {
        console.warn(`mapLegacyGameplayAction: unknown action "${action}", returning null`);
      }
      return null;
  }
}
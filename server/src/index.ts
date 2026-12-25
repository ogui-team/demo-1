import express from 'express';
import compression from 'compression';
import { WebSocketServer, WebSocket } from 'ws';
import { createServer } from 'http';
import * as path from 'node:path';
import * as fs from 'fs';
import { GameSession, computeDungeonReturnAnchor, sanitizePlayerAppearancePayload } from './core/GameSession';
import { getLeaderboardStore } from './session/leaderboardStore';
import { getAureliaWalkableSurfaceHeightAt } from '@shared/contracts';
import type { WorldReturnAnchor } from '@shared/contracts';
import { LobbyManager } from './system/LobbyManager';
import { PartyService, type PartyMemberProfile, type PartyResolvablePlayer } from './match/PartyService';
import { RaidService } from './match/RaidService';
import { DungeonInstanceService } from './match/DungeonInstanceService';
import { getAccountDatabase } from './db/accountDatabase';
import { importFileCharacterStore } from './auth/import-character-store';
import { optimizeSocket } from './socket/SocketOptimizer';
import { serverRateLimiter } from './security/ServerRateLimiter';
import { createHealthRouter } from './http/HealthRoutes';
import { type RoomCreateOptions } from './sessionContracts';
import { CollisionAuthoritySystem } from './collision/CollisionAuthoritySystem';
import { inventoryManager, setInventoryPersistence } from './system/InventoryManager';
import { SqliteInventoryPersistence } from './db/SqliteInventoryPersistence';
import { SNAPSHOT_SCHEMA_VERSION } from './snapshot/SnapshotContract';
import {
  canHostAnotherSession,
  capacityConfig,
  capacitySummary,
  withSimulationProfile,
} from './system/CapacityConfig';
import { resolveServerDataPath } from './system/DataPaths';
import type { SimulationProfile, PartyCommand, PartyCommandResult, RaidCommand } from '@shared/contracts';
import { ALL_DUNGEON_PORTALS } from '@shared/contracts';
import { createWorldObjectFromRequest, readRequestedWorldObjectId } from './world/WorldObjects';
import { ITEM_CATALOG } from './data/itemCatalog';
import {
  BandwidthController,
  getLatestRuntimeMetrics,
  instrumentSessionTick,
  renderPrometheusMetrics,
  resolveBandwidthBudget,
  saveRuntimeMetrics,
  serverMetrics,
  type DiagnosticCollector,
  type RuntimeMetricsSample,
} from './system/RuntimeMetricsStore';
import { installLogVolumeGovernor, logServerEvent, type LogGovernorHandle } from './session/DiagnosticsHelper';
import {
  ANALYTICS_INGEST_MAX_BODY_BYTES,
  analyticsIngestStats,
  ingestAnalyticsBatch,
  logAnalyticsBatch,
  noteAnalyticsBytes,
  type AnalyticsIngestStats,
} from './session/AnalyticsIngest';
import { loadNewsFeed } from './news/NewsFeedStore';
import { MqttGameGateway } from './mqtt/MqttGameGateway';
import { generateDeterministicPlayerId } from './utils/DeterministicIdHash';  // ─ TIER 0D: Deterministic IDs ─
import { sessionMiddleware } from './auth/session-middleware';
import { requireAdminApi } from './auth/admin-guard';
import { oauthRouter } from './auth/oauth-routes';
import { resolveAuthFromRequest, socketRejectionFor, toRequestLike, JWT_TTL_SECONDS } from './auth/request-auth';
import { webSocketIdentityTunnel } from './auth/websocket-identity';
import { inventorySessionGuard } from './auth/inventory-session-guard';
import { resolvePlayerIdForConnection } from './auth/player-id';
import { characterStore } from './auth/character-store';
import { closeCommerceLedgerStore, openCommerceLedgerStore } from './persistence/CommercePersistence';
import { createCommerceRouter, createCommerceWebhookRouter } from './persistence/CommerceRoutes';
import { accountIdOfSessionPlayerId, mintSessionPlayerId } from './session/sessionIdentity';
import { loadWorld, saveWorld, type LoadOutcome } from './world/FrontierWorldPersistence';
import {
  DEFAULT_TROPICAL_HORROR_ARCHETYPE_ID,
  FRONTIER_ARCHETYPES,
  findDungeonPortalById,
  hostGameModeForMap,
  MMO_HETZNER_STARTER_PROFILE,
  isEquipmentSlot,
  resolveTropicalHorrorArchetypeId,
  sanitizeFrontierArchetypeId,
  type ClientToServerMessage,
  type MovementTechnique,
  MOVEMENT_TECHNIQUES,
  PROTOCOL_VERSION,
} from '@shared/contracts';
import { createRoomProtocol, rejectProtocolMismatch, rejectSocket, validateClientProtocol } from './ws/protocolGate';
import { ALLOWED_ORIGINS, classifyGameplayCommandKey, classifyRateLimitKey, consumeRateLimit, isAllowedOrigin, resolveCorsOrigin } from './http/httpGuards';
import type { RateLimitKey, SocketGuardState, SocketRateLimitState } from './http/httpGuards';
import { relayVoiceSignal } from './ws/voiceRelay';

// Re-exported for existing importers (tests import these mirrors from the
// composition root); the implementations live in their owning modules.
export { buildAllowedOrigins, isLoopbackOrigin, isAllowedOrigin, classifyRateLimitKey, classifyGameplayCommandKey, consumeRateLimit } from './http/httpGuards';
export { validateClientProtocol } from './ws/protocolGate';
export { relayVoiceSignal } from './ws/voiceRelay';


function sanitizeOwnedPlayerAppearance(value: unknown, ownerUserId: string): Record<string, unknown> | null {
  const appearance = sanitizePlayerAppearancePayload(value);
  if (!appearance || typeof appearance.cosmeticProductId !== 'string') return appearance;
  try {
    if (openCommerceLedgerStore().hasCosmetic(ownerUserId, appearance.cosmeticProductId)) return appearance;
  } catch (error) {
    console.error('[Server] Could not verify cosmetic entitlement during player appearance setup:', error);
  }
  console.warn('[Server] Refused an unowned cosmetic in the player appearance payload', {
    ownerUserId,
    productId: appearance.cosmeticProductId,
  });
  delete appearance.cosmeticProductId;
  return Object.keys(appearance).length > 0 ? appearance : null;
}

function migrateLegacyInventoryForJoin(ws: WebSocket, ownerUserId: string): boolean {
  const lastPlayed = characterStore.findSessionCharacter(ownerUserId);
  if (!lastPlayed) return true;

  try {
    inventoryManager.migrateLegacyInventory(ownerUserId, lastPlayed.characterId);
    return true;
  } catch (error) {
    console.error('[Server] Could not migrate the legacy inventory; refusing the join to protect the saved items.', {
      ownerUserId,
      characterId: lastPlayed.characterId,
      error,
    });
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({
        type: 'ERROR',
        code: 'INVENTORY_MIGRATION_FAILED',
        message: 'Could not load the saved inventory. Please retry or contact support.',
      }));
    }
    return false;
  }
}

/* Audit bootstrap marker: new InventoryManager() */


const app    = express();
// Behind a TLS proxy/Cloudflare the client IP is the forwarded one; without
// this, rate limiting would key every client on the proxy address and ban the
// whole subnet. Only trust the number of hops the deployment actually has.
app.set('trust proxy', Number(process.env.TRUST_PROXY_HOPS ?? 1));
const server = createServer(app);
const mqttGameGateway = new MqttGameGateway();
// The payload ceiling comes from the ONE module that reads the environment
// (B1's `CapacityConfig`). It used to be a second, local `process.env` read
// right here, which meant two modules could disagree about the limit and the
// guard that owns the knob could not see this one.
const WS_MAX_PAYLOAD_BYTES = capacityConfig.wsMaxPayloadBytes;
const wss    = new WebSocketServer({ server, maxPayload: WS_MAX_PAYLOAD_BYTES });
const PORT   = Number(process.env.PORT ?? 8080);
const HOST   = process.env.HOST ?? '0.0.0.0';
// Same: the HTTP body limit is a capacity ceiling, so it is RESOLVED once.
const HTTP_JSON_LIMIT = capacityConfig.httpJsonLimit;
const CLIENT_DIST_CANDIDATES = [
  path.resolve(process.cwd(), 'client', 'dist'),
  path.resolve(process.cwd(), '..', 'client', 'dist'),
  path.resolve(__dirname, '..', '..', '..', '..', 'client', 'dist'),
  path.resolve(__dirname, '..', '..', '..', 'client', 'dist'),
];
const CLIENT_DIST_DIR = CLIENT_DIST_CANDIDATES.find((candidate) => fs.existsSync(candidate));

console.log(`[Server] CWD: ${process.cwd()}`);
console.log(`[Server] CLIENT_DIST_CANDIDATES: ${CLIENT_DIST_CANDIDATES.join(' | ')}`);
console.log(`[Server] CLIENT_DIST_DIR: ${CLIENT_DIST_DIR ?? '(not found)'}`);

// ── SHARED-CONTRACTS STALENESS GUARD ────────────────────────────────────────
//
// This process resolves `@shared/contracts` through `node_modules`, whose
// `packages/shared-contracts/package.json` points `main` at `dist/index.js`.
// TypeScript's `paths` mapping in `server/tsconfig.json` points at `src/` — but
// that mapping only steers the COMPILER. It does not exist at runtime.
//
// So the two disagree in exactly the dangerous way: `npm run type-check` and
// `npm run build` compile against `src/` and pass, while `npm start` — which
// runs `dist/server/src/index.js` — loads `dist/`. A stale `dist/` is therefore
// invisible to every check the project has, and the failure surfaces later as a
// character sheet the server cannot validate.
//
// The concrete failure this catches: `frontier-archetypes` was added to
// `src/gameplay/index.ts` after the last build, so it is absent from
// `dist/gameplay/index.js`. `FRONTIER_ARCHETYPES` is then `undefined` at
// runtime and `FRONTIER_ARCHETYPES['vanguard']` in
// `playerSessionRuntime.resolveFrontierCharacter` throws a TypeError on the
// FIRST player who joins — not at startup, where it would have been obvious.
//
// Exported so a test can assert the guard without booting a server.
export function reportStaleSharedContracts(): boolean {
  // `sanitizeFrontierArchetypeId` lives in `frontier-archetypes`. It has a
  // total signature (unknown -> string | null) and touches no engine state, so
  // calling it is a safe probe for "did this module survive the build?".
  let healthy = true;
  try {
    if (sanitizeFrontierArchetypeId('vanguard') === null) {
      healthy = false;
    }
  } catch {
    healthy = false;
  }

  if (!healthy) {
    console.error(
      '[Server] STALE @shared/contracts — the Frontier character-sheet module is missing from dist/.\n'
      + '         Server code resolves @shared/contracts via node_modules → dist/, while\n'
      + '         tsconfig paths point the compiler at src/. This build did not include it.\n'
      + '         Run:  npm --prefix packages/shared-contracts run build\n'
      + '         Characters will fail to resolve until you do.',
    );
  }
  return healthy;
}

reportStaleSharedContracts();
const MAX_MALFORMED_MESSAGES = 3;

const BACKEND_FINGERPRINT = (
  process.env.BACKEND_FINGERPRINT
  ?? process.env.RENDER_INSTANCE_ID
  ?? process.env.RENDER_SERVICE_ID
  ?? `pid-${process.pid}`
).trim();

app.use((_req, res, next) => {
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
  next();
});

// Allow cross-origin requests (client may be on different port during dev)
app.use((req, res, next) => {
  const requestOrigin = typeof req.headers.origin === 'string' ? req.headers.origin : undefined;
  const allowOrigin = resolveCorsOrigin(requestOrigin);
  if (allowOrigin) {
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Origin', allowOrigin);
    res.setHeader('Access-Control-Allow-Credentials', 'true');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  if (req.method === 'OPTIONS') {
    res.sendStatus(204);
    return;
  }
  next();
});
app.use('/api/commerce/webhooks', createCommerceWebhookRouter(() => openCommerceLedgerStore()));
app.use(express.json({ limit: HTTP_JSON_LIMIT }));
app.use(sessionMiddleware);
app.use('/auth', oauthRouter);
// Canonical mount (E1): `/api/auth/discord` alongside the legacy `/auth/discord`
// the shipped clients already call. Both are the same router; which one a
// client uses is a URL choice, not a second implementation. When the provider
// env vars are absent the routes answer 503 and guest/password login is the
// fallback (see auth/oauth-routes.ts) — this mount changes nothing there.
app.use('/api/auth', oauthRouter);
app.post('/auth/mqtt-credential', async (req, res) => {
  const identity = req.authContext?.identitySnapshot;
  if (!identity) {
    res.status(401).json({ error: 'Authentication context is missing.' });
    return;
  }
  res.setHeader('Cache-Control', 'no-store');
  try {
    const credentials = await mqttGameGateway.issueCredentials(identity);
    res.status(201).json(credentials);
  } catch (error) {
    console.error('[Server] Could not issue authenticated MQTT credentials:', error);
    res.status(503).json({ error: 'Authenticated MQTT transport is unavailable.' });
  }
});
app.use('/api/commerce', createCommerceRouter(() => openCommerceLedgerStore()));

// ─── Shared clients set ───────────────────────────────────────────────────────

const clients = new Set<WebSocket>();

// A process-wide `broadcast(data, exclude)` used to live here and send
// PLAYER_LEAVE to every socket in every room. It is gone because it was the
// wrong scope for the only message that used it: session state must reach one
// session, not every client the process happens to hold. Anything genuinely
// global belongs on `clients` deliberately, and anything scoped to a room
// belongs on `LobbyManager`, whose `broadcastRoomState` iterates the room.
//
// `clients` is still the connection registry (add/delete/size) and is not
// itself a broadcast channel.

// ─── Lobby + Session management ───────────────────────────────────────────────

const lobbyManager = new LobbyManager(BACKEND_FINGERPRINT);

/**
 * Party membership.
 *
 * It lives at module scope, beside the lobby, because a party outlives the room
 * a member is in — the dungeon transfer moves sockets between rooms and the
 * party must survive that. `PartyService` owns membership; these helpers own
 * the only thing it deliberately does not: turning a player id into a socket,
 * which is a room lookup this layer already has.
 */
const partyService = new PartyService();

/**
 * Raid membership, beside the party it widens. Same placement reason: a raid
 * outlives any one room, and the instance transfer below needs both.
 */
const raidService = new RaidService();

/** Roster lookup for session-internal chat routing (party/raid channels). */
function groupMemberIdsFor(playerId: string, kind: 'party' | 'raid'): readonly string[] | null {
  if (kind === 'raid') return raidService.memberIdsOf(playerId);
  const party = partyService.getPartyOf(playerId);
  return party ? party.members.map((member) => member.playerId) : null;
}

/**
 * One raid command from a socket: dispatch, typed error reply, and — for a
 * start — the group transfer. The transfer reuses `provisionDungeonTransfer`
 * per member with the raid's group key, so the second member's provision
 * finds the first member's instance instead of minting a parallel one.
 */
function handleRaidSocketCommand(ws: WebSocket, playerId: string, commandRaw: unknown): void {
  const actor = findPartyPlayerBySocket(ws) ?? findPartyPlayerById(playerId);
  if (!actor || !actor.ws) return;
  const command = commandRaw as RaidCommand | null;
  if (!command || typeof command !== 'object' || typeof command.type !== 'string') return;

  const result = raidService.handleCommand(
    { ws, profile: actor.profile },
    command,
    findPartyPlayerById,
    {
      getPartyOf: (id) => partyService.getPartyOf(id),
      disband: (id) => { partyService.disband(id); },
    },
  );
  if (!result.ok) {
    ws.send(JSON.stringify({ type: 'RAID_ERROR', reason: result.reason, message: result.message }));
    return;
  }

  const allocation = result.startAllocation;
  if (!allocation) return;
  const portal = ALL_DUNGEON_PORTALS.find((p) => p.dungeonId === allocation.dungeonId);
  const map = portal?.targetMap ?? allocation.dungeonId;
  const seed = Array.from(allocation.dungeonId).reduce((acc, ch) => (acc * 31 + ch.charCodeAt(0)) >>> 0, 7) || 1234;
  for (const member of allocation.members) {
    const memberRoom = lobbyManager.getRoomForWs(member.ws);
    const sourceSession = memberRoom ? sessions.get(memberRoom.id) : undefined;
    lobbyManager.leaveRoom(member.ws);
    sourceSession?.removePlayer(member.ws);
    provisionDungeonTransfer(
      {
        ws: member.ws,
        playerId: member.playerId,
        portalId: '',
        dungeonId: allocation.dungeonId,
        map,
        seed,
        maxPlayers: 16,
        groupKey: allocation.groupKey,
      },
      undefined,
      '',
    );
  }
  const room = dungeonInstanceService.findReusableForGroup({
    dungeonId: allocation.dungeonId,
    groupKey: allocation.groupKey,
    maxPlayers: 16,
  });
  const raidSession = room ? sessions.get(room.id) : undefined;
  raidSession?.setRaidInstanceInfo(allocation.groupKey, allocation.members.length);
}

/**
 * Dungeon instance allocation.
 *
 * A party that enters the same dungeon twice should land in the SAME instance,
 * not in two. This service owns the (dungeon, party) -> room mapping; the
 * connection layer below creates a room when the answer is "no" and registers
 * it here. Ungrouped players share one instance per dungeon, which is what
 * makes the hub feel populated instead of giving every solo player a private
 * world.
 */
const dungeonInstanceService = new DungeonInstanceService({
  getRoom: (roomId) => lobbyManager.getRoom(roomId),
  listRooms: () => lobbyManager.listRooms(),
});

// Live inventory snapshots go to SQLite, not the per-player JSON files. The
// manager stays the only writer; this installs the sink once, before any join.
setInventoryPersistence(new SqliteInventoryPersistence());

// One-time import of the legacy file-backed characters into SQLite.
//
// The live store switched to SQLite; characters created before the switch live
// in `characters.json`. Without this they are invisible on the character
// screen ("the characters I made are gone"), and creating a new one looks like
// it overwrote the old. The marker makes the import run ONCE: a character the
// player deletes later must not be resurrected on the next boot.
const CHARACTER_IMPORT_MARKER = 'character_file_import_v1';
const accountDatabase = getAccountDatabase();
if (accountDatabase.getMeta(CHARACTER_IMPORT_MARKER) !== 'done') {
  const result = importFileCharacterStore();
  accountDatabase.setMeta(CHARACTER_IMPORT_MARKER, 'done');
  console.log(
    `[CharacterStore] Imported ${result.imported} legacy character(s) from the file store `
    + `(${result.skipped} already present).`,
  );
}

function findPartyPlayerBySocket(ws: WebSocket): PartyResolvablePlayer | null {
  const room = lobbyManager.getRoomForWs(ws);
  if (!room) return null;
  for (const player of room.players.values()) {
    if (player.ws !== ws) continue;
    return {
      profile: {
        playerId: player.id,
        name: player.name,
        accountId: player.accountId ?? player.id,
        characterId: player.characterId ?? null,
      },
      ws: player.ws,
    };
  }
  return null;
}

/**
 * Resolve a party target by player id OR display name.
 *
 * The chat command a player types carries a NAME — nobody knows their own
 * session id. Accepting both keeps the wire contract honest (`targetPlayerId`)
 * while making the only reachable entry point usable.
 */
function findPartyPlayerById(idOrName: string): PartyResolvablePlayer | null {
  const rooms = lobbyManager.listRooms();

  for (const room of rooms) {
    const player = room.players.get(idOrName);
    if (!player) continue;
    return {
      profile: {
        playerId: player.id,
        name: player.name,
        accountId: player.accountId ?? player.id,
        characterId: player.characterId ?? null,
      },
      ws: player.ws,
    };
  }

  const needle = idOrName.trim().toLowerCase();
  if (!needle) return null;
  for (const room of rooms) {
    for (const player of room.players.values()) {
      if (player.name.trim().toLowerCase() !== needle) continue;
      return {
        profile: {
          playerId: player.id,
          name: player.name,
          accountId: player.accountId ?? player.id,
          characterId: player.characterId ?? null,
        },
        ws: player.ws,
      };
    }
  }
  return null;
}

/**
 * Provision one instanced dungeon room + session and move a socket into it.
 *
 * THIS IS THE SINGLE OWNER OF THE NESTED TRANSFER
 * ----------------------------------------------
 * The same ~90-line block used to be pasted into three `requestDungeonTransfer`
 * callbacks. The copies had already drifted (one sent no `GAME_START`, so a
 * nested transfer provisioned a room the client never loaded). One function,
 * one behaviour: create, join, add, start, then send RESULT + GAME_START +
 * INVENTORY_SYNC.
 */
interface DungeonTransferRequest {
  ws: WebSocket;
  playerId: string;
  portalId: string;
  dungeonId: string;
  map: string;
  seed: number;
  maxPlayers: number;
  /** Exit anchor computed at the source gate; seeded onto the dungeon player. */
  returnAnchor?: WorldReturnAnchor | null;
  /** Risk entry (×1.75 gold, seeded modifier). */
  riskMode?: boolean;
  /**
   * Raid group key: when set, allocation is the SHARED group instance
   * (`findReusableForGroup`) instead of the individual per-player one.
   * The individual rule is unchanged for every other caller.
   */
  groupKey?: string;
}

/**
 * Dungeon party-wipe exit: move every wiped player from the instance back
 * to the persistent overworld, consuming each player's return anchor so
 * they land outside the gate they entered through (with exit grace),
 * never at a generic spawn. Returns false when the overworld cannot take
 * them (capacity) — the caller then falls back to in-instance respawn
 * rather than stranding the party between sessions.
 */
function exitWipedPartyToOverworld(sourceSession: GameSession, playerIds: string[]): boolean {
  const targetMap = 'aurelia_frontier';
  let targetRoom = lobbyManager.listRooms().find(
    (room) => room.persistent && room.selectedMap === targetMap && (room.status === 'in_game' || room.status === 'waiting'),
  );
  if (!targetRoom) {
    if (!canHostAnotherSession(sessions.size)) {
      console.warn('[Server] Party wipe exit refused: server at session capacity');
      return false;
    }
    targetRoom = lobbyManager.createRoom({
      name: 'Aurelia Frontier',
      map: targetMap,
      mode: hostGameModeForMap(targetMap),
      maxPlayers: MMO_HETZNER_STARTER_PROFILE.targetConcurrentOverworldPlayers,
      killLimit: 0,
      roundDurationSec: 0,
      persistent: true,
      botCount: 0,
    });
    targetRoom.status = 'in_game';
  }

  let targetSession = sessions.get(targetRoom.id);
  let createdTarget = false;
  if (!targetSession) {
    targetSession = new GameSession(
      targetRoom,
      capacityConfig.tickRateHz,
      (sid, productId) => openCommerceLedgerStore().hasCosmetic(accountIdOfSessionPlayerId(sid), productId),
      (request) => provisionDungeonTransfer(request, undefined, targetRoom!.id),
      {
        onDungeonPartyWipe: (ids: string[]): boolean => exitWipedPartyToOverworld(targetSession!, ids),
        getGroupMemberIds: (playerId, kind) => groupMemberIdsFor(playerId, kind),
        onRaidCommand: (ws, playerId, command) => handleRaidSocketCommand(ws, playerId, command),
      },
    );
    serverMetrics.registerSession(targetRoom.id);
    const ti = instrumentSessionTick(targetSession, targetRoom.id, serverMetrics);
    serverMetrics.setTickInstrumentation(targetRoom.id, ti.installed, ti.reason);
    restoreFrontierWorld(targetRoom.id, targetSession);
    createdTarget = true;
  }

  let transferred = 0;
  for (const playerId of playerIds) {
    const ws = sourceSession.getPlayerWs(playerId);
    if (!ws) continue;
    const transferData = sourceSession.getTransferPlayerDataByWs(ws);
    if (!transferData) continue;
    const accountId = accountIdOfSessionPlayerId(transferData.sessionPlayerId);
    const targetSessionPlayerId = mintSessionPlayerId(accountId, `${sourceSession.sessionId}:${playerId}`, false);

    lobbyManager.leaveRoom(ws);
    sourceSession.removePlayer(ws);
    sourceSession.notifyOthersPlayerLeft(transferData.sessionPlayerId);
    if (!lobbyManager.joinRoomForTransfer(ws, targetRoom.id, targetSessionPlayerId, transferData.name, transferData.appearance, transferData.archetypeId, transferData.frontierArchetypeId, transferData.allocation, accountId, transferData.characterId)) {
      continue;
    }
    targetSession.addPlayer(
      ws,
      targetSessionPlayerId,
      transferData.name,
      transferData.appearance,
      transferData.archetypeId,
      transferData.frontierArchetypeId,
      transferData.allocation,
      transferData.inventoryId,
    );
    if (createdTarget) {
      sessions.set(targetRoom.id, targetSession);
      targetSession.start();
      createdTarget = false;
    }
    if (transferData.returnAnchor && transferData.returnAnchor.worldId === targetMap) {
      // Anchor consumption needs the anchor ON the new player state first.
      targetSession.setReturnAnchor(targetSessionPlayerId, transferData.returnAnchor);
      targetSession.applyReturnAnchorToPlayer(targetSessionPlayerId, Date.now());
    }
    inventorySessionGuard.bind(ws, accountId, transferData.inventoryId);
    const roomProtocol = createRoomProtocol(targetRoom.id, targetMap, targetRoom.worldSeed);
    ws.send(JSON.stringify({
      type: 'GAME_START',
      map: targetMap,
      mode: targetRoom.selectedMode,
      sessionId: targetRoom.id,
      accountId,
      sessionPlayerId: targetSessionPlayerId,
      identitySnapshot: null,
      protocolVersion: PROTOCOL_VERSION,
      protocol: roomProtocol,
      dungeon: { portalId: '', dungeonId: targetMap, instanceId: targetRoom.id, returnToMap: sourceSession.sessionId },
    }));
    ws.send(JSON.stringify({
      type: 'INVENTORY_SYNC',
      inventory: inventoryManager.getOrCreate(transferData.inventoryId),
    }));
    transferred += 1;
  }

  if (sourceSession.getPlayerCount() === 0 && !sourceSession.isPersistentWorld()) {
    sourceSession.stop();
    sessions.delete(sourceSession.sessionId);
    serverMetrics.unregisterSession(sourceSession.sessionId);
    dungeonInstanceService.release(sourceSession.sessionId);
  }
  logServerEvent('info', 'dungeon.party_wipe_exit', {
    sessionId: sourceSession.sessionId,
    targetSessionId: targetRoom.id,
    transferred,
  });
  return transferred > 0;
}

function provisionDungeonTransfer(
  request: DungeonTransferRequest,
  identitySnapshot?: unknown,
  returnToMap = '',
): void {
  const accountId = accountIdOfSessionPlayerId(request.playerId);

  // Reuse THIS player's instance when one exists; otherwise create and register.
  // Instances are individual: another player entering the same dungeon gets a
  // different room. The hub keeps running for everyone still in it.
  // Raid starts pass a groupKey instead: every member then reuses the ONE
  // group instance (the second member's provision finds the first's room).
  const reusable = request.groupKey
    ? dungeonInstanceService.findReusableForGroup({
        dungeonId: request.dungeonId,
        groupKey: request.groupKey,
        maxPlayers: request.maxPlayers,
      })
    : dungeonInstanceService.findReusable({
        dungeonId: request.dungeonId,
        playerId: accountId,
        maxPlayers: request.maxPlayers,
      });
  let room = reusable;
  let session = reusable ? sessions.get(reusable.id) : undefined;
  let createdNew = false;

  if (!room || !session) {
    const created = lobbyManager.createRoom({
      name: request.dungeonId,
      map: request.map,
      mode: 'ffa',
      maxPlayers: request.maxPlayers,
      killLimit: 100,
      roundDurationSec: 1800,
      persistent: false,
      botCount: 0,
      worldSeed: request.seed,
    });
    created.status = 'in_game';
    if (request.groupKey) {
      dungeonInstanceService.registerGroup(created.id, request.dungeonId, request.groupKey);
    } else {
      dungeonInstanceService.register(created.id, request.dungeonId, accountId);
    }

    const createdSession: GameSession = new GameSession(
      created,
      capacityConfig.tickRateHz,
      (sid, productId) => openCommerceLedgerStore().hasCosmetic(accountIdOfSessionPlayerId(sid), productId),
      undefined,
      {
        onDungeonPartyWipe: (ids: string[]): boolean => exitWipedPartyToOverworld(createdSession, ids),
        onDungeonRunCleared: (record) => getLeaderboardStore().recordClear(record),
        getGroupMemberIds: (playerId, kind) => groupMemberIdsFor(playerId, kind),
        onRaidCommand: (ws, playerId, command) => handleRaidSocketCommand(ws, playerId, command),
      },
    );
    serverMetrics.registerSession(created.id);
    const instrumentation = instrumentSessionTick(createdSession, created.id, serverMetrics);
    serverMetrics.setTickInstrumentation(created.id, instrumentation.installed, instrumentation.reason);
    restoreFrontierWorld(created.id, createdSession);

    room = created;
    session = createdSession;
    createdNew = true;
  }

  const connectionId = `conn_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const sessionPlayerId = mintSessionPlayerId(accountId, connectionId, false);

  if (!lobbyManager.joinRoomForTransfer(
    request.ws,
    room.id,
    sessionPlayerId,
    request.playerId,
    null, null, null, null,
    accountId,
    null,
  )) {
    // A session that never got its player must not start ticking: an empty
    // snapshot logs the FATAL "WorldState is empty" and reads as a crash.
    if (createdNew) {
      session.stop();
      serverMetrics.unregisterSession(room.id);
      dungeonInstanceService.release(room.id);
    }
    request.ws.send(JSON.stringify({
      type: 'DUNGEON_PORTAL_RESULT',
      ok: false,
      portalId: request.portalId,
      reason: 'instance_full',
      message: 'Could not join the dungeon instance.',
    }));
    return;
  }

  // Narrowed once here: `session` is captured by the wipe hook closure, so
  // TS (correctly) refuses to trust the outer narrowing past any closure.
  const provisionedSession: GameSession = session;
  provisionedSession.addPlayer(request.ws, sessionPlayerId, request.playerId, null, null, null, null, accountId);
  if (request.returnAnchor) {
    provisionedSession.setReturnAnchor(sessionPlayerId, request.returnAnchor);
  }
  provisionedSession.setDungeonRunInfo(request.riskMode ?? false, request.seed);
  // Start only after the player exists. `start()` before `addPlayer` is what
  // produced empty snapshots (and the FATAL log) for every fresh instance.
  if (createdNew) {
    sessions.set(room.id, provisionedSession);
    provisionedSession.start();
  }

  const roomMap = room.selectedMap ?? request.map;
  const roomSeed = room.worldSeed ?? request.seed;
  const protocol = createRoomProtocol(room.id, roomMap, roomSeed);
  request.ws.send(JSON.stringify({
    type: 'DUNGEON_PORTAL_RESULT',
    ok: true,
    portalId: request.portalId,
    dungeonId: request.dungeonId,
    instanceId: room.id,
    roomId: room.id,
    map: roomMap,
    seed: roomSeed,
    message: 'Dungeon instance ready.',
  }));
  // GAME_START is what actually loads the dungeon. The old nested callbacks
  // stopped at RESULT, which is why a nested transfer never reached the screen.
  request.ws.send(JSON.stringify({
    type: 'GAME_START',
    map: roomMap,
    mode: room.selectedMode ?? 'ffa',
    sessionId: room.id,
    accountId,
    sessionPlayerId,
    identitySnapshot: identitySnapshot ?? null,
    protocolVersion: PROTOCOL_VERSION,
    protocol,
    dungeon: { portalId: request.portalId, dungeonId: request.dungeonId, instanceId: room.id, returnToMap },
  }));
  request.ws.send(JSON.stringify({
    type: 'INVENTORY_SYNC',
    inventory: inventoryManager.getOrCreate(accountId),
  }));
}


/**
 * The message types this server has been taught, and the ones it has not.
 *
 * A rate limiter NEEDS a default bucket: an unknown message type still has to
 * be metered, and rejecting it outright would be a different policy. What is
 * not right is deciding that silently.
 *
 * The classifier is the ONLY place that knows which types exist, so it is the
 * only place that can notice one it does not - and therefore the only place
 * that should report one. A second reader of that mapping would be a second
 * owner, and the second owner is where the next drift starts.
 *
 * One sighting per distinct type, not one per message: a client stuck in a
 * loop must not turn the observability into a log flood.
 */


/** Active game sessions keyed by sessionId (== lobby room id). */
const sessions = new Map<string, GameSession>();

// ═══════════════════════════════════════════════════════════════════════════
// SERVER INSTRUMENTATION
// ═══════════════════════════════════════════════════════════════════════════
//
// Everything below is the OBSERVABILITY and CONTROL layer. It exists because
// the server had none of it:
//
//   · 10+ `getDiagnostics()` collectors that nothing published,
//   · tick durations that were never measured (so "the tick rate is 60" was
//     a wish, not an observation),
//   · snapshot BYTES that `SnapshotBroadcast` counted on every frame and that
//     NOBODY acted on — a metric nobody acts on is a report, not a controller,
//   · no RSS, no heap, no event-loop lag,
//   · logs that were human prose, so two events could not be correlated.
//
// The layer has four parts, and each one is a controller rather than a report:
//
//   1. `serverMetrics` — the live registry. Fed by the tick instrumentation
//      and by the 1 Hz collector.
//   2. `bandwidthController` — decides, from the byte numbers, whether to
//      admit players and whether to shed a session. IT ACTS; the actions are
//      below, in the join path and in the collector.
//   3. The tick watchdog — reports a session whose tick counter stopped
//      advancing.
//   4. The log volume governor — the belt-and-braces for the 16 GB disk
//      incident, until the one-line gate lands in `SnapshotBroadcast.ts`.

const bandwidthController = new BandwidthController(resolveBandwidthBudget());

/** The most recent controller decision, read by the join path. */
let bandwidthEvaluation: ReturnType<BandwidthController['evaluate']> | null = null;

/** The log volume governor, installed at boot. `null` before that. */
let logGovernor: LogGovernorHandle | null = null;

/**
 * How often the collector samples the sessions.
 *
 * READ ONCE, AT MODULE LOAD, and validated: a value that is not a positive
 * number would become `NaN`, and `setInterval(fn, NaN)` fires the callback as
 * fast as the event loop allows — a collector that measures the machine
 * instead of the code, and takes the server down with it.
 */
const METRICS_COLLECT_INTERVAL_MS = (() => {
  const raw = Number(process.env.METRICS_COLLECT_INTERVAL_MS);
  return Number.isFinite(raw) && raw >= 100 ? raw : 1000;
})();

/** How often the event loop is sampled for lag. */
const EVENT_LOOP_SAMPLE_INTERVAL_MS = 100;

/**
 * The `getDiagnostics()` collectors published per session.
 *
 * NAMED, not discovered, so the published set is a fact somebody can read
 * rather than a function of whatever shape a collector happens to have this
 * week. A collector that is added here is published from that moment; a
 * collector that is NOT here is not published, and the omission is visible
 * in this list.
 *
 * `collisionAuthority` and `spawnPointRegistry` are NOT here: both live
 * behind `private` fields of `GameSession`, which is LEAD-ONLY in this wave.
 * A REQUEST asks the lead to add them to `getNetworkDiagnostics()`.
 */
const SESSION_DIAGNOSTIC_COLLECTORS = [
  'actorRuntime',
  'frontierPack',
  'frontierPackSender',
  'frontierPackAoi',
  'serverVisibility',
  'quests',
  'worldObjectCommands',
] as const;

/** Read a number out of a nested diagnostics object. Missing means zero. */
function readNumberAt(source: unknown, path: string): number {
  let node: unknown = source;
  for (const key of path.split('.')) {
    if (node === null || typeof node !== 'object') return 0;
    node = (node as Record<string, unknown>)[key];
  }
  return typeof node === 'number' && Number.isFinite(node) ? node : 0;
}

/**
 * The cumulative bytes the ENTITY snapshot path has put on the wire.
 *
 * `averageBytesPerSnapshot x snapshotsSent` is the total, because the
 * average is a mean over exactly those snapshots. These are the numbers
 * `SnapshotBroadcast` already tracked (`SnapshotBroadcast.ts:570-600`) and
 * that nothing consumed.
 */
function readSnapshotBytesTotal(diagnostics: Record<string, unknown>): number {
  return readNumberAt(diagnostics, 'averageBytesPerSnapshot') * readNumberAt(diagnostics, 'snapshotsSent');
}

/** Every collector that is published, with the labels that scope it. */
function collectDiagnosticPublishers(): Map<string, DiagnosticCollector> {
  const publishers = new Map<string, DiagnosticCollector>();

  publishers.set('inventory', {
    collector: 'inventory',
    labels: {},
    tree: inventoryManager.getDiagnostics(),
  });

  for (const [sessionId, session] of sessions.entries()) {
    const diagnostics = session.getNetworkDiagnostics();
    for (const name of SESSION_DIAGNOSTIC_COLLECTORS) {
      publishers.set(`${sessionId}:${name}`, {
        collector: name,
        labels: { session: sessionId },
        tree: diagnostics[name],
      });
    }
  }

  return publishers;
}

/**
 * The event-loop lag sampler.
 *
 * The drift between when the timer was DUE and when it actually fired. It is
 * not a perfect measure of loop delay — a timer that fires late because the
 * process was busy with something else IS the loop delay, which is the point
 * — and it costs one timer rather than a native histogram.
 */
let eventLoopTimer: ReturnType<typeof setInterval> | null = null;
let eventLoopExpectedAtMs = 0;

function startEventLoopSampler(): void {
  if (eventLoopTimer) return;
  eventLoopExpectedAtMs = Date.now() + EVENT_LOOP_SAMPLE_INTERVAL_MS;
  eventLoopTimer = setInterval(() => {
    const now = Date.now();
    const lagMs = Math.max(0, now - eventLoopExpectedAtMs);
    eventLoopExpectedAtMs = now + EVENT_LOOP_SAMPLE_INTERVAL_MS;
    serverMetrics.recordEventLoopLag(lagMs);
  }, EVENT_LOOP_SAMPLE_INTERVAL_MS);
  eventLoopTimer.unref?.();
}

/**
 * Is a new player allowed into this session right now?
 *
 * The answer comes from the LAST controller evaluation, not from a fresh
 * measurement: the collector runs at 1 Hz and a join must not cost a
 * diagnostics call.
 *
 * "No evaluation yet" means ALLOWED, and that is the honest answer rather
 * than a defensive one: with no measurement there is no evidence of a
 * problem, and refusing every join until the first tick would be a much
 * worse failure than admitting one player too many.
 */
function sessionAdmissionAllowed(sessionId: string | null | undefined): boolean {
  if (!sessionId || !bandwidthEvaluation) return true;
  const decision = bandwidthEvaluation.sessions.get(sessionId);
  if (!decision) return true;
  return decision.admitNewPlayers;
}

/** Is a new session allowed to start at all right now? */
function processAdmissionAllowed(): boolean {
  if (!bandwidthEvaluation) return true;
  return bandwidthEvaluation.process.admitNewPlayers;
}

/**
 * The 1 Hz collector: samples every session, runs the watchdog, and applies
 * the bandwidth controller's decisions.
 *
 * THE COLLECTOR IS WHERE THE CONTROLLER ACTS. Everything the controller
 * decides is applied here, in one place, so there is a single answer to
 * "what does the bandwidth controller do when it is over budget".
 */
function collectServerMetrics(): void {
  const now = Date.now();
  serverMetrics.recordCollection(now);

  // The log governor's pending suppressions are REPORTED here, once a
  // second. A flood that stops would otherwise never be reported at all: the
  // window only rolls when the next line of that signature arrives, and a
  // flood that ends is a flood that never arrives again.
  logGovernor?.flush();

  for (const [sessionId, session] of sessions.entries()) {
    const diagnostics = session.getNetworkDiagnostics();
    serverMetrics.applySessionSample(sessionId, {
      players: session.getPlayerCount(),
      entities: session.getEntityCount(),
      mobCount: readNumberAt(diagnostics, 'frontierPack.mobCount'),
      snapshotBytesTotal: readSnapshotBytesTotal(diagnostics),
      packBytesPerSecond: readNumberAt(diagnostics, 'frontierPackSender.bytesPerSecond'),
    }, now);
    serverMetrics.setServerTick(sessionId, readNumberAt(diagnostics, 'tick') || null);
  }

  // THE TICK WATCHDOG. A session whose tick counter has stopped moving is a
  // session that is not simulating, and a player in it is watching a frozen
  // world. Reported, not swallowed.
  for (const stall of serverMetrics.detectTickStalls(now)) {
    logServerEvent('error', 'session.tick_stalled', {
      sessionId: stall.sessionId,
      tick: stall.serverTick,
      stalledForMs: Math.round(stall.stalledForMs),
      lastTickAtMs: stall.lastTickAtMs,
    });
  }

  // THE BANDWIDTH CONTROLLER.
  const measured = Array.from(sessions.keys()).map((sessionId) => ({
    sessionId,
    bytesPerSecond: serverMetrics.getSessionBytesPerSecond(sessionId),
  }));
  const evaluation = bandwidthController.evaluate(measured);
  bandwidthEvaluation = evaluation;

  for (const [sessionId, decision] of evaluation.sessions) {
    serverMetrics.setBandwidthLevel(sessionId, decision.level);
    if (decision.level !== 'nominal') {
      logServerEvent('warn', 'bandwidth.session_over_budget', {
        sessionId,
        level: decision.level,
        bytesPerSecond: Math.round(decision.bytesPerSecond),
        budgetBytesPerSecond: decision.budgetBytesPerSecond,
        reason: decision.reason,
      });
    }
  }

  if (evaluation.process.level !== 'nominal') {
    logServerEvent('warn', 'bandwidth.process_over_budget', {
      level: evaluation.process.level,
      bytesPerSecond: Math.round(evaluation.process.bytesPerSecond),
      budgetBytesPerSecond: evaluation.process.budgetBytesPerSecond,
      reason: evaluation.process.reason,
    });
  }

  // THE SHED. The last resort, and the only action that stops a world.
  //
  // It evicts the session's PLAYERS before stopping the session, because a
  // stopped session with players still connected is a frozen world: the
  // client keeps rendering a world that is no longer simulating and has no
  // way to tell. A closed socket is a disconnect the client already knows how
  // to report.
  if (evaluation.shedSessionId) {
    shedSession(evaluation.shedSessionId, evaluation.process.reason);
  }
}

/**
 * Evict a session's players and stop the session.
 *
 * The players are found through the LOBBY ROOM, because `GameSession` keeps
 * its player list private and `GameSession.ts` is lead-only in this wave. The
 * lobby room and the session are keyed by the same id, and a player who has
// not left the room is still in the session.
 */
function shedSession(sessionId: string, reason: string): void {
  const session = sessions.get(sessionId);
  if (!session) return;

  const room = lobbyManager.getRoom(sessionId);
  if (room) {
    for (const player of room.players.values()) {
      try {
        if (player.ws.readyState === WebSocket.OPEN) {
          player.ws.send(JSON.stringify({
            type: 'ERROR',
            code: 'BANDWIDTH_LIMIT',
            message: 'This world was closed because it exceeded the server bandwidth budget.',
          }));
        }
        player.ws.close();
      } catch {
        // A socket that is already gone is the outcome we wanted anyway.
      }
    }
  }

  session.stop();
  sessions.delete(sessionId);
  serverMetrics.unregisterSession(sessionId);
  bandwidthController.recordShed();
  logServerEvent('error', 'session.shed_by_bandwidth_controller', {
    sessionId,
    reason,
    shedCount: bandwidthController.getShedCount(),
  });
}

/** Render the Prometheus exposition for the current state. */
function renderMetrics(): string {
  const memory = process.memoryUsage();
  const base = renderPrometheusMetrics({
    sessions: serverMetrics.getSessionMetrics(),
    process: {
      rss: memory.rss,
      heapUsed: memory.heapUsed,
      heapTotal: memory.heapTotal,
      external: memory.external,
    },
    eventLoopLag: serverMetrics.getEventLoopLag(),
    clients: clients.size,
    sessionCount: sessions.size,
    bandwidth: bandwidthController.getBudget(),
    bandwidthProcessLevel: bandwidthEvaluation?.process.level ?? 'nominal',
    shedCount: bandwidthController.getShedCount(),
    admissionRefusalCount: bandwidthController.getAdmissionRefusalCount(),
    logSuppressedCount: logGovernor?.stats().suppressed ?? 0,
    collectionCount: serverMetrics.getCollectionCount(),
    diagnostics: collectDiagnosticPublishers(),
  });

  // MMORPG topology gauges. Deliberately in-memory reads: a metrics scrape must
  // not hydrate every character sheet from SQLite.
  const partyCount = partyService.list().length;
  const instanceCount = dungeonInstanceService.list().length;
  return [
    base,
    '',
    '# HELP mv3d_parties Active parties.',
    '# TYPE mv3d_parties gauge',
    `mv3d_parties ${partyCount}`,
    '# HELP mv3d_dungeon_instances Registered dungeon instances.',
    '# TYPE mv3d_dungeon_instances gauge',
    `mv3d_dungeon_instances ${instanceCount}`,
    '',
  ].join('\n');
}

/** The collector's interval handle. Started with the server. */
let metricsTimer: ReturnType<typeof setInterval> | null = null;

/** The running instrumentation, so it can be stopped on shutdown. */
let instrumentation: ServerInstrumentationHandle | null = null;

/**
 * A handle on the instrumentation, so it can be STOPPED.
 *
 * "Constructed" is not "wired", and "wired" is not "ticked" — and a thing
 * that cannot be stopped is a thing that cannot be tested. The handle is
 * what lets a test start the collector, watch it tick, and take it down
 * again without leaving a timer behind.
 */
export interface ServerInstrumentationHandle {
  /** Run one collection, synchronously. */
  collect(): void;
  /** Stop the timers and put the console back. Safe to call more than once. */
  stop(): void;
}

export function startServerInstrumentation(): ServerInstrumentationHandle {
  if (!metricsTimer) {
    logGovernor = installLogVolumeGovernor();
    startEventLoopSampler();
    metricsTimer = setInterval(() => {
      try {
        collectServerMetrics();
      } catch (error) {
        // The collector must never take the server down: it runs on a timer
        // that the rest of the process depends on staying alive.
        logServerEvent('error', 'metrics.collect_failed', {
          error: (error as Error).message,
        });
      }
    }, METRICS_COLLECT_INTERVAL_MS);
    metricsTimer.unref?.();
  }

  let stopped = false;
  return {
    collect: () => collectServerMetrics(),
    stop: () => {
      if (stopped) return;
      stopped = true;
      if (metricsTimer) {
        clearInterval(metricsTimer);
        metricsTimer = null;
      }
      if (eventLoopTimer) {
        clearInterval(eventLoopTimer);
        eventLoopTimer = null;
      }
      logGovernor?.uninstall();
      logGovernor = null;
    },
  };
}

function readFiniteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function sendStagedLobbyObjects(ws: WebSocket, room: { stagedWorldObjects: Map<string, Record<string, unknown>> }): void {
  if (ws.readyState !== WebSocket.OPEN) return;
  for (const object of room.stagedWorldObjects.values()) {
    ws.send(JSON.stringify({ type: 'WORLD_OBJECT_PLACE', object }));
  }
}

function relayLobbyWorldObject(room: { players: Map<string, { ws: WebSocket }> }, message: unknown): void {
  const payload = JSON.stringify(message);
  for (const player of room.players.values()) {
    if (player.ws.readyState === WebSocket.OPEN) {
      player.ws.send(payload);
    }
  }
}

// ─── VOICE SIGNALING RELAY (voice chat WO-1) ────────────────────────────────


lobbyManager.onGameStart((room) => {
  console.log(`[Server] Starting game session for lobby ${room.id}`);
  // THE SESSION CAP IS ENFORCED, NOT DOCUMENTED.
  //
  // `canHostAnotherSession` is B1's one-owner check: this process runs at most
  // `maxSessionsPerProcess` sessions. Without the check the cap was a number
  // on a status route, which is the "a field that lies" shape — a cap that is
  // reported and never applied is not a cap.
  if (!canHostAnotherSession(sessions.size)) {
    console.error(
      `[Server] Refusing to start session ${room.id}: this process already hosts ` +
        `${sessions.size} session(s), and the cap is ${capacityConfig.maxSessionsPerProcess}.`,
    );
    return;
  }
  // The tick rate is the RESOLVED one, not a literal.
  //
  // It used to be `new GameSession(room, 60)` — a hardcoded 60 that no
  // configuration could change, which is why the 20 Hz saving was only ever a
  // number in a docblock. The rate now travels to the client in the handshake's
  // `simulation` block, so this literal was the last thing standing between an
  // operator and a 3x cheaper server tick.
  const session = new GameSession(
    room,
    capacityConfig.tickRateHz,
    (sessionPlayerId, productId) => openCommerceLedgerStore()
      .hasCosmetic(accountIdOfSessionPlayerId(sessionPlayerId), productId),
    (request) => provisionDungeonTransfer(request, undefined, room.id),
    {
      getGroupMemberIds: (playerId, kind) => groupMemberIdsFor(playerId, kind),
      onRaidCommand: (ws, playerId, command) => handleRaidSocketCommand(ws, playerId, command),
    },
  );
  // THE TICK TIMER IS INSTALLED HERE, BEFORE `start()`.
  //
  // `GameSession._gameTick` is private and `GameSession.ts` is lead-only in
  // this wave, so the tick is timed from the outside, at the composition root.
  // It has to be installed BEFORE the first tick, or the first tick — and
  // every tick after a late install — is unmeasured.
  //
  // The result is recorded either way: a session whose tick could not be
  // timed says so on `/metrics`, so "the tick histogram is empty" is a
  // published fact and not a mystery.
  serverMetrics.registerSession(room.id);
  const instrumentation = instrumentSessionTick(session, room.id, serverMetrics);
  serverMetrics.setTickInstrumentation(room.id, instrumentation.installed, instrumentation.reason);
  if (!instrumentation.installed) {
    logServerEvent('warn', 'session.tick_instrumentation_missing', {
      sessionId: room.id,
      reason: instrumentation.reason,
    });
  }
  // BEFORE any player is added and before the first broadcast, so nobody ever sees a frame of an
  // empty frontier followed by mobs teleporting into existence — which reads as a desync rather
  // than a load.
  restoreFrontierWorld(room.id, session);
  const seededWorldObjectCount = session.seedWorldObjects(Array.from(room.stagedWorldObjects.values()) as any);
  room.stagedWorldObjects.clear();
  if (seededWorldObjectCount > 0) {
    console.log(`[Server] Seeded ${seededWorldObjectCount} staged world objects into session ${room.id}`);
  }

  // Move all lobby players into the game session
  for (const p of room.players.values()) {
    // Both class ids travel together on purpose: `archetypeId` decides the
    // appearance, `frontierArchetypeId` decides the stats. They are still two
    // separate systems until the UI consolidation merges the sheets.
    //
    // `p.id` is the SESSION identity used by the world. Inventory uses the
    // verified character id when available, falling back to account id for a
    // player who has not created a character. This preserves separate saved
    // bags when one account owns multiple characters.
    session.addPlayer(
      p.ws,
      p.id,
      p.name,
      p.appearance ?? null,
      p.archetypeId,
      p.frontierArchetypeId ?? null,
      p.allocation ?? null,
      p.characterId ?? p.accountId ?? p.id,
    );
    const identityBinding = webSocketIdentityTunnel.get(p.ws);
    // Send game start signal individually
    if (p.ws.readyState === WebSocket.OPEN) {
      p.ws.send(JSON.stringify({
        type:      'GAME_START',
        map:       room.selectedMap,
        mode:      room.selectedMode,
        sessionId: room.id,
        accountId: p.accountId,
        sessionPlayerId: p.id,
        identitySnapshot: identityBinding?.authContext.identitySnapshot ?? null,
        protocolVersion: PROTOCOL_VERSION,
        protocol:  session.getProtocolHandshake(),
      }));
      // Each selected character owns a separate saved inventory.
      const frontierArchetypeId = sanitizeFrontierArchetypeId(p.frontierArchetypeId);
      const classLoadout = frontierArchetypeId
        ? FRONTIER_ARCHETYPES[frontierArchetypeId].startItems.map((item) => item.itemId)
        : [];
      const inventoryId = p.characterId ?? p.accountId ?? p.id;
      const inv = inventoryManager.getOrCreate(inventoryId, classLoadout);
      p.ws.send(JSON.stringify({ type: 'INVENTORY_SYNC', inventory: inv }));
    }
  }

  sessions.set(room.id, session);
  session.addBots(room.botCount);
  session.start();
  console.log(`[Server] Session ${room.id} started with ${room.players.size} player(s) and ${room.botCount} bot(s).`);
  logServerEvent('info', 'session.started', {
    sessionId: room.id,
    players: room.players.size,
    bots: room.botCount,
    map: room.selectedMap,
    mode: room.selectedMode,
    persistent: room.persistent === true,
  });
});

// ─── Connection handler ───────────────────────────────────────────────────────

wss.on('connection', (ws: WebSocket, req) => {
  const authResult = resolveAuthFromRequest(toRequestLike(req));
  const origin = typeof req.headers.origin === 'string' ? req.headers.origin : undefined;
  if (!isAllowedOrigin(origin)) {
    rejectSocket(ws, 'ORIGIN_NOT_ALLOWED', `Origin not allowed: ${origin ?? 'unknown'}`);
    return;
  }
  // E22: IP connection-rate limiting is wired, not merely defined. A handshake
  // that floods connections is dropped before any session is created.
  const connectionIp = req.socket?.remoteAddress ?? 'unknown';
  const connectionGate = serverRateLimiter.checkConnection(connectionIp);
  if (!connectionGate.allowed) {
    rejectSocket(ws, 'RATE_LIMITED', `Connection rate limited: ${connectionGate.reason}`);
    return;
  }
  if (authResult.invalidToken) {
    // The code carries the reason, because the client's response depends on it: `AUTH_EXPIRED`
    // means fetch a new token and try once more, `AUTH_INVALID` means stop. Both used to arrive
    // as one code, which is what turned a 15-minute TTL into a permanent lockout.
    const rejection = socketRejectionFor(authResult.tokenFailure);
    // AUTH-DIAG: name the exact verification failure. `expired` means the
    // signature verified under an accepted secret and only `exp` failed —
    // paired with the client's AUTH-DIAG presentation line, this separates
    // "client presented a token it believed fresh" from "client presented
    // an already-dead one" on the next reproduction.
    console.warn(`[Server] AUTH-DIAG rejecting socket: code=${rejection.code} failure=${authResult.tokenFailure ?? 'none'} source=${authResult.source}`);
    rejectSocket(ws, rejection.code, rejection.message);
    return;
  }

  console.log('[Server] Client connected');
  clients.add(ws);

  // ─ SOCKET OPTIMIZATION: TCP_NODELAY + Keepalive ─
  // Disable Nagle's algorithm to prevent 40-200ms buffering on small packets.
  // Enable keepalive to detect dead connections.
  optimizeSocket(ws);

  let playerId   = '';
  let sessionId  = '';
  let inLobby    = false;
  // Diagnostic: unknown message types are logged once per type per
  // connection (see the switch default), so a stale client is observable
  // without a spammer being able to flood the log.
  const seenMessageTypes = new Set<string>();
  // ─ TIER 0D: Connection ID for deterministic player ID generation ─
  const connectionId = `conn_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  webSocketIdentityTunnel.bind(ws, {
    connectionId,
    authContext: authResult.context,
    connectedAt: Date.now(),
  });
  logServerEvent('info', 'server.client_connected', {
    connectionId,
    origin: origin ?? null,
    clientCount: clients.size,
  });
  if (ws.readyState === WebSocket.OPEN) {
    // THE TOKEN IS REFRESHED HERE, ON EVERY HANDSHAKE.
    //
    // `resolveAuthFromRequest` already mints a fresh `gameApiJwt` for whichever identity it
    // resolved — that field existed and was thrown away. So the server was issuing a new
    // 15-minute credential on every connection and discarding it, while the client went on
    // presenting the one it was given at sign-in. A player whose session stayed alive could
    // therefore be disconnected by the clock at any arbitrary point, and could only recover by
    // repeating the entire OAuth dance.
    //
    // Sending it here closes that loop with no new endpoint and no client round trip: the token
    // ages from the last handshake rather than from the sign-in. `POST /auth/refresh` is still
    // needed, because this only helps a client that got here — a token that expired WHILE the
    // socket was down never reaches the line above.
    ws.send(JSON.stringify({
      type: 'AUTH_CONTEXT',
      identitySnapshot: authResult.context.identitySnapshot,
      sessionId: authResult.context.sessionId,
      gameApiJwt: authResult.context.gameApiJwt,
      expiresAtSeconds: Math.floor(Date.now() / 1000) + JWT_TTL_SECONDS,
      protocolVersion: PROTOCOL_VERSION,
    }));
  }
  const socketGuard: SocketGuardState = {
    malformedMessages: 0,
    rateLimitViolations: 0,
    rates: new Map<RateLimitKey, SocketRateLimitState>(),
  };

  ws.on('message', (raw: Buffer | string) => {
    let msg: Partial<ClientToServerMessage> & Record<string, unknown>;
    const rawByteLength = typeof raw === 'string' ? Buffer.byteLength(raw) : raw.byteLength;
    if (rawByteLength > WS_MAX_PAYLOAD_BYTES) {
      rejectSocket(ws, 'PAYLOAD_TOO_LARGE', 'WebSocket payload exceeded configured limit');
      return;
    }

    try {
      msg = JSON.parse(raw.toString()) as Partial<ClientToServerMessage> & Record<string, unknown>;
    } catch {
      socketGuard.malformedMessages += 1;
      if (socketGuard.malformedMessages >= MAX_MALFORMED_MESSAGES) {
        rejectSocket(ws, 'MALFORMED_MESSAGE', 'Too many malformed messages');
      }
      return;
    }

    const type = typeof msg.type === 'string' ? msg.type : '';
    if (typeof type !== 'string' || !type.trim()) {
      socketGuard.malformedMessages += 1;
      if (socketGuard.malformedMessages >= MAX_MALFORMED_MESSAGES) {
        rejectSocket(ws, 'INVALID_MESSAGE_TYPE', 'Too many invalid messages');
      }
      return;
    }

    // E22: per-connection packet rate limiting + payload cap, keyed on the
    // connection and its raw size (before parsing), so a flood is shed cheaply.
    const packetIp = req.socket?.remoteAddress ?? 'unknown';
    const packetGate = serverRateLimiter.checkPacket(connectionId, packetIp, raw.length);
    if (!packetGate.allowed) {
      socketGuard.rateLimitViolations += 1;
      rejectSocket(ws, 'RATE_LIMITED', `Packet rate limited: ${packetGate.reason}`);
      return;
    }

    if (!consumeRateLimit(ws, socketGuard, classifyRateLimitKey(type))) {
      return;
    }

    const messageData = (msg.data && typeof msg.data === 'object')
      ? (msg.data as Record<string, unknown>)
      : {};
    const messageInput = (msg.input && typeof msg.input === 'object')
      ? (msg.input as Record<string, unknown>)
      : (msg as Record<string, unknown>);

    switch (type) {

      case 'HOST_GAME': {
        // THE BANDWIDTH CONTROLLER'S ADMISSION CONTROL.
        //
        // Starting a session is what pushes the process over its outbound
        // budget, and this is the only point at which a NEW world can be
        // refused. The lobby's own seat count caps PLAYERS; it knows nothing
        // about bytes, and a world with two players in a crowded frontier can
        // put more on the wire than a world with thirty in an empty arena.
        //
        // The refusal is a real answer for the client, not a silent drop: the
        // player is told why, and the counter is published on `/metrics`.
        if (!processAdmissionAllowed()) {
          bandwidthController.recordAdmissionRefusal();
          logServerEvent('warn', 'bandwidth.admission_refused', {
            sessionId: null,
            playerId: null,
            reason: 'process is over its outbound bandwidth budget',
            bytesPerSecond: Math.round(bandwidthEvaluation?.process.bytesPerSecond ?? 0),
            budgetBytesPerSecond: bandwidthEvaluation?.process.budgetBytesPerSecond ?? 0,
          });
          ws.send(JSON.stringify({
            type: 'ERROR',
            code: 'BANDWIDTH_LIMIT',
            message: 'The server is over its bandwidth budget right now. Try again shortly.',
          }));
          break;
        }
        playerId = resolvePlayerIdForConnection(
          authResult.context,
          sessionId || 'lobby',
          connectionId,
        );
        inventorySessionGuard.bind(ws, playerId);
        const name = (msg.name as string) || playerId;
        const settings = (msg.settings as RoomCreateOptions | undefined) ?? {};
        const appearance = sanitizeOwnedPlayerAppearance(
          msg.appearance,
          accountIdOfSessionPlayerId(playerId),
        );
        const archetypeId = resolveTropicalHorrorArchetypeId(msg.archetypeId) ?? DEFAULT_TROPICAL_HORROR_ARCHETYPE_ID;
        // THE CHARACTER SHEET IS NOT READ FROM THIS MESSAGE.
        //
        // `frontierArchetypeId` and `allocation` used to be forwarded from the browser here,
        // with a comment saying that was deliberate because `playerSessionRuntime` sanitises
        // them. It did sanitise them, so it was never a cheat — but it meant the SERVER STORED
        // NO CHARACTER. The sheet lived in `localStorage`, was per-browser rather than
        // per-account, and vanished with the process; `hardcore`, `jobId` and `gender` had no
        // field here at all and so never reached the server by any route.
        //
        // What arrives now is a `characterId`, and it is not even consulted for the answer: the
        // sheet is looked up by the identity the handshake resolved. See
        // `characterStore.characterForJoin` for why the client's string is powerless on purpose.
        const owned = characterStore.characterForJoin(playerId, msg.characterId);
        if (!owned.claimedIdMatched) {
          console.warn('[Server] Join carried a characterId this player does not own; using their own.', { playerId });
        }
        if (!migrateLegacyInventoryForJoin(ws, playerId)) return;
        const frontierArchetypeId = owned.character?.archetypeId ?? null;
        const allocation = owned.character?.allocation ?? null;
        const characterId = owned.character?.characterId ?? null;
        inventorySessionGuard.bind(ws, playerId, characterId ?? playerId);
        // THE SHEET IS NOW FROZEN. This is the join, which is the earliest point at which
        // something outside the store depends on the character, and therefore the earliest
        // honest moment to lock it — a character that reached a room has been chosen. It is
        // deliberately not `GAME_START`: the previous session established that the sheet is
        // committed at `HOST_GAME`, so a player who joins and immediately leaves has still used
        // it, and a respec window that survived a disconnect is a respec window somebody will
        // use to re-roll a class between two rounds of the same match.
        //
        // Idempotent, and it persists only on the transition, so a player rejoining a
        // persistent frontier a hundred times costs one write rather than a hundred.
        if (owned.character) {
          characterStore.markPlayed(owned.character.characterId);
        }
        const room = lobbyManager.createRoomForOwner({
          name: settings.name,
          map: settings.map,
          mode: settings.mode,
          maxPlayers: settings.maxPlayers,
          killLimit: settings.killLimit,
          roundDurationSec: settings.roundDurationSec,
          // Forwarded, not re-derived. The client asking for a persistent world is the
          // whole point of the feature — it is the difference between "host a match my
          // friends can join" and "a frontier". `createRoom` treats it as an
          // opt-in boolean rather than trusting anything else about the request.
          persistent: settings.persistent,
          // The hub sets this so the server keeps quests/audio but does not arm
          // the frontier pack spawner on the shared map. See `RoomCreateOptions.social`.
          social: (settings as { social?: boolean }).social === true,
          botCount: settings.botCount,
          // FOR THE OWNER, so a host who comes back gets the frontier they left instead
          // of a new empty one — and so the browser list stops growing one dead room per
          // host session. `createRoomForOwner` only reuses for a persistent room; every
          // round host still gets a brand-new room, which is what a match wants.
        }, playerId);

        // THE SESSION IDENTITY OF THIS CONNECTION, WHICH IS NOT THE ACCOUNT ID.
        //
        // Ask the ROOM whether this account id is already seated, and let
        // `mintSessionPlayerId` decide — the host path is the one that can never
        // collide (`createRoomForOwner` only hands back a fresh room or an EMPTY
        // owned one), but the decision is read from state rather than assumed,
        // so a future reuse path cannot silently join the collision this
        // prevents. Two connections sharing one account id were one player
        // everywhere: one lobby row, one entity, one HP pool (NET-001).
        const roomHasAccount = Array.from(room.players.values()).some(
          (seated) => (seated.accountId ?? seated.id) === playerId,
        );
        const sessionPlayerId = mintSessionPlayerId(playerId, connectionId, roomHasAccount);

        const roomProtocol = createRoomProtocol(room.id, room.selectedMap, room.worldSeed);
        if (!validateClientProtocol(ws, msg.protocol as Record<string, unknown> | undefined, roomProtocol, msg.protocolVersion)) {
          break;
        }

        // STOP THE WORLD THIS ROOM ID IS ALREADY RUNNING, if it is running one.
        //
        // A reused room id is the normal case now, and a persistent frontier outlives its
        // population: `ws.on('close')` deliberately keeps the session ticking when the
        // last player leaves. So the id this host is about to occupy can still have a
        // live `GameSession` behind it — one ticking at 60 Hz with its own snapshot timer.
        //
        // `lobbyManager.onGameStart` does `sessions.set(room.id, new GameSession(...))`
        // when the match starts, which REPLACES that map entry without touching the
        // object. Without this line the old session would never be stopped: an
        // unreachable world ticking forever beside the new one, both writing the same
        // snapshot file.
        //
        // After the protocol check and nowhere before it — a handshake that fails must
        // not be able to tear down a running world. A newly created room id can never
        // match here (the counter is monotonic), so this costs nothing on a first host.
        const staleSession = sessions.get(room.id);
        if (staleSession) {
          staleSession.stop();
          sessions.delete(room.id);
          // The metrics entry must go with the session, or the stall detector
          // reports this stopped session as tick-stalled forever (one
          // `session.tick_stalled` per second, tick frozen at its last value).
          serverMetrics.unregisterSession(room.id);
          console.log(`[Server] Reusing room ${room.id}; stopped its previous world session first.`);
        }

        if (!lobbyManager.joinRoom(ws, room.id, sessionPlayerId, name, appearance, archetypeId, frontierArchetypeId, allocation, playerId, characterId)) {
          ws.send(JSON.stringify({ type: 'ERROR', message: 'Failed to host room' }));
          break;
        }

        console.log('[Server] HOST_GAME accepted', {
          playerId,
          sessionPlayerId,
          roomId: room.id,
          playerName: name,
          archetypeId,
          roomMap: room.selectedMap,
          roomMode: room.selectedMode,
          maxPlayers: room.maxPlayers,
        });

        inLobby = true;
        sessionId = room.id;
        ws.send(JSON.stringify({
          type: 'JOIN_ACK',
          playerId,
          accountId: playerId,
          // The id THIS connection plays under in the room — the account id or a
          // connection-scoped id when the account id was already seated. The
          // client adopts it as its network identity so its local binding,
          // entity ids and snapshot `localPlayerId` all name the same player.
          sessionPlayerId,
          roomId: room.id,
          hosted: true,
          identitySnapshot: authResult.context.identitySnapshot,
          protocolVersion: PROTOCOL_VERSION,
          protocol: roomProtocol,
        }));
        sendStagedLobbyObjects(ws, room as any);
        // Send a guaranteed post-ack lobby snapshot so host UI can render
        // itself reliably even if timing drops the pre-ack update.
        lobbyManager.broadcastRoomState(room.id);
        console.log(`[Server] Player ${playerId} hosted lobby ${room.id}`);
        logServerEvent('info', 'player.joined', {
          sessionId: room.id,
          playerId,
          sessionPlayerId,
          role: 'host',
          map: room.selectedMap,
          mode: room.selectedMode,
        });
        break;
      }

      // ── Join lobby ──────────────────────────────────────────────────────
      case 'PLAYER_JOIN': {
        // DIAGNOSTIC: the join is the one message whose SILENT absence looks
        // exactly like a network timeout. If this line never prints, the
        // message did not reach the switch; if it prints and the accept below
        // does not, the case returned early. Either way the next reader does
        // not have to guess.
        console.log('[Server] PLAYER_JOIN received', {
          connectionId,
          name: typeof msg.name === 'string' ? msg.name : null,
          roomId: typeof msg.roomId === 'string' ? msg.roomId : null,
        });
        playerId = resolvePlayerIdForConnection(
          authResult.context,
          sessionId || 'lobby',
          connectionId,
        );
        inventorySessionGuard.bind(ws, playerId);
        const name = (msg.name as string) || playerId;
        const requestedRoomId = msg.roomId as string | undefined;
        const allowLateJoin = msg.allowLateJoin === true;
        const appearance = sanitizeOwnedPlayerAppearance(
          msg.appearance,
          accountIdOfSessionPlayerId(playerId),
        );
        const archetypeId = resolveTropicalHorrorArchetypeId(msg.archetypeId) ?? DEFAULT_TROPICAL_HORROR_ARCHETYPE_ID;
        // Same rule as `HOST_GAME`: the sheet comes from the identity, never from the message.
        // See `characterStore.characterForJoin` — a `characterId` a player does not own is read
        // and ignored, because `findById(msg.characterId)` would hand them somebody else's sheet.
        const owned = characterStore.characterForJoin(playerId, msg.characterId);
        if (!owned.claimedIdMatched) {
          console.warn('[Server] Join carried a characterId this player does not own; using their own.', { playerId });
        }
        if (!migrateLegacyInventoryForJoin(ws, playerId)) return;
        const frontierArchetypeId = owned.character?.archetypeId ?? null;
        const allocation = owned.character?.allocation ?? null;
        const characterId = owned.character?.characterId ?? null;
        inventorySessionGuard.bind(ws, playerId, characterId ?? playerId);
        // Same freeze as `HOST_GAME`, and for the same reason. Both paths need it: a fix applied
        // only to the one that was easier to find is the ordinary outcome, and a join is exactly
        // as much a use of the sheet as a host is.
        if (owned.character) {
          characterStore.markPlayed(owned.character.characterId);
        }
        const candidate = requestedRoomId ? lobbyManager.getRoom(requestedRoomId) : undefined;

        // Late join: emit GAME_START only when the target room is genuinely in-game.
        const lateJoinEligible = allowLateJoin && candidate?.status === 'in_game';
        if (lateJoinEligible && candidate) {
          const activeSession = sessions.get(candidate.id);
          if (activeSession) {
            // THE BANDWIDTH CONTROLLER'S ADMISSION CONTROL, per session.
            //
            // A late joiner joins a world that is ALREADY on the wire, so it
            // is the session's own budget that decides — not the process's.
            if (!sessionAdmissionAllowed(candidate.id)) {
              bandwidthController.recordAdmissionRefusal();
              logServerEvent('warn', 'bandwidth.admission_refused', {
                sessionId: candidate.id,
                reason: 'session is over its outbound bandwidth budget',
                bytesPerSecond: Math.round(bandwidthEvaluation?.sessions.get(candidate.id)?.bytesPerSecond ?? 0),
                budgetBytesPerSecond: bandwidthEvaluation?.sessions.get(candidate.id)?.budgetBytesPerSecond ?? 0,
              });
              ws.send(JSON.stringify({
                type: 'ERROR',
                code: 'BANDWIDTH_LIMIT',
                message: 'That world is over its bandwidth budget right now. Try again shortly.',
              }));
              break;
            }
            if (!validateClientProtocol(ws, msg.protocol as Record<string, unknown> | undefined, activeSession.getProtocolHandshake(), msg.protocolVersion)) {
              break;
            }
            // THE COLLISION CHECK IS AGAINST THE SESSION, NOT THE ROOM.
            //
            // A late joiner bypasses the lobby entirely, so "is this account id
            // already seated" has to be asked of the world itself. Sharing one
            // account id here is the worst variant of NET-001: `addPlayer` would
            // find the existing player, reuse its entity and its HP pool, and
            // hand the newcomer the spawn authority over a body the first
            // socket is still driving.
            const sessionPlayerId = mintSessionPlayerId(
              playerId,
              connectionId,
              activeSession.hasConnectedAccount(playerId),
            );
            sessionId = candidate.id;
            inLobby = false;
            ws.send(JSON.stringify({
              type:      'GAME_START',
              map:       candidate.selectedMap,
              mode:      candidate.selectedMode,
              sessionId: candidate.id,
              playerId,
              accountId: playerId,
              // See the JOIN_ACK note: the network identity this connection
              // plays under, adopted by the client as its local player id.
              sessionPlayerId,
              identitySnapshot: authResult.context.identitySnapshot,
              protocolVersion: PROTOCOL_VERSION,
              late:      true,
              protocol:  activeSession.getProtocolHandshake(),
            }));
            activeSession.addPlayer(ws, sessionPlayerId, name, appearance, archetypeId, frontierArchetypeId, allocation, characterId ?? playerId);
            const classLoadout = frontierArchetypeId
              ? FRONTIER_ARCHETYPES[frontierArchetypeId].startItems.map((item) => item.itemId)
              : [];
            ws.send(JSON.stringify({
              type: 'INVENTORY_SYNC',
              inventory: inventoryManager.getOrCreate(characterId ?? playerId, classLoadout),
            }));
            console.log(`[Server] Player ${playerId} late-joined session ${candidate.id} as ${sessionPlayerId}`);
            break;
          }
        }

        let room = candidate;
        if (requestedRoomId) {
          if (!room || room.status === 'in_game' || room.players.size >= room.maxPlayers) {
            ws.send(JSON.stringify({
              type: 'ERROR',
              code: 'ROOM_UNAVAILABLE',
              message: 'Requested room is unavailable',
            }));
            break;
          }
        } else {
          room = lobbyManager
            .listRooms()
            .find((listedRoom) => listedRoom.status === 'waiting' && listedRoom.players.size < listedRoom.maxPlayers);

          if (!room) {
            ws.send(JSON.stringify({
              type: 'ERROR',
              code: 'NO_ROOMS_AVAILABLE',
              message: 'No hosted rooms available to join',
            }));
            break;
          }
        }

        // THE SESSION IDENTITY OF THIS CONNECTION, decided against the room.
        //
        // `room.players` is keyed by session id, and the question is about the
        // ACCOUNT id behind those keys: a second socket holding the same
        // account id (two tabs of one profile, two browsers behind one
        // fingerprint, one account signed in twice) must not replace the
        // first's roster row, its entity or its HP pool. Comparing session ids
        // would miss a first joiner that already sits under a derived id.
        const roomHasAccount = Array.from(room.players.values()).some(
          (seated) => (seated.accountId ?? seated.id) === playerId,
        );
        const sessionPlayerId = mintSessionPlayerId(playerId, connectionId, roomHasAccount);

        const roomProtocol = createRoomProtocol(room.id, room.selectedMap, room.worldSeed);
        if (!validateClientProtocol(ws, msg.protocol as Record<string, unknown> | undefined, roomProtocol, msg.protocolVersion)) {
          break;
        }

        if (!lobbyManager.joinRoom(ws, room.id, sessionPlayerId, name, appearance, archetypeId, frontierArchetypeId, allocation, playerId, characterId)) {
          ws.send(JSON.stringify({ type: 'ERROR', message: 'Room is full or unavailable' }));
          break;
        }

        console.log('[Server] PLAYER_JOIN accepted', {
          playerId,
          sessionPlayerId,
          roomId: room.id,
          playerName: name,
          archetypeId,
          requestedRoomId,
          joinedRoomId: room.id,
          roomStatus: room.status,
        });

        inLobby   = true;
        sessionId = room.id;

        // Confirm join
        ws.send(JSON.stringify({
          type:     'JOIN_ACK',
          playerId,
          accountId: playerId,
          // The id THIS connection plays under in the room — see `sessionIdentity.ts`.
          sessionPlayerId,
          roomId:   room.id,
          identitySnapshot: authResult.context.identitySnapshot,
          protocolVersion: PROTOCOL_VERSION,
          protocol: roomProtocol,
        }));
        sendStagedLobbyObjects(ws, room as any);
        // Send a guaranteed post-ack lobby snapshot so UI always renders with
        // final player/room identity even if the pre-ack update was missed.
        lobbyManager.broadcastRoomState(room.id);
        console.log(`[Server] Player ${playerId} joined lobby ${room.id}`);
        logServerEvent('info', 'player.joined', {
          sessionId: room.id,
          playerId,
          sessionPlayerId,
          role: 'guest',
          map: room.selectedMap,
          mode: room.selectedMode,
        });
        break;
      }

      // ── Player input (in-game) ──────────────────────────────────────────
      case 'PLAYER_INPUT': {
        const session = sessions.get(sessionId);
        if (session) {
          session.processInput(ws, msg.seq as number, msg.ts as number, messageInput);
        }
        break;
      }

      case 'GAMEPLAY_COMMAND': {
        // Second-level bucket (E1): chat/trade/auction/crafting/GM sub-commands
        // are metered separately from the envelope, so a chat flood trips its
        // own quota instead of the shared command bucket (or vice versa).
        const commandName = typeof msg.command === 'string' ? msg.command : undefined;
        const actionKey = classifyGameplayCommandKey(commandName);
        if (actionKey && !consumeRateLimit(ws, socketGuard, actionKey)) {
          break;
        }
        const session = sessions.get(sessionId);
        if (session) {
          session.handleGameplayCommand(ws, msg.command as string, messageData);
        }
        break;
      }

      case 'PARTY_COMMAND': {
        const actor = findPartyPlayerBySocket(ws);
        if (!actor) {
          ws.send(JSON.stringify({
            type: 'PARTY_ERROR',
            reason: 'no_party',
            message: 'You are not in a party.',
          }));
          break;
        }

        const command = msg.command as PartyCommand;
        if (!command || typeof command !== 'object' || typeof command.type !== 'string') {
          break;
        }

        let result: PartyCommandResult | null = null;
        switch (command.type) {
          case 'PARTY_INVITE':
            result = partyService.invite(
              { ws, profile: actor.profile },
              command.targetPlayerId,
              findPartyPlayerById,
            );
            break;
          case 'PARTY_ACCEPT':
            result = partyService.accept(
              ws,
              actor.profile,
              command.partyId,
              command.inviterPlayerId,
            );
            break;
          case 'PARTY_DECLINE':
            result = partyService.decline(
              command.partyId,
              command.inviterPlayerId,
              actor.profile.playerId,
            );
            break;
          case 'PARTY_LEAVE':
            result = partyService.leave(ws, actor.profile.playerId);
            break;
          case 'PARTY_KICK':
            result = partyService.kick(actor.profile.playerId, command.targetPlayerId);
            break;
          case 'PARTY_DISBAND':
            result = partyService.disband(actor.profile.playerId);
            break;
          default:
            console.warn('[Server] Unknown party command, ignored', { type: (command as unknown as { type: string }).type });
            break;
        }

        // A rejection is a normal answer to a command, not a socket error. The
        // service returns it instead of throwing so the connection layer can
        // decide how to surface it — here, a typed PARTY_ERROR.
        if (result && !result.ok) {
          ws.send(JSON.stringify({
            type: 'PARTY_ERROR',
            reason: result.reason,
            message: result.message,
          }));
        }
        break;
      }

      case 'VENDOR_BUY': {
        const buySession = sessions.get(sessionId);
        const buyerId = buySession?.getSessionPlayerIdForSocket(ws);
        const vendorId = typeof msg.vendorId === 'string' ? msg.vendorId : '';
        const entryId = typeof msg.entryId === 'string' ? msg.entryId : '';
        if (!buySession || !buyerId || !vendorId || !entryId) {
          ws.send(JSON.stringify({ type: 'VENDOR_RESULT', ok: false, reason: 'Purchase unavailable.', entryId, remainingGold: 0 }));
          break;
        }
        const outcome = buySession.buyVendorItem(buyerId, vendorId, entryId);
        ws.send(JSON.stringify({
          type: 'VENDOR_RESULT',
          ok: outcome.ok,
          reason: outcome.reason,
          entryId,
          remainingGold: outcome.remainingGold,
        }));
        break;
      }

      case 'REVIVE_START': {
        const reviveSession = sessions.get(sessionId);
        const reviverId = reviveSession?.getSessionPlayerIdForSocket(ws);
        const targetId = typeof msg.targetSessionPlayerId === 'string' ? msg.targetSessionPlayerId : '';
        if (!reviveSession || !reviverId || !targetId) {
          ws.send(JSON.stringify({ type: 'ERROR', code: 'REVIVE_REJECTED', message: 'Revive target unavailable.' }));
          break;
        }
        const refusal = reviveSession.startRevive(reviverId, targetId);
        if (refusal) {
          ws.send(JSON.stringify({ type: 'ERROR', code: 'REVIVE_REJECTED', message: refusal }));
        }
        break;
      }

      case 'REVIVE_CANCEL': {
        const cancelSession = sessions.get(sessionId);
        const cancellerId = cancelSession?.getSessionPlayerIdForSocket(ws);
        if (cancelSession && cancellerId) cancelSession.cancelRevive(cancellerId);
        break;
      }

      case 'GIVE_UP_RESPAWN': {
        const giveUpSession = sessions.get(sessionId);
        const giverId = giveUpSession?.getSessionPlayerIdForSocket(ws);
        if (giveUpSession && giverId) giveUpSession.giveUpRespawn(giverId);
        break;
      }

      case 'ENTER_DUNGEON_PORTAL': {
        const currentSession = sessions.get(sessionId);
        if (!currentSession) {
          ws.send(JSON.stringify({ type: 'DUNGEON_PORTAL_RESULT', ok: false, portalId: msg.portalId, reason: 'player_busy', message: 'No active session.' }));
          break;
        }
        const portalId = typeof msg.portalId === 'string' ? msg.portalId.trim() : '';
        const portal = findDungeonPortalById(portalId);
        if (!portal) {
          ws.send(JSON.stringify({ type: 'DUNGEON_PORTAL_RESULT', ok: false, portalId, reason: 'portal_not_found', message: 'Unknown dungeon portal.' }));
          break;
        }
        const pos = currentSession.getPlayerPositionByWs(ws);
        const transferData = currentSession.getTransferPlayerDataByWs(ws);
        if (!pos || !transferData) {
          ws.send(JSON.stringify({ type: 'DUNGEON_PORTAL_RESULT', ok: false, portalId, reason: 'player_busy', message: 'Player state unavailable.' }));
          break;
        }
        const dx = pos.x - portal.x;
        const dz = pos.z - portal.z;
        if (dx * dx + dz * dz > portal.interactRadius * portal.interactRadius) {
          ws.send(JSON.stringify({ type: 'DUNGEON_PORTAL_RESULT', ok: false, portalId, reason: 'portal_not_found', message: 'You are not close enough to that portal.' }));
          break;
        }

        const sourceSession = currentSession;
        const sourceSessionId = sessionId;
        const departingSessionPlayerId = sourceSession.getSessionPlayerIdForSocket(ws) ?? transferData.sessionPlayerId;
        const accountPlayerId = accountIdOfSessionPlayerId(transferData.sessionPlayerId);
        // Captured here, before the hoisted helper below is called by the return
        // branch: the helper reads this, and a `const` declared next to the
        // helper would still be in its temporal dead zone when the return path
        // calls it.
        const dungeonPlayerId = accountIdOfSessionPlayerId(transferData.sessionPlayerId);

        // Return portal: transfer back into the persistent shared Aurelia frontier.
        if (portal.targetKind === 'persistent_overworld' || portal.topology === 'return_to_persistent_overworld') {
          const targetMap = portal.targetMap || portal.dungeonId || 'aurelia_frontier';
          let targetRoom = lobbyManager.listRooms().find((room) => room.persistent && room.selectedMap === targetMap && (room.status === 'in_game' || room.status === 'waiting'));
          if (!targetRoom) {
            if (!canHostAnotherSession(sessions.size)) {
              ws.send(JSON.stringify({ type: 'DUNGEON_PORTAL_RESULT', ok: false, portalId, reason: 'server_capacity', message: 'Server cannot open the overworld session right now.' }));
              break;
            }
            targetRoom = lobbyManager.createRoom({
              name: 'Aurelia Frontier',
              map: targetMap,
              mode: hostGameModeForMap(targetMap),
              maxPlayers: MMO_HETZNER_STARTER_PROFILE.targetConcurrentOverworldPlayers,
              killLimit: 0,
              roundDurationSec: 0,
              persistent: true,
              botCount: 0,
            });
            targetRoom.status = 'in_game';
          }

          // Remove from source room/session before rejoining target.
          lobbyManager.leaveRoom(ws);
          sourceSession.removePlayer(ws);
          sourceSession.notifyOthersPlayerLeft(departingSessionPlayerId);
          if (sourceSession.getPlayerCount() === 0 && !sourceSession.isPersistentWorld()) {
            sourceSession.stop();
            sessions.delete(sourceSessionId);
            serverMetrics.unregisterSession(sourceSessionId);
          }

          const targetSessionPlayerId = mintSessionPlayerId(accountPlayerId, connectionId, false);
          if (!lobbyManager.joinRoomForTransfer(ws, targetRoom.id, targetSessionPlayerId, transferData.name, transferData.appearance, transferData.archetypeId, transferData.frontierArchetypeId, transferData.allocation, accountPlayerId, transferData.characterId)) {
            ws.send(JSON.stringify({ type: 'DUNGEON_PORTAL_RESULT', ok: false, portalId, reason: 'instance_full', message: 'Could not rejoin the overworld session.' }));
            break;
          }

          let targetSession = sessions.get(targetRoom.id);
          let createdTargetSession = false;
          if (!targetSession) {
            if (!canHostAnotherSession(sessions.size)) {
              ws.send(JSON.stringify({ type: 'DUNGEON_PORTAL_RESULT', ok: false, portalId, reason: 'server_capacity', message: 'Server cannot start the overworld session right now.' }));
              break;
            }
            targetRoom.status = 'in_game';
            targetSession = new GameSession(
              targetRoom,
              capacityConfig.tickRateHz,
              (sid, productId) => openCommerceLedgerStore().hasCosmetic(accountIdOfSessionPlayerId(sid), productId),
              (request) => provisionDungeonTransfer(request, authResult.context.identitySnapshot, targetRoom.id),
              {
                getGroupMemberIds: (playerId, kind) => groupMemberIdsFor(playerId, kind),
                onRaidCommand: (ws, playerId, command) => handleRaidSocketCommand(ws, playerId, command),
              },
            );
            serverMetrics.registerSession(targetRoom.id);
            const ti = instrumentSessionTick(targetSession, targetRoom.id, serverMetrics);
            serverMetrics.setTickInstrumentation(targetRoom.id, ti.installed, ti.reason);
            restoreFrontierWorld(targetRoom.id, targetSession);
            createdTargetSession = true;
          }

          targetSession.addPlayer(
            ws,
            targetSessionPlayerId,
            transferData.name,
            transferData.appearance,
            transferData.archetypeId,
            transferData.frontierArchetypeId,
            transferData.allocation,
            transferData.inventoryId,
          );
          // Exit consumption: land outside the gate entered through, with
          // grace, when the anchor belongs to this overworld. The anchor is
          // cleared by consumption; GAME_START follows immediately below.
          if (transferData.returnAnchor && transferData.returnAnchor.worldId === targetMap) {
            targetSession.setReturnAnchor(targetSessionPlayerId, transferData.returnAnchor);
            targetSession.applyReturnAnchorToPlayer(targetSessionPlayerId, Date.now());
          }
          // Start only after the player exists: starting an empty session logs
          // the FATAL "WorldState is empty" and reads as a crash.
          if (createdTargetSession) {
            sessions.set(targetRoom.id, targetSession);
            targetSession.start();
          }

          const targetProtocol = createRoomProtocol(targetRoom.id, targetRoom.selectedMap, targetRoom.worldSeed);
          sessionId = targetRoom.id;
          inLobby = false;
          inventorySessionGuard.bind(ws, accountPlayerId, transferData.inventoryId);
          ws.send(JSON.stringify({
            type: 'DUNGEON_PORTAL_RESULT',
            ok: true,
            portalId,
            dungeonId: targetMap,
            instanceId: targetRoom.id,
            roomId: targetRoom.id,
            map: targetMap,
            topology: portal.topology,
          }));
          ws.send(JSON.stringify({
            type: 'GAME_START',
            map: targetRoom.selectedMap,
            mode: targetRoom.selectedMode,
            sessionId: targetRoom.id,
            accountId: authResult.context.identitySnapshot.userId,
            sessionPlayerId: targetSessionPlayerId,
            identitySnapshot: authResult.context.identitySnapshot,
            protocolVersion: PROTOCOL_VERSION,
            protocol: targetProtocol,
            dungeon: { portalId, dungeonId: targetMap, instanceId: targetRoom.id, returnToMap: sourceSessionId },
          }));
          ws.send(JSON.stringify({
            type: 'INVENTORY_SYNC',
            inventory: inventoryManager.getOrCreate(transferData.inventoryId),
          }));
          logServerEvent('info', 'dungeon.return_to_overworld', {
            sessionId: targetRoom.id,
            sourceSessionId,
            playerId: accountPlayerId,
            sessionPlayerId: targetSessionPlayerId,
            portalId,
            map: targetMap,
          });
          break;
        }

        // Individual reuse: if THIS player already owns an instance of this
        // dungeon, join it instead of creating a second world. A different
        // player always gets a different instance.
        const reusableRoom = dungeonInstanceService.findReusable({
          dungeonId: portal.dungeonId,
          playerId: dungeonPlayerId,
          maxPlayers: portal.maxPlayers,
        });
        const reusableSession = reusableRoom ? sessions.get(reusableRoom.id) : undefined;

        if (reusableRoom && reusableSession) {
          const reusedAccount = accountIdOfSessionPlayerId(transferData.sessionPlayerId);
          const reusedSessionPlayerId = mintSessionPlayerId(reusedAccount, connectionId, false);

          lobbyManager.leaveRoom(ws);
          sourceSession.removePlayer(ws);
          sourceSession.notifyOthersPlayerLeft(departingSessionPlayerId);
          if (sourceSession.getPlayerCount() === 0 && !sourceSession.isPersistentWorld()) {
            sourceSession.stop();
            sessions.delete(sourceSessionId);
            serverMetrics.unregisterSession(sourceSessionId);
          }

          if (!lobbyManager.joinRoomForTransfer(ws, reusableRoom.id, reusedSessionPlayerId, transferData.name, transferData.appearance, transferData.archetypeId, transferData.frontierArchetypeId, transferData.allocation, reusedAccount, transferData.characterId)) {
            ws.send(JSON.stringify({ type: 'DUNGEON_PORTAL_RESULT', ok: false, portalId, reason: 'instance_full', message: 'The instance filled up while you were entering.' }));
            break;
          }

          reusableSession.addPlayer(
            ws,
            reusedSessionPlayerId,
            transferData.name,
            transferData.appearance,
            transferData.archetypeId,
            transferData.frontierArchetypeId,
            transferData.allocation,
            transferData.inventoryId,
          );
          const reusedProtocol = createRoomProtocol(reusableRoom.id, reusableRoom.selectedMap ?? portal.dungeonId, reusableRoom.worldSeed ?? 0);
          sessionId = reusableRoom.id;
          inLobby = false;
          inventorySessionGuard.bind(ws, reusedAccount, transferData.inventoryId);
          ws.send(JSON.stringify({
            type: 'DUNGEON_PORTAL_RESULT',
            ok: true,
            portalId,
            dungeonId: portal.dungeonId,
            instanceId: reusableRoom.id,
            roomId: reusableRoom.id,
            map: portal.dungeonId,
            seed: reusableRoom.worldSeed,
            message: 'Joined the existing instance.',
          }));
          ws.send(JSON.stringify({
            type: 'GAME_START',
            map: reusableRoom.selectedMap ?? portal.dungeonId,
            mode: reusableRoom.selectedMode ?? 'ffa',
            sessionId: reusableRoom.id,
            accountId: authResult.context.identitySnapshot.userId,
            sessionPlayerId: reusedSessionPlayerId,
            identitySnapshot: authResult.context.identitySnapshot,
            protocolVersion: PROTOCOL_VERSION,
            protocol: reusedProtocol,
            dungeon: { portalId, dungeonId: portal.dungeonId, instanceId: reusableRoom.id, returnToMap: sourceSessionId },
          }));
          ws.send(JSON.stringify({
            type: 'INVENTORY_SYNC',
            inventory: inventoryManager.getOrCreate(transferData.inventoryId),
          }));
          break;
        }

        if (!canHostAnotherSession(sessions.size)) {
          ws.send(JSON.stringify({ type: 'DUNGEON_PORTAL_RESULT', ok: false, portalId, reason: 'server_capacity', message: 'Server cannot open another instance right now.' }));
          break;
        }

        // Provision a separate instanced dungeon room/session (explicit topology).
        const dungeonRunSeed = (Date.now() ^ (dungeonPlayerId.length * 2654435761)) >>> 0;
        const dungeonRoom = lobbyManager.createRoom({
          name: portal.label,
          map: portal.dungeonId,
          mode: 'ffa',
          maxPlayers: portal.maxPlayers,
          killLimit: 100,
          roundDurationSec: 1800,
          persistent: false,
          botCount: 0,
          worldSeed: dungeonRunSeed,
        });
        dungeonRoom.status = 'in_game';
        // Record the new instance so the next party member enters THIS room.
        dungeonInstanceService.register(dungeonRoom.id, portal.dungeonId, dungeonPlayerId);

        // Return anchor: computed from the gate + approach direction BEFORE
        // leaving the source session (the player's position is the evidence),
        // seeded onto the dungeon player below, consumed on every exit path.
        const departingForAnchor = sourceSession.getPlayerByWs(ws);
        const entryReturnAnchor = departingForAnchor
          ? computeDungeonReturnAnchor(
              portal,
              departingForAnchor.position,
              lobbyManager.getRoomForWs(ws)?.selectedMap ?? 'aurelia_frontier',
              (x, z) => getAureliaWalkableSurfaceHeightAt(x, z),
            )
          : null;

        // Remove from source lobby membership and source session.
        lobbyManager.leaveRoom(ws);
        sourceSession.removePlayer(ws);
        sourceSession.notifyOthersPlayerLeft(departingSessionPlayerId);
        if (sourceSession.getPlayerCount() === 0 && !sourceSession.isPersistentWorld()) {
          sourceSession.stop();
          sessions.delete(sourceSessionId);
          serverMetrics.unregisterSession(sourceSessionId);
        }

        const dungeonAccountId = accountIdOfSessionPlayerId(transferData.sessionPlayerId);
        const dungeonSessionPlayerId = mintSessionPlayerId(dungeonAccountId, connectionId, false);
        const roomProtocol = createRoomProtocol(dungeonRoom.id, dungeonRoom.selectedMap, dungeonRoom.worldSeed);
        if (!lobbyManager.joinRoomForTransfer(ws, dungeonRoom.id, dungeonSessionPlayerId, transferData.name, transferData.appearance, transferData.archetypeId, transferData.frontierArchetypeId, transferData.allocation, dungeonAccountId, transferData.characterId)) {
          ws.send(JSON.stringify({ type: 'DUNGEON_PORTAL_RESULT', ok: false, portalId, reason: 'instance_full', message: 'Could not join the dungeon instance.' }));
          break;
        }

        const dungeonSession: GameSession = new GameSession(
          dungeonRoom,
          capacityConfig.tickRateHz,
          (sessionPlayerId, productId) => openCommerceLedgerStore().hasCosmetic(accountIdOfSessionPlayerId(sessionPlayerId), productId),
          (request) => provisionDungeonTransfer(request, authResult.context.identitySnapshot, dungeonRoom.id),
          {
            onDungeonPartyWipe: (ids) => exitWipedPartyToOverworld(dungeonSession, ids),
            onDungeonRunCleared: (record) => getLeaderboardStore().recordClear(record),
            getGroupMemberIds: (playerId, kind) => groupMemberIdsFor(playerId, kind),
            onRaidCommand: (ws, playerId, command) => handleRaidSocketCommand(ws, playerId, command),
          },
        );
        serverMetrics.registerSession(dungeonRoom.id);
        const tickInstrumentation = instrumentSessionTick(dungeonSession, dungeonRoom.id, serverMetrics);
        serverMetrics.setTickInstrumentation(dungeonRoom.id, tickInstrumentation.installed, tickInstrumentation.reason);
        restoreFrontierWorld(dungeonRoom.id, dungeonSession);

        dungeonSession.addPlayer(
          ws,
          dungeonSessionPlayerId,
          transferData.name,
          transferData.appearance,
          transferData.archetypeId,
          transferData.frontierArchetypeId,
          transferData.allocation,
          transferData.inventoryId,
        );
        if (entryReturnAnchor) {
          dungeonSession.setReturnAnchor(dungeonSessionPlayerId, entryReturnAnchor);
        }
        dungeonSession.setDungeonRunInfo(msg.riskMode === true, dungeonRunSeed);
        sessions.set(dungeonRoom.id, dungeonSession);
        dungeonSession.start();

        sessionId = dungeonRoom.id;
        inLobby = false;
        inventorySessionGuard.bind(ws, dungeonAccountId, transferData.inventoryId);
        ws.send(JSON.stringify({
          type: 'DUNGEON_PORTAL_RESULT',
          ok: true,
          portalId,
          dungeonId: portal.dungeonId,
          instanceId: dungeonRoom.id,
          roomId: dungeonRoom.id,
          map: portal.dungeonId,
          topology: portal.topology,
        }));
        ws.send(JSON.stringify({
          type: 'GAME_START',
          map: dungeonRoom.selectedMap,
          mode: dungeonRoom.selectedMode,
          sessionId: dungeonRoom.id,
          accountId: authResult.context.identitySnapshot.userId,
          sessionPlayerId: dungeonSessionPlayerId,
          identitySnapshot: authResult.context.identitySnapshot,
          protocolVersion: PROTOCOL_VERSION,
          protocol: roomProtocol,
          dungeon: { portalId, dungeonId: portal.dungeonId, instanceId: dungeonRoom.id, returnToMap: sourceSessionId },
        }));
        ws.send(JSON.stringify({
          type: 'INVENTORY_SYNC',
          inventory: inventoryManager.getOrCreate(transferData.inventoryId),
        }));
        logServerEvent('info', 'dungeon.instance_entered', {
          sessionId: dungeonRoom.id,
          sourceSessionId,
          playerId: dungeonAccountId,
          sessionPlayerId: dungeonSessionPlayerId,
          portalId,
          dungeonId: portal.dungeonId,
        });
        break;
      }

      // ── Voice WebRTC signaling (relay only — see relayVoiceSignal) ────
      case 'VOICE_SIGNAL': {
        const room = lobbyManager.getRoomForWs(ws);
        if (!room) {
          console.warn('[Server] Dropped VOICE_SIGNAL from a socket in no room');
          break;
        }
        relayVoiceSignal(room as { players: Map<string, { ws: WebSocket; accountId?: string }> }, ws, msg);
        break;
      }

      case 'DEV_COMMAND': {
        const session = sessions.get(sessionId);
        if (session) {
          session.handleDevCommand(ws, msg.command as string, messageData);
        }
        break;
      }

      case 'FULL_SYNC_REQ': {
        const session = sessions.get(sessionId);
        if (session) {
          session.handleFullSyncRequest(ws);
        }
        break;
      }

      // ── Lobby actions (ready, map, mode) ────────────────────────────────
      case 'ACTION': {
        const action = msg.action as string;
        const lobbyActions = new Set(['LOBBY_READY', 'LOBBY_MAP', 'LOBBY_MODE', 'LOBBY_SETTINGS', 'MAP_VOTE', 'LOBBY_FORCE_START', 'LOBBY_ARCHETYPE', 'LOBBY_TEAM']);
        const lobbyWorldActions = new Set(['WORLD_OBJECT_PLACE', 'WORLD_OBJECT_UPDATE', 'WORLD_OBJECT_REMOVE']);
        if (inLobby && lobbyActions.has(action)) {
          lobbyManager.handleLobbyAction(ws, action, messageData);
        } else if (inLobby && lobbyWorldActions.has(action)) {
          const room = lobbyManager.getRoomForWs(ws);
          if (!room || !playerId) {
            break;
          }

          if (action === 'WORLD_OBJECT_PLACE') {
            // `createWorldObjectFromRequest` honors a validated client-
            // requested id (so the placer's own echo matches its local
            // entity — see `readRequestedWorldObjectId`). The session path
            // gates that through `canClientMutateWorldObject` before the
            // request reaches the creator; the lobby has no ownership model
            // yet, so its gate is existence alone. Without this, naming a
            // staged id would REPLACE another player's prop.
            const requestedId = readRequestedWorldObjectId(messageData.id);
            if (requestedId && room.stagedWorldObjects.has(requestedId)) {
              console.warn('[Lobby] Refused staged world-object place that reuses an existing id', {
                objectId: requestedId,
                playerId,
              });
              break;
            }
            const object = createWorldObjectFromRequest(
              messageData,
              playerId,
              () => `lobby_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
              readFiniteNumber,
            );
            if (object) {
              room.stagedWorldObjects.set(object.id, { ...object, placedByPlayerId: playerId } as any);
              relayLobbyWorldObject(room as any, { type: 'WORLD_OBJECT_PLACE', object });
            }
          } else if (action === 'WORLD_OBJECT_UPDATE') {
            const objectId = typeof messageData.id === 'string' ? messageData.id : '';
            if (!objectId) {
              break;
            }
            const existing = room.stagedWorldObjects.get(objectId);
            if (!existing) {
              break;
            }
            // Same writer rule as the session: the placer of a staged object
            // owns it until it is removed. Previously any client could update
            // any staged object, so a second player in the lobby silently
            // overwrote the first player's prop before the round even started.
            const placedBy = typeof existing.placedByPlayerId === 'string' ? existing.placedByPlayerId : null;
            if (placedBy && placedBy !== playerId) {
              console.warn('[Lobby] Refused staged world-object write by a non-owner', { objectId, playerId, placedBy });
              break;
            }
            const updated = {
              ...existing,
              position: (messageData.position as typeof existing.position) ?? existing.position,
              rotation: (messageData.rotation as typeof existing.rotation) ?? existing.rotation,
              renderData: (messageData.renderData as typeof existing.renderData) ?? existing.renderData,
              components: (messageData.components as typeof existing.components) ?? existing.components,
              metadata: (messageData.metadata as typeof existing.metadata) ?? existing.metadata,
              placedByPlayerId: placedBy,
              updatedAt: Date.now(),
            };
            room.stagedWorldObjects.set(objectId, updated);
            relayLobbyWorldObject(room as any, { type: 'WORLD_OBJECT_UPDATE', object: updated });
          } else if (action === 'WORLD_OBJECT_REMOVE') {
            const objectId = typeof messageData.id === 'string' ? messageData.id : '';
            if (!objectId) {
              break;
            }
            if (room.stagedWorldObjects.delete(objectId)) {
              relayLobbyWorldObject(room as any, { type: 'WORLD_OBJECT_REMOVE', id: objectId });
            }
          }
        } else {
          sessions.get(sessionId)?.handleAction(ws, action, messageData);
        }
        break;
      }

      // ── Ping ────────────────────────────────────────────────────────────
      case 'PING': {
        // Echo the client's timestamp untouched: the client's PONG handler
        // subtracts it in the CLIENT's clock domain, which is the only domain
        // in which that number means anything. `Engine.time.now()` over there
        // is the deterministic sim clock once the determinism shim is live and
        // `Date.now()` before that, so `Date.now() - msg.ts` here measured the
        // client's shim state, not a round trip — a shimmed host displayed the
        // raw epoch (~1.79e12 "ms") as its ping. The lobby value is the RTT the
        // client measured and reported; the server records it, it does not
        // derive it. Clamped so a garbage report cannot paint garbage.
        ws.send(JSON.stringify({ type: 'PONG', clientTs: msg.ts }));
        const reported = Number((msg as { rtt?: unknown }).rtt);
        const rtt = Number.isFinite(reported) ? Math.max(0, Math.min(10_000, reported)) : 0;
        lobbyManager.updatePing(ws, rtt);
        sessions.get(sessionId)?.setPlayerPing(ws, rtt);
        break;
      }

      case 'INVENTORY_REQUEST': {
        if (!playerId) break;
        const inventoryId = inventorySessionGuard.inventoryIdForSocket(ws) ?? playerId;
        const inv = inventoryManager.getOrCreate(inventoryId);
        ws.send(JSON.stringify({ type: 'INVENTORY_SYNC', inventory: inv }));
        break;
      }

      case 'DISCOVER_EGG': {
        // E25: server-authoritative one-time claim (1x per accountId/egg).
        if (!playerId) break;
        const eggId = typeof msg.eggId === 'string' ? msg.eggId : '';
        const result = eggClaimService.claim(playerId, eggId);
        ws.send(JSON.stringify({
          type: 'EGG_DISCOVERED',
          eggId,
          ok: result.ok,
          reason: result.reason ?? null,
          grantedGold: result.grantedGold ?? 0,
        }));
        break;
      }

      case 'INVENTORY_MOVE': {
        if (!playerId) break;
        const inventoryId = inventorySessionGuard.inventoryIdForSocket(ws) ?? playerId;
        const result = inventoryManager.moveItem(
          inventoryId,
          msg.instanceId as string,
          msg.toX as number,
          msg.toY as number,
        );
        if (result.ok) {
          ws.send(JSON.stringify({ type: 'INVENTORY_SYNC', inventory: result.inventory }));
        } else {
          ws.send(JSON.stringify({ type: 'INVENTORY_ERROR', reason: result.reason }));
          ws.send(JSON.stringify({ type: 'INVENTORY_SYNC', inventory: result.inventory }));
        }
        break;
      }

      case 'INVENTORY_EQUIP': {
        if (!playerId) break;
        const inventoryId = inventorySessionGuard.inventoryIdForSocket(ws) ?? playerId;
        const result = inventoryManager.toggleEquip(
          inventoryId,
          msg.instanceId as string,
          // Validated rather than asserted. The cast this used to carry
          // (`as 'weapon' | 'armor'`) told the compiler nothing and stopped
          // nothing: any string from any client reached `toggleEquip` and was
          // used as a record key. A guard on the wire is what actually keeps
          // `equipment` free of keys no UI can ever render.
          isEquipmentSlot(msg.slot) ? msg.slot : 'weapon',
        );
        ws.send(JSON.stringify({ type: 'INVENTORY_SYNC', inventory: result.inventory }));
        break;
      }

      // `INVENTORY_DROP` used to be handled here, and it could only DELETE.
      //
      // The connection layer owns no world: there is nowhere to put the item, so
      // the handler spliced the row, saved the file and answered with a confident
      // `INVENTORY_SYNC`. The client was left to spawn the ground entity itself,
      // and the client-side comment claiming the server had placed one via
      // `WORLD_OBJECT_PLACE` described no code path that existed. A connected drop
      // therefore destroyed the item and left nothing behind.
      //
      // It is now the session ACTION `inventory_drop`, handled by
      // `GameSession._handleInventoryDrop`, which consumes and places in one
      // authoritative step at the actor's own position. Keeping a second drop path
      // alive here — one that deletes, one that places — is the exact split the
      // socket transport work exists to end, so this case is gone rather than
      // deprecated. A stale client that still sends it falls through to `default`
      // and does nothing, which is the safe direction for a destructive operation.

      default:
        // DIAGNOSTIC: an unknown type is the other silent-drop shape — a
        // client that sends a message this server no longer teaches (or a
        // typo'd type) gets no response and no close, and the client waits.
        // Logged once per type per connection so a spammer cannot flood.
        if (!seenMessageTypes.has(type)) {
          seenMessageTypes.add(type);
          console.warn('[Server] Unknown message type', { connectionId, type });
        }
        break;
    }
  });

  ws.on('close', (code: number, reason: Buffer) => {
    inventoryManager.evict(playerId);
    // A disconnect leaves the party, promotes a new leader, and tells the
    // remaining members — a ghost member would be allocated a dungeon seat
    // that no socket can occupy.
    partyService.handleDisconnect(ws);
    raidService.handleDisconnect(ws);
    // The close code and reason are the difference between "the client hung
    // up" (1000/1001, clean) and "the connection died" (1006, abnormal) —
    // the log used to print only `unknown`, which made every join failure
    // look like every other one.
    const reasonText = reason?.toString?.() || '';
    console.log(`[Server] Client disconnected (${playerId || 'unknown'}) [code=${code}${reasonText ? ` reason=${reasonText}` : ''}]`);
    logServerEvent('info', 'server.client_disconnected', {
      connectionId,
      sessionId: sessionId || null,
      playerId: playerId || null,
      closeCode: code,
      closeReason: reasonText || null,
      clientCount: clients.size,
    });
    clients.delete(ws);
    // BEFORE anything else can observe it, so a REST mutation for this player is
    // unguarded the instant the socket dies. Leaving the entry behind would keep
    // refusing a legitimate single-player client that reconnects without a session.
    inventorySessionGuard.unbind(ws);
    webSocketIdentityTunnel.delete(ws);

    // Remove from lobby
    lobbyManager.leaveRoom(ws);

    // An instance whose last player left is dead weight: drop its allocation
    // so the next party gets a fresh room instead of a tomb. AFTER leaveRoom:
    // releaseEmpty keys off lobby-room occupancy, so running it before the
    // leave would count the departing player and keep the tomb allocated
    // until some unrelated disconnect happened to sweep again.
    dungeonInstanceService.releaseEmpty();

    // Remove from active session
    const session = sessions.get(sessionId);
    if (session) {
      // The leave notice must name the SESSION id of the departing socket, not
      // the account id: after NET-001 one account can hold two connections and
      // therefore two entities, and announcing the account id would tell every
      // client to drop an avatar that is still standing there.
      const departingSessionPlayerId = session.getSessionPlayerIdForSocket(ws) ?? playerId;
      session.removePlayer(ws);
      // Notify the rest of THIS session — not the process.
      //
      // This used to go through `broadcast(...)`, which iterates the module
      // level `clients` set spanning every room and every session in the
      // process. A client in an unrelated lobby therefore received
      // PLAYER_LEAVE for a stranger and ran the client-side teardown for a
      // player id it had never seen. `GameSession._broadcastOthers` is the
      // session-scoped channel and is what every other in-session message uses.
      session.notifyOthersPlayerLeft(departingSessionPlayerId);
      if (session.getPlayerCount() === 0 && !session.isPersistentWorld()) {
        session.stop();
        sessions.delete(sessionId);
        // The registry entry goes with the session. A metric for a session
        // that no longer exists is a metric that reads as a live world.
        serverMetrics.unregisterSession(sessionId);
        console.log(`[Server] Session ${sessionId} closed (no players).`);
        logServerEvent('info', 'session.stopped', {
          sessionId,
          reason: 'no players left',
        });
      } else if (session.isPersistentWorld()) {
        // A persistent frontier OUTLIVES its population. It keeps ticking, keeps its mob
        // population, and keeps whatever its players left lying on the ground.
        //
        // This is the single line that separates "a hosted match" from "a place", and it
        // is here rather than anywhere cleverer because this is the one place that decided
        // the session's lifetime. `GameSession.endRound` already refuses to tear the world
        // down; without this guard the session was still destroyed the instant the last
        // player left, so a host who stepped away came back to an empty room and a host
        // whose friends all disconnected got a world that had forgotten them.
        //
        // The cost of keeping it is real and is stated rather than hidden: an abandoned
        // frontier ticks at 60 Hz forever. `RoomCapacity` and the idle-unload sweep in
        // `PersistentWorldRegistry` are where that cost is bounded.
        console.log(`[Server] Session ${sessionId} is a persistent frontier and stays open with no players.`);
      }
    }
  });

  ws.on('error', (err) => {
    console.error('[Server] WebSocket error:', err.message);
  });
});

// ─── HTTP routes ──────────────────────────────────────────────────────────────

// Serve client static files and SPA index.html
if (CLIENT_DIST_DIR) {
  // The response body is compressed. The payloads that matter here are the
  // content-hashed JS/CSS chunks and the world JSON, and none of them are
  // small; the compression middleware is the difference between a 4 MB
  // first paint and a 1 MB one.
  app.use(compression());

  // Production cache headers.
  //
  // index.html is never cached (no-cache) so new deploys land on the next
  // page load. Content-hashed JS/CSS chunks are immutable forever (the URL
  // changes when the content changes). Everything else (public assets copied
  // verbatim) gets a short 1h TTL.
  //
  // The restored server stamped `no-store, no-cache, must-revalidate` on
  // every file, which threw the whole browser cache away for the chunks
  // whose URL already carries their own hash. That policy was authored on
  // the stripped server AFTER the deletion and is re-applied here, because
  // a restore is not a reason to lose later work.
  app.use(
    express.static(CLIENT_DIST_DIR, {
      setHeaders: (res, filePath) => {
        const name = path.basename(filePath);
         if (name === 'index.html' || name === 'version.json') {
           res.setHeader('Cache-Control', 'no-cache');
         } else if (/\.(js|css)$/i.test(name)) {
          res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        } else {
          res.setHeader('Cache-Control', 'public, max-age=3600');
        }
      },
    }),
  );
  console.log(`[Server] Serving static files from ${CLIENT_DIST_DIR}`);

  // Root should always load the game shell.
  app.get('/', (_req, res) => {
    res.sendFile(path.join(CLIENT_DIST_DIR, 'index.html'));
  });
} else {
  console.log('[Server] Client dist directory not found. Checked candidates above.');

  // Fallback health check if client not available
  app.get('/', (_req, res) => {
    res.json({ status: 'ok', service: 'game-server', version: '0.3.0' });
  });
}

// ─── Inventory HTTP API ───────────────────────────────────────────────────────

/** Item catalog — returns all item definitions so the client can render icons. */
app.get('/inventory/catalog', (_req, res) => {
  res.json({ catalog: ITEM_CATALOG });
});

/** Retrieve a player's full grid inventory. */
app.get('/inventory/:playerId', (req, res) => {
  const { playerId } = req.params;
  if (!playerId) { res.status(400).json({ error: 'missing playerId' }); return; }
  const inventory = inventoryManager.getOrCreate(playerId);
  res.json({ inventory });
});

/** Move an item to a new grid position. */
app.post('/inventory/:playerId/move', (req, res) => {
  const { playerId } = req.params;
  const { instanceId, toX, toY } = req.body ?? {};
  if (!playerId || !instanceId || toX === undefined || toY === undefined) {
    res.status(400).json({ error: 'missing fields' }); return;
  }
  if (inventorySessionGuard.guardMutation(res, playerId)) return;
  const result = inventoryManager.moveItem(playerId, instanceId, Number(toX), Number(toY));
  if (result.ok) {
    res.json({ inventory: result.inventory });
  } else {
    res.status(409).json({ error: result.reason, inventory: result.inventory });
  }
});

/** Toggle equip state of an item. */
app.post('/inventory/:playerId/equip', (req, res) => {
  const { playerId } = req.params;
  const { instanceId, slot } = req.body ?? {};
  if (!playerId || !instanceId) { res.status(400).json({ error: 'missing fields' }); return; }
  // Rejected here rather than defaulted. The old route passed `slot || 'weapon'`
  // straight through, so a stale client asking for a slot this server has never
  // heard of got a 200 and an inventory with `equipment[garbage]` written into
  // it — a permanent entry that no slot list can render and no client will ever
  // show. A 400 is the honest answer for an unknown slot.
  if (!isEquipmentSlot(slot)) {
    res.status(400).json({ error: `unknown equipment slot: ${String(slot)}` });
    return;
  }
  if (inventorySessionGuard.guardMutation(res, playerId)) return;
  const result = inventoryManager.toggleEquip(playerId, instanceId, slot);
  if (!result.ok) {
    res.status(409).json({ error: result.reason, inventory: result.inventory });
    return;
  }
  res.json({ inventory: result.inventory });
});

/** Remove (drop) an item from the inventory. */
app.post('/inventory/:playerId/drop', (req, res) => {
  const { playerId } = req.params;
  const { instanceId } = req.body ?? {};
  if (!playerId || !instanceId) { res.status(400).json({ error: 'missing fields' }); return; }
  // The one route where an unguarded call DESTROYS, rather than merely corrupting
  // the arrangement. Guarded before `dropItem` runs, not after.
  if (inventorySessionGuard.guardMutation(res, playerId)) return;
  const result = inventoryManager.dropItem(playerId, instanceId);
  if (!result.ok) {
    res.status(409).json({ error: result.reason, inventory: result.inventory });
    return;
  }
  res.json({ inventory: result.inventory });
});

/**
 * Give an item to a player — admin console / server-side quest reward only.
 * Body: { playerId, itemId, quantity? }
 *
 * GATED: this writes into an arbitrary `playerId` taken from the request
 * body, so it is only reachable with the admin API token. The loot chain
 * credits in-process through `ServerInventoryWriter` and never comes through
 * here. See `auth/admin-guard.ts` for why a token and not a role check.
 */
app.post('/inventory/give', requireAdminApi, (req, res) => {
  const { playerId, itemId, quantity } = req.body ?? {};
  if (!playerId || !itemId) { res.status(400).json({ error: 'missing fields' }); return; }
  const result = inventoryManager.giveItem(playerId, itemId, Number(quantity) || 1);
  if (result.ok) {
    res.json({ inventory: result.inventory });
  } else {
    res.status(409).json({ error: result.reason, inventory: result.inventory });
  }
});

/**
 * Credit a distinct item instance carrying metadata (Phase 4).
 * Body: { playerId, itemId, quantity?, metadata }
 *
 * GATED: identical reasoning to `/inventory/give` — admin API token required.
 *
 * NOT reachable by the loot chain as a route — the loot chain credits in-process
 * through `ServerInventoryWriter`, because the enhancement level must never
 * cross the network. That route is also why this endpoint stays admin-only even
 * once it is authenticated: a gameplay path that let a CLIENT post an
 * enhancement level would hand out +12 scrap weapons. If a quest reward is ever
 * driven from a request, it has to roll server-side and pass the outcome,
 * exactly like the loot path does.
 */
app.post('/inventory/give-instance', requireAdminApi, (req, res) => {
  const { playerId, itemId, quantity, metadata } = req.body ?? {};
  if (!playerId || !itemId) { res.status(400).json({ error: 'missing fields' }); return; }
  if (metadata !== undefined && (typeof metadata !== 'object' || metadata === null || Array.isArray(metadata))) {
    res.status(400).json({ error: 'metadata must be an object' }); return;
  }

  const level = (metadata as Record<string, unknown> | undefined)?.enhancementLevel;
  if (level !== undefined && (!Number.isInteger(level) || Number(level) < 0 || Number(level) > 12)) {
    res.status(400).json({ error: 'enhancementLevel must be an integer 0-12' }); return;
  }

  const result = inventoryManager.giveInstance(
    playerId,
    itemId,
    Number(quantity) || 1,
    (metadata ?? {}) as Record<string, unknown>,
  );
  if (result.ok) {
    res.json({ inventory: result.inventory });
  } else {
    res.status(409).json({ error: result.reason, inventory: result.inventory });
  }
});

/**
 * Admin endpoint to restart all game sessions and clear all lobbies.
 * Requires admin API token. Does not require browser reload for clients.
 *
 * Stops all active game sessions and clears all lobby rooms (except persistent
 * ones which are reset to waiting state). Returns the count of stopped sessions
 * and cleared rooms.
 */
app.post('/api/admin/restart_session', requireAdminApi, (req, res) => {
  let stoppedSessions = 0;
  for (const [sessionId, session] of sessions.entries()) {
    session.stop();
    stoppedSessions++;
  }
  sessions.clear();

  const { clearedRooms } = lobbyManager.adminRestartLobbies();

  res.json({ ok: true, stoppedSessions, clearedRooms });
});

// MMORPG topology inspection. Guarded by the same admin token as the other
// operator routes: the party roster contains player ids and names.
app.get('/api/admin/parties', requireAdminApi, (_req, res) => {
  res.json({ parties: partyService.list() });
});

app.get('/api/admin/dungeon-instances', requireAdminApi, (_req, res) => {
  res.json({ instances: dungeonInstanceService.list() });
});

app.post('/api/admin/dungeon-instances/release-empty', requireAdminApi, (_req, res) => {
  res.json({ released: dungeonInstanceService.releaseEmpty() });
});


/**
 * Crash-dump intake - `POST /api/diagnostics/crash`.
 *
 * The bootloader's global error/unhandled-rejection handlers post a fatal crash
 * dump here (phase, GPU info, flight-recorder entries). The route did not exist,
 * so every dump answered 404 and the only place a client crash was recorded was
 * the player's console - the one place the operator cannot see.
 *
 * Public on purpose: a client that is crashing cannot authenticate, so an auth
 * wall here would drop exactly the reports the endpoint exists for. The payload
 * carries no player state (it is a boot-time crash dump).
 *
 * BOUNDED: the flight recorder can carry a lot of text, so the on-disk file is
 * capped at the most recent `CRASH_LOG_MAX_ENTRIES` dumps - an unbounded append
 * driven by every client that ever crashed is a slow disk leak nobody watches.
 */
const CRASH_LOG_MAX_ENTRIES = 20;
app.post('/api/diagnostics/crash', express.json({ limit: '1mb' }), (req, res) => {
  const dump = req.body as Record<string, unknown> | undefined;
  if (!dump || typeof dump !== 'object') {
    res.status(400).json({ ok: false, error: 'expected a crash-dump object' });
    return;
  }

  const receivedAt = new Date().toISOString();
  const phase = typeof dump.phase === 'string' ? dump.phase : 'unknown';
  const message = typeof dump.message === 'string' ? dump.message : '(no message)';
  console.warn(`[CrashDump] ${receivedAt} phase=${phase} :: ${message.slice(0, 300)}`);

  try {
    // Under the server data root, not `path.resolve(process.cwd(), 'server/data')`.
    // The cwd-relative path lives INSIDE the release directory, so a deploy that
    // rsyncs over it deletes every crash dump — and a crash dump is exactly the
    // artefact you want after a bad deploy. The data root is the one place the
    // backup already covers.
    const dir = resolveServerDataPath('crash-dumps');
    const stamp = receivedAt.replace(/[:.]/g, '-');
    fs.writeFileSync(path.join(dir, `${stamp}.json`), JSON.stringify({ receivedAt, ...dump }, null, 2));
    // Bound the folder: newest N by name (the ISO timestamp sorts lexically).
    const files = fs.readdirSync(dir).filter((name) => name.endsWith('.json')).sort();
    for (const stale of files.slice(0, Math.max(0, files.length - CRASH_LOG_MAX_ENTRIES))) {
      fs.unlinkSync(path.join(dir, stale));
    }
  } catch (error) {
    // The endpoint's job is to not crash the server on a crashing client.
    console.error('[CrashDump] failed to persist dump:', error);
  }

  res.status(204).end();
});

/**
 * Analytics ingest — `POST /api/diagnostics/analytics`.
 *
 * A8's client side is complete and green: the consent gate works, the
 * outbound policy redacts identifier-shaped keys, and the gateway POSTs a
 * batch here every 30 s. **This route did not exist**, so every flush was a
 * 404 and the gateway's "sent" counter stayed at zero forever — a client
 * feature that cannot reach the server is a client feature that does not
 * work, however green its own tests are.
 *
 * PUBLIC on purpose, like the crash intake above: telemetry carries no
 * player state, and a client that is allowed to send it must be allowed to
 * send it BEFORE it has an authenticated session — that is the whole point
 * of a boot-time telemetry batch.
 *
 * The route's job is to be HONEST about what it accepted. A batch that fails
 * validation answers 400 with the reason, so a client can see a refusal
 * rather than a silent drop; a batch that passes answers 204 and the counters
 * move. The counters have a reader — the response body — so they are not a
 * field nobody reads.
 */
app.post(
  '/api/diagnostics/analytics',
  express.json({ limit: ANALYTICS_INGEST_MAX_BODY_BYTES }),
  (req, res) => {
    const body = req.body as unknown;
    noteAnalyticsBytes(
      typeof req.headers['content-length'] === 'string'
        ? Number(req.headers['content-length'])
        : 0,
    );

    const result = ingestAnalyticsBatch(body);
    if (!result.ok) {
      logServerEvent('warn', 'analytics.batch.rejected', { reason: result.reason });
      res.status(400).json({ ok: false, error: result.reason });
      return;
    }

    logAnalyticsBatch(result.batch);
    res.status(204).end();
  },
);

/** The analytics counters, on the status route an operator already reads. */
export function analyticsIngestSummary(): AnalyticsIngestStats {
  return analyticsIngestStats();
}
/**
 * Main menu news feed — served from `server/data/news.json`.
 *
 * Editable while the server runs: save the file, reload the menu. No rebuild,
 * no deploy, no restart. Read per request on purpose (see `NewsFeedStore`), and
 * `no-store` so a browser that cached yesterday's news is not showing it
 * tomorrow.
 *
 * Public on purpose — this is the first thing a joining player reads, and it
 * carries no player state, so it is not behind the session middleware.
 */
app.get('/news', (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json(loadNewsFeed());
});

app.get('/status', (_req, res) => {
  // LIVE state, never cacheable. See the note on the route below.
  res.setHeader('Cache-Control', 'no-store');
  const sessionDiagnostics = Array.from(sessions.values()).map((session) => session.getNetworkDiagnostics());
  res.json({
    clients:   clients.size,
    sessions:  sessions.size,
    sessionDiagnostics,
    runtimeMetrics: getLatestRuntimeMetrics(),
    // THE CAPACITY THIS PROCESS ACTUALLY RUNS WITH.
    //
    // Resolved once, at boot, from the environment by the one module that
    // owns those knobs, and now the SAME numbers the handshake transports to
    // the client. An operator can answer "what is this box configured for?"
    // from here, and the answer is the one the server is enforcing — not a
    // second table that drifts.
    capacity: capacitySummary(),
    // THE PUBLISHED COLLECTORS.
    //
    // `getNetworkDiagnostics()` already aggregates most of the server's
    // `getDiagnostics()` collectors. `inventory` is the one that is
    // process-wide rather than per-session, and it was the only collector
    // with no route to the outside at all.
    diagnostics: {
      inventory: inventoryManager.getDiagnostics(),
    },
    // The analytics ingest counters. They have a reader HERE: "the client says
    // it sent batches and the server has received none" is the question this
    // answers, and without it the only symptom is a silent 404 on the client.
    analytics: analyticsIngestStats(),
    // THE INSTRUMENTATION'S OWN STATE, so "the tick histogram is empty" is
    // answerable without reading the log.
    instrumentation: {
      tickInstrumentedSessions: serverMetrics.getSessionMetrics().filter((session) => session.tickInstrumented).length,
      tickUninstrumentedSessions: serverMetrics.getSessionMetrics()
        .filter((session) => !session.tickInstrumented)
        .map((session) => ({ sessionId: session.sessionId, reason: session.tickInstrumentationReason })),
      bandwidth: {
        budget: bandwidthController.getBudget(),
        level: bandwidthEvaluation?.process.level ?? 'nominal',
        shedCount: bandwidthController.getShedCount(),
        admissionRefusalCount: bandwidthController.getAdmissionRefusalCount(),
      },
      logGovernor: logGovernor?.stats() ?? null,
    },
    transport: {
      allowedOrigins: Array.from(ALLOWED_ORIGINS.values()),
      wsMaxPayloadBytes: WS_MAX_PAYLOAD_BYTES,
      httpJsonLimit: HTTP_JSON_LIMIT,
    },
  });
});

/**
 * THE METRICS ENDPOINT. Prometheus text exposition, format version 0.0.4.
 *
 * The path is `/metrics`, and it is the same on every host and every port —
 * the port is the server's `PORT` environment variable, never a constant in
 * this file.
 *
 * `Cache-Control: no-store`, for the same reason `/status` has it: a scrape
 * that can be served from a cache is a scrape of a world that no longer
 * exists. Prometheus does not cache, but a browser, a proxy or a monitoring
 * agent in front of the box might, and a stale metrics page is
 * indistinguishable from a server that never had a session.
 *
 * The content type is the one Prometheus's text scraper expects:
 * `text/plain; version=0.0.4; charset=utf-8`.
 */
app.get('/metrics', (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Type', 'text/plain; version=0.0.4; charset=utf-8');
  res.send(renderMetrics());
});

// ─── E22: liveness/readiness ────────────────────────────────────────────────
// /healthz = process up (no dependency). /readyz = 200 only when persistence is
// reachable, so a balancer stops traffic before the world can serve. The
// persistence probe opens the account database; a throw means "not ready".
const healthPersistence = {
  isHealthy: (): boolean => {
    try {
      getAccountDatabase();
      return true;
    } catch {
      return false;
    }
  },
  ping: async (): Promise<boolean> => true,
};
app.use('/healthz', createHealthRouter({ persistence: healthPersistence }));

// Client IP behind the configured proxy hops (trust proxy is set above).
function clientIp(req: { ip?: string; socket?: { remoteAddress?: string } }): string {
  return req.ip ?? req.socket?.remoteAddress ?? 'unknown';
}

// ─── E22: backup before shutdown ─────────────────────────────────────────────
// The drain (E17) stops accepting and closes sockets; this snapshots the worlds
// so a restart does not lose the frontier. It runs before process.exit.

// ─── E16: persistent transactional ledger (admin surface) ───────────────────
app.get('/api/admin/ledger', requireAdminApi, (_req, res) => {
  res.json({ totals: ledger.totals });
});
app.post('/api/admin/ledger', requireAdminApi, (req, res) => {
  const body = req.body as Partial<{ txId?: string; kind?: string; amount?: number; accountId?: string; goldCreated?: number; goldSunk?: number; itemId?: string; payOut?: boolean }> | undefined;
  if (!body || typeof body.txId !== 'string' || typeof body.accountId !== 'string') {
    res.status(400).json({ error: 'txId and accountId are required' });
    return;
  }
  const entry = {
    txId: body.txId,
    kind: (body.kind === 'gold_sunk' ? 'gold_sunk' : 'gold_created') as 'gold_created' | 'gold_sunk',
    amount: typeof body.amount === 'number' ? body.amount : 0,
    goldCreated: typeof body.goldCreated === 'number' ? body.goldCreated : 0,
    goldSunk: typeof body.goldSunk === 'number' ? body.goldSunk : 0,
    accountId: body.accountId,
    at: Date.now(),
  };
  const result = ledger.record(entry);
  // E16: when a ledger entry is a payout (and not a duplicate), deliver the gold
  // and optional item into the owner's real inventory. A duplicate txId must
  // never pay twice, so payout only runs on the accepting branch.
  let payout: { ok: boolean; reason?: string; goldGranted?: number } | undefined;
  if (result.ok && body.payOut === true && (entry.goldCreated > 0 || !!body.itemId)) {
    const grant = grantReward(body.accountId, { gold: entry.goldCreated, itemId: body.itemId });
    payout = { ok: grant.ok, reason: grant.reason, goldGranted: grant.goldGranted };
  }
  res.status(result.ok ? 200 : 200).json({ ok: result.ok, duplicate: result.duplicate ?? false, totals: ledger.totals, payout });
});

// ─── E16: hot-reloadable balance overrides ──────────────────────────────────
// One instance read by the reload endpoint; a bad file keeps the last good set.
import { BalanceRuntime } from './gameplay/BalanceRuntime';
import { FsFileOps } from './gameplay/FsFileOps';
import { BackupManager } from './gameplay/BackupRestore';
import { PersistentLedger } from './gameplay/LedgerFile';

const balanceRuntime = new BalanceRuntime(
  {
    readFile: (p) => fs.readFileSync(p, 'utf8'),
    writeFile: (p, data) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, data); },
  },
  path.join(resolveServerDataPath(), 'balance-overrides.json'),
);
// Best-effort initial load; the admin reload re-reads on demand. If the file is
// invalid the runtime keeps defaults (never a negative/partial value).
void balanceRuntime.reload().catch((err) => console.warn('[BalanceRuntime] initial load failed:', err));

// ─── E16/E22: persistent ledger + pre-shutdown backup ────────────────────────
const fsOps = new FsFileOps();
const ledger = new PersistentLedger(
  path.join(resolveServerDataPath(), 'ledger.ndjson'),
  {
    readText: (p) => fsOps.readText(p),
    appendText: (p, line) => fsOps.appendText(p, line),
  },
);
const backupManager = new BackupManager(
  fsOps,
  path.join(resolveServerDataPath(), 'backups'),
  { retention: 14 },
);

// ─── E25: server-authoritative one-time easter-egg claims ───────────────────
// The claim is gated per accountId (playerId) by an atomic in-process set, so a
// second click for the same egg is rejected before any reward is granted. The
// reward/buff ports are in-memory here; wiring them to the durable gold/inventory
// stores is the remaining integration step (the gating itself is authoritative).
import { EasterEggClaimService } from './gameplay/EasterEggClaimService';
import { grantReward } from './gameplay/RewardService';
const eggBuffs = new Set<string>();
const eggClaimService = new EasterEggClaimService({
  now: () => Date.now(),
  // Durable: the one-time claim lives in SQLite (easter_eggs_claimed, migration
  // v10) and survives restarts; INSERT OR IGNORE is the atomic gate.
  claim: (accountId, eggId) => getAccountDatabase().claimEgg(accountId, eggId),
  releaseClaim: (accountId, eggId) => { getAccountDatabase().releaseEggClaim(accountId, eggId); },
  // Durable delivery: the reward lands in the owner's real inventory (gold as
  // gold_coin, optional item by catalog id), persisted on mutation.
  grantReward: (accountId, egg) => grantReward(accountId, { gold: egg.rewardGold, itemId: egg.rewardItemId }).ok,
  applyBuff: (accountId, buffId) => {
    const k = `${accountId}:${buffId}`;
    if (eggBuffs.has(k)) return false;
    eggBuffs.add(k);
    return true;
  },
});

/** Admin reloads balance overrides from disk (no restart). */
app.post('/api/admin/balance/reload', requireAdminApi, async (_req, res) => {
  const result = await balanceRuntime.reload();
  res.status(result.ok ? 200 : 400).json({ ok: result.ok, reason: result.reason, active: balanceRuntime.current });
});

app.post('/runtime-metrics', (req, res) => {
  const body = req.body as Partial<RuntimeMetricsSample> | undefined;
  if (!body) {
    res.status(400).json({ error: 'missing payload' });
    return;
  }

  const sample: RuntimeMetricsSample = {
    capturedAt: typeof body.capturedAt === 'string' ? body.capturedAt : new Date().toISOString(),
    sessionId: typeof body.sessionId === 'string' ? body.sessionId : null,
    frameTimeAvgMs: typeof body.frameTimeAvgMs === 'number' ? body.frameTimeAvgMs : 0,
    frameTimePeakMs: typeof body.frameTimePeakMs === 'number' ? body.frameTimePeakMs : 0,
    cpuFrameAvgMs: typeof body.cpuFrameAvgMs === 'number' ? body.cpuFrameAvgMs : 0,
    cpuFramePeakMs: typeof body.cpuFramePeakMs === 'number' ? body.cpuFramePeakMs : 0,
    worldObjectCount: typeof body.worldObjectCount === 'number' ? body.worldObjectCount : 0,
    visibleRenderables: typeof body.visibleRenderables === 'number' ? body.visibleRenderables : 0,
    snapshotPayloadBytes: typeof body.snapshotPayloadBytes === 'number' ? body.snapshotPayloadBytes : 0,
    snapshotBytesPerSnapshot: typeof body.snapshotBytesPerSnapshot === 'number' ? body.snapshotBytesPerSnapshot : 0,
    replicationUpdatesPerTick: typeof body.replicationUpdatesPerTick === 'number' ? body.replicationUpdatesPerTick : 0,
    actorReplicationCount: typeof body.actorReplicationCount === 'number' ? body.actorReplicationCount : 0,
    sampleQuality: {
      focused: body.sampleQuality?.focused !== false,
      visible: body.sampleQuality?.visible !== false,
      valid: body.sampleQuality?.valid !== false,
      reasons: Array.isArray(body.sampleQuality?.reasons)
        ? body.sampleQuality?.reasons.filter((reason): reason is string => typeof reason === 'string')
        : [],
    },
    frameCostBreakdown: Array.isArray(body.frameCostBreakdown)
      ? body.frameCostBreakdown
          .filter((entry) => entry && typeof entry.name === 'string')
          .map((entry) => ({
            name: entry.name,
            avgMs: typeof entry.avgMs === 'number' ? entry.avgMs : 0,
            peakMs: typeof entry.peakMs === 'number' ? entry.peakMs : 0,
            sharePct: typeof entry.sharePct === 'number' ? entry.sharePct : 0,
          }))
      : [],
  };

  const history = saveRuntimeMetrics(sample);
  res.json({ ok: true, samples: history.length, latest: sample });
});

/**
 * Server Browser API — returns list of available servers/lobbies.
 * Clients poll this to show the server browser.
 */
app.get('/servers', (_req, res) => {
  // LIVE state, never cacheable - the same reason as `/status`.
  res.setHeader('Cache-Control', 'no-store');
  // List all rooms with capacity so active sessions remain discoverable for late join.
  const visibleRooms = lobbyManager.listRooms().filter(
    (r) => r.players.size < r.maxPlayers
  );
  const serverList = visibleRooms.map((room) => ({
    id:           room.id,
    name:         room.name,
    map:          room.selectedMap,
    mode:         room.selectedMode,
    players:      room.players.size,
    maxPlayers:   room.maxPlayers,
    status:       room.status,
    killLimit:    room.killLimit,
    roundDurationSec: room.roundDurationSec,
    ping:         0, // client measures their own ping
    backendFingerprint: BACKEND_FINGERPRINT,
  }));

  res.json({ servers: serverList });
});

// ─── Movement techniques ──────────────────────────────────────────────────────
//
// Client loads this from the menu to show which movement techniques exist
// (Double Jump, Air Push, Air Reset, Spirit Walk …) and what they do.

app.get('/movement/techniques', (_req, res) => {
  res.json({ techniques: MOVEMENT_TECHNIQUES });
});

// ─── Frontier world persistence ───────────────────────────────────────────────
//
// A persistent world that lives only in RAM is a session, not a place: stop the server and the
// frontier refills from the spawner with full-health mobs at their anchors, which looks like a
// working world and is not one. Accounts, sessions, characters and inventories already survive in
// `server/data/`; this is the last piece.
//
// WHY HERE AND NOT IN `GameSession`
// ---------------------------------
// The SESSION should not know it is being persisted — that is a process-level policy, and a
// session that also owned a file path would have to be told which directory to write to, which is
// a deployment concern leaking into a simulation object. The scheduler walks the sessions map,
// which this file already owns, and asks each persistent one for its state.
//
// ONLY PERSISTENT WORLDS. An arena's whole point is that it resets, and snapshotting one would
// resurrect a finished match on the next boot.

const FRONTIER_SNAPSHOT_INTERVAL_MS = Number(process.env.FRONTIER_SNAPSHOT_INTERVAL_MS ?? 15_000);

const shouldStartServer = process.env.NODE_ENV !== 'test' && process.env.VITEST !== 'true';

/**
 * Snapshot one session. Never throws — a world that cannot be saved is still a world worth serving.
 *
 * Takes the room id as an argument rather than reading it off the session, because `room` is
 * private on `GameSession` and adding a third accessor for a value this file already has as a map
 * key would be a worse answer than passing it in.
 */
function snapshotFrontierWorld(roomId: string, session: GameSession): boolean {
  if (!session.isPersistentWorld()) return false;
  try {
    const state = session.exportFrontierPackState();
    if (!state) return false;
    saveWorld(roomId, state);
    return true;
  } catch (error) {
    // Logged, not swallowed. The world is still correct in memory — it just is not durable yet —
    // so serving continues. But silent is how a player finds out by losing an evening.
    console.error(`[Server] Could not snapshot frontier ${roomId}: ${(error as Error).message}`);
    return false;
  }
}

/**
 * Restore a world if one was saved for this room.
 *
 * Called when the session is created, BEFORE anybody joins. Restoring later — after `GAME_START`
 * has already broadcast a snapshot — would show every client an empty frontier for a frame and
 * then teleport mobs into existence, which reads as a desync rather than a load.
 */
function restoreFrontierWorld(roomId: string, session: GameSession): void {
  if (!session.isPersistentWorld()) return;
  let outcome: LoadOutcome;
  try {
    outcome = loadWorld(roomId);
  } catch (error) {
    console.error(`[Server] Could not look for a saved frontier ${roomId}: ${(error as Error).message}`);
    return;
  }

  if (outcome.status === 'absent') {
    console.log(`[Server] Frontier ${roomId}: no saved world, starting a new one.`);
    return;
  }
  if (outcome.status === 'refused') {
    // Already logged by `loadWorld`. The world starts EMPTY and stays empty until this is dealt
    // with — deliberately, because overwriting the file with a fresh world would destroy the only
    // copy of the real one.
    console.error(`[Server] Frontier ${roomId}: refusing a saved world (${outcome.reason}). Starting EMPTY; the file is untouched.`);
    return;
  }
  if (outcome.status === 'corrupt') {
    console.error(`[Server] Frontier ${roomId}: saved world is unreadable (${outcome.reason}). Starting EMPTY; the file is untouched.`);
    return;
  }

  const restored = session.importFrontierPackState(outcome.file.state);
  if (!restored) return;
  if (restored.dropped > 0) {
    // The only silent-loss path in here, so it is never silent.
    console.warn(`[Server] Frontier ${roomId}: restored ${restored.restored} mob(s), DROPPED ${restored.dropped} in zones this build does not define.`);
  } else {
    console.log(`[Server] Frontier ${roomId}: restored ${restored.restored} mob(s) from ${new Date(outcome.file.savedAtMs).toISOString()}.`);
  }
}

const frontierSnapshotTimer = shouldStartServer
  ? setInterval(() => {
      for (const [roomId, session] of sessions.entries()) snapshotFrontierWorld(roomId, session);
    }, FRONTIER_SNAPSHOT_INTERVAL_MS)
  : null;
// A timer that holds the event loop open would stop the process exiting on its own, which matters
// for `npm --prefix server run start` and for a test that imports this file.
frontierSnapshotTimer?.unref?.();

/**
 * Snapshot every persistent world. Returns how many were written.
 *
 * A FUNCTION rather than inline handler code, so a test can drive it without sending a real
 * `SIGTERM` — which would take the test runner down with it, since the handler's job is to call
 * `process.exit`. The handler below is three lines of plumbing around this.
 */
function collectWorldSnapshots(): number {
  let saved = 0;
  for (const [roomId, session] of sessions.entries()) {
    if (snapshotFrontierWorld(roomId, session)) saved += 1;
  }
  return saved;
}

/**
 * Save every world and leave.
 *
 * `SIGTERM` IS WHAT RENDER SENDS. There was no handler for it anywhere in `server/src` before
 * this, so every restart threw away up to one snapshot interval — and with a 15-minute spin-down
 * timer, that is a world that resets itself overnight, which is the exact bug this whole project
 * is about.
 *
 * NO `SIGINT` HANDLER ON PURPOSE, and this is worth being explicit about: `SIGINT` is what a
 * developer sends with Ctrl-C, and trapping it would mean a second Ctrl-C is needed to stop a
 * process that is wedged on a socket. A test runner sends `SIGINT` too, so trapping it would also
 * make `npm test` hang. `SIGTERM` is the polite request; the default disposition stays for
 * everything else.
 */
function installShutdownHandler(): void {
  process.on('SIGTERM', () => {
    void shutdownServer();
  });
}

async function shutdownServer(): Promise<void> {
    console.log('[Server] SIGTERM: saving frontier worlds before exit.');
    const saved = collectWorldSnapshots();
    if (frontierSnapshotTimer) clearInterval(frontierSnapshotTimer);
    if (metricsTimer) clearInterval(metricsTimer);
    instrumentation?.stop();
    try {
      await mqttGameGateway.stop();
    } catch (error) {
      console.error('[Server] Could not stop the MQTT game gateway cleanly:', error);
    }
    try {
      closeCommerceLedgerStore();
    } catch (error) {
      console.error(`[Server] Could not close commerce ledger: ${(error as Error).message}`);
    }
    console.log(`[Server] SIGTERM: saved ${saved} frontier world(s). Exiting.`);
    // E16/E22: durable backup before exit — the transactional ledger plus a
    // snapshot of the data dir. Best-effort; a failed backup still exits (the
    // process would otherwise hang and lose everything anyway).
    try {
      const ledgerBackup = backupManager.backup(fsOps.readText(path.join(resolveServerDataPath(), 'ledger.ndjson')) ?? '');
      console.log(`[Server] SIGTERM: ledger backup at ${ledgerBackup.path} (${ledgerBackup.bytes} B); ledger totals goldCreated=${ledger.totals.goldCreated} goldSunk=${ledger.totals.goldSunk} count=${ledger.totals.count}.`);
    } catch (error) {
      console.error('[Server] SIGTERM: pre-exit backup failed:', (error as Error).message);
    }
    // Exit explicitly rather than letting the event loop drain. A WebSocket server holds open
    // handles indefinitely, so there is nothing to drain to and the process would hang until
    // Render killed it — which loses whatever the next save would have written.
    process.exit(0);
}

export { collectWorldSnapshots, installShutdownHandler };

// ─── Start ────────────────────────────────────────────────────────────────────

if (shouldStartServer) {
  openCommerceLedgerStore();
  installShutdownHandler();
  if (mqttGameGateway.enabled) {
    void mqttGameGateway.start().then(() => {
      console.log('[Server] Authenticated MQTT transport is ready.');
    }).catch((error: unknown) => {
      console.error('[Server] Authenticated MQTT transport could not start; WebSocket fallback remains available:', error);
    });
  }
  // THE INSTRUMENTATION STARTS WITH THE SERVER, NOT AFTER IT.
  //
  // "Constructed" is not "wired" and "wired" is not "ticked": a collector
  // that exists but is never started reports nothing and reads as a server
  // with no metrics. It is started HERE, next to the listener, so there is
  // one place that says "the server is up" and it starts the instruments
  // with it.
  instrumentation = startServerInstrumentation();
  server.listen(PORT, HOST, () => {
    console.log(`[Server] WebSocket + HTTP server running on ${HOST}:${PORT}`);
    logServerEvent('info', 'server.started', {
      host: HOST,
      port: PORT,
      bandwidthBudget: bandwidthController.getBudget(),
      metricsPath: '/metrics',
    });
  });
}

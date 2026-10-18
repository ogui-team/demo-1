import express from 'express';
import compression from 'compression';
import { createServer } from 'http';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { WebSocketServer, WebSocket } from 'ws';
import { GameSession } from './core/GameSession';
import type { LobbyRoom } from './sessionContracts';
import type { TropicalHorrorArchetypeId } from '@shared/contracts';
import { getDefaultSpawnPointsForMap } from './sessionContracts';

const PORT = Number(process.env.PORT ?? 8080);
const DEFAULT_MAP = 'map_default';

function newRoom(mapId: string): LobbyRoom {
  return {
    id: crypto.randomUUID(),
    name: 'Aurelia Frontier',
    players: new Map(),
    selectedMap: mapId,
    selectedMode: 'freeplay' as unknown as never,
    status: 'playing' as unknown as never,
    countdown: 0,
    hostId: 'server',
    maxPlayers: 32,
    killLimit: 0,
    roundDurationSec: 0,
    persistent: true,
    spawnPoints: getDefaultSpawnPointsForMap(mapId),
    stagedWorldObjects: new Map(),
    botCount: 0,
  } as unknown as LobbyRoom;
}

const app = express();
app.use(express.json());

// CORS for the webpack dev client on localhost:3000
app.use((_req, res, next) => {
  res.header('Access-Control-Allow-Origin', 'http://localhost:3000');
  res.header('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  res.header('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.header('Access-Control-Allow-Credentials', 'true');
  if (_req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }
  next();
});

app.get('/health', (_req, res) => res.json({ ok: true, map: DEFAULT_MAP }));

const clientDist = path.resolve(__dirname, '../client/dist');
if (fs.existsSync(clientDist)) {
  app.use(compression());

  // Production cache headers.
  //
  // index.html is never cached (no-cache) so new deploys land on the next
  // page load. Content-hashed JS/CSS chunks are immutable forever (the URL
  // changes when the content changes). Everything else (public assets copied
  // verbatim) gets a short 1h TTL — the hybrid decision from Phase 2 of the
  // load plan: hashed JS, short-TTL assets.
  app.use(
    express.static(clientDist, {
      setHeaders: (res, filePath) => {
        const name = path.basename(filePath);
        if (name === 'index.html') {
          res.setHeader('Cache-Control', 'no-cache');
        } else if (/\.(js|css)$/i.test(name)) {
          res.setHeader(
            'Cache-Control',
            'public, max-age=31536000, immutable',
          );
        } else {
          res.setHeader('Cache-Control', 'public, max-age=3600');
        }
      },
    }),
  );

  app.get('*', (_req, res) => {
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(path.join(clientDist, 'index.html'));
  });
}

const httpServer = createServer(app);
const wss = new WebSocketServer({ server: httpServer, path: '/' });

const sessions = new Map<string, GameSession>();

function sessionFor(mapId: string): GameSession {
  let session = sessions.get(mapId);
  if (!session) {
    const room = newRoom(mapId);
    session = new GameSession(room);
    session.start();
    sessions.set(mapId, session);
    console.log(`[server] Created session ${room.id} for map ${mapId}`);
  }
  return session;
}

wss.on('connection', (ws: WebSocket) => {
  const id = `guest_${crypto.randomUUID().replace(/-/g, '')}`;
  const session = sessionFor(DEFAULT_MAP);
  session.addPlayer(ws, id, 'Guest');

  ws.on('message', (raw: string | Buffer) => {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      console.warn('[server] Dropped non-JSON message from', id);
      return;
    }

    const { type } = msg;

    switch (type) {
      case 'PLAYER_JOIN': {
        const playerId = (msg.playerId as string) ?? id;
        const name = (msg.name as string) ?? 'Guest';
        const appearance = msg.appearance as Record<string, unknown> | undefined;
        const archetypeId = msg.archetypeId as string | undefined;
        const characterId = msg.characterId as string | undefined;
        session.addPlayer(ws, playerId, name, appearance, archetypeId as TropicalHorrorArchetypeId | null, undefined, characterId);
        break;
      }

      case 'PLAYER_INPUT': {
        const seq = typeof msg.seq === 'number' ? msg.seq : 0;
        const ts = typeof msg.ts === 'number' ? msg.ts : Date.now();
        const input = msg.input as Record<string, unknown> ?? {};
        session.processInput(ws, seq, ts, input);
        break;
      }

      case 'GAMEPLAY_COMMAND': {
        const command = String(msg.command ?? '');
        const data = msg.data as Record<string, unknown> ?? {};
        session.handleGameplayCommand(ws, command, data);
        break;
      }

      case 'ACTION': {
        const action = String(msg.action ?? '');
        const data = msg.data as Record<string, unknown> ?? {};
        session.handleGameplayCommand(ws, `action:${action}`, data);
        break;
      }

      case 'FULL_SYNC_REQ': {
        session.handleFullSyncRequest?.(ws);
        break;
      }

      case 'HOST_GAME': {
        const mapId = (msg.settings as Record<string, unknown> | undefined)?.map as string ?? DEFAULT_MAP;
        const hostSession = sessionFor(mapId);
        const archetypeId = msg.archetypeId as TropicalHorrorArchetypeId | null;
        hostSession.addPlayer(ws, id, (msg.name as string) ?? 'Guest', msg.appearance as Record<string, unknown> | undefined, archetypeId);
        break;
      }

      default: {
        console.debug('[server] Unhandled message type from', id, ':', type);
      }
    }
  });

  ws.on('error', (error) => {
    console.error('[server] ws error', error);
  });

  ws.on('close', () => {
    session.removePlayer(ws);
  });
});

httpServer.listen(PORT, () => {
  console.log(`[server] Listening on :${PORT} (map ${DEFAULT_MAP})`);
});

process.on('unhandledRejection', (error) => {
  console.error('[server] unhandledRejection', error);
});

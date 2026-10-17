import express from 'express';
import { createServer } from 'http';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { WebSocketServer, WebSocket } from 'ws';
import { GameSession } from './core/GameSession';
import type { LobbyRoom } from './sessionContracts';
import { getDefaultSpawnPointsForMap } from './sessionContracts';

const PORT = Number(process.env.PORT ?? 3000);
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

app.get('/health', (_req, res) => res.json({ ok: true, map: DEFAULT_MAP }));

const clientDist = path.resolve(__dirname, '../client/dist');
if (fs.existsSync(clientDist)) {
  app.use(express.static(clientDist));
  app.get('*', (_req, res) => {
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

  ws.on('message', () => {
    // Message protocol wiring goes here.
  });

  ws.on('error', (error) => {
    console.error('[server] ws error', error);
  });
});

httpServer.listen(PORT, () => {
  console.log(`[server] Listening on :${PORT} (map ${DEFAULT_MAP})`);
});

process.on('unhandledRejection', (error) => {
  console.error('[server] unhandledRejection', error);
});

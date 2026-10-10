export interface DevAutostartActions {
  hideMenu: () => void;
  showMenu: () => void;
  startLocalFreeplay: () => void;
  startEngineShowcase: () => void;
  startScriptedLevel: (levelId: string) => void;
  startLaunchMode: (modeId: 'freeplay' | 'sandbox' | 'horde' | 'aurelia_frontier' | 'drift_bomb' | 'rts', options: {
    mapId: string;
    roundLengthSeconds: number;
    botCount: number;
  }) => void;
  hostMultiplayer: (config: {
    playerName: string;
    roomName: string;
    map: string;
    mode?: 'ffa' | 'horde' | 'drift_bomb';
    killLimit: number;
    roundDurationSec: number;
    maxPlayers: number;
    botCount?: number;
    forceStart: boolean;
  }) => void;
  joinMultiplayer: (config: {
    playerName: string;
    roomId: string | null;
    autoReady: boolean;
  }) => void;
  /**
   * Opens the multiplayer lobby UI before a lobby attempt.
   *
   * Without it `?autostart=host` hides the main menu, calls `hostLobby`, and
   * leaves the client in a grey viewport: the socket opens (or fails) behind a
   * UI that was never made visible. `showServerBrowser` is the ONLY thing that
   * sets `root.style.display = 'flex'`, and the autostart path used to skip it
   * entirely — the manual "Multiplayer" button goes through `openMultiplayer`,
   * which does call it, which is exactly why clicking worked and the URL did
   * not.
   *
   * The preset, when given, pre-fills the host dialog INSTEAD of hosting. The
   * autostart path must not call `hostLobby` itself: that connects the socket
   * behind the server list, creating a room the player never sees, and the
   * "HOST GAME" button they press next creates a second one.
   */
  showMultiplayerLobby: (preset?: {
    roomName?: string;
    map?: string;
    mode?: 'ffa' | 'horde' | 'drift_bomb';
    maxPlayers?: number;
    botCount?: number;
    killLimit?: number;
    roundDurationSec?: number;
  }) => Promise<void>;
  openEditor: () => void;
}

export function runAutostartFromQuery(search: string, actions: DevAutostartActions): void {
  const params = new URLSearchParams(search);
  const autoStartMode = params.get('autostart');
  const autoStartLevelId = params.get('level');
  if (!autoStartMode) return;

  window.setTimeout(() => {
    void dispatchAutostart(autoStartMode, actions, params, autoStartLevelId);
  }, 0);
}

async function dispatchAutostart(
  autoStartMode: string,
  actions: DevAutostartActions,
  params: URLSearchParams,
  autoStartLevelId: string | null,
): Promise<void> {
  actions.hideMenu();
  switch (autoStartMode) {
      case 'freeplay':
      case 'sandbox':
        actions.startLaunchMode('freeplay', {
          mapId: params.get('map') ?? 'default',
          roundLengthSeconds: readNumberParam(params, 'roundLengthSeconds', 600),
          botCount: readNumberParam(params, 'bots', 0),
        });
        break;
      case 'horde':
        actions.startLaunchMode('horde', {
          mapId: params.get('map') ?? 'horde_arena',
          roundLengthSeconds: readNumberParam(params, 'roundLengthSeconds', 600),
          botCount: readNumberParam(params, 'bots', 8),
        });
        break;
      case 'aurelia':
      case 'aurelia_frontier':
        actions.startLaunchMode('aurelia_frontier', {
          mapId: params.get('map') ?? 'aurelia_frontier',
          roundLengthSeconds: 0,
          botCount: 0,
        });
        break;
      case 'driftbomb':
      case 'driftbomb_debug':
        actions.startLaunchMode('drift_bomb', {
          mapId: params.get('map') ?? 'default',
          roundLengthSeconds: readNumberParam(params, 'roundLengthSeconds', 120),
          botCount: readNumberParam(params, 'bots', 0),
        });
        break;
      case 'showcase':
        actions.startEngineShowcase();
        break;
      case 'level':
        if (autoStartLevelId) {
          actions.startScriptedLevel(autoStartLevelId);
          break;
        }
        actions.showMenu();
        break;
      case 'host':
      case 'multiplayer':
        // Phase 3: `map=aurelia_frontier` is what actually starts the sprint's
        // target world, and the frontier is not a `mode` — it is a MAP. The mode
        // stays `ffa` because the frontier has no round structure to win, and
        // `killLimit`/`roundDurationSec` are ignored there.
        //
        // The query params become the host dialog's DEFAULTS, not an immediate
        // `hostLobby` call. Calling `hostLobby` directly connected the socket
        // behind the server list: the room was created on the server, invisible,
        // and pressing "HOST GAME" afterwards created a SECOND room under a
        // name the player had never seen. One click now, one room.
        //
        // AWAITED, not fired and forgotten. `showServerBrowser` lazy-imports the
        // ServerBrowser chunk, so it resolves a tick or more after this switch
        // runs; a dialog built before the chunk lands would write into a DOM
        // that does not exist yet.
        await actions.showMultiplayerLobby({
          roomName: params.get('room') ?? 'Frontier Session',
          map: params.get('map') ?? 'map_default',
          mode: params.get('mode') === 'horde'
            ? 'horde'
            : params.get('mode') === 'drift_bomb'
              ? 'drift_bomb'
              : 'ffa',
          killLimit: readNumberParam(params, 'killLimit', 5),
          roundDurationSec: readNumberParam(params, 'roundDurationSec', 120),
          maxPlayers: readNumberParam(params, 'maxPlayers', 4),
          botCount: readNumberParam(params, 'bots', 4),
        });
        break;
      case 'join':
        await actions.showMultiplayerLobby();
        actions.joinMultiplayer({
          playerName: params.get('player') ?? 'Joiner',
          roomId: params.get('roomId'),
          autoReady: params.get('autoReady') !== '0',
        });
        break;
      case 'editor':
        actions.openEditor();
        break;
      default:
        actions.showMenu();
        break;
  }
}

function readNumberParam(params: URLSearchParams, key: string, fallback: number): number {
  const raw = params.get(key);
  if (!raw) return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : fallback;
}

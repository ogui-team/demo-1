import * as Engine from '@engine/4-runtime/runtime/foundation/EngineRuntimeApi';
import {
  DEFAULT_TROPICAL_HORROR_ARCHETYPE_ID,
  getTropicalHorrorArchetype,
  resolveTropicalHorrorArchetypeId,
  type TropicalHorrorArchetypeId,
} from '../../2-systems/ArchetypeDefinitions';
import { HostedRoomConfig, LobbyPlayer, LobbyState, MultiplayerClient, ServerInfo } from '../../3-network/network/MultiplayerClient';
import { NetworkConnectionResolver } from '../../3-network/network/NetworkConnectionResolver';
import { setContext } from '@engine/1-kernel/core/public-api';
import { isAureliaFrontierMap } from '@shared/contracts';
import { OGUI, OGUI_SHADOW } from '@engine/2-systems/render/ui/OGUITheme';
import { InventoryCharacterView } from './InventoryCharacterView';
import { loadFrontierCharacterProfile } from './AureliaAttributeAllocator';
import { FRONTIER_ARCHETYPES, CHARACTER_GENDER_LABELS, deriveFrontierStats } from '../../2-systems/gameplay/systems/frontier/FrontierContracts';

export interface ServerBrowserConfig {
  httpUrl: string;
  wsUrl: string;
  availableMaps?: string[];
  hostLobby?: (payload: { playerName: string; config: HostedRoomConfig; wsUrl: string; httpUrl: string; backendFingerprint: string }) => void;
  joinLobby?: (payload: { playerName: string; roomId: string | null; wsUrl: string; httpUrl: string; backendFingerprint: string; allowLateJoin: boolean }) => void;
}

type BrowserScreen = 'list' | 'lobby';

export class ServerBrowser {
  private static readonly STORAGE_KEY = 'ps1-engine.serverBrowser.visible';

  /**
   * The one column definition the server list's header and rows share.
   *
   * It was written out twice, as two string literals. The one place it could
   * actually break is where a column is added to one and not the other, and
   * with seven columns the misalignment is a header that stops lining up over
   * its own data rather than anything the compiler would notice.
   */
  private static readonly LIST_GRID = '2fr 1fr 1fr 1fr 1fr 1fr 1fr';
  private root: HTMLDivElement;
  private headerEl: HTMLDivElement;
  private contentEl: HTMLDivElement;
  private statusEl: HTMLDivElement;
  private footerEl: HTMLDivElement;
  private dialogEl: HTMLDivElement;

  private client: MultiplayerClient;
  private config: ServerBrowserConfig;

  private screen: BrowserScreen = 'list';
  private servers: ServerInfo[] = [];
  private selectedServerIndex = 0;
  private lobbyState: LobbyState | null = null;
  private visible = false;
  private refreshTimer: ReturnType<typeof setInterval> | null = null;
  private keyHandler: ((event: KeyboardEvent) => void) | null = null;
  private readyState = false;
  private isHost = false;
  private hostingDialogVisible = false;
  private destroyed = false;
  /** The lobby's paper doll, while its panel is mounted. See _releaseLobbyCharacter. */
  private _lobbyCharacter: InventoryCharacterView | null = null;

  private onCloseCallback: (() => void) | null = null;
  private onGameStartCallback: ((data: { map: string; mode: string; sessionId: string }) => void) | null = null;
  // Held as fields so `destroy()` can `off()` them. The client outlives this
  // component, and `disconnect()` emits 'disconnected' SYNCHRONOUSLY — which
  // the handler below answers by calling `reopenToServerList`, and that arms the
  // 5s refresh interval. An inline arrow cannot be removed, so the interval was
  // re-armed by the very call meant to tear the component down.
  private onConnected: ((data: { playerId: string; roomId: string; hosted?: boolean }) => void) | null = null;
  private onLobbyUpdate: ((lobby: LobbyState) => void) | null = null;
  private onGameStartEvent: ((data: { map: string; mode: string; sessionId: string; late?: boolean }) => void) | null = null;
  private onDisconnected: ((payload: { reason: string }) => void) | null = null;
  private onError: ((data: { message: string; code?: string }) => void) | null = null;
  private mapsProvider: (() => string[]) | null = null;
  private resolvedWsUrl: string;
  private resolvedHttpUrl: string;
  private resolvedBackendFingerprint: string;

  constructor(config: ServerBrowserConfig, client?: MultiplayerClient) {
    this.config = config;
    this.client = client ?? new MultiplayerClient();
    this.resolvedWsUrl = config.wsUrl;
    this.resolvedHttpUrl = config.httpUrl;
    this.resolvedBackendFingerprint = this.buildBackendFingerprint(this.resolvedHttpUrl, this.resolvedWsUrl);

    this.root = document.createElement('div');
    this.headerEl = document.createElement('div');
    this.contentEl = document.createElement('div');
    this.statusEl = document.createElement('div');
    this.footerEl = document.createElement('div');
    this.dialogEl = document.createElement('div');

    this._applyRootStyle();
    this._applyHeaderStyle();
    this._applyContentStyle();
    this._applyStatusStyle();
    this._applyFooterStyle();
    this._applyDialogStyle();

    this.root.appendChild(this.headerEl);
    this.root.appendChild(this.contentEl);
    this.root.appendChild(this.statusEl);
    this.root.appendChild(this.footerEl);
    this.root.appendChild(this.dialogEl);

    this.contentEl.addEventListener('mouseover', (event: MouseEvent) => {
      const row = (event.target as HTMLElement).closest('[data-row-index]') as HTMLElement | null;
      if (!row) return;
      const index = Number(row.dataset.rowIndex);
      if (!Number.isNaN(index)) {
        this.selectedServerIndex = index;
        this._updateSelection();
      }
    });

    this.contentEl.addEventListener('mousedown', (event: MouseEvent) => {
      event.preventDefault();
      const action = (event.target as HTMLElement).closest('[data-action]') as HTMLElement | null;
      if (action) {
        this._handleAction(action.dataset.action ?? '');
        return;
      }

      const row = (event.target as HTMLElement).closest('[data-row-index]') as HTMLElement | null;
      if (!row) return;
      const index = Number(row.dataset.rowIndex);
      if (!Number.isNaN(index)) {
        this.selectedServerIndex = index;
        this._joinSelected();
      }
    });

    // Footer buttons (JOIN / HOST / REFRESH / BACK) live in footerEl, so they
    // need their own delegated handler.
    this.footerEl.addEventListener('mousedown', (event: MouseEvent) => {
      event.preventDefault();
      const action = (event.target as HTMLElement).closest('[data-action]') as HTMLElement | null;
      if (!action) return;
      this._handleAction(action.dataset.action ?? '');
    });

    this.keyHandler = (event: KeyboardEvent) => this._onKey(event);
    window.addEventListener('keydown', this.keyHandler);

    this.client.on('connected', this.onConnected = (data) => {
      this.isHost = !!data.hosted;
      this.lobbyState = this.client.getLastLobbyState() ?? this.lobbyState;
      // A JOIN_ACK MEANS THERE IS A ROOM, so the room view must be on screen.
      //
      // Without this the handler below happily set `screen = 'lobby'` and rendered
      // into a root that was hidden — which is what a hidden lobby looks like from
      // the player's side: the menu, no room, no error. Any path that hides this
      // between `show()` and the ack (the disconnect above, a close click, the
      // character overlay) produced a lobby nobody could see.
      this.reveal();
      this.statusEl.textContent = data.hosted
        ? `Hosting ${data.roomId} as ${data.playerId}`
        : `Connected to ${data.roomId} as ${data.playerId}`;
      this.screen = 'lobby';
      this._renderLobby();
    });
    this.client.on('lobby_update', this.onLobbyUpdate = (lobby) => {
      this.lobbyState = lobby;
      this.readyState = !!lobby.players.find((player) => player.id === this.client.playerId)?.ready;
      // Keep isHost in sync (may change if original host leaves)
      this.isHost = !!lobby.players.find((player) => player.id === this.client.playerId)?.isHost;
      this.statusEl.textContent = this._getLobbyStatusText(lobby);
      if (this.visible && this.screen !== 'lobby') {
        this.screen = 'lobby';
      }
      if (this.screen === 'lobby') this._renderLobby();
    });
    this.client.on('game_start', this.onGameStartEvent = (data) => {
      this.statusEl.textContent = `Match live on ${data.map}`;
      this.hide();
      this.onGameStartCallback?.(data);
    });
    this.client.on('disconnected', this.onDisconnected = (payload) => {
      // A DELIBERATE disconnect is a relaunch in progress, not a session
      // ending: `prepareMultiplayerLobby`/`openMultiplayer` disconnect the
      // previous socket synchronously before the new connect, and
      // `MultiplayerClient.disconnect()` reports that as
      // `disconnected_by_client`. Answering it here (as this handler used to,
      // ignoring the payload) reopened the server list over the launch that
      // was just starting — "I log in, then I have to connect again". This
      // mirrors the guard `SessionLifecycleCoordinator.handleDisconnected`
      // already applies to the same event; the new socket's own outcome
      // decides what the browser shows next.
      if (payload?.reason === 'disconnected_by_client') return;
      // Only return to the list if the browser or a lobby was actually open.
      // A BACKGROUND attempt — the offline frontier fallback's failed
      // reconnect, which never reached a lobby — also emits `disconnected`, and
      // reopening there is the "kicked to the lobby browser" loop: the player
      // is in the offline world, the browser was never shown, and this yanks
      // them out of it every few seconds.
      if (!this.visible && this.lobbyState === null) return;
      void this.reopenToServerList('Disconnected');
    });
    this.client.on('error', this.onError = (data) => {
      this.statusEl.textContent = data.message;
    });

    document.body.appendChild(this.root);
    this.hide();

    // Do not auto-restore visibility on construction; explicit UI actions only.
  }

  onClose(callback: () => void): void {
    this.onCloseCallback = callback;
  }

  onGameStart(callback: (data: { map: string; mode: string; sessionId: string }) => void): void {
    this.onGameStartCallback = callback;
  }

  /** Provide a callback that returns the current list of saved map names. Called lazily when the host dialog opens. */
  setMapsProvider(provider: () => string[]): void {
    this.mapsProvider = provider;
  }

  getClient(): MultiplayerClient {
    return this.client;
  }

  async show(): Promise<void> {
    this.visible = true;
    if (typeof window !== 'undefined' && window.localStorage != null) {
      window.localStorage.setItem(ServerBrowser.STORAGE_KEY, '1');
    }
    setContext('ui');
    this.root.style.display = 'flex';
    this.screen = 'list';
    this._hideHostDialog();
    await this.refreshServers();
    this._startAutoRefresh();
  }

  /**
   * Opens the host dialog pre-filled from a URL, and stops there.
   *
   * The autostart path used to call `hostLobby` directly, which connects the
   * socket and leaves the browser on the server list — the room exists on the
   * server but nothing on screen ever shows it. Worse, when the player then
   * pressed "HOST GAME" they hosted a SECOND room, because the first was
   * already live under a name they never saw.
   *
   * So the query params choose the DEFAULTS and the player still presses the
   * button. One click, one room, and the frontier map is visible and editable
   * rather than buried in a URL.
   *
   * The map is applied through `selectMap` (the dialog's own path) rather than
   * by writing the hidden input directly, so the visible map row and the
   * preview update too. A preset that filled the input alone would look like
   * the wrong map was selected.
   */
  async showHostDialogPreset(preset: {
    roomName?: string;
    map?: string;
    mode?: 'ffa' | 'horde' | 'drift_bomb' | 'rts' | 'aurelia_frontier';
    maxPlayers?: number;
    botCount?: number;
    killLimit?: number;
    roundDurationSec?: number;
  }): Promise<void> {
    this._showHostDialog();

    const read = (field: string): (HTMLInputElement | HTMLSelectElement | null) =>
      this.dialogEl.querySelector<HTMLInputElement | HTMLSelectElement>(`[data-host-field="${field}"]`);
    const setValue = (field: string, value: string | number | undefined): void => {
      if (value === undefined) return;
      const el = read(field);
      if (el) el.value = String(value);
    };

    setValue('name', preset.roomName);
    setValue('mode', preset.mode);
    setValue('maxPlayers', preset.maxPlayers);
    setValue('botCount', preset.botCount);
    setValue('killLimit', preset.killLimit);
    setValue('roundDurationSec', preset.roundDurationSec);

    if (preset.map) {
      // The map list is rendered from `mapsProvider()`, so the row index is
      // resolved against the same array the dialog used to build its rows.
      const maps = (() => {
        const provided = this.mapsProvider ? this.mapsProvider() : [];
        const fallback = this.config.availableMaps ?? [];
        const combined = [...new Set([...provided, ...fallback])];
        return combined.length > 0 ? combined : ['map_default', 'forest_arena'];
      })();
      const index = maps.indexOf(preset.map);
      if (index >= 0) {
        const row = this.dialogEl.querySelector<HTMLElement>(`[data-map-index="${index}"]`);
        if (row) {
          // Reuse the dialog's own mousedown handler so exactly one code path
          // owns "the selected map changed".
          row.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
        }
      } else {
        console.warn(
          `[ServerBrowser] Preset map "${preset.map}" is not in the host dialog's map list`,
          maps,
        );
      }
    }

    // When the preset map is the Aurelia Frontier, the room mode must be
    // `aurelia_frontier` so the lobby displays "MODE AURELIA" and the launched
    // game is open‑world rather than an arena round.  The mousedown dispatch
    // above may not reach `selectMap` (no [ServerBrowser] log appeared in
    // user testing), so we set the mode here as a safety net.
    if (preset.map && isAureliaFrontierMap(preset.map)) {
      setValue('mode', 'aurelia_frontier');
    }
    read('mode')?.dispatchEvent(new Event('change'));

    this.statusEl.textContent = 'Review the room settings, then press START SERVER';
  }

  /**
   * Join or host the shared persistent frontier, skipping the server list.
   *
   * Used by the hub character-select flow ("ENTER AURELIA HUB") so the player
   * goes straight into the shared world instead of landing on the room list.
   * `roomId: null` tells `MultiplayerRuntimeCoordinator.playOnline` to either
   * late-join the existing shared room or host it when none exists yet — the
   * whole point of a persistent hub is that it outlives its population.
   */
  onPlayOnline(payload: {
    playerName: string;
    wsUrl: string;
    httpUrl: string;
    backendFingerprint: string;
  }): void {
    if (this.config.joinLobby) {
      this.config.joinLobby({
        playerName: payload.playerName,
        roomId: null,
        wsUrl: payload.wsUrl,
        httpUrl: payload.httpUrl,
        backendFingerprint: payload.backendFingerprint,
        allowLateJoin: true,
      });
      return;
    }
    this.client.joinRoom(payload.wsUrl, payload.playerName, undefined, true);
  }

  /**
   * Make this visible WITHOUT the side effects of `show()`.
   *
   * `show()` also refreshes the server list and arms the auto-refresh interval, which
   * is right when the player asked for the browser and wrong from an event handler:
   * `connected` fires because a room exists, and the room view is what is needed, not
   * another fetch. It also re-renders the LIST, which is the race this class of fix
   * exists to end.
   *
   * So this only makes the root visible and marks the state consistent. `visible` is
   * set because `lobby_update` and the ack handler both branch on it, and leaving it
   * false while the root is on screen produces a component that looks open and behaves
   * closed.
   */
  /**
   * Stop and dispose the lobby's paper doll, if one is running.
   *
   * Called from `_renderLobby` before it rebuilds the panel and from `destroy()`.
   * NOT optional: an offscreen `WebGLRenderer` left running behind a hidden panel
   * keeps its own animation frame alive and costs a frame per tick for as long as the
   * tab lives, and the lobby re-renders on every `lobby_update`.
   */
  private _releaseLobbyCharacter(): void {
    if (this._lobbyCharacter === null) return;
    this._lobbyCharacter.stop();
    this._lobbyCharacter.dispose();
    this._lobbyCharacter = null;
  }

  private reveal(): void {
    if (this.visible) return;
    this.visible = true;
    if (typeof window !== 'undefined' && window.localStorage != null) {
      window.localStorage.setItem(ServerBrowser.STORAGE_KEY, '1');
    }
    setContext('ui');
    this.root.style.display = 'flex';
  }

  hide(): void {
    this.visible = false;
    if (typeof window !== 'undefined' && window.localStorage != null) {
      window.localStorage.setItem(ServerBrowser.STORAGE_KEY, '0');
    }
    setContext(Engine.getAuthoritativeInputContext());
    this.root.style.display = 'none';
    this._hideHostDialog();
    this._stopAutoRefresh();
  }

  async reopenToServerList(status = 'Disconnected', refresh = true): Promise<void> {
    this.visible = true;
    if (typeof window !== 'undefined' && window.localStorage != null) {
      window.localStorage.setItem(ServerBrowser.STORAGE_KEY, '1');
    }
    setContext('ui');
    this.root.style.display = 'flex';
    this.screen = 'list';
    this._hideHostDialog();
    this.statusEl.textContent = status;
    this._renderServerList();
    this._startAutoRefresh();
    if (refresh) {
      await this.refreshServers();
    }
  }

  async refreshServers(): Promise<void> {
    if (this.destroyed) return;
    this.statusEl.textContent = 'Refreshing…';
    setContext('ui');

    // Keep refresh/join/host on the same resolved target so the list and join
    // action always point at the identical backend instance.
    const { httpUrl, wsUrl } = this.resolveConnectionTargets();
    this.resolvedHttpUrl = httpUrl;
    this.resolvedWsUrl = wsUrl;
    this.resolvedBackendFingerprint = this.buildBackendFingerprint(httpUrl, wsUrl);

    let servers = await this.client.fetchServers(httpUrl);
    if (this.destroyed) return;
    servers = servers.filter((server) => server.id !== 'auto');

    this.servers = servers;
    this.selectedServerIndex = Math.min(this.selectedServerIndex, Math.max(0, this.servers.length - 1));

    // THE `await` ABOVE IS A RACE, AND THIS IS THE FIX.
    //
    // `openMultiplayer` disconnects before showing, and `disconnect()` emits
    // `disconnected` SYNCHRONOUSLY, which lands in `reopenToServerList` → this
    // method. So a refresh is normally in flight when the player's `JOIN_ACK`
    // arrives and `onConnected` switches the screen to `'lobby'`. Without the
    // guard below, the fetch resolves afterwards and paints the SERVER LIST over a
    // lobby the player is already in — which reads as "hosting bounced me back to
    // the lobby screen but not the actual lobby", and looks like a missing UI
    // rather than a lost race.
    //
    // Re-rendering the lobby instead of the list is deliberate: being in a room is
    // the stronger claim, and the list is a view of a state that has moved on.
    if (this.screen === 'lobby') {
      this._renderLobby();
      return;
    }
    if (this.screen !== 'list') return;

    this._renderServerList();
    this.statusEl.textContent = `${this.servers.length} server(s) available`;
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    // Detach BEFORE `disconnect()`. The real client's `disconnect()` emits
    // 'disconnected' synchronously, and that handler calls
    // `reopenToServerList`, which calls `_startAutoRefresh` and arms a fresh
    // 5s interval. Unsubscribing afterwards would leave that interval running
    // forever on a destroyed component, because `_stopAutoRefresh` below has
    // already run by the time the emit is processed.
    if (this.onConnected) this.client.off('connected', this.onConnected);
    if (this.onLobbyUpdate) this.client.off('lobby_update', this.onLobbyUpdate);
    if (this.onGameStartEvent) this.client.off('game_start', this.onGameStartEvent);
    if (this.onDisconnected) this.client.off('disconnected', this.onDisconnected);
    if (this.onError) this.client.off('error', this.onError);
    this.onConnected = null;
    this.onLobbyUpdate = null;
    this.onGameStartEvent = null;
    this.onDisconnected = null;
    this.onError = null;
    this.client.disconnect();
    if (this.keyHandler) window.removeEventListener('keydown', this.keyHandler);
    this._stopAutoRefresh();
    this._releaseLobbyCharacter();
    this.root.remove();
  }

  private _renderServerList(): void {
    this.headerEl.textContent = 'Server browser';
    this.contentEl.textContent = '';

    const tableHeader = document.createElement('div');
    tableHeader.style.cssText = `display:grid;grid-template-columns:${ServerBrowser.LIST_GRID};gap:12px;padding:8px 14px;border-bottom:1px solid ${OGUI.borderDim};color:${OGUI.textSec};font-size:9px;letter-spacing:1.5px;text-transform:uppercase;`;
    // Built as nodes so the header and the rows cannot drift apart: the header
    // is a string of `<span>`s, the rows are a string of `<span>`s, and nothing
    // forces the two to agree on the column set.
    for (const label of ['Server', 'Mode', 'Status', 'Map', 'Players', 'Limit', 'Time']) {
      const cell = document.createElement('span');
      cell.textContent = label;
      tableHeader.appendChild(cell);
    }
    this.contentEl.appendChild(tableHeader);

    if (this.servers.length === 0) {
      const empty = document.createElement('div');
      empty.style.cssText = `padding:16px;color:${OGUI.textDim};text-align:center;`;
      empty.textContent = 'No hosted rooms found';
      this.contentEl.appendChild(empty);
    }

    this.servers.forEach((server, index) => {
      const row = document.createElement('div');
      const selected = index === this.selectedServerIndex;
      row.dataset.rowIndex = String(index);
      const statusLabel = server.status === 'in_game'
        ? 'In progress'
        : server.status === 'countdown'
          ? 'Starting'
          : 'Waiting';
      row.style.cssText = `display:grid;grid-template-columns:${ServerBrowser.LIST_GRID};gap:12px;padding:10px 14px;cursor:pointer;border-left:3px solid ${selected ? OGUI.borderSel : 'transparent'};background:${selected ? OGUI.bgSelected : 'transparent'};color:${selected ? OGUI.textWhite : OGUI.textSec};font-size:11px;font-variant-numeric:tabular-nums;`;
      const cells: Array<[string, 'left' | 'right']> = [
        [server.name, 'left'],
        [server.mode.toUpperCase(), 'left'],
        [statusLabel, 'left'],
        [server.map, 'left'],
        [`${server.players}/${server.maxPlayers}`, 'right'],
        [String(server.killLimit), 'right'],
        [`${Math.round(server.roundDurationSec / 60)}m`, 'right'],
      ];
      for (const [value, align] of cells) {
        const cell = document.createElement('span');
        cell.textContent = value;
        cell.style.textAlign = align;
        cell.style.overflow = 'hidden';
        cell.style.textOverflow = 'ellipsis';
        cell.style.whiteSpace = 'nowrap';
        row.appendChild(cell);
      }
      this.contentEl.appendChild(row);
    });

    this.footerEl.textContent = '';
    this._addButton('join', 'JOIN');
    this._addButton('join_in_progress', 'JOIN IN PROGRESS');
    this._addButton('host', 'HOST GAME');
    this._addButton('refresh', 'REFRESH [R]');
    this._addButton('close', 'BACK [ESC]');
  }

  /**
   * The player's OWN character, as a small panel beside the room.
   *
   * WHY IT IS HERE, and not only in the inventory screen: the character is a server
   * fact — `stageOwnedCharacter` uploads it before the socket opens and
   * `characterStore` freezes it at `HOST_GAME` — and this is the one place in the
   * whole flow where a player can see WHICH character they are about to enter a
   * session with, next to the other players who will meet them there. A screen that
   * says "LOBBY / ROOM lobby_1" and nothing about who you are is the same anonymity a
   * random matchmaking lobby has, in a game whose premise is that your character
   * persists.
   *
   * THE PAPER DOLL IS THE EXISTING ONE. `InventoryCharacterView` renders an offscreen
   * WebGL avatar blitted onto a 2D canvas, and it is deliberately not a full spin — a
   * lobby panel is not a place to inspect an outfit. Reusing it rather than writing a
   * second one means a second WebGL context per lobby, which is a real cost on the
   * machines this has to run on.
   *
   * And it is allowed to be missing. `create()` returns null when the browser will
   * not issue a WebGL context, and a lobby that cannot render a picture must still be
   * a lobby — the panel keeps its text either way.
   */
  private _renderOwnCharacterPanel(lobbyState: LobbyState | null): HTMLDivElement {
    const panel = document.createElement('div');
    panel.id = 'lobby-own-character';
    panel.style.cssText = 'padding:10px 14px;border-bottom:1px solid ' + OGUI.borderDim
      + ';display:flex;gap:12px;align-items:center;background:rgba(8,8,8,0.55);';

    const text = document.createElement('div');
    text.style.cssText = 'flex:1 1 auto;min-width:0;';
    const heading = document.createElement('div');
    heading.textContent = 'YOUR CHARACTER';
    heading.style.cssText = `color:${OGUI.textSec};font-size:10px;letter-spacing:2px;margin-bottom:3px;`;
    const name = document.createElement('div');
    const own = lobbyState?.players.find((player) => player.id === this.client.playerId);
    name.textContent = own?.name ?? this.client.playerId ?? 'unknown';
    name.style.cssText = `color:${OGUI.textPri};font-size:15px;letter-spacing:1px;`;
    const detail = document.createElement('div');
    detail.textContent = own
      ? `${own.ready ? 'READY' : 'NOT READY'} • ${own.isHost ? 'HOST' : 'GUEST'} • PING ${own.ping}`
      : 'Waiting for your player record…';
    detail.style.cssText = `color:${OGUI.textSec};font-size:11px;letter-spacing:1px;margin-top:3px;`;
    text.append(heading, name, detail);
    panel.appendChild(text);

    // Mounted only if a WebGL context is actually available, and torn down with the
    // lobby: an offscreen renderer left running behind a hidden panel is a leak that
    // costs a frame every tick for as long as the tab lives.
    // The box is ALWAYS created, whether or not a doll exists in it.
    //
    // `InventoryCharacterView.create()` returns null when the browser will not issue a
    // WebGL context, and a holder that only exists in that case makes the panel a
    // different WIDTH depending on a capability the player cannot see or change. A
    // fixed box with a placeholder inside is both deterministic and testable — the
    // alternative could not be asserted here at all, because this harness has no WebGL
    // context and the assertion would have had to be a source check.
    const holder = document.createElement('div');
    // `position: relative` IS LOAD-BEARING, not decoration.
    //
    // `#inv-character` is styled `position: absolute; inset: 0`, which resolves
    // against the NEAREST POSITIONED ancestor. The inventory panel's container is
    // positioned, so there the doll fills the panel and looks right. In an
    // unpositioned holder it escapes, stretches to the lobby's content box, and paints
    // over the whole lobby — which is exactly what it did, at 96×128 intended.
    //
    // One declaration, and the reason deserves the comment: the doll brings its own
    // positioning contract, and a host that does not establish a containing block
    // silently becomes the viewport.
    holder.style.cssText = 'position:relative;flex:0 0 auto;width:96px;height:128px;'
      + 'overflow:hidden;border:1px solid ' + OGUI.borderDim + ';background:rgba(0,0,0,0.4);';
    panel.appendChild(holder);

    const doll = InventoryCharacterView.create();
    if (doll !== null) {
      this._lobbyCharacter = doll;
      holder.appendChild(doll.element);
      doll.start();
    } else {
      // Said out loud rather than left blank: an empty box next to a character name
      // reads as a loading state that never finishes.
      const unavailable = document.createElement('div');
      unavailable.textContent = 'no preview';
      unavailable.style.cssText = 'width:100%;height:100%;display:flex;align-items:center;'
        + `justify-content:center;color:${OGUI.textDim};font-size:9px;letter-spacing:1px;`;
      holder.appendChild(unavailable);
    }

    return panel;
  }

  private _renderLobby(): void {
    const lobbyState = this.lobbyState ?? this.client.getLastLobbyState();
    const selectedArchetypeId = this._getSelectedLobbyArchetypeId(lobbyState);
    const selectedArchetype = getTropicalHorrorArchetype(selectedArchetypeId);
    const activeRoomId = lobbyState?.roomId ?? this.client.roomId ?? 'unknown';
    const activeBackendFingerprint = this.getActiveBackendFingerprint(lobbyState);
    this.headerEl.textContent = this.lobbyState?.roomName
      ? `LOBBY / ${this.lobbyState.roomName.toUpperCase()} / ROOM ${activeRoomId} / BACKEND ${activeBackendFingerprint}`
      : `LOBBY / ROOM ${activeRoomId} / BACKEND ${activeBackendFingerprint}`;
    this.contentEl.innerHTML = '';
    // A re-render replaces the panel, so the previous doll goes with it — before the
    // new one is built, so two renderers never exist at once.
    this._releaseLobbyCharacter();

    this.contentEl.appendChild(this._renderOwnCharacterPanel(lobbyState));

    const info = document.createElement('div');
    info.style.cssText = `padding:10px 14px;border-bottom:1px solid ${OGUI.borderDim};color:${selectedArchetype.hudTheme.notification};font-size:12px;background:${selectedArchetype.hudTheme.atmosphere}, ${selectedArchetype.hudTheme.background};box-shadow:inset 0 -1px 0 ${selectedArchetype.hudTheme.border};`;
    if (lobbyState) {
      const seconds = lobbyState.countdown > 0 ? ` | START ${lobbyState.countdown}s` : '';
      // A persistent room is a world, not a match: it has no kill limit and no
      // round clock, so printing `LIMIT 10 | TIME 180s` describes a ruleset the
      // room does not run (the host config carries those numbers only because
      // the contract cannot express "unset" — see onHostCharacter).
      info.textContent = lobbyState.persistent
        ? `MAP ${lobbyState.selectedMap} | MODE ${lobbyState.selectedMode.toUpperCase()} | OPEN WORLD${seconds}`
        : `MAP ${lobbyState.selectedMap} | MODE ${lobbyState.selectedMode.toUpperCase()} | LIMIT ${lobbyState.killLimit ?? 10} | TIME ${lobbyState.roundDurationSec ?? 180}s${seconds}`;
    } else {
      info.textContent = 'Waiting for lobby data…';
    }
    this.contentEl.appendChild(info);

// ONE CHARACTER, CHOSEN ONCE, AND THE LOBBY SHOWS IT
    //
    // This used to be the "Tropical Horror Selection Suite": three altar cards —
    // Ravager, Shaman, Stalker — rendered inside this frontier lobby, each with its own
    // HP, mana, damage and weapon loadout, any of which could be clicked to re-pick the
    // player's class mid-lobby. It was not a lobby control. It was a SECOND, COMPETING
    // character sheet, living in the wrong place, for a setting that has nothing to do
    // with a jungle frontier: the lobby offered you a horror-movie altar on the same
    // screen as the map banner directly above it.
    //
    // Two sheets for one player is the defect underneath the ugly panel. `archetypeId`
    // and `frontierArchetypeId` were separate axes that had to be reconciled on every
    // read — the lobby printing one system's numbers while the server obeyed the other's
    // was the symptom of that, and it is fixed at the source rather than papered over
    // here. What remains is one character, saved on the character screen, frozen at
    // first join, and this deck reports exactly that: the sheet the server will spawn.
    //
    // The altar `archetypeId` is deliberately NOT removed here. It still decides avatar
    // APPEARANCE (`bootstrapClientRuntime.applyLocalArchetypeSelection` seeds it at boot,
    // and `createPlayerState` falls back to it for a reconnect that arrives without
    // one), so deleting it would strip every player of their look. Only the picker is
    // gone — a player without a saved sheet is told so honestly rather than shown a
    // default's stats dressed as their own.
    const sheet = loadFrontierCharacterProfile();
    const sheetArchetype = sheet ? FRONTIER_ARCHETYPES[sheet.archetypeId] : null;
    const sheetStats = sheet && sheetArchetype ? deriveFrontierStats(sheetArchetype, sheet.allocation) : null;

    const frontierDeck = document.createElement('div');
    frontierDeck.style.cssText = `padding:16px 14px 18px;border-bottom:1px solid ${OGUI.borderDim};background:${selectedArchetype.hudTheme.atmosphere}, linear-gradient(180deg, rgba(5,5,5,0.88) 0%, rgba(12,12,12,0.96) 100%);`;

    if (sheet && sheetArchetype && sheetStats) {
      const statCell = (label: string, value: string): string =>
        `<div><div style="color:${OGUI.textSec};font-size:10px;letter-spacing:1px;">${label}</div><div style="color:${selectedArchetype.hudTheme.text};font-size:12px;margin-top:4px;">${value}</div></div>`;

      frontierDeck.innerHTML = `
    <div style="margin-bottom:12px;">
      <div style="color:${selectedArchetype.hudTheme.notification};font-size:11px;letter-spacing:2px;margin-bottom:4px;">YOUR CHARACTER</div>
      <div style="color:${selectedArchetype.hudTheme.text};font-size:22px;letter-spacing:1px;line-height:1.1;">${this._escape(sheetArchetype.label)}</div>
      <div style="color:${OGUI.textSec};font-size:11px;letter-spacing:1px;margin-top:4px;">${this._escape(sheet.name)} · ${this._escape(CHARACTER_GENDER_LABELS[sheet.gender] ?? sheet.gender)}${sheet.hardcore ? ' · HARDCORE' : ''}</div>
    </div>
    <div style="display:grid;grid-template-columns:repeat(auto-fit, minmax(130px, 1fr));gap:10px;padding:12px 14px;border:1px solid ${selectedArchetype.hudTheme.border};background:${selectedArchetype.hudTheme.panel};box-shadow:inset 0 1px 0 rgba(255,255,255,0.03);">
      ${statCell('VITALS', `${sheetStats.maxHealth} HP · ${sheetStats.maxMana} MANA`)}
      ${statCell('OFFENCE', `${(sheetStats.damageMultiplier * 100).toFixed(0)}% DMG · ${(sheetStats.critChance * 100).toFixed(0)}% CRIT`)}
      ${statCell('ARMOUR · SPEED', `${(sheetStats.armor * 100).toFixed(0)}% · ${sheetStats.moveSpeed.toFixed(2)}`)}
      ${statCell('ATTRIBUTES', `STR ${sheet.allocation.strength} · DEX ${sheet.allocation.dexterity} · VIT ${sheet.allocation.vitality} · ENE ${sheet.allocation.energy}`)}
    </div>
    <div style="margin-top:10px;padding-top:8px;border-top:1px solid ${OGUI.borderDim};color:${selectedArchetype.hudTheme.notification};font-size:10px;letter-spacing:1px;">LOADOUT · ${this._escape(sheetArchetype.startItems.map((item) => item.label).join(' · ').toUpperCase())}</div>
    <div style="margin-top:6px;color:${OGUI.textSec};font-size:10px;letter-spacing:1px;">SKILL · ${this._escape(sheetArchetype.signatureAbilityLabel.toUpperCase())}</div>
  `;
    } else {
      // No sheet. Say so rather than inventing numbers — a fallback character presented as
      // "yours" is the same class of lie the altar cards were.
      frontierDeck.innerHTML = `
    <div style="color:${selectedArchetype.hudTheme.notification};font-size:11px;letter-spacing:2px;margin-bottom:6px;">NO CHARACTER SAVED</div>
    <div style="color:${selectedArchetype.hudTheme.text};font-size:13px;line-height:1.6;">This browser has no saved character, so you will spawn on the server's default sheet. Build one on the character screen and it will travel with you — it is chosen once and frozen the moment you join a room.</div>
  `;
    }
    this.contentEl.appendChild(frontierDeck);

    const showTeamColumn = lobbyState?.selectedMode === 'rts' || lobbyState?.selectedMode === 'drift_bomb';
    const teamLabelFor = (player: LobbyPlayer): string => {
      if (!player.team) return 'UNASSIGNED';
      return player.team === 'attacker' || player.team === 'defender'
        ? player.team.toUpperCase()
        : player.team === 'vampire'
          ? 'VAMPIRE'
          : 'HUMAN';
    };

    const teamCounts = {
      vampire: 0,
      human: 0,
      attacker: 0,
      defender: 0,
    };
    for (const player of lobbyState?.players ?? []) {
      if (player.team === 'vampire') teamCounts.vampire += 1;
      if (player.team === 'human') teamCounts.human += 1;
      if (player.team === 'attacker') teamCounts.attacker += 1;
      if (player.team === 'defender') teamCounts.defender += 1;
    }

    if (lobbyState?.selectedMode === 'rts') {
      const teamPanel = document.createElement('div');
      teamPanel.style.cssText = `padding:12px 14px;border-bottom:1px solid ${OGUI.borderDim};display:flex;gap:10px;flex-wrap:wrap;align-items:center;background:${selectedArchetype.hudTheme.panel};`;
      const localPlayer = lobbyState.players.find((player) => player.id === this.client.playerId);
      const playerTeam = localPlayer?.team ?? 'UNASSIGNED';
      teamPanel.innerHTML = `
        <div style="flex:1;min-width:220px;color:${OGUI.textPri};font-size:12px;line-height:1.4;">
          <strong>RTS Team Selection</strong><br />Choose your side before the match starts.
        </div>
        <button data-team="vampire" style="padding:10px 16px;background:${teamCounts.vampire < 2 ? '#6b2f7d' : '#3a243c'};border:1px solid ${OGUI.border};color:${OGUI.textWhite};font-family:${OGUI.font};font-size:11px;cursor:${teamCounts.vampire < 2 ? 'pointer' : 'not-allowed'};opacity:${teamCounts.vampire < 2 ? '1' : '0.55'};">VAMPIRES ${teamCounts.vampire}/2</button>
        <button data-team="human" style="padding:10px 16px;background:${teamCounts.human < 8 ? '#3c5f8a' : '#293849'};border:1px solid ${OGUI.border};color:${OGUI.textWhite};font-family:${OGUI.font};font-size:11px;cursor:${teamCounts.human < 8 ? 'pointer' : 'not-allowed'};opacity:${teamCounts.human < 8 ? '1' : '0.55'};">HUMANS ${teamCounts.human}/8</button>
        <div style="min-width:180px;color:${OGUI.textSec};font-size:11px;">Current team: <strong>${this._escape(playerTeam.toString())}</strong></div>
      `;
      teamPanel.addEventListener('click', (event: MouseEvent) => {
        const target = (event.target as HTMLElement).closest('[data-team]') as HTMLElement | null;
        if (!target) return;
        const choice = target.dataset.team as 'vampire' | 'human' | undefined;
        if (!choice) return;
        const limit = choice === 'vampire' ? 2 : 8;
        const currentCount = teamCounts[choice];
        if (currentCount >= limit) {
          this.statusEl.textContent = `${choice.toUpperCase()} team is full`; return;
        }
        this.client.sendLobbyTeam(choice);
        if (localPlayer) {
          localPlayer.team = choice;
          this.lobbyState = {
            ...this.lobbyState!,
            players: this.lobbyState!.players.map((player) => player.id === localPlayer.id ? { ...player, team: choice } : player),
          };
          this._renderLobby();
        }
      });
      this.contentEl.appendChild(teamPanel);
    } else if (lobbyState?.selectedMode === 'drift_bomb') {
      const teamPanel = document.createElement('div');
      teamPanel.style.cssText = `padding:12px 14px;border-bottom:1px solid ${OGUI.borderDim};display:flex;gap:10px;flex-wrap:wrap;align-items:center;background:${selectedArchetype.hudTheme.panel};`;
      const localPlayer = lobbyState.players.find((player) => player.id === this.client.playerId);
      const playerTeam = localPlayer?.team ?? 'UNASSIGNED';
      teamPanel.innerHTML = `
        <div style="flex:1;min-width:220px;color:${OGUI.textPri};font-size:12px;line-height:1.4;">
          <strong>Team Selection</strong><br />Choose Attacker or Defender before the round begins.
        </div>
        <button data-team="attacker" style="padding:10px 16px;background:${OGUI.bgSunken};border:1px solid ${OGUI.warn};color:${OGUI.warn};font-family:${OGUI.font};font-size:11px;cursor:pointer;letter-spacing:1px;">ATTACKER ${teamCounts.attacker}</button>
        <button data-team="defender" style="padding:10px 16px;background:${OGUI.bgSunken};border:1px solid ${OGUI.ok};color:${OGUI.ok};font-family:${OGUI.font};font-size:11px;cursor:pointer;letter-spacing:1px;">DEFENDER ${teamCounts.defender}</button>
        <div style="min-width:180px;color:${OGUI.textSec};font-size:11px;">Current team: <strong>${this._escape(playerTeam.toString())}</strong></div>
      `;
      teamPanel.addEventListener('click', (event: MouseEvent) => {
        const target = (event.target as HTMLElement).closest('[data-team]') as HTMLElement | null;
        if (!target) return;
        const choice = target.dataset.team as 'attacker' | 'defender' | undefined;
        if (!choice) return;
        this.client.sendLobbyTeam(choice);
        if (localPlayer) {
          localPlayer.team = choice;
          this.lobbyState = {
            ...this.lobbyState!,
            players: this.lobbyState!.players.map((player) => player.id === localPlayer.id ? { ...player, team: choice } : player),
          };
          this._renderLobby();
        }
      });
      this.contentEl.appendChild(teamPanel);
    }

    // The class column reports the axis that DECIDES what the server spawns, and
    // that axis depends on the room. On the frontier it is the character sheet's
    // class (`frontierArchetypeId` — Ranger/Vanguard/Arcanist, staged before the
    // socket opens); anywhere else it is the tropical-horror altar pick
    // (`archetypeId`), which there is the only class a player has. Rendering the
    // altar half in a frontier lobby showed every player as the altar default —
    // RAVAGER — next to a character sheet that said Ranger.
    const isFrontierRoom = lobbyState?.selectedMap === 'aurelia_frontier';
    const classLabelFor = (player: LobbyPlayer): string => {
      if (isFrontierRoom) {
        const frontier = player.frontierArchetypeId
          ? FRONTIER_ARCHETYPES[player.frontierArchetypeId as keyof typeof FRONTIER_ARCHETYPES]
          : undefined;
        // No sheet staged = the server's default sheet. Say so rather than print
        // a default's label as if it were the player's choice.
        return frontier ? frontier.label.toUpperCase() : 'NO SHEET';
      }
      return getTropicalHorrorArchetype(resolveTropicalHorrorArchetypeId(player.archetypeId) ?? DEFAULT_TROPICAL_HORROR_ARCHETYPE_ID)
        .stats.classLabel.toUpperCase();
    };

    const header = document.createElement('div');
    header.style.cssText = `display:grid;grid-template-columns:${showTeamColumn ? '1.6fr 1.2fr 0.8fr 0.8fr 1fr' : '2fr 1.2fr 0.8fr 1fr'};gap:12px;padding:8px 14px;border-bottom:1px solid ${OGUI.borderDim};color:${OGUI.textSec};font-size:11px;letter-spacing:1px;`;
    const classHeader = isFrontierRoom ? 'Class' : 'Ritual';
    header.innerHTML = showTeamColumn
      ? `<span>Player</span><span>${classHeader}</span><span>Ping</span><span>Team</span><span>Status</span>`
      : `<span>Player</span><span>${classHeader}</span><span>Ping</span><span>Status</span>`;
    this.contentEl.appendChild(header);

    (lobbyState?.players ?? []).forEach((player: LobbyPlayer) => {
      const mine = player.id === this.client.playerId;
      const playerArchetype = getTropicalHorrorArchetype(resolveTropicalHorrorArchetypeId(player.archetypeId) ?? DEFAULT_TROPICAL_HORROR_ARCHETYPE_ID);
      const row = document.createElement('div');
      row.style.cssText = `display:grid;grid-template-columns:${showTeamColumn ? '1.6fr 1.2fr 0.8fr 0.8fr 1fr' : '2fr 1.2fr 0.8fr 1fr'};gap:12px;padding:10px 14px;color:${mine ? OGUI.textWhite : OGUI.textSec};border-left:3px solid ${mine ? playerArchetype.hudTheme.accent : 'transparent'};background:${mine ? 'rgba(255,255,255,0.02)' : 'transparent'};`;
      row.innerHTML = showTeamColumn
        ? `
          <span>${this._escape(player.name)}${player.isBot ? ' [BOT]' : player.isHost ? ' [HOST]' : ''}</span>
          <span style="color:${playerArchetype.hudTheme.notification}">${this._escape(classLabelFor(player))}</span>
          <span>${player.ping}ms</span>
          <span>${this._escape(teamLabelFor(player))}</span>
          <span style="color:${player.isBot || player.ready ? OGUI.ok : OGUI.warn}">${player.isBot ? 'READY [BOT]' : player.ready ? 'READY' : 'WAITING'}</span>
        `
        : `
          <span>${this._escape(player.name)}${player.isBot ? ' [BOT]' : player.isHost ? ' [HOST]' : ''}</span>
          <span style="color:${playerArchetype.hudTheme.notification}">${this._escape(classLabelFor(player))}</span>
          <span>${player.ping}ms</span>
          <span style="color:${player.isBot || player.ready ? OGUI.ok : OGUI.warn}">${player.isBot ? 'READY [BOT]' : player.ready ? 'READY' : 'WAITING'}</span>
        `;
      this.contentEl.appendChild(row);
    });

    if ((lobbyState?.players?.length ?? 0) === 0) {
      const empty = document.createElement('div');
      empty.style.cssText = `padding:14px;color:${OGUI.textDim};font-size:11px;text-align:center;`;
      empty.textContent = 'Awaiting lobby roster…';
      this.contentEl.appendChild(empty);
    }

    this.footerEl.innerHTML = '';
    this._addButton('ready', this.readyState ? 'UNREADY [SPACE]' : 'READY [SPACE]');
    if (this.isHost) {
      this._addButton('force_start', '▶ START GAME', true);
    }
    this._addButton('leave', 'LEAVE [ESC]');
  }

  private _getLobbyStatusText(lobby: LobbyState): string {
    if (lobby.status === 'countdown' && lobby.countdown > 0) {
      return `Match starts in ${lobby.countdown}s`;
    }
    if (lobby.status === 'in_game') {
      return `Match live on ${lobby.selectedMap}`;
    }
    const readyPlayers = lobby.players.filter((player) => player.ready).length;
    const totalPlayers = lobby.maxPlayers ?? lobby.players.length;
    return `${readyPlayers}/${lobby.players.length} ready • ${lobby.players.length}/${totalPlayers} players`;
  }

  private _getSelectedLobbyArchetypeId(lobbyState: LobbyState | null): TropicalHorrorArchetypeId {
    const playerArchetypeId = lobbyState?.players.find((player) => player.id === this.client.playerId)?.archetypeId;
    return resolveTropicalHorrorArchetypeId(playerArchetypeId) ?? DEFAULT_TROPICAL_HORROR_ARCHETYPE_ID;
  }

  // `_selectLobbyArchetype` used to live here. It was reachable only from the
  // `[data-archetypeId]` branch in the click router, and the only elements carrying that
  // attribute were the three altar cards — so removing the picker made it unreachable.
  // Deleted rather than left behind: a re-pick handler with no way to fire is a second
  // class sheet waiting for someone to wire a button to it, which is exactly how the
  // lobby ended up offering two.

  private _handleAction(action: string): void {
    switch (action) {
      case 'join':
        this._joinSelected();
        break;
      case 'join_in_progress':
        this._joinSelected(true);
        break;
      case 'host':
        this._showHostDialog();
        break;
      case 'refresh':
        void this.refreshServers();
        break;
      case 'ready':
        this.readyState = !this.readyState;
        this.client.setReady(this.readyState);
        this._renderLobby();
        break;
      case 'close':
        this.hide();
        this.onCloseCallback?.();
        break;
      case 'force_start':
        if (this.isHost) {
          this.client.sendLobbyAction('LOBBY_FORCE_START', {});
        }
        break;
      case 'leave':
        this.client.disconnect();
        void this.reopenToServerList('Left lobby');
        break;
      default:
        break;
    }
  }

  /**
   * The name the roster shows for this player.
   *
   * The character sheet is the single source: the character screen is where a
   * name is chosen, and the character-HOST path already enters its room as
   * `profile.name` (see `UICompositionCoordinator.onHostCharacter`). A joiner who
   * auto-generated a `Player_xxxx` handle while their saved sheet said "Vaelen"
   * was two names for one player — this reads the same sheet on every path. The
   * random handle remains for a browser with no sheet at all, which is an honest
   * account of what that player is bringing: no character, just a presence.
   */
  private _resolveLocalPlayerName(fallbackPrefix: 'Player' | 'Host'): string {
    const sheetName = loadFrontierCharacterProfile()?.name?.trim() ?? '';
    if (sheetName.length > 0) return sheetName.slice(0, 24);
    return `${fallbackPrefix}_${Engine.random.next().toString(36).slice(2, 6)}`;
  }

  private _joinSelected(allowLateJoin = false): void {
    const server = this.servers[this.selectedServerIndex];
    if (!server) return;
    if (server.status === 'in_game' && !allowLateJoin) {
      this.statusEl.textContent = 'Selected room is already in progress';
      return;
    }
    const playerName = this._resolveLocalPlayerName('Player');
    this.statusEl.textContent = `Joining ${server.name}…`;
    const targets = this.resolveConnectionTargets();
    const backendFingerprint = server.backendFingerprint ?? this.buildBackendFingerprint(targets.httpUrl, targets.wsUrl);
    this.screen = 'lobby';
    this.lobbyState = null;
    this._renderLobby();
    if (this.config.joinLobby) {
      this.config.joinLobby({
        playerName,
        roomId: server.id,
        wsUrl: targets.wsUrl,
        httpUrl: targets.httpUrl,
        backendFingerprint,
        allowLateJoin,
      });
      return;
    }
    this.client.joinRoom(targets.wsUrl, playerName, server.id, allowLateJoin);
  }

  private _showHostDialog(): void {
    this.hostingDialogVisible = true;
    this.dialogEl.style.display = 'flex';

    const maps = (() => {
      const provided = this.mapsProvider ? this.mapsProvider() : [];
      const fallback = this.config.availableMaps ?? [];
      const combined = [...new Set([...provided, ...fallback])];
      return combined.length > 0 ? combined : ['map_default', 'forest_arena'];
    })();

    // Map metadata: display name, description, colour blocks
    const MAP_INFO: Record<string, { label: string; desc: string; biome: string; previewColors: number[] }> = {
      'forest_arena': {
        label: 'FOREST ARENA',
        desc: 'Seeded outdoor forest. Pine trees, scattered rocks, central spawn ring.',
        biome: 'OUTDOOR / FOREST',
        previewColors: [0x2a4a1e, 0x1a4a18, 0x4a3018, 0x3a2e18],
      },
      'map_default': {
        label: 'DEFAULT',
        desc: 'Basic flat arena. Open layout, ideal for practice.',
        biome: 'FLAT / ARENA',
        previewColors: [0x3a3030, 0x4a4040, 0x302828, 0x505050],
      },
    };

    const defaultConfig: HostedRoomConfig = {
      name: `FFA ${Engine.time.date().toLocaleTimeString()}`,
      map: maps[0],
      mode: 'ffa',
      killLimit: 10,
      roundDurationSec: 180,
      maxPlayers: 8,
    };

    let selectedMapIndex = 0;
    try {
      const savedMap = window.localStorage?.getItem('nexus-serverbrowser-lastmap');
      if (savedMap) {
        const idx = maps.indexOf(savedMap);
        if (idx >= 0) selectedMapIndex = idx;
      }
    } catch {
      // Best effort only.
    }

    const buildPreviewSVG = (mapName: string): string => {
      const info = MAP_INFO[mapName];
      if (!info) {
        // Generic grid preview for user-saved maps (static SVG, no nested template loops)
        return '<svg width="100%" height="100%" viewBox="0 0 80 60" xmlns="http://www.w3.org/2000/svg">'
          + '<rect width="80" height="60" fill="#0d0d0d"/>'
          + '<line x1="8"  y1="0" x2="8"  y2="60" stroke="rgba(80,80,80,0.35)" stroke-width="0.5"/>'
          + '<line x1="16" y1="0" x2="16" y2="60" stroke="rgba(80,80,80,0.35)" stroke-width="0.5"/>'
          + '<line x1="24" y1="0" x2="24" y2="60" stroke="rgba(80,80,80,0.35)" stroke-width="0.5"/>'
          + '<line x1="32" y1="0" x2="32" y2="60" stroke="rgba(80,80,80,0.35)" stroke-width="0.5"/>'
          + '<line x1="40" y1="0" x2="40" y2="60" stroke="rgba(80,80,80,0.35)" stroke-width="0.5"/>'
          + '<line x1="48" y1="0" x2="48" y2="60" stroke="rgba(80,80,80,0.35)" stroke-width="0.5"/>'
          + '<line x1="56" y1="0" x2="56" y2="60" stroke="rgba(80,80,80,0.35)" stroke-width="0.5"/>'
          + '<line x1="64" y1="0" x2="64" y2="60" stroke="rgba(80,80,80,0.35)" stroke-width="0.5"/>'
          + '<line x1="72" y1="0" x2="72" y2="60" stroke="rgba(80,80,80,0.35)" stroke-width="0.5"/>'
          + '<line x1="0" y1="8"  x2="80" y2="8"  stroke="rgba(80,80,80,0.35)" stroke-width="0.5"/>'
          + '<line x1="0" y1="16" x2="80" y2="16" stroke="rgba(80,80,80,0.35)" stroke-width="0.5"/>'
          + '<line x1="0" y1="24" x2="80" y2="24" stroke="rgba(80,80,80,0.35)" stroke-width="0.5"/>'
          + '<line x1="0" y1="32" x2="80" y2="32" stroke="rgba(80,80,80,0.35)" stroke-width="0.5"/>'
          + '<line x1="0" y1="40" x2="80" y2="40" stroke="rgba(80,80,80,0.35)" stroke-width="0.5"/>'
          + '<line x1="0" y1="48" x2="80" y2="48" stroke="rgba(80,80,80,0.35)" stroke-width="0.5"/>'
          + '<text x="40" y="34" text-anchor="middle" fill="#888" font-size="6" font-family="Courier New">SAVED MAP</text>'
          + '</svg>';
      }
      if (mapName === 'forest_arena') {
        return `<svg width="100%" height="100%" viewBox="0 0 80 60" xmlns="http://www.w3.org/2000/svg">
          <rect width="80" height="60" fill="#1a2e14"/>
          <rect x="10" y="8"  width="5" height="7"  rx="1" fill="#1a4a18"/>
          <rect x="22" y="5"  width="4" height="9"  rx="1" fill="#0e321a"/>
          <rect x="55" y="10" width="6" height="8"  rx="1" fill="#1a4a18"/>
          <rect x="63" y="7"  width="4" height="10" rx="1" fill="#0e321a"/>
          <rect x="12" y="40" width="5" height="8"  rx="1" fill="#1a4a18"/>
          <rect x="60" y="42" width="6" height="7"  rx="1" fill="#0e321a"/>
          <circle cx="25" cy="48" r="2" fill="#4a3018"/>
          <circle cx="52" cy="44" r="1.5" fill="#4a4a40"/>
          <circle cx="40" cy="30" r="7" fill="none" stroke="#3a5a2a" stroke-width="0.8"/>
          <circle cx="40" cy="30" r="1.5" fill="#3a5a2a"/>
          <text x="40" y="58" text-anchor="middle" fill="#4a6a3a" font-size="4" font-family="Courier New">FOREST ARENA</text>
        </svg>`;
      }
      // map_default
      return `<svg width="100%" height="100%" viewBox="0 0 80 60" xmlns="http://www.w3.org/2000/svg">
        <rect width="80" height="60" fill="#0d0d0d"/>
        <rect x="5"  y="5"  width="70" height="50" rx="2" fill="none" stroke="rgba(80,80,80,0.35)" stroke-width="0.8"/>
        <rect x="15" y="15" width="20" height="14" rx="1" fill="#1e1e1e"/>
        <rect x="45" y="15" width="20" height="14" rx="1" fill="#1e1e1e"/>
        <rect x="15" y="35" width="20" height="14" rx="1" fill="#1e1e1e"/>
        <rect x="45" y="35" width="20" height="14" rx="1" fill="#1e1e1e"/>
        <circle cx="40" cy="30" r="4" fill="none" stroke="rgba(80,80,80,0.5)" stroke-width="0.8"/>
        <text x="40" y="58" text-anchor="middle" fill="#555" font-size="4" font-family="Courier New">DEFAULT</text>
      </svg>`;
    };

    const renderMapRows = (): string =>
      maps.map((m, i) => {
        const info = MAP_INFO[m];
        const label = info?.label ?? m;
        const isSelected = i === selectedMapIndex;
        return `<div data-map-index="${i}" style="padding:7px 10px;cursor:pointer;border-left:3px solid ${isSelected ? OGUI.borderSel : 'transparent'};background:${isSelected ? OGUI.bgSelected : 'transparent'};color:${isSelected ? OGUI.textWhite : OGUI.textSec};font-size:11px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">
          ${isSelected ? '▶ ' : '  '}${this._escape(label)}
        </div>`;
      }).join('');

    const renderPreview = (): string => {
      const m = maps[selectedMapIndex] ?? 'map_default';
      const info = MAP_INFO[m];
      return `
        <div style="height:140px;overflow:hidden;border-bottom:1px solid ${OGUI.borderDim};background:#080808;">
          ${buildPreviewSVG(m)}
        </div>
        <div style="padding:10px 12px;flex:1;">
          <div style="color:${OGUI.textHead};font-size:12px;letter-spacing:1px;margin-bottom:4px;">${this._escape(info?.label ?? m)}</div>
          <div style="color:${OGUI.textSec};font-size:10px;margin-bottom:4px;">${this._escape(info?.biome ?? 'CUSTOM MAP')}</div>
          <div style="color:${OGUI.textPri};font-size:10px;line-height:1.5;">${this._escape(info?.desc ?? 'User-created map.')}</div>
        </div>
      `;
    };

    this.dialogEl.innerHTML = `
      <div id="cs-host-dlg" style="width:min(680px,95vw);background:${OGUI.bgBase};border:1px solid ${OGUI.border};box-shadow:0 24px 60px rgba(0,0,0,0.7);display:flex;flex-direction:column;pointer-events:auto;font-family:${OGUI.font};">

        <!-- Title bar -->
        <div style="padding:8px 14px;background:${OGUI.bgPanel};border-bottom:1px solid ${OGUI.borderDim};display:flex;justify-content:space-between;align-items:center;">
          <span style="color:${OGUI.textHead};font-size:13px;letter-spacing:3px;font-weight:bold;">CREATE GAME</span>
          <span data-host-action="cancel" style="color:${OGUI.textSec};cursor:pointer;font-size:16px;line-height:1;">✕</span>
        </div>

        <!-- Body: map list | preview -->
        <div style="display:flex;min-height:220px;border-bottom:1px solid ${OGUI.borderDim};">
          <!-- Map list -->
          <div id="cs-map-list" style="width:180px;min-width:140px;overflow-y:auto;background:#080808;border-right:1px solid ${OGUI.borderDim};max-height:320px;">
            <div style="padding:5px 10px;color:${OGUI.textDim};font-size:10px;letter-spacing:1px;border-bottom:1px solid ${OGUI.borderDim};">CHOOSE MAP</div>
            <div id="cs-map-rows">${renderMapRows()}</div>
          </div>
          <!-- Map preview + info -->
          <div id="cs-map-preview" style="flex:1;display:flex;flex-direction:column;overflow:hidden;">${renderPreview()}</div>
        </div>

        <!-- Settings row -->
        <div style="padding:12px 14px;border-bottom:1px solid ${OGUI.borderDim};display:flex;flex-direction:column;gap:10px;">
          <label style="display:flex;flex-direction:column;gap:4px;color:${OGUI.textSec};font-size:10px;letter-spacing:1px;">ROOM NAME
            <input data-host-field="name" value="${this._escapeAttribute(defaultConfig.name)}" style="padding:7px 10px;background:${OGUI.bgBase};border:1px solid ${OGUI.border};color:${OGUI.textPri};font-family:${OGUI.font};font-size:11px;outline:none;" />
          </label>
          <label style="display:flex;flex-direction:column;gap:4px;color:${OGUI.textSec};font-size:10px;letter-spacing:1px;">SERVER IP (optional - auto-detect if blank)
            <input data-host-field="serverIp" placeholder="192.168.x.x or leave blank" style="padding:7px 10px;background:${OGUI.bgBase};border:1px solid ${OGUI.border};color:${OGUI.textPri};font-family:${OGUI.font};font-size:11px;outline:none;" />
          </label>
           <div style="display:grid;grid-template-columns:1fr 1fr 1fr 1fr 1fr;gap:10px;">
            <label style="display:flex;flex-direction:column;gap:4px;color:${OGUI.textSec};font-size:10px;letter-spacing:1px;">GAME TYPE
              <select data-host-field="mode" style="padding:7px 10px;background:${OGUI.bgBase};border:1px solid ${OGUI.border};color:${OGUI.textPri};font-family:${OGUI.font};font-size:11px;outline:none;">
                <option value="ffa">Free For All</option>
                <option value="horde">Horde</option>
                <option value="drift_bomb">Drift Bomb</option>
                <option value="rts">RTS Strategy</option>
                <option value="aurelia_frontier">Aurelia Frontier</option>
              </select>
            </label>
            <label style="display:flex;flex-direction:column;gap:4px;color:${OGUI.textSec};font-size:10px;letter-spacing:1px;">KILL LIMIT
              <input data-host-field="killLimit" type="number" min="1" max="100" value="${defaultConfig.killLimit}" style="padding:7px 10px;background:${OGUI.bgBase};border:1px solid ${OGUI.border};color:${OGUI.textPri};font-family:${OGUI.font};font-size:11px;outline:none;" />
            </label>
            <label style="display:flex;flex-direction:column;gap:4px;color:${OGUI.textSec};font-size:10px;letter-spacing:1px;">ROUND TIME
              <input data-host-field="roundDurationSec" type="number" min="30" max="1800" value="${defaultConfig.roundDurationSec}" style="padding:7px 10px;background:${OGUI.bgBase};border:1px solid ${OGUI.border};color:${OGUI.textPri};font-family:${OGUI.font};font-size:11px;outline:none;" />
            </label>
            <label style="display:flex;flex-direction:column;gap:4px;color:${OGUI.textSec};font-size:10px;letter-spacing:1px;">MAX PLAYERS
              <input data-host-field="maxPlayers" type="number" min="2" max="16" value="${defaultConfig.maxPlayers}" style="padding:7px 10px;background:${OGUI.bgBase};border:1px solid ${OGUI.border};color:${OGUI.textPri};font-family:${OGUI.font};font-size:11px;outline:none;" />
            </label>
            <label style="display:flex;flex-direction:column;gap:4px;color:${OGUI.textSec};font-size:10px;letter-spacing:1px;">BOTS
              <input data-host-field="botCount" type="number" min="0" max="15" value="0" style="padding:7px 10px;background:${OGUI.bgBase};border:1px solid ${OGUI.border};color:${OGUI.textPri};font-family:${OGUI.font};font-size:11px;outline:none;" />
            </label>
          </div>
        </div>

        <!-- Buttons -->
        <div style="padding:10px 14px;display:flex;justify-content:flex-end;gap:10px;background:${OGUI.bgPanel};">
          <button data-host-action="cancel" style="padding:8px 18px;background:transparent;border:1px solid ${OGUI.borderDim};color:${OGUI.textSec};font-family:${OGUI.font};font-size:11px;cursor:pointer;letter-spacing:1px;">CANCEL</button>
          <button data-host-action="create" style="padding:8px 18px;background:${OGUI.bgSelected};border:1px solid ${OGUI.borderSel};color:${OGUI.textWhite};font-family:${OGUI.font};font-size:11px;cursor:pointer;letter-spacing:1px;">START SERVER  ▶</button>
        </div>
      </div>
    `;

    // ── Map list interactivity ──────────────────────────────────────────────
    const dlg = this.dialogEl.querySelector<HTMLElement>('#cs-host-dlg')!;
    const mapRowsEl = this.dialogEl.querySelector<HTMLElement>('#cs-map-rows')!;
    const previewEl = this.dialogEl.querySelector<HTMLElement>('#cs-map-preview')!;
    const modeSelect = dlg.querySelector<HTMLSelectElement>('[data-host-field="mode"]');

    // Add a hidden input to hold the chosen map value
    const hiddenMapInput = document.createElement('input');
    hiddenMapInput.type = 'hidden';
    hiddenMapInput.setAttribute('data-host-field', 'map');
    hiddenMapInput.value = maps[selectedMapIndex] ?? 'map_default';
    dlg.appendChild(hiddenMapInput);
    const mapField = hiddenMapInput;
    const botCountInput = dlg.querySelector<HTMLInputElement>('[data-host-field="botCount"]');
    const syncBotAvailability = () => {
      if (!botCountInput) return;
      const allowed = modeSelect?.value === 'ffa' && !isAureliaFrontierMap(mapField.value);
      botCountInput.disabled = !allowed;
      if (!allowed) botCountInput.value = '0';
    };
    modeSelect?.addEventListener('change', syncBotAvailability);
    syncBotAvailability();

    const selectMap = (index: number) => {
      selectedMapIndex = Math.max(0, Math.min(maps.length - 1, index));
      mapRowsEl.innerHTML = renderMapRows();
      previewEl.innerHTML = renderPreview();
      // Sync hidden value
      mapField.value = maps[selectedMapIndex];
      // The frontier is a MAP that carries its own MODE. Selecting it must switch
      // the room to `aurelia_frontier`, or the lobby renders `MODE FFA` and the
      // round is created as an arena match on the frontier world. Selecting a
      // non-frontier map reverts a lingering frontier mode to `ffa` so the two
      // cannot disagree.
      if (modeSelect) {
        const frontier = isAureliaFrontierMap(maps[selectedMapIndex]);
        modeSelect.value = frontier
          ? 'aurelia_frontier'
          : modeSelect.value === 'aurelia_frontier' ? 'ffa' : modeSelect.value;
        console.log('[ServerBrowser] selectMap', {
          map: maps[selectedMapIndex],
          frontier,
          mode: modeSelect.value,
        });
      } else {
        console.warn('[ServerBrowser] selectMap: modeSelect is null', {
          map: maps[selectedMapIndex],
        });
      }
      syncBotAvailability();
      // Persist the player's last map choice across reloads.
      try {
        window.localStorage?.setItem('nexus-serverbrowser-lastmap', maps[selectedMapIndex]);
      } catch {
        // Best effort only.
      }
      // Scroll selected row into view
      const row = mapRowsEl.querySelector<HTMLElement>(`[data-map-index="${selectedMapIndex}"]`);
      row?.scrollIntoView({ block: 'nearest' });
    };

    mapRowsEl.addEventListener('mousedown', (e) => {
      const row = (e.target as HTMLElement).closest<HTMLElement>('[data-map-index]');
      if (!row) return;
      selectMap(Number(row.dataset.mapIndex));
    });

    // Keyboard within dialog: ↑↓ = map navigation
    dlg.addEventListener('keydown', (e: KeyboardEvent) => {
      if (e.key === 'ArrowUp')   { e.stopPropagation(); selectMap(selectedMapIndex - 1); }
      if (e.key === 'ArrowDown') { e.stopPropagation(); selectMap(selectedMapIndex + 1); }
    });
    dlg.setAttribute('tabindex', '-1');
    dlg.focus();

    // ── Action buttons ─────────────────────────────────────────────────────
    this.dialogEl.querySelector('[data-host-action="cancel"]')?.addEventListener('click', () => this._hideHostDialog());
    this.dialogEl.querySelector('[data-host-action="create"]')?.addEventListener('click', () => {
      const read = (field: string): string =>
        (this.dialogEl.querySelector(`[data-host-field="${field}"]`) as HTMLInputElement | HTMLSelectElement | null)?.value ?? '';
      const selectedMap = read('map') || maps[selectedMapIndex] || defaultConfig.map;
      const selectedMode = read('mode');
      const resolvedMode = isAureliaFrontierMap(selectedMap)
        ? 'aurelia_frontier'
        : selectedMode === 'horde'
          ? 'horde'
          : selectedMode === 'drift_bomb'
            ? 'drift_bomb'
            : selectedMode === 'rts'
              ? 'rts'
              : 'ffa';
      const hostConfig: HostedRoomConfig = {
        name: read('name').trim() || defaultConfig.name,
        map: selectedMap,
        mode: resolvedMode,
        // The frontier is an open world, not a round: no kill limit, no clock.
        persistent: isAureliaFrontierMap(selectedMap),
        killLimit: Math.max(1, Math.min(100, Number(read('killLimit')) || defaultConfig.killLimit)),
        roundDurationSec: Math.max(30, Math.min(1800, Number(read('roundDurationSec')) || defaultConfig.roundDurationSec)),
        maxPlayers: Math.max(2, Math.min(16, Number(read('maxPlayers')) || defaultConfig.maxPlayers)),
        botCount: resolvedMode === 'ffa' && !isAureliaFrontierMap(selectedMap)
          ? Math.max(0, Math.min(15, Number(read('botCount')) || 0))
          : 0,
      };
      console.log('[ServerBrowser] create hostConfig', {
        selectedMap,
        selectedMode,
        resolvedMode,
        persistent: hostConfig.persistent,
      });
      const playerName = this._resolveLocalPlayerName('Host');
      this.statusEl.textContent = `Hosting ${hostConfig.name}…`;
      
      // Resolve server URL with optional manual override
      const serverIp = read('serverIp').trim();
      const targets = this.resolveConnectionTargets(serverIp || null);
      this.resolvedHttpUrl = targets.httpUrl;
      this.resolvedWsUrl = targets.wsUrl;
      this.resolvedBackendFingerprint = this.buildBackendFingerprint(targets.httpUrl, targets.wsUrl);
      
      if (this.config.hostLobby) {
        this.config.hostLobby({
          playerName,
          config: hostConfig,
          wsUrl: targets.wsUrl,
          httpUrl: targets.httpUrl,
          backendFingerprint: this.resolvedBackendFingerprint,
        });
      } else {
        this.client.hostRoom(targets.wsUrl, playerName, hostConfig);
      }
      this._hideHostDialog();
    });
  }

  private resolveConnectionTargets(manualIp: string | null = null): { httpUrl: string; wsUrl: string } {
    const resolver = new NetworkConnectionResolver();
    const normalizedManualIp = typeof manualIp === 'string' && manualIp.trim().length > 0 ? manualIp.trim() : null;
    if (normalizedManualIp) {
      resolver.setManualServerIP(normalizedManualIp);
    }
    return {
      httpUrl: resolver.resolveHttpUrl(),
      wsUrl: resolver.resolveWebSocketUrl(),
    };
  }

  private buildBackendFingerprint(httpUrl: string, wsUrl: string): string {
    return `${httpUrl}|${wsUrl}`;
  }

  private getActiveBackendFingerprint(lobbyState: LobbyState | null): string {
    if (typeof lobbyState?.backendFingerprint === 'string' && lobbyState.backendFingerprint.trim().length > 0) {
      return lobbyState.backendFingerprint;
    }
    const fromClient = typeof (this.client as any).getServerHttpBaseUrl === 'function'
      ? (this.client as any).getServerHttpBaseUrl()
      : null;
    if (fromClient) {
      return fromClient;
    }
    return this.resolvedBackendFingerprint;
  }

  private _hideHostDialog(): void {
    this.hostingDialogVisible = false;
    this.dialogEl.style.display = 'none';
    this.dialogEl.innerHTML = '';
  }

  private _onKey(event: KeyboardEvent): void {
    if (!this.visible) return;
    if (this.hostingDialogVisible && event.key !== 'Escape') return;

    switch (event.key) {
      case 'ArrowUp':
        event.preventDefault();
        if (this.screen === 'list' && this.servers.length > 0) {
          this.selectedServerIndex = (this.selectedServerIndex - 1 + this.servers.length) % this.servers.length;
          this._updateSelection();
        }
        break;
      case 'ArrowDown':
        event.preventDefault();
        if (this.screen === 'list' && this.servers.length > 0) {
          this.selectedServerIndex = (this.selectedServerIndex + 1) % this.servers.length;
          this._updateSelection();
        }
        break;
      case 'Enter':
        event.preventDefault();
        if (this.screen === 'list') this._joinSelected();
        break;
      case ' ': 
        event.preventDefault();
        if (this.screen === 'lobby') this._handleAction('ready');
        break;
      case 'r':
      case 'R':
        if (this.screen === 'list') void this.refreshServers();
        break;
      case 'Escape':
        event.preventDefault();
        if (this.hostingDialogVisible) {
          this._hideHostDialog();
        } else if (this.screen === 'lobby') {
          this._handleAction('leave');
        } else {
          this._handleAction('close');
        }
        break;
      default:
        break;
    }
  }

  private _updateSelection(): void {
    const rows = this.contentEl.querySelectorAll('[data-row-index]');
    rows.forEach((row) => {
      const el = row as HTMLElement;
      const selected = Number(el.dataset.rowIndex) === this.selectedServerIndex;
      el.style.borderLeftColor = selected ? OGUI.borderSel : 'transparent';
      el.style.background = selected ? OGUI.bgSelected : 'transparent';
      el.style.color = selected ? OGUI.textWhite : OGUI.textSec;
    });
  }

  private _startAutoRefresh(): void {
    // Belt-and-braces with the `off()` calls in `destroy()`. `reopenToServerList`
    // and `show` are public, so a caller holding a stale reference could still
    // reach this after teardown; a repeating interval armed then would never be
    // cleared, because `_stopAutoRefresh` only runs during `destroy()`/`hide()`.
    if (this.destroyed) return;
    this._stopAutoRefresh();
    this.refreshTimer = setInterval(() => {
      if (this.screen === 'list' && !this.hostingDialogVisible) {
        void this.refreshServers();
      }
    }, 5000);
  }

  private _stopAutoRefresh(): void {
    if (this.refreshTimer) {
      clearInterval(this.refreshTimer);
      this.refreshTimer = null;
    }
  }

  private _addButton(action: string, label: string, accent = false): void {
    const button = document.createElement('div');
    button.dataset.action = action;
    button.textContent = label;
    if (accent) {
      button.style.cssText = `display:inline-block;padding:8px 20px;margin:4px 6px;border:1px solid ${OGUI.borderSel};color:${OGUI.textWhite};background:${OGUI.bgSelected};cursor:pointer;font-size:11px;letter-spacing:1px;font-weight:bold;font-family:${OGUI.font};`;
      button.addEventListener('mouseenter', () => { button.style.background = 'rgba(160,160,160,0.18)'; });
      button.addEventListener('mouseleave', () => { button.style.background = OGUI.bgSelected; });
    } else {
      button.style.cssText = `display:inline-block;padding:8px 18px;margin:4px 6px;border:1px solid ${OGUI.borderDim};color:${OGUI.textSec};cursor:pointer;font-size:11px;letter-spacing:1px;font-family:${OGUI.font};`;
      button.addEventListener('mouseenter', () => { button.style.borderColor = OGUI.border; button.style.color = OGUI.textPri; });
      button.addEventListener('mouseleave', () => { button.style.borderColor = OGUI.borderDim; button.style.color = OGUI.textSec; });
    }
    this.footerEl.appendChild(button);
  }

  private _escape(text: string): string {
    const div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
  }

  private _escapeAttribute(text: string): string {
    return this._escape(text).replace(/"/g, '&quot;');
  }

  private _applyRootStyle(): void {
    const style = this.root.style;
    style.position = 'fixed';
    style.top = '0';
    style.left = '0';
    style.width = '100vw';
    style.height = '100vh';
    style.display = 'flex';
    style.flexDirection = 'column';
    style.alignItems = 'center';
    style.justifyContent = 'center';
    style.zIndex = String(OGUI.zMenu);
    style.fontFamily = OGUI.font;
    style.backgroundColor = OGUI.bgMenu;
    style.backgroundImage = 'repeating-linear-gradient(0deg, transparent, transparent 3px, rgba(255,255,255,0.012) 3px, rgba(255,255,255,0.012) 4px)';
  }

  private _applyHeaderStyle(): void {
    const style = this.headerEl.style;
    // 20px + 4px tracking is a display size. This is a form the player fills
    // in, and the heading was competing with the server list underneath it
    // rather than labelling it.
    style.fontSize = '13px';
    style.fontWeight = 'bold';
    style.letterSpacing = '4px';
    style.color = OGUI.textHead;
    style.marginBottom = '12px';
    style.textTransform = 'uppercase';
  }

  private _applyContentStyle(): void {
    const style = this.contentEl.style;
    style.width = 'min(760px, 92vw)';
    style.maxHeight = '52vh';
    style.overflowY = 'auto';
    style.background = OGUI.bgPanel;
    style.border = `1px solid ${OGUI.border}`;
    // A real scroll container needs a hint that there is more below. The
    // server list is exactly the case where the last row used to sit flush
    // against the bottom edge with no indication that rows 6+ existed.
    style.boxShadow = OGUI_SHADOW.panel;
  }

  private _applyStatusStyle(): void {
    const style = this.statusEl.style;
    style.minHeight = '18px';
    style.marginTop = '10px';
    style.color = OGUI.textSec;
    style.fontSize = '10px';
    style.letterSpacing = '0.5px';
  }

  private _applyFooterStyle(): void {
    const style = this.footerEl.style;
    style.marginTop = '10px';
    style.display = 'flex';
    style.flexWrap = 'wrap';
    style.justifyContent = 'center';
  }

  private _applyDialogStyle(): void {
    const style = this.dialogEl.style;
    style.position = 'fixed';
    style.inset = '0';
    style.display = 'none';
    style.alignItems = 'center';
    style.justifyContent = 'center';
    style.background = 'rgba(0,0,0,0.45)';
    style.zIndex = '9101';
  }
}
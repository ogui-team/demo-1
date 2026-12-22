// @vitest-environment happy-dom
//
// This file touches the DOM, so it needs a browser environment even though
// the suite default is `node`. The default is `node` because 441 of the 638
// test files never touch the DOM, and paying ~1.5 s of happy-dom setup per
// file for a browser nothing uses was the suite's single biggest cost:
// 995 of its 2,486 CPU-seconds were `environment`.
//
// The list of files that carry this marker is EMPIRICAL - it is the set that
// fails under `--environment node` - not a scan for the word "document": a
// file can reach the DOM through a helper (the frontier world builders make
// a canvas), and a scan for the word would get that wrong in both
// directions.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { shouldSuppressRepeatedEditorCommand, UICompositionCoordinator } from '../../../../client/src/4-runtime/ui/UICompositionCoordinator';
import { DEFAULT_SCENE_ROOT_ID, PLAY_VIEWPORT_ID } from '../../../../client/src/4-runtime/runtime/RendererRebindService';

describe('UICompositionCoordinator play capture handoff', () => {
  afterEach(() => document.body.replaceChildren());

  it('classifies repeated editor commands separately from normal keypresses', () => {
    expect(shouldSuppressRepeatedEditorCommand(
      new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, repeat: true }),
    )).toBe(true)
    expect(shouldSuppressRepeatedEditorCommand(
      new KeyboardEvent('keydown', { key: 'z', ctrlKey: true }),
    )).toBe(false)
    expect(shouldSuppressRepeatedEditorCommand(
      new KeyboardEvent('keydown', { key: 'w', repeat: true }),
    )).toBe(false)
  })

  it('captures after reparenting in the initiating turn, but waits for layout before launch', async () => {
    const host = document.createElement('div');
    const canvas = document.createElement('canvas');
    host.appendChild(canvas);
    document.body.appendChild(host);
    let finishLayout!: (ready: boolean) => void;
    const layoutReady = new Promise<boolean>((resolve) => { finishLayout = resolve; });
    const bind = vi.fn(() => {
      document.body.appendChild(canvas);
      return layoutReady;
    });
    const capture = vi.fn(() => {
      expect(canvas.parentElement).toBe(document.body);
      canvas.tabIndex = 0;
      canvas.focus();
    });
    const launch = vi.fn();
    // Exercise the transition without constructing unrelated menus and docks.
    const coordinator = Object.create(UICompositionCoordinator.prototype) as any;
    coordinator.config = {
      keyboard: { isInGame: () => false, requestPlayPointerCapture: capture },
      rendererRebind: { bindSceneRootToViewport: bind },
      mainMenu: { log: vi.fn(), onFreeplay: launch },
      dockLayout: { setEditorMode: vi.fn() },
    };
    coordinator.transitionGuard = { isActive: () => false, arm: vi.fn(), releaseInputLock: vi.fn() };
    coordinator.isMenuVisible = () => false;
    coordinator.hide = vi.fn();

    const transition = coordinator.toggleEditorPlay();
    expect(bind).toHaveBeenCalledWith(DEFAULT_SCENE_ROOT_ID, PLAY_VIEWPORT_ID);
    expect(capture).toHaveBeenCalledTimes(1);
    expect(coordinator.hide).toHaveBeenCalledTimes(1);
    expect(coordinator.hide.mock.invocationCallOrder[0]).toBeLessThan(capture.mock.invocationCallOrder[0]);
    expect(document.activeElement).toBe(canvas);
    expect(launch).not.toHaveBeenCalled();
    expect(coordinator.transitionGuard.releaseInputLock).not.toHaveBeenCalled();

    finishLayout(true);
    await transition;
    expect(launch).toHaveBeenCalledWith(true);
    expect(coordinator.transitionGuard.releaseInputLock).toHaveBeenCalledTimes(1);
  });
});

describe('UICompositionCoordinator P-toggle play-only guard', () => {
  afterEach(() => document.body.replaceChildren());

  // Builds a coordinator in play with a given ENGINE gamemode and a stale
  // remembered id, and returns a spy that observes whether the REAL `openEditor`
  // ran (the thing the guard must prevent). `toggleEditorPlay` calls the method,
  // not a config stub, so the spy has to sit on the prototype.
  function setup(engineMode: string | null, remembered: string | null) {
    const openEditor = vi.spyOn(UICompositionCoordinator.prototype as any, 'openEditor')
      .mockImplementation(() => Promise.resolve());
    const coordinator = Object.create(UICompositionCoordinator.prototype) as any;
    coordinator.activeGameModeId = remembered;
    coordinator.config = {
      inGamePanel: { client: { connected: false, isFrontierSessionActive: () => false } },
      keyboard: { isInGame: () => true, isPlayInEditor: () => false, requestPlayPointerCapture: vi.fn(), setEngineMode: vi.fn() },
      mainMenu: new Proxy({
        log: vi.fn(),
        getCurrentGameMode: () => engineMode,
        getCurrentMode: () => 'play',
      }, { get: (t, p) => (p in t ? (t as any)[p] : (() => undefined)) }),
      rendererRebind: { bindSceneRootToViewport: vi.fn(() => Promise.resolve()) },
      dockLayout: { setEditorMode: vi.fn() },
      hide: vi.fn(),
    };
    coordinator.transitionGuard = { isActive: () => false, arm: vi.fn(), releaseInputLock: vi.fn() };
    coordinator.isMenuVisible = () => false;
    return { coordinator, openEditor };
  }

  // The hub/multiplayer frontier join lands through `runMultiplayerMatchLaunch`
  // and never writes `activeGameModeId` (only `menu.onLaunchMode` does). The
  // engine is still in `aurelia_frontier`. The P toggle must block using the
  // ENGINE's mode, not the stale remembered one — otherwise it opens the editor
  // on the frontier buffer with the zone rings and spawner gizmos visible.
  it('blocks P when the ENGINE is in aurelia_frontier even though the remembered id is stale', async () => {
    const { coordinator, openEditor } = setup('aurelia_frontier', null);
    await coordinator.toggleEditorPlay();
    expect(openEditor).not.toHaveBeenCalled();
  });

  it('blocks P for the persistent hub mode too', async () => {
    const { coordinator, openEditor } = setup('aurelia_hub', 'freeplay');
    await coordinator.toggleEditorPlay();
    expect(openEditor).not.toHaveBeenCalled();
  });

  it('blocks P when the engine mode flickers to null but a frontier MP session is active', async () => {
    const { coordinator, openEditor } = setup('aurelia_frontier', null);
    // Simulate the mode not being readable while a frontier MP session is live.
    (coordinator.config.mainMenu as any).getCurrentGameMode = () => null;
    coordinator.config.inGamePanel.client.isFrontierSessionActive = () => true;
    await coordinator.toggleEditorPlay();
    expect(openEditor).not.toHaveBeenCalled();
  });

  it('still allows P into the editor for a non-Aurelia mode', async () => {
    const { coordinator, openEditor } = setup('freeplay', 'freeplay');
    await coordinator.toggleEditorPlay();
    expect(openEditor).toHaveBeenCalledTimes(1);
  });
});

describe('UICompositionCoordinator character-host lobby handoff', () => {
  afterEach(() => document.body.replaceChildren());

  it('constructs the server browser before hosting a character', async () => {
    // THE REGRESSION THIS LOCKS.
    //
    // The lobby the host lands in is rendered by `ServerBrowser._renderLobby`,
    // and the listener that reveals it (`connected` → reveal) is registered in
    // the ServerBrowser CONSTRUCTOR — which is lazy. The character-host path
    // deliberately skips `showServerBrowser()` (the host wants a frontier, not
    // the room list), but that skip also skipped the construction, so the
    // host's JOIN_ACK had no UI consumer: menu hidden, engine in `lobby`
    // state, no level built — a grey viewport, and a room the host could only
    // see from a second browser.
    const onHostLobby = vi.fn();
    const coordinator = Object.create(UICompositionCoordinator.prototype) as any;
    // `configureMainMenu` wires ~25 menu setters and reads an equal number of
    // providers off `config.mainMenu`. None of them run during this test — only
    // the `onHostCharacter` registration matters — so both surfaces are Proxies
    // that answer any method with a no-op, and the one handler under test is
    // captured rather than stubbed.
    const noop = () => undefined;
    coordinator.config = {
      serverBrowser: {
        httpUrl: 'http://localhost:8080',
        wsUrl: 'ws://localhost:8080',
        onHostLobby,
        onJoinLobby: vi.fn(),
      },
      mainMenu: new Proxy({}, { get: () => noop }) as any,
    };
    let releaseBrowser!: () => void;
    const browserReady = new Promise<void>((resolve) => { releaseBrowser = resolve; });
    coordinator.ensureServerBrowser = vi.fn(() => browserReady);

    const handlers = new Map<string, Function>();
    const menu = new Proxy({}, {
      get: (_target, prop) => prop === 'onHostCharacter'
        ? (cb: Function) => { handlers.set('host', cb); }
        : noop,
    }) as any;

    coordinator.configureMainMenu(menu);
    handlers.get('host')!({ name: 'Vaelen' });

    // Not synchronously: the browser must exist before the socket opens.
    expect(onHostLobby).not.toHaveBeenCalled();

    releaseBrowser();
    await browserReady;
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(coordinator.ensureServerBrowser).toHaveBeenCalledTimes(1);
    expect(coordinator.ensureServerBrowser.mock.invocationCallOrder[0])
      .toBeLessThan(onHostLobby.mock.invocationCallOrder[0]);
    expect(onHostLobby).toHaveBeenCalledTimes(1);
    expect(onHostLobby).toHaveBeenCalledWith(expect.objectContaining({ playerName: 'Vaelen' }));
  });

  it('hosts the frontier with the frontier own mode and the persistent flag', async () => {
    // THE FFA BUG, and the timer that came with it.
    //
    // The PLAY ONLINE → character → HOST AURELIA FRONTIER path hardcoded
    // `mode: 'ffa'` while hosting `aurelia_frontier`. The server took that at face
    // value, so the lobby header read `MODE FFA` on a frontier and the round
    // ruleset that mode names came with it — including the round timer that
    // eventually ended a world with one player declared the winner of it.
    //
    // The mode is derived from the map (`CHARACTER_HOST_MODE`), not written as a
    // second literal, so this asserts both halves of one answer: the map, and the
    // mode that map carries.
    const onHostLobby = vi.fn();
    const coordinator = Object.create(UICompositionCoordinator.prototype) as any;
    const noop = () => undefined;
    coordinator.config = {
      serverBrowser: {
        httpUrl: 'http://localhost:8080',
        wsUrl: 'ws://localhost:8080',
        onHostLobby,
        onJoinLobby: vi.fn(),
      },
      mainMenu: new Proxy({}, { get: () => noop }) as any,
    };
    let releaseBrowser!: () => void;
    const browserReady = new Promise<void>((resolve) => { releaseBrowser = resolve; });
    coordinator.ensureServerBrowser = vi.fn(() => browserReady);

    const handlers = new Map<string, Function>();
    const menu = new Proxy({}, {
      get: (_target, prop) => prop === 'onHostCharacter'
        ? (cb: Function) => { handlers.set('host', cb); }
        : noop,
    }) as any;

    coordinator.configureMainMenu(menu);
    handlers.get('host')!({ name: 'Vaelen' });
    releaseBrowser();
    await browserReady;
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(onHostLobby).toHaveBeenCalledTimes(1);
    const payload = onHostLobby.mock.calls[0][0];
    expect(payload.config.map).toBe('aurelia_frontier');
    expect(payload.config.mode).toBe('aurelia_frontier');
    // The second half of the same bug. `persistent` is what tells the server this is a
    // world rather than a match — no round clock, no kill limit, and no teardown when
    // the room empties. It is NOT expressible as `killLimit: 0` because the server
    // clamps that to 1 and a zeroed `roundDurationSec` to 30, so a host asking for
    // "no limit" would get an arena that ended on the first kill.
    expect(payload.config.persistent).toBe(true);
  });

  // The phase-1 bootloader and the runtime bootstrap must agree on the MP handoff
  // hook name. If they drift, the bootloader's `startAureliaMultiplayer` finds no
  // `__joinSharedRoomOnline` after bootstrapping and silently logs "hook missing"
  // — which would put the player back on the LOCAL singleplayer build (the exact
  // "play online is slow and not the shared room" bug). This reads both sources
  // and pins the shared name.
  it('phase-1 bootloader and runtime bootstrap share the MP handoff hook name', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const root = path.resolve(__dirname, '../../../../');
    const bootloader = fs.readFileSync(path.join(root, 'client/src/bootloader.menu.ts'), 'utf8');
    const bootstrap = fs.readFileSync(
      path.join(root, 'client/src/4-runtime/runtime/bootstrapClientRuntime.ts'),
      'utf8',
    );
    expect(bootloader).toContain('__joinSharedRoomOnline');
    expect(bootstrap).toContain('__joinSharedRoomOnline');
    // And the bootloader must NOT route the character join back to the local
    // singleplayer launch (that is the original bug: "play online" built the
    // frontier locally instead of joining the shared room).
    expect(bootloader).not.toMatch(/onJoinCharacter[\s\S]{0,400}startLaunchMode\(['"]aurelia_frontier['"]/);
  });
});

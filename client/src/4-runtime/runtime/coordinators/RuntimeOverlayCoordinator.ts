import * as Engine from '@engine/4-runtime/runtime/foundation/Engine';
import { gameBus } from '@engine/1-kernel/core/public-api';
import type { DebugManager } from '../../diagnostics/debug/DebugManager';
import type { RuntimeDiagnosticsCoordinator } from '../../diagnostics/debug/RuntimeDiagnosticsCoordinator';
import type { RuntimeMetricsReporter } from '../../diagnostics/debug/RuntimeMetricsReporter';
import type { GameAudioManager } from '../../../2-systems/gameplay/systems/audio/GameAudioManager';
import type { HUDSystem } from '../../../2-systems/gameplay/systems/HUDSystem';
import type { SpawnSystem } from '../../../2-systems/gameplay/systems/spawning/SpawnSystem';
import type { InventorySystem } from '../../../2-systems/gameplay/systems/inventory/InventorySystem';
import type { WeaponSystem } from '../../../2-systems/gameplay/systems/combat/WeaponSystem';
import type { PrefabSystem } from '../../../2-systems/gameplay/systems/spawning/PrefabSystem';
import type { WorldObjectAuthorityService } from '../../../2-systems/gameplay/game/WorldObjectAuthorityService';
import type { UndoRedoSystem } from '@engine/1-kernel/core/public-api';
import type { SaveLoadManager } from '@engine/1-kernel/core/public-api';
import type { ReplaySystem } from '@engine/1-kernel/core/public-api';
import type { MultiplayerClient } from '../../../3-network/network/MultiplayerClient';
import type { NetworkSyncSystem } from '../../../3-network/network/NetworkSyncSystem';
import type { GameModeManager } from '../../../2-systems/gameplay/game/GameModeManager';
import type { RoundState } from '@shared/contracts';
import type { GameModeSystem } from '../../../2-systems/gameplay/game/GameModeSystem';
import type { UICompositionCoordinator } from '../../ui/UICompositionCoordinator';
import type { RuntimeIssueInspector } from '../../ui/RuntimeIssueInspector';
import type { Scoreboard } from '../../ui/Scoreboard';
import type { NetGraph } from '../../ui/NetGraph';
import type { DeathScreenActions, HitFeedback } from '../../ui/HitFeedback';
import type { StatusMovementDebugPanel } from '../../diagnostics/debug/StatusMovementDebugPanel';
import type { EditorMenu } from '../../editor/EditorMenu';
import type { RuntimeAuxiliaryAssembly } from '../RuntimeAuxiliaryAssembly';
import type { ClientWorldRuntimeCoordinator } from './ClientWorldRuntimeCoordinator';
import { startDayNightCycle, readDayNightOptions } from './DayNightCycleRuntime';
import { startAtmosphericSky, readAtmosphericSkyOptions } from './AtmosphericSkyRuntime';
import { HubBackdropVariantTracker, createHubBackdropVariantSelector } from '@engine/2-systems/render/2d/HubBackdropVariant';
import { getActiveBootstrapProfile } from '../bootstrap/BootstrapProfiles';
// Type-only, so it erases at compile time and adds no runtime edge to the
// spawning system. Imported rather than restated: the inline copy of this shape
// is what drifted out of sync with the implementation in the first place.
import type { ArmPoseDebugReport } from '../../../2-systems/gameplay/systems/spawning/DummyEnemySystem';

interface RuntimeLaunchActions {
  startLocalFreeplay(): void;
  startEngineShowcase(): void;
  startScriptedLevel(levelId: string): void;
  startLaunchMode(modeId: 'freeplay' | 'sandbox' | 'horde' | 'aurelia_frontier' | 'drift_bomb' | 'rts', options: { mapId: string; roundLengthSeconds: number; botCount: number }): void;
  hostMultiplayer(config: {
    playerName: string;
    roomName: string;
    map: string;
    mode?: 'ffa' | 'horde' | 'drift_bomb';
    killLimit: number;
    roundDurationSec: number;
    maxPlayers: number;
    botCount?: number;
    forceStart: boolean;
  }): void;
  joinMultiplayer(config: { playerName: string; roomId: string | null; autoReady: boolean }): void;
}

interface RuntimeOverlayCoordinatorConfig {
  debugManager: DebugManager;
  engineController: { registerSystems(systems: unknown): void; is(state: string): boolean };
  modeManager: { registerListener(listener: { onEnterPlay(): void; onEnterEditor(): void }): void } | null;
  mpClient: MultiplayerClient;
  runtimeDiagnosticsCoordinator: RuntimeDiagnosticsCoordinator;
  liveCullingSystem: {
    getDiagnostics(): Record<string, unknown>;
    isEnabled(): boolean;
    setEnabled(enabled: boolean): void;
  };
  gameHUD: HUDSystem;
  audioManager: GameAudioManager;
  gameModeManager: GameModeManager;
  engineGameModes: GameModeSystem;
  runtimeMetricsReporterRef: () => RuntimeMetricsReporter | null;
  buildRuntimeIssueSnapshot: () => Record<string, unknown>;
  physicsSystem: {
    getBodyIds(): string[];
  };
  getActiveRuntimePlayerId: () => string | null;
  syncLocalPlayerToAuthoritativeSpawn: (position: { x: number; y: number; z: number }, rotation?: { x: number; y: number; z: number }) => void;
  worldObjectAuthorityService: WorldObjectAuthorityService;
  spawnSystem: SpawnSystem;
  inventorySystem: InventorySystem;
  weaponSystem: WeaponSystem;
  /**
   * Only for `getArmPoseDebug()`, which is the console's read on the mob pose
   * systems. Structural rather than the concrete class because the coordinator
   * does not need to know what a `DummyEnemySystem` is beyond that one call.
   */
  /**
   * Structural on purpose: the coordinator needs exactly one call, and does not
   * otherwise care what a DummyEnemySystem is. The ROW SHAPE is not repeated
   * here, though - it is imported. That literal used to be maintained in three
   * places at once and drifted in all three, which is how the build ended up
   * rejecting a class whose body computed every field correctly.
   */
  dummyEnemySystem: {
    getArmPoseDebug(): ArmPoseDebugReport;
  };
  undoRedoSystem: UndoRedoSystem;
  prefabSystem: PrefabSystem;
  saveLoadManager: SaveLoadManager | null;
  replaySystem: ReplaySystem;
  networkSyncSystem: NetworkSyncSystem;
  editorMenu: EditorMenu | null;
  syncEditorPrefabLibrary: () => void;
  setLastEditorSnapshot: (snapshot: unknown) => void;
  search: string;
  serverHttpUrl: string;
  serverWsUrl: string;
  launchActions: RuntimeLaunchActions;
  createUiCompositionCoordinator: () => UICompositionCoordinator | Promise<UICompositionCoordinator>;
  auxiliaryAssemblyRef: () => RuntimeAuxiliaryAssembly;
  worldRuntime: ClientWorldRuntimeCoordinator;
  /**
   * The mount system, for the console's `/mount` command. Optional: every
   * non-frontier mode runs without one, and `/mount` says so rather than
   * throwing at registration time.
   */
  mountSystem?: {
    toggle(): 'summon' | 'dismiss' | 'disabled' | 'refused';
    summon(): boolean;
    dismiss(): boolean;
    isMounted(): boolean;
    getVariant(): string | null;
  } | null;
}

export class RuntimeOverlayCoordinator {
  private readonly config: RuntimeOverlayCoordinatorConfig;
  private scoreboard: Scoreboard | null = null;
  private scoreboardPromise: Promise<Scoreboard> | null = null;
  private netGraph: NetGraph | null = null;
  private netGraphPromise: Promise<NetGraph> | null = null;
  private hitFeedbackInstance: HitFeedback | null = null;
  private hitFeedbackPromise: Promise<HitFeedback> | null = null;
  private uiCompositionCoordinator: UICompositionCoordinator | null = null;
  private uiCompositionCoordinatorPromise: Promise<UICompositionCoordinator> | null = null;
  private runtimeIssueInspector: RuntimeIssueInspector | null = null;
  private runtimeIssueInspectorPromise: Promise<RuntimeIssueInspector> | null = null;
  private statusMovementDebugPanel: StatusMovementDebugPanel | null = null;
  private statusMovementDebugPanelPromise: Promise<StatusMovementDebugPanel> | null = null;
  private roundPhaseBannerEl: HTMLDivElement | null = null;
  private roundPhaseBannerHideTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly roundPhaseDisposers: Array<() => void> = [];
  private readonly runtimeDisposers: Array<() => void> = [];
  private deathScreenActions: DeathScreenActions | null = null;
  /** Suppresses the wave/main-menu death buttons for non-wave game modes. */
  private deathActionsSuppressed = false;
  /** Chooses the hub backdrop from the player's position, never from camera rotation. */
  private readonly backdropVariantTracker = new HubBackdropVariantTracker();

  constructor(config: RuntimeOverlayCoordinatorConfig) {
    this.config = config;

    this.runtimeDisposers.push((gameBus as any).on('offline_return_to_main_menu_requested', () => {
      Engine.setAppState('menu');
      this.withUiCompositionCoordinator((coordinator) => {
        coordinator.show();
      }, 'offline_return_to_main_menu_requested');
    }));
  }

  getScoreboardBridge() {
    return {
      show: (): void => {
        void this.ensureScoreboard().then((instance) => {
          instance.show();
        });
      },
      hide: (): void => {
        this.scoreboard?.hide();
      },
      destroy: (): void => {
        this.scoreboard?.destroy();
      },
    };
  }

  /** Open the map/room editor from the main menu. Lazily builds the UI composition coordinator if needed. */
  async openEditor(options: { preserveActiveLevel?: boolean } = {}): Promise<void> {
    const coordinator = await this.ensureUiCompositionCoordinator();
    await coordinator.openEditor(options);
  }

  /**
   * Build the Aurelia frontier as a static editor world.
   *
   * `buildPersistentHub` mounts the generated hub (terrain, trees, lake, set
   * pieces), registers spawn points and sets it as the active level group — but
   * it does NOT start gameplay, a player, mobs or the frontier HUD. The regular
   * editor can then open on it with the flycam.
   */
  async buildAureliaHubForEditor(): Promise<void> {
    await this.config.worldRuntime.buildPersistentHub('aurelia_hub_editor');
  }

  /**
   * Generate a mode's world, capture it, and open the editor on it.
   *
   * The phase-1 menu's "OPEN IN EDITOR" action needs this: the editor's
   * `aurelia_frontier` map slot is a saved level (often empty), while the real
   * frontier is generated by the world builder. This builds the generated world,
   * captures it into the editor buffer, then enters the editor.
   */
  async openGeneratedModeInEditor(modeId: string, options: { mapId: string; roundLengthSeconds: number; botCount: number }): Promise<void> {
    const coordinator = await this.ensureUiCompositionCoordinator();
    await coordinator.openGeneratedModeInEditor(modeId, options);
  }

  getNetGraphBridge() {
    return {
      toggle: (): void => {
        void this.ensureNetGraph().then((instance) => {
          instance.toggle();
        });
      },
      isVisible: (): boolean => this.netGraph?.isVisible() ?? false,
      update: (): void => {
        this.netGraph?.update();
      },
      destroy: (): void => {
        this.netGraph?.destroy();
      },
    };
  }

  getHitFeedbackBridge() {
    return {
      showHitMarker: (isKill: boolean): void => {
        void this.ensureHitFeedback().then((instance) => {
          instance.showHitMarker(isKill);
        });
      },
      showDamageTaken: (amount: number, options?: { direction?: 'front' | 'back' | 'left' | 'right' | null }): void => {
        void this.ensureHitFeedback().then((instance) => {
          instance.showDamageTaken(amount, options);
        });
      },
      showKillConfirm: (targetId: string): void => {
        void this.ensureHitFeedback().then((instance) => {
          instance.showKillConfirm(targetId);
        });
      },
      showDeathScreen: (killedById: string): void => {
        void this.ensureHitFeedback().then((instance) => {
          instance.showDeathScreen(killedById);
        });
      },
      setDeathActions: (actions: DeathScreenActions | null): void => {
        this.deathScreenActions = actions;
        if (this.hitFeedbackInstance) {
          this.hitFeedbackInstance.setDeathActions(actions);
        }
      },
      setDeathActionsSuppressed: (suppressed: boolean): void => {
        this.deathActionsSuppressed = suppressed;
        if (this.hitFeedbackInstance) {
          this.hitFeedbackInstance.setDeathActionsSuppressed(suppressed);
        }
      },
      hideDeathScreen: (): void => {
        this.hitFeedbackInstance?.hideDeathScreen();
      },
      // The crosshair belongs to HUDSystem, so this is the HUD's decision to make and
      // is routed there — NOT to `HitFeedback`. That layer used to write
      // `display` on the HUD's element by id, and because it is constructed lazily
      // on the first connected shot and used to be seeded with `false`, the first
      // hit marker took the reticle with it: shoot something, lose your aim
      // point. `HUDSystem.setCrosshairVisible` owns the state, so a mode switch
      // no longer silently undoes the caller's decision either.
      setCrosshairVisible: (visible: boolean): void => {
        this.config.gameHUD.setCrosshairVisible(visible);
      },
      update: (dt: number): void => {
        this.hitFeedbackInstance?.update(dt);
      },
      destroy: (): void => {
        this.hitFeedbackInstance?.destroy();
      },
    };
  }

  getRuntimeIssueInspectorBridge() {
    return {
      update: (): void => {
        this.runtimeIssueInspector?.update();
      },
    };
  }

  setInGameMode(mode: 'play' | 'editor' | 'spectator'): void {
    this.withUiCompositionCoordinator((coordinator) => {
      coordinator.setInGameMode(mode);
    }, 'setInGameMode');
  }

  attachInGameModePanelClient(hosted: boolean): void {
    this.withUiCompositionCoordinator((coordinator) => {
      coordinator.attachInGameModePanelClient(hosted);
    }, 'attachInGameModePanelClient');
  }

  showServerBrowser(): void {
    this.withUiCompositionCoordinator((coordinator) => coordinator.showServerBrowser(), 'showServerBrowser');
  }

  reopenServerBrowserToList(status: string): void {
    this.withUiCompositionCoordinator(
      (coordinator) => void coordinator.reopenServerBrowserToList(status),
      'reopenServerBrowserToList',
    );
  }

  prewarmPersistedServerBrowser(): void {
    this.withUiCompositionCoordinator((coordinator) => {
      coordinator.prewarmPersistedServerBrowser();
    }, 'prewarmPersistedServerBrowser');
  }

  buildRuntimeIssueSnapshot(): Record<string, unknown> {
    return this.config.buildRuntimeIssueSnapshot();
  }

  startRuntimeUi(): void {
    // INIT-001: fullscreen is NEVER requested at startup. Automatic fullscreen
    // is a user-gesture-only capability: the browser rejects an unsolicited
    // request, and the old fallback that retried on the first pointerdown/keydown
    // hijacked the player's very first interaction of the session to grab their
    // viewport. The only path into fullscreen is now `DisplayController`'s
    // gesture-gated `requestFullscreen()` (client/src/2-systems/render), called
    // from whatever settings or menu control the player invokes.
    this.installRoundPhaseBanner();
    // Day/night cycle — OPT-IN via `?daynight=1` (and `?daynight_speed=<n>`).
    // Off by default so no session changes unless a world asks for it; deterministic
    // (driven by the fixed game-loop delta, not wall clock); unsubscribed on dispose
    // so a rebuilt engine does not leave a second driver running.
    //
    // Stood down when the atmospheric sky is enabled: the sky's world tandem already
    // drives the same sun/moon directions through the same shared model
    // (`computeSunMoonDirections`), and TWO writers of one value is how a brighter
    // one starts overwriting a darker one mid-frame — the "later pass silently
    // undid it" shape in AGENTS.md §3. One writer at a time, chosen here.
    const dayNight = readDayNightOptions(this.config.search);
    // Atmospheric sky: DEFAULT ON since the sprint merges.
    //
    // hud's sprint made it opt-in (`?sky=1`) while it was being wired up; the
    // platform owner's expectation — and the pre-sprint behaviour — is that the
    // sky is simply there, including over the menu before a world loads. The
    // gate moves rather than the wiring: `?sky=0` opts out, and
    // `?sky_weather=`/`?sky_time=`/`?sky_moon=` still override through hud's
    // own reader. It is safe to leave on because the sky is now the SINGLE
    // writer of the atmosphere: the second, unwired coordinator that used to
    // sit in ClientWorldRuntimeCoordinator (construction-time defaults, no
    // time-of-day ever set, a black dome over the wired one) is gone.
    const skyEnabled = new URLSearchParams(this.config.search).get('sky') !== '0';
    const skyOptions = readAtmosphericSkyOptions(this.config.search);
    if (dayNight.enabled && skyEnabled) {
      console.info(
        '[RuntimeOverlayCoordinator] ?daynight=1 with the atmospheric sky active (default on unless ?sky=0): '
        + 'the plain day/night driver is stood down, because the sky tandem drives the same shared sun/moon '
        + 'model (one writer).',
      );
    } else if (dayNight.enabled) {
      this.runtimeDisposers.push(startDayNightCycle(dayNight));
    }
    // Atmospheric night sky + volumetric clouds — ON BY DEFAULT now.
    // `?sky_weather=<id>&sky_time=<0..1>&sky_moon=<0..1>` override the preset.
    // `?sky=0` turns it off. The dome is camera-anchored (floating-origin safe)
    // and its teardown runs on dispose. `startAtmosphericSky` ALSO starts the
    // world-lighting tandem (fog, background, ambient, the world directional
    // aimed at the shared sun/moon model) — the two halves are one feature.
    this.runtimeDisposers.push(startAtmosphericSky({
      ...skyOptions,
      enabled: skyEnabled,
      // Hub world: the 2D backdrop layer sits behind the 3D clear, so show it
      // as a 3D sky instead of the procedural dome. Any other mode keeps the dome.
      backdropSky: () => getActiveBootstrapProfile().id === 'hub',
      // The hub quad is region-correlated: ocean/forest/high-mountain/lowland,
      // chosen from the player's position with a hold period so it never flips
      // on a graze or on camera rotation. Injected so 2-systems stays layer-pure.
      backdropVariant: createHubBackdropVariantSelector({
        getLocalPlayerPosition: () => {
          const entity = this.config.worldRuntime.getLocalPlayerEntity?.();
          const position = entity?.getPosition?.();
          return position ? { x: position.x, y: position.y, z: position.z } : null;
        },
        getCameraPosition: () => {
          const camera = Engine.getEngineCamera();
          return camera ? { x: camera.position.x, y: camera.position.y, z: camera.position.z } : null;
        },
        tracker: this.backdropVariantTracker,
      }),
      // The reader's own `enabled` path selects `clear_night`; without this
      // fallback a default-on sky (no query param at all) would keep the
      // coordinator's `clear_day` construction default and read as "the sky
      // came back but the night didn't".
      weather: skyOptions.weather ?? 'clear_day',
      reportDarkness: (darkness) => {
        this.config.worldRuntime?.getEnvironmentController()?.reportTandemDarkness(darkness);
      },
      onTandemTeardown: () => {
        this.config.worldRuntime?.getEnvironmentController()?.setTandemActive(false);
      },
    }));
    // Establish the initial app state before lazy UI loading can race debug autostart.
    if (this.config.engineController.is('boot') && !(window as any).__pendingAureliaLaunch) {
      Engine.setAppState('menu');
    }
    void this.ensureScoreboard().then((instance) => {
      instance.hide();
    }).catch((error) => {
      console.error('[RuntimeOverlayCoordinator] Failed to preload scoreboard', error);
    });

    this.withUiCompositionCoordinator((coordinator) => {
      coordinator.startRuntimeUi(this.config.search, {
        ...this.config.launchActions,
        openEditor: () => {
          (async () => {
            const coordinator = await this.config.createUiCompositionCoordinator();
            coordinator.openEditor();
          })();
        },
      });
      const autoStartMode = new URLSearchParams(this.config.search).get('autostart');
      if (autoStartMode === 'driftbomb' || autoStartMode === 'driftbomb_debug') {
        console.info('[RuntimeOverlayCoordinator] Suppressing main menu for Drift Bomb autostart');
        return;
      }
      // Auto-show the menu so the player sees NEXUS ENGINE immediately after the
      // TITAN bootloader fades out — no ESC press required on first load.
      //
      // EXCEPT when the phase-1 menu handed off into this boot (`__phase1MenuHandoff`,
      // set by bootloader.menu.ts for both the game launch and the editor entry).
      // That menu hid itself BEFORE the handoff, and this deferred `show()` lands
      // seconds later — after `openEditor()` has already bound the viewport and
      // set the input context to 'editor'. Popping the front-end menu here sat it
      // over the editor with the whole screen in 'ui' context, which reads as
      // "the editor is stuck behind a menu I cannot close" and the launches hid
      // the menu again on entering play — the editor enters play later, so this
      // is the only flow where the race was visible. The flag is CONSUMED here,
      // not cleared by the setter: this callback fires once per runtime boot and
      // can land at any point after the setter runs, so clearing at the setter
      // would reopen the race window.
      if ((window as any).__phase1MenuHandoff) {
        delete (window as any).__phase1MenuHandoff;
      } else {
        coordinator.show();
      }
    }, 'startRuntimeUi');
  }

  registerLazyBindings(): void {
    void this.ensureStatusMovementDebugPanel().catch((error) => {
      console.error('[App] Failed to load status movement debug panel', error);
    });

    void import('../../diagnostics/debug/registerMainDebugBindings')
      .then(({ registerMainDebugBindings }) => {
        registerMainDebugBindings({
          debugManager: this.config.debugManager,
          engineController: this.config.engineController,
          engineGameModes: this.config.engineGameModes,
          mpClient: this.config.mpClient,
          gameHUD: this.config.gameHUD,
          netGraph: this.getNetGraphBridge(),
          runtimeDiagnosticsCoordinator: this.config.runtimeDiagnosticsCoordinator,
          liveCullingSystem: this.config.liveCullingSystem,
          getAutoHealthChannelSync: () => this.config.auxiliaryAssemblyRef().getAutoHealthChannelSync(),
          setAutoHealthChannelSync: (enabled: boolean) => {
            this.config.auxiliaryAssemblyRef().setAutoHealthChannelSync(enabled);
          },
          syncHealthChannels: () => {
            this.config.auxiliaryAssemblyRef().syncHealthChannels();
          },
          getHealthChannelHpSummary: () => this.config.worldRuntime.getHealthChannelHpSummary(),
          getHealthChannelShieldSummary: () => this.config.worldRuntime.getHealthChannelShieldSummary(),
          getHealthChannelGasSummary: () => this.config.worldRuntime.getHealthChannelGasSummary(),
          getRuntimeReplicationSampleSummary: () => {
            const sample = this.config.runtimeMetricsReporterRef()?.getLastSample();
            if (!sample) return 'no sample';
            return `${sample.sessionId ?? 'n/a'} | WO ${sample.worldObjectCount} | VR ${sample.visibleRenderables} | ${sample.replicationUpdatesPerTick} upd/tick`;
          },
          getRuntimeReplicationCorrelationSummary: () => {
            const sample = this.config.runtimeMetricsReporterRef()?.getLastSample();
            if (!sample) return 'no sample';
            const bytesPerWorldObject = sample.worldObjectCount > 0 ? Math.round(sample.snapshotBytesPerSnapshot / sample.worldObjectCount) : null;
            const bytesPerRenderable = sample.visibleRenderables > 0 ? Math.round(sample.snapshotBytesPerSnapshot / sample.visibleRenderables) : null;
            const updatesPerActor = sample.actorReplicationCount > 0 ? (sample.replicationUpdatesPerTick / sample.actorReplicationCount).toFixed(2) : null;
            return `B/WO ${bytesPerWorldObject ?? 'n/a'} | B/VR ${bytesPerRenderable ?? 'n/a'} | Upd/Actor ${updatesPerActor ?? 'n/a'}`;
          },
          audioManager: this.config.audioManager,
          gameModeManager: this.config.gameModeManager,
        });
      })
      .catch((error) => {
        console.error('[App] Failed to load main debug bindings', error);
      });

    void import('../../diagnostics/debug/registerDeveloperConsoleCommands')
      .then(({ registerDeveloperConsoleCommands }) => {
        registerDeveloperConsoleCommands({
          spawnSystem: this.config.spawnSystem,
          worldObjectAuthorityService: this.config.worldObjectAuthorityService,
          inventorySystem: this.config.inventorySystem,
          weaponSystem: this.config.weaponSystem,
          dummyEnemySystem: this.config.dummyEnemySystem,
          undoRedoSystem: this.config.undoRedoSystem,
          prefabSystem: this.config.prefabSystem,
          saveLoadManager: this.config.saveLoadManager,
          setLastEditorSnapshot: this.config.setLastEditorSnapshot,
          syncEditorPrefabLibrary: this.config.syncEditorPrefabLibrary,
          getActiveRuntimePlayerId: this.config.getActiveRuntimePlayerId,
          syncLocalPlayerToAuthoritativeSpawn: this.config.syncLocalPlayerToAuthoritativeSpawn,
          editorMenu: this.config.editorMenu,
          netGraph: this.getNetGraphBridge(),
          runtimeIssueInspector: {
            toggle: () => {
              this.withRuntimeIssueInspector((inspector) => {
                inspector.toggle();
              }, 'toggleIssueInspector');
            },
          },
          buildRuntimeIssueSnapshot: this.config.buildRuntimeIssueSnapshot,
          replaySystem: this.config.replaySystem,
          getReplaySessionId: () => this.config.mpClient.roomId || `session_${Engine.time.now()}`,
          engineGameModes: this.config.engineGameModes,
          networkSyncSystem: this.config.networkSyncSystem,
          mountSystem: this.config.mountSystem,
          statusMovementDebug: {
            togglePanel: () => {
              void this.ensureStatusMovementDebugPanel().then((panel) => {
                panel.toggle();
              });
            },
            getState: () => this.config.auxiliaryAssemblyRef().getStatusMovementDebugState(),
            setConfig: (patch) => this.config.auxiliaryAssemblyRef().setStatusMovementDebugConfig(patch),
            reset: () => this.config.auxiliaryAssemblyRef().resetStatusMovementDebugConfig(),
          },
        });
      })
      .catch((error) => {
        console.error('[App] Failed to load developer console commands', error);
      });
  }

  installIssueInspectorHotkey(): void {
    if (typeof window === 'undefined') return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'F8' || this.runtimeIssueInspector) return;
      event.preventDefault();
      this.withRuntimeIssueInspector((inspector) => {
        inspector.toggle();
      }, 'issueInspectorHotkey');
    };
    window.addEventListener('keydown', onKeyDown);
    this.runtimeDisposers.push(() => {
      window.removeEventListener('keydown', onKeyDown);
    });
  }

  installValidationHook(): void {
    (window as unknown as { validateEngine?: () => Promise<unknown> }).validateEngine = () => import('../../diagnostics/debug/SystemValidator')
      .then(({ validateEngineRuntime }) => validateEngineRuntime({
        getPlayControllerBoundEntityId: () => Engine.getPlayController()?.getBoundEntityId() ?? null,
        hasEntity: (entityId: string) => !!Engine.getEntityManager()?.getEntity(entityId),
        getHudPlayerId: () => this.config.gameHUD.getPlayerId() ?? null,
        getMultiplayerPlayerId: () => this.config.mpClient.playerId || null,
        getSelectionEntityId: () => Engine.getSelectionSystem()?.getSelected() ?? null,
        clearSelection: () => Engine.getSelectionSystem()?.clearSelection(),
      }));
  }

  installMemoryValidationHook(): void {
    (window as unknown as { validateEngineMemory?: () => Promise<unknown> }).validateEngineMemory = () => import('../../diagnostics/debug/SystemValidator')
      .then(({ validateEngineMemory }) => validateEngineMemory({
        getActiveEntityIds: () => Engine.getEntityManager()?.getActiveEntityIds() ?? [],
        getEntityDiagnostics: () => Engine.getEntityManager()?.getDiagnostics() ?? null,
        getEntityLeakMetadata: (entityId: string) => Engine.getEntityManager()?.getLeakMetadata(entityId) ?? null,
        getPhysicsBodyIds: () => this.config.physicsSystem.getBodyIds(),
      }));
  }

  installStatusMovementDebugHook(): void {
    (window as unknown as {
      statusMovementDebug?: {
        getState: () => unknown;
        probe: () => Record<string, unknown>;
        setConfig: (patch: Record<string, unknown>) => unknown;
        reset: () => unknown;
        togglePanel: () => void;
      };
    }).statusMovementDebug = {
      getState: () => this.config.auxiliaryAssemblyRef().getStatusMovementDebugState(),
      probe: () => ({
        localPlayer: this.config.buildRuntimeIssueSnapshot()['localPlayer'] ?? null,
        networkSync: this.config.buildRuntimeIssueSnapshot()['networkSync'] ?? null,
        statusMovement: this.config.auxiliaryAssemblyRef().getStatusMovementDebugState(),
      }),
      setConfig: (patch) => this.config.auxiliaryAssemblyRef().setStatusMovementDebugConfig(patch),
      reset: () => this.config.auxiliaryAssemblyRef().resetStatusMovementDebugConfig(),
      togglePanel: () => {
        void this.ensureStatusMovementDebugPanel().then((panel) => {
          panel.toggle();
        });
      },
    };
  }

  destroy(): void {
    if (this.roundPhaseBannerHideTimer) {
      Engine.timer.clearTimeout(this.roundPhaseBannerHideTimer);
      this.roundPhaseBannerHideTimer = null;
    }
    while (this.roundPhaseDisposers.length > 0) {
      this.roundPhaseDisposers.pop()?.();
    }
    while (this.runtimeDisposers.length > 0) {
      this.runtimeDisposers.pop()?.();
    }
    this.roundPhaseBannerEl?.remove();
    this.roundPhaseBannerEl = null;
    this.scoreboard?.destroy();
    this.scoreboard = null;
    this.scoreboardPromise = null;
    this.hitFeedbackInstance?.destroy();
    this.hitFeedbackInstance = null;
    this.hitFeedbackPromise = null;
    this.uiCompositionCoordinator?.destroy();
    this.uiCompositionCoordinator = null;
    this.uiCompositionCoordinatorPromise = null;
    this.netGraph?.destroy();
    this.netGraph = null;
    this.netGraphPromise = null;
    this.runtimeIssueInspector?.destroy();
    this.runtimeIssueInspector = null;
    this.runtimeIssueInspectorPromise = null;
    this.statusMovementDebugPanel?.destroy();
    this.statusMovementDebugPanel = null;
    this.statusMovementDebugPanelPromise = null;

    if (typeof window !== 'undefined') {
      const overlayWindow = window as unknown as {
        validateEngine?: () => Promise<unknown>;
        validateEngineMemory?: () => Promise<unknown>;
        statusMovementDebug?: unknown;
      };
      delete overlayWindow.validateEngine;
      delete overlayWindow.validateEngineMemory;
      delete overlayWindow.statusMovementDebug;
    }
  }

  private ensureScoreboard(): Promise<Scoreboard> {
    if (this.scoreboard) return Promise.resolve(this.scoreboard);
    if (!this.scoreboardPromise) {
      this.scoreboardPromise = import('../../ui/Scoreboard').then(({ Scoreboard }) => {
        const instance = new Scoreboard(Engine.getStateManagerInstance()!);
        this.scoreboard = instance;
        return instance;
      });
    }
    return this.scoreboardPromise;
  }

  private ensureNetGraph(): Promise<NetGraph> {
    if (this.netGraph) return Promise.resolve(this.netGraph);
    if (!this.netGraphPromise) {
      this.netGraphPromise = import('../../ui/NetGraph').then(({ NetGraph }) => {
        const instance = new NetGraph(() => this.config.mpClient.getDebugStats());
        this.netGraph = instance;
        return instance;
      });
    }
    return this.netGraphPromise;
  }

  private ensureHitFeedback(): Promise<HitFeedback> {
    if (this.hitFeedbackInstance) return Promise.resolve(this.hitFeedbackInstance);
    if (!this.hitFeedbackPromise) {
      this.hitFeedbackPromise = import('../../ui/HitFeedback').then(({ HitFeedback }) => {
        const instance = new HitFeedback({ enableLogging: false });
        instance.mount(Engine.getEngineCamera()!);
        instance.setDeathActions(this.deathScreenActions);
        instance.setDeathActionsSuppressed(this.deathActionsSuppressed);
        this.hitFeedbackInstance = instance;
        return instance;
      });
    }
    return this.hitFeedbackPromise;
  }

  private ensureUiCompositionCoordinator(): Promise<UICompositionCoordinator> {
    if (this.uiCompositionCoordinator) {
      return Promise.resolve(this.uiCompositionCoordinator);
    }
    // Cache the in-flight promise so concurrent callers (e.g. prewarmPersistedServerBrowser
    // and startRuntimeUi both called synchronously from bootstrapRuntime) share a single
    // instantiation and never produce two coordinators, two DOM trees, or two keyboard handlers.
    if (!this.uiCompositionCoordinatorPromise) {
      this.uiCompositionCoordinatorPromise = Promise.resolve(this.config.createUiCompositionCoordinator())
        .then((coordinator) => {
          this.uiCompositionCoordinator = coordinator;
          coordinator.setGameplayHudHider(() => {
            this.config.gameHUD.hide();
            // The compass is a separate DOM overlay, not part of HUDSystem.
            if (typeof document !== 'undefined') {
              document.getElementById('aurelia-compass-hud')?.remove();
            }
          });
          this.uiCompositionCoordinatorPromise = null;
          this.config.engineController.registerSystems({ mainMenu: coordinator });
          return coordinator;
        })
        .catch((error) => {
          this.uiCompositionCoordinatorPromise = null;
          throw error;
        });
    }
    return this.uiCompositionCoordinatorPromise;
  }

  private ensureRuntimeIssueInspector(): Promise<RuntimeIssueInspector> {
    if (this.runtimeIssueInspector) {
      return Promise.resolve(this.runtimeIssueInspector);
    }
    if (!this.runtimeIssueInspectorPromise) {
      this.runtimeIssueInspectorPromise = import('../../ui/RuntimeIssueInspector')
        .then(({ RuntimeIssueInspector }) => {
          const inspector = new RuntimeIssueInspector({
            hotkey: 'F8',
            getSnapshot: this.config.buildRuntimeIssueSnapshot,
          });
          this.runtimeIssueInspector = inspector;
          return inspector;
        })
        .catch((error) => {
          this.runtimeIssueInspectorPromise = null;
          throw error;
        });
    }
    return this.runtimeIssueInspectorPromise;
  }

  private ensureStatusMovementDebugPanel(): Promise<StatusMovementDebugPanel> {
    if (this.statusMovementDebugPanel) {
      return Promise.resolve(this.statusMovementDebugPanel);
    }
    if (!this.statusMovementDebugPanelPromise) {
      this.statusMovementDebugPanelPromise = import('../../diagnostics/debug/StatusMovementDebugPanel')
        .then(({ StatusMovementDebugPanel }) => {
          const panel = new StatusMovementDebugPanel({
            getState: () => this.config.auxiliaryAssemblyRef().getStatusMovementDebugState(),
            setConfig: (patch) => this.config.auxiliaryAssemblyRef().setStatusMovementDebugConfig(patch),
            reset: () => this.config.auxiliaryAssemblyRef().resetStatusMovementDebugConfig(),
          });
          this.statusMovementDebugPanel = panel;
          return panel;
        })
        .catch((error) => {
          this.statusMovementDebugPanelPromise = null;
          throw error;
        });
    }
    return this.statusMovementDebugPanelPromise;
  }

  private withUiCompositionCoordinator(
    action: (coordinator: UICompositionCoordinator) => void | Promise<void>,
    context: string,
  ): void {
    void this.ensureUiCompositionCoordinator()
      .then(action)
      .catch((error) => {
        console.error(`[App] Failed to load UICompositionCoordinator during ${context}`, error);
      });
  }

  private withRuntimeIssueInspector(
    action: (inspector: RuntimeIssueInspector) => void | Promise<void>,
    context: string,
  ): void {
    void this.ensureRuntimeIssueInspector()
      .then(action)
      .catch((error) => {
        console.error(`[App] Failed to load RuntimeIssueInspector during ${context}`, error);
      });
  }

  private installRoundPhaseBanner(): void {
    if (typeof document === 'undefined' || this.roundPhaseBannerEl) return;

    const banner = document.createElement('div');
    banner.style.position = 'fixed';
    banner.style.top = '18%';
    banner.style.left = '50%';
    banner.style.transform = 'translate(-50%, -12px)';
    banner.style.padding = '14px 24px';
    banner.style.border = '1px solid rgba(255, 255, 255, 0.55)';
    banner.style.background = 'rgba(18, 24, 30, 0.72)';
    banner.style.backdropFilter = 'blur(10px)';
    banner.style.color = '#f3efe2';
    banner.style.fontFamily = 'Georgia, Times New Roman, serif';
    banner.style.fontSize = '30px';
    banner.style.letterSpacing = '0.18em';
    banner.style.textTransform = 'uppercase';
    banner.style.textShadow = '0 0 18px rgba(255, 240, 180, 0.35)';
    banner.style.opacity = '0';
    banner.style.pointerEvents = 'none';
    banner.style.transition = 'opacity 140ms ease, transform 140ms ease';
    banner.style.zIndex = '2147483646';
    document.body.appendChild(banner);
    this.roundPhaseBannerEl = banner;

    const onRoundPhaseChanged = ({ round, nextPhase }: { round: RoundState; nextPhase: string }): void => {
      // A persistent world has no round, so it has no phase to announce —
      // hosting a frontier used to flash this banner at the player for a match
      // that never starts and never ends. The server still RUNS an inert round
      // (its sync is what carries the client lifecycle from 'loading' to
      // 'active', so suppressing the round itself would strand the session in
      // loading); `round.persistent` rides on every ROUND_START and snapshot
      // precisely so presentation can tell the two apart. Every server-side
      // round decision checks it — `advanceActiveRoundClock`,
      // `hasReachedKillLimit` in `server/src/session/roundLifecycle.ts` — and
      // this banner is the client-side presentation's own check.
      if (round.persistent === true) return;
      if (nextPhase === 'starting') {
        this.showRoundPhaseBanner('GAME START');
      } else if (nextPhase === 'round_end') {
        this.showRoundPhaseBanner('ROUND OVER');
      }
    };

    this.config.gameModeManager.on('round_phase_changed', onRoundPhaseChanged);
    this.roundPhaseDisposers.push(() => {
      this.config.gameModeManager.off('round_phase_changed', onRoundPhaseChanged);
    });
  }

  private showRoundPhaseBanner(message: string): void {
    if (!this.roundPhaseBannerEl) return;
    this.roundPhaseBannerEl.textContent = message;
    this.roundPhaseBannerEl.style.opacity = '1';
    this.roundPhaseBannerEl.style.transform = 'translate(-50%, 0)';
    if (this.roundPhaseBannerHideTimer) {
      Engine.timer.clearTimeout(this.roundPhaseBannerHideTimer);
    }
    this.roundPhaseBannerHideTimer = Engine.timer.setTimeout(() => {
      if (!this.roundPhaseBannerEl) return;
      this.roundPhaseBannerEl.style.opacity = '0';
      this.roundPhaseBannerEl.style.transform = 'translate(-50%, -12px)';
      this.roundPhaseBannerHideTimer = null;
    }, 1700);
  }
}
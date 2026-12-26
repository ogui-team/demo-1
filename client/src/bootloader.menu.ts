/**
 * Menu-only boot entry.
 *
 * Loads the minimal rendering kernel and the main menu UI, then lazy-loads
 * the full game runtime only when the player clicks "Play". This keeps the
 * time-to-main-menu small: the player sees the menu immediately instead of
 * waiting for all game systems (physics, combat, multiplayer, world builder,
 * etc.) to parse and initialize.
 *
 * Boot sequence:
 *   1. bootstrapMinimalRuntime(canvas) — Three.js scene, camera, renderer,
 *      state manager, network sync system (kernel only, no game systems)
 *   2. Render MainMenu — immediately interactive
 *   3. On "Play" click — dynamic import of bootloader.game, then
 *      bootstrapClientRuntime() to start the game
 */

import { bootstrapMinimalRuntime } from './4-runtime/runtime/bootstrapMinimalRuntime';
import {
  initStudioAssetPreview,
  parseStudioModeUrl,
} from './4-runtime/runtime/bootstrap/studioMode';
import { AURELIA_FRONTIER_MAP_ID } from '@shared/contracts';
import type { ICharacterProfile } from './2-systems/gameplay/systems/frontier/FrontierContracts';
import * as Engine from '@engine/4-runtime/runtime/foundation/Engine';
import type { GameModeLaunchOptions } from './4-runtime/ui/MainMenu';
import './4-runtime/runtime/UpdateManager';
import { flightRecorder } from '@engine/4-runtime/runtime/foundation/state/FlightRecorder';
import { OGUI, OGUI_MOTION, OGUI_RADIUS } from '@engine/2-systems/render/ui/OGUITheme';
import { DisplayController } from '@engine/2-systems/render/DisplayController';
import { getScene } from '@engine/2-systems/render/Scene';
import { getPerspectiveCamera } from '@engine/2-systems/render/Camera';
import { ErrorBoundary, setErrorBoundary } from '@engine/4-runtime/runtime/foundation/ErrorBoundary';
import { createCrashDialog, createErrorPanel } from '@engine/4-runtime/ui/ErrorPanel';
import { LoginVista, getLoginVista } from '@engine/4-runtime/runtime/login/LoginVista';
import { saveMap } from '@engine/4-runtime/runtime/foundation/Engine';
import {
  applyPersistedAnalyticsConsent,
  getAnalyticsConsent,
  setAnalyticsConsent,
} from './4-runtime/analytics/AnalyticsConsent';
import { startAnalyticsGateway } from './4-runtime/analytics/AnalyticsGateway';
import { startEditorBootProfiler, markEditorBootPhase, finishEditorBoot } from '@engine/4-runtime/editor/EditorBootProfiler';
import { getEngineLogger } from '@engine/0-foundation/logging/EngineLogger';
import { setCorridorLogger } from '@engine/1-kernel/core/public-api';
import { registerHmrBoundary } from './4-runtime/runtime/hmr/HmrBoundary';
import { showLoadingScreen, setLoadingProgress, hideLoadingScreenAfterDelay, yieldToFrame } from '@engine/4-runtime/ui/AureliaLoadingScreen';

// EDITOR-BOOT DIAGNOSTIC: log any main-thread task longer than 100ms with its
// duration. The "editor takes minutes" stall is a long synchronous task AFTER
// the boot phases (which are already timed), and the long-task API is the only
// way to see it without a full profiler. The `name` is usually "self", so pair
// it with the surrounding console lines (content pipeline / gltf cache).
if (typeof window !== 'undefined' && typeof PerformanceObserver !== 'undefined') {
  try {
    const longTaskObserver = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        const duration = (entry as PerformanceEntry).duration;
        if (duration >= 100) {
          console.warn(`[LongTask] ${duration.toFixed(0)}ms (${entry.name})`); // console-allow: editor-boot diagnostic
        }
      }
    });
    longTaskObserver.observe({ entryTypes: ['longtask'] });
  } catch {
    // Long-task API unavailable — the diagnostic is best-effort.
  }
}

interface BootMetricEntry {
  key: 'kernel_init_start' | 'kernel_init_end' | 'extended_init_start' | 'extended_init_end';
  timestamp: number;
}

interface TelemetryCrashDump {
  timestamp: string;
  message: string;
  stack: string;
  url: string;
  userAgent: string;
  gpuVendor: string;
  gpuRenderer: string;
  flightRecorder: Array<{ timestamp: number; eventType: string; details: Record<string, string | number | boolean | null> }>;
  phase: string;
}

declare global {
  interface Window {
    __showMainMenuFirst?: boolean;
    __boot_metrics?: BootMetricEntry[];
    __triggerEngineDebugCrash?: () => void;
    __Engine?: { getWebGLContextInfo?: () => { vendor: string; renderer: string } | null };
  }
}

const CRASH_DUMP_KEY = 'engine_emergency_crash_dump';
const CRASH_AUTOSAVE_SLOT = 'crash-autosave';

export function createAnalyticsConsentControl(): HTMLElement {
  const container = document.createElement('div');
  Object.assign(container.style, {
    marginTop: '18px',
    display: 'flex',
    alignItems: 'center',
    gap: '8px',
    justifyContent: 'center',
  });

  const checkbox = document.createElement('input');
  checkbox.type = 'checkbox';
  checkbox.id = 'bootloader-analytics-optin';
  applyPersistedAnalyticsConsent();
  checkbox.checked = getAnalyticsConsent() === 'granted';

  const label = document.createElement('label');
  label.htmlFor = checkbox.id;
  label.textContent = 'Enable telemetry and diagnostics';
  Object.assign(label.style, {
    fontSize: '10px',
    color: OGUI.textSec,
    cursor: 'pointer',
    letterSpacing: '0.5px',
  });

  checkbox.addEventListener('change', () => {
    setAnalyticsConsent(checkbox.checked);
    flightRecorder.recordAction('telemetry_consent_changed', { optIn: checkbox.checked });
  });

  container.appendChild(checkbox);
  container.appendChild(label);
  return container;
}

function getActiveWebGLInfo(): { vendor: string; renderer: string } | null {
  try {
    return window.__Engine?.getWebGLContextInfo?.() ?? null;
  } catch {
    return null;
  }
}

function readPendingCrashDumps(): string[] {
  try {
    const raw = localStorage.getItem(CRASH_DUMP_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed.filter((entry): entry is string => typeof entry === 'string');
    }
    return [raw];
  } catch {
    return [];
  }
}

function writePendingCrashDumps(dumps: string[]): void {
  try {
    if (dumps.length === 0) {
      localStorage.removeItem(CRASH_DUMP_KEY);
      return;
    }
    localStorage.setItem(CRASH_DUMP_KEY, JSON.stringify(dumps));
  } catch {
    console.warn('[Bootloader] Unable to persist the crash dump queue to localStorage.');
  }
}

function persistCrashDump(payload: string): void {
  const pending = readPendingCrashDumps();
  if (!pending.includes(payload)) {
    pending.push(payload);
  }
  writePendingCrashDumps(pending);
}

async function sendCrashDump(payload: string): Promise<boolean> {
  try {
    const response = await fetch('/api/diagnostics/crash', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: payload,
      keepalive: true,
    });
    if (!response.ok) {
      console.warn(`[Bootloader] Crash dump rejected with status ${response.status}.`);
      persistCrashDump(payload);
      return false;
    }
    return true;
  } catch (error) {
    console.warn('[Bootloader] Crash dump send failed:', error);
    persistCrashDump(payload);
    return false;
  }
}

function handleFatalCrash(reason: unknown): void {
  try {
    const message = reason instanceof Error ? reason.message : String(reason);
    const stack = reason instanceof Error ? reason.stack ?? String(reason) : new Error(String(reason)).stack ?? String(reason);
    const gpuInfo = getActiveWebGLInfo();
    const crashDump: TelemetryCrashDump = {
      timestamp: new Date().toISOString(),
      message,
      stack,
      url: typeof window !== 'undefined' ? window.location.href : 'unknown',
      userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : 'unknown',
      gpuVendor: gpuInfo?.vendor ?? 'unknown',
      gpuRenderer: gpuInfo?.renderer ?? 'unknown',
      flightRecorder: flightRecorder.getEntries(),
      phase: bootloaderState.phase,
    };
    const payload = JSON.stringify(crashDump);
    void sendCrashDump(payload);
  } catch (error) {
    console.error('[Bootloader] Fatal crash pipeline failed:', error);
  }
}

function initializeGlobalCrashHandlers(): void {
  if (typeof window === 'undefined') return;

  window.addEventListener('error', (event) => {
    const reason: unknown = event.error ?? (event.message ? event.message : null);
    if (reason === null) return;
    errorBoundary.react(reason);
  });

  window.addEventListener('unhandledrejection', (event) => {
    errorBoundary.react(event.reason);
  });

  window.__triggerEngineDebugCrash = () => {
    throw new Error('Debug Crash Triggered');
  };
}

async function deliverCachedCrashDump(): Promise<void> {
  if (typeof localStorage === 'undefined') return;
  const pending = readPendingCrashDumps();
  if (pending.length === 0) return;

  const sendPromise = (async (): Promise<void> => {
    const delivered = new Set<string>();
    for (const payload of pending) {
      const ok = await sendCrashDump(payload);
      if (ok) delivered.add(payload);
    }
    const remaining = readPendingCrashDumps().filter((payload) => !delivered.has(payload));
    writePendingCrashDumps(remaining);
  })();

  await Promise.race([sendPromise, new Promise((resolve) => setTimeout(resolve, 3000))]);
}

interface BootloaderState {
  phase: 'initializing' | 'ready' | 'error';
  error: Error | null;
  startTime: number;
}

const bootloaderState: BootloaderState = {
  phase: 'initializing',
  error: null,
  startTime: performance.now(),
};

function saveCrashState(): boolean {
  try {
    return saveMap(CRASH_AUTOSAVE_SLOT);
  } catch (error) {
    console.error('[Bootloader] The crash autosave failed:', error);
    return false;
  }
}

async function retryBoot(): Promise<void> {
  await bootloader();
}

function returnToMainMenu(): void {
  try {
    window.location.reload();
  } catch (error) {
    console.error('[Bootloader] The client could not be restarted at the main menu:', error);
  }
}

function isBootScreenActive(): boolean {
  const ui = document.getElementById('bootloader-ui');
  if (!ui) return false;
  return ui.style.display !== 'none' && ui.style.opacity !== '0';
}

const errorBoundary = new ErrorBoundary({
  showPanel: (context) => {
    if (isBootScreenActive()) {
      showErrorModal(context.error, context.retry);
      return undefined;
    }
    const panel = createErrorPanel({
      onRetry: context.retry,
      onReturnToMenu: context.returnToMenu,
    });
    panel.show(
      context.error.message,
      context.stateSaved ? 'Your progress was saved' : 'Your progress could not be saved',
    );
    return panel;
  },
  reportCrash: (error) => {
    handleFatalCrash(error);
  },
  onRetry: () => retryBoot(),
  onReturnToMenu: () => returnToMainMenu(),
  saveState: () => saveCrashState(),
});

setErrorBoundary(errorBoundary);
initializeGlobalCrashHandlers();

function createBootloaderUI(): HTMLElement {
  const container = document.createElement('div');
  container.id = 'bootloader-ui';
  Object.assign(container.style, {
    position: 'fixed',
    top: '0',
    left: '0',
    width: '100%',
    height: '100%',
    background: OGUI.bgMenu,
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    justifyContent: 'center',
    fontFamily: OGUI.font,
    color: OGUI.textPri,
    zIndex: '9999',
  });

  const content = document.createElement('div');
  Object.assign(content.style, {
    textAlign: 'center',
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    gap: '18px',
    padding: '24px',
    minWidth: 'min(420px, 86vw)',
  });

  const title = document.createElement('h1');
  title.textContent = 'TITAN';
  Object.assign(title.style, {
    fontSize: '22px',
    fontWeight: 'bold',
    margin: '0',
    letterSpacing: '10px',
    paddingLeft: '10px',
    color: OGUI.textWhite,
  });

  const message = document.createElement('p');
  message.id = 'bootloader-message';
  message.textContent = 'Initializing kernel...';
  Object.assign(message.style, {
    fontSize: '11px',
    margin: '0',
    color: OGUI.textSec,
    letterSpacing: '1px',
    minHeight: '1.2em',
  });

  const track = document.createElement('div');
  track.id = 'bootloader-progress-track';
  Object.assign(track.style, {
    position: 'relative',
    width: '100%',
    height: '3px',
    background: OGUI.bgSunken,
    border: `1px solid ${OGUI.borderDim}`,
    borderRadius: OGUI_RADIUS.pill,
    overflow: 'hidden',
  });

  const progress = document.createElement('div');
  progress.id = 'bootloader-progress';
  Object.assign(progress.style, {
    position: 'absolute',
    left: '0',
    top: '0',
    height: '100%',
    width: '0%',
    background: OGUI.textHead,
    transition: `width ${OGUI_MOTION.base} ${OGUI_MOTION.ease}`,
  });
  track.appendChild(progress);
  content.appendChild(track);

  const phaseRow = document.createElement('div');
  Object.assign(phaseRow.style, {
    display: 'flex',
    justifyContent: 'space-between',
    width: '100%',
    fontSize: '10px',
    color: OGUI.textDim,
    letterSpacing: '1px',
  });

  const phaseLabel = document.createElement('div');
  phaseLabel.id = 'bootloader-phase';
  phaseLabel.textContent = 'Phase 1/2: Kernel';

  const percentElement = document.createElement('div');
  percentElement.id = 'bootloader-percent';
  percentElement.textContent = '0%';

  phaseRow.appendChild(phaseLabel);
  phaseRow.appendChild(percentElement);
  content.appendChild(phaseRow);

  content.appendChild(title);
  content.appendChild(message);
  content.appendChild(createAnalyticsConsentControl());
  container.appendChild(content);

  return container;
}

function updateBootloaderMessage(message: string, phase?: string) {
  const msgEl = document.getElementById('bootloader-message');
  const progressEl = document.getElementById('bootloader-progress');
  const phaseEl = document.getElementById('bootloader-phase');
  const percentEl = document.getElementById('bootloader-percent');

  if (msgEl) msgEl.textContent = message;
  if (phaseEl && phase) phaseEl.textContent = phase;

  if (progressEl && phase) {
    const match = /Phase\s+(\d+)\s*\/\s*(\d+)/i.exec(phase);
    if (match) {
      const step = Number(match[1]);
      const total = Number(match[2]);
      if (Number.isFinite(step) && Number.isFinite(total) && total > 0) {
        const fraction = Math.max(0, Math.min(1, step / total));
        progressEl.style.width = `${fraction * 100}%`;
        if (percentEl) percentEl.textContent = `${Math.round(fraction * 100)}%`;
      }
    }
  }

  console.log(`[Titan Boot] ${message}${phase ? ` (${phase})` : ''}`);
}

function showErrorModal(
  error: Error,
  onRetry: () => Promise<void>
) {
  const ui = document.getElementById('bootloader-ui');
  if (!ui) return;

  const content = ui.querySelector('div');
  if (!content) return;

  content.textContent = '';
  Object.assign(content.style, {
    textAlign: 'center',
    maxWidth: '520px',
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    gap: '14px',
  });

  const dialog = createCrashDialog({
    id: 'boot-error-dialog',
    title: 'Boot failed',
    headline: 'The client could not finish starting.',
    detail: error.message,
    actions: [
      {
        label: 'Retry boot',
        busyLabel: 'Retrying',
        primary: true,
        onSelect: async () => {
          console.log('[Titan Boot] Retrying...');
          bootloaderState.error = null;
          await onRetry();
        },
      },
    ],
  });

  content.appendChild(dialog.element);
}

/**
 * Main bootloader sequence — menu-only.
 *
 * Phase 1: Initialize the minimal rendering kernel.
 * Phase 2: Render the main menu. The full game runtime is lazy-loaded on Play.
 */
export async function bootloader() {
  const previousBootloaderListener = (window as any).__titanBootloaderDOMContentLoadedListener;
  if (typeof previousBootloaderListener === 'function') {
    document.removeEventListener('DOMContentLoaded', previousBootloaderListener);
    delete (window as any).__titanBootloaderDOMContentLoadedListener;
  }

  try {
    const nocache = typeof window !== 'undefined'
      ? new URLSearchParams(window.location.search).get('nocache') === '1'
      : false;
    if (nocache && sessionStorage.getItem('__nocacheDone') !== '1') {
      sessionStorage.setItem('__nocacheDone', '1');
      window.location.reload();
      return;
    }
  } catch {
    // Ignore; nocache is a debugging convenience, never a boot blocker.
  }

  try {
    const bootloaderStartTime = performance.now();
    window.__boot_metrics = window.__boot_metrics || [];
    window.__boot_metrics.push({ key: 'kernel_init_start', timestamp: bootloaderStartTime });

    errorBoundary.reset();

    void deliverCachedCrashDump().catch((error) => {
      console.warn('[Bootloader] Cached crash dump delivery failed:', error);
    });

    // The corridor logger is wired HERE, at boot entry, before any phase can
    // log. Ported from the deleted bootloader.ts, which was the only call
    // site — without it kernel systems log into the void on the menu path.
    setCorridorLogger({
      debug: (message) => getEngineLogger().debug('Core', message),
      info: (message) => getEngineLogger().info('Core', message),
      warn: (message) => getEngineLogger().warn('Core', message),
      error: (message, error) => getEngineLogger().error('Core', message, error),
      group: (label) => getEngineLogger().group('Core', label),
      groupEnd: () => getEngineLogger().groupEnd(),
    });

    // Phase 1: Find canvas
    const canvas = document.getElementById('canvas') as HTMLCanvasElement | null;
    if (!canvas) {
      throw new Error('Canvas element not found in DOM');
    }

    // Phase 1.5: Mobile landscape lock
    if (typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches === true) {
      try {
        await new DisplayController(canvas).lockOrientation('landscape');
      } catch (error) {
        console.warn('[Bootloader] Mobile orientation lock declined, continuing unlocked', {
          reason: error instanceof Error ? error.message : String(error),
        });
      }
    }

    // Studio mode URL flag: `?studio=asset&id=<id>&seed=<n>` — the standalone
    // asset preview owns the page and the canvas; the engine kernel, the
    // main menu, and every HUD surface are never booted on this route.
    const studioMode = parseStudioModeUrl(window.location.search);
    if (studioMode.enabled && studioMode.assetId) {
      try {
        initStudioAssetPreview(canvas, window.location.search);
      } catch (error) {
        // The initializer already set window.__studioError and logged loudly;
        // swallow here so the crash UI does not cover the error readout.
        bootloaderState.phase = 'error';
        bootloaderState.error = error instanceof Error ? error : new Error(String(error));
      }
      return;
    }

    // Phase 2: Show loading UI
    const previousBootUi = document.getElementById('bootloader-ui');
    if (previousBootUi && previousBootUi.parentElement) {
      previousBootUi.parentElement.removeChild(previousBootUi);
    }
    const bootUi = createBootloaderUI();
    document.body.appendChild(bootUi);
    updateBootloaderMessage('Initializing kernel...', 'Phase 1/2: Kernel');

    // Phase 3: Initialize minimal runtime (kernel only)
    bootloaderState.phase = 'initializing';
    await bootstrapMinimalRuntime(canvas);

    // Start the render loop now. `bootstrapMinimalRuntime` registers the render
    // callbacks but does not start the loop itself, and nothing else starts it
    // for the main menu — without this the canvas never paints and the menu
    // shows a grey/dark screen even though the DOM is interactive.
    Engine.startEngineLoop();

    // Build the main-menu backdrop here rather than waiting for the lazy
    // full-runtime load. `bootstrapClientRuntime` only constructs the LoginVista
    // when "Play" is clicked, which is too late for the menu's first frame.
    // Reusing the scene/camera the kernel already created keeps one backdrop
    // instance for the whole session, driven by `FrontEndCameraStage`.
    const loginVistaScene = getScene();
    const loginVistaCamera = getPerspectiveCamera();
    if (loginVistaScene !== null && loginVistaCamera !== null) {
      const loginVista = new LoginVista(loginVistaScene, loginVistaCamera);
      loginVista.attachToCameraStage();
    }

    const kernelReadyTime = performance.now();
    const bootloaderToKernelTime = kernelReadyTime - bootloaderStartTime;
    window.__boot_metrics.push({ key: 'kernel_init_end', timestamp: kernelReadyTime });

    console.log(`[Titan Boot] Bootloader → Kernel: ${bootloaderToKernelTime.toFixed(0)}ms`);
    updateBootloaderMessage('Kernel initialized. Opening Main Menu...', 'Phase 2/2: Main Menu');
    bootloaderState.phase = 'ready';

    // Render the main menu immediately. The game runtime is NOT loaded yet.
    const { MainMenu } = await import('./4-runtime/ui/MainMenu');
    const menu = new MainMenu({ showOnCreate: true });

    // Tell the backdrop which picture each screen wants. Injected here because
    // the LoginVista is constructed above (before the menu exists), so the menu
    // cannot import it directly. `null` at construction is expected — the menu
    // resolves it on every screen change.
    menu.setBackdropComposition((composition) => {
      getLoginVista()?.setComposition(composition);
    });

    // The phase-1 menu is constructed without the runtime's
    // UICompositionCoordinator, which is the only other caller of
    // setMapListProvider. Without this the editor/map picker has no maps at all
    // — the screen renders and every row is missing. The built-ins are the same
    // list the runtime composition uses.
    menu.setLevelProvider(() => []);
    menu.setMapListProvider(() => {
      const maps = Engine.listMaps();
      return Array.from(new Set([
        ...maps,
        'forest_arena',
        'map_default',
        'aurelia_frontier',
        'drift_bomb_debug_map',
        'drift_bomb_classic',
      ]));
    });

    // Hide the bootloader UI now that the menu is visible.
    const bootUiEl = document.getElementById('bootloader-ui');
    if (bootUiEl) {
      bootUiEl.style.transition = 'opacity 400ms ease';
      bootUiEl.style.opacity = '0';
      bootUiEl.style.pointerEvents = 'none';
      setTimeout(() => { bootUiEl.style.display = 'none'; }, 600);
    }

    // Wire menu actions to lazy-load the full game runtime.
    const startGame = async (launchMode?: { modeId: string; options: GameModeLaunchOptions }) => {
      const isAurelia = launchMode?.modeId === AURELIA_FRONTIER_MAP_ID;
      if (isAurelia) {
        (window as any).__pendingAureliaLaunch = true;
      }
      // This menu (the phase-1 front end) is handing off into the runtime boot.
      // The runtime's deferred boot auto-show must not force its own MainMenu
      // open on top of whatever this handoff launches — see the consumption
      // site in RuntimeOverlayCoordinator.startRuntimeUi. Consumed there.
      (window as any).__phase1MenuHandoff = true;
      updateBootloaderMessage('Starting game...', 'Phase 2/2: Game');
      const { bootstrapExtendedRuntime } = await import(/* webpackChunkName: "game-runtime", webpackMode: "lazy-once" */ './4-runtime/runtime/bootstrapClientRuntime');
      await bootstrapExtendedRuntime();
      menu.hide();

      const glc = (window as any).__gameLaunchCoordinator;
      if (!glc || typeof glc.startLaunchMode !== 'function') {
        console.error('[Bootloader] Game launch coordinator not available after runtime bootstrap');
        return;
      }

      if (isAurelia) {
        try {
          glc.startLaunchMode('aurelia_frontier', {
            mapId: 'aurelia_frontier',
            roundLengthSeconds: 0,
            botCount: 0,
          });
          delete (window as any).__pendingAureliaLaunch;
          // Ensure state stays in_game after async operations settle.
          setTimeout(() => {
            Engine.setAppState('in_game');
          }, 500);
        } catch (e) {
          console.error('[Bootloader] Failed to launch Aurelia:', e);
          delete (window as any).__pendingAureliaLaunch;
        }
        return;
      }

      const modeId = launchMode?.modeId ?? 'freeplay';
      const options = launchMode?.options ?? {};
      try {
        glc.startLaunchMode(modeId, options);
      } catch (e) {
        console.error('[Bootloader] Failed to launch mode:', modeId, e);
      }
    };

    menu.onFreeplay(startGame);
    menu.onQuickStart(startGame);
    menu.onLaunchMode((modeId, options) => {
      void startGame({ modeId, options: options ?? {} });
    });
    // "OPEN IN EDITOR" on a generated mode (Aurelia Frontier): load the full
    // runtime, then build the world, capture it and enter the editor. Without
    // this wiring the launch-screen action called a null callback and nothing
    // happened — the editor's `aurelia_frontier` saved level is empty, so the
    // player read the whole thing as a barren map.
    menu.onOpenModeInEditor((modeId, options) => {
      (window as any).__phase1MenuHandoff = true;
      updateBootloaderMessage('Opening editor…', 'Phase 2/2: Game');
      void (async () => {
        const { bootstrapExtendedRuntime } = await import(/* webpackChunkName: "game-runtime", webpackMode: "lazy-once" */ './4-runtime/runtime/bootstrapClientRuntime');
        await bootstrapExtendedRuntime();
        menu.hide();
        const overlay = (window as any).__runtimeOverlayCoordinator;
        if (overlay && typeof overlay.openGeneratedModeInEditor === 'function') {
          await overlay.openGeneratedModeInEditor(modeId, options);
        } else if (overlay && typeof overlay.openEditor === 'function') {
        await overlay.openEditor({ preserveActiveLevel: true });
        }
      })();
    });
    // In the code-split flow, ENTER/HOST AURELIA HUB and PLAY ONLINE join the
    // SHARED multiplayer frontier (not a local singleplayer copy). The old code
    // ran `startLaunchMode('aurelia_frontier')` here, which boots the local
    // singleplayer world — that is why "play online" built the whole map
    // locally instead of joining the room, and why it was slow. After the full
    // runtime is bootstrapped we hand the character join to the multiplayer path
    // via the runtime's MP hook, which is the same path the extended runtime
    // menu's character sheet uses. Both join and host go to the shared room (it
    // hosts when empty), so neither builds a local world.
    const startAureliaMultiplayer = (profile: ICharacterProfile): Promise<void> => {
      (window as any).__phase1MenuHandoff = true;
      return (async () => {
        const { bootstrapExtendedRuntime } = await import(/* webpackChunkName: "game-runtime", webpackMode: "lazy-once" */ './4-runtime/runtime/bootstrapClientRuntime');
        await bootstrapExtendedRuntime();
        menu.hide();
        const name = profile?.name ?? 'Guest';
        const join = (window as any).__joinSharedRoomOnline;
        if (typeof join === 'function') {
          await join(name);
        } else {
          console.error('[Bootloader] MP frontier hook missing after bootstrap');
        }
      })();
    };
    menu.onJoinCharacter((profile) => {
      void startAureliaMultiplayer(profile);
    });
    menu.onHostCharacter((profile) => {
      void startAureliaMultiplayer(profile);
    });
    menu.onOpenMultiplayer(startGame);
    // NOTE: `menu.onOpenEditor` is a single-slot setter (MainMenu.onOpenEditor),
    // so registering it twice silently keeps only the LAST handler. The editor is
    // opened by the `openEditor` registration below — do NOT add a second one
    // here; that is exactly how the earlier lightweight "fast" path went dead.

    // Open the map/room editor from the main menu. The editor needs the full
    // game runtime (world build service, docking layout, editor tools), so
    // bootstrap it lazily here rather than at menu boot — then hand off to the
    // runtime overlay coordinator's editor entry point.
    const openEditor = async (): Promise<void> => {
      // Phase-1 handoff: same flag the launch path sets. Without it the
      // runtime's deferred boot auto-show popped the runtime's own MainMenu
      // over the editor seconds after `openEditor()` had finished — the menu
      // trapped the editor (show() flips the input context to 'ui') and the
      // player read the whole thing as "glitched". Consumed at the show site.
      (window as any).__phase1MenuHandoff = true;

      // Measure every phase of the boot. This is the debug tool for "opening
      // the editor takes forever": the report lands on window.__editorBootMetrics
      // and in the console as a table.
      startEditorBootProfiler();

      // A REAL, visible loading screen. `updateBootloaderMessage` writes into
      // `#bootloader-ui`, which was hidden above (display:none) — so it rendered
      // nowhere and the whole multi-second boot looked frozen.
      showLoadingScreen();
      setLoadingProgress({ label: 'Loading editor runtime', progress: 0.15 });
      await yieldToFrame();

      try {
        const { bootstrapExtendedRuntime } = await import(/* webpackChunkName: "game-runtime", webpackMode: "lazy-once" */ './4-runtime/runtime/bootstrapClientRuntime');
        markEditorBootPhase('chunk_load');

        setLoadingProgress({ label: 'Booting engine systems', progress: 0.45 });
        await bootstrapExtendedRuntime();
        markEditorBootPhase('runtime_bootstrap');

        menu.hide();
        const overlay = (window as any).__runtimeOverlayCoordinator;
        if (!overlay || typeof overlay.openEditor !== 'function') {
          console.error('[Bootloader] Runtime overlay coordinator not available after runtime bootstrap');
          return;
        }

        // Open an EMPTY editor by default so the user can build the world
        // themselves. The Aurelia frontier is generated only by the per-mode
        // "OPEN IN EDITOR" action (onOpenModeInEditor) — NOT here. Crucially we
        // do NOT restore the last active world buffer here: if the previous
        // session ended in the Aurelia hub, restoring it would open the editor
        // on the hub and "Play" would spawn the player there instead of in the
        // gameplay scene. A clean editor gets the neutral preview instead.
        setLoadingProgress({ label: 'Preparing empty editor', progress: 0.8 });
        await overlay.openEditor({ restoreFromBuffer: false });
        markEditorBootPhase('overlay_open');
      } catch (e) {
        console.error('[Bootloader] Failed to open editor:', e);
      } finally {
        // Runs on every exit path (success, early return, or a throw from the
        // chunk import / runtime bootstrap) so the overlay never gets stranded.
        hideLoadingScreenAfterDelay();
        finishEditorBoot();
      }
    };
    menu.onOpenEditor(openEditor);

    // Phase-1 menu: honour `?autostart=` by handing off to the extended runtime.
    // The phase-1 menu only wires CLICK handlers; the autostart dispatch lives in
    // the extended runtime's UICompositionCoordinator (startRuntimeUi), which
    // reads the query and starts the mode — the frontier launch then opens the
    // character-select gate. Without this handoff an autostart URL just sat on
    // the phase-1 menu forever (no launch, no character select). Driftbomb has
    // its own bootstrap path (parseGameplayDebugAutostart), so it is excluded.
    const autoStartMode = new URLSearchParams(window.location.search).get('autostart');
    if (autoStartMode && autoStartMode !== 'driftbomb' && autoStartMode !== 'driftbomb_debug') {
      const isAurelia = autoStartMode === 'aurelia' || autoStartMode === 'aurelia_frontier';
      // Mirror the phase-1 aurelia launch: keep the runtime out of the 'menu'
      // app-state (startRuntimeUi would force it when __pendingAureliaLaunch is
      // unset) and re-assert 'in_game' once the async world build settles — the
      // same belt-and-suspenders the click path uses. Without it the world can
      // render as an empty skybox behind a stacked, static avatar.
      if (isAurelia) (window as any).__pendingAureliaLaunch = true;
      void (async () => {
        (window as any).__phase1MenuHandoff = true;
        updateBootloaderMessage('Starting game...', 'Phase 2/2: Game');
        const { bootstrapExtendedRuntime } = await import(/* webpackChunkName: "game-runtime", webpackMode: "lazy-once" */ './4-runtime/runtime/bootstrapClientRuntime');
        await bootstrapExtendedRuntime();
        menu.hide();
        if (isAurelia) {
          delete (window as any).__pendingAureliaLaunch;
          setTimeout(() => { Engine.setAppState('in_game'); }, 500);
        }
      })();
    }

    // Start telemetry (gated on consent).
    try {
      startAnalyticsGateway();
    } catch (error) {
      console.warn('[Bootloader] Telemetry transport did not start:', error);
    }

    // Dev HMR boundary: registered once the menu is up (the extended runtime
    // registers __reloadPhase when it boots; the boundary reads it lazily).
    // Ported from the deleted bootloader.ts, its only importer.
    try {
      registerHmrBoundary();
    } catch (error) {
      console.warn('[Bootloader] HMR boundary registration failed:', error);
    }

    console.log('[Titan Boot] Main menu ready.');

  } catch (error) {
    bootloaderState.phase = 'error';
    bootloaderState.error = error instanceof Error ? error : new Error(String(error));

    console.error('[Bootloader] ✗ Fatal error:', bootloaderState.error);

    let ui = document.getElementById('bootloader-ui');
    if (!ui) {
      ui = createBootloaderUI();
      document.body.appendChild(ui);
    }

    // The boundary shows the crash UI, saves the state, pauses the simulation
    // and RE-THROWS — the contract the deleted bootloader.ts carried and this
    // menu path had lost: swallowing the failure here meant no crash report,
    // no modal, and a dead boot indistinguishable from an early stop. The
    // re-throw is caught by the retry button's handler (the crash has already
    // been reported); the production auto-boot's rejection reaches the global
    // handler, which dedups against the panel this already showed.
    errorBoundary.handle(bootloaderState.error);
  }
}

// Auto-boot when the DOM is ready — but never under test: importing this
// module must not boot the engine as a side effect. (Ported guard from the
// deleted bootloader.ts; the menu path lacked it, so any test importing the
// entry fired a real boot attempt.)
const shouldAutoStartBootloader = typeof process === 'undefined' || (process.env.NODE_ENV !== 'test' && process.env.VITEST !== 'true');
if (shouldAutoStartBootloader && typeof document !== 'undefined' && document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => {
    void bootloader();
  });
} else if (shouldAutoStartBootloader && typeof document !== 'undefined') {
  void bootloader();
}

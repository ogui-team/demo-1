/**
 * Unified client boot entry.
 *
 * The runtime now boots through a single path:
 * 1. Initialize the minimal kernel/render surface
 * 2. Hand off to the main runtime and menu flow
 */

import { bootstrapMinimalRuntime } from './4-runtime/runtime/bootstrapMinimalRuntime';
import { registerHmrBoundary } from './4-runtime/runtime/hmr/HmrBoundary';
import './4-runtime/runtime/UpdateManager';
import { flightRecorder } from '@engine/4-runtime/runtime/foundation/state/FlightRecorder';
import { getEngineLogger } from '@engine/0-foundation/logging/EngineLogger';
import { setCorridorLogger } from '@engine/1-kernel/core/public-api';
import { OGUI, OGUI_MOTION, OGUI_RADIUS } from '@engine/2-systems/render/ui/OGUITheme';
import { DisplayController } from '@engine/2-systems/render/DisplayController';
import { ErrorBoundary, setErrorBoundary } from '@engine/4-runtime/runtime/foundation/ErrorBoundary';
import { createCrashDialog, createErrorPanel } from '@engine/4-runtime/ui/ErrorPanel';
import { saveMap } from '@engine/4-runtime/runtime/foundation/Engine';
import {
  applyPersistedAnalyticsConsent,
  getAnalyticsConsent,
  setAnalyticsConsent,
} from './4-runtime/analytics/AnalyticsConsent';
import { startAnalyticsGateway } from './4-runtime/analytics/AnalyticsGateway';

interface RuntimeBootstrapModule {
  bootstrapRuntime(): Promise<void>;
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
  /** The last 250 engine log lines, in emit order. See EngineLogger.getRecentLogs(). */
  recentLogs: string[];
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

/**
 * The slot the crash autosave is written to.
 *
 * It is a FIXED name, not a timestamped one: a player who crashes twice in a
 * session gets one autosave, and the recovery (Retry) can find it again
 * without having to guess a name out of a list.
 */
const CRASH_AUTOSAVE_SLOT = 'crash-autosave';

let activeRuntimeLoadPromise: Promise<RuntimeBootstrapModule> | null = null;
let activeRuntimeBootstrapPromise: Promise<void> | null = null;

/**
 * The consent control — the ONLY place the player gives or withdraws the
 * telemetry consent.
 *
 * The control used to keep its own copy of the storage key and wrote it
 * itself, and the analytics subsystem read a DIFFERENT copy of the same key
 * somewhere else. Two readers of one key can disagree with the writer, and
 * both of them looked like they worked: the checkbox was labelled and it
 * persisted, and the telemetry never moved because nothing read the answer.
 * `AnalyticsConsent` owns the key now, and this control is its UI.
 *
 * Exported so the wiring can be exercised without booting the engine: the
 * gate is the thing worth proving, and booting the engine to prove it would
 * prove everything except it.
 */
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
  // Adopt the stored answer HERE, so the checkbox shows what the player
  // actually chose last time — and so the service is already in the right
  // state before the runtime boots.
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
    // The switch. This is what turns the telemetry on, and it is the only
    // thing that does: the gateway refuses to send without it, and the
    // service refuses to record without it.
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

/**
 * The crash dumps that could not be delivered yet, oldest first.
 *
 * WHY A LIST AND NOT ONE DUMP
 * ---------------------------
 * The store used to hold a SINGLE payload, so a second crash that could not
 * be delivered OVERWROTE the first one and the earlier report was lost. The
 * report is the one artefact that must never be swallowed, so the store keeps
 * every undelivered dump and the delivery removes only the ones that really
 * arrived.
 *
 * The format is a JSON array of payload strings. A value written by an older
 * build was a single payload, so a non-array value is read as a one-entry
 * list rather than being discarded.
 */
function readPendingCrashDumps(): string[] {
  try {
    const raw = localStorage.getItem(CRASH_DUMP_KEY);
    if (!raw) {
      return [];
    }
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

/**
 * Send a crash dump to the diagnostics endpoint.
 *
 * WHY THE RESPONSE IS CHECKED AND NOT JUST THE PROMISE
 * -----------------------------------------------------
 * `fetch` RESOLVES for a 4xx or a 5xx. The old code only caught a REJECTED
 * promise, so the one failure that actually loses the report — a server that
 * is up and refusing the dump, which is what a diagnostics sink that is full,
 * misrouted or broken looks like — fell straight through the gap: no warning,
 * no localStorage copy, and the crash report gone. A report that is silently
 * dropped is the failure this whole subsystem exists to prevent, so ANY
 * non-2xx is a failure here, exactly like a network error.
 *
 * Returns whether the dump was delivered.
 */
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
    const engineLog = getEngineLogger();
    // Flush first: a collapse sitting inside its dedup window would lose its
    // `(xN)` total exactly when the report is built.
    engineLog.flushDedup();
    const crashDump: TelemetryCrashDump = {
      timestamp: new Date().toISOString(),
      message,
      stack,
      url: typeof window !== 'undefined' ? window.location.href : 'unknown',
      userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : 'unknown',
      gpuVendor: gpuInfo?.vendor ?? 'unknown',
      gpuRenderer: gpuInfo?.renderer ?? 'unknown',
      flightRecorder: flightRecorder.getEntries(),
      recentLogs: engineLog.getRecentLogs(),
      phase: bootloaderState.phase,
    };
    const payload = JSON.stringify(crashDump);

    void sendCrashDump(payload);
  } catch (error) {
    console.error('[Bootloader] Fatal crash pipeline failed:', error);
  }
}

function initializeGlobalCrashHandlers(): void {
  if (typeof window === 'undefined') {
    return;
  }

  // The global handlers are the LAST line of defence: an error that never
  // reached the boundary (a raw RAF callback, a third-party listener) lands
  // here. The boundary REACTS — pause, save, panel — but does NOT re-throw:
  // throwing inside an `error` event handler raises a second uncaught error
  // and re-enters this handler.
  window.addEventListener('error', (event) => {
    // A RESOURCE error (a failed image, a blocked script) reaches a window
    // handler with no `error` and no `message`. It is not a crash in the
    // client, and treating it as one would freeze the simulation over a
    // missing sprite.
    const reason: unknown = event.error ?? (event.message ? event.message : null);
    if (reason === null) {
      return;
    }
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
  if (typeof localStorage === 'undefined') {
    return;
  }

  const pending = readPendingCrashDumps();
  if (pending.length === 0) {
    return;
  }

  // A dump is REMOVED only once it has actually been delivered. Removing it
  // first threw the report away whenever the delivery failed — a 500 from the
  // endpoint, or an offline client — which is the one thing the report must
  // never do.
  const sendPromise = (async (): Promise<void> => {
    const delivered = new Set<string>();
    for (const payload of pending) {
      const ok = await sendCrashDump(payload);
      if (ok) {
        delivered.add(payload);
      }
    }
    // Only the delivered dumps are removed. Whatever was persisted while the
    // delivery was in flight stays pending.
    const remaining = readPendingCrashDumps().filter((payload) => !delivered.has(payload));
    writePendingCrashDumps(remaining);
  })();

  await Promise.race([sendPromise, new Promise((resolve) => setTimeout(resolve, 3000))]);
}

// ============================================================================
// BOOTLOADER STATE & UI
// ============================================================================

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

// ============================================================================
// THE ERROR BOUNDARY
// ============================================================================

/**
 * Persist the session into the crash autosave slot.
 *
 * Returns false when there is no save store yet — a crash during the boot has
 * no world to save — and the panel says so rather than claiming the progress
 * was saved.
 */
function saveCrashState(): boolean {
  try {
    return saveMap(CRASH_AUTOSAVE_SLOT);
  } catch (error) {
    console.error('[Bootloader] The crash autosave failed:', error);
    return false;
  }
}

/**
 * Re-attempt the client start.
 *
 * The cached module and bootstrap promises are RESET first, so this is a real
 * re-attempt and not a lookup of the promise that just rejected — a retry that
 * resolves to the failure it was supposed to retry is a button that reads
 * nothing.
 */
async function retryBoot(): Promise<void> {
  activeRuntimeLoadPromise = null;
  activeRuntimeBootstrapPromise = null;
  await bootloader();
}

/**
 * Take the player back to the main menu.
 *
 * The runtime's session-close transition
 * (`GameLaunchCoordinator.closeSessionToMainMenu`) is not reachable from the
 * entry point without editing the runtime assembly, which this worker does not
 * own. The client's entry path IS the main menu — the boot ends there — so
 * restarting the client is how the player gets back to it.
 */
function returnToMainMenu(): void {
  try {
    window.location.reload();
  } catch (error) {
    console.error('[Bootloader] The client could not be restarted at the main menu:', error);
  }
}

/**
 * Is the boot screen the thing the player is looking at?
 *
 * THE DECISION IS A FACT ABOUT THE DOM, NOT A STICKY FLAG
 * --------------------------------------------------------
 * The obvious rule — "the phase is 'error', so the boot failed" — is wrong in
 * both directions. The phase stays 'error' for the rest of the page's life,
 * so a crash AFTER a failed boot that was recovered would be shown the boot
 * modal again; and a crash BEFORE the boot screen exists would be shown a
 * modal inside a screen that is not there, which is a dead panel.
 *
 * What is actually true is "the boot screen is on screen and visible". The
 * boot screen fades out at the end of a successful boot, so it stops being
 * the answer exactly when the runtime takes over.
 */
function isBootScreenActive(): boolean {
  const ui = document.getElementById('bootloader-ui');
  if (!ui) {
    return false;
  }
  return ui.style.display !== 'none' && ui.style.opacity !== '0';
}

/**
 * The boundary the global handlers and the boot sequence both use.
 *
 * The panel factory is the ONE place that decides which crash UI the player
 * sees: the boot-failure modal while the boot screen is the thing on screen
 * (the modal belongs to that screen), and the runtime error panel once the
 * client is up. Two callers asking "which UI?" would be two owners of one
 * decision.
 */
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
    // The save outcome is ON the screen. A save that happened and a save that
    // did not look identical from the player's seat, and the player is the one
    // who has to decide whether to trust the session.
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

/**
 * Create minimal loading UI shown during kernel initialization
 *
 * Restyled onto the OGUI palette. It was a cyan-on-navy gradient with a
 * system sans-serif and a wordmark in a cyan gradient fill — a completely
 * different visual language from every screen the engine shows afterwards,
 * which made the boot look like a different product rather than the first
 * frame of this one. The name is kept; the treatment is not.
 */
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
    // The trailing letter-space is added by `letter-spacing` itself, so the
    // word sits off-centre in its box unless the padding is pulled back by the
    // same amount. Centring the optical result, not the box.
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

  // Determinate progress track.
  //
  // Replaces a spinner. A spinner says "something is happening, duration
  // unknown", which during a multi-second world build is the least useful
  // thing on screen — the bar is driven by the real phase, so it also
  // communicates that the boot is genuinely advancing.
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
  phaseLabel.textContent = 'Phase 1/4: Kernel';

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

/**
 * Update the bootloader message
 *
 * `phase` is expected in the `"Phase N/M: Name"` form the boot sequence already
 * used. The N/M pair is parsed to drive the progress bar; anything unparseable
 * leaves the bar where it is rather than jumping it backwards.
 */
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

/**
 * Show the boot-failure modal, with a retry option.
 *
 * The modal is built from the SHARED crash dialog (`createCrashDialog`), which
 * is the same builder the runtime error panel uses. Two crash UIs with two
 * sets of wording and two button styles would be two owners of one visual
 * contract; the boot one is now a different SET OF WORDS over the same
 * component, not a second component.
 */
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

  // No emoji icon. A glyph is the one element on a boot-failure screen that
  // cannot be styled, and it rendered as a full-colour system-font character
  // next to a monospace message.
  //
  // The error message is assigned as TEXT by the dialog.
  //
  // It used to go through `innerHTML`, so a boot failure carrying an angle
  // bracket in its message — a missing import path, a malformed URL, a
  // rejected WebSocket address — rendered as broken markup or, worse, parsed
  // as a tag, right at the moment the user needs to read it.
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

async function loadRuntimeBootstrap(): Promise<RuntimeBootstrapModule> {
  if (activeRuntimeLoadPromise) {
    return activeRuntimeLoadPromise;
  }

  activeRuntimeLoadPromise = import('./4-runtime/runtime/bootstrapClientRuntime')
    .then((module) => ({
      bootstrapRuntime: module.bootstrapRuntime as () => Promise<void>,
    }))
    .catch((error) => {
      activeRuntimeLoadPromise = null;
      throw error;
    });

  return activeRuntimeLoadPromise!;
}

async function bootstrapRuntimeOnce(runtimeModule: RuntimeBootstrapModule): Promise<void> {
  if (activeRuntimeBootstrapPromise) {
    return activeRuntimeBootstrapPromise;
  }

  activeRuntimeBootstrapPromise = (async () => {
    try {
      await runtimeModule.bootstrapRuntime();
    } catch (error) {
      activeRuntimeBootstrapPromise = null;
      throw error;
    }
  })();

  return activeRuntimeBootstrapPromise;
}

/**
 * Main bootloader sequence
 */
export async function bootloader() {
  const previousBootloaderListener = (window as any).__titanBootloaderDOMContentLoadedListener;
  if (typeof previousBootloaderListener === 'function') {
    document.removeEventListener('DOMContentLoaded', previousBootloaderListener);
    delete (window as any).__titanBootloaderDOMContentLoadedListener;
  }

  // Dev escape hatch: `?nocache=1` forces one cache-bypassing reload so a
  // debugging session can fetch a clean copy of every chunk without touching
  // the HTTP cache. sessionStorage guards against a reload loop.
  try {
    const nocache = typeof window !== 'undefined'
      ? new URLSearchParams(window.location.search).get('nocache') === '1'
      : false;
    if (nocache && sessionStorage.getItem('__nocacheDone') !== '1') {
      sessionStorage.setItem('__nocacheDone', '1');
      // `reload()` forces a fresh navigation; the nocache flag is a dev
      // convenience, so bypassing the HTTP cache is best-effort here.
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

    // A new boot is a new crash episode: the previous crash's panel is closed
    // and the simulation is unfrozen, so a crash during THIS boot gets its own
    // panel instead of being swallowed by the last one.
    errorBoundary.reset();

    // Deferred crash-dump delivery: never blocks cold start on a 3s fetch race.
    // The dump is already persisted to localStorage; delivery happens in the
    // background after the first frame.
    void deliverCachedCrashDump().catch((error) => {
      console.warn('[Bootloader] Cached crash dump delivery failed:', error);
    });

    // The corridor logger is wired HERE, at boot entry, before any phase can
    // log. The EngineLogger owns the console sink (levels, dedup, ring
    // buffer); `setCorridorLogger` keeps the 1-kernel seam's shape and lets
    // kernel systems log through the same gate without importing it.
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

    // Phase 1.5: Mobile landscape lock (Domäne 10, M7/M8).
    // Locks the screen to landscape via the Screen Orientation API so mobile
    // players can't accidentally rotate into portrait mid-session. Follows the
    // same `(pointer: coarse)` mobile convention as PlayController.ts:254.
    // A lock failure must never fail boot — it degrades gracefully.
    if (typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches === true) {
      try {
        await new DisplayController(canvas).lockOrientation('landscape');
      } catch (error) {
        console.warn('[Bootloader] Mobile orientation lock declined, continuing unlocked', {
          reason: error instanceof Error ? error.message : String(error),
        });
      }
    }

    // Phase 2: Show loading UI
    //
    // A RETRY reuses the page, so the previous boot screen is still in the
    // DOM. Appending a second one stacked the old error modal UNDER the new
    // boot screen, and both were live: two full-screen overlays, one of them
    // showing a failure the player had already recovered from.
    const previousBootUi = document.getElementById('bootloader-ui');
    if (previousBootUi && previousBootUi.parentElement) {
      previousBootUi.parentElement.removeChild(previousBootUi);
    }
    const bootUi = createBootloaderUI();
    document.body.appendChild(bootUi);
    updateBootloaderMessage('Initializing kernel...', 'Phase 1/4: Kernel');

    // Phase 3: Initialize minimal runtime (kernel only)
    bootloaderState.phase = 'initializing';
    await bootstrapMinimalRuntime(canvas);
    const kernelReadyTime = performance.now();
    const bootloaderToKernelTime = kernelReadyTime - bootloaderStartTime;
    window.__boot_metrics.push({ key: 'kernel_init_end', timestamp: kernelReadyTime });

    console.log(`[Titan Boot] Bootloader → Kernel: ${bootloaderToKernelTime.toFixed(0)}ms`);
    updateBootloaderMessage('Kernel initialized. Starting runtime...', 'Phase 2/3: Runtime');

    window.__showMainMenuFirst = true;

    updateBootloaderMessage('Booting runtime and opening Main Menu...', 'Phase 3/3: Main Menu');
    bootloaderState.phase = 'ready';

    const runtimeLoadStartTime = performance.now();
    window.__boot_metrics.push({ key: 'extended_init_start', timestamp: runtimeLoadStartTime });
     const runtimeModule = await loadRuntimeBootstrap();
     await bootstrapRuntimeOnce(runtimeModule);
     const runtimeLoadEndTime = performance.now();
     window.__boot_metrics.push({ key: 'extended_init_end', timestamp: runtimeLoadEndTime });
     console.log(`[Titan Boot] Runtime bootstrap completed: ${(runtimeLoadEndTime - runtimeLoadStartTime).toFixed(0)}ms`);

     // Dev HMR boundary: register after bootstrap so __reloadPhase is available.
     try {
       registerHmrBoundary();
       if (typeof module !== 'undefined' && (module as any)?.hot) {
         (module as any).hot.accept('./4-runtime/runtime/bootstrapClientRuntime', () => {
           if (!(window as any).__bootstrapState) {
             console.warn('[HMR] bootstrap not finished; skipping reload');
             return;
           }
           (window as any).__reloadAllPhases?.();
           console.log('[HMR] runtime phases reloaded');
         });
       }
     } catch (error) {
       console.warn('[Bootloader] HMR boundary registration failed:', error);
     }

    // The telemetry transport starts HERE and not with the consent: it needs
    // the engine's clock for the session id, and the engine is up only now.
    // Without the consent the gateway arms no timer at all, so nothing is
    // ever sent — the switch, not this call, is what starts the traffic.
    try {
      startAnalyticsGateway();
    } catch (error) {
      // Telemetry must never be the reason a boot fails.
      console.warn('[Bootloader] Telemetry transport did not start:', error);
    }

    const fadeTitanUi = (el: HTMLElement): void => {
      el.style.transition = 'opacity 400ms ease';
      el.style.opacity = '0';
      el.style.pointerEvents = 'none';
      const cleanup = (): void => { el.style.display = 'none'; };
      el.addEventListener('transitionend', cleanup, { once: true });
      // Fallback: ensure removal even if transitionend never fires.
      setTimeout(cleanup, 600);
    };
    const bootUiEl = document.getElementById('bootloader-ui');
    if (bootUiEl) fadeTitanUi(bootUiEl);
    const staticUiEl = document.getElementById('ui');
    if (staticUiEl) staticUiEl.style.display = 'none';

    console.log('[Titan Boot] Metrics deferred to runtime phase.');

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
    // and RE-THROWS.
    //
    // The re-throw is the point. This block used to end the story: the boot
    // failure was logged, a modal was shown, and the error was swallowed — so
    // the global handler never fired, no crash report was ever sent, and a
    // boot that died looked exactly like a boot that stopped early. The
    // boundary re-throws so the report happens, and the retry path catches it
    // on the button (where the crash has already been reported).
    errorBoundary.handle(bootloaderState.error);
  }
}

// Initialize on page load when not running under test
const shouldAutoStartBootloader = typeof process === 'undefined' || (process.env.NODE_ENV !== 'test' && process.env.VITEST !== 'true');
if (shouldAutoStartBootloader) {
  const previousBootloaderListener = (window as any).__titanBootloaderDOMContentLoadedListener;
  if (typeof previousBootloaderListener === 'function') {
    document.removeEventListener('DOMContentLoaded', previousBootloaderListener);
  }

  if (document.readyState === 'loading') {
    (window as any).__titanBootloaderDOMContentLoadedListener = bootloader;
    document.addEventListener('DOMContentLoaded', bootloader);
  } else {
    bootloader();
  }
}

/**
 * Unified client boot entry.
 *
 * The runtime now boots through a single path:
 * 1. Initialize the minimal kernel/render surface
 * 2. Hand off to the main runtime and menu flow
 */

import { bootstrapMinimalRuntime } from './4-runtime/runtime/bootstrapMinimalRuntime';
import { flightRecorder } from '@engine/4-runtime/runtime/foundation/state/FlightRecorder';
import { OGUI, OGUI_SPACE, OGUI_MOTION, OGUI_RADIUS } from '@engine/2-systems/render/ui/OGUITheme';
import { DisplayController } from '@engine/2-systems/render/DisplayController';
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

function persistCrashDump(payload: string): void {
  try {
    localStorage.setItem(CRASH_DUMP_KEY, payload);
  } catch {
    console.warn('[Bootloader] Unable to persist crash dump to localStorage.');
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

    void fetch('/api/diagnostics/crash', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: payload,
      keepalive: true,
    }).catch((error) => {
      console.warn('[Bootloader] Crash dump send failed:', error);
      persistCrashDump(payload);
    });
  } catch (error) {
    console.error('[Bootloader] Fatal crash pipeline failed:', error);
  }
}

function initializeGlobalCrashHandlers(): void {
  if (typeof window === 'undefined') {
    return;
  }

  window.addEventListener('error', (event) => {
    handleFatalCrash(event.error ?? event.message);
  });

  window.addEventListener('unhandledrejection', (event) => {
    handleFatalCrash(event.reason);
  });

  window.__triggerEngineDebugCrash = () => {
    throw new Error('Debug Crash Triggered');
  };
}

async function deliverCachedCrashDump(): Promise<void> {
  if (typeof localStorage === 'undefined') {
    return;
  }

  const payload = localStorage.getItem(CRASH_DUMP_KEY);
  if (!payload) {
    return;
  }

  localStorage.removeItem(CRASH_DUMP_KEY);

  const sendPromise = fetch('/api/diagnostics/crash', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: payload,
    keepalive: true,
  }).catch((error) => {
    console.warn('[Bootloader] Cached crash dump upload failed.', error);
  });

  await Promise.race([sendPromise, new Promise((resolve) => setTimeout(resolve, 3000))]);
}

initializeGlobalCrashHandlers();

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
 * Show error modal with retry option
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
  const title = document.createElement('h1');
  title.textContent = 'Boot failed';
  Object.assign(title.style, {
    fontSize: '16px',
    fontWeight: 'bold',
    margin: '0',
    letterSpacing: '3px',
    color: OGUI.deathText,
    textTransform: 'uppercase',
  });

  // The error message is assigned as TEXT.
  //
  // It used to go through `innerHTML`, so a boot failure carrying an angle
  // bracket in its message — a missing import path, a malformed URL, a
  // rejected WebSocket address — rendered as broken markup or, worse, parsed
  // as a tag, right at the moment the user needs to read it.
  const headline = document.createElement('p');
  Object.assign(headline.style, {
    margin: '0',
    color: OGUI.textPri,
    fontSize: '12px',
    lineHeight: '1.6',
  });
  headline.textContent = 'The client could not finish starting.';

  const detail = document.createElement('p');
  Object.assign(detail.style, {
    margin: '0',
    color: OGUI.textSec,
    fontSize: '11px',
    lineHeight: '1.6',
    wordBreak: 'break-word',
    maxWidth: '460px',
  });
  detail.textContent = error.message;

  const retryBtn = document.createElement('button');
  retryBtn.type = 'button';
  retryBtn.textContent = 'Retry boot';
  Object.assign(retryBtn.style, {
    marginTop: '6px',
    padding: `${OGUI_SPACE.xs} ${OGUI_SPACE.lg}`,
    background: OGUI.bgSunken,
    border: `1px solid ${OGUI.borderSel}`,
    borderRadius: OGUI_RADIUS.sm,
    color: OGUI.textPri,
    fontFamily: OGUI.font,
    fontSize: '11px',
    letterSpacing: '2px',
    textTransform: 'uppercase',
    cursor: 'pointer',
    transition: `background ${OGUI_MOTION.fast} ${OGUI_MOTION.ease}`,
  });

  retryBtn.addEventListener('click', async () => {
    console.log('[Titan Boot] Retrying...');
    // Disabled for the duration so a double click cannot start two boots.
    retryBtn.disabled = true;
    retryBtn.textContent = 'Retrying';
    bootloaderState.error = null;
    try {
      await onRetry();
    } catch (retryError) {
      console.error('[Titan Boot] Retry failed:', retryError);
      retryBtn.disabled = false;
      retryBtn.textContent = 'Retry boot';
    }
  });

  content.appendChild(title);
  content.appendChild(headline);
  content.appendChild(detail);
  content.appendChild(retryBtn);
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

    // Deferred crash-dump delivery: never blocks cold start on a 3s fetch race.
    // The dump is already persisted to localStorage; delivery happens in the
    // background after the first frame.
    void deliverCachedCrashDump().catch((error) => {
      console.warn('[Bootloader] Cached crash dump delivery failed:', error);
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

    showErrorModal(
      bootloaderState.error,
      async () => {
        bootloaderState.error = null;
        await bootloader();
      }
    );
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

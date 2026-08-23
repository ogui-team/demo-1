/**
 * Unified client boot entry.
 *
 * The runtime now boots through a single path:
 * 1. Initialize the minimal kernel/render surface
 * 2. Hand off to the main runtime and menu flow
 */

import { bootstrapMinimalRuntime } from './4-runtime/runtime/bootstrapMinimalRuntime';
import { flightRecorder } from './0-foundation/foundation/state/FlightRecorder';
import { safeSerializeHotReloadSnapshot } from './4-runtime/runtime/hmrHelpers';

interface WebpackHotModule {
  accept(path: string, callback: () => void): void;
  dispose(callback: (data: Record<string, unknown>) => void): void;
  data?: Record<string, unknown>;
}
declare const module: { hot?: WebpackHotModule };

interface RuntimeBootstrapModule {
  bootstrapRuntime(config?: { hotReloadSnapshot?: Record<string, unknown> }): Promise<void>;
  teardownRuntime?: () => Promise<void> | void;
  getDeterministicRuntimeSnapshot?: () => Record<string, unknown>;
}

let activeRuntimeLoadPromise: Promise<RuntimeBootstrapModule> | null = null;
let activeRuntimeBootstrapPromise: Promise<void> | null = null;
let activeRuntimeTeardown: (() => Promise<void> | void) | null = null;
let activeRuntimeSnapshotGetter: (() => Record<string, unknown>) | null = null;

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
const ANALYTICS_OPTIN_KEY = 'engine_analytics_optin';

function readAnalyticsOptIn(): boolean {
  try {
    return localStorage.getItem(ANALYTICS_OPTIN_KEY) === 'true';
  } catch {
    return false;
  }
}

function setAnalyticsOptIn(value: boolean): void {
  try {
    localStorage.setItem(ANALYTICS_OPTIN_KEY, value ? 'true' : 'false');
  } catch {
    // Ignore storage failures on restricted browsers.
  }
}

function createAnalyticsConsentControl(): HTMLElement {
  const container = document.createElement('div');
  container.style.cssText = 'margin-top: 1.5em; display: flex; align-items: center; gap: 0.75em; justify-content: center;';

  const checkbox = document.createElement('input');
  checkbox.type = 'checkbox';
  checkbox.id = 'bootloader-analytics-optin';
  checkbox.checked = readAnalyticsOptIn();

  const label = document.createElement('label');
  label.htmlFor = checkbox.id;
  label.textContent = 'Enable telemetry and diagnostics';
  label.style.cssText = 'font-size: 0.95em; color: #c0c0d0; cursor: pointer;';

  checkbox.addEventListener('change', () => {
    setAnalyticsOptIn(checkbox.checked);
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

function recordBootMetric(entry: BootMetricEntry): void {
  window.__boot_metrics ??= [];
  window.__boot_metrics.push(entry);
}

/**
 * Create minimal loading UI shown during kernel initialization
 */
function createBootloaderUI(): HTMLElement {
  const container = document.createElement('div');
  container.id = 'bootloader-ui';
  container.style.cssText = `
    position: fixed;
    top: 0;
    left: 0;
    width: 100%;
    height: 100%;
    background: linear-gradient(135deg, #1a1a2e 0%, #16213e 100%);
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
    color: #ffffff;
    z-index: 9999;
  `;

  const content = document.createElement('div');
  content.style.cssText = `
    text-align: center;
    animation: fadeIn 0.3s ease-in;
  `;

  const title = document.createElement('h1');
  title.textContent = 'TITAN';
  title.style.cssText = `
    font-size: 3em;
    font-weight: 700;
    margin: 0 0 0.5em 0;
    letter-spacing: 3px;
    background: linear-gradient(90deg, #00d4ff, #0099ff);
    -webkit-background-clip: text;
    -webkit-text-fill-color: transparent;
    background-clip: text;
  `;

  const message = document.createElement('p');
  message.id = 'bootloader-message';
  message.textContent = 'Initializing kernel...';
  message.style.cssText = `
    font-size: 1.1em;
    margin: 1em 0;
    color: #a0a0a0;
    min-height: 2em;
  `;

  const spinner = document.createElement('div');
  spinner.style.cssText = `
    width: 40px;
    height: 40px;
    border: 3px solid rgba(0, 212, 255, 0.2);
    border-top: 3px solid #00d4ff;
    border-radius: 50%;
    animation: spin 1s linear infinite;
    margin: 1em 0;
  `;

  const progress = document.createElement('div');
  progress.id = 'bootloader-progress';
  progress.style.cssText = `
    margin-top: 2em;
    font-size: 0.9em;
    color: #606080;
  `;
  progress.textContent = 'Phase 1/4: Kernel';

  content.appendChild(title);
  content.appendChild(spinner);
  content.appendChild(message);
  content.appendChild(progress);
  content.appendChild(createAnalyticsConsentControl());
  container.appendChild(content);

  // Add animation keyframes
  const style = document.createElement('style');
  style.textContent = `
    @keyframes spin {
      0% { transform: rotate(0deg); }
      100% { transform: rotate(360deg); }
    }
    @keyframes fadeIn {
      from { opacity: 0; }
      to { opacity: 1; }
    }
    @keyframes slideUp {
      from { opacity: 0; transform: translateY(20px); }
      to { opacity: 1; transform: translateY(0); }
    }
  `;
  document.head.appendChild(style);

  return container;
}

/**
 * Update the bootloader message
 */
function updateBootloaderMessage(message: string, phase?: string) {
  const msgEl = document.getElementById('bootloader-message');
  const progressEl = document.getElementById('bootloader-progress');
  
  if (msgEl) msgEl.textContent = message;
  if (progressEl && phase) progressEl.textContent = phase;
  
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

  content.innerHTML = '';
  content.style.cssText = `
    text-align: center;
    max-width: 500px;
  `;

  const icon = document.createElement('div');
  icon.style.cssText = `
    font-size: 3em;
    margin-bottom: 1em;
    animation: pulse 1.5s ease-in-out infinite;
  `;
  icon.textContent = '⚠️';

  const title = document.createElement('h1');
  title.textContent = 'Failed to Load';
  title.style.cssText = `
    font-size: 1.8em;
    margin: 0 0 0.5em 0;
    color: #ff6b6b;
  `;

  const message = document.createElement('p');
  message.style.cssText = `
    margin: 1em 0;
    color: #a0a0a0;
    line-height: 1.6;
  `;
  message.innerHTML = `
    <strong>Client boot failed</strong><br>
    <small style="color: #606080;">${error.message}</small>
  `;

  const buttonContainer = document.createElement('div');
  buttonContainer.style.cssText = `
    display: flex;
    justify-content: center;
    margin-top: 1.5em;
  `;

  const retryBtn = document.createElement('button');
  retryBtn.textContent = 'Retry Boot';
  retryBtn.style.cssText = `
    padding: 1em 2em;
    background: linear-gradient(135deg, rgba(0, 212, 255, 0.15), rgba(0, 153, 255, 0.15));
    border: 2px solid #00d4ff;
    color: #ffffff;
    font-weight: 600;
    cursor: pointer;
    border-radius: 6px;
    transition: all 0.3s ease;
  `;

  retryBtn.onclick = async () => {
    console.log('[Titan Boot] Retrying...');
    bootloaderState.error = null;
    try {
      await onRetry();
    } catch (retryError) {
      console.error('[Titan Boot] Retry failed:', retryError);
    }
  };

  buttonContainer.appendChild(retryBtn);

  content.appendChild(icon);
  content.appendChild(title);
  content.appendChild(message);
  content.appendChild(buttonContainer);

  // Add pulse animation
  const style = document.createElement('style');
  style.textContent = `
    @keyframes pulse {
      0%, 100% { opacity: 1; }
      50% { opacity: 0.6; }
    }
  `;
  document.head.appendChild(style);
}

async function loadRuntimeBootstrap(): Promise<RuntimeBootstrapModule> {
  if (activeRuntimeLoadPromise) {
    return activeRuntimeLoadPromise;
  }

  activeRuntimeLoadPromise = import('./4-runtime/runtime/bootstrapClientRuntime')
    .then((module) => ({
      bootstrapRuntime: module.bootstrapRuntime as (config?: { hotReloadSnapshot?: Record<string, unknown> }) => Promise<void>,
      teardownRuntime: module.teardownRuntime as () => Promise<void> | void,
      getDeterministicRuntimeSnapshot: module.getDeterministicRuntimeSnapshot as () => Record<string, unknown>,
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

  activeRuntimeTeardown = runtimeModule.teardownRuntime ?? null;
  activeRuntimeSnapshotGetter = runtimeModule.getDeterministicRuntimeSnapshot ?? null;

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

if (module.hot) {
  const hot = module.hot;
  hot.dispose(async (data) => {
    console.warn('[HMR] File change detected. Initiating runtime teardown...');

    if (activeRuntimeSnapshotGetter) {
      try {
        data.engineState = safeSerializeHotReloadSnapshot(activeRuntimeSnapshotGetter());
      } catch (snapshotError) {
        console.warn('[HMR] Failed to serialize runtime snapshot:', snapshotError);
        data.engineState = {};
      }
    }

    if (activeRuntimeTeardown) {
      try {
        await activeRuntimeTeardown();
        console.log('[HMR] Runtime teardown completed successfully.');
      } catch (teardownError) {
        console.error('[HMR] Critical failure during runtime teardown:', teardownError);
      }
    } else {
      console.warn('[HMR] No runtime teardown hook available. Hot swap may leave stale state.');
    }

    activeRuntimeLoadPromise = null;
    activeRuntimeBootstrapPromise = null;
    activeRuntimeTeardown = null;
    activeRuntimeSnapshotGetter = null;
  });

  hot.accept('./4-runtime/runtime/bootstrapClientRuntime', async () => {
    console.warn('[HMR] Module swap accepted. Re-instantiating runtime...');

    const recoveredState = hot.data?.engineState as Record<string, unknown> | undefined;
    const runtimeModule = await loadRuntimeBootstrap();

    try {
      await runtimeModule.bootstrapRuntime(recoveredState ? { hotReloadSnapshot: recoveredState } : undefined);
      console.log('[HMR] Runtime reloaded successfully.');
    } catch (error) {
      console.error('[HMR] Failed to boot runtime after HMR update:', error);
    }
  });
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

  try {
    const bootloaderStartTime = performance.now();
    recordBootMetric({ key: 'kernel_init_start', timestamp: bootloaderStartTime });

    await deliverCachedCrashDump();

    // Phase 1: Find canvas
    const canvas = document.getElementById('canvas') as HTMLCanvasElement | null;
    if (!canvas) {
      throw new Error('Canvas element not found in DOM');
    }

    // Phase 2: Show loading UI
    const bootUi = createBootloaderUI();
    document.body.appendChild(bootUi);
    updateBootloaderMessage('Initializing kernel...', 'Phase 1/4: Kernel');

    // Start loading the runtime bootstrap module while the kernel initializes.
    // This overlaps module fetch/parse with engine startup and improves time-to-menu.
    const runtimeLoadPromise = loadRuntimeBootstrap();

    // Phase 3: Initialize minimal runtime (kernel only)
    bootloaderState.phase = 'initializing';
    await bootstrapMinimalRuntime(canvas);
    const kernelReadyTime = performance.now();
    const bootloaderToKernelTime = kernelReadyTime - bootloaderStartTime;
    recordBootMetric({ key: 'kernel_init_end', timestamp: kernelReadyTime });

    console.log(`[Titan Boot] Bootloader → Kernel: ${bootloaderToKernelTime.toFixed(0)}ms`);
    updateBootloaderMessage('Kernel initialized. Starting runtime...', 'Phase 2/3: Runtime');

    window.__showMainMenuFirst = true;

    updateBootloaderMessage('Booting runtime and opening Main Menu...', 'Phase 3/3: Main Menu');
    bootloaderState.phase = 'ready';

    const runtimeLoadStartTime = performance.now();
    recordBootMetric({ key: 'extended_init_start', timestamp: runtimeLoadStartTime });
    const runtimeModule = await runtimeLoadPromise;
    await bootstrapRuntimeOnce(runtimeModule);
    const runtimeLoadEndTime = performance.now();
    recordBootMetric({ key: 'extended_init_end', timestamp: runtimeLoadEndTime });
    console.log(`[Titan Boot] Runtime bootstrap completed: ${(runtimeLoadEndTime - runtimeLoadStartTime).toFixed(0)}ms`);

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

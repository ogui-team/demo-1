import { bootstrapEngine } from './EngineBootstrapper';
import { bootstrapCoreEngine } from './EngineBootstrapCore';
import { unmountEngineGlobalProxy } from '@engine/0-foundation/foundation/EngineGlobals';
import { flightRecorder } from './state/FlightRecorder';
import {
  bindEngineContext,
  clearEngineContext,
  destroyRuntimeOnStop,
  runRuntimeCleanup,
  suspendRuntimeLifecycle,
  resumeRuntimeLifecycle,
  startEngineLoop,
  stopEngineLoop,
} from './EngineRuntimeApi';
import type { EngineConfig, EngineInstance, CoreOptions, CoreEngineState, ExtendedConfig } from './EngineTypes';

export type { EngineConfig, EngineInstance, CoreOptions, CoreEngineState, ExtendedConfig } from './EngineTypes';
export * from './EngineRuntimeApi';

let isInitialized = false;
let isStarted = false;

export function init(canvasElement: HTMLCanvasElement, options: EngineConfig = {}): EngineInstance {
  if (isInitialized) {
    console.warn('Engine already initialized');
    throw new Error('Engine already initialized');
  }

  const { instance, context } = bootstrapEngine(canvasElement, options);
  bindEngineContext(context);
  isInitialized = true;
  return instance;
}

export async function initCore(canvasElement: HTMLCanvasElement, options: CoreOptions = {}): Promise<CoreEngineState> {
  if (isInitialized) {
    console.warn('Engine already initialized');
    throw new Error('Engine already initialized');
  }

  const { instance, context } = bootstrapCoreEngine(canvasElement, options);
  bindEngineContext(context);
  isInitialized = true;
  return instance as CoreEngineState;
}

export async function initExtended(config: ExtendedConfig = {}): Promise<void> {
  const runtimeBootstrap = await import('@engine/4-runtime/runtime/bootstrapClientRuntime');
  if (typeof runtimeBootstrap.bootstrapExtendedRuntime !== 'function') {
    throw new Error('Runtime extended bootstrap entry point not available');
  }

  await runtimeBootstrap.bootstrapExtendedRuntime(config);
}

export function start(): void {
    if (!isInitialized) {
        console.error('Engine must be initialized before starting');
        return;
    }
    if (isStarted) {
        return;
    }
    resumeRuntimeLifecycle();
    startEngineLoop();
    isStarted = true;
}

export function stop(): void {
  if (!isStarted) {
    return;
  }

  destroyRuntimeOnStop();
  suspendRuntimeLifecycle();
  stopEngineLoop();
  isStarted = false;

  runRuntimeCleanup();
  flightRecorder.dispose();
  clearEngineContext();
  isInitialized = false;
  unmountEngineGlobalProxy();
}

export function shutdown(): void {
  stop();
}

export * from './EngineRuntimeApi';

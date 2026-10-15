export const time = {
  now(): number {
    const proxy = (globalThis as any).__ENGINE_PROXY__;
    if (proxy?.time) return proxy.time.now();
    return Date.now();
  },
  seconds(): number {
    return this.now() / 1000;
  },
  date(): Date {
    const proxy = (globalThis as any).__ENGINE_PROXY__;
    if (proxy?.time) return proxy.time.date();
    return new Date();
  },
};

export const random = {
  next(): number {
    const proxy = (globalThis as any).__ENGINE_PROXY__;
    if (proxy?.random) return proxy.random.next();
    return Math.random();
  },
  nextInt(min: number, max: number): number {
    return min + Math.floor(this.next() * (max - min));
  },
  nextFloat(min: number, max: number): number {
    return min + this.next() * (max - min);
  },
};

export const timer = {
  setTimeout(handler: (...args: any[]) => void, timeout?: number, ...args: any[]): ReturnType<typeof globalThis.setTimeout> {
    const proxy = (globalThis as any).__ENGINE_PROXY__;
    if (proxy?.timer?.setTimeout) {
      return proxy.timer.setTimeout(() => handler(...args), timeout ?? 0);
    }
    return globalThis.setTimeout(handler, timeout, ...args);
  },
  clearTimeout(id: ReturnType<typeof globalThis.setTimeout>): void {
    const proxy = (globalThis as any).__ENGINE_PROXY__;
    if (proxy?.timer?.clearTimeout) {
      proxy.timer.clearTimeout(id);
      return;
    }
    globalThis.clearTimeout(id);
  },
  setInterval(handler: (...args: any[]) => void, timeout?: number, ...args: any[]): ReturnType<typeof globalThis.setInterval> {
    const proxy = (globalThis as any).__ENGINE_PROXY__;
    if (proxy?.timer?.setInterval) {
      return proxy.timer.setInterval(() => handler(...args), timeout ?? 0);
    }
    return globalThis.setInterval(handler, timeout, ...args);
  },
  clearInterval(id: ReturnType<typeof globalThis.setInterval>): void {
    const proxy = (globalThis as any).__ENGINE_PROXY__;
    if (proxy?.timer?.clearInterval) {
      proxy.timer.clearInterval(id);
      return;
    }
    globalThis.clearInterval(id);
  },
};

function resolveRuntimeEngineApi(): any {
  return (globalThis as any).__Engine ?? null;
}

function getEngineSceneProxy(): any {
  return resolveRuntimeEngineApi()?.getEngineScene?.() ?? null;
}

/**
 * A forwarder for one runtime-API member, published on the global proxy.
 *
 * WHY THIS EXISTS
 * ---------------
 * The proxy used to be four members — `time`, `random`, `timer`,
 * `getEngineScene` — and nine modules (GizmoSystem, AbilitySystem,
 * PlayController, PrefabPlacementSystem, bootstrapConsoleStack,
 * PublicSystemRegistry, AssetIntegrityValidator, EngineRuntimeApi,
 * ViewModelSystem) call `Engine.get<Subsystem>()` WITHOUT importing the
 * module, because `global.d.ts` declares `EngineGlobal` with an index
 * signature and TypeScript happily resolves the global. At runtime those
 * were `undefined` on the proxy: the playtest's console filled with
 * `Engine.getEngineController is not a function`, thrown inside a keydown
 * handler and swallowed by InputRouter's per-handler catch — so it read as
 * keyboard noise rather than the missing seam it was.
 *
 * The full facade lives on `__Engine` (parked by `bootstrapClientRuntime`
 * and accumulated by `EngineBootstrapCore`), so these forwarders read
 * through the same seam as `getEngineSceneProxy`. A call that arrives
 * before the bootstrap has parked the facade returns null rather than
 * throwing — the call sites are all `?.`-guarded, which is the correct
 * answer for "not initialised yet".
 */
function makeRuntimeForwarder(name: string): () => any {
  const forwarder = (): any => resolveRuntimeEngineApi()?.[name]?.() ?? null;
  Object.defineProperty(forwarder, 'name', { value: `get${name.slice(3)}Proxy` });
  return forwarder;
}

/** Every runtime member the global-using modules call. See {@link makeRuntimeForwarder}. */
const RUNTIME_PROXY_MEMBERS: readonly string[] = [
  'getConsole',
  'getToolbarSystem',
  'getEntityManager',
  'getPlayController',
  'getInventoryGridManager',
  'getInputManager',
  'getInputRouter',
  'getEngineRenderer',
  'getGasEffectSystem',
  'getGasDataRegistry',
  'getSystemRegistry',
  'getStateManagerInstance',
  'getEngineController',
  'getSelectionSystem',
];

export function mountEngineGlobalProxy(): void {
  const runtimeMembers: Record<string, () => any> = {};
  for (const name of RUNTIME_PROXY_MEMBERS) {
    runtimeMembers[name] = makeRuntimeForwarder(name);
  }
  (globalThis as any).Engine = {
    time,
    random,
    timer,
    getEngineScene: getEngineSceneProxy,
    ...runtimeMembers,
  };
}

export function unmountEngineGlobalProxy(): void {
  if ((globalThis as any).Engine) {
    delete (globalThis as any).Engine;
  }
}

export interface EngineDebugTools {
  spawnStressTest?: (count: number) => { requested: number; spawned: number };
  spatialDebug?: Record<string, unknown>;
}

let currentDebugTools: { spawnStressTestHandler?: ((count: number) => { requested: number; spawned: number }); spatialDebugObject?: Record<string, unknown> } | null = null;

export function mountGlobalDebugTools(spawnStressTestHandler: (count: number) => { requested: number; spawned: number }, spatialDebugObject: Record<string, unknown>): void {
  currentDebugTools = {
    spawnStressTestHandler,
    spatialDebugObject,
  };
  (window as any).__spawnStressTest = spawnStressTestHandler;
  (window as any).__spatialDebug = spatialDebugObject;
}

export function unmountGlobalDebugTools(): void {
  if ((window as any).__spawnStressTest && currentDebugTools?.spawnStressTestHandler) {
    delete (window as any).__spawnStressTest;
  }
  if ((window as any).__spatialDebug && currentDebugTools?.spatialDebugObject) {
    delete (window as any).__spatialDebug;
  }
  currentDebugTools = null;
}

export function initEngineGlobal(): void {
  mountEngineGlobalProxy();
}

mountEngineGlobalProxy();


/** Shape of the `__ENGINE_PROXY__` global: optional subsystems exposed by the engine proxy. */
export interface EngineGlobalProxy {
  time?: { now(): number; date(): Date };
  random?: { next(): number };
  timer?: {
    setTimeout(handler: (...args: any[]) => void, timeout?: number, ...args: any[]): ReturnType<typeof globalThis.setTimeout>;
    clearTimeout(id: ReturnType<typeof globalThis.setTimeout>): void;
    setInterval(handler: (...args: any[]) => void, timeout?: number, ...args: any[]): ReturnType<typeof globalThis.setInterval>;
    clearInterval(id: ReturnType<typeof globalThis.setInterval>): void;
  };
}

/** Shape of the `__Engine` global facade, parked by bootstrapClientRuntime. */
export interface EngineGlobalEngineFacade {
  [key: string]: unknown;
}

/** Combined extensions available on the engine globals (`__Engine`, `__ENGINE_PROXY__`, `Engine`). */
export interface EngineGlobalExtensions {
  __ENGINE_PROXY__?: EngineGlobalProxy;
  __Engine?: EngineGlobalEngineFacade;
  Engine?: EngineGlobalEngineFacade;
}

declare global {
  interface Window {
    __spawnStressTest?: (count: number) => { requested: number; spawned: number };
    __spatialDebug?: Record<string, unknown>;
  }
}

function getGlobalProxy(): EngineGlobalProxy | undefined {
  return (globalThis as unknown as EngineGlobalExtensions).__ENGINE_PROXY__;
}

function getGlobalEngine(): EngineGlobalEngineFacade | null {
  return (globalThis as unknown as EngineGlobalExtensions).__Engine ?? null;
}

export const time = {
  now(): number {
    const proxy = getGlobalProxy();
    if (proxy?.time) return proxy.time.now();
    return Date.now();
  },
  seconds(): number {
    return this.now() / 1000;
  },
  date(): Date {
    const proxy = getGlobalProxy();
    if (proxy?.time) return proxy.time.date();
    return new Date();
  },
};

export const random = {
  next(): number {
    const proxy = getGlobalProxy();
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
    const proxy = getGlobalProxy();
    if (proxy?.timer?.setTimeout) {
      return proxy.timer.setTimeout(() => handler(...args), timeout ?? 0);
    }
    return globalThis.setTimeout(handler, timeout, ...args);
  },
  clearTimeout(id: ReturnType<typeof globalThis.setTimeout>): void {
    const proxy = getGlobalProxy();
    if (proxy?.timer?.clearTimeout) {
      proxy.timer.clearTimeout(id);
      return;
    }
    globalThis.clearTimeout(id);
  },
  setInterval(handler: (...args: any[]) => void, timeout?: number, ...args: any[]): ReturnType<typeof globalThis.setInterval> {
    const proxy = getGlobalProxy();
    if (proxy?.timer?.setInterval) {
      return proxy.timer.setInterval(() => handler(...args), timeout ?? 0);
    }
    return globalThis.setInterval(handler, timeout, ...args);
  },
  clearInterval(id: ReturnType<typeof globalThis.setInterval>): void {
    const proxy = getGlobalProxy();
    if (proxy?.timer?.clearInterval) {
      proxy.timer.clearInterval(id);
      return;
    }
    globalThis.clearInterval(id);
  },
};

function resolveRuntimeEngineApi(): EngineGlobalEngineFacade | null {
  return getGlobalEngine();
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
 * through that one seam. A call that arrives
 * before the bootstrap has parked the facade returns null rather than
 * throwing — the call sites are all `?.`-guarded, which is the correct
 * answer for "not initialised yet".
 *
 * THE ALLOW-LIST IS GONE, AND THAT IS THE POINT
 * ---------------------------------------------
 * The obvious repair — forward fourteen named members — was itself the bug.
 * A hand-written list of facade members is a SECOND declaration of the
 * facade's surface, and the first one (`EngineRuntimeApi`'s exports) never
 * knows it exists. It rotted exactly as a duplicate mapping does:
 * `getWeaponPresentationSystem` (right-click ADS) and `getGasAbilitySystem`
 * (skill-tome casting) were both missing, so `PlayController`'s
 * `Engine.getWeaponPresentationSystem?.()` was a no-op on every right-click —
 * no error, no warning, and every unit test below the call site green.
 *
 * The proxy now reads the member off the facade on every access, so the
 * facade module is the single owner of what the global can answer:
 *
 *   • facade parked, member is a function → forwarder bound to the facade,
 *   • facade parked, member is a value   → the value itself,
 *   • facade parked, member absent       → undefined (a typo stays visible),
 *   • facade not parked yet              → forwarder returning null
 *                                          ("not initialised", per call site).
 *
 * Forwarders are cached per name so `Engine.foo === Engine.foo` holds and a
 * hot input path cannot allocate one per call.
 */
function createRuntimeForwarder(property: string): (...args: unknown[]) => unknown {
  const forwarder = (...args: unknown[]): unknown => {
    const api = resolveRuntimeEngineApi();
    if (!api) return null;
    const member = (api as Record<string, unknown>)[property];
    if (typeof member !== 'function') return member;
    return member.apply(api, args);
  };
  Object.defineProperty(forwarder, 'name', { value: `${property}Forwarder` });
  return forwarder;
}

export function mountEngineGlobalProxy(): void {
  const forwarders = new Map<string, (...args: unknown[]) => unknown>();
  const forwarderFor = (property: string): ((...args: unknown[]) => unknown) => {
    let forwarder = forwarders.get(property);
    if (!forwarder) {
      forwarder = createRuntimeForwarder(property);
      forwarders.set(property, forwarder);
    }
    return forwarder;
  };

  const target: Record<string, unknown> = { time, random, timer };

  (globalThis as unknown as EngineGlobalExtensions).Engine = new Proxy(target, {
    get(targetObject, property, receiver) {
      if (typeof property !== 'string' || property in targetObject) {
        return Reflect.get(targetObject, property, receiver);
      }
      const api = resolveRuntimeEngineApi();
      if (api) {
        const member = (api as Record<string, unknown>)[property];
        if (typeof member !== 'function') return member;
      }
      return forwarderFor(property);
    },
  });
}

export function unmountEngineGlobalProxy(): void {
  const ext = globalThis as unknown as EngineGlobalExtensions;
  if (ext.Engine) {
    delete ext.Engine;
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
  window.__spawnStressTest = spawnStressTestHandler;
  window.__spatialDebug = spatialDebugObject;
}

export function unmountGlobalDebugTools(): void {
  if (window.__spawnStressTest && currentDebugTools?.spawnStressTestHandler) {
    delete window.__spawnStressTest;
  }
  if (window.__spatialDebug && currentDebugTools?.spatialDebugObject) {
    delete window.__spatialDebug;
  }
  currentDebugTools = null;
}

export function initEngineGlobal(): void {
  mountEngineGlobalProxy();
}

mountEngineGlobalProxy();


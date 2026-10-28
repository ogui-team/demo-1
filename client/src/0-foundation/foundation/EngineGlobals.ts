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
function createRuntimeForwarder(property: string): (...args: any[]) => any {
  const forwarder = (...args: any[]): any => {
    const api = resolveRuntimeEngineApi();
    if (!api) return null;
    const member = api[property];
    if (typeof member !== 'function') return member;
    return member.apply(api, args);
  };
  Object.defineProperty(forwarder, 'name', { value: `${property}Forwarder` });
  return forwarder;
}

export function mountEngineGlobalProxy(): void {
  const forwarders = new Map<string, (...args: any[]) => any>();
  const forwarderFor = (property: string): ((...args: any[]) => any) => {
    let forwarder = forwarders.get(property);
    if (!forwarder) {
      forwarder = createRuntimeForwarder(property);
      forwarders.set(property, forwarder);
    }
    return forwarder;
  };

  const target: Record<string, unknown> = { time, random, timer };

  (globalThis as any).Engine = new Proxy(target, {
    get(targetObject, property, receiver) {
      if (typeof property !== 'string' || property in targetObject) {
        return Reflect.get(targetObject, property, receiver);
      }
      const api = resolveRuntimeEngineApi();
      if (api) {
        const member = api[property];
        if (typeof member !== 'function') return member;
      }
      return forwarderFor(property);
    },
  });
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


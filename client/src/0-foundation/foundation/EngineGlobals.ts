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

export function mountEngineGlobalProxy(): void {
  (globalThis as any).Engine = {
    time,
    random,
    timer,
    getEngineScene: getEngineSceneProxy,
    getEngineController: () => (globalThis as any).__Engine?.getEngineController?.() ?? null,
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


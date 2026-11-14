/**
 * Global Engine Namespace Declaration
 *
 * Declares the Engine global so files can use Engine.time.now() and
 * Engine.random.next() without a per-file import.
 *
 * The actual implementation is attached to globalThis in Engine.ts.
 */

// WebGPU ambient globals (GPUDevice, GPUBuffer, GPUBufferUsage, navigator.gpu,
// ...). The directive adds the declaration package to the whole client
// program, so every file under src/ can name those types.
//
// This must stay in global.d.ts: it is the ONLY .d.ts path not matched by
// `.gitignore`'s `client/src/**/*.d.ts` rule, so a reference placed anywhere
// else under src/ would be ignored, never committed, and the first fresh clone
// would fail type-check with "Cannot find name 'GPUDevice'".
//
// Note what this does NOT give us: `@webgpu/types` ships types only. The runtime
// objects `GPUBufferUsage` and `GPUMapMode` exist solely in a browser with
// WebGPU, so the numeric bitflags used by the gpu primitives are written out in
// client/src/0-foundation/gpu/GpuConstants.ts instead of read from the global.
/// <reference types="@webgpu/types" />

// three's meshopt decoder ships as a JS module with no type declaration in
// `@types/three`. The decoder is the COMPRESSED-geometry extension; the real
// shape is `{ supported: boolean, ready: Promise, decodeGeometry(), decodePrimitive() }`
// and GLTFLoader's `setMeshoptDecoder` accepts it structurally, so `any` at the
// boundary is the honest width — narrow types here would be a claim the vendor
// module does not make. Declared HERE (the one committed .d.ts) and not beside
// the import, per the rule above.
declare module 'three/examples/jsm/libs/meshopt_decoder.module.js' {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  export const MeshoptDecoder: any;
}

interface EngineTimeApi {
  now(): number;
  seconds(): number;
  date(): Date;
}

interface EngineRandomApi {
  next(): number;
  nextInt(min: number, max: number): number;
  nextFloat(min: number, max: number): number;
}

interface EngineTimerApi {
  setTimeout(handler: (...args: any[]) => void, timeout?: number, ...args: any[]): ReturnType<typeof globalThis.setTimeout>;
  clearTimeout(id: ReturnType<typeof globalThis.setTimeout>): void;
  setInterval(handler: (...args: any[]) => void, timeout?: number, ...args: any[]): ReturnType<typeof globalThis.setInterval>;
  clearInterval(id: ReturnType<typeof globalThis.setInterval>): void;
}

interface EngineGlobal {
  readonly time: EngineTimeApi;
  readonly random: EngineRandomApi;
  readonly timer: EngineTimerApi;
  [key: string]: any;
}

declare var Engine: EngineGlobal;

declare const __BUILD_VERSION__: string;

declare const process: {
  env: {
    NODE_ENV?: string;
    [key: string]: string | undefined;
  };
};

declare var module: {
  hot?: {
    accept: (path?: string | string[], callback?: (...args: any[]) => void) => void;
    dispose: (callback: (data: any) => void) => void;
    decline: (path?: string | string[]) => void;
    [key: string]: any;
  };
  [key: string]: any;
};

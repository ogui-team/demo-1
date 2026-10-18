import * as THREE from 'three';

export type RenderBackendKind = 'webgl2' | 'webgpu';

export interface RenderBackendCreateOptions {
  antialias?: boolean;
  alpha?: boolean;
  powerPreference?: 'default' | 'high-performance' | 'low-power';
  preserveDrawingBuffer?: boolean;
}

export interface IRenderBackend {
  readonly kind: RenderBackendKind;
  createRenderer(canvas: HTMLCanvasElement, options?: RenderBackendCreateOptions): THREE.WebGLRenderer;
  supports(feature: string): boolean;
  dispose(): void;
}

export class WebGL2RenderBackend implements IRenderBackend {
  readonly kind: RenderBackendKind = 'webgl2';
  private renderer: THREE.WebGLRenderer | null = null;

  createRenderer(canvas: HTMLCanvasElement, options?: RenderBackendCreateOptions): THREE.WebGLRenderer {
    const renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: options?.antialias ?? false,
      alpha: options?.alpha ?? false,
      powerPreference: options?.powerPreference ?? 'high-performance',
      preserveDrawingBuffer: options?.preserveDrawingBuffer ?? false,
    });
    this.renderer = renderer;
    return renderer;
  }

  supports(feature: string): boolean {
    if (feature === 'webgpu') return false;
    if (feature === 'instancing') return true;
    if (feature === 'shadow-maps') return true;
    return false;
  }

  dispose(): void {
    if (this.renderer) {
      this.renderer.dispose();
      this.renderer = null;
    }
  }
}

export class WebGPURenderBackend implements IRenderBackend {
  readonly kind: RenderBackendKind = 'webgpu';
  private renderer: THREE.WebGLRenderer | null = null;

  createRenderer(canvas: HTMLCanvasElement, options?: RenderBackendCreateOptions): THREE.WebGLRenderer {
    // WebGPU path is not available in three.js r0.152 stable; fall back to
    // WebGL2 so callers always receive a working renderer. The backend kind
    // still reports 'webgpu' for capability negotiation, but the underlying
    // device is WebGL2 until the WebGPU adapter is wired.
    const fallback = new WebGL2RenderBackend();
    const renderer = fallback.createRenderer(canvas, options);
    this.renderer = renderer;
    return renderer;
  }

  supports(feature: string): boolean {
    if (feature === 'webgpu') return true;
    if (feature === 'instancing') return true;
    if (feature === 'shadow-maps') return true;
    return false;
  }

  dispose(): void {
    if (this.renderer) {
      this.renderer.dispose();
      this.renderer = null;
    }
  }
}

export function detectRenderBackend(): RenderBackendKind {
  if (typeof navigator === 'undefined') return 'webgl2';
  const nav = navigator as { gpu?: unknown };
  if (nav.gpu && typeof (nav.gpu as { requestAdapter?: unknown }).requestAdapter === 'function') {
    return 'webgpu';
  }
  return 'webgl2';
}

export function createRenderBackend(kind?: RenderBackendKind): IRenderBackend {
  const resolved = kind ?? detectRenderBackend();
  return resolved === 'webgpu' ? new WebGPURenderBackend() : new WebGL2RenderBackend();
}

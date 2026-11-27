import * as THREE from 'three';

export const DEFAULT_SCENE_ROOT_ID = 'engine-scene-root';
export const EDITOR_VIEWPORT_ID = 'editor-center-viewport';
export const PLAY_VIEWPORT_ID = 'play-fullscreen-viewport';

interface RendererRebindServiceConfig {
  getScene: () => THREE.Scene | null;
  getRenderer: () => THREE.WebGLRenderer | null;
}

export class RendererRebindService {
  private readonly getSceneRef: () => THREE.Scene | null;
  private readonly getRendererRef: () => THREE.WebGLRenderer | null;
  private activeBinding: { sceneRootId: string; viewportId: string; boundAt: number } | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private observedHost: HTMLElement | null = null;

  constructor(config: RendererRebindServiceConfig) {
    this.getSceneRef = config.getScene;
    this.getRendererRef = config.getRenderer;
  }

  async bindSceneRootToViewport(sceneRootId: string, viewportId: string): Promise<boolean> {
    const scene = this.getSceneRef();
    const renderer = this.getRendererRef();
    if (!scene || !renderer) {
      return false;
    }

    if (!scene.name) {
      scene.name = DEFAULT_SCENE_ROOT_ID;
    }

    if (scene.name !== sceneRootId) {
      console.warn('[RendererRebindService] Scene root mismatch', {
        requested: sceneRootId,
        actual: scene.name,
        viewportId,
      });
      return false;
    }

    const canvas = renderer.domElement;
    const host = this.resolveViewportHost(viewportId);
    if (!canvas || !host) {
      return false;
    }

    // `pointer-events` is an INHERITED property, and in editor mode the canvas
    // is re-parented into `#editor-center-viewport` — the dock's center slot,
    // which is deliberately `pointer-events: none` so it never swallows a
    // viewport click (EditorDockLayout.ts). Inheritance therefore reaches the
    // canvas itself, and nothing else in the chain (initRenderer, index.html,
    // this method) declares a value for it.
    //
    // The consequence is invisible to the pointer path and fatal to drag and
    // drop. Left click survives it: InputManager listens on `window` and never
    // consults `event.target`, so a click over a non-hit-testable canvas is
    // still delivered and routed. HTML5 drag events are the opposite — the
    // browser runs its own hit test and dispatches to whatever it finds, so a
    // canvas the cursor cannot hit is a canvas that can never receive `dragover`
    // or `drop`. That is the whole reason the viewport placement preview never
    // appeared and the drop went nowhere.
    //
    // Declaring `auto` here re-admits the canvas to the hit test WITHOUT
    // re-enabling the slot: the slot stays transparent, so the layout wrappers
    // remain non-interactive exactly as the center-slot fix intended, and only
    // the actual viewport surface becomes clickable.
    canvas.style.pointerEvents = 'auto';

    if (viewportId === PLAY_VIEWPORT_ID) {
      if (canvas.parentElement !== document.body) {
        document.body.appendChild(canvas);
      }
      canvas.style.position = 'fixed';
      canvas.style.inset = '0';
      canvas.style.width = '100%';
      canvas.style.height = '100%';
      canvas.style.display = 'block';
      canvas.style.zIndex = '1';
    } else {
      if (canvas.parentElement !== host) {
        host.replaceChildren(canvas);
      }
      canvas.style.position = 'absolute';
      canvas.style.inset = '0';
      canvas.style.width = '100%';
      canvas.style.height = '100%';
      canvas.style.display = 'block';
      canvas.style.zIndex = '1';
    }

    await this.waitForLayoutFlush();

    const bounds = this.getViewportBounds(viewportId, host);
    this.setSafeRendererSize(renderer, bounds.width, bounds.height);
    this.observeViewportHost(viewportId, host);
    this.activeBinding = {
      sceneRootId,
      viewportId,
      boundAt: Date.now(),
    };
    return true;
  }

  /**
   * Keep the WebGL backbuffer in sync with the bound viewport host.
   *
   * The editor dock uses CSS grid with resizable side panels, so the center
   * slot can change size after binding (dock resize, window resize, panel
   * collapse). Without this observer the canvas keeps its bind-time buffer
   * size and renders stretched or 1px-wide output.
   */
  private observeViewportHost(viewportId: string, host: HTMLElement): void {
    if (viewportId === PLAY_VIEWPORT_ID) {
      // Play mode binds to body with fixed 100% styling; window resize is
      // already handled by the engine's own resize path.
      this.disconnectResizeObserver();
      return;
    }

    if (typeof ResizeObserver === 'undefined') {
      return;
    }

    if (!this.resizeObserver) {
      this.resizeObserver = new ResizeObserver(() => this.syncRendererToViewport());
    }

    if (this.observedHost !== host) {
      this.disconnectResizeObserver();
      this.observedHost = host;
      this.resizeObserver.observe(host);
    }
  }

  private disconnectResizeObserver(): void {
    if (this.resizeObserver) {
      this.resizeObserver.disconnect();
    }
    this.observedHost = null;
  }

  private syncRendererToViewport(): void {
    const binding = this.activeBinding;
    const renderer = this.getRendererRef();
    if (!binding || !renderer) {
      return;
    }

    const host = this.resolveViewportHost(binding.viewportId);
    if (!host) {
      return;
    }

    const bounds = this.getViewportBounds(binding.viewportId, host);
    this.setSafeRendererSize(renderer, bounds.width, bounds.height);
  }

  private setSafeRendererSize(renderer: THREE.WebGLRenderer, width: number, height: number): void {
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
      return;
    }
    renderer.setSize(Math.max(1, Math.floor(width)), Math.max(1, Math.floor(height)), false);
  }

  dispose(): void {
    this.disconnectResizeObserver();
    if (this.resizeObserver) {
      this.resizeObserver = null;
    }
    this.activeBinding = null;
  }

  getActiveBinding(): { sceneRootId: string; viewportId: string; boundAt: number } | null {
    return this.activeBinding;
  }

  private resolveViewportHost(viewportId: string): HTMLElement | null {
    if (typeof document === 'undefined') {
      return null;
    }

    if (viewportId === PLAY_VIEWPORT_ID) {
      return document.body;
    }

    return document.getElementById(viewportId);
  }

  private getViewportBounds(viewportId: string, host: HTMLElement): { width: number; height: number } {
    if (viewportId === PLAY_VIEWPORT_ID) {
      return {
        width: Math.max(1, window.innerWidth),
        height: Math.max(1, window.innerHeight),
      };
    }

    const rect = host.getBoundingClientRect();
    return {
      width: Math.max(1, rect.width),
      height: Math.max(1, rect.height),
    };
  }

  private async waitForLayoutFlush(): Promise<void> {
    if (typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') {
      return;
    }

    await new Promise<void>((resolve) => {
      // Safety net: requestAnimationFrame does not fire in a hidden/background
      // tab, so without a timeout the editor open would hang forever waiting
      // for a frame that never comes (the loading overlay would stay up and
      // swallow every pointer event — "the editor is stuck").
      const timer = setTimeout(resolve, 250);
      window.requestAnimationFrame(() => {
        window.requestAnimationFrame(() => {
          clearTimeout(timer);
          resolve();
        });
      });
    });
  }
}
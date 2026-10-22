// @vitest-environment happy-dom
//
// THE REPORT THIS FILE IS ABOUT
// =============================
// The playtest reported, verbatim, from the editor:
//
//   THREE.WebGLRenderer: A WebGL context could not be created. Reason: Canvas has an existing context of a different type
//   THREE.WebGLRenderer: Error creating WebGL context.
//
// WHAT THAT MESSAGE IS
// ====================
// A canvas can hold exactly ONE rendering context for its whole life. When the
// browser is asked for a context of a DIFFERENT kind on a canvas that already
// holds one, it refuses, fires `webglcontextcreationerror` with the status
// message "Canvas has an existing context of a different type", and returns
// null. three.js listens for that event (three.module.js:28247, registered
// before the context is created) and prints the line above, then throws
// "Error creating WebGL context." (three.module.js:27862).
//
// So the message is not a flake, not a GPU driver problem, and not a symptom of
// "too many contexts" — it is the browser saying that somebody asked this
// canvas for a second KIND of context.
//
// THE FAKE BROWSER BELOW
// ======================
// happy-dom has no WebGL, so this file replaces two things and nothing else:
//
//   1. `HTMLCanvasElement.prototype.getContext` — a fake browser that enforces
//      the two rules the real one enforces: ONE CONTEXT KIND PER CANVAS, and a
//      budget of live WebGL contexts.
//   2. `THREE.WebGLRenderer` — a stand-in that reproduces three.js r152's
//      semantics exactly, INCLUDING the one that matters here:
//
//        `renderer.dispose()` frees three.js's own bookkeeping and NEVER calls
//        `WEBGL_lose_context.loseContext()` (three.module.js:28179-28210).
//        `renderer.forceContextLoss()` is the only thing that does.
//
//      A fake whose `dispose()` released the context would make the disposal
//      rule untestable, and the rule is the whole point.
//
// WHAT IS ASSERTED
// ================
//   - the panel draws a thumbnail AT ALL (the reported bug);
//   - no canvas is ever asked for a second kind of context (the failure mode
//     cannot recur);
//   - the panel can be OPENED, CLOSED and OPENED AGAIN, and the second open
//     still draws (the reopen);
//   - `destroy()` releases the CONTEXT, not just the DOM node.
//
// The reopen is the test that matters. A test that opens the panel once cannot
// tell a released context from a leaked one.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type ContextKind = '2d' | 'webgl2' | 'webgl' | 'experimental-webgl';

interface FakeContext {
  readonly kind: ContextKind;
  readonly lost: boolean;
  getContextAttributes(): { alpha: boolean };
  getExtension(name: string): { loseContext(): void } | null;
}

/**
 * The fake browser and the fake renderer.
 *
 * `vi.hoisted` because the `vi.mock` factory below runs before this file's
 * imports are evaluated, and both need to exist before the mocked `three`
 * module is built.
 */
const harness = vi.hoisted(() => {
  const browser = {
    /** WebGL contexts the fake browser believes are alive. */
    liveContexts: 0,
    /** How many contexts were ever handed out. */
    createdContexts: 0,
    /**
     * How many live contexts the fake browser will allow.
     *
     * ONE, deliberately. Chrome's real cap is around sixteen, which means a
     * leaked context stays invisible for a dozen open/close cycles and then
     * the panel stops working for no visible reason. A budget of one turns
     * that slow failure into an immediate, obvious one — and it makes the
     * test say WHICH leak it caught.
     */
    maxLiveContexts: 1,
    /** Every `getContext` call, in order. */
    requests: [] as Array<{ kind: string; canvasId: number }>,
    /** Every request the fake browser REFUSED, and why. */
    refusals: [] as string[],
  };

  let canvasSerial = 0;
  const canvasIds = new WeakMap<object, number>();

  function canvasId(canvas: object): number {
    let id = canvasIds.get(canvas);
    if (id === undefined) {
      canvasSerial += 1;
      id = canvasSerial;
      canvasIds.set(canvas, id);
    }
    return id;
  }

  const contexts = new WeakMap<object, FakeContext>();

  function makeContext(kind: ContextKind): FakeContext {
    const context: FakeContext = {
      kind,
      lost: false,
      getContextAttributes: () => ({ alpha: true }),
      getExtension: (name: string) => {
        if (name !== 'WEBGL_lose_context') return null;
        return {
          loseContext: () => {
            if (context.lost) return;
            (context as { lost: boolean }).lost = true;
            if (kind !== '2d') browser.liveContexts -= 1;
          },
        };
      },
    };
    return context;
  }

  /**
   * The fake `getContext`. This is where the browser's two rules live.
   */
  function getContext(this: HTMLCanvasElement, contextId: string): unknown {
    browser.requests.push({ kind: contextId, canvasId: canvasId(this) });

    const existing = contexts.get(this);
    if (existing) {
      if (existing.kind !== contextId) {
        browser.refusals.push(
          `${contextId} refused on canvas #${canvasId(this)}: it already holds a ${existing.kind} context`,
        );
        return null;
      }
      // Same kind: the browser hands back the SAME context.
      return existing;
    }

    if (contextId === '2d') {
      const context = makeContext('2d');
      contexts.set(this, context);
      return context;
    }

    if (contextId !== 'webgl2' && contextId !== 'webgl' && contextId !== 'experimental-webgl') {
      return null;
    }

    if (browser.liveContexts >= browser.maxLiveContexts) {
      browser.refusals.push(
        `${contextId} refused: the browser has ${browser.liveContexts} live WebGL context(s) already`,
      );
      return null;
    }

    const context = makeContext(contextId);
    contexts.set(this, context);
    browser.liveContexts += 1;
    browser.createdContexts += 1;
    return context;
  }

  /**
   * The fake renderer.
   *
   * Its `dispose()` deliberately does NOT release the context, because
   * three.js r152's `dispose()` does not either.
   */
  class FakeWebGLRenderer {
    readonly domElement: HTMLCanvasElement;
    readonly context: FakeContext;
    disposed = false;
    contextLossForced = false;
    renderCount = 0;

    constructor(parameters: {
      canvas?: HTMLCanvasElement;
      context?: FakeContext;
    } = {}) {
      const canvas = parameters.canvas ?? document.createElement('canvas');
      this.domElement = canvas;

      let context = parameters.context ?? null;
      if (!context) {
        // three.js r152's own acquisition order.
        for (const name of ['webgl2', 'webgl', 'experimental-webgl'] as const) {
          const candidate = canvas.getContext(name) as FakeContext | null;
          if (candidate) {
            context = candidate;
            break;
          }
        }
        if (!context) throw new Error('Error creating WebGL context.');
      }
      this.context = context;
      renderers.push(this);
    }

    render(): void {
      this.renderCount += 1;
    }

    dispose(): void {
      // FAITHFUL to three.js r152: this frees the renderer's own bookkeeping
      // and NEVER calls `WEBGL_lose_context.loseContext()`.
      this.disposed = true;
    }

    forceContextLoss(): void {
      this.contextLossForced = true;
      this.context.getExtension('WEBGL_lose_context')?.loseContext();
    }
  }

  const renderers: FakeWebGLRenderer[] = [];

  return { browser, getContext, makeContext, FakeWebGLRenderer, renderers };
});

vi.mock('three', async (importOriginal) => {
  const actual = await importOriginal<typeof import('three')>();
  return { ...actual, WebGLRenderer: harness.FakeWebGLRenderer };
});

import * as THREE from 'three';
import { ModelBrowserPanel } from '@engine/4-runtime/ui/docking/ModelBrowserPanel';
import {
  clearRegistry,
  registerModelTemplate,
} from '@engine/2-systems/gameplay/systems/assets/AssetRegistry';

const MODEL_KEY = 'model_browser_probe';

/** The frames the panel has queued, drained by `flushFrames`. */
let queuedFrames: FrameRequestCallback[] = [];
let nextFrameId = 1;

function flushFrames(count: number): void {
  for (let i = 0; i < count; i += 1) {
    const batch = queuedFrames;
    queuedFrames = [];
    for (const callback of batch) callback(0);
  }
}

/** Lets every pending promise settle. The panel's `reload()` is async. */
async function settle(): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
}

/**
 * Opens the panel and runs its thumbnail sweep to completion.
 *
 * The sweep renders one card per animation frame, so the frames are flushed
 * rather than waited on — a test that sleeps is a test that flakes.
 */
async function openPanel(): Promise<ModelBrowserPanel> {
  const panel = new ModelBrowserPanel();
  document.body.appendChild(panel.getElement());
  await settle();
  flushFrames(12);
  await settle();
  flushFrames(12);
  return panel;
}

/** The thumbnail the panel drew, if it drew one. */
function thumbnailOf(panel: ModelBrowserPanel): HTMLImageElement | null {
  return panel.getElement().querySelector<HTMLImageElement>('.model-browser__thumb img');
}

describe('ModelBrowserPanel WebGL context', () => {
  const originalGetContext = HTMLCanvasElement.prototype.getContext;
  const originalGetBoundingClientRect = Element.prototype.getBoundingClientRect;

  beforeEach(() => {
    harness.browser.liveContexts = 0;
    harness.browser.createdContexts = 0;
    harness.browser.maxLiveContexts = 1;
    harness.browser.requests.length = 0;
    harness.browser.refusals.length = 0;
    harness.renderers.length = 0;
    queuedFrames = [];
    nextFrameId = 1;

    // The fake browser. `getContext` is the ONLY thing replaced: the panel
    // must reach the browser's context rules through the real DOM API.
    HTMLCanvasElement.prototype.getContext = harness.getContext as unknown as HTMLCanvasElement['getContext'];

    // happy-dom reports a zero-sized rect for everything, and the panel
    // deliberately waits for a non-zero rect before it renders anything.
    Element.prototype.getBoundingClientRect = function getBoundingClientRectStub(): DOMRect {
      return {
        x: 0, y: 0, top: 0, left: 0, right: 640, bottom: 480, width: 640, height: 480,
        toJSON: () => ({}),
      } as DOMRect;
    };

    globalThis.requestAnimationFrame = ((callback: FrameRequestCallback): number => {
      queuedFrames.push(callback);
      const id = nextFrameId;
      nextFrameId += 1;
      return id;
    }) as typeof requestAnimationFrame;
    globalThis.cancelAnimationFrame = (() => {}) as typeof cancelAnimationFrame;

    // The authored-model probe fetches a `.glb` per registered key. A 404
    // settles it immediately; without this the panel's first render would wait
    // on the network.
    vi.stubGlobal('fetch', () => Promise.resolve({
      ok: false,
      status: 404,
      headers: { get: () => null },
    } as unknown as Response));

    clearRegistry();
    registerModelTemplate(MODEL_KEY, () => new THREE.Mesh(
      new THREE.BoxGeometry(1, 2, 1),
      new THREE.MeshLambertMaterial({ color: 0x88ff88 }),
    ));
  });

  afterEach(() => {
    HTMLCanvasElement.prototype.getContext = originalGetContext;
    Element.prototype.getBoundingClientRect = originalGetBoundingClientRect;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    document.body.innerHTML = '';
    clearRegistry();
  });

  it('draws a thumbnail — the panel never asked a canvas for two kinds of context', async () => {
    const panel = await openPanel();

    // PROVED IT MATCHED: a renderer was built and a frame was rendered. Without
    // these, "no thumbnail" and "the sweep never ran" look identical.
    expect(harness.renderers).toHaveLength(1);
    expect(harness.renderers[0].renderCount).toBeGreaterThan(0);
    expect(harness.browser.createdContexts).toBe(1);

    const image = thumbnailOf(panel);
    expect(image).not.toBeNull();
    expect(image!.getAttribute('src')).toMatch(/^data:image\/png/);

    // THE REPORTED FAILURE MODE. A canvas that already holds a context is
    // never asked for a different kind, and the browser never refuses.
    expect(harness.browser.refusals).toEqual([]);
    expect(harness.browser.requests.filter((request) => request.kind === '2d')).toEqual([]);

    // One kind of context per canvas, and that kind is WebGL.
    const kindsByCanvas = new Map<number, Set<string>>();
    for (const request of harness.browser.requests) {
      const kinds = kindsByCanvas.get(request.canvasId) ?? new Set<string>();
      kinds.add(request.kind);
      kindsByCanvas.set(request.canvasId, kinds);
    }
    for (const kinds of kindsByCanvas.values()) {
      expect(kinds.size).toBe(1);
      expect([...kinds][0]).not.toBe('2d');
    }

    panel.destroy();
  });

  it('releases the CONTEXT on destroy, not just the DOM node', async () => {
    const panel = await openPanel();

    expect(harness.browser.liveContexts).toBe(1);
    const renderer = harness.renderers[0];

    panel.destroy();

    // The DOM is gone...
    expect(document.body.contains(panel.getElement())).toBe(false);
    // ...and the CONTEXT came back. `renderer.dispose()` alone would NOT have
    // done this: the fake's `dispose()` is faithful to three.js r152 and
    // releases nothing.
    expect(renderer.disposed).toBe(true);
    expect(renderer.contextLossForced).toBe(true);
    expect(harness.browser.liveContexts).toBe(0);
  });

  it('works when it is opened, closed, and opened AGAIN', async () => {
    // ── THE FIRST OPEN ────────────────────────────────────────────────────
    const first = await openPanel();
    expect(thumbnailOf(first)).not.toBeNull();

    first.destroy();

    // ── THE SECOND OPEN ───────────────────────────────────────────────────
    //
    // THE REOPEN. If the first panel kept its WebGL context, the browser has
    // nothing left to give and this card never gets a thumbnail. The first
    // open above PASSES in that case — which is exactly why a test that opens
    // the panel once cannot see this bug.
    const second = await openPanel();
    expect(thumbnailOf(second)).not.toBeNull();

    // And the second panel's own context came back when it closed.
    second.destroy();
    expect(harness.browser.liveContexts).toBe(0);
  });

  it('survives five open/close cycles without spending a context each time', async () => {
    for (let cycle = 0; cycle < 5; cycle += 1) {
      const panel = await openPanel();
      expect(thumbnailOf(panel)).not.toBeNull();
      panel.destroy();
      expect(harness.browser.liveContexts).toBe(0);
    }
    expect(harness.browser.createdContexts).toBe(5);
  });

  it('two panels open at once do not fight over a canvas', async () => {
    harness.browser.maxLiveContexts = 2;

    const first = await openPanel();
    const second = await openPanel();

    expect(harness.browser.liveContexts).toBe(2);
    expect(harness.browser.refusals).toEqual([]);
    expect(thumbnailOf(first)).not.toBeNull();
    expect(thumbnailOf(second)).not.toBeNull();

    // Two canvases, two contexts — never one canvas with two renderers on it.
    const canvases = new Set(harness.browser.requests.map((request) => request.canvasId));
    expect(canvases.size).toBe(2);

    first.destroy();
    second.destroy();
    expect(harness.browser.liveContexts).toBe(0);
  });

  it('says why a thumbnail is missing instead of failing silently', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    // A browser with no WebGL at all.
    harness.browser.maxLiveContexts = 0;

    const panel = await openPanel();

    expect(thumbnailOf(panel)).toBeNull();
    const reported = warn.mock.calls
      .map((call) => call.map((argument) => String(argument)).join(' '))
      .filter((message) => message.includes('[ModelBrowser]'));
    expect(reported.length).toBeGreaterThan(0);
    expect(reported.join('\n')).toMatch(/no WebGL context/);

    panel.destroy();
  });
});

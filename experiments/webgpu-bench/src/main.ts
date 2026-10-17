/**
 * Browser bootstrap. Everything asynchronous and everything global lives here,
 * so `bench.ts` can be driven by a `for` loop under vitest with no GPU present.
 * That split is the whole reason this experiment is verifiable at all.
 */
async function bootstrap(): Promise<void> {
  requireBenchEnvironment();

  const canvasEl = document.getElementById("c") as HTMLCanvasElement | null;
  const hudEl = document.getElementById("hud");
  if (!canvasEl || !hudEl) throw new Error("missing canvas/hud");
  // Both narrowed to non-null once, at the top. `hud` is captured by callbacks
  // that run later, where TypeScript correctly loses the earlier `if` guard.
  const hud: HTMLElement = hudEl;

  const adapter = await navigator.gpu.requestAdapter();
  if (!adapter) throw new Error("WebGPU adapter not found");
  const device = await adapter.requestDevice();
  if (!device) throw new Error("WebGPU device not found");

  const ctx = canvasEl.getContext("webgpu");
  if (!ctx) throw new Error("WebGPU context not found");

  const format = navigator.gpu.getPreferredCanvasFormat();

  const loadShader = async (name: string): Promise<string> =>
    (await fetch(`/shaders/${name}`)).text();

  const bench = createBench({
    device,
    ctx,
    format,
    shaders: { vertex: quadVertexWgsl, fragment: quadFragmentWgsl },
    // A view over the element so the bench never touches `window`: `frame()` is
    // driven from here, and a module that reads globals cannot be driven from a
    // test.
    canvas: {
      get width(): number {
        return canvasEl.width;
      },
      set width(v: number) {
        canvasEl.width = v;
      },
      get height(): number {
        return canvasEl.height;
      },
      set height(v: number) {
        canvasEl.height = v;
      },
      get clientWidth(): number {
        return canvasEl.clientWidth;
      },
      set clientWidth(v: number) {
        canvasEl.clientWidth = v;
      },
      get clientHeight(): number {
        return canvasEl.clientHeight;
      },
      set clientHeight(v: number) {
        canvasEl.clientHeight = v;
      },
      get devicePixelRatio(): number {
        return window.devicePixelRatio || 1;
      },
      addEventListener: (type: string, handler: () => void): void =>
        window.addEventListener(type, handler),
      removeEventListener: (type: string, handler: () => void): void =>
        window.removeEventListener(type, handler),
    },
  });

  const probe: BenchProbe = bench.probe;
  (window as unknown as { __webgpuBenchProbe: BenchProbe }).__webgpuBenchProbe = probe;

  // A device-level failure (context loss, OOM) is surfaced rather than silently
  // stopping the loop: rAF keeps running, so a stuck canvas would otherwise look
  // like a slow scene.
  device.lost.then((info) => {
    hud.textContent = `GPU DEVICE LOST: ${info.reason} — ${info.message}`;
  });

  let running = true;
  const onBeforeUnload = (): void => {
    running = false;
    bench.dispose();
  };
  window.addEventListener("beforeunload", onBeforeUnload);

  const frame = (now: number): void => {
    if (!running) return;
    // `frame()` is called exactly once per animation frame. Calling it twice
    // would integrate the simulation twice and report a dt that belongs to a
    // step the GPU never drew.
    const dt = bench.frame(now);
    hud.textContent = `entities: ${probe.read().entities}\ndt: ${dt.toFixed(4)}s`;
    requestAnimationFrame(frame);
  };

  requestAnimationFrame(frame);
}

bootstrap().catch((e) => {
  const h = document.getElementById("hud");
  if (h) h.textContent = `ERR: ${String(e)}`;
  console.error(e);
});

/**
 * ENTRY — the ignition.
 *
 * Opt-in, never automatic: the harness only wakes when the page is loaded with
 * `?agent=curious` (or `?agent=1`). This keeps every normal boot and every test
 * run untouched, and it means the agent can be pointed at any map the engine can
 * build — aurelia_frontier included — without a code change.
 *
 * The wiring is the whole Ethos in one place: perception through `__Engine`, action
 * through a DOM synthetic sink into the real InputRouter, memory in localStorage,
 * artifacts on `window.__curiousAgentRecords`, and the tick from the engine's own
 * update hook. Nothing here reaches past the facade.
 */

import { createEngineWorldReader, type EngineFacadeLike } from './describeWorld';
import { DomSyntheticInputSink, IntentExecutor } from './executor';
import { type Director } from './director';
import { directorFromConfig, readDirectorConfig, type DirectorConfig } from './config';
import { TheoremStore } from './logos';
import { BrowserArtifactSink, LocalMemoryStore } from './artifacts';
import { CuriousAgentRunner, type TickSource } from './runner';

interface EngineFacadeWithTick extends EngineFacadeLike {
  onEngineUpdate?: (callback: (deltaSeconds: number) => void) => (() => void) | void;
}

export interface BootstrapOptions {
  director?: Director;
  /** Overrides URL/localStorage resolution (tests, the fleet runner). */
  directorConfig?: DirectorConfig;
  reload?: () => void;
  epochDurationMs?: number;
}

export function bootstrap(engine: EngineFacadeWithTick, options: BootstrapOptions = {}): CuriousAgentRunner {
  const reader = createEngineWorldReader(engine);
  const executor = new IntentExecutor({
    sink: new DomSyntheticInputSink(),
    readSnapshot: () => reader.read(),
  });

  const sink = new BrowserArtifactSink();

  const config: DirectorConfig =
    options.directorConfig ??
    readDirectorConfig(
      typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : new URLSearchParams(),
      typeof localStorage !== 'undefined' ? localStorage : null,
    );
  const director: Director = options.director ?? directorFromConfig(config, sink);

  return new CuriousAgentRunner({
    reader,
    executor,
    director,
    store: new TheoremStore(),
    sink,
    memory: new LocalMemoryStore(),
    tickSource: engineTickSource(engine),
    ...(options.epochDurationMs !== undefined ? { epochDurationMs: options.epochDurationMs } : {}),
    ...(options.reload !== undefined ? { reload: options.reload } : {}),
  });
}

/** Prefer the engine's own update hook; fall back to RAF so the harness still runs. */
export function engineTickSource(engine: EngineFacadeWithTick): TickSource {
  return (callback) => {
    if (typeof engine.onEngineUpdate === 'function') {
      const unsubscribe = engine.onEngineUpdate((deltaSeconds) => callback(deltaSeconds * 1000));
      return () => {
        if (typeof unsubscribe === 'function') unsubscribe();
      };
    }
    let last = now();
    let raf = 0;
    const loop = (t: number): void => {
      const dt = t - last;
      last = t;
      callback(dt);
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  };
}

function now(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

function autoStart(attempt = 0): void {
  const params = new URLSearchParams(window.location.search);
  const mode = params.get('agent');
  if (mode !== 'curious' && mode !== '1') return;

  // The facade is published during the engine's async boot, which may not have
  // run by DOMContentLoaded. Poll for it rather than giving up on the first tick.
  const engine = (window as unknown as { __Engine?: EngineFacadeWithTick }).__Engine;
  if (engine === undefined) {
    if (attempt < 80) {
      window.setTimeout(() => autoStart(attempt + 1), 250);
      return;
    }
    console.warn('[curious-agent] ?agent set but window.__Engine never appeared — not starting.');
    return;
  }

  const epochRaw = params.get('epochMs');
  const epochMs =
    epochRaw !== null && Number.isFinite(Number(epochRaw)) ? Number(epochRaw) : undefined;
  // reload=0 keeps the page alive across epochs so records accumulate in-page
  // (a test run); the default is a real P-cycle reload.
  const reload =
    params.get('reload') === '0' ? () => {} : () => window.location.reload();

  const runner = bootstrap(engine, {
    reload,
    ...(epochMs !== undefined ? { epochDurationMs: epochMs } : {}),
  });
  (window as unknown as { __curiousAgent?: CuriousAgentRunner }).__curiousAgent = runner;
  runner.start();
  console.info(
    `[curious-agent] Epoch I ignited (epochMs=${epochMs ?? 'default'}). ` +
      'Read window.__curiousAgentRecords for testaments.',
  );
}

if (typeof window !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => autoStart(), { once: true });
  } else {
    autoStart();
  }
}
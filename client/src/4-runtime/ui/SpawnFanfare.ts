// File: client/src/4-runtime/ui/SpawnFanfare.ts
//
// SPAWN FANFARE
// -------------
// Shown once when a player first enters the frontier: the camera flies over the
// landscape (the same cinematic fly-through the benchmark uses, on its
// `'world'` stage) while a blurred backdrop holds the screen and a short piece
// of lore scrolls past. When it ends the camera and lighting are restored and
// the player spawns normally.
//
// THE FLY-THROUGH
// ---------------
// `FlythroughCameraSystem` owns the camera, sun, fog, sky and input context for
// the duration and restores every one of them on `stop()`. We use its public
// surface only — `start({ stage: 'world' })` flies over whatever world geometry
// is already loaded, and `stop()` hands everything back. The system is a
// process-wide singleton, so the main menu's F9 entry and the spawn fanfare
// share one camera owner instead of fighting over the frame.
//
// GRACEFUL DEGRADATION
// --------------------
// If the world is not built yet, there is no camera/scene, or the fly-through
// cannot start, the fanfare is skipped and the launch continues. A fanfare that
// blocks a spawn is worse than no fanfare at all.

import { createFlythroughCameraSystem } from '@engine/4-runtime/runtime/flythrough/FlythroughCameraRuntime';
import type { FrontierArchetypeId } from '@shared/contracts';
import type { FlythroughStartOptions } from '@engine/2-systems/render/cinematic/FlythroughCameraSystemTypes';
import { selectLore, type FanfareProfile } from './spawnFanfareLore';

/** How long the crawl runs, seconds. Short enough to respect the player's time. */
const DURATION_SECONDS = 8;

/** Root overlay z-index: above the game canvas, below nothing that must cover it. */
const Z_INDEX = 11900;

let root: HTMLElement | null = null;
let text: HTMLElement | null = null;
let rafId: number | null = null;
let startTime = 0;

/** Build the blurred backdrop and the scrolling text node. */
function buildOverlay(lore: string): HTMLElement {
  const container = document.createElement('div');
  container.style.position = 'fixed';
  container.style.inset = '0';
  container.style.zIndex = String(Z_INDEX);
  container.style.display = 'flex';
  container.style.flexDirection = 'column';
  container.style.alignItems = 'center';
  container.style.justifyContent = 'center';
  container.style.background = 'radial-gradient(circle at center, rgba(0, 0, 0, 0.35) 0%, rgba(0, 0, 0, 0.75) 100%)';
  container.style.backdropFilter = 'blur(14px)';
  container.style.color = '#ffffff';
  container.style.fontFamily = 'ui-sans-serif, system-ui, sans-serif';
  container.style.textAlign = 'center';
  container.style.padding = '24px';
  container.style.boxSizing = 'border-box';

  const marquee = document.createElement('div');
  marquee.style.position = 'relative';
  marquee.style.height = '40vh';
  marquee.style.display = 'flex';
  marquee.style.alignItems = 'flex-end';
  marquee.style.justifyContent = 'center';
  marquee.style.overflow = 'hidden';

  const line = document.createElement('div');
  line.style.position = 'absolute';
  line.style.bottom = '-120vh';
  line.style.whiteSpace = 'pre-wrap';
  line.style.lineHeight = '1.6';
  line.style.fontSize = '1.25rem';
  line.style.maxWidth = '64vw';
  line.style.opacity = '0';
  line.style.textShadow = '0 0 18px rgba(0, 0, 0, 0.9)';
  line.textContent = lore;

  marquee.appendChild(line);
  container.appendChild(marquee);

  const hint = document.createElement('div');
  hint.style.marginTop = '16px';
  hint.style.fontSize = '0.9rem';
  hint.style.opacity = '0.7';
  hint.style.letterSpacing = '0.12em';
  hint.style.textTransform = 'uppercase';
  hint.textContent = 'arriving at sunwell meadow';
  container.appendChild(hint);

  root = container;
  text = line;
  return container;
}

function scroll(): void {
  if (!text || !root) return;
  const marquee = text.parentElement;
  if (!marquee) return;
  const marqueeHeight = marquee.clientHeight;
  const lineHeight = text.clientHeight;
  const total = marqueeHeight + lineHeight + 240;
  const elapsed = (performance.now() - startTime) / 1000;
  const progress = Math.min(1, elapsed / DURATION_SECONDS);
  const y = (1 - progress) * total - lineHeight - 120;
  text.style.transform = `translateY(${y}px)`;
  text.style.opacity = String(Math.max(0, Math.min(1, 1 - Math.abs(progress - 0.5) * 1.6)));
  if (progress < 1) {
    rafId = requestAnimationFrame(scroll);
  }
}

/** Tear down the overlay and the animation frame. Idempotent. */
function cleanup(): void {
  if (rafId !== null) {
    cancelAnimationFrame(rafId);
    rafId = null;
  }
  if (root !== null && root.isConnected) {
    root.remove();
  }
  root = null;
  text = null;
}

/**
 * Show the spawn fanfare. Resolves when the crawl finishes (or is skipped
 * because the fly-through could not start). The launch must await this before
 * spawning the player, so the camera arrives with the player rather than the
 * fanfare being painted over a character that is already standing there.
 *
 * `archetypeId` comes from the character gate and picks the paragraph. Gender
 * and hardcore are defaulted here; the profile-driven variants are selectable
 * through `selectLore` once the sheet is threaded in from the caller.
 */
export async function showSpawnFanfare(archetypeId: string | null): Promise<void> {
  console.info('[SpawnFanfare] entering, archetypeId =', archetypeId);
  const effective: FanfareProfile = {
    archetypeId: archetypeId as FrontierArchetypeId | null,
    gender: 'neutral',
    hardcore: false,
  };
  const lore = selectLore(effective);

  const system = createFlythroughCameraSystem();
  const started = system.start({ stage: 'world' } as FlythroughStartOptions);
  if (!started) {
    // No camera/scene yet — the world is not ready for a fly-over. Skip rather
    // than blocking the spawn.
    console.warn('[SpawnFanfare] fly-through could not start; spawning directly.');
    return;
  }
  console.info('[SpawnFanfare] fly-over started; lore crawl for', DURATION_SECONDS, 's.');

  root = buildOverlay(lore);
  document.body.appendChild(root);
  startTime = performance.now();
  rafId = requestAnimationFrame(scroll);

  try {
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        finish(resolve);
      }, DURATION_SECONDS * 1000);
      // Let the player bail out early: ESC/F9 stops the fly-through, which the
      // system handles itself; we just need to tear the overlay down.
      const onKey = (event: KeyboardEvent): void => {
        if (event.key === 'Escape' || event.key === 'F9') {
          finish(resolve);
        }
      };
      window.addEventListener('keydown', onKey, { once: true, capture: true });
    });
  } finally {
    cleanup();
  }
}

function finish(resolve: () => void): void {
  const system = createFlythroughCameraSystem();
  system.stop();
  cleanup();
  resolve();
}

// File: client/src/4-runtime/ui/SpawnFanfare.ts
//
// SPAWN FANFARE
// -------------
// Shown once when a player first enters the frontier: the camera drifts over the
// landscape toward Sunwell Meadow while a blurred backdrop holds the
// screen and a short piece of lore scrolls past. When it ends the camera is
// restored and the player spawns normally.
//
// GRACEFUL DEGRADATION
// --------------------
// If there is no camera, the fanfare is skipped and the launch continues. A
// fanfare that blocks a spawn is worse than no fanfare at all.

import * as Engine from '@engine/4-runtime/runtime/foundation/EngineRuntimeApi';
import * as THREE from 'three';
import { selectLore, type FanfareProfile } from './spawnFanfareLore';
import { type FrontierArchetypeId } from '@shared/contracts';

/** How long the crawl runs, seconds. Short enough to respect the player's time. */
const DURATION_SECONDS = 6;

/** Root overlay z-index: above the game canvas, below nothing that must cover it. */
const Z_INDEX = 11900;

/** Camera altitude above the meadow at the start of the drift, metres. */
const START_ALTITUDE_METRES = 45;

/** How far back from the spawn the drift begins, metres. */
const START_DISTANCE_METRES = 90;

let root: HTMLElement | null = null;
let text: HTMLElement | null = null;
let rafId: number | null = null;
let startTime = 0;
let savedCamera:
  | { position: THREE.Vector3; quaternion: THREE.Quaternion; fov: number }
  | null = null;

/** Sunwell Meadow XZ — the drift's destination. */
const SPAWN_X = 0;
const SPAWN_Z = 0;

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

function tick(): void {
  const camera = Engine.getEngineCamera();
  if (!camera || !text || !root) return;

  const elapsed = (performance.now() - startTime) / 1000;
  const t = Math.min(1, elapsed / DURATION_SECONDS);
  // Smooth ease-out so the drift settles gently onto the subject.
  const ease = 1 - Math.pow(1 - t, 3);

  const start = new THREE.Vector3(SPAWN_X - START_DISTANCE_METRES, START_ALTITUDE_METRES, SPAWN_Z);
  const end = new THREE.Vector3(SPAWN_X, START_ALTITUDE_METRES * 0.25, SPAWN_Z);
  camera.position.copy(start).lerp(end, ease);
  camera.lookAt(SPAWN_X, 1.5, SPAWN_Z);
  camera.updateMatrixWorld();

  // Scroll the lore line up through the marquee.
  const marquee = text.parentElement;
  if (marquee) {
    const marqueeHeight = marquee.clientHeight;
    const lineHeight = text.clientHeight;
    const total = marqueeHeight + lineHeight + 240;
    const progress = t;
    const y = (1 - progress) * total - lineHeight - 120;
    text.style.transform = `translateY(${y}px)`;
    text.style.opacity = String(Math.max(0, Math.min(1, 1 - Math.abs(progress - 0.5) * 1.6)));
  }

  if (t < 1) {
    rafId = requestAnimationFrame(tick);
  }
}

/** Tear down the overlay, restore the camera, and resolve. Idempotent. */
function finish(resolve: () => void): void {
  console.info('[SpawnFanfare] drift complete, restoring camera.');
  if (rafId !== null) {
    cancelAnimationFrame(rafId);
    rafId = null;
  }
  if (root !== null && root.isConnected) {
    root.remove();
  }
  root = null;
  text = null;

  const camera = Engine.getEngineCamera();
  if (camera && savedCamera !== null) {
    camera.position.copy(savedCamera.position);
    camera.quaternion.copy(savedCamera.quaternion);
    camera.fov = savedCamera.fov;
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
  }
  savedCamera = null;

  resolve();
}

/**
 * Show the spawn fanfare. Resolves when the drift finishes (or is skipped
 * because there is no camera, or the player presses Escape/F9). The launch must
 * await this before spawning the player, so the camera arrives with the player
 * rather than the fanfare being painted over a character that is already there.
 */
export async function showSpawnFanfare(archetypeId: string | null): Promise<void> {
  console.info('[SpawnFanfare] entering, archetypeId =', archetypeId);

  const camera = Engine.getEngineCamera();
  if (!camera) {
    console.warn('[SpawnFanfare] no camera; spawning directly.');
    return;
  }
  const profile: FanfareProfile = {
    archetypeId: archetypeId as FrontierArchetypeId | null,
    gender: 'neutral',
    hardcore: false,
  };
  const lore = selectLore(profile);

  savedCamera = {
    position: camera.position.clone(),
    quaternion: camera.quaternion.clone(),
    fov: camera.fov,
  };

  root = buildOverlay(lore);
  document.body.appendChild(root);
  startTime = performance.now();
  rafId = requestAnimationFrame(tick);

  try {
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        finish(resolve);
      }, DURATION_SECONDS * 1000);
      const onKey = (event: KeyboardEvent): void => {
        if (event.key === 'Escape' || event.key === 'F9') {
          finish(resolve);
        }
      };
      window.addEventListener('keydown', onKey, { once: true, capture: true });
    });
  } finally {
    if (rafId !== null || root !== null) {
      finish(() => {});
    }
  }
}

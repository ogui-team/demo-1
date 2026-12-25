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
import { spawnHintText } from '../../2-systems/gameplay/systems/feel/First60Seconds';
import { type FrontierArchetypeId } from '@shared/contracts';
import { gameBus } from '@engine/1-kernel/core/public-api';

/** How long the crawl runs, seconds. Short enough to respect the player's time. */
const DURATION_SECONDS = 1;

/** Root overlay z-index: above the game canvas, above the loading overlay (12000). */
const Z_INDEX = 12100;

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

/**
 * Where this showing's drift lands, supplied by the launching caller — the
 * exact spawn position that launch computed for the player.
 *
 * This used to hardcode a destination of (0, 0) in this generic UI module:
 * the world origin inside the Crownspire citadel, while every launch
 * actually spawned the player at its own selected point. The drift
 * therefore flew to the map centre and then snapped, and the hardcoded
 * answer was a second, stale source of truth for "where does the player
 * arrive" (the two-authorities defect shape). The caller owns the spawn;
 * the fanfare only flies to it. With no destination the overlay still
 * scrolls its lore and the camera is left alone.
 */
let driftDestination: { readonly x: number; readonly z: number } | null = null;

/** Build the blurred backdrop and the scrolling text node. */
function buildOverlay(lore: string, hintText: string): HTMLElement {
  const container = document.createElement('div');
  container.style.position = 'fixed';
  container.style.inset = '0';
  container.style.zIndex = String(Z_INDEX);
  container.style.display = 'flex';
  container.style.flexDirection = 'column';
  container.style.alignItems = 'center';
  container.style.justifyContent = 'center';
  container.style.background = 'radial-gradient(circle at center, rgba(0, 0, 0, 0.35) 0%, rgba(0, 0, 0, 0.75) 100%)';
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
  line.style.top = '100%';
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
  hint.textContent = hintText;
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

  // Ease the drift settles with; the camera move itself is skipped when the
  // caller supplied no destination (lore still scrolls, camera left alone).
  if (driftDestination) {
    const start = new THREE.Vector3(driftDestination.x - START_DISTANCE_METRES, START_ALTITUDE_METRES, driftDestination.z);
    const end = new THREE.Vector3(driftDestination.x, START_ALTITUDE_METRES * 0.25, driftDestination.z);
    camera.position.copy(start).lerp(end, ease);
    camera.lookAt(driftDestination.x, 1.5, driftDestination.z);
    camera.updateMatrixWorld();
  }

  // Scroll the lore line up through the marquee from bottom to top.
  const marquee = text.parentElement;
  if (marquee) {
    const marqueeHeight = marquee.clientHeight;
    const lineHeight = text.clientHeight;
    const total = marqueeHeight + lineHeight;
    const progress = t;
    const y = -progress * total;
    text.style.transform = `translateY(${y}px)`;
    text.style.opacity = String(Math.max(0, Math.min(1, 1 - Math.abs(progress - 0.5) * 2)));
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
  driftDestination = null;

  resolve();
}

/**
 * Show the spawn fanfare. Resolves when the drift finishes (or is skipped
 * because there is no camera, or the player presses Escape/F9). The launch must
 * await this before spawning the player, so the camera arrives with the player
 * rather than the fanfare being painted over a character that is already there.
 *
 * `destination` is the XZ the drift lands on — the caller passes the exact
 * spawn position it selected for the player. Omit it and only the lore
 * overlay shows; the camera is not moved.
 */
export async function showSpawnFanfare(
  archetypeId: string | null,
  destination?: { readonly x: number; readonly z: number },
  opts?: { readonly hintText?: string; readonly sunwellSpawn?: boolean },
): Promise<void> {
  console.info('[SpawnFanfare] entering, archetypeId =', archetypeId);

  // Tell audio (GameAudioManager) the fanfare is starting so it can play
  // a short arrival jingle. The subscription is one-shot per GameAudioManager
  // lifetime and unsubscribes on dispose.
  gameBus.emit('SPAWN_FANFARE_STARTED', {});

  driftDestination = destination ?? null;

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

  root = buildOverlay(lore, opts?.hintText ?? spawnHintText({ archetypeId, destination, sunwellSpawn: opts?.sunwellSpawn }));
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

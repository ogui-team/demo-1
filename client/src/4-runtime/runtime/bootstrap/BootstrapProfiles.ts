/**
 * BOOTSTRAP PROFILES — which OPTIONAL subsystems tick in which mode.
 *
 * The full runtime constructs every system (the editor, inspectors and
 * debug tooling legitimately reach for any of them), but TICKING is a
 * per-mode decision: a 3D server-authoritative session (Hub /
 * frontier) has no 2D entities, so the 2D stack's per-frame update walk
 * is pure overhead there, and the menu minigame stage is never live.
 *
 * Profiles are deliberately small and explicit:
 *
 *   full          today's behaviour — everything ticks.
 *   hub   frontier/hub sessions: no 2D tick, no minigame stage.
 *   editor        the P-editor: 2D stack ticks (previews are content),
 *                 minigame stage off.
 *   voxel-slice   the opt-in Minecraft slice session: no 2D tick.
 *
 * The ACTIVE profile is mode-driven, not boot-driven: `bootstrapClientRuntime`
 * sets it from `gameModeStarted` / `gameModeEnded` via
 * `profileForGameMode`. Default is `full`, so any path that never announces
 * a mode behaves exactly as before this module existed.
 *
 * Construction is NOT gated (systems stay reachable for editor/inspector
 * tooling); only their per-frame `update` dispatch is. That is the half
 * of "does not initialize/tick unrelated systems" that costs frame time
 * every frame; the constructors in question are lightweight holders.
 */

// The frontier/hub recognizer is contracts' own `isAureliaFrontierMap` —
// substring-based ON PURPOSE there (the frontier is addressed by several
// historical ids: the bare name, the frontier mode, the hub launch mode),
// so this module needs no id literals of its own and cannot drift from the
// server's answer to the same question.
import { isAureliaFrontierMap } from '@shared/contracts';

export type BootstrapProfileId = 'full' | 'hub' | 'editor' | 'voxel-slice';

export interface BootstrapProfile {
  readonly id: BootstrapProfileId;
  /** Whether the 2D stack (tilemap/physics2D/sprites/ui2D) ticks per frame. */
  readonly tick2DStack: boolean;
  /** Whether the menu minigame stage may tick. */
  readonly tickMinigameStage: boolean;
}

export const BOOTSTRAP_PROFILES: Readonly<Record<BootstrapProfileId, BootstrapProfile>> = {
  full: { id: 'full', tick2DStack: true, tickMinigameStage: true },
  'hub': { id: 'hub', tick2DStack: false, tickMinigameStage: false },
  editor: { id: 'editor', tick2DStack: true, tickMinigameStage: false },
  'voxel-slice': { id: 'voxel-slice', tick2DStack: false, tickMinigameStage: false },
};

export interface BootstrapProfileHints {
  modeName?: string | null;
  mapId?: string | null;
  editor?: boolean;
  voxelSlice?: boolean;
}

/**
 * Resolve a profile from launch/mode hints. Precedence is deliberate:
 * an explicit editor context wins (the editor previews 2D content),
 * then the voxel slice, then the frontier session, then full.
 */
export function resolveBootstrapProfile(hints: BootstrapProfileHints): BootstrapProfileId {
  if (hints.editor) return 'editor';
  if (hints.voxelSlice) return 'voxel-slice';
  if (isAureliaFrontierMap(hints.mapId) || isAureliaFrontierMap(hints.modeName)) return 'hub';
  return 'full';
}

/** The profile a started game mode implies. Unknown modes run the full stack. */
export function profileForGameMode(modeName: string | null | undefined): BootstrapProfileId {
  return resolveBootstrapProfile({ modeName });
}

let activeProfileId: BootstrapProfileId = 'full';

export function setActiveBootstrapProfile(id: BootstrapProfileId): void {
  activeProfileId = id;
}

export function getActiveBootstrapProfile(): BootstrapProfile {
  return BOOTSTRAP_PROFILES[activeProfileId];
}

/**
 * Wrap a system's per-frame update so it only ticks while the active
 * profile allows it. The wrapper is structurally an UpdatableBridge —
 * the tick map cannot tell it apart from the system itself.
 */
export function gateUpdatable<T extends { update: (dt: number) => void }>(
  system: T,
  allowed: () => boolean,
): { update: (dt: number) => void } {
  return {
    update: (dt: number) => {
      if (allowed()) system.update(dt);
    },
  };
}

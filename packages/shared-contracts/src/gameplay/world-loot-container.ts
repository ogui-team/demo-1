/**
 * World-placed, respawnable loot containers.
 *
 * WHY THIS FILE EXISTS
 * --------------------
 * `loot-drop-render.ts` covers corpses and drops only. There was no
 * world-placed container a player opens, then waits for to respawn — a
 * core loop the frontier had no vocabulary for. This module owns the
 * container table and the open/cooldown state machine; the chest's visual
 * is NOT re-drawn here. It reuses `buildLootChestRenderData` from
 * `loot-drop-render.ts`, so there is one chest mapping, not two.
 *
 * Import-free: no engine, no THREE, no clock. `nowMs` is injected so a
 * test can pin the respawn boundary without `Date.now()`.
 */

import { buildLootChestRenderData } from './loot-drop-render';

/**
 * A container authored into the world at (x, z).
 *
 * Y is sampled from the heightfield at load, the same way
 * `AureliaAnchor.groundOffset` anchors are resolved client-side — this
 * table carries XZ only, because a constant Y would sink a container into
 * a terrace or float it above a slope.
 */
export interface WorldLootContainer {
  /** Stable id of the placed container. */
  readonly id: string;
  /** World X position. */
  readonly x: number;
  /** World Z position. */
  readonly z: number;
  /** Milliseconds the container stays closed after being opened. */
  readonly respawnMs: number;
  /** Loot table the container pays out from. */
  readonly lootTableId: string;
}

/** Mutable open/cooldown state for one container. */
export interface LootContainerState {
  /** Timestamp the container was last opened, or null if never opened. */
  readonly openedAt: number | null;
  /** Timestamp after which the container may be opened again. */
  readonly availableAt: number;
}

/** Result of an open attempt. */
export interface LootContainerOpenResult {
  readonly ok: boolean;
  /** Present when the open succeeded: the table to pay out from. */
  readonly lootTableId?: string;
  /** Present when the open refused: why. */
  readonly reason?: 'on-cooldown';
  /** The state to store after the attempt (unchanged on refusal). */
  readonly nextState: LootContainerState | null;
}

/** True when the container may be opened right now. */
export function canOpen(
  _container: WorldLootContainer,
  state: LootContainerState | null,
  nowMs: number,
): boolean {
  if (state == null) return true;
  return nowMs >= state.availableAt;
}

/**
 * Attempts to open the container.
 *
 * Pure and clock-injected: on success the returned `nextState` stamps
 * `openedAt` and schedules `availableAt` at `nowMs + respawnMs`; on
 * cooldown refusal the state is returned unchanged. The caller owns the
 * map this state lives in.
 */
export function attemptOpen(
  container: WorldLootContainer,
  state: LootContainerState | null,
  nowMs: number,
): LootContainerOpenResult {
  if (!canOpen(container, state, nowMs)) {
    return { ok: false, reason: 'on-cooldown', nextState: state ?? null };
  }
  const nextState: LootContainerState = {
    openedAt: nowMs,
    availableAt: nowMs + container.respawnMs,
  };
  return { ok: true, lootTableId: container.lootTableId, nextState };
}

/** The chest's render data — the single mapping both ends consume. */
export function containerRenderData(): ReturnType<typeof buildLootChestRenderData> {
  return buildLootChestRenderData();
}

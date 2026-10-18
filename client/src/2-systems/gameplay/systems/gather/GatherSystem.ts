/**
 * GatherSystem — dual-path gather for the frontier.
 *
 * Two player actions pay into the same gather objective:
 *   - foliage melee: walk up to a plant and strike it  -> gatherFoliage()
 *   - kill enemy: slay a mob that drops the resource   -> creditKillAsGather()
 *
 * Both call `questSystem.recordGather(playerId, resourceId, 1)`, so a
 * "collect N plant X" quest advances identically whichever path the player
 * chooses. The quest does not care how the resource was acquired — only that it
 * was.
 *
 * Layer: 2-systems. Imports only from @shared/contracts and 1-kernel.
 */

import { PLANT_X_RESOURCE_ID } from '@shared/contracts';
import { time as engineTime } from '@engine/0-foundation/foundation/EngineGlobals';

interface GatherSystemPorts {
  /** Credits gathered resource to active quests. */
  recordGather: (playerId: string, resourceId: string, amount?: number) => void;
}

/** One gatherable resource node, placed in the world by the builder. */
export interface GatherNode {
  readonly id: string;
  readonly resourceId: string;
  readonly x: number;
  readonly z: number;
  /** How close the player must stand to gather. */
  readonly interactRange: number;
}

/** The result of a gather attempt. */
export type GatherResult =
  | { readonly ok: true; readonly resourceId: string; readonly amount: number }
  | { readonly ok: false; readonly reason: 'no-port' | 'not-in-range' | 'on-cooldown' };

export class GatherSystem {
  private readonly ports: GatherSystemPorts;
  /** Gather nodes keyed by id. The builder registers these. */
  private readonly nodes = new Map<string, GatherNode>();
  /** Per-player cooldown stamps, so a node cannot be stripped frame after frame. */
  private readonly playerCooldown = new Map<string, number>();
  private disposed = false;

  constructor(ports: GatherSystemPorts) {
    this.ports = ports;
  }

  init(): void {
    // No system context needed; pure rules over injected ports.
  }

  getCapabilities() {
    return {
      usesEventBus: false,
      usesReplication: false,
      exposesDebug: true,
      deterministic: true,
    };
  }

  /** Register a gatherable node (called by the world builder). */
  registerNode(node: GatherNode): void {
    this.nodes.set(node.id, node);
  }

  /** Remove a gatherable node. */
  removeNode(id: string): void {
    this.nodes.delete(id);
  }

  /** All registered nodes, for rendering / proximity checks. */
  getNodes(): readonly GatherNode[] {
    return [...this.nodes.values()];
  }

  /** Look up one node by id. */
  getNode(id: string): GatherNode | null {
    return this.nodes.get(id) ?? null;
  }

  /**
   * Foliage melee path: the player struck a gatherable node.
   *
   * The caller (combat / interaction path) has already verified the player is in
   * range; this system enforces the per-player cooldown and credits the quest.
   */
  gatherFoliage(playerId: string, nodeId: string): GatherResult {
    if (this.disposed) return { ok: false, reason: 'no-port' };
    const node = this.nodes.get(nodeId);
    if (!node) return { ok: false, reason: 'not-in-range' };
    if (!this.ports.recordGather) return { ok: false, reason: 'no-port' };

    const now = engineTime.now();
    const last = this.playerCooldown.get(playerId) ?? 0;
    if (now - last < 600) return { ok: false, reason: 'on-cooldown' };
    this.playerCooldown.set(playerId, now);

    this.ports.recordGather(playerId, PLANT_X_RESOURCE_ID, 1);
    return { ok: true, resourceId: PLANT_X_RESOURCE_ID, amount: 1 };
  }

  /**
   * Kill-enemy path: a mob the player killed drops the resource.
   *
   * The combat / pack system calls this on a player-killed mob so the gather
   * quest advances on the kill path too (dual path).
   */
  creditKillAsGather(playerId: string): GatherResult {
    if (this.disposed) return { ok: false, reason: 'no-port' };
    if (!this.ports.recordGather) return { ok: false, reason: 'no-port' };

    const now = engineTime.now();
    const last = this.playerCooldown.get(playerId) ?? 0;
    if (now - last < 600) return { ok: false, reason: 'on-cooldown' };
    this.playerCooldown.set(playerId, now);

    this.ports.recordGather(playerId, PLANT_X_RESOURCE_ID, 1);
    return { ok: true, resourceId: PLANT_X_RESOURCE_ID, amount: 1 };
  }

  /** Is the player currently on gather cooldown? (for UI feedback) */
  isOnCooldown(playerId: string): boolean {
    const now = engineTime.now();
    const last = this.playerCooldown.get(playerId) ?? 0;
    return now - last < 600;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.nodes.clear();
    this.playerCooldown.clear();
  }
}

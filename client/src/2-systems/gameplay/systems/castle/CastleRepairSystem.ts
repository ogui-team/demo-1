/**
 * CastleRepairSystem — fliegende rote Turmfragmente der Burg.
 *
 * Turmfragmente brechen los, fliegen in die Wiese und treiben dort rot markiert.
 * Der Spieler sammelt sie ein (`collectFragment`), wodurch das Castle-Repair-Quest
 * (`frontier_castle_repair`, gather objective `castle_stone`) voranschreitet.
 * Gesammelte Fragmente werden repariert und verschwinden aus der Welt.
 *
 * Layer: 2-systems. Imports only from @shared/contracts and 1-kernel.
 */

import type { QuestSystem } from '../quests/QuestSystem';
import { CASTLE_REPAIR_RESOURCE_ID } from '@shared/contracts';
import { time as engineTime } from '@engine/0-foundation/foundation/EngineGlobals';

interface CastleRepairPorts {
  /** Credits gathered castle stone to active quests. */
  recordGather: (playerId: string, resourceId: string, amount?: number) => void;
}

/** One flying tower fragment. */
export interface CastleFragment {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  /** 'flying' = drifting, 'collected' = picked up, 'repaired' = turned in. */
  readonly state: 'flying' | 'collected' | 'repaired';
}

/** Result of collecting a fragment. */
export type CollectFragmentResult =
  | { readonly ok: true; readonly fragmentId: string }
  | { readonly ok: false; readonly reason: 'no-port' | 'unknown-fragment' | 'not-flying' | 'already-collected' };

export class CastleRepairSystem {
  private readonly ports: CastleRepairPorts;
  private readonly fragments = new Map<string, {
    id: string;
    x: number;
    y: number;
    z: number;
    state: 'flying' | 'collected' | 'repaired';
    spawnedAt: number;
  }>();
  private disposed = false;

  constructor(ports: CastleRepairPorts) {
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

  /** Spawn a flying fragment at world position. Returns its id. */
  spawnFragment(x: number, y: number, z: number): string {
    const id = `castle_fragment_${this.fragments.size}_${engineTime.now()}`;
    this.fragments.set(id, {
      id, x, y, z, state: 'flying', spawnedAt: engineTime.now(),
    });
    return id;
  }

  /** All fragments, for rendering / proximity. */
  getFragments(): readonly CastleFragment[] {
    const out: CastleFragment[] = [];
    for (const f of this.fragments.values()) {
      out.push({ id: f.id, x: f.x, y: f.y, z: f.z, state: f.state });
    }
    return out;
  }

  /** Look up one fragment by id. */
  getFragment(id: string): CastleFragment | null {
    const f = this.fragments.get(id);
    if (!f) return null;
    return { id: f.id, x: f.x, y: f.y, z: f.z, state: f.state };
  }

  /** Count of fragments still flying (not yet collected/repaired). */
  getFlyingCount(): number {
    let n = 0;
    for (const f of this.fragments.values()) {
      if (f.state === 'flying') n += 1;
    }
    return n;
  }

  /**
   * Collect a flying fragment. Credits castle_stone to the player's gather quest
   * and marks the fragment collected.
   */
  collectFragment(fragmentId: string, playerId: string): CollectFragmentResult {
    if (this.disposed) return { ok: false, reason: 'no-port' };
    const f = this.fragments.get(fragmentId);
    if (!f) return { ok: false, reason: 'unknown-fragment' };
    if (f.state !== 'flying') return { ok: false, reason: f.state === 'collected' ? 'already-collected' : 'not-flying' };
    if (!this.ports.recordGather) return { ok: false, reason: 'no-port' };

    f.state = 'collected';
    this.ports.recordGather(playerId, CASTLE_REPAIR_RESOURCE_ID, 1);
    return { ok: true, fragmentId };
  }

  /** Mark a collected fragment as repaired (removed from the world). */
  repairFragment(fragmentId: string): boolean {
    const f = this.fragments.get(fragmentId);
    if (!f) return false;
    if (f.state !== 'collected') return false;
    f.state = 'repaired';
    return true;
  }

  /** Remove a fragment entirely (e.g. after repair or despawn). */
  removeFragment(fragmentId: string): boolean {
    return this.fragments.delete(fragmentId);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.fragments.clear();
  }
}

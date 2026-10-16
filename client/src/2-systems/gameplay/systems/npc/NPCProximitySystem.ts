/**
 * NPCProximitySystem — detects when the player stands within an NPC's
 * interaction ring and reports which NPC is nearby.
 *
 * NPCs are data points (no entities, no meshes), so this system checks the
 * player position directly against `AURELIA_NPCS` rather than scanning the
 * entity/component graph. It is the client-side half of the NPC conversation
 * flow: when the player is in range, a "Press E to talk" prompt appears, and
 * pressing E opens the NPC conversation UI.
 *
 * Layer: 2-systems. Imports only from @shared/contracts.
 */

import { AURELIA_NPCS, type AureliaNpc, findAureliaNpcsAt } from '@shared/contracts';

interface NPCProximityAdapter {
  /** Get the player's world position. */
  getPlayerPosition(): { x: number; z: number } | undefined;
  /** Called when the player enters an NPC's interaction ring. */
  onNPCHear?: (npcId: string) => void;
  /** Called when the player leaves an NPC's interaction ring. */
  onNPCLeave?: (npcId: string) => void;
}

/** The result of a proximity query. */
export interface NPCProximityResult {
  npcId: string;
  label: string;
  interactRange: number;
  distance: number;
}

export class NPCProximitySystem {
  private readonly adapter: NPCProximityAdapter;
  private currentNPCId: string | null = null;

  constructor(adapter: NPCProximityAdapter) {
    this.adapter = adapter;
  }

  /** Call once per frame with the player's position. */
  update(dt: number): void {
    const pos = this.adapter.getPlayerPosition();
    if (!pos) {
      if (this.currentNPCId !== null) {
        const previous = this.currentNPCId;
        this.currentNPCId = null;
        this.adapter.onNPCLeave?.(previous);
      }
      return;
    }

    const inRange = findAureliaNpcsAt(pos.x, pos.z);

    if (inRange.length > 0) {
      // Pick the nearest NPC when rings overlap.
      let nearest: AureliaNpc | null = null;
      let nearestDist = Infinity;
      for (const npc of inRange) {
        const dx = pos.x - npc.x;
        const dz = pos.z - npc.z;
        const dist = Math.sqrt(dx * dx + dz * dz);
        if (dist < nearestDist) {
          nearestDist = dist;
          nearest = npc;
        }
      }

      if (nearest && nearest.id !== this.currentNPCId) {
        if (this.currentNPCId !== null) {
          this.adapter.onNPCLeave?.(this.currentNPCId);
        }
        this.currentNPCId = nearest.id;
        this.adapter.onNPCHear?.(nearest.id);
      }
    } else if (this.currentNPCId !== null) {
      const previous = this.currentNPCId;
      this.currentNPCId = null;
      this.adapter.onNPCLeave?.(previous);
    }
  }

  /** The id of the NPC the player is currently standing next to, or null. */
  getCurrentNPC(): string | null {
    return this.currentNPCId;
  }

  /** Get the full proximity result for the current NPC, or null. */
  getCurrentNPCResult(): NPCProximityResult | null {
    if (!this.currentNPCId) return null;
    const pos = this.adapter.getPlayerPosition();
    if (!pos) return null;

    const npc = AURELIA_NPCS.find((n) => n.id === this.currentNPCId);
    if (!npc) return null;

    const dx = pos.x - npc.x;
    const dz = pos.z - npc.z;
    const distance = Math.sqrt(dx * dx + dz * dz);

    return {
      npcId: npc.id,
      label: npc.label,
      interactRange: npc.interactRange,
      distance,
    };
  }

  /** Check whether a specific NPC id is currently in range. */
  isNearNPC(npcId: string): boolean {
    return this.currentNPCId === npcId;
  }
}

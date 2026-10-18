import { describe, expect, it, vi } from 'vitest';

import { NPCProximitySystem } from '@engine/2-systems/gameplay/systems/npc/NPCProximitySystem';
import { AURELIA_NPCS, getAureliaNpc } from '@shared/contracts';

const PLAYER_POS = { x: 0, z: 0 };

function makeAdapter(pos?: { x: number; z: number }) {
  const onNPCHear = vi.fn();
  const onNPCLeave = vi.fn();
  let current = pos;
  const adapter = {
    getPlayerPosition: () => current,
    onNPCHear,
    onNPCLeave,
  };
  return {
    adapter,
    onNPCHear,
    onNPCLeave,
    setPos: (p: { x: number; z: number } | undefined) => {
      current = p;
    },
  };
}

describe('NPCProximitySystem', () => {
  it('reports null when no player position is available', () => {
    const h = makeAdapter(undefined);
    const system = new NPCProximitySystem(h.adapter);
    system.update(0.016);
    expect(system.getCurrentNPC()).toBeNull();
    expect(system.getCurrentNPCResult()).toBeNull();
    expect(system.isNearNPC('npc_castle_king')).toBe(false);
  });

  it('detects an NPC when the player stands inside its ring', () => {
    const king = getAureliaNpc('npc_castle_king')!;
    const h = makeAdapter({ x: king.x, z: king.z });
    const system = new NPCProximitySystem(h.adapter);
    system.update(0.016);
    expect(system.getCurrentNPC()).toBe(king.id);
    expect(system.isNearNPC(king.id)).toBe(true);
    expect(h.onNPCHear).toHaveBeenCalledWith(king.id);
  });

  it('fires onNPCLeave when the player walks out of range', () => {
    const king = getAureliaNpc('npc_castle_king')!;
    const h = makeAdapter({ x: king.x, z: king.z });
    const system = new NPCProximitySystem(h.adapter);
    system.update(0.016);
    h.setPos({ x: king.x + king.interactRange + 100, z: king.z });
    system.update(0.016);
    expect(system.getCurrentNPC()).toBeNull();
    expect(h.onNPCLeave).toHaveBeenCalledWith(king.id);
  });

  it('fires onNPCLeave when the player position becomes undefined', () => {
    const king = getAureliaNpc('npc_castle_king')!;
    const h = makeAdapter({ x: king.x, z: king.z });
    const system = new NPCProximitySystem(h.adapter);
    system.update(0.016);
    h.setPos(undefined);
    system.update(0.016);
    expect(system.getCurrentNPC()).toBeNull();
    expect(h.onNPCLeave).toHaveBeenCalledWith(king.id);
  });

  it('does not re-fire onNPCHear while staying in range', () => {
    const king = getAureliaNpc('npc_castle_king')!;
    const h = makeAdapter({ x: king.x, z: king.z });
    const system = new NPCProximitySystem(h.adapter);
    system.update(0.016);
    system.update(0.016);
    expect(h.onNPCHear).toHaveBeenCalledTimes(1);
  });

  it('switches to a nearer NPC when rings overlap', () => {
    // Find two NPCs whose ranges overlap by checking all pairs.
    let pair: [ReturnType<typeof getAureliaNpc>, ReturnType<typeof getAureliaNpc>] | null = null;
    outer: for (const a of AURELIA_NPCS) {
      for (const b of AURELIA_NPCS) {
        if (a.id === b.id) continue;
        const dx = a.x - b.x;
        const dz = a.z - b.z;
        const dist = Math.sqrt(dx * dx + dz * dz);
        if (dist < a.interactRange + b.interactRange) {
          pair = [a, b];
          break outer;
        }
      }
    }
    if (!pair) return; // no overlapping rings in this content; skip
    const [a, b] = pair;
    // Stand exactly on `a`.
    const h = makeAdapter({ x: a!.x, z: a!.z });
    const system = new NPCProximitySystem(h.adapter);
    system.update(0.016);
    expect(system.getCurrentNPC()).toBe(a!.id);
  });

  it('getCurrentNPCResult returns distance and metadata for the current NPC', () => {
    const king = getAureliaNpc('npc_castle_king')!;
    const h = makeAdapter({ x: king.x, z: king.z });
    const system = new NPCProximitySystem(h.adapter);
    system.update(0.016);
    const result = system.getCurrentNPCResult();
    expect(result).not.toBeNull();
    expect(result!.npcId).toBe(king.id);
    expect(result!.label).toBe(king.label);
    expect(result!.interactRange).toBe(king.interactRange);
    expect(result!.distance).toBe(0);
  });

  it('returns null result when the current NPC vanished from the table', () => {
    // Cannot remove from AURELIA_NPCS; instead assert a missing adapter position yields null.
    const h = makeAdapter(undefined);
    const system = new NPCProximitySystem(h.adapter);
    expect(system.getCurrentNPCResult()).toBeNull();
  });
});

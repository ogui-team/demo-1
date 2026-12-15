// @vitest-environment happy-dom
//
// The nameplate overlay — the name over another player's head.
//
// WHY THIS SUITE EXISTS
// ---------------------
// W1.2 is the missing overhead half of chat: `/me` shipped as a chat line, and
// the name is the surface every later social feature hangs off (job title,
// vocation title, emote bubble). None of it existed before — `PlayerModelSystem`
// read the replicated `name` for nothing and dropped it.
//
// The assertions are chosen so each one FAILS when the behaviour it names is
// removed, rather than merely passing on the current implementation:
//
//   - a plate at the wrong height still passes "visible", so the anchor is
//     asserted against the feet + the measured body, not against a constant;
//   - the distance cap is asserted at 29 m and 31 m against
//     `NAMETAG_RANGE_M` (30 m, the RP near-field decided 2026-12-15 — it
//     replaced the old chat-range coupling), so silently widening it back
//     to the 64 m speech range fails;
//   - a per-frame repaint is invisible except in cost, so the paint COUNT is
//     asserted: one paint for a name that does not change;
//   - disposal is asserted one level deeper than the object graph — the
//     `CanvasTexture` goes, the material goes, and the module-shared sprite
//     quad is explicitly NOT disposed.

import { afterEach, describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { PlayerNameplates, NAMETAG_RANGE_M } from '@engine/4-runtime/ui/PlayerNameplates';
import type { PlayerNameplateTarget } from '@engine/4-runtime/ui/PlayerNameplates';

interface Harness {
  overlay: PlayerNameplates;
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  /** Mutable so a test can move a player between frames. */
  players: PlayerNameplateTarget[];
  group: THREE.Group | null;
  update(): void;
}

function makeHarness(options: { cameraAt?: THREE.Vector3 } = {}): Harness {
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera();
  camera.position.copy(options.cameraAt ?? new THREE.Vector3(0, 0, 0));
  camera.updateMatrixWorld(true);

  const players: PlayerNameplateTarget[] = [];
  const overlay = new PlayerNameplates({
    getScene: () => scene,
    getCamera: () => camera,
    forEachPlayer: (visit) => {
      for (const player of players) visit(player);
    },
  });

  return {
    overlay,
    scene,
    camera,
    players,
    get group() {
      return (scene.getObjectByName('PlayerNameplates') as THREE.Group | undefined) ?? null;
    },
    update: () => overlay.update(),
  };
}

function player(overrides: Partial<PlayerNameplateTarget> = {}): PlayerNameplateTarget {
  return {
    playerId: 'p1',
    name: 'Alice',
    dead: false,
    position: { x: 0, y: 0, z: 0 },
    headHeight: 1.6,
    ...overrides,
  };
}

function plates(harness: Harness) {
  return harness.overlay.getDebugState().plates as Array<{
    playerId: string;
    name: string;
    dead: boolean;
    paints: number;
    visible: boolean;
  }>;
}

function sprites(harness: Harness): THREE.Sprite[] {
  const out: THREE.Sprite[] = [];
  harness.group?.traverse((child) => {
    if (child instanceof THREE.Sprite) out.push(child);
  });
  return out;
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('PlayerNameplates — who gets a plate', () => {
  it('draws one plate per offered player, with that player name on it', () => {
    const harness = makeHarness();
    harness.players.push(player({ playerId: 'p1', name: 'Alice' }));
    harness.players.push(player({ playerId: 'p2', name: 'Bram', position: { x: 2, y: 0, z: 0 } }));

    harness.update();

    expect(plates(harness)).toEqual([
      expect.objectContaining({ playerId: 'p1', name: 'Alice', visible: true }),
      expect.objectContaining({ playerId: 'p2', name: 'Bram', visible: true }),
    ]);
    expect(sprites(harness)).toHaveLength(2);
  });

  it('draws nothing for a player whose name is blank', () => {
    // A plate with no name is a label pointing at nobody. The producer falls
    // back to the id; this is the second lock, and it is what stops an empty
    // string from becoming an invisible-but-live slot.
    const harness = makeHarness();
    harness.players.push(player({ name: '   ' }));
    harness.update();

    expect(sprites(harness).filter((sprite) => sprite.visible)).toHaveLength(0);
    expect((harness.overlay.getDebugState().tally as { nameless: number }).nameless).toBe(1);
  });

  it('anchors the plate above the feet plus the measured body, never at the feet', () => {
    // The three-Y trap in one assertion: the caller hands us the avatar group's
    // world position (the model's FEET) and the measured height of the body. A
    // plate at `position.y` sits inside the player's ankles; a plate at a
    // hardcoded 2.0 ignores the body. Both are wrong and both look plausible in
    // a screenshot, so the band is asserted rather than "greater than zero".
    const harness = makeHarness();
    harness.players.push(player({ position: { x: 0, y: 5, z: 0 }, headHeight: 1.6 }));
    harness.update();

    const sprite = sprites(harness).find((s) => s.visible)!;
    expect(sprite.position.y).toBeGreaterThanOrEqual(5 + 1.6);
    expect(sprite.position.y).toBeLessThanOrEqual(5 + 1.6 + 0.5);
  });

  it('culls at the RP near-field range (30 m)', () => {
    // 29 m: inside. 31 m: outside. `NAMETAG_RANGE_M` owns the boundary since
    // the RP wave replaced the old chat-range coupling with the owner's
    // ≤30 m near-field rule — speech range and plate range are different
    // affordances and no longer pretend to be one number.
    const harness = makeHarness();
    harness.players.push(player({ playerId: 'near', position: { x: NAMETAG_RANGE_M - 1, y: 0, z: 0 } }));
    harness.players.push(player({ playerId: 'far', position: { x: NAMETAG_RANGE_M + 1, y: 0, z: 0 } }));
    harness.update();

    const drawn = plates(harness).map((p) => p.playerId);
    expect(drawn).toContain('near');
    expect(drawn).not.toContain('far');
    expect((harness.overlay.getDebugState().tally as { tooFar: number }).tooFar).toBe(1);
  });

  it('draws nothing at all when there is no camera', () => {
    const harness = makeHarness();
    harness.players.push(player());
    const overlay = new PlayerNameplates({
      getScene: () => harness.scene,
      getCamera: () => null,
      forEachPlayer: (visit) => visit(player()),
    });
    overlay.update();

    const state = overlay.getDebugState();
    expect(state.cameraResolvedLastFrame).toBe(false);
    expect(state.rendered).toBe(0);
  });
});

describe('PlayerNameplates — the cost of a plate', () => {
  it('reuses a player slot and does not repaint an unchanged name', () => {
    // THE COST THIS OVERLAY CAN HIDE: one 512x128 canvas upload per player per
    // frame. Nothing breaks, nothing logs, and a crowd of twenty costs twenty
    // texture uploads at 60 Hz. The paint count is the property.
    const harness = makeHarness();
    harness.players.push(player());

    harness.update();
    harness.update();
    harness.update();

    expect(harness.overlay.getDebugState().totalSlots).toBe(1);
    expect(plates(harness)[0].paints).toBe(1);
  });

  it('repaints when the name or the dead state changes', () => {
    const harness = makeHarness();
    harness.players.push(player({ name: 'Alice' }));

    harness.update();
    harness.players[0] = player({ name: 'Alice the Red' });
    harness.update();
    harness.players[0] = player({ name: 'Alice the Red', dead: true });
    harness.update();

    expect(plates(harness)[0].paints).toBe(3);
    expect(plates(harness)[0].dead).toBe(true);
  });

  it('releases a slot when its player stops being offered, and reuses it after', () => {
    const harness = makeHarness();
    harness.players.push(player({ playerId: 'p1' }));
    harness.update();
    expect(harness.overlay.getDebugState().liveSlots).toBe(1);

    harness.players.length = 0;
    harness.update();

    const after = harness.overlay.getDebugState();
    expect(after.liveSlots).toBe(0);
    expect(after.freeSlots).toBe(1);
    expect(sprites(harness).every((sprite) => !sprite.visible)).toBe(true);

    // A different player reuses the freed slot rather than allocating a second
    // texture: the pool is the point.
    harness.players.push(player({ playerId: 'p2', name: 'Bram' }));
    harness.update();
    expect(harness.overlay.getDebugState().totalSlots).toBe(1);
    expect(plates(harness)[0]).toMatchObject({ playerId: 'p2', name: 'Bram' });
  });
});

describe('PlayerNameplates — the W1.7 status line', () => {
  it('shows the status under the name and does not repaint an unchanged plate', () => {
    const harness = makeHarness();
    harness.players.push(player({ status: 'AFK — back at six' }));

    harness.update();
    harness.update();

    const state = plates(harness)[0] as { status?: string; paints: number };
    expect(state.status).toBe('AFK — back at six');
    // Two frames, one paint: the status is part of the plate's content key.
    expect(state.paints).toBe(1);
  });

  it('repaints when the status changes, and returns to one line when it clears', () => {
    const harness = makeHarness();
    harness.players.push(player({ status: 'AFK — back at six' }));
    harness.update();

    harness.players[0] = player({ status: 'RP — Laurels of the Old Faith' });
    harness.update();
    harness.players[0] = player({ status: '' });
    harness.update();

    const state = plates(harness)[0] as unknown as { status: string; paints: number };
    expect(state.status).toBe('');
    expect(state.paints).toBe(3);
  });
});

describe('PlayerNameplates — disposal', () => {
  it('disposes the canvas texture and the material, and never the shared sprite quad', () => {
    // AGENTS.md §3, "the texture the material owned": `material.dispose()` does
    // not release its `map`, and a teardown that keys on "has a geometry"
    // disposes three.js's module-shared sprite quad out from under every other
    // sprite in the game.
    const harness = makeHarness();
    harness.players.push(player());
    harness.update();

    const sprite = sprites(harness)[0];
    const textureDispose = vi.spyOn((sprite.material as THREE.SpriteMaterial).map!, 'dispose');
    const materialDispose = vi.spyOn(sprite.material as THREE.SpriteMaterial, 'dispose');
    const geometryDispose = vi.spyOn(sprite.geometry, 'dispose');

    harness.overlay.dispose();

    expect(textureDispose).toHaveBeenCalledTimes(1);
    expect(materialDispose).toHaveBeenCalledTimes(1);
    expect(geometryDispose).not.toHaveBeenCalled();
    expect(harness.group).toBeNull();
  });

  it('is idempotent, because a director dispose can follow a mode change', () => {
    const harness = makeHarness();
    harness.players.push(player());
    harness.update();

    expect(() => {
      harness.overlay.dispose();
      harness.overlay.dispose();
    }).not.toThrow();
    expect(harness.overlay.getDebugState().totalSlots).toBe(0);
  });
});

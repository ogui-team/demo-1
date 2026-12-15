// @vitest-environment happy-dom
//
// W1.4 second half — the overhead chat/emote bubble.
//
// WHY THIS SUITE EXISTS
// ---------------------
// The transcript already renders `/me` lines (ChatWindow.emote.test.ts). This
// overlay is the other half: the words above the speaker's head, where a
// player LOOKING at someone sees them. The failure modes are all silent —
// a bubble that never appears (nothing qualifies), one that never leaves (no
// expiry), one anchored at the feet (wrong Y), or one repainted every frame
// (512x160 texture uploads at 60 Hz). Each is asserted here.

import { afterEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { ChatBubbles } from '@engine/4-runtime/ui/ChatBubbles';
import type { ChatBubbleAnchor } from '@engine/4-runtime/ui/ChatBubbles';
import type { ChatMessage } from '@shared/contracts';

interface Harness {
  bubbles: ChatBubbles;
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  anchors: Map<string, ChatBubbleAnchor>;
  advance(ms: number): void;
}

function makeHarness(): Harness {
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera();
  camera.position.set(0, 0, 0);
  camera.updateMatrixWorld(true);
  const anchors = new Map<string, ChatBubbleAnchor>();

  const bubbles = new ChatBubbles({
    getScene: () => scene,
    getCamera: () => camera,
    getPlayerAnchor: (playerId) => anchors.get(playerId) ?? null,
  });

  let now = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => now);

  return {
    bubbles,
    scene,
    camera,
    anchors,
    advance(ms: number) {
      now += ms;
      bubbles.update();
    },
  };
}

function message(overrides: Partial<ChatMessage> = {}): ChatMessage {
  return {
    id: 'm1',
    senderName: 'Alice',
    senderId: 'p1',
    channel: 'local',
    text: 'draws a dagger',
    timestamp: 0,
    ...overrides,
  };
}

function sprites(harness: Harness): THREE.Sprite[] {
  const out: THREE.Sprite[] = [];
  harness.scene.getObjectByName('ChatBubbles')?.traverse((child) => {
    if (child instanceof THREE.Sprite) out.push(child);
  });
  return out;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('ChatBubbles — what becomes a bubble', () => {
  it('shows a local line above the speaker at feet + head + lift', () => {
    const harness = makeHarness();
    harness.anchors.set('p1', { position: { x: 0, y: 5, z: 0 }, headHeight: 1.6 });

    harness.bubbles.showMessage(message());
    harness.advance(16);

    const sprite = sprites(harness).find((s) => s.visible)!;
    expect(sprite).toBeDefined();
    // The bubble sits ABOVE the nameplate band, never at the feet and never
    // on the capsule centre.
    expect(sprite.position.y).toBeGreaterThanOrEqual(5 + 1.6 + 0.62);
    expect(sprite.position.y).toBeLessThan(5 + 1.6 + 1.2);
  });

  it('ignores global lines — no "here" to put them over', () => {
    const harness = makeHarness();
    harness.anchors.set('p1', { position: { x: 0, y: 0, z: 0 }, headHeight: 1.6 });

    harness.bubbles.showMessage(message({ channel: 'global' }));
    harness.advance(16);

    expect(sprites(harness).filter((s) => s.visible)).toHaveLength(0);
    expect((harness.bubbles.getDebugState().tally as { global: number }).global).toBe(1);
  });

  it('ignores history lines — no senderId, no bubble', () => {
    const harness = makeHarness();
    harness.anchors.set('p1', { position: { x: 0, y: 0, z: 0 }, headHeight: 1.6 });

    const { senderId: _omitted, ...historyLine } = message();
    harness.bubbles.showMessage(historyLine as ChatMessage);
    harness.advance(16);

    expect(sprites(harness).filter((s) => s.visible)).toHaveLength(0);
    expect((harness.bubbles.getDebugState().tally as { noSender: number }).noSender).toBe(1);
  });

  it('ignores a line whose speaker has no drawn avatar', () => {
    const harness = makeHarness();
    harness.bubbles.showMessage(message());
    // Checked before the tick: `update()` resets the per-frame tallies, and
    // the no-anchor decision here happens at show time.
    expect((harness.bubbles.getDebugState().tally as { noAnchor: number }).noAnchor).toBe(1);
    harness.advance(16);

    expect(sprites(harness).filter((s) => s.visible)).toHaveLength(0);
  });
});

describe('ChatBubbles — the cost and the exit', () => {
  it('expires after its lifetime instead of floating forever', () => {
    const harness = makeHarness();
    harness.anchors.set('p1', { position: { x: 0, y: 0, z: 0 }, headHeight: 1.6 });

    harness.bubbles.showMessage(message());
    harness.advance(16);
    expect(sprites(harness).filter((s) => s.visible)).toHaveLength(1);

    // Past 6 s the slot is released.
    harness.advance(6_100);
    expect(sprites(harness).filter((s) => s.visible)).toHaveLength(0);
  });

  it('releases the slot when the speaker walks away', () => {
    const harness = makeHarness();
    harness.anchors.set('p1', { position: { x: 0, y: 0, z: 0 }, headHeight: 1.6 });

    harness.bubbles.showMessage(message());
    harness.advance(16);
    expect(sprites(harness).filter((s) => s.visible)).toHaveLength(1);

    harness.anchors.delete('p1');
    harness.advance(16);
    expect(sprites(harness).filter((s) => s.visible)).toHaveLength(0);
  });

  it('reuses a freed slot rather than allocating a second texture', () => {
    const harness = makeHarness();
    harness.anchors.set('p1', { position: { x: 0, y: 0, z: 0 }, headHeight: 1.6 });
    harness.anchors.set('p2', { position: { x: 2, y: 0, z: 0 }, headHeight: 1.6 });

    harness.bubbles.showMessage(message());
    harness.advance(16);
    harness.advance(6_100); // p1 expires
    harness.bubbles.showMessage(message({ id: 'm2', senderId: 'p2', senderName: 'Bram', text: 'waves' }));
    harness.advance(16);

    expect((harness.bubbles.getDebugState().total as number)).toBe(1);
    expect(sprites(harness).filter((s) => s.visible)).toHaveLength(1);
  });

  it('paints once per new line, not once per frame', () => {
    // The 512x160 upload is the cost this overlay could hide; a repaint per
    // frame is 60 uploads a second per bubble for a static line.
    const harness = makeHarness();
    harness.anchors.set('p1', { position: { x: 0, y: 0, z: 0 }, headHeight: 1.6 });

    harness.bubbles.showMessage(message());
    for (let i = 0; i < 10; i += 1) harness.advance(16);

    const state = harness.bubbles.getDebugState();
    const bubblesState = state.bubbles as Array<{ paints: number }>;
    expect(bubblesState[0].paints).toBe(1);
  });

  it('disposes the canvas texture and the material, and never the shared sprite quad', () => {
    const harness = makeHarness();
    harness.anchors.set('p1', { position: { x: 0, y: 0, z: 0 }, headHeight: 1.6 });
    harness.bubbles.showMessage(message());
    harness.advance(16);

    const sprite = sprites(harness)[0];
    const textureDispose = vi.spyOn((sprite.material as THREE.SpriteMaterial).map!, 'dispose');
    const materialDispose = vi.spyOn(sprite.material as THREE.SpriteMaterial, 'dispose');
    const geometryDispose = vi.spyOn(sprite.geometry, 'dispose');

    harness.bubbles.dispose();

    expect(textureDispose).toHaveBeenCalledTimes(1);
    expect(materialDispose).toHaveBeenCalledTimes(1);
    expect(geometryDispose).not.toHaveBeenCalled();
    expect(harness.scene.getObjectByName('ChatBubbles')).toBeUndefined();
  });
});
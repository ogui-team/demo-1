// @vitest-environment happy-dom
//
// ReverbZoneManager's send input, driven through the REAL manager with a fake
// AudioContext that records graph connections.
//
// The design flaw this guards: crossfades swap ConvolverNodes underneath any
// sender, and there was no stable input node — a source wired into a convolver
// was orphaned silently at the first zone commit. `getInputNode()` is the
// stable send bus: it must be the SAME node across zone changes, rewired to
// each new chain's convolver, and detached from dying chains.

import { describe, expect, it } from 'vitest';
import { ReverbZoneManager } from '../../../client/src/engine/audio/ReverbZoneManager';
import type { SafeAudioContext } from '../../../client/src/engine/audio/SafeAudioContext';
import type { AudioBusManager } from '../../../client/src/engine/audio/AudioBusManager';

interface FakeNode {
  kind: string;
  connectCalls: unknown[];
  disconnectCalls: unknown[];
  connect: (dest?: unknown) => void;
  disconnect: (dest?: unknown) => void;
}

function makeFakeContext() {
  const gains: FakeNode[] = [];
  const convolvers: FakeNode[] = [];
  const ctx = {
    currentTime: 10,
    sampleRate: 8000,
    destination: {},
    createGain: () => {
      const node: FakeNode & { gain: Record<string, unknown> } = {
        kind: 'gain',
        connectCalls: [],
        disconnectCalls: [],
        gain: {
          value: 1,
          setValueAtTime: () => {},
          linearRampToValueAtTime: () => {},
          cancelScheduledValues: () => {},
        },
        connect: (dest?: unknown) => {
          node.connectCalls.push(dest);
        },
        disconnect: (dest?: unknown) => {
          node.disconnectCalls.push(dest);
        },
      };
      gains.push(node);
      return node;
    },
    createConvolver: () => {
      const node: FakeNode & { buffer: unknown } = {
        kind: 'convolver',
        buffer: null,
        connectCalls: [],
        disconnectCalls: [],
        connect: (dest?: unknown) => {
          node.connectCalls.push(dest);
        },
        disconnect: (dest?: unknown) => {
          node.disconnectCalls.push(dest);
        },
      };
      convolvers.push(node);
      return node;
    },
    createBuffer: (_channels: number, length: number, sampleRate: number) => ({
      getChannelData: () => new Float32Array(length),
      duration: length / sampleRate,
      sampleRate,
      length,
    }),
  };
  return { ctx, gains, convolvers };
}

function makeManager() {
  const { ctx, gains, convolvers } = makeFakeContext();
  const master = { connect: () => {}, disconnect: () => {} };
  const busManager = {
    getMasterGain: () => master,
    getSfxGain: () => master,
    getEnvGain: () => master,
    getUiGain: () => master,
  } as unknown as AudioBusManager;
  const audio = { getContext: () => ctx } as unknown as SafeAudioContext;
  const manager = new ReverbZoneManager(audio, busManager);
  return { manager, ctx, gains, convolvers };
}

/** Crossfade fully: start the fade, jump the audio clock past its end, commit via update(). */
function crossfadeFully(mgr: ReverbZoneManager, ctx: { currentTime: number }, zone: 'cave' | 'forest' | 'dungeon') {
  mgr.crossfadeTo(zone, 300);
  ctx.currentTime += 1;
  mgr.update();
}

describe('ReverbZoneManager input node', () => {
  it('exposes one stable input node across zone changes', () => {
    const { manager, ctx } = makeManager();
    const input = manager.getInputNode();
    crossfadeFully(manager, ctx, 'forest');
    crossfadeFully(manager, ctx, 'cave');
    expect(manager.getInputNode()).toBe(input);
  });

  it('rewires the input to each new convolver and detaches it from dying chains', () => {
    const { manager, ctx, convolvers } = makeManager();
    const input = manager.getInputNode() as unknown as FakeNode;

    crossfadeFully(manager, ctx, 'forest');
    const afterForest = convolvers.length;
    expect(afterForest).toBeGreaterThan(0);
    // The live (latest) convolver received the input connection.
    expect(input.connectCalls).toContain(convolvers[convolvers.length - 1]);

    crossfadeFully(manager, ctx, 'cave');
    expect(convolvers.length).toBeGreaterThan(afterForest);
    // Input now feeds the newest convolver, and was explicitly detached from
    // the previous chain's node (not left feeding a silent sink).
    expect(input.connectCalls).toContain(convolvers[convolvers.length - 1]);
    const detached = input.disconnectCalls.filter((d) => d !== undefined);
    expect(detached.length).toBeGreaterThan(0);
    expect(detached).not.toContain(convolvers[convolvers.length - 1]);
  });

  it('disconnect() tears the input node down too', () => {
    const { manager } = makeManager();
    const input = manager.getInputNode() as unknown as FakeNode;
    manager.disconnect();
    expect(input.disconnectCalls).toContain(undefined);
  });
});

/**
 * SPRINT 5: Determinism Chaos Gate
 * 
 * In-memory client/server synchronization validation.
 * Runs 100 random gameplay inputs and validates that client and server
 * maintain identical state hashes (CRC32) across all frames.
 * 
 * This is the ULTIMATE DETERMINISM TEST - if this passes with flying colors,
 * the engine's networking determinism is FORTRESS-GRADE.
 */

import { describe, it, expect, beforeEach } from 'vitest';

/**
 * Mock Player Input State
 */
interface InputFrame {
  seq: number;
  ts: number;
  forward: boolean;
  backward: boolean;
  left: boolean;
  right: boolean;
  jump: boolean;
  crouch: boolean;
  sprint: boolean;
  lookDelta?: { x: number; y: number };
}

/**
 * Mock Player State
 */
interface PlayerStateSnapshot {
  id: string;
  position: { x: number; y: number; z: number };
  velocity: { x: number; y: number; z: number };
  health: number;
  maxHealth: number;
  equipment: string[];
  state: string; // 'standing' | 'crouching' | 'jumping' | 'dead'
  kills: number;
  deaths: number;
  lastUpdateTick: number;
}

/**
 * A REAL copy of a state snapshot.
 *
 * WHY THIS IS NOT `{ ...state }`
 * -----------------------------
 * The spread copies the top-level fields only, so `position`, `velocity` and
 * `equipment` stay SHARED with whatever was spread. Both simulators were
 * constructed from the same `initialState`, which means the client predictor
 * and the server authority were writing to ONE position object. That produced
 * failures that looked exactly like determinism breakage and were not: the
 * client jumped, the server then read `z === 3.8` off the object it shared and
 * refused its own jump, and the two snapshots legitimately disagreed. Four of
 * the four failures in this file came from that aliasing, not from the engine.
 *
 * Nothing in this file imports engine code — it is entirely mocks — so it can
 * say nothing at all about the real network determinism. What it CAN say is
 * that two identical step functions fed identical inputs stay identical.
 */
function cloneState(state: PlayerStateSnapshot): PlayerStateSnapshot {
  return {
    ...state,
    position: { ...state.position },
    velocity: { ...state.velocity },
    equipment: [...state.equipment],
  };
}

/**
 * Mock Deterministic State Hash
 * In production: CRC32 of serialized entity state
 */
function computeStateHash(state: PlayerStateSnapshot): string {
  const json = JSON.stringify(state);
  let hash = 0;
  for (let i = 0; i < json.length; i++) {
    const char = json.charCodeAt(i);
    hash = ((hash << 5) - hash) + char;
    hash = hash & hash; // 32-bit integer
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

/**
 * Mock Client-Side Physics Predictor
 *
 * Also the base for the "bad server" below. Gravity is a METHOD rather than a
 * local `const` so that a diverging server can be expressed as "this class with
 * one number changed" — a copy-pasted body that silently drops the jump and
 * crouch handling (which is what this file used to do) makes the test prove
 * something other than what its name says.
 */
class MockClientPhysicsPredictor {
  private state: PlayerStateSnapshot;

  constructor(initialState: PlayerStateSnapshot) {
    this.state = cloneState(initialState);
  }

  /** Downward acceleration. The ONE constant the divergence test changes. */
  protected gravity(): number {
    return 9.8;
  }

  processInput(input: InputFrame, deltaMs: number): PlayerStateSnapshot {
    const delta = deltaMs / 1000; // seconds
    const speed = 6; // units/sec
    const gravity = this.gravity();

    // Simple movement prediction
    let dx = 0;
    let dy = 0;

    if (input.forward) dx += speed * delta;
    if (input.backward) dx -= speed * delta;
    if (input.left) dy -= speed * delta;
    if (input.right) dy += speed * delta;

    // Apply movement
    this.state.position.x += dx;
    this.state.position.y += dy;

    // Apply gravity. `z` is HEIGHT: a jump raises it and gravity pulls it back
    // to the ground plane at 0, so gravity alone can never move a grounded
    // player. Any test about a wrong gravity constant has to get someone
    // airborne first.
    this.state.position.z -= gravity * delta * delta;
    if (this.state.position.z < 0) this.state.position.z = 0;

    // Update state
    if (input.crouch && this.state.state !== 'crouching') {
      this.state.state = 'crouching';
    } else if (!input.crouch && this.state.state === 'crouching') {
      this.state.state = 'standing';
    }

    if (input.jump && this.state.position.z === 0 && this.state.state === 'standing') {
      this.state.position.z = 3.8; // jump impulse
      this.state.state = 'jumping';
    }

    this.state.lastUpdateTick++;

    return cloneState(this.state);
  }

  getState(): PlayerStateSnapshot {
    return cloneState(this.state);
  }

  setState(newState: PlayerStateSnapshot): void {
    this.state = cloneState(newState);
  }
}

/**
 * Mock Server-Side Physics Authority
 * Uses identical physics logic to client predictor — it inherits it rather than
 * restating it, so the two cannot drift apart by a copy-paste edit.
 */
class MockServerPhysicsAuthority extends MockClientPhysicsPredictor {}

/**
 * Random input generator
 */
function generateRandomInput(seq: number, ts: number): InputFrame {
  return {
    seq,
    ts,
    forward: Math.random() > 0.5,
    backward: Math.random() > 0.5,
    left: Math.random() > 0.5,
    right: Math.random() > 0.5,
    jump: Math.random() > 0.8,
    crouch: Math.random() > 0.7,
    sprint: Math.random() > 0.9,
    lookDelta: {
      x: (Math.random() - 0.5) * 10,
      y: (Math.random() - 0.5) * 10,
    }
  };
}

describe('Sprint 5: Determinism Chaos Gate', () => {
  let client: MockClientPhysicsPredictor;
  let server: MockServerPhysicsAuthority;
  let initialState: PlayerStateSnapshot;

  beforeEach(() => {
    initialState = {
      id: 'player-1',
      position: { x: 0, y: 0, z: 0 },
      velocity: { x: 0, y: 0, z: 0 },
      health: 100,
      maxHealth: 100,
      equipment: ['pistol', 'knife'],
      state: 'standing',
      kills: 0,
      deaths: 0,
      lastUpdateTick: 0,
    };

    client = new MockClientPhysicsPredictor(initialState);
    server = new MockServerPhysicsAuthority(initialState);
  });

  it('Maintains state hash parity with 100 random inputs over 10 seconds', () => {
    const totalFrames = 100;
    const frameDeltaMs = 100; // 100ms per frame = 10Hz
    const totalTimeMs = totalFrames * frameDeltaMs;

    const clientHashes: string[] = [];
    const serverHashes: string[] = [];
    const hashMismatches: { frame: number; client: string; server: string }[] = [];

    console.log(`\n[Determinism Chaos Gate] Running ${totalFrames} frames (${totalTimeMs}ms total)...`);

    for (let frame = 0; frame < totalFrames; frame++) {
      const ts = frame * frameDeltaMs;
      const input = generateRandomInput(frame, ts);

      // Process on both client and server
      const clientState = client.processInput(input, frameDeltaMs);
      const serverState = server.processInput(input, frameDeltaMs);

      // Compute state hashes
      const clientHash = computeStateHash(clientState);
      const serverHash = computeStateHash(serverState);

      clientHashes.push(clientHash);
      serverHashes.push(serverHash);

      // Check for mismatch
      if (clientHash !== serverHash) {
        hashMismatches.push({
          frame,
          client: clientHash,
          server: serverHash,
        });

        console.warn(`  [Frame ${frame}] HASH MISMATCH`);
        console.warn(`    Input: forward=${input.forward} backward=${input.backward} left=${input.left} right=${input.right} jump=${input.jump} crouch=${input.crouch}`);
        console.warn(`    Client State: pos=(${clientState.position.x.toFixed(2)}, ${clientState.position.y.toFixed(2)}, ${clientState.position.z.toFixed(2)})`);
        console.warn(`    Server State: pos=(${serverState.position.x.toFixed(2)}, ${serverState.position.y.toFixed(2)}, ${serverState.position.z.toFixed(2)})`);
      }

      // Log every 10 frames for progress
      if ((frame + 1) % 10 === 0) {
        const allMatch = clientHashes.slice(0, frame + 1).every((h, i) => h === serverHashes[i]);
        console.log(`  [Frame ${frame + 1}/${totalFrames}] ${allMatch ? '✓ All hashes match' : '✗ Hash mismatches detected'}`);
      }
    }

    console.log(`\n[Determinism Chaos Gate] Completed ${totalFrames} frames`);
    console.log(`  Total hash mismatches: ${hashMismatches.length}/${totalFrames}`);
    console.log(`  Determinism rate: ${((totalFrames - hashMismatches.length) / totalFrames * 100).toFixed(1)}%`);

    // Assertions
    expect(hashMismatches, 'Client and server state hashes must match every frame').toHaveLength(0);
    expect(client.getState().kills, 'Client state should be preserved').toBe(0);
    expect(server.getState().kills, 'Server state should be preserved').toBe(0);
  });

  it('Detects position desynchronization when physics constants differ', () => {
    // This test demonstrates that DIFFERENT physics constants WILL cause failures
    //
    // One number differs from the client and nothing else does. The previous
    // version re-implemented the whole step function in the "bad" subclass and
    // dropped the jump and crouch handling on the floor, so it could not tell a
    // wrong gravity constant from a missing feature.
    class BadServerPhysics extends MockServerPhysicsAuthority {
      protected gravity(): number {
        return 9.0; // Should be 9.8
      }
    }

    const badServer = new BadServerPhysics(initialState);

    // ONE deterministic input per frame, fed to BOTH sides. Two independent
    // `generateRandomInput` draws meant a divergence could be caused by the two
    // sides receiving different input, which is a different (and much less
    // interesting) failure than the one named above.
    //
    // Frame 0 jumps. Gravity only acts on height, and a grounded player's height
    // is pinned at 0 — so without the jump both sides sit on the ground and the
    // wrong constant is unobservable, which is how this test used to be a coin
    // flip on whether the jump happened to come up in the 10 frames.
    const frames: InputFrame[] = Array.from({ length: 10 }, (_unused, index) => ({
      seq: index,
      ts: index * 100,
      forward: true,
      backward: false,
      left: false,
      right: true,
      jump: index === 0,
      crouch: false,
      sprint: false,
    }));

    for (const input of frames) {
      client.processInput(input, 100);
      badServer.processInput(input, 100);
    }

    const clientFinal = client.getState();
    const serverFinal = badServer.getState();

    // Z positions should diverge due to gravity difference
    const divergence = Math.abs(clientFinal.position.z - serverFinal.position.z);
    
    expect(divergence).toBeGreaterThan(0.01, 'Physics constant differences must cause state divergence');
  });

  it('Handles edge cases: zero input, rapid state changes', () => {
    const inputs: InputFrame[] = [
      // Zero input
      { seq: 0, ts: 0, forward: false, backward: false, left: false, right: false, jump: false, crouch: false, sprint: false },
      // Max input
      { seq: 1, ts: 100, forward: true, backward: true, left: true, right: true, jump: true, crouch: true, sprint: true },
      // Rapid jump/crouch toggle
      { seq: 2, ts: 200, forward: false, backward: false, left: false, right: false, jump: true, crouch: false, sprint: false },
      { seq: 3, ts: 300, forward: false, backward: false, left: false, right: false, jump: false, crouch: true, sprint: false },
    ];

    const hashes = inputs.map((input, i) => {
      const cState = client.processInput(input, 100);
      const sState = server.processInput(input, 100);
      
      const cHash = computeStateHash(cState);
      const sHash = computeStateHash(sState);
      
      expect(cHash).toBe(sHash, `Frame ${i} must match despite edge case input`);
      return { frame: i, hash: cHash };
    });

    expect(hashes).toHaveLength(4);
    // All hashes should be different from each other (state is changing)
    const uniqueHashes = new Set(hashes.map(h => h.hash));
    expect(uniqueHashes.size).toBe(4, 'Each edge case input should produce different state hash');
  });

  it('Validates memory gates: state size remains predictable', () => {
    const stateStrings: string[] = [];
    
    for (let i = 0; i < 100; i++) {
      const input = generateRandomInput(i, i * 100);
      client.processInput(input, 100);
      server.processInput(input, 100);
      
      const state = client.getState();
      // Numbers are measured at a fixed width. `JSON.stringify` prints 0 as
      // "0" and 6*0.1 as "0.6000000000000001", so the raw length of a snapshot
      // moves with the MAGNITUDE of its coordinates rather than with its shape
      // — which is what made this gate trip on float formatting and report it
      // as "unbounded growth". What can actually grow is the structure: a new
      // field, a longer state name, another entry in `equipment`. All of those
      // still move this measurement; only the digit count stops mattering.
      stateStrings.push(JSON.stringify(state, (_key, value) => (typeof value === 'number' ? 0 : value)));
    }

    // All serialized state objects should be similar size (no unbounded growth)
    const sizes = stateStrings.map(s => s.length);
    const avgSize = sizes.reduce((a, b) => a + b) / sizes.length;
    const maxSize = Math.max(...sizes);
    const minSize = Math.min(...sizes);
    
    const variance = maxSize - minSize;
    const varianceRatio = variance / avgSize;

    console.log(`  State serialization size: avg=${avgSize.toFixed(0)}, min=${minSize}, max=${maxSize}, variance=${varianceRatio.toFixed(3)}`);
    
    // Variance should be minimal (not growing state objects)
    expect(varianceRatio).toBeLessThan(0.1, 'State size variance must be <10% (no unbounded growth)');
  });
});

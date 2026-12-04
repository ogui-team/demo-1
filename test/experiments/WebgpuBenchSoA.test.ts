/**
 * Memory Sentinel + SoA schema for the WebGPU bench experiment.
 *
 * WHY THIS FILE EXISTS
 * --------------------
 * `createBuffers()` allocates a SharedArrayBuffer with canary words around each
 * of the three regions. Nothing in the browser ever proves those guard words sit
 * where the layout arithmetic claims: a canary at the wrong offset is a canary
 * that reads a *data* word, compares it against a constant, and either never
 * fires or fires at random. Both are silent in the editor, because the audit
 * only runs behind a 4 Hz timer in a page that requires a GPU to reach.
 *
 * So the two facts worth pinning are pinned here, headlessly:
 *
 *  1. The guard words land at the exact byte offsets the layout computes, and
 *     `TOTAL_BYTES` is the number that makes them land inside the buffer.
 *  2. A write that escapes a region actually corrupts a guard word, so the
 *     audit's throw is reachable and not aspirational.
 *
 * The third group pins the integrate-and-reflect contract. The version this
 * experiment shipped with tested the *pre*-integration position after the new
 * one was already written, so a particle leaving the bounds kept travelling
 * outward for a full frame. Nothing visual distinguishes that from correct
 * behaviour for one frame at 60 Hz; it is a one-line mutation and it is exactly
 * the shape this repo keeps relearning.
 *
 * Mutation-checked: moving a guard offset by one lane fails group 1, deleting
 * the clamp fails group 3, and reverting the reflection to the pre-integration
 * position fails group 3's "no escape" case.
 */
import { describe, expect, it } from 'vitest';
import {
  BYTES_PER_REGION,
  DEFAULT_ENTITY_COUNT as ENTITY_COUNT,
  OFF_COL,
  OFF_POS,
  OFF_VEL,
  TOTAL_BYTES,
  createBuffers,
  isSharedArrayBufferSupported,
} from '../../experiments/webgpu-bench/src/buffers';
import { GUARD_HEAD, GUARD_TAIL } from '../../experiments/webgpu-bench/src/metrics';
import { updateEntities } from '../../experiments/webgpu-bench/src/update';

describe('WebGPU bench SoA: guard words land where the layout says', () => {
  it('places a head guard immediately before each region', () => {
    const { guards } = createBuffers();
    // OFF_POS is 4 because the first head guard owns bytes 0..3; the other two
    // regions each reserve head+tail (8 bytes) around the previous one.
    expect(OFF_POS).toBe(4);
    expect(OFF_VEL).toBe(4 + BYTES_PER_REGION + 8);
    expect(OFF_COL).toBe(4 + 2 * (BYTES_PER_REGION + 8));

    expect(guards[OFF_POS / 4 - 1]!).toBe(GUARD_HEAD);
    expect(guards[OFF_VEL / 4 - 1]!).toBe(GUARD_HEAD);
    expect(guards[OFF_COL / 4 - 1]!).toBe(GUARD_HEAD);
  });

  it('places a tail guard immediately after each region', () => {
    const { guards } = createBuffers();
    const words = BYTES_PER_REGION / 4;

    expect(guards[OFF_POS / 4 + words]!).toBe(GUARD_TAIL);
    expect(guards[OFF_VEL / 4 + words]!).toBe(GUARD_TAIL);
    expect(guards[OFF_COL / 4 + words]!).toBe(GUARD_TAIL);
  });

  it('sizes the buffer so the last tail guard is the final word', () => {
    // The failure mode being pinned: a buffer one word short still allocates
    // fine, but the last tail guard reads out of the view and never matches.
    expect(TOTAL_BYTES).toBe(3 * BYTES_PER_REGION + 6 * 4);
    expect(TOTAL_BYTES % 4).toBe(0);

    const { guards } = createBuffers();
    expect(guards.length).toBe(TOTAL_BYTES / 4);
    expect(guards[guards.length - 1]!).toBe(GUARD_TAIL);
  });
});

describe('WebGPU bench SoA: an escaped write is detected, not absorbed', () => {
  it('throws when a region tail guard is overwritten', () => {
    const { guards, audit } = createBuffers();
    expect(() => audit()).not.toThrow();

    // The mechanism this actually guards against, stated precisely because the
    // obvious version of this test asserts nothing:
    //
    //   new Float32Array(buf, OFF_POS, n)[n] = v   // does nothing at all
    //
    // A narrow TypedArray view *silently ignores* an out-of-range index, so
    // "write one past the end of the view" is not a corruption — it is a no-op.
    // What corrupts is a view whose length covers the guard word and whose index
    // is computed wrong, which is the real SoA bug: base index off by one lane.
    // Every guard sits inside the buffer precisely so this cannot be silent.
    const wholeBuffer = new Float32Array(guards.buffer);
    const posTailWord = OFF_POS / 4 + BYTES_PER_REGION / 4;
    wholeBuffer[posTailWord]! = 1.0;

    expect(() => audit()).toThrow(/CRITICAL MEMORY CORRUPTION in "pos"/);
  });

  it('throws naming the region, not a generic message', () => {
    const { guards, audit } = createBuffers();
    const colTail = OFF_COL / 4 + BYTES_PER_REGION / 4;
    guards[colTail]! = 0x12345678;
    expect(() => audit()).toThrow(/"col"/);
  });

  it('refuses a buffer that is not exactly TOTAL_BYTES', () => {
    // Region offsets are constants; a short buffer would make the final guard
    // read land in a different object's memory instead of throwing here.
    expect(() =>
      createBuffers(1, new SharedArrayBuffer(TOTAL_BYTES - 4))
    ).toThrow(/must be exactly/);
  });

  it('reports SharedArrayBuffer support as a fact about the host', () => {
    // Not an assertion about the browser: it pins that the presence check and
    // the allocation path use the same global, so the throw cannot be a lie.
    expect(isSharedArrayBufferSupported()).toBe(
      typeof SharedArrayBuffer !== 'undefined'
    );
  });
});

describe('WebGPU bench SoA: integrate and reflect', () => {
  it('keeps every position inside the bounds', () => {
    const { pos, vel } = createBuffers();
    for (let i = 0; i < ENTITY_COUNT; i++) {
      const b = i * 4;
      pos[b]! = (i % 2 === 0 ? 1 : -1) * 0.999;
      pos[b + 1]! = (i % 2 === 0 ? -1 : 1) * 0.999;
      vel[b]! = i % 2 === 0 ? 5 : -5;
      vel[b + 1]! = i % 2 === 0 ? -5 : 5;
    }

    // A dt large enough that every single particle would escape if the clamp
    // were missing. The check runs per frame, not only on the final one: with a
    // whole-second dt the position alternates inside/outside/inside, so a
    // final-frame check is parity-luck and passes against the bug.
    let escaped = 0;
    for (let f = 0; f < 200; f++) {
      updateEntities(pos, vel, 1.0, 1.0);
      for (let i = 0; i < ENTITY_COUNT; i++) {
        const b = i * 4;
        if (pos[b]! < -1.0 || pos[b]! > 1.0) escaped++;
        if (pos[b + 1]! < -1.0 || pos[b + 1]! > 1.0) escaped++;
      }
    }
    expect(escaped).toBe(0);
  });

  it('reverses velocity on the frame it leaves the bounds, not the next one', () => {
    const { pos, vel } = createBuffers();
    pos[0]! = 0.999;
    vel[0]! = 5.0;

    updateEntities(pos, vel, 1.0, 1.0);

    expect(pos[0]!).toBeCloseTo(1.0, 5);
    expect(vel[0]!).toBeLessThan(0);
  });

  it('integrates at the rate dt implies', () => {
    const { pos, vel } = createBuffers();
    pos[0]! = 0.0;
    vel[0]! = 2.0;
    updateEntities(pos, vel, 0.5, 1.0);
    expect(pos[0]!).toBeCloseTo(1.0, 6);
  });
});

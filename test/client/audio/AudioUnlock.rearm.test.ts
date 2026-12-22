// @vitest-environment happy-dom
/**
 * The unlock gate must RE-ARM after the first gesture.
 *
 * `installUnlockListeners` latched `unlockInstalled = true` forever, so a
 * context registered after the first pointerdown/keydown was parked in
 * `pending` and NO listener was ever attached again — that context could
 * never resume. The sibling implementation (`SafeAudioContext`) resets the
 * flag on detach; this module did not.
 */
import { describe, expect, it, vi } from 'vitest';
import {
  isAudioUnlockPending,
  registerAudioContext,
  type ResumableAudioContext,
} from '../../../client/src/2-systems/gameplay/systems/audio/AudioUnlock';

function fakeContext(): ResumableAudioContext & { resume: ReturnType<typeof vi.fn> } {
  const ctx = {
    state: 'suspended' as AudioContextState,
    resume: vi.fn(async () => {
      ctx.state = 'running';
    }),
  };
  return ctx;
}

describe('AudioUnlock re-arm', () => {
  it('resumes a context registered after the first gesture', () => {
    const first = fakeContext();
    registerAudioContext(first);
    expect(isAudioUnlockPending()).toBe(true);

    window.dispatchEvent(new window.Event('pointerdown'));
    expect(first.resume).toHaveBeenCalledTimes(1);
    expect(first.state).toBe('running');

    // Registered AFTER the first gesture: the gate must install its
    // listeners again so this context can be unlocked by the next one.
    const second = fakeContext();
    registerAudioContext(second);
    expect(isAudioUnlockPending()).toBe(true);

    window.dispatchEvent(new window.Event('pointerdown'));
    expect(second.resume).toHaveBeenCalledTimes(1);
    expect(second.state).toBe('running');
    expect(isAudioUnlockPending()).toBe(false);
  });
});

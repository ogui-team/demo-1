// @vitest-environment happy-dom
//
// Milestone 12 — PIE state machine: legal transitions + possess/eject.

import { describe, expect, it, vi } from 'vitest';
import { PlayInEditorKernel } from '@engine/1-kernel/core/public-api';

describe('PlayInEditorKernel', () => {
  it('runs the stopped → playing → paused → playing → stopped cycle', async () => {
    const onStart = vi.fn();
    const onStop = vi.fn();
    const kernel = new PlayInEditorKernel({ onStart, onStop });
    expect(kernel.state).toBe('stopped');

    await kernel.startSimulation('play');
    expect(kernel.state).toBe('playing');
    expect(onStart).toHaveBeenCalledWith('play');

    kernel.pauseSimulation();
    expect(kernel.state).toBe('paused');
    kernel.resumeSimulation();
    expect(kernel.state).toBe('playing');

    await kernel.stopSimulation();
    expect(kernel.state).toBe('stopped');
    expect(onStop).toHaveBeenCalledTimes(1);
  });

  it('steps only while paused, and tracks possess/eject', async () => {
    const onStep = vi.fn();
    const kernel = new PlayInEditorKernel({ onStep });
    await kernel.startSimulation('simulate');
    kernel.stepFrame(1); // ignored while playing
    expect(onStep).not.toHaveBeenCalled();

    kernel.pauseSimulation();
    kernel.stepFrame(2);
    expect(onStep).toHaveBeenCalledWith(2);

    kernel.possessEntity('player-1');
    expect(kernel.possessedEntity).toBe('player-1');
    kernel.eject();
    expect(kernel.possessedEntity).toBeNull();
  });
});
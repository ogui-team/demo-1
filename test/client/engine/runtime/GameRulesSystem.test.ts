// @vitest-environment happy-dom
//
// GameRules closes the loop the gameplay scripts open: coin-pickup -> 'score',
// checkpoint -> 'checkpoint', hazard/anything -> 'player.hit'. It owns the run
// state and turns a lethal hit into a 'player.respawn' intent at the checkpoint.

import { describe, expect, it, vi } from 'vitest';
import { gameBus } from '@engine/1-kernel/core/public-api';
import { GameRulesSystem } from '@engine/4-runtime/runtime/GameRulesSystem';

const emit = (event: string, payload: unknown): void => {
  gameBus.emit(event as never, payload as never);
};

describe('GameRulesSystem', () => {
  it('accumulates score from coin-pickup events', () => {
    gameBus.clear();
    const rules = new GameRulesSystem();
    emit('score', { amount: 10 });
    emit('score', { amount: 5 });
    emit('score', { amount: -3 }); // negative is ignored, not subtracted
    expect(rules.getState().score).toBe(15);
    rules.dispose();
  });

  it('stores the last checkpoint', () => {
    gameBus.clear();
    const rules = new GameRulesSystem();
    emit('checkpoint', { position: { x: 1, y: 2, z: 3 } });
    expect(rules.getState().lastCheckpoint).toEqual({ x: 1, y: 2, z: 3 });
    rules.dispose();
  });

  it('applies damage and respawns at the checkpoint on a lethal hit', () => {
    gameBus.clear();
    const onRespawn = vi.fn();
    const rules = new GameRulesSystem({ maxHealth: 100, onRespawn });
    emit('checkpoint', { position: { x: 9, y: 0, z: 4 } });

    emit('player.hit', { amount: 30 });
    expect(rules.getState().health).toBe(70);

    const respawn = vi.fn();
    const off = gameBus.on('player.respawn' as never, respawn as never);
    emit('player.hit', { amount: 999 }); // lethal

    expect(rules.getState().health).toBe(100); // reset so the loop continues
    expect(onRespawn).toHaveBeenCalledWith({ x: 9, y: 0, z: 4 });
    expect(respawn).toHaveBeenCalledWith(expect.objectContaining({ position: { x: 9, y: 0, z: 4 } }));

    off();
    rules.dispose();
  });
});
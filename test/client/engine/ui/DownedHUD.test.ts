// @vitest-environment happy-dom
//
// DownedHUD owns real DOM (overlay + prompt), so this file needs the
// browser environment — same marker as the sibling HUD suites.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DownedHUD, type DownedHudPorts } from '../../../../client/src/4-runtime/ui/DownedHUD';
import type { PlayerLifeState } from '@shared/contracts';

interface LifeEntry { lifeState: PlayerLifeState; reviveProgress: number; downedRemainingSec: number; revivedByPlayerId: string | null }

function makePorts() {
  const entries = new Map<string, LifeEntry>();
  const positions = new Map<string, { x: number; y: number; z: number }>();
  positions.set('me', { x: 0, y: 1, z: 0 });
  const ports: DownedHudPorts = {
    getLifeEntry: (id) => entries.get(id) ?? null,
    getLocalPlayerId: () => 'me',
    getPlayerName: (id) => (id === 'buddy' ? 'Buddy' : id === 'me' ? 'Me' : null),
    getPlayerPosition: (id) => positions.get(id) ?? null,
    getLocalPosition: () => positions.get('me') ?? null,
    listDownedPlayerIds: () =>
      [...entries.entries()].filter(([, e]) => e.lifeState === 'DOWNED').map(([id]) => id),
    sendReviveStart: vi.fn(),
    sendReviveCancel: vi.fn(),
    sendGiveUpRespawn: vi.fn(),
    getScene: () => null,
    getAvatarRoot: () => null,
  };
  return { ports, entries, positions };
}

function keydown(code: string): void {
  window.dispatchEvent(new KeyboardEvent('keydown', { code, bubbles: true }));
}
function keyup(code: string): void {
  window.dispatchEvent(new KeyboardEvent('keyup', { code, bubbles: true }));
}

describe('DownedHUD', () => {
  let hud: DownedHUD;
  let fx: ReturnType<typeof makePorts>;

  beforeEach(() => {
    fx = makePorts();
    hud = new DownedHUD(fx.ports);
    hud.setActive(true);
  });

  afterEach(() => {
    hud.dispose();
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  it('shows the local downed overlay with countdown and reviving-you line', () => {
    fx.entries.set('me', {
      lifeState: 'DOWNED', reviveProgress: 0.4, downedRemainingSec: 279, revivedByPlayerId: 'buddy',
    });
    hud.update();

    const text = document.body.innerText;
    expect(text).toContain('DOWNED');
    expect(text).toContain('04:39');
    expect(text).toContain('Buddy is reviving you');
    expect(text).toContain('Hold to Respawn Now');
  });

  it('holds give-up for 2s before sending GIVE_UP_RESPAWN, once per hold', () => {
    fx.entries.set('me', {
      lifeState: 'DOWNED', reviveProgress: 0, downedRemainingSec: 200, revivedByPlayerId: null,
    });
    hud.update();
    keydown('KeyX');
    hud.update(); // hold starts now
    // Still holding at +2s of HUD updates (update reads performance.now).
    vi.spyOn(performance, 'now').mockReturnValue(performance.now() + 2100);
    hud.update();
    expect(fx.ports.sendGiveUpRespawn).toHaveBeenCalledTimes(1);
    hud.update();
    expect(fx.ports.sendGiveUpRespawn).toHaveBeenCalledTimes(1);
    keyup('KeyX');
  });

  it('shows the revive prompt in range and sends start on hold, cancel on release', () => {
    fx.entries.set('me', { lifeState: 'ALIVE', reviveProgress: 0, downedRemainingSec: 0, revivedByPlayerId: null });
    fx.entries.set('buddy', { lifeState: 'DOWNED', reviveProgress: 0, downedRemainingSec: 120, revivedByPlayerId: null });
    fx.positions.set('buddy', { x: 2, y: 1, z: 0 });

    hud.update();
    expect(document.body.innerText).toContain('Hold to Revive — Buddy');
    expect(fx.ports.sendReviveStart).not.toHaveBeenCalled();

    keydown('KeyE');
    hud.update();
    expect(fx.ports.sendReviveStart).toHaveBeenCalledWith('buddy');

    keyup('KeyE');
    expect(fx.ports.sendReviveCancel).toHaveBeenCalledTimes(1);
  });

  it('hides the prompt when the downed teammate is out of range', () => {
    fx.entries.set('me', { lifeState: 'ALIVE', reviveProgress: 0, downedRemainingSec: 0, revivedByPlayerId: null });
    fx.entries.set('buddy', { lifeState: 'DOWNED', reviveProgress: 0, downedRemainingSec: 120, revivedByPlayerId: null });
    fx.positions.set('buddy', { x: 25, y: 1, z: 0 });

    hud.update();
    expect(document.body.innerText).not.toContain('Hold to Revive');
  });

  it('cancels an active channel when the target leaves range', () => {
    fx.entries.set('me', { lifeState: 'ALIVE', reviveProgress: 0, downedRemainingSec: 0, revivedByPlayerId: null });
    fx.entries.set('buddy', { lifeState: 'DOWNED', reviveProgress: 0.3, downedRemainingSec: 120, revivedByPlayerId: 'me' });
    fx.positions.set('buddy', { x: 2, y: 1, z: 0 });

    keydown('KeyE');
    hud.update();
    expect(fx.ports.sendReviveStart).toHaveBeenCalledTimes(1);

    fx.positions.set('buddy', { x: 30, y: 1, z: 0 });
    hud.update();
    expect(fx.ports.sendReviveCancel).toHaveBeenCalledTimes(1);
    keyup('KeyE');
  });
});

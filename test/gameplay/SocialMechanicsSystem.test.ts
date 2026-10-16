import { gameBus } from '@engine/1-kernel/core/public-api';
import { SocialMechanicsSystem } from '@engine/2-systems/gameplay/systems/social/SocialMechanicsSystem';
import type { SocialMechanicId } from '@shared/contracts';
import { SOCIAL_MECHANICS, resolveSocialMechanic } from '@shared/contracts';

function makeVisualAdapter() {
  const effects: Array<{ effectKey: string; x: number; z: number; durationSeconds: number }> = [];
  const adapter = {
    spawnEffect: vi.fn((effectKey: string, x: number, z: number, durationSeconds: number) => {
      effects.push({ effectKey, x, z, durationSeconds });
    }),
    getEffects: () => effects,
    clearEffects: () => { effects.length = 0; },
  };
  return adapter;
}

function makeAudioAdapter() {
  const stings: string[] = [];
  const adapter = {
    playSting: vi.fn((stingId: string) => { stings.push(stingId); }),
    getStings: () => stings,
    clearStings: () => { stings.length = 0; },
  };
  return adapter;
}

function makeNetworkAdapter() {
  const commands: Array<{ command: string; data: Record<string, unknown> }> = [];
  const adapter = {
    sendSocialCommand: vi.fn((command: string, data: Record<string, unknown>) => {
      commands.push({ command, data });
    }),
    getCommands: () => commands,
    clearCommands: () => { commands.length = 0; },
  };
  return adapter;
}

describe('SocialMechanicsSystem', () => {
  beforeEach(() => {
    gameBus.clear();
  });

  it('lists all five social mechanics', () => {
    const visual = makeVisualAdapter();
    const audio = makeAudioAdapter();
    const network = makeNetworkAdapter();
    const system = new SocialMechanicsSystem(visual, audio, network);

    const mechanics = system.listMechanics();
    expect(mechanics.length).toBe(5);
    expect(mechanics).toContain('distress_rocket');
    expect(mechanics).toContain('ego_banner');
    expect(mechanics).toContain('cursed_bait');
    expect(mechanics).toContain('soul_tether');
    expect(mechanics).toContain('herd_rodeo');
  });

  it('resolves mechanic definitions', () => {
    expect(resolveSocialMechanic('distress_rocket')?.name).toBe('Distress Rocket');
    expect(resolveSocialMechanic('ego_banner')?.effect).toBe('taunt_aura');
    expect(resolveSocialMechanic('herd_rodeo')?.audioSting).toBe('rodeo_horn');
    expect(resolveSocialMechanic('unknown' as SocialMechanicId)).toBeNull();
  });

  it('registers and unregisters players', () => {
    const visual = makeVisualAdapter();
    const audio = makeAudioAdapter();
    const network = makeNetworkAdapter();
    const system = new SocialMechanicsSystem(visual, audio, network);

    system.registerPlayer('player1');
    expect(system.getDiagnostics().trackedPlayers).toBe(1);

    system.unregisterPlayer('player1');
    expect(system.getDiagnostics().trackedPlayers).toBe(0);
  });

  it('activates a mechanic and applies cooldown', () => {
    const visual = makeVisualAdapter();
    const audio = makeAudioAdapter();
    const network = makeNetworkAdapter();
    const system = new SocialMechanicsSystem(visual, audio, network);

    system.registerPlayer('player1');
    const result = system.activateMechanic('player1', 'distress_rocket', 100, 200);
    expect(result.success).toBe(true);
    expect(result.cooldownUntil).toBeGreaterThan(Date.now());
    expect(system.getRemainingCooldown('player1', 'distress_rocket')).toBeGreaterThan(0);
    expect(visual.getEffects()[0].effectKey).toBe('rocket_trail');
    expect(visual.getEffects()[0].x).toBe(100);
    expect(visual.getEffects()[0].z).toBe(200);
    expect(audio.getStings()).toContain('rocket_launch');
  });

  it('rejects activation while on cooldown', () => {
    const visual = makeVisualAdapter();
    const audio = makeAudioAdapter();
    const network = makeNetworkAdapter();
    const system = new SocialMechanicsSystem(visual, audio, network);

    system.registerPlayer('player1');
    system.activateMechanic('player1', 'ego_banner', 0, 0);
    visual.clearEffects();
    audio.clearStings();

    const result = system.activateMechanic('player1', 'ego_banner', 0, 0);
    expect(result.success).toBe(false);
    expect(result.reason).toContain('On cooldown');
    expect(system.getDiagnostics().rejections).toBe(1);
    expect(visual.getEffects().length).toBe(0);
    expect(audio.getStings().length).toBe(0);
  });

  it('rejects activation for unknown mechanic', () => {
    const visual = makeVisualAdapter();
    const audio = makeAudioAdapter();
    const network = makeNetworkAdapter();
    const system = new SocialMechanicsSystem(visual, audio, network);

    system.registerPlayer('player1');
    const result = system.activateMechanic('player1', 'unknown_mechanic' as SocialMechanicId, 0, 0);
    expect(result.success).toBe(false);
    expect(result.reason).toBe('Unknown mechanic');
  });

  it('rejects activation for unregistered player', () => {
    const visual = makeVisualAdapter();
    const audio = makeAudioAdapter();
    const network = makeNetworkAdapter();
    const system = new SocialMechanicsSystem(visual, audio, network);

    const result = system.activateMechanic('unknown_player', 'ego_banner', 0, 0);
    expect(result.success).toBe(false);
    expect(result.reason).toBe('Player not registered');
  });

  it('each mechanic has distinct visual and audio effects', () => {
    const effects = new Set(SOCIAL_MECHANICS.map((m) => m.visualEffect));
    const stings = new Set(SOCIAL_MECHANICS.map((m) => m.audioSting));
    expect(effects.size).toBe(5);
    expect(stings.size).toBeGreaterThan(1);
  });

  it('sends social mechanic command to network', () => {
    const visual = makeVisualAdapter();
    const audio = makeAudioAdapter();
    const network = makeNetworkAdapter();
    const system = new SocialMechanicsSystem(visual, audio, network);

    system.registerPlayer('player1');
    system.activateMechanic('player1', 'soul_tether', 50, 75);

    const cmd = network.getCommands()[0];
    expect(cmd.command).toBe('SOCIAL_MECHANIC_ACTIVATE');
    expect(cmd.data.mechanicId).toBe('soul_tether');
    expect(cmd.data.playerId).toBe('player1');
    expect(cmd.data.x).toBe(50);
    expect(cmd.data.z).toBe(75);
  });

  it('emits SOCIAL_MECHANIC_ACTIVATED event on success', () => {
    const visual = makeVisualAdapter();
    const audio = makeAudioAdapter();
    const network = makeNetworkAdapter();
    const system = new SocialMechanicsSystem(visual, audio, network);

    system.registerPlayer('player1');
    const spy = vi.fn();
    gameBus.on('SOCIAL_MECHANIC_ACTIVATED', spy);

    system.activateMechanic('player1', 'herd_rodeo', 10, 20);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0][0].mechanicId).toBe('herd_rodeo');
    expect(spy.mock.calls[0][0].x).toBe(10);
    expect(spy.mock.calls[0][0].z).toBe(20);
    expect(spy.mock.calls[0][0].range).toBe(30);
    expect(spy.mock.calls[0][0].durationSeconds).toBe(12);
  });

  it('clears all player state on teardown', () => {
    const visual = makeVisualAdapter();
    const audio = makeAudioAdapter();
    const network = makeNetworkAdapter();
    const system = new SocialMechanicsSystem(visual, audio, network);

    system.registerPlayer('player1');
    system.registerPlayer('player2');
    system.activateMechanic('player1', 'cursed_bait', 0, 0);
    expect(system.getDiagnostics().trackedPlayers).toBe(2);

    system.clearAll();
    expect(system.getDiagnostics().trackedPlayers).toBe(0);
    expect(system.getDiagnostics().activations).toBe(0);
    expect(system.getDiagnostics().rejections).toBe(0);
  });
});

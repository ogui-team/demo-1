// @vitest-environment happy-dom
//
// This file touches the DOM, so it needs a browser environment even though
// the suite default is `node`. The default is `node` because 441 of the 638
// test files never touch the DOM, and paying ~1.5 s of happy-dom setup per
// file for a browser nothing uses was the suite's single biggest cost:
// 995 of its 2,486 CPU-seconds were `environment`.
//
// The list of files that carry this marker is EMPIRICAL - it is the set that
// fails under `--environment node` - not a scan for the word "document": a
// file can reach the DOM through a helper (the frontier world builders make
// a canvas), and a scan for the word would get that wrong in both
// directions.

/**
 * MECH-001 — `/mount` works independently of the key event, and the key and
 * the console command SHARE one branch.
 *
 * THE BUG THIS LOCKS
 * ------------------
 * 'KeyZ' had zero matches in the tree, so the mount summon keybinding was
 * genuinely missing on the live path: the frontier runtime director was
 * constructed WITHOUT the mount system, its `bindMountSystem()` early-returned
 * on `!this.config.mountSystem`, and the Z handler — which lives inside
 * `MountSystem.bindInput`'s closure, where no other caller could reach it — was
 * never bound at all. Two things had to be true for a mount to ever appear: the
 * director receives the system, and the summon/dispatch branch is reachable
 * from somewhere other than that closure.
 *
 * So this file drives BOTH routes against the REAL `MountSystem`:
 *   - the keydown listener the system registers itself, and
 *   - the `/mount` console handler, through `createMountConsoleHandler`, with
 *     no keyboard event anywhere near it.
 *
 * The mounted flag is the SERVER's instance id, so the cases below set it by
 * driving the real `mount_state` listener rather than by writing the field —
 * the branch under test reads it, and a test that pokes the field instead is
 * asserting the wrong thing.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MountSystem } from '../../../client/src/2-systems/gameplay/systems/frontier/MountSystem';
import { createMountConsoleHandler } from '../../../client/src/4-runtime/diagnostics/debug/registerDeveloperConsoleCommands';

function inertConfig() {
  return {
    multiplayerClient: undefined,
    entityManager: undefined,
    entityRenderer: undefined,
    physicsSystem: undefined,
    prefabSystem: undefined,
    playerModelSystem: undefined,
    combatLock: undefined,
    updateLoop: undefined,
    isEnabled: () => false,
  } as never;
}

function realPorts(options: { isEnabled?: boolean; inCombat?: boolean } = {}) {
  const onUpdateCallbacks: Array<(dt: number) => void> = [];
  const registered = new Map<string, (event: never) => void>();

  const mp = {
    playerId: 'player-1',
    sendMountSummon: vi.fn(),
    sendMountDismiss: vi.fn(),
    sendMountGearEquip: vi.fn(),
    sendMountGearUnequip: vi.fn(),
    on: vi.fn((event: string, handler: (event: never) => void) => {
      registered.set(event, handler);
    }),
    off: vi.fn(),
  };

  return {
    ports: {
      multiplayerClient: mp,
      entityManager: { getEntity: vi.fn(() => null), createEntity: vi.fn(() => null), removeEntity: vi.fn() },
      entityRenderer: { getMeshForEntity: vi.fn(() => null), syncEntity: vi.fn() },
      physicsSystem: { setKinematic: vi.fn(), setPosition: vi.fn(), getPosition: vi.fn(() => null) },
      prefabSystem: { create: vi.fn(async () => null) },
      playerModelSystem: {
        getLocalPlayerEntity: vi.fn(() => null),
        getLocalPlayerPosition: vi.fn(() => ({ x: 0, y: 1, z: 0 })),
        getLocalPlayerRotation: vi.fn(() => 0),
      },
      combatLock: { isInCombat: vi.fn(() => options.inCombat === true) },
      updateLoop: {
        onUpdate: vi.fn((callback: (dt: number) => void) => {
          onUpdateCallbacks.push(callback);
          return vi.fn();
        }),
      },
      isEnabled: () => options.isEnabled !== false,
    } as never,
    mp,
    registered,
  };
}

/** Deliver a server snapshot the way `bindNetworkEvents` does. */
function markMounted(system: MountSystem, real: ReturnType<typeof realPorts>): void {
  const onState = real.registered.get('mount_state') as ((event: unknown) => void) | undefined;
  expect(typeof onState, 'mount_state listener never bound').toBe('function');
  onState?.({
    snapshot: {
      instanceId: 'mount-1',
      variantId: 'frontier-strider',
      position: { x: 0, y: 1, z: 0 },
      rotation: 0,
      stamina: 100,
      isGalloping: false,
      summonCooldownMs: 0,
    },
  });
}

describe('MECH-001 — the mount is reachable without a key event', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('binds the Z key through the director-supplied ports', () => {
    // The wiring half: phase 3 hands the system to the runtime director, and the
    // director's `bindMountSystem` calls `bindPorts` with the real client. The
    // keybinding exists only because that call happens at all.
    const system = new MountSystem(inertConfig());
    const real = realPorts();
    const windowAdd = vi.spyOn(window, 'addEventListener');
    const before = windowAdd.mock.calls.length;

    system.bindPorts(real.ports);

    const keydowns = windowAdd.mock.calls.slice(before).filter(([type]) => type === 'keydown');
    expect(keydowns).toHaveLength(1);

    (keydowns[0]?.[1] as ((event: Event) => void) | undefined)?.(new KeyboardEvent('keydown', { key: 'z' }) as never);
    expect(real.mp.sendMountSummon).toHaveBeenCalledTimes(1);
  });

  it('/mount summons with no key event anywhere near it', () => {
    const system = new MountSystem(inertConfig());
    const real = realPorts();
    system.bindPorts(real.ports);

    const handler = createMountConsoleHandler(system);
    const result = handler([]);

    expect(real.mp.sendMountSummon).toHaveBeenCalledTimes(1);
    expect(result).toContain('summoned');
  });

  it('/mount dismisses when the server says the player is mounted', () => {
    const system = new MountSystem(inertConfig());
    const real = realPorts();
    system.bindPorts(real.ports);
    markMounted(system, real);

    const result = createMountConsoleHandler(system)([]);

    expect(real.mp.sendMountDismiss).toHaveBeenCalledTimes(1);
    expect(real.mp.sendMountSummon).not.toHaveBeenCalled();
    expect(result).toContain('dismissed');
  });

  it('takes explicit verbs and refuses the impossible ones through the real guards', () => {
    const system = new MountSystem(inertConfig());
    const real = realPorts({ inCombat: true });
    system.bindPorts(real.ports);

    // In combat: the summon is refused BY THE SYSTEM, not by the console — the
    // console must not be a mount you can summon inside a fight.
    expect(createMountConsoleHandler(system)(['summon'])).toContain('refused');
    expect(real.mp.sendMountSummon).not.toHaveBeenCalled();

    // Dismiss with nothing mounted.
    expect(createMountConsoleHandler(system)(['dismiss'])).toContain('Nothing to dismiss');

    // A bad verb is a usage line, not a silent no-op.
    expect(createMountConsoleHandler(system)(['xyzzy'])).toContain('Usage: mount');
  });

  it('the key and the console command are one branch', () => {
    // Both routes must produce the SAME answer for the same state. If they ever
    // drift, one press can be answered twice — once as a summon and once as a
    // dismiss — which is the failure the shared `toggle()` was extracted for.
    //
    // The mounted flag is the SERVER's, so the server's messages are driven
    // between the halves: `mount_state` is the only thing that makes the state
    // "mounted", and `mount_dismissed` is the only thing that clears it. A test
    // that skipped either would be asserting against a state the live system
    // never enters.
    const system = new MountSystem(inertConfig());
    const real = realPorts();
    const windowAdd = vi.spyOn(window, 'addEventListener');
    system.bindPorts(real.ports);
    const keydowns = windowAdd.mock.calls.slice().filter(([type]) => type === 'keydown');
    const pressZ = keydowns[keydowns.length - 1]?.[1] as EventListener;
    const handler = createMountConsoleHandler(system);
    const onDismissed = real.registered.get('mount_dismissed') as ((event: unknown) => void) | undefined;
    expect(typeof onDismissed, 'mount_dismissed listener never bound').toBe('function');

    // Unmounted: the KEY summons.
    pressZ(new KeyboardEvent('keydown', { key: 'z' }) as never);
    expect(real.mp.sendMountSummon).toHaveBeenCalledTimes(1);

    // Mounted by the server: the KEY dismisses, and the CONSOLE agrees.
    markMounted(system, real);
    pressZ(new KeyboardEvent('keydown', { key: 'z' }) as never);
    expect(real.mp.sendMountDismiss).toHaveBeenCalledTimes(1);
    expect(real.mp.sendMountSummon).toHaveBeenCalledTimes(1);

    // The dismissal broadcast clears the flag, and now the CONSOLE summons —
    // the same answer the key gave at the start of this case.
    onDismissed?.({ playerId: 'player-1' });
    expect(handler([])).toContain('summoned');
    expect(real.mp.sendMountSummon).toHaveBeenCalledTimes(2);
  });

  it('reports honestly when no mount system is bound', () => {
    // Every non-frontier mode. A command that threw here would take the whole
    // console registration down with it.
    const result = createMountConsoleHandler(null)([]);
    expect(result).toContain('not bound');
  });

  it('reports disabled outside the frontier', () => {
    // `isEnabled` is the mode gate. A `/mount` in the editor must say so
    // rather than sending a summon into a world with no mount service.
    const system = new MountSystem(inertConfig());
    const real = realPorts({ isEnabled: false });
    system.bindPorts(real.ports);

    expect(createMountConsoleHandler(system)([])).toContain('disabled');
    expect(real.mp.sendMountSummon).not.toHaveBeenCalled();
  });
});

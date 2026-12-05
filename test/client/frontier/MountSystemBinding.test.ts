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
 * The mount system's Z key is BOUND once its ports exist.
 *
 * THE BUG THIS LOCKS
 * ------------------
 * `MountSystem` was constructed inert in phase 3 with `isEnabled: () => false`
 * and every port undefined, and the only thing that ever gave it real ports was
 * the runtime director's `bindMountSystem()` — which called `bindPorts`. And
 * `bindPorts` read:
 *
 *     if (this.systemContext) this.init(this.systemContext);
 *
 * …immediately after a `dispose()` that had run under the same condition.
 * Nothing ever called `init` or `setSystemContext` on the mount system: the
 * kernel system registry phase 3 registers it through does not call
 * `setSystemContext`, and the corridor manifest has no mount entry for
 * `CorridorOrchestrator`'s `candidate.init?.(context)` to reach. So the
 * condition was false forever, the real ports were stored and thrown away, and
 * the Z handler, the prediction loop, the stamina bar and the `mount_state`
 * listener were never bound.
 *
 * The symptom was total: pressing Z called nothing. No error, no warning — the
 * same "constructed is not wired" shape as the interaction pickup chain, on a
 * system that had been built and registered and looked finished.
 *
 * Each case drives the REAL production entry point (`bindPorts`, never `init`)
 * and asserts the binding it must perform, because the wiring IS the feature
 * here. The window is spied by DELTA — the environment carries ambient keydown
 * handlers, and a test that counts every listener it never registered is a test
 * that measures the room instead of the code.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MountSystem } from '../../../client/src/2-systems/gameplay/systems/frontier/MountSystem';

/** The inert config phase 3 builds the system with. */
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

/** Real ports, as the runtime director's `bindMountSystem` supplies them. */
function realPorts(isEnabled = true) {
  const onUpdateCallbacks: Array<(dt: number) => void> = [];
  const unsubscribes: Array<ReturnType<typeof vi.fn>> = [];
  const registered = new Map<string, (event: never) => void>();
  const removals: Array<{ event: string; handler: (event: never) => void }> = [];

  const mp = {
    sendMountSummon: vi.fn(),
    sendMountDismiss: vi.fn(),
    sendMountGearEquip: vi.fn(),
    sendMountGearUnequip: vi.fn(),
    on: vi.fn((event: string, handler: (event: never) => void) => {
      registered.set(event, handler);
    }),
    off: vi.fn((event: string, handler: (event: never) => void) => {
      removals.push({ event, handler });
    }),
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
      combatLock: { isInCombat: vi.fn(() => false) },
      updateLoop: {
        onUpdate: vi.fn((callback: (dt: number) => void) => {
          onUpdateCallbacks.push(callback);
          const unsubscribe = vi.fn();
          unsubscribes.push(unsubscribe);
          return unsubscribe;
        }),
      },
      isEnabled: () => isEnabled,
    },
    mp,
    onUpdateCallbacks,
    unsubscribes,
    removals,
  };
}

describe('MountSystem binds its ports without waiting for a context', () => {
  let windowAdd: ReturnType<typeof vi.spyOn>;
  let windowRemove: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.restoreAllMocks();
    windowAdd = vi.spyOn(window, 'addEventListener');
    windowRemove = vi.spyOn(window, 'removeEventListener');
  });

  /**
   * Bind and return the keydown handler THIS system registered.
   *
   * Delta-measured on purpose: ambient handlers exist in this environment, and
   * the first assertion is that `bindPorts` added exactly one.
   */
  function bind(system: MountSystem, ports: unknown): EventListener {
    const before = windowAdd.mock.calls.length;
    system.bindPorts({ ...(ports as Record<string, unknown>) } as never);
    const added = windowAdd.mock.calls.slice(before).filter(([type]: unknown[]) => type === 'keydown');
    expect(added, 'bindPorts registered no keydown listener — Z does nothing').toHaveLength(1);
    return added[0]?.[1] as EventListener;
  }

  it('binds the Z key when bindPorts runs with no system context', () => {
    // THE regression, in one case: the production path never calls `init`, so a
    // `bindPorts` that still gates on a context registers nothing at all.
    bind(new MountSystem(inertConfig()), realPorts().ports);
  });

  it('binds the prediction loop, the network events and the Z key together', () => {
    // One `bindAll`, because two paths that each bind half a system is how the
    // other half goes missing quietly.
    const system = new MountSystem(inertConfig());
    const real = realPorts();

    bind(system, real.ports);

    expect(real.ports.updateLoop.onUpdate).toHaveBeenCalledTimes(1);
    expect(real.onUpdateCallbacks).toHaveLength(1);
    expect(real.mp.on.mock.calls.map(([event]) => event)).toEqual(
      expect.arrayContaining(['mount_state', 'mount_error']),
    );
  });

  it('summons on Z and dismisses on a second Z, through the bound listener', () => {
    // The end-to-end behaviour the player asked about. `state.entityId` is the
    // branch, and it only becomes non-null once a `mount_state` snapshot
    // arrives — so the dismiss half needs the snapshot fed through the bound
    // network listener, which proves the key and the network share one binding.
    const system = new MountSystem(inertConfig());
    const real = realPorts();
    const pressZ = bind(system, real.ports);

    pressZ(new KeyboardEvent('keydown', { key: 'z' }));
    expect(real.mp.sendMountSummon).toHaveBeenCalledTimes(1);
    expect(real.mp.sendMountDismiss).not.toHaveBeenCalled();

    // The server answers with an instance id, which is what flips the branch.
    const stateHandler = real.mp.on.mock.calls.find(([event]) => event === 'mount_state')?.[1] as (event: unknown) => void;
    expect(typeof stateHandler).toBe('function');
    stateHandler({
      snapshot: {
        instanceId: 'mount_1',
        variantId: 'horse',
        stamina: 100,
        isGalloping: false,
        position: { x: 0, y: 0, z: 0 },
        rotation: 0,
      },
    });

    pressZ(new KeyboardEvent('keydown', { key: 'z' }));
    expect(real.mp.sendMountDismiss).toHaveBeenCalledTimes(1);
  });

  it('does not answer Z while the system is disabled', () => {
    // `isEnabled` is the mode gate — the frontier director flips it with the
    // frontier's own `active` flag. A key that fires in the editor is a mount
    // spawning into a world with no mount service.
    const system = new MountSystem(inertConfig());
    const real = realPorts(false);
    const pressZ = bind(system, real.ports);

    pressZ(new KeyboardEvent('keydown', { key: 'z' }));

    expect(real.mp.sendMountSummon).not.toHaveBeenCalled();
  });

  it('dispose removes all three subscriptions by their own handles', () => {
    // The second half of the bug. `dispose` removed one subscription (the loop,
    // whose handle the Z listener had already overwritten) and faked the network
    // one with fresh arrows matching nothing, so every frontier re-entry left
    // another listener behind.
    const system = new MountSystem(inertConfig());
    const real = realPorts();
    const keyHandler = bind(system, real.ports);
    const stateHandler = real.mp.on.mock.calls.find(([event]) => event === 'mount_state')?.[1];

    system.dispose();

    expect(real.unsubscribes[0]).toHaveBeenCalledTimes(1);
    expect(windowRemove.mock.calls.some(([, handler]: unknown[]) => handler === keyHandler)).toBe(true);
    expect(real.removals).toEqual(
      expect.arrayContaining([
        { event: 'mount_state', handler: stateHandler },
        expect.objectContaining({ event: 'mount_error' }),
      ]),
    );
  });

  it('rebinding does not leave a second Z listener behind', () => {
    // Re-entering the frontier (or a mode toggle that calls `bindPorts` again)
    // must not stack listeners: two handlers for one key both read their own
    // view of `state.entityId`, so one press answers twice — once as a summon
    // and once as a dismiss.
    const system = new MountSystem(inertConfig());
    const first = realPorts();
    bind(system, first.ports);
    const beforeSecond = windowAdd.mock.calls.length;

    const second = realPorts();
    const secondHandler = bind(system, second.ports);

    // Exactly one more listener was added, and the first one was removed first.
    expect(windowAdd.mock.calls.length - beforeSecond).toBe(1);
    expect(windowRemove.mock.calls.filter(([type]: unknown[]) => type === 'keydown')).toHaveLength(1);
    expect(second.onUpdateCallbacks).toHaveLength(1);
    expect(typeof secondHandler).toBe('function');
  });

  it('still initialises from a corridor bootstrap that has a context', () => {
    // The ORIGINAL path. `init` must keep working for a bootstrap that does have
    // a system context, or this fix trades one dead path for another.
    const system = new MountSystem(inertConfig());
    const before = windowAdd.mock.calls.length;

    system.setSystemContext({} as never);

    expect(windowAdd.mock.calls.filter(([type]: unknown[]) => type === 'keydown').length).toBe(before + 1);
    expect(system.getCapabilities().usesSystemContext).toBe(true);

    system.dispose();
    expect(system.getCapabilities().usesSystemContext).toBe(false);
  });

  /**
   * THE MOUNTED FLAG IS CLEARED BY `MOUNT_DISMISSED`.
   *
   * `state.instanceId` is written in exactly one place — from a `MOUNT_STATE`
   * snapshot — and the server never sends a snapshot whose instanceId is null.
   * Dismissal is its own message, carrying no mount state at all, so unless
   * something listens for it the flag outlives the mount: Z keeps taking the
   * dismiss branch for the rest of the session, every later summon is answered
   * `no-mount`, and the stamina bar never hides.
   *
   * This drives the REAL dispatch path (`mp.on('mount_dismissed', …)` →
   * `handleMountDismissed`) rather than poking the field, because the listener
   * itself was the missing thing.
   */
  it('clears the mounted flag when the server reports a dismissal', () => {
    const system = new MountSystem(inertConfig());
    const real = realPorts();
    ;(real.mp as unknown as { playerId: string }).playerId = 'player-1';
    const pressZ = bind(system, real.ports);

    const onState = real.mp.on.mock.calls.find(([event]) => event === 'mount_state')?.[1];
    const onDismissed = real.mp.on.mock.calls.find(([event]) => event === 'mount_dismissed')?.[1];
    expect(typeof onState).toBe('function');
    // Without this listener the whole case is vacuous, so assert it exists first.
    expect(typeof onDismissed).toBe('function');

    // Mounted: the server's snapshot carries the instance id.
    (onState as (event: unknown) => void)({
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

    pressZ?.(new KeyboardEvent('keydown', { key: 'z' }));
    expect(real.mp.sendMountDismiss).toHaveBeenCalledTimes(1);
    expect(real.mp.sendMountSummon).not.toHaveBeenCalled();

    // Dismissed — a broadcast for THIS player.
    (onDismissed as (event: unknown) => void)({ playerId: 'player-1' });

    // The flag is gone, so the same key is now a summon again.
    real.mp.sendMountSummon.mockClear();
    pressZ?.(new KeyboardEvent('keydown', { key: 'z' }));
    expect(real.mp.sendMountSummon).toHaveBeenCalledTimes(1);
    expect(real.mp.sendMountDismiss).toHaveBeenCalledTimes(1);

    system.dispose();
  });

  it('ignores a dismissal broadcast for another player', () => {
    // The dismiss is broadcast to every client. Clearing someone else's flag
    // would leave the owner looking unmounted while the server still has them
    // riding, so the next press summons a second mount.
    const system = new MountSystem(inertConfig());
    const real = realPorts();
    ;(real.mp as unknown as { playerId: string }).playerId = 'player-1';
    const pressZ = bind(system, real.ports);

    const onState = real.mp.on.mock.calls.find(([event]) => event === 'mount_state')?.[1];
    const onDismissed = real.mp.on.mock.calls.find(([event]) => event === 'mount_dismissed')?.[1];

    (onState as (event: unknown) => void)({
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
    (onDismissed as (event: unknown) => void)({ playerId: 'someone-else' });

    // Still mounted: the local flag was never touched.
    real.mp.sendMountDismiss.mockClear();
    pressZ?.(new KeyboardEvent('keydown', { key: 'z' }));
    expect(real.mp.sendMountDismiss).toHaveBeenCalledTimes(1);
    expect(real.mp.sendMountSummon).not.toHaveBeenCalled();

    system.dispose();
  });
});

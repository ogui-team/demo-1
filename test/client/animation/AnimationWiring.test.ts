/**
 * THE WIRING: registered with the controller, and the controller is ticked by
 * the loop's `onUpdate` subscriber.
 *
 * ── WHY THIS SUITE EXISTS ─────────────────────────────────────────────────────
 *
 * "Constructed" is not "wired", and "wired" is not "ticked". A system that is
 * built and registered but never updated does nothing, and a system that is
 * updated by something that is never called does nothing either. Both look
 * identical from the outside: the code is all there, the feature is absent.
 *
 * This repository has paid for that shape more than once. The live boot path
 * had an `onUpdate` block that drove `engineController.update` DELETED, and
 * the systems registered with the controller — the ECS, the cull pass, the
 * network sync — did not run. The player could not walk. Nothing crashed.
 *
 * So the chain is asserted here, end to end, with the REAL controller:
 *
 *   the game loop's `onUpdate` subscriber
 *     → `engineController.update(dt)`
 *       → the auxiliary systems
 *         → the animation system
 *
 * The two source scans below are GUARDS, and a guard that scans has to prove
 * it matched: each asserts that the region it extracted is non-empty, so a
 * regex that silently matches nothing fails the test instead of passing it.
 */

import { describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { EngineController } from '../../../client/src/1-kernel/core/EngineController';
import { AnimationSystem } from '../../../client/src/2-systems/gameplay/systems/animation/AnimationSystem';
import { createManualSimulationClock } from '../../../client/src/2-systems/gameplay/systems/animation/AnimationClock';

const REPO_ROOT = path.resolve(__dirname, '../../..');

function readSource(relativePath: string): string {
  return fs.readFileSync(path.resolve(REPO_ROOT, relativePath), 'utf8');
}

/** A system that records the frames it was ticked on. */
function makeTickProbe(): { update: (dt: number) => void; ticks: number[] } {
  const ticks: number[] = [];
  return {
    ticks,
    update: (dt: number) => {
      ticks.push(dt);
    },
  };
}

describe('AnimationSystem — the wiring', () => {
  it('is registered with the controller and the controller ticks it', () => {
    const controller = new EngineController();
    const probe = makeTickProbe();

    controller.registerSystems({ auxiliarySystems: { animation: probe } });
    controller.update(0.016);
    controller.update(0.016);

    // The controller's auxiliary systems are updated in EVERY state, so the
    // animation system does not need the game to be in a particular mode to be
    // ticked.
    expect(probe.ticks.length).toBe(2);
    expect(probe.ticks[0]).toBe(0.016);
  });

  it('runs the real animation system through the real controller', () => {
    const controller = new EngineController();
    const clock = createManualSimulationClock();
    const system = new AnimationSystem({
      entities: { entitiesWithComponent: () => [] },
      objects: { objectFor: () => undefined },
      clock,
      clips: { clipsForObject: () => [] },
    });

    controller.registerSystems({ auxiliarySystems: { animation: system } });
    controller.update(0.016);

    // The feature flag is OFF by default, so the system did nothing — but it
    // RAN: the gated-frame counter is the proof that the controller called it.
    expect(system.getStats().gatedFrames).toBe(1);
  });

  it('the game loop\'s onUpdate subscriber drives the controller', () => {
    const source = readSource('client/src/4-runtime/runtime/foundation/EngineBootstrapCore.ts');

    // The region: the `onUpdate` subscriber that drives the controller.
    const match = source.match(/onUpdate\([\s\S]{0,800}?engineController\.update\([^)]*\)[\s\S]{0,200}?\}\s*\)\s*;/);

    // THE GUARD: a scan that matched nothing would pass every other
    // assertion in this test, so the emptiness of the region is asserted
    // FIRST and on its own.
    expect(match).not.toBeNull();
    expect(match![0].length).toBeGreaterThan(0);
    expect(match![0]).toContain('onUpdate(');
    expect(match![0]).toContain('engineController.update(');
  });

  it('the animation system is registered as a controller auxiliary system', () => {
    const source = readSource('client/src/4-runtime/runtime/bootstrapClientRuntime.ts');

    const match = source.match(/animation:\s*\{[\s\S]{0,240}?animationSystem[^}]*\}[^}]*\}/);

    // THE GUARD, as above.
    expect(match).not.toBeNull();
    expect(match![0].length).toBeGreaterThan(0);
    expect(match![0]).toContain('update:');
  });

  it('the gameplay phase creates the animation system and hands it over', () => {
    const source = readSource('client/src/4-runtime/runtime/bootstrap/phase3-gameplay.ts');

    const match = source.match(/animation:\s*animationSystem/);

    // THE GUARD, as above.
    expect(match).not.toBeNull();
    expect(match![0].length).toBeGreaterThan(0);
  });
});

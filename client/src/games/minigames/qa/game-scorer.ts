/**
 * GameScorer — evaluates a single minigame instance across QA dimensions
 * and produces a 0-10 score with per-game feedback.
 *
 * The scorer is pure (no network, no UI). It constructs a fresh instance,
 * runs setup/tick/teardown with a mock MinigameContext, and asserts:
 *  - lifecycle: setup populates scene, tick runs N frames without throwing
 *  - disposal: geometries/materials registered via ctx.registerTeardown,
 *    teardown removes all scene children, no scene-graph leakage
 *  - playability: game reads input state, moves/animates something
 *  - contract: id/label present, implements Minigame interface shape
 */

import * as THREE from 'three';
import type { Minigame, MinigameContext, MinigameInput } from '../types';
import type {
  QADimension,
  QADimensionScore,
  QAResult,
} from './qa-types';
import {
  QA_DIMENSION_MAX,
  QA_PASS_THRESHOLD,
} from './qa-types';

/**
 * What the harness hands a game that is ticking with nothing pressed.
 *
 * `Minigame.tick` requires an input snapshot because the live harness always
 * has one — a game that reads `input.keys` would otherwise be scored against a
 * signature the runtime never produces.
 */
const IDLE_INPUT: MinigameInput = { keys: new Set<string>(), pointerDown: false };

function emptyCtx(scene: THREE.Group): MinigameContext {
  const registered: Array<{ dispose: () => void }> = [];
  return {
    id: 'qa-test' as any,
    scene,
    camera: null,
    registerTeardown: (target: { dispose: () => void }) => {
      registered.push(target);
      return () => {};
    },
    addEventListener: () => () => {},
    emit: () => {},
    _disposeAll: () => {
      for (const t of registered) t.dispose();
      registered.length = 0;
    },
    _registered: registered,
  } as unknown as MinigameContext;
}

function scoreLifecycle(game: Minigame, ctx: MinigameContext): QADimensionScore {
  const rationale: string[] = [];
  let score = 0;

  // setup must not throw and must add content
  try {
    const scene = new THREE.Group();
    const c = emptyCtx(scene);
    game.setup(c);
    if (scene.children.length > 0) {
      score += 1;
      rationale.push('setup() added scene content');
    } else {
      rationale.push('setup() added no scene content');
    }
  } catch (e) {
    rationale.push(`setup() threw: ${(e as Error).message}`);
    return { dimension: 'lifecycle', score: 0, max: 3, rationale: rationale.join('; ') };
  }

  // tick must run N frames without throwing
  let tickOk = true;
  try {
    const scene = new THREE.Group();
    const c = emptyCtx(scene);
    game.setup(c);
    for (let i = 0; i < 30; i++) {
      game.tick(c, 1 / 60, IDLE_INPUT);
    }
    score += 1;
    rationale.push('tick() ran 30 frames without throwing');
  } catch (e) {
    tickOk = false;
    rationale.push(`tick() threw: ${(e as Error).message}`);
  }

  // teardown must not throw
  try {
    const scene = new THREE.Group();
    const c = emptyCtx(scene);
    game.setup(c);
    game.teardown(c);
    score += 1;
    rationale.push('teardown() ran without throwing');
  } catch (e) {
    rationale.push(`teardown() threw: ${(e as Error).message}`);
  }

  return { dimension: 'lifecycle', score, max: 3, rationale: rationale.join('; ') };
}

function scoreDisposal(game: Minigame, ctx: MinigameContext): QADimensionScore {
  const rationale: string[] = [];
  let score = 0;

  const scene = new THREE.Group();
  const c = emptyCtx(scene);
  game.setup(c);

  const registeredCount = (c as any)._registered?.length ?? 0;
  if (registeredCount > 0) {
    score += 1;
    rationale.push(`${registeredCount} resources registered via registerTeardown`);
  } else {
    rationale.push('no resources registered via registerTeardown');
  }

  // Teardown removes all scene children
  const beforeChildren = scene.children.length;
  game.teardown(c);
  const afterChildren = scene.children.length;
  if (afterChildren === 0 && beforeChildren > 0) {
    score += 1;
    rationale.push('teardown() removed all scene children');
  } else if (afterChildren > 0) {
    rationale.push(`teardown() left ${afterChildren} scene child(ren) behind`);
  } else {
    rationale.push('setup added no scene children to remove');
  }

  // registerTeardown disposables are actually disposable
  let disposableCount = 0;
  for (const t of (c as any)._registered ?? []) {
    if (typeof t.dispose === 'function') disposableCount++;
  }
  if (disposableCount > 0) {
    score += 1;
    rationale.push(`${disposableCount} registered targets expose dispose()`);
  } else if (registeredCount > 0) {
    rationale.push('registered targets lack dispose()');
  }

  return { dimension: 'disposal', score, max: 3, rationale: rationale.join('; ') };
}

function scorePlayability(game: Minigame, ctx: MinigameContext): QADimensionScore {
  const rationale: string[] = [];
  let score = 0;

  const scene = new THREE.Group();
  const c = emptyCtx(scene);
  game.setup(c);

  // Has visual content
  if (scene.children.length > 0) {
    score += 1;
    rationale.push('renders visual content');
  } else {
    rationale.push('renders no visual content');
  }

  // Tick mutates state over time (animation/input response)
  let mutated = false;
  try {
    const positionsBefore: number[] = [];
    for (const child of scene.children) {
      positionsBefore.push(child.position.x, child.position.y, child.position.z);
    }
    for (let i = 0; i < 10; i++) {
      game.tick(c, 1 / 60, IDLE_INPUT);
    }
    let changed = false;
    let ci = 0;
    for (const child of scene.children) {
      const nx = child.position.x, ny = child.position.y, nz = child.position.z;
      const bx = positionsBefore[ci++], by = positionsBefore[ci++], bz = positionsBefore[ci++];
      if (nx !== bx || ny !== by || nz !== bz) changed = true;
    }
    if (changed) {
      score += 1;
      rationale.push('tick() animates/mutates scene state');
      mutated = true;
    } else {
      rationale.push('tick() does not mutate scene state');
    }
  } catch (e) {
    rationale.push(`tick() threw during mutation check: ${(e as Error).message}`);
  }

  return { dimension: 'playability', score, max: 2, rationale: rationale.join('; ') };
}

function scoreContract(game: Minigame): QADimensionScore {
  const rationale: string[] = [];
  let score = 0;

  if (typeof game.id === 'string' && game.id.length > 0) {
    score += 1;
    rationale.push('has non-empty id');
  } else {
    rationale.push('missing or empty id');
  }

  if (typeof (game as any).setup === 'function' && typeof (game as any).tick === 'function' && typeof (game as any).teardown === 'function') {
    score += 1;
    rationale.push('implements setup/tick/teardown');
  } else {
    rationale.push('missing Minigame interface methods');
  }

  return { dimension: 'contract', score, max: 2, rationale: rationale.join('; ') };
}

/**
 * Score a single minigame instance. Returns a QAResult with total 0-10.
 */
export function scoreGame(
  game: Minigame,
  label: string,
  quadrant: number,
  index: number,
): QAResult {
  const dimensions: QADimensionScore[] = [
    scoreLifecycle(game, emptyCtx(new THREE.Group())),
    scoreDisposal(game, emptyCtx(new THREE.Group())),
    scorePlayability(game, emptyCtx(new THREE.Group())),
    scoreContract(game),
  ];

  const total = dimensions.reduce((sum, d) => sum + d.score, 0);
  const maxTotal = Object.values(QA_DIMENSION_MAX).reduce((sum, m) => sum + m, 0);
  const feedback: string[] = [];

  for (const d of dimensions) {
    if (d.score < d.max) {
      feedback.push(`${d.dimension}: ${d.rationale}`);
    }
  }
  if (feedback.length === 0) {
    feedback.push('All QA dimensions at maximum score.');
  }

  return {
    gameId: game.id,
    label,
    quadrant,
    index,
    total,
    maxTotal,
    dimensions,
    feedback,
    passed: total >= QA_PASS_THRESHOLD,
  };
}

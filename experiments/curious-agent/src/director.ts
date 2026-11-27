/**
 * THE DIRECTOR — the high-level, asynchronous will.
 *
 * The Director inspects a WorldSnapshot and issues an IntentHorizon covering a
 * few seconds. It is the only slow thing in the loop, so it is async and the
 * Executor never waits on it: while the Director thinks, the previous horizon
 * keeps burning; if it stalls past its budget, the runner substitutes a
 * stabilize horizon (see executor.stabilizeHorizon).
 *
 * Two Directors ship:
 *   - ScriptedDirector: deterministic curiosity rotation. The default, so the
 *     harness runs green with no API key and a run is reproducible.
 *   - LlmDirector: the real "AI in the engine". It renders the warehouse text,
 *     asks a completion model for a JSON IntentHorizon, and parses it. This is
 *     the seam where a model is swapped in; the Executor and Logos do not change.
 */

import type { IntentHorizon, Theorem, WorldSnapshot } from './types';
import type { PhaseId } from './phases';
import { formatWorldAsText } from './describeWorld';

export interface DirectorMemory {
  epoch: number;
  phase: PhaseId;
  codex: readonly Theorem[];
}

export interface Director {
  nextHorizon(snapshot: WorldSnapshot, memory: DirectorMemory): Promise<IntentHorizon>;
}

/** The completion seam. An LLM client implements this; the harness does not care how. */
export interface LlmClient {
  complete(systemPrompt: string, userPrompt: string): Promise<string>;
}

/**
 * Deterministic rotation. Each phase has a small list of curiosities; the epoch
 * and a per-call counter pick one, so runs differ across generations but are
 * otherwise reproducible. This is the "boredom" made explicit and cheap.
 */
export class ScriptedDirector implements Director {
  private call = 0;

  constructor(private readonly seed = 1) {}

  async nextHorizon(snapshot: WorldSnapshot, memory: DirectorMemory): Promise<IntentHorizon> {
    this.call += 1;
    const pick = (this.seed + memory.epoch * 7 + this.call) % 3;
    const near = nearestObject(snapshot);

    switch (memory.phase) {
      case 'cartography':
        return this.cartography(pick, near);
      case 'boundary-stress':
        return this.boundaryStress(pick);
      case 'testament':
        return this.testament();
    }
  }

  private cartography(pick: number, near: string): IntentHorizon {
    const objectives = [
      `walk a sweep line to map reachability (nearest object: ${near})`,
      'jump in place to measure apex and landing',
      'look a full circle to catalogue interactive entities',
    ];
    return {
      objective: objectives[pick] ?? objectives[0]!,
      durationMs: 3000,
      subroutines: [
        { input: { move: { x: 0, z: 1 }, durationMs: 1500 }, until: { kind: 'timeout' } },
        { input: { buttons: ['jump'], durationMs: 400 }, until: { kind: 'timeout' } },
        { input: { move: { x: 0, z: 1 }, durationMs: 1100 }, until: { kind: 'timeout' } },
      ],
    };
  }

  private boundaryStress(pick: number): IntentHorizon {
    if (pick === 0) {
      return {
        objective: 'walk the +X boundary to probe for floating-origin tears',
        durationMs: 4000,
        subroutines: [
          { input: { move: { x: 1, z: 0 }, durationMs: 4000 }, until: { kind: 'timeout' } },
        ],
      };
    }
    if (pick === 1) {
      return {
        objective: 'spam interact during a state transition to expose an interaction race',
        durationMs: 3000,
        subroutines: [
          { input: { buttons: ['interact'], durationMs: 3000 }, until: { kind: 'timeout' } },
        ],
      };
    }
    return {
      objective: 'sprint-jump a seam to test step-height and collision leaks',
      durationMs: 3500,
      subroutines: [
        { input: { move: { x: 0, z: 1 }, buttons: ['jump'], durationMs: 3500 }, until: { kind: 'timeout' } },
      ],
    };
  }

  private testament(): IntentHorizon {
    return {
      objective: 'freeze exploration; hold ground while the census is written',
      durationMs: 2000,
      subroutines: [{ input: { durationMs: 2000 }, until: { kind: 'timeout' } }],
    };
  }
}

/**
 * The real Director. Renders the warehouse and asks the model for a JSON
 * IntentHorizon. Kept deliberately small: the prompt is the contract, and the
 * parser is strict so a malformed horizon becomes a stabilize incident rather
 * than a crash.
 */
export class LlmDirector implements Director {
  constructor(
    private readonly client: LlmClient,
    private readonly systemPrompt: string = DEFAULT_SYSTEM_PROMPT,
  ) {}

  async nextHorizon(snapshot: WorldSnapshot, memory: DirectorMemory): Promise<IntentHorizon> {
    const user = [
      formatWorldAsText(snapshot),
      '',
      `## PHASE ${memory.phase} · EPOCH ${memory.epoch}`,
      `## CODEX (${memory.codex.length} theorems)`,
      ...memory.codex
        .slice()
        .sort((a, b) => a.confidenceScore - b.confidenceScore)
        .slice(0, 5)
        .map((t) => `- [${t.status} ${t.confidenceScore.toFixed(2)}] ${t.claim}`),
      '',
      'Return ONLY a JSON IntentHorizon: {objective, durationMs, subroutines:[{input:{move,buttons,durationMs},until:{kind:"timeout"|"distanceTo",...}}]}.',
    ].join('\n');

    const raw = await this.client.complete(this.systemPrompt, user);
    return parseHorizon(raw);
  }
}

export const DEFAULT_SYSTEM_PROMPT = [
  'You are a Generational Invariant Probe inside a 3D engine. You are curious and get bored easily.',
  'You have no mission and nothing keeps score. You act only through a body (walk, jump, crouch, interact, grab, throw).',
  'Every belief must be falsifiable. Prefer probes that could prove you wrong. Treat your inherited Codex as untrusted.',
  'Issue one IntentHorizon at a time, a few seconds long, as strict JSON.',
].join(' ');

/** Strict parse: anything unparseable throws, and the runner converts that to a stabilize incident. */
export function parseHorizon(raw: string): IntentHorizon {
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('no JSON object in director response');
  const parsed = JSON.parse(raw.slice(start, end + 1)) as Partial<IntentHorizon>;
  if (typeof parsed.objective !== 'string' || !Array.isArray(parsed.subroutines)) {
    throw new Error('horizon missing objective/subroutines');
  }
  return {
    objective: parsed.objective,
    durationMs: typeof parsed.durationMs === 'number' ? parsed.durationMs : 3000,
    subroutines: parsed.subroutines,
    ...(parsed.hypothesis ? { hypothesis: parsed.hypothesis } : {}),
  };
}

function nearestObject(snapshot: WorldSnapshot): string {
  let best = 'none';
  let bestD = Infinity;
  for (const o of snapshot.objects) {
    const dx = o.position.x - snapshot.player.position.x;
    const dy = o.position.y - snapshot.player.position.y;
    const dz = o.position.z - snapshot.player.position.z;
    const d = dx * dx + dy * dy + dz * dz;
    if (d < bestD) {
      bestD = d;
      best = o.name;
    }
  }
  return best;
}
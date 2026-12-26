/**
 * CONFIG — how the harness chooses its Director, and how "the latest model"
 * becomes a one-line change instead of a code change.
 *
 * Two sources, deliberately split by secrecy:
 *   - NON-SECRET (model, base URL, mode, seed) → URL params, so a run is
 *     reproducible and shareable: `?agent=curious&director=llm&model=...&base=...`.
 *   - SECRET (API key) → localStorage, injected by the runner from an env var.
 *     Never the URL (URLs are logged, shared, and end up in the ignite report),
 *     never the bundle (the agent is a static IIFE anyone can read).
 *
 * The default is `scripted`: deterministic, key-free, green. A run only talks to
 * a model when `director=llm` (or `director=speculative`) AND a key AND a model
 * AND a base are all present; any missing piece degrades to ScriptedDirector
 * with a warning, never a crash.
 */

import { LlmDirector, ScriptedDirector, type Director } from './director';
import { OpenAiCompatibleClient } from './llmClient';
import { SpeculativeDirector } from './speculative';
import type { SurpriseRecord, SurpriseSink } from './artifacts';

export type DirectorMode = 'scripted' | 'llm' | 'speculative';

export interface DirectorConfig {
  mode: DirectorMode;
  /** Replicate label / ScriptedDirector rotation seed. */
  seed: number;
  model?: string;
  baseUrl?: string;
  apiKey?: string;
  timeoutMs?: number;
}

/** The localStorage key the runner injects the API key under. Keep in sync with ignite.mjs. */
export const LLM_STORAGE_KEY = 'curious-agent:llm:key';

type StorageLike = Pick<Storage, 'getItem'>;

/**
 * Resolve the Director configuration from URL params + storage.
 * Pure with respect to the engine; safe to call at any time.
 */
export function readDirectorConfig(
  search: URLSearchParams,
  storage: StorageLike | null = null,
): DirectorConfig {
  const modeRaw = search.get('director');
  const mode: DirectorMode = modeRaw === 'llm' || modeRaw === 'speculative' ? modeRaw : 'scripted';

  const seedRaw = search.get('seed');
  const seed = seedRaw !== null && Number.isFinite(Number(seedRaw)) ? Number(seedRaw) : 1;

  const model = nonEmpty(search.get('model'));
  const baseUrl = nonEmpty(search.get('base'));
  const apiKey = nonEmpty(storage?.getItem(LLM_STORAGE_KEY) ?? null);

  return {
    mode,
    seed,
    ...(model !== null ? { model } : {}),
    ...(baseUrl !== null ? { baseUrl } : {}),
    ...(apiKey !== null ? { apiKey } : {}),
  };
}

/**
 * Build a Director from the config. Returns ScriptedDirector (never throws) when
 * the LLM path is not fully configured, so a partial config can never wedge a run.
 */
export function directorFromConfig(config: DirectorConfig, surpriseSink?: SurpriseSink): Director {
  if (config.mode === 'scripted') {
    return new ScriptedDirector(config.seed);
  }

  const missing: string[] = [];
  if (!config.apiKey) missing.push('apiKey');
  if (!config.model) missing.push('model');
  if (!config.baseUrl) missing.push('baseUrl');

  if (missing.length > 0) {
    console.warn(
      `[curious-agent] director=${config.mode} requested but missing ${missing.join(', ')} — ` +
        'falling back to ScriptedDirector.',
    );
    return new ScriptedDirector(config.seed);
  }

  const client = new OpenAiCompatibleClient({
    baseUrl: config.baseUrl as string,
    model: config.model as string,
    apiKey: config.apiKey as string,
    ...(config.timeoutMs !== undefined ? { timeoutMs: config.timeoutMs } : {}),
  });

  if (config.mode === 'speculative') {
    return new SpeculativeDirector(client, {
      portfolioSize: 3,
      ...(surpriseSink === undefined
        ? {}
        : { onSurprise: (record: SurpriseRecord) => surpriseSink.writeSurprise(record) }),
    });
  }

  return new LlmDirector(client);
}

function nonEmpty(value: string | null): string | null {
  if (value === null) return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}
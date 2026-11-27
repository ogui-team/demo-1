# Plan — Wire a swappable LLM "Director" into the curious-agent harness

## Goal
Make the engine (via `experiments/curious-agent/`) drive the latest AI model
(e.g. ernie 5.5 flash now, anything later) as the agent's "will", with the model
swap being a **config change, not a code change**. The engine stays the harness;
the existing `LlmClient` seam is finally implemented and wired.

## What already exists (do NOT rebuild)
- `experiments/curious-agent/` is a complete generational probe:
  `describeWorld` (perception via `window.__Engine`) → `Director` (async) →
  `Executor` (60 Hz synthetic input through the real `InputRouter`) → telemetry
  ring + census → epoch/Testament cycle (`runner.ts`).
- `director.ts:33` defines `LlmClient { complete(system, user): Promise<string> }`
  and `LlmDirector` (renders warehouse text, strict-parses a JSON `IntentHorizon`).
- `index.ts:39` hardcodes `ScriptedDirector`; `LlmDirector` is never constructed.
- Strict tsconfig: `strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`.
- Gate: `node experiments/curious-agent/verify.mjs` (typecheck src/** + compile
  pure core + smoke). `ignite.mjs` bundles `src/index.ts` → `dist/agent.js` and
  injects it into a live headless engine.

## Decisions (confirmed with user)
1. Transport: **OpenAI-compatible** `POST {baseUrl}/chat/completions`
   (`{model, messages:[{role,content}]}`). Works with OpenAI, OpenRouter, Baidu
   ERNIE's OpenAI-compatible endpoint, local models.
2. Config: **URL params + env key**.
   - `?director=llm&model=<id>&base=<url>` (URL params, non-secret).
   - API key from env `CURIOUS_LLM_API_KEY` (fallback `OPENAI_API_KEY`), injected
     into `localStorage` by `ignite.mjs` before the agent runs — never in URL,
     never in the bundle.
   - No key / `director` unset → `ScriptedDirector` (green, deterministic).

## Changes

### 1. New file `src/llmClient.ts`
- `export class OpenAiCompatibleClient implements LlmClient`
  - ctor `{ baseUrl, model, apiKey, timeoutMs?, signal? }`.
  - `complete(system, user)`: `fetch` `${baseUrl}/chat/completions` (strip
    trailing `/`), `Authorization: Bearer`, body `{ model, messages, temperature }`,
    `AbortController` timeout (default 20 s). Returns `choices[0].message.content`.
  - Throws on non-2xx / empty content / abort — the runner already converts a
    throw into a `stabilizeHorizon()` + "Director error" log (`runner.ts:163`).
- No DOM types beyond `fetch`/`AbortController` (already in lib DOM).

### 2. New file `src/config.ts`
- `export interface DirectorConfig { mode:'scripted'|'llm'; model?; baseUrl?; apiKey?; timeoutMs? }`
- `readDirectorConfig(search: URLSearchParams, storage?: Pick<Storage,'getItem'>): DirectorConfig`
  - `mode = search.get('director') === 'llm' ? 'llm' : 'scripted'`.
  - `model`/`base` from search; `apiKey` from `localStorage['curious-agent:llm:key']`.
  - `exactOptionalPropertyTypes`-safe (omit, don't set `undefined`).
- `export function directorFromConfig(cfg): Director` — returns `LlmDirector`
  only when `mode==='llm' && apiKey && model && baseUrl`; otherwise logs once and
  returns `ScriptedDirector` (never crash on partial config).

### 3. Edit `src/index.ts`
- `bootstrap()` gains optional `directorConfig?: DirectorConfig`; when absent, build
  it from `readDirectorConfig(new URLSearchParams(location.search), localStorage)`.
- Replace the hardcoded `new ScriptedDirector(1)` with `directorFromConfig(cfg)`.
- `autoStart()` reads `epochMs`/`reload` as today and passes the config through.
- Keep `?agent=curious` gate unchanged.

### 4. Edit `ignite.mjs`
- New flags: `--director=llm|scripted` (default scripted), `--model=`, `--base=`.
- Before `addScriptTag`, if llm: read key from `process.env.CURIOUS_LLM_API_KEY`
  (or `OPENAI_API_KEY`); `page.addInitScript`/evaluate to set
  `localStorage['curious-agent:llm:key']`; append `&director=llm&model=..&base=..`
  to the URL. If no key → warn, stay scripted.
- Report the resolved director/model in the JSON report.

### 5. Docs
- `README.md`: document `?director=llm&model=...`, the env key, and that swapping
  the "latest model" is editing `model=` (or an ignite flag). Note secret handling.
- No root `package.json` change required (invoke via `node experiments/.../ignite.mjs`).

## Verification (AGENTS §6 — evidence, not claims)
1. `node experiments/curious-agent/verify.mjs` → PASS (strict typecheck of new
   files + pure-core smoke). This is the primary gate that can fail in CI.
2. Live LLM smoke (manual, needs a key):
   `CURIOUS_LLM_API_KEY=... node experiments/curious-agent/ignite.mjs --director=llm --model=ernie-5.5-flash --base=<openai-compat-url>`
   → expect ≥1 Testament, `moved > 0.25m`, and console shows the LlmDirector path
   (no "Cognitive Latency Incident" storms).
3. Fallback proof: run ignite with `--director=llm` but **no key** → agent still
   boots on `ScriptedDirector`, testaments still written (graceful degradation).
4. Model-swap proof: change only `--model=` → new run uses the new model with no
   code edit.

## Guardrails / traps
- Secret never in URL or bundle: key only via env → localStorage injection.
- `exactOptionalPropertyTypes`: build config objects by omission, not `undefined`.
- A malformed/empty model reply must throw → stabilize, never wedge the body.
- Keep the `?agent=curious` opt-in; normal boots and the vitest suite are untouched
  (experiment lives outside `client/src`, so `validate:architecture` never sees it).
- Do not touch shared/lead-owned files; all edits are inside `experiments/curious-agent/`.
# curious-agent — a Generational Invariant Probe

Not a conversational pet. Not a vibe-coded simulation. An empirical agent that
lives **inside** the engine, has no mission, gets bored, and is killed on purpose
every epoch — carrying only what it *proved* across the threshold.

It is the QA complement to `AGENTS.md`: the doctrine is a set of rules about how
code fails silently; the agent is a body that goes looking for those failures and
writes down what it finds.

## The three pillars

| | | In code |
|---|---|---|
| **Logos** | every belief is an executable hypothesis with a falsification criterion | `src/logos.ts` — `Theorem`, `deltaSatisfied`, `TheoremStore` |
| **Ethos** | sees only the facade projection, acts only through synthetic input, distrusts inherited memory | `src/describeWorld.ts`, `src/executor.ts` |
| **Mythos** | dies every P-cycle; the Codex and the Defect Census cross the threshold | `src/runner.ts`, `src/artifacts.ts` |

## The loop

```
perceive (describeWorld → WorldSnapshot, warehouse text)
  → Director (async, slow, LLM or scripted) issues an IntentHorizon (~seconds)
    → Executor (sync, 60 Hz) burns it into synthetic InputRouter events
      → telemetry ring (10 Hz) + census scan → DefectRecord[]
  → epoch clock expires → Testament (codex.json, defect_census.json, chronicle.md)
    → memory.save → reload intent → next generation runs the Inquisition
```

The **world never stops.** The Director is off the tick path; if it stalls past
its budget the body holds ground and logs a *Cognitive Latency Incident* rather
than freezing (a frozen body is an input-drop false positive).

## Layout

```
experiments/curious-agent/
  src/
    types.ts         the Logos/Ethos/Mythos contract (IntentHorizon, Theorem, …)
    describeWorld.ts WorldReader + the warehouse text projection (facade seam)
    executor.ts      60 Hz kernel, synthetic DOM sink, telemetry ring, stabilize
    logos.ts         TheoremStore, Inquisition order, deltaSatisfied (pure)
    director.ts      Director seam: ScriptedDirector (default) + LlmDirector
    phases.ts        cartography → boundary-stress → testament (pure)
    artifacts.ts     sinks, cross-epoch MemoryStore, detectDefects (pure)
    runner.ts        the epoch cycle
    index.ts         ignition (?agent=curious), engineTickSource
    smoke.ts         node smoke test for the pure core
  verify.mjs         typecheck + compile + smoke (the gate that can fail)
```

Lives **outside** `client/src`, so `npm run validate:architecture` never sees it
and no layer is widened. It talks to the engine only through the public facade
(`window.__Engine`) and the DOM input path — the same boundary `sandbox-test/`
guards for the SDK.

## Run the gate

```bash
node experiments/curious-agent/verify.mjs
```

Green means: strict typecheck clean, pure core compiled, Logos smoke passing
(Inquisition picks the weakest theorem; a falsified verdict lowers confidence;
`deltaSatisfied` can return false; the phase clock moves; the census flags real
crossings and stays silent on a clean ring).

## Ignite Epoch I (in-browser)

The live loop needs the real engine (WebGL), so it runs in the page:

1. Start the engine as usual (`npm run dev`).
2. Open it with `?agent=curious` (e.g. `http://localhost:8080/?agent=curious`).
3. The runner wakes, reads `window.__Engine`, and starts issuing intents.
4. Read `window.__curiousAgentRecords` (or the console) for each generation's
   Testament.

Point it at `aurelia_frontier` for the torture test: the 256 m floating-origin
boundary, the interaction-race doors, the terrain seams — the §3/§4b bugs a
polite test suite never imagines.

## What is real vs. staged

- **Real now:** the type surface, perception projection, 60 Hz executor + DOM
  synthetic sink, Logos falsification core, phase clock, census scanner, epoch
  runner, memory + artifact sinks, and the node gate.
- **Seam, not stub:** `LlmDirector` is the swap-in point for a real model. The
  default `ScriptedDirector` is deterministic so the harness runs green with no
  API key. The Executor and Logos do not change when a model is added.
- **Verify before claiming (AGENTS §6):** the node gate proves the pure core; the
  browser run is the only thing that proves the loop drives the live engine.
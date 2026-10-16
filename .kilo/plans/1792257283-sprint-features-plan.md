# Feature Track Plan — Content, Systems & "Magic" Mechanics

**Repo:** `C:\Projekte\demo`
**Goal:** Implement the non-bugfix playtest content (Silkroad caravan, projectile archetypes, 70s horror skills, social/meme mechanics) interleaved with/in-between the M1–M8 bugfix milestones, across the same 10 clean domain branches.
**Status:** Proposed — review before `plan_exit`.
**Companion plan:** `.kilo/plans/1792257283-sprint-m1m8-plan.md` (bugfix M1–M8)

---

## Context

- The 10 domain branches (b1–b10) from the bugfix plan are used here too — each picks up feature slices matching its domain. No new branches needed unless you want dedicated feature branches.
- Feature track is **interleaved** with bugfix track: a feature milestone can start once its preceding bugfix milestone gate passes and file-sets are disjoint.
- Layer order `0-foundation < 1-kernel < 2-systems < 3-network < 4-runtime` still enforced; `npm run validate:architecture` gates everything.
- The projectile system touches Domain 4 (combat) heavily and references Domain 1 (networking for prediction) and Domain 10 (object pooling / perf).

## Feature milestones (F1–F4)

| Milestone | Theme | Domains | After bugfix gate |
|-----------|-------|---------|-------------------|
| F1 | Projectile archetype system (core tech) | 4 (Combat), 1 (Networking), 10 (Platform) | After M1 gate |
| F2 | Silkroad caravan system | 1 (Networking), 2 (WorldEngine), 6 (ContentQuest) | After M2 gate |
| F3 | 70s Tropical Horror skills + post-processing | 8 (VisualsMesh), 9 (AudioCore) | After M3 gate |
| F4 | Social / meme mechanics | 5 (InterfaceUX), 6 (ContentQuest), 9 (AudioCore) | After M4 gate |
| F5 | Persistent chat & LFG system (Block 8) | 5 (InterfaceUX), 1 (Networking) | After M5 gate |

### F1 — Projectile archetype system (core tech)

**Owner:** b4 (GameplayCombat), with b1 (Networking) for prediction and b10 (EnginePlatform) for object pooling.

Tasks:
- Define `ProjectileBlueprint` TypeScript interface: `speed`, `lifetime`, `trajectory` ('linear'|'ballistic'|'homing'|'sine'), `inFlightTrigger`, `onImpact` (damage, statusTag, recursive `spawnOnHit` blueprint).
- Trajectory math: hitscan raycast, linear kinematic, ballistic (gravity), homing (Quaternion.slerp with max turn rate), parametric (sine/spiral/bezier).
- Collision lifecycles: point-impact, piercing (hitsLeft counter), ricochet (reflect about normal), sticky (anchor as child), cluster (sub-projectiles on detonation).
- Functional types: field deployer (persistent trigger volume), vortex/gravity well, translocator (teleport on impact), tether (distance constraint), continuous beam (per-frame raycast sweep).
- Technical nightmares fixed:
  - Tunneling: swept-sphere / forward raycast from `pos` to `pos + velocity*dt` each frame.
  - GC death: fixed object pool (pre-allocate ~200 projectiles, `active` flag, recycle on expiry — no `new`/`delete` in loop).
  - Latency: client-side prediction — cosmetic dummy projectile immediately, authoritative server flight, damage event on hit.
- Launch patterns: twin/parallel, cone/fächer, salve/burst (sequential timer), ring/nova 360°.
- In-flight triggers: apex airburst (velocityY <= 0), stage-2 booster (timed mutation), carpet bomber (periodic drop).
- On-hit cascades: forking (split at ±30°), chain (retarget nearest within radius), pop-up bouncer (vertical impulse then detonate).

**Gate:** type-check + validate:doctrine (catch-all-else on trajectory/kind) + projectile pool + prediction tests.

### F2 — Silkroad caravan system

**Owner:** b2 (WorldEngine), b1 (Networking), b6 (ContentQuest).

Tasks:
- Single trade route Castle → Aurelia Frontier (~800–1000 m), waypoint/spline chain; convoy moves waypoint-to-waypoint.
- Trader starts convoy at castle gate (Soldier NPC); Hunter escort; Thief can attack → "Contested State" (wagon stops).
- Convoy arrival: +500 gold/XP to satchel. Wagon HP 0: crates drop, anyone can loot.
- Server-side spatial hash grid (200 × 200 m chunks); clients stream only own chunk + 8 neighbors.
- Floating-point jitter guard: keep coordinates within ±5000 m; camera-relative vertex math.
- Chat announcement on rescue: "xy hat zz Karawane gerettet".

**Gate:** type-check + validate:authority + caravan + spatial-hash tests.

### F3 — 70s Tropical Horror skills + post-processing

**Owner:** b8 (VisualsMesh), b9 (AudioCore).

Tasks:
- Post-processing pipeline: 2D overlay canvas, contrast/sepia fragment shader, Panavision letterbox CSS divs, scaleX(-1) mirror shader.
- Skills:
  - It Follows: slow homing skull projectile, wall-piercing, synthesizer audio crescendo, full-screen vector skeleton flash + vintage organ sting on hit, victim drops held item.
  - Crash-Zoom: cursed binoculars → forced camera zoom stages + DUN-DUN-DUUUN + letterbox, victim paralyzed 1.5 s.
  - Hallucinogenic Voodoo Spore: ACID_JUNGLE status 20 s, wireframe breathing plants, 5 phantom vector shadows, player fires ammo into empty.
  - Cursed Coconut: sticky head parasite, Geiger-count ticking countdown, 50 m launch + half inventory loss on detonation, transferrable via melee hit → hot-potato.
  - Voodoo Radio: 40 m radius, replaces soundscape with crackling numbers-station audio 60 s.
  - Ragdoll-Slip: banana/ oil puddle → 1.5 s Havok/Rapier ragdoll, cartoon slide, auto get-up.
  - Mirrored Dimension: scaleX(-1) viewport, mirrored text/UI, inverted mouse feel.
- Audio: 70s synth stings, VHS glitch, numbers-station ambience.

**Gate:** type-check + post-processing + audio tests.

### F4 — Social / meme mechanics

**Owner:** b5 (InterfaceUX), b6 (ContentQuest), b9 (AudioCore).

Tasks:
- Bat-signal / distress rocket: low-cost flare, red pillar into skybox visible map-wide, max-level players notified; rescue chat announcement.
- Ego banner / patron totem: plant banner at castle/Sunwell, +30% move speed +20% loot in 50 m radius for 30 min, player name + gold hologram statue above.
- Cursed bait bag: gold pouch drop → +50 gold + MEAT_SCENT tag 10 s → nearby mob herd aggros.
- Mentor soul-tether: high-level ↔ low-level energy chain, 80% damage redirected to mentor HP pool, mentor loses karma/rep if protégé dies.
- Herd rodeo: high-level ability to redirect wandering herd direction (horn/stampede) — weaponized against thieves or used as escort shield.
- UI: satchel notifications, buff timers, hologram nameplates.

**Gate:** type-check + UI + social-mechanic tests.

### F5 — Persistent chat & LFG system (Block 8)

**Owner:** b5 (InterfaceUX), b1 (Networking).

Tasks:
- Chat window bottom-left (above/next to quests), streams live messages + server history.
- **Pointer-lock & input trap (critical):**
  - `Enter` focuses chat input AND calls `document.exitPointerLock()`.
  - While `isChatFocused === true`, block all movement inputs (W, A, S, D, Space, Z) — player must not run while typing.
  - On `Enter` (send) or `Escape` (cancel): defocus chat input and call `canvas.requestPointerLock()` again.
- **XSS / HTML-injection protection (critical):** all user text rendered via `textContent` (never `innerHTML`); HTML-escape on input so `<script>` tags cannot crash clients.
- Channels:
  - Global / LFG: broadcast to entire server (group-finding).
  - Local / Say: uses the 64 m AOI grid — only nearby players hear it.
  - System: server messages (e.g. "Spieler X hat Sunwell Meadow entdeckt").
- Server persistence (Hetzner backend):
  - Append-only JSONL file `/data/chat_history.jsonl`.
  - Format per line: `{"timestamp": 1791888000, "sender": "GUGU", "channel": "LFG", "text": "Suche Gruppe für Ember Maw!"}`
  - Initial sync on login/rejoin: server sends last 50 messages as `CHAT_HISTORY_SYNC` packet.
  - Ring buffer: keep max 1,000 messages on Hetzner so the file doesn't grow unbounded.

**Gate:** type-check + validate:authority (channel gating) + chat pointer-lock + XSS + history-sync tests.

## Execution & interleaving with bugfix track

- Bugfix milestones M1–M8 take priority for gate order. Feature milestone Fn starts after its listed bugfix gate, **only if file-sets are disjoint** from the active bugfix branch work.
- Within a milestone, branches run in parallel on disjoint files; otherwise serialize at the gate.
- Each feature task lists exact files before start; confirm no other active branch edits them.

## Risks & mitigations

| Risk | Mitigation |
|------|------------|
| Feature work collides with bugfix WIP on same files | File-ownership check before each task; serialize at milestone gate |
| Projectile tunneling/GC/latency regressions | Swept-sphere + object pool + prediction tested in F1 gate |
| 10 km² floating-point jitter | Coordinate clamp ±5000 m + camera-relative vertex math |
| Audio/post-processing perf spikes | Pool audio sources; post-process shaders off unless skill active |
| Doctrine catch-all-else on trajectory/kind enums | `validate:doctrine` in gate; exhaustive switch + null residual |
| Chat pointer-lock trap — player runs while typing | `isChatFocused` gate on all movement inputs; Enter/Escape restores pointer lock |
| Chat XSS via `<script>` / HTML injection | `textContent` only; HTML-escape all user text; XSS regression test |
| Chat history file growth on Hetzner | Ring buffer capped at 1,000 messages; append-only JSONL |
| Local channel bleed outside 64 m AOI | AOI grid check before broadcast; server-side channel gating |

## Validation commands (every feature gate)
```
npm run type-check
npm run validate:architecture
npm run validate:doctrine
npx vitest run --config test/vitest.config.ts <relevant tests for milestone>
```

## Open questions
1. Feature milestones numbered F1–F5, or appended as M9–M13 to the bugfix sequence?
2. Should F1 projectile pool live in b10 (EnginePlatform) as a shared engine service, or in b4 (combat-local)?
3. Chat announcement and ego-banner hologram — any existing UI/statue systems to reuse, or build fresh?
4. Chat window placement — bottom-left over/next to quests; any existing UI container to dock into, or build fresh?
5. `/data/chat_history.jsonl` — confirm server has write access to `/data` on Hetzner; any existing persistence layer to reuse?

---

<system-reminder>
Saved at `.kilo/plans/1792257283-sprint-features-plan.md`. Review with `open_plan`, then `plan_exit` with this path.
</system-reminder>


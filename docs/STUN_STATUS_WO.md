# Stun-Mechanik — Machbarkeit + zwei Work Orders

**Stand:** 2026-10-29 · **Wunsch:** „Waffen müssen stunnen können." ·
**Befund:** die Engine hat ein fertiges, aber **SPIELER-seitiges**
Status-System; Mobs haben keinen Status-Layer, und stun existiert nirgends.
Deshalb zwei WOs — Mob-Stun zuerst (das ist der eigentliche Wunsch).

---

## 0. Was die Engine schon hat (alle Fundstellen verifiziert)

| Baustein | Fundstelle | Zustand |
|---|---|---|
| Status-Union | `server/src/rules/AbilityRules.ts:3` — `MovementStatusId = 'status_rooted' \| 'status_chilled' \| 'status_electrocuted'` | da |
| Dauern | `AbilityRules.ts:127` — `MOVEMENT_STATUS_DURATIONS_MS` (2000 / 3000 / 800) | da |
| Auslöser-Pattern | `AbilityRules.ts:133` — `ABILITY_STATUS_APPLICATIONS` (aoe_sphere / aoe_ring / hitscan + radius) — Abilities können bereits Status verursachen | da |
| Anwendung | `server/src/gameplay/StatusEffects.ts:32` — `applyMovementStatus(target, statusId, now, sync, abilityId)`, mit `expiresAt`-Refresh bei erneutem Treffer | da, Player-getypt (`StatusEffectPlayer`) |
| Laufzeit-Auswertung | `StatusRuntime.ts:49` — `switch (status.statusId)`: rooted → Speed 0, chilled/electrocuted → Multiplier | da |
| Mob-AI | `server/src/actor/FrontierPackRuntime.ts` — States `'idle' \| 'wander' \| 'chase' \| 'attack' \| 'return' \| 'dead' \| 'casting'`, Speed-Berechnung L1352 | **kein Status-Feld, kein stun** |
| Mob-State-Union | `packages/shared-contracts/.../frontier-pack.ts:1084` — `PackMobState` | **lead-only (AGENTS.md §9)** |
| `stun` in Waffen | `weapons.ts:782` — Kommentar: *„it flinches and it does not stun"* | Wunsch, nicht Realität |

**Die entscheidende Regel:** ein neuer Mob-State (`'stunned'`) würde die
lead-only-Union anfassen UND eine State-Machine erweitern, die beim
vergessenen Rückübergang hängen bleibt („state machine lingers" — derselbe
Shape wie „a correct answer to a question nobody asked": der Mob ist dann
*wieder* stunned, obwohl niemand ihn stunned hat). Stun wird deshalb ein
**Zeit-Fenster**, genau wie die Player-Statuse: `expiresAt`-Semantik,
kein Übergang, der hängenbleiben kann.

---

## 1. WOs (§12-Format, paste-ready)

### WO-STUN-1 — Mob stunnen (die Waffe trifft, der Gegner stockt)

```
STUN WO-1 — time-boxed mob stun in the frontier pack runtime

Target:   When damage lands from the player, the target mob stops moving and
          attacking for exactly N ms (default 2000), then resumes exactly
          where its state machine was. No new MobState, no lead file touched.

In-Scope Whitelist:
  - server/src/actor/FrontierPackRuntime.ts
    · extend the runtime mob record with `stunnedUntil?: number` (server-
      local record; re-read the file before editing — parallel sessions)
    · guard the tick: while now < stunnedUntil the mob does NOT move, does
      NOT enter chase/attack/casting transitions, and applies no attack
      cooldown progress. Wander/return/attack logic otherwise untouched.
    · a small public helper `stunMob(mobId, durationMs, now)`:
      stunnedUntil = now + durationMs (refresh semantics on re-stun, the
      SAME rule applyMovementStatus uses for players: StatusEffects.ts:41).
    · the content hook: call it where a player weapon hit lands on a mob
      (the mob damage path out of GameplayCommands — find the exact call
      site and name it in your report; if the only clean hook needs a
      WeaponDefinition field, STOP and report: that field lives in
      shared-contracts = lead slice, you do not add it — the test may call
      stunMob directly).
  - test/server/PackMobStun.test.ts (NEW)
  NOTHING else. NOT frontier-pack.ts (shared = lead-only), no Weapon
  definition changes, no client edits, no new enum members anywhere.

Traps & Guardrails:
  - TIME BOX, NOT A STATE: do not add 'stunned' to PackMobState — it is
    lead-only AND the lingering-transition shape (mob stuck in a state
    nobody set). dead/resume permutations disappear with a time box.
  - DETERMINISM (AGENTS.md §5): every entry takes `now` as a parameter —
    the same clock source the pack tick already uses. No Date.now() in the
    simulation path.
  - REFRESH SEMANTIC: re-stun sets stunnedUntil = now + duration (overwrite
    to now-or-later), mirroring the player status refresh. State the exact
    rule you implemented in the report.
  - SERVER AUTHORITY: the client can never trigger a stun; stun is derived
    from server-side damage only. No new client message.
  - DEAD MOB: stun on a dead mob is a no-op (guard on state === 'dead'),
    never resurrects or re-enters chase.
  - The tree carries other agents' in-flight work: re-read shared files
    immediately before editing, stage nothing, commit nothing.

Deterministic Acceptance Test:
  - npx vitest run --config test/vitest.config.ts test/server/PackMobStun.test.ts
    fake-clock harness (precedent: FrontierQuestRuntime.test.ts drives
    its own clock):
      1. stunMob(id, 2000, t0); tick within [t0, t0+2000) => mob position
         unchanged, state unchanged, no attack emitted;
      2. tick at t0+2000 => mob moves/acts again (resume = same state
         machine, no reset to wander);
      3. re-stun at t0+1000 with 2000 => window extends to t0+3000 (state
         the refresh rule in the report);
      4. stun on a 'dead' mob => no-op, stunnedUntil stays unset;
      5. mutation check: remove the stunnedUntil guard in the tick =>
         case 1 fails (position changed).
    If the content hook landed: one integration assertion that a scripted
    weapon hit produces stunnedUntil in the future (mutation: drop the
    hook => fails).
  - npm run type-check: no NEW errors (the known IStatePersistenceService
    error, if still present, is owned by another wave — name it, do not fix).
  - Report: exact hook call site chosen, refresh rule, test output.
```

### WO-STUN-2 — Spieler stunnen (der zweite Hälfte, z. B. Boss-Fähigkeiten)

```
STUN WO-2 — status_stunned on the existing player movement-status rail

Target:   A player can be stunned for N ms: no movement while active, the
          status expires by itself, and the whole path reuses the existing
          rooted/chilled/electrocuted machinery.

In-Scope Whitelist:
  - server/src/rules/AbilityRules.ts — add 'status_stunned' to
    MovementStatusId (L3) + a duration row in MOVEMENT_STATUS_DURATIONS_MS
    (L127; pick 1500 ms and justify in the report or propose better).
  - server/src/gameplay/StatusRuntime.ts — new switch case beside
    'status_rooted' (L49): speed multiplier 0 (same shape as rooted).
  - server/src/gameplay/StatusEffects.ts — no change expected (it is
    generic over MovementStatusId); only touch if a cast of yours fails
    to compile.
  - test/server/PlayerStunStatus.test.ts (NEW)
  NOTHING else. NOT shared-contracts (PackMobState etc. untouched), no
  ability profile additions unless you also add an
  ABILITY_STATUS_APPLICATIONS row to TEST the application path — if you
  do, name the ability and why.

Traps & Guardrails:
  - SHOOTING WHILE STUNNED is a SEPARATE decision: movement-zero comes
    free from the runtime case; blocking GAMEPLAY_COMMAND shots needs a
    command gate. If you add one, it needs its OWN distinct rejection
    code (distinct failures get distinct responses — collapsing it into
    RATE_LIMITED is the black-hole classifier shape), and it must run
    BEFORE the rate-limit bucket. If no cheap central gate exists, do
    movement-only and report where a shot gate WOULD sit.
  - The duration table and union are server-authoritative; the client
    mirror (if any reads these statuses today) must keep working — grep
    the status id on the client first and report what you find.
  - DETERMINISM: expiry via the injected now, never wall-clock.
  - Distinct test: expired statuses are filtered (StatusRuntime.ts:29) —
    a stale stunned must not survive its expiresAt.

Deterministic Acceptance Test:
  - npx vitest run --config test/vitest.config.ts test/server/PlayerStunStatus.test.ts
      1. applyMovementStatus(target, 'status_stunned', t0) => StatusRuntime
         modifier speed 0 until t0+duration, then normal (fake clock);
      2. expired stun is filtered out, not applied (StatusRuntime L28-30);
      3. re-application refreshes expiresAt (the StatusEffects.ts:41 rule);
      4. mutation: remove the new switch case => case 1 fails (modifier
         never reaches 0).
      5. if a shot gate was added: player_shoot during stun rejected with
         the gate's OWN code; before/after allowed (mutation: drop the
         gate => this case fails).
  - npm run type-check + npm run validate:architecture clean (no new
    errors); report test output verbatim.
```

---

## 2. Danach — was das App-Feld freischaltet

Erst wenn WO-STUN-1 läuft, darf die **Weapon Forge** ein Stun-Feld ausgeben
(Doctrine: ein App-Feld, das eine noch nicht existierende Mechanik
verspricht, ist ein Lüge-Feld). Das Feld (`WeaponDefinition` in
`packages/shared-contracts/.../weapons.ts`) ist dann ein **Lead-Slice** —
Agent meldet Bedarf, Lead setzt das Feld, danach der Refine-Prompt
`<<<APP3-STUN-REFINE>>>` für die Forge. Diese Reihenfolge ist der Punkt;
umgedreht entsteht ein Feld, das die Engine still ignoriert.

**Offene Designfragen (bewusst unentschieden — gehören ins Playtesting):**
- Diminishing Returns / Immunität nach mehrfachem Stun? (Player-Status
  haben das heute nicht.)
- Sichtbarkeit am Client: erster Slice ist Server-Mechanik; ein
  Stun-Visual kann das bestehende hurt-flash wiederverwenden (enemy
  hit-flash ist pro-Variante emissive-fähig) — eigener Effekt = eigener
  Disposal-Pfad.

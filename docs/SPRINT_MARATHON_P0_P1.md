# Sprint Marathon — P0 → P1

**Datum:** 2026-10-03, fortgeschrieben 2026-10-04
**Umfang:** Verdrahtungs-Fünf + Delta-Schalter (6 Punkte aus `docs/SCALE_AUDIT_30_POINTS.md`)
**Verifikations-Modell:** Ich schreibe den Code, der User führt die Befehle aus und liefert das Ergebnis zurück.

> **Nachtrag 2026-10-04 — das Arbeitsmodell ist überholt.** Der Terminal-Zugriff ist nicht mehr
> defekt; `tsc` und `vitest` laufen. Die Einschränkung unten gilt als historische Begründung, nicht
> mehr als Arbeitsregel. Echte Befunde seitdem: `type-check` ist grün, die Suite hatte **55 rote Tests
> in 12 Dateien** (alle vorbestehend, keine im Netz-/Pack-Pfad), und `computeDelta` hat null
> Aufrufer — Punkt 25 ist entgegen der Erstfassung kein Einzeiler, siehe die Korrektur in
> `docs/SCALE_AUDIT_30_POINTS.md`.

## Warum dieses Arbeitsmodell

Der Terminal-Zugriff war auf dieser Maschine defekt (`run_in_terminal` / `run_task` →
Exit-Code `-1073741819` = `0xC0000005` STATUS_ACCESS_VIOLATION). Damit:

- **Was ich prüfen kann:** `get_errors` (TypeScript-Semantik) + Live-Browser-Probe
  (`run_playwright_code` gegen `http://localhost:3000/`).
- **Was ich nicht prüfen kann:** `tsc`, `vitest`, Webpack-Bundling, Modulauflösung.

`AGENT_LOOP_CONSTRAINTS.md` Constraint 5 verbietet wörtlich: *"no work may land with broken
unit tests"* und *"Disabling, skipping, or ignoring failing unit tests is strictly prohibited."*
Ohne lauffähige Tests ist diese Klausel nicht erfüllbar. Deshalb die Arbeitsteilung.

### Zwei Dinge, die ich ausdrücklich NICHT tue

1. **Kein `skip`/`todo`/`it.only` an Testdateien**, um grün zu werden.
2. **Kein `get_errors`-allein-Siegel.** `get_errors` prüft keine Modulauflösung; der Bundler
   ist die Autorität für Import-Pfade. Jeder neue Import wird manuell gegen die
   Verzeichnis-Ebenen geprüft (siehe die Datei-Referenzen in jedem Punkt).

---

## P0 — Verifikations-Harness

**Ziel:** Ein Befehl, der nach jeder Änderung eine eindeutige Aussage liefert.

```powershell
npm run type-check && npx vitest run --config test/vitest.config.ts --reporter=dot
```

Bei Punkt-spezifischen Tests (in der Reihenfolge der Punkte unten) zusätzlich:

```powershell
npx vitest run --config test/vitest.config.ts test/client/engine/runtime/UICompositionCoordinator.pointerCapture.test.ts --reporter=dot
```

**Bitte das Ergebnis so zurückmelden:**
- Exit-Code
- Bei Fehlern: die Fehlermeldung **und** der Dateipfad

### Bekannte Fehlerquelle

Die 404er im Browser-Konsum sind Assets, nicht der Build. Sie erscheinen auch im grünen
Zustand. Nicht als Regression werten.

---

## P1 — Die Verdrahtungs-Fünf

Reihenfolge ist nach Risiko sortiert, nicht nach Punktenummer. Jeder Punkt ist für sich
abnehmbar.

### Punkt 9 — COOP/COEP-Meta-Tags (2 Zeilen)

**Befund:** `client/src/index.html` hat nur `charset` und `viewport`. Der Express-Server
setzt beide Header korrekt als globale Middleware **vor** `express.static`, und der
Dev-Server setzt sie in `devServer.headers`. Es fehlen nur die `<meta http-equiv>`
für Static-Hosts ohne Proxy.

**Risiko:** minimal. Rein additiv, keine bestehende Zeile wird verändert.

### Punkt 26 — EventBus ohne `[...bucket]`-Kopie

**Befund:** `0-foundation/foundation/EventBus.ts:44` macht `for (const cb of [...bucket])`.
Das ist eine Array-Kopie **pro `emit()`**. 30+ Systeme emittieren im Frame-Loop, meist
`stateMutation`. Das richtige Vorbild existiert im Repo: `feel/ImpactBus.ts` (preallokierter
Ring, `publish()` mutiert, `drain(visitor)` über einen primitiven Indexbereich, plus
`droppedCount`).

**Risiko:** mittel. `EventBus` ist Foundation — alle Schichten hängen daran. Der
unsichtbare Vertrag, der erhalten bleiben muss, ist die **Reentrancy**: ein Listener darf
sich während der Iteration abmelden. Der Kommentar sagt es ausdrücklich. Ein naiver Ring
überschreibt das still.

**Verifikations-Zusatz:** `npm run validate:memory-gate` (Leak-Gate). Ein Ring mit
festen Slots, die wiederverwendet werden, kann keine Listener leaken.

### Punkt 27 — ChunkSeedWorker instanziieren

**Befund:** `new Worker(` hat **null Treffer** im ganzen Repo. `ChunkSeedWorker.ts` ist
vollständig implementiert (typed Protokoll, `deriveChunkSeed`, `dispose()`), und
`webpack.config.js` hat eine eigene ts-loader-Regel plus `workerChunk`-Gruppe für
`src/workers/**`. Es fehlt der Aufruf plus ein Webpack-Entry.

**Risiko:** mittel-hoch. Der Worker importiert über `@shared/contracts` und
`@engine/1-kernel/...`-Aliase. Ob die im Worker-Kontext auflösen, ist genau die Art
Sache, die `get_errors` nicht fängt. Hier muss der **Bundler** die Antwort geben.

**Anmerkung:** Der Worker liefert Chunk-Seeds, nicht Geometrie. Das ist Absicht — die
Seed-Funktion ist die Voraussetzung dafür, dass N Worker später parallel identische
Welten erzeugen. Der Nutzen heute ist der Beweis, dass der Pfad trägt.

### Punkt 23 — Occlusion-Treiber anschließen

**Befund:** `EntityRenderer.ts:452` definiert `setOcclusionVisibility`. Null Aufrufer.
`systems/feel/INTEGRATION.md:115` sagt selbst: *"HOOK INSTALLED, DRIVER MISSING"*.
`DitherOcclusion.ts` (CPU-LOS + GLSL-Chunk) liegt daneben.

**Risiko:** hoch. Das ist das Risikoärmste *nicht*. Ein Fehler macht unsichtbare Gegner.
Vor dem Verdrahten: entscheiden, ob es **ein Schalter** (Default aus) oder live sein soll.
Empfehlung: Default aus, aktivierbar per Query-Parameter — dann ist der Punkt reversibel.

### Punkt 7 — Mob-Pack-AoI pro Player

**Befund:** `GameSession._broadcastPackSnapshot` → `_broadcastAll(...)`. Jeder Client
bekommt **alle** Mobs aller Zonen, egal wo er steht. Das umgeht die 72-m-Distanzkugel,
die für normale Entities gilt.

**Risiko:** mittel. Der Pack-Pfad ist der einzige **aktive** Delta-Pfad im Repo
(Bitmask + Dirty-Bit + `generation`-Guard). Er darf nicht beschädigt werden.

**Reihenfolge-Abhängigkeit:** Punkt 7 vor Punkt 25. Ein AoI-Filter plus
`forceFull = true` ist gut trennbar; beides zusammen macht einen Break unklar.

**Stand 2026-10-04 — implementiert, wartet auf Messung.**
`server/src/actor/PerPlayerPackSnapshotRouter.ts`, verdrahtet in `GameSession`, **default off**
per `FRONTIER_PACK_AOI=1`. Telemetrie unter `/status` → `frontierPackAoi`.

Zwei Dinge, die beim Bauen auffielen und die den Aufbau geändert haben:

1. **Pro Empfänger statt pro Session.** Health-Baseline und Membership sind pro Spieler, weil ein
   Delta keine Abwesenheit ausdrücken kann und `PackSnapshotInterpolator` nur bei `full`
   reconciliert. Ein gemeinsamer Sender liefert einem neu hinzugekommenen Spieler ein Delta ohne
   `h` für einen Mob, den er nie gesehen hat.
2. **Der Recycle-Force ist entfernt.** `_hasRecycledPackSlot` setzte bei jeder Slot-Wiederverwendung
   ein `full` — und Slot-Churn ist Alltag (ein Mob, der über seine Zonenkugel gelockt wird, wird
   reclaimed und neu gespawnt). Das war in beiden Pfaden unnötig: `buildPackSnapshot` behandelt eine
   Generationsabweichung als fehlende Baseline (sendet `h` immer), `FrontierPackInterpolator.project`
   und `.lerpPair` verweigern Carry-over und Interpolation über eine Generationsgrenze, und
   `FrontierPackPresenter.ensureVisual:407` setzt den Mesh neu auf. Übrig bleibt der Zonenwechsel —
   genau der Fall, in dem Abwesenheit tatsächlich ausgedrückt werden muss.

**Messung (2 Browser, muss der User fahren):**

```powershell
# Terminal 1 — Baseline, Filter AUS
npm run dev
node scripts/measure-pack-aoi.mjs --seconds 30 > aoi-off.json

# Terminal 1 — neu starten mit Filter AN
$env:FRONTIER_PACK_AOI=1; npm run dev
node scripts/measure-pack-aoi.mjs --seconds 30 > aoi-on.json

node scripts/compare-pack-aoi.mjs aoi-off.json aoi-on.json
```

Zwei Clients müssen dabei **weit auseinander stehen** (verschiedene Zonen). Stehen sie zusammen,
filtert der Filter nichts und `deliveredRatio` bleibt über 0.9 — das Skript warnt dann.

**Bekannte Nebenwirkung:** `m25_mob_count_agrees` in `scripts/multiplayer-scorecard.mjs` vergleicht
die Mob-Zahlen zweier Clients und meldet unter dem Filter `fail`, weil gefilterte Zahlen pro Spieler
unterschiedlich sein *dürfen*. In diesem Modus ist das keine Desync-Signatur.

---

## Punkt 25 — `forceFull` als Bisektier-Flag

**Das ist der riskanteste Punkt der Etappe**, und der Grund ist exakt dokumentiert in
`SnapshotBroadcast.ts:159–168`:

> *"A break observed after switching has two candidate causes — the spawn handshake or
> the delta bitmask — and nothing in a failing delta run distinguishes them. A break on
> `true` has exactly one."*

Deshalb wird **nicht** auf `const forceFull = false` umgestellt. Stattdessen wird der
Schalter zur Laufzeit-Variablen mit Default **`true`** (also: das sichere, grüne
Verhalten bleibt der Default) und per Query-Parameter bzw. Env umschaltbar.

Damit gilt:
- Kein Verhalten ändert sich ohne Opt-in.
- Ein Break unter `?delta=1` ist **eindeutig** dem Delta-Pfad zuzuordnen, weil der
  Full-Snapshot-Pfad im selben Build grün war.

**Vorbedingung:** Punkt 7 ist abgeschlossen und verifiziert. Sonst sind zwei
Verdachtskandidaten gleichzeitig offen.

---

## Abnahme-Kriterien pro Punkt

| Punkt | Kriterium |
|---|---|
| 9 | `crossOriginIsolated === true` auch ohne Express (statischer Host) |
| 26 | Volle Suite grün + `validate:memory-gate` grün; Listener-Reentrancy erhalten |
| 27 | Worker instanziiert, `SEED_READY` empfangen, `dispose()` ohne Leak |
| 23 | Default **aus**; per Query-Parameter aktivierbar; kein unsichtbarer Mob |
| 7 | Zwei Spieler in verschiedenen Zonen replizieren sich weiterhin; Bandbreite sinkt |
| 25 | Default bleibt Full; `?delta=1` aktiviert Delta; Break ist eindeutig zuordenbar |

---

## Abgrenzung — was in dieser Etappe NICHT gemacht wird

Diese Punkte sind **nicht** Teil von P0→P1, weil sie eigene Systeme sind:

- **3 + 4** (VAT + Instancing für Charaktere) — hängt zusammen, 2000 Draw Calls auf 1 zu
  bringen ist ein Rendering-Umbau, kein Feature.
- **6** (Binärprotokoll) — macht erst **nach** Punkt 25 Sinn. Vorher komprimiert man
  Full-Snapshots binär, also den falschen Engpass.
- **21, 22, 30** (WebGPU, Fixed-Point, WASM-SIMD) — Forschungsprojekte, Wochen.
- **17, 20** (Server-Fog-of-War, WebRTC) — Punkt 17 ist ein echter Wallhack und hat
  Vorrang, ist aber ein eigenes System mit Server-/Client-Vertrag.
- **29** (IndexedDB-VFS) — hängt an 27, weil Chunk-Streaming der erste echte Nutzer wäre.

## Nach P1

Nach den sechs Punkten ist der Boden getestet. Danach ist die Reihenfolge:

1. **17 — Server-Fog-of-War.** Einziger Punkt mit Sicherheitsrelevanz.
2. **16 — Item-Bit-Packing.** Muster existiert bereits (`FrontierPackSnapshot`).
3. **18 — Audio-Voice-Limit.** Kleines, geschlossenes System.
4. **11 — Flow Fields.** Grid + Nachbarschaftsabfrage existieren bereits.

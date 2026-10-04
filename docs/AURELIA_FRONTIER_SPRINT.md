# Aurelia Frontier — Sprint-Checkliste

**Zweck:** Die Frontier-Map auf ein Niveau bringen, das man *zeigen* kann.
**Regel für jeden Meilenstein:** Ein Ausgangskriterium ist eine **Messung**, keine Vermutung. Wenn ein Punkt nicht
gemessen werden kann, ist er nicht fertig — er ist ungetestet.

**Stand 2026-09-28, Ende Phase 0 / Step 1.** Alles hier mit ✅ ist belegt (meist: Compiler). Alles mit ⚠️ ist
behauptet, nicht beobachtet. Alles mit ⬜ ist offen.

---

## Meilenstein 0 — Grundlinie schaffen (vor allem anderen)

Ohne das ist jedes spätere „fertig" wertlos, weil es keine Vergleichsgrundlage hat.

| # | Punkt | Status |
|---|---|---|
| 0.1 | `npm --prefix client run type-check` ist grün | ✅ |
| 0.2 | `type-check:world` und `type-check:worker` sind grün | ✅ |
| 0.3 | Ein **Smoke-Test-Protokoll** existiert: eine Liste von Dingen, die nachweislich tun, was sie sollen | ⬜ |
| 0.4 | `npm test` als Regressionsschutz verstanden haben | ✅ (siehe 0.5) |
| 0.5 | **Wissen, dass `npm test` kein Nachweis ist** — die Streaming-/Scale-Validatoren definieren ihre eigenen Interfaces im Testfile und prüfen nie Engine-Code | ✅ |
| 0.6 | **World-Selbsttests laufen bei jedem Boot und melden sich in der Konsole** (`__worldSelfTest()`) | ✅ |

**0.3 ist die wichtigste Aufgabe dieses Meilensteins.** Konkret: für jedes der ~15 Systeme auf der Frontier
(Job, Pack, Crowd, Elite, Vision, CombatLock, Alchemy, TagStore) **ein Satz**: „Wenn ich X mache, erwarte ich Y,
und Y ist beobachtbar." Erst dann kann ein Meilenstein *gemessen* statt behauptet werden.

---

## Meilenstein 1 — Behauptungen in Messungen umwandeln

**Das ist die teuerste Erkenntnis der letzten Sitzung: elf Funktionsbugs waren bereits repariert, bevor wir sie
fanden — sie waren nur nie beobachtet worden.** Dieser Meilenstein existiert ausschließlich dafür.

### 1.1 Floating Origin beobachten (offen, höchste Priorität)

Der Rebase ist gebaut, verdrahtet und **noch nie in Aktion gesehen**.

```
__originSelfTest()      // 24 Fälle, prüft u.a. das exakte Kamera-Restore
```

```
__teleport(500000, 0, 500000)
__cameraXZ()        // { x: 500000, … }
// ein paar Sekunden laufen
// → [render.origin-rebase] re-based 1x
__cameraXZ()        // steht IMMER NOCH auf x: 500000
```

**Ausgang:** `__originSelfTest()` grün, **und** das zweite `__cameraXZ()` steht auf 500 000, während der Ursprung
wandert. ⬜

> **Stand 2026-09-29:** `RenderOriginShift.selftest.ts` existiert und prüft den gefährlichsten Fehlerfall —
> `begin`/`end` muss die Kamera **exakt** zurücksetzen, plus Reentrancy-Wache, 3D-Hysterese, Übersetzungs-Roundtrip,
> Sektor-Meldung, Readback-Guard und dispose-Verhalten. Er ist ein **Konsolen-Hook, kein `npm test`.**

### 1.2 Die elf reparierten Bugs gegenprüfen

| Bug | Test | Erwartung | Status |
|---|---|---|---|
| `claimBounty` ReferenceError | Als Hunter einen markierten Thief töten | Kein Fehler, Gold wird ausgezahlt | ⬜ |
| Frost Nova | Cold-Elite töten | Ring um die Leiche, Spieler friert | ⬜ |
| Charged Bolt | Lightning-Elite treffen | Bolzenfächer Richtung Spieler | ⬜ |
| Elite-Chill | Cold-Elite in Nahkampf treffen | Status am Spieler | ⬜ |
| `showNotification` | Gegenstand schmieden | HUD-Meldung mit `[+N]` | ⬜ |
| Cloak-Ablehnung | Cloak im unsicheren Gebiet | Ablehnungsmeldung sichtbar | ⬜ |
| `entityCount` | Admin-Panel, LOAD | Anzahl der Entities, nicht leer | ⬜ |
| Ortho-Editor-Kamera | Editor → orthografische Ansicht | Umschaltung funktioniert | ⬜ |
| `pickSpawnerEntry.packRole` | Handplatzierter Spawner | Verschiedene Rollen, nicht nur Swarmer | ⬜ |
| `AureliaCompassHUD` | Compass anschauen | Alle POI-Kinds korrekt beschriftet | ⬜ |
| `TexturePaintTool` | Editor → TEXTURE-Modus | Pinsel reagiert | ⬜ |

**Ausgang:** Jede Zeile beobachtet. Keine „sollte passen". ⬜

### 1.3 Offener Bug: Teleport unter der Karte

**Belegt:** vorhanden und **nicht** durch Phase 0 verursacht (`?rebase=0&far=1000` ändert nichts).
Der Spieler landet 1–2 m unter dem Terrain und wird nach einigen Metern in die Mitte zurückgesetzt.

**Verdachtsrichtung** (nicht verifiziert): der Bodenhöhen-Pfad nach dem Positionswechsel.
`FrontierPackSpawner.getPlayerXZ()` liefert `{x, z}` **ohne Höhe**. Siehe auch den Warnkommentar in
`FrontierPackSpawner.ts:217-223` — dort ist derselbe Fehler schon einmal passiert und repariert worden
(„Höhe fällt still auf 0").

**Ausgang:** Ursache benannt, nicht geraten. ⬜

---

## Meilenstein 2 — Die Welt (der eigentliche Auftrag)

**Ausgangskriterium dieses Meilensteins:** Man kann 10 Minuten lang in beliebiger Entfernung vom Ursprung laufen,
ohne Zittern, Clipping oder sichtbare Chunk-Grenzen.

| # | Punkt | Status |
|---|---|---|
| 2.1 | `TerrainChunkPool` — echtes 0-Allokations-Recycling der SoA-Puffer | ⬜ |
| 2.2 | Chunk-Zustandsautomat `UNLOADED → QUEUED_WORKER → GENERATED → GPU_UPLOAD → ACTIVE → STALE → POOLED` | ⬜ |
| 2.3 | `ChunkSeedWorker` **tatsächlich instanziieren** — gebaut und typseitig verifiziert, aber nie gebündelt | ⬜ |
| 2.4 | Worker-Pool-Lebenszyklus mit `dispose()` ohne Leak | ⬜ |
| 2.5 | Terrain über den generierten 1024-m-Bereich hinaus | ⬜ |
| 2.6 | Grenze zwischen generiert und Void: Player wird aufgehalten, fällt nicht durch | ⬜ |
| 2.7 | `?world=` wieder sinnvoll machen **oder entfernen** | ⬜ |

**Zu 2.7, wichtig:** Der Parameter existiert und hebt den *Push-back*-Radius, **nicht** das generierte Terrain.
In diesem Zustand ist er eine Falle — er lässt den Spieler in einen Void laufen, in dem nichts erzeugt wird. Entweder
muss 2.5 vorher stehen, oder der Parameter wird entfernt.

**Hysterese-Band** (256 m) wählen, **nachdem** 2.1 steht. Aktuell auf 256 m gesetzt, damit es auf der 1024-m-Karte
überhaupt auslöst. Mit echten Chunks ist der Wert neu zu bestimmen — er bestimmt die Render-Präzision *und* die
Streaming-Häufigkeit.

---

## Meilenstein 3 — Darstellung (Rivers, Terrain-Look)

**Hier fehlt mir die Grundlage.** Rivers „irgendwie buggy" ist eine Beobachtung, aber keine Diagnose. Ich habe
diesen Block bewusst nicht mit Vermutungen gefüllt.

Erforderlich, bevor hier gearbeitet wird:

| # | Punkt | Status |
|---|---|---|
| 3.1 | Für **jeden** visuellen Fehler: ein Repro (Ort, Kamera, was genau falsch aussieht) | ⬜ |
| 3.2 | Screenshots, nicht Beschreibungen | ⬜ |
| 3.3 | Trennen: Geometrie falsch, Textur falsch, oder LOD-Wechsel sichtbar? | ⬜ |
| 3.4 | Flüsse: specific — Fehlen Abschnitte, Überlappungen, Z-Fighting an der Wasseroberfläche, oder LOD-Pop beim Ansatz? | ⬜ |
| 3.5 | Ist es die Geometrie oder die LOD-Kette? `CLASSIC_FAR` ging 1000 → 5000 m, das verschiebt **jede** culling- und LOD-Distanz | ⬜ |

**Zu 3.5, nicht übersehen:** Die Zeichenentfernung wurde in Phase 0 von 1000 auf 5000 m erhöht. Das ist kein
lokaler Edit — es verändert Tiefenpuffer-Präzision, Terrain-LOD-Wechsel und jede Culling-Distanz. Wenn visuelle
Fehler zeitlich mit Phase 0 zusammenfallen, ist das der erste Verdächtige. `?far=1000` schaltet es testweise ab.

---

## Meilenstein 4 — Abnahme

| # | Kriterium | Status |
|---|---|---|
| 4.1 | Alle drei Typechecks grün, ohne Ausnahmen | ✅ |
| 4.2 | Meilenstein 1 vollständig beobachtet (nicht behauptet) | ⬜ |
| 4.3 | 10 Minuten Laufzeit ohne Stutter, Clipping oder Chunk-Grenzen | ⬜ |
| 4.4 | Kein `console.error` in einer normalen Spielsitzung | ⬜ |
| 4.5 | Level-Wechsel leakt nichts (Renderer, Kamera, Worker, Bus-Subscriptions) | ⬜ |
| 4.6 | Ein Test deckt **echten** Engine-Code ab, nicht Selbstdummies | ⚠️ Teilweise |

**Zu 4.6 — Stand 2026-09-29:** `TerrainChunkPool.selftest.ts` ist der erste Streaming-Test, der die echte
Implementierung importiert (19 Fälle: Lebenszyklus-Totalt, `TERMINATION`-Behandlung, Sektor-0-Roundtrip,
Null-Reallokation über einen vollen Zyklus, Double-Release, Exhaustion, dispose-Verhalten). Er ist als
Konsolen-Hook `__chunkPoolSelfTest()` erreichbar, **nicht** über `npm test` — die bestehende `validate:streaming`
fasst weiterhin keinen Engine-Code.

---

## Reihenfolge und warum

```
M0 Grundlinie          →  ohne Vergleichsbasis ist alles Weitere unprüfbar
M1 Behauptungen        →  11 Bugs waren "repariert" und trotzdem kaputt
M2 Welt                →  der eigentliche Auftrag; Chunks brauchen einen stabilen Unterbau
M3 Darstellung         →  braucht Diagnose, nicht Raten
M4 Abnahme             →  definiert "fertig" als Messung
```

**M1 vor M2 ist nicht optional.** Chunk-Pools mit 0-Allokations-Recycling sind genau die Fehlerklasse, die nur
sichtbar wird, wenn das Fundament trägt. Und elf Bugs allein deshalb sind durchgerutscht, weil niemand
hineinschaut — nicht weil sie schwer zu finden waren.

---

## Arbeitsweise, die sich am 2026-09-28 bewährt hat

1. **`findstr` schlägt Blindlesen.** Bei 1268-Zeilen-Dateien fünfmal dieselbe Zeile nicht treffen zu können, weil
   dort ein unsichtbares Zeichen steckt, war der teuerste Einzelverlust der Sitzung.
2. **Erst messen, dann erklären.** Die Bisect-Schalter `?rebase=0` / `?far=1000` haben in zwei Minuten
   festgestellt, dass der Floating-Origin unschuldig war. Drei zuvor formulierte Erklärungen waren falsch.
3. **Kein `?.` vor einer unbekannten Signatur.** Es verwandelt einen Compiler-Fehler in stille Wirkungslosigkeit.
   `entity.setPosition?.(x, y, z)` statt `setPosition({x, y, z})` hat den Positions-Reset verursacht.
4. **Ein Ausgangskriterium ist eine Messung.** „Fühlt sich richtig an" ist kein Kriterium.

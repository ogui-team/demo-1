# HANDOVER — Combat-Feel-Layer, Stand 2026-10-03

Dieses Dokument ist als Prompt für eine neue Session gedacht. Es enthält
absichtlich auch die Fehlversuche: die sind die Information, die am
schwierigsten wieder zu gewinnen ist.

## AUFTRAG

Umsetzung eines 13-Punkte-Game-Feel-Regelwerks in einem existierenden
WebGL/three.js-Spiel. Priorität: Gameplay-Feel vor kosmetischen Erweiterungen,
Verknüpfung toter Schichten vor Neuem.

## WICHTIGSTE WARNUNG VORAB

Diese Session hatte **`Bash`, `Grep` und `Glob` durchgehend kaputt**
(`Grep`/`Glob`: "ripgrep extraction failed with code 5" bei jedem Aufruf,
auch bei trivialen Mustern in einem 4-Dateien-Verzeichnis; `Bash`:
policy-denied). `semantic_search` war ohne Index.

**Konsequenz: Es war nicht möglich zu kompilieren, zu testen oder zu suchen.**
Das einzige funktionierende Werkzeug war `Read`. Vierzigtausend Zeilen wurden
geschrieben und überwiegend vom Nutzer verifiziert; der Rest ist ungeprüft.

**Wenn Grep und Bash funktionieren:** zuerst
`npm run type-check`, dann die vier Testdateien. Vorher keine weiteren Änderungen.

## ARCHITEKTUR-FAKT (der wichtigste einzelne Punkt)

Das Regelwerk nimmt an: SoA-Fundament, WebGPU, SharedArrayBuffer, VAT-Sampler.
**Die Realität ist:** three.js auf WebGL, Klassen-AoS mit `Map<string, Component>`
und `{x,y,z}`-Objekttransforms, kein WebGPU, kein WGSL, keine VAT.

Ein echter DOD-Kernel existiert (`1-kernel/core/kernel/`, doppelt
gepufferte Float32-SoA, Dense-Compaction, SAB) und ist der richtige Ort für
alles Speicherlastige. Aber der Live-Melee-Pfad ist AoS mit String-IDs.

Zusätzlich: `RapierPhysicsKernel.ts:46-52` nennt sich selbst
*"non-authoritative in milestone 1 — legacy PhysicsSystem remains the active
simulation path"*, während der Kommentar in `resolvePhysicsBackendMode()`
Rapier als Default nennt. **Beide Kommentare sind im selben File und widersprechen
sich.** Tatsächlich hängt `rapierIsAuthoritative` an
`rapierKernel.isReady()`, und das wird nur nach einem **asynchronen Import von
`@dimforge/rapier3d-compat`** wahr. Der Legacy-Pfad ist live, sobald dieser
Import fehlt oder fehlschlägt.

## WAS GEBAUT UND VERDRAHTET IST

Neue Schicht: `client/src/2-systems/gameplay/systems/feel/`
(`ImpactEvent`, `ImpactBus`, `Deterministic`, `TraumaShake`, `SpringDamper`,
`FovImpulse`, `AudioDucking`, `HitFlash`, `WeaponTrail`, `WallSlide`,
`InputBuffer`, `SubFrameInput`, `DitherOcclusion`, `FeelCoordinator`,
`INTEGRATION.md`).

Kernel: `HitstopStorage.ts`, `ActionStateStorage.ts`.

| Punkt | Zustand |
|---|---|
| 2 Trauma-Shake | verdrahtet über `healthSystem.setImpactSink` |
| 3 Hit-Flash | verdrahtet, gleicher Sink, via `hitFlashPort` |
| 5 Trail-Ribbon | Klasse + 12 Tests, **kein Aufrufer** |
| 6 Feder-Kamera | `SpringFollow3` + Tests. **Am Maus-Look bewusst NICHT verdrahtet** |
| 7 Dither-Occlusion | Hook in `EntityRenderer`, Flag **aus**, kein Fahrer |
| 8 FOV-Impulse | verdrahtet bei Kill/Finisher |
| 9 Sub-Frame-Input | `pointermove` verdrahtet, Samples liest niemand |
| 10 Wall-Sliding | verdrahtet in `PhysicsSystem.applyWallSlide` |
| 10b Wall-Splat | verdrahtet, meldet nur, keine Wirkung |
| 11 Input-Buffering | verdrahtet in `WeaponSystem.drainFireBuffer` |
| 12/13 Audio | verdrahtet über `setAudioProvider` in `systemRegistration.ts` |
| 1 Hitstop | Storage + Kernel-Swap fertig, **kein Aufrufer** |
| 15 Frame-Data | `ActionStateStorage`, Kernel-registriert, **niemand fragt sie ab** |

## DIE DREI REGELN, DIE DIESE SCHICHT TRÄGT

Diese stehen als Kommentare im Code und sollten nicht verloren gehen.

**1. Der Mounting-Point war falsch, nicht der Fix.**
Der Trauma-Shake hing an `AbilitySystem.setShakeSink`, das nur aus
`_spawnImpactVFX` aufgerufen wird — GAS-Ability-Pfad. Ein normaler Waffenschuss
läuft über `WeaponSystem` → `HealthSystem.applyDamage` und berührt den nie.
**Kein Feedback, wenn man auf einen Gegner schießt.** `applyDamage` ist der
 richtige Chokepoint, weil alle drei Schadenspfade dort durchlaufen.

**2. Keine Feder auf allem, was in die Input-Nutzlast geht.**
Am Nachmittag eine Feder auf `getMovementInput().yaw/pitch` gebaut. Das Ergebnis:
Kamera ruckte zurück, W blieb vorwärts stehen. Ursache: `yaw`/`pitch` gehen in
`playerMovementInputCaptured`, dem Multiplayer-Prediction und Reconciliation
lesen. Die geglättete Kamera und die Input-Nutzlaouft auseinander, Drift
überschreitet `reconciliationDriftThreshold` (0,05), Reconciliation snappt.
**Regel: eine Feder darf glätten, was nur die Kamma beeinflusst, und nichts,
was in die Input-Nutzlast geht.** Steht in `PlayController.getMovementInput`.

**3. Normalen-Konvention: `n` zeigt von der Oberfläche ZUM Body.**
Deshalb ist „in die Wand" `v · n < 0`. Vier meiner Tests hatten die Normale auf
zwei verschiedenen Seiten und prüften damit zwei verschiedene Physiken.

## BUGS, DIE DIE TESTS GEFUNDEN HABEN

Alle in eigener Implementierung, alle behoben:

- **`stateFlags` bekam nur `HITSTOP` aus der Frame-Tabelle**, nie `SUPER_ARMOR`
  oder `INVULNERABLE`. Eine Aktion, deren Frames `SUPER_ARMOR` deklarieren,
  trug sie nie — ein Mob ließ sich aus einem Schwung unterbrechen, der den
  Treiber hätte schlucken müssen.
- **Frame-Flags kamen vom falschen Frame** (ein Tick verspätet). Der Freeze
  begann einen Tick zu spät und der Frame lief durch den Tick hindurch, in dem
  er hätte einfrieren sollen.
- **Der Freeze ließ den Frame-Timer weiterlaufen.** Beim Lösen sprang die
  Animation um die gesamte eingefrorene Dauer nach vorn.
- **`isPastDuration()` las den Frame-Timer**, der von der Advance-Schleife
  drainiert wird und nie über ein Frame kommt — konnte nie wahr werden.
- **`slideVelocity` projizierte auch separierende Geschwindigkeiten** und
  klebte einen Body an eine Wand, von der er sich wegbewegt.
- **Dither-Offset-von-eins**: `matrix[cell] <= v` behält `floor(v*16)+1` Zellen,
  weil die 0-Zelle <= jeden Wert ist. Bei 6 % wurden 12,5 % der Pixel
  behalten. Fix: gegen die obere Zellgrenze `(i+1)/16` vergleichen.
- **Float-Grenzfall** beim `>=` gegen `fract`-Schwellen: 7 statt 8 Pixel,
  plattformabhängig.
- **`InputBuffer.consume()` verschluckte abgelaufene Befehle**, wenn noch ein
  lebender in der Queue lag — der Aufrufer erfuhr nie, dass sein Press weg war.
- **`HitFlash.flash(NaN)` behandelte NaN als Default 1** und blitzte das Entity
  mit voller Stärke.
- **`0/0` bei `mass === 0`** im Physik-Integrator — NaN-Geschwindigkeit, die
  den Body aus der Welt trägt. Vorbestehend, durch einen neuen Test aufgedeckt.
- **Drop im Offline-Modus vernichtete Items** (fremdes System):
  `spawnLocalDropEntity` schlug `itemId` per `instanceId` nach, lief aber nach
  dem `splice`. Der Kommentar dort beschreibt genau diesen Bug als behoben.
- **`SWARM_STEPS` war benutzt und nie deklariert** (fremdes System). Aus dem
  Doc-Kommentar des Autors rekonstruiert, nicht gemessen.

## KENNZEICHNUNGEN (SETTINGS/ADAPTER) FÜR DIE VERIFIKATION

Nach einem Lauf im Spiel prüfen, in dieser Reihenfolge:

1. **Wand gleiten statt stoppen.** Wenn nichts passiert:
   `getDiagnostics().wallSlideEnabled` und `.backendMode`.
2. **Doppelt klicken** → zweiter Schuss ohne weiteren Klick
   (`WeaponSystem.fireBufferingEnabled`).
3. **Maus** — kein Hängen, keine Doppelbewegung.
4. **Schießen + Shake** — Stärke via `DEFAULT_TRAUMA_CONFIG`.
5. **Schrotflinte darf die Kamera nicht mehr an die Deckelung treiben.**
   Fix war: ein Shake pro Tick aus dem stärksten Impact, nicht pro Impact.

Tunables:
- `DEFAULT_TRAUMA_CONFIG` — Stärke, Roll-Anteil, Abklingrate, `REFERENCE_DAMAGE`
- `DEFAULT_WALL_SLIDE_CONFIG` / `PhysicsSystem.wallSplatSpeedThreshold`
- `DEFAULT_FOV_IMPULSE_CONFIG`

## WICHTIGE WARNUNGEN FÜR DIE NÄCHSTE SESSION

- **Hitstop, Frame-Data, Trails und Dither haben keinen Effekt auf das Spiel.**
  Sie sind fertig, aber unangefragt. Das ist kein Bug, das ist der Zustand.
- **Wall-Splat meldet, es wirkt nicht.** `damage`/`stunSeconds` werden berechnet
  und fallen auf den Boden. Verdrahten heißt `HealthSystem.applyDamage` —
  und wer den Schaden abbekommt, **auch der Spieler**, ist Gameplay, nicht
  Physik.
- **Drei Mobs ist keine Wand.** `a.isStatic === b.isStatic` → kein Splat.
- **`COLLISION_MATRIX` (PhysicsSystem.ts:30) hat kein
  `environment`↔`environment`.** Ein Test mit beiden Bodies auf diesem Layer
  besteht jede Assertion, ohne dass eine Kollision getestet wurde.
- **`FlythroughCameraSystem.ts` wurde zweimal parallel editiert** (+229 Zeilen).
  Nicht blind anfassen.
- **GLB-Materialien sind geteilt** (`GltfModelCache`). Ein Flash oder Occlusion
  darauf trifft alle Entities gleichen Typs. Nur per-Entity-Materialien sind
  sicher; `EntityRenderer` markiert sie mit `userData.perEntityMaterial`.
- **Die 18 m/s Splat-Schwelle ist geraten**, mit Sicherheitsmarge (Sprint ~7
  m/s). Nie im Spiel beobachtet.

## ZU VERWERFENDER VORSCHLAG

Es lag ein „Sprint-Marathon"-Dokument mit fertigem Code für Audio-Ducking und
einen **2D**-Knockback-Kernel vor. **Nicht übernehmen**, vollständige Begründung
in der Session: falsche Pfade (existieren nicht), `const enum` bricht unter
`isolatedModules`, erfundene `AudioSystem`-APIs, `node.context` existiert auf
einem `GainNode` nicht, und vor allem **dupliziert vorhandenen, getesteten Code**
und erzeugt eine zweite Autorität für Position und Geschwindigkeit. Der
Test war zudem eine exportierte Funktion statt einer Suite — Vitest hätte
null Tests gesammelt und grün gemeldet.

## OFFENE ARBEIT, NACH SPÜRBARKEIT SORTIERT

1. **Input-Buffering an `CAN_CANCEL` koppeln.** Drainiert heute auf Cooldown.
   `ActionStateStorage.canCancelNow()` ist die Antwort — sobald der Melee-Pfad
   Frame-Daten schreibt.
2. **Hitstop-Aufrufer.** Braucht den DOD-Kernel im Nahkampfpfad.
3. **Coalesced-Samples im Look-Pfad konsumieren.** `PlayController` liest
   weiter `movementX`. Echter Gewinn bei schnellen Flicks — aber derselbe
   Input-Pfad, an dem die Feder gescheitert ist.
4. **Occluder-Policy.** Was zählt als Occluder, welches Raycast-Budget.
5. **Trails** brauchen eine Waffen-Animation für Spitze/Basis.
6. **Entity-Hitstop sichtbar machen.** Der Spec-Text sagt „überschreibt die PBR-Rauheit
   auf 0 für 80 ms". Der Renderer ist PS1-Flat-Shading, es gibt keine Rauheit.